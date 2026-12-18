import {
	type InlineParseResult,
	maskInlineCodeAndMath,
	overlapsAnyTextRange,
	parseDataviewSignifier,
	type ParsedDataviewProperty,
	type ParsedRhizomeProperty,
	parseInlineDocument,
	scanHtmlAndMathRanges,
	TASK_LINE_RE,
	type TextRange,
} from '@core/scanner';
import { hasDoNotIndexFrontmatterText } from '@core/templates';

/** Carrier form of a row rendered in the read-only Inline Properties Sidebar. */
export type InlinePropertySidebarCarrier = 'single' | 'pair' | 'bare' | 'dataview';

/** Single flattened inline data-property row extracted for the Inline Properties Sidebar. */
export interface InlinePropertySidebarRow {
	readonly source: 'rhizome' | 'dataview';
	readonly carrier: InlinePropertySidebarCarrier;
	readonly sigil: '.' | '!' | '~' | null;
	/** 1-based document line number. */
	readonly lineNumber: number;
	readonly key: string;
	readonly contexts: readonly string[];
	/** Raw parser value (`null` when blank or `null` / `Null` / `NULL`; preserves inline `#tags`). */
	readonly value: string | null;
	/** UTF-16 caret destination when clicking the row in the sidebar. */
	readonly jumpOffset: number;
}

const EMPTY_ROWS: readonly InlinePropertySidebarRow[] = Object.freeze([]);
const EMPTY_INDICES: readonly number[] = Object.freeze([]);

function computeRhizomeJumpOffset(rawLength: number, prop: ParsedRhizomeProperty): number {
	const target = prop.carrier === 'bare' ? prop.headerRange.to : prop.range.from + 3;
	return Math.max(0, Math.min(rawLength, target));
}

function computeDataviewJumpOffset(rawLength: number, dv: ParsedDataviewProperty): number {
	return Math.max(0, Math.min(rawLength, dv.range.from + 1));
}

function isTaskLineAt(rawText: string, doc: InlineParseResult, lineIndex: number): boolean {
	const lineObj = doc.scan.lines[lineIndex];
	if (!lineObj) return false;
	const lineStr = rawText.slice(lineObj.from, lineObj.to);
	if (!TASK_LINE_RE.test(lineStr)) return false;
	return TASK_LINE_RE.test(maskInlineCodeAndMath(lineStr));
}

/**
 * Extracts flattened inline data-property rows in document order (`range.from`, then classifier
 * entry index), omitting structural `PositionMarkers`, HTML-comment / LaTeX-math spans, task-line
 * Dataview signifiers, and notes carrying the `◊Rhizome` `"001"` opt-out frontmatter flag.
 */
export function extractInlinePropertySidebarRows(
	rawText: string,
	precomputedDoc?: InlineParseResult,
	precomputedHtmlAndMathRanges?: readonly TextRange[],
): readonly InlinePropertySidebarRow[] {
	if (rawText.length === 0 || hasDoNotIndexFrontmatterText(rawText)) {
		return EMPTY_ROWS;
	}

	const doc = precomputedDoc ?? parseInlineDocument(rawText);
	const rhizomeProps = doc.properties;
	const dvProps = doc.dataviewProperties;
	if (rhizomeProps.length === 0 && dvProps.length === 0) {
		return EMPTY_ROWS;
	}

	const htmlAndMathRanges =
		precomputedHtmlAndMathRanges ?? scanHtmlAndMathRanges(rawText, doc.scan.excludedRanges);
	const taskLineCache = new Map<number, boolean>();
	const out: InlinePropertySidebarRow[] = [];
	const rawLen = rawText.length;
	let rIdx = 0;
	let dIdx = 0;

	while (rIdx < rhizomeProps.length || dIdx < dvProps.length) {
		while (
			rIdx < rhizomeProps.length &&
			overlapsAnyTextRange(
				htmlAndMathRanges,
				rhizomeProps[rIdx]!.range.from,
				rhizomeProps[rIdx]!.range.to,
			)
		) {
			rIdx++;
		}
		while (dIdx < dvProps.length) {
			const candidateDv = dvProps[dIdx]!;
			if (
				overlapsAnyTextRange(
					htmlAndMathRanges,
					candidateDv.range.from,
					candidateDv.range.to,
				)
			) {
				dIdx++;
				continue;
			}
			let onTaskLine = taskLineCache.get(candidateDv.lineIndex);
			if (onTaskLine === undefined) {
				onTaskLine = isTaskLineAt(rawText, doc, candidateDv.lineIndex);
				taskLineCache.set(candidateDv.lineIndex, onTaskLine);
			}
			if (
				onTaskLine &&
				parseDataviewSignifier(candidateDv.key.trim().toLowerCase(), candidateDv.value)
					.matched
			) {
				dIdx++;
				continue;
			}
			break;
		}
		if (rIdx >= rhizomeProps.length && dIdx >= dvProps.length) break;

		const takeRhizome =
			rIdx < rhizomeProps.length &&
			(dIdx >= dvProps.length || rhizomeProps[rIdx]!.range.from <= dvProps[dIdx]!.range.from);

		if (takeRhizome) {
			const prop = rhizomeProps[rIdx++]!;
			const jumpOffset = computeRhizomeJumpOffset(rawLen, prop);
			for (const entry of prop.entries) {
				out.push({
					source: 'rhizome',
					carrier: prop.carrier,
					sigil: prop.sigil,
					lineNumber: prop.lineNumber,
					key: entry.key,
					contexts: entry.contexts,
					value: prop.value,
					jumpOffset,
				});
			}
		} else {
			const dv = dvProps[dIdx++]!;
			out.push({
				source: 'dataview',
				carrier: 'dataview',
				sigil: null,
				lineNumber: dv.lineNumber,
				key: dv.key,
				contexts: dv.contexts,
				value: dv.value,
				jumpOffset: computeDataviewJumpOffset(rawLen, dv),
			});
		}
	}

	return out.length === 0 ? EMPTY_ROWS : out;
}

function areStringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
	if (a === b) return true;
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

/**
 * Checks whether two sidebar row lists render identical `Line`, `Key`, `Contexts`, and `Value`
 * table cells so `docChanged` transactions outside inline properties skip DOM table rebuilds.
 */
export function areSidebarRowListsEqual(
	a: readonly InlinePropertySidebarRow[],
	b: readonly InlinePropertySidebarRow[],
): boolean {
	if (a === b) return true;
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		const left = a[i]!;
		const right = b[i]!;
		if (
			left.source !== right.source ||
			left.carrier !== right.carrier ||
			left.sigil !== right.sigil ||
			left.lineNumber !== right.lineNumber ||
			left.key !== right.key ||
			left.value !== right.value ||
			!areStringArraysEqual(left.contexts, right.contexts)
		) {
			return false;
		}
	}
	return true;
}

/**
 * Returns the 0-based indices of all sidebar rows located on `caretLineNumber` (1-based).
 */
export function findActiveSidebarRowIndices(
	rows: readonly InlinePropertySidebarRow[],
	caretLineNumber: number | null,
): readonly number[] {
	if (caretLineNumber === null || caretLineNumber < 1 || rows.length === 0) {
		return EMPTY_INDICES;
	}
	const indices: number[] = [];
	for (let i = 0; i < rows.length; i++) {
		if (rows[i]!.lineNumber === caretLineNumber) {
			indices.push(i);
		}
	}
	return indices.length === 0 ? EMPTY_INDICES : indices;
}

/**
 * Converts a UTF-16 character `offset` in `rawText` into a 0-based `{ line, ch }` editor position.
 */
export function offsetToLineChPosition(
	rawText: string,
	offset: number,
): { readonly line: number; readonly ch: number } {
	const clamped = Math.max(0, Math.min(rawText.length, offset));
	let line = 0;
	let lineStart = 0;
	for (let i = 0; i < clamped; i++) {
		if (rawText.charCodeAt(i) === 0x0a) {
			line++;
			lineStart = i + 1;
		}
	}
	return { line, ch: clamped - lineStart };
}
