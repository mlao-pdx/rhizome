import {
	analyzeQueryDependencyDag,
	analyzeQueryExplain,
	type ExplainConceptKey,
	extractUnassignedTargetExpectations,
	type NormalizedDocument,
	type PropertyTypeRegistry,
	type QueryExplainAnalysis,
	type QueryImportsMap,
	type ResolvedEngineConfig,
	type SearchAST,
	type SearchDiagnostic,
	type UnassignedTargetExpectation,
} from '@core/search';
import { partitionNewNoteQueries } from '../query-partitioner';
import type { QuerySampleMetrics } from '../query-sampler';
import type { ExtractedQueryBlock, TemplateFolderConfig } from '../types';
import {
	buildCoercionIndexForKeys,
	type CoercionInspectableDocument,
	formatSafeExplainFileLink,
} from './coercion-diagnostics';
import { escapeExplainProse, prefixCalloutBodyLines, wrapCodeFenceLines } from './list-formatter';
import { type EnrichedQueryEntry, renderSingleQueryCallout } from './query-explain-renderer';

export {
	type CoercionInspectableDocument,
	escapeExplainProse,
	formatSafeExplainFileLink,
	prefixCalloutBodyLines,
	wrapCodeFenceLines,
};

const MAX_EXPLAIN_CALLOUTS_CHARS = 524_288;

export interface BuildQueryExplainCalloutsOptions {
	readonly queries: readonly ExtractedQueryBlock[];
	readonly resolvedConfig: ResolvedEngineConfig;
	readonly referenceTimeMs: number;
	readonly folderConfig?: TemplateFolderConfig | undefined;
	readonly hostDoc?: NormalizedDocument | null | undefined;
	readonly isNewNoteMode: boolean;
	readonly metricsByName: ReadonlyMap<string, QuerySampleMetrics>;
	readonly lazyHostDocsByName?: ReadonlyMap<string, NormalizedDocument | null> | undefined;
	readonly coercionDocuments?: Iterable<CoercionInspectableDocument> | undefined;
	readonly frontmatterTypes?: Readonly<PropertyTypeRegistry> | undefined;
	readonly imports?: QueryImportsMap | undefined;
	readonly isTreeOrderActive?: boolean | undefined;
	readonly getTreeOrderRank?: ((path: string) => number | null) | undefined;
}

export interface QueryExplainCalloutsResult {
	readonly callouts: readonly string[];
	readonly failedCallouts: readonly string[];
	readonly nonFailedCallouts: readonly string[];
	readonly queriedKeysUnion: ReadonlySet<string>;
	readonly triggeredConcepts: ReadonlySet<ExplainConceptKey>;
	readonly waveByQueryName: ReadonlyMap<string, number>;
	readonly lazyQueryNames: ReadonlySet<string>;
	readonly unassignedExpectations: readonly UnassignedTargetExpectation[];
}

function normalizeDisplayQueryText(raw: string): string {
	return raw.replace(/^(?:\r\n|\r|\n)/, '').replace(/(?:\r\n|\r|\n)$/, '');
}

function findUpstreamBlockerName(
	startName: string,
	depsByName: ReadonlyMap<string, readonly string[]>,
	directlyFailedNames: ReadonlySet<string>,
): string | null {
	const visited = new Set<string>([startName]);
	const queue = [...(depsByName.get(startName) ?? [])];
	while (queue.length > 0) {
		const cur = queue.shift()!;
		if (visited.has(cur)) continue;
		visited.add(cur);
		if (directlyFailedNames.has(cur)) return cur;
		for (const nextDep of depsByName.get(cur) ?? []) {
			if (!visited.has(nextDep)) queue.push(nextDep);
		}
	}
	return null;
}

/**
 * Builds ordered, plain-language `Query <name>` callouts (`failedCallouts` floated first,
 * `nonFailedCallouts` in execution order) per `docs/spec/Extended Explain Plan.md` §§5.1 & 6.
 */
export function buildQueryExplainCallouts(
	options: BuildQueryExplainCalloutsOptions,
): QueryExplainCalloutsResult {
	const {
		queries,
		resolvedConfig,
		referenceTimeMs,
		folderConfig,
		hostDoc,
		isNewNoteMode,
		metricsByName,
		lazyHostDocsByName,
		coercionDocuments,
		frontmatterTypes,
	} = options;

	if (queries.length === 0) {
		return {
			callouts: Object.freeze([]),
			failedCallouts: Object.freeze([]),
			nonFailedCallouts: Object.freeze([]),
			queriedKeysUnion: new Set<string>(),
			triggeredConcepts: new Set<ExplainConceptKey>(),
			waveByQueryName: new Map<string, number>(),
			lazyQueryNames: new Set<string>(),
			unassignedExpectations: Object.freeze([]),
		};
	}
	const partitioned = isNewNoteMode
		? partitionNewNoteQueries(queries)
		: { staticQueries: queries, lazyQueryNames: new Set<string>() };
	const knownQueryNames = new Set<string>(queries.map((q) => q.name));
	const initialAnalyses = new Map<string, QueryExplainAnalysis>();
	const preliminaryAsts: Array<{ readonly name: string; readonly ast: SearchAST | null }> = [];
	const depsByName = new Map<string, readonly string[]>();

	for (const block of queries) {
		const isLazy = partitioned.lazyQueryNames.has(block.name);
		const effectiveHostDoc = isLazy
			? metricsByName.has(block.name)
				? lazyHostDocsByName?.get(block.name)
				: undefined
			: hostDoc;
		const displayQuery = normalizeDisplayQueryText(block.query);
		const analysis = analyzeQueryExplain(displayQuery, resolvedConfig, referenceTimeMs, {
			knownQueryNames,
			hostDoc: effectiveHostDoc,
			frontmatterTypes,
			imports: options.imports,
			getTreeOrderRank: options.getTreeOrderRank,
		});
		initialAnalyses.set(block.name, analysis);
		preliminaryAsts.push({ name: block.name, ast: analysis.ast });
		depsByName.set(block.name, analysis.queryDependencies);
	}

	const fullDag = analyzeQueryDependencyDag(preliminaryAsts, { checkUnknownRefs: true });
	const staticNameSet = new Set<string>(partitioned.staticQueries.map((q) => q.name));
	const staticDag = analyzeQueryDependencyDag(
		preliminaryAsts.filter((item) => staticNameSet.has(item.name)),
		{ checkUnknownRefs: false },
	);
	const waveByQueryName = new Map<string, number>();
	staticDag.waves.forEach((wave, idx) => {
		for (const qName of wave) waveByQueryName.set(qName, idx + 1);
	});

	const directlyFailedNames = new Set<string>();
	for (const block of queries) {
		const init = initialAnalyses.get(block.name)!;
		if (
			!init.executable ||
			fullDag.unknownRefDiagnosticsByQuery.has(block.name) ||
			fullDag.cycleDiagnosticsByQuery.has(block.name)
		) {
			directlyFailedNames.add(block.name);
		}
	}

	const enriched: EnrichedQueryEntry[] = [];
	const queriedKeysUnion = new Set<string>();

	queries.forEach((block, declIndex) => {
		const isLazy = partitioned.lazyQueryNames.has(block.name);
		const hasLazyMetrics = metricsByName.has(block.name);
		const lazyHostDoc = isLazy ? lazyHostDocsByName?.get(block.name) : undefined;
		const effectiveHostDoc = isLazy ? (hasLazyMetrics ? lazyHostDoc : undefined) : hostDoc;
		const displayQuery = normalizeDisplayQueryText(block.query);
		const rawExtraDiags: SearchDiagnostic[] = [
			...(fullDag.unknownRefDiagnosticsByQuery.get(block.name) ?? []),
			...(fullDag.cycleDiagnosticsByQuery.get(block.name) ?? []),
		];
		let analysis = initialAnalyses.get(block.name)!;
		const extraDiags = rawExtraDiags.filter(
			(ed) =>
				!analysis.diagnostics.some(
					(ad) =>
						ad.code === ed.code &&
						ad.span?.startOffset === ed.span?.startOffset &&
						ad.span?.endOffset === ed.span?.endOffset,
				),
		);
		if (analysis.executable && extraDiags.length === 0) {
			const upstreamName = findUpstreamBlockerName(
				block.name,
				depsByName,
				directlyFailedNames,
			);
			if (upstreamName !== null) {
				extraDiags.push({
					code: fullDag.cycleDiagnosticsByQuery.has(upstreamName)
						? 'ERROR_CIRCULAR_QUERY_REF'
						: 'ERROR_UNKNOWN_QUERY_REF',
					severity: 'error',
					issue: `Blocked because upstream dependency 'query.${upstreamName}' failed compilation or is part of a dependency cycle.`,
					hint: `Resolve the error reported on Query '${upstreamName}' above.`,
					span: null,
				});
			}
		}
		if (extraDiags.length > 0) {
			analysis = analyzeQueryExplain(displayQuery, resolvedConfig, referenceTimeMs, {
				knownQueryNames,
				extraDiagnostics: extraDiags,
				hostDoc: effectiveHostDoc,
				frontmatterTypes,
				imports: options.imports,
				getTreeOrderRank: options.getTreeOrderRank,
			});
		}
		for (const k of analysis.queriedKeys) queriedKeysUnion.add(k);

		const blockedByCycleOrError =
			!analysis.executable || fullDag.blockedQueryNames.has(block.name);
		const skippedInSample = isLazy && !blockedByCycleOrError && !hasLazyMetrics;
		const expectations =
			!blockedByCycleOrError && !skippedInSample && analysis.ast
				? extractUnassignedTargetExpectations(
						analysis.ast,
						resolvedConfig,
						referenceTimeMs,
						effectiveHostDoc,
					)
				: [];

		enriched.push({
			block,
			displayQuery,
			declIndex,
			isLazy,
			waveNumber: isLazy ? null : (waveByQueryName.get(block.name) ?? null),
			blockedByCycleOrError,
			skippedInSample,
			analysis,
			lazyHostDoc,
			effectiveHostDoc,
			expectations,
		});
	});

	const allExpectations = enriched.flatMap((e) => e.expectations);
	const coercionDocsArray =
		coercionDocuments && (queriedKeysUnion.size > 0 || allExpectations.length > 0)
			? [...coercionDocuments]
			: undefined;
	const coercionIndex = buildCoercionIndexForKeys(queriedKeysUnion, coercionDocsArray);

	const errorEntries = enriched.filter((e) => e.blockedByCycleOrError);
	const staticEntries = enriched
		.filter((e) => !e.blockedByCycleOrError && !e.isLazy)
		.sort((a, b) => (a.waveNumber ?? 1) - (b.waveNumber ?? 1) || a.declIndex - b.declIndex);
	const lazyEntries = enriched.filter((e) => !e.blockedByCycleOrError && e.isLazy);

	const triggeredConcepts = new Set<ExplainConceptKey>();
	const failedCallouts: string[] = [];
	const nonFailedCallouts: string[] = [];
	let accumulatedChars = 0;

	const renderBatch = (
		entries: readonly EnrichedQueryEntry[],
		target: string[],
		remainingAfterBatch: number,
	): boolean => {
		for (let i = 0; i < entries.length; i++) {
			const entry = entries[i]!;
			const rendered = renderSingleQueryCallout(
				entry,
				metricsByName.get(entry.block.name),
				folderConfig,
				coercionIndex,
				coercionDocsArray,
				resolvedConfig,
				referenceTimeMs,
				triggeredConcepts,
				options.isTreeOrderActive,
			);
			if (
				accumulatedChars + rendered.length > MAX_EXPLAIN_CALLOUTS_CHARS &&
				failedCallouts.length + nonFailedCallouts.length > 0
			) {
				const rem = entries.length - i + remainingAfterBatch;
				target.push(
					`> [!info]- Remaining ${rem} query ${rem === 1 ? 'walkthrough' : 'walkthroughs'} omitted (size cap reached)`,
				);
				return false;
			}
			accumulatedChars += rendered.length;
			target.push(rendered);
		}
		return true;
	};

	const nonFailedOrdered = [...staticEntries, ...lazyEntries];
	if (renderBatch(errorEntries, failedCallouts, nonFailedOrdered.length)) {
		renderBatch(nonFailedOrdered, nonFailedCallouts, 0);
	}

	return {
		callouts: Object.freeze([...failedCallouts, ...nonFailedCallouts]),
		failedCallouts: Object.freeze(failedCallouts),
		nonFailedCallouts: Object.freeze(nonFailedCallouts),
		queriedKeysUnion,
		triggeredConcepts,
		waveByQueryName,
		lazyQueryNames: partitioned.lazyQueryNames,
		unassignedExpectations: Object.freeze(allExpectations),
	};
}
