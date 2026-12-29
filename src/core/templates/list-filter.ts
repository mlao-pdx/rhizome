import { FORBIDDEN_KEYS } from '@core/search';
import type { Context } from 'liquidjs';
import { type GroupByBucket, isGroupByBucket } from './group-filter';

export { isGroupByBucket } from './group-filter';
import {
	getFilterContext,
	isPlainRecord,
	type LiquidFilterThis,
	projectRecordFromPositionalArgs,
	validateProjectionPositionalArgs,
} from './projection-evaluator';
import {
	checkFilterOutputSize,
	checkFilterRenderLimit,
	FILTER_LIMIT_CHECK_STRIDE,
} from './render-limits';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	assertNotQuotedPropertyKey,
	EMPTY_EVALUATED_ARG_LIST,
	EMPTY_PARSED_ARG_LIST,
	type EvaluatedArgList,
	markLazyFilter,
	markStructuredEagerFilter,
	type ParsedArgList,
	type ParsedPositionalArg,
	registerFilterPass1Validator,
	resolveDynamicLeafTargetSegmentsSync,
} from './rhizome-arg-parser';
import { evalExprOuterSync, evalExprWithItemSync } from './rhizome-context-scope';
import { unwrapCollectionInput } from './numeric-interval-drop';
import { isVacuousSortOrGroupValue, readContextLanguage } from './sort-group-filters';
import { getWindowNeighborsFromCollection, type WindowNeighbors } from './window-neighbors';
import {
	formatEllipsizedObject,
	formatTableScalar,
	getConjunctionListFormatter,
} from './table-filter';
import {
	DEFAULT_LIST_STYLES,
	formatListMarker,
	formatTaskHorizonAtom,
	formatTaskListMarker,
	isNormalizedTaskRecord,
	type ListStyleMarker,
	resolveListMarkers,
} from './list-task-utils';
import { unwrapLiquidValue } from './temporal-drop';
import { isTreeNode, type TreeNode } from './tree-filter';

export {
	DEFAULT_LIST_STYLES,
	formatListMarker,
	formatTaskHorizonAtom,
	formatTaskListMarker,
	isNormalizedTaskRecord,
	type ListStyleMarker,
	resolveListMarkers,
};

registerFilterPass1Validator('sentence', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| sentence'", err);
	assertNoAsClauses(args, "'| sentence'", err);
	assertAllowedNamedKeys(args, new Set(), "'| sentence'", err);
	if (args.positional.length > 1) {
		throw err("'| sentence' accepts at most 1 connector string expression.");
	}
});

/**
 * Liquid `sentence` filter: `items | sentence [: <ConnectorExpr>]`.
 */
export const sentenceFilter = markStructuredEagerFilter(function sentenceFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: EvaluatedArgList = EMPTY_EVALUATED_ARG_LIST,
): string {
	const unwrapped = unwrapCollectionInput(input, '| sentence');
	if (isVacuousSortOrGroupValue(unwrapped)) {
		return '';
	}

	const rawItems: readonly unknown[] = Array.isArray(unwrapped) ? unwrapped : [unwrapped];
	const renderedItems: string[] = [];
	let approxChars = 0;

	for (let i = 0; i < rawItems.length; i++) {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(this);
		}
		const rawEl = rawItems[i];
		if (isVacuousSortOrGroupValue(rawEl)) continue;
		const el = unwrapLiquidValue(rawEl);
		const scalar = formatTableScalar(el);
		const pushed =
			scalar !== null
				? scalar
				: isPlainRecord(el)
					? formatEllipsizedObject(el)
					: Array.isArray(el)
						? '{...}'
						: null;
		if (pushed !== null) {
			approxChars += pushed.length + (renderedItems.length > 0 ? 2 : 0);
			checkFilterOutputSize(approxChars, this);
			renderedItems.push(pushed);
		}
	}
	if (renderedItems.length === 0) return '';

	const connector = args.positional.length > 0 ? args.positional[0] : undefined;
	const uConnector = connector === undefined ? undefined : unwrapLiquidValue(connector);
	if (uConnector !== undefined && uConnector !== null) {
		const connStr =
			typeof uConnector === 'string' ? uConnector : (formatTableScalar(uConnector) ?? '');
		const out =
			renderedItems.length === 1
				? renderedItems[0]!
				: renderedItems.length === 2
					? `${renderedItems[0]!} ${connStr} ${renderedItems[1]!}`
					: `${renderedItems.slice(0, -1).join(', ')}, ${connStr} ${renderedItems[renderedItems.length - 1]!}`;
		checkFilterOutputSize(out.length, this);
		return out;
	}

	const ctx = getFilterContext(this);
	const language = readContextLanguage(ctx);
	const formatted = getConjunctionListFormatter(language).format(renderedItems);
	checkFilterOutputSize(formatted.length, this);
	return formatted;
});

/**
 * Internal list subtree render result shared with `heading-filter.ts`.
 */
export interface RenderListResult {
	readonly lines: string[];
	readonly hitHorizon: boolean;
}

/**
 * Shared evaluation environment for `listFilter` and `headingFilter` leaf/post-H6 subtrees.
 */
export interface ListRenderEnv {
	readonly styles: readonly ListStyleMarker[];
	readonly projections: readonly ParsedPositionalArg[];
	readonly ctx: Context;
	readonly filterThis: LiquidFilterThis | void;
	readonly language: string;
	readonly limitTracker?: {
		steps: number;
		chars: number;
	};
}

/**
 * Advances the shared step counter on `env` and checks `ctx.renderLimit` every `1,024` steps.
 */
export function recordListRenderStep(env: ListRenderEnv): void {
	const tracker = env.limitTracker;
	if (!tracker) {
		return;
	}
	if ((++tracker.steps & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
		checkFilterRenderLimit(env.filterThis);
	}
}

/**
 * Adds emitted line characters (plus newline separator) to `env.limitTracker` and enforces
 * the active `RenderBudget.maxOutputChars` ceiling (via `env.filterThis`) before concatenation.
 */
export function recordListRenderLine(env: ListRenderEnv, line: string): void {
	const tracker = env.limitTracker;
	if (!tracker) {
		checkFilterOutputSize(line.length, env.filterThis);
		return;
	}
	tracker.chars += line.length + 1;
	checkFilterOutputSize(tracker.chars, env.filterThis);
}

/**
 * Returns own non-forbidden keys of `obj` whose values are non-vacuous.
 */
export function getNonVacuousKeys(obj: Record<string, unknown>): string[] {
	const keys: string[] = [];
	for (const key of Object.keys(obj)) {
		if (FORBIDDEN_KEYS.has(key)) continue;
		if (!isVacuousSortOrGroupValue(obj[key])) {
			keys.push(key);
		}
	}
	return keys;
}

function formatBulletLine(depth: number, marker: string, text: string): string {
	const indent = '  '.repeat(depth - 1);
	const contIndent = '  '.repeat(depth);
	const normalized = text.replace(/\r\n|\r|\n/g, `\n${contIndent}`);
	return `${indent}${marker}${normalized}`;
}

/**
 * Formats an arbitrary value as a single-line horizon atom (`scalar`, `(size+)` bucket badge,
 * or ellipsized `{...}` placeholder), or `null` if vacuous.
 */
export function formatHorizonAtom(val: unknown): string | null {
	if (isVacuousSortOrGroupValue(val)) return null;
	const u = unwrapLiquidValue(val);
	if (isGroupByBucket(u)) {
		const badge = `(${String(u.size)}+)`;
		if (isVacuousSortOrGroupValue(u.name)) {
			return badge;
		}
		const nameAtom = formatHorizonAtom(u.name) ?? '{...}';
		return `${nameAtom} ${badge}`;
	}
	if (isTreeNode(u)) {
		const itemAtom = formatHorizonAtom(u.item) ?? '{...}';
		return u.size > 0 ? `${itemAtom} (${String(u.size)}+)` : itemAtom;
	}
	if (isNormalizedTaskRecord(u)) {
		return formatTaskHorizonAtom(u);
	}
	const scalar = formatTableScalar(u);
	if (scalar !== null) return scalar;
	if (isPlainRecord(u)) return formatEllipsizedObject(u);
	if (Array.isArray(u)) return '{...}';
	return null;
}

function formatLeafItemAtHorizon(rawItem: unknown, env: ListRenderEnv): string | null {
	if (isVacuousSortOrGroupValue(rawItem)) return null;
	const u = unwrapLiquidValue(rawItem);
	if (isGroupByBucket(u)) {
		return formatHorizonAtom(u);
	}
	if (isTreeNode(u)) {
		const baseAtom = formatLeafItemAtHorizon(u.item, env);
		if (baseAtom === null) return null;
		return u.size > 0 ? `${baseAtom} (${String(u.size)}+)` : baseAtom;
	}
	if (isNormalizedTaskRecord(u) && env.projections.length === 0) {
		return formatTaskHorizonAtom(u);
	}
	if (isPlainRecord(u)) {
		const obj =
			env.projections.length > 0
				? projectRecordFromPositionalArgs(u, env.projections, env.ctx, {
						allowUnnamedSingleHeadline: true,
					})
				: u;
		const keys = getNonVacuousKeys(obj);
		if (keys.length === 0) return null;
		if (keys.length === 1) {
			return formatHorizonAtom(obj[keys[0]!]);
		}
		return formatEllipsizedObject(obj);
	}
	if (env.projections.length > 0) {
		if (
			env.projections.length === 1 &&
			env.projections[0]!.targetPath === null &&
			resolveDynamicLeafTargetSegmentsSync(env.projections[0]!, env.ctx) === null
		) {
			return formatHorizonAtom(evalExprWithItemSync(env.projections[0]!.expr, env.ctx, u));
		}
		return null;
	}
	return formatHorizonAtom(u);
}

function emitHorizonLine(
	parts: readonly string[],
	maxDepth: number,
	env: ListRenderEnv,
): RenderListResult {
	if (parts.length === 0) {
		return { lines: [], hitHorizon: false };
	}
	const joined = getConjunctionListFormatter(env.language).format(parts);
	const line = formatBulletLine(maxDepth + 1, '- ', joined);
	recordListRenderLine(env, line);
	return {
		lines: [line],
		hitHorizon: true,
	};
}

/**
 * Renders `keys` of a plain record `obj` as Markdown list items at `depth` (1-based).
 */
export function renderKeyValueEntriesAtDepth(
	obj: Record<string, unknown>,
	keys: readonly string[],
	depth: number,
	env: ListRenderEnv,
	startIndex = 0,
): RenderListResult {
	const maxDepth = env.styles.length;
	if (depth > maxDepth) {
		const parts: string[] = [];
		for (const k of keys) {
			recordListRenderStep(env);
			const atom = formatHorizonAtom(obj[k]);
			if (atom !== null) {
				parts.push(`${k}: ${atom}`);
			}
		}
		return emitHorizonLine(parts, maxDepth, env);
	}

	const lines: string[] = [];
	let hitHorizon = false;
	let itemIdx = startIndex;

	for (const k of keys) {
		recordListRenderStep(env);
		const rawVal = obj[k];
		if (isVacuousSortOrGroupValue(rawVal)) continue;
		const v = unwrapLiquidValue(rawVal);
		const marker = formatListMarker(env.styles, depth, itemIdx);
		const scalar = formatTableScalar(v);

		if (scalar !== null) {
			const line = formatBulletLine(depth, marker, `${k}: ${scalar}`);
			recordListRenderLine(env, line);
			lines.push(line);
			itemIdx++;
			continue;
		}

		if (isGroupByBucket(v)) {
			const headLine = formatBulletLine(depth, marker, k);
			recordListRenderLine(env, headLine);
			const bucketRes = renderGroupBucketAtDepth(v, depth + 1, 0, env, true);
			lines.push(headLine, ...bucketRes.lines);
			if (bucketRes.hitHorizon) hitHorizon = true;
			itemIdx++;
			continue;
		}

		if (isPlainRecord(v)) {
			const childKeys = getNonVacuousKeys(v);
			if (childKeys.length === 0) continue;
			const childRes = renderKeyValueEntriesAtDepth(v, childKeys, depth + 1, env);
			if (childRes.lines.length === 0) continue;
			const headLine = formatBulletLine(depth, marker, k);
			recordListRenderLine(env, headLine);
			lines.push(headLine, ...childRes.lines);
			if (childRes.hitHorizon) hitHorizon = true;
			itemIdx++;
			continue;
		}

		if (Array.isArray(v)) {
			const childRes = renderArrayAtDepth(v, depth + 1, env, false);
			if (childRes.lines.length === 0) continue;
			const headLine = formatBulletLine(depth, marker, k);
			recordListRenderLine(env, headLine);
			lines.push(headLine, ...childRes.lines);
			if (childRes.hitHorizon) hitHorizon = true;
			itemIdx++;
		}
	}

	return { lines, hitHorizon };
}

function renderObjectItemInArray(
	rawObj: Record<string, unknown>,
	depth: number,
	itemIndex: number,
	env: ListRenderEnv,
	applyLeafSelectors: boolean,
	neighbors?: WindowNeighbors,
): RenderListResult {
	const isTask = isNormalizedTaskRecord(rawObj);
	if (isTask && (!applyLeafSelectors || env.projections.length === 0)) {
		const marker = formatTaskListMarker(env.styles, depth, itemIndex, rawObj.symbol);
		const line = formatBulletLine(depth, marker, rawObj.text);
		recordListRenderLine(env, line);
		return { lines: [line], hitHorizon: false };
	}

	const obj =
		applyLeafSelectors && env.projections.length > 0
			? projectRecordFromPositionalArgs(rawObj, env.projections, env.ctx, {
					allowUnnamedSingleHeadline: true,
					neighbors,
				})
			: rawObj;
	const keys = getNonVacuousKeys(obj);
	if (keys.length === 0) {
		return { lines: [], hitHorizon: false };
	}

	const marker = isTask
		? formatTaskListMarker(env.styles, depth, itemIndex, rawObj.symbol)
		: formatListMarker(env.styles, depth, itemIndex);
	const firstKey = keys[0]!;
	const firstVal = unwrapLiquidValue(obj[firstKey]);

	if (keys.length === 1) {
		const scalar = formatTableScalar(firstVal);
		if (scalar !== null) {
			const line = formatBulletLine(depth, marker, scalar);
			recordListRenderLine(env, line);
			return { lines: [line], hitHorizon: false };
		}
		if (isGroupByBucket(firstVal)) {
			return renderGroupBucketAtDepth(firstVal, depth, itemIndex, env);
		}
		return renderKeyValueEntriesAtDepth(obj, keys, depth, env, itemIndex);
	}

	let hitHorizon = false;
	const firstScalar = formatTableScalar(firstVal);
	let headline: string;
	if (firstScalar !== null) {
		headline = firstScalar;
	} else {
		headline = `${firstKey}: ${formatHorizonAtom(firstVal) ?? '{...}'}`;
		hitHorizon = true;
	}

	const headLine = formatBulletLine(depth, marker, headline);
	recordListRenderLine(env, headLine);
	const restRes = renderKeyValueEntriesAtDepth(obj, keys.slice(1), depth + 1, env);
	if (restRes.hitHorizon) hitHorizon = true;
	return {
		lines: [headLine, ...restRes.lines],
		hitHorizon,
	};
}

/**
 * Renders a `GroupByBucket` subtree as a Markdown list starting at `depth` (1-based).
 */
export function renderGroupBucketAtDepth(
	bucket: GroupByBucket,
	depth: number,
	itemIndex: number,
	env: ListRenderEnv,
	forceHorizonIfBeyond = false,
): RenderListResult {
	recordListRenderStep(env);
	const maxDepth = env.styles.length;
	if (forceHorizonIfBeyond && depth > maxDepth) {
		const atom = formatHorizonAtom(bucket);
		return emitHorizonLine(atom !== null ? [atom] : [], maxDepth, env);
	}

	const nestedGroups = Array.isArray(bucket.groups) ? bucket.groups : undefined;
	const bucketItems = Array.isArray(bucket.items) ? bucket.items : [];
	let childRes: RenderListResult = { lines: [], hitHorizon: false };

	if (nestedGroups && nestedGroups.length > 0) {
		if (depth >= maxDepth) {
			const parts: string[] = [];
			for (const g of nestedGroups) {
				recordListRenderStep(env);
				const atom = formatHorizonAtom(g);
				if (atom !== null) parts.push(atom);
			}
			childRes = emitHorizonLine(parts, maxDepth, env);
		} else {
			const childLines: string[] = [];
			let anyHorizon = false;
			let childIdx = 0;
			for (const g of nestedGroups) {
				recordListRenderStep(env);
				if (!isGroupByBucket(g)) continue;
				const gRes = renderGroupBucketAtDepth(g, depth + 1, childIdx, env);
				childLines.push(...gRes.lines);
				if (gRes.hitHorizon) anyHorizon = true;
				childIdx++;
			}
			childRes = { lines: childLines, hitHorizon: anyHorizon };
		}
	} else if (bucketItems.length > 0) {
		childRes = renderArrayAtDepth(bucketItems, depth + 1, env, true);
	}

	const badge = childRes.hitHorizon ? `(${String(bucket.size)}+)` : `(${String(bucket.size)})`;
	let headline: string;
	if (isVacuousSortOrGroupValue(bucket.name)) {
		headline = badge;
	} else {
		const uName = unwrapLiquidValue(bucket.name);
		const nameScalar = formatTableScalar(uName);
		if (nameScalar !== null) {
			headline = `${nameScalar} ${badge}`;
		} else {
			headline = `${formatHorizonAtom(uName) ?? '{...}'} ${badge}`;
		}
	}

	const marker = formatListMarker(env.styles, depth, itemIndex);
	const headLine = formatBulletLine(depth, marker, headline);
	recordListRenderLine(env, headLine);
	return {
		lines: [headLine, ...childRes.lines],
		hitHorizon: childRes.hitHorizon,
	};
}

/**
 * Renders a `TreeNode` subtree as a Markdown list starting at `depth` (1-based).
 */
export function renderTreeNodeAtDepth(
	node: TreeNode,
	depth: number,
	itemIndex: number,
	env: ListRenderEnv,
): RenderListResult {
	recordListRenderStep(env);
	const maxDepth = env.styles.length;
	if (depth > maxDepth) {
		const atom = formatLeafItemAtHorizon(node, env);
		return emitHorizonLine(atom !== null ? [atom] : [], maxDepth, env);
	}

	const uItem = unwrapLiquidValue(node.item);
	let headRes: RenderListResult = { lines: [], hitHorizon: false };
	if (!isVacuousSortOrGroupValue(uItem)) {
		if (isPlainRecord(uItem)) {
			headRes = renderObjectItemInArray(uItem, depth, itemIndex, env, true);
		} else if (env.projections.length === 0) {
			const scalar = formatTableScalar(uItem) ?? formatHorizonAtom(uItem);
			if (scalar !== null) {
				const marker = formatListMarker(env.styles, depth, itemIndex);
				const line = formatBulletLine(depth, marker, scalar);
				recordListRenderLine(env, line);
				headRes = { lines: [line], hitHorizon: false };
			}
		}
	}

	const rawChildren = Array.isArray(node.children) ? node.children : [];
	if (rawChildren.length === 0) {
		return headRes;
	}

	const childRes = renderArrayAtDepth(rawChildren, depth + 1, env, true);
	if (headRes.lines.length === 0) {
		if (childRes.lines.length === 0) {
			return { lines: [], hitHorizon: false };
		}
		const marker = formatListMarker(env.styles, depth, itemIndex);
		const fallbackHead = formatBulletLine(depth, marker, '{...}');
		recordListRenderLine(env, fallbackHead);
		return {
			lines: [fallbackHead, ...childRes.lines],
			hitHorizon: childRes.hitHorizon,
		};
	}

	return {
		lines: [...headRes.lines, ...childRes.lines],
		hitHorizon: headRes.hitHorizon || childRes.hitHorizon,
	};
}

/**
 * Renders an array of items as a Markdown list starting at `depth` (1-based).
 */
export function renderArrayAtDepth(
	items: readonly unknown[],
	depth: number,
	env: ListRenderEnv,
	applyLeafSelectors: boolean,
): RenderListResult {
	const maxDepth = env.styles.length;
	if (depth > maxDepth) {
		const parts: string[] = [];
		for (const rawItem of items) {
			recordListRenderStep(env);
			const formatted = applyLeafSelectors
				? formatLeafItemAtHorizon(rawItem, env)
				: formatHorizonAtom(rawItem);
			if (formatted !== null) {
				parts.push(formatted);
			}
		}
		return emitHorizonLine(parts, maxDepth, env);
	}

	const lines: string[] = [];
	let hitHorizon = false;
	let itemIdx = 0;

	const pushSub = (res: RenderListResult): void => {
		if (res.lines.length > 0) {
			lines.push(...res.lines);
			if (res.hitHorizon) hitHorizon = true;
			itemIdx++;
		}
	};

	for (let rawIdx = 0; rawIdx < items.length; rawIdx++) {
		const rawEl = items[rawIdx];
		recordListRenderStep(env);
		if (isVacuousSortOrGroupValue(rawEl)) continue;
		const el = unwrapLiquidValue(rawEl);
		const neighbors: WindowNeighbors = getWindowNeighborsFromCollection(items, rawIdx);

		if (isGroupByBucket(el)) {
			pushSub(renderGroupBucketAtDepth(el, depth, itemIdx, env));
			continue;
		}
		if (isTreeNode(el)) {
			pushSub(renderTreeNodeAtDepth(el, depth, itemIdx, env));
			continue;
		}
		if (isPlainRecord(el)) {
			pushSub(
				renderObjectItemInArray(el, depth, itemIdx, env, applyLeafSelectors, neighbors),
			);
			continue;
		}
		if (applyLeafSelectors && env.projections.length > 0) {
			if (
				env.projections.length === 1 &&
				env.projections[0]!.targetPath === null &&
				resolveDynamicLeafTargetSegmentsSync(env.projections[0]!, env.ctx) === null
			) {
				const projectedScalar = formatTableScalar(
					evalExprWithItemSync(env.projections[0]!.expr, env.ctx, el, neighbors),
				);
				if (projectedScalar !== null && projectedScalar.length > 0) {
					const line = formatBulletLine(
						depth,
						formatListMarker(env.styles, depth, itemIdx),
						projectedScalar,
					);
					recordListRenderLine(env, line);
					lines.push(line);
					itemIdx++;
				}
			} else {
				const projectedObj = projectRecordFromPositionalArgs(el, env.projections, env.ctx, {
					allowUnnamedSingleHeadline: true,
					neighbors,
				});
				pushSub(renderObjectItemInArray(projectedObj, depth, itemIdx, env, false));
			}
			continue;
		}

		const scalar = formatTableScalar(el);
		if (scalar !== null) {
			const marker = formatListMarker(env.styles, depth, itemIdx);
			const line = formatBulletLine(depth, marker, scalar);
			recordListRenderLine(env, line);
			lines.push(line);
			itemIdx++;
			continue;
		}

		if (Array.isArray(el)) {
			const nonVacuous = el.filter((sub) => !isVacuousSortOrGroupValue(sub));
			if (nonVacuous.length === 0) continue;
			const marker = formatListMarker(env.styles, depth, itemIdx);
			const headAtom = formatHorizonAtom(nonVacuous[0]);
			if (headAtom === null) continue;
			if (
				unwrapLiquidValue(nonVacuous[0]) !== null &&
				formatTableScalar(nonVacuous[0]) === null
			) {
				hitHorizon = true;
			}
			const headLine = formatBulletLine(depth, marker, headAtom);
			recordListRenderLine(env, headLine);
			const restRes =
				nonVacuous.length > 1
					? renderArrayAtDepth(nonVacuous.slice(1), depth + 1, env, false)
					: { lines: [], hitHorizon: false };
			if (restRes.hitHorizon) hitHorizon = true;
			lines.push(headLine, ...restRes.lines);
			itemIdx++;
		}
	}

	return { lines, hitHorizon };
}

registerFilterPass1Validator('list', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| list'", err);
	assertAllowedNamedKeys(args, new Set(['markers']), "'| list'", err);
	assertNoAsClauses(args, "'| list'", err, { allowPositional: true, allowNamed: false });
	if (args.positional.length === 1 && args.positional[0]!.targetPath === null) {
		assertNotQuotedPropertyKey(args.positional[0]!.expr, '| list', err);
	} else {
		validateProjectionPositionalArgs(args.positional, '| list', err);
	}
});

/**
 * Liquid `list` filter:
 * `items | list [: <Expr> [as <TargetPath>], ...] [, markers: <Expr>]`.
 */
export const listFilter = markLazyFilter(function listFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): string {
	const unwrapped = unwrapCollectionInput(input, '| list');
	if (isVacuousSortOrGroupValue(unwrapped)) {
		return '';
	}

	const ctx = getFilterContext(this);
	const markersNamed = args.named.find((n) => n.key === 'markers');
	const styles = markersNamed
		? resolveListMarkers(evalExprOuterSync(markersNamed.expr, ctx))
		: DEFAULT_LIST_STYLES;
	const projections = args.positional;
	const language = readContextLanguage(ctx);

	const env: ListRenderEnv = {
		styles,
		projections,
		ctx,
		filterThis: this,
		language,
		limitTracker: { steps: 0, chars: 0 },
	};

	if (isGroupByBucket(unwrapped)) {
		const rendered = renderGroupBucketAtDepth(unwrapped, 1, 0, env).lines.join('\n');
		checkFilterOutputSize(rendered.length, this);
		return rendered;
	}

	if (isTreeNode(unwrapped)) {
		const rendered = renderTreeNodeAtDepth(unwrapped, 1, 0, env).lines.join('\n');
		checkFilterOutputSize(rendered.length, this);
		return rendered;
	}

	if (Array.isArray(unwrapped)) {
		const rendered = renderArrayAtDepth(unwrapped, 1, env, true).lines.join('\n');
		checkFilterOutputSize(rendered.length, this);
		return rendered;
	}

	if (isPlainRecord(unwrapped)) {
		if (isNormalizedTaskRecord(unwrapped)) {
			const rendered = renderObjectItemInArray(unwrapped, 1, 0, env, true).lines.join('\n');
			checkFilterOutputSize(rendered.length, this);
			return rendered;
		}
		const obj =
			projections.length > 0
				? projectRecordFromPositionalArgs(unwrapped, projections, ctx)
				: unwrapped;
		const keys = getNonVacuousKeys(obj);
		if (keys.length === 0) return '';
		const rendered = renderKeyValueEntriesAtDepth(obj, keys, 1, env).lines.join('\n');
		checkFilterOutputSize(rendered.length, this);
		return rendered;
	}

	if (projections.length > 0) {
		return '';
	}

	const scalar = formatTableScalar(unwrapped);
	if (scalar !== null) {
		const marker = formatListMarker(styles, 1, 0);
		const rendered = formatBulletLine(1, marker, scalar);
		checkFilterOutputSize(rendered.length, this);
		return rendered;
	}

	return '';
});
