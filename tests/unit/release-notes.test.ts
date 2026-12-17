import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ensureReleaseNotesReady } from '../../scripts/release.mjs';
import {
	AI_GUIDE_END_MARKER,
	AI_GUIDE_START_MARKER,
	ALLOWED_RELEASE_SECTIONS,
	buildAutoReleaseNotesDraft,
	buildDuckAiPrefillUrl,
	extractChangelogNotes,
	formatAiGuideReleaseBlock,
	MAX_DUCK_AI_URL_LENGTH,
	parseReleaseNotesDraft,
	prependChangelogRelease,
	renderReleaseNotesEntry,
	updateAiGuideReleaseBlock,
	updateReadmeReleaseSummary,
} from '../../scripts/release-notes.mjs';

describe('scripts/release-notes.mjs — parseReleaseNotesDraft & renderReleaseNotesEntry', () => {
	it('parses valid drafts with 0, 1, and 4 sections and normalizes section order', () => {
		const summaryOnly = parseReleaseNotesDraft(
			'\n  Initial pre-release foundation\n  wrapped across two lines.  \n',
		);
		expect(summaryOnly).toEqual({
			summary: 'Initial pre-release foundation wrapped across two lines.',
			sections: [],
		});
		expect(renderReleaseNotesEntry(summaryOnly)).toBe(
			'Initial pre-release foundation wrapped across two lines.',
		);

		const singleSection = parseReleaseNotesDraft(
			[
				'Adds inline property indexing across vault notes.',
				'',
				'### Features',
				'',
				'- Index inline properties in Markdown paragraphs and lists.',
			].join('\n'),
		);
		expect(singleSection).toEqual({
			summary: 'Adds inline property indexing across vault notes.',
			sections: [
				{
					title: 'Features',
					body: '- Index inline properties in Markdown paragraphs and lists.',
				},
			],
		});

		const outOfOrderAllFour = parseReleaseNotesDraft(
			[
				'Major indexing speedups, template fixes, and query syntax refinements.',
				'',
				'### Performance improvements',
				'- Batch IndexedDB writes during cold-start vault scans.',
				'',
				'### Fixes',
				'- Preserve empty YAML frontmatter blocks during property updates.',
				'',
				'### Breaking changes',
				'- Require explicit quotes around phrase search terms.',
				'',
				'### Features',
				'- Add Diagnostics sub-page under plugin settings.',
			].join('\n'),
		);

		expect(outOfOrderAllFour.sections.map((sec) => sec.title)).toEqual([
			...ALLOWED_RELEASE_SECTIONS,
		]);
		expect(renderReleaseNotesEntry(outOfOrderAllFour)).toBe(
			[
				'Major indexing speedups, template fixes, and query syntax refinements.',
				'',
				'### Breaking changes',
				'',
				'- Require explicit quotes around phrase search terms.',
				'',
				'### Features',
				'',
				'- Add Diagnostics sub-page under plugin settings.',
				'',
				'### Fixes',
				'',
				'- Preserve empty YAML frontmatter blocks during property updates.',
				'',
				'### Performance improvements',
				'',
				'- Batch IndexedDB writes during cold-start vault scans.',
			].join('\n'),
		);
	});

	it('handles CommonMark 4-backtick outer fences and leading triple-backtick inline code spans', () => {
		const draft = parseReleaseNotesDraft(
			[
				'Improves template rendering diagnostics.',
				'',
				'### Features',
				'',
				'- Support nested fenced examples:',
				'  ````markdown',
				'  ```rhizome',
				'  ### Inner heading inside 4-backtick fence',
				'  ```',
				'  ````',
				'- Escape inline fences such as',
				'  ```rhizome``` blocks in templates.',
				'',
				'### Fixes',
				'',
				'- Preserve section parsing after inline triple-backtick spans.',
			].join('\n'),
		);
		expect(draft.sections.map((sec) => sec.title)).toEqual(['Features', 'Fixes']);
		expect(draft.sections[0]?.body).toContain('### Inner heading inside 4-backtick fence');
		expect(draft.sections[1]?.body).toContain(
			'Preserve section parsing after inline triple-backtick spans.',
		);
	});

	it('rejects empty drafts, missing/multi-paragraph/list summaries, unknown/duplicate/## headings, and empty sections', () => {
		expect(() => parseReleaseNotesDraft('')).toThrow(/empty/i);
		expect(() => parseReleaseNotesDraft('   \n  ')).toThrow(/empty/i);

		// Missing summary before ### section
		expect(() => parseReleaseNotesDraft('### Features\n\n- Added query parser.')).toThrow(
			/opening summary paragraph/i,
		);

		// Two-paragraph summary
		expect(() =>
			parseReleaseNotesDraft(
				'First paragraph.\n\nSecond paragraph.\n\n### Features\n\n- Added query parser.',
			),
		).toThrow(/single paragraph/i);

		// Bullet list or blockquote instead of prose summary
		expect(() => parseReleaseNotesDraft('- Not a prose paragraph\n- Another bullet')).toThrow(
			/plain prose/i,
		);
		expect(() => parseReleaseNotesDraft('> **Latest release:** copied callout')).toThrow(
			/plain prose/i,
		);

		// Disallowed ## or # headings
		expect(() =>
			parseReleaseNotesDraft('## [0.2.0] - 2026-12-02\n\nSummary.\n\n### Features\n- Item'),
		).toThrow(/Disallowed heading/);
		expect(() => parseReleaseNotesDraft('Summary.\n\n#### Nested heading\n\n- Item')).toThrow(
			/Disallowed heading/,
		);

		// Unknown ### heading
		expect(() =>
			parseReleaseNotesDraft('Summary paragraph.\n\n### Bug fixes\n\n- Fixed crash.'),
		).toThrow(/Unknown release notes section "### Bug fixes"/);

		// Duplicate ### heading
		expect(() =>
			parseReleaseNotesDraft(
				'Summary paragraph.\n\n### Fixes\n- Fix A.\n\n### Fixes\n- Fix B.',
			),
		).toThrow(/Duplicate release notes section "### Fixes"/);

		// Empty section body
		expect(() =>
			parseReleaseNotesDraft('Summary paragraph.\n\n### Features\n\n### Fixes\n- Fix A.'),
		).toThrow(/section "### Features" must not be empty/);
		expect(() => parseReleaseNotesDraft('Summary paragraph.\n\n### Features\n   ')).toThrow(
			/section "### Features" must not be empty/,
		);
	});

	it('builds valid auto-generated drafts for --auto-notes that round-trip through parseReleaseNotesDraft', () => {
		const rawAuto = buildAutoReleaseNotesDraft('0.2.0', [
			{ shortHash: '1111111', subject: 'feat: add template sentinel' },
			{ shortHash: '2222222', subject: 'fix: trim trailing whitespace' },
			{ shortHash: '3333333', subject: 'perf: cache compiled queries' },
			{ shortHash: '4444444', subject: 'chore(deps): bump vitest' },
		]);
		const parsed = parseReleaseNotesDraft(rawAuto);
		expect(parsed.summary).toBe(
			'Release 0.2.0 includes features, fixes, performance improvements.',
		);
		expect(parsed.sections.map((sec) => sec.title)).toEqual([
			'Features',
			'Fixes',
			'Performance improvements',
		]);

		const maintenanceOnly = buildAutoReleaseNotesDraft('1.0.0', [
			{ shortHash: '5555555', subject: 'docs: polish README' },
		]);
		expect(parseReleaseNotesDraft(maintenanceOnly)).toEqual({
			summary: 'Release 1.0.0 includes maintenance updates.',
			sections: [],
		});
	});
});

describe('scripts/release-notes.mjs — updateReadmeReleaseSummary', () => {
	const initialReadme = [
		'# Rhizome',
		'',
		'An index and template engine for Obsidian.',
		'',
		'<!-- release-summary:start -->',
		'',
		'> **Status: pre-release.** Not yet in the community plugin catalogue.',
		'',
		'<!-- release-summary:end -->',
		'',
		'See [Design principles](docs/principles.md) for details.',
		'',
	].join('\n');

	it('replaces only the bounded marker slot idempotently across consecutive releases', () => {
		const after020 = updateReadmeReleaseSummary(
			initialReadme,
			'0.2.0',
			'Introduces reactive query blocks and inline property indexing.',
		);
		expect(after020).toContain(
			'> **Latest release (0.2.0):** Introduces reactive query blocks and inline property indexing. See [CHANGELOG.md](CHANGELOG.md) for full details.',
		);
		expect(after020).not.toContain('Status: pre-release');
		expect(after020).toContain('# Rhizome\n\nAn index and template engine for Obsidian.');
		expect(after020).toContain('See [Design principles](docs/principles.md) for details.');

		const after021 = updateReadmeReleaseSummary(
			after020,
			'0.2.1',
			'Fixes frontmatter round-tripping\nwhen notes have empty YAML blocks.',
		);
		expect(after021).toContain(
			'> **Latest release (0.2.1):** Fixes frontmatter round-tripping when notes have empty YAML blocks. See [CHANGELOG.md](CHANGELOG.md) for full details.',
		);
		expect(after021).not.toContain('0.2.0');

		const after100 = updateReadmeReleaseSummary(
			after021,
			'1.0.0',
			'First stable release for Obsidian 1.14+.',
		);
		expect(after100).toContain(
			'> **Latest release (1.0.0):** First stable release for Obsidian 1.14+. See [CHANGELOG.md](CHANGELOG.md) for full details.',
		);
		expect(after100.split('<!-- release-summary:start -->')).toHaveLength(2);
		expect(after100.split('<!-- release-summary:end -->')).toHaveLength(2);
	});

	it('rejects missing, duplicate, or reversed release-summary markers', () => {
		expect(() =>
			updateReadmeReleaseSummary('# Rhizome\n\nNo markers here.\n', '0.2.0', 'Summary.'),
		).toThrow(/must contain exactly one/);

		expect(() =>
			updateReadmeReleaseSummary(
				'<!-- release-summary:end -->\n<!-- release-summary:start -->\n',
				'0.2.0',
				'Summary.',
			),
		).toThrow(/out of order/);

		expect(() =>
			updateReadmeReleaseSummary(
				`${initialReadme}\n<!-- release-summary:start -->\n<!-- release-summary:end -->\n`,
				'0.2.0',
				'Summary.',
			),
		).toThrow(/must contain exactly one/);
	});
});

describe('scripts/release-notes.mjs — prependChangelogRelease & extractChangelogNotes', () => {
	const seedChangelog = [
		'# Changelog',
		'',
		'All notable changes to Rhizome are documented in this file.',
		'',
	].join('\n');

	it('prepends consecutive releases in descending chronological order and rejects duplicate versions', () => {
		const draft020 = parseReleaseNotesDraft(
			'Initial pre-release build.\n\n### Features\n\n- Add property index and Liquid templates.',
		);
		const draft021 = parseReleaseNotesDraft(
			'Fixes property edge cases.\n\n### Fixes\n\n- Handle empty frontmatter cleanly.',
		);
		const draft022 = parseReleaseNotesDraft(
			'Speeds up cold-start indexing.\n\n### Performance improvements\n\n- Coalesce IndexedDB writes.',
		);

		const cl020 = prependChangelogRelease(seedChangelog, '0.2.0', '2026-12-02', draft020);
		expect(cl020).toBe(
			[
				'# Changelog',
				'',
				'All notable changes to Rhizome are documented in this file.',
				'',
				'## [0.2.0] - 2026-12-02',
				'',
				'Initial pre-release build.',
				'',
				'### Features',
				'',
				'- Add property index and Liquid templates.',
				'',
			].join('\n'),
		);

		// Duplicate version is rejected
		expect(() => prependChangelogRelease(cl020, '0.2.0', '2026-12-02', draft020)).toThrow(
			/already contains an entry for version "0\.2\.0"/,
		);

		const cl021 = prependChangelogRelease(cl020, '0.2.1', '2026-12-03', draft021);
		const cl022 = prependChangelogRelease(cl021, '0.2.2', '2026-12-04', draft022);

		// Initial release extraction (single matching entry: no redundant ## [0.2.0] wrapper)
		expect(extractChangelogNotes(cl020, { fromTag: null, toTag: '0.2.0' })).toBe(
			[
				'Initial pre-release build.',
				'',
				'### Features',
				'',
				'- Add property index and Liquid templates.',
			].join('\n'),
		);

		// Normal single-step incremental release (0.2.0 -> 0.2.1: inner body without ## wrapper)
		expect(extractChangelogNotes(cl022, { fromTag: '0.2.0', toTag: '0.2.1' })).toBe(
			[
				'Fixes property edge cases.',
				'',
				'### Fixes',
				'',
				'- Handle empty frontmatter cleanly.',
			].join('\n'),
		);

		// Skipped unpublished draft release (0.2.0 -> 0.2.2: spans both 0.2.2 and 0.2.1 in descending SemVer order)
		expect(extractChangelogNotes(cl022, { fromTag: '0.2.0', toTag: '0.2.2' })).toBe(
			[
				'## [0.2.2] - 2026-12-04',
				'',
				'Speeds up cold-start indexing.',
				'',
				'### Performance improvements',
				'',
				'- Coalesce IndexedDB writes.',
				'',
				'## [0.2.1] - 2026-12-03',
				'',
				'Fixes property edge cases.',
				'',
				'### Fixes',
				'',
				'- Handle empty frontmatter cleanly.',
			].join('\n'),
		);

		// Returns null when no section matches or non-SemVer refs are supplied
		expect(extractChangelogNotes(seedChangelog, { fromTag: null, toTag: '0.2.0' })).toBeNull();
		expect(extractChangelogNotes(cl022, { fromTag: '0.2.2', toTag: '0.2.2' })).toBeNull();
		expect(extractChangelogNotes(cl022, { fromTag: null, toTag: 'HEAD' })).toBeNull();
	});
});

describe('scripts/release-notes.mjs — updateAiGuideReleaseBlock & buildDuckAiPrefillUrl', () => {
	const initialAiGuide = `# Build with AI\n\n${AI_GUIDE_START_MARKER}\n\n${AI_GUIDE_END_MARKER}\n\n## Core rules\n`;

	it('stamps versioned Duck.ai links (<= 600 chars) and fallback prompt idempotently', () => {
		const block = formatAiGuideReleaseBlock('0.2.0');
		expect(block).toContain('Rhizome v0.2.0');
		expect(block).toContain('https://mlao-pdx.github.io/rhizome/ai-guide/index.md');

		const first = updateAiGuideReleaseBlock(initialAiGuide, '0.2.0');
		expect(updateAiGuideReleaseBlock(first, '0.2.0')).toBe(first);

		const second = updateAiGuideReleaseBlock(first, '0.3.1');
		expect(second).toContain('Rhizome v0.3.1');
		expect(second).not.toContain('Rhizome v0.2.0');

		const urls = Array.from(
			second.matchAll(/\(https:\/\/duckduckgo\.com\/\?q=[^)\s]+\)/g),
			(m) => m[0].slice(1, -1),
		);
		expect(urls).toHaveLength(3);
		for (const u of urls) {
			expect(u.length).toBeLessThanOrEqual(MAX_DUCK_AI_URL_LENGTH);
		}
	});

	it('rejects oversized Duck.ai prompts and malformed markers', () => {
		expect(() => buildDuckAiPrefillUrl('x'.repeat(MAX_DUCK_AI_URL_LENGTH))).toThrow(
			/exceeds 600 characters/,
		);
		expect(() => updateAiGuideReleaseBlock('# Build with AI\n', '0.2.0')).toThrow(
			/must contain exactly one/,
		);
		expect(() =>
			updateAiGuideReleaseBlock(`${AI_GUIDE_END_MARKER}\n${AI_GUIDE_START_MARKER}`, '0.2.0'),
		).toThrow(/out of order/);
	});
});

describe('scripts/release.mjs — end-to-end version hook & --notes-only fixture', () => {
	const releaseScript = path.resolve(import.meta.dirname, '../../scripts/release.mjs');
	const versionBumpScript = path.resolve(import.meta.dirname, '../../version-bump.mjs');

	it('enforces .release-notes.md upfront, stamps README.md + CHANGELOG.md, and serves --notes-only', () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rhizome-release-e2e-'));
		try {
			const writePkgVersion = (version: string) => {
				fs.writeFileSync(
					path.join(tmpDir, 'package.json'),
					JSON.stringify({ name: 'rhizome-fixture', version }, null, 2) + '\n',
				);
			};

			writePkgVersion('0.1.0');
			fs.writeFileSync(
				path.join(tmpDir, 'manifest.json'),
				JSON.stringify(
					{
						id: 'rhizome',
						name: 'Rhizome',
						version: '0.1.0',
						minAppVersion: '1.14.0',
					},
					null,
					2,
				) + '\n',
			);
			fs.writeFileSync(path.join(tmpDir, 'versions.json'), '{}\n');
			fs.writeFileSync(
				path.join(tmpDir, 'README.md'),
				[
					'# Rhizome',
					'',
					'<!-- release-summary:start -->',
					'',
					'> **Status: pre-release.** Not yet in the community plugin catalogue.',
					'',
					'<!-- release-summary:end -->',
					'',
					'Body paragraph preserved verbatim.',
					'',
				].join('\n'),
			);
			fs.writeFileSync(
				path.join(tmpDir, 'CHANGELOG.md'),
				'# Changelog\n\nAll notable changes to Rhizome are documented in this file.\n',
			);
			fs.mkdirSync(path.join(tmpDir, 'docs', 'user'), { recursive: true });
			fs.writeFileSync(
				path.join(tmpDir, 'docs', 'user', 'ai-guide.md'),
				`# Build with AI\n\n${AI_GUIDE_START_MARKER}\n\n${AI_GUIDE_END_MARKER}\n`,
			);

			const commits020 = [
				{ shortHash: 'a1b2c3d', subject: 'feat: add reactive query engine' },
			];

			// 1. Fails fast before preversion when .release-notes.md is missing
			expect(() => ensureReleaseNotesReady(tmpDir, '0.2.0', commits020)).toThrow(
				/Missing \.release-notes\.md/,
			);

			// 2. Fails fast and preserves .release-notes.md when draft has invalid heading
			const draftPath = path.join(tmpDir, '.release-notes.md');
			fs.writeFileSync(draftPath, 'Summary.\n\n### Bugfixes\n\n- Invalid section.\n');
			expect(() => ensureReleaseNotesReady(tmpDir, '0.2.0', commits020)).toThrow(
				/Unknown release notes section/,
			);
			expect(fs.existsSync(draftPath)).toBe(true);

			// 3. Valid .release-notes.md passes upfront check, stamps 0.2.0 via version hook, and deletes .release-notes.md
			fs.writeFileSync(
				draftPath,
				[
					'Introduces the reactive query engine for vault notes.',
					'',
					'### Features',
					'',
					'- Evaluate property queries reactively across open notes.',
				].join('\n') + '\n',
			);
			ensureReleaseNotesReady(tmpDir, '0.2.0', commits020);

			writePkgVersion('0.2.0');
			execFileSync(process.execPath, [versionBumpScript], {
				cwd: tmpDir,
				env: { ...process.env, npm_package_version: '0.2.0' },
			});
			execFileSync(process.execPath, [releaseScript, '--apply-release-notes'], {
				cwd: tmpDir,
			});

			// .release-notes.md stays on disk during "version" until "postversion" (--cleanup-release-notes)
			expect(fs.existsSync(draftPath)).toBe(true);
			execFileSync(process.execPath, [releaseScript, '--cleanup-release-notes'], {
				cwd: tmpDir,
			});
			expect(fs.existsSync(draftPath)).toBe(false);
			expect(
				(
					JSON.parse(fs.readFileSync(path.join(tmpDir, 'manifest.json'), 'utf8')) as {
						version: string;
					}
				).version,
			).toBe('0.2.0');
			expect(fs.readFileSync(path.join(tmpDir, 'versions.json'), 'utf8')).toBe(
				'{\n  "0.2.0": "1.14.0"\n}\n',
			);

			const updatedReadme = fs.readFileSync(path.join(tmpDir, 'README.md'), 'utf8');
			expect(updatedReadme).toContain(
				'> **Latest release (0.2.0):** Introduces the reactive query engine for vault notes. See [CHANGELOG.md](CHANGELOG.md) for full details.',
			);
			expect(updatedReadme).toContain('Body paragraph preserved verbatim.');
			const aiGuide020 = fs.readFileSync(
				path.join(tmpDir, 'docs', 'user', 'ai-guide.md'),
				'utf8',
			);
			expect(aiGuide020).toContain('Rhizome v0.2.0');

			// 4. --notes-only extracts the authored CHANGELOG.md body for 0.2.0
			const notes020 = execFileSync(
				process.execPath,
				[releaseScript, '--notes-only', '--to', '0.2.0'],
				{ cwd: tmpDir, encoding: 'utf8' },
			);
			expect(notes020.trim()).toBe(
				[
					'Introduces the reactive query engine for vault notes.',
					'',
					'### Features',
					'',
					'- Evaluate property queries reactively across open notes.',
				].join('\n'),
			);

			// 5. --auto-notes synthesizes .release-notes.md and stamps 0.2.1 cleanly
			ensureReleaseNotesReady(
				tmpDir,
				'0.2.1',
				[{ shortHash: 'f00baa1', subject: 'fix: guard empty query block' }],
				{ autoNotes: true },
			);
			expect(fs.existsSync(draftPath)).toBe(true);

			writePkgVersion('0.2.1');
			execFileSync(process.execPath, [versionBumpScript], {
				cwd: tmpDir,
				env: { ...process.env, npm_package_version: '0.2.1' },
			});
			execFileSync(process.execPath, [releaseScript, '--apply-release-notes'], {
				cwd: tmpDir,
			});
			expect(fs.existsSync(draftPath)).toBe(true);
			execFileSync(process.execPath, [releaseScript, '--cleanup-release-notes'], {
				cwd: tmpDir,
			});
			expect(fs.existsSync(draftPath)).toBe(false);
			const aiGuide021 = fs.readFileSync(
				path.join(tmpDir, 'docs', 'user', 'ai-guide.md'),
				'utf8',
			);
			expect(aiGuide021).toContain('Rhizome v0.2.1');
			expect(aiGuide021).not.toContain('Rhizome v0.2.0');

			const notes021 = execFileSync(
				process.execPath,
				[releaseScript, '--notes-only', '--from', '0.2.0', '--to', '0.2.1'],
				{ cwd: tmpDir, encoding: 'utf8' },
			);
			expect(notes021).toContain('### Fixes');
			expect(notes021).toContain('- fix: guard empty query block (f00baa1)');

			// 6. Skipped-draft multi-version span (fromTag omitted -> includes both 0.2.1 and 0.2.0)
			const notesSpan = execFileSync(
				process.execPath,
				[releaseScript, '--notes-only', '--to', '0.2.1'],
				{ cwd: tmpDir, encoding: 'utf8' },
			);
			expect(notesSpan).toContain('## [0.2.1]');
			expect(notesSpan).toContain('## [0.2.0]');
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});
