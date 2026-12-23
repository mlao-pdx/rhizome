import {
	type ExplainConceptKey,
	formatInlineCode,
	formatSourceCaretSnippet,
	getOrBuildFrozenProperties,
	type NormalizedDocument,
	type QueryExplainAnalysis,
	type ResolvedEngineConfig,
	type UnassignedTargetExpectation,
} from '@core/search';
import type { QuerySampleMetrics } from '../query-sampler';
import type { ExtractedQueryBlock, TemplateFolderConfig } from '../types';
import { isPathInTemplateFolders, resolveTemplateFolders } from '../vault-liquid-fs';
import {
	collectBorderlineUncertainMatches,
	formatBorderlineUncertainExplainItem,
} from './borderline-uncertain-diagnostics';
import {
	type CoercionIndexByKey,
	type CoercionInspectableDocument,
	formatCoercionExplainItem,
	lookupCoercionGroupsForQuery,
} from './coercion-diagnostics';
import {
	appendStandaloneBoldHeading,
	escapeExplainProse,
	type ExplainChildBlock,
	type ExplainListItem,
	formatExplainList,
	formatLineNumberedCodeFence,
	prefixCalloutBodyLines,
} from './list-formatter';
import {
	TREE_ORDER_INACTIVE_CHECK_ITEM,
	TREE_ORDER_INACTIVE_HEADER_WARNING,
} from './tree-order-explain';

const EXPLAIN_NUM_FMT = new Intl.NumberFormat('en-US');

export interface EnrichedQueryEntry {
	readonly block: ExtractedQueryBlock;
	readonly displayQuery: string;
	readonly declIndex: number;
	readonly isLazy: boolean;
	readonly waveNumber: number | null;
	readonly blockedByCycleOrError: boolean;
	readonly skippedInSample: boolean;
	readonly analysis: QueryExplainAnalysis;
	readonly lazyHostDoc: NormalizedDocument | null | undefined;
	readonly effectiveHostDoc?: NormalizedDocument | null | undefined;
	readonly expectations: readonly UnassignedTargetExpectation[];
}

function detectExcludedFolderLiterals(
	pathLiterals: readonly string[],
	folderConfig?: TemplateFolderConfig,
): readonly string[] {
	if (pathLiterals.length === 0) return [];
	const resolved = resolveTemplateFolders(folderConfig);
	const roots = [
		resolved.templatesFolder.toLowerCase(),
		resolved.partialsFolder.toLowerCase(),
		resolved.layoutsFolder.toLowerCase(),
	];
	const matched: string[] = [];
	for (const rawLit of pathLiterals) {
		const norm = rawLit
			.trim()
			.replace(/\\/g, '/')
			.replace(/^\/+|\/+$/g, '');
		if (norm.length === 0) continue;
		const lower = norm.toLowerCase();
		const hitsRoot =
			isPathInTemplateFolders(norm, folderConfig) ||
			isPathInTemplateFolders(`${norm}/probe.md`, folderConfig) ||
			roots.some((r) => lower === r || lower.startsWith(`${r}/`));
		if (hitsRoot && !matched.includes(rawLit)) matched.push(rawLit);
	}
	return matched;
}

function formatStagedThisLines(doc: NormalizedDocument): string[] {
	const parentDisplay = doc.file.parent.length > 0 ? formatInlineCode(doc.file.parent) : '`""`';
	const out: string[] = [
		`- **Staged \`this\` Note**: \`this.file.path\` = ${formatInlineCode(doc.file.path)} (\`basename\`: ${formatInlineCode(doc.file.basename)}, \`parent\`: ${parentDisplay})`,
	];
	const props = getOrBuildFrozenProperties(doc);
	const propKeys = Object.keys(props).sort();
	if (propKeys.length > 0) {
		const stringifyScalar = (v: unknown): string =>
			v === null || v === undefined
				? 'null'
				: typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
					? String(v)
					: JSON.stringify(v);
		const summaries = propKeys.map((k) => {
			const val = props[k];
			const str = Array.isArray(val)
				? val.map(stringifyScalar).join(', ')
				: stringifyScalar(val);
			return `${formatInlineCode(k)}: ${formatInlineCode(str)}`;
		});
		out.push(`  - **Staged \`this.properties\`**: ${summaries.join(', ')}`);
	}
	if (doc.tags.length > 0) {
		out.push(
			`  - **Staged \`this.tags\`**: ${doc.tags.map((t) => formatInlineCode(`#${t}`)).join(', ')}`,
		);
	}
	if (doc.aliases.length > 0) {
		out.push(
			`  - **Staged \`this.aliases\`**: ${doc.aliases.map((a) => formatInlineCode(a)).join(', ')}`,
		);
	}
	if (doc.cssclasses.length > 0) {
		out.push(
			`  - **Staged \`this.cssclasses\`**: ${doc.cssclasses.map((c) => formatInlineCode(c)).join(', ')}`,
		);
	}
	if (doc.links.length > 0) {
		out.push(
			`  - **Staged frontmatter \`this.links\`**: ${doc.links.map((l) => formatInlineCode(l.target)).join(', ')}`,
		);
	}
	return out;
}

function formatNotesShortPhrase(metrics: QuerySampleMetrics): string {
	const mFmt = EXPLAIN_NUM_FMT.format(metrics.matchedCount);
	const sFmt = EXPLAIN_NUM_FMT.format(metrics.sampledCount);
	if (metrics.downsampled) return `sampled ${sFmt} of ${mFmt} notes`;
	if (metrics.cutoffBound) return `truncated to ${sFmt} of ${mFmt} notes`;
	return `all ${mFmt} ${metrics.matchedCount === 1 ? 'note' : 'notes'}`;
}

/**
 * Renders a single `Query <name>` callout (`[!danger]+`, `[!info]-`, `[!warning]-`, or `[!check]-`).
 */
export function renderSingleQueryCallout(
	entry: EnrichedQueryEntry,
	metrics: QuerySampleMetrics | undefined,
	folderConfig: TemplateFolderConfig | undefined,
	coercionIndex: CoercionIndexByKey,
	coercionDocs: readonly CoercionInspectableDocument[] | undefined,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	conceptsOut: Set<ExplainConceptKey>,
	isTreeOrderActive?: boolean,
): string {
	const { block, displayQuery, analysis } = entry;
	for (const c of analysis.concepts) conceptsOut.add(c);
	const excludedLiterals = detectExcludedFolderLiterals(
		analysis.pathFilterLiterals,
		folderConfig,
	);
	if (excludedLiterals.length > 0 || entry.isLazy) conceptsOut.add('template-modes-virtual-this');

	const coercionGroups = lookupCoercionGroupsForQuery(
		analysis.queriedKeys,
		coercionIndex,
		entry.expectations,
		coercionDocs,
		resolvedConfig,
		referenceTimeMs,
	);
	if (coercionGroups.length > 0) conceptsOut.add('property-coercion');
	const borderlineMatches =
		!entry.blockedByCycleOrError && !entry.skippedInSample && analysis.executable
			? collectBorderlineUncertainMatches(
					displayQuery,
					analysis.ast,
					coercionDocs,
					resolvedConfig,
					referenceTimeMs,
					entry.effectiveHostDoc,
				)
			: [];
	if (borderlineMatches.length > 0) {
		conceptsOut.add('uncertain-ranges');
		conceptsOut.add('uncertain-thresholds');
	}

	const qCode = formatInlineCode(block.name);
	let headerLine: string;
	if (!analysis.executable || entry.blockedByCycleOrError) {
		const errCount = Math.max(1, analysis.errorCount);
		headerLine = `> [!danger]+ Query ${qCode} — ${errCount} ${errCount === 1 ? 'error' : 'errors'} (Not executable)`;
	} else if (entry.skippedInSample) {
		headerLine = `> [!info]- Query ${qCode} — Skipped (branch not entered in sample)`;
	} else {
		const matchedCount = metrics?.matchedCount ?? 0;
		const warns: string[] = [];
		if (metrics?.exceedsProductionCutoff) {
			warns.push(`exceeds ${EXPLAIN_NUM_FMT.format(block.cutoff)} cutoff`);
		}
		if (analysis.warningCount > 0) {
			warns.push(
				`${analysis.warningCount} query ${analysis.warningCount === 1 ? 'warning' : 'warnings'}`,
			);
		}
		if (coercionGroups.length > 0) {
			const totalFails = coercionGroups.reduce((s, g) => s + g.totalFailures, 0);
			warns.push(
				`${EXPLAIN_NUM_FMT.format(totalFails)} unusable property ${totalFails === 1 ? 'value' : 'values'}`,
			);
		}
		if (borderlineMatches.length > 0) {
			warns.push(
				`${EXPLAIN_NUM_FMT.format(borderlineMatches.length)} borderline uncertain ${borderlineMatches.length === 1 ? 'match' : 'matches'}`,
			);
		}
		if (excludedLiterals.length > 0) warns.push('targets excluded template folder');
		const treeOrderInactive =
			analysis.concepts.has('tree-order') && isTreeOrderActive === false;
		if (treeOrderInactive) warns.push(TREE_ORDER_INACTIVE_HEADER_WARNING);

		if (matchedCount === 0) {
			const suffix = warns.length > 0 ? ` · ${warns.join(' · ')}` : '';
			headerLine = `> [!warning]- Query ${qCode} — 0 notes matched${suffix}`;
		} else {
			const countPhrase = metrics
				? formatNotesShortPhrase(metrics)
				: `all ${EXPLAIN_NUM_FMT.format(matchedCount)} notes`;
			headerLine =
				warns.length > 0
					? `> [!warning]- Query ${qCode} — ${countPhrase} · ${warns.join(' · ')}`
					: `> [!check]- Query ${qCode} — ${countPhrase}`;
		}
	}

	const body: string[] = [];
	body.push(`- **Defined**: Line ${block.headerSpan.startLine} of this codeblock`);

	const depsList = analysis.queryDependencies
		.map((d) => formatInlineCode(`query.${d}`))
		.join(', ');
	if (!analysis.executable || entry.blockedByCycleOrError) {
		body.push(
			`- **Timing**: Blocked — fix the error below before this query can run${depsList ? ` (depends on ${depsList})` : ''}`,
		);
	} else if (entry.isLazy) {
		body.push(
			`- **Timing**: Runs inline during rendering (uses staged \`this\` target and frontmatter${depsList ? `; after ${depsList}` : ''})`,
		);
	} else {
		body.push(
			`- **Timing**: Runs before the template${depsList ? ` (after ${depsList})` : ''}`,
		);
	}

	if (entry.isLazy && entry.lazyHostDoc) body.push(...formatStagedThisLines(entry.lazyHostDoc));

	const limitPhrase =
		block.cutoff <= 0
			? 'unlimited (`cutoff: 0`)'
			: `limit: \`${EXPLAIN_NUM_FMT.format(block.cutoff)}\` ${block.explicitCutoff ? 'explicit' : 'default'}`;
	if (analysis.executable && !entry.blockedByCycleOrError && !entry.skippedInSample && metrics) {
		const mFmt = EXPLAIN_NUM_FMT.format(metrics.matchedCount);
		const sFmt = EXPLAIN_NUM_FMT.format(metrics.sampledCount);
		const prodCapWarn = metrics.exceedsProductionCutoff
			? ` — full renders (\`rhizome\`, \`newNote\`, \`atCursor\`) cap results at \`${EXPLAIN_NUM_FMT.format(block.cutoff)}\` notes`
			: '';
		if (metrics.downsampled) {
			const bFmt = EXPLAIN_NUM_FMT.format(metrics.baseStrideCount);
			const rFmt = EXPLAIN_NUM_FMT.format(metrics.referentialTopUpCount);
			body.push(
				`- **Results**: Matched \`${mFmt}\` notes · Sampled \`${sFmt}\` notes (\`${bFmt}\` evenly spaced notes + \`${rFmt}\` linked notes; ${limitPhrase})${prodCapWarn}`,
			);
		} else if (metrics.cutoffBound) {
			body.push(
				`- **Results**: Matched \`${mFmt}\` notes · Capped at \`${sFmt}\` notes by \`cutoff: ${EXPLAIN_NUM_FMT.format(block.cutoff)}\``,
			);
		} else {
			body.push(
				`- **Results**: Matched \`${mFmt}\` ${metrics.matchedCount === 1 ? 'note' : 'notes'} (all shown in sample; ${limitPhrase})${prodCapWarn}`,
			);
		}
	} else if (entry.skippedInSample) {
		body.push(
			`- **Results**: Skipped because its conditional branch was not entered in this sample (${limitPhrase})`,
		);
	}

	body.push(`- **Date & Time Reference**: ${analysis.dateTimeReference}`);

	appendStandaloneBoldHeading(body, 'Query Code');
	body.push(...formatLineNumberedCodeFence(displayQuery, 'rhizome-query', ''));

	appendStandaloneBoldHeading(body, 'How Notes Match');
	if (analysis.ast === null) {
		body.push(
			'This query could not be parsed because of a syntax error. See **Things to Check** below for the exact location and fix.',
		);
	} else {
		body.push(...analysis.astBullets);
	}

	const checkItems: ExplainListItem[] = [];
	for (const diag of analysis.diagnostics) {
		const sev =
			diag.severity === 'error' ? 'Error' : diag.severity === 'warning' ? 'Warning' : 'Hint';
		const loc = diag.span
			? ` (line ${diag.span.startLine}, column ${diag.span.startColumn})`
			: '';
		const blocks: ExplainChildBlock[] = [];
		if (diag.span !== null) {
			blocks.push({
				kind: 'code',
				snippet: formatSourceCaretSnippet(displayQuery, diag.span),
				language: 'text',
			});
		}
		if (diag.hint !== null) {
			blocks.push({ kind: 'paragraph', text: `**Fix**: ${escapeExplainProse(diag.hint)}` });
		}
		checkItems.push({
			lead: `**${sev} (\`${diag.code}\`)**${loc}: ${escapeExplainProse(diag.issue)}`,
			...(blocks.length > 0 ? { blocks } : {}),
		});
	}
	if (excludedLiterals.length > 0) {
		const resolved = resolveTemplateFolders(folderConfig);
		const litList = excludedLiterals.map((l) => formatInlineCode(l)).join(', ');
		checkItems.push({
			lead: `**Template Folder Excluded**: Path filter ${litList} points inside \`${resolved.rhizomeFolder}\` (\`${resolved.templatesFolder}\`, \`${resolved.partialsFolder}\`, or \`${resolved.layoutsFolder}\`). Notes inside Rhizome's template, partial, and layout folders are excluded from vault search results.`,
			blocks: [
				{
					kind: 'paragraph',
					text: `**Fix**: Move searchable notes outside \`${resolved.rhizomeFolder}\` or filter a regular vault folder instead.`,
				},
			],
		});
	}
	for (const group of coercionGroups) checkItems.push(formatCoercionExplainItem(group));
	if (borderlineMatches.length > 0) {
		checkItems.push(formatBorderlineUncertainExplainItem(borderlineMatches));
	}
	if (analysis.concepts.has('tree-order') && isTreeOrderActive === false) {
		checkItems.push(TREE_ORDER_INACTIVE_CHECK_ITEM);
	}

	if (checkItems.length > 0) {
		appendStandaloneBoldHeading(body, 'Things to Check');
		body.push(...formatExplainList(checkItems, true, ''));
	}

	return [headerLine, ...prefixCalloutBodyLines(body)].join('\n');
}
