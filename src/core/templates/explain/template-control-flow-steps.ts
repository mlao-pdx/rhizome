import { formatInlineCode } from '@core/search';
import type { Tag, Template } from 'liquidjs';
import type { QuerySampleMetrics } from '../query-sampler';
import { formatAstNodeKey } from '../render-limits';
import { explainLiquidPipelineStages } from './expression-explainer';
import type { ExplainListItem } from './list-formatter';
import { formatNodeSizeBadge, resolveQueryScaleFactor } from './size-badge';
import type { WalkTemplatesFn } from './template-composition-steps';
import {
	checkLiveCodeblockOneTimeGlobalReads,
	type OutlineWalkContext,
	type ScopedWalkState,
} from './template-steps-walker';

const QUERY_COLLECTION_REF_RE = /(?:^|[^a-zA-Z0-9_@.-])query\.([a-zA-Z_][a-zA-Z0-9_-]*)\b/;
const STEP_NUM_FMT = new Intl.NumberFormat('en-US');

export function extractDrivingQueryName(
	exprText: string,
	localQueryVarMap: ReadonlyMap<string, string>,
): string | null {
	const direct = QUERY_COLLECTION_REF_RE.exec(exprText);
	if (direct?.[1]) return direct[1];
	const rootIdent = /^([a-zA-Z_][a-zA-Z0-9_-]*)/.exec(exprText.trim())?.[1];
	return rootIdent && localQueryVarMap.has(rootIdent)
		? (localQueryVarMap.get(rootIdent) ?? null)
		: null;
}

export function recordAttributedQueryChars(
	ctx: OutlineWalkContext,
	queryName: string | null,
	sampleChars: number,
	insideAttributedLoop: boolean,
): void {
	if (insideAttributedLoop || !queryName || sampleChars <= 0) return;
	ctx.attributedSampleCharsByQuery.set(
		queryName,
		(ctx.attributedSampleCharsByQuery.get(queryName) ?? 0) + sampleChars,
	);
}

export function formatQueryNotesHint(
	queryName: string | null,
	metricsByName: ReadonlyMap<string, QuerySampleMetrics>,
): string | null {
	if (!queryName) return null;
	const m = metricsByName.get(queryName);
	if (!m) return null;
	const mFmt = STEP_NUM_FMT.format(m.matchedCount);
	const sFmt = STEP_NUM_FMT.format(m.sampledCount);
	return m.downsampled
		? `\`${sFmt}\` sampled notes of \`${mFmt}\` matches`
		: `\`${mFmt}\` matching ${m.matchedCount === 1 ? 'note' : 'notes'}`;
}

/**
 * Builds plain-language {@link ExplainListItem} trees for `{% if %}`, `{% case %}`, and `{% for %}` tags.
 */
export function buildControlFlowStepItem(
	tpl: Tag,
	tagName: 'if' | 'case' | 'for',
	tagArgs: string,
	headerCode: string,
	nodeChars: number,
	defaultBadge: string,
	headingLevel: number,
	ctx: OutlineWalkContext,
	scopeState: ScopedWalkState,
	walkTemplates: WalkTemplatesFn,
	childBlockOverrides?: ReadonlyMap<string, readonly Template[]>,
): ExplainListItem {
	const condScope: ScopedWalkState = { ...scopeState, insideConditionalOrPartial: true };

	if (tagName === 'if') {
		const condTag = tpl as unknown as {
			readonly branches?: readonly {
				readonly value?: unknown;
				readonly templates?: Template[];
			}[];
			readonly elseTemplates?: Template[];
		};
		const nodeKey = formatAstNodeKey(tpl);
		const uncertainTele =
			nodeKey && ctx.telemetry ? ctx.telemetry.uncertainIfByNodeKey.get(nodeKey) : undefined;
		if (uncertainTele && uncertainTele.length > 0) {
			ctx.concepts.add('uncertain-ranges');
			ctx.concepts.add('uncertain-thresholds');
		}
		const branchItems: ExplainListItem[] = (condTag.branches ?? []).map((b, bIdx) => {
			const pipe = explainLiquidPipelineStages(
				b.value,
				bIdx === 0 ? tagArgs : '',
				ctx.concepts,
			);
			checkLiveCodeblockOneTimeGlobalReads(pipe.fullExpr, ctx);
			const inner = walkTemplates(
				b.templates ?? [],
				headingLevel,
				ctx,
				condScope,
				childBlockOverrides,
			);
			const teleShare = uncertainTele?.[bIdx];
			const shareBadge =
				teleShare !== undefined
					? ` (\`${String(Math.round(teleShare.share * 1000) / 10)}%\` of scenarios)`
					: '';
			const label =
				bIdx === 0
					? `**When ${pipe.sourceCode} matches${shareBadge}**:`
					: `**Otherwise when ${pipe.sourceCode} matches (\`{% elsif %}\`)${shareBadge}**:`;
			return {
				lead: label,
				...(inner.length > 0 ? { blocks: [{ kind: 'ordered-list', items: inner }] } : {}),
			};
		});
		const hasElse = Boolean(condTag.elseTemplates && condTag.elseTemplates.length > 0);
		if (hasElse) {
			const elseInner = walkTemplates(
				condTag.elseTemplates!,
				headingLevel,
				ctx,
				condScope,
				childBlockOverrides,
			);
			const elseTele = uncertainTele?.[(condTag.branches ?? []).length];
			const elseBadge =
				elseTele !== undefined
					? ` (\`${String(Math.round(elseTele.share * 1000) / 10)}%\` of scenarios)`
					: '';
			branchItems.push({
				lead: `**Otherwise (\`{% else %}\`)${elseBadge}**:`,
				...(elseInner.length > 0
					? { blocks: [{ kind: 'ordered-list', items: elseInner }] }
					: {}),
			});
		}
		if (uncertainTele && uncertainTele.length > 0) {
			return {
				lead: `**Scenario-muxed branch on ${headerCode}**${defaultBadge} (splits \`2,000\` scenarios across active outcomes):`,
				...(branchItems.length > 0
					? { blocks: [{ kind: 'ordered-list', items: branchItems }] }
					: {}),
			};
		}
		const noElseNote = hasElse ? '' : ' (emits nothing when false)';
		return {
			lead: `**Branch on ${headerCode}**${noElseNote}${defaultBadge}:`,
			...(branchItems.length > 0
				? { blocks: [{ kind: 'ordered-list', items: branchItems }] }
				: {}),
		};
	}

	if (tagName === 'case') {
		checkLiveCodeblockOneTimeGlobalReads(tagArgs, ctx);
		const caseTag = tpl as unknown as {
			readonly value?: unknown;
			readonly branches?: readonly {
				readonly values?: readonly { getText?: () => string }[];
				readonly templates?: Template[];
			}[];
			readonly elseTemplates?: Template[];
		};
		explainLiquidPipelineStages(caseTag.value, tagArgs, ctx.concepts);
		const branchItems: ExplainListItem[] = (caseTag.branches ?? []).map((b) => {
			const vals = (b.values ?? [])
				.map((v) => formatInlineCode(v.getText?.() ?? ''))
				.join(' or ');
			const inner = walkTemplates(
				b.templates ?? [],
				headingLevel,
				ctx,
				condScope,
				childBlockOverrides,
			);
			return {
				lead: `**When ${vals} (\`{% when %}\`)**:`,
				...(inner.length > 0 ? { blocks: [{ kind: 'ordered-list', items: inner }] } : {}),
			};
		});
		const hasElse = Boolean(caseTag.elseTemplates && caseTag.elseTemplates.length > 0);
		if (hasElse) {
			const elseInner = walkTemplates(
				caseTag.elseTemplates!,
				headingLevel,
				ctx,
				condScope,
				childBlockOverrides,
			);
			branchItems.push({
				lead: '**Otherwise (`{% else %}`)**:',
				...(elseInner.length > 0
					? { blocks: [{ kind: 'ordered-list', items: elseInner }] }
					: {}),
			});
		}
		const noElseNote = hasElse ? '' : ' (emits nothing when no branch matches)';
		return {
			lead: `**Switch on ${headerCode}**${noElseNote}${defaultBadge}:`,
			...(branchItems.length > 0
				? { blocks: [{ kind: 'ordered-list', items: branchItems }] }
				: {}),
		};
	}

	const loopTag = tpl as unknown as {
		readonly variable?: string;
		readonly collection?: { getText?: () => string };
		readonly templates?: Template[];
		readonly elseTemplates?: Template[];
	};
	const itemVar = loopTag.variable ?? 'item';
	const colText = loopTag.collection?.getText?.() ?? tagArgs;
	checkLiveCodeblockOneTimeGlobalReads(colText, ctx);
	explainLiquidPipelineStages(loopTag.collection, colText, ctx.concepts);
	const drivingQuery = extractDrivingQueryName(colText, scopeState.localQueryVarMap);
	const loopScale =
		drivingQuery !== null
			? scopeState.activeLoopScaleFactor *
				resolveQueryScaleFactor(drivingQuery, ctx.metricsByName)
			: scopeState.activeLoopScaleFactor;
	recordAttributedQueryChars(ctx, drivingQuery, nodeChars, scopeState.insideAttributedLoop);
	const loopBadge = formatNodeSizeBadge(nodeChars, ctx.totalSampleChars, loopScale);

	const innerLocals = new Set<string>(scopeState.callerLocals);
	innerLocals.add(itemVar);
	const innerScope: ScopedWalkState = {
		callerLocals: innerLocals,
		localQueryVarMap: new Map(scopeState.localQueryVarMap),
		activeLoopScaleFactor: loopScale,
		insideAttributedLoop: scopeState.insideAttributedLoop || drivingQuery !== null,
		insideConditionalOrPartial: scopeState.insideConditionalOrPartial,
	};
	const bodySteps = walkTemplates(
		loopTag.templates ?? [],
		headingLevel,
		ctx,
		innerScope,
		childBlockOverrides,
	);
	const hasElse = Boolean(loopTag.elseTemplates && loopTag.elseTemplates.length > 0);
	if (hasElse) {
		const elseSteps = walkTemplates(
			loopTag.elseTemplates!,
			headingLevel,
			ctx,
			condScope,
			childBlockOverrides,
		);
		bodySteps.push({
			lead: '**Otherwise (`{% else %}` — when `0` items match)**:',
			...(elseSteps.length > 0
				? { blocks: [{ kind: 'ordered-list', items: elseSteps }] }
				: {}),
		});
	}
	const emptyNote = hasElse ? '' : ' (emits nothing when `0` items match)';
	return {
		lead: `**Loop ${headerCode}**${loopBadge}: Runs for each ${formatInlineCode(itemVar)} in ${formatInlineCode(colText)}${emptyNote}:`,
		...(bodySteps.length > 0 ? { blocks: [{ kind: 'ordered-list', items: bodySteps }] } : {}),
	};
}
