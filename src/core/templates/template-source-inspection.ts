import { rawQueryUsesTreeOrder } from '@core/search';
import type { ParsedRhizomeTemplate } from './liquid-factory';
import { readUndelimitedLiquidTagName, scanLiquidRawBlockEnd } from './liquid-raw-scanner';
import { maskQueryBlockBodies } from './query-tag';
import { scanRhizomeScriptCommentSpansInRange } from './rhizome-tag';

const THIS_QUERY_REF_RE = /(?:^|[^\p{L}\p{N}_@.-])this(?![\p{L}\p{N}_-])/u;
const LIQUID_TAG_OR_OUTPUT_RE = /\{%-?([\s\S]*?)-?%\}|\{\{-?([\s\S]*?)-?\}\}/g;
const LIQUID_QUOTED_STRING_RE = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g;
const THIS_IDENTIFIER_RE = /(?:^|[^\p{L}\p{N}_@.-])this(?![\p{L}\p{N}_-])/u;
const LOCATIONS_QUERY_REF_RE =
	/(?:^|[^\p{L}\p{N}_@.-])(?:this|query\.[a-zA-Z_][a-zA-Z0-9_-]*)\.locations(?![a-zA-Z0-9_-])/iu;
const LOCATIONS_LIQUID_REF_RE =
	/(?:^|[^a-zA-Z0-9_-])locations(?![a-zA-Z0-9_-])|\[\s*['"]locations['"]\s*\]/;
const SPATIAL_FILTER_REF_RE = /\|\s*(?:inside|encloses)(?![a-zA-Z0-9_-])/;
const LOOP_TAG_RE = /\{%-?\s*for\b|\{%-?\s*rhizome\b[\s\S]*?\bfor\s+[a-zA-Z_][a-zA-Z0-9_-]*\s+in\b/;
const CONTENT_FILTER_REF_RE = /\|\s*content(?![a-zA-Z0-9_-])/;
const TREE_ORDER_UNQUOTED_RE = /(?:^|[^a-zA-Z0-9_-])nnOrder(?![a-zA-Z0-9_-])|\|\s*(?:json|table)\b/;
const TREE_ORDER_QUOTED_SEGMENT_RE = /(?:\.\s*['"]nnOrder['"]|\[\s*['"]nnOrder['"]\s*\])/;

function skipOutputTokenEnd(text: string, openOffset: number): number {
	let quote: '"' | "'" | null = null;
	for (let i = openOffset + 2; i < text.length; i++) {
		const ch = text[i]!;
		if (quote !== null) {
			if (ch === '\\') {
				i++;
				continue;
			}
			if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === '}' && text[i + 1] === '}') {
			return i + 2;
		}
	}
	return text.length;
}

function maskRangesPreservingNewlines(
	text: string,
	baseStart: number,
	baseEnd: number,
	ranges: ReadonlyArray<readonly [number, number]>,
): string {
	if (ranges.length === 0) return text.slice(baseStart, baseEnd);
	let out = '';
	let cursor = baseStart;
	for (const [start, end] of ranges) {
		const clampedStart = Math.max(cursor, start);
		const clampedEnd = Math.min(baseEnd, end);
		if (clampedStart > cursor) {
			out += text.slice(cursor, clampedStart);
		}
		for (let k = clampedStart; k < clampedEnd; k++) {
			const ch = text[k]!;
			out += ch === '\n' || ch === '\r' ? ch : ' ';
		}
		if (clampedEnd > cursor) cursor = clampedEnd;
	}
	if (cursor < baseEnd) {
		out += text.slice(cursor, baseEnd);
	}
	return out;
}

export function stripLiquidRawAndComments(source: string): string {
	const masked = maskQueryBlockBodies(source);
	let out = '';
	let cursor = 0;
	while (cursor < masked.length) {
		const tagOpen = masked.indexOf('{%', cursor);
		if (tagOpen === -1) {
			out += masked.slice(cursor);
			break;
		}
		const outOpen = masked.indexOf('{{', cursor);
		if (outOpen !== -1 && outOpen < tagOpen) {
			const outEnd = skipOutputTokenEnd(masked, outOpen);
			out += masked.slice(cursor, outEnd);
			cursor = outEnd;
			continue;
		}
		out += masked.slice(cursor, tagOpen);
		const tagClose = masked.indexOf('%}', tagOpen + 2);
		if (tagClose === -1) {
			out += masked.slice(tagOpen);
			break;
		}
		const tagName = readUndelimitedLiquidTagName(masked, tagOpen + 2, tagClose);
		if (tagName === 'raw') {
			const rawEnd = scanLiquidRawBlockEnd(masked, tagOpen);
			if (rawEnd !== null) {
				cursor = rawEnd;
				continue;
			}
		} else if (tagName === '#') {
			cursor = tagClose + 2;
			continue;
		} else if (tagName === 'rhizome') {
			const openPrefix = /^\{%-?\s*rhizome/.exec(masked.slice(tagOpen, tagClose));
			const scriptBodyStart = openPrefix ? tagOpen + openPrefix[0].length : tagOpen + 2;
			const scriptBodyEnd = masked[tagClose - 1] === '-' ? tagClose - 1 : tagClose;
			const scriptComments = scanRhizomeScriptCommentSpansInRange(
				masked,
				scriptBodyStart,
				scriptBodyEnd,
				{ includeHashLines: true },
			);
			out += maskRangesPreservingNewlines(masked, tagOpen, tagClose + 2, scriptComments);
			cursor = tagClose + 2;
			continue;
		}
		out += masked.slice(tagOpen, tagClose + 2);
		cursor = tagClose + 2;
	}
	return out;
}

function liquidSourceMatchesInnerPattern(rawSource: string, pattern: RegExp): boolean {
	const cleaned = stripLiquidRawAndComments(rawSource);
	LIQUID_TAG_OR_OUTPUT_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = LIQUID_TAG_OR_OUTPUT_RE.exec(cleaned)) !== null) {
		const inner = (match[1] ?? match[2] ?? '').replace(LIQUID_QUOTED_STRING_RE, ' ');
		if (pattern.test(inner)) {
			return true;
		}
	}
	return false;
}

function liquidSourceReferencesLocations(rawSource: string): boolean {
	const cleaned = stripLiquidRawAndComments(rawSource);
	LIQUID_TAG_OR_OUTPUT_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = LIQUID_TAG_OR_OUTPUT_RE.exec(cleaned)) !== null) {
		const rawInner = match[1] ?? match[2] ?? '';
		if (/\[\s*['"]locations['"]\s*\]/.test(rawInner)) {
			return true;
		}
		const inner = rawInner.replace(LIQUID_QUOTED_STRING_RE, ' ');
		if (LOCATIONS_LIQUID_REF_RE.test(inner)) {
			return true;
		}
	}
	return false;
}

export function parsedTemplateReferencesHost(
	source: string,
	parsed: ParsedRhizomeTemplate,
): boolean {
	for (const q of parsed.env.queries) {
		if (THIS_QUERY_REF_RE.test(q.query)) return true;
	}
	if (source.includes('this') && liquidSourceMatchesInnerPattern(source, THIS_IDENTIFIER_RE)) {
		return true;
	}
	for (const fileSource of parsed.env.fileSources.values()) {
		if (
			fileSource.includes('this') &&
			liquidSourceMatchesInnerPattern(fileSource, THIS_IDENTIFIER_RE)
		) {
			return true;
		}
	}
	return false;
}

export function parsedTemplateHasLoopTag(
	rawSource: string,
	parsed: ParsedRhizomeTemplate,
): boolean {
	if (LOOP_TAG_RE.test(stripLiquidRawAndComments(rawSource))) {
		return true;
	}
	for (const fileSource of parsed.env.fileSources.values()) {
		if (LOOP_TAG_RE.test(stripLiquidRawAndComments(fileSource))) {
			return true;
		}
	}
	return false;
}

export function parsedTemplateReferencesLocations(
	source: string,
	parsed: ParsedRhizomeTemplate,
): boolean {
	for (const q of parsed.env.queries) {
		if (LOCATIONS_QUERY_REF_RE.test(q.query)) return true;
	}
	if (liquidSourceReferencesLocations(source)) return true;
	for (const fileSource of parsed.env.fileSources.values()) {
		if (liquidSourceReferencesLocations(fileSource)) return true;
	}
	return false;
}

export function parsedTemplateReferencesSpatialTopology(
	source: string,
	parsed: ParsedRhizomeTemplate,
): boolean {
	if (liquidSourceMatchesInnerPattern(source, SPATIAL_FILTER_REF_RE)) return true;
	for (const fileSource of parsed.env.fileSources.values()) {
		if (liquidSourceMatchesInnerPattern(fileSource, SPATIAL_FILTER_REF_RE)) return true;
	}
	return false;
}

export function parsedTemplateReferencesContent(
	source: string,
	parsed: ParsedRhizomeTemplate,
): boolean {
	if (
		source.includes('content') &&
		liquidSourceMatchesInnerPattern(source, CONTENT_FILTER_REF_RE)
	) {
		return true;
	}
	for (const fileSource of parsed.env.fileSources.values()) {
		if (
			fileSource.includes('content') &&
			liquidSourceMatchesInnerPattern(fileSource, CONTENT_FILTER_REF_RE)
		) {
			return true;
		}
	}
	return false;
}

export function inlineExpressionReferencesTreeOrder(rawExpr: string): boolean {
	if (!rawExpr.includes('nnOrder') && !rawExpr.includes('json') && !rawExpr.includes('table')) {
		return false;
	}
	if (TREE_ORDER_QUOTED_SEGMENT_RE.test(rawExpr)) return true;
	const unquoted = rawExpr.replace(LIQUID_QUOTED_STRING_RE, ' ');
	return TREE_ORDER_UNQUOTED_RE.test(unquoted);
}

function liquidSourceReferencesTreeOrder(rawSource: string): boolean {
	if (
		!rawSource.includes('nnOrder') &&
		!rawSource.includes('json') &&
		!rawSource.includes('table')
	) {
		return false;
	}
	const cleaned = stripLiquidRawAndComments(rawSource);
	LIQUID_TAG_OR_OUTPUT_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = LIQUID_TAG_OR_OUTPUT_RE.exec(cleaned)) !== null) {
		const rawInner = match[1] ?? match[2] ?? '';
		if (inlineExpressionReferencesTreeOrder(rawInner)) {
			return true;
		}
	}
	return false;
}

export function parsedTemplateReferencesTreeOrder(
	source: string,
	parsed: ParsedRhizomeTemplate,
): boolean {
	for (const q of parsed.env.queries) {
		if (rawQueryUsesTreeOrder(q.query)) return true;
	}
	if (liquidSourceReferencesTreeOrder(source)) return true;
	for (const fileSource of parsed.env.fileSources.values()) {
		if (liquidSourceReferencesTreeOrder(fileSource)) return true;
	}
	return false;
}
