import {
	createRhizomeLiquidInstance,
	type ParsedRhizomeTemplate,
	type Pass1ParseOptions,
} from './liquid-factory';
import { analyzeExtractedQueryErrorsByName, flattenQueryErrors } from './query-diagnostics';
import { partitionNewNoteQueries } from './query-partitioner';
import { resolveTemplateRenderBudget } from './render-limits';
import { HOST_QUERY_KEY } from './template-context';
import {
	extractLiquidErrorDiagnostic,
	formatOffsetCaretSnippet,
	formatTemplateDiagnosticsMarkdown,
	hasFatalTemplateDiagnostics,
	resolveFileLineOffset,
} from './template-error-formatting';
import { isDynamicVirtualHostContext } from './template-one-time-globals';
import {
	parseRhizomeTemplatePass1,
	parseRhizomeTemplatePass1Async,
	parseRhizomeTemplatePass1ForAnalysis,
} from './template-pass1';
import { normalizeLookupCacheKey, parsedTemplateHasTargetTag } from './template-pass1-validators';
import {
	renderParsedRhizomeTemplate,
	type RenderParsedTemplateOptions,
} from './template-render-pass2';
import {
	inlineExpressionReferencesMentions,
	inlineExpressionReferencesProse,
	parsedTemplateReferencesMentions,
	parsedTemplateReferencesProse,
} from './template-plane2-inspection';
import {
	inlineExpressionReferencesTreeOrder,
	parsedTemplateHasLoopTag,
	parsedTemplateReferencesContent,
	parsedTemplateReferencesHost,
	parsedTemplateReferencesLocations,
	parsedTemplateReferencesSpatialTopology,
	parsedTemplateReferencesTreeOrder,
} from './template-source-inspection';
import type {
	ExtractedQueryBlock,
	TemplateExecutionCallbacks,
	TemplateRenderResult,
} from './types';

export {
	createRhizomeLiquidInstance,
	extractLiquidErrorDiagnostic,
	formatOffsetCaretSnippet,
	formatTemplateDiagnosticsMarkdown,
	hasFatalTemplateDiagnostics,
	inlineExpressionReferencesMentions,
	inlineExpressionReferencesProse,
	inlineExpressionReferencesTreeOrder,
	normalizeLookupCacheKey,
	type ParsedRhizomeTemplate,
	parsedTemplateHasLoopTag,
	parsedTemplateHasTargetTag,
	parsedTemplateReferencesContent,
	parsedTemplateReferencesHost,
	parsedTemplateReferencesLocations,
	parsedTemplateReferencesMentions,
	parsedTemplateReferencesProse,
	parsedTemplateReferencesSpatialTopology,
	parsedTemplateReferencesTreeOrder,
	parseRhizomeTemplatePass1,
	parseRhizomeTemplatePass1Async,
	parseRhizomeTemplatePass1ForAnalysis,
	type Pass1ParseOptions,
	renderParsedRhizomeTemplate,
	type RenderParsedTemplateOptions,
	resolveFileLineOffset,
};

/**
 * Executes Pass 1.5 (static queries) and Pass 2 (rendering) on an already Pass-1-parsed
 * {@link ParsedRhizomeTemplate}.
 */
export async function renderPreparsedRhizomeTemplate(
	source: string,
	parsed: ParsedRhizomeTemplate,
	callbacks: TemplateExecutionCallbacks,
): Promise<TemplateRenderResult> {
	const queries: readonly ExtractedQueryBlock[] = Object.freeze([...parsed.env.queries]);

	if (hasFatalTemplateDiagnostics(parsed.env.diagnostics) || parsed.templates === null) {
		const frozenDiags = Object.freeze([...parsed.env.diagnostics]);
		return Object.freeze({
			ok: false,
			markdown: formatTemplateDiagnosticsMarkdown(
				source,
				frozenDiags,
				parsed.env.fileSources,
				parsed.env.fileLineOffsets,
			),
			queries,
			diagnostics: frozenDiags,
		});
	}

	try {
		const hasPinnedFrom =
			callbacks.runtimeContext?.hostPinned === true ||
			(typeof callbacks.fromPath === 'string' && callbacks.fromPath.length > 0);
		const isNewNoteVirtualHost = isDynamicVirtualHostContext(
			callbacks.runtimeContext,
			hasPinnedFrom,
		);
		const pass15Queries = isNewNoteVirtualHost
			? partitionNewNoteQueries(queries).staticQueries
			: queries;

		if (pass15Queries.length > 0) {
			const queryErrorsByName = analyzeExtractedQueryErrorsByName(
				source,
				queries,
				parsed.env.fileSources,
				callbacks.runtimeContext,
			);
			const staticErrors = flattenQueryErrors(pass15Queries, queryErrorsByName);
			if (staticErrors.length > 0) {
				return Object.freeze({
					ok: false,
					markdown: formatTemplateDiagnosticsMarkdown(
						source,
						staticErrors,
						parsed.env.fileSources,
						parsed.env.fileLineOffsets,
					),
					queries,
					diagnostics: staticErrors,
				});
			}
		}

		const payload = Object.create(null) as Record<string, unknown[]>;
		const queryMap = Object.create(null) as Record<string, string>;
		for (const q of pass15Queries) {
			queryMap[q.name] = q.query;
		}
		const sourcePath =
			typeof callbacks.fromPath === 'string' && callbacks.fromPath.length > 0
				? callbacks.fromPath
				: callbacks.runtimeContext?.sourcePath;
		const hasSourcePath =
			!isNewNoteVirtualHost && typeof sourcePath === 'string' && sourcePath.length > 0;
		const hasQueries = Object.keys(queryMap).length > 0;

		if (typeof callbacks.resolveHost === 'function') {
			if (hasQueries) {
				const rawPayload = await callbacks.runQueries(Object.freeze(queryMap));
				if (rawPayload && typeof rawPayload === 'object')
					Object.assign(payload, rawPayload);
			}
			if (hasSourcePath) {
				const hostMatch = await callbacks.resolveHost(sourcePath);
				payload[HOST_QUERY_KEY] = hostMatch ? [hostMatch] : [];
			}
		} else if (hasQueries || hasSourcePath) {
			const rawPayload = await callbacks.runQueries(Object.freeze(queryMap));
			if (rawPayload && typeof rawPayload === 'object') Object.assign(payload, rawPayload);
		}

		const baseRuntimeCtx =
			hasPinnedFrom && callbacks.runtimeContext
				? { ...callbacks.runtimeContext, hostPinned: true }
				: callbacks.runtimeContext;
		const effectiveRuntimeContext =
			callbacks.folders !== undefined
				? {
						...baseRuntimeCtx,
						...(baseRuntimeCtx?.rhizomeFolder === undefined &&
						callbacks.folders.rhizomeFolder !== undefined
							? { rhizomeFolder: callbacks.folders.rhizomeFolder }
							: {}),
						...(baseRuntimeCtx?.configDir === undefined &&
						callbacks.folders.configDir !== undefined
							? { configDir: callbacks.folders.configDir }
							: {}),
					}
				: baseRuntimeCtx;

		return await renderParsedRhizomeTemplate(
			source,
			parsed,
			payload,
			effectiveRuntimeContext,
			isNewNoteVirtualHost
				? (qMap, lazyOpts) => callbacks.runQueries(qMap, lazyOpts)
				: undefined,
		);
	} catch (err: unknown) {
		const renderDiag = extractLiquidErrorDiagnostic(
			source,
			err,
			'TEMPLATE_RENDER_ERROR',
			'Verify the template expressions and filter arguments inside this codeblock.',
			parsed.env.fileSources,
			null,
			resolveTemplateRenderBudget(callbacks.runtimeContext),
		);
		const frozenDiags = Object.freeze([renderDiag]);
		return Object.freeze({
			ok: false,
			markdown: formatTemplateDiagnosticsMarkdown(
				source,
				frozenDiags,
				parsed.env.fileSources,
				parsed.env.fileLineOffsets,
			),
			queries,
			diagnostics: frozenDiags,
		});
	}
}

export async function renderRhizomeTemplate(
	source: string,
	callbacks: TemplateExecutionCallbacks,
): Promise<TemplateRenderResult> {
	const parsed = await parseRhizomeTemplatePass1Async(
		source,
		callbacks.folders,
		callbacks.readTemplateFile,
		{
			...(callbacks.fromPath !== undefined ? { fromPath: callbacks.fromPath } : {}),
			...(callbacks.runtimeContext?.sourcePath !== undefined
				? { sourcePath: callbacks.runtimeContext.sourcePath }
				: {}),
			...(callbacks.folders !== undefined ? { folderConfig: callbacks.folders } : {}),
		},
	);
	return renderPreparsedRhizomeTemplate(source, parsed, callbacks);
}
