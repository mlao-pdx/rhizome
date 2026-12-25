import { Temporal } from '@js-temporal/polyfill';
import { classify, parseClassifierAst, type ClassifierExpr } from '../scanner/classifier';
import {
	compileClassifierSelector,
	normalizeQueryWhitespace,
} from '../scanner/classifier-selector';
import { formatInlineCode, type ResolvedPropertyTypeInfo } from './explain-helpers';
import type { ObsidianPropertyType } from './types';

/**
 * Canonical identifiers for context-filtered Concept Reference cards in `rhizome-sample`.
 */
export type ExplainConceptKey =
	| 'epistemic-4vl'
	| 'classifier-selectors'
	| 'prose-search'
	| 'prose-hierarchy'
	| 'unlinked-mentions'
	| 'temporal-intervals'
	| 'uncertain-ranges'
	| 'uncertain-thresholds'
	| 'uncertain-estimate'
	| 'uncertain-drivers'
	| 'graph-traversal'
	| 'cross-query-waves'
	| 'property-coercion'
	| 'template-graph-joins'
	| 'relative-headings'
	| 'partials-and-layouts'
	| 'template-modes-virtual-this'
	| 'cross-codeblock-exports'
	| 'tree-order'
	| 'manuscript-typography';

/**
 * Deterministic display order for triggered `ExplainConceptKey` topics.
 */
export const EXPLAIN_CONCEPT_ORDER: readonly ExplainConceptKey[] = Object.freeze([
	'epistemic-4vl',
	'classifier-selectors',
	'prose-search',
	'prose-hierarchy',
	'unlinked-mentions',
	'temporal-intervals',
	'uncertain-ranges',
	'uncertain-thresholds',
	'uncertain-estimate',
	'uncertain-drivers',
	'graph-traversal',
	'cross-query-waves',
	'property-coercion',
	'template-graph-joins',
	'relative-headings',
	'partials-and-layouts',
	'template-modes-virtual-this',
	'cross-codeblock-exports',
	'tree-order',
	'manuscript-typography',
]);

/**
 * Formats a plain-language property-type origin phrase for `How Notes Match` steps.
 */
export function formatPropertyTypeOriginPhrase(
	typeInfo: ResolvedPropertyTypeInfo,
	inferredComparisonType?: ObsidianPropertyType,
): string {
	switch (typeInfo.origin) {
		case 'virtual':
			return `built-in \`${typeInfo.type}\` field`;
		case 'configured':
			return `configured as \`${typeInfo.type}\` in Obsidian`;
		case 'frontmatter':
			return `type \`${typeInfo.type}\` from frontmatter`;
		case 'default':
			if (inferredComparisonType !== undefined && inferredComparisonType !== 'text') {
				return `assessed automatically per value as \`${inferredComparisonType}\``;
			}
			return 'assessed automatically per value';
	}
}

function flattenSimpleSegmentWords(expr: ClassifierExpr): string | null {
	if (expr.type === 'word') return expr.text;
	if (expr.type === 'concat') {
		const parts: string[] = [];
		for (const p of expr.parts) {
			const w = flattenSimpleSegmentWords(p);
			if (w === null) return null;
			parts.push(w);
		}
		return parts.join(' ');
	}
	return null;
}

/**
 * Formats a contextual property selector `.(<Classifier>)` in plain language per `Classifier Algebra.md` §5:
 * the first segment before `>` is the property key, and subsequent `>` segments narrow its ordered contexts.
 */
export function describeClassifierPhrase(rawClassifier: string): string {
	const norm = normalizeQueryWhitespace(rawClassifier).trim();
	const std = classify(norm);
	if (std.ok && std.entries.length === 1 && !norm.includes('*')) {
		const only = std.entries[0]!;
		const keyCode = formatInlineCode(`.${only.key}`);
		if (only.contexts.length === 0) return `the ${keyCode} property`;
		if (only.contexts.length === 1) {
			return `the ${keyCode} property under context ${formatInlineCode(only.contexts[0]!)}`;
		}
		const chain = only.contexts.map((c) => formatInlineCode(c)).join(' → ');
		return `the ${keyCode} property under contexts ${chain} (in order)`;
	}

	const parsedAst = parseClassifierAst(norm, { allowWildcard: true });
	if (parsedAst.ok) {
		const singleSeg = flattenSimpleSegmentWords(parsedAst.ast);
		if (singleSeg !== null) {
			return singleSeg === '*'
				? 'any property (`.*`)'
				: `the ${formatInlineCode(`.${singleSeg}`)} property`;
		}
		if (parsedAst.ast.type === 'context') {
			const segs = parsedAst.ast.parts.map(flattenSimpleSegmentWords);
			if (segs.every((s): s is string => s !== null) && segs.length >= 2) {
				const keySeg = segs[0]!;
				const ctxSegs = segs.slice(1);
				const keyPhrase =
					keySeg === '*'
						? 'any property'
						: `the ${formatInlineCode(`.${keySeg}`)} property`;
				if (ctxSegs.length === 1) {
					const c0 = ctxSegs[0]!;
					if (c0 === '*') return `${keyPhrase} recorded under any context (\`*\`)`;
					return keySeg === '*'
						? `any property recorded under context ${formatInlineCode(c0)}`
						: `${keyPhrase} under context ${formatInlineCode(c0)}`;
				}
				const ctxChain = ctxSegs
					.map((c) => (c === '*' ? '`*` (any single context)' : formatInlineCode(c)))
					.join(' → ');
				return keySeg === '*'
					? `any property recorded under contexts ${ctxChain} (in order)`
					: `${keyPhrase} under contexts ${ctxChain} (in order)`;
			}
		}
	}

	if (std.ok && std.entries.length > 1) {
		const firstKey = std.entries[0]!.key;
		const sameKey = std.entries.every((e) => e.key.toLowerCase() === firstKey.toLowerCase());
		if (sameKey) {
			const paths = std.entries
				.slice(0, 3)
				.map((e) =>
					e.contexts.length === 0
						? '(unqualified)'
						: e.contexts.map((c) => formatInlineCode(c)).join(' → '),
				)
				.join(' or ');
			const more = std.entries.length > 3 ? ` (+ ${std.entries.length - 3} more)` : '';
			return `the ${formatInlineCode(`.${firstKey}`)} property under contexts ${paths}${more}`;
		}
		return `contextual property selector ${formatInlineCode(`.(${norm})`)} (\`${std.entries.length}\` key/context combinations, reading the key before \`>\` contexts)`;
	}

	const sel = compileClassifierSelector(norm);
	if (sel.ok && sel.selector.hasWildcardKey) {
		return `any property matching contextual selector ${formatInlineCode(`.(${norm})`)} (key before ordered \`>\` contexts)`;
	}
	return `contextual property selector ${formatInlineCode(`.(${norm})`)} (key before ordered \`>\` contexts)`;
}

/**
 * Renders the Mermaid Gantt diagram illustrating half-open `[start, end)` interval comparisons
 * anchored around `referenceTimeMs` in `timeZone`.
 */
export function renderIntervalComparisonDiagram(referenceTimeMs: number, timeZone: string): string {
	let today: Temporal.PlainDate;
	try {
		today = Temporal.Instant.fromEpochMilliseconds(referenceTimeMs)
			.toZonedDateTimeISO(timeZone)
			.toPlainDate();
	} catch {
		today = Temporal.Instant.fromEpochMilliseconds(referenceTimeMs)
			.toZonedDateTimeISO('UTC')
			.toPlainDate();
	}
	const day = (offset: number): string => {
		try {
			return today.add({ days: offset }).toString();
		} catch {
			return today.toString();
		}
	};

	return [
		'```mermaid',
		'gantt',
		'    title [Half-Open) Interval Comparison Matches',
		'    dateFormat YYYY-MM-DD',
		'    axisFormat %Y-%m-%d',
		'    tickInterval 1day',
		'    todayMarker off',
		'',
		'    section Given',
		`    [${day(-1)} <= Criteria < ${day(2)})            :crit,   ${day(-1)}, ${day(2)}`,
		'',
		'    section ==',
		`    Value matches exact bounds      :active, ${day(-1)}, ${day(2)}`,
		'',
		'    section in',
		`    Value fits inside window        :active, ${day(0)}, ${day(1)}`,
		'',
		'    section overlaps',
		`    Value overlaps start            :active, ${day(-2)}, ${day(1)}`,
		`    Value overlaps end              :active, ${day(0)}, ${day(3)}`,
		'',
		'    section <',
		`    Value ends at start or before   :active, ${day(-2)}, ${day(-1)}`,
		'',
		'    section <=',
		`    Value ends at end or before     :active, ${day(-2)}, ${day(2)}`,
		'',
		'    section >=',
		`    Value starts at start or after  :active, ${day(-1)}, ${day(3)}`,
		'',
		'    section >',
		`    Value starts at end or after    :active, ${day(2)}, ${day(3)}`,
		'',
		'    section some<br>built-ins',
		`    @yesterday                      :active, ${day(-1)}, ${day(0)}`,
		`    @today                          :active, ${day(0)}, ${day(1)}`,
		`    @tomorrow                       :active, ${day(1)}, ${day(2)}`,
		'```',
	].join('\n');
}
