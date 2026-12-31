import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	formatRhizomeCodeblock,
	parseRhizomeTemplatePass1ForAnalysis,
	renderRhizomeTemplate,
} from '../../src/core/templates';
import { assertProperty } from '../support/assertProperty';

const arbWs = fc.constantFrom(' ', '  ', '   ', '\t', '\n', ' \n  ');

const arbOuterProse = fc.constantFrom(
	'# Heading 1\n\n',
	'Plain prose with   three   spaces.\n',
	'\n\n\n',
	'- Bullet one\n- Bullet two\n\n',
	'{% raw %}{{ keep|raw|spacing }}   {% assign x = 1 %}{% endraw %}\n',
	'',
);

const arbStringVal = fc.constantFrom(
	'"alpha"',
	"'beta'",
	'\'Say "hello"\'',
	'"It\'s fine"',
	'"2026-05-01"',
);

const arbScalarLeaf = fc.oneof(
	fc.constantFrom(
		'this.title',
		'.status',
		'.words',
		'this.(Frodo>Act 1)',
		'~0 | 10, 20 , 50 | 100~',
		'~45%~',
		'(1..10)',
		'90%',
		'@today + 7d',
		'[s1, s2, s3]',
	),
	arbStringVal,
	fc.integer({ min: 0, max: 500 }).map(String),
	fc
		.tuple(fc.integer({ min: 1, max: 20 }), fc.integer({ min: 21, max: 50 }))
		.map(([a, b]) => `[${a}, ${b}]`),
);

const arbScalarFilter = fc.constantFrom(
	'default: 0',
	'trim',
	'upper',
	'lower',
	'slug',
	'round: 1',
	'number: 1',
	"replace: 'a', 'b'",
);

const arbPipelineExpr = fc
	.tuple(arbScalarLeaf, fc.array(arbScalarFilter, { minLength: 0, maxLength: 4 }), arbWs)
	.map(([head, filters, ws]) =>
		filters.length === 0 ? head : `${head}${filters.map((f) => `${ws}|${ws}${f}`).join('')}`,
	);

const arbOutputTag = fc
	.tuple(fc.boolean(), arbWs, arbPipelineExpr, arbWs, fc.boolean())
	.map(([lt, ws1, expr, ws2, rt]) => `{{${lt ? '-' : ''}${ws1}${expr}${ws2}${rt ? '-' : ''}}}`);

const arbQueryBlock = fc
	.tuple(
		fc.constantFrom('scenes', 'items', 'tasks_q'),
		fc.boolean(),
		fc.constantFrom(
			"#scene and .act == 1 and .status ?!= 'cut'",
			'#project or (#review and .priority >= 2)',
			'tasks { not done and due <= @today + 7d }',
			'#note\n\n\n{% # Keep active %}\nand .active == true',
		),
	)
	.map(
		([name, withCutoff, body]) =>
			`{% query ${name}${withCutoff ? ',cutoff:100' : ''} %}\n\n${body}\n\n{% endquery %}`,
	);

const arbRhizomeScript = fc
	.tuple(
		fc.constantFrom('alpha', 'beta', 'total'),
		arbPipelineExpr,
		fc.constantFrom('', '\n\n\n  # Mid-script note\n'),
	)
	.map(
		([v, expr, mid]) =>
			`{% rhizome\n\n\t# Leading comment\n\tassign (${expr}) as ${v}\n${mid}\tif ${v} is not null\n\t\techo (${v} | default: "ok")\n\tendif\n\n%}`,
	);

describe('Stage 5.6f — Codeblock Formatter Properties', () => {
	it('satisfies 1-pass fixed-point idempotence, Pass-1 validity, zero tab indentation, and exact outer-prose conservation', async () => {
		await assertProperty(
			'formatter/codeblock__idempotence-outer-invariance-and-two-space-indent',
			fc.property(
				arbOuterProse,
				arbOutputTag,
				arbOuterProse,
				fc.oneof(arbQueryBlock, arbRhizomeScript, arbOutputTag),
				arbOuterProse,
				(p1, block1, p2, block2, p3) => {
					const src = `${p1}${block1}${p2}${block2}${p3}`;
					const pass1 = formatRhizomeCodeblock(src);
					expect(pass1.ok).toBe(true);

					// 1. 1-pass fixed point (`format(format(x)) === format(x)`)
					const pass2 = formatRhizomeCodeblock(pass1.formatted);
					expect(pass2.ok).toBe(true);
					expect(pass2.changed).toBe(false);
					expect(pass2.formatted).toBe(pass1.formatted);
					expect(pass2.edits).toHaveLength(0);

					// 2. Outer prose segments p1, p2, p3 preserved byte-for-byte
					expect(pass1.formatted.startsWith(p1)).toBe(true);
					expect(pass1.formatted.endsWith(p3)).toBe(true);
					if (p2.length > 0) {
						expect(pass1.formatted.includes(p2)).toBe(true);
					}

					// 3. Formatted spans never emit tab indentation
					for (const edit of pass1.edits) {
						for (const ln of edit.insert.split('\n')) {
							expect(ln.startsWith('\t')).toBe(false);
						}
					}

					// 4. Clean Pass-1 re-parse with zero error diagnostics
					const reparsed = parseRhizomeTemplatePass1ForAnalysis(pass1.formatted);
					expect(reparsed.env.diagnostics.filter((d) => d.severity === 'error')).toEqual(
						[],
					);
				},
			),
		);
	});

	it('preserves exact Pass-2 rendered Markdown across deterministic scalar/collection pipelines and outer whitespace', async () => {
		await assertProperty(
			'formatter/codeblock__pass2-rendered-output-equivalence',
			fc.asyncProperty(
				arbOuterProse,
				fc.constantFrom(
					"{{ '  Hello World  '|trim|lower|slug }}",
					'{%- assign (10 + 20 | round) as total -%}{{ total * 2 | number }}',
					"{% rhizome\n\tassign ['b', 'a', 'c'] as items\n\techo (items | sort | join: ', ')\n%}",
					"{{ [1, 2, 3, 4] | where: (@item >= 2) | reverse | join: '-' }}",
				),
				arbOuterProse,
				async (pre, body, post) => {
					const src = `${pre}${body}${post}`;
					const formatted = formatRhizomeCodeblock(src);
					expect(formatted.ok).toBe(true);

					const [beforeRender, afterRender] = await Promise.all([
						renderRhizomeTemplate(src, {
							runtimeContext: { sourcePath: 'Notes/Host.md', isReactive: true },
							runQueries: async () => ({}),
						}),
						renderRhizomeTemplate(formatted.formatted, {
							runtimeContext: { sourcePath: 'Notes/Host.md', isReactive: true },
							runQueries: async () => ({}),
						}),
					]);

					expect(beforeRender.ok).toBe(true);
					expect(afterRender.ok).toBe(true);
					expect(afterRender.markdown).toBe(beforeRender.markdown);
				},
			),
		);
	});
});
