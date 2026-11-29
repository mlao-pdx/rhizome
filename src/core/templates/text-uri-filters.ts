import type { Liquid } from 'liquidjs';
import type { LiquidFilterThis } from './projection-evaluator';
import { checkFilterOutputSize, checkFilterRenderLimit } from './render-limits';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	type EvaluatedArgList,
	markStructuredEagerFilter,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import { TemporalDrop, unwrapLiquidValue } from './temporal-drop';

function coerceTextString(val: unknown): string {
	const u = unwrapLiquidValue(val);
	if (u === null || u === undefined) return '';
	if (typeof u === 'string') return u;
	if (u instanceof TemporalDrop) return u.toString();
	if (typeof u === 'number' || typeof u === 'boolean') return String(u);
	return JSON.stringify(u);
}

for (const zeroArgText of ['lower', 'upper', 'squish'] as const) {
	registerFilterPass1Validator(zeroArgText, (args, _name, err) => {
		const syntax = `| ${zeroArgText}`;
		assertNoDirectionModifiers(args, `'${syntax}'`, err);
		assertNoAsClauses(args, `'${syntax}'`, err);
		assertAllowedNamedKeys(args, new Set(), `'${syntax}'`, err);
		if (args.positional.length > 0) {
			throw err(`'${syntax}' takes no arguments.`);
		}
	});
}

registerFilterPass1Validator('trim', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| trim'", err);
	assertNoAsClauses(args, "'| trim'", err);
	assertAllowedNamedKeys(args, new Set(['side']), "'| trim'", err);
	if (args.positional.length > 0) {
		throw err(
			"'| trim' takes no positional arguments (use 'side: \"left\"' or 'side: \"right\"').",
		);
	}
});

registerFilterPass1Validator('replace', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| replace'", err);
	assertNoAsClauses(args, "'| replace'", err);
	assertAllowedNamedKeys(args, new Set(['at']), "'| replace'", err);
	if (args.positional.length !== 2) {
		throw err(
			'\'| replace\' expects 2 positional arguments: \'<SearchExpr>, <ReplacementExpr> [, at: "first" | "last"]\'.',
		);
	}
});

registerFilterPass1Validator('remove', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| remove'", err);
	assertNoAsClauses(args, "'| remove'", err);
	assertAllowedNamedKeys(args, new Set(['at']), "'| remove'", err);
	if (args.positional.length !== 1) {
		throw err(
			'\'| remove\' expects 1 positional substring expression: \'<SubExpr> [, at: "first" | "last"]\'.',
		);
	}
});

registerFilterPass1Validator('truncate', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| truncate'", err);
	assertNoAsClauses(args, "'| truncate'", err);
	assertAllowedNamedKeys(args, new Set(['by', 'ellipsis']), "'| truncate'", err);
	if (args.positional.length > 1) {
		throw err(
			"'| truncate' accepts at most 1 positional length argument (pass custom ellipsis via 'ellipsis: \"...\"').",
		);
	}
});

registerFilterPass1Validator('slug', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| slug'", err);
	assertNoAsClauses(args, "'| slug'", err);
	assertAllowedNamedKeys(args, new Set(['mode', 'cased']), "'| slug'", err);
	if (args.positional.length > 0) {
		throw err(
			'\'| slug\' takes named options only: \'mode: "default" | "pretty" | "raw" | "ascii" | "latin" | "none", cased: true\'.',
		);
	}
});

registerFilterPass1Validator('uri', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| uri'", err);
	assertNoAsClauses(args, "'| uri'", err);
	assertAllowedNamedKeys(args, new Set(['mode']), "'| uri'", err);
	if (args.positional.length > 0) {
		throw err('\'| uri\' takes named options only: \'mode: "component" | "full" | "decode"\'.');
	}
});

/**
 * `lower` filter (replaces `downcase`).
 */
export const lowerFilter = markStructuredEagerFilter(function lowerFilterImpl(
	value: unknown,
): string {
	return coerceTextString(value).toLowerCase();
});

/**
 * `upper` filter (replaces `upcase`).
 */
export const upperFilter = markStructuredEagerFilter(function upperFilterImpl(
	value: unknown,
): string {
	return coerceTextString(value).toUpperCase();
});

/**
 * `trim [: side: "left" | "right"]` filter (replaces `strip`, `lstrip`, `rstrip`).
 */
export const trimFilter = markStructuredEagerFilter(function trimFilterImpl(
	value: unknown,
	args: EvaluatedArgList,
): string {
	const str = coerceTextString(value);
	const rawSide = args.named.get('side');
	if (rawSide === undefined || rawSide === null) {
		return str.trim();
	}
	const side = coerceTextString(rawSide).trim().toLowerCase();
	if (side === 'left') return str.trimStart();
	if (side === 'right') return str.trimEnd();
	throw new Error(`Invalid 'side:' value '${side}' in '| trim': expected '"left"' or '"right"'.`);
});

/**
 * `squish` filter (replaces `normalize_whitespace` / `strip_newlines`): collapses all runs
 * of whitespace (including line breaks and tabs) into single spaces and trims ends.
 */
export const squishFilter = markStructuredEagerFilter(function squishFilterImpl(
	this: LiquidFilterThis | void,
	value: unknown,
): string {
	checkFilterRenderLimit(this);
	const out = coerceTextString(value).replace(/\s+/g, ' ').trim();
	checkFilterOutputSize(out.length);
	return out;
});

function replaceWithPosition(
	input: string,
	search: string,
	replacement: string,
	atMode: string | null,
): string {
	if (atMode === null) {
		if (search.length === 0) {
			const predicted = input.length + (input.length + 1) * replacement.length;
			checkFilterOutputSize(predicted);
			return replacement + input.split('').join(replacement) + replacement;
		}
		if (replacement.length > search.length) {
			const delta = replacement.length - search.length;
			let predicted = input.length;
			let scanPos = 0;
			while (true) {
				const foundIdx = input.indexOf(search, scanPos);
				if (foundIdx === -1) break;
				predicted += delta;
				checkFilterOutputSize(predicted);
				scanPos = foundIdx + search.length;
			}
			if (predicted === input.length) {
				return input;
			}
		}
		return input.split(search).join(replacement);
	}
	if (atMode === 'first') {
		const idx = input.indexOf(search);
		if (idx === -1) return input;
		checkFilterOutputSize(input.length - search.length + replacement.length);
		return input.slice(0, idx) + replacement + input.slice(idx + search.length);
	}
	if (atMode === 'last') {
		if (search.length === 0) {
			checkFilterOutputSize(input.length + replacement.length);
			return input + replacement;
		}
		const idx = input.lastIndexOf(search);
		if (idx === -1) return input;
		checkFilterOutputSize(input.length - search.length + replacement.length);
		return input.slice(0, idx) + replacement + input.slice(idx + search.length);
	}
	throw new Error(`Invalid 'at:' value '${atMode}': expected '"first"' or '"last"'.`);
}

/**
 * `replace: <Old>, <New> [, at: "first" | "last"]` filter.
 */
export const replaceFilter = markStructuredEagerFilter(function replaceFilterImpl(
	this: LiquidFilterThis | void,
	value: unknown,
	args: EvaluatedArgList,
): string {
	checkFilterRenderLimit(this);
	const str = coerceTextString(value);
	const search = coerceTextString(args.positional[0]);
	const replacement = coerceTextString(args.positional[1]);
	const rawAt = args.named.get('at');
	const atMode =
		rawAt === undefined || rawAt === null ? null : coerceTextString(rawAt).trim().toLowerCase();
	const out = replaceWithPosition(str, search, replacement, atMode);
	checkFilterOutputSize(out.length);
	return out;
});

/**
 * `remove: <Sub> [, at: "first" | "last"]` filter.
 */
export const removeFilter = markStructuredEagerFilter(function removeFilterImpl(
	this: LiquidFilterThis | void,
	value: unknown,
	args: EvaluatedArgList,
): string {
	checkFilterRenderLimit(this);
	const str = coerceTextString(value);
	const sub = coerceTextString(args.positional[0]);
	const rawAt = args.named.get('at');
	const atMode =
		rawAt === undefined || rawAt === null ? null : coerceTextString(rawAt).trim().toLowerCase();
	const out = replaceWithPosition(str, sub, '', atMode);
	checkFilterOutputSize(out.length);
	return out;
});

/**
 * `truncate [: <Len>, by: "words", ellipsis: <Expr>]` filter (replaces `truncate` and `truncatewords`).
 */
export const truncateFilter = markStructuredEagerFilter(function truncateFilterImpl(
	value: unknown,
	args: EvaluatedArgList,
): string {
	const str = coerceTextString(value);
	const rawBy = args.named.get('by');
	const byMode =
		rawBy === undefined || rawBy === null
			? 'chars'
			: coerceTextString(rawBy).trim().toLowerCase();
	if (byMode !== 'chars' && byMode !== 'words') {
		throw new Error(`Invalid 'by:' value '${byMode}' in '| truncate': expected '"words"'.`);
	}
	const rawEllipsis = args.named.get('ellipsis');
	const ellipsis = rawEllipsis === undefined ? '...' : coerceTextString(rawEllipsis);

	if (byMode === 'words') {
		const rawLen = args.positional.length > 0 ? Number(args.positional[0]) : 15;
		const maxWords = Number.isFinite(rawLen) ? Math.max(1, Math.trunc(rawLen)) : 15;
		const trimmed = str.trim();
		if (trimmed.length === 0) return '';
		const words = trimmed.split(/\s+/);
		if (words.length <= maxWords) return words.join(' ');
		return `${words.slice(0, maxWords).join(' ')}${ellipsis}`;
	}

	const rawLen = args.positional.length > 0 ? Number(args.positional[0]) : 50;
	const maxChars = Number.isFinite(rawLen) ? Math.max(0, Math.trunc(rawLen)) : 50;
	if (str.length <= maxChars) return str;
	const sliceLen = Math.max(0, maxChars - ellipsis.length);
	return `${str.slice(0, sliceLen)}${ellipsis}`;
});

const LATIN_LIGATURE_MAP: Readonly<Record<string, string>> = Object.freeze({
	ß: 'ss',
	ẞ: 'SS',
	æ: 'ae',
	Æ: 'AE',
	ø: 'o',
	Ø: 'O',
	ð: 'd',
	Ð: 'D',
	þ: 'th',
	Þ: 'TH',
	ł: 'l',
	Ł: 'L',
	œ: 'oe',
	Œ: 'OE',
});

function transliterateLatin(str: string): string {
	return str
		.replace(/[ßẞæÆøØðÐþÞłŁœŒ]/g, (ch) => LATIN_LIGATURE_MAP[ch] ?? ch)
		.normalize('NFKD')
		.replace(/\p{M}+/gu, '');
}

/**
 * `slug [: mode: "default" | "pretty" | "raw" | "ascii" | "latin" | "none", cased: true]` filter.
 */
export const slugFilter = markStructuredEagerFilter(function slugFilterImpl(
	value: unknown,
	args: EvaluatedArgList,
): string {
	const rawStr = coerceTextString(value);
	if (rawStr.length === 0) return '';
	const rawMode = args.named.get('mode');
	const mode =
		rawMode === undefined || rawMode === null
			? 'default'
			: coerceTextString(rawMode).trim().toLowerCase();
	const cased = args.named.get('cased') === true;

	let result: string;
	switch (mode) {
		case 'none':
			result = rawStr;
			break;
		case 'raw':
			result = rawStr.trim().replace(/\s+/g, '-');
			break;
		case 'pretty':
			result = rawStr.replace(/[^\p{L}\p{N}._~!$&'()+,;=@-]+/gu, '-').replace(/^-+|-+$/g, '');
			break;
		case 'ascii':
			result = rawStr.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '');
			break;
		case 'latin':
			result = transliterateLatin(rawStr)
				.replace(/[^a-zA-Z0-9]+/g, '-')
				.replace(/^-+|-+$/g, '');
			break;
		case 'default':
			result = transliterateLatin(rawStr)
				.replace(/[^\p{L}\p{N}]+/gu, '-')
				.replace(/^-+|-+$/g, '');
			break;
		default:
			throw new Error(
				`Invalid 'mode:' value '${mode}' in '| slug': expected 'default', 'pretty', 'raw', 'ascii', 'latin', or 'none'.`,
			);
	}

	return cased ? result : result.toLowerCase();
});

const RFC3986_SUBDELIMS_RE = /[!'()*]/g;

function escapeRfc3986Subdelims(encoded: string): string {
	return encoded.replace(
		RFC3986_SUBDELIMS_RE,
		(ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
	);
}

/**
 * `uri [: mode: "component" | "full" | "decode"]` filter:
 * RFC 3986 `%20` + Markdown-safe `%28` / `%29` parenthesis escaping so `[label](url)` links
 * never break on parentheses or spaces.
 */
export const uriFilter = markStructuredEagerFilter(function uriFilterImpl(
	this: LiquidFilterThis | void,
	value: unknown,
	args: EvaluatedArgList,
): string {
	checkFilterRenderLimit(this);
	const str = coerceTextString(value);
	if (str.length === 0) return '';
	const rawMode = args.named.get('mode');
	const mode =
		rawMode === undefined || rawMode === null
			? 'component'
			: coerceTextString(rawMode).trim().toLowerCase();

	let out: string;
	if (mode === 'component') {
		out = escapeRfc3986Subdelims(encodeURIComponent(str));
	} else if (mode === 'full') {
		out = encodeURI(str).replace(/\(/g, '%28').replace(/\)/g, '%29');
	} else if (mode === 'decode') {
		try {
			out = decodeURIComponent(str);
		} catch {
			out = str;
		}
	} else {
		throw new Error(
			`Invalid 'mode:' value '${mode}' in '| uri': expected '"component"', '"full"', or '"decode"'.`,
		);
	}
	checkFilterOutputSize(out.length);
	return out;
});

/**
 * Registers Rhizome's consolidated single-word text and URI filters on `liquid`.
 */
export function registerTextAndUriFilters(liquid: Liquid): void {
	liquid.registerFilter('lower', lowerFilter);
	liquid.registerFilter('upper', upperFilter);
	liquid.registerFilter('trim', trimFilter);
	liquid.registerFilter('squish', squishFilter);
	liquid.registerFilter('replace', replaceFilter);
	liquid.registerFilter('remove', removeFilter);
	liquid.registerFilter('truncate', truncateFilter);
	liquid.registerFilter('slug', slugFilter);
	liquid.registerFilter('uri', uriFilter);
}
