import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import {
	buildProbeEvalExpression,
	bundleProbeSource,
	clearProbeBundleCache,
	DEFAULT_VAULT,
	execObsidianCli,
	isCleanDevErrorsOutput,
	ObsidianCtlError,
	parseCtlCliArgs,
	parseEvalEnvelopeOutput,
	reloadPluginInObsidian,
	runObsidianCtlCli,
	runProbe,
} from '../../scripts/obsidian-ctl.mjs';
import {
	assertSeededTestPropertyKey,
	computeTypesJsonDigest,
	purgeSeededPropertyTypes,
	setSeededTestPropertyType,
} from '../obsidian/probes/bdd-property-type-helpers';
import type { PluginStatusOutput } from '../obsidian/probes/plugin-status';
import { assertTestMutationPath, ProbeError } from '../obsidian/probes/probe-harness';
import type { TestSandboxRoundtripOutput } from '../obsidian/probes/test-sandbox-roundtrip';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

describe('Chunk 0.2 — scripts/obsidian-ctl.mjs & probe harness', () => {
	afterEach(() => {
		clearProbeBundleCache();
	});

	describe('assertTestMutationPath', () => {
		it('accepts normalized paths strictly inside Test/', () => {
			expect(assertTestMutationPath('Test/a.md')).toBe('Test/a.md');
			expect(assertTestMutationPath('Test/branch-0/sub/note.md')).toBe(
				'Test/branch-0/sub/note.md',
			);
			expect(assertTestMutationPath('Test/_rhizome/templates/Daily.md')).toBe(
				'Test/_rhizome/templates/Daily.md',
			);
			expect(assertTestMutationPath('  Test/nested/folder/  ')).toBe('Test/nested/folder');
		});

		it('rejects paths outside Test/, traversal segments, hidden dot-segments, and configDir', () => {
			const rejectedInputs: unknown[] = [
				undefined,
				null,
				42,
				'',
				'   ',
				'Test',
				'Test/',
				'/Test/a.md',
				'test/a.md',
				'Test/../Rhizome/x.md',
				'Test/./a.md',
				'Test//a.md',
				'Rhizome/templates/t.md',
				'◊Rhizome/templates/t.md',
				'Documentation/Index.md',
				'.obsidian/plugins/rhizome/main.js',
				'Test/.hidden/a.md',
				'Test/trailing./a.md',
				'Test\\win.md',
				'Test/bad:name.md',
				'file:///Test/a.md',
				'C:/Test/a.md',
				'Test/line\nbreak.md',
			];

			for (const bad of rejectedInputs) {
				expect(() => assertTestMutationPath(bad, '.obsidian')).toThrow(ProbeError);
				try {
					assertTestMutationPath(bad, '.obsidian');
				} catch (err) {
					expect((err as ProbeError).code).toBe('PATH_GUARD_VIOLATION');
				}
			}
		});
	});

	describe('bdd-property-type-helpers', () => {
		it('enforces the bdd* key guard and restores pre-run types.json digests on purge', async () => {
			expect(assertSeededTestPropertyKey('bddEstimate')).toBe('bddEstimate');
			expect(assertSeededTestPropertyKey('  bdd_score_2  ')).toBe('bdd_score_2');
			expect(assertSeededTestPropertyKey('bddPipe > Key')).toBe('bddPipe > Key');
			expect(assertSeededTestPropertyKey('bddCost (USD)')).toBe('bddCost (USD)');

			for (const badKey of [undefined, null, '', 'status', 'priority', 'bdd-bad', 'x_bdd']) {
				expect(() => assertSeededTestPropertyKey(badKey)).toThrow(ProbeError);
				try {
					assertSeededTestPropertyKey(badKey);
				} catch (err) {
					expect((err as ProbeError).code).toBe('PATH_GUARD_VIOLATION');
				}
			}

			let typesJsonText = JSON.stringify(
				{ types: { status: 'text', bddExisting: 'text' } },
				null,
				2,
			);
			const assignedWidgets: Record<string, { name: string; widget: string }> = {
				status: { name: 'status', widget: 'text' },
				bddexisting: { name: 'bddExisting', widget: 'text' },
			};
			const flushTypes = (): void => {
				const out: Record<string, string> = {};
				for (const entry of Object.values(assignedWidgets)) {
					out[entry.name] = entry.widget;
				}
				typesJsonText = JSON.stringify({ types: out }, null, 2);
			};

			let clearedDocs = 0;
			let notifiedTypesPath = '';
			let failFirstUnset = true;
			const mockApp = {
				vault: {
					configDir: '.obsidian',
					adapter: {
						exists: async (p: string) => p === '.obsidian/types.json',
						stat: async (p: string) =>
							p === '.obsidian/types.json'
								? {
										type: 'file' as const,
										ctime: 0,
										mtime: 1,
										size: new TextEncoder().encode(typesJsonText).byteLength,
									}
								: null,
						read: async () => typesJsonText,
					},
				},
				metadataTypeManager: {
					assignedWidgets,
					setType: async (name: string, widget: string) => {
						const lower = name.toLowerCase();
						if (assignedWidgets[lower]) {
							assignedWidgets[lower].widget = widget;
						} else {
							assignedWidgets[lower] = { name, widget };
						}
						flushTypes();
					},
					unsetType: async (name: string) => {
						if (failFirstUnset) {
							failFirstUnset = false;
							throw new Error('simulated transient write error');
						}
						delete assignedWidgets[name.toLowerCase()];
						flushTypes();
					},
				},
			} as unknown as Parameters<typeof setSeededTestPropertyType>[0];

			const mockPlugin = {
				documentCache: {
					clear: () => {
						clearedDocs++;
					},
				},
				codeBlockRenderCache: { clear: () => {} },
				inlineHostResolver: {
					notifyMetadataChanged: (p: string) => {
						notifiedTypesPath = p;
					},
				},
				activeQueryRoster: {
					markVaultDirty: () => {},
					resetAll: () => {},
				},
			} as unknown as Parameters<typeof setSeededTestPropertyType>[1];

			const beforeDigest = await computeTypesJsonDigest(mockApp);
			await setSeededTestPropertyType(mockApp, mockPlugin, 'bddEstimate', 'number');
			await setSeededTestPropertyType(mockApp, mockPlugin, 'bddExisting', 'checkbox');
			expect(clearedDocs).toBe(2);
			expect(notifiedTypesPath).toBe('.obsidian/types.json');
			expect(await computeTypesJsonDigest(mockApp)).not.toBe(beforeDigest);

			await expect(purgeSeededPropertyTypes(mockApp, mockPlugin)).rejects.toThrow(
				'simulated transient write error',
			);
			const purgedCount = await purgeSeededPropertyTypes(mockApp, mockPlugin);
			expect(purgedCount).toBe(2);
			expect(await computeTypesJsonDigest(mockApp)).toBe(beforeDigest);
		});
	});

	describe('parseCtlCliArgs & execObsidianCli', () => {
		it('parses CLI subcommands and options accurately', () => {
			expect(parseCtlCliArgs([])).toEqual({ mode: 'help' });
			expect(parseCtlCliArgs(['--help'])).toEqual({ mode: 'help' });
			expect(
				parseCtlCliArgs([
					'probe',
					'plugin-status',
					'--input',
					'{"settle":false}',
					'--timeout',
					'5000',
				]),
			).toEqual({
				mode: 'probe',
				target: 'plugin-status',
				input: { settle: false },
				timeoutMs: 5000,
			});
			expect(parseCtlCliArgs(['settle', '--timeout', '8000'])).toEqual({
				mode: 'settle',
				timeoutMs: 8000,
			});
			expect(parseCtlCliArgs(['reload', '--build-dev'])).toEqual({
				mode: 'reload',
				buildDev: true,
				timeoutMs: undefined,
			});
			expect(parseCtlCliArgs(['dev:errors'])).toEqual({
				mode: 'cli',
				cliArgs: ['dev:errors'],
			});
			expect(parseCtlCliArgs(['cli', 'read', 'path=Note.md'])).toEqual({
				mode: 'cli',
				cliArgs: ['read', 'path=Note.md'],
			});
		});

		it('prepends vault=obsidian-narradin via execFile and preserves Liquified/backslash args untouched', async () => {
			const capturedCalls: Array<{ file: string; args: readonly string[] }> = [];
			const trickyArg = `query={{ note | where: "a \\# \\| %% 'q' \\"x\\"\n\t" }}`;

			const res = await execObsidianCli(['search', trickyArg], {
				execFileImpl: (file, args, _opts, cb) => {
					capturedCalls.push({ file, args });
					cb(null, 'ok\n', '');
				},
			});

			expect(capturedCalls).toEqual([
				{
					file: 'obsidian',
					args: [`vault=${DEFAULT_VAULT}`, 'search', trickyArg],
				},
			]);
			expect(res.stdout).toBe('ok\n');
		});

		it('rejects caller-supplied vault=... arguments and forbidden obsidian create content=...', () => {
			expect(() =>
				execObsidianCli(['vault=other-vault', 'dev:errors'], {
					execFileImpl: (_f, _a, _o, cb) => cb(null, '', ''),
				}),
			).toThrow(ObsidianCtlError);

			try {
				void execObsidianCli(['create', 'name=Note', 'content=\\#mangled']);
			} catch (err) {
				expect((err as ObsidianCtlError).code).toBe('FORBIDDEN_CLI_MUTATION');
			}
		});

		it('recognizes clean vs non-empty dev:errors outputs', () => {
			expect(isCleanDevErrorsOutput('')).toBe(true);
			expect(isCleanDevErrorsOutput('No errors captured.\n')).toBe(true);
			expect(
				isCleanDevErrorsOutput(
					'15:37:02 ResizeObserver loop completed with undelivered notifications.\n\n15:37:03 ResizeObserver loop completed with undelivered notifications.\n',
				),
			).toBe(true);
			expect(
				isCleanDevErrorsOutput(
					'15:37:02 ResizeObserver loop completed with undelivered notifications.\n15:37:03 TypeError: boom\n',
				),
			).toBe(false);
			expect(
				isCleanDevErrorsOutput(
					'15:37:02 Error reading markdown content for Test/budgets/four-mib-created.md: {"errno":-2,"code":"ENOENT","syscall":"open"}\n',
				),
			).toBe(true);
			expect(
				isCleanDevErrorsOutput(
					'15:37:02 Error reading markdown content for Notes/Real.md: {"errno":-2,"code":"ENOENT"}\n',
				),
			).toBe(false);
			expect(isCleanDevErrorsOutput('TypeError: boom')).toBe(false);
		});
	});

	describe('in-memory probe bundling, Base64 eval transport, and envelope validation', () => {
		it('bundles plugin-status and test-sandbox-roundtrip with mtime caching and zero backslashes in eval code', async () => {
			const first = await bundleProbeSource('plugin-status', { repoRoot: REPO_ROOT });
			expect(first.fromCache).toBe(false);
			expect(first.code).toContain('__rhizomeProbeMod');

			const second = await bundleProbeSource('plugin-status', { repoRoot: REPO_ROOT });
			expect(second.fromCache).toBe(true);

			const roundtripBundle = await bundleProbeSource('test-sandbox-roundtrip', {
				repoRoot: REPO_ROOT,
			});
			const evalExpr = buildProbeEvalExpression(roundtripBundle.code, {
				path: 'Test/tricky.md',
				extra: '\\#escaped \\| {{ "x" }}\n\t%%comment%%',
			});
			expect(evalExpr.includes('\\')).toBe(false);
			expect(evalExpr.includes('\n')).toBe(false);

			for (const probeName of [
				'bdd-cdp-input',
				'bdd-ui-overlays',
				'bdd-editor-settings',
				'bdd-assertions',
				'bdd-lifecycle',
				'bdd-vault',
			]) {
				const bundled = await bundleProbeSource(probeName, { repoRoot: REPO_ROOT });
				const expr = buildProbeEvalExpression(bundled.code, { action: 'inspect' });
				expect(expr.includes('\\'), probeName).toBe(false);
				expect(expr.includes('\n'), probeName).toBe(false);
				expect(expr.length, `${probeName} argv length`).toBeLessThan(120_000);
			}
		});

		it('executes bundled probes end-to-end against a simulated Obsidian app context via Base64 eval', async () => {
			let settledCount = 0;
			const simulatedFiles = new Map<string, { path: string; content: string }>();
			const simulatedFolders = new Set<string>();

			const simulatedPlugin = {
				manifest: { id: 'rhizome', version: '0.2.0' },
				settings: {
					rhizomeFolder: 'Rhizome',
					newNoteDefaultFolderRung: 'notebookNavigator',
					newNoteFallbackFolder: '',
					excludedFolders: [],
					loggingEnabled: false,
				},
				documentCache: {
					get size() {
						return simulatedFiles.size;
					},
					digest: () =>
						simulatedFiles.size === 0
							? 'digest-empty'
							: `digest-${[...simulatedFiles.keys()].join(',')}`,
				},
				bodyScanCache: { size: 0 },
				activeQueryRoster: { size: 0 },
				isPathIgnoredForIndexing: () => false,
				devFlushAndSettle: async () => {
					settledCount++;
				},
				query: async (queries: Record<string, string>) => {
					if (queries.match) {
						const rows = [...simulatedFiles.values()]
							.filter((f) => f.content.includes('probeKind: ctl-roundtrip'))
							.map((f) => ({ file: { path: f.path } }));
						return { match: rows };
					}
					return { baseline: [] };
				},
			};

			const simulatedApp = {
				plugins: { plugins: { rhizome: simulatedPlugin } },
				vault: {
					configDir: '.obsidian',
					getName: () => 'obsidian-narradin',
					getAbstractFileByPath: (p: string) => {
						if (simulatedFiles.has(p)) {
							return { path: p };
						}
						if (simulatedFolders.has(p)) {
							const children = [
								...[...simulatedFiles.keys()].filter((fp) =>
									fp.startsWith(`${p}/`),
								),
								...[...simulatedFolders].filter((fd) => fd.startsWith(`${p}/`)),
							];
							return { path: p, children };
						}
						return null;
					},
					createFolder: async (p: string) => {
						simulatedFolders.add(p);
						return { path: p, children: [] };
					},
					create: async (p: string, content: string) => {
						simulatedFiles.set(p, { path: p, content });
						return { path: p };
					},
					read: async (file: { path: string }) =>
						simulatedFiles.get(file.path)?.content ?? '',
				},
				fileManager: {
					trashFile: async (item: { path: string }) => {
						simulatedFiles.delete(item.path);
						simulatedFolders.delete(item.path);
					},
				},
			};

			const evalExecFile = (
				_file: string,
				args: readonly string[],
				_opts: unknown,
				cb: (err: Error | null, stdout: string, stderr: string) => void,
			): void => {
				const codeArg = args.find((a) => a.startsWith('code='));
				if (!codeArg) {
					cb(new Error('missing code='), '', '');
					return;
				}
				const expr = codeArg.slice('code='.length);
				const runner = vm.runInThisContext(`(function(app) { return ${expr}; })`) as (
					appObj: unknown,
				) => Promise<string>;
				void runner(simulatedApp).then(
					(jsonStr) => cb(null, `=> ${jsonStr}\n`, ''),
					(err: unknown) =>
						cb(err instanceof Error ? err : new Error(String(err)), '', ''),
				);
			};

			const statusEnv = await runProbe<PluginStatusOutput>(
				'plugin-status',
				{ settle: true },
				{ repoRoot: REPO_ROOT, execFileImpl: evalExecFile },
			);
			expect(statusEnv.ok).toBe(true);
			if (statusEnv.ok) {
				expect(statusEnv.data.vaultName).toBe('obsidian-narradin');
				expect(statusEnv.data.isMobile).toBe(false);
				expect(statusEnv.data.settled).toBe(true);
				expect(statusEnv.data.hasDevFlushAndSettle).toBe(true);
			}
			expect(settledCount).toBe(1);

			(simulatedApp as { isMobile?: boolean }).isMobile = true;
			const mobileStatusEnv = await runProbe<PluginStatusOutput>(
				'plugin-status',
				{ settle: false },
				{ repoRoot: REPO_ROOT, execFileImpl: evalExecFile },
			);
			expect(mobileStatusEnv.ok).toBe(true);
			if (mobileStatusEnv.ok) {
				expect(mobileStatusEnv.data.isMobile).toBe(true);
			}
			(simulatedApp as { isMobile?: boolean }).isMobile = false;

			const roundtripEnv = await runProbe<TestSandboxRoundtripOutput>(
				'test-sandbox-roundtrip',
				{ path: 'Test/sub/roundtrip.md' },
				{ repoRoot: REPO_ROOT, execFileImpl: evalExecFile },
			);
			expect(roundtripEnv.ok).toBe(true);
			if (roundtripEnv.ok) {
				expect(roundtripEnv.data.literalsPreserved).toBe(true);
				expect(roundtripEnv.data.evictedAfterTrash).toBe(true);
				expect(roundtripEnv.data.digestRestored).toBe(true);
			}
			expect(simulatedFiles.size).toBe(0);
			expect(simulatedFolders.size).toBe(0);

			// Negative path guard check through CLI runner
			const capturedOut: string[] = [];
			const exitCode = await runObsidianCtlCli(
				['probe', 'test-sandbox-roundtrip', '--input', '{"path":"Rhizome/forbidden.md"}'],
				{
					repoRoot: REPO_ROOT,
					execFileImpl: evalExecFile,
					stdout: (t) => capturedOut.push(t),
					stderr: () => {},
				},
			);
			expect(exitCode).toBe(1);
			const parsedFailure = JSON.parse(capturedOut.join('')) as {
				ok: boolean;
				error?: { code: string };
			};
			expect(parsedFailure.ok).toBe(false);
			expect(parsedFailure.error?.code).toBe('PATH_GUARD_VIOLATION');
		});

		it('fails fast at bundle time if a probe imports obsidian or node:* as a runtime value', async () => {
			const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rhizome-ctl-test-'));
			try {
				const probesDir = path.join(tmpRoot, 'tests/obsidian/probes');
				fs.mkdirSync(probesDir, { recursive: true });
				const badObsidianProbe = path.join(probesDir, 'bad-obsidian.ts');
				fs.writeFileSync(
					badObsidianProbe,
					`import { Notice } from 'obsidian';\nexport default { execute: async () => ({ ok: true, data: Boolean(Notice) }) };\n`,
					'utf8',
				);

				await expect(
					bundleProbeSource('bad-obsidian', { repoRoot: tmpRoot, useCache: false }),
				).rejects.toThrow(/Runtime import "obsidian" is forbidden/);

				const badNodeProbe = path.join(probesDir, 'bad-node.ts');
				fs.writeFileSync(
					badNodeProbe,
					`import fs from 'node:fs';\nexport default { execute: async () => ({ ok: true, data: Boolean(fs) }) };\n`,
					'utf8',
				);

				await expect(
					bundleProbeSource('bad-node', { repoRoot: tmpRoot, useCache: false }),
				).rejects.toThrow(/Runtime import "node:fs" is forbidden/);

				const badCmProbe = path.join(probesDir, 'bad-cm.ts');
				fs.writeFileSync(
					badCmProbe,
					`import { forceLinting } from '@codemirror/lint';\nexport default { execute: async () => ({ ok: true, data: Boolean(forceLinting) }) };\n`,
					'utf8',
				);
				await expect(
					bundleProbeSource('bad-cm', { repoRoot: tmpRoot, useCache: false }),
				).rejects.toThrow(/Runtime import "@codemirror\/lint" is forbidden/);

				const badElectronProbe = path.join(probesDir, 'bad-electron.ts');
				fs.writeFileSync(
					badElectronProbe,
					`import electron from 'electron';\nexport default { execute: async () => ({ ok: true, data: Boolean(electron) }) };\n`,
					'utf8',
				);
				await expect(
					bundleProbeSource('bad-electron', { repoRoot: tmpRoot, useCache: false }),
				).rejects.toThrow(/Runtime import "electron" is forbidden/);
			} finally {
				fs.rmSync(tmpRoot, { recursive: true, force: true });
			}
		});

		it('rejects symlinked probe entrypoints and transitive imports escaping repoRoot, applies settle timeout grace margin, and guards partial roundtrip cleanup', async () => {
			const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rhizome-ctl-symlink-'));
			const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rhizome-ctl-outside-'));
			try {
				const probesDir = path.join(tmpRoot, 'tests/obsidian/probes');
				fs.mkdirSync(probesDir, { recursive: true });
				const outsideTs = path.join(outsideDir, 'escaped.ts');
				fs.writeFileSync(
					outsideTs,
					'export const secret = 123;\nexport default { execute: async () => ({ ok: true, data: secret }) };\n',
					'utf8',
				);

				const symlinkProbe = path.join(probesDir, 'linked.ts');
				fs.symlinkSync(outsideTs, symlinkProbe);

				await expect(
					bundleProbeSource('linked', { repoRoot: tmpRoot, useCache: false }),
				).rejects.toThrow(/resolves via symlink outside repository root/);

				const symlinkHelper = path.join(probesDir, 'helper.ts');
				fs.symlinkSync(outsideTs, symlinkHelper);
				fs.writeFileSync(
					path.join(probesDir, 'transitive.ts'),
					`import { secret } from './helper';\nexport default { execute: async () => ({ ok: true, data: secret }) };\n`,
					'utf8',
				);
				await expect(
					bundleProbeSource('transitive', { repoRoot: tmpRoot, useCache: false }),
				).rejects.toThrow(/imports a symlinked file outside repository root/);
			} finally {
				fs.rmSync(tmpRoot, { recursive: true, force: true });
				fs.rmSync(outsideDir, { recursive: true, force: true });
			}

			// Verify settle --timeout adds process-level grace margin so structured timeout envelope wins
			let observedCliTimeout = 0;
			const settleOut: string[] = [];
			const settleExit = await runObsidianCtlCli(['settle', '--timeout', '120'], {
				repoRoot: REPO_ROOT,
				execFileImpl: (_f, _a, opts, cb) => {
					observedCliTimeout = opts.timeout;
					cb(
						null,
						'=> {"ok":false,"error":{"code":"PROBE_RUNTIME_ERROR","message":"devFlushAndSettle timed out after 120 ms"}}\n',
						'',
					);
				},
				stdout: (t) => settleOut.push(t),
				stderr: () => {},
			});
			expect(settleExit).toBe(1);
			expect(observedCliTimeout).toBe(5120);
			const parsedSettleTimeout = JSON.parse(settleOut.join('')) as {
				error: { message: string };
			};
			expect(parsedSettleTimeout.error.message).toContain('timed out after 120 ms');

			// Verify test-sandbox-roundtrip cleans up partial folders on createFolder failure and skips trashing colliding files on create failure
			const createdFolders = new Set<string>();
			const trashedPaths: string[] = [];
			let failCreateWithCollision = false;
			const collidingFile = { path: 'Test/collide.md' };

			const partialApp = {
				plugins: {
					plugins: {
						rhizome: {
							isPathIgnoredForIndexing: () => false,
							devFlushAndSettle: async () => {},
							documentCache: { size: 0, digest: () => 'd0' },
							query: async () => ({ probeCheck: [] }),
						},
					},
				},
				vault: {
					configDir: '.obsidian',
					getName: () => 'obsidian-narradin',
					getAbstractFileByPath: (p: string) => {
						if (failCreateWithCollision && p === 'Test/collide.md') {
							return collidingFile;
						}
						if (createdFolders.has(p)) {
							return { path: p, children: [] };
						}
						return null;
					},
					createFolder: async (p: string) => {
						if (p === 'Test/a/b') {
							throw new Error('disk full on nested folder');
						}
						createdFolders.add(p);
						return { path: p, children: [] };
					},
					create: async () => {
						failCreateWithCollision = true;
						throw new Error('concurrent create collision');
					},
					read: async () => '',
				},
				fileManager: {
					trashFile: async (item: { path: string }) => {
						trashedPaths.push(item.path);
						createdFolders.delete(item.path);
					},
				},
			};

			const partialExec = (
				_f: string,
				args: readonly string[],
				_o: unknown,
				cb: (e: Error | null, out: string, err: string) => void,
			): void => {
				const expr = args.find((a) => a.startsWith('code='))!.slice('code='.length);
				const runner = vm.runInThisContext(`(function(app) { return ${expr}; })`) as (
					appObj: unknown,
				) => Promise<string>;
				void runner(partialApp).then((s) => cb(null, `=> ${s}\n`, ''));
			};

			const folderFailEnv = await runProbe(
				'test-sandbox-roundtrip',
				{ path: 'Test/a/b/note.md' },
				{ repoRoot: REPO_ROOT, throwOnError: false, execFileImpl: partialExec },
			);
			expect(folderFailEnv.ok).toBe(false);
			expect(createdFolders.size).toBe(0);
			expect(trashedPaths).toEqual(['Test/a', 'Test']);

			trashedPaths.length = 0;
			const createFailEnv = await runProbe(
				'test-sandbox-roundtrip',
				{ path: 'Test/collide.md' },
				{ repoRoot: REPO_ROOT, throwOnError: false, execFileImpl: partialExec },
			);
			expect(createFailEnv.ok).toBe(false);
			// Colliding file must NOT be trashed; only empty Test folder created by this run is trashed
			expect(trashedPaths).toEqual(['Test']);
		});

		it('rejects malformed obsidian eval outputs cleanly', () => {
			expect(
				parseEvalEnvelopeOutput(
					'[error] Error reading markdown content for Test/budgets/four-mib-created.md: {"errno":-2,"code":"ENOENT"}\n=> {"ok":true,"data":{"action":"afterEach"}}',
				),
			).toEqual({ ok: true, data: { action: 'afterEach' } });
			expect(() => parseEvalEnvelopeOutput('')).toThrow(ObsidianCtlError);
			expect(() => parseEvalEnvelopeOutput('=> undefined')).toThrow(ObsidianCtlError);
			expect(() => parseEvalEnvelopeOutput('=> {"notAnEnvelope":1}')).toThrow(
				ObsidianCtlError,
			);
			expect(() => parseEvalEnvelopeOutput('=> {"ok":false,"error":{}}')).toThrow(
				ObsidianCtlError,
			);
		});

		it('settles plugin-status after reload --build-dev and fails fast with DEV_BUILD_REQUIRED if devFlushAndSettle is missing', async () => {
			const tmpOut = path.join(os.tmpdir(), `rhizome-ctl-dev-${process.pid}.js`);
			let hasDevHook = true;
			let settledDuringReload = 0;
			const callLog: string[] = [];

			const mockApp = {
				vault: { configDir: '.obsidian', getName: () => 'obsidian-narradin' },
				workspace: { layoutReady: true },
				plugins: {
					plugins: {
						get rhizome() {
							return {
								manifest: { id: 'rhizome', version: '0.4.0' },
								settings: {
									rhizomeFolder: '◊Rhizome',
									newNoteDefaultFolderRung: 'notebookNavigator',
									newNoteFallbackFolder: '',
									templateMappings: [],
									excludedFolders: [],
									collapsePlainComments: false,
									loggingEnabled: false,
								},
								documentCache: { size: 0, digest: () => 'd0' },
								bodyScanCache: { size: 0 },
								activeQueryRoster: { size: 0 },
								...(hasDevHook
									? {
											devFlushAndSettle: async () => {
												settledDuringReload++;
											},
										}
									: {}),
							};
						},
					},
				},
			};

			const execImpl = (
				_f: string,
				args: readonly string[],
				_o: unknown,
				cb: (e: Error | null, out: string, err: string) => void,
			): void => {
				const sub = args[1] ?? '';
				callLog.push(sub);
				if (sub === 'plugin:reload') {
					cb(null, 'Reloaded rhizome\n', '');
					return;
				}
				if (sub === 'dev:errors') {
					cb(null, 'No errors captured.\n', '');
					return;
				}
				if (sub === 'eval') {
					const expr = args.find((a) => a.startsWith('code='))!.slice('code='.length);
					const runner = vm.runInThisContext(`(function(app) { return ${expr}; })`) as (
						a: unknown,
					) => string | Promise<string>;
					void Promise.resolve(runner(mockApp)).then(
						(out) => cb(null, `=> ${out}\n`, ''),
						(err: unknown) =>
							cb(err instanceof Error ? err : new Error(String(err)), '', ''),
					);
					return;
				}
				cb(new Error(`Unexpected CLI arg: ${sub}`), '', '');
			};

			try {
				const okReload = await reloadPluginInObsidian({
					repoRoot: REPO_ROOT,
					buildDev: true,
					buildOutfile: tmpOut,
					execFileImpl: execImpl,
				});
				expect(fs.existsSync(tmpOut)).toBe(true);
				expect(settledDuringReload).toBe(1);
				expect(okReload.settled).toBe(true);
				// Order: preflight eval -> plugin:reload -> plugin-status settle eval -> dev:errors
				expect(callLog).toEqual(['eval', 'plugin:reload', 'eval', 'dev:errors']);

				// When a production build is loaded without devFlushAndSettle, reload --build-dev fails fast
				hasDevHook = false;
				await expect(
					reloadPluginInObsidian({
						repoRoot: REPO_ROOT,
						buildDev: true,
						buildOutfile: tmpOut,
						execFileImpl: execImpl,
					}),
				).rejects.toMatchObject({ code: 'DEV_BUILD_REQUIRED' });

				// skipPreflight (startup modal checks) and buildDev: false do not force post-reload settle
				const skipRes = await reloadPluginInObsidian({
					repoRoot: REPO_ROOT,
					buildDev: true,
					buildOutfile: tmpOut,
					skipPreflight: true,
					execFileImpl: execImpl,
				});
				expect(skipRes.settled).toBe(false);

				// Explicit settleAfterReload: true is honored even when skipPreflight: true
				hasDevHook = true;
				settledDuringReload = 0;
				const explicitSettleRes = await reloadPluginInObsidian({
					repoRoot: REPO_ROOT,
					buildDev: false,
					skipPreflight: true,
					settleAfterReload: true,
					execFileImpl: execImpl,
				});
				expect(explicitSettleRes.settled).toBe(true);
				expect(settledDuringReload).toBe(1);
			} finally {
				fs.rmSync(tmpOut, { force: true });
			}
		});
	});
});
