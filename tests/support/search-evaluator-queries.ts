import * as fc from 'fast-check';
import { VIRTUAL_FILE_KEYS_LIST } from '../../src/core/search';

export const textArb = fc.oneof(
	fc.constantFrom(
		'alpha',
		'beta',
		'work',
		'work/urgent',
		'draft',
		'Intro',
		'Summary',
		'open',
		'done',
		'true',
		'false',
		'md',
		'',
	),
	fc.string({ maxLength: 16 }).filter((s) => !/[\r\n]/.test(s)),
);

export function quoteQueryString(value: string): string {
	return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n').replaceAll('\r', '\\r').replaceAll('\t', '\\t')}"`;
}

const regexArb = fc
	.tuple(
		fc.boolean(),
		fc.array(fc.constantFrom('alpha', 'work', '[a-z]', '[0-9]', '\\.', '\\/', '-'), {
			minLength: 1,
			maxLength: 3,
		}),
		fc.boolean(),
		fc.subarray(['i', 'm', 's', 'u']),
	)
	.map(
		([start, atoms, end, flags]) =>
			`/${start ? '^' : ''}${atoms.join('')}${end ? '$' : ''}/${flags.join('')}`,
	);

const nonEmptyTextArb = textArb.filter((s) => s.length > 0);

export function logicalQuery(operator: 'AND' | 'OR', left: string, right: string): string {
	return `(${left}) ${operator.toLowerCase()} (${right})`;
}

function nestedQuery(leafArb: fc.Arbitrary<string>, depth: number): fc.Arbitrary<string> {
	if (depth === 0) return leafArb;
	const child = nestedQuery(leafArb, depth - 1);
	return fc.oneof(
		{ weight: 3, arbitrary: leafArb },
		{ weight: 1, arbitrary: child.map((query) => `not (${query})`) },
		{
			weight: 1,
			arbitrary: fc
				.tuple(fc.constantFrom('AND' as const, 'OR' as const), child, child)
				.map(([op, a, b]) => logicalQuery(op, a, b)),
		},
	);
}

export const temporalLiteralArb = fc.constantFrom(
	'2026',
	'2026-10',
	'2026-10-22',
	'2026-11-01',
	'2026-10-22T14:00:00+02:00',
	'2026-10-01..2026-10-22',
	'@now',
	'@today',
	'@yesterday',
	'@tomorrow',
	'@lastweek',
	'@thisweek',
	'@nextweek',
	'@lastmonth',
	'@thismonth',
	'@nextmonth',
	'@lastquarter',
	'@thisquarter',
	'@nextquarter',
	'@lastyear',
	'@thisyear',
	'@nextyear',
	'@thisyear..@today',
);

const temporalExprRhsArb = fc.oneof(
	{ weight: 5, arbitrary: temporalLiteralArb },
	fc.constant('(@today - 7d)..@today'),
);

const scalarComparisonOperatorArb = fc.constantFrom('==', '!=', '<', '>', '<=', '>=', '?==', '?<=');

const temporalComparisonOperatorArb = fc.constantFrom(
	'==',
	'!=',
	'<',
	'>',
	'<=',
	'>=',
	'in',
	'overlaps',
	'?==',
	'?<=',
	'?in',
);

function formatSubject(key: string): string {
	if (key.startsWith('file.') || key === 'tags' || key === 'aliases' || key === 'cssclasses') {
		return key;
	}
	return key.startsWith('"') ? `.${key}` : `.${key}`;
}

const numberComparisonArb = fc.oneof(
	fc
		.tuple(
			fc.constantFrom('score', 'priority', '"SCORE"', 'file.size', 'file.nnOrder'),
			scalarComparisonOperatorArb,
			fc.integer({ min: -300, max: 300 }),
		)
		.map(([key, op, tenths]) => `${formatSubject(key)} ${op} ${tenths / 10}`),
	fc
		.tuple(
			fc.constantFrom('score', 'priority', '"SCORE"', 'file.size', 'file.nnOrder'),
			fc.constantFrom('in', '?in', '=='),
			fc.integer({ min: -30, max: 30 }),
			fc.integer({ min: 0, max: 30 }),
		)
		.map(([key, op, low, span]) => `${formatSubject(key)} ${op} ${low}..${low + span}`),
	fc
		.tuple(
			fc.constantFrom('score', 'priority'),
			fc.constantFrom('in', '?in', 'overlaps'),
			fc.array(fc.integer({ min: -20, max: 20 }), { minLength: 1, maxLength: 3 }),
		)
		.map(([key, op, nums]) => `${formatSubject(key)} ${op} [${nums.join(', ')}]`),
);

const checkboxComparisonArb = fc
	.tuple(fc.constantFrom('==', '!=', '?==', '?!='), fc.boolean())
	.map(([op, value]) => `.done ${op} ${value}`);

const temporalComparisonArb = fc
	.tuple(
		fc.constantFrom('due', 'meeting', 'sprint', 'file.modified', 'file.created'),
		temporalComparisonOperatorArb,
		temporalExprRhsArb,
	)
	.map(([key, op, value]) => `${formatSubject(key)} ${op} ${value}`);

const textComparisonArb = fc
	.tuple(
		fc.constantFrom(
			'status',
			'labels',
			'topics',
			'unknown',
			...VIRTUAL_FILE_KEYS_LIST.filter(
				(key) =>
					!['file.modified', 'file.created', 'file.size', 'file.nnOrder'].includes(key),
			),
		),
		fc.constantFrom('==', '!=', 'contains'),
		nonEmptyTextArb,
	)
	.map(([key, op, value]) => `${formatSubject(key)} ${op} ${quoteQueryString(value)}`);

const regexMatchArb = fc
	.tuple(fc.constantFrom('status', 'labels', 'file.basename', 'tags', 'aliases'), regexArb)
	.map(([key, rx]) => `${formatSubject(key)} matches ${rx}`);

const epistemicArb = fc
	.tuple(
		fc.constantFrom(
			'.score',
			'.priority',
			'.due',
			'.status',
			'.done',
			'file.nnOrder',
			'tags',
			'aliases',
			'headings',
			'tasks',
			'links',
		),
		fc.boolean(),
		fc.constantFrom('null', 'present', 'missing', 'valid', 'invalid'),
	)
	.map(([subj, neg, kw]) => `${subj} is ${neg ? 'not ' : ''}${kw}`);

const closedWorldAtomArb = fc.oneof(
	fc.constant('#work/urgent'),
	fc
		.tuple(
			fc.constantFrom('tags', 'aliases', 'cssclasses'),
			fc.constantFrom('==', '!=', 'contains'),
			nonEmptyTextArb,
		)
		.map(([col, op, val]) => `${col} ${op} ${quoteQueryString(val)}`),
	fc
		.tuple(
			fc.constantFrom('file.modified', 'file.created'),
			fc.constantFrom('==', '!=', '<', '>', '<=', '>=', 'in', 'overlaps'),
			temporalLiteralArb,
		)
		.map(([f, op, v]) => `${f} ${op} ${v}`),
	fc
		.tuple(
			fc.constantFrom('file.basename', 'file.path', 'file.extension'),
			fc.constantFrom('==', '!=', 'contains'),
			nonEmptyTextArb,
		)
		.map(([f, op, v]) => `${f} ${op} ${quoteQueryString(v)}`),
	epistemicArb,
);

const atomArb = fc.oneof(
	closedWorldAtomArb,
	numberComparisonArb,
	checkboxComparisonArb,
	temporalComparisonArb,
	textComparisonArb,
	regexMatchArb,
	fc.constantFrom(
		'.status == this.properties.status',
		'tags == this.tags',
		'file.basename == this.file.basename',
		'tasks { done and ended >= due }',
		'tasks { cancelled }',
		'tasks { not done and not cancelled }',
		'tasks { priority >= "high" }',
		'tasks.priority < "normal"',
		'tasks.duration >= 3d',
		'tasks { planned overlaps @thismonth }',
	),
);

export const closedWorldExecutableQueryArb = nestedQuery(closedWorldAtomArb, 3);
export const executableQueryArb = nestedQuery(atomArb, 3);
export const rootQueryArb = fc.oneof(fc.constant(''), executableQueryArb);
