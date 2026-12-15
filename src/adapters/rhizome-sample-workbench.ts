import type { MarkdownPostProcessorContext } from 'obsidian';
import type { TemplateRenderResult } from '@core/templates';
import type RhizomePlugin from '../main';
import {
	type CodeBlockFlavorStrategy,
	type CodeBlockMountHandle,
	commitWithRenderSentinel,
	mountReactiveCodeBlock,
} from './codeblock-mount-controller';
import { measureMarkdownOutput } from './codeblock-render-cache';
import { trackDevPromise } from './dev-quiescence';
import { markSensitive } from './logger-format';
import {
	buildSamplePass1FailureBundle,
	evaluateSamplePass2Workbench,
	resolveSampleRuntimeContext,
} from './sample-bundle-builder';
import {
	assembleExplainStackMarkdown,
	computeCoercionDiagnosticsDigest,
	createVaultCoercionIterable,
} from './sample-explain-assembler';
import {
	createSampleWorkbenchDomView,
	isSampleWorkbenchRenderBundle,
	type SampleWorkbenchRenderBundle,
} from './sample-workbench-dom';

function createSampleWorkbenchStrategy(
	mount: CodeBlockMountHandle,
): CodeBlockFlavorStrategy<SampleWorkbenchRenderBundle> {
	const domView = createSampleWorkbenchDomView(mount);
	let activeBundle: SampleWorkbenchRenderBundle | null = null;
	let activeResult: TemplateRenderResult | null = null;
	let lastCheckedCoercionStateRev = -1;
	let inFlightCoercionStateRev = -1;

	return {
		logSource: 'template.sample',
		devLabelPrefix: 'sample',
		extractRemountExtra: (extra) =>
			isSampleWorkbenchRenderBundle(extra) ? { ok: true, extra } : null,
		onRemountCacheHit: (stateRevision) => {
			lastCheckedCoercionStateRev = stateRevision;
		},
		prepareQuarantineContainer: () => {
			activeBundle = null;
			activeResult = null;
			lastCheckedCoercionStateRev = -1;
			inFlightCoercionStateRev = -1;
			return domView.prepareQuarantineContainer();
		},
		renderPass1Failure: async (params) => {
			const bundle = await buildSamplePass1FailureBundle(mount, params);
			await domView.renderWorkbenchDom(bundle, params.generation, params.cycleSignal);
		},
		evaluatePass2: async (spec, run) => {
			if (run.kind === 'initial') {
				lastCheckedCoercionStateRev = -1;
				inFlightCoercionStateRev = -1;
			}
			return evaluateSamplePass2Workbench(mount, {
				parsed: spec.parsed,
				pass15Queries: spec.pass15Queries,
				payload: run.payload,
				fromPath: spec.fromPath,
				folderConfig: spec.folderConfig,
				isTemplatePreview: spec.isTemplatePreview,
				referenceTimeMs: run.referenceTimeMs,
			});
		},
		commitEvaluated: async (spec, commit) => {
			const outputMetrics = measureMarkdownOutput(
				`${commit.extra.previewMarkdown}\n${commit.extra.explainMarkdown}`,
			);
			const committed = await commitWithRenderSentinel({
				plugin: mount.plugin,
				el: mount.el,
				sentinelHash: spec.sentinelHash,
				resultOk: commit.result.ok,
				outputMetrics,
				totalRecords: commit.totalRecords,
				parseMs: commit.parseMs,
				liquidMs: commit.liquidMs,
				outerSignal: mount.outerSignal,
				cycleSignal: spec.cycleSignal,
				isGenerationCurrent: () => commit.generation === mount.getGeneration(),
				renderToDom: () =>
					domView.renderWorkbenchDom(commit.extra, commit.generation, spec.cycleSignal),
			});
			if (committed === null) return;
			activeResult = commit.result;
			activeBundle = commit.extra;
		},
		onUnchangedPayload: (spec, stateRev) => {
			if (
				stateRev === lastCheckedCoercionStateRev ||
				stateRev === inFlightCoercionStateRev ||
				activeBundle === null ||
				activeResult === null ||
				(activeBundle.queriedKeysUnion.size === 0 &&
					activeBundle.unassignedExpectations.length === 0) ||
				!domView.hasActiveExplainContainer()
			) {
				return;
			}
			inFlightCoercionStateRev = stateRev;
			const snapshotBundle = activeBundle;
			const snapshotResult = activeResult;
			const snapshotGen = mount.getGeneration();
			const refreshPromise = (async () => {
				try {
					const effCtx = await resolveSampleRuntimeContext(
						mount,
						Date.now(),
						spec.isTemplatePreview,
						spec.folderConfig,
					);
					if (
						!mount.isCurrent(snapshotGen, spec.cycleSignal) ||
						!domView.hasActiveExplainContainer()
					) {
						return;
					}
					const resolvedConfig = effCtx.resolvedConfig!;
					const referenceTimeMs = effCtx.referenceTimeMs ?? Date.now();
					const coerceDocs = createVaultCoercionIterable(mount.plugin, resolvedConfig);
					const nextDigest = computeCoercionDiagnosticsDigest(
						mount.plugin,
						snapshotBundle.queriedKeysUnion,
						snapshotBundle.unassignedExpectations,
						resolvedConfig,
						referenceTimeMs,
						coerceDocs,
					);
					if (nextDigest === snapshotBundle.coercionDigest) {
						if (mount.isCurrent(snapshotGen, spec.cycleSignal)) {
							lastCheckedCoercionStateRev = stateRev;
						}
						return;
					}

					const rebuilt = assembleExplainStackMarkdown({
						plugin: mount.plugin,
						source: mount.source,
						sourcePath: mount.getSourcePath(),
						parsed: spec.parsed,
						renderResult: snapshotResult,
						runtimeCtx: effCtx,
						folderConfig: spec.folderConfig,
						isNewNoteMode: spec.isTemplatePreview,
						metricsByName: snapshotBundle.metricsByName,
						lazyHostDocsByName: snapshotBundle.lazyHostDocsByName,
						coercionDocs: coerceDocs,
						telemetry: snapshotBundle.telemetry,
						stagedYamlChars: snapshotBundle.stagedYamlChars,
						pinnedFromPath: spec.fromPath,
					});
					if (
						!mount.isCurrent(snapshotGen, spec.cycleSignal) ||
						!domView.hasActiveExplainContainer()
					) {
						return;
					}
					activeBundle = {
						...snapshotBundle,
						explainMarkdown: rebuilt.explainMarkdown,
						unassignedExpectations: rebuilt.unassignedExpectations,
						coercionDigest: rebuilt.coercionDigest,
					};
					await domView.refreshExplainStackOnly(
						rebuilt.explainMarkdown,
						snapshotGen,
						spec.cycleSignal,
					);
					if (mount.isCurrent(snapshotGen, spec.cycleSignal)) {
						lastCheckedCoercionStateRev = stateRev;
					}
				} catch (err) {
					mount.plugin.loggerAdapter?.log(
						'warn',
						`Sample explain coercion refresh failed: ${markSensitive(String(err))}`,
						{ source: 'template.sample' },
					);
				} finally {
					if (inFlightCoercionStateRev === stateRev) {
						inFlightCoercionStateRev = -1;
					}
				}
			})();
			if (__DEV__) {
				void trackDevPromise(
					mount.plugin.app,
					refreshPromise,
					'sample.explainCoercionRefresh',
				);
			} else {
				void refreshPromise;
			}
		},
	};
}

/**
 * Processes a fenced `rhizome-sample` Markdown codeblock, rendering the two-region
 * Sample Preview + Explain Stack workbench with deterministic two-phase Referential
 * Integrity sampling, per-AST-node output telemetry, and live vault coercion reactivity.
 */
export async function processRhizomeSampleCodeBlock(
	source: string,
	el: HTMLElement,
	ctx: MarkdownPostProcessorContext,
	plugin: RhizomePlugin,
): Promise<void> {
	await mountReactiveCodeBlock(
		source,
		el,
		ctx,
		plugin,
		'rhizome-sample',
		createSampleWorkbenchStrategy,
	);
}
