import { formatCanonicalExportPath, validateExportPath } from '../search/export-path-schema';
import { countNewlinesBefore, type ScannedImportPathRef } from './codeblock-export-args';

const IDENT_CONT_RE = /^[\p{L}\p{N}_-]/u;
const IDENT_SEG_STICKY_RE = /[\p{L}_][\p{L}\p{N}_-]*/uy;
const TYPOGRAPHY_PIPE_STICKY_RE = /\|[ \t]*typography(?![\p{L}\p{N}_-])/uy;
const RHIZOME_TYPOGRAPHY_SEGMENTS: readonly string[] = Object.freeze(['rhizome', 'typography']);

/**
 * Extracts `@import.<ExportPath>` references and (when `allowFilters !== false`) implicit
 * `| typography` house-style dependencies (`['rhizome', 'typography']`) from an expression/tag slice,
 * ignoring `'...'` and `"..."` string literals.
 */
export function collectAtImportRefsInSlice(
	slice: string,
	baseLine: number,
	outMap: Map<string, ScannedImportPathRef>,
	allowFilters = true,
): void {
	const hasAtImport = slice.includes('@import');
	const hasTypography = allowFilters && slice.includes('typography');
	if (!hasAtImport && !hasTypography) return;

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
		if (
			hasTypography &&
			ch === '|' &&
			slice[i + 1] !== '|' &&
			(i === 0 || (slice[i - 1] !== '|' && slice[i - 1] !== '\\'))
		) {
			TYPOGRAPHY_PIPE_STICKY_RE.lastIndex = i;
			if (TYPOGRAPHY_PIPE_STICKY_RE.test(slice)) {
				if (!outMap.has('rhizome.typography')) {
					outMap.set(
						'rhizome.typography',
						Object.freeze({
							canonicalPath: 'rhizome.typography',
							segments: RHIZOME_TYPOGRAPHY_SEGMENTS,
							line: baseLine + countNewlinesBefore(slice, i),
						}),
					);
				}
				continue;
			}
		}
		if (!hasAtImport || ch !== '@' || !slice.startsWith('@import', i)) continue;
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
				IDENT_SEG_STICKY_RE.lastIndex = d;
				const m = IDENT_SEG_STICKY_RE.exec(slice);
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
