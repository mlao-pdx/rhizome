import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	REQUIRED_ZENSICAL_OUTPUTS,
	classifyChangedFileTier,
	computeWorkingTreeSha,
	parsePorcelainPaths,
	readVerifyPushStamp,
	runSmartVerifyPush,
	runZensicalDocsCheck,
	touchesLicenseInputs,
	touchesZensicalInputs,
	writeVerifyPushStamp,
} from '../../scripts/verify-push.mjs';

describe('scripts/verify-push.mjs — file-tier classification & CI parity triggers', () => {
	it('maps internal/spec docs to tier0, user-docs/Zensical to tier2, and code/config to tier3', () => {
		expect(classifyChangedFileTier('docs/spec/Task Management.md')).toBe('tier0-internal-docs');
		expect(classifyChangedFileTier('docs/dev/architecture-and-testing.md')).toBe(
			'tier0-internal-docs',
		);
		expect(classifyChangedFileTier('.kilo/command/release.md')).toBe('tier0-internal-docs');
		expect(classifyChangedFileTier('.kilo/skill/knip/SKILL.md')).toBe('tier0-internal-docs');
		expect(classifyChangedFileTier('AGENTS.md')).toBe('tier0-internal-docs');
		expect(classifyChangedFileTier('CLAUDE.md')).toBe('tier0-internal-docs');

		expect(classifyChangedFileTier('docs/user/index.md')).toBe('tier2-user-docs');
		expect(classifyChangedFileTier('docs/user/reference/query-syntax.md')).toBe(
			'tier2-user-docs',
		);
		expect(classifyChangedFileTier('README.md')).toBe('tier2-user-docs');
		expect(classifyChangedFileTier('CHANGELOG.md')).toBe('tier2-user-docs');
		expect(classifyChangedFileTier('zensical.toml')).toBe('tier2-user-docs');
		expect(classifyChangedFileTier('docs/requirements.txt')).toBe('tier2-user-docs');
		expect(classifyChangedFileTier('.github/actions/build-docs/action.yml')).toBe(
			'tier2-user-docs',
		);

		expect(classifyChangedFileTier('src/core/search/evaluator.ts')).toBe('tier3-code');
		expect(classifyChangedFileTier('tests/unit/user-docs.test.ts')).toBe('tier3-code');
		expect(classifyChangedFileTier('scripts/release.mjs')).toBe('tier3-code');
		expect(classifyChangedFileTier('package.json')).toBe('tier3-code');
		expect(classifyChangedFileTier('styles.css')).toBe('tier3-code');
		expect(classifyChangedFileTier('.github/workflows/lint.yml')).toBe('tier3-code');
	});

	it('detects Zensical and license-audit triggers from changed file lists', () => {
		expect(touchesZensicalInputs(['docs/spec/Uncertainty.md', 'README.md'])).toBe(false);
		expect(touchesZensicalInputs(['docs/user/ai-guide.md'])).toBe(true);
		expect(touchesZensicalInputs(['zensical.toml'])).toBe(true);
		expect(touchesZensicalInputs(['docs/requirements.txt'])).toBe(true);
		expect(touchesZensicalInputs(['.github/actions/build-docs/action.yml'])).toBe(true);

		expect(touchesLicenseInputs(['src/main.ts'])).toBe(false);
		expect(touchesLicenseInputs(['package.json'])).toBe(true);
		expect(touchesLicenseInputs(['package-lock.json'])).toBe(true);
		expect(touchesLicenseInputs(['THIRD-PARTY-NOTICES.md'])).toBe(true);
	});

	it('parses git status --porcelain paths including renames and quoted spaces', () => {
		const raw = [
			' M src/main.ts',
			'A  "docs/spec/Architecture and Code Health Specification.md"',
			'R  old/name.ts -> new/name.ts',
			'?? scripts/verify-push.mjs',
			'',
		].join('\n');

		expect(parsePorcelainPaths(raw)).toEqual([
			'src/main.ts',
			'docs/spec/Architecture and Code Health Specification.md',
			'new/name.ts',
			'scripts/verify-push.mjs',
		]);
	});
});

describe('scripts/verify-push.mjs — Option 1 + Option 2 smart verification & tree stamp', () => {
	const createGitStub = (state: {
		porcelain?: string;
		upstreamExists?: boolean;
		diffUpstreamToHead?: string[];
		headSubject?: string;
		headChangedFiles?: string[];
		parentToUpstreamFiles?: string[];
		beforePkg?: string;
		afterPkg?: string;
		beforeLock?: string;
		afterLock?: string;
	}) => {
		const beforePkg =
			state.beforePkg ??
			JSON.stringify({ name: 'rhizome', version: '0.4.0', scripts: { test: 'vitest' } });
		const afterPkg =
			state.afterPkg ??
			JSON.stringify({ name: 'rhizome', version: '0.5.0', scripts: { test: 'vitest' } });
		const beforeLock =
			state.beforeLock ??
			JSON.stringify({
				name: 'rhizome',
				version: '0.4.0',
				lockfileVersion: 3,
				packages: { '': { name: 'rhizome', version: '0.4.0' } },
			});
		const afterLock =
			state.afterLock ??
			JSON.stringify({
				name: 'rhizome',
				version: '0.5.0',
				lockfileVersion: 3,
				packages: { '': { name: 'rhizome', version: '0.5.0' } },
			});

		return (args: readonly string[]): string => {
			const key = args.join(' ');
			if (key === '-c core.quotepath=false status --porcelain') {
				return state.porcelain ?? '';
			}
			if (key === 'rev-parse --verify --quiet @{u}') {
				if (state.upstreamExists === false) {
					throw new Error('no upstream');
				}
				return 'origin/main\n';
			}
			if (key === '-c core.quotepath=false diff --name-only @{u}..HEAD') {
				return (state.diffUpstreamToHead ?? []).join('\n');
			}
			if (key === 'log -1 --format=%s HEAD') {
				return `${state.headSubject ?? 'feat: example'}\n`;
			}
			if (key === '-c core.quotepath=false diff-tree --no-commit-id --name-only -r HEAD') {
				return (state.headChangedFiles ?? state.diffUpstreamToHead ?? []).join('\n');
			}
			if (key === '-c core.quotepath=false diff --name-only @{u}..HEAD~1') {
				return (state.parentToUpstreamFiles ?? []).join('\n');
			}
			if (key === 'show HEAD~1:package.json') {
				return beforePkg;
			}
			if (key === 'show HEAD:package.json') {
				return afterPkg;
			}
			if (key === 'show HEAD~1:package-lock.json') {
				return beforeLock;
			}
			if (key === 'show HEAD:package-lock.json') {
				return afterLock;
			}
			throw new Error(`Unexpected git call: ${key}`);
		};
	};

	it('stamps treeSha after a full Tier 3 pass (pre-commit) and short-circuits on push when treeSha matches', () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rhizome-smart-stamp-'));
		try {
			const stampPath = path.join(tmpDir, 'verify-push-stamp.json');
			const firstRuns: string[] = [];

			// 1. Pre-commit dirty run on code changes -> executes full Tier 3 and writes stamp
			const preCommitRes = runSmartVerifyPush(tmpDir, {
				execGit: createGitStub({
					porcelain: ' M src/core/search/evaluator.ts\n',
					diffUpstreamToHead: [],
				}),
				computeTreeSha: () => 'deadbeef1234567890abcdef1234567890abcdef',
				stampPath,
				lockfileHash: 'lock-v1',
				nodeVersion: 'v24.0.0',
				fileExists: () => true,
				runCommand: (cmd) => firstRuns.push(cmd),
				logInfo: () => {},
			});

			expect(preCommitRes.mode).toBe('full');
			expect(preCommitRes.wroteStamp).toBe(true);
			expect(firstRuns).toEqual([
				'npm run check:commits',
				'prettier --check src/core/search/evaluator.ts',
				'npm run typecheck',
				'npm run check:health',
				'npm run check:knip',
				'npm run lint',
				'npm test',
			]);

			const savedStamp = readVerifyPushStamp(stampPath);
			expect(savedStamp?.treeSha).toBe('deadbeef1234567890abcdef1234567890abcdef');

			// 2. Subsequent git push on committed tree with identical treeSha -> instant stamp hit!
			const pushRuns: string[] = [];
			const pushRes = runSmartVerifyPush(tmpDir, {
				execGit: createGitStub({
					porcelain: '',
					diffUpstreamToHead: ['src/core/search/evaluator.ts'],
					headSubject: 'feat(search): tighten evaluator',
				}),
				computeTreeSha: () => 'deadbeef1234567890abcdef1234567890abcdef',
				stampPath,
				lockfileHash: 'lock-v1',
				nodeVersion: 'v24.0.0',
				fileExists: () => true,
				runCommand: (cmd) => pushRuns.push(cmd),
				logInfo: () => {},
			});

			expect(pushRes.mode).toBe('stamp-hit');
			expect(pushRuns).toEqual(['npm run check:commits']);

			// 3. Changing lockfileHash or forceFull bypasses stamp and re-verifies
			const forcedRuns: string[] = [];
			const forcedRes = runSmartVerifyPush(tmpDir, {
				forceFull: true,
				execGit: createGitStub({
					porcelain: '',
					diffUpstreamToHead: ['src/core/search/evaluator.ts'],
				}),
				computeTreeSha: () => 'deadbeef1234567890abcdef1234567890abcdef',
				stampPath,
				lockfileHash: 'lock-v1',
				nodeVersion: 'v24.0.0',
				fileExists: () => true,
				runCommand: (cmd) => forcedRuns.push(cmd),
				logInfo: () => {},
			});
			expect(forcedRes.mode).toBe('full');
			expect(forcedRuns).toContain('npm test');
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it('routes Tier 0 (spec/.kilo), Tier 1 (chore(release)), Tier 2 (user docs + Zensical), and Tier 3 + package.json/Zensical triggers accurately', () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rhizome-smart-tiers-'));
		try {
			const stampPath = path.join(tmpDir, 'stamp.json');

			// Tier 0: spec + .kilo only -> commits + targeted prettier only
			const tier0Runs: string[] = [];
			const tier0Res = runSmartVerifyPush(tmpDir, {
				execGit: createGitStub({
					diffUpstreamToHead: [
						'docs/spec/Task Management.md',
						'.kilo/command/release.md',
					],
				}),
				computeTreeSha: () => '1111',
				stampPath,
				fileExists: () => true,
				runCommand: (cmd) => tier0Runs.push(cmd),
				logInfo: () => {},
			});
			expect(tier0Res.mode).toBe('tier0-internal-docs');
			expect(tier0Res.wroteStamp).toBe(false);
			expect(tier0Runs).toEqual([
				'npm run check:commits',
				'prettier --check docs/spec/Task Management.md .kilo/command/release.md',
			]);

			// Tier 2: docs/user + zensical.toml -> commits + targeted prettier + user-docs.test.ts + docs:check
			const tier2Runs: string[] = [];
			const tier2Res = runSmartVerifyPush(tmpDir, {
				execGit: createGitStub({
					diffUpstreamToHead: ['docs/user/reference/query-syntax.md', 'zensical.toml'],
				}),
				computeTreeSha: () => '2222',
				stampPath,
				fileExists: () => true,
				runCommand: (cmd) => tier2Runs.push(cmd),
				logInfo: () => {},
			});
			expect(tier2Res.mode).toBe('tier2-user-docs');
			expect(tier2Runs).toEqual([
				'npm run check:commits',
				'prettier --check docs/user/reference/query-syntax.md zensical.toml',
				'npx vitest run tests/unit/user-docs.test.ts',
				'npm run docs:check',
			]);

			// Tier 2: README.md only (outside Zensical docs/user) -> skips Zensical build, still runs user-docs.test.ts
			const readmeRuns: string[] = [];
			const readmeRes = runSmartVerifyPush(tmpDir, {
				execGit: createGitStub({
					diffUpstreamToHead: ['README.md'],
				}),
				computeTreeSha: () => '2223',
				stampPath,
				fileExists: () => true,
				runCommand: (cmd) => readmeRuns.push(cmd),
				logInfo: () => {},
			});
			expect(readmeRes.mode).toBe('tier2-user-docs');
			expect(readmeRuns).toEqual([
				'npm run check:commits',
				'prettier --check README.md',
				'npx vitest run tests/unit/user-docs.test.ts',
			]);

			// Tier 1: Release commit -> commits + targeted prettier + health + user-docs + docs:check (since ai-guide.md changed)
			const releaseRuns: string[] = [];
			const releaseRes = runSmartVerifyPush(tmpDir, {
				execGit: createGitStub({
					headSubject: 'chore(release): 0.5.0',
					diffUpstreamToHead: [
						'package.json',
						'manifest.json',
						'CHANGELOG.md',
						'README.md',
						'docs/user/ai-guide.md',
					],
				}),
				computeTreeSha: () => '3333',
				stampPath,
				fileExists: () => true,
				runCommand: (cmd) => releaseRuns.push(cmd),
				logInfo: () => {},
			});
			expect(releaseRes.mode).toBe('release-fast-path');
			expect(releaseRuns).toEqual([
				'npm run check:commits',
				'prettier --check package.json manifest.json CHANGELOG.md README.md docs/user/ai-guide.md',
				'npm run check:health',
				'npx vitest run tests/unit/user-docs.test.ts',
				'npm run docs:check',
			]);

			// Tier 3 with package.json + docs/user touched -> includes check:licenses + docs:check so lint.yml cannot fail remotely
			const tier3FullRuns: string[] = [];
			const tier3Res = runSmartVerifyPush(tmpDir, {
				execGit: createGitStub({
					diffUpstreamToHead: [
						'package.json',
						'src/core/templates/icon-filter.ts',
						'docs/user/reference/filters-links-and-text.md',
					],
				}),
				computeTreeSha: () => '4444',
				stampPath,
				fileExists: () => true,
				runCommand: (cmd) => tier3FullRuns.push(cmd),
				logInfo: () => {},
			});
			expect(tier3Res.mode).toBe('full');
			expect(tier3FullRuns).toEqual([
				'npm run check:commits',
				'prettier --check package.json src/core/templates/icon-filter.ts docs/user/reference/filters-links-and-text.md',
				'npm run typecheck',
				'npm run check:health',
				'npm run check:knip',
				'npm run check:licenses',
				'npm run lint',
				'npm test',
				'npm run docs:check',
			]);

			// Release-subject commit that tampers with package.json scripts/deps -> falls back to full Tier 3
			const tamperedPkgRuns: string[] = [];
			const tamperedPkgRes = runSmartVerifyPush(tmpDir, {
				execGit: createGitStub({
					headSubject: 'chore(release): 0.5.0',
					diffUpstreamToHead: ['package.json', 'CHANGELOG.md'],
					afterPkg: JSON.stringify({
						name: 'rhizome',
						version: '0.5.0',
						scripts: { test: 'echo bypassed' },
					}),
				}),
				computeTreeSha: () => '5555',
				stampPath,
				fileExists: () => true,
				runCommand: (cmd) => tamperedPkgRuns.push(cmd),
				logInfo: () => {},
			});
			expect(tamperedPkgRes.mode).toBe('full');
			expect(tamperedPkgRuns).toContain('npm test');

			// Release-subject commit stacked atop an unpushed code commit -> falls back to full Tier 3
			const stackedRes = runSmartVerifyPush(tmpDir, {
				execGit: createGitStub({
					headSubject: 'chore(release): 0.5.0',
					diffUpstreamToHead: [
						'src/core/search/evaluator.ts',
						'package.json',
						'CHANGELOG.md',
					],
					headChangedFiles: ['package.json', 'CHANGELOG.md'],
					parentToUpstreamFiles: ['src/core/search/evaluator.ts'],
				}),
				computeTreeSha: () => '6666',
				stampPath,
				fileExists: () => true,
				runCommand: () => {},
				logInfo: () => {},
			});
			expect(stackedRes.mode).toBe('full');
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it('handles corrupt stamp files gracefully without throwing', () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rhizome-corrupt-stamp-'));
		try {
			const stampPath = path.join(tmpDir, 'bad.json');
			fs.writeFileSync(stampPath, '{not valid json');
			expect(readVerifyPushStamp(stampPath)).toBeNull();

			writeVerifyPushStamp(stampPath, {
				treeSha: 'abc',
				nodeVersion: 'v24.0.0',
				lockfileHash: 'h1',
				verifiedAt: '2026-12-31T00:00:00.000Z',
			});
			expect(readVerifyPushStamp(stampPath)?.treeSha).toBe('abc');
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it('computes identical read-only Git blob manifest digest pre-commit (dirty) and post-commit (clean) without writing to .git', () => {
		const gitBlobSha1 = (content: string) => {
			const buf = Buffer.from(content, 'utf8');
			return createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
		};

		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rhizome-readonly-tree-'));
		try {
			fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
			const unchangedContent = 'export const keep = true;\n';
			const modifiedAfterContent = 'export const edited = 2;\n';
			const addedContent = 'export const brandNew = "ok";\n';

			fs.writeFileSync(path.join(tmpDir, 'src', 'keep.ts'), unchangedContent);
			fs.writeFileSync(path.join(tmpDir, 'src', 'edit.ts'), modifiedAfterContent);
			fs.writeFileSync(path.join(tmpDir, 'src', 'added.ts'), addedContent);
			// deleted.ts was in HEAD, removed from disk

			const gitCalls: string[] = [];
			const dirtySha = computeWorkingTreeSha(tmpDir, {
				execGit: (args) => {
					const key = args.join(' ');
					gitCalls.push(key);
					if (key === '-c core.quotepath=false ls-tree -r HEAD') {
						return [
							`100644 blob ${gitBlobSha1(unchangedContent)}\tsrc/keep.ts`,
							`100644 blob ${gitBlobSha1('export const edited = 1;\n')}\tsrc/edit.ts`,
							`100644 blob ${gitBlobSha1('old\n')}\tsrc/deleted.ts`,
						].join('\n');
					}
					if (key === '-c core.quotepath=false status --porcelain -uall') {
						return [' M src/edit.ts', ' D src/deleted.ts', '?? src/added.ts'].join(
							'\n',
						);
					}
					throw new Error(`Unexpected mutating or unknown git call: ${key}`);
				},
			});

			expect(dirtySha).toMatch(/^[0-9a-f]{64}$/);
			expect(gitCalls.some((c) => c.startsWith('add ') || c.includes('write-tree'))).toBe(
				false,
			);

			// Simulate committing those exact changes -> clean status + updated ls-tree -r HEAD
			const postCommitCleanSha = computeWorkingTreeSha(tmpDir, {
				execGit: (args) => {
					const key = args.join(' ');
					if (key === '-c core.quotepath=false ls-tree -r HEAD') {
						return [
							`100644 blob ${gitBlobSha1(addedContent)}\tsrc/added.ts`,
							`100644 blob ${gitBlobSha1(modifiedAfterContent)}\tsrc/edit.ts`,
							`100644 blob ${gitBlobSha1(unchangedContent)}\tsrc/keep.ts`,
						].join('\n');
					}
					if (key === '-c core.quotepath=false status --porcelain -uall') {
						return '';
					}
					throw new Error(`Unexpected git call: ${key}`);
				},
			});

			expect(postCommitCleanSha).toBe(dirtySha);

			// If lint-staged reformats 1 byte during commit, post-commit SHA diverges (invalidating stamp)
			const reformattedSha = computeWorkingTreeSha(tmpDir, {
				execGit: (args) => {
					const key = args.join(' ');
					if (key === '-c core.quotepath=false ls-tree -r HEAD') {
						return [
							`100644 blob ${gitBlobSha1("export const brandNew = 'ok';\n")}\tsrc/added.ts`,
							`100644 blob ${gitBlobSha1(modifiedAfterContent)}\tsrc/edit.ts`,
							`100644 blob ${gitBlobSha1(unchangedContent)}\tsrc/keep.ts`,
						].join('\n');
					}
					if (key === '-c core.quotepath=false status --porcelain -uall') {
						return '';
					}
					throw new Error(`Unexpected git call: ${key}`);
				},
			});
			expect(reformattedSha).not.toBe(dirtySha);
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it('blocks partial-commit stamp bypasses under --pre-push while allowing stamp hits on a verified HEAD even with later unstaged edits', () => {
		const gitBlobSha1 = (content: string) => {
			const buf = Buffer.from(content, 'utf8');
			return createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
		};

		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rhizome-prepush-guard-'));
		try {
			const stampPath = path.join(tmpDir, 'stamp.json');
			fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
			const aContent = 'import { b } from "./b"; export const a = b;\n';
			const bContent = 'export const b = 42;\n';
			fs.writeFileSync(path.join(tmpDir, 'src', 'a.ts'), aContent);
			fs.writeFileSync(path.join(tmpDir, 'src', 'b.ts'), bContent);

			// 1. Pre-commit run with dirty a.ts + untracked b.ts -> writes working-tree stamp (a + b)
			const preCommitExecGit = (args: readonly string[]): string => {
				const key = args.join(' ');
				if (key === '-c core.quotepath=false ls-tree -r HEAD') {
					return `100644 blob ${gitBlobSha1('export const a = 1;\n')}\tsrc/a.ts`;
				}
				if (
					key === '-c core.quotepath=false status --porcelain -uall' ||
					key === '-c core.quotepath=false status --porcelain'
				) {
					return [' M src/a.ts', '?? src/b.ts'].join('\n');
				}
				if (key === 'rev-parse --verify --quiet @{u}') {
					return 'origin/main\n';
				}
				if (key === '-c core.quotepath=false diff --name-only @{u}..HEAD') {
					return '';
				}
				throw new Error(`Unexpected git call: ${key}`);
			};

			const initialRes = runSmartVerifyPush(tmpDir, {
				execGit: preCommitExecGit,
				stampPath,
				lockfileHash: 'lock1',
				nodeVersion: 'v24.0.0',
				fileExists: () => true,
				runCommand: () => {},
				logInfo: () => {},
			});
			expect(initialRes.mode).toBe('full');
			expect(initialRes.wroteStamp).toBe(true);

			// 2. Partial commit: user committed ONLY a.ts (HEAD has a.ts, b.ts is still ?? untracked!)
			// Under prePush: true, HEAD's pure manifest lacks b.ts (no stamp hit!) AND working tree is dirty -> MUST throw!
			const partialCommitExecGit = (args: readonly string[]): string => {
				const key = args.join(' ');
				if (key === '-c core.quotepath=false ls-tree -r HEAD') {
					return `100644 blob ${gitBlobSha1(aContent)}\tsrc/a.ts`;
				}
				if (
					key === '-c core.quotepath=false status --porcelain -uall' ||
					key === '-c core.quotepath=false status --porcelain'
				) {
					return '?? src/b.ts\n';
				}
				if (key === 'rev-parse --verify --quiet @{u}') {
					return 'origin/main\n';
				}
				if (key === '-c core.quotepath=false diff --name-only @{u}..HEAD') {
					return 'src/a.ts\n';
				}
				throw new Error(`Unexpected git call: ${key}`);
			};

			expect(() =>
				runSmartVerifyPush(tmpDir, {
					prePush: true,
					execGit: partialCommitExecGit,
					stampPath,
					lockfileHash: 'lock1',
					nodeVersion: 'v24.0.0',
					fileExists: () => true,
					runCommand: () => {},
					logInfo: () => {},
				}),
			).toThrow(/uncommitted changes exist in the working tree/i);

			// 3. Complete commit: user committed BOTH a.ts and b.ts (HEAD matches stamp!), then started editing notes.md
			// Under prePush: true, pure HEAD manifest matches stamp -> safe instant stamp-hit!
			const fullCommitPlusScratchExecGit = (args: readonly string[]): string => {
				const key = args.join(' ');
				if (key === '-c core.quotepath=false ls-tree -r HEAD') {
					return [
						`100644 blob ${gitBlobSha1(aContent)}\tsrc/a.ts`,
						`100644 blob ${gitBlobSha1(bContent)}\tsrc/b.ts`,
					].join('\n');
				}
				if (
					key === '-c core.quotepath=false status --porcelain -uall' ||
					key === '-c core.quotepath=false status --porcelain'
				) {
					return '?? scratch-notes.md\n';
				}
				throw new Error(`Unexpected git call: ${key}`);
			};

			const completeRes = runSmartVerifyPush(tmpDir, {
				prePush: true,
				execGit: fullCommitPlusScratchExecGit,
				stampPath,
				lockfileHash: 'lock1',
				nodeVersion: 'v24.0.0',
				fileExists: () => true,
				runCommand: () => {},
				logInfo: () => {},
			});
			expect(completeRes.mode).toBe('stamp-hit');
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it('keeps npm run lint uncached in package.json so typescript-eslint projectService cross-file rules never go stale', () => {
		const repoPkg = JSON.parse(
			fs.readFileSync(path.resolve(import.meta.dirname, '../../package.json'), 'utf8'),
		) as { scripts: Record<string, string> };
		expect(repoPkg.scripts.lint).toBe('eslint .');
		expect(repoPkg.scripts.lint).not.toContain('--cache');

		const prePushHook = fs.readFileSync(
			path.resolve(import.meta.dirname, '../../.husky/pre-push'),
			'utf8',
		);
		expect(prePushHook).toContain('--pre-push');
	});
});

describe('scripts/verify-push.mjs — local Zensical docs:check runner', () => {
	it('bootstraps .venv via uv when missing, runs zensical build --clean --strict, and verifies required outputs', () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rhizome-zensical-'));
		try {
			fs.mkdirSync(path.join(tmpDir, 'docs'), { recursive: true });
			fs.writeFileSync(path.join(tmpDir, 'docs', 'requirements.txt'), 'zensical==0.1.6\n');

			const spawned: Array<{ bin: string; args: readonly string[] }> = [];
			const res = runZensicalDocsCheck(tmpDir, {
				env: {},
				resolveBinary: (name) => (name === 'uv' ? '/usr/local/bin/uv' : null),
				spawnBin: (bin, args, cwd) => {
					spawned.push({ bin, args });
					if (bin.endsWith('zensical')) {
						for (const rel of REQUIRED_ZENSICAL_OUTPUTS) {
							const outPath = path.join(cwd, rel);
							fs.mkdirSync(path.dirname(outPath), { recursive: true });
							fs.writeFileSync(outPath, 'built content\n');
						}
					} else if (args[0] === 'pip') {
						const binDir = path.join(cwd, '.venv', 'bin');
						fs.mkdirSync(binDir, { recursive: true });
						fs.writeFileSync(path.join(binDir, 'zensical'), '#!/bin/sh\n');
					}
				},
				logInfo: () => {},
			});

			expect(res.skipped).toBe(false);
			expect(res.bootstrappedVenv).toBe(true);
			expect(res.verifiedOutputs).toEqual(REQUIRED_ZENSICAL_OUTPUTS);
			expect(spawned.map((s) => [path.basename(s.bin), ...s.args])).toEqual([
				['uv', 'venv', '--no-cache', '.venv'],
				[
					'uv',
					'pip',
					'install',
					'--no-cache',
					'--python',
					path.join(tmpDir, '.venv', 'bin', 'python'),
					'-r',
					'docs/requirements.txt',
				],
				['zensical', 'build', '--clean', '--strict'],
			]);

			// Second run with unchanged docs/requirements.txt skips venv bootstrap!
			spawned.length = 0;
			const secondRes = runZensicalDocsCheck(tmpDir, {
				env: {},
				resolveBinary: (name) => (name === 'uv' ? '/usr/local/bin/uv' : null),
				spawnBin: (bin, args) => {
					spawned.push({ bin, args });
				},
				logInfo: () => {},
			});
			expect(secondRes.bootstrappedVenv).toBe(false);
			expect(spawned).toHaveLength(1);
			expect(path.basename(spawned[0]!.bin)).toBe('zensical');

			// Fails loudly if Zensical omits an expected output (e.g. site/llms.txt)
			expect(() =>
				runZensicalDocsCheck(tmpDir, {
					env: {},
					resolveBinary: () => '/usr/local/bin/uv',
					spawnBin: (_bin, _args, cwd) => {
						fs.rmSync(path.join(cwd, 'site', 'llms.txt'), { force: true });
					},
					logInfo: () => {},
				}),
			).toThrow(/Missing or empty expected Zensical output: site\/llms\.txt/);

			// Skips cleanly in CI=true (where lint.yml runs its own docs job)
			const ciRes = runZensicalDocsCheck(tmpDir, {
				env: { CI: 'true' },
				logInfo: () => {},
			});
			expect(ciRes.skipped).toBe(true);
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it('keeps REQUIRED_ZENSICAL_OUTPUTS in exact 1:1 parity with .github/actions/build-docs/action.yml', () => {
		const actionYml = fs.readFileSync(
			path.resolve(import.meta.dirname, '../../.github/actions/build-docs/action.yml'),
			'utf8',
		);
		const loopMatch = /for required_file in([\s\S]*?)\bdo\b/.exec(actionYml);
		expect(loopMatch).not.toBeNull();
		const actionOutputs = loopMatch![1]!
			.replace(/\\\r?\n/g, ' ')
			.trim()
			.split(/\s+/)
			.filter((s) => s.length > 0);
		expect(REQUIRED_ZENSICAL_OUTPUTS).toEqual(actionOutputs);
	});
});
