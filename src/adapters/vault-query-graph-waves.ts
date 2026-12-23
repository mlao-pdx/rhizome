import type { App, TFile } from 'obsidian';
import { deepFreeze } from '@core/cache/deep-freeze';
import {
	CalendarShiftMemo,
	collectQueryTargetCoercionDiagnostics,
	createGraphEvaluationContext,
	evaluateDoc,
	getExecutionPlan,
	normalizeObsidianMetadata,
	VaultGraphSnapshot,
	type BacklinkRef,
	type DocumentDiagnostic,
	type DocumentEvaluationContext,
	type NormalizedDocument,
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
import {
	collectStandaloneFileEntries,
	type ExecutableWaveEntry,
} from './vault-query-streaming-scan';

interface MaterializedPassDoc {
	readonly doc: NormalizedDocument;
	readonly file: TFile;
	readonly getBacklinks: () => readonly BacklinkRef[];
	readonly projectMatch: () => VaultQueryMatch;
	sharedMatch: VaultQueryMatch | undefined;
}

export interface MultiWaveScanEnv {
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
	readonly resolvedConfig: ResolvedEngineConfig;
	readonly rawRefTimeMs: number;
	readonly resolveLinkPath: ResolveLinkPathFn;
	readonly priorQueryPaths: Readonly<Record<string, readonly string[]>> | undefined;
	readonly executionWaves: readonly (readonly ExecutableWaveEntry[])[];
	readonly propDiagnosticsAggregator: QueriedPropertyDiagnosticsAggregator;
	readonly shiftMemo: CalendarShiftMemo;
	readonly logger: LoggerPort | undefined;
	readonly taskBlockIndex?: TaskBlockIndexPort | undefined;
	readonly onTaskIdConsulted?: ((id: string) => void) | undefined;
	readonly getTreeOrderRank?: ((path: string) => number | null) | undefined;
}

export async function runGraphMultiWavePass(env: MultiWaveScanEnv): Promise<{
	readonly notesScanned: number;
	readonly addedUncachedNotes: number;
	readonly projectMs: number;
}> {
	let notesScanned = 0;
	let addedUncachedNotes = 0;
	let projectMs = 0;

	const passDocs: MaterializedPassDoc[] = [];
	const passDocByPath = new Map<string, MaterializedPassDoc>();

	if (env.cache !== undefined && env.vaultFiles !== undefined) {
		for (const file of env.vaultFiles) {
			const doc = env.cache.get(file.path);
			if (doc === undefined) continue;
			notesScanned++;
			await env.maybeHydrateStandaloneProse(file);
			let cachedProjection: CachedMatchProjection | undefined;
			const resolveRank = (): number | null => env.getTreeOrderRank?.(file.path) ?? null;
			const getBacklinks = (): readonly BacklinkRef[] => {
				if (env.backlinks === undefined) return EMPTY_BACKLINKS;
				cachedProjection ??= getOrUpdateCachedProjection(
					doc,
					env.backlinks,
					file,
					env.isIgnoredFile,
					resolveRank(),
				);
				return cachedProjection.match.backlinks;
			};
			const projectMatch = (): VaultQueryMatch => {
				cachedProjection ??= getOrUpdateCachedProjection(
					doc,
					env.backlinks,
					file,
					env.isIgnoredFile,
					resolveRank(),
				);
				return cachedProjection.match;
			};
			const item: MaterializedPassDoc = {
				doc,
				file,
				getBacklinks,
				projectMatch,
				sharedMatch: undefined,
			};
			passDocs.push(item);
			passDocByPath.set(doc.file.path, item);
		}
	} else {
		const { entries: standaloneEntries, fmTypes: standaloneFmTypes } =
			collectStandaloneFileEntries(env.app, env.resolvedConfig, env.isIgnoredOpt);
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
			const baseCtx = createBacklinkContext(env.backlinks, file, env.isIgnoredFile);
			const getBacklinks = (): readonly BacklinkRef[] =>
				baseCtx ? baseCtx.backlinks() : (doc.backlinks ?? EMPTY_BACKLINKS);
			const projectMatch = (): VaultQueryMatch =>
				toVaultQueryMatch(
					doc,
					baseCtx?.backlinks(),
					env.getTreeOrderRank?.(file.path) ?? null,
				);
			const item: MaterializedPassDoc = {
				doc,
				file,
				getBacklinks,
				projectMatch,
				sharedMatch: undefined,
			};
			passDocs.push(item);
			passDocByPath.set(doc.file.path, item);
		}
	}

	const lazyBacklinkPathsResolver =
		env.backlinks !== undefined
			? (targetPath: string): readonly string[] => {
					const item = passDocByPath.get(targetPath);
					if (!item) return [];
					const sources = env.backlinks!.get(item.file);
					if (!sources || sources.size === 0) return [];
					const out: string[] = [];
					for (const [sourceFile, count] of sources) {
						if (
							count > 0 &&
							!(sourceFile as { deleted?: boolean }).deleted &&
							!env.isIgnoredFile(sourceFile)
						) {
							out.push(sourceFile.path);
						}
					}
					return out;
				}
			: undefined;

	const graphSnapshot = new VaultGraphSnapshot(
		passDocs.map((p) => p.doc),
		lazyBacklinkPathsResolver,
	);
	const getBacklinksForDoc = (d: NormalizedDocument): readonly BacklinkRef[] =>
		passDocByPath.get(d.file.path)?.getBacklinks() ?? EMPTY_BACKLINKS;
	const priorQueryDocs = new Map<string, readonly NormalizedDocument[]>();
	if (env.priorQueryPaths) {
		for (const [priorName, paths] of Object.entries(env.priorQueryPaths)) {
			const resolvedDocs: NormalizedDocument[] = [];
			for (const p of paths) {
				const item = passDocByPath.get(p);
				if (item) resolvedDocs.push(item.doc);
			}
			priorQueryDocs.set(priorName, resolvedDocs);
		}
	}

	const extraDiagsByPath = new Map<string, DocumentDiagnostic[]>();
	for (let w = 0; w < env.executionWaves.length; w++) {
		const wave = env.executionWaves[w]!;
		const waveExpectations: UnassignedTargetExpectation[] = [];
		for (let j = 0; j < wave.length; j++) {
			for (const exp of getExecutionPlan(wave[j]!.prepared).unassignedTargetExpectations) {
				waveExpectations.push(exp);
			}
		}
		const graphCtx = createGraphEvaluationContext(
			graphSnapshot,
			priorQueryDocs,
			getBacklinksForDoc,
		);
		for (let i = 0; i < passDocs.length; i++) {
			const item = passDocs[i]!;
			const docCtx: DocumentEvaluationContext = {
				backlinks: item.getBacklinks,
				graphContext: graphCtx,
				...(env.proseIndex !== undefined ? { proseIndex: env.proseIndex } : {}),
				...(env.taskBlockIndex !== undefined ? { taskBlockIndex: env.taskBlockIndex } : {}),
				...(env.onTaskIdConsulted !== undefined
					? { onTaskIdConsulted: env.onTaskIdConsulted }
					: {}),
				...(env.getTreeOrderRank !== undefined
					? { getTreeOrderRank: env.getTreeOrderRank }
					: {}),
			};
			if (waveExpectations.length > 0) {
				const waveDiags = collectQueryTargetCoercionDiagnostics(
					item.doc,
					waveExpectations,
					env.resolvedConfig,
					env.rawRefTimeMs,
					docCtx,
				);
				if (waveDiags.length > 0) {
					let list = extraDiagsByPath.get(item.file.path);
					if (!list) {
						list = [];
						extraDiagsByPath.set(item.file.path, list);
					}
					list.push(...waveDiags);
				}
			}
			for (let j = 0; j < wave.length; j++) {
				const entry = wave[j]!;
				if (evaluateDoc(item.doc, entry.prepared, docCtx, env.shiftMemo)) {
					if (item.sharedMatch === undefined) {
						const projectStartedAt = Date.now();
						item.sharedMatch = item.projectMatch();
						projectMs += Date.now() - projectStartedAt;
					}
					entry.bucket.push(item.sharedMatch);
					entry.matchedDocs.push(item.doc);
				}
			}
		}
		for (let j = 0; j < wave.length; j++) {
			const entry = wave[j]!;
			priorQueryDocs.set(entry.name, entry.matchedDocs);
		}
	}

	for (let i = 0; i < passDocs.length; i++) {
		const item = passDocs[i]!;
		const extra = extraDiagsByPath.get(item.file.path);
		env.propDiagnosticsAggregator.recordNote(
			item.file.path,
			extra && extra.length > 0 ? [...item.doc.diagnostics, ...extra] : item.doc.diagnostics,
		);
	}

	return { notesScanned, addedUncachedNotes, projectMs };
}
