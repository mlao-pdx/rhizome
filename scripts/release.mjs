#!/usr/bin/env node
// Automated Conventional-Commit SemVer release helper and release-notes CLI.
// Uses only Node.js built-ins (zero third-party dependencies).

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	DEFAULT_CHANGELOG_PREAMBLE,
	buildAutoReleaseNotesDraft,
	classifyCommit,
	collectCommitNoteSections,
	compareSemver,
	extractChangelogNotes,
	formatAiGuideReleaseBlock,
	formatChangelogReleaseBlock,
	formatReadmeReleaseCallout,
	parseReleaseNotesDraft,
	parseSemver,
	prependChangelogRelease,
	updateAiGuideReleaseBlock,
	updateReadmeReleaseSummary,
} from './release-notes.mjs';

export { classifyCommit, compareSemver, parseSemver };

const RELEASE_NOTES_DRAFT_FILE = '.release-notes.md';
const AI_GUIDE_REL_PATH = path.join('docs', 'user', 'ai-guide.md');

// Parses `git log --format=%H%x1f%s%x1f%b%x1e` output into structured commit records.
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
		records.push({ hash, shortHash: hash.slice(0, 7), subject, body });
	}
	return records;
}

// Computes the next strict `x.y.z` SemVer version according to `0.y.z` vs `>= 1.0.0` bump rules.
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

	if (classifications.includes('breaking')) {
		return parsed.major === 0 ? `0.${parsed.minor + 1}.0` : `${parsed.major + 1}.0.0`;
	}
	if (classifications.includes('feat')) {
		return `${parsed.major}.${parsed.minor + 1}.0`;
	}
	return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`;
}

// Formats Conventional Commits into grouped Markdown release notes (`Breaking changes`, `Features`, `Fixes`, `Performance improvements`).
export function formatReleaseNotes(commits) {
	const sections = collectCommitNoteSections(commits);
	if (sections.length === 0) {
		return 'No user-facing commit entries in this range.';
	}
	return sections.map((sec) => `### ${sec.title}\n\n${sec.body}`).join('\n\n');
}

// Parses CLI flags passed to `scripts/release.mjs`.
export function parseCliArgs(argv) {
	let dryRun = false;
	let promote100 = false;
	let notesOnly = false;
	let applyReleaseNotes = false;
	let cleanupReleaseNotes = false;
	let verifyPush = false;
	let autoNotes = false;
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
		} else if (arg === '--apply-release-notes') {
			applyReleaseNotes = true;
		} else if (arg === '--cleanup-release-notes') {
			cleanupReleaseNotes = true;
		} else if (arg === '--verify-push') {
			verifyPush = true;
		} else if (arg === '--auto-notes') {
			autoNotes = true;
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

	return {
		dryRun,
		promote100,
		notesOnly,
		applyReleaseNotes,
		cleanupReleaseNotes,
		verifyPush,
		autoNotes,
		fromTag,
		toRef,
		help,
	};
}

function runGit(args, cwd) {
	return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

function findHighestMergedSemverTag(targetRef, cwd) {
	const output = runGit(['tag', '--merged', targetRef], cwd);
	const semverTags = output
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((tag) => parseSemver(tag) !== null)
		.sort((a, b) => compareSemver(b, a));
	return semverTags[0] ?? null;
}

function readCommitsInRange(fromTag, toRef, cwd) {
	const rangeSpec = fromTag ? `${fromTag}..${toRef}` : toRef;
	const raw = runGit(['log', '--format=%H%x1f%s%x1f%b%x1e', rangeSpec], cwd);
	return parseGitLogRecords(raw);
}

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

function readVerifiedCurrentVersion(repoRoot) {
	const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
	const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'manifest.json'), 'utf8'));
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

// Validates README.md markers, docs/user/ai-guide.md markers, and .release-notes.md upfront (before npm preversion runs).
export function ensureReleaseNotesReady(repoRoot, nextVersion, commits, options = {}) {
	const readmePath = path.join(repoRoot, 'README.md');
	if (!fs.existsSync(readmePath)) {
		throw new Error('README.md is missing at repository root.');
	}
	updateReadmeReleaseSummary(
		fs.readFileSync(readmePath, 'utf8'),
		nextVersion,
		'Marker validation check.',
	);

	const aiGuidePath = path.join(repoRoot, AI_GUIDE_REL_PATH);
	if (!fs.existsSync(aiGuidePath)) {
		throw new Error(`${AI_GUIDE_REL_PATH} is missing.`);
	}
	updateAiGuideReleaseBlock(fs.readFileSync(aiGuidePath, 'utf8'), nextVersion);

	const draftPath = path.join(repoRoot, RELEASE_NOTES_DRAFT_FILE);
	if (!fs.existsSync(draftPath)) {
		if (!options.autoNotes) {
			throw new Error(
				`Missing ${RELEASE_NOTES_DRAFT_FILE}. Run "/release" (.kilo/command/release.md) to author release notes, or pass "--auto-notes" to synthesize notes from Conventional Commits.`,
			);
		}
		fs.writeFileSync(draftPath, buildAutoReleaseNotesDraft(nextVersion, commits));
	}
	return parseReleaseNotesDraft(fs.readFileSync(draftPath, 'utf8'));
}

// Stamps README.md + CHANGELOG.md + docs/user/ai-guide.md during npm's "version" hook; .release-notes.md stays until "postversion".
function applyStagedReleaseNotes(repoRoot) {
	const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
	const parsedVer = parseSemver(pkg.version);
	if (!parsedVer) {
		throw new Error(
			`Invalid target version "${pkg.version}" in package.json — expected strict x.y.z SemVer.`,
		);
	}

	const draftPath = path.join(repoRoot, RELEASE_NOTES_DRAFT_FILE);
	const readmePath = path.join(repoRoot, 'README.md');
	const changelogPath = path.join(repoRoot, 'CHANGELOG.md');
	const aiGuidePath = path.join(repoRoot, AI_GUIDE_REL_PATH);

	let rawDraft;
	if (fs.existsSync(draftPath)) {
		rawDraft = fs.readFileSync(draftPath, 'utf8');
	} else {
		const baseTag = findHighestMergedSemverTag('HEAD', repoRoot);
		const commits = readCommitsInRange(baseTag, 'HEAD', repoRoot);
		rawDraft = buildAutoReleaseNotesDraft(parsedVer.raw, commits);
	}

	const parsedDraft = parseReleaseNotesDraft(rawDraft);
	const readmeRaw = fs.readFileSync(readmePath, 'utf8');
	const updatedReadme = updateReadmeReleaseSummary(readmeRaw, parsedVer.raw, parsedDraft.summary);

	if (!fs.existsSync(aiGuidePath)) {
		throw new Error(`${AI_GUIDE_REL_PATH} is missing.`);
	}
	const aiGuideRaw = fs.readFileSync(aiGuidePath, 'utf8');
	const updatedAiGuide = updateAiGuideReleaseBlock(aiGuideRaw, parsedVer.raw);

	const changelogRaw = fs.existsSync(changelogPath)
		? fs.readFileSync(changelogPath, 'utf8')
		: `${DEFAULT_CHANGELOG_PREAMBLE}\n`;
	const isoDate = new Date().toISOString().slice(0, 10);
	const updatedChangelog = prependChangelogRelease(
		changelogRaw,
		parsedVer.raw,
		isoDate,
		parsedDraft,
	);

	fs.writeFileSync(readmePath, updatedReadme);
	fs.writeFileSync(aiGuidePath, updatedAiGuide);
	fs.writeFileSync(changelogPath, updatedChangelog);
}

// Removes .release-notes.md in npm's "postversion" hook (only after commit + annotated tag succeed)
// and restores the local __DEV__ main.js bundle so preversion's production build never strands the dev vault.
function isCiEnvironment(env) {
	const ci = String(env?.CI ?? '')
		.trim()
		.toLowerCase();
	const gha = String(env?.GITHUB_ACTIONS ?? '')
		.trim()
		.toLowerCase();
	return ci === 'true' || ci === '1' || gha === 'true';
}

const RELEASE_COMMIT_SUBJECT_RE = /^chore\(release\):\s+(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

const FULL_VERIFY_PUSH_COMMANDS = Object.freeze([
	'npm run check:commits',
	'npm run format:check',
	'npm run typecheck',
	'npm run check:health',
	'npm run check:knip',
	'npm run lint',
	'npm test',
]);

const RELEASE_FAST_VERIFY_PUSH_COMMANDS = Object.freeze([
	'npm run check:commits',
	'npm run format:check',
	'npm run check:health',
	'npx vitest run tests/unit/user-docs.test.ts',
]);

export const ALLOWED_RELEASE_COMMIT_FILES = Object.freeze(
	new Set([
		'package.json',
		'package-lock.json',
		'manifest.json',
		'versions.json',
		'CHANGELOG.md',
		'README.md',
		'docs/user/ai-guide.md',
	]),
);

function parseNonEmptyLines(raw) {
	return String(raw ?? '')
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
}

// Returns true strictly when HEAD is a `chore(release): x.y.z` commit touching only release metadata/docs
// and zero unpushed files exist between upstream (`@{u}`) and `HEAD~1`.
export function isReleaseOnlyCommitPush(commitSubject, changedFiles, parentDiffFiles = []) {
	if (!RELEASE_COMMIT_SUBJECT_RE.test(String(commitSubject ?? '').trim())) {
		return false;
	}
	if (parentDiffFiles.length > 0 || changedFiles.length === 0) {
		return false;
	}
	for (const file of changedFiles) {
		const normalized = file.replace(/\\/g, '/');
		if (!ALLOWED_RELEASE_COMMIT_FILES.has(normalized)) {
			return false;
		}
	}
	return true;
}

function defaultRunShellCommand(command, cwd) {
	const parts = command.split(' ');
	const bin = parts[0];
	const args = parts.slice(1);
	if (bin === 'npm' && process.env.npm_execpath && fs.existsSync(process.env.npm_execpath)) {
		execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
			cwd,
			stdio: 'inherit',
		});
		return;
	}
	const resolvedBin = process.platform === 'win32' ? `${bin}.cmd` : bin;
	execFileSync(resolvedBin, args, {
		cwd,
		stdio: 'inherit',
		shell: process.platform === 'win32',
	});
}

function canonicalJson(value) {
	if (value === null || typeof value !== 'object') {
		return JSON.stringify(value);
	}
	if (Array.isArray(value)) {
		return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
	}
	const keys = Object.keys(value).sort();
	return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

// Verifies that `afterRaw` is identical to `beforeRaw` except for updating top-level `"version"` to `expectedVersion`.
export function isVersionOnlyPackageJsonChange(beforeRaw, afterRaw, expectedVersion) {
	try {
		const beforeObj = JSON.parse(beforeRaw);
		const afterObj = JSON.parse(afterRaw);
		if (
			!beforeObj ||
			typeof beforeObj !== 'object' ||
			Array.isArray(beforeObj) ||
			!afterObj ||
			typeof afterObj !== 'object' ||
			Array.isArray(afterObj)
		) {
			return false;
		}
		if (afterObj.version !== expectedVersion) {
			return false;
		}
		const normalizedBefore = { ...beforeObj, version: expectedVersion };
		return canonicalJson(normalizedBefore) === canonicalJson(afterObj);
	} catch {
		return false;
	}
}

// Verifies that `afterRaw` lockfile is identical to `beforeRaw` except for root `"version"` and `packages[""].version`.
export function isVersionOnlyLockfileChange(beforeRaw, afterRaw, expectedVersion) {
	try {
		const beforeObj = JSON.parse(beforeRaw);
		const afterObj = JSON.parse(afterRaw);
		if (
			!beforeObj ||
			typeof beforeObj !== 'object' ||
			Array.isArray(beforeObj) ||
			!afterObj ||
			typeof afterObj !== 'object' ||
			Array.isArray(afterObj)
		) {
			return false;
		}
		if (afterObj.version !== expectedVersion) {
			return false;
		}
		const normalizedBefore = { ...beforeObj, version: expectedVersion };
		if (
			beforeObj.packages &&
			typeof beforeObj.packages === 'object' &&
			!Array.isArray(beforeObj.packages) &&
			beforeObj.packages[''] &&
			typeof beforeObj.packages[''] === 'object'
		) {
			if (afterObj.packages?.['']?.version !== expectedVersion) {
				return false;
			}
			normalizedBefore.packages = {
				...beforeObj.packages,
				'': { ...beforeObj.packages[''], version: expectedVersion },
			};
		}
		return canonicalJson(normalizedBefore) === canonicalJson(afterObj);
	} catch {
		return false;
	}
}

function defaultExecNpmVersion(nextVersion, cwd) {
	const npmArgs = ['version', nextVersion, '-m', 'chore(release): %s'];
	if (process.env.npm_execpath && fs.existsSync(process.env.npm_execpath)) {
		execFileSync(process.execPath, [process.env.npm_execpath, ...npmArgs], {
			cwd,
			stdio: 'inherit',
		});
		return;
	}
	const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
	execFileSync(npmCmd, npmArgs, {
		cwd,
		stdio: 'inherit',
		shell: process.platform === 'win32',
	});
}

// Snapshots tracked release files before invoking `npm version` and restores them byte-for-byte if any
// lifecycle hook (`preversion` or `version`) fails before commit/tag creation, leaving `.release-notes.md` intact.
export function runNpmVersionWithRollback(repoRoot, nextVersion, options = {}) {
	const absRoot = path.resolve(repoRoot);
	const execNpmVersion = options.execNpmVersion ?? defaultExecNpmVersion;
	const snapshots = new Map();

	for (const rel of ALLOWED_RELEASE_COMMIT_FILES) {
		const fullPath = path.join(absRoot, rel);
		snapshots.set(fullPath, fs.existsSync(fullPath) ? fs.readFileSync(fullPath) : null);
	}

	try {
		execNpmVersion(nextVersion, absRoot);
	} catch (err) {
		for (const [fullPath, originalBytes] of snapshots.entries()) {
			if (originalBytes === null) {
				fs.rmSync(fullPath, { force: true });
			} else {
				fs.mkdirSync(path.dirname(fullPath), { recursive: true });
				fs.writeFileSync(fullPath, originalBytes);
			}
		}
		throw err;
	}
}

// Runs the pre-push quality gate, fast-pathing pure `chore(release): x.y.z` commits atop an already-pushed base.
export function runVerifyPush(repoRoot, options = {}) {
	const absRoot = path.resolve(repoRoot);
	const execGit = options.execGit ?? ((args, cwd) => runGit(args, cwd));
	const runCommand = options.runCommand ?? ((cmd) => defaultRunShellCommand(cmd, absRoot));
	const logInfo = options.logInfo ?? ((msg) => console.log(msg));

	let fastPath = false;
	try {
		const subject = execGit(['log', '-1', '--format=%s', 'HEAD'], absRoot).trim();
		const subjectMatch = RELEASE_COMMIT_SUBJECT_RE.exec(subject);
		if (subjectMatch) {
			const expectedVersion = `${subjectMatch[1]}.${subjectMatch[2]}.${subjectMatch[3]}`;
			execGit(['rev-parse', '--verify', '--quiet', '@{u}'], absRoot);
			const headFiles = parseNonEmptyLines(
				execGit(['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'], absRoot),
			);
			const parentDiffFiles = parseNonEmptyLines(
				execGit(['diff', '--name-only', '@{u}..HEAD~1'], absRoot),
			);
			if (isReleaseOnlyCommitPush(subject, headFiles, parentDiffFiles)) {
				const normalizedSet = new Set(headFiles.map((f) => f.replace(/\\/g, '/')));
				let jsonDiffsValid = true;
				if (normalizedSet.has('package.json')) {
					const beforePkg = execGit(['show', 'HEAD~1:package.json'], absRoot);
					const afterPkg = execGit(['show', 'HEAD:package.json'], absRoot);
					jsonDiffsValid = isVersionOnlyPackageJsonChange(
						beforePkg,
						afterPkg,
						expectedVersion,
					);
				}
				if (jsonDiffsValid && normalizedSet.has('package-lock.json')) {
					const beforeLock = execGit(['show', 'HEAD~1:package-lock.json'], absRoot);
					const afterLock = execGit(['show', 'HEAD:package-lock.json'], absRoot);
					jsonDiffsValid = isVersionOnlyLockfileChange(
						beforeLock,
						afterLock,
						expectedVersion,
					);
				}
				fastPath = jsonDiffsValid;
			}
		}
	} catch {
		fastPath = false;
	}

	const scriptsToRun = fastPath ? RELEASE_FAST_VERIFY_PUSH_COMMANDS : FULL_VERIFY_PUSH_COMMANDS;
	if (fastPath) {
		logInfo(
			'verify:push fast-path: pure chore(release) commit atop pushed base — running format, manifest/health, and user-docs checks only.',
		);
	}
	for (const cmd of scriptsToRun) {
		runCommand(cmd);
	}
	return {
		mode: fastPath ? 'release-fast-path' : 'full',
		scriptsRun: [...scriptsToRun],
	};
}

export async function cleanupAfterRelease(repoRoot, options = {}) {
	const absRoot = path.resolve(repoRoot);
	const draftPath = path.join(absRoot, RELEASE_NOTES_DRAFT_FILE);
	const removedDraft = fs.existsSync(draftPath);
	fs.rmSync(draftPath, { force: true });

	const env = options.env ?? process.env;
	if (isCiEnvironment(env) || !fs.existsSync(path.join(absRoot, 'src', 'main.ts'))) {
		return { removedDraft, rebuiltDevBundle: false, reloadedObsidian: false };
	}

	const logInfo = options.logInfo ?? ((msg) => console.log(msg));
	let buildDevBundle = options.buildDevBundle;
	let reloadObsidian = options.reloadObsidian;
	try {
		if (!buildDevBundle || !reloadObsidian) {
			const ctl = await import('./obsidian-ctl.mjs');
			buildDevBundle ??= (opts) => ctl.buildDevPluginBundle({ repoRoot: opts.repoRoot });
			reloadObsidian ??= (opts) =>
				ctl.reloadPluginInObsidian({
					repoRoot: opts.repoRoot,
					buildDev: false,
					settleAfterReload: true,
					pingTimeoutMs: 1_500,
					retries: 0,
				});
		}
		await buildDevBundle({ repoRoot: absRoot });
	} catch (err) {
		const detail = err instanceof Error ? err.message : String(err);
		logInfo(
			`Skipped restoring dev main.js after release (${detail}); run "node scripts/obsidian-ctl.mjs reload --build-dev" when ready.`,
		);
		return { removedDraft, rebuiltDevBundle: false, reloadedObsidian: false };
	}

	try {
		await reloadObsidian({ repoRoot: absRoot });
		logInfo('Restored dev main.js (__DEV__ = true) and reloaded Rhizome in Obsidian.');
		return { removedDraft, rebuiltDevBundle: true, reloadedObsidian: true };
	} catch (err) {
		const detail = err instanceof Error ? err.message : String(err);
		logInfo(`Restored dev main.js (__DEV__ = true); skipped live Obsidian reload (${detail}).`);
		return { removedDraft, rebuiltDevBundle: true, reloadedObsidian: false };
	}
}

function printUsage() {
	console.log(`Usage: node scripts/release.mjs [options]

Options:
  --dry-run                 Preview computed next version and release notes without modifying files
  --promote-1.0.0           Graduate a 0.y.z release to 1.0.0
  --auto-notes              Synthesize .release-notes.md from Conventional Commits when not pre-authored
  --apply-release-notes     Stamp README.md + CHANGELOG.md + docs/user/ai-guide.md during npm's "version" lifecycle hook
  --cleanup-release-notes   Remove .release-notes.md and restore dev main.js during npm's "postversion" lifecycle hook
  --verify-push             Run local pre-push verification (fast-pathing pure chore(release) commits atop @{u})
  --notes-only              Print Markdown release notes to stdout (prefers CHANGELOG.md)
  --from <tag>              Explicit lower-bound git tag/ref
  --to <ref>                Upper-bound git ref (default: HEAD)
  -h, --help                Show this help message`);
}

async function main() {
	const repoRoot = process.cwd();
	const options = parseCliArgs(process.argv.slice(2));

	if (options.help) {
		printUsage();
		return;
	}

	if (options.verifyPush) {
		runVerifyPush(repoRoot);
		return;
	}

	if (options.cleanupReleaseNotes) {
		await cleanupAfterRelease(repoRoot);
		return;
	}

	if (options.applyReleaseNotes) {
		applyStagedReleaseNotes(repoRoot);
		return;
	}

	if (options.notesOnly) {
		const changelogPath = path.join(repoRoot, 'CHANGELOG.md');
		if (fs.existsSync(changelogPath)) {
			const extracted = extractChangelogNotes(fs.readFileSync(changelogPath, 'utf8'), {
				fromTag: options.fromTag,
				toTag: options.toRef,
			});
			if (extracted !== null) {
				process.stdout.write(`${extracted}\n`);
				return;
			}
		}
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

	const readmePath = path.join(repoRoot, 'README.md');
	const aiGuidePath = path.join(repoRoot, AI_GUIDE_REL_PATH);
	const draftPath = path.join(repoRoot, RELEASE_NOTES_DRAFT_FILE);
	const hasDraftFile = fs.existsSync(draftPath);

	if (options.dryRun) {
		if (fs.existsSync(aiGuidePath)) {
			updateAiGuideReleaseBlock(fs.readFileSync(aiGuidePath, 'utf8'), nextVersion);
		}
		const counts = { breaking: 0, feat: 0, fix: 0, perf: 0, other: 0, releaseChore: 0 };
		for (const commit of commits) {
			const kind = classifyCommit(commit);
			if (kind === 'release-chore') {
				counts.releaseChore += 1;
			} else {
				counts[kind] += 1;
			}
		}

		console.log('Release dry-run preview (no files or git refs modified):');
		console.log(`  Current version : ${currentVersion}`);
		console.log(`  Base tag        : ${baseTag ?? '(none — full history)'}`);
		console.log(`  Target ref      : ${options.toRef}`);
		console.log(
			`  Commits scanned : ${commits.length} (${counts.breaking} breaking, ${counts.feat} feat, ${counts.fix} fix, ${counts.perf} perf, ${counts.other} other, ${counts.releaseChore} release-chore skipped)`,
		);
		console.log(
			`  Next version    : ${nextVersion}${options.promote100 ? ' (--promote-1.0.0)' : ''}`,
		);

		if (hasDraftFile || options.autoNotes) {
			const rawDraft = hasDraftFile
				? fs.readFileSync(draftPath, 'utf8')
				: buildAutoReleaseNotesDraft(nextVersion, commits);
			const parsedDraft = parseReleaseNotesDraft(rawDraft);
			if (fs.existsSync(readmePath)) {
				updateReadmeReleaseSummary(
					fs.readFileSync(readmePath, 'utf8'),
					nextVersion,
					parsedDraft.summary,
				);
			}
			const isoDate = new Date().toISOString().slice(0, 10);
			console.log(
				`  Release notes   : ${hasDraftFile ? `${RELEASE_NOTES_DRAFT_FILE} (validated)` : '--auto-notes (synthesized preview)'}`,
			);
			console.log('\n--- README.md summary callout preview ---\n');
			console.log(formatReadmeReleaseCallout(nextVersion, parsedDraft.summary));
			console.log('\n--- CHANGELOG.md entry preview ---\n');
			console.log(formatChangelogReleaseBlock(nextVersion, isoDate, parsedDraft));
			console.log('\n--- docs/user/ai-guide.md release block preview ---\n');
			console.log(formatAiGuideReleaseBlock(nextVersion));
		} else {
			console.log(
				`  Release notes   : ${RELEASE_NOTES_DRAFT_FILE} not staged (run /release to author or pass --auto-notes)`,
			);
			console.log('\n--- docs/user/ai-guide.md release block preview ---\n');
			console.log(formatAiGuideReleaseBlock(nextVersion));
			console.log('\n--- Conventional-Commit breakdown ---\n');
			console.log(formatReleaseNotes(commits));
		}
		return;
	}

	if (tagExists(nextVersion, repoRoot)) {
		throw new Error(`Git tag "${nextVersion}" already exists locally.`);
	}

	ensureReleaseNotesReady(repoRoot, nextVersion, commits, { autoNotes: options.autoNotes });

	console.log(`Cutting release ${currentVersion} -> ${nextVersion}...`);
	if (!parseSemver(nextVersion)) {
		throw new Error(`Computed invalid SemVer "${nextVersion}".`);
	}
	runNpmVersionWithRollback(repoRoot, nextVersion);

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
		await main();
	} catch (err) {
		console.error(`Release error: ${err instanceof Error ? err.message : String(err)}`);
		process.exit(1);
	}
}
