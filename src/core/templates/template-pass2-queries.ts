import { Context } from 'liquidjs';
import type { ParsedRhizomeTemplate } from './liquid-factory';
import { applyQueryCutoffs } from './query-cutoff';
import {
	analyzeExtractedQueryErrorsByName,
	createOmittedQueryDiagnostic,
	flattenQueryErrors,
	MultiTemplateDiagnosticError,
} from './query-diagnostics';
import { extractMatchedDocumentPaths, partitionNewNoteQueries } from './query-partitioner';
import { resolveDynamicQueryCutoff } from './query-tag';
import type { RenderTelemetryCollector } from './render-limits';
import { buildRhizomeTemplateContext } from './template-context';
import { formatTemplateDiagnosticsMarkdown } from './template-error-formatting';
import { isDynamicVirtualHostContext } from './template-one-time-globals';
import type { LazyQueryExecutionResult } from './template-target-state';
import type {
	ExtractedQueryBlock,
	TemplateDiagnostic,
	TemplateLazyQueryOptions,
	TemplateRenderResult,
	TemplateRuntimeContext,
} from './types';

/**
 * Optional hooks and mode flags for `renderParsedRhizomeTemplate` used by `rhizome-sample`.
 */
export interface RenderParsedTemplateOptions {
	readonly allowFailedQueries?: boolean | undefined;
	readonly effectiveStaticPayload?: Readonly<Record<string, unknown[]>> | undefined;
	readonly precomputedStaticCalloutsMarkdown?: string | undefined;
	readonly transformLazyRows?:
		| ((
				queryBlock: ExtractedQueryBlock,
				rawRows: unknown[],
				lazyOptions: TemplateLazyQueryOptions,
		  ) => {
				readonly effectiveRows: unknown[];
				readonly calloutMarkdown: string;
		  })
		| undefined;
	readonly staticQueriesPrevalidated?: boolean | undefined;
	readonly telemetry?: RenderTelemetryCollector | undefined;
	readonly silentOutput?: boolean | undefined;
}

export interface PreparedPass2Queries {
	readonly ok: true;
	readonly effectivePayload: Readonly<Record<string, unknown[]>>;
	readonly calloutsMarkdown: string;
	readonly uncutQueryPaths: Map<string, readonly string[]>;
	readonly lazyQueryNames: ReadonlySet<string> | null;
	readonly createRunLazyQuery:
		| ((
				uncutQueryPaths: Map<string, readonly string[]>,
		  ) => (
				name: string,
				queryText: string,
				lazyOpts: TemplateLazyQueryOptions,
		  ) => Promise<LazyQueryExecutionResult>)
		| null;
}

export type PreparePass2Result =
	PreparedPass2Queries | { readonly ok: false; readonly failure: TemplateRenderResult };

export async function preparePass2Queries(
	source: string,
	parsed: ParsedRhizomeTemplate,
	queries: readonly ExtractedQueryBlock[],
	payload: Readonly<Record<string, unknown[]>>,
	runtimeContext?: TemplateRuntimeContext,
	lazyRunQueries?: (
		queries: Readonly<Record<string, string>>,
		lazyOptions?: TemplateLazyQueryOptions,
	) => Promise<Record<string, unknown[]>>,
	options?: RenderParsedTemplateOptions,
): Promise<PreparePass2Result> {
	const allowFailedQueries = options?.allowFailedQueries === true;
	const rawSafePayload: Readonly<Record<string, unknown[]>> =
		payload && typeof payload === 'object' ? payload : Object.freeze({});
	const isNewNoteLazyMode =
		isDynamicVirtualHostContext(runtimeContext, runtimeContext?.hostPinned === true) &&
		typeof lazyRunQueries === 'function';
	const partitioned = isNewNoteLazyMode ? partitionNewNoteQueries(queries) : null;
	const pass15Queries = partitioned ? partitioned.staticQueries : queries;
	const hasLazyQueries = Boolean(partitioned && partitioned.lazyQueryNames.size > 0);
	const skipStaticRecompile = options?.staticQueriesPrevalidated === true && !hasLazyQueries;

	const queryErrorsByName =
		!allowFailedQueries && !skipStaticRecompile && queries.length > 0
			? analyzeExtractedQueryErrorsByName(
					source,
					queries,
					parsed.env.fileSources,
					runtimeContext,
				)
			: null;

	if (!allowFailedQueries && queryErrorsByName !== null) {
		const staticErrors = flattenQueryErrors(pass15Queries, queryErrorsByName);
		if (staticErrors.length > 0) {
			return {
				ok: false,
				failure: Object.freeze({
					ok: false,
					markdown: formatTemplateDiagnosticsMarkdown(
						source,
						staticErrors,
						parsed.env.fileSources,
						parsed.env.fileLineOffsets,
					),
					queries,
					diagnostics: staticErrors,
				}),
			};
		}
		const omittedStaticDiags: TemplateDiagnostic[] = [];
		for (const q of pass15Queries) {
			if (!Object.prototype.hasOwnProperty.call(rawSafePayload, q.name)) {
				omittedStaticDiags.push(createOmittedQueryDiagnostic(q));
			}
		}
		if (omittedStaticDiags.length > 0) {
			const frozenOmitted = Object.freeze(omittedStaticDiags);
			return {
				ok: false,
				failure: Object.freeze({
					ok: false,
					markdown: formatTemplateDiagnosticsMarkdown(
						source,
						frozenOmitted,
						parsed.env.fileSources,
						parsed.env.fileLineOffsets,
					),
					queries,
					diagnostics: frozenOmitted,
				}),
			};
		}
	}

	const emptyFrozenRows: unknown[] = Object.freeze([]) as unknown as unknown[];
	let safePayload = rawSafePayload;
	if (allowFailedQueries && pass15Queries.length > 0) {
		let needsFallback = false;
		for (const q of pass15Queries) {
			if (!Object.prototype.hasOwnProperty.call(rawSafePayload, q.name)) {
				needsFallback = true;
				break;
			}
		}
		if (needsFallback) {
			const normalizedPayload = Object.assign(
				Object.create(null) as Record<string, unknown[]>,
				rawSafePayload,
			);
			for (const q of pass15Queries) {
				if (!Object.prototype.hasOwnProperty.call(normalizedPayload, q.name)) {
					normalizedPayload[q.name] = emptyFrozenRows;
				}
			}
			safePayload = Object.freeze(normalizedPayload);
		}
	}

	const uncutQueryPaths = new Map<string, readonly string[]>();
	for (const q of pass15Queries) {
		if (Object.prototype.hasOwnProperty.call(safePayload, q.name)) {
			uncutQueryPaths.set(q.name, extractMatchedDocumentPaths(safePayload[q.name]));
		}
	}

	let staticInputForLiquid = options?.effectiveStaticPayload ?? safePayload;
	if (allowFailedQueries && options?.effectiveStaticPayload && pass15Queries.length > 0) {
		const withFallbacks = Object.assign(
			Object.create(null) as Record<string, unknown[]>,
			options.effectiveStaticPayload,
		);
		for (const q of pass15Queries) {
			if (!Object.prototype.hasOwnProperty.call(withFallbacks, q.name)) {
				withFallbacks[q.name] = emptyFrozenRows;
			}
		}
		staticInputForLiquid = Object.freeze(withFallbacks);
	}

	let resolvedPass15Queries: readonly ExtractedQueryBlock[] = pass15Queries;
	if (parsed.env.dynamicCutoffExprs.size > 0 && pass15Queries.length > 0) {
		const evalRootScope = buildRhizomeTemplateContext(staticInputForLiquid, runtimeContext);
		const evalCtx = new Context(
			evalRootScope,
			parsed.liquid.options,
			{ globals: evalRootScope },
			{ liquid: parsed.liquid },
		);
		const nextQueries: ExtractedQueryBlock[] = [];
		for (const q of pass15Queries) {
			const dynExpr = parsed.env.dynamicCutoffExprs.get(q.name);
			if (dynExpr !== undefined) {
				const dynCutoff = await resolveDynamicQueryCutoff(
					dynExpr,
					evalCtx,
					q.name,
					q.headerSpan,
					q.file ?? null,
				);
				nextQueries.push(Object.freeze({ ...q, cutoff: dynCutoff }));
			} else {
				nextQueries.push(q);
			}
		}
		resolvedPass15Queries = nextQueries;
	}

	const cutoffApp =
		options?.precomputedStaticCalloutsMarkdown !== undefined
			? {
					effectivePayload: staticInputForLiquid,
					calloutsMarkdown: options.precomputedStaticCalloutsMarkdown,
				}
			: applyQueryCutoffs(
					resolvedPass15Queries,
					staticInputForLiquid,
					runtimeContext,
					parsed.env.fileLineOffsets,
				);

	let effectivePayload = cutoffApp.effectivePayload;
	if (partitioned && partitioned.lazyQueryNames.size > 0) {
		const seededPayload: Record<string, unknown[]> = Object.assign(
			Object.create(null) as Record<string, unknown[]>,
			cutoffApp.effectivePayload,
		);
		for (const lazyName of partitioned.lazyQueryNames) {
			seededPayload[lazyName] = emptyFrozenRows;
		}
		effectivePayload = Object.freeze(seededPayload);
	}

	const createRunLazyQuery =
		partitioned && partitioned.lazyQueryNames.size > 0 && lazyRunQueries
			? (stateUncutPaths: Map<string, readonly string[]>) => {
					const queryBlockByName = new Map<string, ExtractedQueryBlock>();
					for (const q of queries) queryBlockByName.set(q.name, q);
					return async (
						name: string,
						queryText: string,
						lazyOpts: TemplateLazyQueryOptions,
					): Promise<LazyQueryExecutionResult> => {
						const qBlock = queryBlockByName.get(name);
						if (!allowFailedQueries && queryErrorsByName !== null) {
							const lazyErrs = queryErrorsByName.get(name);
							if (lazyErrs && lazyErrs.length > 0) {
								throw new MultiTemplateDiagnosticError(lazyErrs);
							}
						}
						const rawRes = await lazyRunQueries(
							Object.freeze({ [name]: queryText }),
							lazyOpts,
						);
						if (
							!rawRes ||
							typeof rawRes !== 'object' ||
							!Object.prototype.hasOwnProperty.call(rawRes, name)
						) {
							if (!allowFailedQueries && qBlock) {
								throw new MultiTemplateDiagnosticError([
									createOmittedQueryDiagnostic(qBlock),
								]);
							}
							return {
								matched: false,
								rawRows: [],
								effectiveRows: emptyFrozenRows,
								calloutMarkdown: '',
							};
						}
						const candidateRows = rawRes[name];
						const rawRows = Array.isArray(candidateRows) ? candidateRows : [];
						stateUncutPaths.set(name, extractMatchedDocumentPaths(rawRows));
						if (!qBlock) {
							return {
								matched: true,
								rawRows,
								effectiveRows: rawRows,
								calloutMarkdown: '',
							};
						}
						if (options?.transformLazyRows) {
							const transformed = options.transformLazyRows(
								qBlock,
								rawRows,
								lazyOpts,
							);
							return {
								matched: true,
								rawRows,
								effectiveRows: transformed.effectiveRows,
								calloutMarkdown: transformed.calloutMarkdown,
							};
						}
						const effectiveQBlock =
							lazyOpts.cutoffOverride !== undefined
								? Object.freeze({ ...qBlock, cutoff: lazyOpts.cutoffOverride })
								: qBlock;
						const cutoffRes = applyQueryCutoffs(
							[effectiveQBlock],
							{ [name]: rawRows },
							runtimeContext,
							parsed.env.fileLineOffsets,
						);
						return {
							matched: true,
							rawRows,
							effectiveRows: cutoffRes.effectivePayload[name] ?? rawRows,
							calloutMarkdown: cutoffRes.calloutsMarkdown,
						};
					};
				}
			: null;

	return {
		ok: true,
		effectivePayload,
		calloutsMarkdown: cutoffApp.calloutsMarkdown,
		uncutQueryPaths,
		lazyQueryNames:
			partitioned && partitioned.lazyQueryNames.size > 0 ? partitioned.lazyQueryNames : null,
		createRunLazyQuery,
	};
}
