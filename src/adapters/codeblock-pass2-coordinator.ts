import type { RhizomeCodeBlockFlavor, TemplateRenderResult } from '@core/templates';
import { hashVaultQueryResult } from './active-query-roster';
import { lookupHostHeadingLevel } from './codeblock-lifecycle';
import type {
	CodeBlockCycleSpec,
	CodeBlockFlavorStrategy,
	CodeBlockMountHandle,
	CodeBlockPass2Evaluation,
} from './codeblock-mount-controller';
import type { ResolvedCodeBlockPass1 } from './codeblock-mount-sentinel';
import {
	allExtractedQueriesExecutable,
	countExtractedQueryRecords,
	isRuntimeRenderErrorResult,
} from './codeblock-render-cache';
import type { DevTrackedCycle } from './dev-quiescence';
import {
	advanceCachedRenderOnUnchangedPayload,
	buildFrozenPass15QueryMap,
	collectParsedTemplateImportSegments,
	createCodeBlockExtraHashResolver,
	wrapDevTrackedPass2Update,
} from './export-consumer-helpers';
import type { VaultQueryResult } from './vault-query-runner';

export interface CodeBlockPass2PhaseParams<TExtra> {
	readonly mount: CodeBlockMountHandle;
	readonly strategy: CodeBlockFlavorStrategy<TExtra>;
	readonly flavor: RhizomeCodeBlockFlavor;
	readonly spec: CodeBlockCycleSpec;
	readonly pass1: ResolvedCodeBlockPass1;
	readonly templateRevision: number;
	readonly effectiveReferencesHost: boolean;
	readonly referenceTimeMs: number;
	readonly devCycle: DevTrackedCycle | null;
	readonly nextGeneration: () => number;
	readonly onReset: () => void;
	readonly onSourcePathRename: (newPath: string) => void;
	readonly restartCycle: () => Promise<void>;
}

/** Coordinates Pass-2 render caching, extra-hash tracking, and reactive ActiveQueryRoster hooks. */
export async function runMountedCodeBlockPass2Phase<TExtra>(
	p: CodeBlockPass2PhaseParams<TExtra>,
): Promise<void> {
	const { mount, strategy, flavor, spec, pass1 } = p;
	const { parsed, fromPath, folderConfig, isTemplatePreview, cycleSignal } = spec;
	const { source, el, ctx, plugin } = mount;
	const renderCache = plugin.codeBlockRenderCache;
	const frozenQueryMap = buildFrozenPass15QueryMap(spec.pass15Queries);
	const hasPass15Queries = spec.pass15Queries.length > 0;
	const hasAnyQueries = parsed.env.queries.length > 0;
	const resolveHeading = () => lookupHostHeadingLevel(plugin, mount.getSourcePath(), ctx, el);
	const importSegments = collectParsedTemplateImportSegments(source, parsed);
	const hasImportDeps = importSegments.length > 0;
	let trackedContentReadPaths: readonly string[] | undefined;
	let trackedConsultedTaskIds: readonly string[] | undefined;
	const useTree = pass1.referencesTreeOrder || pass1.referencesContent;
	const resolveExtraHash = createCodeBlockExtraHashResolver(
		plugin,
		pass1.referencesContent,
		importSegments,
		source,
		useTree,
	);
	let lastHashed: { payload: VaultQueryResult; headingLevel: number; hash: string } | null = null;
	const computePayloadHash = (payload: VaultQueryResult, headingLevel: number): string => {
		if (lastHashed?.payload === payload && lastHashed.headingLevel === headingLevel)
			return lastHashed.hash;
		const hash = hashVaultQueryResult(payload, {
			includeHost: p.effectiveReferencesHost,
			includeLocations: pass1.referencesLocations,
			includeTopology: pass1.referencesTopology,
			includeTreeOrder: useTree,
			includeProse: pass1.referencesProse,
			includeMentions: pass1.referencesMentions,
			headingLevel,
		});
		lastHashed = { payload, headingLevel, hash };
		return hash;
	};
	const canCachePayload = (payload: VaultQueryResult) =>
		!isTemplatePreview &&
		!(mount.getSourcePath() && plugin.previewInputStore?.has(mount.getSourcePath())) &&
		allExtractedQueriesExecutable(parsed, payload) &&
		(plugin.activeQueryRoster?.templateRevision ?? 0) === p.templateRevision;
	const lookupCachedByPayloadHash = (
		payload: VaultQueryResult,
		headingLevel: number,
	): TemplateRenderResult | undefined =>
		canCachePayload(payload)
			? renderCache?.getRenderByPayloadHash(
					mount.getSourcePath(),
					source,
					headingLevel,
					folderConfig,
					p.templateRevision,
					computePayloadHash(payload, headingLevel),
					flavor,
					fromPath,
					resolveExtraHash,
				)
			: undefined;

	const syncContentAndCacheRender = (
		payload: VaultQueryResult,
		evalRes: CodeBlockPass2Evaluation<TExtra>,
	): void => {
		const { result, extra, headingLevel } = evalRes;
		trackedContentReadPaths = result.contentReadPaths;
		trackedConsultedTaskIds = result.consultedTaskIds;
		plugin.activeQueryRoster?.syncSubscriberExtraHash(cycleSignal);
		if (!canCachePayload(payload) || (!result.ok && !isRuntimeRenderErrorResult(result)))
			return;
		const stateRev = plugin.activeQueryRoster?.stateRevision ?? 0;
		const pHash = computePayloadHash(payload, headingLevel);
		const xHash = resolveExtraHash(result.contentReadPaths, result.consultedTaskIds);
		renderCache?.setRender(
			mount.getSourcePath(),
			source,
			headingLevel,
			folderConfig,
			p.templateRevision,
			stateRev,
			pHash,
			payload,
			result,
			flavor,
			extra,
			fromPath,
			xHash,
		);
	};

	const commitAndSyncPill = async (commit: Parameters<typeof strategy.commitEvaluated>[1]) => {
		await strategy.commitEvaluated(spec, commit);
		if (mount.isCurrent(commit.generation, cycleSignal)) mount.syncCapabilityPill();
	};
	const runOnUpdate = async (
		newPayload: VaultQueryResult,
		updateDevCycle: DevTrackedCycle | null,
	): Promise<void> => {
		if (mount.outerSignal.aborted || cycleSignal.aborted) return;
		const generation = p.nextGeneration();
		const updateStartedAt = Date.now();
		if (hasImportDeps)
			await plugin.exportValueCache?.ensureForImportSegments(importSegments, updateStartedAt);
		const totalRecords = countExtractedQueryRecords(parsed, newPayload);
		const evalRes = await strategy.evaluatePass2(spec, {
			kind: 'update',
			payload: newPayload,
			totalRecords,
			referenceTimeMs: updateStartedAt,
			generation,
			devCycle: updateDevCycle,
			hasLiveSubscribers: () => mount.isCurrent(generation, cycleSignal),
			lookupCachedByPayloadHash,
		});
		if (evalRes === null || !mount.isCurrent(generation, cycleSignal)) return;
		syncContentAndCacheRender(newPayload, evalRes);
		await commitAndSyncPill({
			kind: 'update',
			payload: newPayload,
			result: evalRes.result,
			extra: evalRes.extra,
			totalRecords,
			parseMs: 0,
			liquidMs: evalRes.liquidMs,
			standbyAlreadyShown: false,
			generation,
			devCycle: updateDevCycle,
		});
	};
	const onUpdate = wrapDevTrackedPass2Update(plugin, strategy.devLabelPrefix, runOnUpdate);
	const initialGeneration = p.nextGeneration();
	const initialHeadingLevel = resolveHeading();
	const onUnchangedPayload = (stateRev: number, payloadHash: string): void => {
		if (mount.outerSignal.aborted || cycleSignal.aborted) return;
		const curPath = mount.getSourcePath();
		const hLevel = resolveHeading();
		advanceCachedRenderOnUnchangedPayload({
			plugin,
			isTemplatePreview,
			sourcePath: curPath,
			source,
			headingLevel: hLevel,
			folderConfig,
			payloadHash,
			stateRev,
			flavor,
			fromPath,
		});
		strategy.onUnchangedPayload?.(spec, stateRev);
	};

	const sourcePathAtSub = mount.getSourcePath();
	const subscriptionOptions = {
		referenceTimeMs: p.referenceTimeMs,
		signal: cycleSignal,
		onReset: p.onReset,
		onSourcePathRename: p.onSourcePathRename,
		onUnchangedPayload,
		includeHostInHash: p.effectiveReferencesHost,
		includeLocationsInHash: pass1.referencesLocations,
		includeTopologyInHash: pass1.referencesTopology,
		includeTreeOrderInHash: useTree,
		includeProseInHash: pass1.referencesProse,
		includeMentionsInHash: pass1.referencesMentions,
		headingLevel: resolveHeading,
		extraHash: () => resolveExtraHash(trackedContentReadPaths, trackedConsultedTaskIds),
		watchesExcludedFiles: pass1.referencesContent,
		...(sourcePathAtSub ? { mountSourcePath: sourcePathAtSub } : {}),
		...(!isTemplatePreview && sourcePathAtSub ? { sourcePath: sourcePathAtSub } : {}),
		...(fromPath !== null ? { pinnedFromPath: fromPath } : {}),
	};
	const needsReactiveUpdates =
		hasAnyQueries ||
		useTree ||
		pass1.referencesProse ||
		pass1.referencesMentions ||
		hasImportDeps ||
		sourcePathAtSub.length > 0 ||
		fromPath !== null;
	const mountOnUpdate = needsReactiveUpdates ? onUpdate : undefined;
	const registerWithRoster = (payload: VaultQueryResult): void => {
		plugin.activeQueryRoster?.register(
			frozenQueryMap,
			subscriptionOptions,
			payload,
			mountOnUpdate,
		);
	};

	const currentTemplateRevAtMount = plugin.activeQueryRoster?.templateRevision ?? 0;
	const stateRevisionBeforeQuery = plugin.activeQueryRoster?.stateRevision ?? 0;
	const skipRenderCache =
		isTemplatePreview ||
		Boolean(mount.getSourcePath() && plugin.previewInputStore?.has(mount.getSourcePath()));
	const rawRemountHit = !skipRenderCache
		? renderCache?.getRemountHit(
				sourcePathAtSub,
				source,
				initialHeadingLevel,
				folderConfig,
				currentTemplateRevAtMount,
				stateRevisionBeforeQuery,
				flavor,
				fromPath,
				resolveExtraHash,
			)
		: undefined;
	const remountExtra =
		rawRemountHit !== undefined ? strategy.extractRemountExtra(rawRemountHit.extra) : null;
	if (rawRemountHit !== undefined && remountExtra !== null) {
		trackedContentReadPaths = rawRemountHit.result.contentReadPaths;
		trackedConsultedTaskIds = rawRemountHit.result.consultedTaskIds;
		strategy.onRemountCacheHit?.(stateRevisionBeforeQuery);
		registerWithRoster(rawRemountHit.payload);
		await commitAndSyncPill({
			kind: 'initial',
			payload: rawRemountHit.payload,
			result: rawRemountHit.result,
			extra: remountExtra.extra,
			totalRecords: countExtractedQueryRecords(parsed, rawRemountHit.payload),
			parseMs: pass1.parseDurationMs,
			liquidMs: 0,
			standbyAlreadyShown: false,
			cacheHit: 'remount',
			generation: initialGeneration,
			devCycle: p.devCycle,
		});
		return;
	}

	const executeInitial = async (
		hasLiveSubscribers: () => boolean,
	): Promise<{
		readonly payload: VaultQueryResult;
		readonly evalRes: CodeBlockPass2Evaluation<TExtra>;
		readonly totalRecords: number;
	} | null> => {
		if (!hasLiveSubscribers()) return null;
		if (hasImportDeps)
			await plugin.exportValueCache?.ensureForImportSegments(
				importSegments,
				p.referenceTimeMs,
			);
		const initialPayload =
			!hasPass15Queries && !p.effectiveReferencesHost
				? (registerWithRoster(Object.freeze({})), Object.freeze({}))
				: await plugin.query(frozenQueryMap, subscriptionOptions, mountOnUpdate);
		if (!hasLiveSubscribers()) return null;
		const totalRecords = countExtractedQueryRecords(parsed, initialPayload);
		const evalRes = await strategy.evaluatePass2(spec, {
			kind: 'initial',
			payload: initialPayload,
			totalRecords,
			referenceTimeMs: p.referenceTimeMs,
			generation: initialGeneration,
			devCycle: p.devCycle,
			hasLiveSubscribers,
			lookupCachedByPayloadHash,
		});
		if (evalRes === null) return null;
		syncContentAndCacheRender(initialPayload, evalRes);
		return { payload: initialPayload, evalRes, totalRecords };
	};
	const flightKey = {
		sourcePath: sourcePathAtSub,
		source,
		headingLevel: initialHeadingLevel,
		folders: folderConfig,
		templateRevision: currentTemplateRevAtMount,
		stateRevision: stateRevisionBeforeQuery,
		flavor,
		fromPath,
	};
	const flight =
		renderCache && !skipRenderCache
			? renderCache.getOrRunInFlight(flightKey, cycleSignal, executeInitial)
			: {
					promise: executeInitial(
						() => !mount.outerSignal.aborted && !cycleSignal.aborted,
					),
					isLeader: true,
				};

	const shared = await flight.promise;
	if (shared === null || !mount.isCurrent(initialGeneration, cycleSignal)) return;
	trackedContentReadPaths = shared.evalRes.result.contentReadPaths;
	if (!flight.isLeader) {
		if ((plugin.activeQueryRoster?.stateRevision ?? 0) !== stateRevisionBeforeQuery)
			return p.restartCycle();
		registerWithRoster(shared.payload);
	} else plugin.activeQueryRoster?.syncSubscriberExtraHash(cycleSignal);
	await commitAndSyncPill({
		kind: 'initial',
		payload: shared.payload,
		result: shared.evalRes.result,
		extra: shared.evalRes.extra,
		totalRecords: shared.totalRecords,
		parseMs: pass1.parseDurationMs,
		liquidMs: flight.isLeader ? shared.evalRes.liquidMs : 0,
		standbyAlreadyShown: flight.isLeader && shared.evalRes.standbyShownOnLeader === true,
		cacheHit: flight.isLeader ? shared.evalRes.cacheHit : 'coalesced',
		generation: initialGeneration,
		devCycle: p.devCycle,
	});
}
