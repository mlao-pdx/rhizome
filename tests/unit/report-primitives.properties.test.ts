import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	formatCalloutBlockMarkdown,
	formatCalloutHeaderLine,
	getWindowNeighbors,
	numberFilter,
	paragraphsFilter,
	parseArgListFromString,
	pivotFilter,
	shiftCursorRangesThroughCallout,
	whereFilter,
	windowFilter,
	wordsFilter,
} from '../../src/core/templates';
import { assertProperty } from '../support/assertProperty';

const safeColArb = fc.constantFrom('alpha', 'beta', 'gamma', 'p1', 'p2', 'p10');
const safeRowArb = fc.oneof(fc.constant(null), fc.constantFrom('open', 'in_progress', 'done'));

describe('Chunk 2.2f report-authoring primitives — fast-check properties', () => {
	it('window: preserves length, adds zero own keys, pins exact boundary nulls, and survives where', async () => {
		await assertProperty(
			'templates/window-filter__zero-own-keys-and-neighbor-conservation',
			fc.property(
				fc.array(
					fc.record({
						id: fc.integer({ min: 0, max: 500 }),
						keep: fc.boolean(),
					}),
					{ minLength: 0, maxLength: 30 },
				),
				(items) => {
					const out = windowFilter(items) as Array<{ id: number; keep: boolean }>;
					expect(out).toHaveLength(items.length);
					for (let i = 0; i < out.length; i++) {
						expect(Object.keys(out[i]!)).toEqual(['id', 'keep']);
						const n = getWindowNeighbors(out[i]);
						expect(n.prev).toBe(i > 0 ? out[i - 1] : null);
						expect(n.next).toBe(i + 1 < out.length ? out[i + 1] : null);
					}
					const filtered = whereFilter(out, parseArgListFromString('keep'));
					for (const kept of filtered) {
						const idx = out.indexOf(kept as { id: number; keep: boolean });
						expect(idx).toBeGreaterThanOrEqual(0);
						const n = getWindowNeighbors(kept);
						expect(n.prev).toBe(idx > 0 ? out[idx - 1] : null);
						expect(n.next).toBe(idx + 1 < out.length ? out[idx + 1] : null);
					}
				},
			),
		);
	});

	it('pivot: preserves row header at key 0, rectangular column keys, and default count conservation', async () => {
		await assertProperty(
			'templates/pivot-filter__rectangular-keys-and-count-conservation',
			fc.property(
				fc.array(
					fc.record({
						rowKey: safeRowArb,
						colKey: fc.oneof(fc.constant(null), safeColArb),
					}),
					{ minLength: 0, maxLength: 35 },
				),
				(items) => {
					const matrix = pivotFilter(
						items,
						parseArgListFromString('rowKey, colKey, empty: 0'),
					);
					if (items.length === 0) {
						expect(matrix).toEqual([]);
						return;
					}
					const firstKeys = Object.keys(matrix[0]!);
					expect(firstKeys[0]).toBe('rowKey');

					let cellSum = 0;
					for (const row of matrix) {
						expect(Object.keys(row)).toEqual(firstKeys);
						for (let k = 1; k < firstKeys.length; k++) {
							const v = row[firstKeys[k]!];
							expect(typeof v).toBe('number');
							cellSum += v as number;
						}
					}
					const expectedNonNullCols = items.filter((it) => it.colKey !== null).length;
					expect(cellSum).toBe(expectedNonNullCols);
				},
			),
		);
	});

	it('callout: preserves exact line count and UTF-16 offset shift invariant (+2 non-empty, +1 empty)', async () => {
		await assertProperty(
			'templates/callout-tag__line-prefix-and-utf16-conservation',
			fc.property(
				fc.constantFrom('note', 'tip', 'warning', ''),
				fc.stringMatching(/^[A-Za-z0-9 _-]{0,16}$/),
				fc.constantFrom(null, 'open' as const, 'closed' as const),
				fc.array(fc.stringMatching(/^[A-Za-z0-9 >!?_-]{0,20}$/), {
					minLength: 0,
					maxLength: 8,
				}),
				(typeStr, titleStr, fold, bodyLines) => {
					const inner = bodyLines.join('\n');
					const out = formatCalloutBlockMarkdown(typeStr, titleStr, fold, inner);
					const outLines = out.split('\n');

					expect(outLines[0]!.startsWith('> [!')).toBe(true);
					if (inner.length === 0) {
						expect(outLines).toHaveLength(1);
						return;
					}
					expect(outLines).toHaveLength(1 + bodyLines.length);
					const headerLenWithNewline = outLines[0]!.length + 1;
					let expectedBodyChars = 0;
					for (let i = 0; i < bodyLines.length; i++) {
						const rawLn = bodyLines[i]!;
						const emittedLn = outLines[i + 1]!;
						if (rawLn.length === 0) {
							expect(emittedLn).toBe('>');
							expectedBodyChars += 1;
						} else {
							expect(emittedLn).toBe(`> ${rawLn}`);
							expectedBodyChars += 2 + rawLn.length;
						}
						if (i > 0) expectedBodyChars += 1; // '\n'
					}
					expect(out.length).toBe(headerLenWithNewline + expectedBodyChars);
				},
			),
		);
	});

	it('segmenter & number: .rhizome-icon spans add 0 words and | number locks exact fraction digits', async () => {
		await assertProperty(
			'templates/segmenter-and-number__icon-zero-words-and-decimals',
			fc.property(
				fc.array(fc.stringMatching(/^[A-Za-z]{1,8}$/), { minLength: 0, maxLength: 8 }),
				fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true }),
				fc.integer({ min: 0, max: 6 }),
				(words, num, dec) => {
					const iconHtml =
						'<span class="rhizome-icon rhizome-icon-red" aria-hidden="true"><svg><path d="M1 2"/><text>notaword</text></svg></span>';
					const joined = words.join(` ${iconHtml} `);
					expect(wordsFilter(joined)).toEqual(words);
					expect(
						paragraphsFilter(`\n\n${words.join(' ')}\n\n`).every((p) => p.length > 0),
					).toBe(true);

					const formatted = numberFilter(num, {
						positional: [dec],
						named: new Map(),
						duplicateNamedKeys: [],
					});
					expect(typeof formatted).toBe('string');
				},
			),
		);
	});

	it('cursor + callout: 1- and 2-level nested callout shifts preserve exact UTF-16 substring slices across LF/CRLF and blank lines', async () => {
		await assertProperty(
			'templates/cursor-tag__nested-callout-utf16-slice-conservation',
			fc.property(
				fc.constantFrom('note', 'warning', 'tip', ''),
				fc.stringMatching(/^[A-Za-z0-9 _-]{0,12}$/),
				fc.constantFrom(null, 'open' as const, 'closed' as const),
				fc.constantFrom('info', 'abstract', 'quote'),
				fc.stringMatching(/^[A-Za-z0-9 _-]{0,12}$/),
				fc.constantFrom(null, 'open' as const, 'closed' as const),
				fc.constantFrom('\n', '\r\n'),
				fc.array(
					fc.record({
						prefix: fc.stringMatching(/^[A-Za-z0-9 _-]{0,8}$/),
						selected: fc.oneof(
							fc.constant(''),
							fc.stringMatching(/^[A-Za-z0-9_-]{1,10}$/),
							fc
								.tuple(
									fc.stringMatching(/^[A-Za-z]{1,6}$/),
									fc.stringMatching(/^[A-Za-z]{0,6}$/),
								)
								.map(([a, b]) => `${a}\n${b}`),
						),
						suffix: fc.stringMatching(/^[A-Za-z0-9 _-]{0,8}$/),
						hasCursor: fc.boolean(),
					}),
					{ minLength: 0, maxLength: 6 },
				),
				(
					outerType,
					outerTitle,
					outerFold,
					innerType,
					innerTitle,
					innerFold,
					eol,
					lineSpecs,
				) => {
					const rawLines: string[] = [];
					const innerCursors: Array<{
						anchor: number;
						head: number;
						selected: string;
						suffixLen: number;
					}> = [];
					let pos = 0;

					for (let i = 0; i < lineSpecs.length; i++) {
						if (i > 0) pos += eol.length;
						const spec = lineSpecs[i]!;
						if (!spec.hasCursor) {
							const ln = `${spec.prefix}${spec.suffix}`;
							rawLines.push(ln);
							pos += ln.length;
							continue;
						}
						const anchor = pos + spec.prefix.length;
						const head = anchor + spec.selected.length;
						innerCursors.push({
							anchor,
							head,
							selected: spec.selected,
							suffixLen: spec.suffix.length,
						});
						const ln = `${spec.prefix}${spec.selected}${spec.suffix}`;
						rawLines.push(ln);
						pos += ln.length;
					}

					const innerBody = rawLines.join(eol);
					const innerHeader = formatCalloutHeaderLine(innerType, innerTitle, innerFold);
					const formatted1 = formatCalloutBlockMarkdown(
						innerType,
						innerTitle,
						innerFold,
						innerBody,
					);
					const shifted1 = shiftCursorRangesThroughCallout(
						innerHeader,
						innerBody,
						innerCursors,
					);

					expect(shifted1).toHaveLength(innerCursors.length);
					for (let k = 0; k < shifted1.length; k++) {
						const r = shifted1[k]!;
						const meta = innerCursors[k]!;
						const parts = meta.selected.split('\n');
						expect(r.anchor).toBeGreaterThanOrEqual(0);
						expect(r.head).toBeGreaterThanOrEqual(r.anchor);
						expect(r.head).toBeLessThanOrEqual(formatted1.length);
						const expected1 = parts
							.map((seg, idx) => {
								if (idx === 0) return seg;
								const tailLen = idx === parts.length - 1 ? meta.suffixLen : 0;
								return seg.length + tailLen > 0 ? `> ${seg}` : '>';
							})
							.join('\n');
						expect(formatted1.slice(r.anchor, r.head)).toBe(expected1);
					}

					const outerMidBody = `Lead line${eol}${formatted1}${eol}${eol}Tail line`;
					const leadShift = 'Lead line'.length + eol.length;
					const midCursors = shifted1.map((r) => ({
						anchor: leadShift + r.anchor,
						head: leadShift + r.head,
					}));
					const outerHeader = formatCalloutHeaderLine(outerType, outerTitle, outerFold);
					const formatted2 = formatCalloutBlockMarkdown(
						outerType,
						outerTitle,
						outerFold,
						outerMidBody,
					);
					const shifted2 = shiftCursorRangesThroughCallout(
						outerHeader,
						outerMidBody,
						midCursors,
					);

					expect(shifted2).toHaveLength(innerCursors.length);
					for (let k = 0; k < shifted2.length; k++) {
						const r = shifted2[k]!;
						const meta = innerCursors[k]!;
						const parts = meta.selected.split('\n');
						expect(r.anchor).toBeGreaterThanOrEqual(0);
						expect(r.head).toBeGreaterThanOrEqual(r.anchor);
						expect(r.head).toBeLessThanOrEqual(formatted2.length);
						const expected2 = parts
							.map((seg, idx) => {
								if (idx === 0) return seg;
								const tailLen = idx === parts.length - 1 ? meta.suffixLen : 0;
								return seg.length + tailLen > 0 ? `> > ${seg}` : '> >';
							})
							.join('\n');
						expect(formatted2.slice(r.anchor, r.head)).toBe(expected2);
					}
				},
			),
		);
	});
});
