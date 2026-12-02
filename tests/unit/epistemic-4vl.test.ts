import { describe, expect, it } from 'vitest';
import {
	and4VL,
	classifyEmptyComparisonLowering,
	compileClassifierSelector,
	evalClosedWorldCollectionEpistemic,
	evalOpenWorldEpistemic,
	evalRegexMatch,
	evalRuntimeValueEpistemic,
	filterOccurrencesByKey,
	filterOccurrencesBySelector,
	initEngineConfig,
	matchesRejectBoundary,
	matchesWhereBoundary,
	mergeOccurrencesCollisionValue,
	normalizeObsidianMetadata,
	not4VL,
	or4VL,
	reduceElementTruths4VL,
	reduceOpenWorldEntries4VL,
	type Truth4VL,
	type TypedPropertyValue,
} from '../../src/core/search';

describe('Epistemic 4VL Truth Tables & Combinators', () => {
	it('evaluates not4VL swapping TRUE <-> FALSE while preserving VACUOUS and INVALID', () => {
		expect(not4VL('TRUE')).toBe('FALSE');
		expect(not4VL('FALSE')).toBe('TRUE');
		expect(not4VL('VACUOUS')).toBe('VACUOUS');
		expect(not4VL('INVALID')).toBe('INVALID');
	});

	it('evaluates the complete 4x4 Kleene + Error priority truth tables for and4VL and or4VL', () => {
		const states: readonly Truth4VL[] = ['TRUE', 'FALSE', 'VACUOUS', 'INVALID'];
		const expectedAnd: Record<Truth4VL, Record<Truth4VL, Truth4VL>> = {
			TRUE: { TRUE: 'TRUE', FALSE: 'FALSE', VACUOUS: 'VACUOUS', INVALID: 'INVALID' },
			FALSE: { TRUE: 'FALSE', FALSE: 'FALSE', VACUOUS: 'FALSE', INVALID: 'FALSE' },
			VACUOUS: { TRUE: 'VACUOUS', FALSE: 'FALSE', VACUOUS: 'VACUOUS', INVALID: 'INVALID' },
			INVALID: { TRUE: 'INVALID', FALSE: 'FALSE', VACUOUS: 'INVALID', INVALID: 'INVALID' },
		};
		const expectedOr: Record<Truth4VL, Record<Truth4VL, Truth4VL>> = {
			TRUE: { TRUE: 'TRUE', FALSE: 'TRUE', VACUOUS: 'TRUE', INVALID: 'TRUE' },
			FALSE: { TRUE: 'TRUE', FALSE: 'FALSE', VACUOUS: 'VACUOUS', INVALID: 'INVALID' },
			VACUOUS: { TRUE: 'TRUE', FALSE: 'VACUOUS', VACUOUS: 'VACUOUS', INVALID: 'INVALID' },
			INVALID: { TRUE: 'TRUE', FALSE: 'INVALID', VACUOUS: 'INVALID', INVALID: 'INVALID' },
		};

		for (const a of states) {
			for (const b of states) {
				expect(and4VL(a, b)).toBe(expectedAnd[a][b]);
				expect(or4VL(a, b)).toBe(expectedOr[a][b]);
			}
		}

		for (const s of states) {
			expect(matchesWhereBoundary(s) && matchesRejectBoundary(s)).toBe(false);
			expect(matchesWhereBoundary(s) || matchesRejectBoundary(s)).toBe(true);
		}
		expect(matchesWhereBoundary('TRUE')).toBe(true);
		expect(matchesRejectBoundary('FALSE')).toBe(true);
		expect(matchesRejectBoundary('VACUOUS')).toBe(true);
		expect(matchesRejectBoundary('INVALID')).toBe(true);
	});

	it('reduces multi-occurrence Open-World entries with VACUOUS identity and INVALID priority', () => {
		const nullEntry: TypedPropertyValue = { kind: 'null' };
		const validTen: TypedPropertyValue = { kind: 'number', value: 10, raw: '10' };
		const validTwenty: TypedPropertyValue = { kind: 'number', value: 20, raw: '20' };
		const invalidStr: TypedPropertyValue = {
			kind: 'invalid',
			raw: 'Thirty',
			expectedType: 'number',
			reason: 'INVALID_VALUE',
			hint: null,
		};

		const eq20 = (e: { kind: string; value?: unknown }) =>
			e.kind === 'number' && e.value === 20;

		expect(reduceOpenWorldEntries4VL([], eq20)).toBe('VACUOUS');
		expect(reduceOpenWorldEntries4VL([nullEntry, nullEntry], eq20)).toBe('VACUOUS');

		// [VALID(false), NULL] -> FALSE (NULL is identity, so not(...) becomes TRUE!)
		expect(reduceOpenWorldEntries4VL([validTen, nullEntry], eq20)).toBe('FALSE');
		expect(not4VL(reduceOpenWorldEntries4VL([validTen, nullEntry], eq20))).toBe('TRUE');

		// [VALID(true), NULL] -> TRUE (and a != b -> not(TRUE) === FALSE)
		expect(reduceOpenWorldEntries4VL([validTen, validTwenty, nullEntry], eq20)).toBe('TRUE');
		expect(not4VL(reduceOpenWorldEntries4VL([validTen, validTwenty, nullEntry], eq20))).toBe(
			'FALSE',
		);

		// [VALID(true), INVALID] -> TRUE (TRUE dominates or)
		expect(reduceOpenWorldEntries4VL([invalidStr, validTwenty], eq20)).toBe('TRUE');

		// [VALID(false), INVALID] -> INVALID (INVALID dominates FALSE in or)
		expect(reduceOpenWorldEntries4VL([validTen, invalidStr], eq20)).toBe('INVALID');

		// [NULL, INVALID] -> INVALID
		expect(reduceOpenWorldEntries4VL([nullEntry, invalidStr], eq20)).toBe('INVALID');

		expect(reduceElementTruths4VL(['VACUOUS', 'FALSE'])).toBe('FALSE');
		expect(reduceElementTruths4VL(['VACUOUS', 'INVALID', 'FALSE'])).toBe('INVALID');
		expect(reduceElementTruths4VL(['VACUOUS', 'INVALID', 'TRUE'])).toBe('TRUE');
		expect(reduceElementTruths4VL(['VACUOUS'])).toBe('VACUOUS');
	});

	it('separates Closed-World collections from Open-World properties across all epistemic operators', () => {
		// Closed-World empty vs non-empty sets
		expect(evalClosedWorldCollectionEpistemic(0, 'null', false)).toBe('TRUE');
		expect(evalClosedWorldCollectionEpistemic(0, 'missing', false)).toBe('TRUE');
		expect(evalClosedWorldCollectionEpistemic(0, 'present', false)).toBe('FALSE');
		expect(evalClosedWorldCollectionEpistemic(0, 'valid', false)).toBe('FALSE');
		expect(evalClosedWorldCollectionEpistemic(0, 'invalid', false)).toBe('FALSE');
		expect(evalClosedWorldCollectionEpistemic(0, 'null', true)).toBe('FALSE');

		expect(evalClosedWorldCollectionEpistemic(2, 'null', false)).toBe('FALSE');
		expect(evalClosedWorldCollectionEpistemic(2, 'null', true)).toBe('TRUE');
		expect(evalClosedWorldCollectionEpistemic(2, 'present', false)).toBe('TRUE');
		expect(evalClosedWorldCollectionEpistemic(2, 'valid', false)).toBe('TRUE');
		expect(evalClosedWorldCollectionEpistemic(2, 'invalid', false)).toBe('FALSE');

		// Open-World: absent key
		expect(evalOpenWorldEpistemic(false, [], 'missing', false)).toBe('TRUE');
		expect(evalOpenWorldEpistemic(false, [], 'present', false)).toBe('FALSE');
		expect(evalOpenWorldEpistemic(false, [], 'null', false)).toBe('TRUE');
		expect(evalOpenWorldEpistemic(false, [], 'valid', false)).toBe('FALSE');
		expect(evalOpenWorldEpistemic(false, [], 'invalid', false)).toBe('FALSE');

		// Open-World: present key with empty value (`status: ""`) -> `is present and is null`
		expect(evalOpenWorldEpistemic(true, [{ kind: 'null' }], 'present', false)).toBe('TRUE');
		expect(evalOpenWorldEpistemic(true, [{ kind: 'null' }], 'missing', false)).toBe('FALSE');
		expect(evalOpenWorldEpistemic(true, [{ kind: 'null' }], 'null', false)).toBe('TRUE');
		expect(evalOpenWorldEpistemic(true, [{ kind: 'null' }], 'valid', false)).toBe('FALSE');
		expect(evalOpenWorldEpistemic(true, [{ kind: 'null' }], 'invalid', false)).toBe('FALSE');

		// Open-World: numeric property with `"Thirty"` (`INVALID`)
		const thirtyInvalid: readonly TypedPropertyValue[] = [
			{
				kind: 'invalid',
				raw: 'Thirty',
				expectedType: 'number',
				reason: 'INVALID_VALUE',
				hint: null,
			},
		];
		expect(evalOpenWorldEpistemic(true, thirtyInvalid, 'present', false)).toBe('TRUE');
		expect(evalOpenWorldEpistemic(true, thirtyInvalid, 'missing', false)).toBe('FALSE');
		expect(evalOpenWorldEpistemic(true, thirtyInvalid, 'null', false)).toBe('FALSE');
		expect(evalOpenWorldEpistemic(true, thirtyInvalid, 'null', true)).toBe('TRUE'); // is not null!
		expect(evalOpenWorldEpistemic(true, thirtyInvalid, 'invalid', false)).toBe('TRUE');
		expect(evalOpenWorldEpistemic(true, thirtyInvalid, 'valid', false)).toBe('FALSE');
		expect(evalOpenWorldEpistemic(true, thirtyInvalid, 'valid', true)).toBe('TRUE'); // is not valid!

		// Runtime fallback
		expect(evalRuntimeValueEpistemic(undefined, false, 'missing', false)).toBe('TRUE');
		expect(evalRuntimeValueEpistemic('', true, 'present', false)).toBe('TRUE');
		expect(evalRuntimeValueEpistemic('', true, 'null', false)).toBe('TRUE');
		expect(evalRuntimeValueEpistemic([], true, 'null', false)).toBe('TRUE');
		expect(evalRuntimeValueEpistemic('open', true, 'valid', false)).toBe('TRUE');
	});

	it('classifies == null / == "" lowering and evaluates matches /regex/imsu', () => {
		expect(classifyEmptyComparisonLowering('==', { kind: 'null' }, 'number')).toEqual({
			kind: 'epistemic_null',
			negated: false,
		});
		expect(classifyEmptyComparisonLowering('!=', { kind: 'null' }, 'date')).toEqual({
			kind: 'epistemic_null',
			negated: true,
		});
		expect(
			classifyEmptyComparisonLowering('==', { kind: 'string', value: '' }, 'text'),
		).toEqual({ kind: 'epistemic_null', negated: false });
		expect(
			classifyEmptyComparisonLowering('!=', { kind: 'string', value: '' }, 'multitext'),
		).toEqual({ kind: 'epistemic_null', negated: true });
		expect(
			classifyEmptyComparisonLowering('==', { kind: 'string', value: '' }, 'number'),
		).toEqual({ kind: 'type_mismatch', propertyType: 'number' });
		expect(
			classifyEmptyComparisonLowering('==', { kind: 'string', value: 'done' }, 'text'),
		).toEqual({ kind: 'none' });

		expect(evalRegexMatch('Sprint-12', '^sprint-\\d+$', 'i')).toBe(true);
		expect(evalRegexMatch('Sprint-12', '^sprint-\\d+$', '')).toBe(false);
		expect(evalRegexMatch('Sprint-12', '^sprint', 'g')).toBeNull(); // 'g' flag disallowed
	});

	it('filters occurrences by key/selector and merges matched values with Collision Resolution', () => {
		const cfg = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
		expect(cfg.ok).toBe(true);
		if (!cfg.ok) return;

		const doc = normalizeObsidianMetadata(
			{
				path: 'Story/Ch1.md',
				basename: 'Ch1',
				stat: { ctime: 1000, mtime: 2000, size: 100 },
			},
			{
				frontmatter: {
					'Frodo > Act 1 > Inciting Incident': 'Leaves the Shire',
					'Frodo > Act 2 > Midpoint': '',
					'Frodo > Act 3 > Climax': 'Mount Doom',
					'Sam > Act 3 > Climax': 'Carries Frodo',
				},
			},
			cfg.config,
		);

		expect(filterOccurrencesByKey(doc.propertyOccurrences, 'frodo')).toHaveLength(3);

		const selFrodo = compileClassifierSelector(
			'Frodo > (Inciting Incident | Midpoint | Climax)',
		);
		expect(selFrodo.ok).toBe(true);
		if (!selFrodo.ok) return;

		const matched = filterOccurrencesBySelector(doc.propertyOccurrences, selFrodo.selector);
		expect(matched).toHaveLength(3);
		// Midpoint "" is vacuous identity, so merged value contains the two non-empty strings
		expect(mergeOccurrencesCollisionValue(matched)).toEqual(['Leaves the Shire', 'Mount Doom']);

		const selNone = compileClassifierSelector('Aragorn > Climax');
		expect(selNone.ok).toBe(true);
		if (selNone.ok) {
			expect(
				mergeOccurrencesCollisionValue(
					filterOccurrencesBySelector(doc.propertyOccurrences, selNone.selector),
				),
			).toBeNull();
		}
	});
});
