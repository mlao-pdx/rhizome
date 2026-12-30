import type { ObjectCollectionName } from '@core/search';
import { filterAndSortCandidates } from './completion-block-context';
import type { LanguageCompletionResult } from './completion-engine';
import type { UnescapedSlice } from './completion-pipeline-scan';
import { resolveQuerySpecificClauses } from './completion-query-slots';
import { getCompletionRegistry } from './completion-registry';

export interface ScalarAndQuerySlotContext {
	readonly zone: 'query-body' | 'template-outer' | 'rhizome-script' | 'inline-lozenge';
	readonly text: string;
	readonly inTilde: boolean;
	readonly enclosingCorrelatedCollection: ObjectCollectionName | null;
	readonly unescaped: UnescapedSlice;
	readonly cursorDocOffset: number;
	readonly hasUncertainProperty?: ((propertyName: string) => boolean) | undefined;
}

/**
 * Resolves uncertain thresholds, numeric units, epistemic statuses, query clauses, and `?` operators.
 */
export function resolveScalarAndQuerySlots(
	ctx: ScalarAndQuerySlotContext,
): LanguageCompletionResult | null {
	const { text, unescaped, cursorDocOffset } = ctx;
	const reg = getCompletionRegistry();

	// 1. Category 4 #6: Explicit confidence thresholds on uncertain predicates
	const parenCmpMatch = /\(([^()]+)\)\s+(>=?\s*\d*%?)?$/.exec(text);
	if (parenCmpMatch && !ctx.inTilde) {
		const inner = parenCmpMatch[1]!;
		const threshPrefix = parenCmpMatch[2] ?? '';
		const hasCmp =
			/(?:\?==\?|\?==|==\?|==|\?!=\?|\?!=|!=\?|!=|\?<=?\?|\?<=|<=\?|<=|\?>=?\?|\?>=|>=\?|>=|\?<\?|\?<|<\?|<|\?>\?|\?>|>\?|>|\?matches\b|\b(?:in|contains|overlaps|matches)\b)/.test(
				inner,
			);
		let isUncertain = inner.includes('~') || /\|\s*(?:estimate|spawn)\b/.test(inner);
		if (!isUncertain && ctx.hasUncertainProperty) {
			const propRe = /(?:^|[^a-zA-Z0-9_])(?:properties\.)?\.?([a-zA-Z_][a-zA-Z0-9_-]*)\b/g;
			let pm: RegExpExecArray | null;
			while ((pm = propRe.exec(inner)) !== null) {
				if (ctx.hasUncertainProperty(pm[1]!)) {
					isUncertain = true;
					break;
				}
			}
		}
		if (hasCmp && isUncertain) {
			const tf = unescaped.toDocOffset(text.length - threshPrefix.length);
			const ranked = filterAndSortCandidates(
				['>= 90%', '>= 80%', '>= 50%'].map((t, idx) => ({
					label: t,
					detail: 'Explicit confidence threshold',
					categoryBadge: 'Confidence',
					icon: 'percent',
					insertText: t,
					boostTier: 95,
					sortOrder: idx,
				})),
				threshPrefix,
			);
			if (ranked.length > 0) {
				return {
					slotKind: 'uncertain-threshold',
					triggerFrom: tf,
					triggerTo: cursorDocOffset,
					replaceFrom: tf,
					replaceTo: cursorDocOffset,
					query: threshPrefix,
					candidates: ranked,
				};
			}
		}
	}

	// 2. Duration units & `%` after temporal-shift numbers (`@today + 7^`) or unit prefixes (`5m^`)
	const numUnitMatch = /(?:^|[\s([,~+-])(\d+(?:\.\d+)?)([a-zA-Z%]*)$/.exec(text);
	if (numUnitMatch) {
		const unitPrefix = numUnitMatch[2]!;
		const beforeNum = text.slice(0, text.length - numUnitMatch[1]!.length - unitPrefix.length);
		const isTemporalShift = /(?:@[a-zA-Z]+|\d{4}-\d{2}-\d{2}(?:T[\d:.+-Z]+)?)\s*[+-]\s*$/.test(
			beforeNum,
		);
		if (unitPrefix.length > 0 || isTemporalShift) {
			const tf = unescaped.toDocOffset(text.length - unitPrefix.length);
			const ranked = filterAndSortCandidates(
				[...reg.search.durationUnits, '%'].map((u, idx) => ({
					label: u,
					detail: u === '%' ? 'Percentage literal' : 'Duration unit',
					categoryBadge: 'Unit',
					icon: 'clock',
					insertText: u,
					sortOrder: idx,
				})),
				unitPrefix,
			);
			if (ranked.length > 0) {
				return {
					slotKind: 'numeric-unit',
					triggerFrom: tf,
					triggerTo: cursorDocOffset,
					replaceFrom: tf,
					replaceTo: cursorDocOffset,
					query: unitPrefix,
					candidates: ranked,
				};
			}
		}
	}

	// 3. Epistemic status keywords (`is [not] <status>`)
	const isStatusMatch = /\bis(?:\s+not)?\s+([a-zA-Z]*)$/.exec(text);
	if (isStatusMatch && !ctx.inTilde) {
		const statusPrefix = isStatusMatch[1]!;
		const tf = unescaped.toDocOffset(text.length - statusPrefix.length);
		const ranked = filterAndSortCandidates(
			reg.search.epistemicStatuses.map((s, idx) => ({
				label: s,
				detail: 'Property presence or validity status',
				categoryBadge: 'Status',
				icon: 'shield-check',
				insertText: s,
				sortOrder: idx,
			})),
			statusPrefix,
		);
		if (ranked.length > 0) {
			return {
				slotKind: 'epistemic-status',
				triggerFrom: tf,
				triggerTo: cursorDocOffset,
				replaceFrom: tf,
				replaceTo: cursorDocOffset,
				query: statusPrefix,
				candidates: ranked,
			};
		}
	}

	if (ctx.zone === 'query-body' && !ctx.inTilde) {
		const qRes = resolveQuerySpecificClauses(ctx);
		if (qRes) return qRes;
	}

	// 4. Side-placed nullable `?` operators, `<op>?` forms, and keyword operators (`in`, `contains`, `overlaps`, `matches`, `is`, `is not`)
	if (!ctx.inTilde) {
		const nullOpMatch =
			/\S\s+(\?[=!<>\w?]*|(?:==|!=|<=|>=|<|>|\b(?:in|contains|overlaps))\?)$/.exec(text);
		if (nullOpMatch) {
			const opPrefix = nullOpMatch[1]!;
			const tf = unescaped.toDocOffset(text.length - opPrefix.length);
			const ranked = filterAndSortCandidates(
				reg.search.nullableRelationalOperators
					.filter((op) => op.startsWith(opPrefix))
					.map((op, idx) => ({
						label: op,
						detail: 'Nullable comparison (null side -> false)',
						categoryBadge: 'Operator',
						icon: 'equal',
						insertText: `${op} `,
						sortOrder: idx,
					})),
				opPrefix,
			);
			if (ranked.length > 0) {
				return {
					slotKind: 'operator-or-clause',
					triggerFrom: tf,
					triggerTo: cursorDocOffset,
					replaceFrom: tf,
					replaceTo: cursorDocOffset,
					query: opPrefix,
					candidates: ranked,
				};
			}
		}

		const kwOpMatch = /[a-zA-Z0-9_)"'\]~]\s+([a-zA-Z]+(?:\s+n[a-zA-Z]*)?)$/.exec(text);
		if (kwOpMatch) {
			const opPrefix = kwOpMatch[1]!;
			const lower = opPrefix.toLowerCase();
			const kwPool = [
				...reg.search.relationalOperators.filter((op) => /^[a-z]/.test(op)),
				...reg.search.epistemicChecks,
			];
			const matching = kwPool.filter((op) => op.startsWith(lower));
			if (matching.length > 0) {
				const tf = unescaped.toDocOffset(text.length - opPrefix.length);
				return {
					slotKind: 'operator-or-clause',
					triggerFrom: tf,
					triggerTo: cursorDocOffset,
					replaceFrom: tf,
					replaceTo: cursorDocOffset,
					query: opPrefix,
					candidates: matching.map((op, idx) => ({
						label: op,
						detail:
							op === 'is' || op === 'is not'
								? '4-valued epistemic check'
								: 'Relational operator',
						categoryBadge: 'Operator',
						icon: 'equal',
						insertText: `${op} `,
						sortOrder: idx,
					})),
				};
			}
		}
	}

	return null;
}
