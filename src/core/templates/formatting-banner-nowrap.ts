import { isReactiveTemplateContext } from './template-target-state';
import { getFilterContext, type LiquidFilterThis } from './projection-evaluator';
import {
	checkFilterOutputSize,
	checkFilterRenderLimit,
	FILTER_LIMIT_CHECK_STRIDE,
} from './render-limits';
import { markStructuredEagerFilter } from './rhizome-arg-parser';
import { unwrapLiquidValue } from './temporal-drop';
import { coerceTextString, mapScalarOrArray } from './formatting-filters';

function replaceSpacesOutsideHtmlTagsLinear(trimmed: string): string {
	let out = '';
	let i = 0;
	while (i < trimmed.length) {
		const ch = trimmed[i]!;
		if (ch === '<' && i + 1 < trimmed.length && /[a-zA-Z/!]/.test(trimmed[i + 1]!)) {
			let j = i + 1;
			let quote: '"' | "'" | null = null;
			while (j < trimmed.length) {
				const c = trimmed[j]!;
				if (quote !== null) {
					if (c === quote) quote = null;
				} else if (c === '"' || c === "'") {
					quote = c;
				} else if (c === '>') {
					break;
				}
				j++;
			}
			if (j < trimmed.length && trimmed[j] === '>') {
				out += trimmed.slice(i, j + 1);
				i = j + 1;
				continue;
			}
		}
		if (ch === ' ' || ch === '\t') {
			while (i < trimmed.length && (trimmed[i] === ' ' || trimmed[i] === '\t')) i++;
			out += '\u00A0';
			continue;
		}
		out += ch;
		i++;
	}
	return out;
}

export const nowrapFilter = markStructuredEagerFilter(function nowrapFilterImpl(
	this: LiquidFilterThis | void,
	value: unknown,
): string | string[] {
	let totalChars = 0;
	return mapScalarOrArray(
		value,
		(v) => {
			const str = coerceTextString(v);
			if (str === null) return '';
			const trimmed = str.trim();
			if (trimmed.length === 0) return '';
			const res = replaceSpacesOutsideHtmlTagsLinear(trimmed);
			totalChars += res.length;
			checkFilterOutputSize(totalChars, this);
			return res;
		},
		this,
	);
});

function normalizeBannerLine(raw: string): string {
	return raw
		.trim()
		.replace(/<br\s*\/?>/gi, '\n')
		.split(/\r\n|\r|\n/)
		.map((l) => l.trim())
		.filter((l) => l.length > 0)
		.join('<br>');
}

export const bannerFilter = markStructuredEagerFilter(function bannerFilterImpl(
	this: LiquidFilterThis | void,
	value: unknown,
): string {
	const ctx = getFilterContext(this);
	const isReactive = isReactiveTemplateContext(ctx);
	const parts: string[] = [];
	let totalChars = 0;
	const u = unwrapLiquidValue(value);
	if (Array.isArray(u)) {
		for (let i = 0; i < u.length; i++) {
			if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) checkFilterRenderLimit(this);
			const s = coerceTextString(u[i]);
			if (s === null) continue;
			const norm = normalizeBannerLine(s);
			if (norm.length > 0) {
				totalChars += norm.length + 4;
				checkFilterOutputSize(totalChars, this);
				parts.push(norm);
			}
		}
	} else {
		checkFilterRenderLimit(this);
		const s = coerceTextString(u);
		if (s !== null) {
			const norm = normalizeBannerLine(s);
			if (norm.length > 0) parts.push(norm);
		}
	}
	if (parts.length === 0) return '';
	const joined = parts.join('<br>');
	const out = isReactive
		? `\n\n<div class="rhizome-banner">\n\n${joined}\n\n</div>\n\n`
		: `\n\n<center>\n\n${joined}\n\n</center>\n\n`;
	checkFilterOutputSize(out.length, this);
	return out;
});
