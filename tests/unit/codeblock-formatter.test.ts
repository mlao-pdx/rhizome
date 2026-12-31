import { initEngineConfig, parseFlatInlineArrayLiteral, parseQuery } from '@core/search';
import {
	analyzeRhizomeCodeBlock,
	formatRhizomeCodeblock,
	parseRhizomeTemplatePass1ForAnalysis,
	resolvePass1QuickFixSpecs,
} from '@core/templates';
import { describe, expect, it } from 'vitest';

describe('Stage 5.6f — Array trailing-comma retirement & leading boolean continuations', () => {
	it('rejects trailing commas before "]" across Query, Template, and Inline Array assessment while offering a Pass-1 quick-fix', () => {
		// 1. Query parser rejects trailing comma in [...]
		const qRes = parseQuery('.role in ["lead", "reviewer",]');
		expect(qRes.ast).toBeNull();
		expect(qRes.diagnostics.some((d) => d.severity === 'error')).toBe(true);

		// 2. Template Pass 1 rejects trailing comma in [...] and offers "Remove trailing comma" quick-fix
		const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
		if (!cfgRes.ok) throw new Error('Expected valid engine config');
		const cfg = cfgRes.config;
		const blockSource = '{{ ["alpha", "beta", ] | join: ", " }}';
		const analysis = analyzeRhizomeCodeBlock(blockSource, cfg, 0);
		expect(analysis.diagnostics.some((d) => d.severity === 'error')).toBe(true);
		const errDiag = analysis.diagnostics.find((d) => d.severity === 'error')!;
		const fixes = resolvePass1QuickFixSpecs(errDiag, blockSource, 0);
		expect(fixes).toEqual([
			expect.objectContaining({
				name: 'Remove trailing comma',
			}),
		]);
		const fixedSource =
			blockSource.slice(0, fixes[0]!.from) +
			fixes[0]!.insert +
			blockSource.slice(fixes[0]!.to);
		expect(analyzeRhizomeCodeBlock(fixedSource, cfg, 0).diagnostics).toEqual([]);

		// 3. Inline property flat array assessment rejects trailing comma (falls back to null)
		expect(parseFlatInlineArrayLiteral('[1, 2,]')).toBeNull();
		expect(parseFlatInlineArrayLiteral('[ 1 , 2 , ]')).toBeNull();
		expect(parseFlatInlineArrayLiteral('[1, 2]')).toEqual([1, 2]);
	});

	it('allows leading "and" / "or" boolean continuation lines inside delimiter-free {% rhizome %} script blocks', () => {
		const src = [
			'{% rhizome',
			'  if .status == "active"',
			'    and .priority >= 3',
			'    or .pinned == true',
			'    echo "match"',
			'  endif',
			'%}',
		].join('\n');
		const parsed = parseRhizomeTemplatePass1ForAnalysis(src);
		expect(parsed.env.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
	});
});

describe('Stage 5.6f — Opinionated Rhizome codeblock formatter (formatRhizomeCodeblock)', () => {
	it('keeps outer Markdown prose, blank lines, and {% raw %}...{% endraw %} byte-for-byte untouched while formatting {{ ... }} and {% ... %}', () => {
		const input = [
			'# Project Summary',
			'',
			'',
			'Paragraph with   unusual   spaces.',
			'{% raw %}{{ unformatted|raw|pipeline }}{% endraw %}',
			'Count: {{this.words|default:0|number}} words.',
			'',
		].join('\n');

		const res = formatRhizomeCodeblock(input);
		expect(res.ok).toBe(true);
		expect(res.changed).toBe(true);
		expect(res.formatted).toBe(
			[
				'# Project Summary',
				'',
				'',
				'Paragraph with   unusual   spaces.',
				'{% raw %}{{ unformatted|raw|pipeline }}{% endraw %}',
				'Count: {{ this.words | default: 0 | number }} words.',
				'',
			].join('\n'),
		);
		// Minimal surgical edit touches only the {{ ... }} tag
		expect(res.edits).toHaveLength(1);
		expect(input.slice(res.edits[0]!.from, res.edits[0]!.to)).toBe(
			'{{this.words|default:0|number}}',
		);
	});

	it('keeps 1–2 simple scalar filters flat within 70 columns and expands 3+ stage pipelines with leading bullet pipes and dedented closers', () => {
		const shortFlat = formatRhizomeCodeblock('{{   .title|trim|upper  }}');
		expect(shortFlat.formatted).toBe('{{ .title | trim | upper }}');

		const threeStages = formatRhizomeCodeblock('{{ .title | trim | lower | slug }}');
		expect(threeStages.formatted).toBe(
			['{{ .title', '  | trim', '  | lower', '  | slug', '}}'].join('\n'),
		);

		const trimmedDelims = formatRhizomeCodeblock(
			'{{- query.notes | sort: .rank | reverse | first -}}',
		);
		expect(trimmedDelims.formatted).toBe(
			['{{- query.notes', '  | sort: .rank', '  | reverse', '  | first', '-}}'].join('\n'),
		);
	});

	it('formats shaping pipelines with trailing argument commas, nested (...) pipelines, and smart double quotes within 70 columns', () => {
		const dense =
			"{{ query.scenes | where: (.status ?!= 'cut' and .act in [1,2]) | group: .act, sum: .words as words, avg: (.tension|default:0) as tension | pick: name as Act, (words/1000|round:1|number:1) as 'Words (k)', (tension|round:2) as Tension | table: right: ['Words (k)', 'Tension'] }}";

		const res = formatRhizomeCodeblock(dense);
		expect(res.ok).toBe(true);
		expect(res.formatted).toBe(
			[
				'{{ query.scenes',
				'  | where: (.status ?!= "cut" and .act in [1, 2])',
				'  | group:',
				'    .act,',
				'    sum: .words as words,',
				'    avg: (.tension | default: 0) as tension',
				'  | pick:',
				'    name as Act,',
				'    (',
				'      words / 1000',
				'      | round: 1',
				'      | number: 1',
				'    ) as "Words (k)",',
				'    (tension | round: 2) as Tension',
				'  | table: right: ["Words (k)", "Tension"]',
				'}}',
			].join('\n'),
		);
		// 1-pass fixed-point idempotence
		expect(formatRhizomeCodeblock(res.formatted).changed).toBe(false);
		expect(formatRhizomeCodeblock(res.formatted).formatted).toBe(res.formatted);
	});

	it('preserves user-written single quotes when string contains double quotes, explicit parens, explicit as clauses, and canonical spacing on ranges/percents/classifiers/uncertain walls', () => {
		const src =
			'{{ (.score) | default: ~0 | 10, 20 , 50 | 100~ }} {% assign \'Say "hi"\' as greeting %} {{ this.(Frodo>Act 1) }} {{ (1..10) }} {{ 90% }} {{ a % b }}';
		const res = formatRhizomeCodeblock(src);
		expect(res.ok).toBe(true);
		expect(res.formatted).toBe(
			'{{ (.score) | default: ~0|10, 20, 50|100~ }} {% assign \'Say "hi"\' as greeting %} {{ this.(Frodo > Act 1) }} {{ (1..10) }} {{ 90% }} {{ a % b }}',
		);
	});

	it('never merges adjacent {% ... %} tags into {% rhizome %} and never merges consecutive assign statements inside {% rhizome %}', () => {
		const outerAdjacent = [
			'{%- assign 1 as a -%}',
			'{%- assign 2 as b -%}',
			'{{ a + b }}',
		].join('\n');
		const resOuter = formatRhizomeCodeblock(outerAdjacent);
		expect(resOuter.formatted).toBe(outerAdjacent);

		const scriptConsecutive = ['{% rhizome', '  assign 1 as a', '  assign 2 as b', '%}'].join(
			'\n',
		);
		const resScript = formatRhizomeCodeblock(scriptConsecutive);
		expect(resScript.formatted).toBe(scriptConsecutive);
	});

	it('formats {% rhizome %} script blocks with 2-space indentation, nested control/query blocks, # comments, and collapses 2+ blank lines to 1 without inventing blank lines', () => {
		const rawScript = [
			'{% rhizome',
			'',
			'    # Header comment',
			'\tquery scenes, cutoff: 100',
			'#scene   and   .act==1',
			'\tendquery',
			'',
			'',
			'',
			'\tassign (query.scenes|where:(.words>=1000)|sort:file.nnOrder|reverse) as bigScenes',
			'\tif bigScenes.size > 0',
			'\t\techo (bigScenes | first | wikilink)',
			'\tendif',
			'',
			'%}',
		].join('\n');

		const res = formatRhizomeCodeblock(rawScript);
		expect(res.ok).toBe(true);
		expect(res.formatted).toBe(
			[
				'{% rhizome',
				'  # Header comment',
				'  query scenes, cutoff: 100',
				'    #scene and .act == 1',
				'  endquery',
				'',
				'  assign (',
				'    query.scenes',
				'    | where: (.words >= 1000)',
				'    | sort: file.nnOrder',
				'    | reverse',
				'  ) as bigScenes',
				'  if bigScenes.size > 0',
				'    echo (bigScenes | first | wikilink)',
				'  endif',
				'%}',
			].join('\n'),
		);
	});

	it('formats {% query %} blocks into multi-line layout with leading bullet and/or, correlated {...} indentation, {% # %} comment preservation, and 2+ blank-line collapsing', () => {
		const rawQuery = [
			'{%- query urgent,cutoff:250 -%}',
			'',
			"#project and .status ?!= 'done' and tasks { not done and priority in ['highest','high'] and due <= @today + 7d }",
			'',
			'',
			'{% # Keep review items %}',
			'or #review',
			'',
			'{%- endquery -%}',
		].join('\n');

		const res = formatRhizomeCodeblock(rawQuery);
		expect(res.ok).toBe(true);
		expect(res.formatted).toBe(
			[
				'{%- query urgent, cutoff: 250 -%}',
				'  #project',
				'  and .status ?!= "done"',
				'  and tasks {',
				'    not done',
				'    and priority in ["highest", "high"]',
				'    and due <= @today + 7d',
				'  }',
				'',
				'  {% # Keep review items %}',
				'  or #review',
				'{%- endquery -%}',
			].join('\n'),
		);
	});

	it('supports onlyRange filtering for Tier-1 delimiter-exit formatting without mutating sibling unformatted tags', () => {
		const src = '{{ .a|upper }}\n{{ .b|lower }}';
		const firstEnd = src.indexOf('\n');
		const res = formatRhizomeCodeblock(src, { onlyRange: { from: 0, to: firstEnd } });
		expect(res.ok).toBe(true);
		expect(res.changed).toBe(true);
		expect(res.formatted).toBe('{{ .a | upper }}\n{{ .b|lower }}');
	});

	it('returns ok: false and leaves source completely untouched when Pass-1 diagnostics exist', () => {
		const broken = '{{ .title | unknown_filter_xyz }}';
		const res = formatRhizomeCodeblock(broken);
		expect(res.ok).toBe(false);
		expect(res.changed).toBe(false);
		expect(res.formatted).toBe(broken);
		expect(res.edits).toEqual([]);
	});

	it('converges in 1 pass when {% rhizome %} follows an inline multi-line {{ ... }} tag on the same line without a separating newline', () => {
		const counterexample =
			'# Heading 1\n\n{{ this.title \n  }}{% rhizome\n\n\t# Leading comment\n\tassign (0) as alpha\n\tif alpha is not null\n\t\techo (alpha | default: "ok")\n\tendif\n\n%}# Heading 1\n\n';
		const pass1 = formatRhizomeCodeblock(counterexample);
		expect(pass1.ok).toBe(true);
		const pass2 = formatRhizomeCodeblock(pass1.formatted);
		expect(pass2.ok).toBe(true);
		expect(pass2.changed).toBe(false);
		expect(pass2.formatted).toBe(pass1.formatted);
	});

	it('formats array literals of bare identifiers ([s1, s2, ...]) and complex multi-section forecast scripts without misclassifying leading "[" as a property subscript', () => {
		const forecastBlock = [
			'{%- query completed -%}',
			'  #chapter and #completed',
			'{%- endquery -%}',
			'{%- rhizome',
			'  import book',
			'',
			'  # Measure completed chapters',
			'  assign (query.completed',
			'    | sort: .chapter asc',
			'    | content: "*" as body,',
			'      exclude: ["title", "comments", "properties"]',
			'    | pick: (@item | wikilink) as Chapter, .pov as POV,',
			'     (body',
			'     | words | size)',
			'     as words',
			'  ) as history',
			'',
			'  for ch in (1..(book.remainingChapters - 2))',
			'    assign (cut2Words + (history | estimate: words | default: ~90, 140, 210~)) as cut2Words',
			'  endfor',
			'',
			'  assign "Baseline" as s1.plan, finishDate as s1.finish',
			'  assign [s1, s2, s3, s4, s5] as scenarios',
			'-%}',
			'',
			'{{ finishDate',
			'\t| plot:',
			'\t\ttarget: book.editorDeadline,',
			'\t\ttitle: (',
			'\t\t\t"Manuscript completion vs. "',
			'\t\t\t| append: (book.editorDeadline | date: "long")',
			'\t\t\t| append: " editor deadline"',
			'\t\t),',
			'\t\texplain: true',
			'}}',
		].join('\n');

		const res = formatRhizomeCodeblock(forecastBlock, {
			sourcePath: 'Planning/Manuscript Forecast.md',
		});
		expect(res.ok).toBe(true);
		expect(res.changed).toBe(true);
		expect(res.formatted).toContain('  assign [s1, s2, s3, s4, s5] as scenarios');
		expect(res.formatted).not.toContain('\t| plot:');
		expect(res.formatted).toContain('  | plot:');

		// 1-pass fixed-point idempotence
		const pass2 = formatRhizomeCodeblock(res.formatted, {
			sourcePath: 'Planning/Manuscript Forecast.md',
		});
		expect(pass2.ok).toBe(true);
		expect(pass2.changed).toBe(false);
	});
});
