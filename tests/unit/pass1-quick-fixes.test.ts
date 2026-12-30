import type { Diagnostic } from '@codemirror/lint';
import { EditorState, Text, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { buildRhizomeLintDiagnostics } from '../../src/adapters/codemirror/rhizome-lint';
import { initEngineConfig } from '../../src/core/search';
import {
	analyzeRhizomeCodeBlock,
	type PartialOrLayoutParamContract,
	resolvePass1QuickFixSpecs,
} from '../../src/core/templates';

const PINNED_REF_MS = Date.parse('2026-10-22T15:30:00.000Z');
const cfgRes = initEngineConfig({
	timeZone: 'UTC',
	propertyTypes: {
		due: 'date',
		score: 'number',
		status: 'text',
	},
});
if (!cfgRes.ok) throw new Error('Expected valid engine config');
const ENGINE_CONFIG = cfgRes.config;

function applyQuickFixInDoc(
	docText: string,
	actionPredicate: (actionName: string, diag: Diagnostic) => boolean,
	contracts?: ReadonlyMap<string, PartialOrLayoutParamContract | null>,
): { readonly actionNames: readonly string[]; readonly updatedDoc: string } {
	const doc = Text.of(docText.split('\n'));
	const diagnostics = buildRhizomeLintDiagnostics(doc, (source, fromPath) =>
		analyzeRhizomeCodeBlock(source, ENGINE_CONFIG, PINNED_REF_MS, null, {
			fromPath,
			...(contracts
				? {
						resolveTargetContract: (_kind, rawTarget) => {
							const found = contracts.get(rawTarget);
							return found
								? { status: 'found', contract: found }
								: { status: 'missing', expectedPath: rawTarget };
						},
					}
				: {}),
		}),
	);

	const allActionNames = diagnostics.flatMap((d) => (d.actions ?? []).map((a) => a.name));
	for (const diag of diagnostics) {
		for (const action of diag.actions ?? []) {
			if (actionPredicate(action.name, diag)) {
				let state = EditorState.create({ doc: docText });
				const fakeView = {
					get state() {
						return state;
					},
					dispatch: (...specs: readonly TransactionSpec[]) => {
						state = state.update(...specs).state;
					},
				} as unknown as EditorView;
				action.apply(fakeView, diag.from, diag.to);
				return { actionNames: allActionNames, updatedDoc: state.doc.toString() };
			}
		}
	}
	throw new Error(
		`No matching quick-fix action found. Diagnostics: ${JSON.stringify(
			diagnostics.map((d) => ({
				message: d.message,
				from: d.from,
				to: d.to,
				actions: d.actions?.map((a) => a.name) ?? [],
			})),
		)}`,
	);
}

describe('Pass-1 @codemirror/lint Diagnostic.actions quick-fixes (§4.2)', () => {
	it('exposes resolvePass1QuickFixSpecs directly for pure @core diagnostic rewrites', () => {
		const analysis = analyzeRhizomeCodeBlock(
			'{{ @this.file.basename }}',
			ENGINE_CONFIG,
			PINNED_REF_MS,
		);
		expect(analysis.diagnostics.length).toBeGreaterThan(0);
		const specs = resolvePass1QuickFixSpecs(
			analysis.diagnostics[0]!,
			'{{ @this.file.basename }}',
		);
		expect(specs).toEqual([
			{
				name: "Replace with 'this'",
				from: 3,
				to: 8,
				insert: 'this',
			},
		]);
	});

	it('rewrites retired @this, @query.<name>, file.order, file.words/sentences/paragraphs, and file.ext/ctime/mtime across Query, Template, and Inline `◊`', () => {
		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% query q %}\n.owner == @this.file.basename\n{% endquery %}\n```',
				(n) => n === "Replace with 'this'",
			).updatedDoc,
		).toBe('```rhizome\n{% query q %}\n.owner == this.file.basename\n{% endquery %}\n```');

		expect(
			applyQuickFixInDoc(
				'Lead `◊ @this.file.basename` end',
				(n) => n === "Replace with 'this'",
			).updatedDoc,
		).toBe('Lead `◊ this.file.basename` end');

		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% query q1 %}\n#tag\n{% endquery %}\n{{ @query.q1 | size }}\n```',
				(n) => n === "Replace with 'query.q1'",
			).updatedDoc,
		).toBe('```rhizome\n{% query q1 %}\n#tag\n{% endquery %}\n{{ query.q1 | size }}\n```');

		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% query q %}\nfile.order <= 5\n{% endquery %}\n```',
				(n) => n === "Replace with 'file.nnOrder'",
			).updatedDoc,
		).toBe('```rhizome\n{% query q %}\nfile.nnOrder <= 5\n{% endquery %}\n```');

		expect(
			applyQuickFixInDoc(
				'```rhizome\n{{ this.file.order }}\n```',
				(n) => n === "Replace with 'file.nnOrder'",
			).updatedDoc,
		).toBe('```rhizome\n{{ this.file.nnOrder }}\n```');

		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% query q %}\nfile.wordCount > 100\n{% endquery %}\n```',
				(n) => n === "Replace with 'prose.words'",
			).updatedDoc,
		).toBe('```rhizome\n{% query q %}\nprose.words > 100\n{% endquery %}\n```');

		expect(
			applyQuickFixInDoc(
				'Count: `◊ this.file.sentences`',
				(n) => n === "Replace with 'prose.sentences'",
			).updatedDoc,
		).toBe('Count: `◊ this.prose.sentences`');

		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% query q %}\nfile.ext == "md"\n{% endquery %}\n```',
				(n) => n === "Replace with 'file.extension'",
			).updatedDoc,
		).toBe('```rhizome\n{% query q %}\nfile.extension == "md"\n{% endquery %}\n```');
	});

	it('rewrites single =, uppercase AND/OR/NOT, nil, unspaced +/- & @today-7d, and .( > X) classifier selectors', () => {
		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% query q %}\n.status = "done"\n{% endquery %}\n```',
				(n) => n === "Replace with '=='",
			).updatedDoc,
		).toBe('```rhizome\n{% query q %}\n.status == "done"\n{% endquery %}\n```');

		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% query q %}\n#a AND NOT #b\n{% endquery %}\n```',
				(n) => n === 'Lowercase operator',
			).updatedDoc,
		).toBe('```rhizome\n{% query q %}\n#a and NOT #b\n{% endquery %}\n```');

		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% if this.properties.x == nil %}empty{% endif %}\n```',
				(n) => n === "Replace with 'null'",
			).updatedDoc,
		).toBe('```rhizome\n{% if this.properties.x == null %}empty{% endif %}\n```');

		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% query q %}\n.due >= @today-7d\n{% endquery %}\n```',
				(n) => n.startsWith('Add spaces around'),
			).updatedDoc,
		).toBe('```rhizome\n{% query q %}\n.due >= @today - 7d\n{% endquery %}\n```');

		expect(
			applyQuickFixInDoc('```rhizome\n{{ 10+5 }}\n```', (n) =>
				n.startsWith('Add spaces around'),
			).updatedDoc,
		).toBe('```rhizome\n{{ 10 + 5 }}\n```');

		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% query q %}\n.( > Act1) == "active"\n{% endquery %}\n```',
				(n) => n === "Insert wildcard '*'",
			).updatedDoc,
		).toBe('```rhizome\n{% query q %}\n.(* > Act1) == "active"\n{% endquery %}\n```');
	});

	it('rewrites ?== null, static grain-mismatched ==, and contradictory/redundant null-check combinations', () => {
		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% query q %}\n.status ?== null\n{% endquery %}\n```',
				(n) => n === "Replace with 'is null'",
			).updatedDoc,
		).toBe('```rhizome\n{% query q %}\n.status is null\n{% endquery %}\n```');

		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% if .status ?!= null %}ok{% endif %}\n```',
				(n) => n === "Replace with 'is not null'",
			).updatedDoc,
		).toBe('```rhizome\n{% if .status is not null %}ok{% endif %}\n```');

		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% query q %}\nfile.created == @today\n{% endquery %}\n```',
				(n) => n === "Replace '==' with 'in'",
			).updatedDoc,
		).toBe('```rhizome\n{% query q %}\nfile.created in @today\n{% endquery %}\n```');

		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% query q %}\n.status != "done" and .status is null\n{% endquery %}\n```',
				(n) => n.includes('?!='),
			).updatedDoc,
		).toBe('```rhizome\n{% query q %}\n.status ?!= "done"\n{% endquery %}\n```');
	});

	it('rewrites quoted filter property paths, legacy assign/render/layout bindings, retired unless/comment tags, retired filters, and UNEXPECTED_RENDER_PARAM_WARNING typos', () => {
		expect(
			applyQuickFixInDoc(
				'```rhizome\n{{ items | sort: "due" }}\n```',
				(n) => n === 'Remove quotes',
			).updatedDoc,
		).toBe('```rhizome\n{{ items | sort: .due }}\n```');

		expect(
			applyQuickFixInDoc('```rhizome\n{% assign count = items | size %}\n```', (n) =>
				n.startsWith('Convert to'),
			).updatedDoc,
		).toBe('```rhizome\n{% assign (items | size) as count %}\n```');

		expect(
			applyQuickFixInDoc('```rhizome\n{% assign title = this.title %}\n```', (n) =>
				n.startsWith('Convert to'),
			).updatedDoc,
		).toBe('```rhizome\n{% assign this.title %}\n```');

		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% render "card", item: note, mode: "compact" %}\n```',
				(n) => n.startsWith('Convert to'),
			).updatedDoc,
		).toBe('```rhizome\n{% render "card", note as item, "compact" as mode %}\n```');

		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% unless this.done %}Pending{% endunless %}\n```',
				(n) => n === "Convert to 'if not'",
			).updatedDoc,
		).toBe('```rhizome\n{% if not (this.done) %}Pending{% endif %}\n```');

		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% comment %}draft note{% endcomment %}\n```',
				(n) => n === "Convert to '{% # ... %}'",
			).updatedDoc,
		).toBe('```rhizome\n{% # draft note %}\n```');

		expect(
			applyQuickFixInDoc(
				'```rhizome\n{{ this | body }}\n```',
				(n) => n === "Replace with '| content'",
			).updatedDoc,
		).toBe('```rhizome\n{{ this | content }}\n```');

		expect(
			applyQuickFixInDoc(
				'```rhizome\n{{ items | compact }}\n```',
				(n) => n === "Replace with '| where: (@item is not null)'",
			).updatedDoc,
		).toBe('```rhizome\n{{ items | where: (@item is not null) }}\n```');

		expect(
			applyQuickFixInDoc(
				'```rhizome\n{{ "old" | strikethrough }}\n```',
				(n) => n === "Replace with '| strike'",
			).updatedDoc,
		).toBe('```rhizome\n{{ "old" | strike }}\n```');

		expect(
			applyQuickFixInDoc(
				'```rhizome\n{{ this | wikilink: embed: true }}\n```',
				(n) => n === "Convert to '| embed'",
			).updatedDoc,
		).toBe('```rhizome\n{{ this | embed }}\n```');

		const contracts = new Map<string, PartialOrLayoutParamContract | null>([
			[
				'card',
				{
					resolvedFile: 'Rhizome/partials/card.md',
					kind: 'partial',
					mockedPaths: [['item'], ['showStatus']],
					mockHints: [],
					usedPaths: [['item'], ['showStatus']],
					unguardedPaths: [['item']],
					requiredPaths: [['item']],
					blockSlots: [],
					inputPaths: [],
				},
			],
		]);
		const typoFix = applyQuickFixInDoc(
			'```rhizome\n{% render "card", note as itm %}\n```',
			(n) => n === "Change to 'as item'",
			contracts,
		);
		expect(typoFix.updatedDoc).toBe('```rhizome\n{% render "card", note as item %}\n```');

		const removeUnused = applyQuickFixInDoc(
			'```rhizome\n{% render "card", note as item, 123 as totallyExtra %}\n```',
			(n) => n === "Remove unused 'totallyExtra'",
			contracts,
		);
		expect(removeUnused.updatedDoc).toBe('```rhizome\n{% render "card", note as item %}\n```');
	});

	it('handles review edge cases cleanly: escaped quotes/adjacent quotes, unrelated null clauses, RHS !=?, LHS null, contains grain, keyword strict ops, ~...~ args, %/raw in unless, and %} in comment (#3-#10)', () => {
		// #3: adjacent closing quote before `=` and escaped backslash before closing quote
		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% query q %}\n"done"=.status\n{% endquery %}\n```',
				(n) => n === "Replace with '=='",
			).updatedDoc,
		).toBe('```rhizome\n{% query q %}\n"done"==.status\n{% endquery %}\n```');

		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% if "C:\\\\" == nil %}ok{% endif %}\n```',
				(n) => n === "Replace with 'null'",
			).updatedDoc,
		).toBe('```rhizome\n{% if "C:\\\\" == null %}ok{% endif %}\n```');

		// #4: preserve unrelated `.score is null` clause, and place `?` on RHS for `"done" != .status`
		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% query q %}\n.status != "done" and .score is null\n{% endquery %}\n```',
				(n) => n.includes('?!='),
			).updatedDoc,
		).toBe(
			'```rhizome\n{% query q %}\n.status ?!= "done" and .score is null\n{% endquery %}\n```',
		);

		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% query q %}\n"done" != .status\n{% endquery %}\n```',
				(n) => n.includes('!=?'),
			).updatedDoc,
		).toBe('```rhizome\n{% query q %}\n"done" !=? .status\n{% endquery %}\n```');

		// #5: LHS `null ?== .status`
		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% query q %}\nnull ?== .status\n{% endquery %}\n```',
				(n) => n === "Replace with 'is null'",
			).updatedDoc,
		).toBe('```rhizome\n{% query q %}\n.status is null\n{% endquery %}\n```');

		// #6: Coarser LHS `@thismonth == file.created` -> `contains`
		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% query q %}\n@thismonth == file.created\n{% endquery %}\n```',
				(n) => n === "Replace '==' with 'contains'",
			).updatedDoc,
		).toBe('```rhizome\n{% query q %}\n@thismonth contains file.created\n{% endquery %}\n```');

		// #7: Redundant nullable keyword operator `[1, 2] contains? 1` -> `contains`
		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% query q %}\n[1, 2] contains? 1\n{% endquery %}\n```',
				(n) => n === "Replace with 'contains'",
			).updatedDoc,
		).toBe('```rhizome\n{% query q %}\n[1, 2] contains 1\n{% endquery %}\n```');

		// #8: `~10, 20~` uncertain literal comma inside legacy `render` binding
		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% render "card", est: ~10, 20~ %}\n```',
				(n) => n === "Convert to 'v as k'",
			).updatedDoc,
		).toBe('```rhizome\n{% render "card", ~10, 20~ as est %}\n```');

		// #9: `%` in nested `unless` condition and `{% endunless %}` inside `{% raw %}`
		expect(
			applyQuickFixInDoc(
				'```rhizome\n{% unless .score >= 50% %}{% raw %}{% endunless %}{% endraw %}{% endunless %}\n```',
				(n) => n === "Convert to 'if not'",
			).updatedDoc,
		).toBe(
			'```rhizome\n{% if not (.score >= 50%) %}{% raw %}{% endunless %}{% endraw %}{% endif %}\n```',
		);

		// #10: `{% comment %}` containing inner `%}` must not emit a broken `{% # ... %}` quick-fix
		const unsafeCommentDoc = Text.of(
			'```rhizome\n{% comment %}{% if x %}body{% endif %}{% endcomment %}\n```'.split('\n'),
		);
		const unsafeDiags = buildRhizomeLintDiagnostics(unsafeCommentDoc, (src, fromPath) =>
			analyzeRhizomeCodeBlock(src, ENGINE_CONFIG, PINNED_REF_MS, null, { fromPath }),
		);
		const unsafeActions = unsafeDiags.flatMap((d) => (d.actions ?? []).map((a) => a.name));
		expect(unsafeActions).not.toContain("Convert to '{% # ... %}'");
	});
});
