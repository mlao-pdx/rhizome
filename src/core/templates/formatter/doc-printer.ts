import { parseClassifierAst, type ClassifierExpr } from '@core/scanner/classifier';
import { evalQuotedToken, type QuotedToken } from 'liquidjs';
import { decodeQuotedString } from '@core/search';

/**
 * Wadler–Lindig pretty-printer IR operating over deterministic `2`-space indentation and
 * a fixed `70`-column print width (`RHIZOME_FORMAT_PRINT_WIDTH`).
 */
export type FormatDoc =
	| string
	| { readonly kind: 'concat'; readonly parts: readonly FormatDoc[] }
	| { readonly kind: 'indent'; readonly spaces: number; readonly content: FormatDoc }
	| { readonly kind: 'group'; readonly content: FormatDoc; readonly forceBreak?: boolean }
	| { readonly kind: 'ifBreak'; readonly breakDoc: FormatDoc; readonly flatDoc: FormatDoc }
	| { readonly kind: 'line' }
	| { readonly kind: 'softline' }
	| { readonly kind: 'hardline' };

export const DOC_LINE: FormatDoc = Object.freeze({ kind: 'line' });
export const DOC_SOFTLINE: FormatDoc = Object.freeze({ kind: 'softline' });
export const DOC_HARDLINE: FormatDoc = Object.freeze({ kind: 'hardline' });

export function docConcat(parts: readonly FormatDoc[]): FormatDoc {
	const flat: FormatDoc[] = [];
	for (const p of parts) {
		if (p === '') continue;
		if (typeof p !== 'string' && p.kind === 'concat') {
			for (const sub of p.parts) {
				if (sub !== '') flat.push(sub);
			}
		} else {
			flat.push(p);
		}
	}
	if (flat.length === 0) return '';
	if (flat.length === 1) return flat[0]!;
	return { kind: 'concat', parts: flat };
}

export function docIndent(content: FormatDoc, spaces = 2): FormatDoc {
	return content === '' ? '' : { kind: 'indent', spaces, content };
}

export function docGroup(content: FormatDoc, forceBreak = false): FormatDoc {
	return { kind: 'group', content, ...(forceBreak ? { forceBreak: true } : {}) };
}

export function docJoin(sep: FormatDoc, items: readonly FormatDoc[]): FormatDoc {
	if (items.length === 0) return '';
	const parts: FormatDoc[] = [items[0]!];
	for (let i = 1; i < items.length; i++) {
		parts.push(sep, items[i]!);
	}
	return docConcat(parts);
}

type PrintMode = 'flat' | 'break';

interface PrintCmd {
	readonly indent: number;
	readonly mode: PrintMode;
	readonly doc: FormatDoc;
}

function docFits(remaining: number, stack: readonly PrintCmd[]): boolean {
	let rem = remaining;
	const work: PrintCmd[] = [...stack];
	while (rem >= 0 && work.length > 0) {
		const cmd = work.pop()!;
		const { indent, mode, doc } = cmd;
		if (typeof doc === 'string') {
			if (doc.includes('\n')) return false;
			rem -= doc.length;
			continue;
		}
		switch (doc.kind) {
			case 'concat':
				for (let i = doc.parts.length - 1; i >= 0; i--) {
					work.push({ indent, mode, doc: doc.parts[i]! });
				}
				break;
			case 'indent':
				work.push({ indent: indent + doc.spaces, mode, doc: doc.content });
				break;
			case 'group':
				if (doc.forceBreak) return false;
				work.push({ indent, mode: 'flat', doc: doc.content });
				break;
			case 'ifBreak':
				work.push({
					indent,
					mode,
					doc: mode === 'break' ? doc.breakDoc : doc.flatDoc,
				});
				break;
			case 'line':
				if (mode === 'flat') rem -= 1;
				else return true;
				break;
			case 'softline':
				if (mode !== 'flat') return true;
				break;
			case 'hardline':
				return false;
		}
	}
	return rem >= 0;
}

/**
 * Renders `doc` into a string starting at `initialColumn` and `baseIndent` spaces against `printWidth`.
 */
export function printFormatDoc(
	doc: FormatDoc,
	printWidth = 70,
	baseIndent = 0,
	initialColumn = baseIndent,
): string {
	let out = '';
	let col = initialColumn;
	const stack: PrintCmd[] = [{ indent: baseIndent, mode: 'break', doc }];

	while (stack.length > 0) {
		const { indent, mode, doc: cur } = stack.pop()!;
		if (typeof cur === 'string') {
			out += cur;
			const lastNl = cur.lastIndexOf('\n');
			col = lastNl === -1 ? col + cur.length : cur.length - lastNl - 1;
			continue;
		}
		switch (cur.kind) {
			case 'concat':
				for (let i = cur.parts.length - 1; i >= 0; i--) {
					stack.push({ indent, mode, doc: cur.parts[i]! });
				}
				break;
			case 'indent':
				stack.push({ indent: indent + cur.spaces, mode, doc: cur.content });
				break;
			case 'group': {
				if (!cur.forceBreak) {
					const probe: PrintCmd[] = [
						...stack,
						{ indent, mode: 'flat', doc: cur.content },
					];
					if (docFits(printWidth - col, probe)) {
						stack.push({ indent, mode: 'flat', doc: cur.content });
						break;
					}
				}
				stack.push({ indent, mode: 'break', doc: cur.content });
				break;
			}
			case 'ifBreak':
				stack.push({
					indent,
					mode,
					doc: mode === 'break' ? cur.breakDoc : cur.flatDoc,
				});
				break;
			case 'line':
				if (mode === 'flat') {
					out += ' ';
					col += 1;
				} else {
					out += `\n${' '.repeat(indent)}`;
					col = indent;
				}
				break;
			case 'softline':
				if (mode === 'break') {
					out += `\n${' '.repeat(indent)}`;
					col = indent;
				}
				break;
			case 'hardline':
				out += `\n${' '.repeat(indent)}`;
				col = indent;
				break;
		}
	}
	// Strip trailing spaces on blank lines emitted by consecutive `DOC_HARDLINE`s inside indented blocks
	return out.replace(/[ ]+(?=\n)/g, '');
}

/**
 * Formats a decoded string value using smart double quotes (`"..."`), falling back to single
 * quotes (`'...'`) strictly when `decoded` contains `"` and zero `'` characters, and preserving
 * literal control-escape clarity.
 */
export function formatCanonicalStringValue(decoded: string): string {
	const preferSingle = decoded.includes('"') && !decoded.includes("'");
	const quote = preferSingle ? "'" : '"';
	let body = '';
	for (let i = 0; i < decoded.length; i++) {
		const ch = decoded[i]!;
		if (ch === '\\') body += '\\\\';
		else if (ch === quote) body += `\\${quote}`;
		else if (ch === '\n') body += '\\n';
		else if (ch === '\r') body += '\\r';
		else if (ch === '\t') body += '\\t';
		else body += ch;
	}
	return `${quote}${body}${quote}`;
}

export function formatLiquidQuotedToken(tok: QuotedToken): string {
	const raw = tok.getText();
	if (/\\u[0-9a-fA-F]{4}/.test(raw)) {
		return raw;
	}
	return formatCanonicalStringValue(evalQuotedToken(tok));
}

export function formatQueryQuotedLiteral(rawLiteral: string): string {
	if (/\\u[0-9a-fA-F]{4}/.test(rawLiteral)) {
		return rawLiteral;
	}
	return formatCanonicalStringValue(decodeQuotedString(rawLiteral));
}

function escapeClassifierWord(text: string): string {
	let out = '';
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		if (ch === '\\' || ch === '(' || ch === ')' || ch === '>' || ch === '|') {
			out += `\\${ch}`;
		} else {
			out += ch;
		}
	}
	return out;
}

function printClassifierExpr(expr: ClassifierExpr): string {
	switch (expr.type) {
		case 'word':
			return expr.isWildcard ? '*' : escapeClassifierWord(expr.text);
		case 'concat':
			return expr.parts
				.map((part) =>
					part.type === 'word'
						? printClassifierExpr(part)
						: `(${printClassifierExpr(part)})`,
				)
				.join('');
		case 'context':
			return expr.parts
				.map((part) =>
					part.type === 'alt'
						? `(${printClassifierExpr(part)})`
						: printClassifierExpr(part),
				)
				.join(' > ');
		case 'alt':
			return expr.parts.map(printClassifierExpr).join(' | ');
	}
}

/**
 * Formats the interior of a `.(Classifier)` selector canonically (`Frodo > Act 1`).
 */
export function formatCanonicalClassifierInner(rawInner: string): string {
	const normalized = rawInner.replace(/[\r\n\t]+/g, ' ').trim();
	const parsed = parseClassifierAst(normalized, { allowWildcard: true });
	if (!parsed.ok) return normalized;
	return printClassifierExpr(parsed.ast);
}

/**
 * Computes the leading whitespace indent (`0`-based spaces) of the line containing `offset` in `text`.
 */
export function lineLeadingIndentSpaces(text: string, offset: number): number {
	let lineStart = text.lastIndexOf('\n', Math.max(0, offset - 1));
	lineStart = lineStart === -1 ? 0 : lineStart + 1;
	let spaces = 0;
	for (let i = lineStart; i < offset; i++) {
		const ch = text[i];
		if (ch === ' ') spaces += 1;
		else if (ch === '\t') spaces += 2;
		else break;
	}
	return spaces;
}
