import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	classify,
	compileClassifierSelector,
	parseClassifierAst,
	splitLinearContextPath,
	type ClassifierExpr,
} from '../../src/core/scanner';
import { resolveFrontmatterClassifierEntry } from '../../src/core/search';
import { escapeClassifierAtom, formatFrontmatterClassifierKey } from '../../src/core/templates';
import { assertProperty } from '../support/assertProperty';

interface RefSeg {
	readonly text: string;
	readonly wildcard: boolean;
}

function expandUnboundedReference(expr: ClassifierExpr): RefSeg[][] {
	switch (expr.type) {
		case 'word':
			return [[{ text: expr.text, wildcard: expr.isWildcard }]];
		case 'alt':
			return expr.parts.flatMap((p) => expandUnboundedReference(p));
		case 'context': {
			let acc = expandUnboundedReference(expr.parts[0]!);
			for (let i = 1; i < expr.parts.length; i++) {
				const rhs = expandUnboundedReference(expr.parts[i]!);
				const next: RefSeg[][] = [];
				for (const l of acc) {
					for (const r of rhs) {
						next.push([...l, ...r]);
					}
				}
				acc = next;
			}
			return acc;
		}
		case 'concat': {
			let acc = expandUnboundedReference(expr.parts[0]!);
			for (let i = 1; i < expr.parts.length; i++) {
				const rhs = expandUnboundedReference(expr.parts[i]!);
				const next: RefSeg[][] = [];
				for (const l of acc) {
					const prefix = l.slice(0, -1);
					const last = l[l.length - 1]!;
					for (const r of rhs) {
						const first = r[0]!;
						const joined: RefSeg =
							last.text === '' && !last.wildcard
								? first
								: first.text === '' && !first.wildcard
									? last
									: { text: last.text + first.text, wildcard: false };
						next.push([...prefix, joined, ...r.slice(1)]);
					}
				}
				acc = next;
			}
			return acc;
		}
	}
}

function referenceSelectorMatches(
	rawOutcomes: readonly (readonly RefSeg[])[],
	occ: { readonly key: string; readonly contexts: readonly string[] },
): boolean {
	for (const raw of rawOutcomes) {
		const nonEmpty = raw.filter((s) => s.wildcard || s.text !== '');
		if (nonEmpty.length === 0) continue;
		const keySeg = nonEmpty[0]!;
		const keyOk = keySeg.wildcard || occ.key === keySeg.text.trim().toLowerCase();
		if (!keyOk) continue;

		const seenExact = new Set<string>();
		const dedupedCtx: RefSeg[] = [];
		for (let i = 1; i < nonEmpty.length; i++) {
			const s = nonEmpty[i]!;
			if (s.wildcard) {
				dedupedCtx.push(s);
			} else if (!seenExact.has(s.text)) {
				seenExact.add(s.text);
				dedupedCtx.push(s);
			}
		}

		let pos = 0;
		let allMatched = true;
		for (const slot of dedupedCtx) {
			if (pos >= occ.contexts.length) {
				allMatched = false;
				break;
			}
			if (slot.wildcard) {
				pos++;
				continue;
			}
			const target = slot.text.toLowerCase();
			let found = false;
			while (pos < occ.contexts.length) {
				if (occ.contexts[pos]!.toLowerCase() === target) {
					pos++;
					found = true;
					break;
				}
				pos++;
			}
			if (!found) {
				allMatched = false;
				break;
			}
		}
		if (allMatched) return true;
	}
	return false;
}

const safeAtomArb = fc.constantFrom('Frodo', 'Sam', 'Act 1', 'Act 2', 'Seed', 'Climax', 'a', 'B');

const smallClassifierStringArb: fc.Arbitrary<string> = fc.letrec((tie) => ({
	atom: fc.oneof(
		safeAtomArb,
		fc
			.tuple(fc.constant('('), tie('expr') as fc.Arbitrary<string>, fc.constant(')'))
			.map(([l, e, r]) => `${l}${e}${r}`),
	),
	expr: fc.oneof(
		{ depthSize: 'small' },
		safeAtomArb,
		fc
			.tuple(tie('atom') as fc.Arbitrary<string>, tie('atom') as fc.Arbitrary<string>)
			.map(([a, b]) => `${a} > ${b}`),
		fc
			.tuple(tie('atom') as fc.Arbitrary<string>, tie('atom') as fc.Arbitrary<string>)
			.map(([a, b]) => `${a} | ${b}`),
		fc.tuple(safeAtomArb, tie('atom') as fc.Arbitrary<string>).map(([a, b]) => `${a}(${b})`),
	),
})).expr;

describe('Classifier Algebra Properties', () => {
	it('satisfies algebraic associativity, distributivity, and idempotence within outcome cap', async () => {
		await assertProperty(
			'scanner/classifier__algebraic-laws',
			fc.property(
				smallClassifierStringArb,
				smallClassifierStringArb,
				smallClassifierStringArb,
				(a, b, c) => {
					// Idempotence: A | A === A (when 2 * |A| <= 32)
					const resA = classify(a);
					const resIdem = classify(`(${a}) | (${a})`);
					if (resIdem.ok && resA.ok) {
						expect(resIdem.entries).toEqual(resA.entries);
					}

					// Associativity of >: (A > B) > C === A > (B > C)
					const gtLeft = classify(`((${a}) > (${b})) > (${c})`);
					const gtRight = classify(`(${a}) > ((${b}) > (${c}))`);
					expect(gtLeft).toEqual(gtRight);

					// Right-distributivity of > over | preserves exact sequence order:
					// (A | B) > C === (A > C) | (B > C)
					const rightDistLhs = classify(`((${a}) | (${b})) > (${c})`);
					const rightDistRhs = classify(`((${a}) > (${c})) | ((${b}) > (${c}))`);
					if (rightDistLhs.ok && rightDistRhs.ok) {
						expect(rightDistLhs.entries).toEqual(rightDistRhs.entries);
					}

					// Left-distributivity of > over | preserves the exact entry set:
					// set(A > (B | C)) === set((A > B) | (A > C))
					const distLhs = classify(`(${a}) > ((${b}) | (${c}))`);
					const distRhs = classify(`((${a}) > (${b})) | ((${a}) > (${c}))`);
					if (distLhs.ok && distRhs.ok) {
						const toSigSet = (list: typeof distLhs.entries) =>
							new Set(list.map((e) => `${e.key}\0${e.contexts.join('\0')}`));
						expect(toSigSet(distLhs.entries)).toEqual(toSigSet(distRhs.entries));
					}
				},
			),
		);
	});

	it('never throws on arbitrary Unicode strings and handles exponential blowup in O(|input|)', async () => {
		await assertProperty(
			'scanner/classifier__non-throwing-and-bounded',
			fc.property(fc.string({ maxLength: 80 }), (raw) => {
				const res = classify(raw);
				expect(typeof res.ok).toBe('boolean');
				if (res.ok) {
					expect(res.entries.length).toBeGreaterThan(0);
					expect(res.entries.length).toBeLessThanOrEqual(32);
				}
				const sel = compileClassifierSelector(raw);
				expect(typeof sel.ok).toBe('boolean');
			}),
		);

		const exp20 = Array.from({ length: 20 }, (_, i) => `(a${i}|b${i})`).join('>');
		expect(classify(exp20)).toEqual(
			expect.objectContaining({ ok: false, reason: 'too-many-outcomes' }),
		);
		const expSel = compileClassifierSelector(exp20);
		expect(expSel.ok).toBe(true);
	});

	it('matches the unbounded Cartesian reference evaluator across selectors including > 32 outcomes and wildcards', async () => {
		const segChoiceArb = fc
			.uniqueArray(
				fc.constantFrom('Frodo', 'Sam', 'Merry', 'Act 1', 'Act 2', 'Climax', '*'),
				{
					minLength: 1,
					maxLength: 4,
				},
			)
			.map((items) => (items.length === 1 ? items[0]! : `(${items.join(' | ')})`));

		const deepSelectorArb = fc
			.tuple(
				fc
					.uniqueArray(fc.constantFrom('Frodo', 'Sam', 'Merry', 'Pippin', '*'), {
						minLength: 1,
						maxLength: 4,
					})
					.map((ks) => (ks.length === 1 ? ks[0]! : `(${ks.join(' | ')})`)),
				fc.array(segChoiceArb, { minLength: 0, maxLength: 4 }),
			)
			.map(([keyPart, ctxParts]) => [keyPart, ...ctxParts].join(' > '));

		const occArb = fc.record({
			key: fc.constantFrom('frodo', 'sam', 'merry', 'pippin', 'gandalf'),
			contexts: fc.array(
				fc.constantFrom('Frodo', 'act 1', 'Act 2', 'CLIMAX', 'Shire', 'sam'),
				{ maxLength: 5 },
			),
		});

		await assertProperty(
			'scanner/classifier-selector__dag-matches-unbounded-reference',
			fc.property(
				deepSelectorArb,
				fc.array(occArb, { minLength: 1, maxLength: 8 }),
				(expr, occs) => {
					const compiled = compileClassifierSelector(expr);
					expect(compiled.ok).toBe(true);
					if (!compiled.ok) return;

					const parsed = parseClassifierAst(expr, { allowWildcard: true });
					expect(parsed.ok).toBe(true);
					if (!parsed.ok) return;

					const rawOutcomes = expandUnboundedReference(parsed.ast);
					for (const occ of occs) {
						expect(compiled.selector.matches(occ)).toBe(
							referenceSelectorMatches(rawOutcomes, occ),
						);
					}
				},
			),
		);
	});

	it('splitLinearContextPath round-trips arbitrary non-empty atoms with ( ) | > \\ and agrees with classify() when free of ( ) |', async () => {
		const linearAtomArb = fc
			.array(
				fc.constantFrom(
					'Cost',
					'(USD)',
					'A | B',
					'x > y',
					'\\',
					' ',
					'\u00a0',
					'Q1',
					'score',
				),
				{ minLength: 1, maxLength: 4 },
			)
			.map((parts) => parts.join(''))
			.filter((s) => s.length > 0);

		await assertProperty(
			'scanner/linear-context-path__roundtrip-and-classify-subset',
			fc.property(
				linearAtomArb,
				fc.array(linearAtomArb, { maxLength: 5 }),
				(rawKey, rawContexts) => {
					const dedupedContexts: string[] = [];
					const seen = new Set<string>();
					for (const c of rawContexts) {
						if (!seen.has(c)) {
							seen.add(c);
							dedupedContexts.push(c);
						}
					}

					const formatted = formatFrontmatterClassifierKey(rawKey, dedupedContexts);
					const resolved = resolveFrontmatterClassifierEntry(formatted);
					expect({ key: resolved.key, contexts: resolved.contexts }).toEqual({
						key: rawKey,
						contexts: dedupedContexts,
					});

					const escapedChain = [rawKey, ...rawContexts]
						.map(escapeClassifierAtom)
						.join(' > ');
					expect(splitLinearContextPath(escapedChain)).toEqual({
						ok: true,
						entries: [{ key: rawKey, contexts: dedupedContexts }],
					});

					if (!/[()|]/.test(escapedChain)) {
						expect(splitLinearContextPath(escapedChain)).toEqual(
							classify(escapedChain),
						);
					}
				},
			),
		);
	});
});
