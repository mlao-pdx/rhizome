import { type Context, evalQuotedToken, TypeGuards } from 'liquidjs';
import type { GroupByBucket } from './group-filter';
import { hasClassifierSegmentSubToken } from './liquid-4vl-tokens';
import {
	DEFAULT_LIST_STYLES,
	formatHorizonAtom,
	formatListMarker,
	isGroupByBucket,
	type ListRenderEnv,
	recordListRenderLine,
	recordListRenderStep,
	renderArrayAtDepth,
	renderGroupBucketAtDepth,
	resolveListMarkers,
} from './list-filter';
import { getFilterContext, isPlainRecord, type LiquidFilterThis } from './projection-evaluator';
import { checkFilterOutputSize } from './render-limits';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	assertNotQuotedPropertyKey,
	EMPTY_PARSED_ARG_LIST,
	markLazyFilter,
	type ParsedArgList,
	registerFilterPass1Validator,
	resolveStaticTargetSegments,
} from './rhizome-arg-parser';
import { evalExprOuterSync, evalExprWithItemSync } from './rhizome-context-scope';
import { isVacuousSortOrGroupValue, readContextLanguage } from './sort-group-filters';
import { formatTableScalar } from './table-filter';
import {
	normalizeInitialHeadingLevel,
	readContextHeadingLevel,
	unwrapLiquidValue,
} from './temporal-drop';

export { parseHeadingTagArgs, registerHeadingTag } from './heading-tag';

/**
 * Valid level specifier for `{% heading ... %}` and `| heading: level: ...`: an integer `1..6`
 * or a single-step relative adjustment (`'promote'` or `'demote'`).
 */
export type HeadingLevelSpec = 1 | 2 | 3 | 4 | 5 | 6 | 'promote' | 'demote';

/**
 * Minimal structural shape of an Obsidian `HeadingCache` entry for resolving the host
 * note's enclosing heading level above a `rhizome` codeblock.
 */
export interface HostHeadingCacheLike {
	readonly level?: number;
	readonly position?: {
		readonly start?: {
			readonly line?: number;
		};
	};
}

/**
 * Resolves the 1..6 heading level of the last heading in the host note whose 0-based
 * `position.start.line` precedes `lineStart`, or `0` when no heading precedes the codeblock.
 */
export function resolveCodeBlockHeadingLevel(
	headings: readonly HostHeadingCacheLike[] | null | undefined,
	lineStart: number | null | undefined,
): number {
	if (
		!headings ||
		!Array.isArray(headings) ||
		typeof lineStart !== 'number' ||
		!Number.isFinite(lineStart) ||
		lineStart <= 0
	) {
		return 0;
	}
	const list: readonly HostHeadingCacheLike[] = headings;
	let bestLine = -1;
	let bestLevel = 0;
	for (const h of list) {
		const hLine = h.position?.start?.line;
		const hLevel = h.level;
		if (
			typeof hLine === 'number' &&
			Number.isFinite(hLine) &&
			typeof hLevel === 'number' &&
			Number.isFinite(hLevel) &&
			hLine < lineStart &&
			hLine >= bestLine
		) {
			bestLine = hLine;
			bestLevel = normalizeInitialHeadingLevel(hLevel);
		}
	}
	return bestLevel;
}

/**
 * Parses a single value as a `HeadingLevelSpec` (`1..6`, `'promote'`, or `'demote'`),
 * returning `null` if it does not match.
 */
export function parseHeadingLevelSpec(raw: unknown): HeadingLevelSpec | null {
	const u = unwrapLiquidValue(raw);
	if (typeof u === 'number') {
		if (Number.isInteger(u) && u >= 1 && u <= 6) {
			return u as 1 | 2 | 3 | 4 | 5 | 6;
		}
		return null;
	}
	if (typeof u === 'string') {
		const trimmed = u.trim();
		const cleaned =
			trimmed.length >= 2 &&
			((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
				(trimmed.startsWith("'") && trimmed.endsWith("'")))
				? trimmed.slice(1, -1).trim()
				: trimmed;
		if (/^[1-6]$/.test(cleaned)) {
			return Number(cleaned) as 1 | 2 | 3 | 4 | 5 | 6;
		}
		const lower = cleaned.toLowerCase();
		if (lower === 'promote') return 'promote';
		if (lower === 'demote') return 'demote';
	}
	return null;
}

/**
 * Applies a `HeadingLevelSpec` to `currentLevel` without clamping.
 */
export function resolveHeadingLevel(currentLevel: number, spec: HeadingLevelSpec | null): number {
	if (spec === null) return currentLevel;
	if (spec === 'promote') return currentLevel - 1;
	if (spec === 'demote') return currentLevel + 1;
	return spec;
}

/**
 * Clamps a logical heading level to the valid Markdown ATX heading range `1..6`.
 */
export function clampHeadingLevel(level: number): 1 | 2 | 3 | 4 | 5 | 6 {
	if (!Number.isFinite(level)) return 1;
	return Math.max(1, Math.min(6, Math.trunc(level))) as 1 | 2 | 3 | 4 | 5 | 6;
}

function formatHeadingEntry(level: number, rawText: string): string | null {
	const normalized = rawText.replace(/\r\n|\r|\n/g, ' ').trim();
	if (normalized.length === 0) return null;
	const clamped = clampHeadingLevel(level);
	return `${'#'.repeat(clamped)} ${normalized}`;
}

function renderGroupBucketAsHeading(
	bucket: GroupByBucket,
	level: number,
	env: ListRenderEnv,
	itemIndex = 0,
): string[] {
	recordListRenderStep(env);
	if (level > 6) {
		return renderGroupBucketAtDepth(bucket, 1, itemIndex, env).lines;
	}

	let headline: string;
	if (isVacuousSortOrGroupValue(bucket.name)) {
		headline = 'Missing value';
	} else {
		const uName = unwrapLiquidValue(bucket.name);
		headline = formatTableScalar(uName) ?? formatHorizonAtom(uName) ?? '{...}';
	}

	const lines: string[] = [];
	const headerLine = formatHeadingEntry(level, headline);
	if (headerLine !== null) {
		recordListRenderLine(env, headerLine);
		lines.push(headerLine);
	}

	const nestedGroups = Array.isArray(bucket.groups) ? bucket.groups : undefined;
	const bucketItems = Array.isArray(bucket.items) ? bucket.items : [];

	if (nestedGroups && nestedGroups.length > 0) {
		let childIdx = 0;
		for (const g of nestedGroups) {
			recordListRenderStep(env);
			if (!isGroupByBucket(g)) continue;
			lines.push(...renderGroupBucketAsHeading(g, level + 1, env, childIdx));
			childIdx++;
		}
	} else if (bucketItems.length > 0) {
		lines.push(...renderArrayAtDepth(bucketItems, 1, env, true).lines);
	}

	return lines;
}

function formatHeadingOrFallbackLine(
	level: number,
	rawText: string,
	env: ListRenderEnv,
	itemIndex: number,
): string | null {
	const normalized = rawText.replace(/\r\n|\r|\n/g, ' ').trim();
	if (normalized.length === 0) return null;
	if (level > 6) {
		const marker = formatListMarker(env.styles, 1, itemIndex);
		return `${marker}${normalized}`;
	}
	const clamped = clampHeadingLevel(level);
	return `${'#'.repeat(clamped)} ${normalized}`;
}

registerFilterPass1Validator('heading', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| heading'", err);
	assertAllowedNamedKeys(args, new Set(['level', 'markers']), "'| heading'", err);
	assertNoAsClauses(args, "'| heading'", err);
	for (const pos of args.positional) {
		const isStaticLevelLiteral =
			(TypeGuards.isNumberToken(pos.expr) && parseHeadingLevelSpec(pos.rawExpr) !== null) ||
			(TypeGuards.isQuotedToken(pos.expr) &&
				parseHeadingLevelSpec(evalQuotedToken(pos.expr)) !== null);
		if (isStaticLevelLiteral) {
			throw err(
				`Pass heading level via named 'level:' option in '| heading' (e.g. '| heading: level: ${pos.rawExpr}'). Positional arguments project leaf items.`,
			);
		}
	}
	if (args.positional.length === 1) {
		assertNotQuotedPropertyKey(args.positional[0]!.expr, '| heading', err);
	} else if (args.positional.length >= 2) {
		for (const pos of args.positional) {
			assertNotQuotedPropertyKey(pos.expr, '| heading', err);
			const staticSegs = resolveStaticTargetSegments(pos);
			const isDynamicBracketPath =
				staticSegs === null &&
				TypeGuards.isPropertyAccessToken(pos.expr) &&
				pos.expr.variable === undefined &&
				pos.expr.props.length >= 2 &&
				!hasClassifierSegmentSubToken(pos.expr);
			if (staticSegs === null && !isDynamicBracketPath) {
				throw err(
					`Expression '${pos.rawExpr}' in '| heading' must be a property path when multiple leaf projections are passed (note: 'as <TargetPath>' aliases are not supported on '| heading').`,
				);
			}
		}
	}
});

function renderProjectedScalarOrBucketAsHeading(
	el: unknown,
	projections: ParsedArgList['positional'],
	ctx: Context,
	startBucketLevel: number,
	env: ListRenderEnv,
	itemIdxRef: { value: number },
): string[] {
	if (projections.length === 1) {
		const projected = unwrapLiquidValue(evalExprWithItemSync(projections[0]!.expr, ctx, el));
		if (isVacuousSortOrGroupValue(projected)) {
			return [];
		}
		if (isGroupByBucket(projected)) {
			const res = renderGroupBucketAsHeading(
				projected,
				startBucketLevel,
				env,
				itemIdxRef.value,
			);
			itemIdxRef.value++;
			return res;
		}
		const scalar = formatTableScalar(projected);
		if (scalar !== null) {
			const hLine = formatHeadingOrFallbackLine(
				startBucketLevel,
				scalar,
				env,
				itemIdxRef.value,
			);
			if (hLine !== null) {
				itemIdxRef.value++;
				recordListRenderLine(env, hLine);
				return [hLine];
			}
		}
		return [];
	}

	if (projections.length === 0 && !isPlainRecord(el) && !Array.isArray(el)) {
		const scalar = formatTableScalar(el);
		if (scalar !== null) {
			const hLine = formatHeadingOrFallbackLine(
				startBucketLevel,
				scalar,
				env,
				itemIdxRef.value,
			);
			if (hLine !== null) {
				itemIdxRef.value++;
				recordListRenderLine(env, hLine);
				return [hLine];
			}
		}
	}

	return [];
}

/**
 * Liquid `heading` filter:
 * `items | heading [: <LeafProjection>, ...] [, level: <Expr>, markers: <Expr>]`.
 *
 * Renders scalar values and recursive `GroupByBucket` hierarchies as Markdown ATX headings
 * (`H1..H6`), falling back automatically to `list` past `H6`. Plain-record decomposition
 * and `as <TargetPath>` aliases on `heading` are retired.
 */
export const headingFilter = markLazyFilter(function headingFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): string {
	const unwrapped = unwrapLiquidValue(input);
	if (isVacuousSortOrGroupValue(unwrapped)) {
		return '';
	}

	const ctx = getFilterContext(this);
	const levelNamed = args.named.find((n) => n.key === 'level');
	let levelSpec: HeadingLevelSpec | null = null;
	if (levelNamed !== undefined) {
		const rawLevel = evalExprOuterSync(levelNamed.expr, ctx);
		levelSpec = parseHeadingLevelSpec(rawLevel);
		if (levelSpec === null && rawLevel !== null && rawLevel !== undefined) {
			throw new Error(
				"Option 'level:' in '| heading' must evaluate to an integer 1..6, '\"promote\"', or '\"demote\"'.",
			);
		}
	}

	const markersNamed = args.named.find((n) => n.key === 'markers');
	const styles = markersNamed
		? resolveListMarkers(evalExprOuterSync(markersNamed.expr, ctx))
		: DEFAULT_LIST_STYLES;
	const projections = args.positional;

	const language = readContextLanguage(ctx);
	const ambientLevel = readContextHeadingLevel(ctx);
	const resolvedLevel = resolveHeadingLevel(ambientLevel, levelSpec);
	const startBucketLevel = Math.max(1, Math.trunc(resolvedLevel));

	const env: ListRenderEnv = {
		styles,
		projections,
		ctx,
		filterThis: this,
		language,
		limitTracker: { steps: 0, chars: 1 },
	};

	let lines: string[] = [];

	if (isGroupByBucket(unwrapped)) {
		lines = renderGroupBucketAsHeading(unwrapped, startBucketLevel, env, 0);
	} else if (Array.isArray(unwrapped)) {
		const itemIdxRef = { value: 0 };
		for (const rawEl of unwrapped) {
			recordListRenderStep(env);
			if (isVacuousSortOrGroupValue(rawEl)) continue;
			const el = unwrapLiquidValue(rawEl);

			if (isGroupByBucket(el)) {
				lines.push(
					...renderGroupBucketAsHeading(el, startBucketLevel, env, itemIdxRef.value),
				);
				itemIdxRef.value++;
				continue;
			}

			lines.push(
				...renderProjectedScalarOrBucketAsHeading(
					el,
					projections,
					ctx,
					startBucketLevel,
					env,
					itemIdxRef,
				),
			);
		}
	} else {
		lines = renderProjectedScalarOrBucketAsHeading(
			unwrapped,
			projections,
			ctx,
			startBucketLevel,
			env,
			{ value: 0 },
		);
	}

	if (lines.length === 0) {
		return '';
	}
	const rendered = `\n${lines.join('\n')}\n`;
	checkFilterOutputSize(rendered.length, this);
	return rendered;
});
