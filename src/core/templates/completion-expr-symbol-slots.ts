import { formatCanonicalExportPath } from '@core/search';
import { filterAndSortCandidates } from './completion-block-context';
import type { LanguageCatalogProvider, LocalCodeBlockSymbols } from './completion-catalog-types';
import type { LanguageCompletionCandidate, LanguageCompletionResult } from './completion-engine';
import { buildExportPathCompletions } from './completion-export-and-callout-slots';

/**
 * Resolves `@import.^`, `@input.^`, `query.^`, local `<var>.^` dot-paths, local root variable
 * prefixes, and fenced `#tag` completions inside expressions.
 */
export function resolveDynamicExprSymbolOrTagCompletion(params: {
	readonly zone: 'query-body' | 'template-outer' | 'rhizome-script' | 'inline-lozenge';
	readonly text: string;
	readonly afterText: string;
	readonly inQuote: boolean;
	readonly inTilde: boolean;
	readonly toDocOffset: (rel: number) => number;
	readonly cursorDocOffset: number;
	readonly catalog: LanguageCatalogProvider | undefined;
	readonly getLocalSymbols: () => LocalCodeBlockSymbols | null;
	readonly bareLocalVarsOnly?: boolean | undefined;
}): LanguageCompletionResult | null {
	const {
		zone,
		text,
		afterText,
		inQuote,
		inTilde,
		toDocOffset,
		cursorDocOffset,
		catalog,
		getLocalSymbols,
		bareLocalVarsOnly = false,
	} = params;
	if (inTilde) return null;

	if (inQuote) {
		if (bareLocalVarsOnly) return null;
		if (zone !== 'template-outer' && zone !== 'rhizome-script') return null;
		if (!catalog || catalog.isExternalSuggestionOpen?.() === true) return null;
		const tagLitMatch = /(["'])(#[A-Za-z0-9_/-]*)$/.exec(text);
		if (!tagLitMatch) return null;
		const quoteChar = tagLitMatch[1]!;
		const tagPrefix = tagLitMatch[2]!;
		const tagQuery = tagPrefix.slice(1);
		const quoteOpenRel = text.length - tagPrefix.length - 1;
		const triggerFrom = toDocOffset(quoteOpenRel + 2);
		const replaceFrom = toDocOffset(quoteOpenRel);
		const closeIdx = afterText.indexOf(quoteChar);
		const replaceTo =
			closeIdx !== -1 && !/[\r\n,]/.test(afterText.slice(0, closeIdx))
				? cursorDocOffset + closeIdx + 1
				: cursorDocOffset;
		const candidates: LanguageCompletionCandidate[] = catalog.getVaultTags().map((t, idx) => ({
			label: t,
			categoryBadge: 'Tag',
			icon: 'hash',
			insertText: `${quoteChar}${t}${quoteChar}`,
			sortOrder: idx,
		}));
		const ranked = filterAndSortCandidates(candidates, tagQuery);
		return ranked.length === 0
			? null
			: {
					slotKind: 'vault-tag',
					triggerFrom,
					triggerTo: cursorDocOffset,
					replaceFrom,
					replaceTo,
					query: tagQuery,
					candidates: ranked,
				};
	}

	if (!bareLocalVarsOnly && zone === 'query-body') {
		const queryTagMatch = /(?:^|[\s([,!&|])(#[A-Za-z0-9_/-]*)$/.exec(text);
		if (queryTagMatch && catalog) {
			if (catalog.isExternalSuggestionOpen?.() === true) return null;
			const tagPrefix = queryTagMatch[1]!;
			const tagQuery = tagPrefix.slice(1);
			const replaceFrom = toDocOffset(text.length - tagPrefix.length);
			const triggerFrom = toDocOffset(text.length - tagQuery.length);
			const candidates: LanguageCompletionCandidate[] = catalog
				.getVaultTags()
				.map((t, idx) => ({
					label: t,
					categoryBadge: 'Tag',
					icon: 'hash',
					insertText: t,
					sortOrder: idx,
				}));
			const ranked = filterAndSortCandidates(candidates, tagQuery);
			return ranked.length === 0
				? null
				: {
						slotKind: 'vault-tag',
						triggerFrom,
						triggerTo: cursorDocOffset,
						replaceFrom,
						replaceTo: cursorDocOffset,
						query: tagQuery,
						candidates: ranked,
					};
		}
	}

	if (!bareLocalVarsOnly) {
		const atImportMatch = /(?:^|[^A-Za-z0-9_.])@import\.([A-Za-z0-9_.[\]"'-]*)$/.exec(text);
		if (atImportMatch && catalog) {
			const query = atImportMatch[1]!;
			const triggerFrom = toDocOffset(text.length - query.length);
			return buildExportPathCompletions(query, triggerFrom, cursorDocOffset, catalog, false);
		}

		const atInputMatch = /(?:^|[^A-Za-z0-9_.])@input\.([A-Za-z0-9_.[\]"'-]*)$/.exec(text);
		if (atInputMatch) {
			const localSymbols = getLocalSymbols();
			if (!localSymbols) return null;
			const query = atInputMatch[1]!;
			const triggerFrom = toDocOffset(text.length - query.length);
			const candidates: LanguageCompletionCandidate[] = localSymbols.inputPaths.map(
				(segs, idx) => {
					const formatted = formatCanonicalExportPath(segs);
					return {
						label: formatted,
						categoryBadge: 'Template input',
						icon: 'form-input',
						insertText: formatted,
						sortOrder: idx,
					};
				},
			);
			const ranked = filterAndSortCandidates(candidates, query);
			return ranked.length === 0
				? null
				: {
						slotKind: 'local-symbol',
						triggerFrom,
						triggerTo: cursorDocOffset,
						replaceFrom: triggerFrom,
						replaceTo: cursorDocOffset,
						query,
						candidates: ranked,
					};
		}

		const queryDotMatch = /(?:^|[^A-Za-z0-9_@.])query\.([A-Za-z0-9_]*)$/.exec(text);
		if (queryDotMatch) {
			const localSymbols = getLocalSymbols();
			if (!localSymbols || localSymbols.queryNames.length === 0) return null;
			const prefix = queryDotMatch[1]!;
			const triggerFrom = toDocOffset(text.length - prefix.length);
			const candidates: LanguageCompletionCandidate[] = localSymbols.queryNames.map(
				(qName, idx) => ({
					label: qName,
					detail: 'Declared {% query %} result list',
					categoryBadge: 'Query',
					icon: 'database',
					insertText: qName,
					boostTier: 40,
					sortOrder: idx,
				}),
			);
			const ranked = filterAndSortCandidates(candidates, prefix);
			return ranked.length === 0
				? null
				: {
						slotKind: 'local-symbol',
						triggerFrom,
						triggerTo: cursorDocOffset,
						replaceFrom: triggerFrom,
						replaceTo: cursorDocOffset,
						query: prefix,
						candidates: ranked,
					};
		}

		const localDotMatch =
			/(?:^|[^A-Za-z0-9_@.])([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)\.([A-Za-z0-9_]*)$/.exec(
				text,
			);
		if (localDotMatch && zone !== 'query-body') {
			const localSymbols = getLocalSymbols();
			if (!localSymbols || localSymbols.localVars.length === 0) return null;
			const chainSegs = localDotMatch[1]!.split('.');
			const prefix = localDotMatch[2]!;
			const triggerFrom = toDocOffset(text.length - prefix.length);
			const seenChild = new Set<string>();
			const candidates: LanguageCompletionCandidate[] = [];
			let order = 0;
			for (const lv of localSymbols.localVars) {
				if (
					lv.segments.length > chainSegs.length &&
					chainSegs.every((s, idx) => lv.segments[idx] === s)
				) {
					const nextSeg = lv.segments[chainSegs.length]!;
					if (!seenChild.has(nextSeg)) {
						seenChild.add(nextSeg);
						candidates.push({
							label: nextSeg,
							...(lv.detail !== undefined ? { detail: lv.detail } : {}),
							categoryBadge: `Local (${lv.sourceKind})`,
							icon: 'variable',
							insertText: nextSeg,
							boostTier: 45,
							sortOrder: order++,
						});
					}
				}
			}
			if (candidates.length > 0) {
				const ranked = filterAndSortCandidates(candidates, prefix);
				if (ranked.length > 0) {
					return {
						slotKind: 'local-symbol',
						triggerFrom,
						triggerTo: cursorDocOffset,
						replaceFrom: triggerFrom,
						replaceTo: cursorDocOffset,
						query: prefix,
						candidates: ranked,
					};
				}
			}
		}
	}

	if (bareLocalVarsOnly && zone !== 'query-body') {
		const bareIdentMatch = /(?:^|[\s([,!?:=<>+\-*/%&|])([A-Za-z_][A-Za-z0-9_]*)$/.exec(text);
		if (bareIdentMatch && bareIdentMatch[1]!.length >= 1) {
			const localSymbols = getLocalSymbols();
			if (!localSymbols || localSymbols.localVars.length === 0) return null;
			const prefix = bareIdentMatch[1]!;
			const triggerFrom = toDocOffset(text.length - prefix.length);
			const seenRoot = new Set<string>();
			const candidates: LanguageCompletionCandidate[] = [];
			let order = 0;
			for (const lv of localSymbols.localVars) {
				const root = lv.segments[0]!;
				if (!seenRoot.has(root)) {
					seenRoot.add(root);
					candidates.push({
						label: root,
						...(lv.detail !== undefined && lv.segments.length === 1
							? { detail: lv.detail }
							: {}),
						categoryBadge: `Local (${lv.sourceKind})`,
						icon: 'variable',
						insertText: root,
						boostTier: 35,
						sortOrder: order++,
					});
				}
			}
			const ranked = filterAndSortCandidates(candidates, prefix);
			if (ranked.length > 0) {
				return {
					slotKind: 'local-symbol',
					triggerFrom,
					triggerTo: cursorDocOffset,
					replaceFrom: triggerFrom,
					replaceTo: cursorDocOffset,
					query: prefix,
					candidates: ranked,
				};
			}
		}
	}

	return null;
}
