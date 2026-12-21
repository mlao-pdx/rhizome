import { type ExplainConceptKey, formatInlineCode } from '@core/search';
import { isQueryDiagnosticCode } from '../query-diagnostics';
import type { QuerySampleMetrics } from '../query-sampler';
import {
	isMobilePlatformFlags,
	LONG_FORM_DESKTOP_RENDER_BUDGET,
	LONG_FORM_MOBILE_RENDER_BUDGET,
	MAX_TEMPLATE_OUTPUT_CHARS,
	type RenderTelemetryCollector,
} from '../render-limits';
import type { ParsedRhizomeTemplate } from '../template-engine';
import { formatOffsetCaretSnippet, resolveFileLineOffset } from '../template-error-formatting';
import type { TemplateDiagnostic, TemplateRenderResult, TemplateRuntimeContext } from '../types';
import { formatSafeExplainFileLink } from './coercion-diagnostics';
import {
	collectSampleExportImportCheckItems,
	type SampleExportOwnerSummary,
} from './export-import-explain';
import {
	appendStandaloneBoldHeading,
	escapeExplainProse,
	type ExplainChildBlock,
	type ExplainListItem,
	formatExplainList,
	prefixCalloutBodyLines,
} from './list-formatter';
import { estimateFullScaleOutput, formatHumanCharSize } from './size-badge';
import { type OutlineWalkContext, walkTemplatesSteps } from './template-steps-walker';
import { buildTemplateSummaryParagraph, describeProductionRenderBudget } from './template-summary';

export interface BuildTemplateExplainPlanOptions {
	readonly source: string;
	readonly parsed: ParsedRhizomeTemplate;
	readonly renderResult: TemplateRenderResult;
	readonly runtimeContext?: TemplateRuntimeContext | undefined;
	readonly metricsByName: ReadonlyMap<string, QuerySampleMetrics>;
	readonly waveByQueryName: ReadonlyMap<string, number>;
	readonly lazyQueryNames: ReadonlySet<string>;
	readonly telemetry?: RenderTelemetryCollector | undefined;
	readonly stagedYamlChars?: number | undefined;
	readonly fileSources?: ReadonlyMap<string, string> | undefined;
	readonly fileLineOffsets?: ReadonlyMap<string, number> | undefined;
	readonly pinnedFromPath?: string | null | undefined;
	readonly pinnedFromMissing?: boolean | undefined;
	readonly exportOwnersByPath?: ReadonlyMap<string, SampleExportOwnerSummary> | undefined;
}

export interface TemplateExplainPlanResult {
	readonly calloutMarkdown: string;
	readonly triggeredConcepts: ReadonlySet<ExplainConceptKey>;
	readonly hasWarnings: boolean;
}

function formatDiagnosticExplainItem(
	diag: TemplateDiagnostic,
	severityLabel: 'Error' | 'Warning',
	source: string,
	fileSources?: ReadonlyMap<string, string>,
	fileLineOffsets?: ReadonlyMap<string, number>,
): ExplainListItem {
	const lineOffset = resolveFileLineOffset(diag.file, fileLineOffsets);
	const fileLoc = diag.file ? ` in ${formatSafeExplainFileLink(diag.file)}` : '';
	const spanLoc = diag.span
		? ` (line ${diag.span.startLine + lineOffset}, column ${diag.span.startColumn})`
		: '';
	const blocks: ExplainChildBlock[] = [];
	if (diag.span !== null) {
		const srcForCaret = diag.file ? fileSources?.get(diag.file) : source;
		if (typeof srcForCaret === 'string') {
			blocks.push({
				kind: 'code',
				snippet: formatOffsetCaretSnippet(srcForCaret, diag.span, lineOffset),
				language: 'text',
			});
		}
	}
	if (diag.hint !== null) {
		blocks.push({ kind: 'paragraph', text: `**Fix**: ${escapeExplainProse(diag.hint)}` });
	}
	return {
		lead: `**${severityLabel} (\`${diag.code}\`)**${fileLoc}${spanLoc}: ${escapeExplainProse(diag.issue)}`,
		...(blocks.length > 0 ? { blocks } : {}),
	};
}

/**
 * Builds the `Template Walkthrough` callout (`Summary`, `Steps`, and `Things to Check`,
 * with `Things to Check` floated first when `!renderResult.ok`) per `Extended Explain Plan.md` §7.
 */
export function buildTemplateExplainPlanCallout(
	options: BuildTemplateExplainPlanOptions,
): TemplateExplainPlanResult {
	const {
		source,
		parsed,
		renderResult,
		runtimeContext,
		metricsByName,
		waveByQueryName,
		lazyQueryNames,
		telemetry,
		stagedYamlChars = 0,
		fileSources = parsed.env.fileSources,
		fileLineOffsets = parsed.env.fileLineOffsets,
		pinnedFromPath = null,
		pinnedFromMissing = false,
	} = options;

	const concepts = new Set<ExplainConceptKey>();
	const isNewNoteMode = runtimeContext?.trigger === 'newNote';
	const isDynamicNullTemplate = !isNewNoteMode && !runtimeContext?.template;
	if (isNewNoteMode || pinnedFromPath) concepts.add('template-modes-virtual-this');

	const initialHeadingLevel = runtimeContext?.headingLevel ?? 0;
	const totalSampleChars = renderResult.ok ? renderResult.markdown.length + stagedYamlChars : 0;

	const walkCtx: OutlineWalkContext = {
		parsed,
		isNewNoteMode,
		isDynamicNullTemplate,
		knownQueryNames: new Set<string>(parsed.env.queries.map((q) => q.name)),
		metricsByName,
		waveByQueryName,
		lazyQueryNames,
		telemetry,
		totalSampleChars,
		concepts,
		seenPartialsCount: new Map(),
		activeFileChain: new Set(),
		notices: [],
		attributedSampleCharsByQuery: new Map(),
		renderResult,
		runtimeContext,
		exportOwnersByPath: options.exportOwnersByPath,
		totalComplexExpansions: 0,
	};

	const stepItems = parsed.templates
		? walkTemplatesSteps(parsed.templates, initialHeadingLevel, walkCtx, {
				callerLocals: new Set<string>(),
				localQueryVarMap: new Map<string, string>(),
				activeLoopScaleFactor: 1,
				insideAttributedLoop: false,
				insideConditionalOrPartial: false,
			})
		: [];

	const productionMaxOutputChars = isNewNoteMode
		? isMobilePlatformFlags(runtimeContext?.platform)
			? LONG_FORM_MOBILE_RENDER_BUDGET.maxOutputChars
			: LONG_FORM_DESKTOP_RENDER_BUDGET.maxOutputChars
		: MAX_TEMPLATE_OUTPUT_CHARS;

	const sizeEstimate = estimateFullScaleOutput(
		totalSampleChars,
		walkCtx.attributedSampleCharsByQuery,
		metricsByName,
		productionMaxOutputChars,
	);

	const templateDiags: readonly TemplateDiagnostic[] = !renderResult.ok
		? renderResult.diagnostics.filter((d) => !isQueryDiagnosticCode(d.code))
		: renderResult.diagnostics.filter(
				(d) => !isQueryDiagnosticCode(d.code) && d.severity === 'warning',
			);
	const errorDiags = templateDiags.filter((d) => d.severity === 'error');
	const warningDiags = templateDiags.filter((d) => d.severity === 'warning');

	const cutoffExceededNames: string[] = [];
	for (const [qName, m] of metricsByName) {
		if (m.exceedsProductionCutoff) cutoffExceededNames.push(qName);
	}

	const checkItems: ExplainListItem[] = [];
	const warningTitlePhrases: string[] = [];

	for (const errDiag of errorDiags) {
		checkItems.push(
			formatDiagnosticExplainItem(errDiag, 'Error', source, fileSources, fileLineOffsets),
		);
	}
	if (pinnedFromMissing && pinnedFromPath) {
		warningTitlePhrases.push('missing pinned `from` note');
		const fixText = `**Fix**: Create ${formatSafeExplainFileLink(pinnedFromPath)} or update \`from "..."\` to an existing vault note path.`;
		checkItems.push({
			lead: `**Missing Pinned Host**: Opening fence \`from "${escapeExplainProse(pinnedFromPath)}"\` does not match an existing vault note; \`this\` resolves to an empty note snapshot (\`this.file == null\`).`,
			blocks: [{ kind: 'paragraph', text: fixText }],
		});
	}
	if (warningDiags.length > 0) {
		warningTitlePhrases.push(
			`${warningDiags.length} template ${warningDiags.length === 1 ? 'warning' : 'warnings'}`,
		);
		for (const warnDiag of warningDiags) {
			checkItems.push(
				formatDiagnosticExplainItem(
					warnDiag,
					'Warning',
					source,
					fileSources,
					fileLineOffsets,
				),
			);
		}
	}
	if (walkCtx.notices.length > 0) {
		warningTitlePhrases.push(
			`${walkCtx.notices.length} scope/mode ${walkCtx.notices.length === 1 ? 'warning' : 'warnings'}`,
		);
		for (const notice of walkCtx.notices) {
			checkItems.push({
				lead: notice.lead,
				blocks: [{ kind: 'paragraph', text: `**Fix**: ${notice.fix}` }],
			});
		}
	}
	const exportCheck = collectSampleExportImportCheckItems({
		source,
		parsed,
		renderResult,
		runtimeContext,
		exportOwnersByPath: options.exportOwnersByPath,
		sourcePath: runtimeContext?.sourcePath,
		concepts,
	});
	if (exportCheck.items.length > 0) {
		warningTitlePhrases.push(
			`${exportCheck.items.length} export/import ${exportCheck.items.length === 1 ? 'notice' : 'notices'}`,
		);
		checkItems.push(...exportCheck.items);
	}
	if (telemetry && telemetry.estimateColdStarts.length > 0) {
		const cs = telemetry.estimateColdStarts[0]!;
		warningTitlePhrases.push('estimate cold start (< 3 items)');
		checkItems.push({
			lead: `**Cold-Start Estimate (${formatInlineCode(cs.label)})**: Found only \`${String(cs.count)}\` usable historical ${cs.count === 1 ? 'value' : 'values'} (\`n < 3\`), so \`| estimate\` returned \`null\`.`,
			blocks: [
				{
					kind: 'paragraph',
					text: '**Tip**: Chain `| default: ~low, likely, high~` right after `| estimate` so an explicit range fills in automatically until at least `3` historical items exist.',
				},
			],
		});
		concepts.add('uncertain-estimate');
	}
	if (cutoffExceededNames.length > 0) {
		warningTitlePhrases.push(
			`${cutoffExceededNames.length} ${cutoffExceededNames.length === 1 ? 'query exceeds' : 'queries exceed'} production cutoff`,
		);
		const qNames = cutoffExceededNames.map((n) => formatInlineCode(n)).join(', ');
		checkItems.push({
			lead: `**Production Cutoff**: ${cutoffExceededNames.length === 1 ? 'Query' : 'Queries'} ${qNames} matched more notes than the active \`cutoff:\` limit; full renders (\`rhizome\`, \`newNote\`, \`atCursor\`) truncate results at that limit.`,
			blocks: [
				{
					kind: 'paragraph',
					text: '**Fix**: Narrow the query or raise `cutoff: <N>` on the `{% query %}` tag if full renders need more notes.',
				},
			],
		});
	}
	const budgetDesc = describeProductionRenderBudget(productionMaxOutputChars);
	if (sizeEstimate.exceedsHardCap || sizeEstimate.exceedsWarningThreshold) {
		const hard = sizeEstimate.exceedsHardCap;
		warningTitlePhrases.push(
			hard
				? 'full-scale output likely exceeds render budget'
				: 'full-scale output approaches render budget',
		);
		const verb = hard ? 'is likely to exceed' : 'approaches';
		checkItems.push({
			lead: `**Render Budget**: Extrapolated full-scale output (\`~${formatHumanCharSize(sizeEstimate.estimatedFullChars)}\`) ${verb} the ${budgetDesc}.`,
			blocks: [
				{
					kind: 'paragraph',
					text: '**Fix**: Narrow queries, select fewer fields with `| pick`, or limit rendered items with `| slice`.',
				},
			],
		});
	}

	const totalWarningCount = checkItems.length - errorDiags.length;
	const hasWarnings = renderResult.ok && totalWarningCount > 0;
	const sampleLabel = formatHumanCharSize(totalSampleChars);

	let headerLine: string;
	if (!renderResult.ok) {
		const firstErrCode = errorDiags[0]?.code ?? 'TEMPLATE_RENDER_ERROR';
		headerLine = `> [!danger]+ Template Walkthrough — \`${firstErrCode}\` (Failed)`;
	} else if (warningTitlePhrases.length > 0) {
		headerLine = `> [!warning]- Template Walkthrough — ${sampleLabel} sample · ${warningTitlePhrases.join(' · ')}`;
	} else {
		const scaleSuffix = sizeEstimate.hasDownsampledQueries
			? ` · ~${formatHumanCharSize(sizeEstimate.estimatedFullChars)} full scale`
			: '';
		headerLine = `> [!check]- Template Walkthrough — ${sampleLabel}${scaleSuffix}`;
	}

	const summaryParagraph = buildTemplateSummaryParagraph({
		parsed,
		renderResult,
		isNewNoteMode,
		initialHeadingLevel,
		pinnedFromPath,
		pinnedFromMissing,
		metricsByName,
		lazyQueryNames,
		totalSampleChars,
		sizeEstimate,
		productionMaxOutputChars,
		totalWarningCount,
	});

	const body: string[] = [];
	if (!renderResult.ok) {
		if (checkItems.length > 0) {
			appendStandaloneBoldHeading(body, 'Things to Check');
			body.push(...formatExplainList(checkItems, true, ''));
		}
		if (parsed.templates !== null) {
			appendStandaloneBoldHeading(body, 'Summary');
			body.push(summaryParagraph);
			if (stepItems.length > 0) {
				appendStandaloneBoldHeading(body, 'Steps');
				body.push(...formatExplainList(stepItems, true, ''));
			}
		}
	} else {
		appendStandaloneBoldHeading(body, 'Summary');
		body.push(summaryParagraph);
		appendStandaloneBoldHeading(body, 'Steps');
		if (stepItems.length === 0) {
			body.push('1. **Empty template body**: Emits `0` characters.');
		} else {
			body.push(...formatExplainList(stepItems, true, ''));
		}
		if (checkItems.length > 0) {
			appendStandaloneBoldHeading(body, 'Things to Check');
			body.push(...formatExplainList(checkItems, true, ''));
		}
	}

	return {
		calloutMarkdown: [headerLine, ...prefixCalloutBodyLines(body)].join('\n'),
		triggeredConcepts: concepts,
		hasWarnings,
	};
}
