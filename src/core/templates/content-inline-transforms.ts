import {
	isBlankLine,
	parseInlineDocument,
	scanUnifiedMarkdown,
	type TextRange,
} from '@core/scanner';
import type { ParsedExcludeSet } from './content-rules';
import {
	applyTextEdits,
	detectMarkdownHeadings,
	hasUnescapedPipe,
	type TextEdit,
} from './content-sections';
import {
	evaluateInlineRhizomeExpression,
	extractInlineRhizomeExpression,
} from './inline-expression';
import { scanLiquidRawBlockEnd } from './liquid-raw-scanner';
import { recordTemplateRuntimeDiagnostic, type TemplateTargetState } from './template-target-state';
import type { TemplateRuntimeContext } from './types';

const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const STANDALONE_BLOCK_ID_LINE_RE = /^ {0,3}\^[A-Za-z0-9-]+[ \t]*$/gm;
const TRAILING_BLOCK_ID_INLINE_RE = /[ \t]+\^[A-Za-z0-9-]+(?=[ \t]*(?:\n|$))/g;
const INLINE_FOOTNOTE_REF_RE = /\[\^[^\]\s]+\]|\^\[(?:\\.|[^\]\\])*\]/g;
const PROSE_LINK_EMBED_TAG_RE =
	/(!\[\[([^[\]\r\n]+)\]\])|(!\[((?:\\.|[^\]\r\n])*)\]\(((?:\\.|[^)\r\n])*)\))|(\[\[([^[\]\r\n]+)\]\])|(\[((?:\\.|[^\]\r\n])*)\]\(((?:\\.|[^)\r\n])*)\))|((^|[\s([{>"'])(#(?=[\p{L}\p{N}_/-]*[\p{L}_/-])[\p{L}\p{N}_/-]+)([ \t]?))/gu;

function escapeUnescapedPipes(text: string): string {
	let out = '';
	for (let i = 0; i < text.length; i++) {
		if (text[i] === '|') {
			let backslashes = 0;
			let k = i - 1;
			while (k >= 0 && text[k] === '\\') {
				backslashes++;
				k--;
			}
			if (backslashes % 2 === 0) {
				out += '\\|';
				continue;
			}
		}
		out += text[i]!;
	}
	return out;
}

function overlapsAny(from: number, to: number, ranges: readonly TextRange[]): boolean {
	for (const r of ranges) {
		if (r.to <= from) continue;
		if (r.from >= to) break;
		return true;
	}
	return false;
}

function mergeSortedRanges(ranges: TextRange[]): readonly TextRange[] {
	if (ranges.length <= 1) return ranges;
	ranges.sort((a, b) => a.from - b.from || a.to - b.to);
	const merged: TextRange[] = [ranges[0]!];
	for (let i = 1; i < ranges.length; i++) {
		const cur = ranges[i]!;
		const last = merged[merged.length - 1]!;
		if (cur.from <= last.to) {
			merged[merged.length - 1] = { from: last.from, to: Math.max(last.to, cur.to) };
		} else {
			merged.push(cur);
		}
	}
	return merged;
}

/**
 * Collects `{% raw %}...{% endraw %}` spans outside code/comments so embedded inline `◊`
 * evaluation and transclusions respect Liquid raw blocks.
 */
export function collectLiquidRawRanges(
	text: string,
	protectedRanges: readonly TextRange[],
): readonly TextRange[] {
	const rawRanges: TextRange[] = [];
	let pos = 0;
	while (pos < text.length) {
		const idx = text.indexOf('{%', pos);
		if (idx === -1) break;
		if (overlapsAny(idx, idx + 2, protectedRanges)) {
			pos = idx + 2;
			continue;
		}
		const rawEnd = scanLiquidRawBlockEnd(text, idx);
		if (rawEnd !== null) {
			rawRanges.push({ from: idx, to: rawEnd });
			pos = rawEnd;
		} else {
			pos = idx + 2;
		}
	}
	return rawRanges;
}

/**
 * Unwraps an Obsidian `[[...]]` interior to its Reading-view display text (`Alias`, `Note`,
 * `Note > Section`, or `Section`).
 */
export function unwrapWikilinkDisplayText(rawInner: string): string {
	const pipeMatch = /^(.*?)(?:\\?\|)(.*)$/.exec(rawInner);
	if (pipeMatch) {
		return pipeMatch[2]!.trim();
	}
	const parts = rawInner.split('#').map((s) => s.trim());
	const rawNote = parts[0] ?? '';
	const slashIdx = rawNote.lastIndexOf('/');
	const filePart = slashIdx === -1 ? rawNote : rawNote.slice(slashIdx + 1);
	const basename = filePart.replace(/\.md$/i, '').trim();
	const headingParts = parts.slice(1).filter((p) => p.length > 0 && !p.startsWith('^'));
	const displaySegs = [...(basename.length > 0 ? [basename] : []), ...headingParts];
	return displaySegs.join(' > ');
}

function transformProseSliceInlineTokens(slice: string, exclude: ParsedExcludeSet): string {
	let out = slice;
	if (exclude.blockids) {
		out = out.replace(STANDALONE_BLOCK_ID_LINE_RE, '').replace(TRAILING_BLOCK_ID_INLINE_RE, '');
	}
	if (exclude.footnotes) {
		out = out.replace(INLINE_FOOTNOTE_REF_RE, '');
	}
	if (!exclude.embeds && !exclude.links && !exclude.tags) {
		return out;
	}
	return out.replace(
		PROSE_LINK_EMBED_TAG_RE,
		(
			full,
			wikiEmbed: string | undefined,
			_wikiEmbedInner: string | undefined,
			mdEmbed: string | undefined,
			_mdEmbedAlt: string | undefined,
			_mdEmbedUrl: string | undefined,
			wikiLink: string | undefined,
			wikiLinkInner: string | undefined,
			mdLink: string | undefined,
			mdLinkLabel: string | undefined,
			_mdLinkUrl: string | undefined,
			_tagFull: string | undefined,
			tagPrefix: string | undefined,
			_tagToken: string | undefined,
			tagTrailSpace: string | undefined,
		) => {
			if (wikiEmbed !== undefined || mdEmbed !== undefined) {
				return exclude.embeds ? '' : full;
			}
			if (wikiLink !== undefined) {
				return exclude.links ? unwrapWikilinkDisplayText(wikiLinkInner ?? '') : full;
			}
			if (mdLink !== undefined) {
				return exclude.links ? (mdLinkLabel ?? '') : full;
			}
			if (!exclude.tags) {
				return full;
			}
			const prefix = tagPrefix ?? '';
			const trail = tagTrailSpace ?? '';
			if (prefix === ' ' || prefix === '\t') {
				return trail;
			}
			return prefix;
		},
	);
}

function stripMetadataAndComments(stage2Text: string, exclude: ParsedExcludeSet): string {
	if (!exclude.comments && !exclude.properties) {
		return stage2Text;
	}
	const parsed = parseInlineDocument(stage2Text);
	const codeRanges = mergeSortedRanges(
		parsed.scan.excludedRanges
			.filter(
				(r) =>
					r.kind === 'fenced-code' ||
					r.kind === 'indented-code' ||
					r.kind === 'inline-code',
			)
			.map((r) => ({ from: r.from, to: r.to })),
	);

	const removedSpans: TextRange[] = [];
	if (exclude.comments) {
		for (const r of parsed.scan.excludedRanges) {
			if (r.kind === 'block-comment') {
				removedSpans.push({ from: r.from, to: r.to });
			}
		}
		for (const c of parsed.scan.inlineComments) {
			removedSpans.push({ from: c.from, to: c.to });
		}
		HTML_COMMENT_RE.lastIndex = 0;
		let hm: RegExpExecArray | null;
		while ((hm = HTML_COMMENT_RE.exec(stage2Text)) !== null) {
			const hFrom = hm.index;
			const hTo = hFrom + hm[0].length;
			if (!overlapsAny(hFrom, hTo, codeRanges)) {
				removedSpans.push({ from: hFrom, to: hTo });
			}
		}
	}

	if (exclude.properties) {
		for (const p of parsed.properties) {
			if (p.carrier === 'single') {
				removedSpans.push(p.range);
			} else if (p.carrier === 'pair') {
				removedSpans.push(p.headerRange);
				removedSpans.push(p.trailerRange);
			} else if (p.carrier === 'bare') {
				const line = parsed.scan.lines[p.lineIndex];
				removedSpans.push(line ? { from: line.from, to: line.lineBreakEnd } : p.range);
			}
		}
		for (const dv of parsed.dataviewProperties) {
			let from = dv.range.from;
			if (
				from > 0 &&
				stage2Text[from - 1] === ' ' &&
				(dv.range.to >= stage2Text.length ||
					stage2Text[dv.range.to] === ' ' ||
					stage2Text[dv.range.to] === '\n' ||
					/[.,;:!?)]/.test(stage2Text[dv.range.to]!))
			) {
				from--;
			}
			removedSpans.push({ from, to: dv.range.to });
		}
	}

	if (removedSpans.length === 0) return stage2Text;
	const merged = mergeSortedRanges(removedSpans);

	const expanded: TextRange[] = [...merged];
	for (const line of parsed.scan.lines) {
		if (isBlankLine(stage2Text, line)) continue;
		let pos = line.from;
		let allStripped = true;
		while (pos < line.to) {
			const ch = stage2Text[pos]!;
			if (ch === ' ' || ch === '\t') {
				pos++;
				continue;
			}
			const covering = merged.find((r) => r.from <= pos && r.to > pos);
			if (!covering) {
				allStripped = false;
				break;
			}
			pos = covering.to;
		}
		if (allStripped) {
			expanded.push({ from: line.from, to: line.lineBreakEnd });
		}
	}

	const finalMerged = mergeSortedRanges(expanded);
	return applyTextEdits(
		stage2Text,
		finalMerged.map((r) => ({ from: r.from, to: r.to, replacement: '' })),
	);
}

/**
 * Stage 3 inline exclusions (`comments`, `properties`, `title`, `blockids`, `footnotes`, `embeds`,
 * `links`, `tags`) plus per-source synchronous `◊ ...` inline evaluation.
 */
export async function applyStage3InlineAndSignetTransforms(
	stage2Text: string,
	options: {
		readonly exclude: ParsedExcludeSet;
		readonly sourcePath: string;
		readonly resolveSourceHostMatch: () => Promise<object | null> | object | null;
		readonly inlineRuntimeContext: TemplateRuntimeContext;
		readonly targetState: TemplateTargetState | null;
	},
): Promise<string> {
	if (stage2Text.length === 0) return '';
	let current = stripMetadataAndComments(stage2Text, options.exclude);
	if (current.length === 0) return '';

	if (options.exclude.title) {
		const titleScan = scanUnifiedMarkdown(current);
		const firstNonBlank = titleScan.lines.findIndex((l) => !isBlankLine(current, l));
		if (firstNonBlank !== -1) {
			const headings = detectMarkdownHeadings(current, titleScan);
			if (headings.length > 0 && headings[0]!.startLineIndex === firstNonBlank) {
				current =
					current.slice(0, headings[0]!.from) + current.slice(headings[0]!.headingEnd);
			}
		}
	}

	const needsInlinePass =
		options.exclude.blockids ||
		options.exclude.footnotes ||
		options.exclude.embeds ||
		options.exclude.links ||
		options.exclude.tags;

	if (needsInlinePass && current.length > 0) {
		const scan = scanUnifiedMarkdown(current);
		const rawProt: TextRange[] = [];
		for (const r of scan.excludedRanges) {
			rawProt.push({ from: r.from, to: r.to });
		}
		for (const c of scan.inlineComments) {
			rawProt.push({ from: c.from, to: c.to });
		}
		const codeProt = mergeSortedRanges(
			scan.excludedRanges
				.filter(
					(r) =>
						r.kind === 'fenced-code' ||
						r.kind === 'indented-code' ||
						r.kind === 'inline-code',
				)
				.map((r) => ({ from: r.from, to: r.to })),
		);
		HTML_COMMENT_RE.lastIndex = 0;
		let hm: RegExpExecArray | null;
		while ((hm = HTML_COMMENT_RE.exec(current)) !== null) {
			if (!overlapsAny(hm.index, hm.index + hm[0].length, codeProt)) {
				rawProt.push({ from: hm.index, to: hm.index + hm[0].length });
			}
		}
		const protectedSpans = mergeSortedRanges(rawProt);
		let rebuilt = '';
		let cursor = 0;
		for (const p of protectedSpans) {
			if (p.from > cursor) {
				rebuilt += transformProseSliceInlineTokens(
					current.slice(cursor, p.from),
					options.exclude,
				);
			}
			rebuilt += current.slice(p.from, p.to);
			cursor = p.to;
		}
		if (cursor < current.length) {
			rebuilt += transformProseSliceInlineTokens(current.slice(cursor), options.exclude);
		}
		current = rebuilt;
	}

	if (!current.includes('\u25CA')) {
		return current;
	}

	const signetScan = scanUnifiedMarkdown(current);
	const nonInlineProt: TextRange[] = [];
	for (const r of signetScan.excludedRanges) {
		if (r.kind !== 'inline-code') {
			nonInlineProt.push({ from: r.from, to: r.to });
		}
	}
	for (const c of signetScan.inlineComments) {
		nonInlineProt.push({ from: c.from, to: c.to });
	}
	const codeAndComments = mergeSortedRanges([
		...nonInlineProt,
		...signetScan.excludedRanges
			.filter((r) => r.kind === 'inline-code')
			.map((r) => ({ from: r.from, to: r.to })),
	]);
	HTML_COMMENT_RE.lastIndex = 0;
	let htmlM: RegExpExecArray | null;
	while ((htmlM = HTML_COMMENT_RE.exec(current)) !== null) {
		if (!overlapsAny(htmlM.index, htmlM.index + htmlM[0].length, codeAndComments)) {
			nonInlineProt.push({ from: htmlM.index, to: htmlM.index + htmlM[0].length });
		}
	}
	const mergedNonInline = mergeSortedRanges(nonInlineProt);
	const rawBlocks = collectLiquidRawRanges(current, codeAndComments);
	const skipForSignet = mergeSortedRanges([...mergedNonInline, ...rawBlocks]);

	const candidateSpans: Array<{
		readonly range: TextRange;
		readonly expr: string;
		readonly onTableRow: boolean;
	}> = [];

	for (const r of signetScan.excludedRanges) {
		if (r.kind !== 'inline-code') continue;
		if (overlapsAny(r.from, r.to, skipForSignet)) continue;
		let ticks = 0;
		while (r.from + ticks < r.to && current[r.from + ticks] === '`') ticks++;
		const rawInterior = current.slice(r.from + ticks, r.to - ticks);
		const line = signetScan.lines[r.startLineIndex];
		const lineStr = line ? current.slice(line.from, line.to) : '';
		const onTableRow =
			r.startLineIndex === r.endLineIndex &&
			hasUnescapedPipe(
				lineStr.slice(0, r.from - (line?.from ?? 0)) +
					lineStr.slice(r.to - (line?.from ?? 0)),
			);
		const extracted = extractInlineRhizomeExpression(rawInterior, {
			unescapeTablePipes: onTableRow,
		});
		if (extracted !== null) {
			candidateSpans.push({ range: r, expr: extracted.expr, onTableRow });
		}
	}

	if (candidateSpans.length === 0) {
		return current;
	}

	const hostMatch = await options.resolveSourceHostMatch();
	const signetEdits: TextEdit[] = [];
	for (const cand of candidateSpans) {
		const res = evaluateInlineRhizomeExpression(
			cand.expr,
			hostMatch,
			options.inlineRuntimeContext,
		);
		if (res.ok) {
			if (res.diagnostics) {
				for (const d of res.diagnostics) {
					recordTemplateRuntimeDiagnostic(options.targetState, {
						...d,
						file: options.sourcePath || null,
					});
				}
			}
			const rendered = cand.onTableRow ? escapeUnescapedPipes(res.markdown) : res.markdown;
			signetEdits.push({
				from: cand.range.from,
				to: cand.range.to,
				replacement: rendered,
			});
		} else {
			recordTemplateRuntimeDiagnostic(options.targetState, {
				code: 'CONTENT_INLINE_WARNING',
				severity: 'warning',
				issue: `Preserved broken inline '◊' expression in '${options.sourcePath || 'note'}': ${res.diagnostic.issue}`,
				hint: res.diagnostic.hint,
				span: null,
				file: options.sourcePath || null,
			});
		}
	}

	return applyTextEdits(current, signetEdits);
}

/**
 * Stage 5 & 6 finalizer: re-levels surviving headings relative to active `{% heading %}` depth,
 * executes ordered-last `/regex/` exclusions across non-code prose, and collapses `3+` blank lines.
 */
export function applyStage5And6Finalization(
	assembledText: string,
	options: {
		readonly ambientHeadingLevel: number;
		readonly regexes: readonly RegExp[];
	},
): string {
	if (assembledText.length === 0) return '';
	let current = assembledText;

	if (options.ambientHeadingLevel >= 1) {
		const scan = scanUnifiedMarkdown(current);
		const headings = detectMarkdownHeadings(current, scan);
		if (headings.length > 0) {
			let minLevel = 6;
			for (const h of headings) {
				if (h.level < minLevel) minLevel = h.level;
			}
			const delta = options.ambientHeadingLevel - minLevel;
			if (delta !== 0) {
				const edits: TextEdit[] = [];
				for (const h of headings) {
					const nextLevel = Math.max(1, Math.min(6, h.level + delta));
					const endLine = scan.lines[h.endLineIndex]!;
					const trailingBreak = current.slice(endLine.to, h.headingEnd);
					const titleSuffix = h.rawTitleText.length > 0 ? ` ${h.rawTitleText}` : '';
					edits.push({
						from: h.from,
						to: h.headingEnd,
						replacement: `${'#'.repeat(nextLevel)}${titleSuffix}${trailingBreak}`,
					});
				}
				current = applyTextEdits(current, edits);
			}
		}
	}

	if (options.regexes.length > 0 && current.length > 0) {
		const scan = scanUnifiedMarkdown(current);
		const codeSpans = mergeSortedRanges(
			scan.excludedRanges
				.filter(
					(r) =>
						r.kind === 'fenced-code' ||
						r.kind === 'indented-code' ||
						r.kind === 'inline-code',
				)
				.map((r) => ({ from: r.from, to: r.to })),
		);
		const applyRegexesToProse = (prose: string): string => {
			let s = prose;
			for (const rx of options.regexes) {
				rx.lastIndex = 0;
				s = s.replace(rx, '');
			}
			return s;
		};
		let out = '';
		let cursor = 0;
		for (const c of codeSpans) {
			if (c.from > cursor) {
				out += applyRegexesToProse(current.slice(cursor, c.from));
			}
			out += current.slice(c.from, c.to);
			cursor = c.to;
		}
		if (cursor < current.length) {
			out += applyRegexesToProse(current.slice(cursor));
		}
		current = out;
	}

	if (current.length === 0) return '';
	const finalScan = scanUnifiedMarkdown(current);
	const blockCodeSpans = mergeSortedRanges(
		finalScan.excludedRanges
			.filter((r) => r.kind === 'fenced-code' || r.kind === 'indented-code')
			.map((r) => ({ from: r.from, to: r.to })),
	);
	let normalized = '';
	let pos = 0;
	for (const bc of blockCodeSpans) {
		if (bc.from > pos) {
			normalized += current
				.slice(pos, bc.from)
				.replace(/^[ \t]+$/gm, '')
				.replace(/\n{3,}/g, '\n\n');
		}
		normalized += current.slice(bc.from, bc.to);
		pos = bc.to;
	}
	if (pos < current.length) {
		normalized += current
			.slice(pos)
			.replace(/^[ \t]+$/gm, '')
			.replace(/\n{3,}/g, '\n\n');
	}

	const trimmed = normalized.replace(/^(?:[ \t]*\n)+/, '').replace(/(?:\n[ \t]*)+$/, '');
	return /^[ \t]+$/.test(trimmed) ? '' : trimmed;
}
