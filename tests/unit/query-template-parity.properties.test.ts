import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	compileQuery,
	evaluateVault,
	initEngineConfig,
	normalizeObsidianMetadata,
	type NormalizedDocument,
} from '../../src/core/search';
import { projectVaultQueryMatch, renderRhizomeTemplate } from '../../src/core/templates';
import { oracleEvaluateVault } from '../helpers/oracle';
import { assertProperty } from '../support/assertProperty';

const REF_MS = Date.parse('2026-10-22T15:30:00.000Z');

describe('Task 8.2: Query <-> Template where / reject Differential Parity', () => {
	const cfgRes = initEngineConfig({
		timeZone: 'UTC',
		propertyTypes: {
			score: 'number',
			done: 'checkbox',
			due: 'date',
			status: 'text',
			labels: 'multitext',
		},
	});
	if (!cfgRes.ok) throw new Error('Config failed');
	const config = cfgRes.config;

	const noteSpecArb = fc.record({
		score: fc.constantFrom<unknown>(
			undefined,
			null,
			'',
			0,
			10,
			30,
			'Thirty',
			[10, 30],
			[null, 20],
			['bad', 10],
		),
		status: fc.constantFrom<unknown>(undefined, null, '', 'open', 'done', 'in_progress'),
		done: fc.constantFrom<unknown>(undefined, null, true, false, 'not-bool'),
		due: fc.constantFrom<unknown>(undefined, null, '2026-10-22', '2026-10-25', 'bad-date'),
		labels: fc.constantFrom<unknown>(undefined, [], ['alpha'], ['alpha', 'beta'], ['gamma']),
		classified: fc.constantFrom<unknown>(undefined, 'Leaves Shire', 'Mount Doom', ''),
		tags: fc.subarray(['work', 'work/urgent', 'archive'], { maxLength: 2 }),
	});

	const sharedPredicateArb: fc.Arbitrary<string> = fc.letrec((tie) => ({
		atom: fc.constantFrom(
			'.score == 10',
			'.score != 10',
			'.score >= 20',
			'.score < 15',
			'.score == null',
			'.score != null',
			'.score is null',
			'.score is not null',
			'.score is present',
			'.score is missing',
			'.score is valid',
			'.score is not valid',
			'.score is invalid',
			'.score is not invalid',
			'.status == "open"',
			'.status != "open"',
			'.status == ""',
			'.status != ""',
			'.status contains "pro"',
			'.status matches /^OPEN$/i',
			'.done == true',
			'.done != true',
			'.done',
			'.due == 2026-10-22',
			'.due != 2026-10-22',
			'.due <= @today',
			'.labels == "alpha"',
			'.labels != "alpha"',
			'.labels contains "bet"',
			'.(Frodo > (Act 1 | Act 3)) contains "Shire"',
			'.(Frodo > (Act 1 | Act 3)) is present',
			'tags == "work"',
			'tags != "work"',
			'tags is null',
			'file.extension == "md"',
		),
		expr: fc.oneof(
			{ depthSize: 'small' },
			tie('atom') as fc.Arbitrary<string>,
			(tie('atom') as fc.Arbitrary<string>).map((a) => `not (${a})`),
			fc
				.tuple(
					fc.constantFrom('and', 'or'),
					tie('atom') as fc.Arbitrary<string>,
					tie('atom') as fc.Arbitrary<string>,
				)
				.map(([op, l, r]) => `(${l}) ${op} (${r})`),
		),
	})).expr;

	it('produces identical match sets across {% query %}, oracle, and Liquid | where: / | reject: on corpus notes', async () => {
		await assertProperty(
			'parity/query-vs-template-where-reject-4vl',
			fc.asyncProperty(
				fc.array(noteSpecArb, { minLength: 1, maxLength: 6 }),
				sharedPredicateArb,
				async (specs, pred) => {
					const docs: NormalizedDocument[] = specs.map((s, idx) => {
						const fm: Record<string, unknown> = { tags: s.tags };
						if (s.score !== undefined) fm.score = s.score;
						if (s.status !== undefined) fm.status = s.status;
						if (s.done !== undefined) fm.done = s.done;
						if (s.due !== undefined) fm.due = s.due;
						if (s.labels !== undefined) fm.labels = s.labels;
						if (s.classified !== undefined) {
							fm['Frodo > Act 1'] = s.classified;
						}
						return normalizeObsidianMetadata(
							{
								path: `Notes/N${idx}.md`,
								name: `N${idx}.md`,
								basename: `N${idx}`,
								extension: 'md',
								parent: { path: 'Notes' },
								stat: { ctime: REF_MS, mtime: REF_MS, size: 100 + idx },
							},
							{ frontmatter: fm },
							config,
						);
					});

					const compiled = compileQuery(pred, config, REF_MS);
					expect(compiled.executable).toBe(true);
					const queryPaths = evaluateVault(docs, compiled.prepared!).matches.map(
						(d) => d.file.path,
					);
					const oraclePaths = oracleEvaluateVault(docs, compiled.prepared!).matches.map(
						(d) => d.file.path,
					);
					expect(queryPaths).toEqual(oraclePaths);

					const matches = docs.map((d) => projectVaultQueryMatch(d));
					const allPaths = docs.map((d) => d.file.path);

					// Single-identifier/selector bare forms need no outer parens, compound predicates wrap in `(...)`
					const whereArg = pred === '.done' ? pred : `(${pred})`;
					const tpl = [
						'{%- query all -%}{%- endquery -%}',
						`W={% for n in (query.all | where: ${whereArg}) %}{{ n.file.path }},{% endfor %}`,
						`R={% for n in (query.all | reject: ${whereArg}) %}{{ n.file.path }},{% endfor %}`,
					].join('\n');

					const rendered = await renderRhizomeTemplate(tpl, {
						runQueries: async () => ({ all: matches }),
						runtimeContext: { referenceTimeMs: REF_MS, timeZone: 'UTC' },
					});
					expect(rendered.ok).toBe(true);

					const [wLine, rLine] = rendered.markdown.split('\n');
					const wherePaths = wLine!.slice(2).split(',').filter(Boolean);
					const rejectPaths = rLine!.slice(2).split(',').filter(Boolean);

					// 1. Exact parity between `{% query %}` and `| where:`!
					expect(wherePaths).toEqual(queryPaths);

					// 2. Exact partition completeness between `| where:` and `| reject:`!
					const whereSet = new Set(wherePaths);
					expect(rejectPaths).toEqual(allPaths.filter((p) => !whereSet.has(p)));
				},
			),
		);
	});
});
