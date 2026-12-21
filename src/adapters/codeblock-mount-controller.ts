import { type MarkdownPostProcessorContext, MarkdownRenderChild } from 'obsidian';
import {
	type ExtractedQueryBlock,
	hasFatalTemplateDiagnostics,
	isPathInTemplateFolders,
	type ParsedRhizomeTemplate,
	partitionNewNoteQueries,
	type RhizomeCodeBlockFlavor,
	type TemplateFolderConfig,
	type TemplateRenderResult,
} from '@core/templates';
import type RhizomePlugin from '../main';
import { guardOrMarkRhizomeBlock } from './codeblock-dom-controls';
import { createMountedCapabilityPillSyncer } from './codeblock-capability-pill';
import {
	commitWithRenderSentinel,
	renderQuarantinedCodeBlock,
	resolveCodeBlockPass1,
} from './codeblock-mount-sentinel';
import { runMountedCodeBlockPass2Phase } from './codeblock-pass2-coordinator';
import { type DevTrackedCycle, startDevTrackedCycle } from './dev-quiescence';
import { computeCodeBlockSentinelHash } from './render-sentinel-store';
import type { VaultQueryResult } from './vault-query-runner';

export { commitWithRenderSentinel };

export interface CodeBlockMountHandle {
	readonly source: string;
	readonly el: HTMLElement;
	readonly ctx: MarkdownPostProcessorContext;
	readonly plugin: RhizomePlugin;
	readonly outerChild: MarkdownRenderChild;
	readonly outerSignal: AbortSignal;
	getSourcePath(): string;
	getGeneration(): number;
	isCurrent(generation: number, cycleSignal: AbortSignal): boolean;
	syncCapabilityPill(): void;
}

export interface CodeBlockCycleSpec {
	readonly parsed: ParsedRhizomeTemplate;
	readonly pass15Queries: readonly ExtractedQueryBlock[];
	readonly hasLoopTag: boolean;
	readonly fromPath: string | null;
	readonly folderConfig: TemplateFolderConfig;
	readonly isTemplatePreview: boolean;
	readonly sentinelHash: string;
	readonly cycleSignal: AbortSignal;
}

export interface CodeBlockPass1FailureParams {
	readonly parsed: ParsedRhizomeTemplate;
	readonly fromPath: string | null;
	readonly folderConfig: TemplateFolderConfig;
	readonly isTemplatePreview: boolean;
	readonly referenceTimeMs: number;
	readonly parseDurationMs: number;
	readonly generation: number;
	readonly cycleSignal: AbortSignal;
}

export interface CodeBlockPass2Run {
	readonly kind: 'initial' | 'update';
	readonly payload: VaultQueryResult;
	readonly totalRecords: number;
	readonly referenceTimeMs: number;
	readonly generation: number;
	readonly devCycle: DevTrackedCycle | null;
	readonly hasLiveSubscribers: () => boolean;
	readonly lookupCachedByPayloadHash: (
		payload: VaultQueryResult,
		headingLevel: number,
	) => TemplateRenderResult | undefined;
}

export interface CodeBlockPass2Evaluation<TExtra> {
	readonly result: TemplateRenderResult;
	readonly extra: TExtra;
	readonly headingLevel: number;
	readonly liquidMs: number;
	readonly cacheHit?: 'payload' | undefined;
	readonly standbyShownOnLeader?: boolean | undefined;
}

export interface CodeBlockCommitRun<TExtra> {
	readonly kind: 'initial' | 'update';
	readonly payload: VaultQueryResult;
	readonly result: TemplateRenderResult;
	readonly extra: TExtra;
	readonly totalRecords: number;
	readonly parseMs: number;
	readonly liquidMs: number;
	readonly standbyAlreadyShown: boolean;
	readonly cacheHit?: 'remount' | 'payload' | 'coalesced' | undefined;
	readonly generation: number;
	readonly devCycle: DevTrackedCycle | null;
}

export interface CodeBlockFlavorStrategy<TExtra> {
	readonly logSource: 'template.render' | 'template.sample';
	readonly devLabelPrefix: 'codeblock' | 'sample';
	readonly extractRemountExtra: (
		extra: unknown,
	) => { readonly ok: true; readonly extra: TExtra } | null;
	readonly onRemountCacheHit?: ((stateRevision: number) => void) | undefined;
	readonly prepareQuarantineContainer: () => MarkdownRenderChild;
	readonly onQuarantineCommitted?: (() => void) | undefined;
	readonly renderPass1Failure: (params: CodeBlockPass1FailureParams) => Promise<void>;
	readonly evaluatePass2: (
		spec: CodeBlockCycleSpec,
		run: CodeBlockPass2Run,
	) => Promise<CodeBlockPass2Evaluation<TExtra> | null>;
	readonly commitEvaluated: (
		spec: CodeBlockCycleSpec,
		commit: CodeBlockCommitRun<TExtra>,
	) => Promise<void>;
	readonly onUnchangedPayload?:
		((spec: CodeBlockCycleSpec, stateRev: number) => void) | undefined;
}

/**
 * Shared reactive fence lifecycle controller (`Architecture and Code Health Specification.md` §3.3)
 * unifying `rhizome` and `rhizome-sample` mount/unmount `AbortController` generations, Pass-1
 * caching, crash-sentinel quarantine/retry, `isTemplatePreview` partitioning, `CodeBlockRenderCache`
 * hits/coalescing, and `ActiveQueryRoster` subscriptions behind {@link CodeBlockFlavorStrategy}.
 */
export async function mountReactiveCodeBlock<TExtra>(
	source: string,
	el: HTMLElement,
	ctx: MarkdownPostProcessorContext,
	plugin: RhizomePlugin,
	flavor: RhizomeCodeBlockFlavor,
	createStrategy: (mount: CodeBlockMountHandle) => CodeBlockFlavorStrategy<TExtra>,
): Promise<void> {
	if (guardOrMarkRhizomeBlock(el, source, flavor)) return;

	let currentSourcePath = typeof ctx.sourcePath === 'string' ? ctx.sourcePath : '';
	const outerChild = new MarkdownRenderChild(el);
	ctx.addChild(outerChild);
	const outerAbortController = new AbortController();
	let activeCycleController: AbortController | null = null;
	outerChild.register(() => {
		outerAbortController.abort();
		activeCycleController?.abort();
	});
	const syncPillForPath = createMountedCapabilityPillSyncer(
		plugin,
		el,
		outerChild,
		ctx,
		outerAbortController.signal,
	);
	const syncCapabilityPill = (): void => syncPillForPath(currentSourcePath);
	const onSourcePathRename = (newPath: string): void => {
		if (currentSourcePath.length > 0 && currentSourcePath !== newPath) {
			plugin.codeBlockRenderCache?.deleteForSourcePath(currentSourcePath);
		}
		currentSourcePath = newPath;
		syncCapabilityPill();
	};

	let renderGeneration = 0;
	const mount: CodeBlockMountHandle = {
		source,
		el,
		ctx,
		plugin,
		outerChild,
		outerSignal: outerAbortController.signal,
		getSourcePath: () => currentSourcePath,
		getGeneration: () => renderGeneration,
		isCurrent: (generation, cycleSignal) =>
			!outerAbortController.signal.aborted &&
			!cycleSignal.aborted &&
			generation === renderGeneration,
		syncCapabilityPill,
	};
	const strategy = createStrategy(mount);

	let runCycle!: () => Promise<void>;
	const runCycleImpl = async (devCycle: DevTrackedCycle | null): Promise<void> => {
		if (outerAbortController.signal.aborted) return;
		activeCycleController?.abort();
		const cycleController = new AbortController();
		activeCycleController = cycleController;
		const cycleSignal = cycleController.signal;

		const parseStartedAt = Date.now();
		const referenceTimeMs = parseStartedAt;
		const onReset = (): void => {
			if (outerAbortController.signal.aborted) return;
			cycleController.abort();
			void runCycle();
		};
		const folderConfig: TemplateFolderConfig = {
			rhizomeFolder: plugin.settings.rhizomeFolder,
			configDir: plugin.app.vault.configDir,
		};
		const templateRevision = plugin.activeQueryRoster?.templateRevision ?? 0;

		const pass1 = await resolveCodeBlockPass1({
			source,
			sourcePath: currentSourcePath,
			el,
			ctx,
			plugin,
			flavor,
			folderConfig,
			templateRevision,
			parseStartedAt,
		});
		if (outerAbortController.signal.aborted || cycleSignal.aborted) return;

		const { parsed, fromPath, parseDurationMs } = pass1;
		const isTemplatePreview =
			currentSourcePath.length > 0 &&
			fromPath === null &&
			isPathInTemplateFolders(currentSourcePath, folderConfig);

		if (hasFatalTemplateDiagnostics(parsed.env.diagnostics) || parsed.templates === null) {
			const generation = ++renderGeneration;
			await plugin.query(Object.freeze({}), {
				referenceTimeMs,
				signal: cycleSignal,
				onReset,
				onSourcePathRename,
				includeHostInHash: false,
				...(currentSourcePath.length > 0
					? {
							mountSourcePath: currentSourcePath,
							...(!isTemplatePreview ? { sourcePath: currentSourcePath } : {}),
						}
					: {}),
			});
			if (!mount.isCurrent(generation, cycleSignal)) return;
			await strategy.renderPass1Failure({
				parsed,
				fromPath,
				folderConfig,
				isTemplatePreview,
				referenceTimeMs,
				parseDurationMs,
				generation,
				cycleSignal,
			});
			if (mount.isCurrent(generation, cycleSignal)) syncCapabilityPill();
			return;
		}

		const sentinelHash = computeCodeBlockSentinelHash(
			currentSourcePath,
			source,
			parsed.env.fileSources,
			flavor,
			fromPath,
		);
		if (plugin.renderSentinelStore) {
			await plugin.renderSentinelStore.ensureHydrated();
			if (outerAbortController.signal.aborted || cycleSignal.aborted) return;
		}
		const quarantinedRecord = plugin.renderSentinelStore?.getQuarantined(sentinelHash);
		if (quarantinedRecord !== undefined) {
			const generation = ++renderGeneration;
			await renderQuarantinedCodeBlock({
				plugin,
				el,
				sourcePath: currentSourcePath,
				sentinelHash,
				quarantinedRecord,
				flavor,
				logSource: strategy.logSource,
				devLabelPrefix: strategy.devLabelPrefix,
				referenceTimeMs,
				outerSignal: outerAbortController.signal,
				cycleSignal,
				isGenerationCurrent: () => generation === renderGeneration,
				onReset,
				onSourcePathRename,
				onRetryRestart: () => {
					cycleController.abort();
					return runCycle();
				},
				prepareQuarantineContainer: () => strategy.prepareQuarantineContainer(),
				onQuarantineCommitted: () => {
					strategy.onQuarantineCommitted?.();
					syncCapabilityPill();
				},
			});
			return;
		}

		const queries = parsed.env.queries;
		const pass15Queries = isTemplatePreview
			? partitionNewNoteQueries(queries).staticQueries
			: queries;
		const effectiveReferencesHost = isTemplatePreview ? false : pass1.referencesHost;
		if (
			(queries.length > 0 ||
				effectiveReferencesHost ||
				pass1.referencesContent ||
				isTemplatePreview) &&
			typeof plugin.waitForVaultReady === 'function'
		) {
			await plugin.waitForVaultReady(cycleSignal);
			if (outerAbortController.signal.aborted || cycleSignal.aborted) return;
		}

		const spec: CodeBlockCycleSpec = {
			parsed,
			pass15Queries,
			hasLoopTag: pass1.hasLoopTag,
			fromPath,
			folderConfig,
			isTemplatePreview,
			sentinelHash,
			cycleSignal,
		};
		await runMountedCodeBlockPass2Phase({
			mount,
			strategy,
			flavor,
			spec,
			pass1,
			templateRevision,
			effectiveReferencesHost,
			referenceTimeMs,
			devCycle,
			nextGeneration: () => ++renderGeneration,
			onReset,
			onSourcePathRename,
			restartCycle: () => runCycle(),
		});
	};

	runCycle = (): Promise<void> => {
		if (__DEV__) {
			return (async () => {
				const dc = startDevTrackedCycle(plugin.app, `${strategy.devLabelPrefix}.runCycle`);
				try {
					await runCycleImpl(dc);
				} finally {
					dc.finish();
				}
			})();
		}
		return runCycleImpl(null);
	};

	await runCycle();
}
