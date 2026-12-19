import type { TFile } from 'obsidian';
import type { ResolvedEngineConfig } from '@core/search';
import type { DocumentCacheState } from './document-cache-state';
import type { PendingReconcileItem } from './document-cache-types';

export function classifyAndEvictCacheEntries(
	state: DocumentCacheState,
	files: readonly TFile[],
	config: ResolvedEngineConfig,
	passId: number,
): {
	readonly hits: number;
	readonly uncached: number;
	readonly remove: number;
	readonly pending: PendingReconcileItem[] | undefined;
} {
	const fingerprint = config.normalizationFingerprint;
	state.fmTracker.resetIfFingerprintChanged(fingerprint);
	const changedFmKeys = new Set<string>();
	let uncached = 0;
	let hits = 0;
	let seenStoredCount = 0;
	let pending: PendingReconcileItem[] | undefined;
	let inlineHitItems: Map<string, PendingReconcileItem> | undefined;

	for (let i = 0; i < files.length; i++) {
		const file = files[i]!;
		if ((file as { deleted?: boolean }).deleted) {
			continue;
		}
		if (!file.path.toLowerCase().endsWith('.md')) {
			continue;
		}
		const cache = state.app.metadataCache.getFileCache(file);
		if (cache === null) {
			uncached++;
		}
		if (state.isIgnoredNote(file, cache)) {
			continue;
		}

		const stored = state.store.get(file.path);
		if (stored !== undefined) {
			if (stored.lastSeenPass !== passId) {
				stored.lastSeenPass = passId;
				seenStoredCount++;
			}
			const ctime = file.stat?.ctime ?? 0;
			const mtime = file.stat?.mtime ?? 0;
			const size = file.stat?.size ?? 0;
			const metaRev = state.metadataRevision(cache);
			const bodyRev = state.bodyScanCache?.getBodyRevision(file.path) ?? 0;
			const prevHasLinks = stored.doc.links.length > 0 || stored.doc.embeds.length > 0;
			const linkSnapshot = state.computeLinkSnapshot(
				file.path,
				cache,
				stored.linkSnapshot,
				prevHasLinks,
			);
			if (
				state.isEntryFreshWithSnapshot(
					stored,
					ctime,
					mtime,
					size,
					metaRev,
					bodyRev,
					linkSnapshot,
					fingerprint,
				)
			) {
				if (!state.fmTracker.isPathTracked(file.path)) {
					state.fmTracker.upsertFrontmatterFromRecord(
						file.path,
						cache?.frontmatter,
						config,
						changedFmKeys,
					);
					state.fmTracker.recordInlineOccurrences(
						file.path,
						stored.doc.propertyOccurrences,
						config,
					);
				}
				hits++;
				const hasInline = stored.doc.propertyOccurrences.some(
					(o) => o.source !== 'frontmatter',
				);
				if (hasInline) {
					inlineHitItems ??= new Map<string, PendingReconcileItem>();
					inlineHitItems.set(file.path, {
						kind: 'update',
						file,
						expectedPath: file.path,
						cache,
						ctime,
						mtime,
						size,
						metaRev,
						bodyRev,
						linkSnapshot,
						prevEntryAtPath: stored,
					});
				}
				continue;
			}
			pending ??= [];
			pending.push({
				kind: 'update',
				file,
				expectedPath: file.path,
				cache,
				ctime,
				mtime,
				size,
				metaRev,
				bodyRev,
				linkSnapshot,
				prevEntryAtPath: stored,
			});
		} else {
			const ctime = file.stat?.ctime ?? 0;
			const mtime = file.stat?.mtime ?? 0;
			const size = file.stat?.size ?? 0;
			const metaRev = state.metadataRevision(cache);
			const bodyRev = state.bodyScanCache?.getBodyRevision(file.path) ?? 0;
			const linkSnapshot = state.computeLinkSnapshot(file.path, cache, undefined);
			pending ??= [];
			pending.push({
				kind: 'add',
				file,
				expectedPath: file.path,
				cache,
				ctime,
				mtime,
				size,
				metaRev,
				bodyRev,
				linkSnapshot,
				prevEntryAtPath: undefined,
			});
		}
	}

	if (pending !== undefined) {
		for (let i = 0; i < pending.length; i++) {
			const item = pending[i]!;
			if (item.kind === 'add' && item.metaRev > 0) {
				const moved = state.entriesByFile.get(item.file);
				if (
					moved !== undefined &&
					moved.generation === state.cacheGeneration &&
					moved.metaRev === item.metaRev &&
					moved.key.fingerprint === fingerprint &&
					state.fmTracker.isPathTracked(moved.key.path)
				) {
					const movedFm = state.fmTracker.getPathFrontmatterMap(moved.key.path);
					state.fmTracker.markPathTracked(item.expectedPath);
					if (movedFm !== undefined) {
						state.fmTracker.applyPathFrontmatterMap(
							item.expectedPath,
							movedFm,
							changedFmKeys,
						);
					}
					continue;
				}
			}
			state.fmTracker.upsertFrontmatterFromRecord(
				item.expectedPath,
				item.cache?.frontmatter,
				config,
				changedFmKeys,
			);
		}
	}

	let remove = 0;
	if (seenStoredCount < state.store.size) {
		for (const [path, entry] of state.store) {
			if (entry.lastSeenPass !== passId) {
				state.fmTracker.deletePath(path, changedFmKeys);
				state.store.delete(path);
				state.mutationCount++;
				remove++;
			}
		}
	}

	if (inlineHitItems !== undefined && inlineHitItems.size > 0 && changedFmKeys.size > 0) {
		for (const path of state.fmTracker.getAffectedInlinePaths(changedFmKeys)) {
			const hitItem = inlineHitItems.get(path);
			if (!hitItem || !hitItem.prevEntryAtPath) continue;
			if (
				state.fmTracker.hasStalePropagatedInlineTypes(hitItem.prevEntryAtPath.doc, config)
			) {
				inlineHitItems.delete(path);
				hits--;
				pending ??= [];
				pending.push(hitItem);
			}
		}
	}

	return { hits, uncached, remove, pending };
}
