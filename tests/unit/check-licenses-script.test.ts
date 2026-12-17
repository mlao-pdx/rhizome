import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	ALLOWED_LICENSES,
	auditProductionLicenses,
	isLicenseExpressionAllowed,
	isListedInNotices,
	runCheckLicensesCli,
} from '../../scripts/check-licenses.mjs';

const tempDirs: string[] = [];

function createTempRepo(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rhizome-check-licenses-'));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	}
});

describe('scripts/check-licenses.mjs — fail-closed SPDX expression evaluation', () => {
	it('accepts each of the 7 allowlisted SPDX identifiers', () => {
		for (const id of ALLOWED_LICENSES) {
			expect(isLicenseExpressionAllowed(id)).toBe(true);
		}
	});

	it('accepts valid compound SPDX OR / AND expressions satisfied by the allowlist', () => {
		expect(isLicenseExpressionAllowed('(MIT OR Apache-2.0)')).toBe(true);
		expect(isLicenseExpressionAllowed('MIT OR ISC')).toBe(true);
		expect(isLicenseExpressionAllowed('(MIT AND BSD-3-Clause)')).toBe(true);
		expect(isLicenseExpressionAllowed('(GPL-3.0-only OR MIT)')).toBe(true);
		// SPDX operator precedence: AND binds tighter than OR.
		expect(isLicenseExpressionAllowed('GPL-3.0-only AND MIT OR ISC')).toBe(true);
	});

	it('fails closed on copyleft, conjunctive copyleft, unvetted, heuristic, and malformed strings', () => {
		const rejected: unknown[] = [
			null,
			undefined,
			'',
			'   ',
			42,
			{ type: 'MIT' },
			'GPL-3.0-only',
			'LGPL-2.1-or-later',
			'AGPL-3.0-only',
			'MPL-2.0',
			'BSD',
			'BSD-4-Clause',
			'MIT-0',
			'BlueOak-1.0.0',
			'CC0-1.0',
			'Unlicense',
			'UNLICENSED',
			'UNKNOWN',
			'NONE',
			'NOASSERTION',
			'MIT*',
			'GPL-2.0+',
			'(MIT AND GPL-3.0-only)',
			'MIT AND (GPL-3.0-only OR LGPL-3.0-only)',
			'Apache-2.0 WITH LLVM-exception',
			'MIT with Commons-Clause',
			'MIT or Apache-2.0',
			'MIT and ISC',
			'MIT, ISC',
			'MIT;ISC',
			'MIT / Apache-2.0',
			'SEE LICENSE IN LICENSE',
			'(MIT',
			'MIT)',
			'()',
			'OR MIT',
			'MIT AND',
		];

		for (const candidate of rejected) {
			expect(
				isLicenseExpressionAllowed(candidate),
				`expected false for ${String(candidate)}`,
			).toBe(false);
		}
	});
});

describe('scripts/check-licenses.mjs — THIRD-PARTY-NOTICES.md matching', () => {
	it('matches same-line headings, backticked bullets, and name@version without substring leaks', () => {
		const sample = ['## @chevrotain/utils 13.2.0', '- `commander` 10.0.1', 'alpha@1.2.3'].join(
			'\n',
		);

		expect(isListedInNotices(sample, '@chevrotain/utils', '13.2.0')).toBe(true);
		expect(isListedInNotices(sample, 'commander', '10.0.1')).toBe(true);
		expect(isListedInNotices(sample, 'alpha', '1.2.3')).toBe(true);

		// Must not match unscoped `chevrotain` via `@chevrotain/utils`.
		expect(isListedInNotices(sample, 'chevrotain', '13.2.0')).toBe(false);
		// Must not pair a package on one line with a version from another line.
		expect(isListedInNotices(sample, 'commander', '13.2.0')).toBe(false);
		// Must not match a version prefix (`1.2` vs `1.2.3`) or prerelease/build suffix (`1.2.3-rc.1` vs `1.2.3`).
		expect(isListedInNotices(sample, 'alpha', '1.2')).toBe(false);
		expect(
			isListedInNotices('## beta 1.2.3-rc.1\n## gamma 1.2.3+build1', 'beta', '1.2.3'),
		).toBe(false);
		expect(
			isListedInNotices('## beta 1.2.3-rc.1\n## gamma 1.2.3+build1', 'gamma', '1.2.3'),
		).toBe(false);
	});
});

describe('scripts/check-licenses.mjs — end-to-end lockfile & filesystem audit', () => {
	function writeInstalledPkg(
		repoRoot: string,
		relPath: string,
		pkgJson: Record<string, unknown>,
		licenseFile?: { name: string; text: string },
	): void {
		const dir = path.join(repoRoot, relPath);
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkgJson, null, 2));
		if (licenseFile) {
			fs.writeFileSync(path.join(dir, licenseFile.name), licenseFile.text);
		}
	}

	it('passes when all non-dev packages are allowlisted and listed in THIRD-PARTY-NOTICES.md, ignoring dev deps', () => {
		const repo = createTempRepo();
		fs.writeFileSync(
			path.join(repo, 'package.json'),
			JSON.stringify({
				name: 'demo-plugin',
				version: '1.0.0',
				dependencies: { 'good-lib': '2.1.0' },
				devDependencies: { 'dev-copyleft': '^1.0.0' },
			}),
		);
		fs.writeFileSync(
			path.join(repo, 'package-lock.json'),
			JSON.stringify({
				lockfileVersion: 3,
				packages: {
					'': { name: 'demo-plugin', version: '1.0.0' },
					'node_modules/good-lib': { version: '2.1.0' },
					'node_modules/dev-copyleft': { version: '1.0.0', dev: true },
				},
			}),
		);
		writeInstalledPkg(
			repo,
			'node_modules/good-lib',
			{
				name: 'good-lib',
				version: '2.1.0',
				license: 'MIT',
				repository: { type: 'git', url: 'git+https://github.com/example/good-lib.git' },
			},
			{ name: 'LICENSE', text: 'MIT License...' },
		);
		writeInstalledPkg(repo, 'node_modules/dev-copyleft', {
			name: 'dev-copyleft',
			version: '1.0.0',
			license: 'MPL-2.0',
		});
		fs.writeFileSync(path.join(repo, 'THIRD-PARTY-NOTICES.md'), '## good-lib 2.1.0\n\nMIT\n');

		const out: string[] = [];
		const err: string[] = [];
		const code = runCheckLicensesCli([], {
			repoRoot: repo,
			stdout: (m) => out.push(m),
			stderr: (m) => err.push(m),
		});

		expect(code).toBe(0);
		expect(err).toEqual([]);
		expect(out.join('\n')).toContain('good-lib@2.1.0 — MIT');
	});

	it('fails closed on missing license, private package, or disallowed SPDX expression', () => {
		const repo = createTempRepo();
		fs.writeFileSync(
			path.join(repo, 'package.json'),
			JSON.stringify({
				name: 'demo-plugin',
				version: '1.0.0',
				dependencies: {
					'conjunctive-gpl': '1.0.0',
					'no-license': '1.0.0',
					'private-pkg': '1.0.0',
				},
			}),
		);
		fs.writeFileSync(
			path.join(repo, 'package-lock.json'),
			JSON.stringify({
				lockfileVersion: 3,
				packages: {
					'': { name: 'demo-plugin', version: '1.0.0' },
					'node_modules/conjunctive-gpl': { version: '1.0.0' },
					'node_modules/no-license': { version: '1.0.0' },
					'node_modules/private-pkg': { version: '1.0.0' },
				},
			}),
		);
		writeInstalledPkg(repo, 'node_modules/conjunctive-gpl', {
			name: 'conjunctive-gpl',
			version: '1.0.0',
			license: '(MIT AND GPL-3.0-only)',
		});
		writeInstalledPkg(repo, 'node_modules/no-license', {
			name: 'no-license',
			version: '1.0.0',
		});
		writeInstalledPkg(repo, 'node_modules/private-pkg', {
			name: 'private-pkg',
			version: '1.0.0',
			private: true,
			license: 'MIT',
		});
		fs.writeFileSync(
			path.join(repo, 'THIRD-PARTY-NOTICES.md'),
			'## conjunctive-gpl 1.0.0\n## no-license 1.0.0\n## private-pkg 1.0.0\n',
		);

		const err: string[] = [];
		const code = runCheckLicensesCli([], {
			repoRoot: repo,
			stdout: () => {},
			stderr: (m) => err.push(m),
		});

		expect(code).toBe(1);
		const joined = err.join('\n');
		expect(joined).toContain('conjunctive-gpl@1.0.0: (MIT AND GPL-3.0-only)');
		expect(joined).toContain('no-license@1.0.0: MISSING');
		expect(joined).toContain('private-pkg@1.0.0: UNLICENSED (private: true)');
	});

	it('fails closed and drafts a notice when THIRD-PARTY-NOTICES.md omits a production package', () => {
		const repo = createTempRepo();
		fs.writeFileSync(
			path.join(repo, 'package.json'),
			JSON.stringify({
				name: 'demo-plugin',
				version: '1.0.0',
				dependencies: { 'unlisted-lib': '0.4.0' },
			}),
		);
		fs.writeFileSync(
			path.join(repo, 'package-lock.json'),
			JSON.stringify({
				lockfileVersion: 3,
				packages: {
					'': { name: 'demo-plugin', version: '1.0.0' },
					'node_modules/unlisted-lib': { version: '0.4.0' },
				},
			}),
		);
		writeInstalledPkg(
			repo,
			'node_modules/unlisted-lib',
			{
				name: 'unlisted-lib',
				version: '0.4.0',
				license: 'ISC',
				repository: 'https://github.com/example/unlisted-lib',
			},
			{ name: 'LICENSE.md', text: 'ISC text' },
		);
		fs.writeFileSync(path.join(repo, 'THIRD-PARTY-NOTICES.md'), '# Third-Party Notices\n');

		const out: string[] = [];
		const code = runCheckLicensesCli([], {
			repoRoot: repo,
			stdout: (m) => out.push(m),
			stderr: () => {},
		});

		expect(code).toBe(1);
		const joined = out.join('\n');
		expect(joined).toContain('--- Draft notice for unlisted-lib@0.4.0 ---');
		expect(joined).toContain('Repository: https://github.com/example/unlisted-lib');
		expect(joined).toContain(
			`License file (local, for review): ${path.join('node_modules', 'unlisted-lib', 'LICENSE.md')}`,
		);
	});

	it('fails closed on lockfile/node_modules drift or missing installed production dependency', () => {
		const repo = createTempRepo();
		fs.writeFileSync(
			path.join(repo, 'package.json'),
			JSON.stringify({
				name: 'demo-plugin',
				version: '1.0.0',
				dependencies: { 'missing-lib': '1.0.0', 'untracked-lib': '1.0.0' },
			}),
		);
		fs.writeFileSync(
			path.join(repo, 'package-lock.json'),
			JSON.stringify({
				lockfileVersion: 3,
				packages: {
					'': { name: 'demo-plugin', version: '1.0.0' },
					'node_modules/missing-lib': { version: '1.0.0' },
				},
			}),
		);
		fs.writeFileSync(path.join(repo, 'THIRD-PARTY-NOTICES.md'), '# Third-Party Notices\n');

		const result = auditProductionLicenses({ repoRoot: repo });
		expect(result.ok).toBe(false);
		expect(result.errors.some((e) => e.includes('missing-lib'))).toBe(true);
		expect(result.errors.some((e) => e.includes('untracked-lib'))).toBe(true);
	});

	it('fails closed on unpinned/mismatched package.json specs, symlinks, and traversal, while supporting exact npm: aliases and auditing same-named packages', () => {
		const repo = createTempRepo();
		const externalDir = createTempRepo();
		fs.writeFileSync(
			path.join(externalDir, 'package.json'),
			JSON.stringify({ name: 'linked-lib', version: '1.0.0', license: 'MIT' }),
		);

		fs.writeFileSync(
			path.join(repo, 'package.json'),
			JSON.stringify({
				name: 'demo-plugin',
				version: '1.0.0',
				dependencies: {
					'aliased-lib': 'npm:real-lib@1.0.0',
					'caret-lib': '^1.0.0',
					'linked-lib': '1.0.0',
					'demo-plugin': 'npm:demo-plugin@2.0.0',
				},
			}),
		);
		fs.writeFileSync(
			path.join(repo, 'package-lock.json'),
			JSON.stringify({
				lockfileVersion: 3,
				packages: {
					'': { name: 'demo-plugin', version: '1.0.0' },
					'node_modules/aliased-lib': { name: 'real-lib', version: '1.0.0' },
					'node_modules/caret-lib': { version: '1.0.0' },
					'node_modules/linked-lib': { version: '1.0.0' },
					'node_modules/demo-plugin': { version: '2.0.0' },
					'node_modules/../../escape': { version: '1.0.0' },
				},
			}),
		);
		writeInstalledPkg(repo, 'node_modules/aliased-lib', {
			name: 'real-lib',
			version: '1.0.0',
			license: 'MIT',
		});
		writeInstalledPkg(repo, 'node_modules/caret-lib', {
			name: 'caret-lib',
			version: '1.0.0',
			license: 'MIT',
		});
		writeInstalledPkg(repo, 'node_modules/demo-plugin', {
			name: 'demo-plugin',
			version: '2.0.0',
			license: 'GPL-3.0-only',
		});
		fs.symlinkSync(externalDir, path.join(repo, 'node_modules', 'linked-lib'));
		fs.writeFileSync(
			path.join(repo, 'THIRD-PARTY-NOTICES.md'),
			'## real-lib 1.0.0\n## caret-lib 1.0.0\n## demo-plugin 2.0.0\n',
		);

		const result = auditProductionLicenses({ repoRoot: repo });
		expect(result.ok).toBe(false);
		expect(result.errors.some((e) => e.includes('aliased-lib'))).toBe(false);
		expect(result.errors.some((e) => e.includes('caret-lib'))).toBe(true);
		expect(result.errors.some((e) => e.includes('symbolic link'))).toBe(true);
		expect(result.errors.some((e) => e.includes('escapes node_modules'))).toBe(true);
		// Same-named package inside node_modules is audited rather than skipped.
		expect(result.disallowed.map((d) => d.id)).toContain('demo-plugin@2.0.0');
	});

	it('passes against the live Rhizome repository', () => {
		const result = auditProductionLicenses();
		expect(result.ok).toBe(true);
		expect(result.packages.length).toBeGreaterThanOrEqual(3);
	});
});
