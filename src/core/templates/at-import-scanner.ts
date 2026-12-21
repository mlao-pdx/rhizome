import { matchExpressionStartRegexLength } from './liquid-4vl-tokens';

export interface ScannedAtExportHit {
	readonly startOffset: number;
	readonly endOffset: number;
}

export interface ScannedAtImportHit {
	readonly atStartOffset: number;
	readonly pathStartOffset: number;
	readonly pathEndOffset: number;
	readonly segments: readonly string[];
	readonly rawPath: string;
}

const IDENT_CONT_RE = /^[\p{L}\p{N}_-]/u;
const IDENT_SEG_RE = /^[\p{L}_][\p{L}\p{N}_-]*/u;

function readQuotedSegmentAt(
	text: string,
	pos: number,
): { readonly value: string; readonly end: number } | null {
	const quote = text[pos];
	if (quote !== '"' && quote !== "'") return null;
	let i = pos + 1;
	let buf = '';
	while (i < text.length) {
		const ch = text[i]!;
		if (ch === '\r' || ch === '\n') return null;
		if (ch === '\\') {
			if (i + 1 >= text.length) return null;
			const next = text[i + 1]!;
			buf += next === 'n' ? '\n' : next === 'r' ? '\r' : next === 't' ? '\t' : next;
			i += 2;
			continue;
		}
		if (ch === quote) return { value: buf, end: i + 1 };
		buf += ch;
		i++;
	}
	return null;
}

/**
 * Scans an unquoted expression slice for `@export` occurrences and static `@import.<ExportPath>`
 * chains, skipping string literals and contextual `/regex/` literals.
 */
export function scanExpressionAtImportAndExport(expr: string): {
	readonly exports: readonly ScannedAtExportHit[];
	readonly imports: readonly ScannedAtImportHit[];
} {
	const exports: ScannedAtExportHit[] = [];
	const imports: ScannedAtImportHit[] = [];
	let quote: '"' | "'" | null = null;
	let escaped = false;

	for (let i = 0; i < expr.length; i++) {
		const ch = expr[i]!;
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
		if (ch === '/') {
			const rxLen = matchExpressionStartRegexLength(expr, i);
			if (rxLen > 0) {
				i += rxLen - 1;
				continue;
			}
		}
		if (ch !== '@') continue;
		const prev = i > 0 ? expr[i - 1]! : '';
		if (prev === '.' || IDENT_CONT_RE.test(prev)) continue;

		if (expr.startsWith('@export', i)) {
			const after = i + 7;
			if (after >= expr.length || !IDENT_CONT_RE.test(expr[after]!)) {
				let end = after;
				while (end < expr.length && /[\p{L}\p{N}_.[\]"'-]/u.test(expr[end]!)) end++;
				exports.push({ startOffset: i, endOffset: Math.max(after, end) });
				i = Math.max(after, end) - 1;
				continue;
			}
		}

		if (expr.startsWith('@import', i)) {
			const after = i + 7;
			if (after < expr.length && IDENT_CONT_RE.test(expr[after]!)) continue;
			let cursor = after;
			let pathStart = -1;
			const segments: string[] = [];

			while (cursor < expr.length) {
				const nextCh = expr[cursor]!;
				if (nextCh === '.' && expr[cursor + 1] !== '.') {
					const dotAfter = cursor + 1;
					if (dotAfter >= expr.length) break;
					if (expr[dotAfter] === '"' || expr[dotAfter] === "'") {
						const q = readQuotedSegmentAt(expr, dotAfter);
						if (!q) break;
						if (pathStart === -1) pathStart = dotAfter;
						segments.push(q.value);
						cursor = q.end;
						continue;
					}
					const idMatch = IDENT_SEG_RE.exec(expr.slice(dotAfter));
					if (!idMatch) break;
					if (pathStart === -1) pathStart = dotAfter;
					segments.push(idMatch[0]);
					cursor = dotAfter + idMatch[0].length;
					continue;
				}
				if (nextCh === '[') {
					let p = cursor + 1;
					while (p < expr.length && (expr[p] === ' ' || expr[p] === '\t')) p++;
					const q = p < expr.length ? readQuotedSegmentAt(expr, p) : null;
					if (!q) break;
					let close = q.end;
					while (close < expr.length && (expr[close] === ' ' || expr[close] === '\t'))
						close++;
					if (expr[close] !== ']') break;
					if (pathStart === -1) pathStart = cursor;
					segments.push(q.value);
					cursor = close + 1;
					continue;
				}
				break;
			}

			if (segments.length > 0 && pathStart !== -1) {
				imports.push(
					Object.freeze({
						atStartOffset: i,
						pathStartOffset: pathStart,
						pathEndOffset: cursor,
						segments: Object.freeze(segments),
						rawPath: expr.slice(pathStart, cursor),
					}),
				);
				i = cursor - 1;
			}
		}
	}

	return { exports, imports };
}
