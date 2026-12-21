/**
 * Canonical `<ExportPath>` encoding, parsing, prefix algebra, prototype-pollution guards,
 * and bounded OSA Damerau–Levenshtein (`<= 1`) helper (`Exports and Imports.md` §1.1–§1.3).
 */

export const UNSAFE_EXPORT_PATH_SEGMENTS: ReadonlySet<string> = new Set([
	'__proto__',
	'constructor',
	'prototype',
]);

export const RESERVED_NON_EXPORT_ROOTS: ReadonlySet<string> = new Set([
	'this',
	'query',
	'true',
	'false',
	'null',
	'nil',
	'empty',
	'blank',
	'as',
	'asc',
	'desc',
]);

const PLAIN_EXPORT_IDENT_RE = /^[\p{L}_][\p{L}\p{N}_]*(?:-+[\p{L}\p{N}_]+)*$/u;

/**
 * Formats `segments` into canonical display/key notation:
 * - `['project', 'finish']` -\> `'project.finish'`
 * - `['metrics', 'q1 pace']` -\> `'metrics["q1 pace"]'`
 */
export function formatCanonicalExportPath(segments: readonly string[]): string {
	if (segments.length === 0) return '';
	let out = '';
	for (let i = 0; i < segments.length; i++) {
		const seg = segments[i]!;
		const isPlain =
			PLAIN_EXPORT_IDENT_RE.test(seg) &&
			!UNSAFE_EXPORT_PATH_SEGMENTS.has(seg) &&
			(i > 0 || !RESERVED_NON_EXPORT_ROOTS.has(seg));
		if (i === 0) {
			out += isPlain ? seg : JSON.stringify(seg);
		} else if (isPlain) {
			out += `.${seg}`;
		} else {
			out += `[${JSON.stringify(seg)}]`;
		}
	}
	return out;
}

/**
 * Parses a canonical or user-authored `<ExportPath>` string (`project.finish`,
 * `metrics["q1 pace"]`, `metrics."q1 pace"`, `metrics['q1 pace']`) into segments.
 * Returns `null` if malformed or empty.
 */
export function parseExportPathString(raw: string): readonly string[] | null {
	const trimmed = raw.trim();
	if (trimmed.length === 0) return null;
	const segments: string[] = [];
	let i = 0;
	const len = trimmed.length;

	const readQuoted = (): string | null => {
		const quote = trimmed[i]!;
		if (quote !== '"' && quote !== "'") return null;
		i++;
		let buf = '';
		while (i < len) {
			const ch = trimmed[i]!;
			if (ch === '\r' || ch === '\n') return null;
			if (ch === '\\') {
				if (i + 1 >= len) return null;
				const next = trimmed[i + 1]!;
				if (next === 'n') buf += '\n';
				else if (next === 'r') buf += '\r';
				else if (next === 't') buf += '\t';
				else buf += next;
				i += 2;
				continue;
			}
			if (ch === quote) {
				i++;
				return buf;
			}
			buf += ch;
			i++;
		}
		return null;
	};

	const readBareIdent = (): string | null => {
		const m = /^[\p{L}_][\p{L}\p{N}_-]*/u.exec(trimmed.slice(i));
		if (!m) return null;
		i += m[0].length;
		return m[0];
	};

	const first = trimmed[i] === '"' || trimmed[i] === "'" ? readQuoted() : readBareIdent();
	if (first === null) return null;
	segments.push(first);

	while (i < len) {
		const ch = trimmed[i]!;
		if (ch === '.') {
			if (trimmed[i + 1] === '.') return null;
			i++;
			if (i >= len) return null;
			const sub = trimmed[i] === '"' || trimmed[i] === "'" ? readQuoted() : readBareIdent();
			if (sub === null) return null;
			segments.push(sub);
			continue;
		}
		if (ch === '[') {
			i++;
			while (i < len && (trimmed[i] === ' ' || trimmed[i] === '\t')) i++;
			if (i >= len) return null;
			const q = readQuoted();
			if (q === null) return null;
			while (i < len && (trimmed[i] === ' ' || trimmed[i] === '\t')) i++;
			if (trimmed[i] !== ']') return null;
			i++;
			segments.push(q);
			continue;
		}
		return null;
	}

	return Object.freeze(segments);
}

/**
 * Returns `true` iff `prefix` is a strict ancestor prefix of `candidate`.
 */
export function isStrictExportPathPrefix(
	prefix: readonly string[],
	candidate: readonly string[],
): boolean {
	if (prefix.length === 0 || prefix.length >= candidate.length) return false;
	for (let i = 0; i < prefix.length; i++) {
		if (prefix[i] !== candidate[i]) return false;
	}
	return true;
}

/**
 * Optimal String Alignment (OSA Damerau–Levenshtein) distance bounded at `<= 1`:
 * returns `0` when identical, `1` on a single insertion, deletion, substitution, or
 * adjacent transposition, and `2` otherwise.
 */
export function osaDistanceMax1(a: string, b: string): 0 | 1 | 2 {
	if (a === b) return 0;
	const la = a.length;
	const lb = b.length;
	if (Math.abs(la - lb) > 1) return 2;

	let i = 0;
	while (i < la && i < lb && a.charCodeAt(i) === b.charCodeAt(i)) {
		i++;
	}
	if (la === lb) {
		if (
			i + 1 < la &&
			a.charCodeAt(i) === b.charCodeAt(i + 1) &&
			a.charCodeAt(i + 1) === b.charCodeAt(i)
		) {
			return a.slice(i + 2) === b.slice(i + 2) ? 1 : 2;
		}
		return a.slice(i + 1) === b.slice(i + 1) ? 1 : 2;
	}
	return la < lb
		? a.slice(i) === b.slice(i + 1)
			? 1
			: 2
		: a.slice(i + 1) === b.slice(i)
			? 1
			: 2;
}

export function findSingleDistanceCandidate(
	input: string,
	candidates: readonly string[],
): string | null {
	let match: string | null = null;
	for (const candidate of candidates) {
		if (osaDistanceMax1(input, candidate) === 1) {
			if (match !== null) return null;
			match = candidate;
		}
	}
	return match;
}
