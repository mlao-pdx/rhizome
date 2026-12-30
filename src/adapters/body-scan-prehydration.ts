import type {
	ExtractedTaskInput,
	ScannedExportedCodeblock,
	ScannedPositionMarker,
} from '@core/scanner';
import {
	hasInternalRhizomeFlag,
	INTERNAL_RHIZOME_CODES,
	type InlinePropertyInput,
} from '@core/search';
import type { App, CachedMetadata } from 'obsidian';
import type { PersistedBodyScanRecord } from './body-scan-idb';

export const EMPTY_POSITION_MARKERS: readonly ScannedPositionMarker[] = Object.freeze([]);

export function isIgnoredBodyMetadata(cache: CachedMetadata | null | undefined): boolean {
	return hasInternalRhizomeFlag(cache?.frontmatter, INTERNAL_RHIZOME_CODES.DO_NOT_INDEX_OR_QUERY);
}

export function resolveBodyScanDbName(app: App): string {
	const rawAppId = (app as { appId?: unknown }).appId;
	const suffix =
		typeof rawAppId === 'string' && rawAppId.trim().length > 0 ? rawAppId.trim() : 'default';
	return `rhizome-${suffix}`;
}

export interface BodyScanCacheEntry {
	readonly path: string;
	readonly mtime: number;
	readonly size: number;
	readonly bodyDigest: string;
	readonly bodyRev: number;
	readonly inlineProperties: readonly InlinePropertyInput[];
	readonly tasks: readonly ExtractedTaskInput[];
	readonly exportedCodeblocks: readonly ScannedExportedCodeblock[];
	readonly exportDigest: string;
	readonly positionMarkers: readonly ScannedPositionMarker[];
}

export type BodyExportsChangeEvent =
	| {
			readonly kind: 'set';
			readonly path: string;
			readonly codeblocks: readonly ScannedExportedCodeblock[];
	  }
	| { readonly kind: 'delete'; readonly path: string }
	| { readonly kind: 'rename'; readonly oldPath: string; readonly newPath: string }
	| { readonly kind: 'clear' };

export type BodyTasksChangeEvent =
	| {
			readonly kind: 'set';
			readonly path: string;
			readonly tasks: readonly ExtractedTaskInput[];
	  }
	| { readonly kind: 'delete'; readonly path: string }
	| { readonly kind: 'rename'; readonly oldPath: string; readonly newPath: string }
	| { readonly kind: 'clear' };

export function isLegacyPersistedTaskSlice(tasks: unknown): boolean {
	return (
		Array.isArray(tasks) &&
		tasks.length > 0 &&
		typeof (tasks[0] as { cancelled?: unknown }).cancelled !== 'boolean'
	);
}

export function toPersistedBodyScanRecord(entry: BodyScanCacheEntry): PersistedBodyScanRecord {
	return {
		path: entry.path,
		mtime: entry.mtime,
		size: entry.size,
		bodyDigest: entry.bodyDigest,
		inlineProperties: entry.inlineProperties,
		tasks: entry.tasks,
		...(entry.exportedCodeblocks.length > 0
			? { exportedCodeblocks: entry.exportedCodeblocks }
			: {}),
		...(entry.positionMarkers.length > 0 ? { positionMarkers: entry.positionMarkers } : {}),
	};
}

/**
 * Tracks pre-hydration deletes and rename chains while `BodyScanIdbStore.getAll()` is in flight,
 * ensuring live `vault` events arriving before IndexedDB hydration completes are never overwritten
 * or resurrected by stale persisted records.
 */
export class BodyScanPreHydrationTracker {
	private readonly pendingRenames = new Map<string, string>();
	private readonly pendingRenameOrigins = new Map<string, string>();
	private readonly preHydrationDeletes = new Set<string>();
	private completed = false;

	public get isCompleted(): boolean {
		return this.completed;
	}

	public snapshotAndComplete(): {
		readonly pendingRenames: Map<string, string>;
		readonly preHydrationDeletes: Set<string>;
	} {
		const pendingRenames = new Map(this.pendingRenames);
		const preHydrationDeletes = new Set(this.preHydrationDeletes);
		this.completed = true;
		this.clear();
		return { pendingRenames, preHydrationDeletes };
	}

	public markCompleted(): void {
		this.completed = true;
		this.clear();
	}

	public recordIngest(livePath: string): string | null {
		if (this.completed) return null;
		const origin = this.resolveOrigin(livePath);
		if (origin !== null && origin !== livePath) {
			this.deletePendingRename(origin);
			this.preHydrationDeletes.add(origin);
			return origin;
		}
		return null;
	}

	public recordDelete(livePath: string): string | null {
		if (this.completed) return null;
		const origin = this.resolveOrigin(livePath);
		if (origin !== null) {
			this.deletePendingRename(origin);
			this.preHydrationDeletes.add(origin);
			return origin;
		}
		return null;
	}

	public recordRename(
		oldPath: string,
		newPath: string,
		hasInMemoryOldPath: boolean,
	): string | null {
		if (this.completed) return null;
		const overwrittenOrigin = this.resolveOrigin(newPath);
		const sourceOrigin = this.resolveOrigin(oldPath);
		let retiredOverwrite: string | null = null;
		if (overwrittenOrigin !== null && overwrittenOrigin !== sourceOrigin) {
			this.deletePendingRename(overwrittenOrigin);
			this.preHydrationDeletes.add(overwrittenOrigin);
			retiredOverwrite = overwrittenOrigin;
		}
		if (hasInMemoryOldPath) {
			if (sourceOrigin !== null) {
				this.deletePendingRename(sourceOrigin);
				this.preHydrationDeletes.add(sourceOrigin);
			}
		} else if (sourceOrigin !== null) {
			if (sourceOrigin === newPath) {
				this.deletePendingRename(sourceOrigin);
			} else {
				this.setPendingRename(sourceOrigin, newPath);
			}
		}
		return retiredOverwrite;
	}

	public clear(): void {
		this.pendingRenames.clear();
		this.pendingRenameOrigins.clear();
		this.preHydrationDeletes.clear();
	}

	private setPendingRename(origin: string, target: string): void {
		const prevTarget = this.pendingRenames.get(origin);
		if (prevTarget !== undefined && this.pendingRenameOrigins.get(prevTarget) === origin) {
			this.pendingRenameOrigins.delete(prevTarget);
		}
		this.pendingRenames.set(origin, target);
		this.pendingRenameOrigins.set(target, origin);
	}

	private deletePendingRename(origin: string): void {
		const prevTarget = this.pendingRenames.get(origin);
		if (prevTarget !== undefined) {
			this.pendingRenames.delete(origin);
			if (this.pendingRenameOrigins.get(prevTarget) === origin) {
				this.pendingRenameOrigins.delete(prevTarget);
			}
		}
	}

	private resolveOrigin(livePath: string): string | null {
		const mappedOrigin = this.pendingRenameOrigins.get(livePath);
		if (mappedOrigin !== undefined) {
			return mappedOrigin;
		}
		if (!this.preHydrationDeletes.has(livePath) && !this.pendingRenames.has(livePath)) {
			return livePath;
		}
		return null;
	}
}
