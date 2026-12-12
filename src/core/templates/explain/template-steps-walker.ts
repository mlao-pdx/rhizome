import { type ExplainConceptKey, formatInlineCode } from '@core/search';
import { Tag, type Template } from 'liquidjs';
import { clampHeadingLevel } from '../heading-filter';
import type { QuerySampleMetrics } from '../query-sampler';
import type { RenderTelemetryCollector } from '../render-limits';
import type { ParsedRhizomeTemplate } from '../template-engine';
import { explainLiquidPipelineStages } from './expression-explainer';
import type { ExplainListItem } from './list-formatter';
import { formatNodeSizeBadge, resolveQueryScaleFactor } from './size-badge';
import { buildLayoutStepItem, buildRenderStepItem } from './template-composition-steps';
import {
	buildControlFlowStepItem,
	extractDrivingQueryName,
	formatQueryNotesHint,
	recordAttributedQueryChars,
} from './template-control-flow-steps';
import { buildRhizomeStateTagStep } from './template-state-steps';

export interface TemplateCheckNotice {
	readonly key: string;
	readonly lead: string;
	readonly fix: string;
}

export interface OutlineWalkContext {
	readonly parsed: ParsedRhizomeTemplate;
	readonly isNewNoteMode: boolean;
	readonly isDynamicNullTemplate: boolean;
	readonly knownQueryNames: ReadonlySet<string>;
	readonly metricsByName: ReadonlyMap<string, QuerySampleMetrics>;
	readonly waveByQueryName: ReadonlyMap<string, number>;
	readonly lazyQueryNames: ReadonlySet<string>;
	readonly telemetry: RenderTelemetryCollector | undefined;
	readonly totalSampleChars: number;
	readonly concepts: Set<ExplainConceptKey>;
	readonly seenPartialsCount: Map<string, number>;
	readonly activeFileChain: Set<string>;
	readonly notices: TemplateCheckNotice[];
	readonly attributedSampleCharsByQuery: Map<string, number>;
	totalComplexExpansions: number;
}

export interface ScopedWalkState {
	readonly callerLocals: Set<string>;
	readonly localQueryVarMap: Map<string, string>;
	readonly activeLoopScaleFactor: number;
	readonly insideAttributedLoop: boolean;
	readonly insideConditionalOrPartial: boolean;
}

export function addCheckNoticeUnique(ctx: OutlineWalkContext, notice: TemplateCheckNotice): void {
	if (!ctx.notices.some((n) => n.key === notice.key)) ctx.notices.push(notice);
}

const QUOTED_STR_MASK_RE = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g;
const AT_ACTIVE_REF_RE = /(?:^|[^a-zA-Z0-9_.-])@active(?![a-zA-Z0-9_-])/;
const AT_CREATED_REF_RE = /(?:^|[^a-zA-Z0-9_.-])@created(?![a-zA-Z0-9_-])/;

export function checkLiveCodeblockOneTimeGlobalReads(
	rawExpr: string,
	ctx: OutlineWalkContext,
): void {
	if (!ctx.isDynamicNullTemplate || ctx.activeFileChain.size > 0 || !rawExpr.includes('@')) {
		return;
	}
	const unquoted = rawExpr.replace(QUOTED_STR_MASK_RE, ' ');
	if (/@template\s*\./.test(unquoted)) {
		addCheckNoticeUnique(ctx, {
			key: 'root-null-template',
			lead: '**Null `@template` Read**: Reads `@template.*` in a live codeblock outside `templatesFolder`, where `@template` is `null`.',
			fix: 'Guard `@template.*` reads with `{% if @template %}` or render inside `templatesFolder`.',
		});
	}
	if (AT_ACTIVE_REF_RE.test(unquoted)) {
		addCheckNoticeUnique(ctx, {
			key: 'root-null-active',
			lead: '**Null `@active` Read**: Reads `@active` in a live codeblock outside `templatesFolder`, where `@active` is always `null` to keep reactive views deterministic.',
			fix: 'Use `this` to read the hosting note in live codeblocks, or move this template inside `templatesFolder` for one-time runs.',
		});
	}
	if (AT_CREATED_REF_RE.test(unquoted)) {
		addCheckNoticeUnique(ctx, {
			key: 'root-empty-created',
			lead: '**Empty `@created` Read**: Reads `@created` in a live codeblock outside `templatesFolder`, where `@created` is always `[]`.',
			fix: 'Move this template inside `templatesFolder` to link notes staged by earlier `{% target %}` blocks during one-time runs.',
		});
	}
}

export function isNonEmittingMetaTag(tpl: Template): boolean {
	if (!(tpl instanceof Tag)) return false;
	const n = (tpl as { readonly name?: string }).name ?? '';
	return (
		n === 'query' ||
		n === 'target' ||
		n === 'frontmatter' ||
		n === 'prompt' ||
		n === 'suggest' ||
		n === '#' ||
		n === 'assign' ||
		n === 'capture'
	);
}

function summarizeLiteralSnippet(raw: string): string {
	const trimmed = raw.trim().replace(/\s+/g, ' ');
	return trimmed.length <= 48
		? formatInlineCode(trimmed)
		: formatInlineCode(`${trimmed.slice(0, 45)}...`);
}

/**
 * Walks the Pass-1 LiquidJS AST into plain-language {@link ExplainListItem} steps (`**Steps**`).
 */
export function walkTemplatesSteps(
	templates: readonly Template[],
	headingLevel: number,
	ctx: OutlineWalkContext,
	scopeState: ScopedWalkState,
	childBlockOverrides?: ReadonlyMap<string, readonly Template[]>,
): ExplainListItem[] {
	const out: ExplainListItem[] = [];
	let i = 0;

	while (i < templates.length) {
		const tpl = templates[i]!;
		if (!(tpl instanceof Tag) && 'str' in (tpl as { str?: unknown })) {
			let combinedStr = '';
			let combinedChars = 0;
			while (i < templates.length) {
				const cur = templates[i]!;
				if (cur instanceof Tag || !('str' in (cur as { str?: unknown }))) break;
				const s = String((cur as unknown as { readonly str: string }).str);
				combinedStr += s;
				combinedChars += ctx.telemetry ? ctx.telemetry.getTemplateChars(cur) : s.length;
				i++;
			}
			if (combinedStr.trim().length > 0) {
				const badge = formatNodeSizeBadge(
					combinedChars,
					ctx.totalSampleChars,
					scopeState.activeLoopScaleFactor,
				);
				out.push({
					lead: `**Emit static Markdown**: Outputs ${summarizeLiteralSnippet(combinedStr)}${badge}.`,
				});
			}
			continue;
		}

		i++;
		const nodeChars = ctx.telemetry ? ctx.telemetry.getTemplateChars(tpl) : 0;

		if (!(tpl instanceof Tag)) {
			const outNode = tpl as unknown as {
				readonly value?: unknown;
				readonly token?: { content?: string; getText?: () => string };
			};
			const rawContent =
				typeof outNode.token?.content === 'string'
					? outNode.token.content.trim()
					: (outNode.token?.getText?.() ?? '')
							.replace(/^\{\{-?\s*|\s*-?\}\}$/g, '')
							.trim();
			checkLiveCodeblockOneTimeGlobalReads(rawContent, ctx);
			const drivingQuery = extractDrivingQueryName(rawContent, scopeState.localQueryVarMap);
			const exprScale =
				drivingQuery !== null
					? resolveQueryScaleFactor(drivingQuery, ctx.metricsByName)
					: scopeState.activeLoopScaleFactor;
			recordAttributedQueryChars(
				ctx,
				drivingQuery,
				nodeChars,
				scopeState.insideAttributedLoop,
			);
			const badge = formatNodeSizeBadge(nodeChars, ctx.totalSampleChars, exprScale);
			const pipe = explainLiquidPipelineStages(outNode.value, rawContent, ctx.concepts);
			const snippet = `{{ ${pipe.fullExpr} }}`;
			if (pipe.shouldEmitCodeChunk('output')) {
				out.push({
					lead: `**Render output pipeline**${badge}:`,
					blocks: [
						{ kind: 'code', snippet, language: 'liquid' },
						{
							kind: 'ordered-list',
							items: pipe.buildStageItems(
								pipe.filters.length >= 2,
								formatQueryNotesHint(drivingQuery, ctx.metricsByName),
							),
						},
					],
				});
			} else if (pipe.filters.length === 1 && pipe.filters[0]!.name === 'heading') {
				const clamped = clampHeadingLevel(headingLevel <= 0 ? 1 : headingLevel);
				const levelDesc =
					headingLevel > 6
						? 'an indented list item (heading depth past `H6`)'
						: `\`${'#'.repeat(clamped)}\` (\`H${clamped}\`)`;
				out.push({
					lead: `**Emit section heading**: Outputs ${formatInlineCode(snippet)} at ${levelDesc}${badge}.`,
				});
			} else {
				out.push({
					lead: `**Output value**: Outputs ${formatInlineCode(snippet)} (${pipe.summary})${badge}.`,
				});
			}
			continue;
		}

		const tagName = (tpl as { readonly name?: string }).name ?? '';
		const tagArgs = ((tpl as { readonly token?: { args?: string } }).token?.args ?? '').trim();
		const defaultBadge = formatNodeSizeBadge(
			nodeChars,
			ctx.totalSampleChars,
			scopeState.activeLoopScaleFactor,
		);
		const headerCode = formatInlineCode(`{% ${tagName}${tagArgs ? ` ${tagArgs}` : ''} %}`);

		if (
			tagName === 'query' ||
			tagName === 'target' ||
			tagName === 'frontmatter' ||
			tagName === 'heading' ||
			tagName === 'callout' ||
			tagName === 'cursor' ||
			tagName === 'assign' ||
			tagName === 'capture' ||
			tagName === 'echo'
		) {
			const stateItem = buildRhizomeStateTagStep(
				tpl,
				tagName,
				tagArgs,
				headerCode,
				nodeChars,
				defaultBadge,
				headingLevel,
				ctx,
				scopeState,
				walkTemplatesSteps,
				childBlockOverrides,
			);
			if (stateItem) out.push(stateItem);
			continue;
		}

		switch (tagName) {
			case '#':
				break;
			case 'prompt':
			case 'suggest':
				out.push({
					lead: `**Interactive input ${headerCode}**: Skipped in sample preview.`,
				});
				break;
			case 'raw':
				out.push({
					lead: `**Emit raw block**: Outputs verbatim \`{% raw %}\` text${defaultBadge}.`,
				});
				break;
			case 'rhizome':
				out.push(
					...walkTemplatesSteps(
						(tpl as unknown as { readonly templates?: Template[] }).templates ?? [],
						headingLevel,
						ctx,
						scopeState,
						childBlockOverrides,
					),
				);
				break;
			case 'break':
			case 'continue':
				out.push({
					lead: `**Loop control ${headerCode}**: Transfers control in the enclosing loop.`,
				});
				break;
			case 'if':
			case 'case':
			case 'for':
				out.push(
					buildControlFlowStepItem(
						tpl,
						tagName,
						tagArgs,
						headerCode,
						nodeChars,
						defaultBadge,
						headingLevel,
						ctx,
						scopeState,
						walkTemplatesSteps,
						childBlockOverrides,
					),
				);
				break;
			case 'render':
				out.push(
					buildRenderStepItem(
						tpl,
						tagArgs,
						nodeChars,
						headingLevel,
						ctx,
						scopeState,
						walkTemplatesSteps,
					),
				);
				break;
			case 'layout':
				out.push(
					buildLayoutStepItem(
						tpl,
						defaultBadge,
						headingLevel,
						ctx,
						scopeState,
						walkTemplatesSteps,
					),
				);
				break;
			case 'block': {
				const bTag = tpl as unknown as {
					readonly block?: string;
					readonly templates?: Template[];
				};
				const bName = bTag.block ?? '';
				const slotName = bName.length > 0 ? formatInlineCode(bName) : '*(anonymous)*';
				const overrideTpls = childBlockOverrides?.get(bName);
				const inner = walkTemplatesSteps(
					overrideTpls ?? bTag.templates ?? [],
					headingLevel,
					ctx,
					scopeState,
				);
				const originLabel =
					overrideTpls !== undefined
						? 'overridden by child template'
						: 'renders layout default';
				out.push({
					lead: `**Layout slot \`{% block %}\` ${slotName}** (${originLabel})${defaultBadge}:`,
					...(inner.length > 0
						? { blocks: [{ kind: 'ordered-list', items: inner }] }
						: {}),
				});
				break;
			}
			default:
				out.push({ lead: `**Run tag ${headerCode}**${defaultBadge}.` });
				break;
		}
	}

	return out;
}
