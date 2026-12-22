import { describe, expect, it } from 'vitest';
import {
	MAX_QUERY_LENGTH,
	MAX_SYNTACTIC_DEPTH,
	normalizeAST,
	parseQuery,
	type PredicateNode,
	type SearchProseNode,
} from '../../src/core/search';

describe('Liquid-Harmonized Query Parser', () => {
	it('parses empty and whitespace/comment-only queries to MATCH_ALL and rejects retired {% comment %} blocks', () => {
		expect(parseQuery('')).toEqual({ ast: { type: 'MATCH_ALL' }, diagnostics: [] });
		expect(parseQuery('   \n\t  ')).toEqual({ ast: { type: 'MATCH_ALL' }, diagnostics: [] });
		expect(parseQuery('{% # inline comment %} {%- # second inline comment -%}')).toEqual({
			ast: { type: 'MATCH_ALL' },
			diagnostics: [],
		});

		const retiredBlock = parseQuery('{% comment %}block{% endcomment %} #work');
		expect(retiredBlock.ast).toBeNull();
		expect(retiredBlock.diagnostics[0]?.code).toBe('SYNTAX_ERROR');
		expect(retiredBlock.diagnostics[0]?.hint).toContain('{% # ... %}');
	});

	it('parses lowercase and/or/not, implicit whitespace and, and parentheses with exact precedence', () => {
		const res = parseQuery('#work #urgent or not .archived and file.extension == "md"');
		expect(res.diagnostics).toEqual([]);
		expect(res.ast?.type).toBe('LOGICAL');
		if (res.ast?.type === 'LOGICAL') {
			expect(res.ast.operator).toBe('OR');
			expect(res.ast.children).toHaveLength(2);
			expect(res.ast.children[0]?.type).toBe('LOGICAL');
			expect(res.ast.children[1]?.type).toBe('LOGICAL');
		}

		// `.prop` and `properties.prop` normalize to identical ASTs
		const dotShort = parseQuery('.status == "done" and ."Due Date" is not null');
		const explicitNs = parseQuery(
			'properties.status == "done" and properties."Due Date" is not null',
		);
		expect(dotShort.ast).not.toBeNull();
		expect(explicitNs.ast).not.toBeNull();
		expect(normalizeAST(dotShort.ast!)).toEqual(normalizeAST(explicitNs.ast!));
	});

	it('parses classifier selectors .(<Classifier>) and properties.(<Classifier>) including multi-line and wildcards', () => {
		const cls = parseQuery(
			'.(Frodo >\n  (Inciting Incident | Hero Moment)) contains "Ring" and .(* > Climax)',
		);
		expect(cls.diagnostics).toEqual([]);
		expect(cls.ast?.type).toBe('LOGICAL');

		// Rejects leading empty key `.( > X)` in Pass 1
		const leadingEmpty = parseQuery('.( > Inciting Incident)');
		expect(leadingEmpty.ast).toBeNull();
		expect(leadingEmpty.diagnostics).toEqual([
			expect.objectContaining({
				code: 'SYNTAX_ERROR',
				issue: expect.stringContaining('Leading ">"') as unknown as string,
			}),
		]);
	});

	it('parses all 2-valued epistemic postfix operators', () => {
		for (const kw of ['null', 'present', 'missing', 'valid', 'invalid'] as const) {
			for (const neg of [false, true]) {
				const q = `.score is ${neg ? 'not ' : ''}${kw}`;
				const parsed = parseQuery(q);
				expect(parsed.diagnostics).toEqual([]);
				const node = parsed.ast as PredicateNode;
				expect(node.predicate).toMatchObject({
					kind: 'epistemic',
					subject: { kind: 'property', key: 'score' },
					state: kw,
					negated: neg,
				});
			}
		}
	});

	it('parses correlated collection blocks and dot projections across all 6 object collections', () => {
		const q = [
			'headings { level <= 2 and text contains "Overview" }',
			'tasks { #urgent and status == "todo" and due <= @today }',
			'links { source == "inline" and target contains "Goal" }',
			'embeds { path is not null }',
			'blocks { id == "summary" }',
			'backlinks { count >= 2 and origin contains "Intro" }',
			'tasks.status == "todo"',
		].join(' and ');

		const res = parseQuery(q);
		expect(res.diagnostics).toEqual([]);
		expect(res.ast?.type).toBe('LOGICAL');
	});

	it('parses search(...) phrases, inline #tags, near:, fuzzy:, and wildcard diagnostics', () => {
		const ok = parseQuery(
			'search("synaptic plasticity", "neuro*", #brain/ltp, near: 8, fuzzy: true)',
		);
		expect(ok.diagnostics).toEqual([]);
		const node = ok.ast as SearchProseNode;
		expect(node.type).toBe('SEARCH_PROSE');
		expect(node.near).toBe(8);
		expect(node.fuzzy).toBe(true);
		expect(node.items).toHaveLength(3);

		const explicitFalse = parseQuery('search("neuro*", fuzzy: false)');
		expect(explicitFalse.diagnostics).toEqual([]);
		expect((explicitFalse.ast as SearchProseNode).fuzzy).toBe(false);

		// Redundant `**` collapses with HINT_REDUNDANT_PREFIX_WILDCARD
		const hintRes = parseQuery('search("neuro**")');
		expect(hintRes.ast).not.toBeNull();
		expect(hintRes.diagnostics.map((d) => d.code)).toEqual(['HINT_REDUNDANT_PREFIX_WILDCARD']);

		// Prefix-only with fuzzy: true emits WARN_FUZZY_ON_PREFIX_ONLY
		const warnRes = parseQuery('search("neuro*", fuzzy: true)');
		expect(warnRes.ast).not.toBeNull();
		expect(warnRes.diagnostics.map((d) => d.code)).toEqual(['WARN_FUZZY_ON_PREFIX_ONLY']);

		// Bare `fuzzy` and `fuzzy: null` emit targeted fix-it hints
		const bareFuzzyRes = parseQuery('search("ending", fuzzy)');
		expect(bareFuzzyRes.ast).toBeNull();
		expect(bareFuzzyRes.diagnostics[0]?.code).toBe('SYNTAX_ERROR');
		expect(bareFuzzyRes.diagnostics[0]?.hint).toContain('fuzzy: true');

		const nullFuzzyRes = parseQuery('search("ending", fuzzy: null)');
		expect(nullFuzzyRes.ast).toBeNull();
		expect(nullFuzzyRes.diagnostics[0]?.issue).toContain(
			'"fuzzy:" expects true or false (got "null")',
		);

		const nullNearRes = parseQuery('search("ending", near: null)');
		expect(nullNearRes.ast).toBeNull();
		expect(nullNearRes.diagnostics[0]?.issue).toContain(
			'"near:" expects an integer >= 1 (got "null")',
		);

		// Leading `*`, interior `*`, short `<2` stem, numeric `fuzzy:`, and missing phrase emit SYNTAX_ERROR
		for (const bad of [
			'search("*italics*")',
			'search("**bold**")',
			'search("con*solidat")',
			'search("*")',
			'search("c*")',
			'search(#onlytag)',
			'search("ok", near: 0)',
			'search("ok", near)',
			'search("ok", fuzzy: 0)',
			'search("ok", fuzzy: 1)',
			'search("ok", fuzzy: 2)',
			'search("ok", fuzzy: 3)',
			'search("ok", fuzzy)',
			'search(unquoted)',
		]) {
			const r = parseQuery(bad);
			expect(r.ast, bad).toBeNull();
			expect(
				r.diagnostics.some((d) => d.code === 'SYNTAX_ERROR'),
				bad,
			).toBe(true);
		}
	});

	it('parses graph arrows on links, embeds, backlinks, .prop, and .(Classifier) and supports .this/.query property keys', () => {
		const res = parseQuery(
			'links ->1..3 { #goal } and .up ->* query.goals and .(up > primary) <- this',
		);
		expect(res.diagnostics).toEqual([]);
		expect(res.ast?.type).toBe('LOGICAL');

		// User frontmatter properties literally named `this` or `query` remain accessible via `.this`/`.query` and `properties.this`/`properties.query`
		const dotProp = parseQuery('.this == "custom" and .query == "saved"');
		const explicitProp = parseQuery(
			'properties.this == "custom" and properties.query == "saved"',
		);
		expect(dotProp.diagnostics).toEqual([]);
		expect(explicitProp.diagnostics).toEqual([]);
		expect(normalizeAST(dotProp.ast!)).toEqual(normalizeAST(explicitProp.ast!));

		// Relative `@this*` temporal literals stay intact
		for (const anchor of ['@thisday', '@thisweek', '@thismonth', '@thisquarter', '@thisyear']) {
			const temporal = parseQuery(`.due == ${anchor}`);
			expect(temporal.diagnostics, anchor).toEqual([]);
			expect(temporal.ast).not.toBeNull();
		}
	});

	it('emits actionable migration diagnostics for retired legacy syntax and enforces length/depth caps', () => {
		const legacyCases: Array<[string, string]> = [
			['#a AND #b', 'lowercase "and"'],
			['NOT #a', 'lowercase "not"'],
			['!#a', 'not ...'],
			['[status: done]', '.prop == value'],
			['tag:work', '#tag'],
			['ext:md', 'file.extension'],
			['.status = "done"', '=='],
			['.status == nil', 'null'],
			['.status is nil', 'is null'],
			['.status == done', 'quotes'],
			['file.ext == "md"', 'file.extension'],
			['file.ctime >= @today', 'file.created'],
			['file.mtime >= @today', 'file.modified'],
			['tasks.scheduled <= @today', 'tasks.planned'],
			['tasks.start <= @today', 'tasks.planned'],
			['tasks.repeat is not null', 'tasks.recurrence'],
			['tasks.completed >= @thisweek', 'tasks.ended'],
			['tasks { scheduled <= @today }', 'planned'],
			['tasks { start <= @today }', 'started'],
			['tasks { repeat contains "week" }', 'recurrence'],
			['tasks { completed > due }', 'ended'],
			['tasks { due < completed }', 'ended'],
			['links -> @this', "Use 'this' instead of '@this'"],
			['.tags == @this.tags', "Use 'this' instead of '@this'"],
			['links -> @query.goals', "Use 'query.<name>' instead of '@query.<name>'"],
			[
				'.priority == @query.goals.properties.priority',
				"Use 'query.<name>' instead of '@query.<name>'",
			],
		];

		for (const [legacyQuery, expectedHintSubstring] of legacyCases) {
			const res = parseQuery(legacyQuery);
			expect(res.ast, legacyQuery).toBeNull();
			expect(
				res.diagnostics.some(
					(d) =>
						d.severity === 'error' &&
						((d.hint ?? '').includes(expectedHintSubstring) ||
							d.issue.includes(expectedHintSubstring)),
				),
				`Expected hint "${expectedHintSubstring}" for ${legacyQuery}, got ${JSON.stringify(res.diagnostics)}`,
			).toBe(true);
		}

		expect(parseQuery('#a '.repeat(MAX_QUERY_LENGTH)).ast).toBeNull();
		expect(parseQuery(`${'not '.repeat(MAX_SYNTACTIC_DEPTH + 1)}#a`).ast).toBeNull();
	});

	it('parses 6-level arithmetic/temporal precedence, contextual / division vs regex, and guards unspaced "-" and standalone leaves', () => {
		// Contextual `/` lexes as division after operands/parens even with two slashes on the same line
		const twoDivs = parseQuery('(.done / .total) + (.extra / .cap) >= 1');
		expect(twoDivs.diagnostics).toEqual([]);
		expect(twoDivs.ast).not.toBeNull();

		// Precedence: `* / %` > `+ -` > `CompOp` > `not` > `and` > `or`, left-associative
		const prec = parseQuery('not .a + .b * 2 == 10 - 3 - 1 and @today == .window or #inbox');
		expect(prec.diagnostics).toEqual([]);
		expect(prec.ast?.type).toBe('LOGICAL');

		// Regex still lexes immediately after `matches` (and `==` for operator-misuse diagnostics)
		const rxOk = parseQuery('.title matches /^Phase\\s+2/i');
		expect(rxOk.diagnostics).toEqual([]);
		expect(rxOk.ast).not.toBeNull();

		// Unspaced binary `-` footgun guard
		for (const unspaced of ['.score -5 > 0', '.due -7d >= @today', '.(score)-5 > 0']) {
			const bad = parseQuery(unspaced);
			expect(bad.ast, unspaced).toBeNull();
			expect(bad.diagnostics[0]?.code).toBe('SYNTAX_ERROR');
			expect(bad.diagnostics[0]?.hint).toContain('Surround binary "-" with spaces');
		}

		// Standalone leaf guard
		for (const standalone of [
			'42',
			'"note"',
			'@today + 7d',
			'.score + 5',
			'(.done / .total)',
		]) {
			const bad = parseQuery(standalone);
			expect(bad.ast, standalone).toBeNull();
			expect(bad.diagnostics[0]?.code).toBe('SYNTAX_ERROR');
		}

		// Chained comparisons rejected
		const chained = parseQuery('1 < .score < 10');
		expect(chained.ast).toBeNull();
		expect(chained.diagnostics[0]?.code).toBe('SYNTAX_ERROR');
		expect(chained.diagnostics[0]?.hint).toContain('and');
	});
});
