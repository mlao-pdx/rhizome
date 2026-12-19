import type { CachedMetadata, TFile } from 'obsidian';
import type { ReconcileCacheKey } from '@core/cache/reconcile-plan';
import {
	hasInternalRhizomeFlag,
	INTERNAL_RHIZOME_CODES,
	type NormalizedDocument,
} from '@core/search';
import type { CachedLinkSnapshot } from './link-snapshot-hash';

/**
 * Key that identifies the vault state a cached document was normalized from.
 */
export type DocumentCacheKey = ReconcileCacheKey;

/** Counters emitted by one reconciliation pass. */
export interface DocumentCacheStats {
	readonly add: number;
	readonly update: number;
	readonly remove: number;
	/**
	 * Entries whose stored key matched the live state and that were neither added nor rewritten.
	 * Ignored notes are never counted; `uncached` is reported independently.
	 */
	readonly hits: number;
	/** Entries that required a rewrite because their stored key no longer matched (`update`). */
	readonly stale: number;
	/** Notes with no `CachedMetadata` (`getFileCache` returned `null`) when they were considered. */
	readonly uncached: number;
}

/** Result of reconciling the cache against live vault state. */
export interface CacheReconcileResult {
	readonly stats: DocumentCacheStats;
	/** Whether any cached document was added, updated, or removed during this pass. */
	readonly changed: boolean;
}

/** Options for time-sliced `reconcileAsync`. */
export interface AsyncCacheReconcileOptions {
	/** Maximum synchronous work per slice before yielding to the macrotask queue (default: 16 ms). */
	readonly sliceBudgetMs?: number | undefined;
	/** Optional cancellation signal; when aborted, stops early and marks `superseded: true`. */
	readonly signal?: AbortSignal | undefined;
	/** Optional predicate polled at slice boundaries; returning `true` stops early (`superseded: true`). */
	readonly shouldSupersede?: (() => boolean) | undefined;
	/** Optional hook invoked immediately after yielding (e.g. to clear a slice-scoped link memo). */
	readonly onYield?: (() => void) | undefined;
}

/** Result of an asynchronous time-sliced cache reconciliation pass. */
export interface AsyncCacheReconcileResult extends CacheReconcileResult {
	/** True when reconciliation exited early due to `signal` abort, `shouldSupersede()`, or cache reset. */
	readonly superseded: boolean;
	/** True when reconciliation yielded across at least one macrotask slice boundary. */
	readonly yielded?: boolean | undefined;
}

export const DEFAULT_SLICE_BUDGET_MS = 16;

export interface CacheEntry {
	readonly doc: NormalizedDocument;
	readonly key: DocumentCacheKey;
	readonly ctime?: number | undefined;
	readonly metaRev?: number | undefined;
	readonly bodyRev?: number | undefined;
	readonly generation?: number | undefined;
	linkSnapshot?: CachedLinkSnapshot | undefined;
	lastSeenPass?: number | undefined;
}

export interface PendingReconcileItem {
	readonly kind: 'add' | 'update';
	readonly file: TFile;
	readonly expectedPath: string;
	readonly cache: CachedMetadata | null;
	readonly ctime: number;
	readonly mtime: number;
	readonly size: number;
	readonly metaRev: number;
	readonly bodyRev: number;
	readonly linkSnapshot: CachedLinkSnapshot;
	readonly prevEntryAtPath: CacheEntry | undefined;
}

export function isIgnoredCache(cache: CachedMetadata | null | undefined): boolean {
	return hasInternalRhizomeFlag(cache?.frontmatter, INTERNAL_RHIZOME_CODES.DO_NOT_INDEX_OR_QUERY);
}

export function normalizeParentPath(file: TFile): string {
	return file.parent?.path && file.parent.path !== '/' ? file.parent.path : '';
}

export function yieldToMacrotask(): Promise<void> {
	if (typeof MessageChannel === 'function') {
		return new Promise<void>((resolve) => {
			const channel = new MessageChannel();
			channel.port1.onmessage = () => {
				channel.port1.close();
				channel.port2.close();
				resolve();
			};
			channel.port2.postMessage(undefined);
		});
	}
	return new Promise<void>((resolve) => {
		window.setTimeout(resolve, 0);
	});
}
