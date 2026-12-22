import { getLanguage } from 'obsidian';
import { BoundedLruMap } from '@core/cache/bounded-lru-map';
import { XxHash64Accumulator } from '@core/hash/xxhash64';
import { isStrictExportPathPrefix, parseExportPathString } from '@core/search';
import {
	hasFatalTemplateDiagnostics,
	type ParsedRhizomeTemplate,
	parsedTemplateReferencesContent,
	parsedTemplateReferencesHost,
	parsedTemplateReferencesLocations,
	parsedTemplateReferencesSpatialTopology,
	parseRhizomeTemplatePass1Async,
	partitionNewNoteQueries,
	renderParsedRhizomeTemplate,
	resolveCodeBlockHeadingLevel,
	type TemplateFolderConfig,
	type TemplateImportSnapshot,
	type TemplateRenderResult,
	type TemplateRuntimeContext,
} from '@core/templates';
import type RhizomePlugin from '../main';
import {
	lookupVaultMarkdownFile,
	readVaultTemplateNote,
	resolveCodeBlockEngineConfig,
	resolveObsidianPlatformFlags,
} from './codeblock-lifecycle';
import type { ExportGraph, ProducerCodeblockNode, ProducerId } from './export-graph';
import { computeContentReadPathsHash, createObsidianContentPort } from './obsidian-content-adapter';
import { computeTaskIdsStateHash } from './task-reactive-helpers';

export interface CachedProducerEvaluation {
	readonly producerId: ProducerId;
	readonly notePath: string;
	readonly sourceHash: string;
	readonly values: ReadonlyMap<string, unknown>;
	readonly hasAnyQueries: boolean;
	readonly usesProseSearch: boolean;
	readonly referencesHost: boolean;
	readonly referencesLocations: boolean;
	readonly referencesTopology: boolean;
	readonly contentReadPaths: readonly string[];
	readonly contentHash: string | undefined;
	readonly consultedTaskIds: readonly string[];
	readonly taskIdsHash: string | undefined;
	readonly observedTaskBlockDigest: string;
	readonly observedDocMutationRev: number;
	readonly observedHostBodyRev: number;
	readonly observedHostMtime: number;
	readonly observedBacklinkRev: number;
	readonly observedProseRev: number;
	readonly evaluationRevision: number;
}

function resolveProducerHeadingLevel(
	plugin: RhizomePlugin,
	notePath: string,
	startLineOneBased: number,
): number {
	const lineZeroBased = Math.max(0, startLineOneBased - 1);
	if (lineZeroBased <= 0) return 0;
	const file = lookupVaultMarkdownFile(plugin, notePath);
	if (!file) return 0;
	const cache = plugin.app.metadataCache.getFileCache(file);
	return resolveCodeBlockHeadingLevel(cache?.headings, lineZeroBased);
}

function queryTextUsesProseSearch(rawQuery: string): boolean {
	return /\bsearch\s*\(/i.test(rawQuery);
}

export function buildProducerEvaluationRecord(params: {
	readonly plugin: RhizomePlugin;
	readonly node: ProducerCodeblockNode;
	readonly parsed: ParsedRhizomeTemplate;
	readonly result: TemplateRenderResult;
	readonly evaluationRevision: number;
	readonly extraConsultedTaskIds?: Iterable<string> | undefined;
}): CachedProducerEvaluation {
	const { plugin, node, parsed, result, evaluationRevision, extraConsultedTaskIds } = params;
	const values = new Map<string, unknown>();
	if (result.ok && result.exportedValues) {
		for (const decl of node.exports) {
			if (Object.prototype.hasOwnProperty.call(result.exportedValues, decl.canonicalPath)) {
				values.set(decl.canonicalPath, result.exportedValues[decl.canonicalPath]);
			}
		}
	}

	const hasAnyQueries = parsed.env.queries.length > 0;
	const usesProseSearch = parsed.env.queries.some((q) => queryTextUsesProseSearch(q.query));
	const referencesHost = parsedTemplateReferencesHost(node.source, parsed);
	const referencesLocations = parsedTemplateReferencesLocations(node.source, parsed);
	const referencesTopology = parsedTemplateReferencesSpatialTopology(node.source, parsed);
	const referencesContent = parsedTemplateReferencesContent(node.source, parsed);
	const contentReadPaths = referencesContent ? (result.contentReadPaths ?? []) : [];
	const contentHash =
		contentReadPaths.length > 0
			? computeContentReadPathsHash(plugin.app, contentReadPaths)
			: undefined;
	const mergedTaskIdSet = new Set<string>(result.consultedTaskIds ?? []);
	if (extraConsultedTaskIds) {
		for (const id of extraConsultedTaskIds) if (id) mergedTaskIdSet.add(id);
	}
	const consultedTaskIds =
		mergedTaskIdSet.size > 0 ? Object.freeze([...mergedTaskIdSet].sort()) : [];
	const taskIdsHash = computeTaskIdsStateHash(plugin.taskBlockIndex, consultedTaskIds);

	const hostFile = lookupVaultMarkdownFile(plugin, node.notePath);
	return Object.freeze({
		producerId: node.id,
		notePath: node.notePath,
		sourceHash: node.sourceHash,
		values,
		hasAnyQueries,
		usesProseSearch,
		referencesHost,
		referencesLocations,
		referencesTopology,
		contentReadPaths,
		contentHash,
		consultedTaskIds,
		taskIdsHash,
		observedTaskBlockDigest: plugin.taskBlockIndex?.digest() ?? '',
		observedDocMutationRev: plugin.documentCache?.mutationRevision ?? 0,
		observedHostBodyRev: plugin.bodyScanCache?.getBodyRevision(node.notePath) ?? 0,
		observedHostMtime: hostFile?.stat?.mtime ?? 0,
		observedBacklinkRev: plugin.backlinkIndex?.projectionRevision ?? 0,
		observedProseRev: usesProseSearch ? (plugin.bodyScanCache?.proseRevision ?? 0) : 0,
		evaluationRevision,
	});
}

export function isCachedProducerEvaluationFresh(
	plugin: RhizomePlugin,
	entry: CachedProducerEvaluation,
	node: ProducerCodeblockNode,
): boolean {
	if (entry.sourceHash !== node.sourceHash || entry.notePath !== node.notePath) {
		return false;
	}
	const curDocRev = plugin.documentCache?.mutationRevision ?? 0;
	const curBacklinkRev = plugin.backlinkIndex?.projectionRevision ?? 0;

	if (entry.hasAnyQueries) {
		if (entry.observedDocMutationRev !== curDocRev) return false;
		if (entry.observedBacklinkRev !== curBacklinkRev) return false;
		if (entry.observedTaskBlockDigest !== (plugin.taskBlockIndex?.digest() ?? '')) return false;
		if (
			entry.usesProseSearch &&
			entry.observedProseRev !== (plugin.bodyScanCache?.proseRevision ?? 0)
		) {
			return false;
		}
	} else if (entry.referencesHost || entry.referencesLocations || entry.referencesTopology) {
		const hostFile = lookupVaultMarkdownFile(plugin, node.notePath);
		const curMtime = hostFile?.stat?.mtime ?? 0;
		const curBodyRev = plugin.bodyScanCache?.getBodyRevision(node.notePath) ?? 0;
		if (curMtime !== entry.observedHostMtime || curBodyRev !== entry.observedHostBodyRev) {
			return false;
		}
		if (entry.referencesTopology && entry.observedBacklinkRev !== curBacklinkRev) {
			return false;
		}
	}

	if (entry.consultedTaskIds.length > 0) {
		if (
			computeTaskIdsStateHash(plugin.taskBlockIndex, entry.consultedTaskIds) !==
			entry.taskIdsHash
		) {
			return false;
		}
	}

	if (entry.contentReadPaths.length > 0) {
		if (computeContentReadPathsHash(plugin.app, entry.contentReadPaths) !== entry.contentHash) {
			return false;
		}
	}
	return true;
}

/**
 * Evaluates a single `ProducerCodeblockNode` headlessly (`SilentEmitter`, zero DOM allocation).
 */
export async function evaluateProducerHeadless(params: {
	readonly plugin: RhizomePlugin;
	readonly node: ProducerCodeblockNode;
	readonly upstreamImportSnapshot: TemplateImportSnapshot;
	readonly referenceTimeMs: number;
	readonly evaluationRevision: number;
}): Promise<CachedProducerEvaluation> {
	const { plugin, node, upstreamImportSnapshot, referenceTimeMs, evaluationRevision } = params;
	const folderConfig: TemplateFolderConfig = {
		rhizomeFolder: plugin.settings.rhizomeFolder,
		configDir: plugin.app.vault.configDir,
	};
	const { timeZone, resolvedConfig } = await resolveCodeBlockEngineConfig(plugin);
	const parsed = await parseRhizomeTemplatePass1Async(
		node.source,
		folderConfig,
		(vaultRelPath) => readVaultTemplateNote(plugin, vaultRelPath),
		{ sourcePath: node.notePath, folderConfig },
	);

	if (hasFatalTemplateDiagnostics(parsed.env.diagnostics) || parsed.templates === null) {
		const failedResult: TemplateRenderResult = Object.freeze({
			ok: false,
			markdown: '',
			queries: Object.freeze([...parsed.env.queries]),
			diagnostics: Object.freeze([...parsed.env.diagnostics]),
		});
		return buildProducerEvaluationRecord({
			plugin,
			node,
			parsed,
			result: failedResult,
			evaluationRevision,
		});
	}

	const partitioned = partitionNewNoteQueries(parsed.env.queries);
	const queryMap = Object.create(null) as Record<string, string>;
	for (const q of partitioned.staticQueries) queryMap[q.name] = q.query;

	const queryConsultedTaskIds = new Set<string>();
	const recordTaskId = (id: string): void => {
		queryConsultedTaskIds.add(id);
	};
	const payload = await plugin.query(Object.freeze(queryMap), {
		referenceTimeMs,
		sourcePath: node.notePath,
		timeZone,
		onTaskIdConsulted: recordTaskId,
	});

	const vaultWithGetName = plugin.app.vault as { getName?: () => string };
	const vaultName =
		typeof vaultWithGetName.getName === 'function' ? vaultWithGetName.getName() : '';
	const language = typeof getLanguage === 'function' ? getLanguage() : 'en';
	const runtimeCtx: TemplateRuntimeContext = {
		sourcePath: node.notePath,
		referenceTimeMs,
		timeZone,
		vault: vaultName,
		language,
		platform: resolveObsidianPlatformFlags(plugin.app),
		headingLevel: resolveProducerHeadingLevel(plugin, node.notePath, node.startLine),
		trigger: 'dynamicCodeblock',
		isReactive: true,
		template: null,
		resolvedConfig,
		importSnapshot: upstreamImportSnapshot,
		configDir: plugin.app.vault.configDir,
		rhizomeFolder: plugin.settings.rhizomeFolder,
		...(plugin.iconAdapter !== undefined ? { iconPort: plugin.iconAdapter } : {}),
		taskBlockIndex: plugin.taskBlockIndex,
		contentPort: createObsidianContentPort(plugin, resolvedConfig, timeZone),
	};

	const result = await renderParsedRhizomeTemplate(
		node.source,
		parsed,
		payload,
		runtimeCtx,
		(lazyMap, lazyOpts) =>
			plugin.query(lazyMap, {
				referenceTimeMs,
				sourcePath: node.notePath,
				timeZone,
				onTaskIdConsulted: recordTaskId,
				...(lazyOpts?.hostDoc !== undefined ? { hostDoc: lazyOpts.hostDoc } : {}),
				...(lazyOpts?.priorQueryPaths !== undefined
					? { priorQueryPaths: lazyOpts.priorQueryPaths }
					: {}),
			}),
		{ silentOutput: true },
	);

	return buildProducerEvaluationRecord({
		plugin,
		node,
		parsed,
		result,
		evaluationRevision,
		extraConsultedTaskIds: queryConsultedTaskIds,
	});
}

const sigHashAcc = new XxHash64Accumulator();

function segsEqual(a: readonly string[], b: readonly string[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
}

export function computeExportImportSignature(
	plugin: RhizomePlugin,
	exportGraph: ExportGraph,
	evaluated: BoundedLruMap<ProducerId, CachedProducerEvaluation>,
	importSegmentsList: ReadonlyArray<readonly string[]>,
): string {
	if (importSegmentsList.length === 0) return '';
	sigHashAcc.reset();
	const conflicts = exportGraph.getAllConflicts();
	const owners = exportGraph.getAllHealthyOwners();

	for (const reqSegs of importSegmentsList) {
		sigHashAcc.updateString('req');
		sigHashAcc.updateStringArray(reqSegs);

		for (const [confPath, conf] of conflicts) {
			const cSegs =
				conf.segments.length > 0 ? conf.segments : (parseExportPathString(confPath) ?? []);
			if (
				segsEqual(reqSegs, cSegs) ||
				isStrictExportPathPrefix(reqSegs, cSegs) ||
				isStrictExportPathPrefix(cSegs, reqSegs)
			) {
				sigHashAcc.updateString(`conf:${confPath}:${conf.kind}:${conf.issue}`);
			}
		}

		for (const [ownPath, owner] of owners) {
			if (
				segsEqual(reqSegs, owner.segments) ||
				isStrictExportPathPrefix(reqSegs, owner.segments)
			) {
				const node = exportGraph.getProducerById(owner.producerId);
				const cached = evaluated.get(owner.producerId);
				if (node && cached && isCachedProducerEvaluationFresh(plugin, cached, node)) {
					sigHashAcc.updateString(
						`ok:${ownPath}:${owner.notePath}:rev=${String(cached.evaluationRevision)}`,
					);
				} else if (node) {
					const docRev = plugin.documentCache?.mutationRevision ?? 0;
					const blRev = plugin.backlinkIndex?.projectionRevision ?? 0;
					sigHashAcc.updateString(
						`stale:${ownPath}:${owner.notePath}:${node.sourceHash}:${String(docRev)}:${String(blRev)}`,
					);
				}
			}
		}
	}
	return sigHashAcc.digest().hex;
}
