import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { TaskBlockIndex } from '../../src/adapters/task-block-index';
import {
	combineLegacyPlannedDates,
	computeTaskHalfOpenDurationDays,
	extractTaskFromLine,
	maskInlineCodeAndMath,
} from '../../src/core/scanner';
import {
	compileQuery,
	evaluateDoc,
	initEngineConfig,
	type NormalizedDocument,
	type NormalizedTask,
	TASK_PRIORITY_RANK,
	type TaskPriority,
	type TaskStatus,
} from '../../src/core/search';
import {
	HOST_QUERY_KEY,
	projectVaultQueryMatch,
	renderRhizomeTemplate,
} from '../../src/core/templates';
import { oracleEvaluateDoc } from '../helpers/oracle';
import { assertProperty } from '../support/assertProperty';

const STATUS_ARB = fc.constantFrom<TaskStatus>(
	'todo',
	'in_progress',
	'done',
	'cancelled',
	'non_task',
);
const PRIORITY_ARB = fc.constantFrom<TaskPriority>(
	'highest',
	'high',
	'medium',
	'normal',
	'low',
	'lowest',
);
const NOTE_PATH_ARB = fc.constantFrom('A.md', 'B.md', 'C.md', 'Sub/D.md', 'Sub/E.md');
const TASK_ID_ARB = fc.option(fc.constantFrom('id-1', 'id-2', 'id-3', 'id-4', 'dup-x'), {
	nil: null,
});

function buildTask(
	text: string,
	status: TaskStatus,
	priority: TaskPriority,
	id: string | null,
	dependsOn: readonly string[],
	originPath: string,
): NormalizedTask {
	return {
		text,
		status,
		symbol:
			status === 'done'
				? 'x'
				: status === 'cancelled'
					? '-'
					: status === 'in_progress'
						? '/'
						: status === 'non_task'
							? '~'
							: ' ',
		done: status === 'done',
		cancelled: status === 'cancelled',
		priority,
		planned: null,
		started: null,
		due: null,
		ended: null,
		duration: null,
		effort: null,
		recurrence: null,
		created: null,
		modified: null,
		id,
		dependsOn,
		blocked: false,
		tags: [],
		origin: id ? `${originPath}#^${id}` : originPath,
	};
}

const TASK_LIST_ARB = fc
	.array(
		fc.tuple(
			fc.constantFrom('Design', 'Build', 'Review', 'Ship'),
			STATUS_ARB,
			PRIORITY_ARB,
			TASK_ID_ARB,
			fc.subarray(['id-1', 'id-2', 'id-3', 'id-4', 'dup-x', 'missing-z']),
		),
		{ maxLength: 4 },
	)
	.map((rows) =>
		rows.map(([text, status, priority, id, dependsOn]) =>
			buildTask(text, status, priority, id, dependsOn, 'Note.md'),
		),
	);

type IndexMutationOp =
	| { readonly kind: 'upsert'; readonly path: string; readonly tasks: readonly NormalizedTask[] }
	| { readonly kind: 'delete'; readonly path: string }
	| { readonly kind: 'rename'; readonly oldPath: string; readonly newPath: string };

const MUTATION_OP_ARB: fc.Arbitrary<IndexMutationOp> = fc.oneof(
	fc
		.tuple(NOTE_PATH_ARB, TASK_LIST_ARB)
		.map(([path, tasks]) => ({ kind: 'upsert' as const, path, tasks })),
	NOTE_PATH_ARB.map((path) => ({ kind: 'delete' as const, path })),
	fc
		.tuple(NOTE_PATH_ARB, NOTE_PATH_ARB)
		.map(([oldPath, newPath]) => ({ kind: 'rename' as const, oldPath, newPath })),
);

describe('TaskBlockIndex & 20-field NormalizedTask generative properties', () => {
	it('maintains incremental upsert/delete/rename digest and lookup parity with a clean rebuild in any insertion order', async () => {
		await assertProperty(
			'adapters/task-block-index__incremental-vs-clean-rebuild-equivalence',
			fc.property(fc.array(MUTATION_OP_ARB, { maxLength: 25 }), (ops) => {
				const incremental = new TaskBlockIndex();
				const model = new Map<string, readonly NormalizedTask[]>();

				for (const op of ops) {
					if (op.kind === 'upsert') {
						incremental.upsertNote(op.path, op.tasks);
						if (op.tasks.length > 0) model.set(op.path, op.tasks);
						else model.delete(op.path);
					} else if (op.kind === 'delete') {
						incremental.deleteNote(op.path);
						model.delete(op.path);
					} else if (op.oldPath !== op.newPath) {
						incremental.renameNote(op.oldPath, op.newPath);
						const moved = model.get(op.oldPath);
						model.delete(op.oldPath);
						if (moved && moved.length > 0) model.set(op.newPath, moved);
						else model.delete(op.newPath);
					}
				}

				const forwardClean = new TaskBlockIndex();
				const entries = [...model.entries()];
				for (const [path, tasks] of entries) {
					forwardClean.upsertNote(path, tasks);
				}

				const reverseClean = new TaskBlockIndex();
				for (let i = entries.length - 1; i >= 0; i--) {
					const [path, tasks] = entries[i]!;
					reverseClean.upsertNote(path, tasks);
				}

				expect(incremental.digest()).toBe(forwardClean.digest());
				expect(incremental.digest()).toBe(reverseClean.digest());

				for (const probeId of ['id-1', 'id-2', 'id-3', 'id-4', 'dup-x', 'missing-z']) {
					expect(incremental.isConflicted(probeId)).toBe(
						forwardClean.isConflicted(probeId),
					);
					expect(incremental.get(probeId)).toEqual(forwardClean.get(probeId));
					expect([...incremental.getDependents(probeId)].sort()).toEqual(
						[...forwardClean.getDependents(probeId)].sort(),
					);
				}
			}),
		);
	});

	it('evaluates 1-hop .blocked identically across Query evaluator, reference oracle, and Liquid where: .blocked on arbitrary task graphs', async () => {
		const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
		if (!cfgRes.ok) throw new Error('Config failed');
		const cfg = cfgRes.config;
		const ref = Date.parse('2026-10-22T12:00:00Z');
		const prepared = compileQuery('tasks { blocked }', cfg, ref).prepared!;

		await assertProperty(
			'adapters/task-block-index__blocked-1hop-oracle-equivalence',
			fc.asyncProperty(
				fc.array(fc.tuple(NOTE_PATH_ARB, TASK_LIST_ARB), { minLength: 1, maxLength: 5 }),
				async (rawEntries) => {
					const noteMap = new Map<string, readonly NormalizedTask[]>();
					for (const [p, tasks] of rawEntries) noteMap.set(p, tasks);

					const idx = new TaskBlockIndex();
					for (const [p, tasks] of noteMap.entries()) idx.upsertNote(p, tasks);

					for (const [path, tasks] of noteMap.entries()) {
						const doc: NormalizedDocument = {
							normalizationFingerprint: cfg.normalizationFingerprint,
							file: {
								path,
								parent: '',
								name: path,
								basename: path.replace(/\.md$/, ''),
								extension: 'md',
								created: '2026-10-22T12:00',
								modified: '2026-10-22T12:00',
								size: 64,
							},
							aliases: [],
							tags: [],
							cssclasses: [],
							headings: [],
							links: [],
							embeds: [],
							blocks: [],
							tasks,
							propertyOccurrences: [],
							aliasLocationTuples: [],
							tagLocationTuples: [],
							coreDigest: { hi: 0, lo: 0, hex: '0000000000000000' },
							locationsDigest: { hi: 0, lo: 0, hex: '0000000000000000' },
							topologyDigest: { hi: 0, lo: 0, hex: '0000000000000000' },
							diagnostics: [],
						};

						const expectedBlockedCount = tasks.filter((t) => {
							if (
								t.status === 'done' ||
								t.status === 'cancelled' ||
								t.status === 'non_task'
							) {
								return false;
							}
							return t.dependsOn.some((depId) => {
								const target = idx.get(depId);
								return (
									target !== undefined &&
									(target.status === 'todo' || target.status === 'in_progress')
								);
							});
						}).length;

						const queryFast = evaluateDoc(doc, prepared, {
							backlinks: () => [],
							taskBlockIndex: idx,
						});
						const queryOracle = oracleEvaluateDoc(doc, prepared, undefined, idx);
						expect(queryFast).toBe(expectedBlockedCount > 0);
						expect(queryOracle).toBe(expectedBlockedCount > 0);

						const tpl = await renderRhizomeTemplate(
							'{{ this.tasks | where: .blocked | size }}',
							{
								runQueries: async () => ({
									[HOST_QUERY_KEY]: [projectVaultQueryMatch(doc)],
								}),
								runtimeContext: {
									sourcePath: path,
									referenceTimeMs: ref,
									timeZone: 'UTC',
									resolvedConfig: cfg,
									taskBlockIndex: idx,
								},
							},
						);
						expect(tpl.ok).toBe(true);
						expect(Number(tpl.markdown.trim())).toBe(expectedBlockedCount);
					}
				},
			),
			{ numRuns: 50 },
		);
	});

	it('computes positive integer-day half-open durations and monotonic end-date shifts', async () => {
		const dayArb = fc
			.tuple(
				fc.integer({ min: 2024, max: 2028 }),
				fc.integer({ min: 1, max: 12 }),
				fc.integer({ min: 1, max: 28 }),
			)
			.map(
				([y, m, d]) =>
					`${String(y)}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
			);

		await assertProperty(
			'scanner/task-date-duration__half-open-positivity-and-monotonicity',
			fc.property(dayArb, dayArb, (d1, d2) => {
				expect(computeTaskHalfOpenDurationDays(d1, null, d1, null)).toBe(1);
				expect(computeTaskHalfOpenDurationDays(d1, null, null, null)).toBeNull();
				expect(computeTaskHalfOpenDurationDays(null, null, d2, null)).toBeNull();

				const dur = computeTaskHalfOpenDurationDays(d1, null, d2, null);
				if (d1 <= d2) {
					expect(dur).not.toBeNull();
					expect(Number.isSafeInteger(dur)).toBe(true);
					expect(dur!).toBeGreaterThanOrEqual(1);
				} else {
					expect(dur).toBeNull();
				}

				const combined = combineLegacyPlannedDates(d1, d2);
				if (d1 === d2 || d1 > d2) {
					expect(combined).toBe(d1);
				} else {
					expect(combined).toBe(`${d1}..${d2}`);
				}
			}),
		);
	});

	it('maintains strict total TASK_PRIORITY_RANK ordering across Query comparisons and Liquid sort/where', async () => {
		const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
		if (!cfgRes.ok) throw new Error('Config failed');
		const cfg = cfgRes.config;
		const ref = Date.parse('2026-10-22T12:00:00Z');

		await assertProperty(
			'search/task-priority__total-strict-weak-ordering',
			fc.asyncProperty(
				fc.array(PRIORITY_ARB, { minLength: 1, maxLength: 8 }),
				PRIORITY_ARB,
				async (priorities, threshold) => {
					const tasks = priorities.map((p, i) =>
						buildTask(`T-${String(i)}`, 'todo', p, null, [], 'P.md'),
					);
					const doc: NormalizedDocument = {
						normalizationFingerprint: cfg.normalizationFingerprint,
						file: {
							path: 'P.md',
							parent: '',
							name: 'P.md',
							basename: 'P',
							extension: 'md',
							created: '2026-10-22T12:00',
							modified: '2026-10-22T12:00',
							size: 32,
						},
						aliases: [],
						tags: [],
						cssclasses: [],
						headings: [],
						links: [],
						embeds: [],
						blocks: [],
						tasks,
						propertyOccurrences: [],
						aliasLocationTuples: [],
						tagLocationTuples: [],
						coreDigest: { hi: 0, lo: 0, hex: '0000000000000000' },
						locationsDigest: { hi: 0, lo: 0, hex: '0000000000000000' },
						topologyDigest: { hi: 0, lo: 0, hex: '0000000000000000' },
						diagnostics: [],
					};

					const prepared = compileQuery(
						`tasks { priority >= "${threshold}" }`,
						cfg,
						ref,
					).prepared!;
					const expectedAny = priorities.some(
						(p) => TASK_PRIORITY_RANK[p] >= TASK_PRIORITY_RANK[threshold],
					);
					expect(evaluateDoc(doc, prepared)).toBe(expectedAny);
					expect(oracleEvaluateDoc(doc, prepared)).toBe(expectedAny);

					const tpl = await renderRhizomeTemplate(
						`{{ this.tasks | sort: .priority | map: .priority | join: "," }}|{{ this.tasks | where: (.priority >= "${threshold}") | size }}`,
						{
							runQueries: async () => ({
								[HOST_QUERY_KEY]: [projectVaultQueryMatch(doc)],
							}),
							runtimeContext: {
								sourcePath: 'P.md',
								referenceTimeMs: ref,
								timeZone: 'UTC',
								resolvedConfig: cfg,
							},
						},
					);
					expect(tpl.ok).toBe(true);
					const [sortedCsv, geCountStr] = tpl.markdown.split('|');
					const expectedSorted = [...priorities]
						.sort((a, b) => TASK_PRIORITY_RANK[a] - TASK_PRIORITY_RANK[b])
						.join(',');
					const expectedCount = priorities.filter(
						(p) => TASK_PRIORITY_RANK[p] >= TASK_PRIORITY_RANK[threshold],
					).length;
					expect(sortedCsv).toBe(expectedSorted);
					expect(Number(geCountStr)).toBe(expectedCount);
				},
			),
			{ numRuns: 40 },
		);
	});

	it('enforces mutually exclusive done/cancelled booleans and retired completed absence across arbitrary checkbox symbols', async () => {
		const symArb = fc.constantFrom(' ', '/', 'x', 'X', '-', '~', 'Q', '?', 'h', 'H', '!');
		await assertProperty(
			'scanner/task-extractor__boolean-status-partition-and-legacy-planned',
			fc.property(symArb, fc.constantFrom('Write spec', 'Review PR'), (sym, body) => {
				const line = `- [${sym}] ${body}`;
				const extracted = extractTaskFromLine(line, maskInlineCodeAndMath(line), 1, 0);
				expect(extracted).not.toBeNull();
				const t = extracted!;
				expect(t.done && t.cancelled).toBe(false);
				expect(t.done).toBe(t.status === 'done');
				expect(t.cancelled).toBe(t.status === 'cancelled');
				expect('completed' in t).toBe(false);
			}),
		);
	});
});
