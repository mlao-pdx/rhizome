import type { ArgListConstructSpec } from './completion-arglist-slots';
import { filterAndSortCandidates } from './completion-block-context';
import type { LanguageCompletionCandidate, LanguageCompletionResult } from './completion-engine';
import type { CompletionEnumValueMeta } from './completion-registry';

function advanceToActiveEnumElement(valSlice: string): number | null {
	let i = 0;
	while (i < valSlice.length && (valSlice[i] === ' ' || valSlice[i] === '\t')) i++;
	if (valSlice[i] === '[') {
		i++;
		while (i < valSlice.length && (valSlice[i] === ' ' || valSlice[i] === '\t')) i++;
	}
	let elemStart = i;
	let quote: '"' | "'" | null = null;
	for (; i < valSlice.length; i++) {
		const ch = valSlice[i]!;
		if (quote !== null) {
			if (ch === '\\') i++;
			else if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (ch === ',') {
			elemStart = i + 1;
			while (
				elemStart < valSlice.length &&
				(valSlice[elemStart] === ' ' || valSlice[elemStart] === '\t')
			) {
				elemStart++;
			}
			i = elemStart - 1;
		} else if (ch === ']') {
			return null;
		}
	}
	return elemStart;
}

/**
 * Builds closed string-literal enum completion candidates using a linear quote/array scanner.
 */
export function buildEnumResult(
	enums: readonly CompletionEnumValueMeta[],
	valSlice: string,
	valStartInArg: number,
	spec: ArgListConstructSpec,
): LanguageCompletionResult | null {
	const relElemStart = advanceToActiveEnumElement(valSlice);
	if (relElemStart === null) return null;
	const inner = valSlice.slice(relElemStart);
	const innerOffset = valStartInArg + relElemStart;
	if (!/^(?:"[^"]*|'[^']*|[A-Za-z0-9_.#^`![\]/-]*)$/.test(inner)) return null;
	const hasQuote = inner.startsWith('"') || inner.startsWith("'");
	const qChar = hasQuote ? inner[0]! : '"';
	const rawPrefix = hasQuote ? inner.slice(1) : inner;
	const triggerFrom = spec.toDocOffset(innerOffset);
	const replaceTo =
		spec.cursorDocOffset + (hasQuote && spec.textAfterCursor.startsWith(qChar) ? 1 : 0);

	const lead = relElemStart === 0 && !valSlice.trimStart().startsWith('[') ? ' ' : '';
	const candidates: LanguageCompletionCandidate[] = enums.map((entry, idx) => {
		const rawVal = entry.unquoted ? entry.value : `${qChar}${entry.value}${qChar}`;
		const formatted = `${lead}${rawVal}`;
		const cursorOffsetInInsert =
			entry.value === '//'
				? lead.length + 1
				: entry.value === '#Heading' ||
					  entry.value === '^block-id' ||
					  entry.value === '```lang' ||
					  entry.value === '[!note]'
					? formatted.length - 1
					: formatted.length;
		return {
			label: entry.unquoted ? entry.value : `"${entry.value}"`,
			detail: entry.summary,
			categoryBadge: 'Value',
			icon: entry.emojiIcon ?? 'check',
			isEmojiIcon: entry.emojiIcon !== undefined,
			insertText: formatted,
			cursorOffsetInInsert,
			sortOrder: idx,
		};
	});
	const ranked = filterAndSortCandidates(candidates, rawPrefix);
	return ranked.length === 0
		? null
		: {
				slotKind: 'arg-enum-value',
				triggerFrom,
				triggerTo: spec.cursorDocOffset,
				replaceFrom: triggerFrom,
				replaceTo,
				query: rawPrefix,
				candidates: ranked,
			};
}
