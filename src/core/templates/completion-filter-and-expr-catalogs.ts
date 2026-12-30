import { scanTopLevelArgSegments } from './completion-arglist-slots';
import { filterAndSortCandidates } from './completion-block-context';
import type { CatalogSubpathReceiver, LanguageCatalogProvider } from './completion-catalog-types';
import type { LanguageCompletionCandidate, LanguageCompletionResult } from './completion-engine';
import { resolveQuotedOrBareStringSlot } from './completion-export-and-callout-slots';

function readIntlSupportedValues(
	catalog: LanguageCatalogProvider | undefined,
	key: 'timeZone' | 'currency',
): readonly string[] {
	try {
		if (catalog?.getSupportedValuesOf) {
			return catalog.getSupportedValuesOf(key);
		}
		if (typeof Intl !== 'undefined' && typeof Intl.supportedValuesOf === 'function') {
			return Intl.supportedValuesOf(key);
		}
	} catch {
		// Fall back cleanly on thin WebViews
	}
	return key === 'timeZone' ? ['UTC'] : [];
}

function resolveStaticPipeReceiver(beforeActivePipe: string): CatalogSubpathReceiver | null {
	let depth = 0;
	let quote: '"' | "'" | null = null;
	let exprStart = 0;
	let firstPipe = -1;
	for (let i = 0; i < beforeActivePipe.length; i++) {
		const ch = beforeActivePipe[i]!;
		if (quote !== null) {
			if (ch === '\\') i++;
			else if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === '(' || ch === '[' || ch === '{') {
			if (depth === 0) exprStart = i + 1;
			depth++;
		} else if (ch === ')' || ch === ']' || ch === '}') {
			if (depth > 0) depth--;
		} else if (depth === 0 && (ch === ',' || ch === ';')) {
			exprStart = i + 1;
			firstPipe = -1;
		} else if (
			depth === 0 &&
			ch === '|' &&
			beforeActivePipe[i + 1] !== '|' &&
			beforeActivePipe[i - 1] !== '|'
		) {
			if (firstPipe === -1) firstPipe = i;
		}
	}
	const headRaw = beforeActivePipe
		.slice(exprStart, firstPipe === -1 ? beforeActivePipe.length : firstPipe)
		.trim();
	if (headRaw === 'this' || headRaw === '@active') {
		return { kind: 'this' };
	}
	if (
		(headRaw.startsWith('"') && headRaw.endsWith('"') && headRaw.length >= 2) ||
		(headRaw.startsWith("'") && headRaw.endsWith("'") && headRaw.length >= 2)
	) {
		const inner = headRaw.slice(1, -1).trim();
		const stripped =
			inner.startsWith('[[') && inner.endsWith(']]') ? inner.slice(2, -2).trim() : inner;
		const target = stripped.split('|')[0]!.split('#')[0]!.trim();
		return target.length > 0 ? { kind: 'note', target } : null;
	}
	return null;
}

/**
 * Resolves Category 3 filter argument catalogs (`| content: "^"`, `| wikilink/embed: subpath: "^"`,
 * `| date: tz: "^"`, and `| number: currency: "^"`).
 */
export function resolveFilterArgCatalogCompletion(params: {
	readonly filterName: string;
	readonly beforeActivePipe: string;
	readonly argTextBeforeCursor: string;
	readonly textAfterCursor: string;
	readonly toDocOffset: (rel: number) => number;
	readonly cursorDocOffset: number;
	readonly catalog: LanguageCatalogProvider | undefined;
}): LanguageCompletionResult | null {
	const {
		filterName,
		beforeActivePipe,
		argTextBeforeCursor,
		textAfterCursor,
		toDocOffset,
		cursorDocOffset,
		catalog,
	} = params;
	const segments = scanTopLevelArgSegments(argTextBeforeCursor);
	const active = segments[segments.length - 1]!;
	const activeIdx = segments.length - 1;
	const optKey = active.colonIndex !== -1 ? active.raw.slice(0, active.colonIndex).trim() : null;
	const valRaw = active.colonIndex !== -1 ? active.raw.slice(active.colonIndex + 1) : active.raw;
	const valStartRel =
		active.colonIndex !== -1 ? active.start + active.colonIndex + 1 : active.start;

	const slot = resolveQuotedOrBareStringSlot(
		valRaw,
		valStartRel,
		textAfterCursor,
		toDocOffset,
		cursorDocOffset,
	);
	if (!slot || !slot.hasQuote) return null;

	const isContentSubpath = filterName === 'content' && activeIdx === 0 && optKey === null;
	const isLinkSubpath =
		(filterName === 'wikilink' || filterName === 'embed') && optKey === 'subpath';
	if (isContentSubpath || isLinkSubpath) {
		if (!catalog) return null;
		const receiver = resolveStaticPipeReceiver(beforeActivePipe);
		if (!receiver) return null;
		const subpaths = catalog.getSubpathsForReceiver(receiver);
		if (!subpaths) return null;

		const candidates: LanguageCompletionCandidate[] = [];
		let order = 0;
		for (const h of subpaths.headings) {
			const label = `#${h}`;
			candidates.push({
				label,
				categoryBadge: 'Heading',
				icon: 'heading',
				insertText: `${slot.quoteChar}${label}${slot.quoteChar}`,
				sortOrder: order++,
			});
		}
		for (const b of subpaths.blocks) {
			const label = `^${b}`;
			candidates.push({
				label,
				categoryBadge: 'Block ID',
				icon: 'box',
				insertText: `${slot.quoteChar}${label}${slot.quoteChar}`,
				sortOrder: order++,
			});
		}
		const ranked = filterAndSortCandidates(candidates, slot.query);
		return ranked.length === 0
			? null
			: {
					slotKind: 'target-subpath',
					triggerFrom: slot.triggerFrom,
					triggerTo: cursorDocOffset,
					replaceFrom: slot.replaceFrom,
					replaceTo: slot.replaceTo,
					query: slot.query,
					candidates: ranked,
				};
	}

	if (filterName === 'date' && optKey === 'tz') {
		const rawZones = readIntlSupportedValues(catalog, 'timeZone');
		const activeTz =
			catalog?.getActiveTimeZone?.() ??
			Intl.DateTimeFormat().resolvedOptions().timeZone ??
			'UTC';
		const seen = new Set<string>();
		const ordered: Array<{
			readonly tz: string;
			readonly boost: number;
			readonly detail?: string;
		}> = [];
		if (activeTz && (rawZones.includes(activeTz) || rawZones.length > 1)) {
			seen.add(activeTz);
			ordered.push({ tz: activeTz, boost: 80, detail: 'Active timezone (@tz)' });
		}
		if (!seen.has('UTC')) {
			seen.add('UTC');
			ordered.push({ tz: 'UTC', boost: 70, detail: 'Coordinated Universal Time' });
		}
		for (const tz of rawZones) {
			if (!seen.has(tz)) {
				seen.add(tz);
				ordered.push({ tz, boost: 0 });
			}
		}
		const candidates: LanguageCompletionCandidate[] = ordered.map((item, idx) => ({
			label: item.tz,
			...(item.detail !== undefined ? { detail: item.detail } : {}),
			categoryBadge: 'Timezone',
			icon: 'globe',
			insertText: `${slot.quoteChar}${item.tz}${slot.quoteChar}`,
			boostTier: item.boost,
			sortOrder: idx,
		}));
		const ranked = filterAndSortCandidates(candidates, slot.query);
		return ranked.length === 0
			? null
			: {
					slotKind: 'intl-value',
					triggerFrom: slot.triggerFrom,
					triggerTo: cursorDocOffset,
					replaceFrom: slot.replaceFrom,
					replaceTo: slot.replaceTo,
					query: slot.query,
					candidates: ranked,
				};
	}

	if (filterName === 'number' && optKey === 'currency') {
		const rawCurrencies = readIntlSupportedValues(catalog, 'currency');
		const candidates: LanguageCompletionCandidate[] = rawCurrencies.map((code, idx) => ({
			label: code,
			categoryBadge: 'Currency',
			icon: 'coins',
			insertText: `${slot.quoteChar}${code}${slot.quoteChar}`,
			sortOrder: idx,
		}));
		const ranked = filterAndSortCandidates(candidates, slot.query);
		return ranked.length === 0
			? null
			: {
					slotKind: 'intl-value',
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
