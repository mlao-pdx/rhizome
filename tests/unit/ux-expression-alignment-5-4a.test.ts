import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	compileQuery,
	evaluateVault,
	initEngineConfig,
	normalizeObsidianMetadata,
	parseQuery,
	type NormalizedDocument,
} from '../../src/core/search';
import {
	analyzeRhizomeCodeBlock,
	evaluateInlineRhizomeExpression,
	projectVaultQueryMatch,
	renderRhizomeTemplate,
} from '../../src/core/templates';
import { oracleEvaluateVault } from '../helpers/oracle';
import { assertProperty } from '../support/assertProperty';

const REF_MS = Date.parse('2026-10-22T15:30:00.000Z');

const cfgRes = initEngineConfig({
	timeZone: 'UTC',
	propertyTypes: {
		score: 'number',
		done: 'checkbox',
		due: 'date',
		meeting: 'datetime',
		status: 'text',
		roles: 'multitext',
	},
});
if (!cfgRes.ok) throw new Error('Expected valid config');
const CFG = cfgRes.config;

function makeDoc(
	basename: string,
	fm: Record<string, unknown> = {},
	tags: string[] = [],
	aliases: string[] = [],
): NormalizedDocument {
	return normalizeObsidianMetadata(
		{
			path: `Notes/${basename}.md`,
			name: `${basename}.md`,
			basename,
			extension: 'md',
			parent: { path: 'Notes' },
			stat: { ctime: REF_MS, mtime: REF_MS, size: 256 },
		},
		{
			frontmatter: {
				...fm,
				...(tags.length > 0 ? { tags } : {}),
				...(aliases.length > 0 ? { aliases } : {}),
			},
		},
		CFG,
	);
}

async function assertQueryOracleLiquidParity(
	docs: readonly NormalizedDocument[],
	predicate: string,
	expectedBasenames: readonly string[],
	hostDoc?: NormalizedDocument,
): Promise<void> {
	const compiled = compileQuery(predicate, CFG, REF_MS, hostDoc);
	expect(compiled.executable, JSON.stringify(compiled.diagnostics)).toBe(true);
	const prod = evaluateVault(docs, compiled.prepared!);
	const oracle = oracleEvaluateVault(docs, compiled.prepared!);
	expect(prod.matches.map((d) => d.file.basename)).toEqual(expectedBasenames);
	expect(oracle.matches.map((d) => d.file.basename)).toEqual(expectedBasenames);

	const matches = docs.map((d) => projectVaultQueryMatch(d));
	const hostMatch = hostDoc ? projectVaultQueryMatch(hostDoc) : undefined;
	const tpl = [
		'{%- query all -%}{%- endquery -%}',
		`where={{ query.all | where: (${predicate}) | map: file.basename | join: "," }}`,
		`reject={{ query.all | reject: (${predicate}) | map: file.basename | join: "," }}`,
	].join('\n');
	const rendered = await renderRhizomeTemplate(tpl, {
		runQueries: async () => ({ all: matches }),
		...(hostMatch ? { resolveHost: () => hostMatch } : {}),
		runtimeContext: {
			referenceTimeMs: REF_MS,
			timeZone: 'UTC',
			resolvedConfig: CFG,
			...(hostDoc ? { sourcePath: hostDoc.file.path } : {}),
		},
	});
	expect(rendered.ok, JSON.stringify(rendered.diagnostics)).toBe(true);
	const expectedNonMatches = docs
		.map((d) => d.file.basename)
		.filter((b) => !expectedBasenames.includes(b));
	expect(rendered.markdown).toBe(
		[`where=${expectedBasenames.join(',')}`, `reject=${expectedNonMatches.join(',')}`].join(
			'\n',
		),
	);
}

describe('Chunk 5.4a — UX Polish & Expression Language Alignment', () => {
	it('enforces mandatory spaced binary + / - and RangeAtom precedence across Query and Template', () => {
		for (const bad of [
			'.due <= @today-7d',
			'.due <= @today+7d',
			'.due <= 2026-10-22+3d',
			'.due <= 2026-10-22-3d',
			'.score == 1+2',
			'.score == 10-3',
			'.due in @today..@today+7d',
			'.due in @today-7d..@today',
			'.score in 1 .. 10',
		]) {
			const parsed = parseQuery(bad);
			expect(parsed.ast, bad).toBeNull();
			expect(parsed.diagnostics[0]?.code).toBe('SYNTAX_ERROR');
			expect(parsed.diagnostics[0]?.hint).toBeTruthy();
		}

		// Range precedence error specifically hints parenthesizing shifted endpoints
		const rangeShift = parseQuery('.due in @today..@today+7d');
		expect(rangeShift.diagnostics[0]?.hint).toContain('@today..(@today + 7d)');

		// Parenthesized shifted endpoints parse cleanly
		const okRange = parseQuery('.due in (@today - 7d)..(@today + 7d)');
		expect(okRange.ast).not.toBeNull();

		// Template analyzer also rejects unspaced + / - and spaced ..
		for (const badTpl of [
			'{{ @today+7d }}',
			'{{ @today-7d }}',
			'{{ 2026-10-22+3d }}',
			'{{ @today..@today+7d }}',
			'{{ 1 .. 10 }}',
		]) {
			const a = analyzeRhizomeCodeBlock(badTpl, CFG, REF_MS);
			expect(
				a.diagnostics.some((d) => d.severity === 'error'),
				badTpl,
			).toBe(true);
		}
	});

	it('evaluates crisp NumericInterval & NumericIntervalDrop in ranges, comparisons, and bounded for loops', async () => {
		const docs = [
			makeDoc('Neg', { score: -5 }),
			makeDoc('One', { score: 1 }),
			makeDoc('Mid', { score: 5.5 }),
			makeDoc('Ten', { score: 10 }),
			makeDoc('Twenty', { score: 20 }),
		];

		await assertQueryOracleLiquidParity(docs, '.score in 1..10', ['One', 'Mid', 'Ten']);
		await assertQueryOracleLiquidParity(docs, '.score in -5..1', ['Neg', 'One']);
		await assertQueryOracleLiquidParity(docs, '1..10 contains .score', ['One', 'Mid', 'Ten']);
		await assertQueryOracleLiquidParity(docs, '.score == 1..10', []);
		await assertQueryOracleLiquidParity(docs, '.score == 1..1', ['One']);

		// Reversed literal numeric range is rejected in Pass 1 in both Query and Template
		const revNumQ = compileQuery('.score in 10..1', CFG, REF_MS);
		expect(revNumQ.executable).toBe(false);
		expect(revNumQ.diagnostics[0]?.hint).toContain('Use 1..10');

		const revNumTpl = analyzeRhizomeCodeBlock('{{ 10..1 }}', CFG, REF_MS);
		expect(revNumTpl.diagnostics.some((d) => d.severity === 'error')).toBe(true);

		// NumericIntervalDrop stringifies as "1..5" and iterates integers in {% for %}, rejecting float/oversized iteration
		const loopRes = await renderRhizomeTemplate(
			'str={{ 1..5 }}|for={% for i in 1..4 %}{{ i }}{% endfor %}|size={{ (2..6).size }}',
			{ runQueries: async () => ({}) },
		);
		expect(loopRes.ok && loopRes.markdown).toBe('str=1..5|for=1234|size=5');

		const floatLoopRes = await renderRhizomeTemplate(
			'{% for i in 1.5..4.5 %}{{ i }}{% endfor %}',
			{
				runQueries: async () => ({}),
			},
		);
		expect(floatLoopRes.ok).toBe(false);

		const hugeLoopRes = await renderRhizomeTemplate(
			'{% for i in 1..10005 %}{{ i }}{% endfor %}',
			{
				runQueries: async () => ({}),
			},
		);
		expect(hugeLoopRes.ok).toBe(false);
	});

	it('disambiguates WikiLinkValue vs [...] ArrayLiteral and evaluates unified {==, in, contains, overlaps} set & interval algebra', async () => {
		const docs = [
			makeDoc('LeadOnly', { status: 'lead', roles: ['lead'], due: '2026-10-22' }, ['work']),
			makeDoc(
				'LeadAndQa',
				{ status: 'qa', roles: ['lead', 'qa'], due: '2026-10-15..2026-10-25' },
				['work', 'sprint'],
			),
			makeDoc('Reviewer', { status: 'reviewer', roles: ['reviewer'], due: '2026-11-10' }, [
				'archive',
			]),
			makeDoc('EmptyTags', { status: 'idle', roles: [] }, []),
			makeDoc('WikiNote', { status: 'Ada', roles: ['Ada', 'Grace'] }, []),
		];

		// WikiLink array literals `[[[Ada]], [[Grace]]]` and `[ [[Ada]], [[Grace]] ]`
		await assertQueryOracleLiquidParity(docs, '.status in ["lead", "qa"]', [
			'LeadOnly',
			'LeadAndQa',
		]);
		await assertQueryOracleLiquidParity(docs, 'tags contains "work"', [
			'LeadOnly',
			'LeadAndQa',
		]);
		await assertQueryOracleLiquidParity(docs, 'tags == ["work", "sprint"]', ['LeadAndQa']);
		await assertQueryOracleLiquidParity(docs, 'tags == []', ['EmptyTags', 'WikiNote']);
		await assertQueryOracleLiquidParity(docs, 'tags overlaps ["sprint", "archive"]', [
			'LeadAndQa',
			'Reviewer',
		]);
		await assertQueryOracleLiquidParity(docs, '.roles in ["lead", "qa", "ops"]', [
			'LeadOnly',
			'LeadAndQa',
		]);
		await assertQueryOracleLiquidParity(docs, '.due overlaps 2026-10-20..2026-10-30', [
			'LeadOnly',
			'LeadAndQa',
		]);

		// Query WikiLink array literal disambiguation (including nested array rejection & pipe display aliases)
		const wlComp = compileQuery(
			'.status in [[[Ada]], [[Grace]]] or .status == [[Ada|Ada, First]]',
			CFG,
			REF_MS,
		);
		expect(wlComp.executable, JSON.stringify(wlComp.diagnostics)).toBe(true);
		expect(evaluateVault(docs, wlComp.prepared!).matches.map((d) => d.file.basename)).toEqual([
			'WikiNote',
		]);

		for (const nestedArr of [
			'.score in [[1, 2]]',
			'.status in [["a", "b"]]',
			'.status in [[]]',
		]) {
			const badNested = compileQuery(nestedArr, CFG, REF_MS);
			expect(badNested.executable, nestedArr).toBe(false);
			expect(badNested.diagnostics[0]?.code).toBe('SYNTAX_ERROR');
		}

		// Set == Set across two collections (`tags == this.tags`, including empty-set `[] == []` and partial-overlap rejection)
		await assertQueryOracleLiquidParity(docs, 'tags == this.tags', ['LeadOnly'], docs[0]);
		await assertQueryOracleLiquidParity(
			docs,
			'tags == this.tags',
			['EmptyTags', 'WikiNote'],
			docs[3],
		);

		// Homogeneous vs heterogeneous array coercion:
		// Homogeneous `[1, 2]` vs text `.status` fails static validation
		const homoMismatch = compileQuery('.status in [1, 2]', CFG, REF_MS);
		expect(homoMismatch.executable).toBe(false);
		expect(homoMismatch.diagnostics[0]?.code).toBe('ERROR_TYPE_MISMATCH');

		// Heterogeneous `[1, "lead"]` suppresses cross-family INVALID -> FALSE so `"lead"` matches cleanly
		await assertQueryOracleLiquidParity(docs, '.status in [1, "lead"]', ['LeadOnly']);
	});

	it('evaluates all side-placed nullable ? operators identically across Query, Oracle, Liquid 4VL, {% if %}, and inline ◊ expressions, while preserving INVALID blocking', async () => {
		const hostMissing = makeDoc('HostMissing', {});
		const hostPresent = makeDoc('HostPresent', { due: '2026-10-22' });
		const docs = [
			makeDoc('Early', { due: '2026-10-15', score: 5, status: 'open' }),
			makeDoc('Late', { due: '2026-11-01', score: 25, status: 'closed' }),
			makeDoc('Missing', {}),
			makeDoc('ExplicitNull', { due: null, score: '', status: '' }),
			makeDoc('InvalidVal', { due: 'not-a-date', score: 'TBD', status: 'ok' }),
		];

		// Left-nullable `?<=`, `?!=`, `?in`, `?matches` pass Missing & ExplicitNull, exclude Late, and NEVER pass InvalidVal!
		await assertQueryOracleLiquidParity(docs, '.due ?<= @today', [
			'Early',
			'Missing',
			'ExplicitNull',
		]);
		await assertQueryOracleLiquidParity(docs, '.score ?!= 25', [
			'Early',
			'Missing',
			'ExplicitNull',
		]);
		await assertQueryOracleLiquidParity(docs, '.score ?in 1..10', [
			'Early',
			'Missing',
			'ExplicitNull',
		]);
		await assertQueryOracleLiquidParity(
			docs,
			'.status ?matches /^open$/',
			['Early', 'ExplicitNull', 'Missing'].sort(
				(a, b) =>
					docs.findIndex((d) => d.file.basename === a) -
					docs.findIndex((d) => d.file.basename === b),
			),
		);

		// Right-nullable `<=?` and both-nullable `?<=?` against missing vs present `this.properties.due`
		await assertQueryOracleLiquidParity(
			docs,
			'.due <=? this.properties.due',
			['Early', 'Late'],
			hostMissing,
		);
		await assertQueryOracleLiquidParity(
			docs,
			'.due ?<=? this.properties.due',
			['Early', 'Late', 'Missing', 'ExplicitNull'],
			hostMissing,
		);
		await assertQueryOracleLiquidParity(
			docs,
			'.due ?<=? this.properties.due',
			['Early', 'Missing', 'ExplicitNull'],
			hostPresent,
		);

		// Non-4VL `{% if %}` and inline `◊` preserve Rung-1 INVALID blocking under `?`
		const invalidHost = projectVaultQueryMatch(docs[4]!);
		const missingHost = projectVaultQueryMatch(docs[2]!);
		const ifInvalid = await renderRhizomeTemplate(
			'{% if this.properties.score ?<= 10 %}PASS{% else %}BLOCK{% endif %}',
			{
				runQueries: async () => ({}),
				resolveHost: () => invalidHost,
				runtimeContext: {
					resolvedConfig: CFG,
					referenceTimeMs: REF_MS,
					timeZone: 'UTC',
					sourcePath: docs[4]!.file.path,
				},
			},
		);
		expect(ifInvalid.ok && ifInvalid.markdown).toBe('BLOCK');

		const ifMissing = await renderRhizomeTemplate(
			'{% if this.properties.score ?<= 10 %}PASS{% else %}BLOCK{% endif %}',
			{
				runQueries: async () => ({}),
				resolveHost: () => missingHost,
				runtimeContext: {
					resolvedConfig: CFG,
					referenceTimeMs: REF_MS,
					timeZone: 'UTC',
					sourcePath: docs[2]!.file.path,
				},
			},
		);
		expect(ifMissing.ok && ifMissing.markdown).toBe('PASS');

		const inlineInvalid = evaluateInlineRhizomeExpression(
			'this.properties.score ?<= 10',
			invalidHost,
			{ resolvedConfig: CFG, referenceTimeMs: REF_MS, timeZone: 'UTC' },
		);
		expect(inlineInvalid.ok && inlineInvalid.markdown).toBe('false');

		const inlineMissing = evaluateInlineRhizomeExpression(
			'this.properties.score ?<= 10',
			missingHost,
			{ resolvedConfig: CFG, referenceTimeMs: REF_MS, timeZone: 'UTC' },
		);
		expect(inlineMissing.ok && inlineMissing.markdown).toBe('true');

		// Step-1 INVALID blocks BEFORE Step-3 `?` vacuous pass even when comparing invalid LHS (`due: "not-a-date"`) against missing RHS (`cutoff` unset) in {% if %} and inline `◊`:
		const ifInvalidVsMissingRhs = await renderRhizomeTemplate(
			'{% if this.properties.due ?<=? this.properties.cutoff %}PASS{% else %}BLOCK{% endif %}',
			{
				runQueries: async () => ({}),
				resolveHost: () => invalidHost,
				runtimeContext: {
					resolvedConfig: CFG,
					referenceTimeMs: REF_MS,
					timeZone: 'UTC',
					sourcePath: docs[4]!.file.path,
				},
			},
		);
		expect(ifInvalidVsMissingRhs.ok && ifInvalidVsMissingRhs.markdown).toBe('BLOCK');

		const inlineInvalidVsMissingRhs = evaluateInlineRhizomeExpression(
			'this.properties.due ?<=? this.properties.cutoff',
			invalidHost,
			{ resolvedConfig: CFG, referenceTimeMs: REF_MS, timeZone: 'UTC' },
		);
		expect(inlineInvalidVsMissingRhs.ok && inlineInvalidVsMissingRhs.markdown).toBe('false');

		// Pass-1 rejection of `?` + `null` and `matches?` / `?matches?`
		for (const badNull of [
			'.due ?== null',
			'.due ?!= null',
			'.status matches? /a/',
			'.status ?matches? /a/',
		]) {
			const c = compileQuery(badNull, CFG, REF_MS);
			expect(c.executable, badNull).toBe(false);
			expect(c.diagnostics[0]?.code).toBe('SYNTAX_ERROR');
		}
		for (const badTpl of ['{{ .due ?== null }}', '{{ .status matches? /a/ }}']) {
			const a = analyzeRhizomeCodeBlock(badTpl, CFG, REF_MS);
			expect(
				a.diagnostics.some((d) => d.severity === 'error'),
				badTpl,
			).toBe(true);
		}
	});

	it('emits WARN_GRAIN_MISMATCH_EQ, WARN_REDUNDANT_NULL_CHECK, WARN_CONTRADICTORY_NULL_CHECK, and updated HINT_PROP_NEQ_EXISTENCE in both Query and Template', () => {
		const grainQ = compileQuery('file.created == @today', CFG, REF_MS);
		expect(grainQ.diagnostics.some((d) => d.code === 'WARN_GRAIN_MISMATCH_EQ')).toBe(true);

		const redunQ = compileQuery('5 ?<= .score and .due <=? @today', CFG, REF_MS);
		expect(
			redunQ.diagnostics.filter((d) => d.code === 'WARN_REDUNDANT_NULL_CHECK'),
		).toHaveLength(2);

		const contraQ = compileQuery('.due is not null and .due ?<= @today', CFG, REF_MS);
		expect(contraQ.diagnostics.some((d) => d.code === 'WARN_CONTRADICTORY_NULL_CHECK')).toBe(
			true,
		);

		const neqQ = compileQuery('.status != "done"', CFG, REF_MS);
		const neqHint = neqQ.diagnostics.find((d) => d.code === 'HINT_PROP_NEQ_EXISTENCE');
		expect(neqHint?.hint).toContain('.status ?!= "done"');

		// Outer template analyzer surfaces the same 4 static diagnostics across {% if %}, {{ ... | where: (...) }}, and {% rhizome %},
		// while NOT false-firing WARN_CONTRADICTORY_NULL_CHECK across `or` branches!
		const tplAnalysis = analyzeRhizomeCodeBlock(
			[
				'{% if this.file.created == @today %}A{% endif %}',
				'{{ query.notes | where: (5 ?<= .score) | size }}',
				'{% if this.properties.due is not null and this.properties.due ?<= @today %}C{% endif %}',
				'{% if this.properties.status != "done" %}D{% endif %}',
			].join('\n'),
			CFG,
			REF_MS,
		);
		const codes = tplAnalysis.diagnostics.map((d) => d.code);
		expect(codes).toContain('WARN_GRAIN_MISMATCH_EQ');
		expect(codes).toContain('WARN_REDUNDANT_NULL_CHECK');
		expect(codes).toContain('WARN_CONTRADICTORY_NULL_CHECK');
		expect(codes).toContain('HINT_PROP_NEQ_EXISTENCE');

		const orBranchAnalysis = analyzeRhizomeCodeBlock(
			'{% if (this.properties.due is not null and this.properties.score > 0) or this.properties.due ?<= @today %}OK{% endif %}',
			CFG,
			REF_MS,
		);
		expect(
			orBranchAnalysis.diagnostics.some((d) => d.code === 'WARN_CONTRADICTORY_NULL_CHECK'),
		).toBe(false);
	});

	it('escapes unescaped pipes inside one-time Pass-2 `◊ ...` table-cell spans, shifts {% cursor %} offsets accurately, and leaves non-◊ spans, fenced blocks, {% raw %}, already-escaped \\|, and reactive renders untouched', async () => {
		const oneTimeTpl = [
			'| Metric | Value | Literal | Raw |',
			'| --- | --- | --- | --- |',
			'| Score | `◊ this.properties.score | default: 0` | `a | b` | {% raw %}`◊ x | default: 1`{% endraw %} |',
			'| Already | `◊ this.properties.score \\| default: 0` | ok | {% cursor "here" %} |',
			'',
			'Outside table: `◊ this.properties.score | default: 0`',
			'Prose with pipe | Status: `◊ this.properties.score | default: 0`',
			'',
			'```markdown',
			'| Fenced | `◊ this.properties.score | default: 0` |',
			'```',
		].join('\n');

		const oneTimeRes = await renderRhizomeTemplate(oneTimeTpl, {
			runQueries: async () => ({}),
			runtimeContext: { isReactive: false, trigger: 'atCursor' },
		});
		expect(oneTimeRes.ok).toBe(true);
		expect(oneTimeRes.markdown).toContain('`◊ this.properties.score \\| default: 0`');
		// Non-◊ inline code span `a | b` and {% raw %} span remain untouched!
		expect(oneTimeRes.markdown).toContain('| `a | b` | `◊ x | default: 1` |');
		// Already escaped `\|` is idempotent (not doubled to `\\|`)
		expect(oneTimeRes.markdown).toContain(
			'| Already | `◊ this.properties.score \\| default: 0` |',
		);
		// Outside table, single-line prose with `|`, and fenced code block remain unescaped
		expect(oneTimeRes.markdown).toContain(
			'Outside table: `◊ this.properties.score | default: 0`',
		);
		expect(oneTimeRes.markdown).toContain(
			'Prose with pipe | Status: `◊ this.properties.score | default: 0`',
		);
		expect(oneTimeRes.markdown).toContain(
			'| Fenced | `◊ this.properties.score | default: 0` |',
		);

		// Cursor selection lands on exact `"here"` despite the inserted `\` earlier in the table!
		expect(oneTimeRes.cursorSelections).toHaveLength(1);
		const sel = oneTimeRes.cursorSelections![0]!;
		expect(oneTimeRes.markdown.slice(sel.anchor, sel.head)).toBe('here');

		// {% layout %} + {% block %} preserves {% raw %} protection while escaping live `◊` spans on GFM table rows and shifting {% cursor %}:
		const layoutFiles = new Map<string, string>([
			[
				'Rhizome/layouts/tbl.md',
				'```rhizome\n| Col | Raw | Edit |\n| --- | --- | --- |\n| {% block body %}{% endblock %} |\n```',
			],
		]);
		const layoutRes = await renderRhizomeTemplate(
			'{% layout "tbl" %}{% block body %}`◊ @vault | upper` | {% raw %}`◊ x | upper`{% endraw %} | {% cursor "hit" %}{% endblock %}',
			{
				runQueries: async () => ({}),
				readTemplateFile: async (p) => layoutFiles.get(p) ?? null,
				runtimeContext: { isReactive: false, trigger: 'atCursor' },
			},
		);
		expect(layoutRes.ok).toBe(true);
		expect(layoutRes.markdown).toContain('| `◊ @vault \\| upper` | `◊ x | upper` | hit |');
		expect(layoutRes.cursorSelections).toHaveLength(1);
		const lSel = layoutRes.cursorSelections![0]!;
		expect(layoutRes.markdown.slice(lSel.anchor, lSel.head)).toBe('hit');

		// Reactive Pass-2 render (`isReactive: true`) never escapes pipes
		const reactiveRes = await renderRhizomeTemplate(
			'| Col | `◊ this.properties.score | default: 0` |',
			{
				runQueries: async () => ({}),
				runtimeContext: { isReactive: true },
			},
		);
		expect(reactiveRes.ok && reactiveRes.markdown).toBe(
			'| Col | `◊ this.properties.score | default: 0` |',
		);
	});

	it('Property: unified Query <-> Oracle <-> Liquid 4VL parity across intervals, sets, and 28 nullable ? operators', async () => {
		const predArb = fc.constantFrom(
			'.score in 1..20',
			'.score ?in 1..20',
			'1..20 contains .score',
			'1..20 contains? .score',
			'.score in [5, 10, 25]',
			'.score ?in [5, 10, 25]',
			'.status in ["open", "lead"]',
			'.status ?!= "closed"',
			'.status ?matches /^open$/i',
			'.due in 2026-10',
			'.due ?in 2026-10',
			'.due overlaps 2026-10-15..2026-10-25',
			'.due ?<= @today',
			'tags contains "work"',
			'tags overlaps ["work", "sprint"]',
			'tags == ["work"]',
		);

		const noteArb = fc.record({
			score: fc.constantFrom<unknown>(undefined, null, 5, 15, 30, 'bad'),
			status: fc.constantFrom<unknown>(undefined, '', 'open', 'closed', 'lead'),
			due: fc.constantFrom<unknown>(
				undefined,
				null,
				'2026-10-20',
				'2026-11-05',
				'2026-10-10..2026-10-22',
				'bad-date',
			),
			tags: fc.subarray(['work', 'sprint', 'archive'], { maxLength: 2 }),
		});

		await assertProperty(
			'parity/chunk-5-4a-set-interval-nullable-4vl',
			fc.asyncProperty(
				fc.array(noteArb, { minLength: 1, maxLength: 5 }),
				predArb,
				async (specs, pred) => {
					const docs = specs.map((s, idx) =>
						makeDoc(
							`P${idx}`,
							{
								...(s.score !== undefined ? { score: s.score } : {}),
								...(s.status !== undefined ? { status: s.status } : {}),
								...(s.due !== undefined ? { due: s.due } : {}),
							},
							s.tags,
						),
					);
					const compiled = compileQuery(pred, CFG, REF_MS);
					expect(compiled.executable).toBe(true);
					const qNames = evaluateVault(docs, compiled.prepared!).matches.map(
						(d) => d.file.basename,
					);
					const oNames = oracleEvaluateVault(docs, compiled.prepared!).matches.map(
						(d) => d.file.basename,
					);
					expect(qNames).toEqual(oNames);

					const matches = docs.map((d) => projectVaultQueryMatch(d));
					const rendered = await renderRhizomeTemplate(
						`{%- query all -%}{%- endquery -%}{{ query.all | where: (${pred}) | map: file.basename | join: "," }}`,
						{
							runQueries: async () => ({ all: matches }),
							runtimeContext: {
								referenceTimeMs: REF_MS,
								timeZone: 'UTC',
								resolvedConfig: CFG,
							},
						},
					);
					expect(rendered.ok).toBe(true);
					expect(rendered.markdown).toBe(qNames.join(','));
				},
			),
		);
	});
});
