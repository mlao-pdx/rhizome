import {
	collectAtImportRefsInSlice,
	scanRhizomeCodeblockExportsAndImports,
	type ScannedImportPathRef,
} from '@core/scanner';
import type { QueryImportsMap } from '@core/search';
import {
	type ParsedRhizomeTemplate,
	RhizomeImportTag,
	type TemplateFolderConfig,
	type TemplateRenderResult,
} from '@core/templates';
import { Tag, type Template } from 'liquidjs';
import type { MarkdownPostProcessorContext } from 'obsidian';
import type RhizomePlugin from '../main';
import { type DevTrackedCycle, startDevTrackedCycle } from './dev-quiescence';
import type { ExportValueCache } from './export-value-cache';
import { computeContentReadPathsHash } from './obsidian-content-adapter';
import { computeTaskIdsStateHash } from './task-reactive-helpers';
import type { VaultQueryResult } from './vault-query-runner';

export function wrapDevTrackedPass2Update(
	plugin: RhizomePlugin,
	devLabelPrefix: string,
	runOnUpdate: (newPayload: VaultQueryResult, dc: DevTrackedCycle | null) => Promise<void>,
): (newPayload: VaultQueryResult) => Promise<void> {
	if (__DEV__) {
		return (newPayload: VaultQueryResult): Promise<void> =>
			(async () => {
				const dc = startDevTrackedCycle(plugin.app, `${devLabelPrefix}.onUpdate`);
				try {
					await runOnUpdate(newPayload, dc);
				} finally {
					dc.finish();
				}
			})();
	}
	return (newPayload: VaultQueryResult): Promise<void> => runOnUpdate(newPayload, null);
}

export async function resolveQueryBatchImports(
	sanitizedEntries: ReadonlyArray<readonly [string, string]>,
	explicitImports: QueryImportsMap | undefined,
	exportValueCache: ExportValueCache | undefined,
	referenceTimeMs: number,
): Promise<QueryImportsMap | undefined> {
	if (explicitImports !== undefined || !exportValueCache) return explicitImports;
	if (!sanitizedEntries.some(([, q]) => q.includes('@import'))) return undefined;
	const impMap = new Map<string, ScannedImportPathRef>();
	for (const [, q] of sanitizedEntries) collectAtImportRefsInSlice(q, 1, impMap);
	if (impMap.size === 0) return undefined;
	await exportValueCache.ensureForImportSegments(
		[...impMap.values()].map((r) => r.segments),
		referenceTimeMs,
	);
	return exportValueCache.buildQueryImportsMap();
}

export function recordVisualCodeblockExports(
	plugin: RhizomePlugin,
	sourcePath: string,
	source: string,
	ctx: MarkdownPostProcessorContext,
	el: HTMLElement,
	parsed: ParsedRhizomeTemplate,
	result: TemplateRenderResult,
	isTemplatePreview: boolean,
): void {
	if (isTemplatePreview || !result.exportedValues) return;
	const rawFence =
		typeof ctx.getSectionInfo === 'function' ? ctx.getSectionInfo(el)?.lineStart : undefined;
	plugin.exportValueCache?.ingestVisualProducerResult(
		sourcePath,
		source,
		typeof rawFence === 'number' ? rawFence + 1 : null,
		parsed,
		result,
	);
}

export function advanceCachedRenderOnUnchangedPayload(params: {
	readonly plugin: RhizomePlugin;
	readonly isTemplatePreview: boolean;
	readonly sourcePath: string;
	readonly source: string;
	readonly headingLevel: number;
	readonly folderConfig: TemplateFolderConfig;
	readonly payloadHash: string;
	readonly stateRev: number;
	readonly flavor: 'rhizome' | 'rhizome-sample';
	readonly fromPath: string | null;
}): void {
	if (params.isTemplatePreview) return;
	params.plugin.codeBlockRenderCache?.advanceStateRevision(
		params.sourcePath,
		params.source,
		params.headingLevel,
		params.folderConfig,
		params.plugin.activeQueryRoster?.templateRevision ?? 0,
		params.payloadHash,
		params.stateRev,
		params.flavor,
		params.fromPath,
	);
}

export function collectParsedTemplateImportSegments(
	rootSource: string,
	parsed: ParsedRhizomeTemplate,
): ReadonlyArray<readonly string[]> {
	const byCanonical = new Map<string, readonly string[]>();

	const visitTemplates = (tpls: readonly Template[] | null): void => {
		if (!tpls) return;
		for (const tpl of tpls) {
			if (tpl instanceof RhizomeImportTag) {
				for (const entry of tpl.entries) {
					if (entry.pathValidation.ok) {
						byCanonical.set(entry.canonicalPath, entry.segments);
					}
				}
				continue;
			}
			if (tpl instanceof Tag) {
				const raw = tpl as unknown as {
					readonly templates?: readonly Template[];
					readonly branches?: readonly unknown[];
					readonly elseTemplates?: readonly Template[];
				};
				if (Array.isArray(raw.templates)) visitTemplates(raw.templates);
				if (Array.isArray(raw.branches)) {
					for (const br of raw.branches) {
						const brObj = br as { readonly templates?: readonly Template[] } | null;
						if (brObj && Array.isArray(brObj.templates)) {
							visitTemplates(brObj.templates);
						}
					}
				}
				if (Array.isArray(raw.elseTemplates)) visitTemplates(raw.elseTemplates);
			}
		}
	};

	visitTemplates(parsed.templates);

	const scanSlice = (txt: string): void => {
		if (!txt.includes('import')) return;
		const refs = new Map<string, ScannedImportPathRef>();
		const scanned = scanRhizomeCodeblockExportsAndImports(txt, 1);
		for (const r of scanned.imports) byCanonical.set(r.canonicalPath, r.segments);
		collectAtImportRefsInSlice(txt, 1, refs);
		for (const r of refs.values()) byCanonical.set(r.canonicalPath, r.segments);
	};

	scanSlice(rootSource);
	for (const childSrc of parsed.env.fileSources.values()) scanSlice(childSrc);
	for (const q of parsed.env.queries) {
		if (q.query.includes('@import')) {
			const qRefs = new Map<string, ScannedImportPathRef>();
			collectAtImportRefsInSlice(q.query, 1, qRefs);
			for (const r of qRefs.values()) byCanonical.set(r.canonicalPath, r.segments);
		}
	}

	if (byCanonical.size === 0) return [];
	return Object.freeze([...byCanonical.values()]);
}

export function buildFrozenPass15QueryMap(
	queries: ReadonlyArray<{ readonly name: string; readonly query: string }>,
): Readonly<Record<string, string>> {
	const map = Object.create(null) as Record<string, string>;
	for (const q of queries) map[q.name] = q.query;
	return Object.freeze(map);
}

export function createCodeBlockExtraHashResolver(
	plugin: RhizomePlugin,
	referencesContent: boolean,
	importSegments: ReadonlyArray<readonly string[]>,
	_source = '',
): (
	contentPaths: readonly string[] | undefined,
	consultedTaskIds?: readonly string[],
) => string | undefined {
	const hasImports = importSegments.length > 0;
	return (
		contentPaths: readonly string[] | undefined,
		consultedTaskIds?: readonly string[],
	): string | undefined => {
		const contentPart = referencesContent
			? (computeContentReadPathsHash(plugin.app, contentPaths) ?? '')
			: '';
		const importPart = hasImports
			? (plugin.exportValueCache?.computeConsumerImportSignature(importSegments) ?? '')
			: '';
		const taskPart = computeTaskIdsStateHash(plugin.taskBlockIndex, consultedTaskIds) ?? '';
		if (!hasImports && contentPart === '' && taskPart === '') return undefined;
		return `${contentPart}${hasImports ? `|imp:${importPart}` : ''}${taskPart ? `|tsk:${taskPart}` : ''}`;
	};
}
