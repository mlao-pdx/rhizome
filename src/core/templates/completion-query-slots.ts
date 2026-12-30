import { OBJECT_COLLECTION_SCHEMAS } from '@core/search';
import { filterAndSortCandidates } from './completion-block-context';
import type { LanguageCompletionCandidate, LanguageCompletionResult } from './completion-engine';
import { getCompletionRegistry } from './completion-registry';
import type { ScalarAndQuerySlotContext } from './completion-scalar-slots';

/**
 * Resolves `query-body` specific clauses (`search(...)`, graph arrows, `tasks.status`/`priority`,
 * and correlated `{ ... }` subfields).
 */
export function resolveQuerySpecificClauses(
	ctx: ScalarAndQuerySlotContext,
): LanguageCompletionResult | null {
	const { text, unescaped, cursorDocOffset } = ctx;
	const reg = getCompletionRegistry();

	const searchCallMatch =
		/\bsearch\(\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s*,\s*([^)]*)$/.exec(text);
	if (searchCallMatch) {
		const tail = searchCallMatch[1]!;
		const fuzzyValMatch = /(?:^|,)\s*fuzzy\s*:\s*([a-zA-Z]*)$/.exec(tail);
		if (fuzzyValMatch) {
			const p = fuzzyValMatch[1]!;
			const tf = unescaped.toDocOffset(text.length - p.length);
			return {
				slotKind: 'search-kwarg',
				triggerFrom: tf,
				triggerTo: cursorDocOffset,
				replaceFrom: tf,
				replaceTo: cursorDocOffset,
				query: p,
				candidates: filterAndSortCandidates(
					['true', 'false'].map((v, i) => ({
						label: v,
						categoryBadge: 'Value',
						icon: 'check',
						insertText: v,
						sortOrder: i,
					})),
					p,
				),
			};
		}
		const kwPrefixMatch = /(?:^|,)\s*([a-zA-Z]*)$/.exec(tail);
		if (kwPrefixMatch) {
			const p = kwPrefixMatch[1]!;
			const tf = unescaped.toDocOffset(text.length - p.length);
			const usedNear = /\bnear\s*:/.test(tail);
			const usedFuzzy = /\bfuzzy\s*:/.test(tail);
			const kws = reg.search.querySearchKwargs
				.filter((k) => (k.key === 'near' ? !usedNear : !usedFuzzy))
				.map((k, idx) => ({
					label: `${k.key}:`,
					detail: k.summary,
					categoryBadge: 'Option',
					icon: 'search',
					insertText: `${k.key}: `,
					sortOrder: idx,
				}));
			const ranked = filterAndSortCandidates(kws, p);
			if (ranked.length > 0) {
				return {
					slotKind: 'search-kwarg',
					triggerFrom: tf,
					triggerTo: cursorDocOffset,
					replaceFrom: tf,
					replaceTo: cursorDocOffset,
					query: p,
					candidates: ranked,
				};
			}
		}
	}

	const arrowScopeMatch = /\b([a-zA-Z]+)\s+([-<>*]*)$/.exec(text);
	if (
		arrowScopeMatch &&
		(reg.search.graphScopes as readonly string[]).includes(arrowScopeMatch[1]!)
	) {
		const arrowPrefix = arrowScopeMatch[2]!;
		const tf = unescaped.toDocOffset(text.length - arrowPrefix.length);
		const candidates: LanguageCompletionCandidate[] = reg.search.graphArrows.map((a, idx) => ({
			label: a.label,
			detail: a.summary,
			categoryBadge: 'Graph',
			icon: 'git-branch',
			insertText: a.insertText,
			cursorOffsetInInsert: a.insertText.length - a.cursorBackOffset,
			sortOrder: idx,
		}));
		const ranked = filterAndSortCandidates(candidates, arrowPrefix);
		if (ranked.length > 0) {
			return {
				slotKind: 'graph-arrow',
				triggerFrom: tf,
				triggerTo: cursorDocOffset,
				replaceFrom: tf,
				replaceTo: cursorDocOffset,
				query: arrowPrefix,
				candidates: ranked,
			};
		}
	}

	const enumFieldMatch =
		ctx.enclosingCorrelatedCollection === 'tasks'
			? /\b(status|priority)\s*(?:\?==\?|\?==|==\?|==|\?!=\?|\?!=|!=\?|!=)\s*([a-zA-Z_]*)$/.exec(
					text,
				)
			: /\btasks\.(status|priority)\s*(?:\?==\?|\?==|==\?|==|\?!=\?|\?!=|!=\?|!=)\s*([a-zA-Z_]*)$/.exec(
					text,
				);
	if (enumFieldMatch) {
		const fieldKey = `tasks.${enumFieldMatch[1] as 'status' | 'priority'}` as const;
		const valPrefix = enumFieldMatch[2]!;
		const tf = unescaped.toDocOffset(text.length - valPrefix.length);
		const candidates: LanguageCompletionCandidate[] = reg.search.queryFieldEnums[fieldKey].map(
			(v, idx) => ({
				label: `"${v}"`,
				categoryBadge: 'Value',
				icon: 'check',
				insertText: `"${v}"`,
				sortOrder: idx,
			}),
		);
		const ranked = filterAndSortCandidates(candidates, valPrefix);
		if (ranked.length > 0) {
			return {
				slotKind: 'query-enum',
				triggerFrom: tf,
				triggerTo: cursorDocOffset,
				replaceFrom: tf,
				replaceTo: cursorDocOffset,
				query: valPrefix,
				candidates: ranked,
			};
		}
	}

	if (ctx.enclosingCorrelatedCollection !== null) {
		const corrMatch = /(?:[{(\s]|(?:\band|\bor|\bnot)\s+)([a-zA-Z_][a-zA-Z0-9_-]*)?$/.exec(
			text,
		);
		if (corrMatch) {
			const fieldPrefix = corrMatch[1] ?? '';
			const tf = unescaped.toDocOffset(text.length - fieldPrefix.length);
			const colSchema = OBJECT_COLLECTION_SCHEMAS[ctx.enclosingCorrelatedCollection];
			const candidates: LanguageCompletionCandidate[] = Object.keys(colSchema).map(
				(name, idx) => ({
					label: name,
					categoryBadge: 'Subfield',
					icon: 'box',
					insertText: name,
					sortOrder: idx,
				}),
			);
			const ranked = filterAndSortCandidates(candidates, fieldPrefix);
			if (ranked.length > 0) {
				return {
					slotKind: 'correlated-subfield',
					triggerFrom: tf,
					triggerTo: cursorDocOffset,
					replaceFrom: tf,
					replaceTo: cursorDocOffset,
					query: fieldPrefix,
					candidates: ranked,
				};
			}
		}
	}

	const searchClauseMatch = /(?:^|[\n(&]|(?:\band|\bor|\bnot)\s+)(se[a-zA-Z]*)$/.exec(text);
	if (searchClauseMatch && 'search'.startsWith(searchClauseMatch[1]!.toLowerCase())) {
		const p = searchClauseMatch[1]!;
		const tf = unescaped.toDocOffset(text.length - p.length);
		return {
			slotKind: 'operator-or-clause',
			triggerFrom: tf,
			triggerTo: cursorDocOffset,
			replaceFrom: tf,
			replaceTo: cursorDocOffset,
			query: p,
			candidates: [
				{
					label: 'search("")',
					detail: 'Full-text note prose search',
					categoryBadge: 'Query',
					icon: 'search',
					insertText: 'search("")',
					cursorOffsetInInsert: 8,
					sortOrder: 0,
				},
			],
		};
	}

	return null;
}
