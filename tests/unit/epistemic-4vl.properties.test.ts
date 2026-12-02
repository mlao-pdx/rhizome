import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	and4VL,
	matchesRejectBoundary,
	matchesWhereBoundary,
	not4VL,
	or4VL,
	reduceElementTruths4VL,
	type Truth4VL,
} from '../../src/core/search';
import { assertProperty } from '../support/assertProperty';

const truthArb: fc.Arbitrary<Truth4VL> = fc.constantFrom('TRUE', 'FALSE', 'VACUOUS', 'INVALID');

describe('Epistemic 4VL Algebraic Properties', () => {
	it('satisfies involution, commutativity, associativity, De Morgan duality, and where/reject partition', async () => {
		await assertProperty(
			'search/epistemic-4vl__lattice-and-demorgan-laws',
			fc.property(truthArb, truthArb, truthArb, (a, b, c) => {
				// Involution
				expect(not4VL(not4VL(a))).toBe(a);

				// Idempotence
				expect(and4VL(a, a)).toBe(a);
				expect(or4VL(a, a)).toBe(a);

				// Commutativity
				expect(and4VL(a, b)).toBe(and4VL(b, a));
				expect(or4VL(a, b)).toBe(or4VL(b, a));

				// Associativity
				expect(and4VL(and4VL(a, b), c)).toBe(and4VL(a, and4VL(b, c)));
				expect(or4VL(or4VL(a, b), c)).toBe(or4VL(a, or4VL(b, c)));

				// Exact De Morgan duality across all 4 states
				expect(not4VL(and4VL(a, b))).toBe(or4VL(not4VL(a), not4VL(b)));
				expect(not4VL(or4VL(a, b))).toBe(and4VL(not4VL(a), not4VL(b)));

				// Exact partition completeness between where and reject
				expect(matchesWhereBoundary(a)).toBe(!matchesRejectBoundary(a));
			}),
		);
	});

	it('treats VACUOUS as identity element in multi-value reduction iff non-vacuous element exists', async () => {
		await assertProperty(
			'search/epistemic-4vl__vacuous-identity-reduction',
			fc.property(fc.array(truthArb, { maxLength: 10 }), (items) => {
				const withExtraVacuous = ['VACUOUS' as const, ...items, 'VACUOUS' as const];
				expect(reduceElementTruths4VL(withExtraVacuous)).toBe(
					reduceElementTruths4VL(items),
				);
			}),
		);
	});
});
