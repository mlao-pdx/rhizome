import { type App, getLanguage, normalizePath, type TFile } from 'obsidian';
import { EMPTY_PROSE_HIERARCHY_STATS, type ProseHierarchyStats } from '@core/scanner';
import {
	hasInternalRhizomeFlag,
	INTERNAL_RHIZOME_CODES,
	type MentionRef,
	type NormalizedDocument,
	normalizeObsidianMetadata,
	type ResolvedEngineConfig,
} from '@core/search';
import type { TemplateDiagnostic, TemplateRuntimeContext } from '@core/templates';
import type { IconPort } from '@ports/icon-port';
import type { LoggerPort } from '@ports/logger-port';
import { hashVaultQueryMatch } from './active-query-roster';
import { copyWithBacklinks, type BacklinkIndex } from './backlink-index';
import { resolveObsidianPlatformFlags } from './codeblock-lifecycle';
import { buildFallbackConfig } from './codemirror/rhizome-analysis-cache';
import {
	type ActiveInlineSubscriber,
	bucketHasActiveSubscriberWith,
	createEmptyPathBucket,
	dispatchProseChangedToBuckets,
	evaluateAndFireBucketChanges,
	fireBucketSubscribers,
	migratePathBucketOnRename,
	type PathSubscriberBucket,
} from './inline-host-buckets';
import { logDeduplicatedInlineWarning } from './inline-import-coordinator';
import type { NormalizedDocumentCache } from './normalized-document-cache';
import { computeHeadingStructureKey, InlineTaskDependencyTracker } from './task-reactive-helpers';
import type { VaultPropertyTypeStore } from './vault-property-type-store';
import {
	resolveDefaultTimeZone,
	toVaultQueryMatch,
	type VaultQueryMatch,
} from './vault-query-runner';

export interface ResolvedInlineHost {
	readonly hostMatch: VaultQueryMatch | null;
	readonly revisionHash: string;
	readonly treeOrderRevisionHash: string;
	readonly proseRevisionHash: string;
	readonly mentionsRevisionHash: string;
	readonly headingStructureKey: string;
}

export interface InlineHostSubscriptionHandlers {
	readonly onChange: () => void;
	readonly onRename?: ((newPath: string) => void) | undefined;
	readonly usesTreeOrder?: boolean | undefined;
	readonly usesProse?: boolean | undefined;
	readonly usesMentions?: boolean | undefined;
}

function unresolvedInlineHost(status: string): ResolvedInlineHost {
	return {
		hostMatch: null,
		revisionHash: status,
		treeOrderRevisionHash: status,
		proseRevisionHash: status,
		mentionsRevisionHash: status,
		headingStructureKey: '',
	};
}

interface MemoizedHostEntry {
	readonly doc: NormalizedDocument;
	readonly projectionRevision: number;
	readonly proseRevision: number;
	readonly docMutationRevision: number;
	readonly hasProse: boolean;
	readonly hasMentions: boolean;
	readonly headingStructureKey: string;
	readonly nnOrder: number | null;
	readonly resolved: ResolvedInlineHost;
}

/**
 * O(1) host-note resolver and per-`sourcePath` change coordinator for inline `◊ ...`
 * expressions across Reading mode and CodeMirror 6 Live Preview, strictly decoupled from
 * `ActiveQueryRoster` and vault-wide query scans.
 */
export class InlineHostResolver {
	private readonly fallbackConfig: ResolvedEngineConfig = buildFallbackConfig({});
	private cachedTimeZone: string | null = null;
	private backlinkDirty = true;
	private nextSubId = 1;
	private readonly bucketsByPath = new Map<string, PathSubscriberBucket>();
	private readonly memoByPath = new Map<string, MemoizedHostEntry>();
	private readonly loggedWarningsByPath = new Map<string, Set<string>>();
	private readonly taskDeps = new InlineTaskDependencyTracker();
	private readonly indexRebuiltListeners = new Set<() => void>();

	constructor(
		private readonly app: App,
		private readonly logger?: LoggerPort,
		private readonly backlinkIndex?: BacklinkIndex,
		private readonly documentCache?: NormalizedDocumentCache,
		private readonly isIgnoredFile?: (file: TFile) => boolean,
		private readonly iconPort?: IconPort,
		private readonly propertyTypeStore?: VaultPropertyTypeStore,
		private treeOrderIndex?: import('./vault-tree-order-index').VaultTreeOrderIndex,
		private mentionIndex?: import('./mention-index').MentionIndex,
	) {}

	setTreeOrderIndex(index: import('./vault-tree-order-index').VaultTreeOrderIndex): void {
		this.treeOrderIndex = index;
	}
	setMentionIndex(index: import('./mention-index').MentionIndex): void {
		this.mentionIndex = index;
	}
	notifyTreeOrderChanged(): void {
		for (const [path, bucket] of [...this.bucketsByPath.entries()]) {
			if (bucketHasActiveSubscriberWith(bucket, (s) => s.usesTreeOrder)) {
				this.checkBucketForChanges(path, bucket);
			}
		}
	}
	notifyProseChanged(changedPaths?: string | ReadonlySet<string>): void {
		dispatchProseChangedToBuckets(this.bucketsByPath, this.memoByPath, changedPaths, (p, b) =>
			this.checkBucketForChanges(p, b),
		);
	}

	get activePathCount(): number {
		return this.bucketsByPath.size;
	}
	hasActivePath(path: string): boolean {
		return (
			typeof path === 'string' &&
			path.length > 0 &&
			this.bucketsByPath.has(normalizePath(path))
		);
	}
	notifyPropertyTypesChanged(): void {
		this.memoByPath.clear();
		this.loggedWarningsByPath.clear();
		if (this.bucketsByPath.size > 0) this.checkAllBucketsForChanges();
	}

	private getEngineConfig(): ResolvedEngineConfig {
		this.cachedTimeZone ??= resolveDefaultTimeZone();
		return this.propertyTypeStore
			? this.propertyTypeStore.getEngineConfig(this.cachedTimeZone)
			: this.fallbackConfig;
	}

	/** Builds a `TemplateRuntimeContext` for inline evaluation against `sourcePath`. */
	buildRuntimeContext(
		sourcePath: string,
		headingLevel: number,
		referenceTimeMs: number = Date.now(),
	): TemplateRuntimeContext {
		const vaultWithGetName = this.app.vault as { getName?: () => string };
		const vaultName =
			typeof vaultWithGetName.getName === 'function' ? vaultWithGetName.getName() : '';
		const language = typeof getLanguage === 'function' ? getLanguage() : 'en';
		const resolvedConfig = this.getEngineConfig();
		const normalizedPath = sourcePath.trim().length > 0 ? normalizePath(sourcePath) : '';
		return {
			sourcePath,
			referenceTimeMs,
			timeZone: this.cachedTimeZone ?? resolvedConfig.timeZone,
			vault: vaultName,
			language,
			platform: resolveObsidianPlatformFlags(this.app),
			headingLevel,
			isReactive: true,
			resolvedConfig,
			...(this.iconPort !== undefined ? { iconPort: this.iconPort } : {}),
			resolveTreeOrderRank: (p) => this.treeOrderIndex?.getRank(p) ?? null,
			isTreeOrderActive: this.treeOrderIndex?.isActive ?? false,
			...(this.documentCache !== undefined
				? {
						taskBlockIndex: this.documentCache.taskBlockIndex,
						onTaskIdConsulted: (id: string) => this.taskDeps.record(normalizedPath, id),
					}
				: {}),
		};
	}

	/**
	 * Synchronously resolves `sourcePath` in O(1) against `NormalizedDocumentCache` and
	 * `BacklinkIndex`. Never scans the vault when `BacklinkIndex` is already built.
	 */
	resolveSync(sourcePath: string): ResolvedInlineHost {
		if (typeof sourcePath !== 'string' || sourcePath.trim().length === 0) {
			return unresolvedInlineHost('null');
		}
		if (this.documentCache !== undefined && !this.documentCache.isReady) {
			return unresolvedInlineHost('pending');
		}
		const normalized = normalizePath(sourcePath);
		const file = this.lookupMarkdownFile(normalized, sourcePath);
		if (!file || (file as { deleted?: boolean }).deleted) {
			this.memoByPath.delete(normalized);
			return unresolvedInlineHost('missing');
		}
		const cache = this.app.metadataCache.getFileCache(file);
		if (
			hasInternalRhizomeFlag(
				cache?.frontmatter,
				INTERNAL_RHIZOME_CODES.DO_NOT_INDEX_OR_QUERY,
			) ||
			this.isIgnoredFile?.(file) === true
		) {
			this.documentCache?.delete(file.path);
			this.memoByPath.delete(normalized);
			return unresolvedInlineHost('ignored');
		}

		const resolveLinkPath = (rawTarget: string, linkSourcePath: string): string | null =>
			this.app.metadataCache.getFirstLinkpathDest?.(rawTarget, linkSourcePath)?.path ?? null;

		const config = this.getEngineConfig();
		let baseDoc: NormalizedDocument | null = null;
		try {
			baseDoc =
				this.documentCache !== undefined
					? this.documentCache.ensureFresh(file, config, resolveLinkPath)
					: normalizeObsidianMetadata(file, cache, config, [], resolveLinkPath);
		} catch {
			baseDoc = null;
		}
		if (baseDoc === null) {
			this.memoByPath.delete(normalized);
			return unresolvedInlineHost('null');
		}

		if (
			this.backlinkIndex !== undefined &&
			(this.backlinkDirty || !this.backlinkIndex.isBuilt)
		) {
			this.backlinkDirty = false;
			if (typeof this.backlinkIndex.reconcile === 'function') this.backlinkIndex.reconcile();
		}

		const projectionRev = this.backlinkIndex?.projectionRevision ?? 0;
		const proseRev = this.documentCache?.bodyScanner?.proseRevision ?? 0;
		const docMutationRev = this.documentCache?.mutationRevision ?? 0;
		const headingStructureKey = computeHeadingStructureKey(cache?.headings);
		const nnOrder = this.treeOrderIndex?.getRank(baseDoc.file.path) ?? null;
		const activeBucket = this.bucketsByPath.get(normalized);
		const bucketNeedsMentions = bucketHasActiveSubscriberWith(
			activeBucket,
			(s) => s.usesMentions,
		);
		const bucketNeedsProse =
			bucketNeedsMentions || bucketHasActiveSubscriberWith(activeBucket, (s) => s.usesProse);
		const memo = this.memoByPath.get(normalized);
		if (
			memo !== undefined &&
			memo.doc === baseDoc &&
			memo.projectionRevision === projectionRev &&
			(!bucketNeedsProse || (memo.hasProse && memo.proseRevision === proseRev)) &&
			(!bucketNeedsMentions ||
				(memo.hasMentions && memo.docMutationRevision === docMutationRev)) &&
			memo.headingStructureKey === headingStructureKey &&
			memo.nnOrder === nnOrder
		) {
			return memo.resolved;
		}

		const isIgnored = (candidate: TFile): boolean =>
			this.isIgnoredFile?.(candidate) === true ||
			hasInternalRhizomeFlag(
				this.app.metadataCache.getFileCache(candidate)?.frontmatter,
				INTERNAL_RHIZOME_CODES.DO_NOT_INDEX_OR_QUERY,
			);
		const docWithBacklinks =
			this.backlinkIndex !== undefined
				? copyWithBacklinks(baseDoc, this.backlinkIndex.snapshot(), file, isIgnored)
				: baseDoc;
		const proseStats: ProseHierarchyStats = bucketNeedsProse
			? (this.documentCache?.bodyScanner?.getProseStats(baseDoc.file.path) ??
				EMPTY_PROSE_HIERARCHY_STATS)
			: EMPTY_PROSE_HIERARCHY_STATS;
		const mentions: readonly MentionRef[] | undefined = bucketNeedsMentions
			? this.mentionIndex?.getMentionsForTarget(docWithBacklinks)
			: undefined;
		const hostMatch = toVaultQueryMatch(
			docWithBacklinks,
			undefined,
			nnOrder,
			proseStats,
			mentions,
		);
		const revisionHash = hashVaultQueryMatch(hostMatch);
		const treeOrderRevisionHash = hashVaultQueryMatch(hostMatch, { includeTreeOrder: true });
		const proseRevisionHash = bucketNeedsProse
			? hashVaultQueryMatch(hostMatch, { includeProse: true })
			: revisionHash;
		const mentionsRevisionHash = bucketNeedsMentions
			? hashVaultQueryMatch(hostMatch, { includeProse: true, includeMentions: true })
			: proseRevisionHash;
		const resolved: ResolvedInlineHost = Object.freeze({
			hostMatch,
			revisionHash,
			treeOrderRevisionHash,
			proseRevisionHash,
			mentionsRevisionHash,
			headingStructureKey,
		});
		if (this.memoByPath.size >= 64 && !this.memoByPath.has(normalized)) {
			const oldest = this.memoByPath.keys().next().value;
			if (oldest !== undefined) this.memoByPath.delete(oldest);
		}
		this.memoByPath.set(normalized, {
			doc: baseDoc,
			projectionRevision: projectionRev,
			proseRevision: proseRev,
			docMutationRevision: docMutationRev,
			hasProse: bucketNeedsProse,
			hasMentions: bucketNeedsMentions,
			headingStructureKey,
			nnOrder,
			resolved,
		});
		return resolved;
	}

	/** Subscribes to metadata, backlink, and rename changes affecting `sourcePath`. */
	subscribe(
		sourcePath: string,
		handlers: InlineHostSubscriptionHandlers,
		signal?: AbortSignal,
	): () => void {
		if (typeof sourcePath !== 'string' || sourcePath.trim().length === 0 || signal?.aborted) {
			return () => {};
		}
		const normalized = normalizePath(sourcePath);
		const needsProsePlane = handlers.usesProse === true || handlers.usesMentions === true;
		if (
			needsProsePlane &&
			this.documentCache?.bodyScanner &&
			!this.documentCache.bodyScanner.isProseHydrated
		) {
			void this.documentCache.bodyScanner.ensureProseIndexReady().then(() => {
				if (!signal?.aborted) this.notifyProseChanged(normalized);
			});
		}
		const sub: ActiveInlineSubscriber = {
			id: this.nextSubId++,
			path: normalized,
			usesTreeOrder: handlers.usesTreeOrder === true,
			usesProse: handlers.usesProse === true,
			usesMentions: handlers.usesMentions === true,
			onChange: handlers.onChange,
			onRename: handlers.onRename,
			signal,
			onAbort: () => this.unsubscribeInternal(sub),
		};
		let bucket = this.bucketsByPath.get(normalized);
		if (!bucket) {
			bucket = createEmptyPathBucket();
			this.bucketsByPath.set(normalized, bucket);
		}
		const wasEmpty = bucket.subs.size === 0;
		bucket.subs.add(sub);
		const initial = this.resolveSync(normalized);
		if (wasEmpty) {
			Object.assign(bucket, {
				lastRevisionHash: initial.revisionHash,
				lastTreeOrderRevisionHash: initial.treeOrderRevisionHash,
				lastProseRevisionHash: initial.proseRevisionHash,
				lastMentionsRevisionHash: initial.mentionsRevisionHash,
				lastHeadingStructureKey: initial.headingStructureKey,
			});
		} else {
			if (sub.usesProse) bucket.lastProseRevisionHash = initial.proseRevisionHash;
			if (sub.usesMentions) bucket.lastMentionsRevisionHash = initial.mentionsRevisionHash;
		}
		signal?.addEventListener('abort', sub.onAbort, { once: true });

		return () => {
			signal?.removeEventListener('abort', sub.onAbort);
			this.unsubscribeInternal(sub);
		};
	}

	/** Notifies the resolver that `path`'s metadata cache entry changed or was deleted. */
	notifyMetadataChanged(path: string): void {
		if (typeof path !== 'string' || path.length === 0) return;
		const normalized = normalizePath(path);
		const typesPath = normalizePath(`${this.app.vault.configDir}/types.json`);
		if (normalized === typesPath) {
			this.notifyPropertyTypesChanged();
			return;
		}
		this.loggedWarningsByPath.delete(normalized);
		this.memoByPath.delete(normalized);

		const fmTypesChanged =
			this.documentCache !== undefined &&
			this.documentCache.syncFrontmatterTypesForPath(normalized, this.getEngineConfig());
		if (fmTypesChanged) {
			this.memoByPath.clear();
		}

		const outgoingLinksChanged =
			this.backlinkIndex !== undefined &&
			(!this.backlinkIndex.isBuilt || this.backlinkIndex.hasSourceChanged(normalized));
		if (outgoingLinksChanged) this.backlinkDirty = true;
		if (this.bucketsByPath.size === 0) return;
		if (outgoingLinksChanged || fmTypesChanged) {
			this.checkAllBucketsForChanges();
			return;
		}
		const directBucket = this.bucketsByPath.get(normalized);
		if (directBucket) this.checkBucketForChanges(normalized, directBucket);
		for (const [bPath, b] of [...this.bucketsByPath.entries()]) {
			if (bPath !== normalized && bucketHasActiveSubscriberWith(b, (s) => s.usesMentions)) {
				this.memoByPath.delete(bPath);
				this.checkBucketForChanges(bPath, b);
			}
		}
	}

	/** Notifies subscribed inline host buckets whose expressions consulted any of `affectedIds`. */
	notifyTaskIdsChanged(affectedIds: ReadonlySet<string>): void {
		for (const hostPath of this.taskDeps.matchingHostPaths(affectedIds)) {
			const bucket = this.bucketsByPath.get(hostPath);
			if (bucket) {
				this.taskDeps.clearPath(hostPath);
				fireBucketSubscribers(this.bucketsByPath, this.taskDeps, hostPath, bucket);
			}
		}
	}

	/** Notifies the resolver that link resolution completed for one or more files. */
	notifyLinksResolved(): void {
		this.backlinkDirty = true;
		if (this.bucketsByPath.size > 0) this.checkAllBucketsForChanges();
	}

	/** Propagates a vault file rename across tracked inline host subscriptions. */
	notifyFileRename(oldPath: string, newPath: string): void {
		if (typeof oldPath !== 'string' || typeof newPath !== 'string' || !oldPath || !newPath)
			return;
		const normOld = normalizePath(oldPath);
		const normNew = normalizePath(newPath);
		this.loggedWarningsByPath.delete(normOld);
		this.taskDeps.renamePath(normOld, normNew);
		this.memoByPath.delete(normOld);
		this.memoByPath.delete(normNew);
		this.backlinkDirty = true;
		migratePathBucketOnRename(this.bucketsByPath, normOld, normNew);
		if (this.bucketsByPath.size > 0) this.checkAllBucketsForChanges();
	}

	/** Notifies active inline subscribers after cold vault readiness or full index rebuild. */
	notifyIndexRebuilt(): void {
		this.memoByPath.clear();
		this.loggedWarningsByPath.clear();
		this.backlinkDirty = true;
		if (this.bucketsByPath.size > 0) this.checkAllBucketsForChanges();
		for (const listener of [...this.indexRebuiltListeners]) {
			try {
				listener();
			} catch {
				// Ignore subscriber callback error
			}
		}
	}

	subscribeIndexRebuilt(listener: () => void, signal?: AbortSignal): () => void {
		if (signal?.aborted) return () => {};
		this.indexRebuiltListeners.add(listener);
		const onAbort = () => this.indexRebuiltListeners.delete(listener);
		signal?.addEventListener('abort', onAbort, { once: true });
		return () => {
			signal?.removeEventListener('abort', onAbort);
			this.indexRebuiltListeners.delete(listener);
		};
	}

	/**
	 * Logs a deduplicated `'warn'` entry (`source: 'template.inline'`) with vault-derived
	 * `sourcePath`, `expr`, and `diagnostic.issue` wrapped in `markSensitive(...)`.
	 */
	logInlineWarningOnce(
		sourcePath: string,
		expr: string,
		diagnostic: Pick<TemplateDiagnostic, 'code' | 'issue'>,
	): void {
		logDeduplicatedInlineWarning(
			this.logger,
			this.loggedWarningsByPath,
			sourcePath.trim().length > 0 ? normalizePath(sourcePath) : '<detached>',
			sourcePath,
			expr,
			diagnostic,
		);
	}

	/** Clears all active subscriptions and caches on plugin unload. */
	dispose(): void {
		for (const bucket of this.bucketsByPath.values()) {
			for (const sub of bucket.subs) sub.signal?.removeEventListener('abort', sub.onAbort);
		}
		this.bucketsByPath.clear();
		this.memoByPath.clear();
		this.loggedWarningsByPath.clear();
		this.taskDeps.clearAll();
		this.indexRebuiltListeners.clear();
	}

	private unsubscribeInternal(sub: ActiveInlineSubscriber): void {
		const bucket = this.bucketsByPath.get(sub.path);
		if (!bucket) return;
		bucket.subs.delete(sub);
		if (bucket.subs.size === 0) {
			this.bucketsByPath.delete(sub.path);
			this.loggedWarningsByPath.delete(sub.path);
			this.taskDeps.clearPath(sub.path);
		}
	}

	private checkBucketForChanges(path: string, bucket: PathSubscriberBucket): void {
		evaluateAndFireBucketChanges(this.bucketsByPath, this.taskDeps, path, bucket, (p) =>
			this.resolveSync(p),
		);
	}

	private checkAllBucketsForChanges(): void {
		for (const [path, bucket] of [...this.bucketsByPath.entries()])
			this.checkBucketForChanges(path, bucket);
	}

	private lookupMarkdownFile(normalized: string, rawPath: string): TFile | null {
		return (
			this.app.vault.getFileByPath(normalized) ??
			this.app.vault
				.getMarkdownFiles()
				.find((f) => f.path === normalized || f.path === rawPath) ??
			null
		);
	}
}
