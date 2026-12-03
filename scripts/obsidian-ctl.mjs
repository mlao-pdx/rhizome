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
	return trimmed.length === 0 || /^no errors(?:\s+captured)?\.?$/i.test(trimmed);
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

	const vault = options.vault ?? DEFAULT_VAULT;
	const timeout = options.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS;
	const maxBuffer = options.maxBufferBytes ?? DEFAULT_CLI_MAX_BUFFER_BYTES;
	const execFileFn = options.execFileImpl ?? nodeExecFile;
	const fullArgs = [`vault=${vault}`, ...args];

	return new Promise((resolve, reject) => {
		execFileFn(
			'obsidian',
			fullArgs,
			{ encoding: 'utf8', timeout, maxBuffer },
			(error, stdout, stderr) => {
				const outStr = typeof stdout === 'string' ? stdout : String(stdout ?? '');
				const errStr = typeof stderr === 'string' ? stderr : String(stderr ?? '');
				if (error) {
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
				resolve({ stdout: outStr, stderr: errStr, args: fullArgs });
			},
		);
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
					args.path.startsWith('node:')
				) {
					return {
						errors: [
							{
								text: `Runtime import "${args.path}" is forbidden inside obsidian eval probes. Use "import type" and access Obsidian APIs via ctx.app (or pure @core/* helpers).`,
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

	return `(async()=>{const dec=(b)=>new TextDecoder().decode(Uint8Array.from(atob(b),(c)=>c.charCodeAt(0)));const fn=new Function('ctx',dec('${codeB64}')+';const m=typeof __rhizomeProbeMod==="object"&&__rhizomeProbeMod!==null?__rhizomeProbeMod:undefined;const p=m&&(m.default||m.probe||m);if(!p||typeof p.execute!=="function"){throw new Error("Probe module did not export a default defineProbe() handler.");}return p.execute(ctx);');const env=await fn({app,input:JSON.parse(dec('${inputB64}'))});return JSON.stringify(env);})()`;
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
	const candidateJson = trimmed.replace(/^=>\s*/, '').trim();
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
 * Reloads Rhizome in the pinned Obsidian vault (reading `id` from `manifest.json`) and
 * checks `obsidian dev:errors` immediately afterward.
 *
 * @param {{
 *   repoRoot?: string;
 *   vault?: string;
 *   buildDev?: boolean;
 *   timeoutMs?: number;
 *   execFileImpl?: typeof nodeExecFile;
 * }} [options]
 * @returns {Promise<{ pluginId: string; reloadStdout: string; devErrors: string }>}
 */
export async function reloadPluginInObsidian(options = {}) {
	const repoRoot = path.resolve(options.repoRoot ?? defaultRepoRoot());
	if (options.buildDev) {
		await buildDevPluginBundle({ repoRoot });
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
