import { describe, expect, it } from 'vitest';
import { initEngineConfig, normalizeObsidianMetadata } from '../../src/core/search';
import {
	parseRhizomeTemplatePass1Async,
	parsedTemplateHasTargetTag,
	renderRhizomeTemplate,
	resolveInitialNewNoteTargetPath,
	TargetPathClaimRegistry,
} from '../../src/core/templates';
import { scanNoteBody } from '../../src/core/scanner';

describe('{% target %} mode: and marker: Pass-1/Pass-2 validation & registry modes', () => {
	it('validates static mode: and marker: options in Pass 1 (mutual exclusion, omitted/create/if_missing + marker, invalid labels)', async () => {
		const pass1InvalidCases = [
			'{% target "Notes/A", mode: ["if_missing", "append"] %}',
			'{% target "Notes/A", mode: ["create", "prepend"] %}',
			'{% target "Notes/A", mode: [] %}',
			'{% target "Notes/A", mode: [123] %}',
			'{% target "Notes/A", mode: "overwrite" %}',
			'{% target "Notes/A", mode: "merge_frontmatter" %}',
			'{% target "Notes/A", mode: "active" %}',
			'{% target "Notes/A", mode: null %}',
			'{% target "Notes/A", marker: "scenes" %}',
			'{% target "Notes/A", mode: "create", marker: "scenes" %}',
			'{% target "Notes/A", mode: "if_missing", marker: "scenes" %}',
			'{% target "Notes/A", mode: "append", marker: "" %}',
			'{% target "Notes/A", mode: "append", marker: "   \t  " %}',
			'{% target "Notes/A", mode: "append", marker: "line1\\nline2" %}',
			'{% target "Notes/A", mode: "append", marker: "line1\\rline2" %}',
			'{% target "Notes/A", mode: "append", marker: "bad %% closer" %}',
			'{% target "Notes/A", mode: "append", marker: "bell\\u0007char" %}',
			'{% target "Notes/A", mode: "append", marker: [] %}',
			'{% target "Notes/A", mode: "append", marker: ["scenes", ""] %}',
			'{% target "Notes/A", mode: "append", mode: "prepend" %}',
			'{% target "Notes/A", mode: "append", marker: "a", marker: "b" %}',
		];

		for (const src of pass1InvalidCases) {
			const parsed = await parseRhizomeTemplatePass1Async(src);
			const errs = parsed.env.diagnostics.filter((d) => d.severity === 'error');
			expect(errs.length, `Expected Pass-1 error for: ${src}`).toBeGreaterThan(0);
			expect(errs[0]?.code).toBe('INVALID_TARGET_PATH_ARGS');
		}
	});

	it('validates dynamic mode: and marker: options in Pass 2 before mutating state and deduplicates marker labels case-insensitively', async () => {
		const dynamicIncompatible = await renderRhizomeTemplate(
			'{% assign "if_missing" as m %}{% target "Notes/A", mode: m, marker: "scenes" %}',
			{
				runQueries: async () => ({}),
				runtimeContext: { trigger: 'newNote', timeZone: 'UTC' },
			},
		);
		expect(dynamicIncompatible.ok).toBe(false);
		expect(dynamicIncompatible.diagnostics[0]?.code).toBe('INVALID_TARGET_PATH_ARGS');

		const dynamicCreateWithMarker = await renderRhizomeTemplate(
			'{% assign "create" as m %}{% target "Notes/A", mode: m, marker: "scenes" %}',
			{
				runQueries: async () => ({}),
				runtimeContext: { trigger: 'newNote', timeZone: 'UTC' },
			},
		);
		expect(dynamicCreateWithMarker.ok).toBe(false);
		expect(dynamicCreateWithMarker.diagnostics[0]?.code).toBe('INVALID_TARGET_PATH_ARGS');

		const dynamicBadMarkers = [
			'{% assign "" as lbl %}{% target "Notes/A", mode: "append", marker: lbl %}',
			'{% assign "a\nb" as lbl %}{% target "Notes/A", mode: "append", marker: lbl %}',
			'{% assign "x %% y" as lbl %}{% target "Notes/A", mode: "append", marker: lbl %}',
			'{% assign [] as lbl %}{% target "Notes/A", mode: "append", marker: lbl %}',
			'{% assign ["if_missing", "prepend"] as m %}{% target "Notes/A", mode: m %}',
		];
		for (const src of dynamicBadMarkers) {
			const res = await renderRhizomeTemplate(src, {
				runQueries: async () => ({}),
				runtimeContext: { trigger: 'newNote', timeZone: 'UTC' },
			});
			expect(res.ok, `Expected Pass-2 failure for: ${src}`).toBe(false);
			expect(res.diagnostics[0]?.code).toBe('INVALID_TARGET_PATH_ARGS');
		}

		// Case-insensitive deduplication preserves first-seen casing (`Scenes` as <primaryLabel>)
		const okDedup = await renderRhizomeTemplate(
			'{% target "Notes/Log", mode: ["prepend", "append"], marker: ["  Scenes\t", "scenes", "LOG", "log"] %}Body',
			{
				runQueries: async () => ({}),
				runtimeContext: { trigger: 'newNote', timeZone: 'UTC' },
			},
		);
		expect(okDedup.ok).toBe(true);
		expect(okDedup.targetReached).toBe(true);
		expect(okDedup.targetMode).toEqual({ kind: 'edit', prepend: true, append: true });
		expect(okDedup.targetMarkers).toEqual(['Scenes', 'LOG']);
	});

	it('detects CreateBlocks across root, {% rhizome %} script blocks, {% layout %}, and {% render %} partials', async () => {
		const plainInsert = await parseRhizomeTemplatePass1Async('Hello {{ "world" }}');
		expect(parsedTemplateHasTargetTag(plainInsert)).toBe(false);

		const scriptTarget = await parseRhizomeTemplatePass1Async(
			'{% rhizome\n  target "Notes/FromScript", mode: "append"\n%}',
		);
		expect(parsedTemplateHasTargetTag(scriptTarget)).toBe(true);

		const partialTarget = await parseRhizomeTemplatePass1Async(
			'{% render "choose_target" %}Body',
			undefined,
			async (p) =>
				p === 'Rhizome/partials/choose_target.md'
					? '```rhizome\n{% target "Notes/FromPartial", mode: "if_missing" %}\n```'
					: null,
		);
		expect(parsedTemplateHasTargetTag(partialTarget)).toBe(true);
	});

	it('handles release, claimIfMissing, and occupyExact cleanly in TargetPathClaimRegistry', () => {
		const registry = new TargetPathClaimRegistry(['Journal/Daily.md']);

		// Block 0 claims tentative 'untitled.md', then is bypassed -> release(0) frees 'untitled.md' for Block 1!
		expect(resolveInitialNewNoteTargetPath('', 0, registry)).toBe('untitled.md');
		registry.release(0);
		expect(resolveInitialNewNoteTargetPath('', 1, registry)).toBe('untitled.md');

		// Block 1 switches to if_missing on existing 'journal/daily.md' -> releases 'untitled.md' and reports skipped with canonical casing
		expect(registry.claimIfMissing(1, 'journal/daily.md')).toEqual({
			claimed: false,
			existingPath: 'Journal/Daily.md',
		});
		expect(registry.getClaim(1)).toBeUndefined();

		// Block 2 gets 'untitled.md' cleanly since both Block 0 and Block 1 released it!
		expect(resolveInitialNewNoteTargetPath('', 2, registry)).toBe('untitled.md');

		// Block 3 occupies 'Notes/Shared.md' via edit mode; Block 4 also occupies 'notes/shared.md' (resolves canonical 'Notes/Shared.md');
		// Block 5 with if_missing skips; Block 6 with create collides to 'Notes/Shared 1.md'!
		expect(registry.occupyExact(3, 'Notes/Shared.md')).toEqual({
			path: 'Notes/Shared.md',
			existedPriorToBlock: false,
		});
		expect(registry.occupyExact(4, 'notes/shared.md')).toEqual({
			path: 'Notes/Shared.md',
			existedPriorToBlock: true,
		});
		expect(registry.claimIfMissing(5, 'Notes/Shared.md')).toEqual({
			claimed: false,
			existingPath: 'Notes/Shared.md',
		});
		expect(registry.claim(6, 'Notes/Shared.md')).toBe('Notes/Shared 1.md');
	});

	it('binds ThisNote to existing TargetNote metadata on prepend/append and overlays {% frontmatter %} while preserving body occurrences, tags, links, tasks, epochs, and backlinks', async () => {
		const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
		if (!cfgRes.ok) throw new Error('cfg failed');

		const rawBody = [
			'---',
			'status: draft',
			'owner: Ada',
			'tags:',
			'  - journal',
			'---',
			'## Morning',
			'Mood check %%.mood:: focused%% #deep-work [[Project Alpha]]',
			'- [ ] Ship feature 📅 2026-12-15',
		].join('\n');
		const bodyScan = scanNoteBody(rawBody);
		const existingDoc = normalizeObsidianMetadata(
			{
				path: 'Journal/Log.md',
				name: 'Log.md',
				basename: 'Log',
				extension: 'md',
				parent: { path: 'Journal' },
				stat: {
					ctime: Date.UTC(2026, 0, 10, 8, 30, 0),
					mtime: Date.UTC(2026, 5, 20, 14, 15, 0),
					size: rawBody.length,
				},
			},
			{
				frontmatter: { status: 'draft', owner: 'Ada', tags: ['journal'] },
				headings: [
					{
						heading: 'Morning',
						level: 2,
						position: {
							start: { line: 6, col: 0, offset: 52 },
							end: { line: 6, col: 10, offset: 62 },
						},
					},
				],
				tags: [
					{
						tag: '#deep-work',
						position: {
							start: { line: 7, col: 32, offset: 95 },
							end: { line: 7, col: 42, offset: 105 },
						},
					},
				],
				links: [
					{
						link: 'Project Alpha',
						position: {
							start: { line: 7, col: 43, offset: 106 },
							end: { line: 7, col: 60, offset: 123 },
						},
					},
				],
			},
			cfgRes.config,
			bodyScan.inlineProperties,
			undefined,
			bodyScan.tasks,
		);
		existingDoc.backlinks = Object.freeze([
			Object.freeze({
				path: 'Hub.md',
				count: 1,
				origin: 'Hub.md',
			}),
		]);

		const tpl = [
			'{%- target "journal/log", mode: "append", marker: "entries" -%}',
			'BeforeFM={{ this.file.path }}|{{ this.properties.status }}|{{ this.properties.owner }}|{{ this.properties.mood }}|{{ this.tags | join: "," }}|{{ this.headings[0].text }}|{{ this.tasks.size }}|{{ this.backlinks.size }}|{{ this.file.created }}',
			'{%- frontmatter "published" as status, ["journal", "edited"] as tags -%}',
			'AfterFM={{ this.properties.status }}|{{ this.properties.owner }}|{{ this.properties.mood }}|{{ this.tags | join: "," }}|{{ @frontmatter.status }}',
		].join('\n');

		const res = await renderRhizomeTemplate(tpl, {
			runQueries: async () => ({}),
			runtimeContext: {
				trigger: 'newNote',
				timeZone: 'UTC',
				resolvedConfig: cfgRes.config,
				claimRegistry: new TargetPathClaimRegistry(['Journal/Log.md']),
				resolveTargetDocument: (p) =>
					p.toLowerCase() === 'journal/log.md' ? existingDoc : null,
			},
		});

		expect(res.ok).toBe(true);
		expect(res.targetPath).toBe('Journal/Log.md');
		expect(res.frontmatter).toEqual({ status: 'published', tags: ['journal', 'edited'] });
		expect(res.markdown).toContain(
			'BeforeFM=Journal/Log.md|draft|Ada|focused|deep-work,journal|Morning|1|1|2026-01-10T08:30',
		);
		expect(res.markdown).toContain(
			'AfterFM=published|Ada|focused|deep-work,edited,journal|published',
		);
	});
});
