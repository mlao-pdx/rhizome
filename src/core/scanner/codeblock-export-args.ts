import { XxHash64Accumulator } from '../hash/xxhash64';
import {
	formatCanonicalExportPath,
	parseExportPathString,
	RESERVED_NON_EXPORT_ROOTS,
	validateExportPath,
} from '../search/export-path-schema';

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

const IDENT_CONT_RE = /^[\p{L}\p{N}_-]/u;
const IDENT_SEG_RE = /^[\p{L}_][\p{L}\p{N}_-]*/u;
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

/**
 * Extracts `@import.<ExportPath>` references from an unquoted expression/query text slice.
 */
export function collectAtImportRefsInSlice(
	slice: string,
	baseLine: number,
	outMap: Map<string, ScannedImportPathRef>,
): void {
	if (!slice.includes('@import')) return;
	let quote: '"' | "'" | null = null;
	let escaped = false;

	const readQuoted = (pos: number): { val: string; end: number } | null => {
		const q = slice[pos]!;
		let k = pos + 1;
		let buf = '';
		while (k < slice.length) {
			const c = slice[k]!;
			if (c === '\r' || c === '\n') return null;
			if (c === '\\') {
				if (k + 1 >= slice.length) return null;
				const nx = slice[k + 1]!;
				buf += nx === 'n' ? '\n' : nx === 'r' ? '\r' : nx === 't' ? '\t' : nx;
				k += 2;
				continue;
			}
			if (c === q) return { val: buf, end: k + 1 };
			buf += c;
			k++;
		}
		return null;
	};

	for (let i = 0; i < slice.length; i++) {
		const ch = slice[i]!;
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
		if (ch !== '@' || !slice.startsWith('@import', i)) continue;
		const prev = i > 0 ? slice[i - 1]! : '';
		if (prev === '.' || IDENT_CONT_RE.test(prev)) continue;
		const after = i + 7;
		if (after < slice.length && IDENT_CONT_RE.test(slice[after]!)) continue;

		let cursor = after;
		const segs: string[] = [];
		while (cursor < slice.length) {
			const nx = slice[cursor]!;
			if (nx === '.' && slice[cursor + 1] !== '.') {
				const d = cursor + 1;
				if (d >= slice.length) break;
				if (slice[d] === '"' || slice[d] === "'") {
					const q = readQuoted(d);
					if (!q) break;
					segs.push(q.val);
					cursor = q.end;
					continue;
				}
				const m = IDENT_SEG_RE.exec(slice.slice(d));
				if (!m) break;
				segs.push(m[0]);
				cursor = d + m[0].length;
				continue;
			}
			if (nx === '[') {
				let p = cursor + 1;
				while (p < slice.length && (slice[p] === ' ' || slice[p] === '\t')) p++;
				if (p >= slice.length || (slice[p] !== '"' && slice[p] !== "'")) break;
				const q = readQuoted(p);
				if (!q) break;
				let cl = q.end;
				while (cl < slice.length && (slice[cl] === ' ' || slice[cl] === '\t')) cl++;
				if (slice[cl] !== ']') break;
				segs.push(q.val);
				cursor = cl + 1;
				continue;
			}
			break;
		}

		if (segs.length > 0 && validateExportPath(segs, 'import').ok) {
			const canonicalPath = formatCanonicalExportPath(segs);
			if (!outMap.has(canonicalPath)) {
				outMap.set(
					canonicalPath,
					Object.freeze({
						canonicalPath,
						segments: Object.freeze(segs),
						line: baseLine + countNewlinesBefore(slice, i),
					}),
				);
			}
			i = cursor - 1;
		}
	}
}
