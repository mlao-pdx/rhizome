#!/usr/bin/env node
// Strict fail-closed production dependency license & notice auditor.
// Reads `package.json`, `package-lock.json`, and installed `node_modules/`
// directly using built-in `node:fs` (zero third-party dependencies) and
// fails (exit 1) if:
//   1. `package.json`, `package-lock.json`, or any production `node_modules`
//      entry is missing, malformed, or out of sync.
//   2. Any production dependency is `private: true`, omits a string `license`
//      field, or uses an SPDX expression not satisfied by `ALLOWED_LICENSES`.
//   3. Any production `name@version` is missing from `THIRD-PARTY-NOTICES.md`.
//
// Never auto-writes THIRD-PARTY-NOTICES.md — that file is hand-maintained.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const ALLOWED_LICENSES = Object.freeze([
	'0BSD',
	'MIT',
	'BSD-2-Clause',
	'BSD-3-Clause',
	'Apache-2.0',
	'ISC',
	'Zlib',
]);

const RESERVED_KEYWORDS = new Set([
	'AND',
	'OR',
	'WITH',
	'UNLICENSED',
	'UNKNOWN',
	'NONE',
	'NOASSERTION',
]);

const SPDX_ID_RE = /^[A-Za-z0-9.-]+$/;
const LICENSE_FILENAME_RE = /^(license|licence|copying)(\..+)?$/i;
const EXACT_SEMVER_RE =
	/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * Tokenizes a candidate SPDX license expression. Returns `null` on any
 * unrecognized character, empty input, or `WITH` exception keyword so the
 * caller fails closed.
 *
 * @param {string} input
 * @returns {string[] | null}
 */
function tokenizeSpdx(input) {
	const trimmed = input.trim();
	if (trimmed.length === 0) {
		return null;
	}
	const tokens = [];
	let i = 0;
	while (i < trimmed.length) {
		const ch = trimmed[i];
		if (ch === ' ' || ch === '\t') {
			i += 1;
			continue;
		}
		if (ch === '(' || ch === ')') {
			tokens.push(ch);
			i += 1;
			continue;
		}
		let end = i;
		while (
			end < trimmed.length &&
			trimmed[end] !== ' ' &&
			trimmed[end] !== '\t' &&
			trimmed[end] !== '(' &&
			trimmed[end] !== ')'
		) {
			end += 1;
		}
		const word = trimmed.slice(i, end);
		if (word.toUpperCase() === 'WITH') {
			return null;
		}
		if (word !== 'AND' && word !== 'OR' && !SPDX_ID_RE.test(word)) {
			return null;
		}
		tokens.push(word);
		i = end;
	}
	return tokens.length > 0 ? tokens : null;
}

/**
 * Parses a strict subset of SPDX license expressions (`IDENT`, `AND`, `OR`,
 * and balanced parentheses, with `AND` binding tighter than `OR`). Returns
 * `null` on any syntax error so unknown/ambiguous strings fail closed.
 *
 * @param {string} raw
 * @returns {{ type: 'id'; id: string } | { type: 'and' | 'or'; left: any; right: any } | null}
 */
export function parseSpdxExpression(raw) {
	if (typeof raw !== 'string') {
		return null;
	}
	const tokens = tokenizeSpdx(raw);
	if (!tokens) {
		return null;
	}
	let pos = 0;

	function parseOr() {
		let left = parseAnd();
		if (!left) return null;
		while (tokens[pos] === 'OR') {
			pos += 1;
			const right = parseAnd();
			if (!right) return null;
			left = { type: 'or', left, right };
		}
		return left;
	}

	function parseAnd() {
		let left = parsePrimary();
		if (!left) return null;
		while (tokens[pos] === 'AND') {
			pos += 1;
			const right = parsePrimary();
			if (!right) return null;
			left = { type: 'and', left, right };
		}
		return left;
	}

	function parsePrimary() {
		const tok = tokens[pos];
		if (!tok) return null;
		if (tok === '(') {
			pos += 1;
			const inner = parseOr();
			if (!inner || tokens[pos] !== ')') {
				return null;
			}
			pos += 1;
			return inner;
		}
		if (tok === ')' || RESERVED_KEYWORDS.has(tok.toUpperCase())) {
			return null;
		}
		pos += 1;
		return { type: 'id', id: tok };
	}

	const ast = parseOr();
	if (!ast || pos !== tokens.length) {
		return null;
	}
	return ast;
}

/**
 * Evaluates whether `rawLicense` is strictly permitted under `allowedLicenses`.
 * Fails closed (`false`) on missing/non-string input, malformed SPDX syntax,
 * `WITH` exceptions, heuristic `*` suffixes, or un-allowlisted license IDs.
 *
 * @param {unknown} rawLicense
 * @param {Iterable<string>} [allowedLicenses]
 * @returns {boolean}
 */
export function isLicenseExpressionAllowed(rawLicense, allowedLicenses = ALLOWED_LICENSES) {
	if (typeof rawLicense !== 'string') {
		return false;
	}
	const ast = parseSpdxExpression(rawLicense);
	if (!ast) {
		return false;
	}
	const allowedSet = allowedLicenses instanceof Set ? allowedLicenses : new Set(allowedLicenses);

	function evaluate(node) {
		if (node.type === 'id') {
			return allowedSet.has(node.id);
		}
		if (node.type === 'and') {
			return evaluate(node.left) && evaluate(node.right);
		}
		return evaluate(node.left) || evaluate(node.right);
	}

	return evaluate(ast);
}

function escapeRegExp(text) {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Checks whether `noticesText` lists `packageName` paired with `version` on
 * the same line (e.g. `## pkg 1.2.3`, `` - `pkg` 1.2.3 ``, or `pkg@1.2.3`),
 * preventing substring collisions (`@scope/pkg` vs `pkg`) and cross-package
 * version false positives.
 *
 * @param {string} noticesText
 * @param {string} packageName
 * @param {string} version
 * @returns {boolean}
 */
export function isListedInNotices(noticesText, packageName, version) {
	const pattern = new RegExp(
		`(?<![A-Za-z0-9/_@-])${escapeRegExp(packageName)}\`?[ \\t]*(?:@|[ \\t]+)${escapeRegExp(version)}(?![0-9A-Za-z.+-])`,
	);
	return pattern.test(noticesText);
}

function extractRepositoryUrl(repository) {
	const raw =
		typeof repository === 'string'
			? repository
			: repository && typeof repository === 'object' && typeof repository.url === 'string'
				? repository.url
				: null;
	if (!raw) return null;
	return raw.replace(/^git\+/, '').replace(/\.git$/, '');
}

function findLocalLicenseFile(pkgDir, repoRoot) {
	let entries;
	try {
		entries = fs.readdirSync(pkgDir, { withFileTypes: true });
	} catch {
		return null;
	}
	const matches = entries
		.filter((e) => e.isFile() && LICENSE_FILENAME_RE.test(e.name))
		.map((e) => e.name)
		.sort((a, b) => a.localeCompare(b));
	if (matches.length === 0) {
		return null;
	}
	return path.relative(repoRoot, path.join(pkgDir, matches[0]));
}

/**
 * Audits all non-dev packages in `<repoRoot>/package-lock.json` against
 * `allowedLicenses` and `<repoRoot>/THIRD-PARTY-NOTICES.md`.
 *
 * @param {{ repoRoot?: string; allowedLicenses?: readonly string[] }} [options]
 */
export function auditProductionLicenses(options = {}) {
	const repoRoot = path.resolve(options.repoRoot ?? process.cwd());
	const allowedLicenses = options.allowedLicenses ?? ALLOWED_LICENSES;
	const errors = [];

	const rootPkgPath = path.join(repoRoot, 'package.json');
	const lockPath = path.join(repoRoot, 'package-lock.json');
	const noticesPath = path.join(repoRoot, 'THIRD-PARTY-NOTICES.md');

	let rootPkg;
	try {
		rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8'));
	} catch (err) {
		return {
			ok: false,
			packages: [],
			disallowed: [],
			missingNotices: [],
			errors: [
				`Failed to read package.json: ${err instanceof Error ? err.message : String(err)}`,
			],
		};
	}

	if (typeof rootPkg?.name !== 'string' || rootPkg.name.trim() === '') {
		errors.push('Root package.json is missing a valid "name" string.');
	}

	let lockfile;
	try {
		lockfile = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
	} catch (err) {
		return {
			ok: false,
			packages: [],
			disallowed: [],
			missingNotices: [],
			errors: [
				`Failed to read package-lock.json: ${err instanceof Error ? err.message : String(err)}`,
			],
		};
	}

	if (!lockfile?.packages || typeof lockfile.packages !== 'object') {
		return {
			ok: false,
			packages: [],
			disallowed: [],
			missingNotices: [],
			errors: ['package-lock.json is missing a top-level "packages" map.'],
		};
	}

	const nodeModulesRoot = path.join(repoRoot, 'node_modules');
	const realNodeModulesRoot = fs.existsSync(nodeModulesRoot)
		? fs.realpathSync(nodeModulesRoot)
		: null;
	const byId = new Map();
	const installedDirectPackages = new Map();

	for (const [lockKey, lockEntry] of Object.entries(lockfile.packages)) {
		if (lockKey === '' || !lockKey.startsWith('node_modules/')) {
			continue;
		}
		if (!lockEntry || typeof lockEntry !== 'object') {
			errors.push(`Malformed package-lock.json entry at "${lockKey}".`);
			continue;
		}
		if (lockEntry.dev === true || lockEntry.devOptional === true) {
			continue;
		}

		const pkgDir = path.resolve(repoRoot, lockKey);
		if (lockKey.split('/').includes('..') || !pkgDir.startsWith(nodeModulesRoot + path.sep)) {
			errors.push(`Lockfile entry "${lockKey}" escapes node_modules.`);
			continue;
		}
		if (!fs.existsSync(pkgDir)) {
			if (lockEntry.optional === true) {
				continue;
			}
			errors.push(
				`Missing installed production package at "${lockKey}" — run "npm ci" to sync node_modules.`,
			);
			continue;
		}
		if (fs.lstatSync(pkgDir).isSymbolicLink()) {
			errors.push(`Production package at "${lockKey}" must not be a symbolic link.`);
			continue;
		}
		const realPkgDir = fs.realpathSync(pkgDir);
		if (!realNodeModulesRoot || !realPkgDir.startsWith(realNodeModulesRoot + path.sep)) {
			errors.push(`Resolved path for "${lockKey}" escapes node_modules.`);
			continue;
		}

		let pkgJson;
		try {
			pkgJson = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
		} catch (err) {
			errors.push(
				`Failed to read "${lockKey}/package.json": ${err instanceof Error ? err.message : String(err)}`,
			);
			continue;
		}

		const name = pkgJson?.name;
		const version = pkgJson?.version;
		if (typeof name !== 'string' || !name || typeof version !== 'string' || !version) {
			errors.push(`"${lockKey}/package.json" is missing a valid string "name" or "version".`);
			continue;
		}
		if (typeof lockEntry.version === 'string' && lockEntry.version !== version) {
			errors.push(
				`Version mismatch at "${lockKey}": package-lock.json has ${lockEntry.version}, node_modules has ${version}.`,
			);
			continue;
		}
		const relModuleKey = lockKey.slice('node_modules/'.length);
		if (!relModuleKey.includes('/node_modules/')) {
			installedDirectPackages.set(relModuleKey, { name, version });
		}

		const id = `${name}@${version}`;
		const rawLicense =
			pkgJson.private === true
				? 'UNLICENSED (private: true)'
				: typeof pkgJson.license === 'string' && pkgJson.license.trim().length > 0
					? pkgJson.license.trim()
					: null;
		const allowed =
			pkgJson.private !== true &&
			rawLicense !== null &&
			isLicenseExpressionAllowed(rawLicense, allowedLicenses);

		const record = {
			id,
			name,
			version,
			license: rawLicense ?? 'MISSING',
			allowed,
			repository: extractRepositoryUrl(pkgJson.repository),
			licenseFile: findLocalLicenseFile(pkgDir, repoRoot),
		};

		const existing = byId.get(id);
		if (!existing || (!allowed && existing.allowed)) {
			byId.set(id, record);
		}
	}

	const declaredDeps =
		rootPkg.dependencies && typeof rootPkg.dependencies === 'object'
			? Object.entries(rootPkg.dependencies)
			: [];
	for (const [depName, depSpec] of declaredDeps) {
		const installed = installedDirectPackages.get(depName);
		if (!installed) {
			errors.push(
				`Direct production dependency "${depName}" in package.json is missing from non-dev package-lock.json / node_modules.`,
			);
			continue;
		}
		const matchesExact =
			typeof depSpec === 'string' &&
			((EXACT_SEMVER_RE.test(depSpec) &&
				depName === installed.name &&
				depSpec === installed.version) ||
				(EXACT_SEMVER_RE.test(installed.version) &&
					depSpec === `npm:${installed.name}@${installed.version}`));
		if (!matchesExact) {
			errors.push(
				`Direct production dependency "${depName}" in package.json specifies "${String(depSpec)}" (must be exact-pinned and match installed ${installed.name}@${installed.version}).`,
			);
		}
	}

	const packages = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
	const disallowed = packages.filter((pkg) => !pkg.allowed);

	const noticesExists = fs.existsSync(noticesPath);
	const noticesText = noticesExists ? fs.readFileSync(noticesPath, 'utf8') : '';
	if (!noticesExists && packages.length > 0) {
		errors.push(`Missing ${path.relative(repoRoot, noticesPath)}.`);
	}

	const missingNotices = packages.filter(
		(pkg) => !isListedInNotices(noticesText, pkg.name, pkg.version),
	);

	return {
		ok: errors.length === 0 && disallowed.length === 0 && missingNotices.length === 0,
		packages,
		disallowed,
		missingNotices,
		errors,
	};
}

/**
 * CLI runner for `scripts/check-licenses.mjs`.
 *
 * @param {readonly string[]} [_argv]
 * @param {{ repoRoot?: string; stdout?: (msg: string) => void; stderr?: (msg: string) => void }} [io]
 * @returns {number}
 */
export function runCheckLicensesCli(_argv = [], io = {}) {
	const repoRoot = path.resolve(io.repoRoot ?? process.cwd());
	const stdout = io.stdout ?? ((msg) => console.log(msg));
	const stderr = io.stderr ?? ((msg) => console.error(msg));
	const noticesRel = path.relative(repoRoot, path.join(repoRoot, 'THIRD-PARTY-NOTICES.md'));

	const result = auditProductionLicenses({ repoRoot });

	if (result.errors.length > 0) {
		stderr('License audit failed due to dependency metadata/lockfile error(s):');
		for (const err of result.errors) {
			stderr(`  - ${err}`);
		}
		return 1;
	}

	stdout(`Production dependencies (${result.packages.length}):\n`);
	for (const pkg of result.packages) {
		stdout(`  ${pkg.id} — ${pkg.license}`);
	}
	stdout('');

	if (result.disallowed.length > 0) {
		stderr(
			'License audit failed: production dependency license(s) outside the strict allowlist.',
		);
		stderr(`Allowlist: ${ALLOWED_LICENSES.join(', ')}\n`);
		for (const pkg of result.disallowed) {
			stderr(`  - ${pkg.id}: ${pkg.license}`);
		}
		stderr('');
		stderr(
			`Review the offending package(s) above, then either replace the dependency or, if the ` +
				`license is acceptable on inspection, update ALLOWED_LICENSES in scripts/check-licenses.mjs ` +
				`and add an entry to ${noticesRel}.`,
		);
		return 1;
	}

	if (result.missingNotices.length > 0) {
		stdout(
			`The following production dependencies are not yet listed in ` +
				`${noticesRel} — review and add manually:\n`,
		);
		for (const pkg of result.missingNotices) {
			stdout(`--- Draft notice for ${pkg.id} ---`);
			stdout(`Package: ${pkg.id}`);
			stdout(`License: ${pkg.license}`);
			if (pkg.repository) stdout(`Repository: ${pkg.repository}`);
			if (pkg.licenseFile) stdout(`License file (local, for review): ${pkg.licenseFile}`);
			stdout('(Paste the full license text into THIRD-PARTY-NOTICES.md — release artifacts');
			stdout('do not ship node_modules, so a path reference is not sufficient.)\n');
		}
		return 1;
	}

	stdout(`License audit passed. All production dependencies are listed in ${noticesRel}.`);
	return 0;
}

const isMainEntry =
	typeof process.argv[1] === 'string' &&
	import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainEntry) {
	process.exitCode = runCheckLicensesCli(process.argv.slice(2));
}
