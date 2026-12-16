import { findYamlFrontmatterEndLine } from '@core/templates/template-blocks';
import { ProbeError, type ProbeYamlBridge } from './probe-harness';

/** Markdown source entry prepared by `scripts/sync-user-docs.mjs` for `user-docs-sync`. */
export interface UserDocsMarkdownEntry {
	readonly sourceRelPath: string;
	readonly vaultPath: string;
	readonly rawYaml: string | null;
	readonly body: string;
	readonly stampLine: string;
}

/** Binary asset entry (`.svg`, `.png`, `.gif`, etc.) prepared for `user-docs-sync`. */
export interface UserDocsBinaryEntry {
	readonly sourceRelPath: string;
	readonly vaultPath: string;
	readonly bytesBase64: string;
}

/** Discriminated input payload accepted by the `user-docs-sync` probe. */
export type UserDocsSyncInput =
	| { readonly action: 'stageReset' }
	| {
			readonly action: 'stageAppend';
			readonly markdownEntries?: readonly UserDocsMarkdownEntry[] | undefined;
			readonly binaryEntries?: readonly UserDocsBinaryEntry[] | undefined;
	  }
	| {
			readonly action: 'stageBinarySlice';
			readonly sourceRelPath: string;
			readonly vaultPath: string;
			readonly sliceBase64: string;
			readonly done: boolean;
	  }
	| {
			readonly action: 'stageMarkdownSlice';
			readonly sourceRelPath: string;
			readonly vaultPath: string;
			readonly rawYaml: string | null;
			readonly stampLine: string;
			readonly bodySlice: string;
			readonly done: boolean;
	  }
	| {
			readonly action: 'inspect' | 'apply';
			readonly useStaged?: boolean | undefined;
			readonly markdownEntries?: readonly UserDocsMarkdownEntry[] | undefined;
			readonly binaryEntries?: readonly UserDocsBinaryEntry[] | undefined;
	  };

/** Acknowledgement returned when staging chunked `user-docs-sync` payloads on `app`. */
export interface UserDocsSyncStageAck {
	readonly action: 'stageReset' | 'stageAppend' | 'stageBinarySlice' | 'stageMarkdownSlice';
	readonly stagedMarkdownCount: number;
	readonly stagedBinaryCount: number;
}

/** Machine-readable drift classification emitted by `user-docs-sync`. */
export type UserDocsDriftKind =
	| 'missing-file'
	| 'orphan-file'
	| 'frontmatter-mismatch'
	| 'missing-stamp'
	| 'body-mismatch'
	| 'binary-mismatch'
	| 'type-collision'
	| 'settings-isolation';

/** Single drift finding reported by `user-docs-sync` during `inspect` (`--check`). */
export interface UserDocsDriftIssue {
	readonly kind: UserDocsDriftKind;
	readonly path: string;
	readonly detail: string;
}

/** Structured result returned by `user-docs-sync`. */
export interface UserDocsSyncOutput {
	readonly action: 'inspect' | 'apply';
	readonly clean: boolean;
	readonly drift: readonly UserDocsDriftIssue[];
	readonly createdPaths: readonly string[];
	readonly updatedPaths: readonly string[];
	readonly unchangedPaths: readonly string[];
	readonly renamedPaths: ReadonlyArray<{ readonly fromPath: string; readonly toPath: string }>;
	readonly trashedPaths: readonly string[];
	readonly settingsUpdated: boolean;
	readonly excludedFolders: readonly string[];
	readonly indexedDocPaths: readonly string[];
}

const ANY_PROVENANCE_STAMP_RE = /^%% GENERATED FROM [^\n]+ — edit in repository %%(?:\n|$)/;

/** Splits normalized Markdown into its optional leading YAML frontmatter slice and body slice. */
export function splitMarkdownFrontmatter(rawMarkdown: string): {
	readonly rawFrontmatterBlock: string | null;
	readonly rawYaml: string | null;
	readonly body: string;
} {
	const normalized = rawMarkdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
	const lines = normalized.split('\n');
	const endLine = findYamlFrontmatterEndLine((idx) => lines[idx] ?? '', lines.length);
	if (endLine === -1) {
		return {
			rawFrontmatterBlock: null,
			rawYaml: null,
			body: normalized,
		};
	}
	return {
		rawFrontmatterBlock: lines.slice(0, endLine + 1).join('\n'),
		rawYaml: lines.slice(1, endLine).join('\n'),
		body: lines.slice(endLine + 1).join('\n'),
	};
}

/** Normalizes an unstamped Markdown body for canonical comparison (preserving internal whitespace and escapes). */
export function normalizeCanonicalBody(rawBody: string): string {
	return rawBody.replace(/\r\n?/g, '\n').replace(/^\n+/, '').replace(/\s+$/, '');
}

/** Prepends `stampLine` onto `sourceBody` for writing to the vault via `Vault.process`. */
export function formatStampedBody(stampLine: string, sourceBody: string): string {
	const canonical = normalizeCanonicalBody(sourceBody);
	if (canonical.length === 0) {
		return `${stampLine}\n`;
	}
	return `${stampLine}\n\n${canonical}\n`;
}

/** Extracts the provenance stamp match state and unstamped canonical body from a vault Markdown body. */
export function extractVaultBodyAndStamp(
	vaultBody: string,
	expectedStampLine: string,
): {
	readonly hasExpectedStamp: boolean;
	readonly canonicalBody: string;
} {
	const afterLeading = vaultBody.replace(/\r\n?/g, '\n').replace(/^\n+/, '');
	if (afterLeading === expectedStampLine || afterLeading.startsWith(`${expectedStampLine}\n`)) {
		const rest = afterLeading.slice(expectedStampLine.length);
		return {
			hasExpectedStamp: true,
			canonicalBody: normalizeCanonicalBody(rest),
		};
	}
	return {
		hasExpectedStamp: false,
		canonicalBody: normalizeCanonicalBody(afterLeading),
	};
}

/** Strips any leading provenance stamp from `vaultBody` and returns the canonical unstamped body. */
export function stripAnyProvenanceStamp(vaultBody: string): string {
	const afterLeading = vaultBody.replace(/\r\n?/g, '\n').replace(/^\n+/, '');
	return normalizeCanonicalBody(afterLeading.replace(ANY_PROVENANCE_STAMP_RE, ''));
}

/** Parses `rawYaml` with `yamlBridge.parseYaml`, normalizing empty/null frontmatter to `{}`. */
export function parseFrontmatterRecord(
	yamlBridge: ProbeYamlBridge,
	rawYaml: string | null,
	label: string,
): Record<string, unknown> {
	if (rawYaml === null || rawYaml.trim().length === 0) {
		return {};
	}
	let parsed: unknown;
	try {
		parsed = yamlBridge.parseYaml(rawYaml);
	} catch (err) {
		const detail = err instanceof Error ? err.message : String(err);
		throw new ProbeError('INVALID_INPUT', `Invalid YAML frontmatter in "${label}": ${detail}`);
	}
	if (parsed === null || parsed === undefined) {
		return {};
	}
	if (typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new ProbeError(
			'INVALID_INPUT',
			`YAML frontmatter in "${label}" must evaluate to a key-value mapping.`,
		);
	}
	return parsed as Record<string, unknown>;
}

/** Canonicalizes a parsed YAML value with sorted object keys and preserved array order. */
export function canonicalizeYamlValue(value: unknown): unknown {
	if (value === undefined || value === null) {
		return null;
	}
	if (value instanceof Date) {
		return { __yamlDate: value.toISOString() };
	}
	if (typeof value === 'number') {
		return Object.is(value, -0) ? 0 : value;
	}
	if (Array.isArray(value)) {
		return value.map((item) => canonicalizeYamlValue(item));
	}
	if (typeof value === 'object') {
		const record = value as Record<string, unknown>;
		const out: Record<string, unknown> = {};
		for (const key of Object.keys(record).sort()) {
			if (record[key] !== undefined) {
				out[key] = canonicalizeYamlValue(record[key]);
			}
		}
		return out;
	}
	return value;
}

/** Deep-compares two frontmatter records semantically (independent of key order and YAML formatting). */
export function frontmatterRecordsEqual(
	a: Readonly<Record<string, unknown>>,
	b: Readonly<Record<string, unknown>>,
): boolean {
	return JSON.stringify(canonicalizeYamlValue(a)) === JSON.stringify(canonicalizeYamlValue(b));
}

/** Clones a JSON/YAML frontmatter value before mutating `FileManager.processFrontMatter` state. */
export function cloneFrontmatterValue(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map((item) => cloneFrontmatterValue(item));
	}
	if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			out[k] = cloneFrontmatterValue(v);
		}
		return out;
	}
	return value;
}

/** Decodes a Base64 string into a `Uint8Array` using Web-standard `atob`. */
export function decodeBase64Bytes(bytesBase64: string): Uint8Array {
	const bin = atob(bytesBase64);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) {
		out[i] = bin.charCodeAt(i);
	}
	return out;
}

/** Compares two `Uint8Array` buffers byte-for-byte. */
export function uint8ArraysEqual(a: Uint8Array, b: Uint8Array): boolean {
	if (a.byteLength !== b.byteLength) {
		return false;
	}
	for (let i = 0; i < a.byteLength; i++) {
		if (a[i] !== b[i]) {
			return false;
		}
	}
	return true;
}

/** Copies `bytes` into an exact-length `ArrayBuffer` suitable for `Vault.createBinary` / `modifyBinary`. */
export function toExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
	const buf = new ArrayBuffer(bytes.byteLength);
	new Uint8Array(buf).set(bytes);
	return buf;
}

/** Computes the target `excludedFolders` list ensuring `'Test'` is excluded and `'Documentation'` is indexed. */
export function computeDocsSyncExcludedFolders(current: readonly string[]): {
	readonly next: string[];
	readonly matches: boolean;
} {
	const next = current.filter((folder) => folder !== 'Documentation');
	if (!next.includes('Test')) {
		next.push('Test');
	}
	const matches =
		next.length === current.length && next.every((folder, idx) => folder === current[idx]);
	return { next, matches };
}

interface AppDocsStageBuffer {
	markdownEntries: UserDocsMarkdownEntry[];
	binaryEntries: UserDocsBinaryEntry[];
	partialBinarySlices: string[];
	partialMarkdownSlices: string[];
}

interface AppWithDocsStage {
	__rhizomeUserDocsStage?: AppDocsStageBuffer | undefined;
}

/** Applies a chunked staging action (`stageReset`, `stageAppend`, `stageBinarySlice`, `stageMarkdownSlice`) onto `app`. */
export function applyUserDocsStageAction(
	app: unknown,
	input: Extract<
		UserDocsSyncInput,
		{
			readonly action:
				'stageReset' | 'stageAppend' | 'stageBinarySlice' | 'stageMarkdownSlice';
		}
	>,
): UserDocsSyncStageAck {
	const host = app as AppWithDocsStage;
	if (input.action === 'stageReset' || !host.__rhizomeUserDocsStage) {
		host.__rhizomeUserDocsStage = {
			markdownEntries: [],
			binaryEntries: [],
			partialBinarySlices: [],
			partialMarkdownSlices: [],
		};
		if (input.action === 'stageReset') {
			return { action: 'stageReset', stagedMarkdownCount: 0, stagedBinaryCount: 0 };
		}
	}
	const buf = host.__rhizomeUserDocsStage;
	if (input.action === 'stageAppend') {
		if (input.markdownEntries) buf.markdownEntries.push(...input.markdownEntries);
		if (input.binaryEntries) buf.binaryEntries.push(...input.binaryEntries);
		return {
			action: 'stageAppend',
			stagedMarkdownCount: buf.markdownEntries.length,
			stagedBinaryCount: buf.binaryEntries.length,
		};
	}
	if (input.action === 'stageMarkdownSlice') {
		buf.partialMarkdownSlices.push(input.bodySlice);
		if (input.done) {
			const joinedBody = buf.partialMarkdownSlices.join('');
			buf.partialMarkdownSlices.length = 0;
			buf.markdownEntries.push({
				sourceRelPath: input.sourceRelPath,
				vaultPath: input.vaultPath,
				rawYaml: input.rawYaml,
				body: joinedBody,
				stampLine: input.stampLine,
			});
		}
		return {
			action: 'stageMarkdownSlice',
			stagedMarkdownCount: buf.markdownEntries.length,
			stagedBinaryCount: buf.binaryEntries.length,
		};
	}
	buf.partialBinarySlices.push(input.sliceBase64);
	if (input.done) {
		const joined = buf.partialBinarySlices.join('');
		buf.partialBinarySlices.length = 0;
		buf.binaryEntries.push({
			sourceRelPath: input.sourceRelPath,
			vaultPath: input.vaultPath,
			bytesBase64: joined,
		});
	}
	return {
		action: 'stageBinarySlice',
		stagedMarkdownCount: buf.markdownEntries.length,
		stagedBinaryCount: buf.binaryEntries.length,
	};
}

/** Consumes and clears any staged manifest buffer attached to `app`. */
export function consumeUserDocsStagedEntries(app: unknown): {
	readonly markdownEntries: readonly UserDocsMarkdownEntry[];
	readonly binaryEntries: readonly UserDocsBinaryEntry[];
} {
	const host = app as AppWithDocsStage;
	const staged = host.__rhizomeUserDocsStage;
	delete host.__rhizomeUserDocsStage;
	return {
		markdownEntries: staged?.markdownEntries ?? [],
		binaryEntries: staged?.binaryEntries ?? [],
	};
}
