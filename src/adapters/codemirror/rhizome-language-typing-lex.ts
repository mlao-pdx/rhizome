import type { EditorState, Text } from '@codemirror/state';
import { resolveEditorZone, type ResolvedEditorZone } from './rhizome-editor-zone';
import {
	getCachedClassifiedMarkdownLines,
	getCachedInlineEditorDoc,
	isRangeExcludedForProseInline,
} from './rhizome-inline-doc-cache';
import type { TypingEditSpec } from './rhizome-language-typing-aids';

interface ActiveLexState {
	readonly inQuote: '"' | "'" | null;
	readonly inRegex: boolean;
	readonly inTilde: boolean;
	readonly openParens: number;
}

export const REGEX_PRECEDER_RE =
	/(?:\?matches|\bnot\s+matches|\bmatches|\bexclude\s*:\s*(?:\[[^\]]*)?)\s*$/;
export const SCALAR_EXPR_START_RE =
	/(?:^|\{\{-?|\{%-?\s*(?:if|elsif|echo|assign|mock|export|return|heading|callout)\b|^\s*(?:if|elsif|echo|assign|mock|export|return|heading|callout)\b|[([,:\u25CA]|\.\.|(?:\?==\??|==\?|\?!=\??|!=\?|\?<=\??|<=\?|\?>=\??|>=\?|\?<\??|<\?|\?>\??|>\?|==|!=|<=|>=|<|>|[+\-*/])|\b(?:and|or|not|in|contains|overlaps))\s*$/;

const IDENT_CONT_RE = /[a-zA-Z0-9_-]/;
const IDENT_START_RE = /[a-zA-Z_]/;
const DOT_BOUNDARY_CHARS: ReadonlySet<string> = new Set([
	' ',
	'\t',
	'\n',
	'\r',
	'(',
	'[',
	',',
	':',
	'+',
	'-',
	'*',
	'/',
	'=',
	'<',
	'>',
	'?',
	'!',
	'|',
	'{',
	'\u25CA',
]);

/**
 * Linear O(N) backward check for property-path dot prefixes (`.`, `this.`, `@item.`, `query.q.`)
 * without nested regex quantifiers (`#2` ReDoS prevention).
 */
export function isAtPropertyDotPrefix(exprSlice: string): boolean {
	if (!exprSlice.endsWith('.')) return false;
	if (exprSlice.endsWith('..')) return false;

	let pos = exprSlice.length - 1;
	while (pos > 0) {
		const segEnd = pos;
		let i = segEnd - 1;
		while (i >= 0 && IDENT_CONT_RE.test(exprSlice[i]!)) {
			i--;
		}
		if (i === segEnd - 1) {
			break;
		}
		if (!IDENT_START_RE.test(exprSlice[i + 1]!)) {
			return false;
		}
		if (i >= 0 && exprSlice[i] === '@') {
			pos = i;
			break;
		}
		if (i >= 0 && exprSlice[i] === '.') {
			if (i >= 1 && exprSlice[i - 1] === '.') {
				pos = i + 1;
				break;
			}
			pos = i;
			continue;
		}
		pos = i + 1;
		break;
	}

	if (pos === 0) return true;
	if (pos >= 2 && exprSlice.slice(pos - 2, pos) === '..') return true;
	return DOT_BOUNDARY_CHARS.has(exprSlice[pos - 1]!);
}

export function scanActiveExprLexState(exprSlice: string): ActiveLexState {
	let inQuote: '"' | "'" | null = null;
	let inRegex = false;
	let inTilde = false;
	let openParens = 0;
	for (let i = 0; i < exprSlice.length; i++) {
		const ch = exprSlice[i]!;
		if (inQuote !== null) {
			if (ch === '\\') i++;
			else if (ch === inQuote) inQuote = null;
			continue;
		}
		if (inRegex) {
			if (ch === '\\') i++;
			else if (ch === '/') inRegex = false;
			continue;
		}
		if (ch === '"' || ch === "'") inQuote = ch;
		else if (ch === '~') inTilde = !inTilde;
		else if (ch === '/' && REGEX_PRECEDER_RE.test(exprSlice.slice(Math.max(0, i - 128), i))) {
			inRegex = true;
		} else if (ch === '(') openParens++;
		else if (ch === ')' && openParens > 0) openParens--;
	}
	return { inQuote, inRegex, inTilde, openParens };
}

export function getExprBeforeCursor(
	doc: Text,
	pos: number,
	resolved: ResolvedEditorZone,
): string | null {
	if (resolved.zone === 'template-outer' && resolved.delimiter !== null) {
		return doc.sliceString(resolved.delimiter.from, pos);
	}
	if (resolved.zone === 'rhizome-script') {
		return doc.sliceString(resolved.lineStartOffset, pos);
	}
	if (resolved.zone === 'query-body') return doc.sliceString(resolved.sliceStartOffset, pos);
	if (resolved.zone === 'inline-lozenge') return doc.sliceString(resolved.interiorFrom, pos);
	return null;
}

export function isAtInlinePropertyValueOrArrayElementStart(
	doc: Text,
	pos: number,
	resolved?: ResolvedEditorZone,
): boolean {
	if (
		resolved &&
		resolved.zone !== 'inline-property' &&
		!(
			resolved.zone === 'inert' &&
			resolved.enclosingBlock === null &&
			!resolved.inComment &&
			!resolved.inRawBlock
		)
	) {
		return false;
	}
	const cached = getCachedInlineEditorDoc(doc);
	const raw = cached.rawText;
	for (const prop of cached.inlineDoc.properties) {
		if (prop.source !== 'rhizome') continue;
		if (pos < prop.contentRange.from || pos > prop.contentRange.to) continue;
		const before = raw.slice(prop.contentRange.from, pos);
		if (/^[ \t]*$/.test(before)) return true;
		if (/^[ \t]*\[(?:[^\]\n]*,\s*)?$/.test(before)) return true;
	}

	const line = doc.lineAt(pos);
	const classified = getCachedClassifiedMarkdownLines(doc)[line.number - 1];
	if (!classified || classified.skipLine) return false;
	if (resolved?.zone !== 'inline-property' && isRangeExcludedForProseInline(cached, pos, pos)) {
		return false;
	}

	const lineBefore = doc.sliceString(line.from, pos);
	if (/%%[.!][^%\n]*::[ \t]*(?:\[(?:[^\]\n]*,\s*)?)?$/.test(lineBefore)) return true;
	if (/%%~[^%\n]*::%%[ \t]*(?:\[(?:[^\]\n]*,\s*)?)?$/.test(lineBefore)) return true;
	if (
		/^[ \t]*[-*+][ \t]+(?!\[.\][ \t])[^:`\n]+::[ \t]*(?:\[(?:[^\]\n]*,\s*)?)?$/.test(lineBefore)
	) {
		return true;
	}
	return false;
}

export function computeLanguageEmptyPairBackspaceSpec(
	state: EditorState,
	configDir?: string | null,
): TypingEditSpec | null {
	const main = state.selection.main;
	if (!main.empty || state.selection.ranges.length !== 1) return null;
	const pos = main.head;
	const doc = state.doc;
	const resolved = resolveEditorZone(doc, pos, configDir);

	if (resolved.zone === 'template-outer' && resolved.delimiter !== null) {
		const d = resolved.delimiter;
		const dText = doc.sliceString(d.from, d.to);
		if (
			(dText === '{{  }}' && pos === d.from + 3) ||
			(dText === '{{}}' && pos === d.from + 2) ||
			(dText === '{{-  -}}' && pos === d.from + 4) ||
			(dText === '{{--}}' && pos === d.from + 3) ||
			(dText === '{%  %}' && pos === d.from + 3) ||
			(dText === '{%%}' && pos === d.from + 2) ||
			(dText === '{%-  -%}' && pos === d.from + 4) ||
			(dText === '{%--%}' && pos === d.from + 3)
		) {
			return { from: d.from, to: d.to, insert: '', anchor: d.from };
		}
	}

	if (resolved.zone === 'inert' && resolved.touchingDelimiter !== null) {
		const d = resolved.touchingDelimiter;
		if (doc.sliceString(d.from, d.to) === '{% #  %}' && pos === d.from + 5) {
			return { from: d.from, to: d.to, insert: '', anchor: d.from };
		}
	}

	if (
		resolved.zone === 'inline-lozenge' ||
		resolved.zone === 'task-line' ||
		(resolved.zone === 'inert' && resolved.enclosingBlock === null)
	) {
		const line = doc.lineAt(pos);
		const classified = getCachedClassifiedMarkdownLines(doc)[line.number - 1];
		if (classified && !classified.skipLine) {
			const lineBefore = doc.sliceString(line.from, pos);
			const lineAfter = doc.sliceString(pos, line.to);
			const mLozBefore = /(`+)(\u25CA ?)$/.exec(lineBefore);
			const mLozAfter = /^(`+)/.exec(lineAfter);
			if (mLozBefore && mLozAfter && mLozBefore[1]!.length === mLozAfter[1]!.length) {
				const delFrom = pos - mLozBefore[0].length;
				const delTo = pos + mLozAfter[1]!.length;
				return { from: delFrom, to: delTo, insert: '', anchor: delFrom };
			}
		}
	}

	const before1 = pos >= 1 ? doc.sliceString(pos - 1, pos) : '';
	const before2 = pos >= 2 ? doc.sliceString(pos - 2, pos) : '';
	const after1 = pos + 1 <= doc.length ? doc.sliceString(pos, pos + 1) : '';
	const inActiveExprZone =
		resolved.zone === 'template-outer' ||
		resolved.zone === 'rhizome-script' ||
		resolved.zone === 'query-body' ||
		resolved.zone === 'inline-lozenge';

	if (
		before1 === '~' &&
		after1 === '~' &&
		(inActiveExprZone ||
			resolved.zone === 'inline-property' ||
			resolved.zone === 'task-line' ||
			isAtInlinePropertyValueOrArrayElementStart(doc, pos - 1, resolved))
	) {
		return { from: pos - 1, to: pos + 1, insert: '', anchor: pos - 1 };
	}

	if (before1 === '/' && after1 === '/' && inActiveExprZone) {
		const exprBefore = getExprBeforeCursor(doc, pos - 1, resolved);
		if (
			exprBefore !== null &&
			REGEX_PRECEDER_RE.test(exprBefore.slice(Math.max(0, exprBefore.length - 128)))
		) {
			return { from: pos - 1, to: pos + 1, insert: '', anchor: pos - 1 };
		}
	}

	if (before2 === '.(' && after1 === ')' && inActiveExprZone) {
		return { from: pos - 2, to: pos + 1, insert: '', anchor: pos - 2 };
	}

	return null;
}
