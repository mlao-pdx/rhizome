import { extractBasenameFromPath, extractParentFromPath, stripTargetSubpath } from '@core/search';
import type { Context, Liquid } from 'liquidjs';
import { isDurationDropInstance } from './duration-drop';
import { embedFilter } from './embed-filter';
import { getFilterContext, isPlainRecord, type LiquidFilterThis } from './projection-evaluator';
import {
	checkFilterOutputSize,
	checkFilterRenderLimit,
	FILTER_LIMIT_CHECK_STRIDE,
} from './render-limits';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	EMPTY_PARSED_ARG_LIST,
	markLazyFilter,
	markStructuredEagerFilter,
	type ParsedArgList,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import { evalExprWithItemSync } from './rhizome-context-scope';
import { TemporalDrop, unwrapLiquidValue } from './temporal-drop';
import { getWindowNeighborsFromCollection, type WindowNeighbors } from './window-filter';

export { embedFilter };

for (const zeroArgPathFilter of ['path', 'parent', 'basename'] as const) {
	registerFilterPass1Validator(zeroArgPathFilter, (args, _name, err) => {
		const syntax = `| ${zeroArgPathFilter}`;
		assertNoDirectionModifiers(args, `'${syntax}'`, err);
		assertNoAsClauses(args, `'${syntax}'`, err);
		assertAllowedNamedKeys(args, new Set(), `'${syntax}'`, err);
		if (args.positional.length > 0) {
			throw err(`'${syntax}' takes no arguments.`);
		}
	});
}

registerFilterPass1Validator('wikilink', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| wikilink'", err);
	assertNoAsClauses(args, "'| wikilink'", err);
	const embedArg = args.named.find((n) => n.key === 'embed');
	if (embedArg !== undefined) {
		const embedErr = err(
			"Option 'embed:' on '| wikilink' is retired; use '| embed' instead.",
		) as Error & { hint?: string };
		embedErr.hint = "Use '| embed' instead of retired 'embed:' on '| wikilink'.";
		throw embedErr;
	}
	assertAllowedNamedKeys(args, new Set(['subpath']), "'| wikilink'", err);
	if (args.positional.length > 1) {
		throw err(
			"'| wikilink' accepts at most 1 positional label argument (plus optional 'subpath:').",
		);
	}
});

function isLinkRecordLike(rec: Record<string, unknown>): boolean {
	return 'target' in rec && 'subpath' in rec && 'source' in rec;
}

function extractNotePathOrNull(rec: Record<string, unknown>): string | null {
	if ('file' in rec && isPlainRecord(rec.file) && typeof rec.file.path === 'string') {
		return rec.file.path;
	}
	return null;
}

function extractTargetCandidateString(val: unknown): string | null {
	const u = unwrapLiquidValue(val);
	if (typeof u === 'string') {
		return u;
	}
	if (isPlainRecord(u)) {
		const notePath = extractNotePathOrNull(u);
		if (notePath !== null) {
			return notePath;
		}
		if (isLinkRecordLike(u)) {
			if (typeof u.path === 'string') {
				return u.path;
			}
			return typeof u.target === 'string' ? u.target : null;
		}
		if (typeof u.path === 'string') {
			return u.path;
		}
		if (typeof u.origin === 'string') {
			return u.origin;
		}
	}
	return null;
}

function mapScalarOrArray<T>(
	ctxThis: LiquidFilterThis | void,
	input: unknown,
	fn: (el: unknown) => T,
): T | T[] {
	const u = unwrapLiquidValue(input);
	if (Array.isArray(u)) {
		const out: T[] = [];
		for (let i = 0; i < u.length; i++) {
			if (i % FILTER_LIMIT_CHECK_STRIDE === 0) {
				checkFilterRenderLimit(ctxThis);
			}
			out.push(fn(u[i]));
		}
		return out;
	}
	checkFilterRenderLimit(ctxThis);
	return fn(u);
}

/**
 * `path`: extracts vault file path (`VaultQueryMatch -> file.path`, `NormalizedLink -> path`, `string -> strips #...`).
 */
export const pathFilter = markStructuredEagerFilter(function pathFilterImpl(
	this: LiquidFilterThis | void,
	value: unknown,
): unknown {
	return mapScalarOrArray(this, value, (rawEl) => {
		const el = unwrapLiquidValue(rawEl);
		if (isPlainRecord(el)) {
			const notePath = extractNotePathOrNull(el);
			if (notePath !== null) return notePath;
			if (isLinkRecordLike(el)) {
				return typeof el.path === 'string' ? el.path : null;
			}
			if (typeof el.path === 'string') return el.path;
			if (typeof el.origin === 'string') return stripTargetSubpath(el.origin);
			return '';
		}
		if (typeof el === 'string') {
			return stripTargetSubpath(el);
		}
		return '';
	});
});

/**
 * `parent`: strips `#...` if present and returns parent folder path (`""` at vault root).
 */
export const parentFilter = markStructuredEagerFilter(function parentFilterImpl(
	this: LiquidFilterThis | void,
	value: unknown,
): unknown {
	return mapScalarOrArray(this, value, (rawEl) => {
		const target = extractTargetCandidateString(rawEl);
		return target === null ? '' : extractParentFromPath(target);
	});
});

/**
 * `basename`: strips `#...` if present and returns leaf filename without final extension.
 */
export const basenameFilter = markStructuredEagerFilter(function basenameFilterImpl(
	this: LiquidFilterThis | void,
	value: unknown,
): unknown {
	return mapScalarOrArray(this, value, (rawEl) => {
		const target = extractTargetCandidateString(rawEl);
		return target === null ? '' : extractBasenameFromPath(target);
	});
});

export function sanitizeWikilinkTargetPart(raw: string): string {
	return raw.replace(/[\r\n[\]|]+/g, ' ').trim();
}

export function sanitizeWikilinkLabelPart(raw: string): string {
	return raw
		.replace(/\r?\n/g, ' ')
		.replace(/[[\]]+/g, '')
		.replace(/\|/g, ' - ')
		.trim();
}

export function coerceLabelScalar(val: unknown): string | null {
	const u = unwrapLiquidValue(val);
	if (u === null || u === undefined || u === false) return null;
	if (typeof u === 'string') return u;
	if (u instanceof TemporalDrop || isDurationDropInstance(u)) return u.toString();
	if (typeof u === 'number' || typeof u === 'boolean') return String(u);
	return null;
}

function formatSingleWikilink(
	rawEl: unknown,
	args: ParsedArgList,
	ctx: Context,
	neighbors?: WindowNeighbors,
): string {
	const el = unwrapLiquidValue(rawEl);
	if (el === null || el === undefined) return '';

	let baseTarget = '';
	let intrinsicLabel: string | null = null;

	if (typeof el === 'string') {
		baseTarget = el.trim();
	} else if (isPlainRecord(el)) {
		const notePath = extractNotePathOrNull(el);
		if (notePath !== null) {
			baseTarget = notePath;
		} else if (isLinkRecordLike(el)) {
			baseTarget = typeof el.target === 'string' ? el.target : '';
			intrinsicLabel = typeof el.label === 'string' && el.label.length > 0 ? el.label : null;
		} else if (typeof el.path === 'string') {
			baseTarget = el.path;
		} else if (typeof el.origin === 'string') {
			baseTarget = el.origin;
		}
	}

	if (baseTarget.length === 0) {
		return '';
	}

	let effectiveTarget = baseTarget;
	const subpathNamed = args.named.find((n) => n.key === 'subpath');
	if (subpathNamed !== undefined) {
		const rawSubVal = coerceLabelScalar(
			evalExprWithItemSync(subpathNamed.expr, ctx, el, neighbors),
		);
		const baseWithoutSub = stripTargetSubpath(baseTarget);
		if (rawSubVal === null || rawSubVal.trim().length === 0) {
			effectiveTarget = baseWithoutSub;
		} else {
			const trimmedSub = rawSubVal.trim();
			const normSub = trimmedSub.startsWith('#') ? trimmedSub : `#${trimmedSub}`;
			effectiveTarget = `${baseWithoutSub}${normSub}`;
		}
	}

	const cleanTarget = sanitizeWikilinkTargetPart(effectiveTarget);
	if (cleanTarget.length === 0) {
		return '';
	}

	const labelPos = args.positional[0];
	if (labelPos !== undefined) {
		const evaluatedLabel = coerceLabelScalar(
			evalExprWithItemSync(labelPos.expr, ctx, el, neighbors),
		);
		if (evaluatedLabel !== null) {
			const cleanLabel = sanitizeWikilinkLabelPart(evaluatedLabel);
			if (cleanLabel.length === 0) {
				return `[[${cleanTarget}]]`;
			}
			return `[[${cleanTarget}|${cleanLabel}]]`;
		}
	}

	if (intrinsicLabel !== null) {
		const cleanIntrinsic = sanitizeWikilinkLabelPart(intrinsicLabel);
		if (cleanIntrinsic.length > 0) {
			return `[[${cleanTarget}|${cleanIntrinsic}]]`;
		}
	}

	const defaultLabel = sanitizeWikilinkLabelPart(extractBasenameFromPath(cleanTarget));
	if (defaultLabel.length === 0 || defaultLabel === cleanTarget) {
		return `[[${cleanTarget}]]`;
	}
	return `[[${cleanTarget}|${defaultLabel}]]`;
}

/**
 * `wikilink [: <LabelExpr>, subpath: <SubpathExpr>]` filter.
 */
export function wikilinkFilter(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): string | string[] {
	const ctx = getFilterContext(this);
	const u = unwrapLiquidValue(input);
	if (Array.isArray(u)) {
		const items: readonly unknown[] = u;
		let totalChars = 0;
		const out: string[] = [];
		for (let i = 0; i < items.length; i++) {
			if (i % FILTER_LIMIT_CHECK_STRIDE === 0) {
				checkFilterRenderLimit(this);
			}
			const neighbors = getWindowNeighborsFromCollection(items, i);
			const formatted = formatSingleWikilink(items[i], args, ctx, neighbors);
			totalChars += formatted.length;
			checkFilterOutputSize(totalChars, this);
			out.push(formatted);
		}
		return out;
	}

	checkFilterRenderLimit(this);
	const formatted = formatSingleWikilink(u, args, ctx);
	checkFilterOutputSize(formatted.length, this);
	return formatted;
}

/**
 * Registers Rhizome's path decomposition filters (`path`, `parent`, `basename`), `| wikilink`, and `| embed` on `liquid`.
 */
export function registerPathAndWikilinkFilters(liquid: Liquid): void {
	liquid.registerFilter('path', pathFilter);
	liquid.registerFilter('parent', parentFilter);
	liquid.registerFilter('basename', basenameFilter);
	liquid.registerFilter(
		'wikilink',
		markLazyFilter(function (
			this: { context: Context; liquid: Liquid },
			input: unknown,
			args: ParsedArgList,
		) {
			return wikilinkFilter.call(this, input, args);
		}),
	);
	liquid.registerFilter(
		'embed',
		markLazyFilter(function (
			this: { context: Context; liquid: Liquid },
			input: unknown,
			args: ParsedArgList,
		) {
			return embedFilter.call(this, input, args);
		}),
	);
}
