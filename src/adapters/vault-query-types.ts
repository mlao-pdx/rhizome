import type { App, TFile } from 'obsidian';
import type { ProseHierarchyStats } from '@core/scanner';
import {
	rawQueryPlane2Usage,
	type MentionRef,
	type NormalizedDocument,
	type PropertyTypeRegistry,
	type ProseIndex,
	type QueryImportsMap,
	type ResolvedEngineConfig,
} from '@core/search';
import type { VaultQueryMatch } from '@core/templates';
import type { TaskBlockIndexPort } from '@ports/task-block-index-port';
import type { BacklinkIndex, BacklinkSnapshot } from './backlink-index';
import type { BodyScanCache } from './body-scan-cache';
import type { ExportValueCache } from './export-value-cache';
import type { MentionIndex } from './mention-index';
import type { DocumentCacheStats, NormalizedDocumentCache } from './normalized-document-cache';
import type { VaultPropertyTypeStore } from './vault-property-type-store';
import type { VaultTreeOrderIndex } from './vault-tree-order-index';

/** Options for running a vault query. */
export interface VaultQueryOptions {
	readonly timeZone?: string | undefined;
	readonly propertyTypes?: PropertyTypeRegistry | undefined;
	readonly referenceTimeMs?: number | undefined;
	readonly signal?: AbortSignal | undefined;
	readonly onReset?: (() => void) | undefined;
	readonly sourcePath?: string | undefined;
	readonly mountSourcePath?: string | undefined;
	readonly pinnedFromPath?: string | null | undefined;
	readonly hostDoc?: NormalizedDocument | null | undefined;
	readonly queryHostDocs?:
		Readonly<Record<string, NormalizedDocument | null | undefined>> | undefined;
	readonly priorQueryPaths?: Readonly<Record<string, readonly string[]>> | undefined;
	readonly onSourcePathRename?: ((newPath: string) => void) | undefined;
	readonly includeHostInHash?: boolean | undefined;
	readonly includeLocationsInHash?: boolean | undefined;
	readonly includeTopologyInHash?: boolean | undefined;
	readonly includeTreeOrderInHash?: boolean | undefined;
	readonly includeProseInHash?: boolean | undefined;
	readonly includeMentionsInHash?: boolean | undefined;
	readonly headingLevel?: number | (() => number) | undefined;
	readonly extraHash?: string | (() => string | undefined) | undefined;
	readonly watchesExcludedFiles?: boolean | undefined;
	readonly resolvedConfig?: ResolvedEngineConfig | undefined;
	readonly backlinks?: BacklinkSnapshot | undefined;
	readonly isIgnoredFile?: ((file: TFile) => boolean) | undefined;
	readonly cache?: NormalizedDocumentCache | undefined;
	readonly bodyScanCache?: BodyScanCache | undefined;
	readonly backlinkIndex?: BacklinkIndex | undefined;
	readonly propertyTypeStore?: VaultPropertyTypeStore | undefined;
	readonly exportValueCache?: ExportValueCache | undefined;
	readonly imports?: QueryImportsMap | undefined;
	readonly taskBlockIndex?: TaskBlockIndexPort | undefined;
	readonly onTaskIdConsulted?: ((id: string) => void) | undefined;
	readonly treeOrderIndex?: VaultTreeOrderIndex | undefined;
	readonly mentionIndex?: MentionIndex | undefined;
	readonly reconciledStats?: DocumentCacheStats | undefined;
	readonly reconcileDurationMs?: number | undefined;
	readonly onUnchangedPayload?:
		((stateRevision: number, payloadHash: string) => void) | undefined;
}

/** Callback invoked by `ActiveQueryRoster` when a reactive query's matched payload changes. */
export type VaultQueryCallback = (result: VaultQueryResult) => void | Promise<void>;

/** Result returned by `runVaultQuery` and `plugin.query`. */
export type VaultQueryResult = Record<string, VaultQueryMatch[]>;

export interface PreparedVaultPass {
	readonly backlinks: BacklinkSnapshot | undefined;
	readonly stats: DocumentCacheStats | undefined;
	readonly superseded: boolean;
	readonly yielded: boolean;
}

export async function prepareVaultPass(
	cache: NormalizedDocumentCache | undefined,
	options: VaultQueryOptions | undefined,
	config: ResolvedEngineConfig,
	resolveLinkPath: (rawTarget: string, sourcePath: string) => string | null,
	files: readonly TFile[] | undefined,
	clearLinkMemo: () => void,
): Promise<PreparedVaultPass> {
	let stats: DocumentCacheStats | undefined;
	let superseded = false;
	let yielded = false;
	if (options?.reconciledStats !== undefined) {
		stats = options.reconciledStats;
	} else if (cache !== undefined && files !== undefined) {
		const reconciled = await cache.reconcileAsync(files, config, resolveLinkPath, {
			signal: options?.signal,
			onYield: clearLinkMemo,
		});
		stats = reconciled.stats;
		superseded = reconciled.superseded;
		yielded = reconciled.yielded === true;
		if (superseded) {
			return { backlinks: options?.backlinks, stats, superseded: true, yielded };
		}
	}
	let backlinks = options?.backlinks;
	const index = options?.backlinkIndex;
	if (backlinks === undefined && index !== undefined) {
		if (typeof index.reconcile === 'function') {
			index.reconcile();
		}
		backlinks = index.snapshot();
	}
	return { backlinks, stats, superseded: false, yielded };
}

export async function resolveQueryBatchPlane2Accessors(
	sanitizedEntries: ReadonlyArray<readonly [string, string]>,
	options: VaultQueryOptions | undefined,
	cache: NormalizedDocumentCache | undefined,
): Promise<{
	readonly bodyScanner: BodyScanCache | undefined;
	readonly needProsePlane: boolean;
	readonly hydratedProseIndex: ProseIndex | undefined;
	readonly getProseStats: ((path: string) => ProseHierarchyStats) | undefined;
	readonly getMentionsForDoc: ((doc: NormalizedDocument) => readonly MentionRef[]) | undefined;
	readonly getOutgoingMentionsFromSource: ((path: string) => readonly string[]) | undefined;
}> {
	let needProse = options?.includeProseInHash === true;
	let needMentions = options?.includeMentionsInHash === true;
	let needSearch = false;
	for (const [, rawQ] of sanitizedEntries) {
		if (!needSearch && /\bsearch\s*\(/i.test(rawQ)) needSearch = true;
		if (!needProse || !needMentions) {
			const p2 = rawQueryPlane2Usage(rawQ);
			if (p2.usesProse) needProse = true;
			if (p2.usesMentions) needMentions = true;
		}
		if (needProse && needMentions && needSearch) break;
	}
	const needProsePlane = needProse || needMentions || needSearch;
	const bodyScanner = options?.bodyScanCache ?? cache?.bodyScanner;
	const hydratedProseIndex =
		needProsePlane && bodyScanner !== undefined
			? await bodyScanner.ensureProseIndexReady()
			: undefined;
	const mentionIndex = needMentions ? options?.mentionIndex : undefined;
	return {
		bodyScanner,
		needProsePlane,
		hydratedProseIndex,
		getProseStats:
			(needProse || needMentions) && bodyScanner
				? (path) => bodyScanner.getProseStats(path)
				: undefined,
		getMentionsForDoc: mentionIndex
			? (doc) => mentionIndex.getMentionsForTarget(doc)
			: undefined,
		getOutgoingMentionsFromSource: mentionIndex
			? (p) => mentionIndex.getOutgoingMentionsFromSource(p)
			: undefined,
	};
}

export function createStandaloneProseHydrator(
	app: App,
	anyUsesProseSearch: boolean,
	hasBodyScanner: boolean,
	proseIndex: { upsertNote(path: string, text: string, cache?: unknown): void } | undefined,
): (file: TFile, cacheEntry?: ReturnType<App['metadataCache']['getFileCache']>) => Promise<void> {
	return async (file, cacheEntry) => {
		if (
			!anyUsesProseSearch ||
			hasBodyScanner ||
			proseIndex === undefined ||
			typeof app.vault?.cachedRead !== 'function'
		) {
			return;
		}
		try {
			const text = await app.vault.cachedRead(file);
			proseIndex.upsertNote(file.path, text, cacheEntry ?? undefined);
		} catch {
			// Ignore unreadable files in standalone mode
		}
	};
}
