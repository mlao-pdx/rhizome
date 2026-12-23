import type { App, TFile } from 'obsidian';
import {
	analyzeQueryDependencyDag,
	CalendarShiftMemo,
	compileQuery,
	getExecutionPlan,
	ProseIndex,
	type CompileResult,
	type NormalizedDocument,
	type ResolvedEngineConfig,
	type ResolveLinkPathFn,
	type UnassignedTargetExpectation,
} from '@core/search';
import { HOST_QUERY_KEY, type VaultQueryMatch } from '@core/templates';
import type { LoggerPort } from '@ports/logger-port';
import { resolveQueryBatchImports } from './export-consumer-helpers';
import { createMemoizedLinkResolver } from './link-resolver-memo';
import { markSensitive } from './logger-format';
import { runGraphMultiWavePass } from './vault-query-graph-waves';
import {
	logCompletedVaultQueryRun,
	logQueryCompilation,
	parseObsidianTypesJson,
	QueriedPropertyDiagnosticsAggregator,
} from './vault-query-logging';
import {
	defaultIsIgnoredFile,
	resolveGroupEngineConfig,
	resolveHostDocument,
	sanitizeQueryEntries,
	toVaultQueryMatch,
} from './vault-query-projection';
import { type ExecutableWaveEntry, runStreamingSingleWavePass } from './vault-query-streaming-scan';
import { loadVaultPropertyTypes, resolveDefaultTimeZone } from './vault-property-type-store';
import {
	createStandaloneProseHydrator,
	prepareVaultPass,
	type VaultQueryCallback,
	type VaultQueryOptions,
	type VaultQueryResult,
} from './vault-query-types';

export type { VaultQueryCallback, VaultQueryMatch, VaultQueryOptions, VaultQueryResult };
export {
	loadVaultPropertyTypes,
	parseObsidianTypesJson,
	resolveDefaultTimeZone,
	resolveGroupEngineConfig,
	resolveHostDocument,
	sanitizeQueryEntries,
	toVaultQueryMatch,
};

/**
 * Compiles a named map of search queries against a shared config and reference timestamp,
 * and evaluates all executable queries in a single streaming pass over the vault.
 */
export async function runVaultQuery(
	app: App,
	queries: Readonly<Record<string, string>> = {},
	options?: VaultQueryOptions,
	logger?: LoggerPort,
): Promise<VaultQueryResult> {
	const startedAt = Date.now();
	const sanitizedEntries = sanitizeQueryEntries(queries);
	const rawRefTimeMs = options?.referenceTimeMs ?? Date.now();

	const resolvedConfig: ResolvedEngineConfig | null =
		options?.resolvedConfig ??
		(await resolveGroupEngineConfig(
			app,
			options?.timeZone,
			options?.propertyTypes,
			logger,
			options?.propertyTypeStore,
		));
	if (!resolvedConfig) return {};

	const linkMemo = createMemoizedLinkResolver(app);
	const resolveLinkPath: ResolveLinkPathFn = linkMemo.resolveLinkPath;
	const isIgnoredFile =
		options?.isIgnoredFile ?? ((file: TFile) => defaultIsIgnoredFile(app, file));
	const cache = options?.cache;
	const preReconcileMs = Math.max(0, options?.reconcileDurationMs ?? 0);
	const reconcileStartedAt = Date.now();
	let vaultFiles = cache !== undefined ? app.vault.getMarkdownFiles() : undefined;
	const prepared = await prepareVaultPass(
		cache,
		options,
		resolvedConfig,
		resolveLinkPath,
		vaultFiles,
		linkMemo.clear,
	);
	if (prepared.superseded) return {};
	if (cache !== undefined && prepared.yielded) {
		vaultFiles = app.vault.getMarkdownFiles();
	}
	const reconcileMs = preReconcileMs + Math.max(0, Date.now() - reconcileStartedAt);
	const backlinks = prepared.backlinks;

	const effectiveHostPath =
		typeof options?.pinnedFromPath === 'string' && options.pinnedFromPath.length > 0
			? options.pinnedFromPath
			: options?.sourcePath;

	const hostDoc: NormalizedDocument | null | undefined =
		options?.hostDoc !== undefined
			? options.hostDoc
			: resolveHostDocument(
					app,
					effectiveHostPath,
					resolvedConfig,
					resolveLinkPath,
					logger,
					backlinks,
					isIgnoredFile,
					cache,
				);

	const getTreeOrderRank = options?.treeOrderIndex
		? (path: string): number | null => options.treeOrderIndex!.getRank(path)
		: undefined;

	const results: VaultQueryResult = {};
	const hasHostContext =
		options?.hostDoc !== undefined ||
		(typeof effectiveHostPath === 'string' && effectiveHostPath.length > 0);
	if (hasHostContext) {
		const hostRank = hostDoc ? (getTreeOrderRank?.(hostDoc.file.path) ?? null) : null;
		results[HOST_QUERY_KEY] = hostDoc ? [toVaultQueryMatch(hostDoc, undefined, hostRank)] : [];
	}

	const userKnownQueryNames = new Set<string>();
	for (const [name] of sanitizedEntries) if (!name.startsWith('◊')) userKnownQueryNames.add(name);
	for (const priorName of Object.keys(options?.priorQueryPaths ?? {})) {
		if (!priorName.startsWith('◊')) userKnownQueryNames.add(priorName);
	}

	const resolvedImports = await resolveQueryBatchImports(
		sanitizedEntries,
		options?.imports,
		options?.exportValueCache,
		rawRefTimeMs,
	);

	const prelimCompiled: Array<{
		readonly name: string;
		readonly rawInput: string;
		readonly isInternal: boolean;
		readonly compileResult: CompileResult;
	}> = [];
	for (const [name, rawInput] of sanitizedEntries) {
		const isInternal = name.startsWith('◊');
		const queryHostDoc =
			options?.queryHostDocs &&
			Object.prototype.hasOwnProperty.call(options.queryHostDocs, name)
				? options.queryHostDocs[name]
				: hostDoc;
		prelimCompiled.push({
			name,
			rawInput,
			isInternal,
			compileResult: compileQuery(
				rawInput,
				resolvedConfig,
				rawRefTimeMs,
				queryHostDoc,
				isInternal ? undefined : userKnownQueryNames,
				resolvedImports,
			),
		});
	}

	const dagAnalysis = analyzeQueryDependencyDag(
		prelimCompiled
			.filter((item) => !item.isInternal)
			.map((item) => ({ name: item.name, ast: item.compileResult.ast })),
		{ checkUnknownRefs: false },
	);

	const executableQueries: ExecutableWaveEntry[] = [];
	const executableByName = new Map<string, ExecutableWaveEntry>();
	for (const item of prelimCompiled) {
		const cycleDiags = item.isInternal
			? undefined
			: dagAnalysis.cycleDiagnosticsByQuery.get(item.name);
		const isBlocked = !item.isInternal && dagAnalysis.blockedQueryNames.has(item.name);
		if (cycleDiags && cycleDiags.length > 0) {
			logQueryCompilation(logger, item.name, item.rawInput, {
				ast: null,
				prepared: null,
				diagnostics: [...item.compileResult.diagnostics, ...cycleDiags],
				executable: false,
			});
			continue;
		}
		logQueryCompilation(logger, item.name, item.rawInput, item.compileResult);
		if (item.compileResult.executable && item.compileResult.prepared && !isBlocked) {
			const bucket: VaultQueryMatch[] = [];
			results[item.name] = bucket;
			const entry: ExecutableWaveEntry = {
				name: item.name,
				prepared: item.compileResult.prepared,
				bucket,
				matchedDocs: [],
			};
			executableQueries.push(entry);
			executableByName.set(item.name, entry);
		}
	}

	if (executableQueries.length === 0) {
		logCompletedVaultQueryRun(logger, {
			durationMs: preReconcileMs + Math.max(0, Date.now() - startedAt),
			reconcileMs,
			evaluateMs: 0,
			projectMs: 0,
			count: 0,
			queryCount: sanitizedEntries.length,
			executableCount: 0,
			notesScanned: 0,
			uncachedNotes: 0,
			docDiagnosticCount: 0,
			matchCounts: {},
		});
		return results;
	}
	const queriedKeys = new Set<string>();
	const allExpectations: UnassignedTargetExpectation[] = [];
	let anyUsesGraph = false;
	let anyUsesProseSearch = false;
	for (const entry of executableQueries) {
		const plan = getExecutionPlan(entry.prepared);
		anyUsesGraph ||= plan.usesGraph;
		anyUsesProseSearch ||= plan.usesProseSearch;
		for (const key of plan.queriedKeys) queriedKeys.add(key);
		allExpectations.push(...plan.unassignedTargetExpectations);
	}
	const propDiagnosticsAggregator = new QueriedPropertyDiagnosticsAggregator(queriedKeys);

	const bodyScanner = options?.bodyScanCache ?? cache?.bodyScanner;
	const proseIndex = anyUsesProseSearch
		? bodyScanner !== undefined
			? await bodyScanner.ensureProseIndexReady()
			: new ProseIndex()
		: undefined;
	const maybeHydrateStandaloneProse = createStandaloneProseHydrator(
		app,
		anyUsesProseSearch,
		bodyScanner !== undefined,
		proseIndex,
	);

	const executionWaves: ExecutableWaveEntry[][] = [];
	const internalEntries = prelimCompiled
		.filter((item) => item.isInternal && executableByName.has(item.name))
		.map((item) => executableByName.get(item.name)!);
	for (let w = 0; w < dagAnalysis.waves.length; w++) {
		const waveEntries: ExecutableWaveEntry[] = w === 0 ? [...internalEntries] : [];
		for (const qName of dagAnalysis.waves[w]!) {
			const entry = executableByName.get(qName);
			if (entry) waveEntries.push(entry);
		}
		if (waveEntries.length > 0) executionWaves.push(waveEntries);
	}
	if (executionWaves.length === 0 && internalEntries.length > 0) {
		executionWaves.push(internalEntries);
	}

	const scanStartedAt = Date.now();
	const shiftMemo = new CalendarShiftMemo(resolvedConfig.timeZone);
	const taskBlockIndex = cache?.taskBlockIndex ?? options?.taskBlockIndex;
	const onTaskIdConsulted = options?.onTaskIdConsulted;
	const scanStats =
		!anyUsesGraph && executionWaves.length <= 1
			? await runStreamingSingleWavePass({
					app,
					cache,
					vaultFiles,
					backlinks,
					isIgnoredFile,
					isIgnoredOpt: options?.isIgnoredFile,
					proseIndex,
					maybeHydrateStandaloneProse,
					allExpectations,
					resolvedConfig,
					rawRefTimeMs,
					resolveLinkPath,
					propDiagnosticsAggregator,
					executableQueries,
					shiftMemo,
					logger,
					taskBlockIndex,
					onTaskIdConsulted,
					getTreeOrderRank,
				})
			: await runGraphMultiWavePass({
					app,
					cache,
					vaultFiles,
					backlinks,
					isIgnoredFile,
					isIgnoredOpt: options?.isIgnoredFile,
					proseIndex,
					maybeHydrateStandaloneProse,
					resolvedConfig,
					rawRefTimeMs,
					resolveLinkPath,
					priorQueryPaths: options?.priorQueryPaths,
					executionWaves,
					propDiagnosticsAggregator,
					shiftMemo,
					logger,
					taskBlockIndex,
					onTaskIdConsulted,
					getTreeOrderRank,
				});

	const notesScanned = scanStats.notesScanned;
	const uncachedNotes = (prepared.stats?.uncached ?? 0) + scanStats.addedUncachedNotes;
	const projectMs = scanStats.projectMs;
	const scanMs = Math.max(0, Date.now() - scanStartedAt);
	const evaluateMs = Math.max(0, scanMs - projectMs);
	propDiagnosticsAggregator.flush(logger);

	const matchCounts: Record<string, number> = {};
	for (const entry of executableQueries)
		matchCounts[markSensitive(entry.name)] = entry.bucket.length;
	logCompletedVaultQueryRun(logger, {
		durationMs: preReconcileMs + Math.max(0, Date.now() - startedAt),
		reconcileMs,
		evaluateMs,
		projectMs,
		count: notesScanned,
		queryCount: sanitizedEntries.length,
		executableCount: executableQueries.length,
		notesScanned,
		uncachedNotes,
		docDiagnosticCount: propDiagnosticsAggregator.diagnosticCount,
		matchCounts,
		stats: prepared.stats,
	});

	return results;
}
