import { rawQueryPlane2Usage } from '@core/search';
import type { ParsedRhizomeTemplate } from './liquid-factory';
import { stripLiquidRawAndComments } from './template-source-inspection';

const LIQUID_QUOTED_STRING_RE = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g;

const PROSE_QUOTED_SEGMENT_RE =
	/(?:\.\s*['"](?:prose|mentions)['"]|\[\s*['"](?:prose|mentions)['"]\s*\])/;
const PROSE_UNQUOTED_RE =
	/(?:^|[^a-zA-Z0-9_-])(?:prose|mentions)(?![a-zA-Z0-9_-])|\|\s*(?:json|table)\b/;

const MENTIONS_QUOTED_SEGMENT_RE = /(?:\.\s*['"]mentions['"]|\[\s*['"]mentions['"]\s*\])/;
const MENTIONS_UNQUOTED_RE = /(?:^|[^a-zA-Z0-9_-])mentions(?![a-zA-Z0-9_-])|\|\s*(?:json|table)\b/;

const QUICK_SEARCH_IN_QUERY_RE = /\bsearch\s*\(/i;

export function inlineExpressionReferencesProse(rawExpr: string): boolean {
	if (
		!rawExpr.includes('prose') &&
		!rawExpr.includes('mentions') &&
		!rawExpr.includes('json') &&
		!rawExpr.includes('table')
	) {
		return false;
	}
	if (PROSE_QUOTED_SEGMENT_RE.test(rawExpr)) return true;
	const unquoted = rawExpr.replace(LIQUID_QUOTED_STRING_RE, ' ');
	return PROSE_UNQUOTED_RE.test(unquoted);
}

export function inlineExpressionReferencesMentions(rawExpr: string): boolean {
	if (!rawExpr.includes('mentions') && !rawExpr.includes('json') && !rawExpr.includes('table')) {
		return false;
	}
	if (MENTIONS_QUOTED_SEGMENT_RE.test(rawExpr)) return true;
	const unquoted = rawExpr.replace(LIQUID_QUOTED_STRING_RE, ' ');
	return MENTIONS_UNQUOTED_RE.test(unquoted);
}

function liquidSourceReferences(
	rawSource: string,
	checkExpr: (expr: string) => boolean,
	needles: readonly string[],
): boolean {
	let anyHit = false;
	for (let i = 0; i < needles.length; i++) {
		if (rawSource.includes(needles[i]!)) {
			anyHit = true;
			break;
		}
	}
	if (!anyHit) return false;
	const cleaned = stripLiquidRawAndComments(rawSource);
	let cursor = 0;
	while (cursor < cleaned.length) {
		const nextBrace = cleaned.indexOf('{', cursor);
		if (nextBrace === -1 || nextBrace + 3 >= cleaned.length) break;
		const second = cleaned[nextBrace + 1];
		if (second !== '%' && second !== '{') {
			cursor = nextBrace + 1;
			continue;
		}
		const closeDelim = second === '%' ? '%}' : '}}';
		const closeIdx = cleaned.indexOf(closeDelim, nextBrace + 2);
		if (closeIdx === -1) break;
		let innerStart = nextBrace + 2;
		if (cleaned[innerStart] === '-') innerStart++;
		let innerEnd = closeIdx;
		if (innerEnd > innerStart && cleaned[innerEnd - 1] === '-') innerEnd--;
		if (checkExpr(cleaned.slice(innerStart, innerEnd))) return true;
		cursor = closeIdx + 2;
	}
	return false;
}

const PROSE_NEEDLES: readonly string[] = ['prose', 'mentions', 'json', 'table'];
const MENTIONS_NEEDLES: readonly string[] = ['mentions', 'json', 'table'];

export function parsedTemplateReferencesProse(
	source: string,
	parsed: ParsedRhizomeTemplate,
): boolean {
	for (const q of parsed.env.queries) {
		if (QUICK_SEARCH_IN_QUERY_RE.test(q.query)) return true;
		const u = rawQueryPlane2Usage(q.query);
		if (u.usesProse || u.usesMentions) return true;
	}
	if (liquidSourceReferences(source, inlineExpressionReferencesProse, PROSE_NEEDLES)) {
		return true;
	}
	for (const fileSource of parsed.env.fileSources.values()) {
		if (liquidSourceReferences(fileSource, inlineExpressionReferencesProse, PROSE_NEEDLES)) {
			return true;
		}
	}
	return false;
}

export function parsedTemplateReferencesMentions(
	source: string,
	parsed: ParsedRhizomeTemplate,
): boolean {
	for (const q of parsed.env.queries) {
		if (rawQueryPlane2Usage(q.query).usesMentions) return true;
	}
	if (liquidSourceReferences(source, inlineExpressionReferencesMentions, MENTIONS_NEEDLES)) {
		return true;
	}
	for (const fileSource of parsed.env.fileSources.values()) {
		if (
			liquidSourceReferences(fileSource, inlineExpressionReferencesMentions, MENTIONS_NEEDLES)
		) {
			return true;
		}
	}
	return false;
}
