import { describe, expect, it } from 'vitest';
import {
	type InspectVaultPathFn,
	normalizeAndValidateTargetPath,
	parseOpeningFenceLine,
	renderRhizomeTemplate,
	resolveInitialNewNoteTargetPath,
	TaggedTemplateDiagnosticError,
	TargetPathClaimRegistry,
	validateAndNormalizePinnedFromPath,
	type VaultPathInspection,
} from '../../src/core/templates';

describe('normalizeAndValidateTargetPath & TargetPathClaimRegistry', () => {
	it('strips leading slashes at vault root vs subfolders, collapses repeated slashes, and appends .md', () => {
		expect(normalizeAndValidateTargetPath('/untitled')).toEqual({
			ok: true,
			path: 'untitled.md',
		});
		expect(normalizeAndValidateTargetPath('Projects//2026/Kickoff')).toEqual({
			ok: true,
			path: 'Projects/2026/Kickoff.md',
		});
		expect(normalizeAndValidateTargetPath('  /Areas/Health/Log.MD  ')).toEqual({
			ok: true,
			path: 'Areas/Health/Log.md',
		});
	});

	it('rejects traversal, dot-directories, configDir, ◊Rhizome/logs, empty names, control chars, and OS-illegal filename chars', () => {
		const badInputs = [
			'',
			'   ',
			'/',
			'Projects/',
			'.md',
			'../escape',
			'Projects/../escape.md',
			'.hidden/note.md',
			'Projects/.secret.md',
			'Projects/trailingdot./note.md',
			'Projects/note..md',
			'◊Rhizome/logs/2026-11-23.md',
			'◊rhizome/logs/nested/entry',
			'Notes/Back\\Slash',
			'Notes/Colon:Title',
			'Notes/Star*Title',
			'Notes/Question?Title',
			'Notes/Quote"Title',
			'Notes/Angle<Title>',
			'Notes/Pipe|Title',
			'Notes/Line\nBreak',
			'Notes/Null\x00Byte',
		];

		for (const input of badInputs) {
			const res = normalizeAndValidateTargetPath(input);
			expect(res.ok, `Expected '${input}' to be rejected`).toBe(false);
			if (!res.ok) {
				expect(res.diagnostic.code).toBe('INVALID_TARGET_PATH');
			}
		}

		// Custom configDir and custom rhizomeFolder logs rejection
		const customCfg = normalizeAndValidateTargetPath('CustomConfig/themes/x.md', {
			configDir: 'CustomConfig',
		});
		expect(customCfg.ok).toBe(false);

		const customRhizomeLogs = normalizeAndValidateTargetPath('System/Rhizome/logs/seg.md', {
			rhizomeFolder: 'System/Rhizome',
		});
		expect(customRhizomeLogs.ok).toBe(false);
	});

	it('resolves collisions case-insensitively against vault paths and inter-block claims while replacing intra-block claims cleanly', () => {
		const registry = new TargetPathClaimRegistry([
			'Projects/Kickoff.md',
			'Projects/Kickoff 1.md',
			'untitled.md',
		]);

		// Initial seed for block 0 collides with vault's 'untitled.md' -> 'untitled 1.md'
		const seed0 = resolveInitialNewNoteTargetPath('', 0, registry);
		expect(seed0).toBe('untitled 1.md');

		// Block 0 calls {% targetPath "Projects/kickoff" %}: case-insensitively collides with Kickoff.md & Kickoff 1.md -> Kickoff 2.md
		const claim0First = registry.claim(0, 'Projects/kickoff.md');
		expect(claim0First).toBe('Projects/kickoff 2.md');

		// Calling claim again on Block 0 with the exact same path is idempotent (does NOT self-collide to Kickoff 3.md!)
		expect(registry.claim(0, 'Projects/kickoff 2.md')).toBe('Projects/kickoff 2.md');

		// Block 0 released 'untitled 1.md' when it switched to 'Projects/kickoff 2.md', so Block 1 gets 'untitled 1.md'!
		const seed1 = resolveInitialNewNoteTargetPath('', 1, registry);
		expect(seed1).toBe('untitled 1.md');

		// Block 1 now requests 'Projects/Kickoff.md': collides with vault (Kickoff, Kickoff 1) AND Block 0 (kickoff 2) -> Kickoff 3.md
		expect(registry.claim(1, 'Projects/Kickoff.md')).toBe('Projects/Kickoff 3.md');
	});

	it('parses {% target %} expressions + fence tabMode and updates @target and virtual this in newNote mode', async () => {
		const registry = new TargetPathClaimRegistry(['Projects/Sprint 1.md']);
		const source = [
			'Initial: {{ @target }} | {{ this.file.path }}',
			'{% assign n = 1 %}',
			'{% target ("Projects/Sprint " | append: n), mode: "create" %}',
			'After: {{ @target }} | {{ this.file.path }} | {{ this.file.basename }} | {{ this.file.parent }} | {{ this.file.extension }}',
		].join('\n');

		const res = await renderRhizomeTemplate(source, {
			runQueries: async () => ({}),
			runtimeContext: {
				trigger: 'newNote',
				tabMode: 'active',
				referenceTimeMs: Date.UTC(2026, 10, 23, 19, 3, 0),
				timeZone: 'UTC',
				claimRegistry: registry,
				blockIndex: 0,
			},
		});

		expect(res.ok).toBe(true);
		expect(res.targetPath).toBe('Projects/Sprint 1 1.md');
		expect(res.tabMode).toBe('active');
		expect(res.markdown).toContain('Initial: untitled.md | untitled.md');
		expect(res.markdown).toContain(
			'After: Projects/Sprint 1 1.md | Projects/Sprint 1 1.md | Sprint 1 1 | Projects | md',
		);
	});

	it('supports parenthesized filter pipelines in {% target %} and rejects retired trailing active/closed flags and invalid mode: values', async () => {
		const resWithDefaultVar = await renderRhizomeTemplate(
			'{% assign active = "Inbox/Fallback" %}{% target (missing_var | default: active) %}{{ @target }}',
			{
				runQueries: async () => ({}),
				runtimeContext: { trigger: 'newNote', tabMode: 'closed', timeZone: 'UTC' },
			},
		);
		expect(resWithDefaultVar.ok).toBe(true);
		expect(resWithDefaultVar.targetPath).toBe('Inbox/Fallback.md');
		expect(resWithDefaultVar.tabMode).toBe('closed');

		const retiredTrailingFlag = await renderRhizomeTemplate(
			'{% target "Inbox/Note" active %}',
			{
				runQueries: async () => ({}),
				runtimeContext: { trigger: 'newNote', timeZone: 'UTC' },
			},
		);
		expect(retiredTrailingFlag.ok).toBe(false);
		expect(retiredTrailingFlag.diagnostics[0]?.code).toBe('INVALID_TARGET_PATH_ARGS');
		expect(retiredTrailingFlag.diagnostics[0]?.hint).toContain('```rhizome active');

		const badModeOpt = await renderRhizomeTemplate(
			'{% target "Inbox/Note", mode: "sideways" %}',
			{
				runQueries: async () => ({}),
				runtimeContext: { trigger: 'newNote', timeZone: 'UTC' },
			},
		);
		expect(badModeOpt.ok).toBe(false);
		expect(badModeOpt.diagnostics[0]?.code).toBe('INVALID_TARGET_PATH_ARGS');

		const badPathRuntime = await renderRhizomeTemplate('{% target "../escape" %}', {
			runQueries: async () => ({}),
			runtimeContext: { trigger: 'newNote', timeZone: 'UTC' },
		});
		expect(badPathRuntime.ok).toBe(false);
		expect(badPathRuntime.diagnostics[0]?.code).toBe('INVALID_TARGET_PATH');
	});

	it('loads only target parent folders via lazy lookup and preserves basePath on commit-time reverifyClaim when external files appear mid-preflight', () => {
		const queriedParents: string[] = [];
		const folderChildren = new Map<string, string[]>([
			['projects', ['Projects/Alpha.md']],
			['archive', ['Archive/Huge1.md', 'Archive/Huge2.md']],
		]);

		const registry = new TargetPathClaimRegistry((parentDir) => {
			queriedParents.push(parentDir);
			return folderChildren.get(parentDir.toLowerCase()) ?? [];
		});

		// Preflight: Block 0 and Block 1 both target 'Projects/Alpha.md'
		expect(registry.claim(0, 'Projects/Alpha.md')).toBe('Projects/Alpha 1.md');
		expect(registry.claim(1, 'Projects/Alpha.md')).toBe('Projects/Alpha 2.md');
		expect(queriedParents).toEqual(['Projects']);

		// Simulate an external sync adding 'Projects/Alpha 1.md' mid-preflight before commit
		folderChildren.set('projects', ['Projects/Alpha.md', 'Projects/Alpha 1.md']);
		registry.resetLoadedDirectories();

		// Block 0 re-claims from its original unsuffixed basePath ('Projects/Alpha.md'), skipping
		// both external 'Projects/Alpha 1.md' AND Block 1's held 'Projects/Alpha 2.md' -> 'Projects/Alpha 3.md'!
		expect(registry.reverifyClaim(0, 'Projects/Alpha 1.md')).toBe('Projects/Alpha 3.md');
		expect(registry.reverifyClaim(1, 'Projects/Alpha 2.md')).toBe('Projects/Alpha 2.md');
	});

	it('parses opening-fence from "<path>" options, normalizes .md, rejects traversal/configDir, and rejects combining from with {% target %}', async () => {
		expect(validateAndNormalizePinnedFromPath('Projects/Alpha')).toEqual({
			ok: true,
			path: 'Projects/Alpha.md',
		});
		expect(validateAndNormalizePinnedFromPath('Projects/Alpha.MD')).toEqual({
			ok: true,
			path: 'Projects/Alpha.md',
		});
		expect(validateAndNormalizePinnedFromPath('../escape').ok).toBe(false);
		expect(validateAndNormalizePinnedFromPath('./same').ok).toBe(false);
		expect(validateAndNormalizePinnedFromPath('.obsidian/app.md').ok).toBe(false);
		expect(
			validateAndNormalizePinnedFromPath('.obsidian-dev/app.md', {
				configDir: '.obsidian-dev',
			}).ok,
		).toBe(false);

		expect(parseOpeningFenceLine('```rhizome from "Projects/Alpha"')).toMatchObject({
			flavor: 'rhizome',
			tabMode: 'background',
			fromPath: 'Projects/Alpha.md',
			fenceInfoError: null,
		});
		expect(
			parseOpeningFenceLine("```rhizome-sample active from 'Areas/Health.md'"),
		).toMatchObject({
			flavor: 'rhizome-sample',
			tabMode: 'active',
			fromPath: 'Areas/Health.md',
			fenceInfoError: null,
		});
		expect(parseOpeningFenceLine('```rhizome from unquoted')?.fenceInfoError).not.toBeNull();
		expect(parseOpeningFenceLine('```rhizome from ""')?.fenceInfoError).not.toBeNull();
		expect(parseOpeningFenceLine('```rhizome from "../escape"')?.fenceInfoError).not.toBeNull();

		// Pass-1 mutual exclusion between `from` and `{% target %}` (both root and partial)
		const rootCombo = await renderRhizomeTemplate('{% target "Out/Note" %}', {
			fromPath: 'Projects/Alpha.md',
			runQueries: async () => ({}),
		});
		expect(rootCombo.ok).toBe(false);
		expect(rootCombo.diagnostics[0]?.code).toBe('TEMPLATE_SYNTAX_ERROR');
		expect(rootCombo.diagnostics[0]?.issue).toContain('from "Projects/Alpha.md"');

		const partialCombo = await renderRhizomeTemplate('{% render "set_target" %}', {
			fromPath: 'Projects/Alpha.md',
			readTemplateFile: async (p) =>
				p === '◊Rhizome/partials/set_target.md'
					? '```rhizome\n{% target "Out/Note" %}\n```'
					: null,
			runQueries: async () => ({}),
		});
		expect(partialCombo.ok).toBe(false);
		expect(partialCombo.diagnostics[0]?.code).toBe('TEMPLATE_SYNTAX_ERROR');
		expect(partialCombo.diagnostics[0]?.file).toBe('◊Rhizome/partials/set_target.md');
		expect(partialCombo.diagnostics[0]?.issue).toContain('from "Projects/Alpha.md"');
	});

	it('canonicalizes existing on-disk TFolders case-insensitively and reuses first-seen intra-pass subfolder casing across blocks (I002)', async () => {
		const diskEntries = new Map<string, VaultPathInspection>([
			['test', { canonicalPath: 'Test', kind: 'folder' }],
			['test/projects', { canonicalPath: 'Test/Projects', kind: 'folder' }],
			['archive', { canonicalPath: 'Archive', kind: 'folder' }],
			['archive/2026', { canonicalPath: 'Archive/2026', kind: 'folder' }],
		]);
		const inspectVaultPath: InspectVaultPathFn = (prefix) =>
			diskEntries.get(prefix.toLowerCase()) ?? null;

		const registry = new TargetPathClaimRegistry([], { inspectVaultPath });

		// Initial defaultFolder canonicalization preserves 'untitled.md' seed casing
		expect(resolveInitialNewNoteTargetPath('test/projects', 0, registry)).toBe(
			'Test/Projects/untitled.md',
		);

		// Pass-2 {% target %} canonicalizes on-disk 'Test/Projects' while keeping authored missing suffix 'SubFolder'
		const block0 = await renderRhizomeTemplate(
			'{% target "test/projects/SubFolder/Kickoff" %}{{ @target }}|{{ this.file.path }}|{{ this.file.parent }}',
			{
				runQueries: async () => ({}),
				runtimeContext: {
					trigger: 'newNote',
					timeZone: 'UTC',
					claimRegistry: registry,
					blockIndex: 0,
				},
			},
		);
		expect(block0.ok).toBe(true);
		expect(block0.targetPath).toBe('Test/Projects/SubFolder/Kickoff.md');
		expect(block0.markdown).toBe(
			'Test/Projects/SubFolder/Kickoff.md|Test/Projects/SubFolder/Kickoff.md|Test/Projects/SubFolder',
		);

		// Sibling block 1 targeting 'TEST/PROJECTS/subfolder/Followup' reuses block 0's first-seen 'SubFolder' casing
		expect(registry.claim(1, 'TEST/PROJECTS/subfolder/Followup.md')).toBe(
			'Test/Projects/SubFolder/Followup.md',
		);

		// Folder 'Archive/2026' does NOT obstruct leaf note 'Archive/2026.md'
		expect(registry.claimIfMissing(2, 'archive/2026.md')).toEqual({
			claimed: true,
			path: 'Archive/2026.md',
		});
	});

	it('fails Pass 2 with anti-jargon INVALID_TARGET_PATH on file-obstructed ancestors and leaf folder obstructions in exact modes, while renaming create mode and releasing cleanly', async () => {
		const diskEntries = new Map<string, VaultPathInspection>([
			['test', { canonicalPath: 'Test', kind: 'folder' }],
			['test/blocker', { canonicalPath: 'Test/Blocker', kind: 'file' }],
			['test/blocker.md', { canonicalPath: 'Test/Blocker.md', kind: 'file' }],
			['test/folderwithmd.md', { canonicalPath: 'Test/FolderWithMd.md', kind: 'folder' }],
		]);
		const inspectVaultPath: InspectVaultPathFn = (prefix) =>
			diskEntries.get(prefix.toLowerCase()) ?? null;

		const registry = new TargetPathClaimRegistry([], { inspectVaultPath });

		// 1. resolveInitialNewNoteTargetPath throws INVALID_TARGET_PATH when defaultFolder has a file ancestor
		expect(() => resolveInitialNewNoteTargetPath('test/blocker/sub', 0, registry)).toThrow(
			TaggedTemplateDiagnosticError,
		);

		// 2. {% target %} in a partial surfaces INVALID_TARGET_PATH with partial file + span and no jargon
		const obstructedRender = await renderRhizomeTemplate('{% render "bad_target" %}', {
			readTemplateFile: async (p) =>
				p === '◊Rhizome/partials/bad_target.md'
					? '```rhizome\n{% target "test/blocker.md/Child" %}\n```'
					: null,
			runQueries: async () => ({}),
			runtimeContext: {
				trigger: 'newNote',
				timeZone: 'UTC',
				claimRegistry: registry,
				blockIndex: 0,
			},
		});
		expect(obstructedRender.ok).toBe(false);
		expect(obstructedRender.diagnostics[0]?.code).toBe('INVALID_TARGET_PATH');
		expect(obstructedRender.diagnostics[0]?.file).toBe('◊Rhizome/partials/bad_target.md');
		expect(obstructedRender.diagnostics[0]?.issue).toContain('Test/Blocker.md');
		expect(obstructedRender.diagnostics[0]?.issue).not.toMatch(/TFile|TFolder|Pass 2/);

		// 3. Intra-pass file claim in Block 0 obstructs ancestor segment in Block 1 until Block 0 is released
		expect(registry.claim(0, 'Test/NoteAsDir.md')).toBe('Test/NoteAsDir.md');
		expect(() => registry.claim(1, 'Test/noteasdir.md/Nested.md')).toThrow(
			TaggedTemplateDiagnosticError,
		);
		registry.release(0);
		expect(registry.claim(1, 'Test/NoteAsDir.md/Nested.md')).toBe(
			'Test/NoteAsDir.md/Nested.md',
		);

		// 4. Leaf folder obstruction: Block 1 now holds folder claim 'Test/NoteAsDir.md', plus 'Test/FolderWithMd.md' on disk
		// create mode renames to ' 1.md' (keeping canonical parent 'Test' + authored leaf stem); if_missing and occupyExact throw INVALID_TARGET_PATH
		expect(registry.claim(2, 'test/folderwithmd.md')).toBe('Test/folderwithmd 1.md');
		expect(registry.claim(3, 'test/noteasdir.md')).toBe('Test/noteasdir 1.md');
		expect(() => registry.claimIfMissing(4, 'test/folderwithmd.md')).toThrow(
			TaggedTemplateDiagnosticError,
		);
		expect(() => registry.occupyExact(4, 'test/noteasdir.md')).toThrow(
			TaggedTemplateDiagnosticError,
		);

		// Releasing Block 1 frees its ancestor folder claim 'Test/NoteAsDir.md'
		registry.release(1);
		expect(registry.claimIfMissing(4, 'test/noteasdir.md')).toEqual({
			claimed: true,
			path: 'Test/noteasdir.md',
		});
	});
});
