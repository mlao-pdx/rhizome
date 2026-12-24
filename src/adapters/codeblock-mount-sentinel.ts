import {
	type MarkdownPostProcessorContext,
	type MarkdownRenderChild,
	MarkdownRenderer,
} from 'obsidian';
import {
	hasFatalTemplateDiagnostics,
	parsedTemplateHasLoopTag,
	parsedTemplateReferencesContent,
	parsedTemplateReferencesHost,
	parsedTemplateReferencesLocations,
	parsedTemplateReferencesMentions,
	parsedTemplateReferencesProse,
	parsedTemplateReferencesSpatialTopology,
	parsedTemplateReferencesTreeOrder,
	type ParsedRhizomeTemplate,
	parseRhizomeTemplatePass1Async,
	type RhizomeCodeBlockFlavor,
	type TemplateFolderConfig,
} from '@core/templates';
import type RhizomePlugin from '../main';
import {
	appendQuarantineRetryButton,
	formatQuarantinedCalloutMarkdown,
	schedulePostRenderPaintCleanup,
} from './codeblock-callouts';
import { inspectMountedCodeBlockFence, readVaultTemplateNote } from './codeblock-lifecycle';
import {
	exceedsSentinelThreshold,
	type MarkdownOutputMetrics,
	measureMarkdownOutput,
} from './codeblock-render-cache';
import { trackDevPromise } from './dev-quiescence';
import { markSensitive } from './logger-format';
import type { PersistedRenderSentinelRecord } from './render-sentinel-idb';

export interface ResolvedCodeBlockPass1 {
	readonly parsed: ParsedRhizomeTemplate;
	readonly fromPath: string | null;
	readonly referencesHost: boolean;
	readonly hasLoopTag: boolean;
	readonly referencesLocations: boolean;
	readonly referencesTopology: boolean;
	readonly referencesContent: boolean;
	readonly referencesTreeOrder: boolean;
	readonly referencesProse: boolean;
	readonly referencesMentions: boolean;
	readonly parseDurationMs: number;
}

/**
 * Inspects the opening fence line, resolves or executes Pass-1 template parsing with
 * `CodeBlockRenderCache` deduplication, and merges any opening-fence syntax diagnostic.
 */
export async function resolveCodeBlockPass1(params: {
	readonly source: string;
	readonly sourcePath: string;
	readonly el: HTMLElement;
	readonly ctx: MarkdownPostProcessorContext;
	readonly plugin: RhizomePlugin;
	readonly flavor: RhizomeCodeBlockFlavor;
	readonly folderConfig: TemplateFolderConfig;
	readonly templateRevision: number;
	readonly parseStartedAt: number;
}): Promise<ResolvedCodeBlockPass1> {
	const { source, sourcePath, el, ctx, plugin, flavor, folderConfig, templateRevision } = params;
	const renderCache = plugin.codeBlockRenderCache;
	const { fromPath, fenceDiagnostic } = inspectMountedCodeBlockFence(
		ctx,
		el,
		flavor,
		plugin.app.vault.configDir,
	);

	const runPass1 = async () => {
		const p = await parseRhizomeTemplatePass1Async(
			source,
			folderConfig,
			(vaultRelativePath) => readVaultTemplateNote(plugin, vaultRelativePath),
			{
				...(fromPath !== null ? { fromPath } : {}),
				...(sourcePath.length > 0 ? { sourcePath } : {}),
				folderConfig,
			},
		);
		const refHost = parsedTemplateReferencesHost(source, p);
		const loopTag = parsedTemplateHasLoopTag(source, p);
		const refLocs = parsedTemplateReferencesLocations(source, p);
		const refTopo = parsedTemplateReferencesSpatialTopology(source, p);
		const refContent = parsedTemplateReferencesContent(source, p);
		const refTreeOrder = parsedTemplateReferencesTreeOrder(source, p);
		if (!hasFatalTemplateDiagnostics(p.env.diagnostics) && p.templates !== null) {
			renderCache?.setPass1(
				sourcePath,
				source,
				folderConfig,
				templateRevision,
				p,
				refHost,
				loopTag,
				refLocs,
				refTopo,
				fromPath,
				refContent,
				refTreeOrder,
			);
		}
		return {
			parsed: p,
			referencesHost: refHost,
			hasLoopTag: loopTag,
			referencesLocations: refLocs,
			referencesTopology: refTopo,
			referencesContent: refContent,
			referencesTreeOrder: refTreeOrder,
		};
	};

	const cached = renderCache?.getPass1(
		sourcePath,
		source,
		folderConfig,
		templateRevision,
		fromPath,
	);
	const base =
		cached !== undefined
			? {
					parsed: cached.parsed,
					referencesHost: cached.referencesHost,
					hasLoopTag:
						cached.hasLoopTag ?? parsedTemplateHasLoopTag(source, cached.parsed),
					referencesLocations:
						cached.referencesLocations ??
						parsedTemplateReferencesLocations(source, cached.parsed),
					referencesTopology:
						cached.referencesTopology ??
						parsedTemplateReferencesSpatialTopology(source, cached.parsed),
					referencesContent:
						cached.referencesContent ??
						parsedTemplateReferencesContent(source, cached.parsed),
					referencesTreeOrder:
						cached.referencesTreeOrder ??
						parsedTemplateReferencesTreeOrder(source, cached.parsed),
				}
			: await (renderCache
					? renderCache.getOrRunPass1(
							sourcePath,
							source,
							folderConfig,
							templateRevision,
							runPass1,
							fromPath,
						)
					: runPass1());
	const parseDurationMs =
		cached !== undefined ? 0 : Math.max(0, Date.now() - params.parseStartedAt);
	const referencesProse = parsedTemplateReferencesProse(source, base.parsed);
	const referencesMentions = parsedTemplateReferencesMentions(source, base.parsed);
	const parsed =
		fenceDiagnostic !== null
			? {
					...base.parsed,
					templates: null,
					env: {
						...base.parsed.env,
						diagnostics: [fenceDiagnostic, ...base.parsed.env.diagnostics],
					},
				}
			: base.parsed;

	return { ...base, referencesProse, referencesMentions, parsed, fromPath, parseDurationMs };
}

export interface QuarantineRenderParams {
	readonly plugin: RhizomePlugin;
	readonly el: HTMLElement;
	readonly sourcePath: string;
	readonly sentinelHash: string;
	readonly quarantinedRecord: PersistedRenderSentinelRecord;
	readonly flavor: RhizomeCodeBlockFlavor;
	readonly logSource: 'template.render' | 'template.sample';
	readonly devLabelPrefix: 'codeblock' | 'sample';
	readonly referenceTimeMs: number;
	readonly outerSignal: AbortSignal;
	readonly cycleSignal: AbortSignal;
	readonly isGenerationCurrent: () => boolean;
	readonly onReset: () => void;
	readonly onSourcePathRename: (newPath: string) => void;
	readonly onRetryRestart: () => Promise<void>;
	readonly prepareQuarantineContainer: () => MarkdownRenderChild;
	readonly onQuarantineCommitted?: (() => void) | undefined;
}

/**
 * Registers reset/rename roster hooks for a crash-quarantined codeblock, renders the
 * `[!danger]` quarantine callout with a **Retry** button, and promotes to probation on retry.
 */
export async function renderQuarantinedCodeBlock(params: QuarantineRenderParams): Promise<void> {
	const isStale = (): boolean =>
		params.outerSignal.aborted || params.cycleSignal.aborted || !params.isGenerationCurrent();

	params.plugin.activeQueryRoster?.register(
		Object.freeze({}),
		{
			referenceTimeMs: params.referenceTimeMs,
			signal: params.cycleSignal,
			onReset: params.onReset,
			onSourcePathRename: params.onSourcePathRename,
			includeHostInHash: false,
			...(params.sourcePath.length > 0 ? { sourcePath: params.sourcePath } : {}),
		},
		Object.freeze({}),
	);
	if (isStale()) return;

	const quarantineMarkdown = formatQuarantinedCalloutMarkdown(params.quarantinedRecord);
	const outputMetrics = measureMarkdownOutput(quarantineMarkdown);
	const qChild = params.prepareQuarantineContainer();
	await MarkdownRenderer.render(
		params.plugin.app,
		quarantineMarkdown,
		params.el,
		params.sourcePath,
		qChild,
	);
	if (isStale()) return;

	appendQuarantineRetryButton(params.el, qChild, () => {
		if (params.outerSignal.aborted) return;
		const retryPromise = (async () => {
			await params.plugin.renderSentinelStore?.promoteToProbation(params.sentinelHash);
			if (!params.outerSignal.aborted) {
				await params.onRetryRestart();
			}
		})();
		if (__DEV__) {
			void trackDevPromise(
				params.plugin.app,
				retryPromise,
				`${params.devLabelPrefix}.quarantineRetry`,
			);
		} else {
			void retryPromise;
		}
	});
	params.onQuarantineCommitted?.();
	params.plugin.loggerAdapter?.log(
		'warn',
		`Paused quarantined ${params.flavor} codeblock in ${markSensitive(params.sourcePath)}`,
		{
			source: params.logSource,
			quarantined: true,
			hash: params.sentinelHash,
			records: params.quarantinedRecord.records,
			outputChars: params.quarantinedRecord.outputChars,
			outputLines: params.quarantinedRecord.outputLines,
			renderedChars: outputMetrics.chars,
		},
	);
}

export interface SentinelCommitParams<TRenderOutcome> {
	readonly plugin: RhizomePlugin;
	readonly el: HTMLElement;
	readonly sentinelHash: string;
	readonly resultOk: boolean;
	readonly outputMetrics: MarkdownOutputMetrics;
	readonly totalRecords: number;
	readonly parseMs: number;
	readonly liquidMs: number;
	readonly outerSignal: AbortSignal;
	readonly cycleSignal: AbortSignal;
	readonly isGenerationCurrent: () => boolean;
	readonly renderToDom: () => Promise<TRenderOutcome | null>;
}

/**
 * Wraps flavor DOM rendering in write-ahead `RenderSentinelStore` tracking (`markRunning`,
 * throw/abort rollback, post-paint `finishRunning`, and sub-threshold probation clearing).
 */
export async function commitWithRenderSentinel<TRenderOutcome>(
	params: SentinelCommitParams<TRenderOutcome>,
): Promise<TRenderOutcome | null> {
	const isStale = (): boolean =>
		params.outerSignal.aborted || params.cycleSignal.aborted || !params.isGenerationCurrent();
	if (isStale()) return null;

	const sentinelStore = params.plugin.renderSentinelStore;
	const shouldTrack = params.resultOk && exceedsSentinelThreshold(params.outputMetrics);
	const stats = {
		records: params.totalRecords,
		outputChars: params.outputMetrics.chars,
		outputLines: params.outputMetrics.lines,
	};

	if (sentinelStore && shouldTrack) {
		await sentinelStore.markRunning(params.sentinelHash, stats);
		if (isStale()) {
			void sentinelStore.finishRunning(params.sentinelHash, { committed: false });
			return null;
		}
	}

	const paintStartedAt = Date.now();
	let outcome: TRenderOutcome | null;
	try {
		outcome = await params.renderToDom();
	} catch (err) {
		if (sentinelStore && shouldTrack) {
			void sentinelStore.finishRunning(params.sentinelHash, { committed: false });
		}
		throw err;
	}

	if (sentinelStore && shouldTrack) {
		schedulePostRenderPaintCleanup(
			() => {
				const stillCurrent =
					outcome !== null && !params.outerSignal.aborted && !params.cycleSignal.aborted;
				if (stillCurrent) {
					const durationMs =
						params.parseMs + params.liquidMs + Math.max(0, Date.now() - paintStartedAt);
					void sentinelStore.finishRunning(params.sentinelHash, {
						committed: true,
						durationMs,
						stats,
					});
				} else {
					void sentinelStore.finishRunning(params.sentinelHash, { committed: false });
				}
			},
			params.el,
			params.plugin.app,
		);
	} else if (sentinelStore && outcome !== null) {
		void sentinelStore.clearProbationIfSubThreshold(params.sentinelHash);
	}

	return outcome;
}
