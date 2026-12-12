import { formatInlineCode } from '@core/search';
import { Tag, type Template } from 'liquidjs';
import { formatAstNodeKey } from '../render-limits';
import { normalizeLookupCacheKey } from '../template-engine';
import { formatSafeExplainFileLink } from './coercion-diagnostics';
import {
	appendStandaloneBoldHeading,
	type ExplainListItem,
	formatExplainList,
} from './list-formatter';
import {
	analyzeRenderPartialScope,
	extractLayoutArgsSummary,
	formatCallSiteBindingsInline,
	isComplexPartialAst,
} from './scope-analyzer';
import { formatNodeSizeBadge } from './size-badge';
import {
	addCheckNoticeUnique,
	isNonEmittingMetaTag,
	type OutlineWalkContext,
	type ScopedWalkState,
} from './template-steps-walker';

const MAX_COMPLEX_PARTIAL_EXPANSIONS = 16;

export type WalkTemplatesFn = (
	templates: readonly Template[],
	headingLevel: number,
	ctx: OutlineWalkContext,
	scopeState: ScopedWalkState,
	childBlockOverrides?: ReadonlyMap<string, readonly Template[]>,
) => ExplainListItem[];

/**
 * Builds an {@link ExplainListItem} for a `{% render %}` tag, attaching a `childIndent`-indented
 * `[!abstract]-` isolated-scope callout on 1st calls, complex 2nd+ calls, and runtime error sites.
 */
export function buildRenderStepItem(
	tpl: Tag,
	tagArgs: string,
	nodeChars: number,
	headingLevel: number,
	ctx: OutlineWalkContext,
	scopeState: ScopedWalkState,
	walkTemplates: WalkTemplatesFn,
): ExplainListItem {
	ctx.concepts.add('partials-and-layouts');
	const rawFile = (tpl as unknown as { readonly file?: unknown }).file;
	const visited =
		typeof rawFile === 'string'
			? ctx.parsed.env.visitedFiles.get(normalizeLookupCacheKey('render', rawFile))
			: undefined;
	const scopeInfo = analyzeRenderPartialScope(tpl, visited?.templates ?? null, {
		callerLocals: scopeState.callerLocals,
		knownQueryNames: ctx.knownQueryNames,
		isDynamicNullTemplate: ctx.isDynamicNullTemplate,
	});
	const resolvedLabel = visited
		? formatSafeExplainFileLink(visited.resolvedFile)
		: formatInlineCode(typeof rawFile === 'string' ? rawFile : tagArgs);
	const partialId = visited?.resolvedFile ?? (typeof rawFile === 'string' ? rawFile : tagArgs);
	const nextCount = (ctx.seenPartialsCount.get(partialId) ?? 0) + 1;
	ctx.seenPartialsCount.set(partialId, nextCount);

	const partialScale = scopeState.activeLoopScaleFactor;
	const renderBadge = formatNodeSizeBadge(nodeChars, ctx.totalSampleChars, partialScale);
	const forceExpandOnError = Boolean(
		ctx.telemetry?.isOnFailedRenderCallStack(formatAstNodeKey(tpl)),
	);
	const isComplex = visited ? isComplexPartialAst(visited.templates) : false;
	const shouldExpandComplex =
		nextCount > 1 && isComplex && ctx.totalComplexExpansions < MAX_COMPLEX_PARTIAL_EXPANSIONS;
	const shouldExpand =
		(nextCount === 1 || shouldExpandComplex || forceExpandOnError) &&
		visited !== undefined &&
		!ctx.activeFileChain.has(visited.resolvedFile);
	if (shouldExpand && isComplex && nextCount > 1) {
		ctx.totalComplexExpansions++;
	}

	const bindingsInline = formatCallSiteBindingsInline(scopeInfo.bindings);

	for (const leakVar of scopeInfo.unboundVariables) {
		addCheckNoticeUnique(ctx, {
			key: `partial-leak:${partialId}:${leakVar}`,
			lead: `**Isolated Partial Scope**: Partial ${resolvedLabel} reads caller variable ${formatInlineCode(leakVar)} without receiving it via \`{% render %}\`; it evaluates to \`null\` inside the isolated partial.`,
			fix: `Pass \`${leakVar}: ${leakVar}\` on the \`{% render %}\` tag so ${resolvedLabel} receives that value explicitly.`,
		});
	}
	if (scopeInfo.readsNullTemplate) {
		addCheckNoticeUnique(ctx, {
			key: `partial-null-template:${partialId}`,
			lead: `**Null \`@template\` Read**: Partial ${resolvedLabel} reads \`@template.*\`, which is \`null\` in a live codeblock outside \`templatesFolder\`.`,
			fix: 'Guard `@template.*` reads with `{% if @template %}` or render inside `templatesFolder`.',
		});
	}
	if (scopeInfo.readsNullActive) {
		addCheckNoticeUnique(ctx, {
			key: `partial-null-active:${partialId}`,
			lead: `**Null \`@active\` Read**: Partial ${resolvedLabel} reads \`@active\`, which is \`null\` in a live codeblock outside \`templatesFolder\`.`,
			fix: 'Use `this` to read the hosting note in live codeblocks, or render inside `templatesFolder` for one-time runs.',
		});
	}
	if (scopeInfo.readsEmptyCreated) {
		addCheckNoticeUnique(ctx, {
			key: `partial-empty-created:${partialId}`,
			lead: `**Empty \`@created\` Read**: Partial ${resolvedLabel} reads \`@created\`, which is \`[]\` in a live codeblock outside \`templatesFolder\`.`,
			fix: 'Render inside `templatesFolder` to link notes staged by earlier `{% target %}` blocks during one-time runs.',
		});
	}

	const sharedEffects: string[] = [];
	if (scopeInfo.mutatesTargetPath) sharedEffects.push('`@target`');
	if (scopeInfo.mutatesFrontmatter) sharedEffects.push('`@frontmatter`');
	if (scopeInfo.mutatesHeadingLevel) sharedEffects.push('heading depth');
	if (scopeInfo.placesCursor) sharedEffects.push('editor cursor');

	if (shouldExpand && visited) {
		const fold = forceExpandOnError ? '+' : '-';
		const errNote =
			nextCount > 1 && forceExpandOnError
				? ' — expanded: runtime error occurred inside this call site'
				: '';
		const calloutHeader = `[!abstract]${fold} Partial ${resolvedLabel} (isolated scope${errNote})`;
		const boxBody: string[] = [
			'',
			`- **Inputs**: ${bindingsInline} (\`this\`, \`query\`, and \`@*\` globals remain readable; outer \`assign\` and \`for\` variables are isolated).`,
		];
		if (scopeInfo.unboundVariables.length > 0) {
			const vars = scopeInfo.unboundVariables.map((v) => formatInlineCode(v)).join(', ');
			boxBody.push(
				`- **Unbound outer variables**: References caller variable(s) ${vars} without passing them via \`{% render %}\`; they evaluate to \`null\` inside this partial.`,
			);
		}
		if (scopeInfo.shadowedNames.length > 0) {
			const shadows = scopeInfo.shadowedNames.map((s) => formatInlineCode(s)).join(', ');
			boxBody.push(
				`- **Shadowed names**: Local or passed binding(s) ${shadows} shadow an outer variable or query name inside this partial.`,
			);
		}
		if (scopeInfo.readsNullTemplate) {
			boxBody.push(
				'- **Null `@template` read**: Reads `@template.*` outside `templatesFolder` (where `@template` is `null`).',
			);
		}
		if (sharedEffects.length > 0) {
			boxBody.push(`- **Shared state updated**: Updates ${sharedEffects.join(', ')}.`);
		}

		const partialScope: ScopedWalkState = {
			callerLocals: new Set<string>(scopeInfo.bindings.map((b) => b.name)),
			localQueryVarMap: new Map(),
			activeLoopScaleFactor: partialScale,
			insideAttributedLoop: scopeState.insideAttributedLoop,
			insideConditionalOrPartial: true,
		};
		ctx.activeFileChain.add(visited.resolvedFile);
		const partialSteps = walkTemplates(visited.templates, headingLevel, ctx, partialScope);
		ctx.activeFileChain.delete(visited.resolvedFile);

		if (partialSteps.length > 0) {
			appendStandaloneBoldHeading(boxBody, 'Steps');
			boxBody.push(...formatExplainList(partialSteps, true, ''));
		}

		return {
			lead: `**Render partial ${resolvedLabel}**${renderBadge}:`,
			blocks: [{ kind: 'callout', header: calloutHeader, bodyLines: boxBody }],
		};
	}

	const notes: string[] = [`repeat call #${nextCount}`, bindingsInline];
	if (sharedEffects.length > 0) notes.push(`updates ${sharedEffects.join(', ')}`);
	if (scopeInfo.unboundVariables.length > 0) {
		notes.push(
			`unbound outer: ${scopeInfo.unboundVariables.map((v) => formatInlineCode(v)).join(', ')} (\`null\`)`,
		);
	}
	if (scopeInfo.shadowedNames.length > 0) {
		notes.push(`shadows ${scopeInfo.shadowedNames.map((s) => formatInlineCode(s)).join(', ')}`);
	}
	return {
		lead: `**Render partial ${resolvedLabel}** (${notes.join('; ')})${renderBadge}.`,
	};
}

/**
 * Builds an inside-out {@link ExplainListItem} for a `{% layout %}` tag, inlining child `{% block %}`
 * overrides into layout slots and flagging orphaned content outside `{% block %}`.
 */
export function buildLayoutStepItem(
	tpl: Tag,
	defaultBadge: string,
	headingLevel: number,
	ctx: OutlineWalkContext,
	scopeState: ScopedWalkState,
	walkTemplates: WalkTemplatesFn,
): ExplainListItem {
	ctx.concepts.add('partials-and-layouts');
	const layoutSummary = extractLayoutArgsSummary(tpl);
	for (const b of layoutSummary.bindings) scopeState.callerLocals.add(b.name);
	const childTemplates = (tpl as unknown as { readonly templates?: Template[] }).templates ?? [];
	const visited =
		layoutSummary.rawFile !== null
			? ctx.parsed.env.visitedFiles.get(
					normalizeLookupCacheKey('layout', layoutSummary.rawFile),
				)
			: undefined;

	if (!visited || ctx.activeFileChain.has(visited.resolvedFile)) {
		const targetLabel = visited
			? formatSafeExplainFileLink(visited.resolvedFile)
			: formatInlineCode(layoutSummary.rawFile ?? 'none');
		const inner = walkTemplates(childTemplates, headingLevel, ctx, scopeState);
		return {
			lead: `**Wrap output in layout ${targetLabel}**${defaultBadge}:`,
			...(inner.length > 0 ? { blocks: [{ kind: 'ordered-list', items: inner }] } : {}),
		};
	}

	const childBlocks = new Map<string, readonly Template[]>();
	const metaSetupNodes: Template[] = [];
	const anonEmittingNodes: Template[] = [];

	for (const cNode of childTemplates) {
		if (cNode instanceof Tag && (cNode as { readonly name?: string }).name === 'block') {
			const bName = (cNode as unknown as { readonly block?: string }).block ?? '';
			const bTpls = (cNode as unknown as { readonly templates?: Template[] }).templates ?? [];
			childBlocks.set(bName, bTpls);
		} else if (isNonEmittingMetaTag(cNode)) {
			metaSetupNodes.push(cNode);
		} else if (
			!(cNode instanceof Tag) &&
			'str' in (cNode as { str?: unknown }) &&
			String((cNode as unknown as { str: string }).str).trim().length === 0
		) {
			// Ignore whitespace between {% block %} definitions
		} else {
			anonEmittingNodes.push(cNode);
		}
	}

	const layoutHasAnonBlock = visited.templates.some(
		(lt) =>
			lt instanceof Tag &&
			(lt as { readonly name?: string }).name === 'block' &&
			((lt as unknown as { readonly block?: string }).block ?? '') === '',
	);
	if (layoutHasAnonBlock && !childBlocks.has('') && anonEmittingNodes.length > 0) {
		childBlocks.set('', anonEmittingNodes);
	}

	const layoutLink = formatSafeExplainFileLink(visited.resolvedFile);
	const hasDiscardedOrphans = !layoutHasAnonBlock && anonEmittingNodes.length > 0;
	const subSteps: ExplainListItem[] = [];

	if (hasDiscardedOrphans) {
		addCheckNoticeUnique(ctx, {
			key: `layout-orphans:${visited.resolvedFile}`,
			lead: `**Orphaned Layout Content**: Content outside \`{% block <name> %}\` is discarded because layout ${layoutLink} defines only named \`{% block %}\` slots.`,
			fix: `Move child content inside matching \`{% block <name> %}...{% endblock %}\` tags or add an anonymous \`{% block %}{% endblock %}\` slot to ${layoutLink}.`,
		});
		subSteps.push({
			lead: `**Orphaned child content**: Content outside \`{% block <name> %}\` is discarded because ${layoutLink} defines only named slots.`,
		});
	}

	if (metaSetupNodes.length > 0) {
		subSteps.push(...walkTemplates(metaSetupNodes, headingLevel, ctx, scopeState));
	}
	ctx.activeFileChain.add(visited.resolvedFile);
	subSteps.push(...walkTemplates(visited.templates, headingLevel, ctx, scopeState, childBlocks));
	ctx.activeFileChain.delete(visited.resolvedFile);

	const bindingsInline = formatCallSiteBindingsInline(layoutSummary.bindings);
	return {
		lead: `**Wrap output in layout ${layoutLink}** (shared variable scope; ${bindingsInline})${defaultBadge}:`,
		...(subSteps.length > 0 ? { blocks: [{ kind: 'ordered-list', items: subSteps }] } : {}),
	};
}
