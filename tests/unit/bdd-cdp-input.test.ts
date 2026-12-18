import path from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import { clearProbeBundleCache, runProbe } from '../../scripts/obsidian-ctl.mjs';
import type { BddCdpInput, BddCdpInputOutput } from '../obsidian/probes/bdd-cdp-input';
import {
	buildPressKeySteps,
	buildTypeTextSteps,
	CDP_MODIFIERS,
	isMacPlatform,
} from '../obsidian/probes/cdp-key-map';
import type { ProbeCdpBridge } from '../obsidian/probes/probe-harness';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

describe('Chunk 0.4 — cdp-key-map & bdd-cdp-input unit tests', () => {
	afterEach(() => {
		clearProbeBundleCache();
	});

	describe('cdp-key-map', () => {
		it('translates printable ASCII, shifted symbols, and whitespace in buildTypeTextSteps', () => {
			const triggerSteps = buildTypeTextSteps('`lo');
			expect(triggerSteps).toEqual([
				{
					type: 'keyDown',
					modifiers: 0,
					key: '`',
					code: 'Backquote',
					windowsVirtualKeyCode: 192,
					nativeVirtualKeyCode: 192,
					text: '`',
					unmodifiedText: '`',
				},
				{
					type: 'keyUp',
					modifiers: 0,
					key: '`',
					code: 'Backquote',
					windowsVirtualKeyCode: 192,
					nativeVirtualKeyCode: 192,
				},
				{
					type: 'keyDown',
					modifiers: 0,
					key: 'l',
					code: 'KeyL',
					windowsVirtualKeyCode: 76,
					nativeVirtualKeyCode: 76,
					text: 'l',
					unmodifiedText: 'l',
				},
				{
					type: 'keyUp',
					modifiers: 0,
					key: 'l',
					code: 'KeyL',
					windowsVirtualKeyCode: 76,
					nativeVirtualKeyCode: 76,
				},
				{
					type: 'keyDown',
					modifiers: 0,
					key: 'o',
					code: 'KeyO',
					windowsVirtualKeyCode: 79,
					nativeVirtualKeyCode: 79,
					text: 'o',
					unmodifiedText: 'o',
				},
				{
					type: 'keyUp',
					modifiers: 0,
					key: 'o',
					code: 'KeyO',
					windowsVirtualKeyCode: 79,
					nativeVirtualKeyCode: 79,
				},
			]);

			const shiftedSteps = buildTypeTextSteps('%A\t\n');
			expect(shiftedSteps[0]).toMatchObject({
				type: 'keyDown',
				modifiers: CDP_MODIFIERS.Shift,
				key: '%',
				code: 'Digit5',
				text: '%',
				unmodifiedText: '5',
			});
			expect(shiftedSteps[2]).toMatchObject({
				type: 'keyDown',
				modifiers: CDP_MODIFIERS.Shift,
				key: 'A',
				code: 'KeyA',
				text: 'A',
				unmodifiedText: 'a',
			});
			expect(shiftedSteps[4]).toMatchObject({
				type: 'rawKeyDown',
				modifiers: 0,
				key: 'Tab',
				code: 'Tab',
				windowsVirtualKeyCode: 9,
			});
			expect(shiftedSteps[6]).toMatchObject({
				type: 'keyDown',
				modifiers: 0,
				key: 'Enter',
				code: 'Enter',
				text: '\r',
			});
		});

		it('resolves Mod chords per platform and suppresses text insertion on Ctrl/Meta/Alt shortcuts', () => {
			expect(isMacPlatform('MacIntel')).toBe(true);
			expect(isMacPlatform('Win32')).toBe(false);

			const macUndo = buildPressKeySteps('Mod+z', { isMac: true });
			expect(macUndo).toEqual([
				{
					type: 'rawKeyDown',
					modifiers: CDP_MODIFIERS.Meta,
					key: 'Meta',
					code: 'MetaLeft',
					windowsVirtualKeyCode: 91,
					nativeVirtualKeyCode: 91,
				},
				{
					type: 'rawKeyDown',
					modifiers: CDP_MODIFIERS.Meta,
					key: 'z',
					code: 'KeyZ',
					windowsVirtualKeyCode: 90,
					nativeVirtualKeyCode: 90,
				},
				{
					type: 'keyUp',
					modifiers: CDP_MODIFIERS.Meta,
					key: 'z',
					code: 'KeyZ',
					windowsVirtualKeyCode: 90,
					nativeVirtualKeyCode: 90,
				},
				{
					type: 'keyUp',
					modifiers: 0,
					key: 'Meta',
					code: 'MetaLeft',
					windowsVirtualKeyCode: 91,
					nativeVirtualKeyCode: 91,
				},
			]);

			const winUndo = buildPressKeySteps('Mod+Z', { isMac: false });
			expect(winUndo[0]).toMatchObject({
				type: 'rawKeyDown',
				modifiers: CDP_MODIFIERS.Control,
				key: 'Control',
			});
			expect(winUndo[1]).toMatchObject({
				type: 'rawKeyDown',
				modifiers: CDP_MODIFIERS.Control,
				key: 'z',
				code: 'KeyZ',
			});
			expect(winUndo[1]?.text).toBeUndefined();

			const redo = buildPressKeySteps('Mod+Shift+z', { isMac: true });
			expect(redo[2]).toMatchObject({
				type: 'rawKeyDown',
				modifiers: CDP_MODIFIERS.Meta | CDP_MODIFIERS.Shift,
				code: 'KeyZ',
			});

			const esc = buildPressKeySteps('Escape');
			expect(esc).toHaveLength(2);
			expect(esc[0]).toMatchObject({
				type: 'rawKeyDown',
				key: 'Escape',
				windowsVirtualKeyCode: 27,
			});

			expect(() => buildPressKeySteps('')).toThrow(/non-empty/);
			expect(() => buildPressKeySteps('Hyper+x')).toThrow(/Unrecognized modifier/);
			expect(() => buildPressKeySteps('UnknownKeyName')).toThrow(/Unsupported key/);
		});
	});

	describe('bdd-cdp-input probe envelope & bridge contract', () => {
		function makeExecFile(appObj: unknown) {
			return (
				_file: string,
				args: readonly string[],
				_opts: unknown,
				cb: (err: Error | null, stdout: string, stderr: string) => void,
			): void => {
				const expr = args.find((a) => a.startsWith('code='))!.slice('code='.length);
				const runner = vm.runInThisContext(`(function(app) { return ${expr}; })`) as (
					a: unknown,
				) => Promise<string>;
				void runner(appObj).then(
					(s) => cb(null, `=> ${s}\n`, ''),
					(e: unknown) => cb(e instanceof Error ? e : new Error(String(e)), '', ''),
				);
			};
		}

		it('returns CDP_UNAVAILABLE when ctx.cdp is absent in headless VM', async () => {
			const minimalApp = {
				plugins: {
					plugins: {
						rhizome: { devFlushAndSettle: async () => {} },
					},
				},
				vault: { configDir: '.obsidian', getName: () => 'obsidian-narradin' },
				workspace: { iterateAllLeaves: () => {} },
			};

			const env = await runProbe<BddCdpInputOutput>(
				'bdd-cdp-input',
				{ action: 'pressKey', key: 'Escape' } satisfies BddCdpInput,
				{
					repoRoot: REPO_ROOT,
					throwOnError: false,
					execFileImpl: makeExecFile(minimalApp),
				},
			);
			expect(env.ok).toBe(false);
			if (!env.ok) {
				expect(env.error.code).toBe('CDP_UNAVAILABLE');
			}
		});

		it('dispatches focus-free key, mouse, and scroll CDP commands via injected __rhizomeTestCdp', async () => {
			const cdpCalls: Array<{ method: string; params: unknown }> = [];
			let settleCalls = 0;

			const mockCdp: ProbeCdpBridge = {
				async sendCommand<TResult = unknown>(
					method: string,
					params?: Readonly<Record<string, unknown>>,
				): Promise<TResult> {
					cdpCalls.push({ method, params });
					return {} as TResult;
				},
				isWindowFocused: () => false,
				cleanup: async () => {},
			};

			const appWithCdp = {
				__rhizomeTestCdp: mockCdp,
				plugins: {
					plugins: {
						rhizome: {
							devFlushAndSettle: async () => {
								settleCalls++;
							},
						},
					},
				},
				vault: { configDir: '.obsidian', getName: () => 'obsidian-narradin' },
				workspace: { iterateAllLeaves: () => {} },
			};

			const clickRes = await runProbe<BddCdpInputOutput>(
				'bdd-cdp-input',
				{ action: 'click', x: 120, y: 240 } satisfies BddCdpInput,
				{ repoRoot: REPO_ROOT, execFileImpl: makeExecFile(appWithCdp) },
			);
			expect(clickRes.ok).toBe(true);
			if (clickRes.ok) {
				expect(clickRes.data.windowFocusedBefore).toBe(false);
				expect(clickRes.data.windowFocusedAfter).toBe(false);
				expect(clickRes.data.coords).toEqual({ x: 120, y: 240 });
				expect(clickRes.data.dispatchedEvents).toBe(3);
			}
			expect(cdpCalls.map((c) => c.method)).toEqual([
				'Input.dispatchMouseEvent',
				'Input.dispatchMouseEvent',
				'Input.dispatchMouseEvent',
			]);
			expect(settleCalls).toBe(1);

			cdpCalls.length = 0;
			const scrollRes = await runProbe<BddCdpInputOutput>(
				'bdd-cdp-input',
				{ action: 'scroll', x: 50, y: 60, deltaY: 180 } satisfies BddCdpInput,
				{ repoRoot: REPO_ROOT, execFileImpl: makeExecFile(appWithCdp) },
			);
			expect(scrollRes.ok).toBe(true);
			expect(cdpCalls).toEqual([
				{
					method: 'Input.synthesizeScrollGesture',
					params: { x: 50, y: 60, xDistance: 0, yDistance: -180 },
				},
			]);

			cdpCalls.length = 0;
			const imeStartRes = await runProbe<BddCdpInputOutput>(
				'bdd-cdp-input',
				{ action: 'imeSetComposition', text: 'にほん' } satisfies BddCdpInput,
				{ repoRoot: REPO_ROOT, execFileImpl: makeExecFile(appWithCdp) },
			);
			expect(imeStartRes.ok).toBe(true);
			expect(cdpCalls).toEqual([
				{
					method: 'Input.imeSetComposition',
					params: { text: 'にほん', selectionStart: 3, selectionEnd: 3 },
				},
			]);

			cdpCalls.length = 0;
			const imeCommitRes = await runProbe<BddCdpInputOutput>(
				'bdd-cdp-input',
				{ action: 'imeCommitText', text: '日本' } satisfies BddCdpInput,
				{ repoRoot: REPO_ROOT, execFileImpl: makeExecFile(appWithCdp) },
			);
			expect(imeCommitRes.ok).toBe(true);
			expect(cdpCalls).toEqual([
				{
					method: 'Input.insertText',
					params: { text: '日本' },
				},
			]);
		});
	});
});
