import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseInlineDocument } from '@core/scanner/inline-property-parser';
import { clearProbeBundleCache } from '../../scripts/obsidian-ctl.mjs';
import {
	buildUserDocsManifest,
	detectFrontmatterIsolationFlag001,
	detectLiveHostInlineExpressions,
	mapDocsUserRelativePath,
	parseSyncDocsCliArgs,
	runSyncUserDocsCli,
	SyncUserDocsError,
} from '../../scripts/sync-user-docs.mjs';
import bddLifecycleProbe, {
	type BddLifecycleAfterEachOutput,
	type BddLifecycleSetupOutput,
	type BddLifecycleTeardownOutput,
} from '../obsidian/probes/bdd-lifecycle';
import { assertDocumentationMutationPath, ProbeError } from '../obsidian/probes/probe-harness';
import userDocsSyncProbe from '../obsidian/probes/user-docs-sync';
import {
	formatStampedBody,
	type UserDocsSyncOutput,
} from '../obsidian/probes/user-docs-sync-helpers';
import { createSimulatedDocsVault } from '../support/simulated-docs-vault';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

describe('Chunk 2.0 — scripts/sync-user-docs.mjs & user-docs-sync probe', () => {
	afterEach(() => {
		clearProbeBundleCache();
	});

	describe('assertDocumentationMutationPath', () => {
		it('accepts paths strictly under Documentation/<child...> and rejects escapes or outside roots', () => {
			expect(assertDocumentationMutationPath('Documentation/Index.md')).toBe(
				'Documentation/Index.md',
			);
			expect(
				assertDocumentationMutationPath('Documentation/Reference/Filter Syntax.md'),
			).toBe('Documentation/Reference/Filter Syntax.md');
			expect(assertDocumentationMutationPath('  Documentation/assets/query.svg  ')).toBe(
				'Documentation/assets/query.svg',
			);

			for (const bad of [
				undefined,
				null,
				'',
				'Documentation',
				'Documentation/',
				'/Documentation/Index.md',
				'documentation/Index.md',
				'Test/a.md',
				'Rhizome/logs/x.md',
				'.obsidian/types.json',
				'Documentation/.gitkeep',
				'Documentation/../Test/a.md',
				'Documentation/bad:name.md',
				'file:///Documentation/Index.md',
			]) {
				expect(() => assertDocumentationMutationPath(bad, '.obsidian')).toThrow(ProbeError);
				try {
					assertDocumentationMutationPath(bad, '.obsidian');
				} catch (err) {
					expect((err as ProbeError).code).toBe('PATH_GUARD_VIOLATION');
				}
			}
		});
	});

	describe('manifest mapping, isolation validation, & Unified Scanner conformance', () => {
		it('maps Diátaxis source paths accurately and validates CLI options', () => {
			expect(mapDocsUserRelativePath('index.md')).toEqual({
				vaultPath: 'Documentation/Index.md',
				role: 'prose',
			});
			expect(mapDocsUserRelativePath('tutorials/Intro.md')).toEqual({
				vaultPath: 'Documentation/Tutorials/Intro.md',
				role: 'prose',
			});
			expect(mapDocsUserRelativePath('how-to/Logs.md')).toEqual({
				vaultPath: 'Documentation/How-to/Logs.md',
				role: 'prose',
			});
			expect(mapDocsUserRelativePath('reference/Filter syntax.md')).toEqual({
				vaultPath: 'Documentation/Reference/Filter syntax.md',
				role: 'prose',
			});
			expect(
				mapDocsUserRelativePath('explanation/How missing and invalid properties behave.md'),
			).toEqual({
				vaultPath: 'Documentation/Explanation/How missing and invalid properties behave.md',
				role: 'prose',
			});
			expect(mapDocsUserRelativePath('examples/Project Atlas.md')).toEqual({
				vaultPath: 'Documentation/Examples/Project Atlas.md',
				role: 'example',
			});
			expect(mapDocsUserRelativePath('assets/shot.png')).toEqual({
				vaultPath: 'Documentation/assets/shot.png',
				role: 'asset',
			});

			expect(() => mapDocsUserRelativePath('README.md')).toThrow(SyncUserDocsError);
			expect(() => mapDocsUserRelativePath('unknown/Page.md')).toThrow(SyncUserDocsError);
			expect(() => mapDocsUserRelativePath('assets/Note.md')).toThrow(SyncUserDocsError);
			expect(() => mapDocsUserRelativePath('reference/diagram.svg')).toThrow(
				SyncUserDocsError,
			);

			expect(parseSyncDocsCliArgs([])).toEqual({ mode: 'sync', timeoutMs: undefined });
			expect(parseSyncDocsCliArgs(['--check', '--timeout', '15000'])).toEqual({
				mode: 'check',
				timeoutMs: 15000,
			});
			expect(parseSyncDocsCliArgs(['--help'])).toEqual({ mode: 'help' });
			expect(() => parseSyncDocsCliArgs(['--unknown'])).toThrow(SyncUserDocsError);
		});

		it('enforces ◊Rhizome "001" isolation rules, host inline-expression exceptions, and SVG collision guards', () => {
			expect(
				detectFrontmatterIsolationFlag001(
					'◊Rhizome:\n  "001": "Do not index or query."',
					'a.md',
				),
			).toBe(true);
			expect(
				detectFrontmatterIsolationFlag001(
					'◊Rhizome: { "001": "Do not index or query." }',
					'a.md',
				),
			).toBe(true);
			expect(() =>
				detectFrontmatterIsolationFlag001('◊Rhizome:\n  001: "bad"', 'a.md'),
			).toThrow(/quote "001"/);

			expect(
				detectLiveHostInlineExpressions('Literal signet `◊` and marker `%% ◊append %%`.'),
			).toBe(false);
			expect(detectLiveHostInlineExpressions('```markdown\n`◊ @this.file.name`\n```\n')).toBe(
				false,
			);
			expect(detectLiveHostInlineExpressions('Live host value: `◊ @this.file.name`.')).toBe(
				true,
			);

			const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rhizome-docs-manifest-'));
			try {
				fs.mkdirSync(path.join(tmpRoot, 'docs/user/reference'), { recursive: true });
				fs.mkdirSync(path.join(tmpRoot, 'docs/user/examples'), { recursive: true });
				fs.mkdirSync(path.join(tmpRoot, 'docs/user/assets'), { recursive: true });
				fs.mkdirSync(path.join(tmpRoot, 'docs/railroad/assets'), { recursive: true });

				// Missing "001" on pure prose page fails
				fs.writeFileSync(
					path.join(tmpRoot, 'docs/user/index.md'),
					'# Missing Flag\n',
					'utf8',
				);
				expect(() => buildUserDocsManifest(tmpRoot)).toThrow(
					/MISSING_ISOLATION_FLAG|must declare ◊Rhizome/,
				);

				// Live inline `◊ ...` page without "001" is permitted
				fs.writeFileSync(
					path.join(tmpRoot, 'docs/user/index.md'),
					'---\ntitle: Host Demo\n---\n\nHost name: `◊ @this.file.basename`\n',
					'utf8',
				);
				expect(buildUserDocsManifest(tmpRoot).markdownEntries).toHaveLength(1);

				// Example note with "001" fails
				fs.writeFileSync(
					path.join(tmpRoot, 'docs/user/examples/Bad.md'),
					'---\n◊Rhizome:\n  "001": "Do not index or query."\n---\n\n# Bad\n',
					'utf8',
				);
				expect(() => buildUserDocsManifest(tmpRoot)).toThrow(/must NOT declare ◊Rhizome/);
				fs.unlinkSync(path.join(tmpRoot, 'docs/user/examples/Bad.md'));

				// Railroad SVGs under docs/railroad/assets are developer/spec-only and never synced
				fs.writeFileSync(
					path.join(tmpRoot, 'docs/railroad/assets/query.svg'),
					'<svg/>',
					'utf8',
				);
				expect(buildUserDocsManifest(tmpRoot).binaryEntries).toEqual([]);
			} finally {
				fs.rmSync(tmpRoot, { recursive: true, force: true });
			}
		});

		it('validates the repository docs/user/ tree and confirms zero Unified Scanner failures with provenance stamps', () => {
			const manifest = buildUserDocsManifest(REPO_ROOT);
			expect(manifest.markdownEntries).toHaveLength(15);
			expect(manifest.binaryEntries).toHaveLength(0);
			const vaultPaths = manifest.markdownEntries.map((e) => e.vaultPath);
			expect(vaultPaths).toContain('Documentation/Reference/Template syntax.md');
			expect(vaultPaths).toContain('Documentation/Reference/Glossary.md');
			expect(vaultPaths).toContain(
				'Documentation/Explanation/Reading sample walkthroughs.md',
			);

			for (const entry of manifest.markdownEntries) {
				const stamped = formatStampedBody(entry.stampLine, entry.body);
				const fullDoc =
					entry.rawYaml !== null ? `---\n${entry.rawYaml}\n---\n\n${stamped}` : stamped;
				const parsed = parseInlineDocument(fullDoc);
				expect(parsed.failures, entry.sourceRelPath).toEqual([]);
			}
		});
	});

	describe('end-to-end sync, idempotency, backslash preservation, rename/trash, & drift check', () => {
		it('syncs via Vault.process + processFrontMatter + createBinary, passes --check, and detects drift/renames/deletions', async () => {
			const sim = createSimulatedDocsVault(['Documentation', 'Test/branch-0']);
			const syncOut: string[] = [];
			const syncExit = await runSyncUserDocsCli([], {
				repoRoot: REPO_ROOT,
				execFileImpl: sim.execFileImpl,
				stdout: (t) => syncOut.push(t),
				stderr: () => {},
			});
			expect(syncExit).toBe(0);
			const firstEvalStats = sim.getEvalStats();
			expect(firstEvalStats.evalCalls).toBeGreaterThan(0);
			expect(firstEvalStats.maxCodeArgBytes).toBeLessThan(128 * 1024);
			const firstRes = JSON.parse(syncOut.join('')) as { ok: true; data: UserDocsSyncOutput };
			expect(firstRes.data.createdPaths).toHaveLength(15);
			expect(firstRes.data.settingsUpdated).toBe(true);
			expect(sim.settings.excludedFolders).toEqual(['Test/branch-0', 'Test']);
			expect(firstRes.data.indexedDocPaths).toEqual([
				'Documentation/Examples/Book - Designing Data-Intensive Applications.md',
				'Documentation/Examples/Book - Thinking in Systems.md',
				'Documentation/Examples/Field Notes - Synaptic Plasticity.md',
				'Documentation/Examples/Project Atlas.md',
				'Documentation/Examples/Project Borealis.md',
			]);

			// Verify backslashes (\#, \::, \|) survived Base64 + Vault.process untouched
			const borealisText = sim.files.get(
				'Documentation/Examples/Project Borealis.md',
			)!.textContent;
			expect(borealisText).toContain('%%.ticket:: Issue \\#42%%');
			const classifierRef = sim.files.get(
				'Documentation/Reference/Classifier syntax.md',
			)!.textContent;
			expect(classifierRef).toContain('\\::');
			expect(classifierRef).toContain('\\|');

			// Dot-prefixed files under Documentation/ (e.g. .DS_Store) are ignored by both --check and sync
			sim.seedRawTextFile('Documentation/.DS_Store', 'mac-metadata');

			// Immediate --check passes with zero mutations despite processFrontMatter YAML reformatting
			sim.resetCounts();
			const checkOut: string[] = [];
			const checkExit = await runSyncUserDocsCli(['--check'], {
				repoRoot: REPO_ROOT,
				execFileImpl: sim.execFileImpl,
				stdout: (t) => checkOut.push(t),
				stderr: () => {},
			});
			expect(checkExit).toBe(0);
			expect(sim.files.has('Documentation/.DS_Store')).toBe(true);
			expect(sim.counts).toEqual({
				vaultCreate: 0,
				vaultProcess: 0,
				processFrontMatter: 0,
				createBinary: 0,
				modifyBinary: 0,
				renameFile: 0,
				trashFile: 0,
			});

			// Second sync pass is completely idempotent (zero writes)
			const secondOut: string[] = [];
			expect(
				await runSyncUserDocsCli([], {
					repoRoot: REPO_ROOT,
					execFileImpl: sim.execFileImpl,
					stdout: (t) => secondOut.push(t),
					stderr: () => {},
				}),
			).toBe(0);
			const secondRes = JSON.parse(secondOut.join('')) as {
				ok: true;
				data: UserDocsSyncOutput;
			};
			expect(secondRes.data.unchangedPaths).toHaveLength(15);
			expect(secondRes.data.updatedPaths).toEqual([]);
			expect(sim.files.has('Documentation/.DS_Store')).toBe(true);
			expect(sim.counts.vaultProcess).toBe(0);
			expect(sim.counts.processFrontMatter).toBe(0);
			expect(sim.counts.modifyBinary).toBe(0);

			// Out-of-band vault edits, orphan files, and settings drift cause --check to exit 1 without mutating
			const indexNode = sim.files.get('Documentation/Index.md')!;
			const savedIndexText = indexNode.textContent;
			indexNode.textContent =
				indexNode.textContent.replace(/%% GENERATED FROM [^\n]+ %%\n+/, '') +
				'\nOut-of-band edit';
			sim.seedRawTextFile('Documentation/Orphan.md', '# Stray\n');
			sim.settings.excludedFolders = ['Documentation'];

			const driftErr: string[] = [];
			const driftExit = await runSyncUserDocsCli(['--check'], {
				repoRoot: REPO_ROOT,
				execFileImpl: sim.execFileImpl,
				stdout: () => {},
				stderr: (t) => driftErr.push(t),
			});
			expect(driftExit).toBe(1);
			const driftPayload = JSON.parse(driftErr.join('')) as {
				ok: false;
				data: UserDocsSyncOutput;
			};
			expect(driftPayload.data.drift.map((d) => d.kind)).toEqual(
				expect.arrayContaining([
					'missing-stamp',
					'body-mismatch',
					'orphan-file',
					'settings-isolation',
				]),
			);
			expect(sim.settings.excludedFolders).toEqual(['Documentation']);

			// Simulate rename detection: move Index.md in vault to OldIndex.md with old stamp, then re-sync
			sim.files.delete('Documentation/Index.md');
			sim.seedRawTextFile(
				'Documentation/OldIndex.md',
				savedIndexText.replace('docs/user/index.md', 'docs/user/old-index.md'),
			);
			sim.resetCounts();
			const repairOut: string[] = [];
			expect(
				await runSyncUserDocsCli([], {
					repoRoot: REPO_ROOT,
					execFileImpl: sim.execFileImpl,
					stdout: (t) => repairOut.push(t),
					stderr: () => {},
				}),
			).toBe(0);
			const repairRes = JSON.parse(repairOut.join('')) as {
				ok: true;
				data: UserDocsSyncOutput;
			};
			expect(repairRes.data.renamedPaths).toEqual([
				{ fromPath: 'Documentation/OldIndex.md', toPath: 'Documentation/Index.md' },
			]);
			expect(repairRes.data.trashedPaths).toContain('Documentation/Orphan.md');
			expect(sim.counts.renameFile).toBe(1);

			// Case-only file & folder renames step safely through temporary names on case-insensitive FS
			const filterNode = sim.files.get('Documentation/Reference/Filter syntax.md')!;
			sim.files.delete('Documentation/Reference/Filter syntax.md');
			sim.seedRawTextFile('Documentation/Reference/Filter Syntax.md', '# Legacy Body\n');
			sim.seedRawTextFile(
				'Documentation/Reference/Filter syntax.md.__RHIZOME_CASE_TMP__',
				'collision',
			);
			sim.seedRawTextFile('Documentation/How-To/Legacy.md', '# Old How-To\n');
			sim.resetCounts();
			const caseOut: string[] = [];
			expect(
				await runSyncUserDocsCli([], {
					repoRoot: REPO_ROOT,
					execFileImpl: sim.execFileImpl,
					stdout: (t) => caseOut.push(t),
					stderr: () => {},
				}),
			).toBe(0);
			const caseRes = JSON.parse(caseOut.join('')) as {
				ok: true;
				data: UserDocsSyncOutput;
			};
			expect(caseRes.data.renamedPaths).toEqual([
				{
					fromPath: 'Documentation/Reference/Filter Syntax.md',
					toPath: 'Documentation/Reference/Filter syntax.md',
				},
			]);
			expect(caseRes.data.trashedPaths).toContain('Documentation/How-To/Legacy.md');
			expect(sim.files.get('Documentation/Reference/Filter syntax.md')?.textContent).toBe(
				filterNode.textContent,
			);
			expect(sim.counts.renameFile).toBe(2);

			// Non-empty dev:errors fails the pipeline with exit code 1
			sim.setDevErrorsOutput('TypeError: simulated runtime failure');
			const devErrOut: string[] = [];
			expect(
				await runSyncUserDocsCli(['--check'], {
					repoRoot: REPO_ROOT,
					execFileImpl: sim.execFileImpl,
					stdout: () => {},
					stderr: (t) => devErrOut.push(t),
				}),
			).toBe(1);
			expect(devErrOut.join('')).toContain('DEV_ERRORS_PRESENT');
		});

		it('reassembles multi-slice stageBinarySlice uploads accurately', async () => {
			const sim = createSimulatedDocsVault(['Test']);
			const rawBytes = new Uint8Array(64_000);
			for (let i = 0; i < rawBytes.length; i++) rawBytes[i] = (i * 31 + 7) & 0xff;
			const fullB64 = Buffer.from(rawBytes).toString('base64');

			await userDocsSyncProbe.execute({
				app: sim.app,
				yaml: sim.yamlBridge,
				input: { action: 'stageReset' },
			});
			await userDocsSyncProbe.execute({
				app: sim.app,
				yaml: sim.yamlBridge,
				input: {
					action: 'stageBinarySlice',
					sourceRelPath: 'docs/user/assets/large.png',
					vaultPath: 'Documentation/assets/large.png',
					sliceBase64: fullB64.slice(0, 36_000),
					done: false,
				},
			});
			await userDocsSyncProbe.execute({
				app: sim.app,
				yaml: sim.yamlBridge,
				input: {
					action: 'stageBinarySlice',
					sourceRelPath: 'docs/user/assets/large.png',
					vaultPath: 'Documentation/assets/large.png',
					sliceBase64: fullB64.slice(36_000),
					done: true,
				},
			});
			const applyEnv = await userDocsSyncProbe.execute({
				app: sim.app,
				yaml: sim.yamlBridge,
				input: { action: 'apply', useStaged: true },
			});
			expect(applyEnv.ok).toBe(true);
			expect(sim.files.get('Documentation/assets/large.png')?.binaryContent).toEqual(
				rawBytes,
			);
		});
	});

	describe('bdd-lifecycle coexistence with bare "Test" in excludedFolders', () => {
		it('strips bare "Test" during BDD setup/afterEach while preserving Test/branch-* quarantines and restoring preRunSettings on teardown', async () => {
			const sim = createSimulatedDocsVault(['Test', 'Test/branch-0', 'Archive']);
			sim.seedRawTextFile('Test/stale.md', '# Stale\n');
			sim.seedRawTextFile('Test/branch-0/kept.md', '# Quarantined\n');
			sim.seedRawTextFile('Documentation/Examples/Project Atlas.md', '# Example\n');

			const setupEnv = await bddLifecycleProbe.execute({
				app: sim.app,
				input: { action: 'setup' },
			});
			expect(setupEnv.ok).toBe(true);
			const setupData = (setupEnv as { ok: true; data: BddLifecycleSetupOutput }).data;
			expect(setupData.quarantinedPrefixes).toEqual(['Test/branch-0']);
			expect(setupData.baselineSettings.excludedFolders).toEqual([
				'Test/branch-0',
				'Archive',
				'Documentation',
			]);
			expect(sim.files.has('Test/stale.md')).toBe(false);
			expect(sim.files.has('Test/branch-0/kept.md')).toBe(true);

			sim.seedRawTextFile('Test/scenario-note.md', '# Scenario\n');
			const afterEachEnv = await bddLifecycleProbe.execute({
				app: sim.app,
				input: {
					action: 'afterEach',
					baselineSettings: setupData.baselineSettings,
					quarantinedPrefixes: setupData.quarantinedPrefixes,
				},
			});
			expect(afterEachEnv.ok).toBe(true);
			const afterEachData = (afterEachEnv as { ok: true; data: BddLifecycleAfterEachOutput })
				.data;
			expect(afterEachData.trashedPaths).toContain('Test/scenario-note.md');
			expect(sim.files.has('Test/branch-0/kept.md')).toBe(true);

			const teardownEnv = await bddLifecycleProbe.execute({
				app: sim.app,
				input: {
					action: 'teardown',
					preRunSettings: setupData.preRunSettings,
					quarantinedPrefixes: setupData.quarantinedPrefixes,
					preRunActiveFilePath: setupData.preRunActiveFilePath,
					trackedAuthorFolders: setupData.trackedAuthorFolders,
				},
			});
			expect(teardownEnv.ok).toBe(true);
			const teardownData = (teardownEnv as { ok: true; data: BddLifecycleTeardownOutput })
				.data;
			expect(teardownData.finalSettings.excludedFolders).toEqual([
				'Test',
				'Test/branch-0',
				'Archive',
			]);
		});
	});
});
