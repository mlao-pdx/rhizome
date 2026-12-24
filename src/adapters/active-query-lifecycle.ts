import { normalizePath } from 'obsidian';
import type { LoggerPort } from '@ports/logger-port';
import {
	type ActiveSubscription,
	buildConfigGroupKey,
	entriesReferenceMentions,
	entriesReferenceProseHierarchy,
	entriesReferenceProseSearch,
	entriesReferenceTreeOrder,
	type GroupObservedRevisions,
	hashVaultQueryResult,
	resolveExtraHashOption,
	resolveHeadingLevelOption,
} from './active-query-hashing';
import { markSensitive } from './logger-format';
import type { VaultQueryCallback, VaultQueryOptions, VaultQueryResult } from './vault-query-runner';

export function buildActiveSubscriptionRecord(
	id: number,
	entries: ReadonlyArray<readonly [string, string]>,
	options: VaultQueryOptions | undefined,
	initialResult: VaultQueryResult,
	onUpdate: VaultQueryCallback | undefined,
	onAbort: () => void,
	sourcePath: string | undefined,
	mountSourcePath: string | undefined,
	pinnedFromPath: string | null,
): ActiveSubscription {
	const usesMentions =
		options?.includeMentionsInHash === true || entriesReferenceMentions(entries);
	const usesProse =
		options?.includeProseInHash === true || entriesReferenceProseHierarchy(entries);
	const usesProseSearch = usesProse || usesMentions || entriesReferenceProseSearch(entries);
	const usesTreeOrder =
		options?.includeTreeOrderInHash === true || entriesReferenceTreeOrder(entries);
	const groupKey = buildConfigGroupKey(
		options?.timeZone,
		options?.propertyTypes,
		usesProseSearch,
		usesTreeOrder,
		usesMentions,
	);
	const includeHostInHash = options?.includeHostInHash ?? true;
	const includeLocationsInHash = options?.includeLocationsInHash === true;
	const includeTopologyInHash = options?.includeTopologyInHash === true;
	const headingLevel = options?.headingLevel;
	const resolvedHeadingLevel = resolveHeadingLevelOption(headingLevel);
	const extraHash = options?.extraHash;
	return {
		id,
		groupKey,
		usesProseSearch,
		usesTreeOrder,
		usesProse,
		usesMentions,
		entries,
		timeZone: options?.timeZone,
		propertyTypes: options?.propertyTypes,
		signal: options?.signal,
		onAbort,
		onUpdate,
		onReset: options?.onReset,
		onSourcePathRename: options?.onSourcePathRename,
		onUnchangedPayload: options?.onUnchangedPayload,
		includeHostInHash,
		includeLocationsInHash,
		includeTopologyInHash,
		headingLevel,
		lastHeadingLevel: resolvedHeadingLevel,
		extraHash,
		watchesExcludedFiles: options?.watchesExcludedFiles ?? extraHash !== undefined,
		lastExtraHash: resolveExtraHashOption(extraHash),
		sourcePath,
		mountSourcePath,
		pinnedFromPath,
		lastPayloadHash: hashVaultQueryResult(initialResult, {
			includeHost: includeHostInHash,
			includeLocations: includeLocationsInHash,
			includeTopology: includeTopologyInHash,
			includeTreeOrder: usesTreeOrder,
			includeProse: usesProse,
			includeMentions: usesMentions,
			headingLevel: resolvedHeadingLevel,
		}),
	};
}

export function isGroupUnchangedSinceLastObservation(
	prevObserved: GroupObservedRevisions | undefined,
	docChanged: boolean,
	hasDocCache: boolean,
	evaluatedDocMutationRev: number,
	evaluatedTaskDigest: string,
	backlinkProjectionChanged: boolean,
	evaluatedBacklinkProjectionRev: number,
	passRenameRev: number,
	usesProseSearch: boolean,
	evaluatedProseRev: number,
	usesTreeOrder: boolean,
	evaluatedTreeOrderDigest: string,
): boolean {
	if (!hasDocCache || prevObserved === undefined || docChanged || backlinkProjectionChanged) {
		return false;
	}
	if (
		evaluatedDocMutationRev !== prevObserved.docMutationRev ||
		evaluatedTaskDigest !== prevObserved.taskBlockDigest ||
		evaluatedBacklinkProjectionRev !== prevObserved.backlinkProjectionRev ||
		passRenameRev !== prevObserved.renameRevision
	) {
		return false;
	}
	if (usesProseSearch && evaluatedProseRev !== prevObserved.proseBodyRev) return false;
	if (usesTreeOrder && evaluatedTreeOrderDigest !== prevObserved.treeOrderDigest) return false;
	return true;
}

export function hasTreeOrderOrExtraHashSubscriber(
	subscriptions: Iterable<ActiveSubscription>,
): boolean {
	for (const sub of subscriptions) {
		if (!sub.signal?.aborted && (sub.usesTreeOrder || sub.extraHash !== undefined)) {
			return true;
		}
	}
	return false;
}

export function collectSubscriptionsMountedInPath(
	subscriptions: Iterable<ActiveSubscription>,
	notePath: string,
): ActiveSubscription[] {
	const normTarget = normalizePath(notePath.trim());
	const matched: ActiveSubscription[] = [];
	for (const sub of subscriptions) {
		const sp = sub.mountSourcePath ?? sub.sourcePath;
		if (sp !== undefined && (sp === notePath || normalizePath(sp) === normTarget)) {
			matched.push(sub);
		}
	}
	return matched;
}

export function invokeSubscriptionResetCallbacks(
	snapshot: readonly ActiveSubscription[],
	logger: LoggerPort | undefined,
): void {
	for (const sub of snapshot) {
		sub.signal?.removeEventListener('abort', sub.onAbort);
		if (sub.signal?.aborted || typeof sub.onReset !== 'function') continue;
		try {
			sub.onReset();
		} catch (error) {
			logger?.log(
				'error',
				`Reactive query reset callback failed: ${markSensitive(String(error))}`,
				{ source: 'query.reactive', error: markSensitive(String(error)) },
			);
		}
	}
}

export function propagateSubscriptionFileRename(
	subscriptions: Iterable<ActiveSubscription>,
	oldPath: string,
	newPath: string,
): number {
	const normOld = normalizePath(oldPath);
	const normNew = normalizePath(newPath);
	let renameBumps = 0;

	for (const sub of subscriptions) {
		if (sub.signal?.aborted) continue;
		if (
			sub.pinnedFromPath !== null &&
			normOld !== normNew &&
			(normalizePath(sub.pinnedFromPath) === normOld ||
				normalizePath(sub.pinnedFromPath) === normNew)
		) {
			sub.lastPayloadHash = null;
			renameBumps++;
		}
		const sourceMatched =
			sub.sourcePath !== undefined &&
			(sub.sourcePath === oldPath || normalizePath(sub.sourcePath) === normOld);
		const mountMatched =
			sub.mountSourcePath !== undefined &&
			(sub.mountSourcePath === oldPath || normalizePath(sub.mountSourcePath) === normOld);
		if (sourceMatched) {
			sub.sourcePath = newPath;
			if (normOld !== normNew && sub.pinnedFromPath === null) sub.lastPayloadHash = null;
		}
		if (mountMatched) sub.mountSourcePath = newPath;
		if (sourceMatched || mountMatched) {
			renameBumps++;
			try {
				sub.onSourcePathRename?.(newPath);
			} catch {
				// Ignore callback error during rename propagation
			}
		}
	}
	return renameBumps;
}
