import { formatCanonicalExportPath, parseExportPathString } from '@core/search';
import { scanTopLevelArgSegments } from './completion-arglist-slots';
import { filterAndSortCandidates } from './completion-block-context';
import type { LanguageCatalogProvider, LocalCodeBlockSymbols } from './completion-catalog-types';
import type { LanguageCompletionCandidate, LanguageCompletionResult } from './completion-engine';
import {
	resolveCalloutBlockImportExportTagSlot,
	resolveQuotedOrBareStringSlot,
	splitTrailingAsClause,
	unquoteStaticString,
} from './completion-export-and-callout-slots';

function canonicalizeTargetVarPath(rawPath: string): string {
	const parsed = parseExportPathString(rawPath);
	return parsed ? formatCanonicalExportPath(parsed) : rawPath.trim();
}

function extractAlreadyBoundVarPaths(allArgsText: string, activeSegIndex: number): Set<string> {
	const bound = new Set<string>();
	const segments = scanTopLevelArgSegments(allArgsText);
	for (let i = 1; i < segments.length; i++) {
		if (i === activeSegIndex) continue;
		const raw = segments[i]!.raw.trim();
		if (raw.length === 0) continue;
		const asSplit = splitTrailingAsClause(raw);
		if (asSplit && asSplit.rhs.length > 0) {
			bound.add(canonicalizeTargetVarPath(asSplit.rhs));
			continue;
		}
		const shorthandSegs = parseExportPathString(raw);
		if (shorthandSegs && shorthandSegs.length > 0) {
			bound.add(formatCanonicalExportPath([shorthandSegs[shorthandSegs.length - 1]!]));
			continue;
		}
		const leafMatch = /(?:^|\.)([A-Za-z_][A-Za-z0-9_]*)$/.exec(raw);
		if (leafMatch) bound.add(leafMatch[1]!);
	}
	return bound;
}

function parseStaticTargetModes(rawVal: string): readonly string[] | null {
	const single = unquoteStaticString(rawVal);
	if (single !== null) return [single];
	const t = rawVal.trim();
	if (t.startsWith('[') && t.endsWith(']')) {
		const inner = t.slice(1, -1).trim();
		if (inner.length === 0) return [];
		const items = scanTopLevelArgSegments(inner);
		const modes: string[] = [];
		for (const item of items) {
			const unquoted = unquoteStaticString(item.raw);
			if (unquoted === null) return null;
			modes.push(unquoted);
		}
		return modes;
	}
	return null;
}

function resolveTargetTagSlot(params: {
	readonly argTextBeforeCursor: string;
	readonly textAfterCursor: string;
	readonly toDocOffset: (rel: number) => number;
	readonly cursorDocOffset: number;
	readonly catalog: LanguageCatalogProvider;
}): LanguageCompletionResult | null {
	const { argTextBeforeCursor, textAfterCursor, toDocOffset, cursorDocOffset, catalog } = params;
	const segments = scanTopLevelArgSegments(argTextBeforeCursor);
	const active = segments[segments.length - 1]!;
	const activeIdx = segments.length - 1;

	if (activeIdx === 0 && active.colonIndex === -1) {
		const slot = resolveQuotedOrBareStringSlot(
			active.raw,
			active.start,
			textAfterCursor,
			toDocOffset,
			cursorDocOffset,
		);
		if (!slot || !slot.hasQuote) return null;
		const candidates: LanguageCompletionCandidate[] = [];
		let order = 0;
		for (const folder of catalog.getVaultFolderPrefixes()) {
			const ins = `${slot.quoteChar}${folder}${slot.quoteChar}`;
			candidates.push({
				label: folder,
				categoryBadge: 'Folder',
				icon: 'folder',
				insertText: ins,
				cursorOffsetInInsert: ins.length - 1,
				boostTier: 10,
				sortOrder: order++,
			});
		}
		for (const notePath of catalog.getVaultNotePaths()) {
			candidates.push({
				label: notePath,
				categoryBadge: 'Note',
				icon: 'file-text',
				insertText: `${slot.quoteChar}${notePath}${slot.quoteChar}`,
				sortOrder: order++,
			});
		}
		const ranked = filterAndSortCandidates(candidates, slot.query);
		return ranked.length === 0
			? null
			: {
					slotKind: 'vault-path',
					triggerFrom: slot.triggerFrom,
					triggerTo: cursorDocOffset,
					replaceFrom: slot.replaceFrom,
					replaceTo: slot.replaceTo,
					query: slot.query,
					candidates: ranked,
				};
	}

	if (active.colonIndex !== -1 && active.raw.slice(0, active.colonIndex).trim() === 'marker') {
		const valRaw = active.raw.slice(active.colonIndex + 1);
		const slot = resolveQuotedOrBareStringSlot(
			valRaw,
			active.start + active.colonIndex + 1,
			textAfterCursor,
			toDocOffset,
			cursorDocOffset,
		);
		if (!slot) return null;
		const staticPath = unquoteStaticString(segments[0]!.raw);
		if (!staticPath) return null;

		const allSegs = scanTopLevelArgSegments(argTextBeforeCursor + textAfterCursor);
		let allowedKinds: ReadonlySet<'prepend' | 'append'> | null = null;
		for (const s of allSegs) {
			if (s.colonIndex !== -1 && s.raw.slice(0, s.colonIndex).trim() === 'mode') {
				const parsedModes = parseStaticTargetModes(s.raw.slice(s.colonIndex + 1));
				if (parsedModes !== null) {
					const set = new Set<'prepend' | 'append'>();
					for (const m of parsedModes) {
						if (m === 'prepend' || m === 'append') set.add(m);
					}
					if (set.size === 0) return null;
					allowedKinds = set;
				}
			}
		}

		const seenLabels = new Set<string>();
		const candidates: LanguageCompletionCandidate[] = [];
		let order = 0;
		for (const pm of catalog.getPositionMarkers(staticPath)) {
			if (pm.label.length === 0) continue;
			if (allowedKinds !== null && !allowedKinds.has(pm.kind)) continue;
			if (seenLabels.has(pm.label)) continue;
			seenLabels.add(pm.label);
			candidates.push({
				label: pm.label,
				detail: `◊${pm.kind} marker`,
				categoryBadge: 'Marker',
				icon: 'map-pin',
				insertText: `${slot.quoteChar}${pm.label}${slot.quoteChar}`,
				sortOrder: order++,
			});
		}
		const ranked = filterAndSortCandidates(candidates, slot.query);
		return ranked.length === 0
			? null
			: {
					slotKind: 'target-marker',
					triggerFrom: slot.triggerFrom,
					triggerTo: cursorDocOffset,
					replaceFrom: slot.replaceFrom,
					replaceTo: slot.replaceTo,
					query: slot.query,
					candidates: ranked,
				};
	}
	return null;
}

/**
 * Resolves Category 3 tag-argument slots (`render`, `layout`, `block`, `import`, `export`, `target`, `callout`).
 */
export function resolveTagCatalogSlotCompletion(params: {
	readonly tagName: string;
	readonly argTextBeforeCursor: string;
	readonly textAfterCursor: string;
	readonly toDocOffset: (rel: number) => number;
	readonly cursorDocOffset: number;
	readonly catalog: LanguageCatalogProvider | undefined;
	readonly getLocalSymbols: () => LocalCodeBlockSymbols | null;
}): LanguageCompletionResult | null {
	const fastSlot = resolveCalloutBlockImportExportTagSlot(params);
	if (fastSlot) return fastSlot;

	const { tagName, argTextBeforeCursor, textAfterCursor, toDocOffset, cursorDocOffset, catalog } =
		params;
	if (!catalog) return null;

	if (tagName === 'render' || tagName === 'layout') {
		const kind = tagName === 'layout' ? 'layout' : 'partial';
		const segments = scanTopLevelArgSegments(argTextBeforeCursor);
		const active = segments[segments.length - 1]!;
		const activeIdx = segments.length - 1;

		if (activeIdx === 0) {
			const slot = resolveQuotedOrBareStringSlot(
				active.raw,
				active.start,
				textAfterCursor,
				toDocOffset,
				cursorDocOffset,
			);
			if (!slot) return null;
			const paths = kind === 'partial' ? catalog.getPartialPaths() : catalog.getLayoutPaths();
			const candidates: LanguageCompletionCandidate[] = [];
			let order = 0;
			if (kind === 'layout' && !slot.hasQuote) {
				candidates.push({
					label: 'none',
					detail: 'Disable inherited layout wrapper',
					categoryBadge: 'Keyword',
					icon: 'ban',
					insertText: 'none',
					boostTier: 20,
					sortOrder: order++,
				});
			}
			for (const relPath of paths) {
				candidates.push({
					label: relPath,
					categoryBadge: kind === 'partial' ? 'Partial' : 'Layout',
					icon: kind === 'partial' ? 'puzzle' : 'layout-template',
					insertText: `${slot.quoteChar}${relPath}${slot.quoteChar}`,
					sortOrder: order++,
				});
			}
			const ranked = filterAndSortCandidates(candidates, slot.query);
			return ranked.length === 0
				? null
				: {
						slotKind: kind === 'partial' ? 'partial-path' : 'layout-path',
						triggerFrom: slot.triggerFrom,
						triggerTo: cursorDocOffset,
						replaceFrom: slot.replaceFrom,
						replaceTo: slot.replaceTo,
						query: slot.query,
						candidates: ranked,
					};
		}

		const asSplit = splitTrailingAsClause(active.raw);
		if (!asSplit) return null;
		const staticTarget = unquoteStaticString(segments[0]!.raw);
		if (!staticTarget) return null;
		const lookup = catalog.resolveTargetContract(kind, staticTarget);
		if (lookup.status !== 'ok') return null;

		const alreadyBound = extractAlreadyBoundVarPaths(
			argTextBeforeCursor + textAfterCursor,
			activeIdx,
		);
		const sourceEntries: ReadonlyArray<{
			readonly canonical: string;
			readonly detail?: string;
		}> =
			lookup.contract.mockHints.length > 0
				? lookup.contract.mockHints.map((mh) => ({
						canonical: formatCanonicalExportPath(mh.path),
						detail: `mock: ${mh.rawExpr}`,
					}))
				: lookup.contract.usedPaths.map((up) => ({
						canonical: formatCanonicalExportPath(up),
					}));

		const query = asSplit.rhs;
		const triggerFrom = toDocOffset(active.start + asSplit.lhsWithAs.length);
		const badge = kind === 'partial' ? 'Partial input' : 'Layout input';
		const candidates: LanguageCompletionCandidate[] = sourceEntries
			.filter((entry) => !alreadyBound.has(entry.canonical))
			.map((entry, idx) => ({
				label: entry.canonical,
				...(entry.detail !== undefined ? { detail: entry.detail } : {}),
				categoryBadge: badge,
				icon: 'variable',
				insertText: entry.canonical,
				sortOrder: idx,
			}));
		const ranked = filterAndSortCandidates(candidates, query);
		return ranked.length === 0
			? null
			: {
					slotKind: 'param-var-path',
					triggerFrom,
					triggerTo: cursorDocOffset,
					replaceFrom: triggerFrom,
					replaceTo: cursorDocOffset,
					query,
					candidates: ranked,
				};
	}

	if (tagName === 'target') {
		return resolveTargetTagSlot({
			argTextBeforeCursor,
			textAfterCursor,
			toDocOffset,
			cursorDocOffset,
			catalog,
		});
	}

	return null;
}
