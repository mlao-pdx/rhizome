import { stripTargetSubpath } from '@core/search';
import { type Context, evalQuotedToken, TypeGuards } from 'liquidjs';
import {
	coerceLabelScalar,
	sanitizeWikilinkLabelPart,
	sanitizeWikilinkTargetPart,
} from './path-wikilink-filters';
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
	type ParsedArgList,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import { evalExprWithItemSync } from './rhizome-context-scope';
import { unwrapLiquidValue } from './temporal-drop';
import { getWindowNeighborsFromCollection, type WindowNeighbors } from './window-filter';

const ALLOWED_EMBED_NAMED_KEYS: ReadonlySet<string> = new Set(['subpath', 'size', 'page', 'alt']);
const EXTERNAL_HTTP_URL_RE = /^https?:\/\//i;
const DIMENSION_SIZE_RE = /^([1-9]\d*)(?:x([1-9]\d*))?$/i;
const POSITIVE_INT_STRING_RE = /^[1-9]\d*$/;

interface ParsedEmbedSize {
	readonly formatted: string;
	readonly heightOnly: number;
}

function parseEmbedSizeOption(
	rawVal: unknown,
	createError: (message: string) => Error,
): ParsedEmbedSize | null {
	const u = unwrapLiquidValue(rawVal);
	if (u === null || u === undefined || u === '') return null;
	if (typeof u === 'number') {
		if (!Number.isInteger(u) || u < 1) {
			throw createError(
				`Option 'size:' in '| embed' must be a positive integer width (e.g. '300') or '"<width>x<height>"' dimension, got '${String(u)}'.`,
			);
		}
		return { formatted: String(u), heightOnly: u };
	}
	if (typeof u === 'string') {
		const trimmed = u.trim();
		if (trimmed.length === 0) return null;
		const match = DIMENSION_SIZE_RE.exec(trimmed);
		if (!match) {
			throw createError(
				`Option 'size:' in '| embed' must be a positive integer width (e.g. '300') or '"<width>x<height>"' dimension (e.g. '"400x250"'), got '${trimmed}'.`,
			);
		}
		const w = Number(match[1]!);
		const h = match[2] !== undefined ? Number(match[2]) : null;
		return {
			formatted: h !== null ? `${String(w)}x${String(h)}` : String(w),
			heightOnly: h !== null ? h : w,
		};
	}
	throw createError(
		"Option 'size:' in '| embed' must evaluate to a positive integer or '\"<width>x<height>\"' string.",
	);
}

function parseEmbedPageOption(
	rawVal: unknown,
	createError: (message: string) => Error,
): number | null {
	const u = unwrapLiquidValue(rawVal);
	if (u === null || u === undefined || u === '') return null;
	if (typeof u === 'number') {
		if (!Number.isInteger(u) || u < 1) {
			throw createError(
				`Option 'page:' in '| embed' must be a positive integer (>= 1), got '${String(u)}'.`,
			);
		}
		return u;
	}
	if (typeof u === 'string') {
		const trimmed = u.trim();
		if (trimmed.length === 0) return null;
		if (POSITIVE_INT_STRING_RE.test(trimmed)) {
			return Number(trimmed);
		}
		throw createError(
			`Option 'page:' in '| embed' must be a positive integer (>= 1), got '${trimmed}'.`,
		);
	}
	throw createError("Option 'page:' in '| embed' must evaluate to a positive integer (>= 1).");
}

registerFilterPass1Validator('embed', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| embed'", err);
	assertNoAsClauses(args, "'| embed'", err);
	assertAllowedNamedKeys(args, ALLOWED_EMBED_NAMED_KEYS, "'| embed'", err);
	if (args.positional.length > 0) {
		throw err(
			"'| embed' takes no positional arguments; pass named options 'subpath:', 'size:', 'page:', and/or 'alt:'.",
		);
	}
	const sizeArg = args.named.find((n) => n.key === 'size');
	if (sizeArg) {
		const tok = sizeArg.expr;
		if (TypeGuards.isQuotedToken(tok)) {
			parseEmbedSizeOption(evalQuotedToken(tok), err);
		} else if (TypeGuards.isNumberToken(tok)) {
			parseEmbedSizeOption(Number(sizeArg.rawExpr), err);
		} else if (TypeGuards.isLiteralToken(tok) || TypeGuards.isRangeToken(tok)) {
			throw err(
				`Option 'size:' in '| embed' must be a positive integer or '"<width>x<height>"' dimension, got '${sizeArg.rawExpr}'.`,
			);
		}
	}
	const pageArg = args.named.find((n) => n.key === 'page');
	if (pageArg) {
		const tok = pageArg.expr;
		if (TypeGuards.isQuotedToken(tok)) {
			parseEmbedPageOption(evalQuotedToken(tok), err);
		} else if (TypeGuards.isNumberToken(tok)) {
			parseEmbedPageOption(Number(pageArg.rawExpr), err);
		} else if (TypeGuards.isLiteralToken(tok) || TypeGuards.isRangeToken(tok)) {
			throw err(
				`Option 'page:' in '| embed' must be a positive integer (>= 1), got '${pageArg.rawExpr}'.`,
			);
		}
	}
});

function extractEmbedBaseTarget(el: unknown): string {
	if (typeof el === 'string') {
		return el.trim();
	}
	if (isPlainRecord(el)) {
		if ('file' in el && isPlainRecord(el.file) && typeof el.file.path === 'string') {
			return el.file.path.trim();
		}
		if ('target' in el && 'subpath' in el && 'source' in el && typeof el.target === 'string') {
			return el.target.trim();
		}
		if (typeof el.path === 'string') {
			return el.path.trim();
		}
		if (typeof el.origin === 'string') {
			return el.origin.trim();
		}
	}
	return '';
}

function formatSingleEmbed(
	rawEl: unknown,
	args: ParsedArgList,
	ctx: Context,
	neighbors?: WindowNeighbors,
): string {
	const el = unwrapLiquidValue(rawEl);
	if (el === null || el === undefined) return '';
	const baseTarget = extractEmbedBaseTarget(el);
	if (baseTarget.length === 0) return '';

	const subpathNamed = args.named.find((n) => n.key === 'subpath');
	const sizeNamed = args.named.find((n) => n.key === 'size');
	const pageNamed = args.named.find((n) => n.key === 'page');
	const altNamed = args.named.find((n) => n.key === 'alt');

	const rawSub =
		subpathNamed !== undefined
			? coerceLabelScalar(evalExprWithItemSync(subpathNamed.expr, ctx, el, neighbors))
			: undefined;
	const parsedSize =
		sizeNamed !== undefined
			? parseEmbedSizeOption(
					evalExprWithItemSync(sizeNamed.expr, ctx, el, neighbors),
					(m) => new Error(m),
				)
			: null;
	const parsedPage =
		pageNamed !== undefined
			? parseEmbedPageOption(
					evalExprWithItemSync(pageNamed.expr, ctx, el, neighbors),
					(m) => new Error(m),
				)
			: null;
	const rawAlt =
		altNamed !== undefined
			? coerceLabelScalar(evalExprWithItemSync(altNamed.expr, ctx, el, neighbors))
			: null;
	const cleanAlt = rawAlt !== null ? sanitizeWikilinkLabelPart(rawAlt) : '';

	if (EXTERNAL_HTTP_URL_RE.test(baseTarget)) {
		let url = baseTarget.replace(/[\r\n\t]+/g, '').trim();
		if (rawSub !== undefined) {
			const hashIdx = url.indexOf('#');
			const withoutFrag = hashIdx === -1 ? url : url.slice(0, hashIdx);
			const subTrimmed =
				rawSub !== null
					? rawSub
							.replace(/[\r\n\t]+/g, ' ')
							.trim()
							.replace(/^#+/, '')
					: '';
			url = subTrimmed.length > 0 ? `${withoutFrag}#${subTrimmed}` : withoutFrag;
		}
		const safeUrl = url
			.replace(/</g, '%3C')
			.replace(/>/g, '%3E')
			.replace(/\(/g, '%28')
			.replace(/\)/g, '%29')
			.replace(/ /g, '%20');
		let bracketInner = '';
		if (cleanAlt.length > 0 && parsedSize !== null) {
			bracketInner = `${cleanAlt}|${parsedSize.formatted}`;
		} else if (cleanAlt.length > 0) {
			bracketInner = cleanAlt;
		} else if (parsedSize !== null) {
			bracketInner = parsedSize.formatted;
		}
		return `![${bracketInner}](${safeUrl})`;
	}

	const baseWithoutSub = stripTargetSubpath(baseTarget);
	if (/\.pdf$/i.test(baseWithoutSub)) {
		const cleanPdfPath = sanitizeWikilinkTargetPart(baseWithoutSub);
		if (cleanPdfPath.length === 0) return '';
		let pdfFragment = '';
		if (parsedPage !== null || parsedSize !== null) {
			const params: string[] = [];
			if (parsedPage !== null) params.push(`page=${String(parsedPage)}`);
			if (parsedSize !== null) params.push(`height=${String(parsedSize.heightOnly)}`);
			pdfFragment = `#${params.join('&')}`;
		} else if (rawSub !== undefined) {
			const subTrim =
				rawSub !== null ? sanitizeWikilinkTargetPart(rawSub).replace(/^#+/, '') : '';
			if (subTrim.length > 0) pdfFragment = `#${subTrim}`;
		} else {
			const hashIdx = baseTarget.indexOf('#');
			if (hashIdx !== -1) {
				const existingSub = sanitizeWikilinkTargetPart(baseTarget.slice(hashIdx + 1));
				if (existingSub.length > 0) pdfFragment = `#${existingSub}`;
			}
		}
		const altSuffix = cleanAlt.length > 0 ? `|${cleanAlt}` : '';
		return `![[${cleanPdfPath}${pdfFragment}${altSuffix}]]`;
	}

	let effectiveTarget = baseTarget;
	if (rawSub !== undefined) {
		const subTrim = rawSub !== null ? rawSub.trim() : '';
		if (subTrim.length === 0) {
			effectiveTarget = baseWithoutSub;
		} else {
			const normSub = subTrim.startsWith('#') ? subTrim : `#${subTrim}`;
			effectiveTarget = `${baseWithoutSub}${normSub}`;
		}
	}
	const cleanTarget = sanitizeWikilinkTargetPart(effectiveTarget);
	if (cleanTarget.length === 0) return '';

	if (cleanAlt.length > 0 && parsedSize !== null) {
		return `![[${cleanTarget}|${cleanAlt}|${parsedSize.formatted}]]`;
	}
	if (parsedSize !== null) {
		return `![[${cleanTarget}|${parsedSize.formatted}]]`;
	}
	if (cleanAlt.length > 0) {
		return `![[${cleanTarget}|${cleanAlt}]]`;
	}
	return `![[${cleanTarget}]]`;
}

/**
 * Clean Obsidian embed filter (`val | embed [: subpath: <Expr>, size: <Expr>, page: <Expr>, alt: <Expr>]`),
 * vectorized over arrays without emitting spurious basename or `link.label` aliases.
 */
export const embedFilter = markLazyFilter(function embedFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): string | string[] {
	const ctx = getFilterContext(this);
	const u = unwrapLiquidValue(input);
	if (Array.isArray(u)) {
		const items: readonly unknown[] = u;
		let totalChars = 0;
		const out: string[] = new Array<string>(items.length);
		for (let i = 0; i < items.length; i++) {
			if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
				checkFilterRenderLimit(this);
			}
			const neighbors = getWindowNeighborsFromCollection(items, i);
			const formatted = formatSingleEmbed(items[i], args, ctx, neighbors);
			totalChars += formatted.length;
			checkFilterOutputSize(totalChars, this);
			out[i] = formatted;
		}
		return out;
	}
	checkFilterRenderLimit(this);
	const formatted = formatSingleEmbed(u, args, ctx);
	checkFilterOutputSize(formatted.length, this);
	return formatted;
});
