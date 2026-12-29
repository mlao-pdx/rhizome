import type { TFile } from 'obsidian';
import type { ResolvedEngineConfig, ResolveLinkPathFn } from '@core/search';
import { classifyAndEvictCacheEntries } from './document-cache-classifier';
import type { DocumentCacheState } from './document-cache-state';
import {
	type AsyncCacheReconcileOptions,
	type AsyncCacheReconcileResult,
	DEFAULT_SLICE_BUDGET_MS,
	type DocumentCacheStats,
	yieldToMacrotask,
} from './document-cache-types';
import { NO_LINKS_SNAPSHOT } from './link-snapshot-hash';

export function runSyncReconcilePass(
	state: DocumentCacheState,
	files: readonly TFile[],
	config: ResolvedEngineConfig,
	resolveLinkPath: ResolveLinkPathFn,
	passId: number,
): {
	readonly hits: number;
	readonly uncached: number;
	readonly remove: number;
	readonly add: number;
	readonly update: number;
	readonly removedOnFailedUpdate: number;
} {
	const { hits, uncached, remove, pending } = classifyAndEvictCacheEntries(
		state,
		files,
		config,
		passId,
	);

	let add = 0;
	let update = 0;
	let removedOnFailedUpdate = 0;

	if (pending !== undefined) {
		for (let i = 0; i < pending.length; i++) {
			const item = pending[i]!;
			if (item.kind === 'update') {
				state.deleteEntryOnly(item.expectedPath);
			}
			const doc = state.normalizeOrRebind(
				item.file,
				item.cache,
				item.ctime,
				item.mtime,
				item.size,
				item.metaRev,
				item.bodyRev,
				config,
				resolveLinkPath,
				item.prevEntryAtPath,
			);
			if (doc === null) {
				state.fmTracker.deletePath(item.expectedPath);
				if (item.kind === 'update') {
					removedOnFailedUpdate++;
				}
				continue;
			}
			const effectiveLinkSnapshot =
				item.linkSnapshot === NO_LINKS_SNAPSHOT &&
				(doc.links.length > 0 || doc.embeds.length > 0)
					? state.computeLinkSnapshot(item.expectedPath, item.cache, undefined, true)
					: item.linkSnapshot;
			state.setInternal(
				item.file,
				item.expectedPath,
				doc,
				item.ctime,
				item.mtime,
				item.size,
				item.metaRev,
				item.bodyRev,
				effectiveLinkSnapshot,
				config,
				passId,
			);
			if (item.kind === 'add') {
				add++;
			} else {
				update++;
			}
		}
	}

	return { hits, uncached, remove, add, update, removedOnFailedUpdate };
}

export async function runAsyncReconcilePass(
	state: DocumentCacheState,
	files: readonly TFile[],
	config: ResolvedEngineConfig,
	resolveLinkPath: ResolveLinkPathFn,
	options?: AsyncCacheReconcileOptions,
): Promise<AsyncCacheReconcileResult> {
	const startedAt = Date.now();
	const isSuperseded = (): boolean =>
		options?.signal?.aborted === true || options?.shouldSupersede?.() === true;

	if (!state.ready) {
		return {
			stats: { add: 0, update: 0, remove: 0, hits: 0, stale: 0, uncached: 0 },
			changed: false,
			superseded: false,
		};
	}
	if (isSuperseded()) {
		return {
			stats: { add: 0, update: 0, remove: 0, hits: 0, stale: 0, uncached: 0 },
			changed: false,
			superseded: true,
		};
	}

	const startGeneration = state.cacheGeneration;
	const passId = ++state.passCounter;
	const fingerprint = config.normalizationFingerprint;
	const sliceBudgetMs = Math.max(0, options?.sliceBudgetMs ?? DEFAULT_SLICE_BUDGET_MS);

	const classified = classifyAndEvictCacheEntries(state, files, config, passId);
	const hits = classified.hits;
	const uncached = classified.uncached;
	let remove = classified.remove;
	const pending = classified.pending;

	let add = 0;
	let update = 0;
	let removedOnFailedUpdate = 0;
	let superseded = false;
	let hasYielded = false;
	let sliceStartedAt = Date.now();

	if (pending !== undefined && pending.length > 0) {
		for (let i = 0; i < pending.length; i++) {
			if (isSuperseded()) {
				superseded = true;
				break;
			}
			if (i > 0 && Date.now() - sliceStartedAt >= sliceBudgetMs) {
				await yieldToMacrotask();
				hasYielded = true;
				options?.onYield?.();
				sliceStartedAt = Date.now();
				if (
					!state.ready ||
					state.cacheGeneration !== startGeneration ||
					state.passCounter !== passId ||
					isSuperseded()
				) {
					superseded = true;
					break;
				}
			}

			const item = pending[i]!;
			const file = item.file;

			let cache = item.cache;
			let ctime = item.ctime;
			let mtime = item.mtime;
			let size = item.size;
			let metaRev = item.metaRev;
			let bodyRev = item.bodyRev;
			let linkSnapshot = item.linkSnapshot;
			let prevEntry = item.prevEntryAtPath;

			if (hasYielded) {
				if ((file as { deleted?: boolean }).deleted || file.path !== item.expectedPath) {
					state.fmTracker.deletePath(item.expectedPath);
					if (state.store.has(item.expectedPath)) {
						state.deleteEntryOnly(item.expectedPath);
						removedOnFailedUpdate++;
					}
					continue;
				}
				cache = state.app.metadataCache.getFileCache(file);
				if (state.isIgnoredNote(file, cache)) {
					state.fmTracker.deletePath(item.expectedPath);
					if (state.store.has(item.expectedPath)) {
						state.deleteEntryOnly(item.expectedPath);
						removedOnFailedUpdate++;
					}
					continue;
				}
				metaRev = state.metadataRevision(cache);
				if (
					metaRev === 0 ||
					metaRev !== item.metaRev ||
					!state.fmTracker.isPathTracked(item.expectedPath)
				) {
					state.fmTracker.upsertFrontmatterFromRecord(
						item.expectedPath,
						cache?.frontmatter,
						config,
					);
				}
				const liveStored = state.store.get(item.expectedPath);
				prevEntry = liveStored ?? item.prevEntryAtPath;
				if (
					liveStored !== undefined &&
					liveStored !== item.prevEntryAtPath &&
					state.isEntryFresh(liveStored, file, cache, fingerprint) &&
					!state.fmTracker.hasStalePropagatedInlineTypes(liveStored.doc, config)
				) {
					continue;
				}
				ctime = file.stat?.ctime ?? 0;
				mtime = file.stat?.mtime ?? 0;
				size = file.stat?.size ?? 0;
				bodyRev = state.bodyScanCache?.getBodyRevision(file.path) ?? 0;
				const prevHasLinks =
					prevEntry !== undefined &&
					(prevEntry.doc.links.length > 0 || prevEntry.doc.embeds.length > 0);
				linkSnapshot = state.computeLinkSnapshot(
					file.path,
					cache,
					item.linkSnapshot,
					prevHasLinks,
				);
				if (
					prevEntry !== undefined &&
					prevEntry.key.fingerprint === fingerprint &&
					(prevEntry.ctime === undefined || prevEntry.ctime === ctime) &&
					prevEntry.key.mtime === mtime &&
					prevEntry.key.size === size &&
					(prevEntry.metaRev === undefined || prevEntry.metaRev === metaRev) &&
					(prevEntry.bodyRev === undefined || prevEntry.bodyRev === bodyRev) &&
					prevEntry.linkSnapshot !== undefined &&
					prevEntry.linkSnapshot.signature === linkSnapshot.signature &&
					!state.fmTracker.hasStalePropagatedInlineTypes(prevEntry.doc, config)
				) {
					prevEntry.linkSnapshot = linkSnapshot;
					continue;
				}
			}

			if (item.kind === 'update') {
				state.deleteEntryOnly(item.expectedPath);
			}

			const doc = state.normalizeOrRebind(
				file,
				cache,
				ctime,
				mtime,
				size,
				metaRev,
				bodyRev,
				config,
				resolveLinkPath,
				prevEntry,
			);
			if (doc === null) {
				state.fmTracker.deletePath(item.expectedPath);
				if (item.kind === 'update') {
					removedOnFailedUpdate++;
				}
				continue;
			}
			const effectiveLinkSnapshot =
				linkSnapshot === NO_LINKS_SNAPSHOT &&
				(doc.links.length > 0 || doc.embeds.length > 0)
					? state.computeLinkSnapshot(item.expectedPath, cache, undefined, true)
					: linkSnapshot;
			state.setInternal(
				file,
				item.expectedPath,
				doc,
				ctime,
				mtime,
				size,
				metaRev,
				bodyRev,
				effectiveLinkSnapshot,
				config,
				passId,
			);
			if (item.kind === 'add') {
				add++;
			} else {
				update++;
			}
		}
	}

	if (hasYielded && !superseded) {
		const verifyPassId = ++state.passCounter;
		const liveFiles = state.app.vault.getMarkdownFiles();
		const fixup = runSyncReconcilePass(state, liveFiles, config, resolveLinkPath, verifyPassId);
		add += fixup.add;
		update += fixup.update;
		remove += fixup.remove;
		removedOnFailedUpdate += fixup.removedOnFailedUpdate;
	}

	const stats: DocumentCacheStats = {
		add,
		update,
		remove,
		hits,
		stale: update,
		uncached,
	};
	const changed = add > 0 || update > 0 || remove > 0 || removedOnFailedUpdate > 0;
	state.logger?.log('debug', 'Reconciled normalized document cache', {
		source: 'query.cache',
		durationMs: Math.max(0, Date.now() - startedAt),
		count: add + update + remove,
		...stats,
		changed,
		...(superseded ? { superseded: true } : {}),
	});
	return { stats, changed, superseded, yielded: hasYielded };
}
