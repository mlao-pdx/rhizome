import * as fc from 'fast-check';
import { Context, Liquid } from 'liquidjs';
import { beforeAll, describe, it, expect } from 'vitest';
import {
	parseArgListFromString,
	resolveStaticTargetSegments,
} from '../../src/core/templates/rhizome-arg-parser';
import { installRhizomeKernelPatches } from '../../src/core/templates/rhizome-kernel-patches';
import { createRhizomeLiquidOperators } from '../../src/core/templates/temporal-drop';
import { assertProperty } from '../support/assertProperty';

const safeIdentArb = fc
	.stringMatching(/^[a-zA-Z][a-zA-Z0-9_]{0,8}$/)
	.filter(
		(s) =>
			![
				'as',
				'asc',
				'desc',
				'true',
				'false',
				'nil',
				'null',
				'empty',
				'blank',
				'and',
				'or',
				'not',
				'contains',
				'constructor',
				'prototype',
			].includes(s.toLowerCase()),
	);

const smallIntArb = fc.integer({ min: -50, max: 50 });

describe('Rhizome Kernel Property Invariants (Slice 1)', () => {
	let liquid: Liquid;

	beforeAll(() => {
		installRhizomeKernelPatches();
		liquid = new Liquid({
			operators: createRhizomeLiquidOperators(),
			groupedExpressions: true,
		});
	});

	it('Arithmetic Precedence & Left-Associativity Oracle: matches JS arithmetic with null propagation on / 0 and % 0', async () => {
		await assertProperty(
			'templates/kernel__arithmetic-precedence-oracle',
			fc.property(
				smallIntArb,
				smallIntArb,
				smallIntArb,
				fc.constantFrom('+', '-', '*', '/', '%'),
				fc.constantFrom('+', '-', '*', '/', '%'),
				(a, b, c, op1, op2) => {
					const evalBin = (
						l: number | null,
						op: string,
						r: number | null,
					): number | null => {
						if (l === null || r === null) return null;
						if ((op === '/' || op === '%') && r === 0) return null;
						const raw =
							op === '+'
								? l + r
								: op === '-'
									? l - r
									: op === '*'
										? l * r
										: op === '/'
											? l / r
											: l % r;
						if (!Number.isFinite(raw)) return null;
						return raw === 0 ? 0 : raw;
					};
					const prec = (op: string): number =>
						op === '*' || op === '/' || op === '%' ? 4 : 3;

					const expected =
						prec(op1) >= prec(op2)
							? evalBin(evalBin(a, op1, b), op2, c)
							: evalBin(a, op1, evalBin(b, op2, c));

					const expr = `{% assign res = a ${op1} b ${op2} c %}{% if res == null %}NULL{% else %}{{ res }}{% endif %}`;
					const ctx = new Context({ a, b, c }, liquid.options, {}, { liquid });
					const rendered = liquid.parseAndRenderSync(expr, ctx) as string;

					if (expected === null) {
						expect(rendered).toBe('NULL');
					} else {
						expect(Number(rendered)).toBeCloseTo(expected, 10);
					}
				},
			),
		);
	});

	it('Array Literal Round-Trip Invariant: [v1, v2, ...] preserves length and element order across mixed literals', async () => {
		await assertProperty(
			'templates/kernel__array-literal-roundtrip',
			fc.property(
				fc.array(
					fc.oneof(
						fc.integer({ min: -1000, max: 1000 }),
						fc.boolean(),
						fc.stringMatching(/^[a-zA-Z0-9 _-]{0,12}$/),
					),
					{ minLength: 0, maxLength: 10 },
				),
				(items) => {
					const serialized = items
						.map((v) => (typeof v === 'string' ? JSON.stringify(v) : String(v)))
						.join(', ');
					const tpl = `{{ [${serialized}] | json }}`;
					const ctx = new Context({}, liquid.options, {}, { liquid });
					const rendered = liquid.parseAndRenderSync(tpl, ctx) as string;
					expect(JSON.parse(rendered)).toEqual(items);
				},
			),
		);
	});

	it('ArgList Parser Invariant: arbitrary positional paths + directions + as targets + named options round-trip cleanly', async () => {
		await assertProperty(
			'templates/kernel__arglist-roundtrip',
			fc.property(
				fc.array(
					fc.record({
						segments: fc.array(safeIdentArb, { minLength: 1, maxLength: 3 }),
						direction: fc.constantFrom(null, 'asc' as const, 'desc' as const),
						alias: fc.option(fc.array(safeIdentArb, { minLength: 1, maxLength: 2 }), {
							nil: null,
						}),
					}),
					{ minLength: 1, maxLength: 4 },
				),
				fc.uniqueArray(
					fc.record({
						key: safeIdentArb,
						val: fc.integer({ min: 0, max: 500 }),
					}),
					{ selector: (x) => x.key, minLength: 0, maxLength: 3 },
				),
				(posSpecs, namedSpecs) => {
					const posText = posSpecs.map((p) => {
						const pathStr = p.segments.join('.');
						const dirStr = p.direction ? ` ${p.direction}` : '';
						const asStr = p.alias ? ` as ${p.alias.join('.')}` : '';
						return `${pathStr}${dirStr}${asStr}`;
					});
					const namedText = namedSpecs.map((n) => `${n.key}: ${String(n.val)}`);
					const raw = [...posText, ...namedText].join(', ');

					const parsed = parseArgListFromString(raw);
					expect(parsed.positional).toHaveLength(posSpecs.length);
					expect(parsed.named).toHaveLength(namedSpecs.length);

					for (let i = 0; i < posSpecs.length; i++) {
						const spec = posSpecs[i]!;
						const got = parsed.positional[i]!;
						expect(got.direction).toBe(spec.direction);
						const expectedSegments = spec.alias ?? [
							spec.segments[spec.segments.length - 1]!,
						];
						expect(resolveStaticTargetSegments(got)).toEqual(expectedSegments);
					}

					for (let j = 0; j < namedSpecs.length; j++) {
						expect(parsed.named[j]!.key).toBe(namedSpecs[j]!.key);
					}
				},
			),
		);
	});
});
