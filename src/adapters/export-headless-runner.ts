import { getLanguage } from 'obsidian';
import {
	hasFatalTemplateDiagnostics,
	type ParsedRhizomeTemplate,
	parsedTemplateReferencesContent,
	parsedTemplateReferencesHost,
	parsedTemplateReferencesLocations,
	parsedTemplateReferencesMentions,
	parsedTemplateReferencesProse,
	parsedTemplateReferencesSpatialTopology,
	parsedTemplateReferencesTreeOrder,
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
import type { ProducerCodeblockNode, ProducerId } from './export-graph';
import { computeExportImportSignature } from './export-consumer-helpers';
import { trackDevPromise } from './dev-quiescence';
import { computeContentReadPathsHash, createObsidianContentPort } from './obsidian-content-adapter';
import { computeTaskIdsStateHash } from './task-reactive-helpers';

export { computeExportImportSignature };

export interface CachedProducerEvaluation {
	readonly producerId: ProducerId;
	readonly notePath: string;
	readonly sourceHash: string;
	readonly values: ReadonlyMap<string, unknown>;
	readonly hasAnyQueries: boolean;
	readonly usesProseSearch: boolean;
	readonly usesMentions: boolean;
	readonly usesTreeOrder: boolean;
	readonly referencesHost: boolean;
	readonly referencesLocations: boolean;
	readonly referencesTopology: boolean;
	readonly contentReadPaths: readonly string[];
	readonly contentHash: string | undefined;
	readonly consultedTaskIds: readonly string[];
	readonly taskIdsHash: string | undefined;
	readonly observedTaskBlockDigest: string;
	readonly observedTreeOrderDigest: string;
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
	const usesMentions = node.usesMentions || parsedTemplateReferencesMentions(node.source, parsed);
	const usesProseSearch =
		usesMentions ||
		node.usesProse ||
		parsedTemplateReferencesProse(node.source, parsed) ||
		parsed.env.queries.some((q) => queryTextUsesProseSearch(q.query));
	const usesTreeOrder =
		node.usesTreeOrder || parsedTemplateReferencesTreeOrder(node.source, parsed);
	const referencesHost = parsedTemplateReferencesHost(node.source, parsed);
	const referencesLocations = parsedTemplateReferencesLocations(node.source, parsed);
	const referencesTopology = parsedTemplateReferencesSpatialTopology(node.source, parsed);
	const referencesContent = parsedTemplateReferencesContent(node.source, parsed);
	const contentReadPaths = referencesContent ? (result.contentReadPaths ?? []) : [];
	const contentHash =
		contentReadPaths.length > 0
			? computeContentReadPathsHash(
					plugin.app,
					contentReadPaths,
					plugin.getTemplateFolderConfig(),
				)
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
		usesMentions,
		usesTreeOrder,
		referencesHost,
		referencesLocations,
		referencesTopology,
		contentReadPaths,
		contentHash,
		consultedTaskIds,
		taskIdsHash,
		observedTaskBlockDigest: plugin.taskBlockIndex?.digest() ?? '',
		observedTreeOrderDigest: usesTreeOrder ? (plugin.treeOrderIndex?.orderDigest ?? '') : '',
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
		if (entry.usesMentions) {
			if (entry.observedDocMutationRev !== curDocRev) return false;
			if (entry.observedBacklinkRev !== curBacklinkRev) return false;
			if (entry.observedProseRev !== (plugin.bodyScanCache?.proseRevision ?? 0)) return false;
		} else if (
			entry.usesProseSearch &&
			entry.observedProseRev !== (plugin.bodyScanCache?.proseRevision ?? 0)
		) {
			return false;
		}
	}

	if (
		entry.usesTreeOrder &&
		entry.observedTreeOrderDigest !== (plugin.treeOrderIndex?.orderDigest ?? '')
	) {
		return false;
	}
	if (
		entry.consultedTaskIds.length > 0 &&
		computeTaskIdsStateHash(plugin.taskBlockIndex, entry.consultedTaskIds) !== entry.taskIdsHash
	) {
		return false;
	}
	if (
		entry.contentReadPaths.length > 0 &&
		computeContentReadPathsHash(
			plugin.app,
			entry.contentReadPaths,
			plugin.getTemplateFolderConfig(),
		) !== entry.contentHash
	) {
		return false;
	}
	return true;
}

/**
 * Evaluates a single `ProducerCodeblockNode` headlessly (`SilentEmitter`, zero DOM allocation).
 */
export function evaluateProducerHeadless(params: {
	readonly plugin: RhizomePlugin;
	readonly node: ProducerCodeblockNode;
	readonly upstreamImportSnapshot: TemplateImportSnapshot;
	readonly referenceTimeMs: number;
	readonly evaluationRevision: number;
}): Promise<CachedProducerEvaluation> {
	const promise = evaluateProducerHeadlessImpl(params);
	return __DEV__ && params.plugin.app
		? trackDevPromise(params.plugin.app, promise, 'export.evaluateHeadless')
		: promise;
}

async function evaluateProducerHeadlessImpl(params: {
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
	const recordTaskId = (id: string): void => void queryConsultedTaskIds.add(id);
	const usesProseInProducer =
		node.usesProse || parsedTemplateReferencesProse(node.source, parsed);
	const usesMentionsInProducer =
		node.usesMentions || parsedTemplateReferencesMentions(node.source, parsed);
	const payload = await plugin.query(Object.freeze(queryMap), {
		referenceTimeMs,
		sourcePath: node.notePath,
		timeZone,
		onTaskIdConsulted: recordTaskId,
		includeProseInHash: usesProseInProducer,
		includeMentionsInHash: usesMentionsInProducer,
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
		...(plugin.loggerAdapter !== undefined ? { logger: plugin.loggerAdapter } : {}),
		taskBlockIndex: plugin.taskBlockIndex,
		resolveTreeOrderRank: (p) => plugin.treeOrderIndex?.getRank(p) ?? null,
		isTreeOrderActive: plugin.treeOrderIndex?.isActive ?? false,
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
