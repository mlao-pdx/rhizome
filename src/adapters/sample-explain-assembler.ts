import { BoundedLruMap } from '@core/cache/bounded-lru-map';
import { XxHash64Accumulator } from '@core/hash/xxhash64';
import {
	collectQueryTargetCoercionDiagnostics,
	type ExplainConceptKey,
	extractFrontmatterKeyTypesFromRecord,
	joinInferredPropertyTypes,
	type NormalizedDocument,
	normalizeObsidianMetadata,
	type PropertyTypeRegistry,
	type ResolvedEngineConfig,
	type UnassignedTargetExpectation,
} from '@core/search';
import {
	buildConceptsReferenceCallout,
	buildQueryExplainCallouts,
	buildTemplateExplainPlanCallout,
	type CoercionInspectableDocument,
	type ParsedRhizomeTemplate,
	type QuerySampleMetrics,
	type RenderTelemetryCollector,
	type TemplateFolderConfig,
	type TemplateRenderResult,
	type TemplateRuntimeContext,
} from '@core/templates';
import type RhizomePlugin from '../main';
import { lookupVaultMarkdownFile } from './codeblock-lifecycle';
import { resolveHostDocument } from './vault-query-runner';

const MAX_COERCION_DIGEST_ENTRIES = 64;

const coercionDigestMemo = new WeakMap<
	RhizomePlugin,
	{ readonly stateRevision: number; readonly byKeysSig: BoundedLruMap<string, string> }
>();

function collectVaultCoercionDocuments(
	plugin: RhizomePlugin,
	resolvedConfig: ResolvedEngineConfig,
): CoercionInspectableDocument[] {
	const results: CoercionInspectableDocument[] = [];
	if (plugin.documentCache && plugin.documentCache.size > 0) {
		for (const [, doc] of plugin.documentCache.entries()) {
			if (doc.diagnostics.length > 0 || doc.propertyOccurrences.length > 0) {
				results.push(doc);
			}
		}
		return results;
	}
	const mdFiles = plugin.app.vault.getMarkdownFiles();
	const fmTypes = Object.create(null) as PropertyTypeRegistry;
	for (const f of mdFiles) {
		if ((f as { deleted?: boolean }).deleted || plugin.isIgnoredNote(f)) continue;
		const ce = plugin.app.metadataCache.getFileCache(f);
		const local = extractFrontmatterKeyTypesFromRecord(
			ce?.frontmatter,
			resolvedConfig.timeZone,
			resolvedConfig.propertyTypes,
		);
		for (const k of Object.keys(local)) {
			const joined = joinInferredPropertyTypes(fmTypes[k], local[k]);
			if (joined !== undefined) fmTypes[k] = joined;
		}
	}
	for (const file of mdFiles) {
		if ((file as { deleted?: boolean }).deleted || plugin.isIgnoredNote(file)) continue;
		const cacheEntry = plugin.app.metadataCache.getFileCache(file);
		try {
			const normalized = normalizeObsidianMetadata(
				file,
				cacheEntry,
				resolvedConfig,
				[],
				undefined,
				[],
				fmTypes,
			);
			if (normalized.diagnostics.length > 0 || normalized.propertyOccurrences.length > 0) {
				results.push(normalized);
			}
		} catch {
			// Skip unreadable metadata
		}
	}
	return results;
}

/**
 * Returns a lazy, once-materialized `Iterable<CoercionInspectableDocument>` across the vault so
 * repeated consumers (`buildQueryExplainCallouts` and `computeCoercionDiagnosticsDigest`) scan at most once.
 */
export function createVaultCoercionIterable(
	plugin: RhizomePlugin,
	resolvedConfig: ResolvedEngineConfig,
): Iterable<CoercionInspectableDocument> {
	let materialized: CoercionInspectableDocument[] | null = null;
	return {
		[Symbol.iterator](): Iterator<CoercionInspectableDocument> {
			materialized ??= collectVaultCoercionDocuments(plugin, resolvedConfig);
			return materialized[Symbol.iterator]();
		},
	};
}

/**
 * Computes a deterministic xxHash64 digest of vault-wide property coercion diagnostics affecting
 * `queriedKeys` and `unassignedExpectations`, memoized per `stateRevision` in a `BoundedLruMap`.
 */
export function computeCoercionDiagnosticsDigest(
	plugin: RhizomePlugin,
	queriedKeys: ReadonlySet<string>,
	unassignedExpectations: readonly UnassignedTargetExpectation[],
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	documents: Iterable<CoercionInspectableDocument>,
): string {
	if (queriedKeys.size === 0 && unassignedExpectations.length === 0) return '';
	const canMemoize = unassignedExpectations.length === 0;
	const keysSig = canMemoize ? [...queriedKeys].sort().join('\0') : '';
	const rosterRev = plugin.activeQueryRoster?.stateRevision;
	if (canMemoize && typeof rosterRev === 'number') {
		const cached = coercionDigestMemo.get(plugin);
		if (cached && cached.stateRevision === rosterRev) {
			const hit = cached.byKeysSig.get(keysSig);
			if (hit !== undefined) return hit;
		}
	}

	const matchAll = queriedKeys.has('*');
	const entries: string[] = [];
	for (const doc of documents) {
		for (const d of doc.diagnostics) {
			const lower = d.propertyKey.toLowerCase();
			if (matchAll || queriedKeys.has(lower)) {
				entries.push(`${doc.file.path}\0${lower}\0${d.expectedType}\0${d.rawValue}`);
			}
		}
		if (unassignedExpectations.length > 0) {
			const targetDiags = collectQueryTargetCoercionDiagnostics(
				doc,
				unassignedExpectations,
				resolvedConfig,
				referenceTimeMs,
			);
			for (let i = 0; i < targetDiags.length; i++) {
				const d = targetDiags[i]!;
				entries.push(
					`${doc.file.path}\0${d.propertyKey.toLowerCase()}\0${d.expectedType}\0${d.rawValue}`,
				);
			}
		}
	}

	let digest = '';
	if (entries.length > 0) {
		entries.sort();
		const acc = new XxHash64Accumulator();
		acc.updateTag(0x43, entries.length);
		for (const item of entries) acc.updateString(item);
		digest = acc.digest().hex;
	}

	if (canMemoize && typeof rosterRev === 'number') {
		let bucket = coercionDigestMemo.get(plugin);
		if (!bucket || bucket.stateRevision !== rosterRev) {
			bucket = {
				stateRevision: rosterRev,
				byKeysSig: new BoundedLruMap<string, string>(MAX_COERCION_DIGEST_ENTRIES),
			};
			coercionDigestMemo.set(plugin, bucket);
		}
		bucket.byKeysSig.set(keysSig, digest);
	}
	return digest;
}

function resolveSampleHostDoc(
	plugin: RhizomePlugin,
	sourcePath: string,
	fromPath: string | null,
	isTemplatePreview: boolean,
	resolvedConfig: ResolvedEngineConfig,
): NormalizedDocument | null {
	const effectiveHostPath = fromPath ?? sourcePath;
	if (isTemplatePreview || effectiveHostPath.length === 0) return null;
	if (plugin.backlinkIndex && !plugin.backlinkIndex.isBuilt) {
		plugin.backlinkIndex.reconcile();
	}
	return (
		resolveHostDocument(
			plugin.app,
			effectiveHostPath,
			resolvedConfig,
			undefined,
			plugin.loggerAdapter,
			plugin.backlinkIndex?.snapshot(),
			(f) => plugin.isIgnoredNote(f),
			plugin.documentCache,
		) ?? null
	);
}

/**
 * Assembles the ordered `rhizome-sample` Explain Stack Markdown (`[!danger]+` callouts floated
 * first, followed by collapsed `Template Walkthrough`, `Query <name>`, and `Concepts Reference`).
 */
export function assembleExplainStackMarkdown(params: {
	readonly plugin: RhizomePlugin;
	readonly source: string;
	readonly sourcePath: string;
	readonly parsed: ParsedRhizomeTemplate;
	readonly renderResult: TemplateRenderResult;
	readonly runtimeCtx: TemplateRuntimeContext;
	readonly folderConfig: TemplateFolderConfig;
	readonly isNewNoteMode: boolean;
	readonly metricsByName: ReadonlyMap<string, QuerySampleMetrics>;
	readonly lazyHostDocsByName: ReadonlyMap<string, NormalizedDocument | null>;
	readonly telemetry: RenderTelemetryCollector;
	readonly stagedYamlChars: number;
	readonly pinnedFromPath?: string | null | undefined;
	readonly coercionDocs?: Iterable<CoercionInspectableDocument> | undefined;
}): {
	readonly explainMarkdown: string;
	readonly queriedKeysUnion: ReadonlySet<string>;
	readonly unassignedExpectations: readonly UnassignedTargetExpectation[];
	readonly coercionDigest: string;
	readonly failedQueryCount: number;
} {
	const resolvedConfig = params.runtimeCtx.resolvedConfig!;
	const referenceTimeMs = params.runtimeCtx.referenceTimeMs ?? Date.now();
	const fromPath = params.pinnedFromPath ?? null;
	const coercionDocs =
		params.coercionDocs ??
		(params.parsed.env.queries.length > 0
			? createVaultCoercionIterable(params.plugin, resolvedConfig)
			: []);
	const hostDoc = resolveSampleHostDoc(
		params.plugin,
		params.sourcePath,
		fromPath,
		params.isNewNoteMode,
		resolvedConfig,
	);
	const pinnedFromMissing =
		fromPath !== null && lookupVaultMarkdownFile(params.plugin, fromPath) === undefined;

	const queryExplainRes = buildQueryExplainCallouts({
		queries: params.parsed.env.queries,
		resolvedConfig,
		referenceTimeMs,
		folderConfig: params.folderConfig,
		hostDoc,
		isNewNoteMode: params.isNewNoteMode,
		metricsByName: params.metricsByName,
		lazyHostDocsByName: params.lazyHostDocsByName,
		coercionDocuments: params.parsed.env.queries.length > 0 ? coercionDocs : undefined,
		frontmatterTypes: params.plugin.documentCache?.getFrontmatterTypes(),
		imports: params.plugin.exportValueCache?.buildQueryImportsMap(),
		isTreeOrderActive:
			params.runtimeCtx.isTreeOrderActive ?? params.plugin.treeOrderIndex?.isActive,
		getTreeOrderRank:
			params.runtimeCtx.resolveTreeOrderRank ??
			((p: string) => params.plugin.treeOrderIndex?.getRank(p) ?? null),
	});

	const templateExplainRes = buildTemplateExplainPlanCallout({
		source: params.source,
		parsed: params.parsed,
		renderResult: params.renderResult,
		runtimeContext: params.runtimeCtx,
		metricsByName: params.metricsByName,
		waveByQueryName: queryExplainRes.waveByQueryName,
		lazyQueryNames: queryExplainRes.lazyQueryNames,
		telemetry: params.telemetry,
		stagedYamlChars: params.stagedYamlChars,
		fileSources: params.parsed.env.fileSources,
		fileLineOffsets: params.parsed.env.fileLineOffsets,
		pinnedFromPath: fromPath,
		pinnedFromMissing,
		exportOwnersByPath: params.plugin.exportGraph?.getAllHealthyOwners(),
	});

	const mergedConcepts = new Set<ExplainConceptKey>([
		...queryExplainRes.triggeredConcepts,
		...templateExplainRes.triggeredConcepts,
	]);
	const conceptsMarkdown = buildConceptsReferenceCallout(
		mergedConcepts,
		referenceTimeMs,
		resolvedConfig.timeZone,
	);

	const explainMarkdown = [
		...(!params.renderResult.ok ? [templateExplainRes.calloutMarkdown] : []),
		...queryExplainRes.failedCallouts,
		...(params.renderResult.ok ? [templateExplainRes.calloutMarkdown] : []),
		...queryExplainRes.nonFailedCallouts,
		conceptsMarkdown,
	]
		.filter((s) => s.length > 0)
		.join('\n\n');

	const coercionDigest = computeCoercionDiagnosticsDigest(
		params.plugin,
		queryExplainRes.queriedKeysUnion,
		queryExplainRes.unassignedExpectations,
		resolvedConfig,
		referenceTimeMs,
		coercionDocs,
	);

	return {
		explainMarkdown,
		queriedKeysUnion: queryExplainRes.queriedKeysUnion,
		unassignedExpectations: queryExplainRes.unassignedExpectations,
		coercionDigest,
		failedQueryCount: queryExplainRes.failedCallouts.length,
	};
}
