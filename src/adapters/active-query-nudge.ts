import type { App, TFile } from 'obsidian';
import type { NormalizedDocument, PropertyTypeRegistry, ResolvedEngineConfig } from '@core/search';
import type { LoggerPort } from '@ports/logger-port';
import { buildDeduplicatedGroupQueries } from './active-query-dedup';
import {
	type ActiveSubscription,
	type GroupObservedRevisions,
	resolveExtraHashOption,
	resolveHeadingLevelOption,
} from './active-query-hashing';
import {
	logExternalSharedCacheGroupUpdate,
	notifyEvaluatedGroup,
	notifyShortCircuitedGroup,
} from './active-query-notify';
import type { BacklinkIndex } from './backlink-index';
import type { ExportValueCache } from './export-value-cache';
import { createMemoizedLinkResolver } from './link-resolver-memo';
import type { NormalizedDocumentCache } from './normalized-document-cache';
import type { VaultPropertyTypeStore } from './vault-property-type-store';
import { resolveGroupEngineConfig, resolveHostDocument, runVaultQuery } from './vault-query-runner';
import type { VaultTreeOrderIndex } from './vault-tree-order-index';

export interface NudgePassHost {
	readonly app: App;
	readonly logger: LoggerPort | undefined;
	readonly backlinkIndex: BacklinkIndex | undefined;
	readonly documentCache: NormalizedDocumentCache | undefined;
	readonly isIgnoredFile: ((file: TFile) => boolean) | undefined;
	readonly propertyTypeStore: VaultPropertyTypeStore | undefined;
	readonly exportValueCache?: ExportValueCache | undefined;
	readonly treeOrderIndex?: VaultTreeOrderIndex | undefined;
	readonly subscriptions: Map<number, ActiveSubscription>;
	readonly groupObservedRevisions: Map<string, GroupObservedRevisions>;
	readonly getRenameRevision: () => number;
	readonly getVaultRevision: () => number;
	readonly getResetRevision: () => number;
	readonly isRerunPending: () => boolean;
	readonly isRefreshScheduled: () => boolean;
	readonly markRerunUnconditional: () => void;
	readonly hasActiveSubscriberInGroup: (groupKey: string) => boolean;
}

interface SubscriptionGroup {
	timeZone: string | undefined;
	propertyTypes: PropertyTypeRegistry | undefined;
	usesProseSearch: boolean;
	usesTreeOrder: boolean;
	subs: ActiveSubscription[];
}

export async function executeRosterNudgePass(
	host: NudgePassHost,
	referenceTimeMs: number,
	onlyIfChanged: boolean,
): Promise<void> {
	if (host.subscriptions.size === 0) return;
	const startResetRev = host.getResetRevision();

	const groups = new Map<string, SubscriptionGroup>();
	for (const sub of host.subscriptions.values()) {
		if (sub.signal?.aborted) {
			sub.signal.removeEventListener('abort', sub.onAbort);
			host.subscriptions.delete(sub.id);
			if (!host.hasActiveSubscriberInGroup(sub.groupKey)) {
				host.groupObservedRevisions.delete(sub.groupKey);
			}
			continue;
		}
		const effectiveSubHostPath = sub.pinnedFromPath ?? sub.sourcePath;
		const hasUpdateTarget =
			(sub.entries.length > 0 ||
				effectiveSubHostPath !== undefined ||
				sub.extraHash !== undefined) &&
			typeof sub.onUpdate === 'function';
		if (!hasUpdateTarget) continue;

		let group = groups.get(sub.groupKey);
		if (!group) {
			group = {
				timeZone: sub.timeZone,
				propertyTypes: sub.propertyTypes,
				usesProseSearch: sub.usesProseSearch,
				usesTreeOrder: sub.usesTreeOrder,
				subs: [],
			};
			groups.set(sub.groupKey, group);
		}
		group.subs.push(sub);
	}

	if (groups.size === 0) return;

	const backlinkStartedAt = Date.now();
	const prevProjectionRev = host.backlinkIndex?.projectionRevision ?? 0;
	const backlinksChanged =
		typeof host.backlinkIndex?.reconcile === 'function'
			? host.backlinkIndex.reconcile()
			: false;
	const nextProjectionRev = host.backlinkIndex?.projectionRevision ?? 0;
	const backlinkProjectionChanged = backlinksChanged || nextProjectionRev !== prevProjectionRev;
	const backlinks = host.backlinkIndex?.snapshot();
	const backlinkReconcileMs = Math.max(0, Date.now() - backlinkStartedAt);

	const isPassSuperseded = (): boolean =>
		host.isRerunPending() ||
		host.isRefreshScheduled() ||
		host.getResetRevision() !== startResetRev ||
		host.subscriptions.size === 0;

	for (const [groupKey, group] of groups.entries()) {
		const passRenameRev = host.getRenameRevision();
		const isGroupCancelled = (): boolean =>
			group.subs.every((s) => s.signal?.aborted === true || !host.subscriptions.has(s.id));
		const shouldSupersede = (): boolean => isPassSuperseded() || isGroupCancelled();

		if (isPassSuperseded()) {
			if (!onlyIfChanged) host.markRerunUnconditional();
			return;
		}
		if (isGroupCancelled()) continue;

		const uniqueSourcePaths = new Set<string>();
		for (const sub of group.subs) {
			const effectiveHostPath = sub.pinnedFromPath ?? sub.sourcePath;
			if (effectiveHostPath === undefined) continue;
			const usesThisInQueries = sub.entries.some(([, rawQuery]) =>
				/(?:^|[^\p{L}\p{N}_@.-])this(?![\p{L}\p{N}_-])/u.test(rawQuery),
			);
			if (sub.includeHostInHash || usesThisInQueries) {
				uniqueSourcePaths.add(effectiveHostPath);
			}
		}

		const linkMemo = createMemoizedLinkResolver(host.app);
		const resolveLinkPath = linkMemo.resolveLinkPath;

		let engineConfig: ResolvedEngineConfig | null = null;
		if (host.documentCache !== undefined || uniqueSourcePaths.size > 0) {
			engineConfig = await resolveGroupEngineConfig(
				host.app,
				group.timeZone,
				group.propertyTypes,
				host.logger,
				host.propertyTypeStore,
			);
			linkMemo.clear();
			if (isPassSuperseded()) {
				if (!onlyIfChanged) host.markRerunUnconditional();
				return;
			}
			if (isGroupCancelled()) continue;
		}

		const docReconcileStartedAt = Date.now();
		const docReconciled =
			host.documentCache !== undefined && engineConfig !== null
				? await host.documentCache.reconcileAsync(
						host.app.vault.getMarkdownFiles(),
						engineConfig,
						resolveLinkPath,
						{ shouldSupersede, onYield: linkMemo.clear },
					)
				: undefined;
		const docReconcileMs = Math.max(0, Date.now() - docReconcileStartedAt);
		const reconcileDurationMs = backlinkReconcileMs + docReconcileMs;

		if (isPassSuperseded()) {
			if (!onlyIfChanged) host.markRerunUnconditional();
			return;
		}
		if (docReconciled?.superseded || isGroupCancelled()) continue;

		const hostDocsByPath = new Map<string, NormalizedDocument | null>();
		if (uniqueSourcePaths.size > 0 && engineConfig !== null) {
			for (const sp of uniqueSourcePaths) {
				const doc = resolveHostDocument(
					host.app,
					sp,
					engineConfig,
					resolveLinkPath,
					host.logger,
					backlinks,
					host.isIgnoredFile,
					host.documentCache,
				);
				hostDocsByPath.set(sp, doc ?? null);
			}
		}

		if (group.usesProseSearch && host.documentCache?.bodyScanner !== undefined) {
			await host.documentCache.bodyScanner.ensureProseIndexReady();
			if (isPassSuperseded()) {
				if (!onlyIfChanged) host.markRerunUnconditional();
				return;
			}
			if (isGroupCancelled()) continue;
		}

		const prevObserved = host.groupObservedRevisions.get(groupKey);
		const evaluatedDocMutationRev = host.documentCache?.mutationRevision ?? 0;
		const evaluatedBacklinkProjectionRev = host.backlinkIndex?.projectionRevision ?? 0;
		const evaluatedProseRev = group.usesProseSearch
			? (host.documentCache?.bodyScanner?.proseRevision ?? 0)
			: 0;
		const evaluatedTaskDigest = host.documentCache?.taskBlockIndex.digest() ?? '';
		const docUnchangedForGroup =
			host.documentCache !== undefined &&
			docReconciled !== undefined &&
			!docReconciled.changed &&
			prevObserved !== undefined &&
			evaluatedDocMutationRev === prevObserved.docMutationRev &&
			evaluatedTaskDigest === prevObserved.taskBlockDigest;
		const backlinksUnchangedForGroup =
			!backlinkProjectionChanged &&
			prevObserved !== undefined &&
			evaluatedBacklinkProjectionRev === prevObserved.backlinkProjectionRev;
		const renamesUnchangedForGroup =
			prevObserved !== undefined && passRenameRev === prevObserved.renameRevision;
		const proseUnchangedForGroup =
			!group.usesProseSearch ||
			(prevObserved !== undefined && evaluatedProseRev === prevObserved.proseBodyRev);
		const evaluatedTreeOrderDigest = group.usesTreeOrder
			? (host.treeOrderIndex?.orderDigest ?? '')
			: '';
		const treeOrderUnchangedForGroup =
			!group.usesTreeOrder ||
			(prevObserved !== undefined &&
				evaluatedTreeOrderDigest === prevObserved.treeOrderDigest);

		const memoizedExtraHashes = new Map<number, string | undefined>();
		const getSubExtraHash = (s: ActiveSubscription): string | undefined => {
			if (memoizedExtraHashes.has(s.id)) return memoizedExtraHashes.get(s.id);
			const val = resolveExtraHashOption(s.extraHash);
			memoizedExtraHashes.set(s.id, val);
			return val;
		};

		const headingLevelsUnchangedForQuerySubs = group.subs.every(
			(s) =>
				s.signal?.aborted === true ||
				!host.subscriptions.has(s.id) ||
				s.entries.length === 0 ||
				resolveHeadingLevelOption(s.headingLevel) === s.lastHeadingLevel,
		);
		const extraHashesUnchangedForQuerySubs = group.subs.every(
			(s) =>
				s.signal?.aborted === true ||
				!host.subscriptions.has(s.id) ||
				s.entries.length === 0 ||
				getSubExtraHash(s) === s.lastExtraHash,
		);

		if (
			onlyIfChanged &&
			docUnchangedForGroup &&
			backlinksUnchangedForGroup &&
			renamesUnchangedForGroup &&
			proseUnchangedForGroup &&
			treeOrderUnchangedForGroup &&
			headingLevelsUnchangedForQuerySubs &&
			extraHashesUnchangedForQuerySubs
		) {
			await notifyShortCircuitedGroup(
				host,
				group.subs,
				hostDocsByPath,
				engineConfig,
				resolveLinkPath,
				backlinks,
				getSubExtraHash,
			);
			continue;
		}

		if (onlyIfChanged && !docReconciled?.changed && !backlinkProjectionChanged) {
			logExternalSharedCacheGroupUpdate(
				host.logger,
				group.subs.length,
				prevObserved,
				evaluatedDocMutationRev,
				evaluatedBacklinkProjectionRev,
			);
		}

		const { qIdx, dedupQueries, queryHostDocs, subDedupMaps } = buildDeduplicatedGroupQueries(
			group.subs,
			hostDocsByPath,
			host.logger,
		);

		const batchResult =
			qIdx > 0
				? await runVaultQuery(
						host.app,
						dedupQueries,
						{
							timeZone: group.timeZone,
							propertyTypes: group.propertyTypes,
							referenceTimeMs,
							queryHostDocs,
							reconcileDurationMs,
							...(engineConfig ? { resolvedConfig: engineConfig } : {}),
							...(backlinks !== undefined ? { backlinks } : {}),
							...(host.documentCache ? { cache: host.documentCache } : {}),
							...(docReconciled !== undefined
								? { reconciledStats: docReconciled.stats }
								: {}),
							...(host.backlinkIndex ? { backlinkIndex: host.backlinkIndex } : {}),
							...(host.isIgnoredFile ? { isIgnoredFile: host.isIgnoredFile } : {}),
							...(host.propertyTypeStore
								? { propertyTypeStore: host.propertyTypeStore }
								: {}),
							...(host.exportValueCache
								? { exportValueCache: host.exportValueCache }
								: {}),
							...(host.treeOrderIndex ? { treeOrderIndex: host.treeOrderIndex } : {}),
						},
						host.logger,
					)
				: {};

		await notifyEvaluatedGroup(
			host,
			group.subs,
			batchResult,
			subDedupMaps,
			hostDocsByPath,
			engineConfig,
			resolveLinkPath,
			backlinks,
			getSubExtraHash,
		);

		if (!isPassSuperseded() && !isGroupCancelled() && host.documentCache !== undefined) {
			host.groupObservedRevisions.set(groupKey, {
				docMutationRev: evaluatedDocMutationRev,
				backlinkProjectionRev: evaluatedBacklinkProjectionRev,
				renameRevision: passRenameRev,
				proseBodyRev: group.usesProseSearch
					? (host.documentCache.bodyScanner?.proseRevision ?? evaluatedProseRev)
					: 0,
				taskBlockDigest: evaluatedTaskDigest,
				treeOrderDigest: evaluatedTreeOrderDigest,
			});
		}
	}
}
