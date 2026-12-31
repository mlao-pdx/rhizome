import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	ALLOWED_COMMIT_TYPES,
	runCheckCommitMsgCli,
	stripGitCommentLines,
	validateCommitMessage,
	validateCommitRange,
} from '../../scripts/check-commit-msg.mjs';

describe('scripts/check-commit-msg.mjs — Conventional Commits validation', () => {
	it('accepts valid Conventional Commit headers across all standard types, scopes, breaking bangs, and issue refs', () => {
		expect(ALLOWED_COMMIT_TYPES).toEqual([
			'feat',
			'fix',
			'docs',
			'style',
			'refactor',
			'perf',
			'test',
			'build',
			'ci',
			'chore',
			'revert',
		]);

		const validMessages = [
			'feat: add inline property parser',
			'feat(templates): add property-based filter pipeline cohesion (#14)',
			'fix(obsidian-bdd): handle empty frontmatter block',
			'refactor(search)!: drop legacy bare-term grammar',
			'feat!: redesign inline property grammar',
			'chore(release): 0.5.0',
			'docs(user-guide): clarify template precedence over Obsidian default template',
			'perf(adapters): skip redundant reconcile and freeze work',
			'test(templates): add property-based filter pipeline cohesion and 4VL invariants',
			'build(deps-dev): bump vite from 8.3.5 to 8.4.4',
			'ci(workflows): streamline CI triggers and add local pre-push verification gate',
			'style(editor): increase selector specificity for rhizome line numbers',
			'revert(search): restore previous coercion behavior',
			'feat(inline): add `◊` inline expressions\n\nBody paragraph explaining the change.\n\nRefs #13',
		];

		for (const msg of validMessages) {
			const res = validateCommitMessage(msg);
			expect(res.ok, `Expected "${msg}" to be valid`).toBe(true);
		}

		const scopedBreaking = validateCommitMessage('refactor(api)!: retire diagnoseVaultQuery');
		expect(scopedBreaking).toEqual({
			ok: true,
			parsed: {
				type: 'refactor',
				scope: 'api',
				breaking: true,
				description: 'retire diagnoseVaultQuery',
			},
		});
	});

	it('allows Git-generated Merge and Revert subjects transparently', () => {
		expect(validateCommitMessage("Merge branch 'main' of github.com:mlao-pdx/rhizome")).toEqual(
			{
				ok: true,
				ignoredMergeOrRevert: true,
			},
		);
		expect(
			validateCommitMessage(
				'Merge pull request #21 from mlao-pdx/dependabot/npm_and_yarn/vite-8.4.4',
			),
		).toEqual({
			ok: true,
			ignoredMergeOrRevert: true,
		});
		expect(validateCommitMessage('Revert "feat(search): add fuzzy flag"')).toEqual({
			ok: true,
			ignoredMergeOrRevert: true,
		});
	});

	it('strips Git editor comment lines and scissors cut-lines when reading COMMIT_EDITMSG', () => {
		const rawEditMsg = [
			'fix(completion): trigger option hints after argument colons',
			'',
			'Ensure completion context stays open after typing `:`.',
			'# Please enter the commit message for your changes. Lines starting',
			"# with '#' will be ignored, and an empty message aborts the commit.",
			'#',
			'# ------------------------ >8 ------------------------',
			'# Do not modify or remove the line above.',
			'diff --git a/src/main.ts b/src/main.ts',
			'+not actually part of the commit message even without # prefix',
			'<｜DSML｜ calls> in diff below scissors must not trip message check',
		].join('\n');

		const stripped = stripGitCommentLines(rawEditMsg);
		expect(stripped).toBe(
			'fix(completion): trigger option hints after argument colons\n\nEnsure completion context stays open after typing `:`.',
		);

		const res = validateCommitMessage(rawEditMsg, { stripComments: true });
		expect(res.ok).toBe(true);
	});

	it('preserve markdown headings in commit bodies when stripComments is false (stored Git commits)', () => {
		const storedCommitWithHeading = [
			'docs(release): clarify changelog sections',
			'',
			'### Notes',
			'Keep markdown headings intact in stored git log bodies.',
		].join('\n');

		expect(validateCommitMessage(storedCommitWithHeading, { stripComments: false }).ok).toBe(
			true,
		);
	});

	it('rejects empty messages, non-Conventional headers, missing blank separator line, and malformed scopes', () => {
		const cases: ReadonlyArray<{ msg: string; match: RegExp }> = [
			{ msg: '', match: /empty/i },
			{ msg: '   \n\n  ', match: /empty/i },
			{ msg: 'Update SECURITY.md', match: /Conventional Commit/i },
			{
				msg: "I'll analyze the changes to understand the scope and generate an appropriate commit message.",
				match: /Conventional Commit/i,
			},
			{ msg: '`feat(templates): stray leading backtick', match: /Conventional Commit/i },
			{ msg: 'feature(ui): unknown commit type', match: /Conventional Commit/i },
			{ msg: 'FEAT: uppercase type is invalid', match: /Conventional Commit/i },
			{ msg: 'feat(): empty scope is invalid', match: /Conventional Commit/i },
			{ msg: 'feat( templates ): spaces in scope', match: /Conventional Commit/i },
			{ msg: 'feat:missing space after colon', match: /Conventional Commit/i },
			{ msg: 'feat: ', match: /Conventional Commit/i },
			{ msg: 'feat: trailing period.', match: /period/i },
			{
				msg: `feat(templates): ${'x'.repeat(90)}`,
				match: /100 characters/i,
			},
			{
				msg: 'feat(ui): missing blank line before body\nimmediate second line',
				match: /blank line/i,
			},
		];

		for (const { msg, match } of cases) {
			const res = validateCommitMessage(msg);
			expect(res.ok, `Expected "${msg}" to fail`).toBe(false);
			if (!res.ok) {
				expect(res.errors.join('\n')).toMatch(match);
			}
		}
	});

	it('rejects leaked LLM tool-call markup and reasoning tags anywhere in subject or body', () => {
		// Exact historical leak from commit 6a34f66cdd5a06ebc0a931e5133186419a4ad272
		const dsmlLeak = [
			'<｜DSML｜ calls>',
			'<｜DSML｜ invoke name="read">',
			'<｜DSML｜ parameter name="filePath" string="true">tests/properties/filter-pipeline-cohesion.properties.test.ts</｜DSML｜ parameter>',
			'</｜DSML｜ invoke>',
			'</｜DSML｜ calls>',
		].join('\n');
		const dsmlRes = validateCommitMessage(dsmlLeak);
		expect(dsmlRes.ok).toBe(false);
		if (!dsmlRes.ok) {
			expect(dsmlRes.errors.join('\n')).toMatch(/tool-call|markup/i);
		}

		// Valid header, but leaked markup in the commit body must also be rejected!
		const bodyLeakCases = [
			'feat(search): add operator\n\n<｜DSML｜ invoke name="bash">',
			'feat(search): add operator\n\n<|tool_call|>read</|tool_call|>',
			'feat(search): add operator\n\n<tool_call>{"name":"read"}</tool_call>',
			'feat(search): add operator\n\n<function_calls><invoke name="read"/></function_calls>',
			'feat(search): add operator\n\n<thinking>Let me inspect the diff</thinking>',
		];
		for (const msg of bodyLeakCases) {
			const res = validateCommitMessage(msg);
			expect(res.ok, `Expected body leak "${msg}" to fail`).toBe(false);
			if (!res.ok) {
				expect(res.errors.join('\n')).toMatch(/tool-call|markup/i);
			}
		}
	});
});

describe('scripts/check-commit-msg.mjs — range validation & CLI modes', () => {
	const BASELINE = 'd9265d71ee12ce72eb4550710b9d0ade637c9597';

	it('validates COMMIT_EDITMSG file path in hook mode (including "(empty)" fallback) and returns exit code 0 / 1', () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rhizome-commit-msg-'));
		try {
			const msgFile = path.join(tmpDir, 'COMMIT_EDITMSG');

			fs.writeFileSync(
				msgFile,
				'feat(editor): add context-aware autocomplete\n# comment line ignored\n',
			);
			const okOut: string[] = [];
			const okErr: string[] = [];
			expect(
				runCheckCommitMsgCli([msgFile], {
					stdout: (s) => okOut.push(s),
					stderr: (s) => okErr.push(s),
				}),
			).toBe(0);
			expect(okOut).toEqual([]);
			expect(okErr).toEqual([]);

			fs.writeFileSync(msgFile, '<｜DSML｜ calls>\n# comment\n');
			const badErr: string[] = [];
			expect(
				runCheckCommitMsgCli([msgFile], {
					stdout: () => {},
					stderr: (s) => badErr.push(s),
				}),
			).toBe(1);
			expect(badErr.join('\n')).toMatch(/Invalid commit message/i);

			fs.writeFileSync(msgFile, '# comment-only empty buffer\n');
			const emptyErr: string[] = [];
			expect(
				runCheckCommitMsgCli([msgFile], {
					stdout: () => {},
					stderr: (s) => emptyErr.push(s),
				}),
			).toBe(1);
			expect(emptyErr.join('\n')).toContain('Invalid commit message: "(empty)"');
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it('uses raw %B format with --end-of-options so multi-line commits missing a blank separator line are caught in range checks', () => {
		const rawLog = [
			'aaa1111111111111111111111111111111111111\x1ffeat(release): fast-path verify:push\n\nBody text.\n\x1e',
			'bbb2222222222222222222222222222222222222\x1ffeat(ui): add toggle\nbody without blank line\n\x1e',
			'ccc3333333333333333333333333333333333333\x1f<｜DSML｜ calls>\n<｜DSML｜ invoke name="read">\n\x1e',
		].join('');

		const rangeRes = validateCommitRange({
			repoRoot: '/repo',
			rangeSpec: 'origin/main..HEAD',
			execGit: (args) => {
				expect(args).toEqual([
					'log',
					'--format=%H%x1f%B%x1e',
					'--end-of-options',
					'origin/main..HEAD',
				]);
				return rawLog;
			},
		});
		expect(rangeRes.ok).toBe(false);
		expect(rangeRes.rangeSpec).toBe('origin/main..HEAD');
		expect(rangeRes.checkedCount).toBe(3);
		expect(rangeRes.invalidCommits).toHaveLength(2);
		expect(rangeRes.invalidCommits[0]?.shortHash).toBe('bbb2222');
		expect(rangeRes.invalidCommits[0]?.subject).toBe('feat(ui): add toggle');
		expect(rangeRes.invalidCommits[0]?.errors.join('\n')).toMatch(/blank line/i);
		expect(rangeRes.invalidCommits[1]?.shortHash).toBe('ccc3333');
		expect(rangeRes.invalidCommits[1]?.errors.join('\n')).toMatch(/tool-call|markup/i);
	});

	it('rejects option-like revision specs starting with "-" in validateCommitRange, --range, and --from-base', () => {
		expect(() =>
			validateCommitRange({
				repoRoot: '/repo',
				rangeSpec: '--output=/tmp/pwn',
				execGit: () => '',
			}),
		).toThrow(/must not start with "-"/i);

		expect(() =>
			validateCommitRange({
				repoRoot: '/repo',
				revisionSpecs: ['HEAD', '--grep=foo'],
				execGit: () => '',
			}),
		).toThrow(/must not start with "-"/i);

		const rangeErr: string[] = [];
		expect(
			runCheckCommitMsgCli(['--range', '--output=/tmp/pwn'], {
				repoRoot: '/repo',
				execGit: () => {
					throw new Error('git must not be invoked on option-like --range');
				},
				stdout: () => {},
				stderr: (s) => rangeErr.push(s),
			}),
		).toBe(1);
		expect(rangeErr.join('\n')).toMatch(/must not start with "-"/i);

		const baseErr: string[] = [];
		expect(
			runCheckCommitMsgCli(['--from-base', '--upload-pack=evil'], {
				repoRoot: '/repo',
				execGit: () => {
					throw new Error('git must not be invoked on option-like --from-base');
				},
				stdout: () => {},
				stderr: (s) => baseErr.push(s),
			}),
		).toBe(1);
		expect(baseErr.join('\n')).toMatch(/must not start with "-"/i);
	});

	it('excludes pre-enforcement baseline commits in --verify-unpushed even when @{u} lags behind baseline or is absent', () => {
		const seenCalls: string[] = [];
		const errLines: string[] = [];
		const exitCode = runCheckCommitMsgCli(['--verify-unpushed'], {
			repoRoot: '/repo',
			execGit: (args) => {
				const key = args.join(' ');
				seenCalls.push(key);
				if (key === 'rev-parse --verify --quiet @{u}') {
					return 'origin/main\n';
				}
				if (key === `cat-file -e --end-of-options ${BASELINE}^{commit}`) {
					return '';
				}
				if (key === `log --format=%H%x1f%B%x1e --end-of-options HEAD ^@{u} ^${BASELINE}`) {
					return 'ccc3333333333333333333333333333333333333\x1ftest(templates): add cohesion invariants\n\x1e';
				}
				throw new Error(`Unexpected git command: ${key}`);
			},
			stdout: () => {},
			stderr: (s) => errLines.push(s),
		});
		expect(exitCode).toBe(0);
		expect(errLines).toEqual([]);
		expect(seenCalls).toContain(
			`log --format=%H%x1f%B%x1e --end-of-options HEAD ^@{u} ^${BASELINE}`,
		);

		// When branch has no @{u} but baseline exists locally, validates HEAD ^BASELINE (all commits since baseline!)
		const noUpstreamBaselineCalls: string[] = [];
		const noUpstreamBaselineExit = runCheckCommitMsgCli(['--verify-unpushed'], {
			repoRoot: '/repo',
			execGit: (args) => {
				const key = args.join(' ');
				noUpstreamBaselineCalls.push(key);
				if (key === 'rev-parse --verify --quiet @{u}') {
					throw new Error('no upstream');
				}
				if (key === `cat-file -e --end-of-options ${BASELINE}^{commit}`) {
					return '';
				}
				if (key === `log --format=%H%x1f%B%x1e --end-of-options HEAD ^${BASELINE}`) {
					return 'ddd4444444444444444444444444444444444444\x1fbad message\n\x1e';
				}
				throw new Error(`Unexpected git command: ${key}`);
			},
			stdout: () => {},
			stderr: (s) => errLines.push(s),
		});
		expect(noUpstreamBaselineExit).toBe(1);
		expect(errLines.join('\n')).toMatch(/ddd4444/);

		// When neither @{u} nor baseline exists (e.g. brand-new synthetic repo), falls back to -1 HEAD
		const standaloneExit = runCheckCommitMsgCli(['--verify-unpushed'], {
			repoRoot: '/repo',
			execGit: (args) => {
				const key = args.join(' ');
				if (key === 'rev-parse --verify --quiet @{u}') {
					throw new Error('no upstream');
				}
				if (key === `cat-file -e --end-of-options ${BASELINE}^{commit}`) {
					throw new Error('no baseline');
				}
				if (key === 'log -1 --format=%H%x1f%B%x1e HEAD') {
					return 'eee5555555555555555555555555555555555555\x1fchore: standalone init\n\x1e';
				}
				throw new Error(`Unexpected git command: ${key}`);
			},
			stdout: () => {},
			stderr: () => {},
		});
		expect(standaloneExit).toBe(0);
	});

	it('excludes pre-enforcement baseline on --from-base across zero OIDs, diverged pre-baseline bases, and shallow checkouts', () => {
		// 1. Zero OID (new branch push) with reachable baseline -> HEAD ^BASELINE
		const zeroCalls: string[] = [];
		expect(
			runCheckCommitMsgCli(['--from-base', '0000000000000000000000000000000000000000'], {
				repoRoot: '/repo',
				execGit: (args) => {
					const key = args.join(' ');
					zeroCalls.push(key);
					if (key === `cat-file -e --end-of-options ${BASELINE}^{commit}`) {
						return '';
					}
					if (key === `log --format=%H%x1f%B%x1e --end-of-options HEAD ^${BASELINE}`) {
						return 'eee5555555555555555555555555555555555555\x1fci(commits): enforce Conventional Commits\n\x1e';
					}
					throw new Error(`Unexpected git args: ${key}`);
				},
				stdout: () => {},
				stderr: () => {},
			}),
		).toBe(0);
		expect(zeroCalls).toContain(`log --format=%H%x1f%B%x1e --end-of-options HEAD ^${BASELINE}`);

		// 2. Diverged pre-baseline BEFORE_SHA (force-push onto post-baseline main):
		// excludes BOTH ^BEFORE_SHA and ^BASELINE so legacy commits on main before BASELINE are never scanned!
		const divergedBase = '1111111111111111111111111111111111111111';
		const divergedCalls: string[] = [];
		expect(
			runCheckCommitMsgCli(['--from-base', divergedBase], {
				repoRoot: '/repo',
				execGit: (args) => {
					const key = args.join(' ');
					divergedCalls.push(key);
					if (key === `cat-file -e --end-of-options ${BASELINE}^{commit}`) {
						return '';
					}
					if (key === `cat-file -e --end-of-options ${divergedBase}^{commit}`) {
						return '';
					}
					if (
						key ===
						`log --format=%H%x1f%B%x1e --end-of-options HEAD ^${divergedBase} ^${BASELINE}`
					) {
						return 'fff6666666666666666666666666666666666666\x1ffeat(search): rebased feature\n\x1e';
					}
					throw new Error(`Unexpected git args: ${key}`);
				},
				stdout: () => {},
				stderr: () => {},
			}),
		).toBe(0);
		expect(divergedCalls).toContain(
			`log --format=%H%x1f%B%x1e --end-of-options HEAD ^${divergedBase} ^${BASELINE}`,
		);

		// 3. Fail closed when neither BEFORE_SHA nor BASELINE is present in a shallow checkout without origin
		const shallowErr: string[] = [];
		expect(
			runCheckCommitMsgCli(['--from-base', '0000000000000000000000000000000000000000'], {
				repoRoot: '/repo',
				execGit: () => {
					throw new Error('missing object');
				},
				stdout: () => {},
				stderr: (s) => shallowErr.push(s),
			}),
		).toBe(1);
		expect(shallowErr.join('\n')).toMatch(/Unable to resolve commit range/i);
	});

	it('wires .husky/commit-msg through Husky dispatcher end-to-end', () => {
		const repoRoot = path.resolve(import.meta.dirname, '../..');
		const huskyHookPath = path.join(repoRoot, '.husky', 'commit-msg');
		expect(fs.existsSync(huskyHookPath)).toBe(true);

		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rhizome-husky-e2e-'));
		try {
			const msgFile = path.join(tmpDir, 'COMMIT_EDITMSG');
			fs.writeFileSync(msgFile, 'feat(commits): enforce conventional commit messages\n');

			execFileSync('sh', [path.join(repoRoot, '.husky', '_', 'commit-msg'), msgFile], {
				cwd: repoRoot,
				encoding: 'utf8',
			});

			fs.writeFileSync(msgFile, '<｜DSML｜ calls>\n');
			expect(() =>
				execFileSync('sh', [path.join(repoRoot, '.husky', '_', 'commit-msg'), msgFile], {
					cwd: repoRoot,
					encoding: 'utf8',
					stdio: 'pipe',
				}),
			).toThrow();
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});
