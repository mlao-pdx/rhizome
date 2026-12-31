#!/usr/bin/env node
// Conventional Commits validator for `.husky/commit-msg`, `verify:push`, and CI.
// Uses only Node.js built-ins (zero third-party dependencies).

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ALLOWED_COMMIT_TYPES = Object.freeze([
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

// Commit on `origin/main` immediately preceding Conventional Commit enforcement.
// Range checks (`--verify-unpushed` and `--from-base`) exclude this ancestor so
// historical pre-enforcement commits are never retroactively audited.
const ENFORCEMENT_BASELINE_COMMIT = 'd9265d71ee12ce72eb4550710b9d0ade637c9597';

const MAX_HEADER_LENGTH = 100;
const ZERO_OID_RE = /^0+$/;
const GIT_GENERATED_SUBJECT_RE = /^(?:Merge\s+|Revert\s+".*")/;
const CONVENTIONAL_HEADER_RE = new RegExp(
	`^(${ALLOWED_COMMIT_TYPES.join('|')})(?:\\(([a-z0-9][a-z0-9._/-]*)\\))?(!)?: (\\S.*)$`,
);

// Detects leaked LLM tool-call / reasoning markup (e.g. DeepSeek `<｜DSML｜...>`,
// `<|tool_call|>`, `<tool_call>`, `<function_calls>`, `<thinking>`).
const LEAKED_LLM_MARKUP_RE =
	/<\s*\/?\s*(?:[|｜][^>]*[|｜]|(?:tool_call|tool_use|function_calls|antml:[a-z_]+|thinking)\b)/i;

function escapeRegExp(str) {
	return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function assertSafeGitRevisionSpec(spec) {
	const trimmed = String(spec ?? '').trim();
	if (!trimmed) {
		throw new Error('Git revision spec must not be empty.');
	}
	if (trimmed.startsWith('-')) {
		throw new Error(`Invalid git revision spec "${trimmed}": must not start with "-".`);
	}
	return trimmed;
}

/**
 * Strips Git editor comment lines (`# ...`) and everything at/below Git's
 * verbose scissors cut-line (`# ------------------------ >8 ------------------------`).
 *
 * @param {string} rawMessage
 * @param {string} [commentChar]
 * @returns {string}
 */
export function stripGitCommentLines(rawMessage, commentChar = '#') {
	const char = commentChar && commentChar.length > 0 ? commentChar : '#';
	const escaped = escapeRegExp(char);
	const scissorsRe = new RegExp(`^${escaped} -{24,} >8 -{24,}$`);
	const normalized = String(rawMessage ?? '').replace(/\r\n/g, '\n');
	const kept = [];

	for (const line of normalized.split('\n')) {
		if (scissorsRe.test(line.trimEnd())) {
			break;
		}
		if (line.startsWith(char)) {
			continue;
		}
		kept.push(line);
	}

	return kept.join('\n').trim();
}

/**
 * Validates a commit message against Rhizome's Conventional Commits rules and
 * rejects leaked LLM tool-call / reasoning markup in either the subject or body.
 *
 * @param {string} rawMessage
 * @param {{ commentChar?: string; stripComments?: boolean }} [options]
 */
export function validateCommitMessage(rawMessage, options = {}) {
	const stripComments = Boolean(options.stripComments);
	const cleaned = stripComments
		? stripGitCommentLines(rawMessage, options.commentChar)
		: String(rawMessage ?? '')
				.replace(/\r\n/g, '\n')
				.trim();

	if (cleaned.length === 0) {
		return {
			ok: false,
			errors: ['Commit message must not be empty.'],
		};
	}

	const errors = [];
	if (LEAKED_LLM_MARKUP_RE.test(cleaned)) {
		errors.push(
			'Commit message contains leaked LLM tool-call or reasoning markup (for example `<｜DSML｜...>` or `<tool_call>`).',
		);
	}

	const lines = cleaned.split('\n');
	const header = lines[0] ?? '';

	if (GIT_GENERATED_SUBJECT_RE.test(header) && errors.length === 0) {
		return {
			ok: true,
			ignoredMergeOrRevert: true,
		};
	}

	if (lines.length > 1 && lines[1].trim().length > 0) {
		errors.push('Commit message must include a blank line between the subject and body.');
	}

	const match = CONVENTIONAL_HEADER_RE.exec(header);
	if (!match) {
		errors.push(
			`Subject must follow Conventional Commits ("<type>[optional (<scope>)][!]: <description>") using an allowed type (${ALLOWED_COMMIT_TYPES.join(', ')}).`,
		);
	} else {
		if (header.length > MAX_HEADER_LENGTH) {
			errors.push(
				`Subject line is ${header.length} characters; keep it <= ${MAX_HEADER_LENGTH} characters.`,
			);
		}
		if (header.endsWith('.')) {
			errors.push('Subject line must not end with a period.');
		}
	}

	if (errors.length > 0) {
		return {
			ok: false,
			errors,
		};
	}

	return {
		ok: true,
		parsed: {
			type: match[1],
			scope: match[2] ?? null,
			breaking: match[3] === '!',
			description: match[4],
		},
	};
}

function defaultExecGit(args, cwd) {
	return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

function gitCommitExists(execGit, ref, cwd) {
	const safeRef = assertSafeGitRevisionSpec(ref);
	try {
		execGit(['cat-file', '-e', '--end-of-options', `${safeRef}^{commit}`], cwd);
		return true;
	} catch {
		return false;
	}
}

function parseRawBodyLogRecords(rawOutput) {
	if (!rawOutput) {
		return [];
	}
	const records = [];
	for (const rawRecord of rawOutput.split('\x1e')) {
		const trimmedRecord = rawRecord.replace(/^[\r\n]+/, '');
		if (!trimmedRecord.trim()) {
			continue;
		}
		const sepIdx = trimmedRecord.indexOf('\x1f');
		if (sepIdx === -1) {
			continue;
		}
		const hash = trimmedRecord.slice(0, sepIdx).trim();
		const rawBody = trimmedRecord
			.slice(sepIdx + 1)
			.replace(/\r\n/g, '\n')
			.trim();
		if (!hash && !rawBody) {
			continue;
		}
		const subject = rawBody.split('\n')[0]?.trim() ?? '';
		records.push({
			hash,
			shortHash: hash.slice(0, 7),
			subject,
			rawBody,
		});
	}
	return records;
}

/**
 * Validates every commit in a git revision range (or `-1 HEAD` when neither
 * `rangeSpec` nor `revisionSpecs` is supplied), using raw `%B` bodies so
 * missing blank separator lines are preserved verbatim.
 *
 * @param {{
 *   repoRoot?: string;
 *   rangeSpec?: string | null;
 *   revisionSpecs?: readonly string[];
 *   execGit?: (args: readonly string[], cwd: string) => string;
 * }} [options]
 */
export function validateCommitRange(options = {}) {
	const cwd = path.resolve(options.repoRoot ?? process.cwd());
	const execGit = options.execGit ?? defaultExecGit;

	/** @type {string[]} */
	let specs = [];
	if (Array.isArray(options.revisionSpecs) && options.revisionSpecs.length > 0) {
		specs = options.revisionSpecs.map((spec) => assertSafeGitRevisionSpec(spec));
	} else if (options.rangeSpec !== null && options.rangeSpec !== undefined) {
		specs = [assertSafeGitRevisionSpec(options.rangeSpec)];
	}

	const logArgs =
		specs.length > 0
			? ['log', '--format=%H%x1f%B%x1e', '--end-of-options', ...specs]
			: ['log', '-1', '--format=%H%x1f%B%x1e', 'HEAD'];
	const raw = execGit(logArgs, cwd);
	const records = parseRawBodyLogRecords(raw);
	const invalidCommits = [];

	for (const record of records) {
		const res = validateCommitMessage(record.rawBody, { stripComments: false });
		if (!res.ok) {
			invalidCommits.push({
				hash: record.hash,
				shortHash: record.shortHash,
				subject: record.subject,
				errors: res.errors,
			});
		}
	}

	return {
		ok: invalidCommits.length === 0,
		rangeSpec: specs.length > 0 ? specs.join(' ') : 'HEAD~1..HEAD',
		checkedCount: records.length,
		invalidCommits,
	};
}

function resolveUnpushedRevisionSpecs(execGit, cwd) {
	let hasUpstream = false;
	try {
		execGit(['rev-parse', '--verify', '--quiet', '@{u}'], cwd);
		hasUpstream = true;
	} catch {
		hasUpstream = false;
	}
	const hasBaseline = gitCommitExists(execGit, ENFORCEMENT_BASELINE_COMMIT, cwd);

	if (!hasUpstream && !hasBaseline) {
		return [];
	}

	const specs = ['HEAD'];
	if (hasUpstream) {
		specs.push('^@{u}');
	}
	if (hasBaseline) {
		specs.push(`^${ENFORCEMENT_BASELINE_COMMIT}`);
	}
	return specs;
}

function tryFetchCommitFromOrigin(execGit, sha, cwd) {
	try {
		execGit(['fetch', '--no-tags', '--depth=50', 'origin', sha], cwd);
		return gitCommitExists(execGit, sha, cwd);
	} catch {
		return false;
	}
}

function resolveCiRevisionSpecsFromBase(baseSha, execGit, cwd) {
	const trimmedBase = String(baseSha ?? '').trim();
	if (trimmedBase.startsWith('-')) {
		throw new Error(`Invalid --from-base value "${trimmedBase}": must not start with "-".`);
	}

	let hasBaseline = gitCommitExists(execGit, ENFORCEMENT_BASELINE_COMMIT, cwd);
	if (!hasBaseline) {
		hasBaseline = tryFetchCommitFromOrigin(execGit, ENFORCEMENT_BASELINE_COMMIT, cwd);
	}

	const isNonZeroBase = trimmedBase.length > 0 && !ZERO_OID_RE.test(trimmedBase);
	let hasBase = false;
	if (isNonZeroBase) {
		hasBase = gitCommitExists(execGit, trimmedBase, cwd);
		if (!hasBase) {
			hasBase = tryFetchCommitFromOrigin(execGit, trimmedBase, cwd);
		}
	}

	if (!hasBase && !hasBaseline) {
		throw new Error(
			'Unable to resolve commit range for --from-base (neither BEFORE_SHA nor enforcement baseline is reachable). Fetch deeper git history before running check-commit-msg.',
		);
	}

	const specs = ['HEAD'];
	if (hasBase) {
		specs.push(`^${trimmedBase}`);
	}
	if (hasBaseline) {
		specs.push(`^${ENFORCEMENT_BASELINE_COMMIT}`);
	}
	return specs;
}

function formatGuidanceFooter() {
	return [
		'  Expected format: <type>[optional (<scope>)][!]: <description>',
		`  Allowed types  : ${ALLOWED_COMMIT_TYPES.join(', ')}`,
		'  Examples       : feat(templates): add render sentinel support',
		'                   fix: handle empty frontmatter block (#12)',
	].join('\n');
}

export function runCheckCommitMsgCli(argv = process.argv.slice(2), io = {}) {
	const cwd = path.resolve(io.repoRoot ?? process.cwd());
	const execGit = io.execGit ?? defaultExecGit;
	const readFile = io.readFile ?? ((filePath) => fs.readFileSync(filePath, 'utf8'));
	const stdout = io.stdout ?? ((text) => console.log(text));
	const stderr = io.stderr ?? ((text) => console.error(text));

	if (argv.includes('--help') || argv.includes('-h')) {
		stdout(
			[
				'Usage:',
				'  node scripts/check-commit-msg.mjs <path-to-COMMIT_EDITMSG>',
				'  node scripts/check-commit-msg.mjs --verify-unpushed',
				'  node scripts/check-commit-msg.mjs --range <revA..revB>',
				'  node scripts/check-commit-msg.mjs --from-base <sha>',
			].join('\n'),
		);
		return 0;
	}

	try {
		if (argv[0] === '--verify-unpushed') {
			const revisionSpecs = resolveUnpushedRevisionSpecs(execGit, cwd);
			const result = validateCommitRange({ repoRoot: cwd, revisionSpecs, execGit });
			if (!result.ok) {
				const lines = ['Commit message check failed for unpushed commit(s):'];
				for (const bad of result.invalidCommits) {
					lines.push(`  - ${bad.shortHash} "${bad.subject}"`);
					for (const err of bad.errors) {
						lines.push(`      ${err}`);
					}
				}
				lines.push(formatGuidanceFooter());
				stderr(lines.join('\n'));
				return 1;
			}
			return 0;
		}

		if (argv[0] === '--range') {
			const rangeSpec = argv[1];
			if (!rangeSpec) {
				stderr('Missing revision range after --range (for example, origin/main..HEAD).');
				return 1;
			}
			const result = validateCommitRange({ repoRoot: cwd, rangeSpec, execGit });
			if (!result.ok) {
				const lines = [`Commit message check failed in range "${result.rangeSpec}":`];
				for (const bad of result.invalidCommits) {
					lines.push(`  - ${bad.shortHash} "${bad.subject}"`);
					for (const err of bad.errors) {
						lines.push(`      ${err}`);
					}
				}
				lines.push(formatGuidanceFooter());
				stderr(lines.join('\n'));
				return 1;
			}
			return 0;
		}

		if (argv[0] === '--from-base') {
			const baseSha = argv[1] ?? '';
			const revisionSpecs = resolveCiRevisionSpecsFromBase(baseSha, execGit, cwd);
			const result = validateCommitRange({ repoRoot: cwd, revisionSpecs, execGit });
			if (!result.ok) {
				const lines = [`Commit message check failed (${result.rangeSpec}):`];
				for (const bad of result.invalidCommits) {
					lines.push(`  - ${bad.shortHash} "${bad.subject}"`);
					for (const err of bad.errors) {
						lines.push(`      ${err}`);
					}
				}
				lines.push(formatGuidanceFooter());
				stderr(lines.join('\n'));
				return 1;
			}
			return 0;
		}
	} catch (err) {
		stderr(err instanceof Error ? err.message : String(err));
		return 1;
	}

	const msgFilePath = argv[0];
	if (!msgFilePath) {
		stderr('Expected a commit-msg file path or --verify-unpushed / --range / --from-base.');
		return 1;
	}

	let commentChar = '#';
	try {
		const configured = execGit(['config', '--get', 'core.commentChar'], cwd).trim();
		if (configured && configured.toLowerCase() !== 'auto') {
			commentChar = configured[0];
		}
	} catch {
		commentChar = '#';
	}

	const rawMessage = readFile(path.resolve(cwd, msgFilePath));
	const validation = validateCommitMessage(rawMessage, {
		stripComments: true,
		commentChar,
	});
	if (!validation.ok) {
		const firstLine = stripGitCommentLines(rawMessage, commentChar).split('\n')[0] || '(empty)';
		const lines = [
			`Invalid commit message: "${firstLine}"`,
			...validation.errors.map((err) => `  - ${err}`),
			formatGuidanceFooter(),
		];
		stderr(lines.join('\n'));
		return 1;
	}

	return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exit(runCheckCommitMsgCli());
}
