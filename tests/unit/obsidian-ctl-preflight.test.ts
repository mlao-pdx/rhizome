import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
	buildPreflightEvalExpression,
	ensureVaultReady,
	execObsidianCli,
	ObsidianCtlError,
	parseCtlCliArgs,
	runObsidianCtlCli,
} from '../../scripts/obsidian-ctl.mjs';

describe('obsidian-ctl preflight readiness, raw dev:cdp guard, and startup modal policy', () => {
	it('parses preflight CLI subcommand options and rejects unguarded raw dev:cdp calls', () => {
		expect(parseCtlCliArgs(['preflight'])).toEqual({
			mode: 'preflight',
			timeoutMs: undefined,
			retries: undefined,
		});
		expect(parseCtlCliArgs(['preflight', '--timeout', '2500', '--retries', '1'])).toEqual({
			mode: 'preflight',
			timeoutMs: 2500,
			retries: 1,
		});

		let cdpErr: unknown = null;
		try {
			void execObsidianCli(['dev:cdp', 'method=Browser.getVersion'], {
				execFileImpl: (_f, _a, _o, cb) => cb(null, '{}', ''),
			});
		} catch (err) {
			cdpErr = err;
		}
		expect(cdpErr).toBeInstanceOf(ObsidianCtlError);
		expect((cdpErr as ObsidianCtlError).code).toBe('FORBIDDEN_RAW_CDP');
	});

	it('encodes preflight eval without backslashes or newlines and retries until layoutReady is true', async () => {
		const expr = buildPreflightEvalExpression();
		expect(expr.includes('\\')).toBe(false);
		expect(expr.includes('\n')).toBe(false);

		let calls = 0;
		const readyRes = await ensureVaultReady({
			pingTimeoutMs: 500,
			retries: 2,
			retryDelayMs: 5,
			execFileImpl: (_f, args, opts, cb) => {
				calls++;
				expect(opts.timeout).toBe(500);
				const evalCode = args.find((a) => a.startsWith('code='))!.slice('code='.length);
				const appObj = {
					vault: { getName: () => 'obsidian-narradin' },
					workspace: { layoutReady: calls >= 2 },
				};
				const runner = vm.runInThisContext(`(function(app) { return ${evalCode}; })`) as (
					a: unknown,
				) => string;
				cb(null, `=> ${runner(appObj)}\n`, '');
			},
		});

		expect(calls).toBe(2);
		expect(readyRes).toEqual({
			ready: true,
			vaultName: 'obsidian-narradin',
			closedSettings: false,
			dismissedModals: [],
			blockingModals: [],
			attempts: 2,
		});
	});

	it('fails fast with VAULT_NOT_READY when Obsidian IPC hangs across bounded retries', async () => {
		let attempts = 0;
		await expect(
			ensureVaultReady({
				pingTimeoutMs: 200,
				retries: 1,
				retryDelayMs: 5,
				execFileImpl: (_f, _a, _o, cb) => {
					attempts++;
					cb(new Error('Command timed out'), '', '');
				},
			}),
		).rejects.toMatchObject({
			name: 'ObsidianCtlError',
			code: 'VAULT_NOT_READY',
		});
		expect(attempts).toBe(2);
	});

	it('auto-dismisses benign version/About/Settings modals while failing immediately on unknown or destructive modals', async () => {
		let closeBtnClicked = 0;
		let destructiveBtnClicked = 0;
		let settingsClosed = false;

		const fakeBenignModal = {
			isConnected: true,
			classList: { contains: () => false },
			querySelector: (sel: string) => {
				if (sel === '.modal-title') return { textContent: "What's new in v1.15.1" };
				if (sel === 'button.mod-warning') return null;
				if (sel === '.modal-close-button') {
					return {
						click: () => {
							closeBtnClicked++;
							fakeBenignModal.isConnected = false;
						},
					};
				}
				return null;
			},
			remove: () => {
				fakeBenignModal.isConnected = false;
			},
		};

		const fakeDestructiveModal = {
			isConnected: true,
			classList: { contains: () => false },
			querySelector: (sel: string) => {
				if (sel === '.modal-title') return { textContent: 'Delete file?' };
				if (sel === 'button.mod-warning') {
					return {
						click: () => {
							destructiveBtnClicked++;
						},
					};
				}
				return null;
			},
			remove: () => {},
		};

		let activeContainers = [fakeBenignModal];
		const fakeDoc = {
			querySelectorAll: (sel: string) => (sel === '.modal-container' ? activeContainers : []),
		};

		const runInContextWithDoc = (
			_f: string,
			args: readonly string[],
			_o: unknown,
			cb: (e: Error | null, out: string, err: string) => void,
		): void => {
			const evalCode = args.find((a) => a.startsWith('code='))!.slice('code='.length);
			const sandbox = vm.createContext({
				TextDecoder,
				Uint8Array,
				atob,
				document: fakeDoc,
				app: {
					vault: { getName: () => 'obsidian-narradin' },
					workspace: { layoutReady: true },
					setting: {
						isOpen: !settingsClosed,
						activeTab: { id: 'about' },
						close: () => {
							settingsClosed = true;
						},
					},
				},
			});
			const out = vm.runInContext(evalCode, sandbox) as string;
			cb(null, `=> ${out}\n`, '');
		};

		const outChunks: string[] = [];
		const okExit = await runObsidianCtlCli(['preflight'], {
			execFileImpl: runInContextWithDoc,
			stdout: (t) => outChunks.push(t),
			stderr: () => {},
		});
		expect(okExit).toBe(0);
		expect(settingsClosed).toBe(true);
		expect(closeBtnClicked).toBe(1);
		const parsedOk = JSON.parse(outChunks.join('')) as {
			ok: boolean;
			data: { closedSettings: boolean; dismissedModals: string[] };
		};
		expect(parsedOk.data.closedSettings).toBe(true);
		expect(parsedOk.data.dismissedModals).toEqual([
			'Settings (about)',
			"What's new in v1.15.1",
		]);

		// Unknown / destructive user dialog must fail immediately on attempt 1 without clicking
		activeContainers = [fakeDestructiveModal];
		let failCalls = 0;
		await expect(
			ensureVaultReady({
				retries: 2,
				retryDelayMs: 5,
				execFileImpl: (f, a, o, cb) => {
					failCalls++;
					runInContextWithDoc(f, a, o, cb);
				},
			}),
		).rejects.toMatchObject({
			code: 'BLOCKING_MODAL_OPEN',
		});
		expect(failCalls).toBe(1);
		expect(destructiveBtnClicked).toBe(0);
	});
});
