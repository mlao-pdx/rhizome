import { HIGHLIGHT_CIRCLE_EMOJI_ALT } from '@core/scanner';
import { markSensitive } from '@ports/logger-port';
import type { Liquid } from 'liquidjs';
import { isDurationDropInstance } from './duration-drop';
import { bannerFilter, nowrapFilter } from './formatting-banner-nowrap';
import {
	ensureFormattingAndTypographyPass1Validators,
	escapeUnescapedTokenRuns,
	formatOneTimeSmallcapsCodeSpan,
	hasUnescapedSubstring,
	HIGHLIGHT_COLOR_EMOJIS,
	HIGHLIGHT_COLOR_HINT,
	normalizeHighlightColorToken,
} from './formatting-pass1-validators';
import { getFilterContext, type LiquidFilterThis } from './projection-evaluator';
import {
	checkFilterOutputSize,
	checkFilterRenderLimit,
	FILTER_LIMIT_CHECK_STRIDE,
} from './render-limits';
import {
	EMPTY_EVALUATED_ARG_LIST,
	type EvaluatedArgList,
	markStructuredEagerFilter,
} from './rhizome-arg-parser';
import {
	isReactiveTemplateContext,
	readTemplateTargetState,
	recordTemplateRuntimeDiagnostic,
	type TemplateTargetState,
} from './template-target-state';
import { TemporalDrop, unwrapLiquidValue } from './temporal-drop';

export { bannerFilter };

const LEADING_CIRCLE_EMOJI_RE = new RegExp(`^(${HIGHLIGHT_CIRCLE_EMOJI_ALT})([\\s\\S]*)$`, 'u');

export function coerceTextString(val: unknown): string | null {
	const u = unwrapLiquidValue(val);
	if (u === null || u === undefined) return null;
	if (typeof u === 'string') return u;
	if (u instanceof TemporalDrop || isDurationDropInstance(u)) return u.toString();
	if (typeof u === 'number') return Number.isFinite(u) ? String(u) : null;
	if (typeof u === 'boolean') return String(u);
	return null;
}

export function mapScalarOrArray<T>(
	input: unknown,
	fn: (item: unknown) => T,
	filterThis: LiquidFilterThis | void,
): T | T[] {
	const u = unwrapLiquidValue(input);
	if (Array.isArray(u)) {
		const out = new Array<T>(u.length);
		for (let i = 0; i < u.length; i++) {
			if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) checkFilterRenderLimit(filterThis);
			out[i] = fn(u[i]);
		}
		return out;
	}
	checkFilterRenderLimit(filterThis);
	return fn(u);
}

function splitOuterHorizontalSpaces(
	raw: string,
): { readonly leading: string; readonly core: string; readonly trailing: string } | null {
	if (raw.trim().length === 0) return null;
	let start = 0;
	while (start < raw.length && (raw[start] === ' ' || raw[start] === '\t')) start++;
	let end = raw.length;
	while (end > start && (raw[end - 1] === ' ' || raw[end - 1] === '\t')) end--;
	if (start >= end) return null;
	return { leading: raw.slice(0, start), core: raw.slice(start, end), trailing: raw.slice(end) };
}

function wrapNonEmptyLines(raw: string, wrapLine: (line: string) => string): string {
	if (raw.trim().length === 0) return '';
	if (!raw.includes('\n') && !raw.includes('\r')) return wrapLine(raw);
	const parts = raw.split(/(\r\n|\r|\n)/);
	for (let i = 0; i < parts.length; i += 2) {
		if (parts[i]!.trim().length > 0) parts[i] = wrapLine(parts[i]!);
	}
	return parts.join('');
}

function escapeHtmlText(text: string): string {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

const warnedHighlightColorsByState = new WeakMap<TemplateTargetState, Set<string>>();

function resolveHighlightEmojiRuntime(
	args: EvaluatedArgList,
	state: TemplateTargetState | null,
): string | null {
	if (!args.named.has('color')) return null;
	const rawColor = unwrapLiquidValue(args.named.get('color'));
	if (rawColor === undefined || rawColor === null) return null;
	const str = coerceTextString(rawColor);
	if (str !== null && str.trim().length === 0) return null;
	const token = str !== null ? normalizeHighlightColorToken(str) : null;
	if (token !== null) return HIGHLIGHT_COLOR_EMOJIS[token];

	const badText = str !== null ? str.trim() : typeof rawColor;
	if (state) {
		recordTemplateRuntimeDiagnostic(state, {
			code: 'HIGHLIGHT_COLOR_FALLBACK_WARNING',
			severity: 'warning',
			issue: `Unrecognized highlight color '${badText}' in '| highlight'; rendered plain '==...==' highlight.`,
			hint: HIGHLIGHT_COLOR_HINT,
			span: null,
		});
		let seen = warnedHighlightColorsByState.get(state);
		if (!seen) {
			seen = new Set<string>();
			warnedHighlightColorsByState.set(state, seen);
		}
		if (!seen.has(badText)) {
			seen.add(badText);
			state.logger?.log(
				'warn',
				`Unrecognized highlight color ${markSensitive(badText)}; falling back to plain highlight.`,
				{
					source: 'template.typography',
					...(state.sourcePath.length > 0
						? { notePath: markSensitive(state.sourcePath) }
						: {}),
				},
			);
		}
	}
	return null;
}

export const highlightFilter = markStructuredEagerFilter(function highlightFilterImpl(
	this: LiquidFilterThis | void,
	value: unknown,
	args: EvaluatedArgList = EMPTY_EVALUATED_ARG_LIST,
): string | string[] {
	const ctx = getFilterContext(this);
	const state = readTemplateTargetState(ctx);
	const emoji = resolveHighlightEmojiRuntime(args, state);
	let totalChars = 0;
	return mapScalarOrArray(
		value,
		(v) => {
			const str = coerceTextString(v);
			if (str === null) return '';
			const res = wrapNonEmptyLines(str, (line) => {
				const split = splitOuterHorizontalSpaces(line);
				if (!split) return line;
				let body = split.core;
				if (
					body.length >= 4 &&
					body.startsWith('==') &&
					body.endsWith('==') &&
					!body.endsWith('\\==')
				) {
					body = body.slice(2, -2);
				}
				const emojiMatch = LEADING_CIRCLE_EMOJI_RE.exec(body);
				const existingEmoji = emojiMatch ? emojiMatch[1]! : null;
				const innerRest = emojiMatch ? emojiMatch[2]! : body;
				const escapedRest = escapeUnescapedTokenRuns(innerRest, '=', 2);
				const finalEmoji = emoji ?? existingEmoji ?? '';
				return `${split.leading}==${finalEmoji}${escapedRest}==${split.trailing}`;
			});
			totalChars += res.length;
			checkFilterOutputSize(totalChars, this);
			return res;
		},
		this,
	);
});

function isAlreadyWrappedSingleStar(core: string): boolean {
	if (core.length < 3 || !core.startsWith('*') || core.startsWith('**')) return false;
	if (!core.endsWith('*') || core.endsWith('**') || core.endsWith('\\*')) return false;
	return !hasUnescapedSubstring(core.slice(1, -1), '*');
}

function isAlreadyWrappedDoubleDelim(core: string, ch: '*' | '~'): boolean {
	const d2 = ch + ch;
	if (core.length < 5 || !core.startsWith(d2) || core.startsWith(d2 + ch)) return false;
	if (!core.endsWith(d2) || core.endsWith(`\\${d2}`)) return false;
	return !hasUnescapedSubstring(core.slice(2, -2), d2);
}

function makeInlineMarkFilter(
	isWrapped: (core: string) => boolean,
	wrapCore: (core: string) => string,
) {
	return markStructuredEagerFilter(function inlineMarkImpl(
		this: LiquidFilterThis | void,
		value: unknown,
	): string | string[] {
		let totalChars = 0;
		return mapScalarOrArray(
			value,
			(v) => {
				const str = coerceTextString(v);
				if (str === null) return '';
				const res = wrapNonEmptyLines(str, (line) => {
					const split = splitOuterHorizontalSpaces(line);
					if (!split) return line;
					return isWrapped(split.core)
						? line
						: `${split.leading}${wrapCore(split.core)}${split.trailing}`;
				});
				totalChars += res.length;
				checkFilterOutputSize(totalChars, this);
				return res;
			},
			this,
		);
	});
}

export const emphasisFilter = makeInlineMarkFilter(
	isAlreadyWrappedSingleStar,
	(core) => `*${escapeUnescapedTokenRuns(core, '*', 1)}*`,
);

const strongFilter = makeInlineMarkFilter(
	(core) => isAlreadyWrappedDoubleDelim(core, '*'),
	(core) => `**${escapeUnescapedTokenRuns(core, '*', 2)}**`,
);

const strikeFilter = makeInlineMarkFilter(
	(core) => isAlreadyWrappedDoubleDelim(core, '~'),
	(core) => `~~${escapeUnescapedTokenRuns(core, '~', 2)}~~`,
);

export const smallcapsFilter = markStructuredEagerFilter(function smallcapsFilterImpl(
	this: LiquidFilterThis | void,
	value: unknown,
): string | string[] {
	const ctx = getFilterContext(this);
	const isReactive = isReactiveTemplateContext(ctx);
	let totalChars = 0;
	return mapScalarOrArray(
		value,
		(v) => {
			const str = coerceTextString(v);
			if (str === null) return '';
			const split = splitOuterHorizontalSpaces(str);
			if (!split) return '';
			const singleLine = split.core.replace(/\r\n|\r|\n/g, ' ');
			if (singleLine.trim().length === 0) return '';
			const coreOut = isReactive
				? `<span class="rhizome-smallcaps">${escapeHtmlText(singleLine)}</span>`
				: formatOneTimeSmallcapsCodeSpan(singleLine);
			const res = `${split.leading}${coreOut}${split.trailing}`;
			totalChars += res.length;
			checkFilterOutputSize(totalChars, this);
			return res;
		},
		this,
	);
});

export function registerFormattingLiquidFilters(liquid: Liquid): void {
	ensureFormattingAndTypographyPass1Validators();
	liquid.registerFilter('highlight', highlightFilter);
	liquid.registerFilter('emphasis', emphasisFilter);
	liquid.registerFilter('italic', emphasisFilter);
	liquid.registerFilter('strong', strongFilter);
	liquid.registerFilter('bold', strongFilter);
	liquid.registerFilter('strike', strikeFilter);
	liquid.registerFilter('smallcaps', smallcapsFilter);
	liquid.registerFilter('nowrap', nowrapFilter);
	liquid.registerFilter('banner', bannerFilter);
}
