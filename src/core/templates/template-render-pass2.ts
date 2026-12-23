import { LiquidError } from 'liquidjs';
import { extractRootExportSeedKey } from './export-pass1-validators';
import { isTemplateInteractiveCancelledError } from './interactive-tags';
import type { ParsedRhizomeTemplate } from './liquid-factory';
import { MultiTemplateDiagnosticError } from './query-diagnostics';
import {
	attachRenderTelemetryCollector,
	checkFilterOutputSize,
	measureSerializedFrontmatterCharsBounded,
	resolveTemplateRenderBudget,
} from './render-limits';
import { buildRhizomeTemplateContext, extractUserQueryMap } from './template-context';
import {
	extractLiquidErrorDiagnostic,
	formatTemplateDiagnosticsMarkdown,
	hasFatalTemplateDiagnostics,
} from './template-error-formatting';
import { preparePass2Queries, type RenderParsedTemplateOptions } from './template-pass2-queries';
import { readTaskRuntimeState } from './task-projection';
import { readTemplateTargetState } from './template-target-state';
import type {
	CursorSelectionRange,
	ExtractedQueryBlock,
	TemplateLazyQueryOptions,
	TemplateRenderResult,
	TemplateRuntimeContext,
} from './types';

export type { RenderParsedTemplateOptions };

/**
 * Runs Pass 2 (Liquid template rendering against a pre-fetched query `payload`) using
 * the immutable AST and environment produced by Pass 1.
 *
 * Per-invocation mutable Pass-2 state (`queryPayload`, `uncutQueryPaths`, `lazyCutoffCallouts`,
 * `lazyQueryNames`, `runLazyQuery`) lives exclusively on `TemplateTargetState`, allowing
 * concurrent Pass-2 renders to share one frozen `ParsedRhizomeTemplate` without serialization.
 */
export async function renderParsedRhizomeTemplate(
	source: string,
	parsed: ParsedRhizomeTemplate,
	payload: Readonly<Record<string, unknown[]>>,
	runtimeContext?: TemplateRuntimeContext,
	lazyRunQueries?: (
		queries: Readonly<Record<string, string>>,
		lazyOptions?: TemplateLazyQueryOptions,
	) => Promise<Record<string, unknown[]>>,
	options?: RenderParsedTemplateOptions,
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

	const templates = parsed.templates;
	const activeBudget = resolveTemplateRenderBudget(runtimeContext);
	let rootScope: Record<string, unknown> | null = null;

	try {
		const prepared = await preparePass2Queries(
			source,
			parsed,
			queries,
			payload,
			runtimeContext,
			lazyRunQueries,
			options,
		);
		if (!prepared.ok) {
			return prepared.failure;
		}

		const exportSeedKey =
			runtimeContext?.exportSeedKey !== undefined
				? runtimeContext.exportSeedKey
				: extractRootExportSeedKey(templates);
		const effectiveRuntimeContext: TemplateRuntimeContext | undefined =
			exportSeedKey !== null && runtimeContext?.exportSeedKey === undefined
				? { ...runtimeContext, exportSeedKey }
				: runtimeContext;

		rootScope = buildRhizomeTemplateContext(prepared.effectivePayload, effectiveRuntimeContext);
		if (options?.telemetry) {
			attachRenderTelemetryCollector(rootScope, options.telemetry);
		}
		const targetState = readTemplateTargetState(rootScope);
		if (targetState !== null) {
			if (options?.silentOutput === true) {
				targetState.silentRootOutput = true;
			}
			targetState.queryPayload = extractUserQueryMap(
				prepared.effectivePayload,
				effectiveRuntimeContext?.resolveTreeOrderRank,
			);
			for (const [k, v] of prepared.uncutQueryPaths) {
				targetState.uncutQueryPaths.set(k, v);
			}
			targetState.lazyQueryNames = prepared.lazyQueryNames;
			targetState.runLazyQuery = prepared.createRunLazyQuery
				? prepared.createRunLazyQuery(targetState.uncutQueryPaths)
				: null;
		}

		const renderedRaw: unknown = await parsed.liquid.render(templates, rootScope, {
			globals: rootScope,
			renderLimit: activeBudget.renderLimitMs,
			memoryLimit: activeBudget.memoryLimit,
		});
		const renderedMarkdown =
			options?.silentOutput === true
				? ''
				: typeof renderedRaw === 'string'
					? renderedRaw
					: '';
		const lazyCallouts =
			options?.silentOutput === true ? [] : (targetState?.lazyCutoffCallouts ?? []);
		const allCallouts =
			options?.silentOutput === true
				? ''
				: [prepared.calloutsMarkdown, ...lazyCallouts]
						.filter((s) => s.length > 0)
						.join('\n\n');
		const finalMarkdown =
			allCallouts.length === 0
				? renderedMarkdown
				: renderedMarkdown.trim().length === 0
					? allCallouts
					: `${allCallouts}\n\n${renderedMarkdown}`;
		checkFilterOutputSize(finalMarkdown.length, activeBudget.maxOutputChars);

		let finalCursorSelections: readonly CursorSelectionRange[] | undefined;
		if (targetState && !targetState.isReactive) {
			const rawRanges = targetState.cursorSelections;
			if (allCallouts.length === 0 || rawRanges.length === 0) {
				finalCursorSelections = rawRanges;
			} else if (renderedMarkdown.trim().length === 0) {
				const clamped = Object.freeze({
					anchor: allCallouts.length,
					head: allCallouts.length,
				});
				finalCursorSelections = Object.freeze(rawRanges.map(() => clamped));
			} else {
				const prefixDelta = allCallouts.length + 2;
				finalCursorSelections = Object.freeze(
					rawRanges.map((r) =>
						Object.freeze({
							anchor: r.anchor + prefixDelta,
							head: r.head + prefixDelta,
						}),
					),
				);
			}
			targetState.cursorSelections = finalCursorSelections;
		}

		if (targetState?.hasFrontmatterMutations) {
			const stagedFmChars = measureSerializedFrontmatterCharsBounded(
				targetState.frontmatterSnapshot,
				activeBudget.maxOutputChars,
			);
			checkFilterOutputSize(
				finalMarkdown.length + stagedFmChars,
				activeBudget.maxOutputChars,
			);
		}

		const targetFields =
			targetState?.targetStaging === true
				? {
						targetPath: targetState.targetPath,
						tabMode: targetState.tabMode,
						targetReached: targetState.targetReached,
						targetMode: targetState.targetMode,
						targetMarkers: targetState.targetMarkers,
						targetSkipped: targetState.targetSkipped,
					}
				: {};
		const frontmatterFields =
			targetState && (targetState.targetStaging || !targetState.isReactive)
				? {
						frontmatter: targetState.frontmatterSnapshot,
						hasFrontmatterMutations: targetState.hasFrontmatterMutations,
					}
				: {};

		const pass1NonFatal = parsed.env.diagnostics.filter((d) => d.severity !== 'error');
		const runtimeDiags = targetState?.runtimeDiagnostics ?? [];
		const mergedNonFatal =
			runtimeDiags.length > 0 ? [...pass1NonFatal, ...runtimeDiags] : pass1NonFatal;
		const contentReadPathsField =
			targetState && targetState.contentReadPaths.size > 0
				? { contentReadPaths: Object.freeze([...targetState.contentReadPaths]) }
				: {};
		const taskRuntimeState = rootScope ? readTaskRuntimeState(rootScope) : null;
		const consultedTaskIdsField =
			taskRuntimeState && taskRuntimeState.consultedTaskIds.size > 0
				? { consultedTaskIds: Object.freeze([...taskRuntimeState.consultedTaskIds]) }
				: {};
		const cursorSelectionsField =
			finalCursorSelections !== undefined ? { cursorSelections: finalCursorSelections } : {};
		const exportedValuesField =
			targetState && targetState.exportedValues.size > 0
				? {
						exportedValues: Object.freeze(
							Object.assign(
								Object.create(null) as Record<string, unknown>,
								Object.fromEntries(targetState.exportedValues),
							),
						),
					}
				: {};
		const unresolvedImportPathsField =
			targetState && targetState.unresolvedImportPaths.size > 0
				? { unresolvedImportPaths: Object.freeze([...targetState.unresolvedImportPaths]) }
				: {};

		return Object.freeze({
			ok: true,
			markdown: finalMarkdown,
			queries,
			diagnostics: Object.freeze(mergedNonFatal),
			...targetFields,
			...frontmatterFields,
			...contentReadPathsField,
			...consultedTaskIdsField,
			...cursorSelectionsField,
			...exportedValuesField,
			...unresolvedImportPathsField,
		});
	} catch (err: unknown) {
		if (isTemplateInteractiveCancelledError(err)) {
			const cancelledTarget = rootScope ? readTemplateTargetState(rootScope) : null;
			cancelledTarget?.claimRegistry?.release?.(cancelledTarget.blockIndex);
			return Object.freeze({
				ok: false,
				cancelled: true,
				markdown: '',
				queries,
				diagnostics: Object.freeze([]),
			});
		}
		const unwrappedMulti =
			err instanceof MultiTemplateDiagnosticError
				? err
				: LiquidError.is(err) && err.originalError instanceof MultiTemplateDiagnosticError
					? err.originalError
					: null;
		if (unwrappedMulti !== null) {
			const frozenDiags = unwrappedMulti.templateDiagnostics;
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
		const renderDiag = extractLiquidErrorDiagnostic(
			source,
			err,
			'TEMPLATE_RENDER_ERROR',
			'Verify the template expressions and filter arguments inside this codeblock.',
			parsed.env.fileSources,
			null,
			activeBudget,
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
