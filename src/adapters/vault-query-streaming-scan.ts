import type { App, TFile } from 'obsidian';
import {
	buildProseHierarchyStats,
	EMPTY_PROSE_HIERARCHY_STATS,
	type ProseHierarchyStats,
} from '@core/scanner';
import { deepFreeze } from '@core/cache/deep-freeze';
import {
	CalendarShiftMemo,
	collectQueryTargetCoercionDiagnostics,
	EMPTY_FROZEN_ARRAY,
	evaluateDoc,
	extractFrontmatterKeyTypesFromRecord,
	hasInternalRhizomeFlag,
	INTERNAL_RHIZOME_CODES,
	joinInferredPropertyTypes,
	normalizeObsidianMetadata,
	type DocumentEvaluationContext,
	type MentionRef,
	type NormalizedDocument,
	type PreparedQuery,
	type PropertyTypeRegistry,
	type ProseIndex,
	type ResolvedEngineConfig,
	type ResolveLinkPathFn,
	type UnassignedTargetExpectation,
} from '@core/search';
import type { VaultQueryMatch } from '@core/templates';
import type { LoggerPort } from '@ports/logger-port';
import type { TaskBlockIndexPort } from '@ports/task-block-index-port';
import type { BacklinkSnapshot } from './backlink-index';
import { markSensitive } from './logger-format';
import type { NormalizedDocumentCache } from './normalized-document-cache';
import type { QueriedPropertyDiagnosticsAggregator } from './vault-query-logging';
import {
	type CachedMatchProjection,
	createBacklinkContext,
	EMPTY_BACKLINKS,
	getOrUpdateCachedProjection,
	toVaultQueryMatch,
} from './vault-query-projection';

export interface ExecutableWaveEntry {
	readonly name: string;
	readonly prepared: PreparedQuery;
	readonly bucket: VaultQueryMatch[];
	readonly matchedDocs: NormalizedDocument[];
}

export interface StandaloneFileEntry {
	readonly file: TFile;
	readonly cacheEntry: ReturnType<App['metadataCache']['getFileCache']>;
}

export function collectStandaloneFileEntries(
	app: App,
	resolvedConfig: ResolvedEngineConfig,
	isIgnoredOpt: ((file: TFile) => boolean) | undefined,
): {
	readonly entries: StandaloneFileEntry[];
	readonly fmTypes: PropertyTypeRegistry;
} {
	const fmTypes = Object.create(null) as PropertyTypeRegistry;
	const entries: StandaloneFileEntry[] = [];
	for (const f of app.vault.getMarkdownFiles()) {
		if ((f as { deleted?: boolean }).deleted) continue;
		const ce = app.metadataCache.getFileCache(f);
		if (
			hasInternalRhizomeFlag(ce?.frontmatter, INTERNAL_RHIZOME_CODES.DO_NOT_INDEX_OR_QUERY) ||
			isIgnoredOpt?.(f) === true
		) {
			continue;
		}
		entries.push({ file: f, cacheEntry: ce });
		const local = extractFrontmatterKeyTypesFromRecord(
			ce?.frontmatter,
			resolvedConfig.timeZone,
			resolvedConfig.propertyTypes,
		);
		for (const k of Object.keys(local)) {
			const joined = joinInferredPropertyTypes(fmTypes[k], local[k]);
			if (joined !== undefined) {
				fmTypes[k] = joined;
			}
		}
	}
	return { entries, fmTypes };
}

export interface StreamingScanEnv {
	readonly app: App;
	readonly cache: NormalizedDocumentCache | undefined;
	readonly vaultFiles: readonly TFile[] | undefined;
	readonly backlinks: BacklinkSnapshot | undefined;
	readonly isIgnoredFile: (file: TFile) => boolean;
	readonly isIgnoredOpt: ((file: TFile) => boolean) | undefined;
	readonly proseIndex: ProseIndex | undefined;
	readonly maybeHydrateStandaloneProse: (
		file: TFile,
		cacheEntry?: ReturnType<App['metadataCache']['getFileCache']>,
	) => Promise<void>;
	readonly allExpectations: readonly UnassignedTargetExpectation[];
	readonly resolvedConfig: ResolvedEngineConfig;
	readonly rawRefTimeMs: number;
	readonly resolveLinkPath: ResolveLinkPathFn;
	readonly propDiagnosticsAggregator: QueriedPropertyDiagnosticsAggregator;
	readonly executableQueries: readonly ExecutableWaveEntry[];
	readonly shiftMemo: CalendarShiftMemo;
	readonly logger: LoggerPort | undefined;
	readonly taskBlockIndex?: TaskBlockIndexPort | undefined;
	readonly onTaskIdConsulted?: ((id: string) => void) | undefined;
	readonly getTreeOrderRank?: ((path: string) => number | null) | undefined;
	readonly getProseStats?: ((path: string) => ProseHierarchyStats) | undefined;
	readonly getMentionsForDoc?: ((doc: NormalizedDocument) => readonly MentionRef[]) | undefined;
}

export async function runStreamingSingleWavePass(env: StreamingScanEnv): Promise<{
	readonly notesScanned: number;
	readonly addedUncachedNotes: number;
	readonly projectMs: number;
}> {
	let notesScanned = 0;
	let addedUncachedNotes = 0;
	let projectMs = 0;

	if (env.cache !== undefined && env.vaultFiles !== undefined) {
		for (const file of env.vaultFiles) {
			const doc = env.cache.get(file.path);
			if (doc === undefined) continue;
			notesScanned++;
			await env.maybeHydrateStandaloneProse(file);

			let cachedProjection: CachedMatchProjection | undefined;
			const resolveRank = (): number | null => env.getTreeOrderRank?.(file.path) ?? null;
			const resolveProse = (): ProseHierarchyStats =>
				env.getProseStats?.(file.path) ?? EMPTY_PROSE_HIERARCHY_STATS;
			const resolveMentions = (): readonly MentionRef[] =>
				env.getMentionsForDoc
					? env.getMentionsForDoc(doc)
					: (doc.mentions ?? EMPTY_FROZEN_ARRAY);
			const ctx: DocumentEvaluationContext | undefined =
				env.backlinks !== undefined ||
				env.proseIndex !== undefined ||
				env.taskBlockIndex !== undefined ||
				env.onTaskIdConsulted !== undefined ||
				env.getTreeOrderRank !== undefined ||
				env.getProseStats !== undefined ||
				env.getMentionsForDoc !== undefined
					? {
							backlinks:
								env.backlinks !== undefined
									? () => {
											cachedProjection ??= getOrUpdateCachedProjection(
												doc,
												env.backlinks,
												file,
												env.isIgnoredFile,
												resolveRank(),
												resolveProse(),
												resolveMentions(),
											);
											return cachedProjection.match.backlinks;
										}
									: () => EMPTY_BACKLINKS,
							...(env.getMentionsForDoc !== undefined
								? { mentions: resolveMentions }
								: {}),
							...(env.proseIndex !== undefined ? { proseIndex: env.proseIndex } : {}),
							...(env.taskBlockIndex !== undefined
								? { taskBlockIndex: env.taskBlockIndex }
								: {}),
							...(env.onTaskIdConsulted !== undefined
								? { onTaskIdConsulted: env.onTaskIdConsulted }
								: {}),
							...(env.getTreeOrderRank !== undefined
								? { getTreeOrderRank: env.getTreeOrderRank }
								: {}),
							...(env.getProseStats !== undefined
								? { getProseStats: env.getProseStats }
								: {}),
						}
					: undefined;
			const extraDiags =
				env.allExpectations.length > 0
					? collectQueryTargetCoercionDiagnostics(
							doc,
							env.allExpectations,
							env.resolvedConfig,
							env.rawRefTimeMs,
							ctx,
						)
					: EMPTY_FROZEN_ARRAY;
			env.propDiagnosticsAggregator.recordNote(
				file.path,
				extraDiags.length > 0 ? [...doc.diagnostics, ...extraDiags] : doc.diagnostics,
			);

			let sharedMatch: VaultQueryMatch | undefined;
			for (const entry of env.executableQueries) {
				if (evaluateDoc(doc, entry.prepared, ctx, env.shiftMemo)) {
					if (sharedMatch === undefined) {
						const projectStartedAt = Date.now();
						cachedProjection ??= getOrUpdateCachedProjection(
							doc,
							env.backlinks,
							file,
							env.isIgnoredFile,
							resolveRank(),
							resolveProse(),
							resolveMentions(),
						);
						sharedMatch = cachedProjection.match;
						projectMs += Date.now() - projectStartedAt;
					}
					entry.bucket.push(sharedMatch);
				}
			}
		}
		return { notesScanned, addedUncachedNotes, projectMs };
	}

	const { entries: standaloneEntries, fmTypes: standaloneFmTypes } = collectStandaloneFileEntries(
		env.app,
		env.resolvedConfig,
		env.isIgnoredOpt,
	);
	for (const { file, cacheEntry } of standaloneEntries) {
		notesScanned++;
		if (cacheEntry === null) {
			addedUncachedNotes++;
		}
		let doc: NormalizedDocument;
		try {
			doc = normalizeObsidianMetadata(
				file,
				cacheEntry,
				env.resolvedConfig,
				[],
				env.resolveLinkPath,
				[],
				standaloneFmTypes,
			);
		} catch (error) {
			env.logger?.log(
				'warn',
				`Skipped note that failed normalization: ${markSensitive(file.path)}`,
				{
					source: 'query.run',
					error: String(error),
				},
			);
			continue;
		}
		deepFreeze(doc);
		await env.maybeHydrateStandaloneProse(file, cacheEntry);
		const baseBacklinkCtx = createBacklinkContext(env.backlinks, file, env.isIgnoredFile);
		const standaloneProse = (): ProseHierarchyStats => {
			if (env.getProseStats) return env.getProseStats(file.path);
			const h = env.proseIndex?.getHierarchy(file.path);
			return h ? buildProseHierarchyStats(h) : EMPTY_PROSE_HIERARCHY_STATS;
		};
		const standaloneMentions = (): readonly MentionRef[] =>
			env.getMentionsForDoc
				? env.getMentionsForDoc(doc)
				: (doc.mentions ?? EMPTY_FROZEN_ARRAY);
		const ctx: DocumentEvaluationContext | undefined =
			baseBacklinkCtx !== undefined ||
			env.proseIndex !== undefined ||
			env.taskBlockIndex !== undefined ||
			env.onTaskIdConsulted !== undefined ||
			env.getTreeOrderRank !== undefined ||
			env.getProseStats !== undefined ||
			env.getMentionsForDoc !== undefined
				? {
						backlinks: baseBacklinkCtx
							? baseBacklinkCtx.backlinks
							: () => doc.backlinks ?? EMPTY_BACKLINKS,
						mentions: standaloneMentions,
						...(env.proseIndex !== undefined ? { proseIndex: env.proseIndex } : {}),
						...(env.taskBlockIndex !== undefined
							? { taskBlockIndex: env.taskBlockIndex }
							: {}),
						...(env.onTaskIdConsulted !== undefined
							? { onTaskIdConsulted: env.onTaskIdConsulted }
							: {}),
						...(env.getTreeOrderRank !== undefined
							? { getTreeOrderRank: env.getTreeOrderRank }
							: {}),
						getProseStats: (p) => {
							if (env.getProseStats) return env.getProseStats(p);
							const h = env.proseIndex?.getHierarchy(p);
							return h ? buildProseHierarchyStats(h) : EMPTY_PROSE_HIERARCHY_STATS;
						},
					}
				: undefined;
		const extraDiags =
			env.allExpectations.length > 0
				? collectQueryTargetCoercionDiagnostics(
						doc,
						env.allExpectations,
						env.resolvedConfig,
						env.rawRefTimeMs,
						ctx,
					)
				: EMPTY_FROZEN_ARRAY;
		env.propDiagnosticsAggregator.recordNote(
			file.path,
			extraDiags.length > 0 ? [...doc.diagnostics, ...extraDiags] : doc.diagnostics,
		);

		let sharedMatch: VaultQueryMatch | undefined;
		for (const entry of env.executableQueries) {
			if (evaluateDoc(doc, entry.prepared, ctx, env.shiftMemo)) {
				if (sharedMatch === undefined) {
					const projectStartedAt = Date.now();
					sharedMatch = toVaultQueryMatch(
						doc,
						ctx?.backlinks(),
						env.getTreeOrderRank?.(file.path) ?? null,
						standaloneProse(),
						standaloneMentions(),
					);
					projectMs += Date.now() - projectStartedAt;
				}
				entry.bucket.push(sharedMatch);
			}
		}
	}

	return { notesScanned, addedUncachedNotes, projectMs };
}
