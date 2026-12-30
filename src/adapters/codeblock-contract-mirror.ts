import type { BoundedLruMap } from '@core/cache/bounded-lru-map';
import {
	extractPartialOrLayoutParamContract,
	extractSinglePartialOrLayoutBlock,
	hasDoNotIndexFrontmatterText,
	normalizeTemplateLookupPath,
	parseRhizomeTemplatePass1ForAnalysis,
	type ResolveTargetContractFn,
	resolveTemplateFolders,
	type TargetContractLookupResult,
	type TemplateFolderConfig,
} from '@core/templates';

export function fnv1aHashContractText(text: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return (h >>> 0).toString(36);
}

export function formatOpenEditorsContractSig(openSnap: ReadonlyMap<string, string>): string {
	if (openSnap.size === 0) return '';
	const parts: string[] = [];
	for (const [k, v] of openSnap) parts.push(`${k}:${v.length}:${fnv1aHashContractText(v)}`);
	return parts.sort().join('|');
}

export function createSnapshotTargetContractResolver(params: {
	readonly revision: number;
	readonly folderCfg: TemplateFolderConfig;
	readonly openSnap: ReadonlyMap<string, string>;
	readonly precomputedOpenSig?: string | undefined;
	readonly lookupText: (expectedPath: string) => string | null;
	readonly cache: BoundedLruMap<string, TargetContractLookupResult>;
}): ResolveTargetContractFn {
	const { revision, folderCfg, openSnap, lookupText, cache } = params;
	const folders = resolveTemplateFolders(folderCfg);
	const openSig = params.precomputedOpenSig ?? formatOpenEditorsContractSig(openSnap);

	const resolveRec = (
		kind: 'partial' | 'layout',
		rawPath: string,
		activeStack: Set<string>,
		cycleFlag: { hit: boolean },
	): TargetContractLookupResult => {
		const targetFolder = kind === 'layout' ? folders.layoutsFolder : folders.partialsFolder;
		const expectedPath = normalizeTemplateLookupPath(targetFolder, rawPath, '.md');
		const stackKey = `${kind}:${expectedPath}`;
		if (activeStack.has(stackKey)) {
			cycleFlag.hit = true;
			return {
				status: 'found',
				contract: Object.freeze({
					kind,
					resolvedFile: expectedPath,
					mockedPaths: Object.freeze([]),
					mockHints: Object.freeze([]),
					usedPaths: Object.freeze([]),
					unguardedPaths: Object.freeze([]),
					requiredPaths: Object.freeze([]),
					blockSlots: Object.freeze([]),
					inputPaths: Object.freeze([]),
				}),
			};
		}

		const cacheKey = `${revision}\0${openSig}\0${kind}\0${expectedPath}`;
		const cached = cache.get(cacheKey);
		if (cached !== undefined) return cached;

		const rawMarkdown = lookupText(expectedPath);
		if (rawMarkdown === null || hasDoNotIndexFrontmatterText(rawMarkdown)) {
			const missingRes: TargetContractLookupResult = Object.freeze({
				status: 'missing',
				expectedPath,
			});
			cache.set(cacheKey, missingRes);
			return missingRes;
		}
		const extracted = extractSinglePartialOrLayoutBlock(rawMarkdown, {
			filepath: expectedPath,
			kind,
			folderConfig: folderCfg,
		});
		if (!extracted.ok) {
			const errRes: TargetContractLookupResult = Object.freeze({
				status: 'missing',
				expectedPath,
				issue: extracted.diagnostic.issue,
				...(extracted.diagnostic.hint !== null ? { hint: extracted.diagnostic.hint } : {}),
			});
			cache.set(cacheKey, errRes);
			return errRes;
		}

		const parsed = parseRhizomeTemplatePass1ForAnalysis(extracted.block.source, {
			sourcePath: expectedPath,
			folderConfig: folderCfg,
		});
		const localCycle = { hit: false };
		const contract =
			parsed.templates !== null
				? extractPartialOrLayoutParamContract(
						kind,
						expectedPath,
						parsed.templates,
						(childKind, childRaw) =>
							resolveRec(childKind, childRaw, activeStack, localCycle),
						activeStack,
					)
				: Object.freeze({
						kind,
						resolvedFile: expectedPath,
						mockedPaths: Object.freeze([]),
						mockHints: Object.freeze([]),
						usedPaths: Object.freeze([]),
						unguardedPaths: Object.freeze([]),
						requiredPaths: Object.freeze([]),
						blockSlots: Object.freeze([]),
						inputPaths: Object.freeze([]),
					});
		if (localCycle.hit) cycleFlag.hit = true;
		const result: TargetContractLookupResult = Object.freeze({ status: 'found', contract });
		if (!localCycle.hit) {
			cache.set(cacheKey, result);
		}
		return result;
	};

	return (kind, rawPath) => resolveRec(kind, rawPath, new Set(), { hit: false });
}
