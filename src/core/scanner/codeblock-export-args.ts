import { XxHash64Accumulator } from '../hash/xxhash64';
import { parseExportPathString, RESERVED_NON_EXPORT_ROOTS } from '../search/export-path-schema';
import { collectAtImportRefsInSlice } from './codeblock-import-refs';

export { collectAtImportRefsInSlice };

export interface ScannedExportPathDecl {
	readonly canonicalPath: string;
	readonly segments: readonly string[];
	readonly line: number;
}

export interface ScannedImportPathRef {
	readonly canonicalPath: string;
	readonly segments: readonly string[];
	readonly line: number;
}

export interface ScannedExportedCodeblock {
	readonly blockOrdinal: number;
	readonly startLine: number;
	readonly source: string;
	readonly sourceHash: string;
	readonly exports: readonly ScannedExportPathDecl[];
	readonly imports: readonly ScannedImportPathRef[];
	readonly usesTreeOrder: boolean;
	readonly usesProse: boolean;
	readonly usesMentions: boolean;
}

export const EMPTY_EXPORTED_CODEBLOCKS: readonly ScannedExportedCodeblock[] = Object.freeze([]);

const TOP_LEVEL_WORD_BIN_OP_RE =
	/^(?:and|or|in\??|\?in|contains\??|\?contains|overlaps\??|\?overlaps|matches|\?matches|is)$/i;

const isScannerWs = (c: string | undefined): boolean =>
	c === ' ' || c === '\t' || c === '\n' || c === '\r';

const hashAcc = new XxHash64Accumulator();

export function hashExportCodeblockSource(source: string): string {
	hashAcc.reset();
	hashAcc.updateString(source);
	return hashAcc.digest().hex;
}

export function digestExportedCodeblocks(blocks: readonly ScannedExportedCodeblock[]): string {
	if (blocks.length === 0) return '0';
	hashAcc.reset();
	for (const b of blocks) {
		hashAcc.updateNumber(b.blockOrdinal);
		hashAcc.updateNumber(b.startLine);
		hashAcc.updateString(b.sourceHash);
	}
	return hashAcc.digest().hex;
}

export function countNewlinesBefore(text: string, offset: number): number {
	let n = 0;
	const end = Math.min(text.length, offset);
	for (let i = 0; i < end; i++) {
		if (text.charCodeAt(i) === 10) n++;
	}
	return n;
}

export function splitScannerTopLevelItems(rawArgs: string): readonly string[] {
	const items: string[] = [];
	let quote: '"' | "'" | null = null;
	let escaped = false;
	let parenDepth = 0;
	let bracketDepth = 0;
	let inTilde = false;
	let start = 0;

	for (let i = 0; i < rawArgs.length; i++) {
		const ch = rawArgs[i]!;
		if (quote !== null) {
			if (escaped) escaped = false;
			else if (ch === '\\') escaped = true;
			else if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === '~' && rawArgs[i + 1] !== '~' && (i === 0 || rawArgs[i - 1] !== '~')) {
			inTilde = !inTilde;
			continue;
		}
		if (inTilde) continue;
		if (ch === '(') parenDepth++;
		else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
		else if (ch === '[') bracketDepth++;
		else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
		else if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
			items.push(rawArgs.slice(start, i));
			start = i + 1;
		}
	}
	items.push(rawArgs.slice(start));
	return items;
}

export function parseExportArgsStatic(rawArgs: string): readonly string[] | null {
	const trimmed = rawArgs.trim();
	if (trimmed.length === 0) return null;

	let quote: '"' | "'" | null = null;
	let escaped = false;
	let parenDepth = 0;
	let bracketDepth = 0;
	let inTilde = false;
	let asKeywordIdx = -1;
	let lastTopOpIdx = -1;

	for (let i = 0; i < trimmed.length; i++) {
		const ch = trimmed[i]!;
		if (quote !== null) {
			if (escaped) escaped = false;
			else if (ch === '\\') escaped = true;
			else if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === '~' && trimmed[i + 1] !== '~' && (i === 0 || trimmed[i - 1] !== '~')) {
			inTilde = !inTilde;
			continue;
		}
		if (inTilde) continue;
		if (ch === '(') parenDepth++;
		else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
		else if (ch === '[') bracketDepth++;
		else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
		else if (parenDepth === 0 && bracketDepth === 0) {
			if (ch === '|' || ch === '=' || ch === '<' || ch === '>' || ch === '!' || ch === '*') {
				lastTopOpIdx = i;
			} else if (
				(ch === '+' || ch === '-' || ch === '/' || ch === '%') &&
				i > 0 &&
				isScannerWs(trimmed[i - 1]) &&
				isScannerWs(trimmed[i + 1])
			) {
				lastTopOpIdx = i;
			} else if (ch === 'a' && trimmed[i + 1] === 's') {
				const beforeOk = i === 0 || isScannerWs(trimmed[i - 1]);
				const afterOk = i + 2 < trimmed.length && isScannerWs(trimmed[i + 2]);
				if (beforeOk && afterOk) {
					asKeywordIdx = i;
					continue;
				}
			}
			if (i > 0 && isScannerWs(trimmed[i - 1])) {
				let end = i;
				while (end < trimmed.length && !isScannerWs(trimmed[end]) && trimmed[end] !== '(') {
					end++;
				}
				if (
					end > i &&
					isScannerWs(trimmed[end]) &&
					TOP_LEVEL_WORD_BIN_OP_RE.test(trimmed.slice(i, end))
				) {
					lastTopOpIdx = i;
				}
			}
		}
	}

	if (quote !== null || inTilde || parenDepth !== 0 || bracketDepth !== 0) {
		return null;
	}

	if (asKeywordIdx !== -1) {
		if (lastTopOpIdx !== -1 && lastTopOpIdx < asKeywordIdx) return null;
		const exprBefore = trimmed.slice(0, asKeywordIdx).trim();
		if (exprBefore.length === 0) return null;
		return parseExportPathString(trimmed.slice(asKeywordIdx + 2).trim());
	}
	if (lastTopOpIdx !== -1) {
		return null;
	}
	const pathCandidate =
		trimmed.startsWith('.') && trimmed.length > 1
			? trimmed[1] === '"' || trimmed[1] === "'"
				? `[${trimmed.slice(1)}]`
				: trimmed.slice(1)
			: trimmed;
	const omittedSegs = parseExportPathString(pathCandidate);
	if (omittedSegs !== null && omittedSegs.length > 0) {
		const leaf = omittedSegs[omittedSegs.length - 1]!;
		if (
			!/^\d+$/.test(leaf) &&
			!RESERVED_NON_EXPORT_ROOTS.has(leaf) &&
			(omittedSegs.length > 1 || !RESERVED_NON_EXPORT_ROOTS.has(omittedSegs[0]!))
		) {
			return Object.freeze([leaf]);
		}
	}
	return null;
}

export function parseImportArgsStatic(rawArgs: string): readonly string[] | null {
	const trimmed = rawArgs.trim();
	if (trimmed.length === 0) return null;
	let quote: '"' | "'" | null = null;
	let escaped = false;
	let bracketDepth = 0;
	let asKeywordIdx = -1;
	for (let i = 0; i < trimmed.length; i++) {
		const ch = trimmed[i]!;
		if (quote !== null) {
			if (escaped) escaped = false;
			else if (ch === '\\') escaped = true;
			else if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === '[') bracketDepth++;
		else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
		else if (
			bracketDepth === 0 &&
			(ch === 'a' || ch === 'A') &&
			(trimmed[i + 1] === 's' || trimmed[i + 1] === 'S') &&
			i > 0 &&
			/\s/.test(trimmed[i - 1]!) &&
			i + 2 < trimmed.length &&
			/\s/.test(trimmed[i + 2]!)
		) {
			asKeywordIdx = i;
		}
	}
	const pathPart = asKeywordIdx !== -1 ? trimmed.slice(0, asKeywordIdx).trim() : trimmed;
	return parseExportPathString(pathPart);
}
