import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	compareDateIntervals,
	compileQuery,
	evaluateVault,
	initEngineConfig,
	normalizeObsidianMetadata,
	parseTemporalExpr,
	type DurationUnit,
	type NormalizedDocument,
	type QueryComparisonOperator,
} from '../../src/core/search';
import { renderRhizomeTemplate } from '../../src/core/templates';
import { oracleEvaluateVault } from '../helpers/oracle';
import { assertProperty } from '../support/assertProperty';

const REF_MS = Date.UTC(2026, 9, 22, 15, 30, 0); // 2026-10-22T15:30:00Z

const cfgRes = initEngineConfig({
	timeZone: 'UTC',
	propertyTypes: {
		done: 'number',
		total: 'number',
		due: 'date',
		start: 'date',
	},
});
if (!cfgRes.ok) throw new Error('Expected valid test config');
const RESOLVED_CFG = cfgRes.config;

interface NoteSpec {
	readonly basename: string;
	readonly fm: Record<string, unknown>;
}

const propNumArb = fc.oneof(
	fc.integer({ min: -20, max: 20 }),
	fc.constant(0),
	fc.constant(null),
	fc.constant('TBD'),
	fc.array(fc.integer({ min: -10, max: 20 }), { minLength: 2, maxLength: 3 }),
);

const propDateArb = fc.oneof(
	fc.constantFrom(
		'2026-01-15',
		'2026-10-01',
		'2026-10-22',
		'2026-10-29',
		'2026-11-15',
		'2026-12-31',
	),
	fc.constant(null),
	fc.constant('not-a-date'),
);

const propWindowArb = fc.constantFrom('2026', '2026-Q4', '2026-10', '2026-W43', '2026-10-22', null);

const noteSpecArb = (idx: number): fc.Arbitrary<NoteSpec> =>
	fc
		.record({
			done: propNumArb,
			total: propNumArb,
			due: propDateArb,
			start: propDateArb,
			window: propWindowArb,
		})
		.map((fm) => ({ basename: `N${String(idx)}`, fm }));

const vaultSpecsArb: fc.Arbitrary<readonly NoteSpec[]> = fc.tuple(
	noteSpecArb(0),
	noteSpecArb(1),
	noteSpecArb(2),
	noteSpecArb(3),
	noteSpecArb(4),
);

function materializeVault(specs: readonly NoteSpec[]): NormalizedDocument[] {
	return specs.map((s) =>
		normalizeObsidianMetadata(
			{
				path: `${s.basename}.md`,
				name: `${s.basename}.md`,
				basename: s.basename,
				extension: 'md',
				parent: { path: '/' },
				stat: { ctime: REF_MS, mtime: REF_MS, size: 128 },
			},
			{ frontmatter: s.fm },
			RESOLVED_CFG,
		),
	);
}

const cmpOpArb = fc.constantFrom<QueryComparisonOperator>('==', '!=', '<', '<=', '>', '>=');
const arithOpArb = fc.constantFrom<'*' | '/' | '%' | '+' | '-'>('*', '/', '%', '+', '-');
const durUnitArb = fc.constantFrom<DurationUnit>('y', 'q', 'mo', 'w', 'd', 'h', 'min', 's', 'ms');

const sharedPredicateStringArb: fc.Arbitrary<string> = fc.oneof(
	// Numeric arithmetic between two candidate properties or literal
	fc
		.tuple(arithOpArb, cmpOpArb, fc.integer({ min: -15, max: 15 }), fc.boolean())
		.map(([aop, cop, rhsVal, flip]) => {
			const expr = `(.done ${aop} .total)`;
			return flip ? `${String(rhsVal)} ${cop} ${expr}` : `${expr} ${cop} ${String(rhsVal)}`;
		}),
	// Ratio scaling: (.done / .total) * 100 >= K
	fc
		.tuple(cmpOpArb, fc.integer({ min: -50, max: 150 }))
		.map(([cop, k]) => `(.done / .total) * 100 ${cop} ${String(k)}`),
	// Candidate date shifted by 9-unit duration vs candidate date or ISO anchor
	fc
		.tuple(
			fc.constantFrom<'+' | '-'>('+', '-'),
			fc.integer({ min: 1, max: 10 }),
			durUnitArb,
			cmpOpArb,
			fc.constantFrom('.start', '@today', '2026-Q4', '2026-W43', '2026-10-22'),
			fc.boolean(),
		)
		.map(([sop, amt, u, cop, peer, shiftLeft]) =>
			shiftLeft
				? `.due ${sop} ${String(amt)}${u} ${cop} ${peer}`
				: `.due ${cop} ${peer} ${sop} ${String(amt)}${u}`,
		),
	// Directional temporal containment on LHS and RHS (`@today == .window` vs `.window == @today`)
	fc
		.tuple(fc.constantFrom('@today', '2026-Q4', '2026-W43', '2026-10'), cmpOpArb, fc.boolean())
		.map(([anchor, cop, anchorLeft]) =>
			anchorLeft ? `${anchor} ${cop} .window` : `.window ${cop} ${anchor}`,
		),
	// Date - Date compared against 9-unit duration (`(.due - .start) >= 3w`, `1mo <= (.due - .start)`)
	fc
		.tuple(fc.integer({ min: -6, max: 12 }), durUnitArb, cmpOpArb, fc.boolean())
		.map(([amt, u, cop, durLeft]) =>
			durLeft
				? `${String(amt)}${u} ${cop} (.due - .start)`
				: `(.due - .start) ${cop} ${String(amt)}${u}`,
		),
	// Dimensional unit cancellation (`(.due - .start) / 1w >= K`, `((.due - .start) * 2) / 1d <= K`)
	fc
		.tuple(
			fc.constantFrom<DurationUnit>('y', 'q', 'mo', 'w', 'd', 'h'),
			cmpOpArb,
			fc.integer({ min: -10, max: 30 }),
		)
		.map(([u, cop, k]) => `((.due - .start) / 1${u}) ${cop} ${String(k)}`),
);

describe('Cross-Engine Query / Oracle / Template 4VL Expression Parity Properties', () => {
	it('evaluates shared arithmetic, 9-unit duration shifts, and directional comparisons identically across Query, Oracle, and Liquid where/reject', async () => {
		await assertProperty(
			'search-templates/parity__query-oracle-liquid-where-and-not-equivalence',
			fc.asyncProperty(vaultSpecsArb, sharedPredicateStringArb, async (specs, pred) => {
				const docs = materializeVault(specs);

				const posCompiled = compileQuery(pred, RESOLVED_CFG, REF_MS);
				expect(posCompiled.executable, pred).toBe(true);
				const negCompiled = compileQuery(`not (${pred})`, RESOLVED_CFG, REF_MS);
				expect(negCompiled.executable, `not (${pred})`).toBe(true);

				const fastPos = evaluateVault(docs, posCompiled.prepared!).matches.map(
					(d) => d.file.basename,
				);
				const oraclePos = oracleEvaluateVault(docs, posCompiled.prepared!).matches.map(
					(d) => d.file.basename,
				);
				expect(fastPos).toEqual(oraclePos);

				const fastNeg = evaluateVault(docs, negCompiled.prepared!).matches.map(
					(d) => d.file.basename,
				);
				const oracleNeg = oracleEvaluateVault(docs, negCompiled.prepared!).matches.map(
					(d) => d.file.basename,
				);
				expect(fastNeg).toEqual(oracleNeg);

				const tpl = [
					'{%- query all -%}{%- endquery -%}',
					`W={{ query.all | where: (${pred}) | map: file.basename | join: "," }}`,
					`WN={{ query.all | where: (not (${pred})) | map: file.basename | join: "," }}`,
					`R={{ query.all | reject: (${pred}) | map: file.basename | join: "," }}`,
				].join('\n');

				const rendered = await renderRhizomeTemplate(tpl, {
					runQueries: async () => ({ all: docs }),
					runtimeContext: {
						referenceTimeMs: REF_MS,
						timeZone: 'UTC',
						resolvedConfig: RESOLVED_CFG,
					},
				});
				expect(rendered.ok, `${pred}: ${JSON.stringify(rendered.diagnostics)}`).toBe(true);

				const lines = rendered.markdown.split('\n');
				const whereNames = lines[0]!.slice(2) ? lines[0]!.slice(2).split(',') : [];
				const whereNotNames = lines[1]!.slice(3) ? lines[1]!.slice(3).split(',') : [];
				const rejectNames = lines[2]!.slice(2) ? lines[2]!.slice(2).split(',') : [];

				expect(whereNames, `where parity on: ${pred}`).toEqual(fastPos);
				expect(whereNotNames, `where-not parity on: ${pred}`).toEqual(fastNeg);

				// `where` and `reject` form an exact disjoint partition of `docs`
				expect([...whereNames, ...rejectNames].sort()).toEqual(
					docs.map((d) => d.file.basename).sort(),
				);
			}),
		);
	});

	it('enforces / 0 and % 0 vacuity under negation and directional temporal containment antisymmetry', async () => {
		const temporalLitArb = fc.constantFrom(
			'2026',
			'2026-Q1',
			'2026-Q4',
			'2026-10',
			'2026-W01',
			'2026-W43',
			'2026-10-22',
			'2026-10-22T15:30',
		);

		await assertProperty(
			'search-templates/algebra__zero-division-vacuity-and-directional-antisymmetry',
			fc.property(
				vaultSpecsArb,
				fc.constantFrom<'/' | '%'>('/', '%'),
				cmpOpArb,
				fc.integer({ min: -10, max: 10 }),
				temporalLitArb,
				temporalLitArb,
				(specs, divOp, cop, k, litA, litB) => {
					const docs = materializeVault(specs);
					const qPos = compileQuery(
						`.done ${divOp} 0 ${cop} ${String(k)}`,
						RESOLVED_CFG,
						REF_MS,
					);
					const qNeg = compileQuery(
						`not (.done ${divOp} 0 ${cop} ${String(k)})`,
						RESOLVED_CFG,
						REF_MS,
					);
					expect(qPos.executable).toBe(true);
					expect(qNeg.executable).toBe(true);
					// For notes without mistyped `.done`, `.done / 0` is VACUOUS so neither P nor not P is TRUE!
					const validOrNullDocs = docs.filter(
						(d) => typeof specs[Number(d.file.basename.slice(1))]!.fm.done !== 'string',
					);
					expect(evaluateVault(validOrNullDocs, qPos.prepared!).matches).toEqual([]);
					expect(evaluateVault(validOrNullDocs, qNeg.prepared!).matches).toEqual([]);

					// Directional temporal containment reflexivity & antisymmetry
					const pA = parseTemporalExpr(litA, {
						allowYearOnly: true,
						allowRelative: false,
						timeZone: 'UTC',
					});
					const pB = parseTemporalExpr(litB, {
						allowYearOnly: true,
						allowRelative: false,
						timeZone: 'UTC',
					});
					if (pA.ok && pB.ok) {
						expect(compareDateIntervals(pA.interval, '==', pA.interval)).toBe(true);
						const aInB = compareDateIntervals(pA.interval, '==', pB.interval);
						const bInA = compareDateIntervals(pB.interval, '==', pA.interval);
						expect(aInB && bInA).toBe(
							pA.interval.start === pB.interval.start &&
								pA.interval.end === pB.interval.end,
						);
					}
				},
			),
		);
	});

	it('preserves anchored shift equivalence ((.due - .start) <op> D <=> .due <op> (.start + D)) and unit cancellation across DST and leap years', async () => {
		const nyCfgRes = initEngineConfig({
			timeZone: 'America/New_York',
			propertyTypes: { due: 'date', start: 'date' },
		});
		if (!nyCfgRes.ok) throw new Error('Expected valid NY config');
		const nyCfg = nyCfgRes.config;

		const dayPool = [
			'2000-02-29',
			'2024-02-29',
			'2025-02-28',
			'2025-03-01',
			'2026-01-31',
			'2026-02-28',
			'2026-03-08',
			'2026-03-09',
			'2026-11-01',
			'2026-11-02',
		];

		await assertProperty(
			'search-templates/algebra__anchored-date-sub-shift-equivalence-and-unit-cancellation',
			fc.property(
				fc.constantFrom(...dayPool),
				fc.constantFrom(...dayPool),
				fc.integer({ min: -5, max: 5 }),
				fc.constantFrom<DurationUnit>('y', 'q', 'mo', 'w', 'd'),
				cmpOpArb,
				(startIso, dueIso, amt, unit, cop) => {
					const doc = normalizeObsidianMetadata(
						{
							path: 'T.md',
							name: 'T.md',
							basename: 'T',
							extension: 'md',
							parent: { path: '/' },
							stat: { ctime: REF_MS, mtime: REF_MS, size: 64 },
						},
						{ frontmatter: { start: startIso, due: dueIso } },
						nyCfg,
					);

					const subQ = compileQuery(
						`(.due - .start) ${cop} ${String(amt)}${unit}`,
						nyCfg,
						REF_MS,
					);
					const shiftQ = compileQuery(
						`.due ${cop} (.start + ${String(amt)}${unit})`,
						nyCfg,
						REF_MS,
					);
					expect(subQ.executable).toBe(true);
					expect(shiftQ.executable).toBe(true);

					const subHit = evaluateVault([doc], subQ.prepared!).matches.length === 1;
					const shiftHit = evaluateVault([doc], shiftQ.prepared!).matches.length === 1;
					expect(subHit).toBe(shiftHit);

					// Antisymmetry + reconstruction: (.start + (.due - .start)) == .due and / 0d vacuity
					const reconQ = compileQuery(
						'(.start + (.due - .start)) == .due',
						nyCfg,
						REF_MS,
					);
					expect(evaluateVault([doc], reconQ.prepared!).matches.length).toBe(1);

					const cancelQ = compileQuery(
						`(${String(amt)}${unit} / 1${unit}) == ${String(amt)}`,
						nyCfg,
						REF_MS,
					);
					expect(evaluateVault([doc], cancelQ.prepared!).matches.length).toBe(1);
				},
			),
		);
	});
});
