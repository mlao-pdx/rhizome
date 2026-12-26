import type { Text } from '@codemirror/state';
import { inspectMarkdownTaskLineOwnership } from '@core/scanner';
import type { RhizomeCodeBlockFlavor } from '@core/templates';
import type { FencedRhizomeBlock } from './rhizome-code-blocks';
import { resolveZone1OrExcludedFence } from './rhizome-editor-zone-block';
import { makeInertZone } from './rhizome-editor-zone-delims';
import { resolveZone4OrComment } from './rhizome-editor-zone-inline';
import {
	getCachedClassifiedMarkdownLines,
	getCachedInlineEditorDoc,
	isRangeExcludedForProseInline,
} from './rhizome-inline-doc-cache';
import { getCachedRhizomeInlineSpans } from './rhizome-inline-spans';
import { splitTableCellRanges } from './rhizome-markdown-context';

/**
 * Delimiter metadata for a `{{ ... }}` output tag or `{% ... %}` control tag in Zone 1.
 */
export interface TemplateDelimiterSpan {
	readonly kind: 'output' | 'tag';
	readonly tagName: string | null;
	readonly from: number;
	readonly to: number;
	readonly innerFrom: number;
	readonly innerTo: number;
	readonly closed: boolean;
	readonly leftTrim: boolean;
	readonly rightTrim: boolean;
	readonly slice: string;
}

/**
 * Zone 4 inline property or standalone `PositionMarker` carrier kind.
 */
type InlinePropertyCarrierZone = 'single' | 'pair' | 'bare' | 'position-marker';

/**
 * Rich discriminated result returned by `resolveEditorZone` for CM6 typing aids,
 * block authoring commands, and `EditorSuggest` trigger resolution.
 */
export type ResolvedEditorZone =
	| {
			readonly zone: 'fence-info';
			readonly fenceLineNumber: number;
			readonly fenceFrom: number;
			readonly fenceTo: number;
			readonly marker: string;
			readonly flavor: RhizomeCodeBlockFlavor | null;
			readonly infoText: string;
			readonly enclosingBlock: FencedRhizomeBlock | null;
	  }
	| {
			readonly zone: 'template-outer';
			readonly enclosingBlock: FencedRhizomeBlock;
			readonly delimiter: TemplateDelimiterSpan | null;
			readonly touchingDelimiter: TemplateDelimiterSpan | null;
	  }
	| {
			readonly zone: 'rhizome-script';
			readonly enclosingBlock: FencedRhizomeBlock;
			readonly tagFrom: number;
			readonly tagTo: number;
			readonly scriptBodyFrom: number;
			readonly scriptBodyTo: number;
			readonly closed: boolean;
			readonly leftTrim: boolean;
			readonly rightTrim: boolean;
			readonly lineSlice: string;
			readonly lineStartOffset: number;
	  }
	| {
			readonly zone: 'query-body';
			readonly enclosingBlock: FencedRhizomeBlock;
			readonly inScript: boolean;
			readonly bodyFrom: number;
			readonly bodyTo: number;
			readonly slice: string;
			readonly sliceStartOffset: number;
	  }
	| {
			readonly zone: 'inline-lozenge';
			readonly isTableRow: boolean;
			readonly backtickCount: number;
			readonly spanFrom: number;
			readonly spanTo: number;
			readonly interiorFrom: number;
			readonly interiorTo: number;
			readonly rawInterior: string;
			readonly closed: boolean;
	  }
	| {
			readonly zone: 'inline-property';
			readonly carrier: InlinePropertyCarrierZone;
			readonly from: number;
			readonly to: number;
			readonly colonColonOffset: number | null;
	  }
	| {
			readonly zone: 'task-line';
			readonly lineFrom: number;
			readonly lineTo: number;
			readonly symbol: string;
	  }
	| {
			readonly zone: 'inert';
			readonly enclosingBlock: FencedRhizomeBlock | null;
			readonly touchingDelimiter: TemplateDelimiterSpan | null;
			readonly inRawBlock: boolean;
			readonly inComment: boolean;
			readonly inRhizomeScript: boolean;
			readonly onClosingFence: boolean;
	  };

const UNCLOSED_LOZENGE_RE = /^\s*\u25CA(?:[\s\u00A0]|$)/;

function findUnclosedInlineLozengeOnLine(
	doc: Text,
	cursorOffset: number,
): Extract<ResolvedEditorZone, { readonly zone: 'inline-lozenge' }> | null {
	const line = doc.lineAt(cursorOffset);
	const target = getCachedClassifiedMarkdownLines(doc)[line.number - 1];
	if (!target || target.skipLine) return null;

	const checkSeg = (
		segRaw: string,
		segMasked: string,
		segOffset: number,
		isTableRow: boolean,
	): Extract<ResolvedEditorZone, { readonly zone: 'inline-lozenge' }> | null => {
		const localCh = cursorOffset - segOffset;
		if (localCh <= 0 || localCh > segRaw.length) return null;
		let i = localCh - 1;
		while (i >= 0) {
			if (segMasked[i] !== '`') {
				i--;
				continue;
			}
			let runStart = i;
			while (runStart > 0 && segMasked[runStart - 1] === '`') runStart--;
			const tickLen = i - runStart + 1;
			const interior = segRaw.slice(i + 1, localCh);
			const interiorMasked = segMasked.slice(i + 1, localCh);
			if (!interiorMasked.includes('`') && UNCLOSED_LOZENGE_RE.test(interior)) {
				return {
					zone: 'inline-lozenge',
					isTableRow,
					backtickCount: tickLen,
					spanFrom: segOffset + runStart,
					spanTo: cursorOffset,
					interiorFrom: segOffset + i + 1,
					interiorTo: cursorOffset,
					rawInterior: segRaw.slice(i + 1),
					closed: false,
				};
			}
			i = runStart - 1;
		}
		return null;
	};

	if (target.isTableRow) {
		const restRaw = target.rawText.slice(target.quotePrefixLen);
		const restMasked = target.maskedText.slice(target.quotePrefixLen);
		for (const cell of splitTableCellRanges(restRaw)) {
			const hit = checkSeg(
				restRaw.slice(cell.start, cell.end),
				restMasked.slice(cell.start, cell.end),
				line.from + target.quotePrefixLen + cell.start,
				true,
			);
			if (hit) return hit;
		}
		return null;
	}
	return checkSeg(target.rawText, target.maskedText, line.from, false);
}

/**
 * Classifies `cursorOffset` inside `doc` into one of Rhizome's 4 active authoring zones
 * (`Zones 1, 3, 4, 5`) or `'inert'`.
 */
export function resolveEditorZone(
	doc: Text,
	cursorOffset: number,
	configDir?: string | null,
): ResolvedEditorZone {
	const clamped = Math.max(0, Math.min(doc.length, cursorOffset));

	const zone1 = resolveZone1OrExcludedFence(doc, clamped, configDir);
	if (zone1 !== null) return zone1;

	for (const span of getCachedRhizomeInlineSpans(doc)) {
		const interiorTo = span.spanTo - span.backtickCount;
		if (clamped >= span.interiorFrom && clamped <= interiorTo) {
			return {
				zone: 'inline-lozenge',
				isTableRow: span.unescapeTablePipes,
				backtickCount: span.backtickCount,
				spanFrom: span.spanFrom,
				spanTo: span.spanTo,
				interiorFrom: span.interiorFrom,
				interiorTo,
				rawInterior: span.rawInterior,
				closed: true,
			};
		}
	}
	const unclosedLozenge = findUnclosedInlineLozengeOnLine(doc, clamped);
	if (unclosedLozenge !== null) return unclosedLozenge;

	const zone4 = resolveZone4OrComment(doc, clamped);
	if (zone4 !== null) return zone4;

	const line = doc.lineAt(clamped);
	const classified = getCachedClassifiedMarkdownLines(doc)[line.number - 1];
	if (!classified || classified.skipLine) {
		return makeInertZone();
	}
	if (isRangeExcludedForProseInline(getCachedInlineEditorDoc(doc), clamped, clamped)) {
		return makeInertZone();
	}
	const taskInfo = inspectMarkdownTaskLineOwnership(classified.rawText, classified.maskedText);
	if (taskInfo !== null && !taskInfo.isForeign) {
		return {
			zone: 'task-line',
			lineFrom: line.from,
			lineTo: line.to,
			symbol: taskInfo.symbol,
		};
	}

	return makeInertZone();
}
