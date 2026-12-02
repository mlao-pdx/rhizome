#!/usr/bin/env node
// Automated Conventional-Commit SemVer release helper and release-notes generator.
// Uses only Node.js built-ins (zero third-party dependencies).

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STRICT_SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const RELEASE_CHORE_RE = /^chore\(release\):/i;
const BREAKING_SUBJECT_RE = /^[a-z]+(?:\([^)]*\))?!:/;
const BREAKING_FOOTER_RE = /^BREAKING[ -]CHANGE:\s+/m;
const FEAT_SUBJECT_RE = /^feat(?:\([^)]*\))?:/;

/**
 * Parses a strict `x.y.z` SemVer string (no `v` prefix or pre-release/build suffixes).
 *
 * @param {string} version
 * @returns {{ major: number; minor: number; patch: number; raw: string } | null}
 */
export function parseSemver(version) {
	if (typeof version !== 'string') {
		return null;
	}
	const match = STRICT_SEMVER_RE.exec(version.trim());
	if (!match) {
		return null;
	}
	return {
		major: Number(match[1]),
		minor: Number(match[2]),
		patch: Number(match[3]),
		raw: `${match[1]}.${match[2]}.${match[3]}`,
	};
}

/**
 * Compares two strict `x.y.z` SemVer strings (`< 0` if `a < b`, `0` if equal, `> 0` if `a > b`).
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareSemver(a, b) {
	const pa = parseSemver(a);
	const pb = parseSemver(b);
	if (!pa || !pb) {
		throw new Error(`Cannot compare invalid SemVer strings: "${a}" vs "${b}".`);
	}
	if (pa.major !== pb.major) {
		return pa.major - pb.major;
	}
	if (pa.minor !== pb.minor) {
		return pa.minor - pb.minor;
	}
	return pa.patch - pb.patch;
}

/**
 * Parses `git log --format=%H%x1f%s%x1f%b%x1e` output into structured commit records.
 *
 * @param {string} rawOutput
 * @returns {Array<{ hash: string; shortHash: string; subject: string; body: string }>}
 */
export function parseGitLogRecords(rawOutput) {
	if (!rawOutput) {
		return [];
	}
	const records = [];
	for (const rawRecord of rawOutput.split('\x1e')) {
		const trimmedRecord = rawRecord.replace(/^[\r\n]+/, '');
		if (!trimmedRecord.trim()) {
			continue;
		}
		const parts = trimmedRecord.split('\x1f');
		if (parts.length < 2) {
			continue;
		}
		const hash = (parts[0] ?? '').trim();
		const subject = (parts[1] ?? '').trim();
		const body = parts.slice(2).join('\x1f').trim();
		if (!hash && !subject) {
			continue;
		}
		records.push({
			hash,
			shortHash: hash.slice(0, 7),
			subject,
			body,
		});
	}
	return records;
}

/**
 * Classifies a commit for SemVer bumping and release-note grouping.
 *
 * @param {{ subject: string; body?: string }} commit
 * @returns {'release-chore' | 'breaking' | 'feat' | 'patch'}
 */
export function classifyCommit(commit) {
	const subject = (commit.subject ?? '').trim();
	const body = commit.body ?? '';

	if (RELEASE_CHORE_RE.test(subject)) {
		return 'release-chore';
	}
	if (BREAKING_SUBJECT_RE.test(subject) || BREAKING_FOOTER_RE.test(body)) {
		return 'breaking';
	}
	if (FEAT_SUBJECT_RE.test(subject)) {
		return 'feat';
	}
	return 'patch';
}

/**
 * Computes the next strict `x.y.z` SemVer version according to Rhizome's `0.y.z` vs `>= 1.0.0`
 * bump rules and optional `--promote-1.0.0` manual graduation flag.
 *
 * @param {string} currentVersion
 * @param {Array<{ subject: string; body?: string }>} commits
 * @param {{ promote100?: boolean; lastTag?: string | null }} [options]
 * @returns {string}
 */
export function computeNextVersion(currentVersion, commits, options = {}) {
	const parsed = parseSemver(currentVersion);
	if (!parsed) {
		throw new Error(
			`Invalid current version "${currentVersion}" — expected strict x.y.z SemVer.`,
		);
	}

	const promote100 = Boolean(options.promote100);
	const lastTag = options.lastTag ?? null;

	if (promote100) {
		if (parsed.major !== 0) {
			throw new Error(
				`--promote-1.0.0 is only valid while major version is 0 (current version: ${parsed.raw}).`,
			);
		}
		return '1.0.0';
	}

	const classifications = commits
		.map((commit) => classifyCommit(commit))
		.filter((kind) => kind !== 'release-chore');

	if (classifications.length === 0) {
		throw new Error(lastTag ? `Nothing to release since ${lastTag}.` : 'Nothing to release.');
	}

	const hasBreaking = classifications.includes('breaking');
	const hasFeat = classifications.includes('feat');

	if (hasBreaking) {
		if (parsed.major === 0) {
			return `0.${parsed.minor + 1}.0`;
		}
		return `${parsed.major + 1}.0.0`;
	}

	if (hasFeat) {
		return `${parsed.major}.${parsed.minor + 1}.0`;
	}

	return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`;
}

/**
 * Formats Conventional Commits into grouped Markdown release notes, excluding `chore(release):`
 * commits.
 *
 * @param {Array<{ hash?: string; shortHash?: string; subject: string; body?: string }>} commits
 * @returns {string}
 */
export function formatReleaseNotes(commits) {
	/** @type {string[]} */
	const breakingItems = [];
	/** @type {string[]} */
	const featItems = [];
	/** @type {string[]} */
	const patchItems = [];

	for (const commit of commits) {
		const kind = classifyCommit(commit);
		if (kind === 'release-chore') {
			continue;
		}
		const shortHash = commit.shortHash ?? (commit.hash ? commit.hash.slice(0, 7) : '');
		const line = shortHash ? `- ${commit.subject} (${shortHash})` : `- ${commit.subject}`;
		if (kind === 'breaking') {
			breakingItems.push(line);
		} else if (kind === 'feat') {
			featItems.push(line);
		} else {
			patchItems.push(line);
		}
	}

	const sections = [];
	if (breakingItems.length > 0) {
		sections.push(`### Breaking changes\n\n${breakingItems.join('\n')}`);
	}
	if (featItems.length > 0) {
		sections.push(`### Features\n\n${featItems.join('\n')}`);
	}
	if (patchItems.length > 0) {
		sections.push(`### Fixes & maintenance\n\n${patchItems.join('\n')}`);
	}

	if (sections.length === 0) {
		return 'No user-facing commit entries in this range.';
	}

	return sections.join('\n\n');
}

/**
 * Parses CLI flags passed to `scripts/release.mjs`.
 *
 * @param {string[]} argv
 * @returns {{
 *   dryRun: boolean;
 *   promote100: boolean;
 *   notesOnly: boolean;
 *   fromTag: string | null;
 *   toRef: string;
 *   help: boolean;
 * }}
 */
export function parseCliArgs(argv) {
	let dryRun = false;
	let promote100 = false;
	let notesOnly = false;
	/** @type {string | null} */
	let fromTag = null;
	let toRef = 'HEAD';
	let help = false;

	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === '--dry-run') {
			dryRun = true;
		} else if (arg === '--promote-1.0.0') {
			promote100 = true;
		} else if (arg === '--notes-only') {
			notesOnly = true;
		} else if (arg === '--help' || arg === '-h') {
			help = true;
		} else if (arg === '--from') {
			const val = argv[i + 1];
			if (!val || val.startsWith('--')) {
				throw new Error('Flag --from requires a tag or git ref value.');
			}
			fromTag = val;
			i += 1;
		} else if (arg === '--to') {
			const val = argv[i + 1];
			if (!val || val.startsWith('--')) {
				throw new Error('Flag --to requires a git ref value.');
			}
			toRef = val;
			i += 1;
		} else {
			throw new Error(`Unknown flag "${arg}". Pass --help for usage.`);
		}
	}

	return { dryRun, promote100, notesOnly, fromTag, toRef, help };
}

/**
 * Executes `git` with argument array (never shell-interpolated).
 *
 * @param {string[]} args
 * @param {string} cwd
 * @returns {string}
 */
function runGit(args, cwd) {
	return execFileSync('git', args, {
		cwd,
		encoding: 'utf8',
		maxBuffer: 16 * 1024 * 1024,
	});
}

/**
 * Finds the highest strict `x.y.z` SemVer tag merged into `targetRef`, or `null` when none exist.
 *
 * @param {string} targetRef
 * @param {string} cwd
 * @returns {string | null}
 */
function findHighestMergedSemverTag(targetRef, cwd) {
	const output = runGit(['tag', '--merged', targetRef], cwd);
	const semverTags = output
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((tag) => parseSemver(tag) !== null)
		.sort((a, b) => compareSemver(b, a));
	return semverTags[0] ?? null;
}

/**
 * Reads commits in `<fromTag>..<toRef>` (or all commits reachable from `<toRef>` if `fromTag` is
 * `null`).
 *
 * @param {string | null} fromTag
 * @param {string} toRef
 * @param {string} cwd
 * @returns {Array<{ hash: string; shortHash: string; subject: string; body: string }>}
 */
function readCommitsInRange(fromTag, toRef, cwd) {
	const rangeSpec = fromTag ? `${fromTag}..${toRef}` : toRef;
	const raw = runGit(['log', '--format=%H%x1f%s%x1f%b%x1e', rangeSpec], cwd);
	return parseGitLogRecords(raw);
}

/**
 * Checks whether `refs/tags/<tagName>` already exists locally.
 *
 * @param {string} tagName
 * @param {string} cwd
 * @returns {boolean}
 */
function tagExists(tagName, cwd) {
	try {
		execFileSync('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tagName}`], {
			cwd,
			stdio: 'ignore',
		});
		return true;
	} catch {
		return false;
	}
}

/**
 * Reads and verifies synchronized `package.json` and `manifest.json` versions.
 *
 * @param {string} repoRoot
 * @returns {string}
 */
function readVerifiedCurrentVersion(repoRoot) {
	const pkgPath = path.join(repoRoot, 'package.json');
	const manifestPath = path.join(repoRoot, 'manifest.json');
	const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
	const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

	if (pkg.version !== manifest.version) {
		throw new Error(
			`Version mismatch: package.json has "${pkg.version}" while manifest.json has "${manifest.version}".`,
		);
	}
	if (!parseSemver(pkg.version)) {
		throw new Error(
			`Invalid version "${pkg.version}" in package.json / manifest.json — expected strict x.y.z SemVer.`,
		);
	}
	return pkg.version;
}

function printUsage() {
	console.log(`Usage: node scripts/release.mjs [options]

Options:
  --dry-run         Preview computed next version and release notes without modifying files
  --promote-1.0.0   Graduate a 0.y.z release to 1.0.0
  --notes-only      Print Markdown release notes to stdout (for CI consumption)
  --from <tag>      Explicit lower-bound git tag/ref
  --to <ref>        Upper-bound git ref (default: HEAD)
  -h, --help        Show this help message`);
}

function main() {
	const repoRoot = process.cwd();
	const options = parseCliArgs(process.argv.slice(2));

	if (options.help) {
		printUsage();
		return;
	}

	// In --notes-only mode, CI passes `--from <published-tag>` when a prior published release
	// exists and omits `--from` when none has been published yet (so full history up to `--to`
	// is included even if unpublished draft tags exist).
	if (options.notesOnly) {
		const commits = readCommitsInRange(options.fromTag, options.toRef, repoRoot);
		process.stdout.write(`${formatReleaseNotes(commits)}\n`);
		return;
	}

	if (!options.dryRun) {
		const porcelain = runGit(['status', '--porcelain'], repoRoot).trim();
		if (porcelain.length > 0) {
			throw new Error(
				'Working tree has uncommitted changes. Commit or stash your changes before running "npm run release" (or use "npm run release:dry-run").',
			);
		}

		const branch = runGit(['rev-parse', '--abbrev-ref', 'HEAD'], repoRoot).trim();
		if (branch !== 'main') {
			throw new Error(
				`Releases must be cut from branch "main" (current branch: "${branch}").`,
			);
		}
	}

	const currentVersion = readVerifiedCurrentVersion(repoRoot);
	const baseTag = options.fromTag ?? findHighestMergedSemverTag(options.toRef, repoRoot);
	const commits = readCommitsInRange(baseTag, options.toRef, repoRoot);
	const nextVersion = computeNextVersion(currentVersion, commits, {
		promote100: options.promote100,
		lastTag: baseTag,
	});
	const notes = formatReleaseNotes(commits);

	const counts = { breaking: 0, feat: 0, patch: 0, releaseChore: 0 };
	for (const commit of commits) {
		const kind = classifyCommit(commit);
		if (kind === 'release-chore') {
			counts.releaseChore += 1;
		} else {
			counts[kind] += 1;
		}
	}

	if (options.dryRun) {
		console.log('Release dry-run preview (no files or git refs modified):');
		console.log(`  Current version : ${currentVersion}`);
		console.log(`  Base tag        : ${baseTag ?? '(none — full history)'}`);
		console.log(`  Target ref      : ${options.toRef}`);
		console.log(
			`  Commits scanned : ${commits.length} (${counts.breaking} breaking, ${counts.feat} feat, ${counts.patch} fix/other, ${counts.releaseChore} release-chore skipped)`,
		);
		console.log(
			`  Next version    : ${nextVersion}${options.promote100 ? ' (--promote-1.0.0)' : ''}`,
		);
		console.log('\n--- Release notes preview ---\n');
		console.log(notes);
		return;
	}

	if (tagExists(nextVersion, repoRoot)) {
		throw new Error(`Git tag "${nextVersion}" already exists locally.`);
	}

	console.log(`Cutting release ${currentVersion} -> ${nextVersion}...`);
	if (!parseSemver(nextVersion)) {
		throw new Error(`Computed invalid SemVer "${nextVersion}".`);
	}
	const npmArgs = ['version', nextVersion, '-m', 'chore(release): %s'];
	if (process.env.npm_execpath && fs.existsSync(process.env.npm_execpath)) {
		execFileSync(process.execPath, [process.env.npm_execpath, ...npmArgs], {
			cwd: repoRoot,
			stdio: 'inherit',
		});
	} else {
		const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
		execFileSync(npmCmd, npmArgs, {
			cwd: repoRoot,
			stdio: 'inherit',
			shell: process.platform === 'win32',
		});
	}

	console.log(
		`\nRelease ${nextVersion} prepared locally (commit + annotated tag "${nextVersion}").`,
	);
	console.log(
		'Next step: click "Sync Changes" in VS Code (with git.followTagsWhenSync enabled) or run:',
	);
	console.log('  git push origin main --follow-tags');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		main();
	} catch (err) {
		console.error(`Release error: ${err instanceof Error ? err.message : String(err)}`);
		process.exit(1);
	}
}
