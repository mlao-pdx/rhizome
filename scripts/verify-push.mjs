#!/usr/bin/env node
// Tiered, tree-hash-stamped local verification runner (`npm run verify:push` & `npm run docs:check`).
// Uses only Node.js built-ins (zero third-party dependencies).

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	isReleaseOnlyCommitPush,
	isVersionOnlyLockfileChange,
	isVersionOnlyPackageJsonChange,
} from './release.mjs';

const RELEASE_COMMIT_SUBJECT_RE = /^chore\(release\):\s+(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export const REQUIRED_ZENSICAL_OUTPUTS = Object.freeze([
	'site/index.html',
	'site/index.md',
	'site/llms.txt',
	'site/llms-full.txt',
	'site/ai-guide/index.md',
	'site/reference/lookup-index/index.md',
	'site/reference/query-syntax/index.md',
	'site/reference/filters-select-and-order/index.md',
	'site/explanation/missing-and-invalid-values/index.md',
]);

const TIER0_EXACT_FILES = new Set(['AGENTS.md', 'CLAUDE.md', 'CONTRIBUTING.md']);
const TIER0_PREFIXES = ['docs/spec/', 'docs/dev/', '.kilo/'];

const TIER2_EXACT_FILES = new Set([
	'README.md',
	'CHANGELOG.md',
	'zensical.toml',
	'docs/requirements.txt',
]);
const TIER2_PREFIXES = ['docs/user/', '.github/actions/build-docs/'];

const ZENSICAL_TRIGGER_EXACT = new Set(['zensical.toml', 'docs/requirements.txt']);
const ZENSICAL_TRIGGER_PREFIXES = ['docs/user/', '.github/actions/build-docs/'];

const LICENSE_TRIGGER_FILES = new Set([
	'package.json',
	'package-lock.json',
	'THIRD-PARTY-NOTICES.md',
]);

function normalizeRelPath(relPath) {
	return String(relPath ?? '')
		.replace(/\\/g, '/')
		.replace(/^\.\//, '')
		.trim();
}

function isCiEnvironment(env) {
	const ci = String(env?.CI ?? '')
		.trim()
		.toLowerCase();
	const gha = String(env?.GITHUB_ACTIONS ?? '')
		.trim()
		.toLowerCase();
	return ci === 'true' || ci === '1' || gha === 'true';
}

export function classifyChangedFileTier(relPath) {
	const norm = normalizeRelPath(relPath);
	if (TIER0_EXACT_FILES.has(norm) || TIER0_PREFIXES.some((prefix) => norm.startsWith(prefix))) {
		return 'tier0-internal-docs';
	}
	if (TIER2_EXACT_FILES.has(norm) || TIER2_PREFIXES.some((prefix) => norm.startsWith(prefix))) {
		return 'tier2-user-docs';
	}
	return 'tier3-code';
}

export function touchesZensicalInputs(changedFiles) {
	for (const raw of changedFiles) {
		const norm = normalizeRelPath(raw);
		if (
			ZENSICAL_TRIGGER_EXACT.has(norm) ||
			ZENSICAL_TRIGGER_PREFIXES.some((prefix) => norm.startsWith(prefix))
		) {
			return true;
		}
	}
	return false;
}

export function touchesLicenseInputs(changedFiles) {
	for (const raw of changedFiles) {
		if (LICENSE_TRIGGER_FILES.has(normalizeRelPath(raw))) {
			return true;
		}
	}
	return false;
}

function unquoteGitPath(rawPath) {
	const trimmed = rawPath.trim();
	if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
		return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
	}
	return trimmed;
}

export function parsePorcelainPaths(porcelainOutput) {
	const paths = [];
	const seen = new Set();
	for (const line of String(porcelainOutput ?? '').split(/\r?\n/)) {
		if (line.length < 4) {
			continue;
		}
		let payload = line.slice(3).trim();
		const renameIdx = payload.indexOf(' -> ');
		if (renameIdx !== -1) {
			payload = payload.slice(renameIdx + 4);
		}
		const norm = normalizeRelPath(unquoteGitPath(payload));
		if (norm && !seen.has(norm)) {
			seen.add(norm);
			paths.push(norm);
		}
	}
	return paths;
}

function parseNonEmptyLines(raw) {
	return String(raw ?? '')
		.split(/\r?\n/)
		.map((line) => normalizeRelPath(line))
		.filter((line) => line.length > 0);
}

function defaultExecGit(args, cwd, env = process.env) {
	return execFileSync('git', args, {
		cwd,
		env,
		encoding: 'utf8',
		maxBuffer: 16 * 1024 * 1024,
	});
}

function computeGitBlobObject(fullPath, existingMode) {
	const stat = fs.lstatSync(fullPath);
	if (stat.isSymbolicLink()) {
		const linkTarget = Buffer.from(fs.readlinkSync(fullPath), 'utf8');
		const sha1 = createHash('sha1')
			.update(`blob ${linkTarget.length}\0`)
			.update(linkTarget)
			.digest('hex');
		return { mode: '120000', sha1 };
	}
	const buf = fs.readFileSync(fullPath);
	const sha1 = createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
	const mode =
		existingMode === '100755' || existingMode === '100644'
			? existingMode
			: (stat.mode & 0o111) !== 0
				? '100755'
				: '100644';
	return { mode, sha1 };
}

// Computes a deterministic SHA-256 manifest over every Git-tracked/untracked file's mode + Git blob SHA-1
// using strictly read-only git commands (`ls-tree -r HEAD` + `status --porcelain -uall`), so pre-commit
// dirty runs and post-commit clean runs produce the exact same digest even in `.git`-read-only sandboxes.
export function computeWorkingTreeSha(repoRoot, options = {}) {
	const absRoot = path.resolve(repoRoot);
	const includeWorkingTree = options.includeWorkingTree ?? true;
	const execGit = options.execGit ?? defaultExecGit;
	try {
		const lsTreeRaw = execGit(['-c', 'core.quotepath=false', 'ls-tree', '-r', 'HEAD'], absRoot);
		/** @type {Map<string, { mode: string; sha1: string }>} */
		const entries = new Map();

		for (const line of String(lsTreeRaw ?? '').split(/\r?\n/)) {
			if (!line) continue;
			const tabIdx = line.indexOf('\t');
			if (tabIdx === -1) continue;
			const metaParts = line.slice(0, tabIdx).trim().split(/\s+/);
			const mode = metaParts[0];
			const sha1 = metaParts[2];
			const relPath = normalizeRelPath(unquoteGitPath(line.slice(tabIdx + 1)));
			if (mode && sha1 && relPath) {
				entries.set(relPath, { mode, sha1 });
			}
		}

		if (includeWorkingTree) {
			const porcelain = execGit(
				['-c', 'core.quotepath=false', 'status', '--porcelain', '-uall'],
				absRoot,
			);
			for (const line of String(porcelain ?? '').split(/\r?\n/)) {
				if (line.length < 4) continue;
				const payload = line.slice(3).trim();
				const renameIdx = payload.indexOf(' -> ');
				if (renameIdx !== -1) {
					const oldRel = normalizeRelPath(unquoteGitPath(payload.slice(0, renameIdx)));
					const newRel = normalizeRelPath(unquoteGitPath(payload.slice(renameIdx + 4)));
					const prevEntry = entries.get(oldRel);
					entries.delete(oldRel);
					const newFull = path.join(absRoot, newRel);
					if (fs.existsSync(newFull)) {
						entries.set(newRel, computeGitBlobObject(newFull, prevEntry?.mode));
					} else {
						entries.delete(newRel);
					}
				} else {
					const relPath = normalizeRelPath(unquoteGitPath(payload));
					if (!relPath) continue;
					const fullPath = path.join(absRoot, relPath);
					if (!fs.existsSync(fullPath)) {
						entries.delete(relPath);
					} else {
						const prevEntry = entries.get(relPath);
						entries.set(relPath, computeGitBlobObject(fullPath, prevEntry?.mode));
					}
				}
			}
		}

		const sortedPaths = Array.from(entries.keys()).sort();
		const hasher = createHash('sha256');
		for (const relPath of sortedPaths) {
			const entry = entries.get(relPath);
			hasher.update(`${relPath}\t${entry.mode}\t${entry.sha1}\n`);
		}
		return hasher.digest('hex');
	} catch {
		return null;
	}
}

export function readVerifyPushStamp(stampPath) {
	try {
		if (!fs.existsSync(stampPath)) {
			return null;
		}
		const parsed = JSON.parse(fs.readFileSync(stampPath, 'utf8'));
		if (
			!parsed ||
			typeof parsed !== 'object' ||
			typeof parsed.treeSha !== 'string' ||
			typeof parsed.nodeVersion !== 'string' ||
			typeof parsed.lockfileHash !== 'string'
		) {
			return null;
		}
		return {
			treeSha: parsed.treeSha,
			nodeVersion: parsed.nodeVersion,
			lockfileHash: parsed.lockfileHash,
			verifiedAt: typeof parsed.verifiedAt === 'string' ? parsed.verifiedAt : '',
		};
	} catch {
		return null;
	}
}

export function writeVerifyPushStamp(stampPath, stamp) {
	try {
		fs.mkdirSync(path.dirname(stampPath), { recursive: true });
		fs.writeFileSync(stampPath, `${JSON.stringify(stamp, null, 2)}\n`, 'utf8');
	} catch {
		// Non-fatal if `.git` is read-only in a sandboxed environment.
	}
}

function computeFileSha256(filePath) {
	if (!fs.existsSync(filePath)) {
		return 'missing';
	}
	return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function defaultResolveBinary(name, env = process.env) {
	const pathVal = env?.PATH ?? '';
	const extensions = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
	for (const dir of pathVal.split(path.delimiter)) {
		if (!dir) continue;
		for (const ext of extensions) {
			const candidate = path.join(dir, `${name}${ext}`);
			try {
				fs.accessSync(candidate, fs.constants.X_OK);
				return candidate;
			} catch {
				// continue scanning PATH
			}
		}
	}
	return null;
}

function defaultSpawnBin(bin, args, cwd, env = process.env) {
	execFileSync(bin, args, {
		cwd,
		env,
		stdio: 'inherit',
		shell: process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(bin),
	});
}

// Auto-bootstraps `.venv` from `docs/requirements.txt` (preferring `uv`, falling back to `python3 -m venv`)
// and runs `zensical build --clean --strict` + `.md` twin / `llms.txt` output checks locally.
export function runZensicalDocsCheck(repoRoot, options = {}) {
	const absRoot = path.resolve(repoRoot);
	const env = options.env ?? process.env;
	const logInfo = options.logInfo ?? ((msg) => console.log(msg));

	if (isCiEnvironment(env)) {
		logInfo('docs:check: CI environment detected — deferring to workflow docs job.');
		return { skipped: true, bootstrappedVenv: false, verifiedOutputs: [] };
	}

	const resolveBinary = options.resolveBinary ?? ((name) => defaultResolveBinary(name, env));
	const spawnBin = options.spawnBin ?? defaultSpawnBin;
	const localUvCacheDir = path.join(absRoot, '.cache', 'uv');
	const childEnv = {
		...env,
		UV_CACHE_DIR: env.UV_CACHE_DIR || localUvCacheDir,
	};

	const reqRel = path.join('docs', 'requirements.txt');
	const reqFull = path.join(absRoot, reqRel);
	const reqHash = computeFileSha256(reqFull);

	const venvBinDir =
		process.platform === 'win32'
			? path.join(absRoot, '.venv', 'Scripts')
			: path.join(absRoot, '.venv', 'bin');
	const exeSuffix = process.platform === 'win32' ? '.exe' : '';
	const venvPython = path.join(venvBinDir, `python${exeSuffix}`);
	const venvPip = path.join(venvBinDir, `pip${exeSuffix}`);
	const venvZensical = path.join(venvBinDir, `zensical${exeSuffix}`);
	const reqStampPath = path.join(absRoot, '.venv', '.rhizome-requirements.sha256');

	const currentStamp = fs.existsSync(reqStampPath)
		? fs.readFileSync(reqStampPath, 'utf8').trim()
		: '';
	let bootstrappedVenv = false;

	if (!fs.existsSync(venvZensical) || currentStamp !== reqHash) {
		let uvSucceeded = false;
		const uvBin = resolveBinary('uv');
		if (uvBin) {
			try {
				logInfo(
					'docs:check: bootstrapping .venv with uv for local Zensical verification...',
				);
				if (!fs.existsSync(venvPython)) {
					spawnBin(uvBin, ['venv', '--no-cache', '.venv'], absRoot, childEnv);
				}
				spawnBin(
					uvBin,
					[
						'pip',
						'install',
						'--no-cache',
						'--python',
						venvPython,
						'-r',
						'docs/requirements.txt',
					],
					absRoot,
					childEnv,
				);
				uvSucceeded = true;
				bootstrappedVenv = true;
			} catch (err) {
				const detail = err instanceof Error ? err.message : String(err);
				logInfo(
					`docs:check: uv bootstrap failed (${detail}); falling back to python3 -m venv...`,
				);
			}
		}

		if (!uvSucceeded) {
			const pyBin = resolveBinary('python3') ?? resolveBinary('python');
			if (!pyBin) {
				const globalZensical = resolveBinary('zensical');
				if (!globalZensical) {
					logInfo(
						'docs:check: skipping local Zensical check (neither uv, python3, nor zensical found on PATH).',
					);
					return { skipped: true, bootstrappedVenv: false, verifiedOutputs: [] };
				}
				spawnBin(globalZensical, ['build', '--clean', '--strict'], absRoot, childEnv);
				verifyZensicalOutputsOnDisk(absRoot);
				return {
					skipped: false,
					bootstrappedVenv: false,
					verifiedOutputs: [...REQUIRED_ZENSICAL_OUTPUTS],
				};
			}
			logInfo(
				'docs:check: bootstrapping .venv with python3 -m venv for local Zensical verification...',
			);
			if (!fs.existsSync(venvPython)) {
				spawnBin(pyBin, ['-m', 'venv', '.venv'], absRoot, childEnv);
			}
			spawnBin(venvPip, ['install', '-r', 'docs/requirements.txt'], absRoot, childEnv);
			bootstrappedVenv = true;
		}
		fs.mkdirSync(path.dirname(reqStampPath), { recursive: true });
		fs.writeFileSync(reqStampPath, `${reqHash}\n`, 'utf8');
	}

	spawnBin(venvZensical, ['build', '--clean', '--strict'], absRoot, childEnv);
	verifyZensicalOutputsOnDisk(absRoot);

	return {
		skipped: false,
		bootstrappedVenv,
		verifiedOutputs: [...REQUIRED_ZENSICAL_OUTPUTS],
	};
}

function verifyZensicalOutputsOnDisk(absRoot) {
	for (const rel of REQUIRED_ZENSICAL_OUTPUTS) {
		const full = path.join(absRoot, rel);
		let size = 0;
		try {
			size = fs.statSync(full).size;
		} catch {
			size = 0;
		}
		if (size <= 0) {
			throw new Error(`Missing or empty expected Zensical output: ${rel}`);
		}
	}
}

function defaultRunStep(step, cwd) {
	if (step.bin === 'npm' && process.env.npm_execpath && fs.existsSync(process.env.npm_execpath)) {
		execFileSync(process.execPath, [process.env.npm_execpath, ...step.args], {
			cwd,
			stdio: 'inherit',
		});
		return;
	}
	if (step.bin === 'prettier') {
		const localPrettier = path.join(cwd, 'node_modules', 'prettier', 'bin', 'prettier.cjs');
		if (fs.existsSync(localPrettier)) {
			execFileSync(process.execPath, [localPrettier, ...step.args], {
				cwd,
				stdio: 'inherit',
			});
			return;
		}
	}
	const resolvedBin = process.platform === 'win32' ? `${step.bin}.cmd` : step.bin;
	execFileSync(resolvedBin, step.args, {
		cwd,
		stdio: 'inherit',
		shell: process.platform === 'win32',
	});
}

function resolveDefaultStampPath(absRoot) {
	return path.join(absRoot, 'node_modules', '.cache', 'verify-push-stamp.json');
}

function buildPrettierStep(changedFiles, fileExists) {
	const existing = changedFiles.filter((rel) => !rel.startsWith('-') && fileExists(rel));
	if (existing.length === 0) {
		return null;
	}
	if (existing.length > 75) {
		return {
			label: 'npm run format:check',
			bin: 'npm',
			args: ['run', 'format:check'],
		};
	}
	return {
		label: `prettier --check ${existing.join(' ')}`,
		bin: 'prettier',
		args: ['--check', '--ignore-unknown', '--', ...existing],
	};
}

function isPureReleaseCommit(absRoot, execGit) {
	try {
		const subject = execGit(['log', '-1', '--format=%s', 'HEAD'], absRoot).trim();
		const subjectMatch = RELEASE_COMMIT_SUBJECT_RE.exec(subject);
		if (!subjectMatch) {
			return false;
		}
		const expectedVersion = `${subjectMatch[1]}.${subjectMatch[2]}.${subjectMatch[3]}`;
		execGit(['rev-parse', '--verify', '--quiet', '@{u}'], absRoot);
		const headFiles = parseNonEmptyLines(
			execGit(
				[
					'-c',
					'core.quotepath=false',
					'diff-tree',
					'--no-commit-id',
					'--name-only',
					'-r',
					'HEAD',
				],
				absRoot,
			),
		);
		const parentDiffFiles = parseNonEmptyLines(
			execGit(['-c', 'core.quotepath=false', 'diff', '--name-only', '@{u}..HEAD~1'], absRoot),
		);
		if (!isReleaseOnlyCommitPush(subject, headFiles, parentDiffFiles)) {
			return false;
		}
		const normalizedSet = new Set(headFiles);
		if (normalizedSet.has('package.json')) {
			const beforePkg = execGit(['show', 'HEAD~1:package.json'], absRoot);
			const afterPkg = execGit(['show', 'HEAD:package.json'], absRoot);
			if (!isVersionOnlyPackageJsonChange(beforePkg, afterPkg, expectedVersion)) {
				return false;
			}
		}
		if (normalizedSet.has('package-lock.json')) {
			const beforeLock = execGit(['show', 'HEAD~1:package-lock.json'], absRoot);
			const afterLock = execGit(['show', 'HEAD:package-lock.json'], absRoot);
			if (!isVersionOnlyLockfileChange(beforeLock, afterLock, expectedVersion)) {
				return false;
			}
		}
		return true;
	} catch {
		return false;
	}
}

export function runSmartVerifyPush(repoRoot, options = {}) {
	const absRoot = path.resolve(repoRoot);
	const forceFull = Boolean(options.forceFull);
	const prePush = Boolean(options.prePush);
	const execGit = options.execGit ?? defaultExecGit;
	const logInfo = options.logInfo ?? ((msg) => console.log(msg));
	const fileExists = options.fileExists ?? ((rel) => fs.existsSync(path.join(absRoot, rel)));
	const lockfileHash =
		options.lockfileHash ?? computeFileSha256(path.join(absRoot, 'package-lock.json'));
	const nodeVersion = options.nodeVersion ?? process.version;
	const stampPath = options.stampPath ?? resolveDefaultStampPath(absRoot);
	const computeTreeSha =
		options.computeTreeSha ??
		((opts) =>
			computeWorkingTreeSha(absRoot, {
				execGit,
				includeWorkingTree: opts?.includeWorkingTree ?? true,
			}));

	const executeStep = (step) => {
		if (options.runStep) {
			options.runStep(step);
			return;
		}
		if (options.runCommand) {
			options.runCommand(step.label);
			return;
		}
		if (step.label === 'npm run docs:check' && options.runZensical) {
			options.runZensical();
			return;
		}
		defaultRunStep(step, absRoot);
	};

	const treeSha = computeTreeSha({ includeWorkingTree: !prePush });

	// Option 2: Tree-hash stamp short-circuit (verifies commit messages quickly, skips re-running identical tree)
	if (!forceFull && treeSha) {
		const existingStamp = readVerifyPushStamp(stampPath);
		if (
			existingStamp &&
			existingStamp.treeSha === treeSha &&
			existingStamp.lockfileHash === lockfileHash &&
			existingStamp.nodeVersion === nodeVersion
		) {
			const commitStep = {
				label: 'npm run check:commits',
				bin: 'npm',
				args: ['run', 'check:commits'],
			};
			logInfo(
				`verify:push stamp hit (tree ${treeSha.slice(0, 12)} already verified) — checking commit messages only.`,
			);
			executeStep(commitStep);
			return {
				mode: 'stamp-hit',
				scriptsRun: [commitStep.label],
				treeSha,
				wroteStamp: false,
			};
		}
	}

	// Collect changed files across upstream..HEAD + local working tree
	let hasUpstream = false;
	let upstreamDiffFiles = [];
	try {
		execGit(['rev-parse', '--verify', '--quiet', '@{u}'], absRoot);
		hasUpstream = true;
		upstreamDiffFiles = parseNonEmptyLines(
			execGit(['-c', 'core.quotepath=false', 'diff', '--name-only', '@{u}..HEAD'], absRoot),
		);
	} catch {
		hasUpstream = false;
	}

	let porcelainFiles = [];
	try {
		porcelainFiles = parsePorcelainPaths(
			execGit(['-c', 'core.quotepath=false', 'status', '--porcelain'], absRoot),
		);
	} catch {
		porcelainFiles = [];
	}

	const allChangedFiles = Array.from(new Set([...upstreamDiffFiles, ...porcelainFiles]));
	const isCleanWorkingTree = porcelainFiles.length === 0;

	if (prePush && !isCleanWorkingTree) {
		const sample = porcelainFiles.slice(0, 5).join(', ');
		const suffix = porcelainFiles.length > 5 ? ', ...' : '';
		throw new Error(
			`Cannot verify unpushed commits while uncommitted changes exist in the working tree (${sample}${suffix}). Commit or stash them first, or run "npm run verify:push" before committing.`,
		);
	}

	/** @type {VerifyPushMode} */
	let mode = 'full';
	if (!forceFull && hasUpstream && allChangedFiles.length > 0) {
		if (isCleanWorkingTree && isPureReleaseCommit(absRoot, execGit)) {
			mode = 'release-fast-path';
		} else {
			let highestTier = 'tier0-internal-docs';
			for (const file of allChangedFiles) {
				const fileTier = classifyChangedFileTier(file);
				if (fileTier === 'tier3-code') {
					highestTier = 'tier3-code';
					break;
				}
				if (fileTier === 'tier2-user-docs') {
					highestTier = 'tier2-user-docs';
				}
			}
			if (highestTier === 'tier0-internal-docs') {
				mode = 'tier0-internal-docs';
			} else if (highestTier === 'tier2-user-docs') {
				mode = 'tier2-user-docs';
			}
		}
	}

	/** @type {Array<{ label: string; bin: string; args: readonly string[] }>} */
	const steps = [{ label: 'npm run check:commits', bin: 'npm', args: ['run', 'check:commits'] }];

	const prettierStep =
		!forceFull && hasUpstream && allChangedFiles.length > 0
			? buildPrettierStep(allChangedFiles, fileExists)
			: { label: 'npm run format:check', bin: 'npm', args: ['run', 'format:check'] };

	if (prettierStep) {
		steps.push(prettierStep);
	}

	const needsZensical = forceFull ? true : touchesZensicalInputs(allChangedFiles);
	const needsLicenses =
		forceFull ||
		!hasUpstream ||
		allChangedFiles.length === 0 ||
		touchesLicenseInputs(allChangedFiles);

	if (mode === 'tier0-internal-docs') {
		logInfo(
			'verify:push tier 0 (internal/spec docs only) — running commit & formatting checks.',
		);
	} else if (mode === 'release-fast-path') {
		logInfo(
			'verify:push tier 1 (pure chore(release) commit atop @{u}) — running format, health, user-docs, and Zensical checks.',
		);
		steps.push(
			{ label: 'npm run check:health', bin: 'npm', args: ['run', 'check:health'] },
			{
				label: 'npx vitest run tests/unit/user-docs.test.ts',
				bin: 'npx',
				args: ['vitest', 'run', 'tests/unit/user-docs.test.ts'],
			},
		);
		if (needsZensical) {
			steps.push({ label: 'npm run docs:check', bin: 'npm', args: ['run', 'docs:check'] });
		}
	} else if (mode === 'tier2-user-docs') {
		logInfo(
			`verify:push tier 2 (user documentation) — running format, user-docs${needsZensical ? ', and local Zensical' : ''} checks.`,
		);
		steps.push({
			label: 'npx vitest run tests/unit/user-docs.test.ts',
			bin: 'npx',
			args: ['vitest', 'run', 'tests/unit/user-docs.test.ts'],
		});
		if (needsZensical) {
			steps.push({ label: 'npm run docs:check', bin: 'npm', args: ['run', 'docs:check'] });
		}
	} else {
		steps.push(
			{ label: 'npm run typecheck', bin: 'npm', args: ['run', 'typecheck'] },
			{ label: 'npm run check:health', bin: 'npm', args: ['run', 'check:health'] },
			{ label: 'npm run check:knip', bin: 'npm', args: ['run', 'check:knip'] },
		);
		if (needsLicenses) {
			steps.push({
				label: 'npm run check:licenses',
				bin: 'npm',
				args: ['run', 'check:licenses'],
			});
		}
		steps.push(
			{ label: 'npm run lint', bin: 'npm', args: ['run', 'lint'] },
			{ label: 'npm test', bin: 'npm', args: ['test'] },
		);
		if (needsZensical) {
			steps.push({ label: 'npm run docs:check', bin: 'npm', args: ['run', 'docs:check'] });
		}
	}

	for (const step of steps) {
		executeStep(step);
	}

	let wroteStamp = false;
	if (mode === 'full' && treeSha) {
		writeVerifyPushStamp(stampPath, {
			treeSha,
			nodeVersion,
			lockfileHash,
			verifiedAt: new Date().toISOString(),
		});
		wroteStamp = true;
	}

	return {
		mode,
		scriptsRun: steps.map((s) => s.label),
		treeSha,
		wroteStamp,
	};
}

function printUsage() {
	console.log(`Usage: node scripts/verify-push.mjs [options]

Options:
  --full         Bypass tree-hash stamp and run the complete Tier 3 verification suite
  --pre-push     Verify HEAD's pure committed manifest (invoked by .husky/pre-push)
  --docs-only    Bootstrap .venv (if needed) and run local "zensical build --clean --strict"
  -h, --help     Show this help message`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const argv = process.argv.slice(2);
	try {
		if (argv.includes('--help') || argv.includes('-h')) {
			printUsage();
		} else if (argv.includes('--docs-only')) {
			runZensicalDocsCheck(process.cwd());
		} else {
			runSmartVerifyPush(process.cwd(), {
				forceFull: argv.includes('--full'),
				prePush: argv.includes('--pre-push'),
			});
		}
	} catch (err) {
		console.error(`verify:push error: ${err instanceof Error ? err.message : String(err)}`);
		process.exit(1);
	}
}
