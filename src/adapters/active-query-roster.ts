import { type App, normalizePath, type TFile } from 'obsidian';
import { type Digest64, XxHash64Accumulator } from '@core/hash/xxhash64';
import {
	analyzeQueryDependencyDag,
	computeCoreDigestFromResolvedProperties,
	decodeQueryReference,
	getMatchDocument,
	type NormalizedDocument,
	parseAndLowerQuery,
	type PropertyTypeRegistry,
	QueryReference,
	type ResolvedEngineConfig,
	type SearchAST,
	SearchLexer,
	ThisReference,
} from '@core/search';
import { HOST_QUERY_KEY } from '@core/templates';
import type { LoggerPort } from '@ports/logger-port';
import type { BacklinkIndex } from './backlink-index';
import { trackDevPromise } from './dev-quiescence';
import { createMemoizedLinkResolver } from './link-resolver-memo';
import { markSensitive } from './logger-format';
import type { NormalizedDocumentCache } from './normalized-document-cache';
import { logQueryCompilation } from './vault-query-logging';
import type { VaultPropertyTypeStore } from './vault-property-type-store';
import {
	resolveDefaultTimeZone,
	resolveGroupEngineConfig,
	resolveHostDocument,
	runVaultQuery,
	sanitizeQueryEntries,
	toVaultQueryMatch,
	type VaultQueryCallback,
	type VaultQueryMatch,
	type VaultQueryOptions,
	type VaultQueryResult,
} from './vault-query-runner';

function computeMatchDigestFromCore(
	coreDigest: Digest64,
	match: VaultQueryMatch,
	includeLocations: boolean,
	includeTopology: boolean,
	doc: NormalizedDocument | undefined,
): Digest64 {
	const acc = new XxHash64Accumulator();
	acc.updateTag(0x30, (includeLocations ? 1 : 0) | (includeTopology ? 2 : 0));
	acc.updateU32(coreDigest.hi);
	acc.updateU32(coreDigest.lo);

	const backlinks = match.backlinks;
	acc.updateTag(0x29, backlinks.length);
	for (let i = 0; i < backlinks.length; i++) {
		const backlink = backlinks[i]!;
		acc.updateString(backlink.path);
		acc.updateNumber(backlink.count);
	}

	if (includeLocations) {
		if (doc !== undefined) {
			acc.updateU32(doc.locationsDigest.hi);
			acc.updateU32(doc.locationsDigest.lo);
		} else {
			acc.updateValue(match.locations);
		}
	}
	if (includeTopology && doc !== undefined) {
		acc.updateU32(doc.topologyDigest.hi);
		acc.updateU32(doc.topologyDigest.lo);
	}
	return acc.digest();
}

type MatchDigestSlotArray = [
	Digest64 | undefined,
	Digest64 | undefined,
	Digest64 | undefined,
	Digest64 | undefined,
];

const matchDigestCache = new WeakMap<VaultQueryMatch, MatchDigestSlotArray>();

function getMatchDigest(
	match: VaultQueryMatch,
	includeLocations: boolean = false,
	includeTopology: boolean = false,
): Digest64 {
	const slotIdx = ((includeLocations ? 1 : 0) | (includeTopology ? 2 : 0)) as 0 | 1 | 2 | 3;
	let slots = matchDigestCache.get(match);
	if (slots !== undefined) {
		const hit = slots[slotIdx];
		if (hit !== undefined) {
			return hit;
		}
	} else {
		slots = [undefined, undefined, undefined, undefined];
		matchDigestCache.set(match, slots);
	}

	const doc = getMatchDocument(match);
	const coreDigest =
		doc !== undefined
			? doc.coreDigest
			: computeCoreDigestFromResolvedProperties({
					file: match.file,
					aliases: match.aliases,
					tags: match.tags,
					cssclasses: match.cssclasses,
					headings: match.headings,
					links: match.links,
					embeds: match.embeds,
					blocks: match.blocks,
					tasks: match.tasks,
					properties: match.properties,
				});
	const digest = computeMatchDigestFromCore(
		coreDigest,
		match,
		includeLocations,
		includeTopology,
		doc,
	);
	slots[slotIdx] = digest;
	return digest;
}

export interface HashVaultQueryMatchOptions {
	readonly includeLocations?: boolean | undefined;
	readonly includeTopology?: boolean | undefined;
}

/**
 * Computes a deterministic 64-bit xxHash hex digest for a single `VaultQueryMatch`,
 * folding precomputed `doc.coreDigest` + `backlinks`, and conditionally `doc.locationsDigest`
 * and `doc.topologyDigest`.
 */
export function hashVaultQueryMatch(
	match: VaultQueryMatch,
	options?: HashVaultQueryMatchOptions,
): string {
	return getMatchDigest(
		match,
		options?.includeLocations === true,
		options?.includeTopology === true,
	).hex;
}

/** Options for `hashVaultQueryResult`. */
export interface HashVaultQueryResultOptions {
	/** Whether to include `◊host` (`HOST_QUERY_KEY`) in the computed digest (default `true`). */
	readonly includeHost?: boolean | undefined;
	/** Whether to fold `locationsDigest` into each matched note's digest (default `false`). */
	readonly includeLocations?: boolean | undefined;
	/** Whether to fold `topologyDigest` into each matched note's digest (default `false`). */
	readonly includeTopology?: boolean | undefined;
	/** Optional heading level (`0..6`) folded into the digest. */
	readonly headingLevel?: number | undefined;
}

/**
 * Computes a deterministic 64-bit xxHash hex digest for a `VaultQueryResult` payload
 * across all present query keys and their ordered `VaultQueryMatch` arrays.
 */
export function hashVaultQueryResult(
	result: VaultQueryResult,
	options?: HashVaultQueryResultOptions,
): string {
	const includeHost = options?.includeHost ?? true;
	const includeLocations = options?.includeLocations === true;
	const includeTopology = options?.includeTopology === true;
	const acc = new XxHash64Accumulator();
	const keys = Object.keys(result)
		.filter((k) => includeHost || k !== HOST_QUERY_KEY)
		.sort();
	acc.updateTag(0x40, keys.length);
	for (let i = 0; i < keys.length; i++) {
		const key = keys[i]!;
		acc.updateString(key);
		const matches = result[key];
		if (!Array.isArray(matches)) {
			acc.updateU32(0x41000000);
			continue;
		}
		acc.updateTag(0x42, matches.length);
		for (let j = 0; j < matches.length; j++) {
			const d = getMatchDigest(matches[j]!, includeLocations, includeTopology);
			acc.updateU32(d.hi);
			acc.updateU32(d.lo);
		}
	}
	if (typeof options?.headingLevel === 'number' && Number.isFinite(options.headingLevel)) {
		acc.updateTag(0x43, Math.max(0, Math.trunc(options.headingLevel)));
	}
	return acc.digest().hex;
}

function resolveHeadingLevelOption(
	headingLevel: number | (() => number) | undefined,
): number | undefined {
	if (typeof headingLevel === 'function') {
		try {
			const val = headingLevel();
			return typeof val === 'number' && Number.isFinite(val) ? val : 0;
		} catch {
			return 0;
		}
	}
	return typeof headingLevel === 'number' && Number.isFinite(headingLevel)
		? headingLevel
		: undefined;
}

function resolveExtraHashOption(
	extraHash: string | (() => string | undefined) | undefined,
): string | undefined {
	if (typeof extraHash === 'function') {
		try {
			const val = extraHash();
			return typeof val === 'string' && val.length > 0 ? val : undefined;
		} catch {
			return undefined;
		}
	}
	return typeof extraHash === 'string' && extraHash.length > 0 ? extraHash : undefined;
}

interface ActiveSubscription {
	readonly id: number;
	readonly groupKey: string;
	readonly usesProseSearch: boolean;
	readonly entries: ReadonlyArray<readonly [string, string]>;
	readonly timeZone: string | undefined;
	readonly propertyTypes: PropertyTypeRegistry | undefined;
	readonly signal: AbortSignal | undefined;
	readonly onAbort: () => void;
	readonly onUpdate: VaultQueryCallback | undefined;
	readonly onReset: (() => void) | undefined;
	readonly onSourcePathRename: ((newPath: string) => void) | undefined;
	readonly onUnchangedPayload: ((stateRevision: number, payloadHash: string) => void) | undefined;
	readonly includeHostInHash: boolean;
	readonly includeLocationsInHash: boolean;
	readonly includeTopologyInHash: boolean;
	readonly headingLevel: number | (() => number) | undefined;
	lastHeadingLevel: number | undefined;
	readonly extraHash: string | (() => string | undefined) | undefined;
	lastExtraHash: string | undefined;
	sourcePath: string | undefined;
	mountSourcePath: string | undefined;
	readonly pinnedFromPath: string | null;
	lastPayloadHash: string | null;
}

interface GroupObservedRevisions {
	readonly docMutationRev: number;
	readonly backlinkProjectionRev: number;
	readonly renameRevision: number;
	readonly proseBodyRev: number;
}

const PROSE_SEARCH_MENTION_RE = /\bsearch\s*\(/;

function entriesReferenceProseSearch(entries: ReadonlyArray<readonly [string, string]>): boolean {
	for (let i = 0; i < entries.length; i++) {
		if (PROSE_SEARCH_MENTION_RE.test(entries[i]![1])) {
			return true;
		}
	}
	return false;
}

function buildConfigGroupKey(
	timeZone: string | undefined,
	propertyTypes: PropertyTypeRegistry | undefined,
	usesProseSearch: boolean,
): string {
	const resolvedTz = timeZone !== undefined ? timeZone : resolveDefaultTimeZone();
	const acc = new XxHash64Accumulator();
	acc.updateString(resolvedTz);
	acc.updateValue(propertyTypes ?? null);
	acc.updateU32(usesProseSearch ? 1 : 0);
	return acc.digest().hex;
}

/**
 * Options for `ActiveQueryRoster.nudge`.
 */
export interface NudgeOptions {
	/**
	 * When `true`, reconciles the document cache and backlink index first and exits without
	 * re-evaluating queries if neither changed and no rename is pending.
	 */
	readonly onlyIfChanged?: boolean | undefined;
}

/**
 * Tracks active reactive `plugin.query(..., onUpdate)` subscribers, coalesces vault
 * change nudges into single-pass deduplicated `runVaultQuery` runs, and invokes each
 * subscriber's `onUpdate` callback only when its reconstructed payload hash changes.
 */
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
	) {}

	/** Number of currently active reactive query subscriptions. */
	get size(): number {
		return this.subscriptions.size;
	}

	/** Monotonic revision counter bumped whenever vault/metadata state or a nudge/reset pass runs. */
	get stateRevision(): number {
		return this.vaultRevision;
	}

	/** Monotonic revision counter bumped whenever `resetAll()` or `clear()` runs. */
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
		const groupKey = buildConfigGroupKey(
			options?.timeZone,
			options?.propertyTypes,
			usesProseSearch,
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
		const onAbort = () => {
			removeSubscription();
		};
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
			lastExtraHash: resolvedExtraHash,
			sourcePath,
			mountSourcePath,
			pinnedFromPath,
			lastPayloadHash: hashVaultQueryResult(initialResult, {
				includeHost: includeHostInHash,
				includeLocations: includeLocationsInHash,
				includeTopology: includeTopologyInHash,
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
			if (!sub.signal?.aborted && sub.groupKey === groupKey) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Returns `true` when at least one active subscriber tracks an external `extraHash`
	 * resolver (such as `| content` note reads).
	 */
	hasExtraHashSubscriber(): boolean {
		for (const sub of this.subscriptions.values()) {
			if (!sub.signal?.aborted && sub.extraHash !== undefined) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Refreshes `lastExtraHash` for any active subscriber bound to `signal` after Pass 2
	 * finishes recording `contentReadPaths`.
	 */
	syncSubscriberExtraHash(signal: AbortSignal): void {
		for (const sub of this.subscriptions.values()) {
			if (!sub.signal?.aborted && sub.signal === signal) {
				sub.lastExtraHash = resolveExtraHashOption(sub.extraHash);
			}
		}
	}

	/**
	 * Deregisters all active subscriptions and invokes each non-aborted subscriber's
	 * `onReset()` callback so mounted `rhizome` codeblocks re-run Pass 1 from scratch.
	 */
	resetAll(): void {
		this.resetRevision++;
		this.vaultRevision++;
		this.groupObservedRevisions.clear();
		if (this.subscriptions.size === 0) return;
		const snapshot = [...this.subscriptions.values()];
		this.subscriptions.clear();
		this.rerunPending = false;
		this.invokeResetCallbacks(snapshot);
	}

	/** Deregisters and resets only subscriptions mounted inside `notePath` without stealing tab focus. */
	resetForMountedPath(notePath: string): void {
		if (typeof notePath !== 'string' || notePath.trim().length === 0) return;
		this.vaultRevision++;
		const normTarget = normalizePath(notePath.trim());
		const matched: ActiveSubscription[] = [];
		for (const sub of this.subscriptions.values()) {
			const sp = sub.mountSourcePath ?? sub.sourcePath;
			if (sp !== undefined && (sp === notePath || normalizePath(sp) === normTarget)) {
				matched.push(sub);
			}
		}
		for (const sub of matched) {
			this.subscriptions.delete(sub.id);
			if (!this.hasActiveSubscriberInGroup(sub.groupKey)) {
				this.groupObservedRevisions.delete(sub.groupKey);
			}
		}
		this.invokeResetCallbacks(matched);
	}

	private invokeResetCallbacks(snapshot: readonly ActiveSubscription[]): void {
		for (const sub of snapshot) {
			sub.signal?.removeEventListener('abort', sub.onAbort);
			if (sub.signal?.aborted || typeof sub.onReset !== 'function') continue;
			try {
				sub.onReset();
			} catch (error) {
				this.logger?.log(
					'error',
					`Reactive query reset callback failed: ${markSensitive(String(error))}`,
					{ source: 'query.reactive', error: markSensitive(String(error)) },
				);
			}
		}
	}

	/**
	 * Re-evaluates all active subscriptions in a single-pass deduplicated vault scan
	 * per configuration group and notifies subscribers whose payload hash changed.
	 */
	nudge(referenceTimeMs: number = Date.now(), options?: NudgeOptions): Promise<void> {
		this.vaultRevision++;
		this.refreshScheduled = false;
		if (this.subscriptions.size === 0) {
			return Promise.resolve();
		}
		if (options?.onlyIfChanged !== true) {
			this.rerunOnlyIfChanged = false;
		}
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
				await this.executeNudgePass(currentRefTimeMs, onlyIfChanged);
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
		for (const sub of this.subscriptions.values()) {
			sub.signal?.removeEventListener('abort', sub.onAbort);
		}
		this.subscriptions.clear();
		this.groupObservedRevisions.clear();
		this.rerunPending = false;
		this.rerunOnlyIfChanged = true;
		this.refreshScheduled = false;
	}

	/**
	 * Updates `sourcePath` on any active subscription whose hosting note was renamed from
	 * `oldPath` to `newPath`, invoking `onSourcePathRename` so mounted codeblocks stay
	 * synchronized with the renamed note.
	 */
	handleFileRename(oldPath: string, newPath: string, markPending: boolean = true): void {
		if (typeof oldPath !== 'string' || typeof newPath !== 'string' || !oldPath || !newPath) {
			return;
		}
		if (markPending) {
			this.renameRevision++;
			this.vaultRevision++;
		}
		const normOld = normalizePath(oldPath);
		const normNew = normalizePath(newPath);
		for (const sub of this.subscriptions.values()) {
			if (sub.signal?.aborted) continue;
			if (
				sub.pinnedFromPath !== null &&
				normOld !== normNew &&
				(normalizePath(sub.pinnedFromPath) === normOld ||
					normalizePath(sub.pinnedFromPath) === normNew)
			) {
				sub.lastPayloadHash = null;
				this.renameRevision++;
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
				this.renameRevision++;
				try {
					sub.onSourcePathRename?.(newPath);
				} catch {
					// Ignore callback error during rename propagation
				}
			}
		}
	}

	private async executeNudgePass(referenceTimeMs: number, onlyIfChanged: boolean): Promise<void> {
		if (this.subscriptions.size === 0) {
			return;
		}
		const startResetRev = this.resetRevision;

		const groups = new Map<
			string,
			{
				timeZone: string | undefined;
				propertyTypes: PropertyTypeRegistry | undefined;
				usesProseSearch: boolean;
				subs: ActiveSubscription[];
			}
		>();

		for (const sub of this.subscriptions.values()) {
			if (sub.signal?.aborted) {
				sub.signal.removeEventListener('abort', sub.onAbort);
				this.subscriptions.delete(sub.id);
				if (!this.hasActiveSubscriberInGroup(sub.groupKey)) {
					this.groupObservedRevisions.delete(sub.groupKey);
				}
				continue;
			}
			const effectiveSubHostPath = sub.pinnedFromPath ?? sub.sourcePath;
			const hasUpdateTarget =
				(sub.entries.length > 0 || effectiveSubHostPath !== undefined) &&
				typeof sub.onUpdate === 'function';
			if (!hasUpdateTarget) {
				continue;
			}
			const key = sub.groupKey;
			let group = groups.get(key);
			if (!group) {
				group = {
					timeZone: sub.timeZone,
					propertyTypes: sub.propertyTypes,
					usesProseSearch: sub.usesProseSearch,
					subs: [],
				};
				groups.set(key, group);
			}
			group.subs.push(sub);
		}

		if (groups.size === 0) {
			return;
		}

		const backlinkStartedAt = Date.now();
		const prevProjectionRev = this.backlinkIndex?.projectionRevision ?? 0;
		const backlinksChanged =
			typeof this.backlinkIndex?.reconcile === 'function'
				? this.backlinkIndex.reconcile()
				: false;
		const nextProjectionRev = this.backlinkIndex?.projectionRevision ?? 0;
		const backlinkProjectionChanged =
			backlinksChanged || nextProjectionRev !== prevProjectionRev;
		const backlinks = this.backlinkIndex?.snapshot();
		const backlinkReconcileMs = Math.max(0, Date.now() - backlinkStartedAt);

		const isPassSuperseded = (): boolean =>
			this.rerunPending ||
			this.refreshScheduled ||
			this.resetRevision !== startResetRev ||
			this.subscriptions.size === 0;

		for (const [groupKey, group] of groups.entries()) {
			const passRenameRev = this.renameRevision;
			const isGroupCancelled = (): boolean =>
				group.subs.every(
					(s) => s.signal?.aborted === true || !this.subscriptions.has(s.id),
				);
			const shouldSupersede = (): boolean => isPassSuperseded() || isGroupCancelled();

			if (isPassSuperseded()) {
				if (!onlyIfChanged) {
					this.rerunOnlyIfChanged = false;
				}
				return;
			}
			if (isGroupCancelled()) {
				continue;
			}

			const uniqueSourcePaths = new Set<string>();
			for (const sub of group.subs) {
				const effectiveHostPath = sub.pinnedFromPath ?? sub.sourcePath;
				if (effectiveHostPath === undefined) {
					continue;
				}
				const usesThisInQueries = sub.entries.some(([, rawQuery]) =>
					/(?:^|[^\p{L}\p{N}_@.-])this(?![\p{L}\p{N}_-])/u.test(rawQuery),
				);
				if (sub.includeHostInHash || usesThisInQueries) {
					uniqueSourcePaths.add(effectiveHostPath);
				}
			}

			const linkMemo = createMemoizedLinkResolver(this.app);
			const resolveLinkPath = linkMemo.resolveLinkPath;

			let engineConfig: ResolvedEngineConfig | null = null;
			if (this.documentCache !== undefined || uniqueSourcePaths.size > 0) {
				engineConfig = await resolveGroupEngineConfig(
					this.app,
					group.timeZone,
					group.propertyTypes,
					this.logger,
					this.propertyTypeStore,
				);
				linkMemo.clear();
				if (isPassSuperseded()) {
					if (!onlyIfChanged) {
						this.rerunOnlyIfChanged = false;
					}
					return;
				}
				if (isGroupCancelled()) {
					continue;
				}
			}

			const docReconcileStartedAt = Date.now();
			const docReconciled =
				this.documentCache !== undefined && engineConfig !== null
					? await this.documentCache.reconcileAsync(
							this.app.vault.getMarkdownFiles(),
							engineConfig,
							resolveLinkPath,
							{
								shouldSupersede,
								onYield: linkMemo.clear,
							},
						)
					: undefined;
			const docReconcileMs = Math.max(0, Date.now() - docReconcileStartedAt);
			const reconcileDurationMs = backlinkReconcileMs + docReconcileMs;

			if (isPassSuperseded()) {
				if (!onlyIfChanged) {
					this.rerunOnlyIfChanged = false;
				}
				return;
			}
			if (docReconciled?.superseded || isGroupCancelled()) {
				continue;
			}

			const hostDocsByPath = new Map<string, NormalizedDocument | null>();
			if (uniqueSourcePaths.size > 0 && engineConfig !== null) {
				for (const sp of uniqueSourcePaths) {
					const doc = resolveHostDocument(
						this.app,
						sp,
						engineConfig,
						resolveLinkPath,
						this.logger,
						backlinks,
						this.isIgnoredFile,
						this.documentCache,
					);
					hostDocsByPath.set(sp, doc ?? null);
				}
			}

			if (group.usesProseSearch && this.documentCache?.bodyScanner !== undefined) {
				await this.documentCache.bodyScanner.ensureProseIndexReady();
				if (isPassSuperseded()) {
					if (!onlyIfChanged) {
						this.rerunOnlyIfChanged = false;
					}
					return;
				}
				if (isGroupCancelled()) {
					continue;
				}
			}

			const prevObserved = this.groupObservedRevisions.get(groupKey);
			const evaluatedDocMutationRev = this.documentCache?.mutationRevision ?? 0;
			const evaluatedBacklinkProjectionRev = this.backlinkIndex?.projectionRevision ?? 0;
			const evaluatedProseRev = group.usesProseSearch
				? (this.documentCache?.bodyScanner?.proseRevision ?? 0)
				: 0;
			const docUnchangedForGroup =
				this.documentCache !== undefined &&
				docReconciled !== undefined &&
				!docReconciled.changed &&
				prevObserved !== undefined &&
				evaluatedDocMutationRev === prevObserved.docMutationRev;
			const backlinksUnchangedForGroup =
				!backlinkProjectionChanged &&
				prevObserved !== undefined &&
				evaluatedBacklinkProjectionRev === prevObserved.backlinkProjectionRev;
			const renamesUnchangedForGroup =
				prevObserved !== undefined && passRenameRev === prevObserved.renameRevision;
			const proseUnchangedForGroup =
				!group.usesProseSearch ||
				(prevObserved !== undefined && evaluatedProseRev === prevObserved.proseBodyRev);
			const memoizedExtraHashes = new Map<number, string | undefined>();
			const getSubExtraHash = (s: ActiveSubscription): string | undefined => {
				if (memoizedExtraHashes.has(s.id)) {
					return memoizedExtraHashes.get(s.id);
				}
				const val = resolveExtraHashOption(s.extraHash);
				memoizedExtraHashes.set(s.id, val);
				return val;
			};

			const headingLevelsUnchangedForQuerySubs = group.subs.every(
				(s) =>
					s.signal?.aborted === true ||
					!this.subscriptions.has(s.id) ||
					s.entries.length === 0 ||
					resolveHeadingLevelOption(s.headingLevel) === s.lastHeadingLevel,
			);
			const extraHashesUnchangedForQuerySubs = group.subs.every(
				(s) =>
					s.signal?.aborted === true ||
					!this.subscriptions.has(s.id) ||
					s.entries.length === 0 ||
					getSubExtraHash(s) === s.lastExtraHash,
			);

			if (
				onlyIfChanged &&
				docUnchangedForGroup &&
				backlinksUnchangedForGroup &&
				renamesUnchangedForGroup &&
				proseUnchangedForGroup &&
				headingLevelsUnchangedForQuerySubs &&
				extraHashesUnchangedForQuerySubs
			) {
				for (const sub of group.subs) {
					if (sub.signal?.aborted || !this.subscriptions.has(sub.id)) {
						this.subscriptions.delete(sub.id);
						if (!this.hasActiveSubscriberInGroup(sub.groupKey)) {
							this.groupObservedRevisions.delete(sub.groupKey);
						}
						continue;
					}
					if (typeof sub.onUpdate !== 'function') {
						continue;
					}
					if (sub.entries.length > 0) {
						if (sub.lastPayloadHash !== null) {
							try {
								sub.onUnchangedPayload?.(this.vaultRevision, sub.lastPayloadHash);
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
						subscriberResult[HOST_QUERY_KEY] = hostDoc
							? [toVaultQueryMatch(hostDoc)]
							: [];
					}
					const resolvedSubHeadingLevel = resolveHeadingLevelOption(sub.headingLevel);
					const resolvedSubExtraHash = getSubExtraHash(sub);
					const nextHash = hashVaultQueryResult(subscriberResult, {
						includeHost: sub.includeHostInHash,
						includeLocations: sub.includeLocationsInHash,
						includeTopology: sub.includeTopologyInHash,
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
									? resolveHostDocument(
											this.app,
											effectiveHostPath,
											engineConfig,
											resolveLinkPath,
											this.logger,
											backlinks,
											this.isIgnoredFile,
											this.documentCache,
										)
									: null;
							subscriberResult[HOST_QUERY_KEY] = hostDoc
								? [toVaultQueryMatch(hostDoc)]
								: [];
						}
						try {
							await sub.onUpdate(subscriberResult);
						} catch (error) {
							this.logger?.log(
								'error',
								`Reactive query callback failed: ${markSensitive(String(error))}`,
								{
									source: 'query.reactive',
									error: markSensitive(String(error)),
								},
							);
						}
					} else {
						try {
							sub.onUnchangedPayload?.(this.vaultRevision, sub.lastPayloadHash);
						} catch {
							// Ignore callback error
						}
					}
				}
				continue;
			}

			if (
				onlyIfChanged &&
				!docReconciled?.changed &&
				!backlinkProjectionChanged &&
				prevObserved !== undefined &&
				(evaluatedDocMutationRev !== prevObserved.docMutationRev ||
					evaluatedBacklinkProjectionRev !== prevObserved.backlinkProjectionRev)
			) {
				this.logger?.log(
					'debug',
					'Re-evaluating reactive queries after external shared-cache update',
					{
						source: 'query.reactive',
						count: group.subs.length,
						prevDocMutationRev: prevObserved.docMutationRev,
						currentDocMutationRev: evaluatedDocMutationRev,
						prevBacklinkRev: prevObserved.backlinkProjectionRev,
						currentBacklinkRev: evaluatedBacklinkProjectionRev,
					},
				);
			}

			const queryToDedupKey = new Map<string, string>();
			const dedupQueries: Record<string, string> = Object.create(null) as Record<
				string,
				string
			>;
			const queryHostDocs: Record<string, NormalizedDocument | null | undefined> =
				Object.create(null) as Record<string, NormalizedDocument | null | undefined>;
			const subDedupMaps = new Map<number, ReadonlyMap<string, string>>();
			let qIdx = 0;

			interface TokenizedSubQuery {
				readonly rawQuery: string;
				readonly directUsesThis: boolean;
				readonly queryRefs: ReadonlyArray<{
					readonly startOffset: number;
					readonly endOffset: number;
					readonly rawImage: string;
					readonly queryName: string;
					readonly suffixAfterName: string;
				}>;
			}

			const tokenizeSubQuery = (rawQuery: string): TokenizedSubQuery => {
				const lexed = SearchLexer.tokenize(rawQuery);
				let directUsesThis = false;
				const queryRefs: Array<{
					readonly startOffset: number;
					readonly endOffset: number;
					readonly rawImage: string;
					readonly queryName: string;
					readonly suffixAfterName: string;
				}> = [];

				for (let i = 0; i < lexed.tokens.length; i++) {
					const tok = lexed.tokens[i]!;
					if (tok.tokenType === ThisReference) {
						directUsesThis = true;
					} else if (tok.tokenType === QueryReference) {
						const decoded = decodeQueryReference(tok.image);
						if (decoded.ok) {
							const prefixLen = 6 + decoded.queryName.length; // 'query.' + queryName
							queryRefs.push({
								startOffset: tok.startOffset,
								endOffset: tok.startOffset + tok.image.length,
								rawImage: tok.image,
								queryName: decoded.queryName,
								suffixAfterName: tok.image.slice(prefixLen),
							});
						}
					}
				}

				return { rawQuery, directUsesThis, queryRefs };
			};

			for (const sub of group.subs) {
				const effectiveHostPath = sub.pinnedFromPath ?? sub.sourcePath;
				const subSourceKey = effectiveHostPath ?? '';
				const subHostDoc =
					effectiveHostPath !== undefined
						? (hostDocsByPath.get(effectiveHostPath) ?? null)
						: undefined;

				const localInfoMap = new Map<string, TokenizedSubQuery>();
				const subDagInputs: Array<{
					readonly name: string;
					readonly ast: SearchAST | null;
				}> = [];
				const parsedDiagsByLocalName = new Map<
					string,
					ReturnType<typeof parseAndLowerQuery>['diagnostics']
				>();

				for (const [localName, rawQuery] of sub.entries) {
					localInfoMap.set(localName, tokenizeSubQuery(rawQuery));
					const parsed = parseAndLowerQuery(rawQuery);
					parsedDiagsByLocalName.set(localName, parsed.diagnostics);
					subDagInputs.push({ name: localName, ast: parsed.ast });
				}

				const subDag = analyzeQueryDependencyDag(subDagInputs, { checkUnknownRefs: true });
				for (const [localName, rawQuery] of sub.entries) {
					const unknownDiags = subDag.unknownRefDiagnosticsByQuery.get(localName) ?? [];
					const cycleDiags = subDag.cycleDiagnosticsByQuery.get(localName) ?? [];
					if (unknownDiags.length > 0 || cycleDiags.length > 0) {
						logQueryCompilation(this.logger, localName, rawQuery, {
							ast: null,
							prepared: null,
							diagnostics: [
								...(parsedDiagsByLocalName.get(localName) ?? []),
								...unknownDiags,
								...cycleDiags,
							],
							executable: false,
						});
					}
				}

				const resolvedByLocalName = new Map<string, string>();

				const resolveLocalDedupKey = (localName: string): string | undefined => {
					if (subDag.blockedQueryNames.has(localName)) {
						return undefined;
					}
					const existing = resolvedByLocalName.get(localName);
					if (existing !== undefined) {
						return existing;
					}
					const info = localInfoMap.get(localName);
					if (!info) {
						return undefined;
					}

					const resolvedRefKeys: string[] = [];
					for (let i = 0; i < info.queryRefs.length; i++) {
						const ref = info.queryRefs[i]!;
						const depKey = resolveLocalDedupKey(ref.queryName);
						if (depKey === undefined) {
							return undefined;
						}
						resolvedRefKeys.push(depKey);
					}

					let rewritten = info.rawQuery;
					for (let i = info.queryRefs.length - 1; i >= 0; i--) {
						const ref = info.queryRefs[i]!;
						const depKey = resolvedRefKeys[i]!;
						const replacement = `query.${depKey}${ref.suffixAfterName}`;
						rewritten =
							rewritten.slice(0, ref.startOffset) +
							replacement +
							rewritten.slice(ref.endOffset);
					}

					const compositeKey = info.directUsesThis
						? `${subSourceKey}\0${rewritten}`
						: `\0${rewritten}`;
					let dedupKey = queryToDedupKey.get(compositeKey);
					if (dedupKey === undefined) {
						dedupKey = `__q${qIdx++}`;
						queryToDedupKey.set(compositeKey, dedupKey);
						dedupQueries[dedupKey] = rewritten;
						if (info.directUsesThis && effectiveHostPath !== undefined) {
							queryHostDocs[dedupKey] = subHostDoc;
						}
					}
					resolvedByLocalName.set(localName, dedupKey);
					return dedupKey;
				};

				for (const [localName] of sub.entries) {
					resolveLocalDedupKey(localName);
				}
				subDedupMaps.set(sub.id, resolvedByLocalName);
			}

			const batchResult =
				qIdx > 0
					? await runVaultQuery(
							this.app,
							dedupQueries,
							{
								timeZone: group.timeZone,
								propertyTypes: group.propertyTypes,
								referenceTimeMs,
								queryHostDocs,
								reconcileDurationMs,
								...(engineConfig ? { resolvedConfig: engineConfig } : {}),
								...(backlinks !== undefined ? { backlinks } : {}),
								...(this.documentCache ? { cache: this.documentCache } : {}),
								...(docReconciled !== undefined
									? { reconciledStats: docReconciled.stats }
									: {}),
								...(this.backlinkIndex
									? { backlinkIndex: this.backlinkIndex }
									: {}),
								...(this.isIgnoredFile
									? { isIgnoredFile: this.isIgnoredFile }
									: {}),
								...(this.propertyTypeStore
									? { propertyTypeStore: this.propertyTypeStore }
									: {}),
							},
							this.logger,
						)
					: {};

			for (const sub of group.subs) {
				if (sub.signal?.aborted || !this.subscriptions.has(sub.id)) {
					this.subscriptions.delete(sub.id);
					if (!this.hasActiveSubscriberInGroup(sub.groupKey)) {
						this.groupObservedRevisions.delete(sub.groupKey);
					}
					continue;
				}
				if (typeof sub.onUpdate !== 'function') {
					continue;
				}

				const effectiveHostPath = sub.pinnedFromPath ?? sub.sourcePath;
				const subscriberResult: VaultQueryResult = {};
				if (effectiveHostPath !== undefined && sub.includeHostInHash) {
					const hostDoc = hostDocsByPath.get(effectiveHostPath) ?? null;
					subscriberResult[HOST_QUERY_KEY] = hostDoc ? [toVaultQueryMatch(hostDoc)] : [];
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
									this.app,
									effectiveHostPath,
									engineConfig,
									resolveLinkPath,
									this.logger,
									backlinks,
									this.isIgnoredFile,
									this.documentCache,
								) ?? null;
							hostDocsByPath.set(effectiveHostPath, hostDoc);
						}
						subscriberResult[HOST_QUERY_KEY] = hostDoc
							? [toVaultQueryMatch(hostDoc)]
							: [];
					}
					try {
						await sub.onUpdate(subscriberResult);
					} catch (error) {
						this.logger?.log(
							'error',
							`Reactive query callback failed: ${markSensitive(String(error))}`,
							{
								source: 'query.reactive',
								error: markSensitive(String(error)),
							},
						);
					}
				} else {
					try {
						sub.onUnchangedPayload?.(this.vaultRevision, sub.lastPayloadHash);
					} catch {
						// Ignore callback error
					}
				}
			}

			if (!isPassSuperseded() && !isGroupCancelled() && this.documentCache !== undefined) {
				this.groupObservedRevisions.set(groupKey, {
					docMutationRev: evaluatedDocMutationRev,
					backlinkProjectionRev: evaluatedBacklinkProjectionRev,
					renameRevision: passRenameRev,
					proseBodyRev: group.usesProseSearch
						? (this.documentCache.bodyScanner?.proseRevision ?? evaluatedProseRev)
						: 0,
				});
			}
		}
	}
}
