import { resolveArgListSlotCompletion } from './completion-arglist-slots';
import { filterAndSortCandidates } from './completion-block-context';
import type { LanguageCompletionCandidate, LanguageCompletionResult } from './completion-engine';
import {
	resolveDotPathCompletion,
	scanExprPipelineState,
	unescapeTablePipes,
} from './completion-pipeline-scan';
import { resolveScalarAndQuerySlots } from './completion-scalar-slots';
import { type CompletionZoneKind, getCompletionRegistry } from './completion-registry';

export interface ExprSliceCompletionContext {
	readonly zone: 'query-body' | 'template-outer' | 'rhizome-script' | 'inline-lozenge';
	readonly rawBeforeCursor: string;
	readonly rawAfterCursor: string;
	readonly sliceStartDocOffset: number;
	readonly cursorDocOffset: number;
	readonly isTableRow: boolean;
	readonly inForLoop: boolean;
	readonly inExportStatement: boolean;
	readonly hasUncertainProperty?: ((propertyName: string) => boolean) | undefined;
}

function sliceRemainingFilterArgList(afterText: string): string {
	let quote: '"' | "'" | null = null;
	let inTilde = false;
	let paren = 0;
	let bracket = 0;
	let brace = 0;
	for (let i = 0; i < afterText.length; i++) {
		const ch = afterText[i]!;
		if (quote !== null) {
			if (ch === '\\') i++;
			else if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === '~') {
			inTilde = !inTilde;
			continue;
		}
		if (inTilde) continue;
		if (ch === '(') paren++;
		else if (ch === ')') {
			if (paren === 0) return afterText.slice(0, i);
			paren--;
		} else if (ch === '[') bracket++;
		else if (ch === ']') {
			if (bracket === 0) return afterText.slice(0, i);
			bracket--;
		} else if (ch === '{') brace++;
		else if (ch === '}') {
			if (brace === 0) return afterText.slice(0, i);
			brace--;
		} else if (
			paren === 0 &&
			bracket === 0 &&
			brace === 0 &&
			ch === '|' &&
			afterText[i + 1] !== '|' &&
			afterText[i - 1] !== '|'
		) {
			return afterText.slice(0, i);
		}
	}
	return afterText;
}

/**
 * Resolves expression-level static grammar and Category 4 follow-up completions.
 */
export function resolveExpressionSliceCompletions(
	ctx: ExprSliceCompletionContext,
): LanguageCompletionResult | null {
	const unescaped = unescapeTablePipes(
		ctx.rawBeforeCursor,
		ctx.sliceStartDocOffset,
		ctx.isTableRow,
	);
	const text = unescaped.text;
	const unescapedAfter = unescapeTablePipes(ctx.rawAfterCursor, 0, ctx.isTableRow).text;
	const scan = scanExprPipelineState(text);
	const reg = getCompletionRegistry();

	// 1. Filter `<ArgList>` (`| filterName: ...`) vs filter-name slot (`| <prefix>`)
	if (
		ctx.zone !== 'query-body' &&
		!scan.inQuote &&
		!scan.inTilde &&
		scan.activePipeIndex !== -1
	) {
		const afterPipe = text.slice(scan.activePipeIndex + 1);
		const filterArgMatch = /^(\s*([a-zA-Z_][a-zA-Z0-9_-]*)\s*:)(.*)$/s.exec(afterPipe);
		if (filterArgMatch) {
			const filterName = filterArgMatch[2]!;
			const filterMeta = Object.hasOwn(reg.filters, filterName)
				? reg.filters[filterName]
				: undefined;
			if (filterMeta) {
				const argStartInSlice = scan.activePipeIndex + 1 + filterArgMatch[1]!.length;
				const argResult = resolveArgListSlotCompletion({
					kind: 'filter',
					meta: filterMeta,
					argTextBeforeCursor: filterArgMatch[3]!,
					textAfterCursor: sliceRemainingFilterArgList(unescapedAfter),
					toDocOffset: (rel) => unescaped.toDocOffset(argStartInSlice + rel),
					cursorDocOffset: ctx.cursorDocOffset,
				});
				if (argResult) return argResult;
			}
		} else if (/^\s*[a-zA-Z0-9_-]*$/.test(afterPipe)) {
			const trimmed = afterPipe.trimStart();
			const startIdx = scan.activePipeIndex + 1 + (afterPipe.length - trimmed.length);
			const triggerFrom = unescaped.toDocOffset(startIdx);
			const restrictSync = ctx.zone === 'inline-lozenge' || scan.inSyncItemClosure;
			const candidates: LanguageCompletionCandidate[] = [];
			let order = 0;

			if (scan.prevStageName === 'estimate') {
				candidates.push({
					label: 'default: ~, , ~',
					detail: 'Prior fallback range when n < 3 observations',
					categoryBadge: 'Follow-up',
					icon: 'sparkles',
					insertText: 'default: ~, , ~',
					cursorOffsetInInsert: 10,
					boostTier: 100,
					sortOrder: order++,
				});
			}

			const prevIsShaping =
				scan.prevStageName !== null && reg.filters[scan.prevStageName]?.isShaping === true;
			for (const f of Object.values(reg.filters)) {
				if (restrictSync && (f.isAsync || f.isBlockLevel)) continue;
				if (ctx.inExportStatement && f.disallowedInExport) continue;
				let boostTier = 0;
				if (scan.prevStageName === 'spawn' && scan.prevStageHasArgs) {
					if (f.name === 'sum') boostTier = 85;
					else if (f.name === 'cumulative') boostTier = 84;
				} else if (scan.prevStageName === 'cumulative') {
					if (f.name === 'plot') boostTier = 90;
					else if (f.name === 'table') boostTier = 85;
					else if (f.name === 'list') boostTier = 84;
					else if (f.name === 'heading') boostTier = 83;
				} else if (prevIsShaping && f.isTerminalRenderer && f.name !== 'plot') {
					boostTier = f.name === 'table' ? 85 : f.name === 'list' ? 84 : 83;
				}
				candidates.push({
					label: f.name,
					detail: f.summary,
					categoryBadge: 'Filter',
					icon: 'filter',
					insertText: f.name,
					boostTier,
					sortOrder: order++,
				});
			}

			const ranked = filterAndSortCandidates(candidates, trimmed);
			return ranked.length === 0
				? null
				: {
						slotKind: 'filter-name',
						triggerFrom,
						triggerTo: ctx.cursorDocOffset,
						replaceFrom: triggerFrom,
						replaceTo: ctx.cursorDocOffset,
						query: trimmed,
						candidates: ranked,
					};
		}
	}

	if (scan.inQuote) return null;

	// 2. `@` temporal anchors & `@*` runtime globals
	const atMatch = /(?:^|[^a-zA-Z0-9_.])(@[a-zA-Z]*)$/.exec(text);
	if (atMatch && !scan.inTilde) {
		const token = atMatch[1]!;
		const triggerFrom = unescaped.toDocOffset(text.length - token.length);
		const candidates: LanguageCompletionCandidate[] = [];
		let idx = 0;
		for (const g of reg.atGlobals) {
			if (!(g.zones as readonly CompletionZoneKind[]).includes(ctx.zone)) continue;
			if (g.requiresForLoop && !ctx.inForLoop) continue;
			if (g.requiresItemClosure && !scan.inSyncItemClosure) continue;
			candidates.push({
				label: g.name,
				detail: g.summary,
				categoryBadge: 'Global',
				icon: 'at-sign',
				insertText: g.name,
				boostTier: g.boostedAfterWindow && scan.afterWindowInPipeline ? 90 : 10,
				sortOrder: idx++,
			});
		}
		for (const anchor of reg.search.temporalAnchors) {
			candidates.push({
				label: anchor,
				detail: 'Relative temporal anchor',
				categoryBadge: 'Temporal',
				icon: 'calendar',
				insertText: anchor,
				sortOrder: idx++,
			});
		}
		const ranked = filterAndSortCandidates(candidates, token);
		return ranked.length === 0
			? null
			: {
					slotKind: 'at-token',
					triggerFrom,
					triggerTo: ctx.cursorDocOffset,
					replaceFrom: triggerFrom,
					replaceTo: ctx.cursorDocOffset,
					query: token,
					candidates: ranked,
				};
	}

	// 3. Closed-world structural dot-paths
	if (!scan.inTilde) {
		const dotRes = resolveDotPathCompletion(
			text,
			ctx.zone,
			unescaped.toDocOffset,
			ctx.cursorDocOffset,
		);
		if (dotRes) return dotRes;
	}

	// 4. Scalar, query-specific, and operator slots
	return resolveScalarAndQuerySlots({
		zone: ctx.zone,
		text,
		inTilde: scan.inTilde,
		enclosingCorrelatedCollection: scan.enclosingCorrelatedCollection,
		unescaped,
		cursorDocOffset: ctx.cursorDocOffset,
		hasUncertainProperty: ctx.hasUncertainProperty,
	});
}
