import { resolveArgListSlotCompletion } from './completion-arglist-slots';
import { analyzeBlockTagContext, resolveAuthoringFolderRole } from './completion-block-context';
import type { LanguageCatalogProvider, LocalCodeBlockSymbols } from './completion-catalog-types';
import { resolveInlinePropertyCompletions } from './completion-classifier-slots';
import { resolveExpressionSliceCompletions } from './completion-expr-slots';
import { buildTagNameCompletions, resolveFenceInfoCompletion } from './completion-fence-and-tags';
import { extractLocalCodeBlockSymbols } from './completion-local-symbols';
import {
	type AuthoringFolderRole,
	type CompletionZoneKind,
	getCompletionRegistry,
} from './completion-registry';
import {
	locateEnclosingScriptBody,
	resolveEnclosingScriptStatement,
} from './completion-script-statement';
import { resolveTagCatalogSlotCompletion } from './completion-tag-catalog-slots';

export * from './completion-catalog-types';
export { extractLocalCodeBlockSymbols, resolveAuthoringFolderRole };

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
		| 'uncertain-threshold'
		| 'vault-property'
		| 'classifier-context'
		| 'partial-path'
		| 'layout-path'
		| 'param-var-path'
		| 'layout-block-slot'
		| 'export-path'
		| 'vault-path'
		| 'target-marker'
		| 'local-symbol'
		| 'target-subpath'
		| 'vault-tag'
		| 'callout-type'
		| 'intl-value';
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
	readonly inlineColonColonOffset?: number | null | undefined;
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
	readonly enclosingQueryName?: string | null | undefined;
	readonly hasUncertainProperty?: ((propertyName: string) => boolean) | undefined;
	readonly catalog?: LanguageCatalogProvider | undefined;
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
		return resolveInlinePropertyCompletions(input);
	}

	const blockSource = input.blockSource ?? '';
	const blockBodyFrom = input.blockBodyFrom ?? 0;
	const cursorRelInBlock = Math.max(0, input.cursorOffset - blockBodyFrom);
	let computedLocalSymbols: LocalCodeBlockSymbols | null | undefined;
	const getLocalSymbols = (): LocalCodeBlockSymbols | null => {
		if (computedLocalSymbols !== undefined) return computedLocalSymbols;
		computedLocalSymbols =
			blockSource.length > 0
				? extractLocalCodeBlockSymbols(blockSource, cursorRelInBlock, {
						folderRole,
						enclosingQueryName: input.enclosingQueryName,
						resolveTargetContract: input.catalog
							? (k, p) => input.catalog!.resolveTargetContract(k, p)
							: undefined,
					})
				: null;
		return computedLocalSymbols;
	};
	const blockCtx =
		input.zone === 'template-outer' || input.zone === 'rhizome-script'
			? analyzeBlockTagContext(blockSource, cursorRelInBlock)
			: {
					openTagStack: [],
					innermostOpenTag: null,
					inForLoop: false,
					inIfBranch: false,
					isTopLevel: true,
					hasImpureProducerTag: false,
				};

	const resolveTagArgumentSlice = (
		zone: 'template-outer' | 'rhizome-script',
		tagName: string,
		argTextBeforeCursor: string,
		textAfterCursor: string,
		argOffset: number,
	): LanguageCompletionResult | null => {
		const tagMeta = Object.hasOwn(reg.tags, tagName) ? reg.tags[tagName] : undefined;
		const tagCatRes = resolveTagCatalogSlotCompletion({
			tagName,
			argTextBeforeCursor,
			textAfterCursor,
			toDocOffset: (rel) => argOffset + rel,
			cursorDocOffset: input.cursorOffset,
			catalog: input.catalog,
			getLocalSymbols,
		});
		if (tagCatRes) return tagCatRes;
		const exprRes = resolveExpressionSliceCompletions({
			zone,
			rawBeforeCursor: argTextBeforeCursor,
			rawAfterCursor: textAfterCursor,
			sliceStartDocOffset: argOffset,
			cursorDocOffset: input.cursorOffset,
			isTableRow: false,
			inForLoop: blockCtx.inForLoop,
			inExportStatement: tagName === 'export',
			hasUncertainProperty: input.hasUncertainProperty,
			catalog: input.catalog,
			getLocalSymbols,
		});
		if (exprRes && exprRes.slotKind !== 'local-symbol') return exprRes;
		if (tagMeta) {
			const argRes = resolveArgListSlotCompletion({
				kind: 'tag',
				meta: tagMeta,
				argTextBeforeCursor,
				textAfterCursor,
				toDocOffset: (rel) => argOffset + rel,
				cursorDocOffset: input.cursorOffset,
			});
			if (argRes) return argRes;
		}
		return exprRes;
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
				return resolveTagArgumentSlice(
					'template-outer',
					tagHead[2]!,
					tagHead[3]!,
					innerAfter,
					delim.innerFrom + tagHead[1]!.length,
				);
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
			catalog: input.catalog,
			getLocalSymbols,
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
		return resolveTagArgumentSlice(
			'rhizome-script',
			stmtHead[2]!,
			stmtHead[3]!,
			after,
			sliceStart + stmtHead[1]!.length,
		);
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
		catalog: input.catalog,
		getLocalSymbols,
	});
}
