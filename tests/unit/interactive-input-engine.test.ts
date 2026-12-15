import { describe, expect, it, vi } from 'vitest';
import {
	analyzeRhizomeCodeBlock,
	formatCanonicalTargetPath,
	humanizeTargetPathLabel,
	pauseRenderLimit,
	renderRhizomeTemplate,
	TargetPathClaimRegistry,
	TemplateInputState,
	withPausedRenderLimit,
	type InteractiveInputPort,
	type MutableRenderTimeLimiter,
	type PromptFieldDescriptor,
	type PromptScalarValue,
	type SuggestRequestDescriptor,
} from '../../src/core/templates';
import { makeTestNote, TEST_ENGINE_CONFIG, TEST_REF_MS } from './template-input-state.arbitraries';

function makeNoopPort(overrides?: Partial<InteractiveInputPort>): InteractiveInputPort {
	return {
		promptFields:
			overrides?.promptFields ??
			((fields) => ({
				cancelled: false,
				values: fields.map((f) => f.defaultValue),
			})),
		suggestSingle:
			overrides?.suggestSingle ??
			((req) => ({
				cancelled: false,
				value: req.candidates[0]!,
			})),
		suggestMultiple:
			overrides?.suggestMultiple ??
			((req) => ({
				cancelled: false,
				values: req.candidates,
			})),
	};
}

describe('Chunk 4.1 — Interactive Input Engine ({% prompt %}, {% suggest %}, & {{ @input }})', () => {
	describe('humanizeTargetPathLabel & formatCanonicalTargetPath', () => {
		it('humanizes camelCase, snake_case, kebab-case, acronyms, and nested paths in sentence case', () => {
			expect(humanizeTargetPathLabel([])).toBe('');
			expect(humanizeTargetPathLabel(['title'])).toBe('Title');
			expect(humanizeTargetPathLabel(['dueDate'])).toBe('Due date');
			expect(humanizeTargetPathLabel(['project_status'])).toBe('Project status');
			expect(humanizeTargetPathLabel(['sprint-goal'])).toBe('Sprint goal');
			expect(humanizeTargetPathLabel(['sourceURL'])).toBe('Source URL');
			expect(humanizeTargetPathLabel(['author', 'firstName'])).toBe('Author → First name');

			expect(formatCanonicalTargetPath(['title'])).toBe('title');
			expect(formatCanonicalTargetPath(['author', 'firstName'])).toBe('author.firstName');
			expect(formatCanonicalTargetPath(['a', 'b.c'])).toBe('a."b.c"');
			expect(formatCanonicalTargetPath(['due date'])).toBe('"due date"');
		});
	});

	describe('Pass 1 argument validation (INVALID_PROMPT_TAG_ARGS & INVALID_SUGGEST_TAG_ARGS)', () => {
		it('rejects malformed {% prompt %} tags at Pass 1 with INVALID_PROMPT_TAG_ARGS', async () => {
			const invalidCases = [
				'{% prompt %}',
				'{% prompt email: "a@b.com" as addr %}',
				'{% prompt text: "Untitled" %}',
				'{% prompt 42 %}',
				'{% prompt date: @today %}',
				'{% prompt (x | trim) %}',
				'{% prompt text: "A" asc as title %}',
				'{% prompt text: "A" as title, number: 1 as title %}',
				'{% prompt text: "A" as meta, text: "B" as meta.author %}',
				'{% prompt text: "A" as meta.author, text: "B" as meta %}',
			];

			for (const src of invalidCases) {
				const res = await renderRhizomeTemplate(src, {
					runQueries: async () => ({}),
					runtimeContext: { trigger: 'newNote', inputPort: makeNoopPort() },
				});
				expect(res.ok, `Expected failure for: ${src}`).toBe(false);
				expect(res.diagnostics[0]?.code, `Diagnostic for: ${src}`).toBe(
					'INVALID_PROMPT_TAG_ARGS',
				);
			}
		});

		it('rejects dynamic Pass-2 colliding bracket keys in the same {% prompt %} tag', async () => {
			const src = [
				'{% assign k1 = "same" %}{% assign k2 = "same" %}',
				'{% prompt text: defaults[k1], number: defaults[k2] %}',
			].join('\n');
			const res = await renderRhizomeTemplate(src, {
				runQueries: async () => ({}),
				runtimeContext: { trigger: 'newNote', inputPort: makeNoopPort() },
			});
			expect(res.ok).toBe(false);
			expect(res.diagnostics[0]?.code).toBe('INVALID_PROMPT_TAG_ARGS');
		});

		it('rejects malformed {% suggest %} tags at Pass 1 with INVALID_SUGGEST_TAG_ARGS', async () => {
			const invalidCases = [
				'{% suggest %}',
				'{% suggest multiple: true %}',
				'{% suggest ["a", "b"] %}',
				'{% suggest (query.notes | where: (.open)) %}',
				'{% suggest query.notes asc as chosen %}',
				'{% suggest query.notes as chosen, limit: 5 %}',
				'{% suggest query.notes as chosen, multiple: true as flag %}',
				'{% suggest query.notes as chosen, multiple: "yes" %}',
				'{% suggest query.notes as chosen, multiple: 1 %}',
				'{% suggest query.notes as chosen, multiple: null %}',
				'{% suggest query.notes as chosen, multiple: @today %}',
				'{% suggest query.notes as chosen, multiple: [true] %}',
			];

			for (const src of invalidCases) {
				const res = await renderRhizomeTemplate(src, {
					runQueries: async () => ({}),
					runtimeContext: { trigger: 'newNote', inputPort: makeNoopPort() },
				});
				expect(res.ok, `Expected failure for: ${src}`).toBe(false);
				expect(res.diagnostics[0]?.code, `Diagnostic for: ${src}`).toBe(
					'INVALID_SUGGEST_TAG_ARGS',
				);
			}
		});

		it('rejects dynamic non-boolean multiple: expression at Pass 2 in {% suggest %}', async () => {
			const src = '{% assign m = "yes" %}{% suggest ["a", "b"] as pick, multiple: m %}';
			const res = await renderRhizomeTemplate(src, {
				runQueries: async () => ({}),
				runtimeContext: { trigger: 'newNote', inputPort: makeNoopPort() },
			});
			expect(res.ok).toBe(false);
			expect(res.diagnostics[0]?.code).toBe('TEMPLATE_RENDER_ERROR');
		});
	});

	describe('Pass 1 direct, indirect, diamond, and layout-block loop rejections (INTERACTIVE_TAG_IN_LOOP_ERROR)', () => {
		it('rejects direct {% for %} and {% rhizome %} for loops in both renderRhizomeTemplate and CM6 analyzeRhizomeCodeBlock', async () => {
			const directForPrompt = '{% for x in [1, 2] %}{% prompt text: "" as v %}{% endfor %}';
			const directForSuggest = '{% for x in [1, 2] %}{% suggest [1, 2] as v %}{% endfor %}';
			const scriptForPrompt = [
				'{% rhizome',
				'  for x in [1, 2]',
				'    prompt text: "" as v',
				'  endfor',
				'%}',
			].join('\n');

			for (const src of [directForPrompt, directForSuggest, scriptForPrompt]) {
				const analysis = analyzeRhizomeCodeBlock(src, TEST_ENGINE_CONFIG, TEST_REF_MS);
				expect(
					analysis.diagnostics.some((d) => d.code === 'INTERACTIVE_TAG_IN_LOOP_ERROR'),
					`CM6 analysis for: ${src}`,
				).toBe(true);

				const res = await renderRhizomeTemplate(src, {
					runQueries: async () => ({}),
					runtimeContext: { trigger: 'newNote', inputPort: makeNoopPort() },
				});
				expect(res.ok).toBe(false);
				expect(res.diagnostics[0]?.code).toBe('INTERACTIVE_TAG_IN_LOOP_ERROR');
			}
		});

		it('rejects indirect partial/layout loops, diamond partial reuse, and loop-nested layout {% block %} overrides', async () => {
			const files: Record<string, string> = {
				'◊Rhizome/partials/leaf-prompt.md':
					'```rhizome\n{% prompt text: "Hi" as msg %}\n```',
				'◊Rhizome/partials/mid.md': '```rhizome\n{% render "leaf-prompt" %}\n```',
				'◊Rhizome/partials/direct-loop.md':
					'```rhizome\n{% for x in [1, 2] %}{% suggest ["a"] as s %}{% endfor %}\n```',
				'◊Rhizome/layouts/loop-slot.md':
					'```rhizome\n{% for x in [1, 2] %}{% block item_body %}{% endblock %}{% endfor %}\n```',
				'◊Rhizome/layouts/chained-child.md':
					'```rhizome\n{% layout "loop-slot" %}{% block item_body %}{% block inner_slot %}{% endblock %}{% endblock %}\n```',
				'◊Rhizome/layouts/anon-loop.md':
					'```rhizome\n{% for x in [1, 2] %}{% block %}{% endblock %}{% endfor %}\n```',
				'◊Rhizome/layouts/safe-slot.md':
					'```rhizome\nHeader\n{% block body %}{% endblock %}\n```',
			};

			const loopCases: Array<{ label: string; src: string; expectedFile: string | null }> = [
				{
					label: 'direct loop inside partial',
					src: '{% render "direct-loop" %}',
					expectedFile: '◊Rhizome/partials/direct-loop.md',
				},
				{
					label: '2-hop transitive render inside loop',
					src: '{% for x in [1, 2] %}{% render "mid" %}{% endfor %}',
					expectedFile: '◊Rhizome/partials/leaf-prompt.md',
				},
				{
					label: 'diamond partial: first outside loop, second inside loop',
					src: '{% render "mid" %}\n{% for x in [1, 2] %}{% render "mid" %}{% endfor %}',
					expectedFile: '◊Rhizome/partials/leaf-prompt.md',
				},
				{
					label: 'child {% block %} whose layout slot is inside a loop',
					src: '{% layout "loop-slot" %}{% block item_body %}{% prompt text: "" as k %}{% endblock %}',
					expectedFile: null,
				},
				{
					label: 'chained layout projecting loop-nested slot to grandchild block',
					src: '{% layout "chained-child" %}{% block inner_slot %}{% suggest ["x"] as k %}{% endblock %}',
					expectedFile: null,
				},
				{
					label: 'partial rendered inside loop-nested child {% block %}',
					src: '{% layout "loop-slot" %}{% block item_body %}{% render "leaf-prompt" %}{% endblock %}',
					expectedFile: '◊Rhizome/partials/leaf-prompt.md',
				},
				{
					label: 'anonymous layout {% block %} inside loop',
					src: '{% layout "anon-loop" %}{% prompt text: "" as k %}',
					expectedFile: null,
				},
			];

			for (const tc of loopCases) {
				const res = await renderRhizomeTemplate(tc.src, {
					runQueries: async () => ({}),
					readTemplateFile: async (p) => files[p] ?? null,
					runtimeContext: { trigger: 'newNote', inputPort: makeNoopPort() },
				});
				expect(res.ok, tc.label).toBe(false);
				const diag = res.diagnostics.find(
					(d) => d.code === 'INTERACTIVE_TAG_IN_LOOP_ERROR',
				);
				expect(diag, tc.label).toBeDefined();
				expect(diag?.file, tc.label).toBe(tc.expectedFile);
			}

			// Allowed non-loop control structures & non-loop layout block slots succeed cleanly
			const allowedSrc = [
				'{% layout "safe-slot" %}',
				'{% block body %}',
				'{% if true %}{% prompt text: "T" as title %}{% endif %}',
				'{% case @input.title %}{% when "T" %}{% suggest ["ok"] as status %}{% endcase %}',
				'{% render "leaf-prompt" %}',
				'{{ @input.title }}:{{ @input.status }}:{{ @input.msg }}',
				'{% endblock %}',
			].join('\n');
			const okRes = await renderRhizomeTemplate(allowedSrc, {
				runQueries: async () => ({}),
				readTemplateFile: async (p) => files[p] ?? null,
				runtimeContext: { trigger: 'newNote', inputPort: makeNoopPort() },
			});
			expect(okRes.ok).toBe(true);
			expect(okRes.markdown).toContain('T:ok:Hi');
		});
	});

	describe('Pass 2 {% prompt %} execution, scalar parity, skipping, and coercible pre-filling', () => {
		it('presents all 6 field types + interleaved positional fields in order and stores coerced scalars', async () => {
			const seenFields: PromptFieldDescriptor[][] = [];
			const port = makeNoopPort({
				promptFields: (fields) => {
					seenFields.push([...fields]);
					return {
						cancelled: false,
						values: [
							'My\nTitle', // text -> collapses newline to ' '
							'Line 1\nLine 2', // multiline -> preserves newline
							-0, // number -> normalized to 0
							null, // blank number -> null
							true, // checkbox -> boolean
							'2026-12-12', // date -> YYYY-MM-DD
							null, // blank datetime -> null
						],
					};
				},
			});

			const inputState = new TemplateInputState();
			const src = [
				'{% assign defaultSubtitle = "Sub" %}',
				'{% prompt "Untitled" as title, multiline: defaultSubtitle, number: 5 as zeroNum, number: 9 as blankNum, checkbox: false as active, date: @today as dueDate, datetime: @now as scheduledAt %}',
				'{{ @input.title }}|{{ @input.defaultSubtitle | json }}|{{ @input.zeroNum | json }}|{{ @input.blankNum | json }}|{{ @input.active | json }}|{{ @input.dueDate | json }}|{{ @input.scheduledAt | json }}',
			].join('\n');

			const res = await renderRhizomeTemplate(src, {
				runQueries: async () => ({}),
				runtimeContext: {
					trigger: 'newNote',
					referenceTimeMs: TEST_REF_MS,
					timeZone: 'UTC',
					inputPort: port,
					inputState,
				},
			});

			expect(res.ok).toBe(true);
			expect(seenFields).toHaveLength(1);
			expect(
				seenFields[0]!.map((f) => [f.canonicalPath, f.type, f.label, f.defaultValue]),
			).toEqual([
				['title', 'text', 'Title', 'Untitled'],
				['defaultSubtitle', 'multiline', 'Default subtitle', 'Sub'],
				['zeroNum', 'number', 'Zero num', 5],
				['blankNum', 'number', 'Blank num', 9],
				['active', 'checkbox', 'Active', false],
				['dueDate', 'date', 'Due date', '2026-12-12'],
				['scheduledAt', 'datetime', 'Scheduled at', '2026-12-12T14:30'],
			]);
			expect(Object.is(inputState.readPath(['zeroNum']), 0)).toBe(true);
			expect(inputState.readPath(['blankNum'])).toBeNull();
			expect(inputState.readPath(['scheduledAt'])).toBeNull();
			expect(res.markdown.trim()).toBe(
				'My Title|"Line 1\\nLine 2"|0|null|true|"2026-12-12"|null',
			);
		});

		it('skips compatible touched fields (including text -> multiline), skips modal when all fields are satisfied, and coerces incompatible re-prompts', async () => {
			const calls: PromptFieldDescriptor[][] = [];
			const port = makeNoopPort({
				promptFields: (fields) => {
					calls.push([...fields]);
					const out: Record<string, PromptScalarValue> = {};
					for (const f of fields) {
						out[f.canonicalPath] = f.defaultValue;
					}
					if (calls.length === 1) {
						out['title'] = 'Short Title';
						out['notes'] = 'First line\r\nSecond line';
						out['stamp'] = '2026-12-12T16:45';
						out['countText'] = '42';
						out['badNumText'] = 'not-a-number';
					}
					return { cancelled: false, values: out };
				},
			});

			const src = [
				// Call 1: touches title(text), notes(multiline), stamp(datetime), countText(text), badNumText(text)
				'{% prompt text: "" as title, multiline: "" as notes, datetime: "" as stamp, text: "" as countText, text: "" as badNumText %}',
				// Call 2: ALL fields compatible (title: text -> multiline skips! notes: multiline -> multiline skips!) -> NO modal opens!
				'{% prompt multiline: "Ignored" as title, multiline: "Ignored" as notes %}',
				// Call 3: Incompatible re-prompts -> notes(multiline -> text collapses \r\n to space), stamp(datetime -> date), countText(text -> number 42), badNumText(non-coercible -> fallback 99)
				'{% prompt text: "Fallback" as notes, date: "2020-01-01" as stamp, number: 0 as countText, number: 99 as badNumText %}',
				'{{ @input.title }}|{{ @input.notes }}|{{ @input.stamp }}|{{ @input.countText }}|{{ @input.badNumText }}',
			].join('\n');

			const res = await renderRhizomeTemplate(src, {
				runQueries: async () => ({}),
				runtimeContext: { trigger: 'newNote', timeZone: 'UTC', inputPort: port },
			});

			expect(res.ok).toBe(true);
			// Call 2 opened zero modals, so total modal invocations == 2!
			expect(calls).toHaveLength(2);
			expect(calls[1]!.map((f) => [f.canonicalPath, f.type, f.defaultValue])).toEqual([
				['notes', 'text', 'First line Second line'],
				['stamp', 'date', '2026-12-12'],
				['countText', 'number', 42],
				['badNumText', 'number', 99],
			]);
			expect(res.markdown.trim()).toBe('Short Title|First line Second line|2026-12-12|42|99');
		});

		it('seeds untouched defaults from prior CollectTemplateInputs snapshot without pre-touching or leaking untaken branches', async () => {
			const state = TemplateInputState.withPriorDefaults({
				usedField: 'Seeded From Prior',
				unusedBranchField: 'Should Not Leak',
			});
			const calls: PromptFieldDescriptor[][] = [];
			const port = makeNoopPort({
				promptFields: (fields) => {
					calls.push([...fields]);
					return { cancelled: false, values: fields.map((f) => f.defaultValue) };
				},
			});

			const src = [
				'{% prompt text: "Author Default" as usedField %}',
				'{% if false %}{% prompt text: "Branch" as unusedBranchField %}{% endif %}',
				'{{ @input.usedField }}|{{ @input.unusedBranchField | default: "ABSENT" }}',
			].join('\n');

			const res = await renderRhizomeTemplate(src, {
				runQueries: async () => ({}),
				runtimeContext: { trigger: 'newNote', inputPort: port, inputState: state },
			});

			expect(res.ok).toBe(true);
			expect(calls).toHaveLength(1);
			expect(calls[0]![0]?.defaultValue).toBe('Seeded From Prior');
			expect(res.markdown.trim()).toBe('Seeded From Prior|ABSENT');
		});
	});

	describe('Pass 2 {% suggest %} single-select, multi-select, candidate normalization, and equality skipping', () => {
		it('projects NormalizedDocument candidates, matches touched notes by file.path, and wraps scalar candidates', async () => {
			const adaV1 = makeTestNote('Cast/Ada.md', { role: 'protagonist' });
			const adaV2 = makeTestNote('Cast/Ada.md', { role: 'updated-copy' });
			const bob = makeTestNote('Cast/Bob.md', { role: 'ally' });

			const singleCalls: SuggestRequestDescriptor[] = [];
			const port = makeNoopPort({
				suggestSingle: <T>(req: SuggestRequestDescriptor<T>) => {
					singleCalls.push(req);
					return { cancelled: false, value: req.candidates[0]! };
				},
			});

			const src = [
				'{%- query castA -%}tags is missing{%- endquery -%}',
				'{%- query castB -%}tags is missing{%- endquery -%}',
				'{% suggest query.castA as lead, "solo-tag" as badge %}',
				// castB contains a fresh NormalizedDocument instance with the SAME file.path ("Cast/Ada.md") -> skipped!
				'{% suggest query.castB as lead %}',
				'{{ @input.lead | wikilink }}|{{ @input.badge }}',
			].join('\n');

			const res = await renderRhizomeTemplate(src, {
				runQueries: async () => ({
					castA: [adaV1, bob],
					castB: [adaV2, bob],
				}),
				runtimeContext: { trigger: 'newNote', inputPort: port },
			});

			expect(res.ok).toBe(true);
			// 1st call for `lead`, 2nd call for scalar `"solo-tag"` (wrapped as `["solo-tag"]`); 2nd `lead` suggest was skipped!
			expect(singleCalls).toHaveLength(2);
			expect(singleCalls[1]?.candidates).toEqual(['solo-tag']);
			expect(res.markdown.trim()).toBe('[[Cast/Ada.md|Ada]]|solo-tag');
		});

		it('aborts Pass 2 with TEMPLATE_RENDER_ERROR on 0-candidate single-select, while allowing 0..N on multiple: true', async () => {
			const emptySingle = await renderRhizomeTemplate('{% suggest [] as pick %}', {
				runQueries: async () => ({}),
				runtimeContext: { trigger: 'newNote', inputPort: makeNoopPort() },
			});
			expect(emptySingle.ok).toBe(false);
			expect(emptySingle.diagnostics[0]?.code).toBe('TEMPLATE_RENDER_ERROR');

			const multiCalls: SuggestRequestDescriptor[] = [];
			const inputState = new TemplateInputState();
			const multiPort = makeNoopPort({
				suggestMultiple: <T>(req: SuggestRequestDescriptor<T>) => {
					multiCalls.push(req);
					return { cancelled: false, values: req.candidates };
				},
			});

			const multiSrc = [
				'{% suggest null as emptyTags, multiple: true %}',
				// Already touched with `[]`, which is a subset of `["a", "b"]` -> skipped!
				'{% suggest ["a", "b"] as emptyTags, multiple: true %}',
				'{% suggest ["x", "y", "z"] as chosenTags, multiple: true %}',
				// Narrower candidate list `["x", "y"]` does NOT contain `"z"` -> re-prompts!
				'{% suggest ["x", "y"] as chosenTags, multiple: true %}',
				'{{ @input.emptyTags | json }}|{{ @input.chosenTags | json }}',
			].join('\n');

			const multiRes = await renderRhizomeTemplate(multiSrc, {
				runQueries: async () => ({}),
				runtimeContext: {
					trigger: 'newNote',
					inputPort: multiPort,
					inputState,
				},
			});

			expect(multiRes.ok).toBe(true);
			expect(multiCalls.map((c) => [c.canonicalPath, c.candidates])).toEqual([
				['emptyTags', []],
				['chosenTags', ['x', 'y', 'z']],
				['chosenTags', ['x', 'y']],
			]);
			expect(Object.isFrozen(inputState.readPath(['emptyTags']))).toBe(true);
			expect(Object.isFrozen(inputState.readPath(['chosenTags']))).toBe(true);
			expect(multiRes.markdown.trim()).toBe('[]|["x","y"]');
		});
	});

	describe('Cross-scope sharing, reactive previews, Esc cancellation, and modal clock pausing', () => {
		it('shares @input across isolated {% render %} partials and sibling RhizomeCodeBlocks, and keeps reactive renders silent', async () => {
			const files: Record<string, string> = {
				'◊Rhizome/partials/ask-author.md':
					'```rhizome\n{% prompt text: "Ada" as meta.author, text: "v1" as a."b.c" %}\n```',
			};
			const sharedInput = new TemplateInputState();
			let promptInvocations = 0;
			const port = makeNoopPort({
				promptFields: (fields) => {
					promptInvocations++;
					return { cancelled: false, values: fields.map((f) => f.defaultValue) };
				},
			});

			// Sibling block 0 populates `@input.meta.author` inside an isolated partial
			const block0 = await renderRhizomeTemplate(
				'{% render "ask-author" %}{{ @input.meta.author }}|{{ @input.a["b.c"] }}',
				{
					runQueries: async () => ({}),
					readTemplateFile: async (p) => files[p] ?? null,
					runtimeContext: {
						trigger: 'newNote',
						blockIndex: 0,
						inputPort: port,
						inputState: sharedInput,
					},
				},
			);
			expect(block0.ok).toBe(true);
			expect(block0.markdown).toBe('Ada|v1');
			expect(promptInvocations).toBe(1);

			// Sibling block 1 re-requests `meta.author` (skipped!) and reads it directly
			const block1 = await renderRhizomeTemplate(
				'{% prompt text: "Other" as meta.author %}By {{ @input.meta.author }}',
				{
					runQueries: async () => ({}),
					runtimeContext: {
						trigger: 'newNote',
						blockIndex: 1,
						inputPort: port,
						inputState: sharedInput,
					},
				},
			);
			expect(block1.ok).toBe(true);
			expect(block1.markdown).toBe('By Ada');
			expect(promptInvocations).toBe(1);

			// Reactive preview in TemplateDirectory (`isReactive: true`) is a silent no-op that still reads pre-seeded snapshot
			const previewState = TemplateInputState.fromSnapshot(sharedInput.snapshot);
			const reactiveSpy = vi.fn();
			const reactiveRes = await renderRhizomeTemplate(
				'{% prompt text: "Ignored" as extra %}Preview={{ @input.meta.author }}',
				{
					runQueries: async () => ({}),
					runtimeContext: {
						trigger: 'newNote',
						isReactive: true,
						inputPort: makeNoopPort({ promptFields: reactiveSpy }),
						inputState: previewState,
					},
				},
			);
			expect(reactiveRes.ok).toBe(true);
			expect(reactiveRes.markdown).toBe('Preview=Ada');
			expect(reactiveSpy).not.toHaveBeenCalled();
		});

		it('surfaces plain anti-jargon user prose when interactive input is unavailable in non-reactive execution', async () => {
			for (const [tagKind, src] of [
				['prompt', '{% prompt text: "Untitled" as title %}'] as const,
				['suggest', '{% suggest ["A", "B"] as pick %}'] as const,
			]) {
				const res = await renderRhizomeTemplate(src, {
					runQueries: async () => ({}),
					runtimeContext: {
						trigger: 'newNote',
						isReactive: false,
					},
				});
				expect(res.ok).toBe(false);
				const diag = res.diagnostics[0];
				expect(diag?.code).toBe('TEMPLATE_RENDER_ERROR');
				expect(diag?.issue).toBe(
					`Interactive '{% ${tagKind} %}' only runs when creating or inserting from a template, or via Collect template inputs.`,
				);
				expect(diag?.hint).toBe(
					`Run this template with 'Create new note from template', 'Insert from template', or 'Collect template inputs', or wrap '{% ${tagKind} %}' in a condition when rendering without prompts.`,
				);
				const combined = `${diag?.issue ?? ''} ${diag?.hint ?? ''}`;
				for (const banned of [
					'InteractiveInputPort',
					'inputPort',
					'TemplateRuntimeContext',
					'ContentPort',
					'TemplateTargetState',
					'Drop',
				]) {
					expect(combined).not.toContain(banned);
				}
			}
		});

		it('returns { ok: false, cancelled: true, markdown: "", diagnostics: [] } on Esc cancellation and releases tentative target claims', async () => {
			const registry = new TargetPathClaimRegistry([]);
			const files: Record<string, string> = {
				'◊Rhizome/partials/cancel-me.md':
					'```rhizome\n{% suggest ["a", "b"] as pick %}\n```',
			};

			const cancelRes = await renderRhizomeTemplate(
				'{% target "Projects/Alpha" %}{% render "cancel-me" %}Body text',
				{
					runQueries: async () => ({}),
					readTemplateFile: async (p) => files[p] ?? null,
					runtimeContext: {
						trigger: 'newNote',
						blockIndex: 0,
						claimRegistry: registry,
						inputPort: makeNoopPort({
							suggestSingle: () => ({ cancelled: true }),
						}),
					},
				},
			);

			expect(cancelRes.ok).toBe(false);
			expect(cancelRes.cancelled).toBe(true);
			expect(cancelRes.markdown).toBe('');
			expect(cancelRes.diagnostics).toEqual([]);
			// Tentative claim on Projects/Alpha.md was released so another run/block gets unsuffixed Projects/Alpha.md!
			expect(registry.claim(1, 'Projects/Alpha.md')).toBe('Projects/Alpha.md');
		});

		it('pauses InteractiveRenderBudget (5,000 ms) during 30,000 ms modal think-time, enforces post-modal CPU timeout, and aborts pre-expired budgets before opening modals', async () => {
			let fakeNowMs = 1_000;
			const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNowMs);
			try {
				// 1. 30,000 ms modal wait inside a 5,000 ms InteractiveRenderBudget succeeds cleanly!
				const thinkRes = await renderRhizomeTemplate(
					'{% prompt text: "Fast" as title %}Done:{{ @input.title }}',
					{
						runQueries: async () => ({}),
						runtimeContext: {
							trigger: 'atCursor',
							renderBudget: 'interactive',
							inputPort: makeNoopPort({
								promptFields: async () => {
									fakeNowMs += 30_000; // 30s user think-time while paused
									return { cancelled: false, values: ['Thoughtful'] };
								},
							}),
						},
					},
				);
				expect(thinkRes.ok).toBe(true);
				expect(thinkRes.markdown).toBe('Done:Thoughtful');

				// 2. End-to-end: 25,000 ms modal wait (paused) + 6,000 ms unpaused CPU work after resume
				// aborts BEFORE opening a second modal and surfaces TEMPLATE_RENDER_ERROR (5,000 ms)!
				const secondModalSpy = vi.fn((_fields: readonly PromptFieldDescriptor[]) => ({
					cancelled: false as const,
					values: ['X'],
				}));
				let promptStep = 0;
				const postModalTimeout = await renderRhizomeTemplate(
					[
						'{% prompt text: "A" as first %}',
						'{%- query slow -%}tags == this.tags{%- endquery -%}',
						'{{ query.slow.size }}',
						'{% prompt text: "B" as second %}',
					].join('\n'),
					{
						runQueries: async (qMap) => {
							if ('slow' in qMap) {
								fakeNowMs += 6_000; // 6s unpaused CPU work (> 5,000ms budget!)
							}
							return { slow: [] };
						},
						runtimeContext: {
							trigger: 'newNote',
							renderBudget: 'interactive',
							inputPort: makeNoopPort({
								promptFields: async (fields) => {
									promptStep++;
									if (promptStep === 1) {
										fakeNowMs += 25_000; // 25s modal think-time (excluded!)
										return { cancelled: false, values: ['First'] };
									}
									return secondModalSpy(fields);
								},
							}),
						},
					},
				);
				expect(postModalTimeout.ok).toBe(false);
				expect(postModalTimeout.diagnostics[0]?.code).toBe('TEMPLATE_RENDER_ERROR');
				expect(postModalTimeout.diagnostics[0]?.issue).toContain('5,000 ms');
				expect(secondModalSpy).not.toHaveBeenCalled();

				// 3. Direct verification of re-entrant pause & idempotent resume on MutableRenderTimeLimiter
				const limiter: MutableRenderTimeLimiter = {
					limit: fakeNowMs + 5_000,
					check(now = performance.now()) {
						if (now > this.limit!) {
							throw new Error('template render limit exceeded');
						}
					},
				};

				const resumeOuter = pauseRenderLimit(limiter);
				fakeNowMs += 10_000;
				const resumeInner = pauseRenderLimit(limiter);
				fakeNowMs += 5_000;
				resumeInner();
				resumeInner(); // idempotent
				expect(limiter.limit).toBe(fakeNowMs - 15_000 + 5_000); // not shifted until outer resumes
				resumeOuter();
				resumeOuter(); // idempotent
				expect(limiter.limit).toBe(fakeNowMs + 5_000); // shifted by full 15,000 ms pause!

				// Pre-expired limiter aborts BEFORE running fn()
				fakeNowMs += 6_000; // 1,000 ms past limiter.limit
				const neverCalledModal = vi.fn(async () => 'opened');
				await expect(withPausedRenderLimit(limiter, neverCalledModal)).rejects.toThrow(
					'template render limit exceeded',
				);
				expect(neverCalledModal).not.toHaveBeenCalled();
			} finally {
				nowSpy.mockRestore();
			}
		});
	});
});
