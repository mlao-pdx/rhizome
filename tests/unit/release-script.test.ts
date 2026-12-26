import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	classifyCommit,
	cleanupAfterRelease,
	compareSemver,
	computeNextVersion,
	formatReleaseNotes,
	parseCliArgs,
	parseGitLogRecords,
	parseSemver,
} from '../../scripts/release.mjs';

describe('scripts/release.mjs — SemVer parsing & comparison', () => {
	it('accepts strict x.y.z versions and rejects v-prefixes, prereleases, and leading zeroes', () => {
		expect(parseSemver('0.1.0')).toEqual({ major: 0, minor: 1, patch: 0, raw: '0.1.0' });
		expect(parseSemver('1.0.0')).toEqual({ major: 1, minor: 0, patch: 0, raw: '1.0.0' });
		expect(parseSemver('12.34.56')).toEqual({
			major: 12,
			minor: 34,
			patch: 56,
			raw: '12.34.56',
		});

		expect(parseSemver('v0.1.0')).toBeNull();
		expect(parseSemver('0.1.0-alpha.1')).toBeNull();
		expect(parseSemver('0.1.0+build1')).toBeNull();
		expect(parseSemver('01.2.3')).toBeNull();
		expect(parseSemver('1.2')).toBeNull();
		expect(parseSemver('')).toBeNull();
	});

	it('sorts SemVer tags numerically rather than lexicographically', () => {
		const tags = ['0.1.0', '0.10.0', '0.2.0', '1.0.0', '0.2.9'];
		const descending = [...tags].sort((a, b) => compareSemver(b, a));
		expect(descending).toEqual(['1.0.0', '0.10.0', '0.2.9', '0.2.0', '0.1.0']);
	});
});

describe('scripts/release.mjs — commit classification & SemVer bump algebra', () => {
	it('clamps breaking changes and features to minor bumps while major === 0', () => {
		expect(
			computeNextVersion('0.1.0', [{ subject: 'feat!: redesign inline property grammar' }]),
		).toBe('0.2.0');

		expect(
			computeNextVersion('0.1.0', [
				{
					subject: 'refactor(search): replace legacy AST node layout',
					body: 'Detailed migration notes.\n\nBREAKING CHANGE: AST node keys changed.',
				},
			]),
		).toBe('0.2.0');

		expect(
			computeNextVersion('0.1.0', [
				{
					subject: 'fix(cache): tighten schema invariants',
					body: 'BREAKING-CHANGE: cached records require rebuild.',
				},
			]),
		).toBe('0.2.0');

		expect(
			computeNextVersion('0.1.0', [
				{ subject: 'feat(templates): add render sentinel support' },
				{ subject: 'fix: handle empty frontmatter block' },
			]),
		).toBe('0.2.0');
	});

	it('bumps patch on 0.y.z for fix, docs, chore, and non-conforming subjects', () => {
		expect(
			computeNextVersion('0.1.0', [{ subject: 'fix(lint): avoid duplicate diagnostics' }]),
		).toBe('0.1.1');

		expect(
			computeNextVersion('0.1.0', [
				{ subject: 'docs: clarify release workflow' },
				{ subject: 'chore(deps): bump vitest' },
			]),
		).toBe('0.1.1');

		// Non-conforming historical commit subjects must degrade gracefully to patch.
		expect(
			computeNextVersion('0.1.0', [
				{
					subject:
						"I'll analyze the changes to understand the scope and generate an appropriate commit message.",
				},
			]),
		).toBe('0.1.1');
	});

	it('supports manual --promote-1.0.0 from 0.y.z with or without pending commits and rejects >= 1.0.0', () => {
		expect(
			computeNextVersion('0.4.2', [{ subject: 'feat: finalize sidebar polish' }], {
				promote100: true,
				lastTag: '0.4.2',
			}),
		).toBe('1.0.0');

		// Zero substantive commits since last 0.y.z tag is still allowed for --promote-1.0.0.
		expect(computeNextVersion('0.4.2', [], { promote100: true, lastTag: '0.4.2' })).toBe(
			'1.0.0',
		);
		expect(
			computeNextVersion('0.4.2', [{ subject: 'chore(release): 0.4.2' }], {
				promote100: true,
				lastTag: '0.4.2',
			}),
		).toBe('1.0.0');

		expect(() =>
			computeNextVersion('1.0.0', [{ subject: 'fix: typo' }], { promote100: true }),
		).toThrow(/--promote-1\.0\.0 is only valid while major version is 0/);
		expect(() => computeNextVersion('2.1.0', [], { promote100: true })).toThrow(
			/--promote-1\.0\.0 is only valid while major version is 0/,
		);
	});

	it('applies standard SemVer major/minor/patch bumps once major >= 1', () => {
		expect(
			computeNextVersion('1.2.3', [{ subject: 'feat(query)!: drop legacy operator' }]),
		).toBe('2.0.0');
		expect(
			computeNextVersion('1.2.3', [
				{
					subject: 'fix: enforce strict target path rules',
					body: 'Context paragraph.\n\nBREAKING CHANGE: leading dots are rejected.',
				},
			]),
		).toBe('2.0.0');
		expect(computeNextVersion('1.2.3', [{ subject: 'feat: add heading filter' }])).toBe(
			'1.3.0',
		);
		expect(
			computeNextVersion('1.2.3', [
				{ subject: 'docs: update reference examples' },
				{ subject: 'perf(index): reduce allocations' },
			]),
		).toBe('1.2.4');
	});

	it('rejects empty or release-chore-only commit ranges when --promote-1.0.0 is false', () => {
		expect(() => computeNextVersion('0.2.0', [], { lastTag: '0.2.0' })).toThrow(
			'Nothing to release since 0.2.0.',
		);

		expect(() =>
			computeNextVersion('1.0.0', [{ subject: 'chore(release): 1.0.0' }], {
				lastTag: '1.0.0',
			}),
		).toThrow('Nothing to release since 1.0.0.');
	});
});

describe('scripts/release.mjs — git log record parsing & release notes formatting', () => {
	it('parses multi-line commit bodies, quotes, and footers across %x1f/%x1e delimiters', () => {
		const rawLog = [
			`a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4\x1ffeat(search): support "quoted phrases"\x1fFirst body line.\nSecond line with 'quotes'.\n\nBREAKING CHANGE: phrase tokenization changed.\x1e`,
			`11223344556677889900aabbccddeeff00112233\x1fchore(release): 0.2.0\x1f\x1e`,
			`ffeeddccbbaa99887766554433221100ffeeddcc\x1ffix: handle trailing newline\x1fSingle line body\x1e`,
			'',
		].join('\n');

		const records = parseGitLogRecords(rawLog);
		expect(records).toHaveLength(3);
		expect(records[0]).toEqual({
			hash: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4',
			shortHash: 'a1b2c3d',
			subject: 'feat(search): support "quoted phrases"',
			body: "First body line.\nSecond line with 'quotes'.\n\nBREAKING CHANGE: phrase tokenization changed.",
		});
		expect(classifyCommit(records[0]!)).toBe('breaking');
		expect(classifyCommit(records[1]!)).toBe('release-chore');
		expect(classifyCommit(records[2]!)).toBe('fix');
		expect(classifyCommit({ subject: 'perf(index): batch writes' })).toBe('perf');
		expect(classifyCommit({ subject: 'docs: clarify query syntax' })).toBe('other');

		const notes = formatReleaseNotes([
			...records,
			{
				hash: '99887766554433221100ffeeddccbbaa99887766',
				subject: 'feat(ui): add diagnostics sub-page',
				body: '',
			},
			{
				hash: '1234567890abcdef1234567890abcdef12345678',
				subject: 'perf(index): reduce cold-start allocations',
				body: '',
			},
			{
				hash: 'abcdef1234567890abcdef1234567890abcdef12',
				subject: 'docs(spec): update phased roadmap',
				body: '',
			},
		]);

		expect(notes).toBe(
			[
				'### Breaking changes',
				'',
				'- feat(search): support "quoted phrases" (a1b2c3d)',
				'',
				'### Features',
				'',
				'- feat(ui): add diagnostics sub-page (9988776)',
				'',
				'### Fixes',
				'',
				'- fix: handle trailing newline (ffeeddc)',
				'',
				'### Performance improvements',
				'',
				'- perf(index): reduce cold-start allocations (1234567)',
			].join('\n'),
		);
		expect(notes).not.toContain('chore(release)');
		expect(notes).not.toContain('docs(spec)');
	});

	it('parses CLI flags and rejects unknown or incomplete options', () => {
		expect(
			parseCliArgs([
				'--dry-run',
				'--promote-1.0.0',
				'--auto-notes',
				'--from',
				'0.1.0',
				'--to',
				'0.2.0',
			]),
		).toEqual({
			dryRun: true,
			promote100: true,
			notesOnly: false,
			applyReleaseNotes: false,
			cleanupReleaseNotes: false,
			autoNotes: true,
			fromTag: '0.1.0',
			toRef: '0.2.0',
			help: false,
		});

		expect(parseCliArgs(['--apply-release-notes'])).toEqual({
			dryRun: false,
			promote100: false,
			notesOnly: false,
			applyReleaseNotes: true,
			cleanupReleaseNotes: false,
			autoNotes: false,
			fromTag: null,
			toRef: 'HEAD',
			help: false,
		});

		expect(parseCliArgs(['--cleanup-release-notes'])).toEqual({
			dryRun: false,
			promote100: false,
			notesOnly: false,
			applyReleaseNotes: false,
			cleanupReleaseNotes: true,
			autoNotes: false,
			fromTag: null,
			toRef: 'HEAD',
			help: false,
		});

		expect(() => parseCliArgs(['--unknown'])).toThrow(/Unknown flag "--unknown"/);
		expect(() => parseCliArgs(['--from'])).toThrow(/Flag --from requires/);
	});
});

describe('version-bump.mjs — Prettier-compatible JSON formatting & SemVer validation', () => {
	const versionBumpScript = path.resolve(import.meta.dirname, '../../version-bump.mjs');

	it('writes 2-space indented JSON with trailing newline and rejects non-x.y.z versions', () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rhizome-version-bump-'));
		try {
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

			execFileSync(process.execPath, [versionBumpScript], {
				cwd: tmpDir,
				env: { ...process.env, npm_package_version: '0.2.0' },
			});

			const rawManifest = fs.readFileSync(path.join(tmpDir, 'manifest.json'), 'utf8');
			const rawVersions = fs.readFileSync(path.join(tmpDir, 'versions.json'), 'utf8');

			expect(rawManifest.endsWith('\n')).toBe(true);
			expect(rawManifest).not.toContain('\t');
			expect((JSON.parse(rawManifest) as { version: string }).version).toBe('0.2.0');

			expect(rawVersions).toBe('{\n  "0.2.0": "1.14.0"\n}\n');

			expect(() =>
				execFileSync(process.execPath, [versionBumpScript], {
					cwd: tmpDir,
					env: { ...process.env, npm_package_version: 'v0.3.0' },
					stdio: 'pipe',
				}),
			).toThrow();
			expect(() =>
				execFileSync(process.execPath, [versionBumpScript], {
					cwd: tmpDir,
					env: { ...process.env, npm_package_version: '01.2.0' },
					stdio: 'pipe',
				}),
			).toThrow();
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});

describe('scripts/release.mjs — postversion cleanup & dev bundle restoration', () => {
	it('removes .release-notes.md, restores dev main.js locally, tolerates closed Obsidian, and skips dev build in CI', async () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rhizome-postversion-'));
		try {
			fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
			fs.writeFileSync(path.join(tmpDir, 'src', 'main.ts'), 'export default class {}\n');
			const draftPath = path.join(tmpDir, '.release-notes.md');
			fs.writeFileSync(draftPath, 'Release summary.\n');

			let devBuilt = 0;
			let reloadCalls = 0;
			const resOpen = await cleanupAfterRelease(tmpDir, {
				env: {},
				buildDevBundle: async () => {
					devBuilt++;
				},
				reloadObsidian: async () => {
					reloadCalls++;
				},
				logInfo: () => {},
			});
			expect(fs.existsSync(draftPath)).toBe(false);
			expect(resOpen).toEqual({
				removedDraft: true,
				rebuiltDevBundle: true,
				reloadedObsidian: true,
			});
			expect(devBuilt).toBe(1);
			expect(reloadCalls).toBe(1);

			// Closed Obsidian or blocking modal must not fail postversion after commit + tag succeeded
			const infoLogs: string[] = [];
			const resClosed = await cleanupAfterRelease(tmpDir, {
				env: {},
				buildDevBundle: async () => {
					devBuilt++;
				},
				reloadObsidian: async () => {
					throw new Error('VAULT_NOT_READY');
				},
				logInfo: (msg) => infoLogs.push(msg),
			});
			expect(resClosed).toEqual({
				removedDraft: false,
				rebuiltDevBundle: true,
				reloadedObsidian: false,
			});
			expect(devBuilt).toBe(2);
			expect(infoLogs.some((m) => m.includes('VAULT_NOT_READY'))).toBe(true);

			// Dev-bundle build error must also degrade gracefully so postversion never fails after tag creation
			infoLogs.length = 0;
			const resBuildFail = await cleanupAfterRelease(tmpDir, {
				env: {},
				buildDevBundle: async () => {
					throw new Error('EBUSY main.js locked');
				},
				reloadObsidian: async () => {
					reloadCalls++;
				},
				logInfo: (msg) => infoLogs.push(msg),
			});
			expect(resBuildFail).toEqual({
				removedDraft: false,
				rebuiltDevBundle: false,
				reloadedObsidian: false,
			});
			expect(reloadCalls).toBe(1);
			expect(infoLogs.some((m) => m.includes('EBUSY main.js locked'))).toBe(true);

			// CI=true removes draft without rebuilding dev main.js
			fs.writeFileSync(draftPath, 'CI summary.\n');
			const resCi = await cleanupAfterRelease(tmpDir, {
				env: { CI: 'true' },
				buildDevBundle: async () => {
					devBuilt++;
				},
				reloadObsidian: async () => {
					reloadCalls++;
				},
				logInfo: () => {},
			});
			expect(fs.existsSync(draftPath)).toBe(false);
			expect(resCi).toEqual({
				removedDraft: true,
				rebuiltDevBundle: false,
				reloadedObsidian: false,
			});
			expect(devBuilt).toBe(2);
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});
