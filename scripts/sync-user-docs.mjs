#!/usr/bin/env node
// Idiomatic user-documentation sync & drift-check pipeline (`docs/user/`
// -> `obsidian-narradin/Documentation/`), routing all vault reads and writes strictly through
// `scripts/obsidian-ctl.mjs` and the typed `user-docs-sync` probe.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	DEFAULT_VAULT,
	ensureVaultReady,
	execObsidianCli,
	isCleanDevErrorsOutput,
	ObsidianCtlError,
	runProbe,
} from './obsidian-ctl.mjs';

export const DEFAULT_SYNC_TIMEOUT_MS = 60_000;
export const MAX_PROBE_PAYLOAD_BYTES = 20_000;
const MAX_MARKDOWN_SLICE_CHARS = 12_000;
const MAX_BINARY_SLICE_BASE64_CHARS = 36_000;

const TOP_LEVEL_DIR_MAP = new Map([
	['tutorials', { vaultFolder: 'Documentation/Tutorials', role: 'prose' }],
	['how-to', { vaultFolder: 'Documentation/How-to', role: 'prose' }],
	['reference', { vaultFolder: 'Documentation/Reference', role: 'prose' }],
	['explanation', { vaultFolder: 'Documentation/Explanation', role: 'prose' }],
	['examples', { vaultFolder: 'Documentation/Examples', role: 'example' }],
	['assets', { vaultFolder: 'Documentation/assets', role: 'asset' }],
]);

const YAML_OPEN_RE = /^\uFEFF?---[ \t]*$/;
const YAML_CLOSE_RE = /^(?:---|\.\.\.)[ \t]*$/;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const SIGNET_EXPR_RE = /^\u25CA[\s\u00A0]+\S/;

/** Structured error thrown by `scripts/sync-user-docs.mjs`. */
export class SyncUserDocsError extends Error {
	/**
	 * @param {string} code
	 * @param {string} message
	 * @param {{ cause?: unknown; drift?: readonly unknown[] }} [details]
	 */
	constructor(code, message, details = {}) {
		super(message, details.cause !== undefined ? { cause: details.cause } : undefined);
		this.name = 'SyncUserDocsError';
		this.code = code;
		this.drift = details.drift ?? null;
	}
}

function defaultRepoRoot() {
	return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
}

/**
 * Splits raw Markdown into `{ rawYaml, body }` using line-1 `---` ... `---`/`...` scanning.
 *
 * @param {string} rawMarkdown
 * @returns {{ rawYaml: string | null; body: string }}
 */
export function splitSourceMarkdownFrontmatter(rawMarkdown) {
	const normalized = String(rawMarkdown ?? '')
		.replace(/^\uFEFF/, '')
		.replace(/\r\n?/g, '\n');
	const lines = normalized.split('\n');
	if (lines.length < 2 || !YAML_OPEN_RE.test(lines[0])) {
		return { rawYaml: null, body: normalized };
	}
	for (let i = 1; i < lines.length; i++) {
		if (YAML_CLOSE_RE.test(lines[i])) {
			return {
				rawYaml: lines.slice(1, i).join('\n'),
				body: lines.slice(i + 1).join('\n'),
			};
		}
	}
	return { rawYaml: null, body: normalized };
}

/**
 * Builds the single-line Obsidian `%% ... %%` provenance comment stamp for a `docs/user/...` file.
 *
 * @param {string} sourceRelPath
 * @returns {string}
 */
export function formatSourceProvenanceStamp(sourceRelPath) {
	return `%% GENERATED FROM ${sourceRelPath} — edit in repository %%`;
}

/**
 * Maps a POSIX path relative to `docs/user/` onto its target `Documentation/...` vault path and role.
 *
 * @param {string} relInsideDocsUser
 * @returns {{ vaultPath: string; role: 'prose' | 'example' | 'asset' }}
 */
export function mapDocsUserRelativePath(relInsideDocsUser) {
	const clean = String(relInsideDocsUser ?? '')
		.replace(/\\/g, '/')
		.replace(/^\/+|\/+$/g, '');
	if (clean.length === 0) {
		throw new SyncUserDocsError(
			'INVALID_SOURCE_LAYOUT',
			'Relative path inside docs/user/ cannot be empty.',
		);
	}
	const segments = clean.split('/');
	if (segments.length === 1) {
		if (segments[0] === 'index.md') {
			return { vaultPath: 'Documentation/Index.md', role: 'prose' };
		}
		throw new SyncUserDocsError(
			'INVALID_SOURCE_LAYOUT',
			`Unexpected top-level file "docs/user/${clean}" — only "docs/user/index.md" is permitted at the docs/user/ root.`,
		);
	}

	const topDir = segments[0];
	const mapped = TOP_LEVEL_DIR_MAP.get(topDir);
	if (!mapped) {
		throw new SyncUserDocsError(
			'INVALID_SOURCE_LAYOUT',
			`Unexpected top-level directory "docs/user/${topDir}/" — expected one of: ${[...TOP_LEVEL_DIR_MAP.keys()].join(', ')}.`,
		);
	}

	const subPath = segments.slice(1).join('/');
	const isMarkdown = subPath.toLowerCase().endsWith('.md');
	if (mapped.role === 'asset') {
		if (isMarkdown) {
			throw new SyncUserDocsError(
				'INVALID_SOURCE_LAYOUT',
				`Markdown note "docs/user/${clean}" cannot reside inside docs/user/assets/.`,
			);
		}
		return { vaultPath: `${mapped.vaultFolder}/${subPath}`, role: 'asset' };
	}

	if (!isMarkdown) {
		throw new SyncUserDocsError(
			'INVALID_SOURCE_LAYOUT',
			`Non-Markdown file "docs/user/${clean}" must reside under docs/user/assets/.`,
		);
	}
	return { vaultPath: `${mapped.vaultFolder}/${subPath}`, role: mapped.role };
}

/**
 * Inspects raw YAML frontmatter text to check whether `◊Rhizome` code `"001"` is declared,
 * rejecting unquoted `001:` keys that YAML 1.2 would coerce to integer `1`.
 *
 * @param {string | null} rawYaml
 * @param {string} sourceRelPath
 * @returns {boolean}
 */
export function detectFrontmatterIsolationFlag001(rawYaml, sourceRelPath) {
	if (rawYaml === null || rawYaml.trim().length === 0) {
		return false;
	}
	const lines = rawYaml.replace(/\r\n?/g, '\n').split('\n');
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const flowMatch = /^[ \t]*(?:["']?◊Rhizome["']?)[ \t]*:[ \t]*\{([^\n}]*)\}/.exec(line);
		if (flowMatch) {
			const inner = flowMatch[1];
			if (/(?:^|[,{\s])001\s*:/.test(inner)) {
				throw new SyncUserDocsError(
					'UNQUOTED_RHIZOME_CODE',
					`Frontmatter in "${sourceRelPath}" uses unquoted 001 under ◊Rhizome — quote "001" so YAML 1.2 preserves leading zeros.`,
				);
			}
			if (/["']001["']\s*:/.test(inner)) {
				return true;
			}
			continue;
		}

		if (/^[ \t]*(?:["']?◊Rhizome["']?)[ \t]*:[ \t]*(?:#.*)?$/.test(line)) {
			const parentIndent = (/^[ \t]*/.exec(line)?.[0] ?? '').length;
			for (let j = i + 1; j < lines.length; j++) {
				const child = lines[j];
				if (/^[ \t]*(?:#.*)?$/.test(child)) {
					continue;
				}
				const childIndent = (/^[ \t]*/.exec(child)?.[0] ?? '').length;
				if (childIndent <= parentIndent) {
					break;
				}
				if (/^[ \t]+001[ \t]*:/.test(child)) {
					throw new SyncUserDocsError(
						'UNQUOTED_RHIZOME_CODE',
						`Frontmatter in "${sourceRelPath}" uses unquoted 001 under ◊Rhizome — quote "001" so YAML 1.2 preserves leading zeros.`,
					);
				}
				if (/^[ \t]+["']001["'][ \t]*:/.test(child)) {
					return true;
				}
			}
		}
	}
	return false;
}

function normalizeInlineCodeInterior(rawInterior) {
	let s = rawInterior.replace(/\r\n?/g, ' ');
	if (s.length >= 2 && s.startsWith(' ') && s.endsWith(' ') && /[^ ]/.test(s)) {
		s = s.slice(1, -1);
	}
	return s;
}

/**
 * Checks whether a Markdown body contains any live host-note `` `◊ <expr>` `` inline code spans
 * outside fenced code blocks, indented code blocks, and `%%...%%` comments.
 *
 * @param {string} markdownBody
 * @returns {boolean}
 */
export function detectLiveHostInlineExpressions(markdownBody) {
	const lines = String(markdownBody ?? '')
		.replace(/\r\n?/g, '\n')
		.split('\n');
	/** @type {{ char: string; len: number } | null} */
	let activeFence = null;
	let inBlockComment = false;
	let prevLineBlank = true;
	let inIndentedCode = false;

	for (const rawLine of lines) {
		let line = rawLine;
		if (activeFence !== null) {
			const closeRe = new RegExp(`^ {0,3}${activeFence.char}{${activeFence.len},}[ \\t]*$`);
			if (closeRe.test(line)) {
				activeFence = null;
				prevLineBlank = false;
			}
			continue;
		}

		let closedBlockCommentOnLine = false;
		if (inBlockComment) {
			const closeIdx = line.indexOf('%%');
			if (closeIdx === -1) {
				continue;
			}
			inBlockComment = false;
			closedBlockCommentOnLine = true;
			line = line.slice(closeIdx + 2);
		}

		const isBlank = !closedBlockCommentOnLine && /^[ \t]*$/.test(line);
		if (!closedBlockCommentOnLine) {
			if (inIndentedCode) {
				if (isBlank || /^(?: {4}|\t)/.test(line)) {
					continue;
				}
				inIndentedCode = false;
			} else if (prevLineBlank && !isBlank && /^(?: {4}|\t)/.test(line)) {
				inIndentedCode = true;
				continue;
			}

			const fenceMatch = FENCE_OPEN_RE.exec(line);
			if (fenceMatch) {
				const marker = fenceMatch[1];
				const info = fenceMatch[2];
				if (marker[0] === '~' || !info.includes('`')) {
					activeFence = { char: marker[0], len: marker.length };
					prevLineBlank = false;
					continue;
				}
			}

			if (/^ {0,3}%%/.test(line) && line.indexOf('%%', line.indexOf('%%') + 2) === -1) {
				inBlockComment = true;
				continue;
			}
		}

		// Strip same-line unescaped %%...%% inline comments outside backticks before scanning code spans.
		let cleaned = '';
		let idx = 0;
		while (idx < line.length) {
			if (line[idx] === '\\' && idx + 1 < line.length) {
				cleaned += line.slice(idx, idx + 2);
				idx += 2;
				continue;
			}
			if (line[idx] === '`') {
				let endTick = idx;
				while (endTick < line.length && line[endTick] === '`') endTick++;
				const tickLen = endTick - idx;
				let closeTick = endTick;
				let foundClose = -1;
				while (closeTick < line.length) {
					if (line[closeTick] !== '`') {
						closeTick++;
						continue;
					}
					let cEnd = closeTick;
					while (cEnd < line.length && line[cEnd] === '`') cEnd++;
					if (cEnd - closeTick === tickLen) {
						foundClose = closeTick;
						break;
					}
					closeTick = cEnd;
				}
				if (foundClose !== -1) {
					const interior = normalizeInlineCodeInterior(line.slice(endTick, foundClose));
					if (SIGNET_EXPR_RE.test(interior)) {
						return true;
					}
					cleaned += line.slice(idx, foundClose + tickLen);
					idx = foundClose + tickLen;
					continue;
				}
			}
			if (line[idx] === '%' && line[idx + 1] === '%') {
				const nextClose = line.indexOf('%%', idx + 2);
				if (nextClose !== -1) {
					idx = nextClose + 2;
					continue;
				}
			}
			cleaned += line[idx];
			idx++;
		}
		void cleaned;
		prevLineBlank = isBlank;
	}
	return false;
}

function walkNonDotFiles(absDir) {
	if (!fs.existsSync(absDir)) {
		return [];
	}
	/** @type {string[]} */
	const results = [];
	const visit = (curDir) => {
		const entries = fs.readdirSync(curDir, { withFileTypes: true });
		entries.sort((a, b) => a.name.localeCompare(b.name));
		for (const entry of entries) {
			if (entry.name.startsWith('.')) {
				continue;
			}
			const full = path.join(curDir, entry.name);
			if (entry.isDirectory()) {
				visit(full);
			} else if (entry.isFile()) {
				results.push(full);
			}
		}
	};
	visit(absDir);
	return results;
}

/**
 * Scans `docs/user/`, validates Diátaxis layout, case-insensitive path collisions,
 * and `◊Rhizome` `"001"` index isolation rules, and builds the typed probe input manifest.
 *
 * @param {string} [repoRoot]
 * @returns {{
 *   markdownEntries: import('../tests/obsidian/probes/user-docs-sync').UserDocsMarkdownEntry[];
 *   binaryEntries: import('../tests/obsidian/probes/user-docs-sync').UserDocsBinaryEntry[];
 * }}
 */
export function buildUserDocsManifest(repoRoot = defaultRepoRoot()) {
	const absRoot = path.resolve(repoRoot);
	const docsUserDir = path.join(absRoot, 'docs/user');
	if (!fs.existsSync(docsUserDir)) {
		throw new SyncUserDocsError(
			'MISSING_DOCS_DIR',
			`User documentation source directory not found: ${docsUserDir}`,
		);
	}

	/** @type {import('../tests/obsidian/probes/user-docs-sync').UserDocsMarkdownEntry[]} */
	const markdownEntries = [];
	/** @type {import('../tests/obsidian/probes/user-docs-sync').UserDocsBinaryEntry[]} */
	const binaryEntries = [];
	/** @type {Map<string, string>} */
	const sourceByLowerVaultPath = new Map();

	for (const absFile of walkNonDotFiles(docsUserDir)) {
		const relInsideDocsUser = path.relative(docsUserDir, absFile).split(path.sep).join('/');
		const sourceRelPath = `docs/user/${relInsideDocsUser}`;
		const { vaultPath, role } = mapDocsUserRelativePath(relInsideDocsUser);
		const lowerVaultPath = vaultPath.toLowerCase();
		const collidingSource = sourceByLowerVaultPath.get(lowerVaultPath);
		if (collidingSource !== undefined) {
			throw new SyncUserDocsError(
				'ASSET_PATH_COLLISION',
				`Case-insensitive vault path collision on "${vaultPath}" between "${collidingSource}" and "${sourceRelPath}".`,
			);
		}
		sourceByLowerVaultPath.set(lowerVaultPath, sourceRelPath);

		if (role === 'asset') {
			binaryEntries.push({
				sourceRelPath,
				vaultPath,
				bytesBase64: fs.readFileSync(absFile).toString('base64'),
			});
			continue;
		}

		const rawText = fs.readFileSync(absFile, 'utf8');
		const { rawYaml, body } = splitSourceMarkdownFrontmatter(rawText);
		const hasFlag001 = detectFrontmatterIsolationFlag001(rawYaml, sourceRelPath);
		const hasLiveInlineExpr = detectLiveHostInlineExpressions(body);

		if (role === 'prose') {
			if (!hasLiveInlineExpr && !hasFlag001) {
				throw new SyncUserDocsError(
					'MISSING_ISOLATION_FLAG',
					`Pure prose documentation page "${sourceRelPath}" must declare ◊Rhizome: {"001": "Do not index or query."} in YAML frontmatter so prose examples never pollute Documentation/Examples/ queries.`,
				);
			}
			if (hasLiveInlineExpr && hasFlag001) {
				throw new SyncUserDocsError(
					'CONFLICTING_ISOLATION_FLAG',
					`Documentation page "${sourceRelPath}" contains live host-note \`◊ ...\` inline expressions and must omit ◊Rhizome code "001" so InlineHostResolver evaluates this.`,
				);
			}
		} else if (role === 'example' && hasFlag001) {
			throw new SyncUserDocsError(
				'FORBIDDEN_EXAMPLE_ISOLATION_FLAG',
				`Sample dataset note "${sourceRelPath}" must NOT declare ◊Rhizome code "001" because Documentation/Examples/ notes must be indexed.`,
			);
		}

		markdownEntries.push({
			sourceRelPath,
			vaultPath,
			rawYaml,
			body,
			stampLine: formatSourceProvenanceStamp(sourceRelPath),
		});
	}

	return { markdownEntries, binaryEntries };
}

/**
 * Parses CLI arguments for `scripts/sync-user-docs.mjs`.
 *
 * @param {readonly string[]} argv
 * @returns {{ mode: 'help' } | { mode: 'sync' | 'check'; timeoutMs: number | undefined }}
 */
export function parseSyncDocsCliArgs(argv) {
	if (!Array.isArray(argv)) {
		throw new SyncUserDocsError('INVALID_ARGS', 'CLI arguments array is required.');
	}
	let mode = /** @type {'sync' | 'check'} */ ('sync');
	/** @type {number | undefined} */
	let timeoutMs;

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--help' || arg === '-h') {
			return { mode: 'help' };
		}
		if (arg === '--check') {
			mode = 'check';
		} else if (arg === '--timeout') {
			const rawTimeout = Number(argv[++i]);
			if (!Number.isFinite(rawTimeout) || rawTimeout <= 0) {
				throw new SyncUserDocsError(
					'INVALID_ARGS',
					'Expected a positive number of milliseconds after --timeout.',
				);
			}
			timeoutMs = Math.trunc(rawTimeout);
		} else {
			throw new SyncUserDocsError(
				'INVALID_ARGS',
				`Unknown option "${arg}". Run "node scripts/sync-user-docs.mjs --help" for usage.`,
			);
		}
	}
	return { mode, timeoutMs };
}

export function formatSyncDocsUsageText() {
	return [
		`Usage: node scripts/sync-user-docs.mjs [--check] [--timeout <ms>]`,
		``,
		`Idiomatic user-documentation sync pipeline targeting vault=${DEFAULT_VAULT}/Documentation/.`,
		``,
		`Options:`,
		`  (default)        Sync docs/user/ into Documentation/.`,
		`  --check          Read-only drift & isolation check (exits 1 if vault differs from repo).`,
		`  --timeout <ms>   Override probe timeout in milliseconds (default: ${DEFAULT_SYNC_TIMEOUT_MS}).`,
		`  -h, --help       Show this help text.`,
	].join('\n');
}

async function invokeChunkedUserDocsProbe(action, markdownEntries, binaryEntries, probeOpts) {
	const directPayload = { action, markdownEntries, binaryEntries };
	if (Buffer.byteLength(JSON.stringify(directPayload), 'utf8') <= MAX_PROBE_PAYLOAD_BYTES) {
		return runProbe('user-docs-sync', directPayload, probeOpts);
	}

	await runProbe('user-docs-sync', { action: 'stageReset' }, probeOpts);
	try {
		/** @type {import('../tests/obsidian/probes/user-docs-sync').UserDocsMarkdownEntry[]} */
		let mdBatch = [];
		let mdBatchBytes = 0;
		const flushMdBatch = async () => {
			if (mdBatch.length === 0) return;
			await runProbe(
				'user-docs-sync',
				{ action: 'stageAppend', markdownEntries: mdBatch },
				probeOpts,
			);
			mdBatch = [];
			mdBatchBytes = 0;
		};
		for (const md of markdownEntries) {
			const itemBytes = Buffer.byteLength(JSON.stringify(md), 'utf8');
			if (itemBytes > MAX_PROBE_PAYLOAD_BYTES) {
				await flushMdBatch();
				const totalLen = Math.max(1, md.body.length);
				for (let offset = 0; offset < totalLen; offset += MAX_MARKDOWN_SLICE_CHARS) {
					const bodySlice = md.body.slice(offset, offset + MAX_MARKDOWN_SLICE_CHARS);
					const done = offset + MAX_MARKDOWN_SLICE_CHARS >= md.body.length;
					await runProbe(
						'user-docs-sync',
						{
							action: 'stageMarkdownSlice',
							sourceRelPath: md.sourceRelPath,
							vaultPath: md.vaultPath,
							rawYaml: done ? md.rawYaml : null,
							stampLine: done ? md.stampLine : '',
							bodySlice,
							done,
						},
						probeOpts,
					);
				}
				continue;
			}
			if (mdBatch.length > 0 && mdBatchBytes + itemBytes > MAX_PROBE_PAYLOAD_BYTES) {
				await flushMdBatch();
			}
			mdBatch.push(md);
			mdBatchBytes += itemBytes;
		}
		await flushMdBatch();

		/** @type {import('../tests/obsidian/probes/user-docs-sync').UserDocsBinaryEntry[]} */
		let binBatch = [];
		let binBatchBytes = 0;
		const flushBinBatch = async () => {
			if (binBatch.length === 0) return;
			await runProbe(
				'user-docs-sync',
				{ action: 'stageAppend', binaryEntries: binBatch },
				probeOpts,
			);
			binBatch = [];
			binBatchBytes = 0;
		};

		for (const bin of binaryEntries) {
			if (bin.bytesBase64.length > MAX_BINARY_SLICE_BASE64_CHARS) {
				await flushBinBatch();
				for (
					let offset = 0;
					offset < bin.bytesBase64.length;
					offset += MAX_BINARY_SLICE_BASE64_CHARS
				) {
					const sliceBase64 = bin.bytesBase64.slice(
						offset,
						offset + MAX_BINARY_SLICE_BASE64_CHARS,
					);
					const done = offset + MAX_BINARY_SLICE_BASE64_CHARS >= bin.bytesBase64.length;
					await runProbe(
						'user-docs-sync',
						{
							action: 'stageBinarySlice',
							sourceRelPath: bin.sourceRelPath,
							vaultPath: bin.vaultPath,
							sliceBase64,
							done,
						},
						probeOpts,
					);
				}
				continue;
			}
			const itemBytes = Buffer.byteLength(JSON.stringify(bin), 'utf8');
			if (binBatch.length > 0 && binBatchBytes + itemBytes > MAX_PROBE_PAYLOAD_BYTES) {
				await flushBinBatch();
			}
			binBatch.push(bin);
			binBatchBytes += itemBytes;
		}
		await flushBinBatch();

		return await runProbe('user-docs-sync', { action, useStaged: true }, probeOpts);
	} catch (err) {
		await runProbe('user-docs-sync', { action: 'stageReset' }, probeOpts).catch(() => {});
		throw err;
	}
}

/**
 * Runs either `sync` (`apply`) or `--check` (`inspect`) against `obsidian-narradin` via `obsidian-ctl`.
 *
 * @param {{
 *   mode: 'sync' | 'check';
 *   repoRoot?: string;
 *   vault?: string;
 *   timeoutMs?: number;
 *   execFileImpl?: import('./obsidian-ctl.mjs').ExecFileLike;
 * }} options
 * @returns {Promise<import('../tests/obsidian/probes/user-docs-sync').UserDocsSyncOutput>}
 */
export async function executeUserDocsPipeline(options) {
	const repoRoot = path.resolve(options.repoRoot ?? defaultRepoRoot());
	const vault = options.vault ?? DEFAULT_VAULT;
	const timeoutMs = options.timeoutMs ?? DEFAULT_SYNC_TIMEOUT_MS;
	const { markdownEntries, binaryEntries } = buildUserDocsManifest(repoRoot);

	await ensureVaultReady({
		vault,
		...(options.execFileImpl !== undefined ? { execFileImpl: options.execFileImpl } : {}),
	});

	const envelope = await invokeChunkedUserDocsProbe(
		options.mode === 'check' ? 'inspect' : 'apply',
		markdownEntries,
		binaryEntries,
		{
			repoRoot,
			vault,
			timeoutMs,
			...(options.execFileImpl !== undefined ? { execFileImpl: options.execFileImpl } : {}),
		},
	);

	const errorsRes = await execObsidianCli(['dev:errors'], {
		vault,
		...(options.execFileImpl !== undefined ? { execFileImpl: options.execFileImpl } : {}),
	});
	if (!isCleanDevErrorsOutput(errorsRes.stdout)) {
		throw new SyncUserDocsError(
			'DEV_ERRORS_PRESENT',
			`obsidian dev:errors reported runtime errors during user-docs ${options.mode}:\n${errorsRes.stdout.trim()}`,
		);
	}

	return /** @type {import('../tests/obsidian/probes/user-docs-sync').UserDocsSyncOutput} */ (
		envelope.data
	);
}

/**
 * CLI entrypoint for `scripts/sync-user-docs.mjs`, returning `0` on success and `1` on drift or error.
 *
 * @param {readonly string[]} argv
 * @param {{
 *   repoRoot?: string;
 *   vault?: string;
 *   execFileImpl?: import('./obsidian-ctl.mjs').ExecFileLike;
 *   stdout?: (text: string) => void;
 *   stderr?: (text: string) => void;
 * }} [io]
 * @returns {Promise<number>}
 */
export async function runSyncUserDocsCli(argv, io = {}) {
	const writeOut = io.stdout ?? ((text) => process.stdout.write(text));
	const writeErr = io.stderr ?? ((text) => process.stderr.write(text));

	try {
		const parsed = parseSyncDocsCliArgs(argv);
		if (parsed.mode === 'help') {
			writeOut(`${formatSyncDocsUsageText()}\n`);
			return 0;
		}

		const data = await executeUserDocsPipeline({
			mode: parsed.mode,
			repoRoot: io.repoRoot,
			vault: io.vault,
			timeoutMs: parsed.timeoutMs,
			execFileImpl: io.execFileImpl,
		});

		if (!data.clean) {
			writeErr(
				`${JSON.stringify({ ok: false, error: { code: 'DOCS_DRIFT_DETECTED', message: `Detected ${data.drift.length} documentation drift issue(s) under Documentation/.` }, data }, null, 2)}\n`,
			);
			return 1;
		}

		writeOut(`${JSON.stringify({ ok: true, data }, null, 2)}\n`);
		return 0;
	} catch (err) {
		if (err instanceof SyncUserDocsError || err instanceof ObsidianCtlError) {
			writeErr(
				`${JSON.stringify({ ok: false, error: { code: err.code, message: err.message } }, null, 2)}\n`,
			);
			return 1;
		}
		const message = err instanceof Error ? err.message : String(err);
		writeErr(
			`${JSON.stringify({ ok: false, error: { code: 'SYNC_DOCS_ERROR', message } }, null, 2)}\n`,
		);
		return 1;
	}
}

const isDirectExecution =
	process.argv[1] !== undefined &&
	path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
	const exitCode = await runSyncUserDocsCli(process.argv.slice(2));
	process.exit(exitCode);
}
