import * as fc from 'fast-check';
import {
	parseTemporalExpr,
	validateRegexLiteral,
	type QueryRhsOperandAST,
	type ResolvedEngineConfig,
} from '../../src/core/search';

export const unquotedIdentifierArb: fc.Arbitrary<string> = fc
	.tuple(
		fc.constantFrom('a', 'b', 'c', 'note', 'work', 'sprint', 'draft', 'project', 'alpha', '_x'),
		fc.stringMatching(/^[a-zA-Z0-9_]{0,8}$/),
	)
	.map(([head, tail]) => `${head}${tail}`)
	.filter(
		(value) =>
			![
				'AND',
				'OR',
				'NOT',
				'and',
				'or',
				'not',
				'is',
				'contains',
				'matches',
				'search',
				'null',
				'nil',
				'true',
				'false',
				'this',
				'query',
			].includes(value),
	);

export const quotedValueArb: fc.Arbitrary<string> = fc.oneof(
	fc.string({ minLength: 1, maxLength: 16 }).filter((s) => !/[\r\n]/.test(s)),
	fc.constantFrom(
		'Action Items',
		'/projects/active',
		'quote "in" text',
		'line1\tindent',
		'back\\slash',
		'done',
		'open',
	),
);

export const regexAtomArb: fc.Arbitrary<string> = fc.oneof(
	fc.constantFrom('note', 'sprint', 'work', '[a-z]', '[0-9]', '\\.', '\\/', '\\-'),
	fc.stringMatching(/^[a-zA-Z0-9]{1,6}$/),
);

export const structuralRegexRhsArb: fc.Arbitrary<Extract<QueryRhsOperandAST, { kind: 'regex' }>> =
	fc
		.tuple(
			fc.boolean(),
			fc.array(regexAtomArb, { minLength: 1, maxLength: 3 }),
			fc.boolean(),
			fc.subarray(['i', 'm', 's', 'u'], { minLength: 0, maxLength: 3 }),
		)
		.map(([caret, atoms, dollar, flagList]) => {
			const pattern = `${caret ? '^' : ''}${atoms.join('')}${dollar ? '$' : ''}`;
			const flags = flagList.join('');
			return {
				kind: 'regex' as const,
				pattern,
				flags,
				raw: `/${pattern}/${flags}`,
			};
		})
		.filter((r) => validateRegexLiteral(r.pattern, r.flags) !== null);

export function printableTemporalLiteralArb(
	resolvedConfig: ResolvedEngineConfig,
	refMs: number,
): fc.Arbitrary<string> {
	return fc
		.constantFrom(
			'2024',
			'2025-06',
			'2026',
			'2026-10',
			'2026-10-22',
			'2027-03-14',
			'2028-12-31',
			'2026-10-22T14:00:00Z',
			'2024-01-01..2028-12-31',
			'2026-01-01..2026-10-22',
			'@now',
			'@today',
			'@yesterday',
			'@thisweek',
			'@thismonth',
			'@thisyear..@today',
			'@today-7d..@today',
		)
		.filter(
			(literal) =>
				parseTemporalExpr(literal, {
					allowYearOnly: true,
					allowRelative: true,
					timeZone: resolvedConfig.timeZone,
					referenceTimeMs: refMs,
				}).ok,
		);
}
