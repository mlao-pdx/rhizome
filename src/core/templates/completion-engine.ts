import { resolveArgListSlotCompletion } from './completion-arglist-slots';
import {
	analyzeBlockTagContext,
	filterAndSortCandidates,
	resolveAuthoringFolderRole,
} from './completion-block-context';
import { resolveExpressionSliceCompletions } from './completion-expr-slots';
import { buildTagNameCompletions, resolveFenceInfoCompletion } from './completion-fence-and-tags';
import {
	type AuthoringFolderRole,
	type CompletionZoneKind,
	getCompletionRegistry,
} from './completion-registry';
import {
	locateEnclosingScriptBody,
	resolveEnclosingScriptStatement,
} from './completion-script-statement';

export { resolveAuthoringFolderRole };

/**
 * Visual category badge & Lucide icon descriptor rendered by `RhizomeLanguageSuggest`.
 */
export interface LanguageCompletionCandidate {
	/** Canonical token or label shown in `.suggestion-title` and fuzzy-matched against `query`. */
	readonly label: string;
	/** Optional secondary signature or hint rendered in `.suggestion-content .suggestion-note`. */
	readonly detail?: string | undefined;
	/** Category badge text rendered in `.suggestion-aux .suggestion-note` (e.g. `'Tag'`, `'Filter'`). */
	readonly categoryBadge: string;
	/** Lucide icon ID (without `'lucide-'` prefix) or emoji swatch for `.suggestion-icon`. */
	readonly icon: string;
	/** Whether `icon` is a literal emoji swatch (`🔴`..`🟣`) rather than a Lucide icon ID. */
	readonly isEmojiIcon?: boolean | undefined;
	/** Exact replacement string written between `replaceFrom` and `replaceTo`. */
	readonly insertText: string;
	/**
	 * UTF-16 offset relative to the start of `insertText` where the cursor is placed after
	 * insertion (defaults to `insertText.length`).
	 */
	readonly cursorOffsetInInsert?: number | undefined;
	/** Priority boost tier (`0` = normal, higher = ranked ahead before/with fuzzy score). */
	readonly boostTier?: number | undefined;
	/** Stable tie-break order within the same boost tier and fuzzy score. */
	readonly sortOrder: number;
}

/**
 * Trigger span and ranked candidate list resolved for a cursor position.
 */
export interface LanguageCompletionResult {
	readonly slotKind:
		| 'fence-language'
		| 'fence-arg'
		| 'tag-name'
		| 'filter-name'
		| 'at-token'
		| 'dot-subfield'
		| 'correlated-subfield'
		| 'operator-or-clause'
		| 'epistemic-status'
		| 'numeric-unit'
		| 'search-kwarg'
		| 'graph-arrow'
		| 'query-enum'
		| 'position-marker'
		| 'arg-option-key'
		| 'arg-enum-value'
		| 'mandatory-as'
		| 'uncertain-threshold';
	readonly triggerFrom: number;
	readonly triggerTo: number;
	readonly replaceFrom: number;
	readonly replaceTo: number;
	readonly query: string;
	readonly candidates: readonly LanguageCompletionCandidate[];
}

/**
 * Pure, host-agnostic input describing the active cursor zone and surrounding slice.
 */
export interface LanguageCompletionInput {
	readonly zone: CompletionZoneKind;
	readonly docText: string;
	readonly cursorOffset: number;
	readonly folderRole?: AuthoringFolderRole | undefined;
	readonly blockSource?: string | undefined;
	readonly blockBodyFrom?: number | undefined;
	readonly scriptBodyFrom?: number | undefined;
	readonly scriptBodyTo?: number | undefined;
	readonly activeSlice?: string | undefined;
	readonly activeSliceFrom?: number | undefined;
	readonly fenceInfoText?: string | undefined;
	readonly fenceLineFrom?: number | undefined;
	readonly fenceMarkerEndOffset?: number | undefined;
	readonly inlineCarrier?: 'single' | 'pair' | 'bare' | 'position-marker' | undefined;
	readonly isTableRow?: boolean | undefined;
	readonly delimiter?:
		| {
				readonly kind: 'output' | 'tag';
				readonly tagName: string | null;
				readonly from: number;
				readonly to: number;
				readonly innerFrom: number;
				readonly innerTo: number;
				readonly closed: boolean;
		  }
		| null
		| undefined;
	readonly hasUncertainProperty?: ((propertyName: string) => boolean) | undefined;
}

/**
 * Pure static-grammar (Category 2) and contextual follow-up (Category 4) completion resolver.
 */
export function resolveStaticLanguageCompletions(
	input: LanguageCompletionInput,
): LanguageCompletionResult | null {
	const folderRole = input.folderRole ?? 'note';
	const reg = getCompletionRegistry();

	if (input.zone === 'fence-info') {
		return resolveFenceInfoCompletion(input);
	}

	if (input.zone === 'inline-property') {
		if (input.inlineCarrier !== undefined && input.inlineCarrier !== 'position-marker') {
			return null;
		}
		const sliceStart = input.activeSliceFrom ?? 0;
		const slice = input.activeSlice ?? input.docText;
		const before = slice.slice(0, Math.max(0, input.cursorOffset - sliceStart));
		const markerMatch = /^\s*%%[!.?~]?\s*(◊?[a-zA-Z]*)$/.exec(before);
		if (!markerMatch) return null;
		const prefix = markerMatch[1]!;
		const tf = input.cursorOffset - prefix.length;
		const candidates: LanguageCompletionCandidate[] = reg.search.positionMarkerDirectives.map(
			(d, idx) => ({
				label: d,
				detail: 'Template target insertion marker',
				categoryBadge: 'Marker',
				icon: 'map-pin',
				insertText: d,
				sortOrder: idx,
			}),
		);
		const ranked = filterAndSortCandidates(candidates, prefix.replace(/^◊/, ''));
		return ranked.length === 0
			? null
			: {
					slotKind: 'position-marker',
					triggerFrom: tf,
					triggerTo: input.cursorOffset,
					replaceFrom: tf,
					replaceTo: input.cursorOffset,
					query: prefix,
					candidates: ranked,
				};
	}

	const blockSource = input.blockSource ?? '';
	const blockBodyFrom = input.blockBodyFrom ?? 0;
	const blockCtx =
		input.zone === 'template-outer' || input.zone === 'rhizome-script'
			? analyzeBlockTagContext(blockSource, Math.max(0, input.cursorOffset - blockBodyFrom))
			: {
					openTagStack: [],
					innermostOpenTag: null,
					inForLoop: false,
					inIfBranch: false,
					isTopLevel: true,
					hasImpureProducerTag: false,
				};

	if (input.zone === 'template-outer') {
		const delim = input.delimiter;
		if (!delim || input.cursorOffset < delim.innerFrom || input.cursorOffset > delim.innerTo) {
			return null;
		}
		const innerBefore = input.docText.slice(delim.innerFrom, input.cursorOffset);
		const innerAfter = input.docText.slice(input.cursorOffset, delim.innerTo);

		if (delim.kind === 'tag') {
			const tagNameSlot = /^(\s*)([a-zA-Z0-9_-]*)$/.exec(innerBefore);
			if (tagNameSlot) {
				return buildTagNameCompletions(
					tagNameSlot[2]!,
					delim.innerFrom + tagNameSlot[1]!.length,
					input.cursorOffset,
					folderRole,
					false,
					blockCtx,
				);
			}
			const tagHead = /^(\s*([a-zA-Z_][a-zA-Z0-9_-]*)\s+)(.*)$/s.exec(innerBefore);
			if (tagHead) {
				const tagName = tagHead[2]!;
				const tagMeta = Object.hasOwn(reg.tags, tagName) ? reg.tags[tagName] : undefined;
				const argOffset = delim.innerFrom + tagHead[1]!.length;
				const exprRes = resolveExpressionSliceCompletions({
					zone: 'template-outer',
					rawBeforeCursor: tagHead[3]!,
					rawAfterCursor: innerAfter,
					sliceStartDocOffset: argOffset,
					cursorDocOffset: input.cursorOffset,
					isTableRow: false,
					inForLoop: blockCtx.inForLoop,
					inExportStatement: tagName === 'export',
					hasUncertainProperty: input.hasUncertainProperty,
				});
				if (exprRes) return exprRes;
				if (tagMeta) {
					return resolveArgListSlotCompletion({
						kind: 'tag',
						meta: tagMeta,
						argTextBeforeCursor: tagHead[3]!,
						textAfterCursor: innerAfter,
						toDocOffset: (rel) => argOffset + rel,
						cursorDocOffset: input.cursorOffset,
					});
				}
			}
			return null;
		}

		return resolveExpressionSliceCompletions({
			zone: 'template-outer',
			rawBeforeCursor: innerBefore,
			rawAfterCursor: innerAfter,
			sliceStartDocOffset: delim.innerFrom,
			cursorDocOffset: input.cursorOffset,
			isTableRow: false,
			inForLoop: blockCtx.inForLoop,
			inExportStatement: false,
			hasUncertainProperty: input.hasUncertainProperty,
		});
	}

	if (input.zone === 'rhizome-script') {
		const cursorInBlock = Math.max(0, input.cursorOffset - blockBodyFrom);
		const scriptBounds =
			input.scriptBodyFrom !== undefined && input.scriptBodyTo !== undefined
				? {
						start: Math.max(0, input.scriptBodyFrom - blockBodyFrom),
						end: Math.max(0, input.scriptBodyTo - blockBodyFrom),
					}
				: blockSource.length > 0
					? locateEnclosingScriptBody(blockSource, cursorInBlock)
					: null;

		let sliceStart = input.activeSliceFrom ?? 0;
		let slice = input.activeSlice ?? '';
		let isContinuationLine = false;
		if (scriptBounds) {
			const resolvedStmt = resolveEnclosingScriptStatement(
				blockSource,
				scriptBounds.start,
				scriptBounds.end,
				cursorInBlock,
			);
			sliceStart = blockBodyFrom + resolvedStmt.sliceStartInBlock;
			slice = resolvedStmt.slice;
			isContinuationLine = resolvedStmt.isContinuationLine;
		}

		const rel = Math.max(0, Math.min(slice.length, input.cursorOffset - sliceStart));
		const before = slice.slice(0, rel);
		const after = slice.slice(rel);
		if (!isContinuationLine && /^\s*#/.test(before)) return null;

		const stmtSlot = !isContinuationLine ? /^(\s*)([a-zA-Z0-9_-]*)$/.exec(before) : null;
		if (stmtSlot) {
			return buildTagNameCompletions(
				stmtSlot[2]!,
				sliceStart + stmtSlot[1]!.length,
				input.cursorOffset,
				folderRole,
				true,
				blockCtx,
			);
		}
		const stmtHead = /^(\s*([a-zA-Z_][a-zA-Z0-9_-]*)\s+)(.*)$/s.exec(before);
		if (!stmtHead) return null;
		const tagName = stmtHead[2]!;
		const tagMeta = Object.hasOwn(reg.tags, tagName) ? reg.tags[tagName] : undefined;
		const argOffset = sliceStart + stmtHead[1]!.length;
		const exprRes = resolveExpressionSliceCompletions({
			zone: 'rhizome-script',
			rawBeforeCursor: stmtHead[3]!,
			rawAfterCursor: after,
			sliceStartDocOffset: argOffset,
			cursorDocOffset: input.cursorOffset,
			isTableRow: false,
			inForLoop: blockCtx.inForLoop,
			inExportStatement: tagName === 'export',
			hasUncertainProperty: input.hasUncertainProperty,
		});
		if (exprRes) return exprRes;
		if (tagMeta) {
			return resolveArgListSlotCompletion({
				kind: 'tag',
				meta: tagMeta,
				argTextBeforeCursor: stmtHead[3]!,
				textAfterCursor: after,
				toDocOffset: (relIdx) => argOffset + relIdx,
				cursorDocOffset: input.cursorOffset,
			});
		}
		return null;
	}

	const sliceStart = input.activeSliceFrom ?? 0;
	const slice = input.activeSlice ?? '';
	const rel = Math.max(0, Math.min(slice.length, input.cursorOffset - sliceStart));
	let exprOffset = sliceStart;
	let before = slice.slice(0, rel);
	if (input.zone === 'inline-lozenge' && before.startsWith('◊')) {
		exprOffset += 1;
		before = before.slice(1);
	}
	return resolveExpressionSliceCompletions({
		zone: input.zone,
		rawBeforeCursor: before,
		rawAfterCursor: slice.slice(rel),
		sliceStartDocOffset: exprOffset,
		cursorDocOffset: input.cursorOffset,
		isTableRow: input.isTableRow ?? false,
		inForLoop: false,
		inExportStatement: false,
		hasUncertainProperty: input.hasUncertainProperty,
	});
}
