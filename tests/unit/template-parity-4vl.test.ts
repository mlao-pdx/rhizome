import { describe, expect, it } from 'vitest';
import { initEngineConfig, normalizeObsidianMetadata } from '../../src/core/search';
import {
	projectVaultQueryMatch,
	renderRhizomeTemplate,
	type VaultQueryMatch,
} from '../../src/core/templates';
import { getCompiledSelectorCacheSize } from '../../src/core/templates/liquid-4vl-tokens';

const REF_MS = Date.parse('2026-10-22T15:30:00.000Z');

describe('Template Engine Parity: nil Retirement, .(Classifier), and 4VL Predicates', () => {
	const cfgRes = initEngineConfig({
		timeZone: 'UTC',
		propertyTypes: {
			score: 'number',
			done: 'checkbox',
			due: 'date',
			status: 'text',
		},
	});
	if (!cfgRes.ok) throw new Error('Config failed');
	const config = cfgRes.config;

	function makeMatch(
		path: string,
		frontmatter: Record<string, unknown>,
		tasksStatus: Array<'todo' | 'done'> = [],
	): VaultQueryMatch {
		const name = path.split('/').at(-1)!;
		const dot = name.lastIndexOf('.');
		const doc = normalizeObsidianMetadata(
			{
				path,
				name,
				basename: dot !== -1 ? name.slice(0, dot) : name,
				extension: dot !== -1 ? name.slice(dot + 1) : '',
				parent: { path: path.includes('/') ? 'Notes' : '' },
				stat: { ctime: REF_MS, mtime: REF_MS, size: 128 },
			},
			{ frontmatter },
			config,
			[],
			() => null,
			tasksStatus.map((st, idx) => ({
				text: `Task ${idx}`,
				status: st,
				symbol: st === 'done' ? 'x' : ' ',
				done: st === 'done',
				cancelled: false,
				priority: 'normal' as const,
				planned: null,
				started: null,
				due: null,
				ended: null,
				duration: null,
				effort: null,
				recurrence: null,
				created: null,
				modified: null,
				id: null,
				dependsOn: [],
				tags: [],
				blockId: null,
				position: {
					start: { line: idx + 1, col: 0, offset: idx * 10 },
					end: { line: idx + 1, col: 8, offset: idx * 10 + 8 },
				},
				subtreeEndOffset: idx * 10 + 8,
			})),
		);
		return projectVaultQueryMatch(doc);
	}

	it('retires nil across Liquid expressions, tags, and epistemic checks in favor of null', async () => {
		for (const badTpl of [
			'{{ nil }}',
			'{% if x == nil %}yes{% endif %}',
			'{{ x | default: nil }}',
			'{{ query.notes | where: (.score is nil) | size }}',
		]) {
			const res = await renderRhizomeTemplate(badTpl, {
				runQueries: async () => ({ notes: [] }),
			});
			expect(res.ok, badTpl).toBe(false);
			expect(res.diagnostics[0]?.issue, badTpl).toContain('null');
		}
	});

	it('resolves .prop, ."Quoted Key", and .(Classifier) across @item, note, properties, and this with Collision Resolution', async () => {
		const host = makeMatch('Notes/Host.md', {
			'Frodo > Act 1 > Inciting Incident': 'Leaves Shire',
			'Frodo > Act 3 > Climax': 'Mount Doom',
			'Review Status': 'Approved',
		});
		const other = makeMatch('Notes/Other.md', {
			'Sam > Act 3 > Climax': 'Carries Frodo',
			'Review Status': 'Draft',
		});

		const tpl = [
			'{%- query notes -%}{%- endquery -%}{%- query nums -%}{%- endquery -%}',
			'host_cls={{ this.(Frodo > (Inciting Incident | Climax)) | join: " -> " }}',
			'host_props_cls={{ this.properties.(Frodo > Climax) }}',
			'where_cls={% for n in (query.notes | where: .(Frodo | Sam > Climax)) %}{{ n.file.basename }};{% endfor %}',
			'where_quoted={% for n in (query.notes | where: (."Review Status" == "Approved")) %}{{ n.file.basename }};{% endfor %}',
			'pick_ok={{ (query.notes | pick: ."Review Status", .(Frodo > Climax) as climax)[0].climax }}',
			'agg_ok={{ query.nums | sum: .(score > q1) }}',
		].join('\n');

		const numNote1 = makeMatch('Notes/N1.md', { 'score > q1': 12 });
		const numNote2 = makeMatch('Notes/N2.md', { 'score > q1': 8 });

		const res = await renderRhizomeTemplate(tpl, {
			runQueries: async () => ({
				'◊host': [host],
				notes: [host, other],
				nums: [numNote1, numNote2],
			}),
			runtimeContext: {
				sourcePath: 'Notes/Host.md',
				referenceTimeMs: REF_MS,
				timeZone: 'UTC',
			},
		});

		expect(res.ok).toBe(true);
		expect(res.markdown).toBe(
			[
				'host_cls=Leaves Shire -> Mount Doom',
				'host_props_cls=Mount Doom',
				'where_cls=Host;Other;',
				'where_quoted=Host;',
				'pick_ok=Mount Doom',
				'agg_ok=20',
			].join('\n'),
		);

		// Rejects .( > X) leading empty key and missing `as` on `pick`, `cumulative`, `group` rollups, and `frontmatter`
		for (const bad of [
			'{{ this.( > Climax) }}',
			'{{ query.notes | pick: .(Frodo > Climax) }}',
			'{{ query.notes | cumulative: sum: .(score > q1) }}',
			'{{ query.notes | group: file.parent, sum: .(score > q1) }}',
			'{% frontmatter this.(Frodo > Climax) %}',
		]) {
			const r = await renderRhizomeTemplate(bad, {
				runQueries: async () => ({ '◊host': [host], notes: [host] }),
				runtimeContext: { sourcePath: 'Notes/Host.md' },
			});
			expect(r.ok, bad).toBe(false);
		}
	});

	it('enforces 4VL partition completeness between where and reject across TRUE, FALSE, VACUOUS, and INVALID', async () => {
		const nTrue = makeMatch(
			'Notes/True.md',
			{
				score: 30,
				status: 'done',
				authors: ['Alice Smith', 'Bob'],
				tags: ['work'],
			},
			['todo'],
		);
		const nFalse = makeMatch(
			'Notes/False.md',
			{
				score: 10,
				status: 'open',
				authors: ['Charlie'],
				tags: [],
			},
			['done'],
		);
		const nNull = makeMatch('Notes/Null.md', {
			score: null,
			status: '',
		});
		const nMissing = makeMatch('Notes/Missing.md', {});
		const nInvalid = makeMatch('Notes/Invalid.md', {
			score: 'Thirty',
		});

		const corpus = [nTrue, nFalse, nNull, nMissing, nInvalid];

		const evalPartition = async (predExpr: string) => {
			const tpl = [
				'{%- query c -%}{%- endquery -%}',
				`W={% for n in (query.c | where: (${predExpr})) %}{{ n.file.basename }},{% endfor %}`,
				`R={% for n in (query.c | reject: (${predExpr})) %}{{ n.file.basename }},{% endfor %}`,
			].join('\n');
			const r = await renderRhizomeTemplate(tpl, {
				runQueries: async () => ({ c: corpus }),
				runtimeContext: { referenceTimeMs: REF_MS, timeZone: 'UTC' },
			});
			expect(r.ok, predExpr).toBe(true);
			const [wLine, rLine] = r.markdown.split('\n');
			const wNames = wLine!.slice(2).split(',').filter(Boolean);
			const rNames = rLine!.slice(2).split(',').filter(Boolean);
			// Exact partition: disjoint and union equals full corpus!
			expect(new Set([...wNames, ...rNames]).size, predExpr).toBe(corpus.length);
			expect(wNames.length + rNames.length, predExpr).toBe(corpus.length);
			return { wNames, rNames };
		};

		// 4VL `!=`: retains ONLY False (10 != 30 is TRUE); Null, Missing (VACUOUS), and Invalid ("Thirty") go to reject!
		expect((await evalPartition('.score != 30')).wNames).toEqual(['False']);
		expect((await evalPartition('.score != 30')).rNames).toEqual([
			'True',
			'Null',
			'Missing',
			'Invalid',
		]);

		// Crisp 2VL epistemic checks
		expect((await evalPartition('.score is invalid')).wNames).toEqual(['Invalid']);
		expect((await evalPartition('.score is valid')).wNames).toEqual(['True', 'False']);
		expect((await evalPartition('.score is missing')).wNames).toEqual(['Missing']);
		expect((await evalPartition('.score is present and .score is null')).wNames).toEqual([
			'Null',
		]);
		expect((await evalPartition('.score == null')).wNames).toEqual(['Null', 'Missing']);
		expect((await evalPartition('.status == ""')).wNames).toEqual([
			'Null',
			'Missing',
			'Invalid',
		]);

		// Existential `==`, `!=`, `contains`, and `matches /regex/i` on multi-element arrays
		expect((await evalPartition('.authors == "Bob"')).wNames).toEqual(['True']);
		expect((await evalPartition('.authors != "Bob"')).wNames).toEqual(['False']);
		expect((await evalPartition('.authors contains "Alice"')).wNames).toEqual(['True']);
		expect((await evalPartition('.status matches /^DONE$/i')).wNames).toEqual(['True']);

		// Closed-World `tags != "work"` and `tasks.status == "todo"`
		expect((await evalPartition('tags != "work"')).wNames).toEqual([
			'False',
			'Null',
			'Missing',
			'Invalid',
		]);
		expect((await evalPartition('tasks.status == "todo"')).wNames).toEqual(['True']);
	});

	it('preserves standard Liquid {% if %} truthiness on empty strings/arrays and bounds compiledSelectorCache LRU', async () => {
		const ifTpl = [
			'{% assign "" as emptyStr %}{% assign [] as emptyArr %}',
			'{% if emptyStr %}S1{% endif %}',
			'{% if emptyStr and true %}S2{% endif %}',
			'{% if emptyStr or false %}S3{% endif %}',
			'{% if not emptyStr %}BAD{% else %}S4{% endif %}',
			'{% if emptyArr and true %}A1{% endif %}',
			'{% if not false and not null %}B1{% endif %}',
		].join(',');

		const ifRes = await renderRhizomeTemplate(ifTpl, {
			runQueries: async () => ({}),
		});
		expect(ifRes.ok).toBe(true);
		expect(ifRes.markdown).toBe(',S1,S2,S3,S4,A1,B1');

		const host = makeMatch('Notes/Host.md', { 'Frodo > k0': 'Ring' });
		for (let i = 0; i < 600; i++) {
			await renderRhizomeTemplate(`{{ this.(Frodo > k${i}) }}`, {
				runQueries: async () => ({ '◊host': [host] }),
				runtimeContext: { sourcePath: 'Notes/Host.md' },
			});
		}
		expect(getCompiledSelectorCacheSize()).toBeLessThanOrEqual(512);

		// Evicted `k0` selector still re-compiles on demand accurately
		const evictedRes = await renderRhizomeTemplate('{{ this.(Frodo > k0) }}', {
			runQueries: async () => ({ '◊host': [host] }),
			runtimeContext: { sourcePath: 'Notes/Host.md' },
		});
		expect(evictedRes.ok).toBe(true);
		expect(evictedRes.markdown).toBe('Ring');
	});

	it('maintains exact Query/Template 4VL parity on matches / ?matches across closed-world null fields, empty strings, and invalid runtime values', async () => {
		const rootNote = makeMatch('Root.md', {}, ['todo']);
		const tpl = [
			'{%- query q -%}{%- endquery -%}',
			'{%- assign (query.q | map: tasks | flatten) as allTasks -%}',
			// 1. ClosedWorldValueCarrier with present key === null (task.recurrence === null): ?matches is TRUE (nullable vacuous), matches is VACUOUS (excluded in where)
			'{{ allTasks | where: (recurrence ?matches /^every/) | size }},',
			'{{ allTasks | where: (recurrence matches /^every/) | size }},',
			// 2. ClosedWorldValueCarrier empty string file.parent === "" at vault root: matches /^$/ is FALSE (empty string is not a text value match, matching Query)
			'{{ query.q | where: (file.parent matches /^$/) | size }},',
			'{{ query.q | where: (file.parent ?matches /^Notes/) | size }}',
		].join('');

		const res = await renderRhizomeTemplate(tpl, {
			runQueries: async () => ({ q: [rootNote] }),
			runtimeContext: { resolvedConfig: config, referenceTimeMs: REF_MS, timeZone: 'UTC' },
		});
		expect(res.diagnostics).toEqual([]);
		expect(res.ok).toBe(true);
		expect(res.markdown).toBe('1,0,0,0');
	});
});
