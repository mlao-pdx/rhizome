import { RHIZOME_CALENDAR_SCALAR_KEYS, RHIZOME_TYPOGRAPHY_KEYS } from '@core/search';
import { scanTopLevelArgSegments } from './completion-arglist-slots';
import { filterAndSortCandidates } from './completion-block-context';
import type { LanguageCatalogProvider, LocalCodeBlockSymbols } from './completion-catalog-types';
import type { LanguageCompletionCandidate, LanguageCompletionResult } from './completion-engine';

export interface ShippedRhizomeExportMeta {
	readonly path: string;
	readonly summary: string;
}

const TYPOGRAPHY_SUMMARIES: Readonly<Record<(typeof RHIZOME_TYPOGRAPHY_KEYS)[number], string>> = {
	quotes: 'Smart curly quotes (boolean)',
	ellipsis: 'Typographic ellipsis … (boolean)',
	dashes: '"oldschool" | "inverted" | false',
	nbsp: 'Non-breaking spaces (boolean)',
	hairspace: 'Hair spaces around em-dashes (boolean)',
	markdown: 'Render output as Markdown (boolean)',
};

const CALENDAR_SCALAR_SUMMARIES: Readonly<
	Record<(typeof RHIZOME_CALENDAR_SCALAR_KEYS)[number], string>
> = {
	workdays: 'Array of weekday numbers (1=Mon..7=Sun)',
	hemisphere: '"northern" | "southern"',
	seasons: '"meteorological" | "astronomical"',
	observedHolidays: '"none" | "nearestWeekday" | "followingMonday"',
};

/**
 * Shipped reserved `rhizome.*` system export schema derived directly from `export-path-schema.ts`.
 * Keeps `rhizome.calendar.holidays.<builtInHoliday>`, `rhizome.tasks.briefing`, and `rhizome.docx.*`
 * gated until Chunks `T.2`, `T.3`, and `D.2` land.
 */
export const SHIPPED_RHIZOME_EXPORT_SCHEMA: readonly ShippedRhizomeExportMeta[] = Object.freeze([
	...RHIZOME_TYPOGRAPHY_KEYS.map((k) =>
		Object.freeze({ path: `rhizome.typography.${k}`, summary: TYPOGRAPHY_SUMMARIES[k] }),
	),
	...RHIZOME_CALENDAR_SCALAR_KEYS.map((k) =>
		Object.freeze({ path: `rhizome.calendar.${k}`, summary: CALENDAR_SCALAR_SUMMARIES[k] }),
	),
]);

/**
 * Shipped Obsidian callout types + Rhizome's `uncertain` (`verse`, `letter`, `written-note` gated until Track D).
 */
export const SHIPPED_CALLOUT_TYPES: ReadonlyArray<{
	readonly value: string;
	readonly icon: string;
	readonly summary: string;
}> = Object.freeze([
	{ value: 'note', icon: 'pencil', summary: 'Standard note callout' },
	{ value: 'abstract', icon: 'clipboard-list', summary: 'Summary or abstract callout' },
	{ value: 'info', icon: 'info', summary: 'Informational callout' },
	{ value: 'todo', icon: 'check-circle-2', summary: 'Action item callout' },
	{ value: 'tip', icon: 'flame', summary: 'Tip or hint callout' },
	{ value: 'success', icon: 'check', summary: 'Success or completion callout' },
	{ value: 'question', icon: 'help-circle', summary: 'Question or FAQ callout' },
	{ value: 'warning', icon: 'alert-triangle', summary: 'Warning or caution callout' },
	{ value: 'failure', icon: 'x', summary: 'Failure or missing callout' },
	{ value: 'danger', icon: 'zap', summary: 'Danger or error callout' },
	{ value: 'bug', icon: 'bug', summary: 'Bug report callout' },
	{ value: 'example', icon: 'list', summary: 'Example callout' },
	{ value: 'quote', icon: 'quote', summary: 'Block quotation callout' },
	{ value: 'uncertain', icon: 'git-branch', summary: 'Rhizome uncertainty notice callout' },
]);

/**
 * Linear `O(n)` trailing `as <Path>` splitter with zero regex backtracking on long whitespace runs.
 */
export function splitTrailingAsClause(
	raw: string,
): { readonly lhsWithAs: string; readonly rhs: string } | null {
	let rhsStart = raw.length;
	while (rhsStart > 0 && /[A-Za-z0-9_.[\]"'-]/.test(raw[rhsStart - 1]!)) {
		rhsStart--;
	}
	const rhs = raw.slice(rhsStart);
	let wsAfterAs = rhsStart;
	while (wsAfterAs > 0 && /\s/.test(raw[wsAfterAs - 1]!)) {
		wsAfterAs--;
	}
	if (wsAfterAs === rhsStart || wsAfterAs < 3) return null;
	const asStart = wsAfterAs - 2;
	if (raw.slice(asStart, wsAfterAs) !== 'as') return null;
	if (!/\s/.test(raw[asStart - 1]!)) return null;
	let exprEnd = asStart - 1;
	while (exprEnd > 0 && /\s/.test(raw[exprEnd - 1]!)) {
		exprEnd--;
	}
	if (exprEnd === 0) return null;
	return { lhsWithAs: raw.slice(0, rhsStart), rhs };
}

export function resolveQuotedOrBareStringSlot(
	segRaw: string,
	segStartRel: number,
	textAfterCursor: string,
	toDocOffset: (rel: number) => number,
	cursorDocOffset: number,
): {
	readonly hasQuote: boolean;
	readonly quoteChar: '"' | "'";
	readonly query: string;
	readonly triggerFrom: number;
	readonly replaceFrom: number;
	readonly replaceTo: number;
} | null {
	const leadWs = segRaw.length - segRaw.trimStart().length;
	const inner = segRaw.slice(leadWs);
	const hasQuote = inner.startsWith('"') || inner.startsWith("'");
	const quoteChar: '"' | "'" = inner.startsWith("'") ? "'" : '"';
	const query = hasQuote ? inner.slice(1) : inner;
	if (hasQuote && query.includes(quoteChar)) return null;
	if (!hasQuote && !/^[A-Za-z0-9_./-]*$/.test(query)) return null;

	const startRel = segStartRel + leadWs;
	const triggerFrom = toDocOffset(hasQuote ? startRel + 1 : startRel);
	const replaceFrom = toDocOffset(startRel);
	let replaceTo = cursorDocOffset;
	if (hasQuote) {
		const closeIdx = textAfterCursor.indexOf(quoteChar);
		if (closeIdx !== -1 && !/[\r\n,]/.test(textAfterCursor.slice(0, closeIdx))) {
			replaceTo = cursorDocOffset + closeIdx + 1;
		}
	}
	return { hasQuote, quoteChar, query, triggerFrom, replaceFrom, replaceTo };
}

export function unquoteStaticString(raw: string): string | null {
	const t = raw.trim();
	if (
		(t.startsWith('"') && t.endsWith('"') && t.length >= 2) ||
		(t.startsWith("'") && t.endsWith("'") && t.length >= 2)
	) {
		return t.slice(1, -1);
	}
	return null;
}

export function buildExportPathCompletions(
	query: string,
	triggerFrom: number,
	cursorDocOffset: number,
	catalog: LanguageCatalogProvider,
	forExportAs: boolean,
): LanguageCompletionResult | null {
	if (forExportAs && !/^rhizome(?:\.|$)/.test(query) && !query.startsWith('rhizom')) {
		return null;
	}

	const entries = catalog.getExportEntries();
	const seen = new Set<string>();
	const candidates: LanguageCompletionCandidate[] = [];
	let order = 0;

	if (!forExportAs) {
		for (const e of entries) {
			if (seen.has(e.canonicalPath)) continue;
			seen.add(e.canonicalPath);
			const badge = e.isNamespacePrefix
				? e.ownerBasename
					? `Export namespace · [[${e.ownerBasename}]]`
					: 'Export namespace'
				: e.ownerBasename
					? `Export · [[${e.ownerBasename}]]`
					: 'Export';
			candidates.push({
				label: e.canonicalPath,
				categoryBadge: badge,
				icon: e.isNamespacePrefix ? 'folder-tree' : 'share-2',
				insertText: e.canonicalPath,
				boostTier: e.isNamespacePrefix ? 15 : 25,
				sortOrder: order++,
			});
		}
	} else {
		for (const e of entries) {
			if (e.canonicalPath.startsWith('rhizome.calendar.') && !seen.has(e.canonicalPath)) {
				seen.add(e.canonicalPath);
				candidates.push({
					label: e.canonicalPath,
					categoryBadge: 'Calendar export',
					icon: 'calendar',
					insertText: e.canonicalPath,
					boostTier: 15,
					sortOrder: order++,
				});
			}
		}
	}

	const includeSystem =
		forExportAs ||
		query.startsWith('r') ||
		entries.some((e) => e.canonicalPath.startsWith('rhizome.'));
	if (includeSystem) {
		for (const sys of SHIPPED_RHIZOME_EXPORT_SCHEMA) {
			if (seen.has(sys.path)) continue;
			seen.add(sys.path);
			candidates.push({
				label: sys.path,
				detail: sys.summary,
				categoryBadge: 'System export',
				icon: 'settings-2',
				insertText: sys.path,
				boostTier: forExportAs ? 40 : 10,
				sortOrder: order++,
			});
		}
	}

	const ranked = filterAndSortCandidates(candidates, query);
	return ranked.length === 0
		? null
		: {
				slotKind: 'export-path',
				triggerFrom,
				triggerTo: cursorDocOffset,
				replaceFrom: triggerFrom,
				replaceTo: cursorDocOffset,
				query,
				candidates: ranked,
			};
}

export function resolveCalloutBlockImportExportTagSlot(params: {
	readonly tagName: string;
	readonly argTextBeforeCursor: string;
	readonly textAfterCursor: string;
	readonly toDocOffset: (rel: number) => number;
	readonly cursorDocOffset: number;
	readonly getLocalSymbols: () => LocalCodeBlockSymbols | null;
	readonly catalog: LanguageCatalogProvider | undefined;
}): LanguageCompletionResult | null {
	const { tagName, argTextBeforeCursor, textAfterCursor, toDocOffset, cursorDocOffset, catalog } =
		params;

	if (tagName === 'callout') {
		const segments = scanTopLevelArgSegments(argTextBeforeCursor);
		const active = segments[segments.length - 1]!;
		if (segments.length === 1 && active.colonIndex === -1) {
			const slot = resolveQuotedOrBareStringSlot(
				active.raw,
				active.start,
				textAfterCursor,
				toDocOffset,
				cursorDocOffset,
			);
			if (!slot) return null;
			const candidates: LanguageCompletionCandidate[] = SHIPPED_CALLOUT_TYPES.map(
				(ct, idx) => ({
					label: ct.value,
					detail: ct.summary,
					categoryBadge: 'Callout',
					icon: ct.icon,
					insertText: `${slot.quoteChar}${ct.value}${slot.quoteChar}`,
					sortOrder: idx,
				}),
			);
			const ranked = filterAndSortCandidates(candidates, slot.query);
			return ranked.length === 0
				? null
				: {
						slotKind: 'callout-type',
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

	if (!catalog) return null;

	if (tagName === 'block') {
		const slotMatch = /^(\s*)([A-Za-z0-9_-]*)$/.exec(argTextBeforeCursor);
		if (!slotMatch) return null;
		const localSymbols = params.getLocalSymbols();
		if (!localSymbols?.activeLayoutPath) return null;
		const lookup = catalog.resolveTargetContract('layout', localSymbols.activeLayoutPath);
		if (lookup.status !== 'ok') return null;
		const defined = new Set(localSymbols.definedBlockNames);
		const prefix = slotMatch[2]!;
		const triggerFrom = toDocOffset(slotMatch[1]!.length);
		const candidates: LanguageCompletionCandidate[] = lookup.contract.blockSlots
			.filter((s) => !defined.has(s))
			.map((s, idx) => ({
				label: s,
				detail: `Slot in layout "${localSymbols.activeLayoutPath}"`,
				categoryBadge: 'Layout slot',
				icon: 'layout-template',
				insertText: s,
				sortOrder: idx,
			}));
		const ranked = filterAndSortCandidates(candidates, prefix);
		return ranked.length === 0
			? null
			: {
					slotKind: 'layout-block-slot',
					triggerFrom,
					triggerTo: cursorDocOffset,
					replaceFrom: triggerFrom,
					replaceTo: cursorDocOffset,
					query: prefix,
					candidates: ranked,
				};
	}

	if (tagName === 'import') {
		const segments = scanTopLevelArgSegments(argTextBeforeCursor);
		const active = segments[segments.length - 1]!;
		if (/\bas\s+/i.test(active.raw)) return null;
		const leadWs = active.raw.length - active.raw.trimStart().length;
		const pathPrefix = active.raw.slice(leadWs);
		if (!/^[A-Za-z0-9_.[\]"'-]*$/.test(pathPrefix)) return null;
		return buildExportPathCompletions(
			pathPrefix,
			toDocOffset(active.start + leadWs),
			cursorDocOffset,
			catalog,
			false,
		);
	}

	if (tagName === 'export') {
		const segments = scanTopLevelArgSegments(argTextBeforeCursor);
		const active = segments[segments.length - 1]!;
		const asSplit = splitTrailingAsClause(active.raw);
		if (!asSplit || !/^[A-Za-z0-9_.]*$/.test(asSplit.rhs)) return null;
		return buildExportPathCompletions(
			asSplit.rhs,
			toDocOffset(active.start + asSplit.lhsWithAs.length),
			cursorDocOffset,
			catalog,
			true,
		);
	}

	return null;
}
