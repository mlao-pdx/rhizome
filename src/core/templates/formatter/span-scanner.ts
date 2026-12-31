import { LIQUID_INLINE_COMMENT_PATTERN } from '@core/search';
import { scanLiquidRawBlockEnd } from '../liquid-raw-scanner';
import { scanQueryBlockSpans } from '../query-tag';
import { scanRhizomeScriptCommentSpansInRange } from '../rhizome-tag';

export interface FormattableCandidateSpan {
	readonly from: number;
	readonly to: number;
	readonly kind: 'output' | 'tag' | 'rhizome-script' | 'query-block';
	readonly queryHeaderEnd?: number;
	readonly queryCloseStart?: number;
}

/**
 * Scans starting at `scriptTagStart` (`source.slice(scriptTagStart)` begins with `{%[-]? rhizome`)
 * to the matching closing `%}`, ignoring `%}` inside `#` comment lines, `{% # ... %}` comments,
 * `~...~` uncertain literals, and `"..."` / `'...'` quoted strings.
 */
function scanRhizomeScriptTagEnd(source: string, scriptTagStart: number): number {
	const headMatch = /^\{%-?\s*rhizome\b/.exec(source.slice(scriptTagStart, scriptTagStart + 24));
	if (!headMatch) return -1;
	const openLen = headMatch[0].length;
	let j = scriptTagStart + openLen;
	let quote: '"' | "'" | null = null;
	let inTilde = false;
	let inHashLine = false;
	let inScriptQueryBody = false;

	while (j < source.length - 1) {
		const ch = source[j]!;
		if (inHashLine) {
			if (ch === '\n' || ch === '\r') {
				inHashLine = false;
			} else {
				j++;
				continue;
			}
		}
		if (quote !== null) {
			if (ch === '\\') {
				j += 2;
				continue;
			}
			if (ch === quote || ch === '\n' || ch === '\r') quote = null;
			j++;
			continue;
		}
		if (inTilde) {
			if (ch === '~' || ch === '\n' || ch === '\r') inTilde = false;
			j++;
			continue;
		}
		if (ch === '\n' || ch === '\r') {
			const nextLineMatch = /^[\r\n]+[ \t]*([a-zA-Z_#][a-zA-Z0-9_-]*)/.exec(
				source.slice(j, j + 48),
			);
			const firstWord = nextLineMatch?.[1]?.toLowerCase() ?? '';
			if (firstWord === 'query') inScriptQueryBody = true;
			else if (firstWord === 'endquery') inScriptQueryBody = false;
			j += ch === '\r' && source[j + 1] === '\n' ? 2 : 1;
			continue;
		}
		if (!inScriptQueryBody && ch === '#') {
			const lineStartIdx = source.lastIndexOf('\n', j - 1);
			const segStart =
				lineStartIdx >= scriptTagStart + openLen
					? lineStartIdx + 1
					: scriptTagStart + openLen;
			const trimBefore = source.slice(segStart, j).trim();
			if (trimBefore.length === 0) {
				inHashLine = true;
				j++;
				continue;
			}
		}
		if (ch === '{' && source[j + 1] === '%' && /^\{%-?\s*#/.test(source.slice(j, j + 12))) {
			const closeComment = source.indexOf('%}', j + 2);
			if (closeComment !== -1) {
				j = closeComment + 2;
				continue;
			}
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			j++;
			continue;
		}
		if (ch === '~') {
			inTilde = true;
			j++;
			continue;
		}
		if (ch === '%' && source[j + 1] === '}') {
			return j + 2;
		}
		j++;
	}
	return -1;
}

/**
 * Scans `source` linearly for top-level `{{ ... }}`, `{% ... %}`, `{% rhizome ... %}`, and
 * `{% query ... %}...{% endquery %}` spans while skipping `{% raw %}...{% endraw %}`.
 */
export function scanFormattableSpans(source: string): readonly FormattableCandidateSpan[] {
	const outerQueryByHeader = new Map<
		number,
		{ readonly headerEnd: number; readonly closeStart: number; readonly closeEnd: number }
	>();
	for (const qs of scanQueryBlockSpans(source)) {
		if (
			source.startsWith('{%', qs.headerStart) &&
			qs.closeStart !== null &&
			qs.closeEnd !== null
		) {
			outerQueryByHeader.set(qs.headerStart, {
				headerEnd: qs.headerEnd,
				closeStart: qs.closeStart,
				closeEnd: qs.closeEnd,
			});
		}
	}

	const spans: FormattableCandidateSpan[] = [];
	let i = 0;
	while (i < source.length - 1) {
		if (source[i] !== '{') {
			i++;
			continue;
		}
		const next = source[i + 1];
		if (next !== '{' && next !== '%') {
			i++;
			continue;
		}

		const qInfo = next === '%' ? outerQueryByHeader.get(i) : undefined;
		if (qInfo) {
			spans.push({
				from: i,
				to: qInfo.closeEnd,
				kind: 'query-block',
				queryHeaderEnd: qInfo.headerEnd,
				queryCloseStart: qInfo.closeStart,
			});
			i = qInfo.closeEnd;
			continue;
		}

		const isOutput = next === '{';
		if (!isOutput && /^\{%-?\s*rhizome(?:\s|-|%)/.test(source.slice(i, i + 16))) {
			const scriptEnd = scanRhizomeScriptTagEnd(source, i);
			if (scriptEnd === -1) break;
			spans.push({ from: i, to: scriptEnd, kind: 'rhizome-script' });
			i = scriptEnd;
			continue;
		}

		const closeTwo = isOutput ? '}}' : '%}';
		const isComment = !isOutput && /^\{%-?\s*#/.test(source.slice(i, i + 12));
		let j = i + 2;
		let quote: '"' | "'" | null = null;
		let inTilde = false;
		let foundEnd = -1;

		while (j < source.length - 1) {
			const ch = source[j]!;
			if (!isComment) {
				if (quote !== null) {
					if (ch === '\\') {
						j += 2;
						continue;
					}
					if (ch === quote) quote = null;
					j++;
					continue;
				}
				if (inTilde) {
					if (ch === '~' || ch === '\n' || ch === '\r') inTilde = false;
					j++;
					continue;
				}
				if (ch === '"' || ch === "'") {
					quote = ch;
					j++;
					continue;
				}
				if (ch === '~') {
					inTilde = true;
					j++;
					continue;
				}
			}
			if (source[j] === closeTwo[0] && source[j + 1] === closeTwo[1]) {
				foundEnd = j + 2;
				break;
			}
			j++;
		}
		if (foundEnd === -1) break;

		const rawSlice = source.slice(i, foundEnd);
		if (!isOutput && /^\{%-?\s*raw(?:\s|-|%)/.test(rawSlice)) {
			const rawEnd = scanLiquidRawBlockEnd(source, i);
			i = rawEnd ?? foundEnd;
			continue;
		}

		spans.push({ from: i, to: foundEnd, kind: isOutput ? 'output' : 'tag' });
		i = foundEnd;
	}

	return spans;
}

/**
 * Extracts normalized ordered comment texts across both `{% # ... %}` (outside `{% raw %}`) and
 * `# ...` script lines inside `{% rhizome ... %}` to guarantee 100% comment conservation.
 */
export function extractOrderedCommentsFingerprint(source: string): readonly string[] {
	const found: { offset: number; normalized: string }[] = [];
	const scriptOpenRe = /^\{%-?\s*rhizome(?:\s|-|%)/;
	const rawOpenRe = /^\{%-?\s*raw(?:\s|-|%)/;
	const commentOpenRe = /^\{%-?\s*#/;

	let i = 0;
	while (i < source.length - 1) {
		if (source[i] !== '{' || source[i + 1] !== '%') {
			i++;
			continue;
		}
		const head = source.slice(i, i + 16);
		if (rawOpenRe.test(head)) {
			const endRaw = scanLiquidRawBlockEnd(source, i);
			i = endRaw ?? i + 2;
			continue;
		}
		if (commentOpenRe.test(head)) {
			const endComment = source.indexOf('%}', i + 2);
			if (endComment === -1) break;
			const body = source
				.slice(i, endComment + 2)
				.replace(/^\{%-?\s*#/, '')
				.replace(/-?%\}$/, '')
				.replace(/\s+/g, ' ')
				.trim();
			found.push({ offset: i, normalized: `liquid#:${body}` });
			i = endComment + 2;
			continue;
		}
		if (scriptOpenRe.test(head)) {
			const scriptEnd = scanRhizomeScriptTagEnd(source, i);
			if (scriptEnd === -1) break;
			const openLen = /^\{%-?\s*rhizome\b/.exec(head)![0].length;
			const closeLen = source.slice(scriptEnd - 3, scriptEnd) === '-%}' ? 3 : 2;
			const bodyStart = i + openLen;
			const bodyEnd = scriptEnd - closeLen;
			for (const [spStart, spEnd] of scanRhizomeScriptCommentSpansInRange(
				source,
				bodyStart,
				bodyEnd,
				{ includeHashLines: true },
			)) {
				const rawHash = source.slice(spStart, spEnd).replace(/^#\s*/, '').trim();
				found.push({ offset: spStart, normalized: `#:${rawHash}` });
			}
			const innerCommentRe = new RegExp(LIQUID_INLINE_COMMENT_PATTERN.source, 'g');
			innerCommentRe.lastIndex = bodyStart;
			let cm: RegExpExecArray | null;
			while ((cm = innerCommentRe.exec(source)) !== null && cm.index < bodyEnd) {
				const body = cm[0]
					.replace(/^\{%-?\s*#/, '')
					.replace(/-?%\}$/, '')
					.replace(/\s+/g, ' ')
					.trim();
				found.push({ offset: cm.index, normalized: `liquid#:${body}` });
			}
			i = scriptEnd;
			continue;
		}
		i += 2;
	}

	found.sort((a, b) => a.offset - b.offset);
	return found.map((f) => f.normalized);
}
