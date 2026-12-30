import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	initEngineConfig,
	normalizeObsidianMetadata,
	type NormalizedDocument,
	type ResolvedEngineConfig,
} from '../../src/core/search';
import {
	buildRhizomeTemplateContext,
	type CompiledInlineExpression,
	createInlineLiquidInstance,
	parseInlineRhizomeExpression,
	projectVaultQueryMatch,
	type VaultQueryMatch,
} from '../../src/core/templates';
import { assertProperty } from '../support/assertProperty';

const REF_MS = Date.parse('2026-10-22T15:30:00.000Z');

const cfgRes = initEngineConfig({
	timeZone: 'UTC',
	propertyTypes: {
		score: 'number',
		done: 'checkbox',
		status: 'text',
	},
});
if (!cfgRes.ok) throw new Error('Expected valid engine config');
const CFG: ResolvedEngineConfig = cfgRes.config;

const SHARED_LIQUID = createInlineLiquidInstance();
const COMPILED_EXPR_CACHE = new Map<string, CompiledInlineExpression>();

function evalJson<T = unknown>(expr: string, vars: Readonly<Record<string, unknown>> = {}): T {
	const fullExpr = `(${expr}) | json`;
	let compiled = COMPILED_EXPR_CACHE.get(fullExpr);
	if (!compiled) {
		const parsed = parseInlineRhizomeExpression(fullExpr, SHARED_LIQUID);
		if (!parsed.ok) {
			throw new Error(
				`Expression '${fullExpr}' failed (${parsed.diagnostic.code}): ${parsed.diagnostic.issue}`,
			);
		}
		compiled = parsed.compiled;
		COMPILED_EXPR_CACHE.set(fullExpr, compiled);
	}
	const rootScope = buildRhizomeTemplateContext(
		{},
		{
			referenceTimeMs: REF_MS,
			timeZone: 'UTC',
			resolvedConfig: CFG,
		},
	);
	const scope = { ...vars };
	const renderedRaw: unknown = SHARED_LIQUID.renderSync([...compiled.templates], scope, {
		globals: rootScope,
	});
	return JSON.parse(typeof renderedRaw === 'string' ? renderedRaw : 'null') as T;
}

function makeNoteMatch(
	folder: string,
	basename: string,
	fm: Record<string, unknown> = {},
): VaultQueryMatch {
	const cleanPath = folder.length > 0 ? `${folder}/${basename}.md` : `${basename}.md`;
	const doc: NormalizedDocument = normalizeObsidianMetadata(
		{
			path: cleanPath,
			name: `${basename}.md`,
			basename,
			extension: 'md',
			parent: folder.length > 0 ? { path: folder } : null,
			stat: { ctime: REF_MS, mtime: REF_MS, size: 128 },
		},
		{ frontmatter: fm },
		CFG,
	);
	return projectVaultQueryMatch(doc);
}

const arbScalarOrVacuous = fc.oneof(
	fc.integer({ min: -50, max: 50 }),
	fc.constantFrom('alpha', 'Beta', 'ch 2', 'ch 10', 'gamma', 'delta', ''),
	fc.boolean(),
	fc.constant(null),
);

interface RecordRow {
	readonly id: number;
	readonly k1: number | string | null;
	readonly k2: number | string | null;
	readonly val: number | null;
}

const arbRecordRows = fc
	.array(
		fc.record({
			k1: fc.oneof(
				fc.constantFrom('A', 'a', 'B', 'C', 'Item 2', 'Item 10', ''),
				fc.constant(null),
			),
			k2: fc.oneof(fc.integer({ min: -5, max: 5 }), fc.constant(null)),
			val: fc.oneof(fc.integer({ min: -20, max: 40 }), fc.constant(null)),
		}),
		{ minLength: 0, maxLength: 18 },
	)
	.map((rows): readonly RecordRow[] =>
		rows.map((r, idx) => ({
			id: idx,
			k1: r.k1,
			k2: r.k2,
			val: r.val,
		})),
	);

const SCORE_STATES = ['missing', 'null', 'blank', 'invalid', 'low', 'mid', 'high'] as const;
const STATUS_STATES = ['missing', 'null', 'blank', 'open', 'closed', 'review'] as const;
const DONE_STATES = ['missing', 'null', 'invalid', 'true', 'false'] as const;

interface Note4VLSpec {
	readonly scoreState: (typeof SCORE_STATES)[number];
	readonly statusState: (typeof STATUS_STATES)[number];
	readonly doneState: (typeof DONE_STATES)[number];
}

const arb4VLNoteSpecs: fc.Arbitrary<readonly Note4VLSpec[]> = fc.array(
	fc.record({
		scoreState: fc.constantFrom(...SCORE_STATES),
		statusState: fc.constantFrom(...STATUS_STATES),
		doneState: fc.constantFrom(...DONE_STATES),
	}),
	{ minLength: 0, maxLength: 16 },
);

function assertUnreachable(value: never): never {
	throw new Error(`Unhandled 4VL state: ${String(value)}`);
}

function materialize4VLNotes(specs: readonly Note4VLSpec[]): readonly VaultQueryMatch[] {
	return specs.map((spec, idx) => {
		const fm: Record<string, unknown> = {};
		switch (spec.scoreState) {
			case 'missing':
				break;
			case 'null':
				fm.score = null;
				break;
			case 'blank':
				fm.score = '';
				break;
			case 'invalid':
				fm.score = 'TBD';
				break;
			case 'low':
				fm.score = 2;
				break;
			case 'mid':
				fm.score = 10;
				break;
			case 'high':
				fm.score = 25;
				break;
			default:
				assertUnreachable(spec.scoreState);
		}
		switch (spec.statusState) {
			case 'missing':
				break;
			case 'null':
				fm.status = null;
				break;
			case 'blank':
				fm.status = '';
				break;
			case 'open':
				fm.status = 'open';
				break;
			case 'closed':
				fm.status = 'closed';
				break;
			case 'review':
				fm.status = 'review';
				break;
			default:
				assertUnreachable(spec.statusState);
		}
		switch (spec.doneState) {
			case 'missing':
				break;
			case 'null':
				fm.done = null;
				break;
			case 'invalid':
				fm.done = 'maybe';
				break;
			case 'true':
				fm.done = true;
				break;
			case 'false':
				fm.done = false;
				break;
			default:
				assertUnreachable(spec.doneState);
		}
		return makeNoteMatch('Vault', `Note_${idx}`, fm);
	});
}

const PREDICATE_POOL = [
	'.score >= 10',
	'.score ?< 10',
	'.score <=? 10',
	'.score ?!= 10',
	'.score is null',
	'.score is not null',
	'.score is invalid',
	'.score is valid',
	'.status == "open"',
	'.status ?!= "closed"',
	'.done == true',
	'.done ?== false',
	'(.score >= 10 and .status != "closed")',
	'(.score ?< 10 or .done == true)',
] as const;

describe('Cross-Filter Pipeline Cohesion & 4VL Algebraic Invariants', () => {
	it('sequence algebra: reverse involution, first/last duality, slice-concat reconstruction, and length conservation', async () => {
		await assertProperty(
			'cohesion/sequence__reverse-first-last-slice-concat-size',
			fc.property(
				fc.array(arbScalarOrVacuous, { minLength: 0, maxLength: 20 }),
				fc.array(arbScalarOrVacuous, { minLength: 0, maxLength: 12 }),
				fc.nat({ max: 25 }),
				(arr, other, rawSplit) => {
					const k = arr.length === 0 ? 0 : rawSplit % (arr.length + 1);
					const vars = { arr, other, k };

					const revRev = evalJson<unknown[]>('arr | reverse | reverse', vars);
					expect(revRev).toEqual(arr);

					const firstDirect = evalJson<unknown>('arr | first', vars);
					const lastOfRev = evalJson<unknown>('arr | reverse | last', vars);
					expect(firstDirect).toEqual(lastOfRev);

					const lastDirect = evalJson<unknown>('arr | last', vars);
					const firstOfRev = evalJson<unknown>('arr | reverse | first', vars);
					expect(lastDirect).toEqual(firstOfRev);

					const concatSize = evalJson<number>('arr | concat: other | size', vars);
					const sumSizes = evalJson<number>('(arr | size) + (other | size)', vars);
					expect(concatSize).toBe(sumSizes);

					const reconstructed = evalJson<unknown[]>(
						'(arr | slice: 0, k) | concat: (arr | slice: k, (arr | size))',
						vars,
					);
					expect(reconstructed).toEqual(arr);

					const sizes = evalJson<number[]>(
						'[(arr | size), (arr | sort | size), (arr | reverse | size), (arr | map: @item | size), (arr | window | size)]',
						vars,
					);
					expect(new Set(sizes).size).toBe(1);
					expect(sizes[0]).toBe(arr.length);

					// Bare scalar `sort | sort == sort` across mixed numbers, natural strings, booleans, and vacuous (`null`, `""`)
					const bareSortAsc1 = evalJson<unknown[]>('arr | sort asc', vars);
					const bareSortAsc2 = evalJson<unknown[]>('arr | sort asc | sort asc', vars);
					expect(bareSortAsc2).toEqual(bareSortAsc1);

					const bareSortDesc1 = evalJson<unknown[]>('arr | sort desc', vars);
					const bareSortDesc2 = evalJson<unknown[]>('arr | sort desc | sort desc', vars);
					expect(bareSortDesc2).toEqual(bareSortDesc1);

					// On non-vacuous scalar arrays: `sort asc | first == sort desc | last` and `sort asc | last == sort desc | first`
					const nonVac = evalJson<unknown[]>('arr | where: (@item is not null)', vars);
					if (nonVac.length > 0) {
						const [
							ascFirst,
							descLast,
							ascLast,
							descFirst,
							natAscFirst,
							natDescLast,
							natAscLast,
							natDescFirst,
						] = evalJson<unknown[]>(
							`[
									(arr | where: (@item is not null) | sort asc, exact: true | first),
									(arr | where: (@item is not null) | sort desc, exact: true | last),
									(arr | where: (@item is not null) | sort asc, exact: true | last),
									(arr | where: (@item is not null) | sort desc, exact: true | first),
									(arr | where: (@item is not null) | sort asc | first),
									(arr | where: (@item is not null) | sort desc | last),
									(arr | where: (@item is not null) | sort asc | last),
									(arr | where: (@item is not null) | sort desc | first)
								]`,
							vars,
						);
						expect(ascFirst).toEqual(descLast);
						expect(ascLast).toEqual(descFirst);
						expect(natAscFirst).toEqual(natDescLast);
						expect(natAscLast).toEqual(natDescFirst);
					}
				},
			),
		);
	});

	it('sort idempotence, permutation invariance of canonical key sets, and multi-pass stability law (sort: k2 | sort: k1 == sort: k1, k2)', async () => {
		const arbCanonicalKeyRows = fc
			.array(
				fc.record({
					k1: fc.oneof(
						fc.constantFrom('Alpha', 'Beta', 'Gamma', 'Item 2', 'Item 10', ''),
						fc.constant(null),
					),
					k2: fc.oneof(fc.integer({ min: -5, max: 5 }), fc.constant(null)),
				}),
				{ minLength: 0, maxLength: 16 },
			)
			.map((rows) => rows.map((r, idx) => ({ id: idx, k1: r.k1, k2: r.k2, val: r.k2 })));

		await assertProperty(
			'cohesion/sort__idempotence-and-multipass-radix-stability',
			fc.property(
				arbRecordRows,
				arbCanonicalKeyRows,
				fc.constantFrom('asc', 'desc'),
				fc.constantFrom('asc', 'desc'),
				fc.boolean(),
				(rows, canonicalRows, d1, d2, exact) => {
					const vars = { rows, canonicalRows, exact };

					// 1. Idempotence across arbitrary rows (including mixed-case `"A"`/`"a"` and `null`/`""`)
					// for both natural (`exact: false`) and code-point (`exact: true`) modes:
					const once = evalJson<RecordRow[]>(
						`rows | sort: .k1 ${d1}, exact: exact`,
						vars,
					);
					const twice = evalJson<RecordRow[]>(
						`rows | sort: .k1 ${d1}, exact: exact | sort: .k1 ${d1}, exact: exact`,
						vars,
					);
					expect(twice).toEqual(once);

					const multiOnce = evalJson<RecordRow[]>(
						`rows | sort: .k1 ${d1}, .k2 ${d2}, exact: exact`,
						vars,
					);
					const multiTwice = evalJson<RecordRow[]>(
						`rows | sort: .k1 ${d1}, .k2 ${d2}, exact: exact | sort: .k1 ${d1}, .k2 ${d2}, exact: exact`,
						vars,
					);
					expect(multiTwice).toEqual(multiOnce);

					// 2. Least-significant-key-first two-pass stable sort (`sort: .k2 | sort: .k1`) equals
					// single multi-key sort (`sort: .k1, .k2`):
					// - Always under `exact: true` (even with mixed-case `"A"` vs `"a"`, where code-point order has no secondary pass);
					// - Under natural `exact: false` whenever keys do not collide across case-only variants (`canonicalRows`),
					//   while mixed-case `"A"` vs `"a"` intentionally prioritizes secondary `.k2` in `sort: .k1, .k2` before
					//   deterministic code-point tie-breaking!
					if (exact) {
						const twoPassExact = evalJson<RecordRow[]>(
							`rows | sort: .k2 ${d2}, exact: true | sort: .k1 ${d1}, exact: true`,
							vars,
						);
						expect(twoPassExact).toEqual(multiOnce);
					}
					const twoPassCanonical = evalJson<RecordRow[]>(
						`canonicalRows | sort: .k2 ${d2}, exact: exact | sort: .k1 ${d1}, exact: exact`,
						vars,
					);
					const compositeCanonical = evalJson<RecordRow[]>(
						`canonicalRows | sort: .k1 ${d1}, .k2 ${d2}, exact: exact`,
						vars,
					);
					expect(twoPassCanonical).toEqual(compositeCanonical);

					// 3. Length conservation across record-preserving transforms
					const lengths = evalJson<number[]>(
						'[(rows | size), (rows | pick: .id as id, .val as val | size), (rows | cumulative: sum: .val as running | size)]',
						vars,
					);
					expect(lengths).toEqual([rows.length, rows.length, rows.length]);
				},
			),
		);
	});

	it('4VL predicate cohesion: where/reject/has absorption, commutation, De Morgan laws, and INVALID non-leakage', async () => {
		await assertProperty(
			'cohesion/4vl__where-reject-has-laws-and-invalid-non-leakage',
			fc.property(
				arb4VLNoteSpecs,
				fc.constantFrom(...PREDICATE_POOL),
				fc.constantFrom(...PREDICATE_POOL),
				(specs, p, q) => {
					const notes = materialize4VLNotes(specs);
					const vars = { notes };

					// 1. Idempotence of where and reject
					const whereOnce = evalJson<string[]>(
						`notes | where: (${p}) | map: file.basename`,
						vars,
					);
					const whereTwice = evalJson<string[]>(
						`notes | where: (${p}) | where: (${p}) | map: file.basename`,
						vars,
					);
					expect(whereTwice).toEqual(whereOnce);

					const rejectOnce = evalJson<string[]>(
						`notes | reject: (${p}) | map: file.basename`,
						vars,
					);
					const rejectTwice = evalJson<string[]>(
						`notes | reject: (${p}) | reject: (${p}) | map: file.basename`,
						vars,
					);
					expect(rejectTwice).toEqual(rejectOnce);

					// 2. Exact disjoint partition & mutual annihilation
					expect(whereOnce.length + rejectOnce.length).toBe(notes.length);
					const whereThenReject = evalJson<string[]>(
						`notes | where: (${p}) | reject: (${p}) | map: file.basename`,
						vars,
					);
					const rejectThenWhere = evalJson<string[]>(
						`notes | reject: (${p}) | where: (${p}) | map: file.basename`,
						vars,
					);
					expect(whereThenReject).toEqual([]);
					expect(rejectThenWhere).toEqual([]);

					// 3. `has: P` <-> `(where: P | size) > 0`
					const hasP = evalJson<boolean>(`notes | has: (${p})`, vars);
					expect(hasP).toBe(whereOnce.length > 0);

					// 4. Conjunction chaining & commutation:
					// `where: P | where: Q == where: (P and Q) == where: Q | where: P`
					const chainedPQ = evalJson<string[]>(
						`notes | where: (${p}) | where: (${q}) | map: file.basename`,
						vars,
					);
					const chainedQP = evalJson<string[]>(
						`notes | where: (${q}) | where: (${p}) | map: file.basename`,
						vars,
					);
					const conjPQ = evalJson<string[]>(
						`notes | where: ((${p}) and (${q})) | map: file.basename`,
						vars,
					);
					expect(chainedPQ).toEqual(conjPQ);
					expect(chainedQP).toEqual(conjPQ);

					// 5. Reject disjunction De Morgan law at the 4VL boundary:
					// In Rhizome 4VL, `(P or Q) == TRUE` iff `P == TRUE` or `Q == TRUE`
					// (even when the other side is FALSE, VACUOUS, or INVALID).
					// Therefore `reject: (P or Q) == reject: P | reject: Q == reject: Q | reject: P`.
					const rejectOr = evalJson<string[]>(
						`notes | reject: ((${p}) or (${q})) | map: file.basename`,
						vars,
					);
					const rejectChainPQ = evalJson<string[]>(
						`notes | reject: (${p}) | reject: (${q}) | map: file.basename`,
						vars,
					);
					const rejectChainQP = evalJson<string[]>(
						`notes | reject: (${q}) | reject: (${p}) | map: file.basename`,
						vars,
					);
					expect(rejectChainPQ).toEqual(rejectOr);
					expect(rejectChainQP).toEqual(rejectOr);

					// 6. 4VL strictness vs nullable vs epistemic decomposition on `.score`:
					// `(.score < 10)` + `(.score >= 10)` + `(.score is null)` + `(.score is invalid)`
					// partitions `notes` into 4 pairwise-disjoint buckets summing to `notes.size`.
					const [lt, ge, vac, inv, nullableLt, validScore] = evalJson<string[][]>(
						`[
							(notes | where: (.score < 10) | map: file.basename),
							(notes | where: (.score >= 10) | map: file.basename),
							(notes | where: (.score is null) | map: file.basename),
							(notes | where: (.score is invalid) | map: file.basename),
							(notes | where: (.score ?< 10) | map: file.basename),
							(notes | where: (.score is valid) | map: file.basename)
						]`,
						vars,
					);
					expect(lt!.length + ge!.length + vac!.length + inv!.length).toBe(notes.length);
					const unionFour = new Set([...lt!, ...ge!, ...vac!, ...inv!]);
					expect(unionFour.size).toBe(notes.length);

					// `.score ?< 10` matches exact set `(.score < 10) U (.score is null)` in original order, never `inv`
					const expectedNullableLt = notes
						.map((n) => n.file.basename)
						.filter((b) => lt!.includes(b) || vac!.includes(b));
					expect(nullableLt).toEqual(expectedNullableLt);
					for (const badNote of inv!) {
						expect(nullableLt).not.toContain(badNote);
					}

					// `.score is valid` matches exact set `(.score < 10) U (.score >= 10)` (excludes both `vac` and `inv`)
					const expectedValid = notes
						.map((n) => n.file.basename)
						.filter((b) => lt!.includes(b) || ge!.includes(b));
					expect(validScore).toEqual(expectedValid);
				},
			),
		);
	});

	it('unique <-> group cardinality, idempotence, and vacuous-collapse cohesion', async () => {
		await assertProperty(
			'cohesion/unique-group__idempotence-and-bucket-bijection',
			fc.property(
				fc.array(
					fc.oneof(
						fc.constantFrom('ops', 'dev', 'qa', 'design', '2026-05-01', ''),
						fc.integer({ min: -10, max: 10 }),
						fc.boolean(),
						fc.constant(null),
						fc.constant([]),
					),
					{ minLength: 0, maxLength: 25 },
				),
				(items) => {
					const vars = { items };

					const uniqOnce = evalJson<unknown[]>('items | unique', vars);
					const uniqTwice = evalJson<unknown[]>('items | unique | unique', vars);
					expect(uniqTwice).toEqual(uniqOnce);
					expect(uniqOnce.length).toBeLessThanOrEqual(items.length);

					// Both `| unique` and `| group: @item` collapse all vacuous forms (`null`, `""`, `[]`)
					// into a single canonical slot (`v:null` / single `null` bucket), so their cardinalities match.
					const groupCount = evalJson<number>('items | group: @item | size', vars);
					expect(uniqOnce.length).toBe(groupCount);

					// Sum of group bucket sizes conserves total item count (including vacuous tail bucket)
					const sumBucketSizes = evalJson<number>(
						'items | group: @item | sum: size',
						vars,
					);
					expect(sumBucketSizes).toBe(items.length);
				},
			),
		);
	});

	it('math & scalar cohesion: clamp <-> min/max lattice identity, floor/round/ceil monotonicity, and default <-> 4VL vacuousness', async () => {
		await assertProperty(
			'cohesion/math-default__clamp-lattice-and-4vl-vacuous-default',
			fc.property(
				fc.double({ min: -1e4, max: 1e4, noNaN: true, noDefaultInfinity: true }),
				fc.integer({ min: -500, max: 500 }),
				fc.integer({ min: -500, max: 500 }),
				(x, b1, b2) => {
					const lo = Math.min(b1, b2);
					const hi = Math.max(b1, b2);
					const vars = { x, lo, hi };

					const clamped = evalJson<number>('x | clamp: min: lo, max: hi', vars);
					const clampedTwice = evalJson<number>(
						'x | clamp: min: lo, max: hi | clamp: min: lo, max: hi',
						vars,
					);
					const viaMinMax = evalJson<number>('[lo, ([hi, x] | min)] | max', vars);
					const viaMaxMin = evalJson<number>('[hi, ([lo, x] | max)] | min', vars);
					expect(clampedTwice).toBe(clamped);
					expect(clamped).toBe(viaMinMax);
					expect(clamped).toBe(viaMaxMin);

					const [fl, rd, cl, ab, ab2] = evalJson<number[]>(
						'[(x | floor), (x | round), (x | ceil), (x | abs), (x | abs | abs)]',
						vars,
					);
					expect(fl).toBeLessThanOrEqual(rd!);
					expect(rd).toBeLessThanOrEqual(cl!);
					expect(ab).toBeGreaterThanOrEqual(0);
					expect(ab2).toBe(ab);
				},
			),
		);

		await assertProperty(
			'cohesion/default__vacuous-and-allowFalse-coherence',
			fc.property(
				fc.oneof(
					fc.constant(null),
					fc.constant(''),
					fc.constant([]),
					fc.constant({}),
					fc.constant(false),
					fc.constant(true),
					fc.constant(0),
					fc.constant('present'),
				),
				(val) => {
					const vars = { val };
					const withAllowFalse = evalJson<unknown>(
						'val | default: "FALLBACK", allowFalse: true',
						vars,
					);
					const withoutAllowFalse = evalJson<unknown>('val | default: "FALLBACK"', vars);
					const isVacuous =
						val === null ||
						val === '' ||
						(Array.isArray(val) && val.length === 0) ||
						(typeof val === 'object' &&
							!Array.isArray(val) &&
							Object.keys(val).length === 0);

					if (val === false) {
						expect(withAllowFalse).toBe(false);
						expect(withoutAllowFalse).toBe('FALLBACK');
					} else if (isVacuous) {
						expect(withAllowFalse).toBe('FALLBACK');
						expect(withoutAllowFalse).toBe('FALLBACK');
					} else {
						expect(withAllowFalse).toEqual(val);
						expect(withoutAllowFalse).toEqual(val);
					}
				},
			),
		);
	});

	it('text & path cohesion: trim/squish/slug idempotence, remove <-> replace("", ...), join <-> split, and parent/basename/path reconstruction', async () => {
		const arbSafeWord = fc.stringMatching(/^[A-Za-z0-9_-]{1,10}$/);
		await assertProperty(
			'cohesion/text-path__idempotence-duality-and-path-reconstruction',
			fc.property(
				fc.string({ maxLength: 40 }),
				fc.stringMatching(/^[A-Za-z0-9]{1,4}$/),
				fc.array(arbSafeWord, { minLength: 1, maxLength: 8 }),
				fc.array(arbSafeWord, { minLength: 0, maxLength: 3 }),
				arbSafeWord,
				(rawStr, needle, tokens, folderSegs, basename) => {
					const sep = '::';
					const folder = folderSegs.join('/');
					const note = makeNoteMatch(folder, basename);
					const vars = { rawStr, needle, tokens, sep, note };

					// 1. Trim side composition & squish/slug/case idempotence
					const [
						trimBoth,
						trimLR,
						trimRL,
						squish1,
						squish2,
						squishTrim,
						slug1,
						slug2,
						lower1,
						lower2,
						upper1,
						upper2,
					] = evalJson<string[]>(
						`[
							(rawStr | trim),
							(rawStr | trim: side: "left" | trim: side: "right"),
							(rawStr | trim: side: "right" | trim: side: "left"),
							(rawStr | squish),
							(rawStr | squish | squish),
							(rawStr | squish | trim),
							(rawStr | slug),
							(rawStr | slug | slug),
							(rawStr | lower),
							(rawStr | lower | lower),
							(rawStr | upper),
							(rawStr | upper | upper)
						]`,
						vars,
					);
					expect(trimLR).toBe(trimBoth);
					expect(trimRL).toBe(trimBoth);
					expect(squish2).toBe(squish1);
					expect(squishTrim).toBe(squish1);
					expect(slug2).toBe(slug1);
					expect(lower2).toBe(lower1);
					expect(upper2).toBe(upper1);

					// 2. `remove` === `replace(..., "")` across all `at:` modes
					const [remAll, repAll, remFirst, repFirst, remLast, repLast] = evalJson<
						string[]
					>(
						`[
							(rawStr | remove: needle),
							(rawStr | replace: needle, ""),
							(rawStr | remove: needle, at: "first"),
							(rawStr | replace: needle, "", at: "first"),
							(rawStr | remove: needle, at: "last"),
							(rawStr | replace: needle, "", at: "last")
						]`,
						vars,
					);
					expect(remAll).toBe(repAll);
					expect(remFirst).toBe(repFirst);
					expect(remLast).toBe(repLast);

					// 3. `join: sep | split: sep == tokens` when tokens are non-empty and exclude `sep`
					const roundTripTokens = evalJson<string[]>(
						'tokens | join: sep | split: sep',
						vars,
					);
					expect(roundTripTokens).toEqual(tokens);

					// 4. Vault note path decomposition & reconstruction:
					// `note | path` == `(parent == "" ? "" : parent + "/") + basename + ".md"`
					const [fullPath, parentDir, base] = evalJson<string[]>(
						'[(note | path), (note | parent), (note | basename)]',
						vars,
					);
					const rebuilt =
						parentDir!.length > 0 ? `${parentDir}/${base}.md` : `${base}.md`;
					expect(rebuilt).toBe(fullPath);
				},
			),
		);
	});

	it('window neighbor coherence: @prev/@next pinning across reverse, where, sort, and re-windowing', async () => {
		await assertProperty(
			'cohesion/window__neighbor-pinning-and-rewindow-inversion',
			fc.property(
				fc.array(fc.integer({ min: -30, max: 30 }), { minLength: 0, maxLength: 14 }),
				(nums) => {
					const records = nums.map((v, idx) => ({ idx, v }));
					const vars = { nums, records };

					// 1. Reversing BEFORE `| window` inverts `@prev` and `@next` relative to `| window` on original order
					const forwardNeighbors = evalJson<
						Array<{ cur: number; prev: number | null; next: number | null }>
					>('nums | window | pick: @item as cur, @prev as prev, @next as next', vars);
					const reversedRewindowed = evalJson<
						Array<{ cur: number; prev: number | null; next: number | null }>
					>(
						'nums | reverse | window | pick: @item as cur, @prev as prev, @next as next',
						vars,
					);
					expect(reversedRewindowed.length).toBe(forwardNeighbors.length);
					for (let i = 0; i < nums.length; i++) {
						expect(forwardNeighbors[i]).toEqual({
							cur: nums[i]!,
							prev: i > 0 ? nums[i - 1]! : null,
							next: i + 1 < nums.length ? nums[i + 1]! : null,
						});
						const mirror = reversedRewindowed[nums.length - 1 - i]!;
						expect(mirror.cur).toBe(forwardNeighbors[i]!.cur);
						expect(mirror.prev).toBe(forwardNeighbors[i]!.next);
						expect(mirror.next).toBe(forwardNeighbors[i]!.prev);
					}

					// 2. Filtering (`| where`) or sorting (`| sort`) AFTER `| window` forwards original pinned neighbors
					// for both record items (object WeakMap) and primitive items (array WeakMap)
					const filteredPrims = evalJson<
						Array<{ cur: number; prev: number | null; next: number | null }>
					>(
						'nums | window | where: (@item >= 0) | pick: @item as cur, @prev as prev, @next as next',
						vars,
					);
					const expectedKept = forwardNeighbors.filter((entry) => entry.cur >= 0);
					expect(filteredPrims).toEqual(expectedKept);

					const sortedRecsPinned = evalJson<
						Array<{ idx: number; prevIdx: number | null; nextIdx: number | null }>
					>(
						'records | window | sort: .v asc | pick: .idx as idx, @prev.idx as prevIdx, @next.idx as nextIdx',
						vars,
					);
					for (const row of sortedRecsPinned) {
						expect(row.prevIdx).toBe(row.idx > 0 ? row.idx - 1 : null);
						expect(row.nextIdx).toBe(row.idx + 1 < records.length ? row.idx + 1 : null);
					}
				},
			),
		);
	});
});
