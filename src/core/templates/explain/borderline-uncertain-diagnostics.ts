import {
	type BorderlineUncertainNoteEntry,
	compileQuery,
	evaluateDoc,
	type NormalizedDocument,
	type ResolvedEngineConfig,
	type SearchAST,
	walkScalarExpr,
} from '@core/search';
import type { CoercionInspectableDocument } from './coercion-diagnostics';
import { formatSafeExplainFileLink } from './coercion-diagnostics';
import type { ExplainListItem } from './list-formatter';

const MAX_BORDERLINE_SAMPLE_NOTES = 5;

/**
 * Returns `true` when `ast` contains at least one bare (non-thresholded) filter clause
 * that can evaluate uncertain properties or literals.
 */
export function astCanEmitBorderlineUncertainNotice(ast: SearchAST | null): boolean {
	if (!ast) return false;
	switch (ast.type) {
		case 'MATCH_ALL':
		case 'TAG_FILTER':
		case 'SEARCH_PROSE':
		case 'THRESHOLD_COMPARE':
			return false;
		case 'NOT':
			return astCanEmitBorderlineUncertainNotice(ast.child);
		case 'LOGICAL':
			return ast.children.some(astCanEmitBorderlineUncertainNotice);
		case 'COLLECTION_BLOCK':
			return astCanEmitBorderlineUncertainNotice(ast.filter);
		case 'SCOPE_GRAPH_FILTER':
		case 'PROPERTY_GRAPH_FILTER':
			return ast.target.kind === 'subquery'
				? astCanEmitBorderlineUncertainNotice(ast.target.ast)
				: false;
		case 'PREDICATE': {
			if (ast.predicate.kind === 'epistemic') return false;
			if (ast.predicate.kind === 'bare') {
				return (
					ast.predicate.subject.kind === 'property' ||
					ast.predicate.subject.kind === 'classifier'
				);
			}
			let hasUserPropOrUnc = false;
			const scan = (n: Parameters<typeof walkScalarExpr>[0]): void => {
				if (n.kind === 'uncertain') hasUserPropOrUnc = true;
				else if (
					n.kind === 'subject' &&
					(n.subject.kind === 'property' || n.subject.kind === 'classifier')
				) {
					hasUserPropOrUnc = true;
				}
			};
			walkScalarExpr(ast.predicate.lhs, scan);
			walkScalarExpr(ast.predicate.rhs, scan);
			return hasUserPropOrUnc;
		}
	}
}

export function collectBorderlineUncertainMatches(
	querySource: string,
	ast: SearchAST | null,
	documents: readonly CoercionInspectableDocument[] | undefined,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc?: NormalizedDocument | null,
): readonly BorderlineUncertainNoteEntry[] {
	if (!documents || documents.length === 0 || !astCanEmitBorderlineUncertainNotice(ast)) {
		return [];
	}

	const hasAnyUncertainDoc =
		astHasUncertainLiteral(ast) ||
		documents.some(
			(d) =>
				d.propertyOccurrences !== undefined &&
				d.propertyOccurrences.some((occ) =>
					occ.typedValues.some((tv) => tv.kind === 'uncertain'),
				),
		);
	if (!hasAnyUncertainDoc) return [];

	const compiled = compileQuery(querySource, resolvedConfig, referenceTimeMs, hostDoc);
	if (!compiled.prepared) return [];

	const out: BorderlineUncertainNoteEntry[] = [];
	for (let i = 0; i < documents.length; i++) {
		const rawDoc = documents[i]!;
		if (!('normalizationFingerprint' in rawDoc)) continue;
		const fullDoc = rawDoc as NormalizedDocument;
		if (fullDoc.normalizationFingerprint !== resolvedConfig.normalizationFingerprint) continue;
		let hit: BorderlineUncertainNoteEntry | null = null;
		const matched = evaluateDoc(fullDoc, compiled.prepared, {
			backlinks: () => fullDoc.backlinks ?? [],
			recordBorderlineUncertain: (entry) => {
				if (!hit) hit = entry;
			},
		});
		if (matched && hit) {
			out.push(hit);
		}
	}
	return out;
}

function astHasUncertainLiteral(ast: SearchAST | null): boolean {
	if (!ast) return false;
	switch (ast.type) {
		case 'MATCH_ALL':
		case 'TAG_FILTER':
		case 'SEARCH_PROSE':
		case 'THRESHOLD_COMPARE':
			return false;
		case 'NOT':
			return astHasUncertainLiteral(ast.child);
		case 'LOGICAL':
			return ast.children.some(astHasUncertainLiteral);
		case 'COLLECTION_BLOCK':
			return astHasUncertainLiteral(ast.filter);
		case 'SCOPE_GRAPH_FILTER':
		case 'PROPERTY_GRAPH_FILTER':
			return ast.target.kind === 'subquery' ? astHasUncertainLiteral(ast.target.ast) : false;
		case 'PREDICATE': {
			if (ast.predicate.kind !== 'compare') return false;
			let found = false;
			const scan = (n: Parameters<typeof walkScalarExpr>[0]): void => {
				if (n.kind === 'uncertain') found = true;
			};
			walkScalarExpr(ast.predicate.lhs, scan);
			walkScalarExpr(ast.predicate.rhs, scan);
			return found;
		}
	}
}

export function formatBorderlineUncertainExplainItem(
	entries: readonly BorderlineUncertainNoteEntry[],
): ExplainListItem {
	const count = entries.length;
	const samples = entries.slice(0, MAX_BORDERLINE_SAMPLE_NOTES).map((e) => {
		const pct = Math.round(e.matchProbability * 100);
		return `${formatSafeExplainFileLink(e.path)} (\`${String(pct)}%\`)`;
	});
	const extra = count - samples.length;
	const moreSuffix = extra > 0 ? ` (+ ${String(extra)} more)` : '';
	return {
		lead: `**Borderline Uncertain Matches (\`40%\`–\`60%\` odds)**: \`${String(count)}\` matched ${count === 1 ? 'note sits' : 'notes sit'} near the \`50%\` inclusion coin-flip (${samples.join(', ')}${moreSuffix}).`,
		blocks: [
			{
				kind: 'paragraph',
				text: '**Tip**: Wrap the condition in parentheses with an explicit confidence target — such as `(condition) >= 80%` — when you want higher certainty.',
			},
		],
	};
}
