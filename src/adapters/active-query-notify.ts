import type { App, TFile } from 'obsidian';
import type { NormalizedDocument, ResolvedEngineConfig } from '@core/search';
import { HOST_QUERY_KEY } from '@core/templates';
import type { LoggerPort } from '@ports/logger-port';
import {
	type ActiveSubscription,
	type GroupObservedRevisions,
	hashVaultQueryResult,
	resolveHeadingLevelOption,
} from './active-query-hashing';
import type { BacklinkIndex } from './backlink-index';
import { markSensitive } from './logger-format';
import type { NormalizedDocumentCache } from './normalized-document-cache';
import {
	resolveHostDocument,
	toVaultQueryMatch,
	type VaultQueryResult,
} from './vault-query-runner';
import type { VaultTreeOrderIndex } from './vault-tree-order-index';

export interface SubscriberNotificationEnv {
	readonly app: App;
	readonly logger: LoggerPort | undefined;
	readonly documentCache: NormalizedDocumentCache | undefined;
	readonly treeOrderIndex?: VaultTreeOrderIndex | undefined;
	readonly isIgnoredFile: ((file: TFile) => boolean) | undefined;
	readonly subscriptions: Map<number, ActiveSubscription>;
	readonly groupObservedRevisions: Map<string, GroupObservedRevisions>;
	readonly getVaultRevision: () => number;
	readonly hasActiveSubscriberInGroup: (groupKey: string) => boolean;
}

function projectHost(
	doc: NormalizedDocument | null,
	treeOrderIndex: VaultTreeOrderIndex | undefined,
): VaultQueryResult[string] {
	if (!doc) return [];
	return [toVaultQueryMatch(doc, undefined, treeOrderIndex?.getRank(doc.file.path) ?? null)];
}

export async function notifyShortCircuitedGroup(
	env: SubscriberNotificationEnv,
	subs: readonly ActiveSubscription[],
	hostDocsByPath: Map<string, NormalizedDocument | null>,
	engineConfig: ResolvedEngineConfig | null,
	resolveLinkPath: (rawTarget: string, sourcePath: string) => string | null,
	backlinks: ReturnType<BacklinkIndex['snapshot']> | undefined,
	getSubExtraHash: (s: ActiveSubscription) => string | undefined,
): Promise<void> {
	for (const sub of subs) {
		if (sub.signal?.aborted || !env.subscriptions.has(sub.id)) {
			env.subscriptions.delete(sub.id);
			if (!env.hasActiveSubscriberInGroup(sub.groupKey)) {
				env.groupObservedRevisions.delete(sub.groupKey);
			}
			continue;
		}
		if (typeof sub.onUpdate !== 'function') continue;
		if (sub.entries.length > 0) {
			if (sub.lastPayloadHash !== null) {
				try {
					sub.onUnchangedPayload?.(env.getVaultRevision(), sub.lastPayloadHash);
				} catch {
					// Ignore callback error
				}
			}
			continue;
		}
		const effectiveHostPath = sub.pinnedFromPath ?? sub.sourcePath;
		const subscriberResult: VaultQueryResult = {};
		if (effectiveHostPath !== undefined && sub.includeHostInHash) {
			const hostDoc = hostDocsByPath.get(effectiveHostPath) ?? null;
			subscriberResult[HOST_QUERY_KEY] = projectHost(hostDoc, env.treeOrderIndex);
		}
		const resolvedSubHeadingLevel = resolveHeadingLevelOption(sub.headingLevel);
		const resolvedSubExtraHash = getSubExtraHash(sub);
		const nextHash = hashVaultQueryResult(subscriberResult, {
			includeHost: sub.includeHostInHash,
			includeLocations: sub.includeLocationsInHash,
			includeTopology: sub.includeTopologyInHash,
			includeTreeOrder: sub.usesTreeOrder,
			headingLevel: resolvedSubHeadingLevel,
		});
		sub.lastHeadingLevel = resolvedSubHeadingLevel;
		const extraChanged = resolvedSubExtraHash !== sub.lastExtraHash;
		sub.lastExtraHash = resolvedSubExtraHash;
		if (nextHash !== sub.lastPayloadHash || extraChanged) {
			sub.lastPayloadHash = nextHash;
			if (effectiveHostPath !== undefined && !sub.includeHostInHash) {
				const hostDoc =
					engineConfig !== null
						? (resolveHostDocument(
								env.app,
								effectiveHostPath,
								engineConfig,
								resolveLinkPath,
								env.logger,
								backlinks,
								env.isIgnoredFile,
								env.documentCache,
							) ?? null)
						: null;
				subscriberResult[HOST_QUERY_KEY] = projectHost(hostDoc, env.treeOrderIndex);
			}
			try {
				await sub.onUpdate(subscriberResult);
			} catch (error) {
				env.logger?.log(
					'error',
					`Reactive query callback failed: ${markSensitive(String(error))}`,
					{ source: 'query.reactive', error: markSensitive(String(error)) },
				);
			}
		} else {
			try {
				sub.onUnchangedPayload?.(env.getVaultRevision(), sub.lastPayloadHash);
			} catch {
				// Ignore callback error
			}
		}
	}
}

export async function notifyEvaluatedGroup(
	env: SubscriberNotificationEnv,
	subs: readonly ActiveSubscription[],
	batchResult: VaultQueryResult,
	subDedupMaps: ReadonlyMap<number, ReadonlyMap<string, string>>,
	hostDocsByPath: Map<string, NormalizedDocument | null>,
	engineConfig: ResolvedEngineConfig | null,
	resolveLinkPath: (rawTarget: string, sourcePath: string) => string | null,
	backlinks: ReturnType<BacklinkIndex['snapshot']> | undefined,
	getSubExtraHash: (s: ActiveSubscription) => string | undefined,
): Promise<void> {
	for (const sub of subs) {
		if (sub.signal?.aborted || !env.subscriptions.has(sub.id)) {
			env.subscriptions.delete(sub.id);
			if (!env.hasActiveSubscriberInGroup(sub.groupKey)) {
				env.groupObservedRevisions.delete(sub.groupKey);
			}
			continue;
		}
		if (typeof sub.onUpdate !== 'function') continue;

		const effectiveHostPath = sub.pinnedFromPath ?? sub.sourcePath;
		const subscriberResult: VaultQueryResult = {};
		if (effectiveHostPath !== undefined && sub.includeHostInHash) {
			const hostDoc = hostDocsByPath.get(effectiveHostPath) ?? null;
			subscriberResult[HOST_QUERY_KEY] = projectHost(hostDoc, env.treeOrderIndex);
		}
		const subResolvedMap = subDedupMaps.get(sub.id);
		for (const [name] of sub.entries) {
			const dedupKey = subResolvedMap?.get(name);
			if (
				dedupKey !== undefined &&
				Object.prototype.hasOwnProperty.call(batchResult, dedupKey)
			) {
				subscriberResult[name] = [...(batchResult[dedupKey] ?? [])];
			}
		}

		const resolvedSubHeadingLevel = resolveHeadingLevelOption(sub.headingLevel);
		const resolvedSubExtraHash = getSubExtraHash(sub);
		const nextHash = hashVaultQueryResult(subscriberResult, {
			includeHost: sub.includeHostInHash,
			includeLocations: sub.includeLocationsInHash,
			includeTopology: sub.includeTopologyInHash,
			includeTreeOrder: sub.usesTreeOrder,
			headingLevel: resolvedSubHeadingLevel,
		});
		sub.lastHeadingLevel = resolvedSubHeadingLevel;
		const extraChanged = resolvedSubExtraHash !== sub.lastExtraHash;
		sub.lastExtraHash = resolvedSubExtraHash;
		if (nextHash !== sub.lastPayloadHash || extraChanged) {
			sub.lastPayloadHash = nextHash;
			if (effectiveHostPath !== undefined && !sub.includeHostInHash) {
				let hostDoc = hostDocsByPath.get(effectiveHostPath);
				if (hostDoc === undefined && engineConfig !== null) {
					hostDoc =
						resolveHostDocument(
							env.app,
							effectiveHostPath,
							engineConfig,
							resolveLinkPath,
							env.logger,
							backlinks,
							env.isIgnoredFile,
							env.documentCache,
						) ?? null;
					hostDocsByPath.set(effectiveHostPath, hostDoc);
				}
				subscriberResult[HOST_QUERY_KEY] = projectHost(hostDoc ?? null, env.treeOrderIndex);
			}
			try {
				await sub.onUpdate(subscriberResult);
			} catch (error) {
				env.logger?.log(
					'error',
					`Reactive query callback failed: ${markSensitive(String(error))}`,
					{ source: 'query.reactive', error: markSensitive(String(error)) },
				);
			}
		} else {
			try {
				sub.onUnchangedPayload?.(env.getVaultRevision(), sub.lastPayloadHash);
			} catch {
				// Ignore callback error
			}
		}
	}
}

export function logExternalSharedCacheGroupUpdate(
	logger: LoggerPort | undefined,
	subCount: number,
	prevObserved: GroupObservedRevisions | undefined,
	evaluatedDocMutationRev: number,
	evaluatedBacklinkProjectionRev: number,
): void {
	if (
		!logger ||
		prevObserved === undefined ||
		(evaluatedDocMutationRev === prevObserved.docMutationRev &&
			evaluatedBacklinkProjectionRev === prevObserved.backlinkProjectionRev)
	) {
		return;
	}
	logger.log('debug', 'Re-evaluating reactive queries after external shared-cache update', {
		source: 'query.reactive',
		count: subCount,
		prevDocMutationRev: prevObserved.docMutationRev,
		currentDocMutationRev: evaluatedDocMutationRev,
		prevBacklinkRev: prevObserved.backlinkProjectionRev,
		currentBacklinkRev: evaluatedBacklinkProjectionRev,
	});
}
