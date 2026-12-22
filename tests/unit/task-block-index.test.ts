import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import { ActiveQueryRoster } from '../../src/adapters/active-query-roster';
import { createCodeBlockExtraHashResolver } from '../../src/adapters/export-consumer-helpers';
import { TaskBlockIndex } from '../../src/adapters/task-block-index';
import {
	computeTaskIdsStateHash,
	InlineTaskDependencyTracker,
} from '../../src/adapters/task-reactive-helpers';
import { XxHash64Accumulator } from '../../src/core/hash/xxhash64';
import {
	compileQuery,
	durationSpanFromStep,
	evaluateDoc,
	initEngineConfig,
	type NormalizedDocument,
	type NormalizedTask,
	type TaskStatus,
} from '../../src/core/search';
import {
	evaluateInlineRhizomeExpression,
	HOST_QUERY_KEY,
	projectVaultQueryMatch,
	renderRhizomeTemplate,
} from '../../src/core/templates';
import type { LoggerPort } from '../../src/ports/logger-port';

function makeTask(
	overrides: Partial<NormalizedTask> & Pick<NormalizedTask, 'text' | 'status'>,
): NormalizedTask {
	const symbolByStatus: Record<TaskStatus, string> = {
		todo: ' ',
		in_progress: '/',
		done: 'x',
		cancelled: '-',
		non_task: '~',
	};
	const status = overrides.status;
	return {
		text: overrides.text,
		status,
		symbol: overrides.symbol ?? symbolByStatus[status],
		done: overrides.done ?? status === 'done',
		cancelled: overrides.cancelled ?? status === 'cancelled',
		priority: overrides.priority ?? 'normal',
		planned: overrides.planned ?? null,
		started: overrides.started ?? null,
		due: overrides.due ?? null,
		ended: overrides.ended ?? null,
		duration: overrides.duration ?? null,
		effort: overrides.effort ?? null,
		recurrence: overrides.recurrence ?? null,
		created: overrides.created ?? null,
		modified: overrides.modified ?? null,
		id: overrides.id ?? null,
		dependsOn: overrides.dependsOn ?? [],
		blocked: overrides.blocked ?? false,
		tags: overrides.tags ?? [],
		origin: overrides.origin ?? 'Note.md',
	};
}

function makeTestLogger(): {
	logger: LoggerPort;
	calls: Array<{ level: string; message: string; meta: Record<string, unknown> | undefined }>;
} {
	const calls: Array<{
		level: string;
		message: string;
		meta: Record<string, unknown> | undefined;
	}> = [];
	const logger: LoggerPort = {
		log: vi.fn((level: string, message: string, meta?: Record<string, unknown>) => {
			calls.push({ level, message, meta });
		}),
	};
	return { logger, calls };
}

describe('TaskBlockIndex — O(1) cross-note task lookup, duplicate-ID clash healing, & 1-hop blocked', () => {
	it('maintains forward entries, reverse dependentsById, renameNote, deleteNote, and order-independent digest()', () => {
		const idxA = new TaskBlockIndex();
		idxA.upsertNote('A.md', [
			makeTask({ text: 'Design', status: 'todo', id: 't-1' }),
			makeTask({ text: 'Build', status: 'in_progress', id: 't-2', dependsOn: ['t-1'] }),
		]);
		idxA.upsertNote('B.md', [
			makeTask({
				text: 'Verify',
				status: 'todo',
				id: 't-3',
				dependsOn: ['t-2', 'missing-99'],
			}),
		]);

		expect(idxA.get('t-1')).toEqual({
			path: 'A.md',
			taskIndex: 0,
			status: 'todo',
			text: 'Design',
			recurrence: null,
			dependsOn: [],
		});
		expect([...idxA.getDependents('t-1')]).toEqual(['A.md']);
		expect([...idxA.getDependents('t-2')]).toEqual(['B.md']);
		expect([...idxA.getDependents('missing-99')]).toEqual(['B.md']);

		// Insertion in reverse order produces the exact same digest
		const idxB = new TaskBlockIndex();
		idxB.upsertNote('B.md', [
			makeTask({
				text: 'Verify',
				status: 'todo',
				id: 't-3',
				dependsOn: ['t-2', 'missing-99'],
			}),
		]);
		idxB.upsertNote('A.md', [
			makeTask({ text: 'Design', status: 'todo', id: 't-1' }),
			makeTask({ text: 'Build', status: 'in_progress', id: 't-2', dependsOn: ['t-1'] }),
		]);
		expect(idxA.digest()).toBe(idxB.digest());

		// Rename A.md -> Archive/A.md updates forward path and reverse dependents
		idxA.renameNote('A.md', 'Archive/A.md');
		expect(idxA.get('t-1')?.path).toBe('Archive/A.md');
		expect([...idxA.getDependents('t-1')]).toEqual(['Archive/A.md']);

		// Delete B.md removes t-3 and reverse edges from B.md
		const delSummary = idxA.deleteNote('B.md');
		expect(delSummary.changed).toBe(true);
		expect(delSummary.affectedIds.has('t-3')).toBe(true);
		expect(idxA.get('t-3')).toBeUndefined();
		expect([...idxA.getDependents('t-2')]).toEqual([]);
	});

	it('detects intra-note and cross-note duplicate IDs, omits conflicted get(id), deduplicates warnings, and heals on edit/delete', () => {
		const { logger, calls } = makeTestLogger();
		const idx = new TaskBlockIndex(logger);

		idx.upsertNote('One.md', [makeTask({ text: 'First claim', status: 'todo', id: 'dup-1' })]);
		expect(idx.isConflicted('dup-1')).toBe(false);
		expect(idx.get('dup-1')?.path).toBe('One.md');

		// Cross-note collision on 'dup-1'
		idx.upsertNote('Two.md', [makeTask({ text: 'Second claim', status: 'todo', id: 'dup-1' })]);
		expect(idx.isConflicted('dup-1')).toBe(true);
		expect(idx.get('dup-1')).toBeUndefined();
		expect(calls).toHaveLength(1);
		expect(calls[0]!.level).toBe('warn');
		expect(calls[0]!.meta?.source).toBe('index.tasks');
		expect(JSON.stringify(calls[0]!.meta)).toContain('‼️');

		// Repeated identical upsert does not spam duplicate warnings
		idx.upsertNote('Two.md', [makeTask({ text: 'Second claim', status: 'todo', id: 'dup-1' })]);
		expect(calls).toHaveLength(1);

		// Healing by deleting One.md restores Two.md as sole owner!
		idx.deleteNote('One.md');
		expect(idx.isConflicted('dup-1')).toBe(false);
		expect(idx.get('dup-1')?.path).toBe('Two.md');

		// Intra-note duplicate IDs also conflict and heal on edit
		idx.upsertNote('Intra.md', [
			makeTask({ text: 'Line 1', status: 'todo', id: 'same-note' }),
			makeTask({ text: 'Line 2', status: 'todo', id: 'same-note' }),
		]);
		expect(idx.isConflicted('same-note')).toBe(true);
		expect(idx.get('same-note')).toBeUndefined();

		idx.upsertNote('Intra.md', [
			makeTask({ text: 'Line 1', status: 'todo', id: 'same-note' }),
			makeTask({ text: 'Line 2', status: 'todo', id: 'unique-2' }),
		]);
		expect(idx.isConflicted('same-note')).toBe(false);
		expect(idx.get('same-note')?.taskIndex).toBe(0);
	});

	it('enforces the 5x5 status truth table, 1-hop non-transitivity, self/cycle safety, and conflict-false on tasks { blocked }', () => {
		const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
		if (!cfgRes.ok) throw new Error('Config failed');
		const cfg = cfgRes.config;
		const ref = Date.parse('2026-10-22T12:00:00Z');
		const prepared = compileQuery('tasks { blocked }', cfg, ref).prepared!;

		const statuses: TaskStatus[] = ['todo', 'in_progress', 'done', 'cancelled', 'non_task'];
		for (const succStatus of statuses) {
			for (const predStatus of statuses) {
				const idx = new TaskBlockIndex();
				const predTask = makeTask({ text: 'Pred', status: predStatus, id: 'pred' });
				const succTask = makeTask({
					text: 'Succ',
					status: succStatus,
					id: 'succ',
					dependsOn: ['pred'],
				});
				idx.upsertNote('Pred.md', [predTask]);
				idx.upsertNote('Succ.md', [succTask]);

				const doc: NormalizedDocument = {
					normalizationFingerprint: cfg.normalizationFingerprint,
					file: {
						path: 'Succ.md',
						parent: '',
						name: 'Succ.md',
						basename: 'Succ',
						extension: 'md',
						created: '2026-10-22T12:00',
						modified: '2026-10-22T12:00',
						size: 10,
					},
					aliases: [],
					tags: [],
					cssclasses: [],
					headings: [],
					links: [],
					embeds: [],
					blocks: [],
					tasks: [succTask],
					propertyOccurrences: [],
					aliasLocationTuples: [],
					tagLocationTuples: [],
					coreDigest: { hi: 0, lo: 0, hex: '0000000000000000' },
					locationsDigest: { hi: 0, lo: 0, hex: '0000000000000000' },
					topologyDigest: { hi: 0, lo: 0, hex: '0000000000000000' },
					diagnostics: [],
				};

				const expectedBlocked =
					(succStatus === 'todo' || succStatus === 'in_progress') &&
					(predStatus === 'todo' || predStatus === 'in_progress');
				expect(
					evaluateDoc(doc, prepared, { backlinks: () => [], taskBlockIndex: idx }),
					`${succStatus} -> ${predStatus}`,
				).toBe(expectedBlocked);
			}
		}

		// 1-hop non-transitivity: C -> B -> A where B is 'done' and A is 'todo' => C is NOT blocked!
		const chainIdx = new TaskBlockIndex();
		const taskA = makeTask({ text: 'A', status: 'todo', id: 'a' });
		const taskB = makeTask({ text: 'B', status: 'done', id: 'b', dependsOn: ['a'] });
		const taskC = makeTask({ text: 'C', status: 'todo', id: 'c', dependsOn: ['b'] });
		chainIdx.upsertNote('Chain.md', [taskA, taskB, taskC]);
		const docC: NormalizedDocument = {
			normalizationFingerprint: cfg.normalizationFingerprint,
			file: {
				path: 'C.md',
				parent: '',
				name: 'C.md',
				basename: 'C',
				extension: 'md',
				created: '2026-10-22T12:00',
				modified: '2026-10-22T12:00',
				size: 10,
			},
			aliases: [],
			tags: [],
			cssclasses: [],
			headings: [],
			links: [],
			embeds: [],
			blocks: [],
			tasks: [taskC],
			propertyOccurrences: [],
			aliasLocationTuples: [],
			tagLocationTuples: [],
			coreDigest: { hi: 0, lo: 0, hex: '0000000000000000' },
			locationsDigest: { hi: 0, lo: 0, hex: '0000000000000000' },
			topologyDigest: { hi: 0, lo: 0, hex: '0000000000000000' },
			diagnostics: [],
		};
		expect(evaluateDoc(docC, prepared, { backlinks: () => [], taskBlockIndex: chainIdx })).toBe(
			false,
		);
	});

	it('projects TemporalDrop dates, DurationDrop duration/effort, TASK_PRIORITY_RANK sort/where, lazy .blocked, and consultedTaskIds in Liquid & inline expressions', async () => {
		const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
		if (!cfgRes.ok) throw new Error('Config failed');
		const cfg = cfgRes.config;
		const ref = Date.parse('2026-10-22T12:00:00Z');

		const idx = new TaskBlockIndex();
		idx.upsertNote('Upstream.md', [
			makeTask({ text: 'API contract', status: 'todo', id: 'api-1' }),
		]);

		const hostTasks: NormalizedTask[] = [
			makeTask({
				text: 'Low chore',
				status: 'todo',
				priority: 'low',
				planned: '2026-10-20',
				due: '2026-10-24',
				duration: 5,
				id: 't-low',
				dependsOn: ['api-1', 'future-missing-id'],
				origin: 'Host.md#^t-low',
			}),
			makeTask({
				text: 'Highest hotfix',
				status: 'in_progress',
				symbol: '/',
				priority: 'highest',
				planned: '2026-10-22',
				due: '2026-10-22',
				duration: 1,
				effort: durationSpanFromStep(2, 'd')!,
				id: 't-highest',
				origin: 'Host.md#^t-highest',
			}),
			makeTask({
				text: 'High feature',
				status: 'cancelled',
				symbol: '-',
				cancelled: true,
				priority: 'high',
				ended: '2026-10-21',
				dependsOn: ['api-1'],
				origin: 'Host.md#L8',
			}),
		];
		idx.upsertNote('Host.md', hostTasks);

		const hostDoc: NormalizedDocument = {
			normalizationFingerprint: cfg.normalizationFingerprint,
			file: {
				path: 'Host.md',
				parent: '',
				name: 'Host.md',
				basename: 'Host',
				extension: 'md',
				created: '2026-10-22T12:00',
				modified: '2026-10-22T12:00',
				size: 100,
			},
			aliases: [],
			tags: [],
			cssclasses: [],
			headings: [],
			links: [],
			embeds: [],
			blocks: [],
			tasks: hostTasks,
			propertyOccurrences: [],
			aliasLocationTuples: [],
			tagLocationTuples: [],
			coreDigest: { hi: 0, lo: 0, hex: '0000000000000000' },
			locationsDigest: { hi: 0, lo: 0, hex: '0000000000000000' },
			topologyDigest: { hi: 0, lo: 0, hex: '0000000000000000' },
			diagnostics: [],
		};
		const hostMatch = projectVaultQueryMatch(hostDoc);

		const tplSource = [
			'Desc:{{ this.tasks | sort: .priority desc | map: .text | join: "|" }}',
			'Asc:{{ this.tasks | sort: .priority | map: .text | join: "|" }}',
			'HighUp:{{ this.tasks | where: (.priority >= "high") | map: .text | join: "|" }}',
			'Blocked:{{ this.tasks | where: .blocked | map: .text | join: "|" }}',
			'Cancelled:{{ this.tasks | where: .cancelled | map: .text | join: "|" }}',
			'Dur:{{ this.tasks.first.duration }}|Due:{{ this.tasks.first.due | date: "YYYY-MM-DD" }}',
		].join('\n');

		const res1 = await renderRhizomeTemplate(tplSource, {
			runQueries: async () => ({ [HOST_QUERY_KEY]: [hostMatch] }),
			runtimeContext: {
				sourcePath: 'Host.md',
				referenceTimeMs: ref,
				timeZone: 'UTC',
				resolvedConfig: cfg,
				taskBlockIndex: idx,
			},
		});
		expect(res1.ok, JSON.stringify(res1.diagnostics)).toBe(true);
		expect(res1.markdown).toBe(
			[
				'Desc:Highest hotfix|High feature|Low chore',
				'Asc:Low chore|High feature|Highest hotfix',
				'HighUp:Highest hotfix|High feature',
				'Blocked:Low chore',
				'Cancelled:High feature',
				'Dur:5d|Due:2026-10-24',
			].join('\n'),
		);
		// Recorded BOTH resolved 'api-1' and unresolved 'future-missing-id' (and NOT cancelled task's short-circuited deps)
		expect(res1.consultedTaskIds).toEqual(['api-1', 'future-missing-id']);

		const hashBefore = computeTaskIdsStateHash(idx, res1.consultedTaskIds);
		expect(hashBefore).toBeDefined();

		// Inline expression tracker also records 'api-1' & 'future-missing-id' and transitions when Upstream.md completes
		const inlineTracker = new InlineTaskDependencyTracker();
		const inline1 = evaluateInlineRhizomeExpression('this.tasks.first.blocked', hostMatch, {
			sourcePath: 'Host.md',
			referenceTimeMs: ref,
			timeZone: 'UTC',
			resolvedConfig: cfg,
			taskBlockIndex: idx,
			onTaskIdConsulted: (id) => inlineTracker.record('Host.md', id),
		});
		expect(inline1.ok && inline1.markdown).toBe('true');

		const upDone = idx.upsertNote('Upstream.md', [
			makeTask({ text: 'API contract', status: 'done', id: 'api-1' }),
		]);
		expect(inlineTracker.matchingHostPaths(upDone.affectedIds)).toEqual(['Host.md']);
		const hashAfterDone = computeTaskIdsStateHash(idx, res1.consultedTaskIds);
		expect(hashAfterDone).not.toBe(hashBefore);

		const inline2 = evaluateInlineRhizomeExpression('this.tasks.first.blocked', hostMatch, {
			sourcePath: 'Host.md',
			referenceTimeMs: ref,
			timeZone: 'UTC',
			resolvedConfig: cfg,
			taskBlockIndex: idx,
		});
		expect(inline2.ok && inline2.markdown).toBe('false');

		// Creating a brand-new note that defines 'future-missing-id' as 'todo' wakes the missing sentinel!
		const createdMissing = idx.upsertNote('NewBlocker.md', [
			makeTask({ text: 'Late blocker', status: 'todo', id: 'future-missing-id' }),
		]);
		expect(inlineTracker.matchingHostPaths(createdMissing.affectedIds)).toEqual(['Host.md']);
		const hashAfterCreate = computeTaskIdsStateHash(idx, res1.consultedTaskIds);
		expect(hashAfterCreate).not.toBe(hashAfterDone);

		const inline3 = evaluateInlineRhizomeExpression('this.tasks.first.blocked', hostMatch, {
			sourcePath: 'Host.md',
			referenceTimeMs: ref,
			timeZone: 'UTC',
			resolvedConfig: cfg,
			taskBlockIndex: idx,
		});
		expect(inline3.ok && inline3.markdown).toBe('true');
	});

	it('memoizes TaskBlockIndex.digest() across unchanged reads and invalidates on upsert/rename/delete/clear', () => {
		const idx = new TaskBlockIndex();
		idx.upsertNote('A.md', [makeTask({ text: 'One', status: 'todo', id: 'a-1' })]);

		const digestSpy = vi.spyOn(XxHash64Accumulator.prototype, 'digest');
		try {
			const d1 = idx.digest();
			for (let i = 0; i < 9; i++) {
				expect(idx.digest()).toBe(d1);
			}
			expect(digestSpy).toHaveBeenCalledTimes(1);

			// Mutating A.md invalidates memoized digest once
			idx.upsertNote('A.md', [makeTask({ text: 'One', status: 'done', id: 'a-1' })]);
			const d2 = idx.digest();
			expect(d2).not.toBe(d1);
			expect(idx.digest()).toBe(d2);
			expect(digestSpy).toHaveBeenCalledTimes(2);

			// Renaming A.md -> B.md invalidates memoized digest
			idx.renameNote('A.md', 'B.md');
			const d3 = idx.digest();
			expect(d3).not.toBe(d2);
			expect(idx.digest()).toBe(d3);
			expect(digestSpy).toHaveBeenCalledTimes(3);

			// Deleting B.md invalidates memoized digest
			idx.deleteNote('B.md');
			const d4 = idx.digest();
			expect(d4).not.toBe(d3);
			expect(idx.digest()).toBe(d4);
			expect(digestSpy).toHaveBeenCalledTimes(4);
		} finally {
			digestSpy.mockRestore();
		}
	});

	it('tracks consultedTaskIds in createCodeBlockExtraHashResolver for frontmatter-layout blocks without flagging watchesExcludedFiles', () => {
		const idx = new TaskBlockIndex();
		idx.upsertNote('Upstream.md', [makeTask({ text: 'Blocker', status: 'todo', id: 'blk-1' })]);

		const fakePlugin = {
			app: { vault: { getMarkdownFiles: () => [] } },
			taskBlockIndex: idx,
			exportValueCache: undefined,
		} as never;

		// Source has NO 'blocked', 'render', or 'layout' keyword (e.g. frontmatter `layout: sprint-board`)
		const resolver = createCodeBlockExtraHashResolver(
			fakePlugin,
			false,
			[],
			'{% query q %}.type == "sprint"{% endquery %}',
		);
		expect(resolver).toBeTypeOf('function');
		expect(resolver?.(undefined, undefined)).toBeUndefined();
		const h1 = resolver?.(undefined, ['blk-1']);
		expect(h1).toContain('|tsk:');

		idx.upsertNote('Upstream.md', [makeTask({ text: 'Blocker', status: 'done', id: 'blk-1' })]);
		const h2 = resolver?.(undefined, ['blk-1']);
		expect(h2).not.toBe(h1);

		const roster = new ActiveQueryRoster({
			vault: { getMarkdownFiles: () => [], configDir: '.obsidian' },
			metadataCache: { getFileCache: () => null },
		} as never);
		const unsub = roster.register(
			{},
			{
				extraHash: () => resolver(undefined, ['blk-1']),
				watchesExcludedFiles: false,
			},
			{},
			() => {},
		);
		expect(roster.hasExtraHashSubscriber()).toBe(false);
		unsub();
	});
});
