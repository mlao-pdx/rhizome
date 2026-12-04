import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { classify, parseInlineDocument, type TextRange } from '../../src/core/scanner';
import { assertProperty } from '../support/assertProperty';

const scannerTokenArb = fc.constantFrom(
	'%%',
	'%%%',
	'%%%%',
	String.raw`\%%`,
	String.raw`\\%%`,
	'%%.',
	'%%!',
	'%%~',
	'::',
	':',
	String.raw`\:`,
	'◊prepend',
	'◊append',
	'◊unknown',
	'`',
	'``',
	'```',
	'~~~',
	'---',
	'...',
	'- ',
	'-\t',
	'* ',
	'+ ',
	'1. ',
	'- [ ] ',
	'> ',
	'   ',
	'    ',
	'\t',
	'[k:: v]',
	'(k:: v)',
	'[[Wiki::Link]]',
	'$[m:: 1]$',
	'a',
	'b',
	'(a|b)>c',
	'NULL',
	'\u00a0',
	'🔥',
	'\n',
	'\r\n',
	'\r',
);

const soupDocumentArb = fc
	.array(scannerTokenArb, { minLength: 0, maxLength: 35 })
	.map((tokens) => tokens.join(''));

const anyDocumentArb = fc.oneof(soupDocumentArb, fc.string({ maxLength: 160 }));

const safeClassifierAtomArb = fc.constantFrom(
	'rating',
	'due\\ date',
	'ns:key',
	'Re\\:',
	'Act 1',
	'book',
	'author',
	'ch3',
);

const validClassifierArb: fc.Arbitrary<string> = fc.letrec((tie) => ({
	atom: fc.oneof(
		safeClassifierAtomArb,
		fc
			.tuple(fc.constant('('), tie('expr') as fc.Arbitrary<string>, fc.constant(')'))
			.map(([l, e, r]) => `${l}${e}${r}`),
	),
	expr: fc.oneof(
		{ depthSize: 'small' },
		safeClassifierAtomArb,
		fc
			.tuple(tie('atom') as fc.Arbitrary<string>, tie('atom') as fc.Arbitrary<string>)
			.map(([a, b]) => `${a}>${b}`),
		fc
			.tuple(tie('atom') as fc.Arbitrary<string>, tie('atom') as fc.Arbitrary<string>)
			.map(([a, b]) => `${a}|${b}`),
		fc
			.tuple(safeClassifierAtomArb, tie('atom') as fc.Arbitrary<string>)
			.map(([a, b]) => `${a}(${b})`),
	),
})).expr;

function rangesOverlap(a: TextRange, b: TextRange): boolean {
	return a.from < b.to && b.from < a.to;
}

describe('Unified Scanner & Inline Property Parser Properties (P1–P4)', () => {
	it('P1: segments form a lossless, contiguous, non-empty, non-adjacent-text partition of UTF-16 input', async () => {
		await assertProperty(
			'scanner/inline-parser__p1-lossless-segmentation',
			fc.property(anyDocumentArb, (text) => {
				const res = parseInlineDocument(text);

				if (text.length === 0) {
					expect(res.segments).toEqual([]);
					return;
				}

				expect(res.segments.length).toBeGreaterThan(0);
				expect(res.segments[0]!.from).toBe(0);
				expect(res.segments[res.segments.length - 1]!.to).toBe(text.length);

				let cursor = 0;
				const parts: string[] = [];
				for (let i = 0; i < res.segments.length; i++) {
					const seg = res.segments[i]!;
					expect(seg.from).toBe(cursor);
					expect(seg.to).toBeGreaterThan(seg.from);
					expect(seg.to).toBeLessThanOrEqual(text.length);

					if (i > 0) {
						expect(seg.kind === 'text' && res.segments[i - 1]!.kind === 'text').toBe(
							false,
						);
					}

					if (seg.kind === 'property') {
						const p = seg.property;
						expect(p.range).toEqual({ from: seg.from, to: seg.to });
						expect(p.headerRange.from).toBe(seg.from);
						expect(p.headerRange.to).toBe(p.contentRange.from);
						expect(p.contentRange.to).toBe(p.trailerRange.from);
						expect(p.trailerRange.to).toBe(seg.to);
					} else if (seg.kind === 'position-marker') {
						expect(seg.marker.range).toEqual({ from: seg.from, to: seg.to });
					}

					parts.push(text.slice(seg.from, seg.to));
					cursor = seg.to;
				}

				expect(parts.join('')).toBe(text);
			}),
		);
	});

	it('P2 (static): every delimited Rhizome wrapper and PositionMarker matches a single-line inline comment outside excluded ranges', async () => {
		await assertProperty(
			'scanner/inline-parser__p2-static-comment-hiding',
			fc.property(anyDocumentArb, (text) => {
				const res = parseInlineDocument(text);
				const commentKeys = new Set(
					res.scan.inlineComments.map((c) => `${c.from}:${c.to}`),
				);

				const hiddenCommentSpans: TextRange[] = [];
				for (const prop of res.properties) {
					if (prop.carrier === 'single') {
						hiddenCommentSpans.push(prop.range);
					} else if (prop.carrier === 'pair') {
						hiddenCommentSpans.push(prop.headerRange, prop.trailerRange);
					}
				}
				for (const marker of res.positionMarkers) {
					hiddenCommentSpans.push(marker.range);
					const line = res.scan.lines[marker.lineIndex]!;
					const before = text.slice(line.from, marker.range.from);
					const after = text.slice(marker.range.to, line.to);
					expect(/^ {0,3}$/.test(before)).toBe(true);
					expect(/^[ \t]*$/.test(after)).toBe(true);
				}

				for (const span of hiddenCommentSpans) {
					expect(commentKeys.has(`${span.from}:${span.to}`)).toBe(true);
					const slice = text.slice(span.from, span.to);
					expect(slice.startsWith('%%')).toBe(true);
					expect(slice.endsWith('%%')).toBe(true);
					expect(slice.includes('\n')).toBe(false);
					expect(slice.includes('\r')).toBe(false);

					for (const ex of res.scan.excludedRanges) {
						expect(rangesOverlap(span, ex)).toBe(false);
					}
				}
			}),
		);
	});

	it('P3: leftmost non-nesting, bare EOL dominance, forgotten ~ closer recovery, and Dataview disjointness', async () => {
		await assertProperty(
			'scanner/inline-parser__p3-leftmost-non-nesting',
			fc.property(anyDocumentArb, (text) => {
				const res = parseInlineDocument(text);

				const nonText = res.segments.filter((s) => s.kind !== 'text');
				for (let i = 1; i < nonText.length; i++) {
					expect(nonText[i - 1]!.to).toBeLessThanOrEqual(nonText[i]!.from);
				}

				const bareLines = new Set(
					res.properties.filter((p) => p.carrier === 'bare').map((p) => p.lineIndex),
				);
				for (const lineIdx of bareLines) {
					const propsOnLine = res.properties.filter((p) => p.lineIndex === lineIdx);
					expect(propsOnLine).toHaveLength(1);
					expect(res.positionMarkers.some((m) => m.lineIndex === lineIdx)).toBe(false);
					expect(res.dataviewProperties.some((d) => d.lineIndex === lineIdx)).toBe(false);
					expect(res.failures.some((f) => f.lineIndex === lineIdx)).toBe(false);
				}

				for (let i = 0; i < res.dataviewProperties.length; i++) {
					const dv = res.dataviewProperties[i]!;
					if (i > 0) {
						expect(res.dataviewProperties[i - 1]!.range.to).toBeLessThanOrEqual(
							dv.range.from,
						);
					}
					for (const ex of res.scan.excludedRanges) {
						if (ex.kind !== 'inline-code') {
							expect(rangesOverlap(dv.range, ex)).toBe(false);
						} else {
							// Delimiters `[`/`(` and `]`/`)` must never sit inside inline code
							expect(dv.range.from >= ex.from && dv.range.from < ex.to).toBe(false);
							expect(dv.range.to - 1 >= ex.from && dv.range.to - 1 < ex.to).toBe(
								false,
							);
						}
					}
					for (const c of res.scan.inlineComments) {
						expect(rangesOverlap(dv.range, c)).toBe(false);
					}
					for (const p of res.properties) {
						expect(rangesOverlap(dv.range, p.range)).toBe(false);
					}
					for (const m of res.positionMarkers) {
						expect(rangesOverlap(dv.range, m.range)).toBe(false);
					}
				}
			}),
		);

		// Explicit forgotten `~` closer recovery invariant across generated classifiers
		await assertProperty(
			'scanner/inline-parser__p3-pair-bad-closer-recovery',
			fc.property(validClassifierArb, validClassifierArb, (clsA, clsB) => {
				if (!classify(clsA).ok || !classify(clsB).ok) return;
				const line = `%%~${clsA}::%%orphaned %%~${clsB}::%%kept%%%%`;
				const res = parseInlineDocument(line);
				expect(res.failures.map((f) => f.reason)).toEqual(['bad-closer']);
				expect(res.properties).toHaveLength(1);
				expect(res.properties[0]?.value).toBe('kept');
				const expectedB = classify(clsB);
				expect(expectedB.ok).toBe(true);
				if (expectedB.ok) {
					expect(res.properties[0]?.entries).toEqual(expectedB.entries);
				}
			}),
		);
	});

	it('P4: valid classifiers produce identical normalized entries across standalone classify(), ., !, ~, and bare carriers', async () => {
		const safeContentArb = fc.constantFrom(
			'4.5',
			'hello world',
			'',
			'NULL',
			'~',
			'10:30',
			'\u00a0kept\u00a0',
		);

		await assertProperty(
			'scanner/inline-parser__p4-carrier-classifier-parity',
			fc.property(validClassifierArb, safeContentArb, (expr, content) => {
				const standalone = classify(expr);
				if (!standalone.ok) return;

				const dotRes = parseInlineDocument(`%%.${expr}:: ${content}%%`);
				const bangRes = parseInlineDocument(`%%!${expr}:: ${content}%%`);
				const pairRes = parseInlineDocument(`%%~${expr}::%% ${content}%%%%`);
				const bareRes = parseInlineDocument(`- ${expr}:: ${content}`);

				expect(dotRes.properties).toHaveLength(1);
				expect(bangRes.properties).toHaveLength(1);
				expect(pairRes.properties).toHaveLength(1);
				expect(bareRes.properties).toHaveLength(1);

				expect(dotRes.properties[0]!.entries).toEqual(standalone.entries);
				expect(bangRes.properties[0]!.entries).toEqual(standalone.entries);
				expect(pairRes.properties[0]!.entries).toEqual(standalone.entries);
				expect(bareRes.properties[0]!.entries).toEqual(standalone.entries);

				const expectedVal = dotRes.properties[0]!.value;
				expect(bangRes.properties[0]!.value).toBe(expectedVal);
				expect(pairRes.properties[0]!.value).toBe(expectedVal);
				expect(bareRes.properties[0]!.value).toBe(expectedVal);
			}),
		);
	});
});
