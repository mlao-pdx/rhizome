import type { Liquid } from 'liquidjs';
import { coerceTextString, mapScalarOrArray } from './formatting-filters';
import { ensureFormattingAndTypographyPass1Validators } from './formatting-pass1-validators';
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
	readTemplateTargetState,
	recordTemplateRuntimeDiagnostic,
	type TemplateTargetState,
} from './template-target-state';
import { resolveTypographyConfig, type ResolvedTypographyConfig } from './typography-config';
import {
	applyDashesTransform,
	applyEllipsisTransform,
	applyHairspaceTransform,
	collapseDoubleSentenceSpaces,
} from './typography-inline-rules';
import { buildTypographyMaskChunks, normalizeTypographyMarkdownStructure } from './typography-mask';
import {
	applyNbspGlue,
	applyParagraphQuotesAndPrimes,
	type ParagraphSegmentToken,
} from './typography-quotes-nbsp';

function polishInlineStandaloneText(raw: string, cfg: ResolvedTypographyConfig): string {
	let s = applyEllipsisTransform(raw, cfg.ellipsis);
	s = applyDashesTransform(s, cfg.dashes);
	const q = applyParagraphQuotesAndPrimes(
		[{ kind: 'prose', text: s, wordAdjacent: false }],
		cfg.quotes,
	);
	s = q.proseOutputs[0] ?? s;
	s = applyHairspaceTransform(s, cfg.hairspace);
	s = applyNbspGlue(s, cfg.nbsp);
	if (cfg.markdown) s = collapseDoubleSentenceSpaces(s);
	return s;
}

function startsWithOpeningDialogueQuote(paraText: string, cfg: ResolvedTypographyConfig): boolean {
	const stripped = paraText.replace(/^[ \t>]*/, '');
	if (stripped.length === 0) return false;
	return (
		stripped.startsWith('"') ||
		stripped.startsWith(cfg.quotes.outerOpen) ||
		(cfg.quotes.presetName === 'single' && stripped.startsWith("'"))
	);
}

interface ParagraphBucket {
	readonly isBlankSeparator: boolean;
	readonly items: Array<
		| { readonly kind: 'passthrough'; readonly text: string }
		| {
				readonly kind: 'inline-protected';
				readonly text: string;
				readonly wordAdjacent: boolean;
		  }
		| { readonly kind: 'prose'; text: string }
	>;
}

/**
 * Applies Rhizome's scanner-masked CMoS & worldbuilding typography pipeline to a single string.
 */
export function applyTypographyToDocument(
	rawInput: string,
	cfg: ResolvedTypographyConfig,
	state: TemplateTargetState | null = null,
	filterThis?: LiquidFilterThis | void,
): string {
	if (rawInput.length === 0) return '';
	checkFilterRenderLimit(filterThis);
	const step0 = cfg.markdown ? normalizeTypographyMarkdownStructure(rawInput) : rawInput;
	const chunks = buildTypographyMaskChunks(step0);

	const buckets: ParagraphBucket[] = [{ isBlankSeparator: false, items: [] }];
	const pushCurrent = () => buckets[buckets.length - 1]!;

	for (let ci = 0; ci < chunks.length; ci++) {
		if ((ci & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) checkFilterRenderLimit(filterThis);
		const chunk = chunks[ci]!;
		if (chunk.kind === 'block-protected') {
			buckets.push({
				isBlankSeparator: true,
				items: [{ kind: 'passthrough', text: chunk.text }],
			});
			buckets.push({ isBlankSeparator: false, items: [] });
			continue;
		}
		if (chunk.kind === 'inline-protected') {
			pushCurrent().items.push(chunk);
			continue;
		}
		if (chunk.kind === 'unaliased-wikilink') {
			if (cfg.markdown && !chunk.rawTarget.includes('#^')) {
				const polished = polishInlineStandaloneText(chunk.rawTarget, cfg);
				const outLink =
					polished !== chunk.rawTarget
						? `[[${chunk.rawTarget}|${polished}]]`
						: chunk.fullRaw;
				pushCurrent().items.push({
					kind: 'inline-protected',
					text: outLink,
					wordAdjacent: true,
				});
			} else {
				pushCurrent().items.push({
					kind: 'inline-protected',
					text: chunk.fullRaw,
					wordAdjacent: true,
				});
			}
			continue;
		}

		const paraSepRe = /\r?\n[ \t]*(?:\r?\n)+/g;
		let lastIdx = 0;
		let m: RegExpExecArray | null;
		while ((m = paraSepRe.exec(chunk.text)) !== null) {
			if (m.index > lastIdx) {
				pushCurrent().items.push({
					kind: 'prose',
					text: chunk.text.slice(lastIdx, m.index),
				});
			}
			buckets.push({ isBlankSeparator: true, items: [{ kind: 'passthrough', text: m[0] }] });
			buckets.push({ isBlankSeparator: false, items: [] });
			lastIdx = m.index + m[0].length;
		}
		if (lastIdx < chunk.text.length) {
			pushCurrent().items.push({ kind: 'prose', text: chunk.text.slice(lastIdx) });
		}
	}

	const activeParas = buckets.filter((b) => !b.isBlankSeparator && b.items.length > 0);
	const unclosedFlags = new Array<boolean>(activeParas.length).fill(false);

	for (let p = 0; p < activeParas.length; p++) {
		if ((p & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) checkFilterRenderLimit(filterThis);
		const bucket = activeParas[p]!;
		for (const item of bucket.items) {
			if (item.kind === 'prose') {
				item.text = applyDashesTransform(
					applyEllipsisTransform(item.text, cfg.ellipsis),
					cfg.dashes,
				);
			}
		}
		const segTokens: ParagraphSegmentToken[] = bucket.items.map((it) =>
			it.kind === 'prose'
				? { kind: 'prose', text: it.text, wordAdjacent: false }
				: {
						kind: 'sentinel',
						text: it.text,
						wordAdjacent: it.kind === 'inline-protected' ? it.wordAdjacent : false,
					},
		);
		const quoted = applyParagraphQuotesAndPrimes(segTokens, cfg.quotes);
		unclosedFlags[p] = quoted.endedWithOpenOuterQuote;
		let proseCursor = 0;
		for (const item of bucket.items) {
			if (item.kind === 'prose') {
				let s = quoted.proseOutputs[proseCursor++] ?? item.text;
				s = applyHairspaceTransform(s, cfg.hairspace);
				s = applyNbspGlue(s, cfg.nbsp);
				if (cfg.markdown) s = collapseDoubleSentenceSpaces(s);
				item.text = s;
			}
		}
	}

	if (state && cfg.quotes.mode === 'curly') {
		for (let p = 0; p < activeParas.length; p++) {
			if (!unclosedFlags[p]) continue;
			const nextPara = activeParas[p + 1];
			const nextParaRaw = nextPara ? nextPara.items.map((it) => it.text).join('') : '';
			if (!nextPara || !startsWithOpeningDialogueQuote(nextParaRaw, cfg)) {
				const snippet = activeParas[p]!.items.map((it) => it.text)
					.join('')
					.replace(/\s+/g, ' ')
					.trim()
					.slice(0, 48);
				recordTemplateRuntimeDiagnostic(state, {
					code: 'UNCLOSED_DIALOGUE_QUOTE_WARNING',
					severity: 'warning',
					issue: `Unclosed dialogue quotation mark in paragraph starting "${snippet}${snippet.length >= 48 ? '...' : ''}".`,
					hint: 'Close the quotation mark at the end of the speech, or start the next paragraph with an opening quote for multi-paragraph dialogue.',
					span: null,
				});
			}
		}
	}

	const finalParts: string[] = [];
	for (const b of buckets) {
		for (const it of b.items) finalParts.push(it.text);
	}
	return finalParts.join('');
}

const typographyFilter = markStructuredEagerFilter(function typographyFilterImpl(
	this: LiquidFilterThis | void,
	value: unknown,
	args: EvaluatedArgList = EMPTY_EVALUATED_ARG_LIST,
): string | string[] {
	const ctx = getFilterContext(this);
	const state = readTemplateTargetState(ctx);
	const cfg = resolveTypographyConfig(state, args);
	let totalChars = 0;
	return mapScalarOrArray(
		value,
		(v) => {
			const str = coerceTextString(v);
			if (str === null || str.trim().length === 0) return '';
			const res = applyTypographyToDocument(str, cfg, state, this);
			totalChars += res.length;
			checkFilterOutputSize(totalChars, this);
			return res;
		},
		this,
	);
});

export function registerTypographyLiquidFilter(liquid: Liquid): void {
	ensureFormattingAndTypographyPass1Validators();
	liquid.registerFilter('typography', typographyFilter);
}
