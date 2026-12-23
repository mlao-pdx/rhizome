import { type App, type TFile } from 'obsidian';
import type { LoggerPort } from '@ports/logger-port';
import {
	type ActiveSubscription,
	buildConfigGroupKey,
	entriesReferenceProseSearch,
	entriesReferenceTreeOrder,
	type GroupObservedRevisions,
	hashVaultQueryMatch,
	type HashVaultQueryMatchOptions,
	hashVaultQueryResult,
	type HashVaultQueryResultOptions,
	resolveExtraHashOption,
	resolveHeadingLevelOption,
} from './active-query-hashing';
import {
	collectSubscriptionsMountedInPath,
	hasTreeOrderOrExtraHashSubscriber,
	invokeSubscriptionResetCallbacks,
	propagateSubscriptionFileRename,
} from './active-query-lifecycle';
import { executeRosterNudgePass } from './active-query-nudge';
import type { BacklinkIndex } from './backlink-index';
import { trackDevPromise } from './dev-quiescence';
import type { ExportValueCache } from './export-value-cache';
import type { NormalizedDocumentCache } from './normalized-document-cache';
import type { VaultPropertyTypeStore } from './vault-property-type-store';
import type { VaultTreeOrderIndex } from './vault-tree-order-index';
import {
	sanitizeQueryEntries,
	type VaultQueryCallback,
	type VaultQueryOptions,
	type VaultQueryResult,
} from './vault-query-runner';

export type { HashVaultQueryMatchOptions, HashVaultQueryResultOptions };
export { hashVaultQueryMatch, hashVaultQueryResult };

/** Options for `ActiveQueryRoster.nudge`. */
export interface NudgeOptions {
	readonly onlyIfChanged?: boolean | undefined;
}

/** Tracks active reactive query subscribers and coalesces vault nudges into deduplicated runs. */
export class ActiveQueryRoster {
	private readonly subscriptions = new Map<number, ActiveSubscription>();
	private readonly groupObservedRevisions = new Map<string, GroupObservedRevisions>();
	private nextId = 1;
	private activeNudgePromise: Promise<void> | null = null;
	private rerunPending = false;
	private rerunOnlyIfChanged = true;
	private renameRevision = 0;
	private refreshScheduled = false;
	private vaultRevision = 0;
	private resetRevision = 0;

	constructor(
		private readonly app: App,
		private readonly logger?: LoggerPort,
		private readonly backlinkIndex?: BacklinkIndex,
		private readonly documentCache?: NormalizedDocumentCache,
		private readonly isIgnoredFile?: (file: TFile) => boolean,
		private readonly propertyTypeStore?: VaultPropertyTypeStore,
		private readonly exportValueCache?: ExportValueCache,
		private treeOrderIndex?: VaultTreeOrderIndex,
	) {}

	setTreeOrderIndex(treeOrderIndex: VaultTreeOrderIndex): void {
		this.treeOrderIndex = treeOrderIndex;
	}
	hasTreeOrderSubscribers(): boolean {
		return hasTreeOrderOrExtraHashSubscriber(this.subscriptions.values());
	}
	get size(): number {
		return this.subscriptions.size;
	}
	get stateRevision(): number {
		return this.vaultRevision;
	}
	get templateRevision(): number {
		return this.resetRevision;
	}

	/** Marks that a vault or metadata event occurred so remounted blocks do not reuse stale payloads. */
	markVaultDirty(): void {
		this.vaultRevision++;
	}

	/** Marks that a debounced refresh timer has been scheduled so an in-flight nudge supersedes early. */
	notifyRefreshScheduled(): void {
		this.vaultRevision++;
		this.refreshScheduled = true;
	}
	/** Clears the external refresh-timer flag once the scheduled timer fires or is cancelled. */
	clearRefreshScheduled(): void {
		this.refreshScheduled = false;
	}

	/**
	 * Registers a reactive query subscriber with its initial result snapshot and
	 * optional `AbortSignal` / `onReset` callback for automatic cleanup or forced re-parse.
	 */
	register(
		queries: Readonly<Record<string, string>>,
		options: VaultQueryOptions | undefined,
		initialResult: VaultQueryResult,
		onUpdate?: VaultQueryCallback,
	): () => void {
		const entries = sanitizeQueryEntries(queries);
		const signal = options?.signal;
		const onReset = options?.onReset;
		const sourcePath =
			typeof options?.sourcePath === 'string' && options.sourcePath.length > 0
				? options.sourcePath
				: undefined;
		const mountSourcePath =
			typeof options?.mountSourcePath === 'string' && options.mountSourcePath.length > 0
				? options.mountSourcePath
				: sourcePath;
		const pinnedFromPath =
			typeof options?.pinnedFromPath === 'string' && options.pinnedFromPath.length > 0
				? options.pinnedFromPath
				: null;
		const effectiveHostPath = pinnedFromPath ?? sourcePath;
		const hasExtraHash = options?.extraHash !== undefined;
		const hasUpdateTarget =
			(entries.length > 0 || effectiveHostPath !== undefined || hasExtraHash) &&
			typeof onUpdate === 'function';
		if ((!hasUpdateTarget && typeof onReset !== 'function') || signal?.aborted === true) {
			return () => {};
		}

		const usesProseSearch = entriesReferenceProseSearch(entries);
		const usesTreeOrder =
			options?.includeTreeOrderInHash === true || entriesReferenceTreeOrder(entries);
		const activeTreeIndex = options?.treeOrderIndex ?? this.treeOrderIndex;
		const groupKey = buildConfigGroupKey(
			options?.timeZone,
			options?.propertyTypes,
			usesProseSearch,
			usesTreeOrder,
		);
		if (!this.hasActiveSubscriberInGroup(groupKey)) {
			if (initialResult !== undefined && this.documentCache !== undefined) {
				this.groupObservedRevisions.set(groupKey, {
					docMutationRev: this.documentCache.mutationRevision,
					backlinkProjectionRev: this.backlinkIndex?.projectionRevision ?? 0,
					renameRevision: this.renameRevision,
					proseBodyRev: usesProseSearch
						? (this.documentCache.bodyScanner?.proseRevision ?? 0)
						: 0,
					taskBlockDigest: this.documentCache.taskBlockIndex.digest(),
					treeOrderDigest: usesTreeOrder ? (activeTreeIndex?.orderDigest ?? '') : '',
				});
			} else {
				this.groupObservedRevisions.delete(groupKey);
			}
		}

		const id = this.nextId++;
		const removeSubscription = () => {
			if (this.subscriptions.delete(id) && !this.hasActiveSubscriberInGroup(groupKey)) {
				this.groupObservedRevisions.delete(groupKey);
			}
		};
		const onAbort = () => removeSubscription();
		const includeHostInHash = options?.includeHostInHash ?? true;
		const includeLocationsInHash = options?.includeLocationsInHash === true;
		const includeTopologyInHash = options?.includeTopologyInHash === true;
		const headingLevel = options?.headingLevel;
		const resolvedHeadingLevel = resolveHeadingLevelOption(headingLevel);
		const extraHash = options?.extraHash;
		const resolvedExtraHash = resolveExtraHashOption(extraHash);
		const sub: ActiveSubscription = {
			id,
			groupKey,
			usesProseSearch,
			usesTreeOrder,
			entries,
			timeZone: options?.timeZone,
			propertyTypes: options?.propertyTypes,
			signal,
			onAbort,
			onUpdate,
			onReset,
			onSourcePathRename: options?.onSourcePathRename,
			onUnchangedPayload: options?.onUnchangedPayload,
			includeHostInHash,
			includeLocationsInHash,
			includeTopologyInHash,
			headingLevel,
			lastHeadingLevel: resolvedHeadingLevel,
			extraHash,
			watchesExcludedFiles: options?.watchesExcludedFiles ?? extraHash !== undefined,
			lastExtraHash: resolvedExtraHash,
			sourcePath,
			mountSourcePath,
			pinnedFromPath,
			lastPayloadHash: hashVaultQueryResult(initialResult, {
				includeHost: includeHostInHash,
				includeLocations: includeLocationsInHash,
				includeTopology: includeTopologyInHash,
				includeTreeOrder: usesTreeOrder,
				headingLevel: resolvedHeadingLevel,
			}),
		};
		this.subscriptions.set(id, sub);
		signal?.addEventListener('abort', onAbort, { once: true });

		return () => {
			signal?.removeEventListener('abort', onAbort);
			removeSubscription();
		};
	}

	private hasActiveSubscriberInGroup(groupKey: string): boolean {
		for (const sub of this.subscriptions.values()) {
			if (!sub.signal?.aborted && sub.groupKey === groupKey) return true;
		}
		return false;
	}

	hasExtraHashSubscriber(): boolean {
		for (const sub of this.subscriptions.values()) {
			if (!sub.signal?.aborted && sub.watchesExcludedFiles) return true;
		}
		return false;
	}

	/** Refreshes `lastExtraHash` for any active subscriber bound to `signal`. */
	syncSubscriberExtraHash(signal: AbortSignal): void {
		for (const sub of this.subscriptions.values()) {
			if (!sub.signal?.aborted && sub.signal === signal) {
				sub.lastExtraHash = resolveExtraHashOption(sub.extraHash);
			}
		}
	}

	/** Deregisters all active subscriptions and invokes each non-aborted subscriber's `onReset()`. */
	resetAll(): void {
		this.resetRevision++;
		this.vaultRevision++;
		this.groupObservedRevisions.clear();
		if (this.subscriptions.size === 0) return;
		const snapshot = [...this.subscriptions.values()];
		this.subscriptions.clear();
		this.rerunPending = false;
		invokeSubscriptionResetCallbacks(snapshot, this.logger);
	}

	/** Deregisters and resets only subscriptions mounted inside `notePath` without stealing tab focus. */
	resetForMountedPath(notePath: string): void {
		if (typeof notePath !== 'string' || notePath.trim().length === 0) return;
		this.vaultRevision++;
		const matched = collectSubscriptionsMountedInPath(this.subscriptions.values(), notePath);
		for (const sub of matched) {
			this.subscriptions.delete(sub.id);
			if (!this.hasActiveSubscriberInGroup(sub.groupKey))
				this.groupObservedRevisions.delete(sub.groupKey);
		}
		invokeSubscriptionResetCallbacks(matched, this.logger);
	}

	/**
	 * Re-evaluates all active subscriptions in a single-pass deduplicated vault scan
	 * per configuration group and notifies subscribers whose payload hash changed.
	 */
	nudge(referenceTimeMs: number = Date.now(), options?: NudgeOptions): Promise<void> {
		this.vaultRevision++;
		this.refreshScheduled = false;
		if (this.subscriptions.size === 0) return Promise.resolve();
		if (options?.onlyIfChanged !== true) this.rerunOnlyIfChanged = false;
		if (this.activeNudgePromise !== null) {
			this.rerunPending = true;
			return this.activeNudgePromise;
		}

		const runLoop = async (initialRefTimeMs: number): Promise<void> => {
			let currentRefTimeMs = initialRefTimeMs;
			do {
				this.rerunPending = false;
				const onlyIfChanged = this.rerunOnlyIfChanged;
				this.rerunOnlyIfChanged = true;
				await executeRosterNudgePass(
					{
						app: this.app,
						logger: this.logger,
						backlinkIndex: this.backlinkIndex,
						documentCache: this.documentCache,
						isIgnoredFile: this.isIgnoredFile,
						propertyTypeStore: this.propertyTypeStore,
						exportValueCache: this.exportValueCache,
						treeOrderIndex: this.treeOrderIndex,
						subscriptions: this.subscriptions,
						groupObservedRevisions: this.groupObservedRevisions,
						getRenameRevision: () => this.renameRevision,
						getVaultRevision: () => this.vaultRevision,
						getResetRevision: () => this.resetRevision,
						isRerunPending: () => this.rerunPending,
						isRefreshScheduled: () => this.refreshScheduled,
						markRerunUnconditional: () => {
							this.rerunOnlyIfChanged = false;
						},
						hasActiveSubscriberInGroup: (k) => this.hasActiveSubscriberInGroup(k),
					},
					currentRefTimeMs,
					onlyIfChanged,
				);
				currentRefTimeMs = Date.now();
			} while (this.rerunPending && this.subscriptions.size > 0);
		};

		const promise = runLoop(referenceTimeMs).finally(() => {
			this.activeNudgePromise = null;
		});
		const tracked = __DEV__
			? trackDevPromise(this.app, promise, 'activeQueryRoster.nudge')
			: promise;
		this.activeNudgePromise = tracked;
		return tracked;
	}

	/** Removes all active subscriptions immediately. */
	clear(): void {
		this.resetRevision++;
		this.vaultRevision++;
		for (const sub of this.subscriptions.values())
			sub.signal?.removeEventListener('abort', sub.onAbort);
		this.subscriptions.clear();
		this.groupObservedRevisions.clear();
		this.rerunPending = false;
		this.rerunOnlyIfChanged = true;
		this.refreshScheduled = false;
	}

	/** Updates `sourcePath` on any active subscription whose hosting note was renamed. */
	handleFileRename(oldPath: string, newPath: string, markPending: boolean = true): void {
		if (typeof oldPath !== 'string' || typeof newPath !== 'string' || !oldPath || !newPath)
			return;
		if (markPending) {
			this.renameRevision++;
			this.vaultRevision++;
		}
		this.renameRevision += propagateSubscriptionFileRename(
			this.subscriptions.values(),
			oldPath,
			newPath,
		);
	}
}
