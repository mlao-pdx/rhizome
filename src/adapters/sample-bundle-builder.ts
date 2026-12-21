import type { NormalizedDocument } from '@core/search';
import {
	buildUncertainSampleSkewBanner,
	type ExtractedQueryBlock,
	isQueryDiagnosticCode,
	type ParsedRhizomeTemplate,
	type QuerySampleMetrics,
	renderParsedRhizomeTemplate,
	RenderTelemetryCollector,
	sampleSingleLazyQuery,
	sampleStaticQueryBatch,
	type TemplateFolderConfig,
	type TemplateRenderResult,
	type TemplateRuntimeContext,
} from '@core/templates';
import {
	buildDynamicRuntimeContextWithConfig,
	buildNewNotePreviewRuntimeContext,
} from './codeblock-lifecycle';
import type { CodeBlockMountHandle, CodeBlockPass2Evaluation } from './codeblock-mount-controller';
import { assembleExplainStackMarkdown } from './sample-explain-assembler';
import {
	buildSamplePreviewFailureCallout,
	composeSamplePreviewMarkdown,
	formatSampleHeaderSummary,
	synthesizeSimulatedFrontmatterMarkdown,
} from './sample-preview-callouts';
import type { SampleWorkbenchRenderBundle } from './sample-workbench-dom';
import type { VaultQueryResult } from './vault-query-runner';

export async function resolveSampleRuntimeContext(
	mount: CodeBlockMountHandle,
	referenceTimeMs: number,
	isTemplatePreview: boolean,
	folderConfig: TemplateFolderConfig,
): Promise<TemplateRuntimeContext> {
	const base = isTemplatePreview
		? await buildNewNotePreviewRuntimeContext(
				mount.plugin,
				referenceTimeMs,
				mount.getSourcePath(),
				mount.ctx,
				mount.el,
				folderConfig,
			)
		: (
				await buildDynamicRuntimeContextWithConfig(
					mount.plugin,
					referenceTimeMs,
					mount.getSourcePath(),
					mount.ctx,
					mount.el,
				)
			).runtimeContext;
	const importSnapshot = mount.plugin.exportValueCache?.buildTemplateImportSnapshot();
	return importSnapshot !== undefined ? { ...base, importSnapshot } : base;
}

function countTemplateErrors(result: TemplateRenderResult): number {
	return result.diagnostics.filter(
		(d) => !isQueryDiagnosticCode(d.code) && d.severity === 'error',
	).length;
}

/**
 * Builds the `SampleWorkbenchRenderBundle` for a fatal Pass-1 template or opening-fence error.
 */
export async function buildSamplePass1FailureBundle(
	mount: CodeBlockMountHandle,
	params: {
		readonly parsed: ParsedRhizomeTemplate;
		readonly fromPath: string | null;
		readonly folderConfig: TemplateFolderConfig;
		readonly isTemplatePreview: boolean;
		readonly referenceTimeMs: number;
	},
): Promise<SampleWorkbenchRenderBundle> {
	const runtimeCtx = await resolveSampleRuntimeContext(
		mount,
		params.referenceTimeMs,
		params.isTemplatePreview,
		params.folderConfig,
	);
	const errorResult = await renderParsedRhizomeTemplate(
		mount.source,
		params.parsed,
		Object.freeze({}),
		runtimeCtx,
		undefined,
		{ allowFailedQueries: true },
	);
	const telemetry = new RenderTelemetryCollector();
	const emptyMetrics = new Map<string, QuerySampleMetrics>();
	const emptyLazyHosts = new Map<string, NormalizedDocument | null>();
	const assembled = assembleExplainStackMarkdown({
		plugin: mount.plugin,
		source: mount.source,
		sourcePath: mount.getSourcePath(),
		parsed: params.parsed,
		renderResult: errorResult,
		runtimeCtx,
		folderConfig: params.folderConfig,
		isNewNoteMode: params.isTemplatePreview,
		metricsByName: emptyMetrics,
		lazyHostDocsByName: emptyLazyHosts,
		telemetry,
		stagedYamlChars: 0,
		pinnedFromPath: params.fromPath,
	});

	return {
		headerSummary: formatSampleHeaderSummary({
			pass1Failed: true,
			pass2Failed: false,
			templateErrorCount: countTemplateErrors(errorResult),
			totalQueries: params.parsed.env.queries.length,
			isTemplatePreview: params.isTemplatePreview,
			metricsByName: emptyMetrics,
			failedQueryCount: assembled.failedQueryCount,
		}),
		targetPathPill: null,
		tabModePill: null,
		fromPathPill: params.fromPath,
		previewMarkdown: buildSamplePreviewFailureCallout(
			errorResult.diagnostics,
			params.parsed.env.fileLineOffsets,
		),
		explainMarkdown: assembled.explainMarkdown,
		queriedKeysUnion: assembled.queriedKeysUnion,
		unassignedExpectations: assembled.unassignedExpectations,
		coercionDigest: assembled.coercionDigest,
		metricsByName: emptyMetrics,
		lazyHostDocsByName: emptyLazyHosts,
		telemetry,
		stagedYamlChars: 0,
	};
}

/**
 * Executes two-phase `rhizome-sample` query sampling, Pass-2 rendering with per-AST-node
 * telemetry, simulated frontmatter synthesis, and Explain Stack assembly.
 */
export async function evaluateSamplePass2Workbench(
	mount: CodeBlockMountHandle,
	params: {
		readonly parsed: ParsedRhizomeTemplate;
		readonly pass15Queries: readonly ExtractedQueryBlock[];
		readonly payload: VaultQueryResult;
		readonly fromPath: string | null;
		readonly folderConfig: TemplateFolderConfig;
		readonly isTemplatePreview: boolean;
		readonly referenceTimeMs: number;
	},
): Promise<CodeBlockPass2Evaluation<SampleWorkbenchRenderBundle>> {
	const runtimeCtx = await resolveSampleRuntimeContext(
		mount,
		params.referenceTimeMs,
		params.isTemplatePreview,
		params.folderConfig,
	);
	const staticSample = sampleStaticQueryBatch(
		params.pass15Queries,
		params.payload,
		runtimeCtx,
		params.parsed.env.fileLineOffsets,
	);
	const combinedMetrics = new Map<string, QuerySampleMetrics>(staticSample.metricsByName);
	const lazyHostDocs = new Map<string, NormalizedDocument | null>();
	const telemetry = new RenderTelemetryCollector();

	const liquidStartedAt = Date.now();
	const pass2Res = await renderParsedRhizomeTemplate(
		mount.source,
		params.parsed,
		params.payload,
		runtimeCtx,
		params.isTemplatePreview
			? (lazyMap, lazyOpts) =>
					mount.plugin.query(lazyMap, {
						referenceTimeMs: params.referenceTimeMs,
						...(lazyOpts?.hostDoc !== undefined ? { hostDoc: lazyOpts.hostDoc } : {}),
						...(lazyOpts?.priorQueryPaths !== undefined
							? { priorQueryPaths: lazyOpts.priorQueryPaths }
							: {}),
					})
			: undefined,
		{
			allowFailedQueries: true,
			effectiveStaticPayload: staticSample.sampledPayload,
			precomputedStaticCalloutsMarkdown: staticSample.calloutsMarkdown,
			telemetry,
			transformLazyRows: (qBlock, rawRows, lazyOpts) => {
				lazyHostDocs.set(qBlock.name, lazyOpts.hostDoc ?? null);
				const sampledLazy = sampleSingleLazyQuery(
					qBlock,
					rawRows,
					staticSample.linkedPaths,
					runtimeCtx,
					params.parsed.env.fileLineOffsets,
				);
				combinedMetrics.set(qBlock.name, sampledLazy.metrics);
				return {
					effectiveRows: sampledLazy.effectiveRows,
					calloutMarkdown: sampledLazy.calloutMarkdown,
				};
			},
		},
	);
	const liquidMs = Math.max(0, Date.now() - liquidStartedAt);

	const { effectiveResult, frontmatterCalloutMarkdown, stagedYamlChars } =
		synthesizeSimulatedFrontmatterMarkdown(
			mount.source,
			params.parsed,
			pass2Res,
			params.isTemplatePreview,
		);
	const skewBanner = effectiveResult.ok
		? buildUncertainSampleSkewBanner(mount.source, effectiveResult.markdown, combinedMetrics)
		: '';
	const previewMarkdown = composeSamplePreviewMarkdown(
		effectiveResult,
		frontmatterCalloutMarkdown,
		params.parsed.env.fileLineOffsets,
		skewBanner,
	);
	const assembled = assembleExplainStackMarkdown({
		plugin: mount.plugin,
		source: mount.source,
		sourcePath: mount.getSourcePath(),
		parsed: params.parsed,
		renderResult: effectiveResult,
		runtimeCtx,
		folderConfig: params.folderConfig,
		isNewNoteMode: params.isTemplatePreview,
		metricsByName: combinedMetrics,
		lazyHostDocsByName: lazyHostDocs,
		telemetry,
		stagedYamlChars,
		pinnedFromPath: params.fromPath,
	});

	const bundle: SampleWorkbenchRenderBundle = {
		headerSummary: formatSampleHeaderSummary({
			pass1Failed: false,
			pass2Failed: !effectiveResult.ok,
			templateErrorCount: !effectiveResult.ok ? countTemplateErrors(effectiveResult) : 0,
			totalQueries: params.parsed.env.queries.length,
			isTemplatePreview: params.isTemplatePreview,
			metricsByName: combinedMetrics,
			failedQueryCount: assembled.failedQueryCount,
		}),
		targetPathPill:
			params.isTemplatePreview && effectiveResult.ok
				? (effectiveResult.targetPath ?? null)
				: null,
		tabModePill:
			params.isTemplatePreview && effectiveResult.ok
				? (effectiveResult.tabMode ?? 'background')
				: null,
		fromPathPill: params.fromPath,
		previewMarkdown,
		explainMarkdown: assembled.explainMarkdown,
		queriedKeysUnion: assembled.queriedKeysUnion,
		unassignedExpectations: assembled.unassignedExpectations,
		coercionDigest: assembled.coercionDigest,
		metricsByName: combinedMetrics,
		lazyHostDocsByName: lazyHostDocs,
		telemetry,
		stagedYamlChars,
	};

	return {
		result: effectiveResult,
		extra: bundle,
		headingLevel: runtimeCtx.headingLevel ?? 0,
		liquidMs,
	};
}
