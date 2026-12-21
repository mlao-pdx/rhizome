import { type MarkdownPostProcessorContext, MarkdownRenderChild, MarkdownRenderer } from 'obsidian';
import {
	renderParsedRhizomeTemplate,
	resolveCodeBlockHeadingLevel,
	type RhizomeCodeBlockFlavor,
} from '@core/templates';
import type RhizomePlugin from '../main';
import {
	formatDynamicStandbyCallout,
	formatLargeRenderStandbyCallout,
	logCodeBlockRenderResult,
	type StandbyTrigger,
	yieldForBrowserPaint,
} from './codeblock-callouts';
import { appendCopyMarkdownButton, RHIZOME_STANDBY_ATTR } from './codeblock-dom-controls';
import {
	buildBaseRuntimeContext,
	buildDynamicRuntimeContextWithConfig,
	buildNewNotePreviewRuntimeContext,
} from './codeblock-lifecycle';
import {
	type CodeBlockFlavorStrategy,
	type CodeBlockMountHandle,
	commitWithRenderSentinel,
	mountReactiveCodeBlock,
} from './codeblock-mount-controller';
import {
	allExtractedQueriesExecutable,
	countExtractedQueryRecords,
	exceedsLargeMarkdownThreshold,
	exceedsSentinelThreshold,
	LARGE_MARKDOWN_CHAR_THRESHOLD,
	LARGE_MARKDOWN_LINE_THRESHOLD,
	LARGE_QUERY_RECORD_THRESHOLD,
	measureMarkdownOutput,
} from './codeblock-render-cache';
import type { DevTrackedCycle } from './dev-quiescence';
import { recordVisualCodeblockExports } from './export-consumer-helpers';
import { processRhizomeSampleCodeBlock } from './rhizome-sample-workbench';
import { hydrateUncertainInteractiveElements } from './uncertain-plot-hydration';

export {
	countExtractedQueryRecords,
	exceedsLargeMarkdownThreshold,
	exceedsSentinelThreshold,
	formatDynamicStandbyCallout,
	formatLargeRenderStandbyCallout,
	LARGE_MARKDOWN_CHAR_THRESHOLD,
	LARGE_MARKDOWN_LINE_THRESHOLD,
	LARGE_QUERY_RECORD_THRESHOLD,
	measureMarkdownOutput,
	resolveCodeBlockHeadingLevel,
};

function createRhizomeFlavorStrategy(
	mount: CodeBlockMountHandle,
): CodeBlockFlavorStrategy<undefined> {
	let activeRenderChild: MarkdownRenderChild | null = null;
	let hasCommittedRender = false;
	let lastCommittedMarkdown: string | null = null;

	const resetContainerAndAttachChild = (): MarkdownRenderChild => {
		if (activeRenderChild !== null) mount.outerChild.removeChild(activeRenderChild);
		mount.el.removeAttribute(RHIZOME_STANDBY_ATTR);
		mount.el.empty();
		const renderChild = new MarkdownRenderChild(mount.el);
		activeRenderChild = renderChild;
		mount.outerChild.addChild(renderChild);
		return renderChild;
	};

	const renderIntoContainer = async (
		markdown: string,
		generation: number,
		cycleSignal: AbortSignal,
	) => {
		if (!mount.isCurrent(generation, cycleSignal)) return null;
		const renderChild = resetContainerAndAttachChild();
		const srcPath = mount.getSourcePath();
		const startedAt = Date.now();
		await MarkdownRenderer.render(mount.plugin.app, markdown, mount.el, srcPath, renderChild);
		hydrateUncertainInteractiveElements(mount.el, renderChild, mount.plugin.app, srcPath);
		const markdownRenderMs = Math.max(0, Date.now() - startedAt);
		return mount.isCurrent(generation, cycleSignal) ? { markdownRenderMs, renderChild } : null;
	};

	const showStandbyCalloutAndYield = async (
		trigger: StandbyTrigger,
		generation: number,
		cycleSignal: AbortSignal,
		devCycle: DevTrackedCycle | null,
	): Promise<boolean> => {
		const rendered = await renderIntoContainer(
			formatDynamicStandbyCallout(trigger),
			generation,
			cycleSignal,
		);
		if (rendered === null) return false;
		mount.el.setAttribute(RHIZOME_STANDBY_ATTR, 'true');
		await yieldForBrowserPaint(mount.outerSignal, cycleSignal);
		if (__DEV__ && devCycle) await devCycle.awaitStandbyIfHeld(mount.outerSignal, cycleSignal);
		return mount.isCurrent(generation, cycleSignal);
	};

	return {
		logSource: 'template.render',
		devLabelPrefix: 'codeblock',
		extractRemountExtra: () => ({ ok: true, extra: undefined }),
		prepareQuarantineContainer: () => {
			lastCommittedMarkdown = null;
			return resetContainerAndAttachChild();
		},
		onQuarantineCommitted: () => {
			hasCommittedRender = true;
		},
		renderPass1Failure: async (params) => {
			const { runtimeContext } = await buildDynamicRuntimeContextWithConfig(
				mount.plugin,
				params.referenceTimeMs,
				mount.getSourcePath(),
				mount.ctx,
				mount.el,
			);
			const renderStartedAt = Date.now();
			const errorResult = await renderParsedRhizomeTemplate(
				mount.source,
				params.parsed,
				Object.freeze({}),
				runtimeContext,
			);
			if (!mount.isCurrent(params.generation, params.cycleSignal)) return;
			const liquidMs = Math.max(0, Date.now() - renderStartedAt);
			const outputMetrics = measureMarkdownOutput(errorResult.markdown);
			const rendered = await renderIntoContainer(
				errorResult.markdown,
				params.generation,
				params.cycleSignal,
			);
			if (rendered === null) return;
			hasCommittedRender = true;
			lastCommittedMarkdown = errorResult.markdown;
			logCodeBlockRenderResult(
				mount.plugin.loggerAdapter,
				mount.getSourcePath(),
				errorResult,
				{
					parseMs: params.parseDurationMs,
					liquidMs,
					markdownRenderMs: rendered.markdownRenderMs,
					records: 0,
					outputChars: outputMetrics.chars,
					outputLines: outputMetrics.lines,
				},
			);
		},
		evaluatePass2: async (spec, run) => {
			const allExecutable =
				!spec.isTemplatePreview && allExtractedQueriesExecutable(spec.parsed, run.payload);
			const sourcePath = mount.getSourcePath();
			const baseCtx = spec.isTemplatePreview
				? await buildNewNotePreviewRuntimeContext(
						mount.plugin,
						run.referenceTimeMs,
						sourcePath,
						mount.ctx,
						mount.el,
						spec.folderConfig,
					)
				: allExecutable
					? buildBaseRuntimeContext(
							mount.plugin,
							run.referenceTimeMs,
							sourcePath,
							mount.ctx,
							mount.el,
						)
					: (
							await buildDynamicRuntimeContextWithConfig(
								mount.plugin,
								run.referenceTimeMs,
								sourcePath,
								mount.ctx,
								mount.el,
							)
						).runtimeContext;
			const importSnapshot = mount.plugin.exportValueCache?.buildTemplateImportSnapshot();
			const runtimeCtx =
				importSnapshot !== undefined ? { ...baseCtx, importSnapshot } : baseCtx;
			const headingLevel = runtimeCtx.headingLevel ?? 0;

			let standbyShownOnLeader = false;
			if (run.kind === 'initial') {
				const cachedByPayload = run.lookupCachedByPayloadHash(run.payload, headingLevel);
				if (cachedByPayload !== undefined) {
					return {
						result: cachedByPayload,
						extra: undefined,
						headingLevel,
						liquidMs: 0,
						cacheHit: 'payload',
						standbyShownOnLeader: false,
					};
				}
				if (
					!hasCommittedRender &&
					spec.hasLoopTag &&
					run.totalRecords >= LARGE_QUERY_RECORD_THRESHOLD &&
					mount.isCurrent(run.generation, spec.cycleSignal)
				) {
					standbyShownOnLeader = await showStandbyCalloutAndYield(
						{ kind: 'records', totalRecords: run.totalRecords },
						run.generation,
						spec.cycleSignal,
						run.devCycle,
					);
				}
				if (!run.hasLiveSubscribers()) return null;
			}

			const renderStartedAt = Date.now();
			const result = await renderParsedRhizomeTemplate(
				mount.source,
				spec.parsed,
				run.payload,
				runtimeCtx,
				spec.isTemplatePreview
					? (lazyMap, lazyOpts) =>
							mount.plugin.query(lazyMap, {
								referenceTimeMs: run.referenceTimeMs,
								...(lazyOpts?.hostDoc !== undefined
									? { hostDoc: lazyOpts.hostDoc }
									: {}),
								...(lazyOpts?.priorQueryPaths !== undefined
									? { priorQueryPaths: lazyOpts.priorQueryPaths }
									: {}),
							})
					: undefined,
				allExecutable ? { staticQueriesPrevalidated: true } : undefined,
			);
			recordVisualCodeblockExports(
				mount.plugin,
				sourcePath,
				mount.source,
				mount.ctx,
				mount.el,
				spec.parsed,
				result,
				spec.isTemplatePreview,
			);
			return {
				result,
				extra: undefined,
				headingLevel,
				liquidMs: Math.max(0, Date.now() - renderStartedAt),
				standbyShownOnLeader,
			};
		},
		commitEvaluated: async (spec, commit) => {
			if (
				commit.kind === 'update' &&
				hasCommittedRender &&
				commit.result.markdown === lastCommittedMarkdown
			) {
				return;
			}
			const outputMetrics = measureMarkdownOutput(commit.result.markdown);
			let standbyShown = commit.standbyAlreadyShown;
			if (
				!hasCommittedRender &&
				!standbyShown &&
				commit.result.ok &&
				exceedsLargeMarkdownThreshold(outputMetrics)
			) {
				const ok = await showStandbyCalloutAndYield(
					{ kind: 'output', metrics: outputMetrics },
					commit.generation,
					spec.cycleSignal,
					commit.devCycle,
				);
				if (!ok) return;
				standbyShown = true;
			}

			const rendered = await commitWithRenderSentinel({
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
					renderIntoContainer(
						commit.result.markdown,
						commit.generation,
						spec.cycleSignal,
					),
			});
			if (rendered === null) return;

			hasCommittedRender = true;
			lastCommittedMarkdown = commit.result.markdown;
			if (commit.result.ok && commit.result.markdown.trim().length > 0) {
				appendCopyMarkdownButton(
					mount.el,
					rendered.renderChild,
					() => lastCommittedMarkdown ?? commit.result.markdown,
				);
			}
			logCodeBlockRenderResult(
				mount.plugin.loggerAdapter,
				mount.getSourcePath(),
				commit.result,
				{
					parseMs: commit.parseMs,
					liquidMs: commit.liquidMs,
					markdownRenderMs: rendered.markdownRenderMs,
					records: commit.totalRecords,
					outputChars: outputMetrics.chars,
					outputLines: outputMetrics.lines,
					standbyShown,
					cacheHit: commit.cacheHit,
				},
			);
		},
	};
}

/**
 * Processes a fenced `rhizome` or `rhizome-sample` Markdown codeblock. When `flavor` is
 * `'rhizome-sample'`, delegates to the two-region `rhizome-sample` Authoring & Diagnostics
 * Workbench; otherwise executes the production `rhizome` render pipeline.
 */
export async function processRhizomeCodeBlock(
	source: string,
	el: HTMLElement,
	ctx: MarkdownPostProcessorContext,
	plugin: RhizomePlugin,
	flavor: RhizomeCodeBlockFlavor = 'rhizome',
): Promise<void> {
	if (flavor === 'rhizome-sample') {
		await processRhizomeSampleCodeBlock(source, el, ctx, plugin);
		return;
	}
	await mountReactiveCodeBlock(source, el, ctx, plugin, 'rhizome', createRhizomeFlavorStrategy);
}
