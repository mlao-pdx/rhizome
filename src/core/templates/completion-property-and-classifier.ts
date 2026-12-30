import type { ObsidianPropertyType } from '@core/search';
import { filterAndSortCandidates } from './completion-block-context';
import type { CatalogPropertyEntry, LanguageCatalogProvider } from './completion-catalog-types';
import { resolveClassifierSliceSlot } from './completion-classifier-slots';
import type { LanguageCompletionCandidate, LanguageCompletionResult } from './completion-engine';

const PROPERTY_TYPE_LUCIDE_ICON: Readonly<Record<ObsidianPropertyType, string>> = {
	text: 'pilcrow',
	number: 'binary',
	date: 'calendar',
	datetime: 'clock',
	checkbox: 'check-square',
	multitext: 'list',
};

const RESERVED_BARE_WORDS: ReadonlySet<string> = new Set([
	'and',
	'or',
	'not',
	'true',
	'false',
	'null',
	'nil',
	'empty',
	'blank',
	'in',
	'contains',
	'asc',
	'desc',
	'as',
	'by',
	'where',
	'known',
	'missing',
	'invalid',
	'error',
]);

const LEADING_PROP_BOUNDARY_RE = /^[\s([,!?:=<>+\-*/%&|]$/;

export function isBarePropertyIdentifier(rawKey: string): boolean {
	return (
		/^[A-Za-z_][A-Za-z0-9_-]*$/.test(rawKey) && !RESERVED_BARE_WORDS.has(rawKey.toLowerCase())
	);
}

export function escapeClassifierAtom(atom: string): string {
	return atom.replace(/([()|>:])/g, '\\$1');
}

export function buildVaultPropertyCandidates(
	entries: readonly CatalogPropertyEntry[],
	mode:
		'dot-expr' | 'bracket-expr' | 'classifier-expr' | 'inline-with-colons' | 'inline-key-only',
): LanguageCompletionCandidate[] {
	return entries.map((entry, idx) => {
		const insertText =
			mode === 'dot-expr'
				? isBarePropertyIdentifier(entry.rawKey)
					? entry.rawKey
					: JSON.stringify(entry.rawKey)
				: mode === 'bracket-expr'
					? `[${JSON.stringify(entry.rawKey)}]`
					: mode === 'inline-with-colons'
						? `${escapeClassifierAtom(entry.rawKey)}:: `
						: escapeClassifierAtom(entry.rawKey);
		return {
			label: entry.rawKey,
			...(entry.onThis ? { detail: 'Property on this note' } : {}),
			categoryBadge: `Property · ${entry.propertyType}`,
			icon: PROPERTY_TYPE_LUCIDE_ICON[entry.propertyType],
			insertText,
			boostTier: entry.onThis ? 50 : 0,
			sortOrder: idx,
		};
	});
}

/**
 * Linear `O(k)` backward check verifying whether `prefixBeforeSlot` ends with `@frontmatter`
 * or a valid `[<ident>.]*properties` receiver chain without regex backtracking.
 */
function hasPropertyReceiverSuffix(prefixBeforeSlot: string): boolean {
	if (prefixBeforeSlot.endsWith('@frontmatter')) {
		const beforeIdx = prefixBeforeSlot.length - '@frontmatter'.length - 1;
		return beforeIdx < 0 || !/[A-Za-z0-9_@.]/.test(prefixBeforeSlot[beforeIdx]!);
	}
	if (!prefixBeforeSlot.endsWith('properties')) return false;
	let cursor = prefixBeforeSlot.length - 'properties'.length;
	while (cursor > 0 && prefixBeforeSlot[cursor - 1] === '.') {
		const segEnd = cursor - 1;
		let segStart = segEnd;
		while (segStart > 0 && /[A-Za-z0-9_@]/.test(prefixBeforeSlot[segStart - 1]!)) {
			segStart--;
		}
		const seg = prefixBeforeSlot.slice(segStart, segEnd);
		if (!/^[A-Za-z_@][A-Za-z0-9_]*$/.test(seg)) return false;
		cursor = segStart;
	}
	return cursor === 0 || !/[A-Za-z0-9_@.]/.test(prefixBeforeSlot[cursor - 1]!);
}

function isLeadingPropertyDotAt(text: string, dotIdx: number): boolean {
	if (dotIdx === 0) return true;
	const prev = text[dotIdx - 1]!;
	return prev !== '.' && LEADING_PROP_BOUNDARY_RE.test(prev);
}

/**
 * Resolves expression-level vault property dot-paths (`.key`, `."space key"`, `properties.key`),
 * bracket receivers (`properties["space key"]`), and `.(...)` classifier key / `>` context slots.
 */
export function resolveExpressionPropertyOrClassifierSlot(
	text: string,
	afterText: string,
	inQuote: boolean,
	inTilde: boolean,
	toDocOffset: (rel: number) => number,
	cursorDocOffset: number,
	catalog: LanguageCatalogProvider | undefined,
): LanguageCompletionResult | null {
	if (!catalog || inTilde) return null;

	// 1. Quoted dot-property `."sp^` or quoted bracket-property `properties["sp^"]`
	if (inQuote) {
		const tailMatch = /(["'])([^"'\\]*)$/.exec(text);
		if (!tailMatch) return null;
		const quoteChar = tailMatch[1]!;
		const typedInsideQuote = tailMatch[2]!;
		const quoteOpenRel = text.length - typedInsideQuote.length - 1;
		const beforeQuote = text.slice(0, quoteOpenRel);

		// 1a. Dot-quoted `."sp^` (`"` only in Rhizome dot-quotes)
		if (quoteChar === '"' && beforeQuote.endsWith('.')) {
			const dotIdx = beforeQuote.length - 1;
			const prefixBeforeDot = beforeQuote.slice(0, dotIdx);
			if (
				!isLeadingPropertyDotAt(text, dotIdx) &&
				!hasPropertyReceiverSuffix(prefixBeforeDot)
			) {
				return null;
			}
			const triggerFrom = toDocOffset(quoteOpenRel + 1);
			const replaceFrom = toDocOffset(quoteOpenRel);
			const closeIdx = afterText.indexOf('"');
			const replaceTo =
				closeIdx !== -1 && !/[\r\n,}|)]/.test(afterText.slice(0, closeIdx))
					? cursorDocOffset + closeIdx + 1
					: cursorDocOffset;
			const candidates = buildVaultPropertyCandidates(
				catalog.getVaultProperties(),
				'dot-expr',
			);
			const ranked = filterAndSortCandidates(candidates, typedInsideQuote);
			return ranked.length === 0
				? null
				: {
						slotKind: 'vault-property',
						triggerFrom,
						triggerTo: cursorDocOffset,
						replaceFrom,
						replaceTo,
						query: typedInsideQuote,
						candidates: ranked,
					};
		}

		// 1b. Bracket-quoted `properties["sp^"]` / `@frontmatter["sp^"]`
		const bracketTrimmed = beforeQuote.trimEnd();
		if (bracketTrimmed.endsWith('[')) {
			const openBracketRel = bracketTrimmed.length - 1;
			if (!hasPropertyReceiverSuffix(bracketTrimmed.slice(0, openBracketRel))) {
				return null;
			}
			const triggerFrom = toDocOffset(quoteOpenRel + 1);
			const replaceFrom = toDocOffset(openBracketRel);
			let replaceTo = cursorDocOffset;
			const closeQuoteIdx = afterText.indexOf(quoteChar);
			if (closeQuoteIdx !== -1 && !/[\r\n]/.test(afterText.slice(0, closeQuoteIdx))) {
				const afterQuote = afterText.slice(closeQuoteIdx + 1);
				const closeBracketMatch = /^\s*\]/.exec(afterQuote);
				replaceTo =
					cursorDocOffset + closeQuoteIdx + 1 + (closeBracketMatch?.[0].length ?? 0);
			}
			const candidates = buildVaultPropertyCandidates(
				catalog.getVaultProperties(),
				'bracket-expr',
			);
			const ranked = filterAndSortCandidates(candidates, typedInsideQuote);
			return ranked.length === 0
				? null
				: {
						slotKind: 'vault-property',
						triggerFrom,
						triggerTo: cursorDocOffset,
						replaceFrom,
						replaceTo,
						query: typedInsideQuote,
						candidates: ranked,
					};
		}
		return null;
	}

	// 2. Unquoted empty bracket slot `properties[^]` / `@frontmatter[^]`
	const emptyBracketMatch = /\[\s*$/.exec(text);
	if (emptyBracketMatch) {
		const openBracketRel = emptyBracketMatch.index;
		if (hasPropertyReceiverSuffix(text.slice(0, openBracketRel))) {
			const replaceFrom = toDocOffset(openBracketRel);
			const closeBracketMatch = /^\s*\]/.exec(afterText);
			const replaceTo = cursorDocOffset + (closeBracketMatch?.[0].length ?? 0);
			const candidates = buildVaultPropertyCandidates(
				catalog.getVaultProperties(),
				'bracket-expr',
			);
			const ranked = filterAndSortCandidates(candidates, '');
			if (ranked.length > 0) {
				return {
					slotKind: 'vault-property',
					triggerFrom: cursorDocOffset,
					triggerTo: cursorDocOffset,
					replaceFrom,
					replaceTo,
					query: '',
					candidates: ranked,
				};
			}
		}
	}

	// 3. Enclosing unclosed `.(...)` classifier inside expression
	let openDotParen = -1;
	let depth = 0;
	let q: '"' | "'" | null = null;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		if (q !== null) {
			if (ch === '\\') i++;
			else if (ch === q) q = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			q = ch;
			continue;
		}
		if (ch === '.' && text[i + 1] === '(') {
			if (i === 0 || text[i - 1] !== '.') {
				openDotParen = i + 2;
				depth = 1;
				i++;
				continue;
			}
		}
		if (openDotParen !== -1) {
			if (ch === '\\') {
				i++;
				continue;
			}
			if (ch === '(') depth++;
			else if (ch === ')') {
				depth--;
				if (depth === 0) openDotParen = -1;
			}
		}
	}
	if (openDotParen !== -1) {
		const closeParenIdx = afterText.indexOf(')');
		const afterInClassifier =
			closeParenIdx === -1 ? afterText : afterText.slice(0, closeParenIdx);
		return resolveClassifierSliceSlot(
			text.slice(openDotParen),
			afterInClassifier,
			toDocOffset(openDotParen),
			cursorDocOffset,
			false,
			false,
			catalog,
		);
	}

	// 4. Unquoted `.prop` shorthand or `properties.prop` / `@frontmatter.prop` (linear `O(k)` scan)
	const tailPropMatch = /\.([A-Za-z0-9_-]*)$/.exec(text);
	if (!tailPropMatch) return null;
	const prefix = tailPropMatch[1]!;
	const dotIdx = text.length - prefix.length - 1;
	if (dotIdx > 0 && text[dotIdx - 1] === '.') return null;
	const beforeDot = text.slice(0, dotIdx);
	if (!isLeadingPropertyDotAt(text, dotIdx) && !hasPropertyReceiverSuffix(beforeDot)) {
		return null;
	}

	const triggerFrom = toDocOffset(dotIdx + 1);
	const candidates = buildVaultPropertyCandidates(catalog.getVaultProperties(), 'dot-expr');
	const ranked = filterAndSortCandidates(candidates, prefix);
	return ranked.length === 0
		? null
		: {
				slotKind: 'vault-property',
				triggerFrom,
				triggerTo: cursorDocOffset,
				replaceFrom: triggerFrom,
				replaceTo: cursorDocOffset,
				query: prefix,
				candidates: ranked,
			};
}
