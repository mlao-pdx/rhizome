const DECORATIVE_RHIZOME_SPAN_RE =
	/\bclass\s*=\s*(?:"[^"]*\b(?:rhizome-icon|rhizome-dist|rhizome-cmp|rhizome-uncertain-inline)\b[^"]*"|'[^']*\b(?:rhizome-icon|rhizome-dist|rhizome-cmp|rhizome-uncertain-inline)\b[^']*')/i;

const TAG_NAME_START_RE = /[a-zA-Z]/;
const TAG_NAME_CONT_RE = /[a-zA-Z0-9-]/;

interface ParsedHtmlTag {
	readonly tagNameLower: string;
	readonly isClosing: boolean;
	readonly isSelfClosing: boolean;
	readonly endOfTag: number;
	readonly rawAttrs: string;
}

function parseHtmlTagAt(text: string, idx: number): ParsedHtmlTag | null {
	if (idx + 2 >= text.length || text.charCodeAt(idx) !== 60 /* < */) return null;
	let pos = idx + 1;
	const isClosing = text.charCodeAt(pos) === 47; /* / */
	if (isClosing) pos++;
	if (pos >= text.length || !TAG_NAME_START_RE.test(text[pos]!)) return null;
	const nameStart = pos;
	pos++;
	while (pos < text.length && TAG_NAME_CONT_RE.test(text[pos]!)) pos++;
	const tagNameLower = text.slice(nameStart, pos).toLowerCase();
	const afterName = text[pos];
	if (
		afterName !== '>' &&
		afterName !== '/' &&
		afterName !== ' ' &&
		afterName !== '\t' &&
		afterName !== '\n' &&
		afterName !== '\r'
	) {
		return null;
	}
	let quote: '"' | "'" | null = null;
	for (let p = pos; p < text.length; p++) {
		const ch = text[p]!;
		if (quote !== null) {
			if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === '<') return null;
		if (ch === '>') {
			const isSelfClosing = !isClosing && text[p - 1] === '/';
			return {
				tagNameLower,
				isClosing,
				isSelfClosing,
				endOfTag: p + 1,
				rawAttrs: text.slice(pos, isSelfClosing ? p - 1 : p),
			};
		}
	}
	return null;
}

/**
 * Strips `<span class="rhizome-icon|rhizome-dist|rhizome-cmp|rhizome-uncertain-inline ...">...</span>`
 * subtrees to `' '` in strictly linear `O(N)` time (shared by both `prose.*` and `| words`).
 */
export function stripRhizomeDecorativeSpansLinear(text: string): string {
	if (!text.includes('rhizome-')) return text;
	let out = '';
	let cursor = 0;
	let i = 0;
	while (i < text.length) {
		if (text.charCodeAt(i) !== 60) {
			i++;
			continue;
		}
		const open = parseHtmlTagAt(text, i);
		if (
			open === null ||
			open.isClosing ||
			open.tagNameLower !== 'span' ||
			!DECORATIVE_RHIZOME_SPAN_RE.test(open.rawAttrs)
		) {
			i++;
			continue;
		}
		if (open.isSelfClosing) {
			out += text.slice(cursor, i) + ' ';
			cursor = open.endOfTag;
			i = open.endOfTag;
			continue;
		}
		let depth = 1;
		let p = open.endOfTag;
		while (p < text.length && depth > 0) {
			if (text.charCodeAt(p) === 60) {
				const inner = parseHtmlTagAt(text, p);
				if (inner !== null && inner.tagNameLower === 'span') {
					if (inner.isClosing) depth--;
					else if (!inner.isSelfClosing) depth++;
					p = inner.endOfTag;
					continue;
				}
			}
			p++;
		}
		if (depth === 0) {
			out += text.slice(cursor, i) + ' ';
			cursor = p;
			i = p;
		} else {
			i = open.endOfTag;
		}
	}
	if (cursor === 0) return text;
	return cursor < text.length ? out + text.slice(cursor) : out;
}

/**
 * Strips decorative Rhizome spans, `<svg>`/`<style>`/`<script>` subtrees, and inline `<tag>`
 * markup to `' '` in strictly linear `O(N)` time while preserving inner prose text.
 */
export function stripInlineHtmlAndOpaqueSubtreesLinear(input: string): string {
	const withSpansRemoved = stripRhizomeDecorativeSpansLinear(input);
	if (!withSpansRemoved.includes('<')) return withSpansRemoved;
	let out = '';
	let cursor = 0;
	let i = 0;
	const len = withSpansRemoved.length;
	while (i < len) {
		if (withSpansRemoved.charCodeAt(i) !== 60) {
			i++;
			continue;
		}
		const tag = parseHtmlTagAt(withSpansRemoved, i);
		if (tag === null) {
			i++;
			continue;
		}
		if (
			!tag.isClosing &&
			!tag.isSelfClosing &&
			(tag.tagNameLower === 'svg' ||
				tag.tagNameLower === 'style' ||
				tag.tagNameLower === 'script')
		) {
			const closeNeedle = `</${tag.tagNameLower}`;
			const lowerRest = withSpansRemoved.slice(tag.endOfTag).toLowerCase();
			const closeRel = lowerRest.indexOf(closeNeedle);
			if (closeRel !== -1) {
				const closeTag = parseHtmlTagAt(withSpansRemoved, tag.endOfTag + closeRel);
				if (closeTag !== null) {
					out += withSpansRemoved.slice(cursor, i) + ' ';
					cursor = closeTag.endOfTag;
					i = closeTag.endOfTag;
					continue;
				}
			}
		}
		out += withSpansRemoved.slice(cursor, i) + ' ';
		cursor = tag.endOfTag;
		i = tag.endOfTag;
	}
	if (cursor === 0) return withSpansRemoved;
	return cursor < len ? out + withSpansRemoved.slice(cursor) : out;
}
