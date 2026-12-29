#!/usr/bin/env node
// Central host-to-Obsidian CLI chokepoint and typed in-memory esbuild probe runner.
// Invokes `obsidian` strictly via `child_process.execFile` (never a shell string)
// with `vault=obsidian-narradin` pinned centrally.

import { execFile as nodeExecFile } from 'node:child_process';
import fs from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import {
	createPluginEsbuildOptions,
	DEFAULT_DEV_VAULT as DEFAULT_VAULT,
} from '../esbuild.config.mjs';

export { DEFAULT_VAULT };
export const DEFAULT_CLI_TIMEOUT_MS = 30_000;
export const DEFAULT_PREFLIGHT_TIMEOUT_MS = 3_000;
export const DEFAULT_PREFLIGHT_RETRIES = 2;
export const DEFAULT_PREFLIGHT_RETRY_DELAY_MS = 400;
export const DEFAULT_CLI_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const SETTLE_CLI_GRACE_MS = 5_000;

const PASSTHROUGH_COMMANDS = new Set([
	'plugin:reload',
	'dev:errors',
	'dev:screenshot',
	'dev:dom',
	'dev:css',
	'dev:mobile',
	'debug:on',
	'debug:off',
	'dev:console',
	'command',
	'help',
	'version',
]);

const FORBIDDEN_PROBE_RUNTIME_MODULES = new Set([
	'obsidian',
	'electron',
	'@electron/remote',
	'@codemirror/autocomplete',
	'@codemirror/collab',
	'@codemirror/commands',
	'@codemirror/language',
	'@codemirror/lint',
	'@codemirror/search',
	'@codemirror/state',
	'@codemirror/view',
	'@lezer/common',
	'@lezer/highlight',
	'@lezer/lr',
	...builtinModules,
	...builtinModules.map((name) => `node:${name}`),
]);

/** Structured error thrown by `obsidian-ctl` CLI and programmatic helpers. */
export class ObsidianCtlError extends Error {
	/**
	 * @param {string} code
	 * @param {string} message
	 * @param {{ stdout?: string; stderr?: string; exitCode?: number | null; envelope?: unknown; cause?: unknown }} [details]
	 */
	constructor(code, message, details = {}) {
		super(message, details.cause !== undefined ? { cause: details.cause } : undefined);
		this.name = 'ObsidianCtlError';
		this.code = code;
		this.stdout = details.stdout ?? '';
		this.stderr = details.stderr ?? '';
		this.exitCode = details.exitCode ?? null;
		this.envelope = details.envelope ?? null;
	}
}

/** @type {Map<string, { code: string; inputMtimes: ReadonlyMap<string, number> }>} */
const probeBundleCache = new Map();

/** Clears the in-process memoized esbuild probe bundle cache. */
export function clearProbeBundleCache() {
	probeBundleCache.clear();
}

function defaultRepoRoot() {
	return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
}

/**
 * Checks whether `obsidian dev:errors` output represents a clean error log.
 *
 * @param {string} rawStdout
 * @returns {boolean}
 */
export function isCleanDevErrorsOutput(rawStdout) {
	const trimmed = String(rawStdout ?? '').trim();
	if (trimmed.length === 0 || /^no errors(?:\s+captured)?\.?$/i.test(trimmed)) {
		return true;
	}
	const lines = trimmed
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter((l) => l.length > 0);
	return (
		lines.length > 0 &&
		lines.every(
			(l) =>
				/^(?:\d{1,2}:\d{2}:\d{2}\s+)?ResizeObserver loop (?:completed with undelivered notifications\.?|limit exceeded\.?)$/i.test(
					l,
				) ||
				/^(?:\d{1,2}:\d{2}:\d{2}\s+|\[error\]\s+)?Error reading markdown content for Test\/[^\r\n]+:\s*\{[^\r\n]*"code"\s*:\s*"ENOENT"[^\r\n]*\}$/i.test(
					l,
				),
		)
	);
}

/**
 * Spawns `obsidian` directly via `execFile('obsidian', ['vault=<vault>', ...args])` without a shell.
 *
 * @param {readonly string[]} args
 * @param {{
 *   vault?: string;
 *   timeoutMs?: number;
 *   maxBufferBytes?: number;
 *   execFileImpl?: typeof nodeExecFile;
 * }} [options]
 * @returns {Promise<{ stdout: string; stderr: string; args: string[] }>}
 */
export function execObsidianCli(args, options = {}) {
	if (!Array.isArray(args)) {
		throw new ObsidianCtlError('INVALID_ARGS', 'CLI arguments array is required.');
	}
	for (const arg of args) {
		if (typeof arg !== 'string') {
			throw new ObsidianCtlError(
				'INVALID_ARGS',
				`All Obsidian CLI arguments must be strings (received ${typeof arg}).`,
			);
		}
		if (/^vault=/i.test(arg.trim())) {
			throw new ObsidianCtlError(
				'DUPLICATE_VAULT_ARG',
				`Do not pass "${arg}" manually — obsidian-ctl pins vault=${options.vault ?? DEFAULT_VAULT} centrally.`,
			);
		}
	}

	if (args[0] === 'create' && args.some((arg) => /^content=/i.test(arg.trim()))) {
		throw new ObsidianCtlError(
			'FORBIDDEN_CLI_MUTATION',
			'Using "obsidian create content=..." is forbidden because CLI escape parsing mangles backslashes (\\#, \\::, \\|). Seed notes through a typed probe (Vault.create / Vault.process) instead.',
		);
	}

	if (args[0] === 'dev:cdp') {
		throw new ObsidianCtlError(
			'FORBIDDEN_RAW_CDP',
			'Direct "obsidian dev:cdp" CLI calls can wedge Obsidian\'s IPC socket when the debugger is unattached. Dispatch CDP actions through typed probes (ctx.cdp / bdd-cdp-input) instead.',
		);
	}

	const vault = options.vault ?? DEFAULT_VAULT;
	const timeout = options.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS;
	const maxBuffer = options.maxBufferBytes ?? DEFAULT_CLI_MAX_BUFFER_BYTES;
	const execFileFn = options.execFileImpl ?? nodeExecFile;
	const fullArgs = [`vault=${vault}`, ...args];

	return new Promise((resolve, reject) => {
		let streamedOut = '';
		let settledAfterEvalFlush = false;
		/** @type {ReturnType<typeof setTimeout> | null} */
		let postEvalExitTimer = null;

		const child = execFileFn(
			'obsidian',
			fullArgs,
			{ encoding: 'utf8', timeout, maxBuffer, killSignal: 'SIGKILL' },
			(error, stdout, stderr) => {
				if (postEvalExitTimer !== null) {
					clearTimeout(postEvalExitTimer);
					postEvalExitTimer = null;
				}
				const outStr = typeof stdout === 'string' ? stdout : String(stdout ?? '');
				const errStr = typeof stderr === 'string' ? stderr : String(stderr ?? '');
				if (error && !settledAfterEvalFlush) {
					const rawCode = /** @type {{ code?: unknown }} */ (error).code;
					const exitCode = typeof rawCode === 'number' ? rawCode : null;
					reject(
						new ObsidianCtlError(
							'CLI_EXEC_FAILED',
							`Obsidian CLI failed (${fullArgs.slice(0, 2).join(' ')}): ${error.message}${errStr.trim() ? ` — ${errStr.trim()}` : ''}`,
							{
								stdout: outStr,
								stderr: errStr,
								exitCode,
								cause: error,
							},
						),
					);
					return;
				}
				resolve({ stdout: outStr || streamedOut, stderr: errStr, args: fullArgs });
			},
		);

		const isFlushableSubcommand =
			args[0] === 'eval' ||
			args[0] === 'command' ||
			args[0] === 'dev:errors' ||
			args[0] === 'dev:mobile';
		if (
			isFlushableSubcommand &&
			child &&
			child.stdout &&
			typeof child.stdout.on === 'function'
		) {
			child.stdout.on('data', (chunk) => {
				streamedOut += String(chunk);
				const hasCompletePayload =
					streamedOut.endsWith('\n') &&
					(args[0] === 'eval'
						? /(?:^|\n)=>\s*\S/.test(streamedOut)
						: args[0] === 'command'
							? /(?:^|\n)Executed:\s*\S/.test(streamedOut)
							: streamedOut.trim().length > 0);
				if (postEvalExitTimer === null && hasCompletePayload) {
					postEvalExitTimer = setTimeout(() => {
						settledAfterEvalFlush = true;
						try {
							child.kill('SIGKILL');
						} catch {
							// Ignore if already exited.
						}
					}, 250);
					postEvalExitTimer.unref?.();
				}
			});
		}
	});
}

/**
 * Resolves a bare probe name (e.g. `'plugin-status'`) or repository-local `.ts` path to an
 * absolute probe file path inside `repoRoot`.
 *
 * @param {string} probeNameOrPath
 * @param {string} [repoRoot]
 * @returns {string}
 */
export function resolveProbeEntryPath(probeNameOrPath, repoRoot = defaultRepoRoot()) {
	if (typeof probeNameOrPath !== 'string' || probeNameOrPath.trim().length === 0) {
		throw new ObsidianCtlError('INVALID_PROBE_PATH', 'Probe name or path must be non-empty.');
	}
	const trimmed = probeNameOrPath.trim();
	const absRoot = path.resolve(repoRoot);

	let candidate;
	if (!trimmed.includes('/') && !trimmed.includes('\\')) {
		const fileName = trimmed.endsWith('.ts') ? trimmed : `${trimmed}.ts`;
		candidate = path.resolve(absRoot, 'tests/obsidian/probes', fileName);
	} else {
		candidate = path.isAbsolute(trimmed)
			? path.resolve(trimmed)
			: path.resolve(absRoot, trimmed);
	}

	const relToRoot = path.relative(absRoot, candidate);
	if (relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) {
		throw new ObsidianCtlError(
			'INVALID_PROBE_PATH',
			`Probe path "${probeNameOrPath}" must reside inside repository root "${absRoot}".`,
		);
	}
	if (!candidate.endsWith('.ts')) {
		throw new ObsidianCtlError(
			'INVALID_PROBE_PATH',
			`Probe entry "${probeNameOrPath}" must be a TypeScript (.ts) module.`,
		);
	}
	if (!fs.existsSync(candidate)) {
		throw new ObsidianCtlError(
			'INVALID_PROBE_PATH',
			`Probe file not found: ${path.relative(absRoot, candidate)}`,
		);
	}

	const realRoot = fs.realpathSync(absRoot);
	const realCandidate = fs.realpathSync(candidate);
	const realRelToRoot = path.relative(realRoot, realCandidate);
	if (realRelToRoot.startsWith('..') || path.isAbsolute(realRelToRoot)) {
		throw new ObsidianCtlError(
			'INVALID_PROBE_PATH',
			`Probe path "${probeNameOrPath}" resolves via symlink outside repository root "${realRoot}".`,
		);
	}
	if (!realCandidate.endsWith('.ts')) {
		throw new ObsidianCtlError(
			'INVALID_PROBE_PATH',
			`Probe canonical target "${probeNameOrPath}" must be a TypeScript (.ts) module.`,
		);
	}
	return realCandidate;
}

function isCacheEntryFresh(cached) {
	for (const [filePath, expectedMtime] of cached.inputMtimes.entries()) {
		try {
			const stat = fs.statSync(filePath);
			if (stat.mtimeMs !== expectedMtime) {
				return false;
			}
		} catch {
			return false;
		}
	}
	return true;
}

function createForbidRuntimeHostImportsPlugin() {
	return {
		name: 'forbid-runtime-host-imports',
		/** @param {import('esbuild').PluginBuild} build */
		setup(build) {
			build.onResolve({ filter: /.*/ }, (args) => {
				if (
					FORBIDDEN_PROBE_RUNTIME_MODULES.has(args.path) ||
					args.path.startsWith('obsidian/') ||
					args.path.startsWith('electron/') ||
					args.path.startsWith('@codemirror/') ||
					args.path.startsWith('@lezer/') ||
					args.path.startsWith('node:')
				) {
					return {
						errors: [
							{
								text: `Runtime import "${args.path}" is forbidden inside obsidian eval probes. Use "import type" and access Obsidian/Electron/CM6 APIs via ctx.app, ctx.cdp, ctx.cm, or ctx.yaml (or pure @core/* helpers).`,
							},
						],
					};
				}
				return null;
			});
		},
	};
}

/**
 * Bundles a TypeScript probe into a self-contained browser IIFE string in memory,
 * memoized by the mtimes of all transitive input files.
 *
 * @param {string} probeNameOrPath
 * @param {{ repoRoot?: string; useCache?: boolean }} [options]
 * @returns {Promise<{ code: string; entryPath: string; fromCache: boolean }>}
 */
export async function bundleProbeSource(probeNameOrPath, options = {}) {
	const repoRoot = path.resolve(options.repoRoot ?? defaultRepoRoot());
	const entryPath = resolveProbeEntryPath(probeNameOrPath, repoRoot);
	const useCache = options.useCache !== false;

	if (useCache) {
		const cached = probeBundleCache.get(entryPath);
		if (cached && isCacheEntryFresh(cached)) {
			return { code: cached.code, entryPath, fromCache: true };
		}
	}

	let buildResult;
	try {
		buildResult = await esbuild.build({
			entryPoints: [entryPath],
			bundle: true,
			write: false,
			format: 'iife',
			globalName: '__rhizomeProbeMod',
			platform: 'browser',
			target: 'es2022',
			metafile: true,
			logLevel: 'silent',
			define: {
				__DEV__: 'true',
			},
			alias: {
				'@core': path.join(repoRoot, 'src/core'),
				'@ports': path.join(repoRoot, 'src/ports'),
			},
			plugins: [createForbidRuntimeHostImportsPlugin()],
		});
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		throw new ObsidianCtlError(
			'PROBE_BUNDLE_FAILED',
			`Failed to bundle probe "${path.relative(repoRoot, entryPath)}": ${message}`,
			{ cause: err },
		);
	}

	const outFile = buildResult.outputFiles?.[0];
	if (!outFile) {
		throw new ObsidianCtlError(
			'PROBE_BUNDLE_FAILED',
			`esbuild produced no output for probe "${path.relative(repoRoot, entryPath)}".`,
		);
	}

	const realRoot = fs.realpathSync(repoRoot);
	const inputMtimes = new Map();
	for (const relInput of Object.keys(buildResult.metafile?.inputs ?? {})) {
		const absInput = path.resolve(repoRoot, relInput);
		try {
			const realInput = fs.realpathSync(absInput);
			const relToRealRoot = path.relative(realRoot, realInput);
			if (relToRealRoot.startsWith('..') || path.isAbsolute(relToRealRoot)) {
				throw new ObsidianCtlError(
					'PROBE_BUNDLE_FAILED',
					`Probe "${path.relative(realRoot, entryPath)}" imports a symlinked file outside repository root: "${relInput}".`,
				);
			}
			inputMtimes.set(realInput, fs.statSync(realInput).mtimeMs);
		} catch (err) {
			if (err instanceof ObsidianCtlError) {
				throw err;
			}
			// Ignore synthetic/virtual inputs
		}
	}

	if (useCache && inputMtimes.size > 0) {
		probeBundleCache.set(entryPath, { code: outFile.text, inputMtimes });
	}

	return { code: outFile.text, entryPath, fromCache: false };
}

const PROBE_HOST_BRIDGE_PREAMBLE = `
function __rhizomeBuildHostBridges(app) {
	const g = typeof window !== 'undefined' ? window : globalThis;
	const req = typeof g.require === 'function' ? g.require : null;
	let cdp = (app && app.__rhizomeTestCdp) || g.__rhizomeTestCdp;
	if (!cdp && req) {
		let rem = null;
		try {
			const el = req('electron');
			rem = (el && el.remote) || null;
		} catch {}
		if (!rem) {
			try {
				rem = req('@electron/remote');
			} catch {}
		}
		const wc = rem && typeof rem.getCurrentWebContents === 'function' ? rem.getCurrentWebContents() : null;
		const bw = rem && typeof rem.getCurrentWindow === 'function' ? rem.getCurrentWindow() : null;
		if (wc && wc.debugger) {
			const st = g.__rhizomeBddCdpState || (g.__rhizomeBddCdpState = {
				attachedByHarness: false,
				focusEmulated: false,
				mouseMoved: false,
				imeComposing: false,
			});
			const ensureReady = async () => {
				const dbg = wc.debugger;
				if (!dbg.isAttached()) {
					dbg.attach('1.3');
					st.attachedByHarness = true;
				}
				if (!st.focusEmulated) {
					try {
						await dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
						st.focusEmulated = true;
					} catch {}
				}
			};
			cdp = {
				async sendCommand(method, params) {
					if (
						method === 'Input.dispatchKeyEvent' &&
						params &&
						typeof params.modifiers === 'number' &&
						(params.modifiers & 4) !== 0
					) {
						throw new Error(
							'Meta/Command key chords must not be dispatched over @electron/remote sendSync on macOS.',
						);
					}
					await ensureReady();
					if (
						method === 'Input.dispatchMouseEvent' &&
						params &&
						(params.type === 'mouseMoved' || params.type === 'mousePressed')
					) {
						st.mouseMoved = true;
					} else if (method === 'Input.imeSetComposition') {
						st.imeComposing = Boolean(params && params.text);
					} else if (method === 'Input.insertText') {
						st.imeComposing = false;
					}
					return wc.debugger.sendCommand(method, params || {});
				},
				async cancelIme() {
					const dbg = wc.debugger;
					if (st.imeComposing && dbg.isAttached()) {
						try {
							await dbg.sendCommand('Input.imeSetComposition', {
								text: '',
								selectionStart: 0,
								selectionEnd: 0,
							});
						} catch {}
					}
					st.imeComposing = false;
				},
				async suspendFocusEmulation() {
					const dbg = wc.debugger;
					if (st.focusEmulated && dbg.isAttached()) {
						try {
							await dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: false });
						} catch {}
						st.focusEmulated = false;
					}
				},
				isWindowFocused() {
					return Boolean(bw && typeof bw.isFocused === 'function' ? bw.isFocused() : false);
				},
				async cleanup() {
					const dbg = wc.debugger;
					if (dbg.isAttached()) {
						if (st.mouseMoved) {
							try {
								await dbg.sendCommand('Input.dispatchMouseEvent', {
									type: 'mouseMoved',
									x: 0,
									y: 0,
									button: 'none',
									buttons: 0,
									modifiers: 0,
								});
							} catch {}
							st.mouseMoved = false;
						}
						if (st.imeComposing) {
							return;
						}
						if (st.focusEmulated) {
							try {
								await dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: false });
							} catch {}
							st.focusEmulated = false;
						}
						if (st.attachedByHarness) {
							try {
								dbg.detach();
							} catch {}
							st.attachedByHarness = false;
						}
					} else {
						st.attachedByHarness = false;
						st.focusEmulated = false;
						st.mouseMoved = false;
						st.imeComposing = false;
					}
				},
			};
		}
	}

	let cm = (app && app.__rhizomeTestCm) || g.__rhizomeTestCm;
	if (!cm && typeof window !== 'undefined' && req) {
		let cmLint = null;
		let cmState = null;
		try {
			cmLint = req('@codemirror/lint');
		} catch {}
		try {
			cmState = req('@codemirror/state');
		} catch {}
		let cachedES = cmState && cmState.EditorSelection ? cmState.EditorSelection : undefined;
		const resolveES = (state) => {
			if (cachedES) return cachedES;
			const fromState = state && state.selection && state.selection.constructor;
			if (fromState && typeof fromState.create === 'function') {
				cachedES = fromState;
				return cachedES;
			}
			if (app && app.workspace && typeof app.workspace.iterateAllLeaves === 'function') {
				app.workspace.iterateAllLeaves((leaf) => {
					if (cachedES) return;
					const v = leaf && leaf.view && leaf.view.editor && leaf.view.editor.cm;
					const ctor = v && v.state && v.state.selection && v.state.selection.constructor;
					if (ctor && typeof ctor.create === 'function') {
						cachedES = ctor;
					}
				});
			}
			return cachedES;
		};
		cm = {
			forceLinting(view) {
				if (cmLint && typeof cmLint.forceLinting === 'function') {
					cmLint.forceLinting(view);
					return;
				}
				const plugins = (view && view.plugins) || [];
				for (const entry of plugins) {
					const val = entry && entry.value;
					if (val && typeof val.force === 'function' && 'lintTime' in val) {
						val.force();
						return;
					}
				}
			},
			forEachDiagnostic(state, callback) {
				if (cmLint && typeof cmLint.forEachDiagnostic === 'function') {
					cmLint.forEachDiagnostic(state, callback);
					return;
				}
				const values = (state && state.values) || [];
				const ls = values.find(
					(v) =>
						v &&
						typeof v === 'object' &&
						'diagnostics' in v &&
						'panel' in v &&
						'selected' in v &&
						v.diagnostics &&
						typeof v.diagnostics.between === 'function',
				);
				if (!ls) return;
				const byDiag = new Map();
				ls.diagnostics.between(0, 1e9, (from, to, deco) => {
					const ds = deco && deco.spec && deco.spec.diagnostics;
					if (!Array.isArray(ds)) return;
					for (const d of ds) {
						const prev = byDiag.get(d);
						if (!prev) {
							byDiag.set(d, { from, to });
						} else {
							if (from < prev.from) prev.from = from;
							if (to > prev.to) prev.to = to;
						}
					}
				});
				for (const [d, span] of byDiag.entries()) {
					callback(d, span.from, span.to);
				}
			},
			get EditorSelection() {
				return resolveES(null);
			},
			createSelection(state, ranges, mainIndex = 0) {
				const ES = resolveES(state);
				if (!ES || typeof ES.create !== 'function' || typeof ES.range !== 'function') {
					throw new Error('Singleton EditorSelection constructor is unavailable on active EditorState.');
				}
				return ES.create(
					ranges.map((r) => ES.range(r.anchor, r.head === undefined ? r.anchor : r.head)),
					mainIndex,
				);
			},
		};
	}

	let yaml = (app && app.__rhizomeTestYaml) || g.__rhizomeTestYaml;
	if (!yaml) {
		const pluginParseYaml =
			app &&
			app.plugins &&
			app.plugins.plugins &&
			app.plugins.plugins.rhizome &&
			app.plugins.plugins.rhizome.devParseYaml;
		if (typeof pluginParseYaml === 'function') {
			yaml = {
				parseYaml(src) {
					return pluginParseYaml(src);
				},
			};
		} else if (req) {
			try {
				const obs = req('obsidian');
				if (obs && typeof obs.parseYaml === 'function') {
					yaml = {
						parseYaml(src) {
							return obs.parseYaml(src);
						},
					};
				}
			} catch {}
		}
	}

	return {
		...(cdp !== undefined ? { cdp } : {}),
		...(cm !== undefined ? { cm } : {}),
		...(yaml !== undefined ? { yaml } : {}),
	};
}
`;

const PROBE_HOST_BRIDGE_B64 = Buffer.from(PROBE_HOST_BRIDGE_PREAMBLE, 'utf8').toString('base64');

/**
 * Encodes bundled probe source and JSON input as Base64 into a single-line,
 * zero-backslash `obsidian eval` async IIFE expression.
 *
 * @param {string} bundledCode
 * @param {unknown} [input]
 * @returns {string}
 */
export function buildProbeEvalExpression(bundledCode, input = {}) {
	const codeB64 = Buffer.from(bundledCode, 'utf8').toString('base64');
	const serializedInput = JSON.stringify(input ?? {});
	const inputB64 = Buffer.from(serializedInput, 'utf8').toString('base64');

	return `(async()=>{const dec=(b)=>new TextDecoder().decode(Uint8Array.from(atob(b),(c)=>c.charCodeAt(0)));const fn=new Function('app','rawInput',dec('${PROBE_HOST_BRIDGE_B64}')+';'+dec('${codeB64}')+';const m=typeof __rhizomeProbeMod==="object"&&__rhizomeProbeMod!==null?__rhizomeProbeMod:undefined;const p=m&&(m.default||m.probe||m);if(!p||typeof p.execute!=="function"){throw new Error("Probe module did not export a default defineProbe() handler.");}const bridges=__rhizomeBuildHostBridges(app);return p.execute({app,input:rawInput,...bridges});');const env=await fn(app,JSON.parse(dec('${inputB64}')));return JSON.stringify(env);})()`;
}

/**
 * Parses raw `obsidian eval` stdout (`"=> {...}"` or `"{...}"`) into a validated `ProbeEnvelope`.
 *
 * @param {string} rawStdout
 * @returns {{ ok: true; data: unknown } | { ok: false; error: { code: string; message: string; stack?: string } }}
 */
export function parseEvalEnvelopeOutput(rawStdout) {
	const trimmed = String(rawStdout ?? '').trim();
	if (trimmed.length === 0) {
		throw new ObsidianCtlError(
			'INVALID_PROBE_ENVELOPE',
			'obsidian eval returned empty stdout instead of a JSON probe envelope.',
			{ stdout: rawStdout },
		);
	}
	const arrowMatch = /(?:^|\r?\n)=>\s*([\s\S]+)$/.exec(trimmed);
	const candidateJson = (arrowMatch ? arrowMatch[1] : trimmed).trim();
	let parsed;
	try {
		parsed = JSON.parse(candidateJson);
	} catch (err) {
		throw new ObsidianCtlError(
			'INVALID_PROBE_ENVELOPE',
			`obsidian eval output is not valid JSON: ${trimmed.slice(0, 240)}`,
			{ stdout: rawStdout, cause: err },
		);
	}

	if (!parsed || typeof parsed !== 'object' || typeof parsed.ok !== 'boolean') {
		throw new ObsidianCtlError(
			'INVALID_PROBE_ENVELOPE',
			`obsidian eval output did not match ProbeEnvelope contract: ${candidateJson.slice(0, 240)}`,
			{ stdout: rawStdout },
		);
	}

	if (parsed.ok === true) {
		if (!Object.prototype.hasOwnProperty.call(parsed, 'data')) {
			throw new ObsidianCtlError(
				'INVALID_PROBE_ENVELOPE',
				'Probe success envelope is missing required "data" property.',
				{ stdout: rawStdout },
			);
		}
		return { ok: true, data: parsed.data };
	}

	const errObj = parsed.error;
	if (
		!errObj ||
		typeof errObj !== 'object' ||
		typeof errObj.code !== 'string' ||
		typeof errObj.message !== 'string'
	) {
		throw new ObsidianCtlError(
			'INVALID_PROBE_ENVELOPE',
			'Probe error envelope is missing structured { code, message } fields.',
			{ stdout: rawStdout },
		);
	}

	return {
		ok: false,
		error: {
			code: errObj.code,
			message: errObj.message,
			...(typeof errObj.stack === 'string' ? { stack: errObj.stack } : {}),
		},
	};
}

/**
 * Bundles `probeNameOrPath` in memory, executes it inside `obsidian eval` with `input`,
 * and validates the returned `ProbeEnvelope`.
 *
 * @template TOutput
 * @param {string} probeNameOrPath
 * @param {unknown} [input]
 * @param {{
 *   repoRoot?: string;
 *   vault?: string;
 *   timeoutMs?: number;
 *   maxBufferBytes?: number;
 *   throwOnError?: boolean;
 *   useCache?: boolean;
 *   execFileImpl?: typeof nodeExecFile;
 * }} [options]
 * @returns {Promise<import('../tests/obsidian/probes/probe-harness').ProbeEnvelope<TOutput>>}
 */
export async function runProbe(probeNameOrPath, input = {}, options = {}) {
	const { code } = await bundleProbeSource(probeNameOrPath, {
		repoRoot: options.repoRoot,
		useCache: options.useCache,
	});
	const evalExpr = buildProbeEvalExpression(code, input);
	const { stdout } = await execObsidianCli(['eval', `code=${evalExpr}`], options);
	const envelope =
		/** @type {import('../tests/obsidian/probes/probe-harness').ProbeEnvelope<TOutput>} */ (
			parseEvalEnvelopeOutput(stdout)
		);

	if (!envelope.ok && options.throwOnError !== false) {
		throw new ObsidianCtlError(
			envelope.error.code,
			`Probe "${probeNameOrPath}" failed [${envelope.error.code}]: ${envelope.error.message}`,
			{ stdout, envelope },
		);
	}
	return envelope;
}

const PREFLIGHT_EVAL_SOURCE = `
(() => {
	if (typeof app !== 'object' || app === null || !app.workspace) {
		return {
			ok: true,
			data: { ready: false, vaultName: '', closedSettings: false, dismissedModals: [], blockingModals: [] },
		};
	}
	const layoutReady = app.workspace.layoutReady !== false;
	const vaultName = app.vault && typeof app.vault.getName === 'function' ? app.vault.getName() : '';
	if (!layoutReady) {
		return {
			ok: true,
			data: { ready: false, vaultName, closedSettings: false, dismissedModals: [], blockingModals: [] },
		};
	}
	const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
	const dismissedModals = [];
	const blockingModals = [];
	const setting = app.setting || null;
	const settingEl = setting && setting.containerEl ? setting.containerEl : null;
	let closedSettings = false;
	if (setting && setting.isOpen && typeof setting.close === 'function') {
		const tabId = setting.activeTab && setting.activeTab.id ? setting.activeTab.id : 'settings';
		setting.close();
		closedSettings = true;
		dismissedModals.push('Settings (' + tabId + ')');
	}
	if (typeof document !== 'undefined') {
		const containers = Array.from(document.querySelectorAll('.modal-container')).filter(
			(el) => el !== settingEl && !el.classList.contains('mod-settings'),
		);
		const benignTitleRe = /^(?:what['\\u2019]s new\\b|release notes\\b|changelog\\b|about(?:\\s+obsidian)?\\b|obsidian\\s+v?\\d+\\.\\d+|updated to\\b)/i;
		for (const container of containers) {
			const title = norm(container.querySelector('.modal-title')?.textContent);
			const hasDestructiveBtn = container.querySelector('button.mod-warning') !== null;
			const isRhizomePicker =
				container.querySelector('.rhizome-template-picker-row') !== null ||
				String(container.querySelector('.prompt-input')?.getAttribute('placeholder') || '').includes('Select a template');
			const isRhizomeError =
				container.querySelector('.rhizome-template-error-summary, .rhizome-template-error-list') !== null;
			const isRhizomeDiag = title === 'Diagnostic logging is enabled';
			const isObsidianReleaseOrAbout =
				!hasDestructiveBtn &&
				(benignTitleRe.test(title) ||
					container.querySelector('.release-notes-view, .changelog-view, .about-obsidian') !== null);
			if (isRhizomePicker || isRhizomeError || isRhizomeDiag || isObsidianReleaseOrAbout) {
				const label = title || (isRhizomePicker ? 'TemplatePickerModal' : 'BenignModal');
				const closeBtn = container.querySelector('.modal-close-button');
				const bgEl = container.querySelector('.modal-bg');
				if (closeBtn) closeBtn.click();
				else if (bgEl) bgEl.click();
				if (container.isConnected) container.remove();
				dismissedModals.push(label);
			} else {
				blockingModals.push(title || norm(container.querySelector('.modal')?.className) || 'Untitled modal');
			}
		}
	}
	return {
		ok: true,
		data: { ready: true, vaultName, closedSettings, dismissedModals, blockingModals },
	};
})()
`;

const PREFLIGHT_EVAL_B64 = Buffer.from(PREFLIGHT_EVAL_SOURCE.trim(), 'utf8').toString('base64');

/**
 * Builds the single-line, zero-backslash `obsidian eval` expression used by `ensureVaultReady`.
 *
 * @returns {string}
 */
export function buildPreflightEvalExpression() {
	return `(()=>{const dec=(b)=>new TextDecoder().decode(Uint8Array.from(atob(b),(c)=>c.charCodeAt(0)));const fn=new Function('app','return '+dec('${PREFLIGHT_EVAL_B64}'));return JSON.stringify(fn(typeof app==='object'?app:null));})()`;
}

/**
 * Verifies with a fast timeout and bounded retries that the target Obsidian vault's CLI IPC
 * and workspace layout are responsive, auto-dismissing benign startup/version/Rhizome modals
 * while failing fast with `BLOCKING_MODAL_OPEN` on unrecognized user confirmation dialogs.
 *
 * @param {{
 *   vault?: string;
 *   pingTimeoutMs?: number;
 *   retries?: number;
 *   retryDelayMs?: number;
 *   failOnBlockingModal?: boolean;
 *   execFileImpl?: typeof nodeExecFile;
 * }} [options]
 * @returns {Promise<{
 *   ready: boolean;
 *   vaultName: string;
 *   closedSettings: boolean;
 *   dismissedModals: string[];
 *   blockingModals: string[];
 *   attempts: number;
 * }>}
 */
export async function ensureVaultReady(options = {}) {
	const vault = options.vault ?? DEFAULT_VAULT;
	const pingTimeoutMs = options.pingTimeoutMs ?? DEFAULT_PREFLIGHT_TIMEOUT_MS;
	const maxAttempts = Math.max(1, (options.retries ?? DEFAULT_PREFLIGHT_RETRIES) + 1);
	const retryDelayMs = options.retryDelayMs ?? DEFAULT_PREFLIGHT_RETRY_DELAY_MS;
	const evalExpr = buildPreflightEvalExpression();

	/** @type {unknown} */
	let lastError = null;
	for (let attempt = 1; attempt <= maxAttempts; attempt++) {
		try {
			const { stdout } = await execObsidianCli(['eval', `code=${evalExpr}`], {
				vault,
				timeoutMs: pingTimeoutMs,
				...(options.execFileImpl !== undefined
					? { execFileImpl: options.execFileImpl }
					: {}),
			});
			const env = /** @type {ProbeEnvelope<{
				ready: boolean;
				vaultName: string;
				closedSettings: boolean;
				dismissedModals: string[];
				blockingModals: string[];
			}>} */ (parseEvalEnvelopeOutput(stdout));
			if (env.ok && env.data.ready) {
				if (options.failOnBlockingModal !== false && env.data.blockingModals.length > 0) {
					throw new ObsidianCtlError(
						'BLOCKING_MODAL_OPEN',
						`Obsidian vault "${vault}" has an unrecognized modal open (${env.data.blockingModals.join(', ')}) — dismiss or resolve it before running automation.`,
					);
				}
				return { ...env.data, attempts: attempt };
			}
			lastError = new Error(`Vault "${vault}" workspace layoutReady is still false.`);
		} catch (err) {
			if (err instanceof ObsidianCtlError && err.code === 'BLOCKING_MODAL_OPEN') {
				throw err;
			}
			lastError = err;
		}
		if (attempt < maxAttempts && retryDelayMs > 0) {
			await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
		}
	}

	const detail = lastError instanceof Error ? lastError.message : String(lastError);
	throw new ObsidianCtlError(
		'VAULT_NOT_READY',
		`Obsidian vault "${vault}" did not respond on CLI IPC within ${pingTimeoutMs}ms (${maxAttempts} attempt(s)) — check whether Obsidian is closed, stuck on a pre-vault startup prompt, or hung (${detail}).`,
		{ cause: lastError },
	);
}

/**
 * Builds a one-shot development `main.js` (`__DEV__: true`) without starting watch mode.
 *
 * @param {{ repoRoot?: string; outfile?: string }} [options]
 * @returns {Promise<{ outfile: string }>}
 */
export async function buildDevPluginBundle(options = {}) {
	const repoRoot = path.resolve(options.repoRoot ?? defaultRepoRoot());
	const buildOpts = createPluginEsbuildOptions({
		repoRoot,
		prod: false,
		outfile: options.outfile ?? 'main.js',
		logLevel: 'silent',
	});
	await esbuild.build(buildOpts);
	return { outfile: /** @type {string} */ (buildOpts.outfile) };
}

/**
 * Reloads Rhizome in the pinned Obsidian vault (reading `id` from `manifest.json`),
 * settles `plugin-status` when reloading a `__DEV__` build, and checks `obsidian dev:errors`.
 *
 * @param {{
 *   repoRoot?: string;
 *   vault?: string;
 *   buildDev?: boolean;
 *   buildOutfile?: string;
 *   skipPreflight?: boolean;
 *   settleAfterReload?: boolean;
 *   pingTimeoutMs?: number;
 *   retries?: number;
 *   timeoutMs?: number;
 *   execFileImpl?: typeof nodeExecFile;
 * }} [options]
 * @returns {Promise<{
 *   pluginId: string;
 *   reloadStdout: string;
 *   devErrors: string;
 *   dismissedModals: string[];
 *   settled: boolean;
 * }>}
 */
export async function reloadPluginInObsidian(options = {}) {
	const repoRoot = path.resolve(options.repoRoot ?? defaultRepoRoot());
	/** @type {string[]} */
	let dismissedModals = [];
	if (!options.skipPreflight) {
		const preflight = await ensureVaultReady({
			...(options.vault !== undefined ? { vault: options.vault } : {}),
			...(options.pingTimeoutMs !== undefined
				? { pingTimeoutMs: options.pingTimeoutMs }
				: {}),
			...(options.retries !== undefined ? { retries: options.retries } : {}),
			...(options.execFileImpl !== undefined ? { execFileImpl: options.execFileImpl } : {}),
		});
		dismissedModals = preflight.dismissedModals;
	}
	if (options.buildDev) {
		await buildDevPluginBundle({
			repoRoot,
			...(options.buildOutfile !== undefined ? { outfile: options.buildOutfile } : {}),
		});
	}
	const manifestPath = path.join(repoRoot, 'manifest.json');
	const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
	const pluginId = manifest.id;
	if (typeof pluginId !== 'string' || pluginId.trim().length === 0) {
		throw new ObsidianCtlError(
			'INVALID_MANIFEST',
			`manifest.json at "${manifestPath}" is missing a valid string "id".`,
		);
	}

	const reloadRes = await execObsidianCli([`plugin:reload`, `id=${pluginId}`], options);
	const shouldSettle =
		options.settleAfterReload === true ||
		(!options.skipPreflight &&
			options.buildDev === true &&
			options.settleAfterReload !== false);
	if (shouldSettle) {
		const cliTimeoutMs =
			options.timeoutMs !== undefined ? options.timeoutMs + SETTLE_CLI_GRACE_MS : undefined;
		await runProbe(
			'plugin-status',
			{
				settle: true,
				...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
			},
			{
				repoRoot,
				...(options.vault !== undefined ? { vault: options.vault } : {}),
				...(cliTimeoutMs !== undefined ? { timeoutMs: cliTimeoutMs } : {}),
				...(options.maxBufferBytes !== undefined
					? { maxBufferBytes: options.maxBufferBytes }
					: {}),
				...(options.execFileImpl !== undefined
					? { execFileImpl: options.execFileImpl }
					: {}),
			},
		);
	}
	const errorsRes = await execObsidianCli(['dev:errors'], options);
	if (!isCleanDevErrorsOutput(errorsRes.stdout)) {
		throw new ObsidianCtlError(
			'DEV_ERRORS_PRESENT',
			`obsidian dev:errors reported errors after reloading "${pluginId}":\n${errorsRes.stdout.trim()}`,
			{ stdout: errorsRes.stdout, stderr: errorsRes.stderr },
		);
	}

	return {
		pluginId,
		reloadStdout: reloadRes.stdout.trim(),
		devErrors: errorsRes.stdout.trim(),
		dismissedModals,
		settled: shouldSettle,
	};
}

/**
 * Parses command-line arguments passed to `node scripts/obsidian-ctl.mjs`.
 *
 * @param {readonly string[]} argv
 */
export function parseCtlCliArgs(argv) {
	if (!Array.isArray(argv) || argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
		return { mode: 'help' };
	}

	const subcommand = argv[0];
	if (subcommand === 'probe') {
		const target = argv[1];
		if (!target || target.startsWith('-')) {
			throw new ObsidianCtlError(
				'INVALID_ARGS',
				'Usage: node scripts/obsidian-ctl.mjs probe <name-or-path> [--input <json>] [--timeout <ms>]',
			);
		}
		let input = {};
		/** @type {number | undefined} */
		let timeoutMs;
		for (let i = 2; i < argv.length; i++) {
			const arg = argv[i];
			if (arg === '--input') {
				const rawJson = argv[++i];
				if (rawJson === undefined) {
					throw new ObsidianCtlError(
						'INVALID_ARGS',
						'Missing JSON string after --input.',
					);
				}
				try {
					input = JSON.parse(rawJson);
				} catch (err) {
					throw new ObsidianCtlError(
						'INVALID_ARGS',
						`Invalid JSON passed to --input: ${err instanceof Error ? err.message : String(err)}`,
						{ cause: err },
					);
				}
			} else if (arg === '--timeout') {
				const rawTimeout = Number(argv[++i]);
				if (!Number.isFinite(rawTimeout) || rawTimeout <= 0) {
					throw new ObsidianCtlError(
						'INVALID_ARGS',
						'Expected a positive number of milliseconds after --timeout.',
					);
				}
				timeoutMs = Math.trunc(rawTimeout);
			} else {
				throw new ObsidianCtlError('INVALID_ARGS', `Unknown probe option: "${arg}".`);
			}
		}
		return { mode: 'probe', target, input, timeoutMs };
	}

	if (subcommand === 'settle') {
		/** @type {number | undefined} */
		let timeoutMs;
		for (let i = 1; i < argv.length; i++) {
			const arg = argv[i];
			if (arg === '--timeout') {
				const rawTimeout = Number(argv[++i]);
				if (!Number.isFinite(rawTimeout) || rawTimeout <= 0) {
					throw new ObsidianCtlError(
						'INVALID_ARGS',
						'Expected a positive number of milliseconds after --timeout.',
					);
				}
				timeoutMs = Math.trunc(rawTimeout);
			} else {
				throw new ObsidianCtlError('INVALID_ARGS', `Unknown settle option: "${arg}".`);
			}
		}
		return { mode: 'settle', timeoutMs };
	}

	if (subcommand === 'reload') {
		let buildDev = false;
		/** @type {number | undefined} */
		let timeoutMs;
		for (let i = 1; i < argv.length; i++) {
			const arg = argv[i];
			if (arg === '--build-dev') {
				buildDev = true;
			} else if (arg === '--timeout') {
				const rawTimeout = Number(argv[++i]);
				if (!Number.isFinite(rawTimeout) || rawTimeout <= 0) {
					throw new ObsidianCtlError(
						'INVALID_ARGS',
						'Expected a positive number of milliseconds after --timeout.',
					);
				}
				timeoutMs = Math.trunc(rawTimeout);
			} else {
				throw new ObsidianCtlError('INVALID_ARGS', `Unknown reload option: "${arg}".`);
			}
		}
		return { mode: 'reload', buildDev, timeoutMs };
	}

	if (subcommand === 'preflight') {
		/** @type {number | undefined} */
		let timeoutMs;
		/** @type {number | undefined} */
		let retries;
		for (let i = 1; i < argv.length; i++) {
			const arg = argv[i];
			if (arg === '--timeout') {
				const rawTimeout = Number(argv[++i]);
				if (!Number.isFinite(rawTimeout) || rawTimeout <= 0) {
					throw new ObsidianCtlError(
						'INVALID_ARGS',
						'Expected a positive number of milliseconds after --timeout.',
					);
				}
				timeoutMs = Math.trunc(rawTimeout);
			} else if (arg === '--retries') {
				const rawRetries = Number(argv[++i]);
				if (!Number.isFinite(rawRetries) || rawRetries < 0) {
					throw new ObsidianCtlError(
						'INVALID_ARGS',
						'Expected a non-negative integer after --retries.',
					);
				}
				retries = Math.trunc(rawRetries);
			} else {
				throw new ObsidianCtlError('INVALID_ARGS', `Unknown preflight option: "${arg}".`);
			}
		}
		return { mode: 'preflight', timeoutMs, retries };
	}

	if (subcommand === 'build-dev') {
		if (argv.length > 1) {
			throw new ObsidianCtlError('INVALID_ARGS', `Unknown build-dev option: "${argv[1]}".`);
		}
		return { mode: 'build-dev' };
	}

	if (subcommand === 'cli') {
		const cliArgs = argv.slice(1);
		if (cliArgs.length === 0) {
			throw new ObsidianCtlError(
				'INVALID_ARGS',
				'Usage: node scripts/obsidian-ctl.mjs cli <obsidian-cmd> [args...]',
			);
		}
		return { mode: 'cli', cliArgs };
	}

	if (PASSTHROUGH_COMMANDS.has(subcommand)) {
		return { mode: 'cli', cliArgs: [...argv] };
	}

	throw new ObsidianCtlError(
		'INVALID_ARGS',
		`Unknown subcommand "${subcommand}". Run "node scripts/obsidian-ctl.mjs --help" for usage.`,
	);
}

export function formatUsageText() {
	return [
		`Usage: node scripts/obsidian-ctl.mjs <command> [options]`,
		``,
		`Central CLI chokepoint targeting vault=${DEFAULT_VAULT} via child_process.execFile.`,
		``,
		`Commands:`,
		`  probe <name-or-path> [--input <json>] [--timeout <ms>]`,
		`      Bundle a TypeScript probe from tests/obsidian/probes/ and run it via obsidian eval.`,
		`  settle [--timeout <ms>]`,
		`      Await plugin.devFlushAndSettle() and print the plugin-status JSON envelope.`,
		`  preflight [--timeout <ms>] [--retries <n>]`,
		`      Verify vault CLI IPC readiness, dismiss benign version/Rhizome modals, and fail fast on blocking dialogs.`,
		`  reload [--build-dev] [--timeout <ms>]`,
		`      Optionally build a dev main.js, reload the plugin from manifest.json, and check dev:errors.`,
		`  build-dev`,
		`      Build a one-shot development main.js (__DEV__ = true) without watch mode.`,
		`  cli <obsidian-cmd> [args...]`,
		`      Forward arguments directly to obsidian with vault=${DEFAULT_VAULT} prepended.`,
		`  <passthrough-cmd> [args...]`,
		`      Shorthand passthrough for: ${[...PASSTHROUGH_COMMANDS].join(', ')}`,
	].join('\n');
}

/**
 * Executes the CLI entrypoint logic, returning an exit code (`0` on success, `1` on failure).
 *
 * @param {readonly string[]} argv
 * @param {{
 *   repoRoot?: string;
 *   vault?: string;
 *   execFileImpl?: typeof nodeExecFile;
 *   stdout?: (text: string) => void;
 *   stderr?: (text: string) => void;
 * }} [io]
 * @returns {Promise<number>}
 */
export async function runObsidianCtlCli(argv, io = {}) {
	const writeOut = io.stdout ?? ((text) => process.stdout.write(text));
	const writeErr = io.stderr ?? ((text) => process.stderr.write(text));

	try {
		const parsed = parseCtlCliArgs(argv);
		if (parsed.mode === 'help') {
			writeOut(`${formatUsageText()}\n`);
			return 0;
		}

		if (parsed.mode === 'preflight') {
			const res = await ensureVaultReady({
				vault: io.vault,
				...(parsed.timeoutMs !== undefined ? { pingTimeoutMs: parsed.timeoutMs } : {}),
				...(parsed.retries !== undefined ? { retries: parsed.retries } : {}),
				execFileImpl: io.execFileImpl,
			});
			writeOut(`${JSON.stringify({ ok: true, data: res }, null, 2)}\n`);
			return 0;
		}

		if (parsed.mode === 'build-dev') {
			const res = await buildDevPluginBundle({ repoRoot: io.repoRoot });
			writeOut(`${JSON.stringify({ ok: true, data: { outfile: res.outfile } }, null, 2)}\n`);
			return 0;
		}

		if (parsed.mode === 'reload') {
			const res = await reloadPluginInObsidian({
				repoRoot: io.repoRoot,
				vault: io.vault,
				buildDev: parsed.buildDev,
				timeoutMs: parsed.timeoutMs,
				execFileImpl: io.execFileImpl,
			});
			writeOut(`${JSON.stringify({ ok: true, data: res }, null, 2)}\n`);
			return 0;
		}

		if (parsed.mode === 'settle') {
			const cliTimeoutMs =
				parsed.timeoutMs !== undefined ? parsed.timeoutMs + SETTLE_CLI_GRACE_MS : undefined;
			const envelope = await runProbe(
				'plugin-status',
				{
					settle: true,
					...(parsed.timeoutMs !== undefined ? { timeoutMs: parsed.timeoutMs } : {}),
				},
				{
					repoRoot: io.repoRoot,
					vault: io.vault,
					timeoutMs: cliTimeoutMs,
					throwOnError: false,
					execFileImpl: io.execFileImpl,
				},
			);
			writeOut(`${JSON.stringify(envelope, null, 2)}\n`);
			return envelope.ok ? 0 : 1;
		}

		if (parsed.mode === 'probe') {
			const envelope = await runProbe(parsed.target, parsed.input, {
				repoRoot: io.repoRoot,
				vault: io.vault,
				timeoutMs: parsed.timeoutMs,
				throwOnError: false,
				execFileImpl: io.execFileImpl,
			});
			writeOut(`${JSON.stringify(envelope, null, 2)}\n`);
			return envelope.ok ? 0 : 1;
		}

		const res = await execObsidianCli(parsed.cliArgs, {
			vault: io.vault,
			execFileImpl: io.execFileImpl,
		});
		if (res.stdout.length > 0) {
			writeOut(res.stdout.endsWith('\n') ? res.stdout : `${res.stdout}\n`);
		}
		if (res.stderr.length > 0) {
			writeErr(res.stderr.endsWith('\n') ? res.stderr : `${res.stderr}\n`);
		}
		return 0;
	} catch (err) {
		if (err instanceof ObsidianCtlError) {
			writeErr(
				`${JSON.stringify(
					{
						ok: false,
						error: {
							code: err.code,
							message: err.message,
						},
					},
					null,
					2,
				)}\n`,
			);
			return 1;
		}
		const message = err instanceof Error ? err.message : String(err);
		writeErr(
			`${JSON.stringify({ ok: false, error: { code: 'CTL_ERROR', message } }, null, 2)}\n`,
		);
		return 1;
	}
}

const isDirectExecution =
	process.argv[1] !== undefined &&
	path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
	const exitCode = await runObsidianCtlCli(process.argv.slice(2));
	process.exit(exitCode);
}
