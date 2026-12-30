import type { ScannedPositionMarker } from '@core/scanner';
import { hasInternalRhizomeFlag, INTERNAL_RHIZOME_CODES } from '@core/search';
import {
	type CatalogPropertyEntry,
	type CatalogSubpathReceiver,
	type CatalogTargetContractResult,
	type LanguageCatalogProvider,
	resolveAuthoringFolderRole,
} from '@core/templates';
import type { App, TFile } from 'obsidian';
import type { BodyScanCache } from './body-scan-cache';
import type { AuthoringCapabilityStore } from './codeblock-capability-store';
import type { ExportGraph } from './export-graph';
import type { NormalizedDocumentCache } from './normalized-document-cache';
import {
	CatalogRevisionAggregator,
	lookupNormalizedDoc,
	normalizePathPrefix,
} from './rhizome-language-suggest-snapshots';
import type { VaultPropertyTypeStore } from './vault-property-type-store';

export interface LanguageCatalogAdapterDeps {
	readonly app: App;
	readonly getRhizomeFolder: () => string;
	readonly getConfigDir?: (() => string) | undefined;
	readonly propertyTypeStore?: Pick<VaultPropertyTypeStore, 'getRegistry' | 'digest'> | undefined;
	readonly documentCache?:
		| (Pick<NormalizedDocumentCache, 'entries' | 'mutationRevision'> &
				Partial<Pick<NormalizedDocumentCache, 'get' | 'getFrontmatterTypes'>>)
		| undefined;
	readonly bodyScanCache?: Pick<BodyScanCache, 'getPositionMarkers'> | undefined;
	readonly exportGraph?:
		| Pick<ExportGraph, 'getAllHealthyOwners' | 'getAllOwnersByPath' | 'graphRevision'>
		| undefined;
	readonly capabilityStore?: Pick<AuthoringCapabilityStore, 'resolveTargetContract'> | undefined;
	readonly isIgnoredFile?: ((file: TFile) => boolean) | undefined;
	readonly isExternalSuggestionOpen?: (() => boolean) | undefined;
	readonly getActiveTimeZone?: (() => string) | undefined;
	readonly getSupportedValuesOf?:
		((key: 'timeZone' | 'currency') => readonly string[]) | undefined;
}

function isInsideConfigDir(path: string, configDir: string): boolean {
	return configDir.length > 0 && (path === configDir || path.startsWith(`${configDir}/`));
}

interface PathSnapshot {
	readonly notePaths: readonly string[];
	readonly folderPrefixes: readonly string[];
	readonly partialPaths: readonly string[];
	readonly layoutPaths: readonly string[];
}

/**
 * Memoized instance-scoped snapshot store backing `LanguageCatalogProvider` with zero disk I/O.
 */
export class LanguageCatalogSnapshotStore {
	private readonly agg = new CatalogRevisionAggregator();
	private pathCacheSig = '';
	private cachedPaths: PathSnapshot | null = null;
	private cachedIntlTimeZones: readonly string[] | undefined;
	private cachedIntlCurrencies: readonly string[] | undefined;

	private getPathSnapshot(
		deps: LanguageCatalogAdapterDeps,
		rhizomeFolder: string,
		configDir: string,
	): PathSnapshot {
		const vault = deps.app?.vault;
		if (!vault) {
			return {
				notePaths: Object.freeze([]),
				folderPrefixes: Object.freeze([]),
				partialPaths: Object.freeze([]),
				layoutPaths: Object.freeze([]),
			};
		}
		const docRev = deps.documentCache?.mutationRevision ?? -1;
		// When `documentCache` tracks vault mutations (`docRev >= 0`), skip even calling `getMarkdownFiles()` on cache hits!
		const sig = `${rhizomeFolder}\0${configDir}\0${docRev}`;
		if (docRev >= 0 && this.cachedPaths !== null && sig === this.pathCacheSig) {
			return this.cachedPaths;
		}

		const isIgnoredMd = (file: TFile): boolean => {
			if (deps.isIgnoredFile?.(file) === true) return true;
			const fm = deps.app?.metadataCache?.getFileCache(file)?.frontmatter;
			return hasInternalRhizomeFlag(fm, INTERNAL_RHIZOME_CODES.DO_NOT_INDEX_OR_QUERY);
		};

		const mdFiles = vault.getMarkdownFiles();
		const fallbackSig = `${sig}\0${mdFiles.length}\0${mdFiles[0]?.path ?? ''}\0${mdFiles[mdFiles.length - 1]?.path ?? ''}`;
		if (docRev < 0 && this.cachedPaths !== null && fallbackSig === this.pathCacheSig) {
			return this.cachedPaths;
		}

		const partialsPrefix = `${rhizomeFolder}/partials/`;
		const layoutsPrefix = `${rhizomeFolder}/layouts/`;
		const notePaths: string[] = [];
		const partialPaths: string[] = [];
		const layoutPaths: string[] = [];
		const folderSet = new Set<string>();

		for (const folder of vault.getAllFolders()) {
			const norm = normalizePathPrefix(folder.path);
			if (norm.length > 0 && !isInsideConfigDir(norm, configDir)) {
				folderSet.add(`${norm}/`);
			}
		}
		for (const f of mdFiles) {
			if (isInsideConfigDir(f.path, configDir)) continue;
			notePaths.push(f.path);
			const slashIdx = f.path.lastIndexOf('/');
			if (slashIdx > 0) {
				const parent = f.path.slice(0, slashIdx);
				if (!isInsideConfigDir(parent, configDir)) folderSet.add(`${parent}/`);
			}
			if (f.path.startsWith(partialsPrefix) && !isIgnoredMd(f)) {
				partialPaths.push(f.path.slice(partialsPrefix.length).replace(/\.md$/i, ''));
			} else if (f.path.startsWith(layoutsPrefix) && !isIgnoredMd(f)) {
				layoutPaths.push(f.path.slice(layoutsPrefix.length).replace(/\.md$/i, ''));
			}
		}

		notePaths.sort((a, b) => a.localeCompare(b));
		partialPaths.sort((a, b) => a.localeCompare(b));
		layoutPaths.sort((a, b) => a.localeCompare(b));
		const folderPrefixes = [...folderSet].sort((a, b) => a.localeCompare(b));

		this.pathCacheSig = docRev >= 0 ? sig : fallbackSig;
		this.cachedPaths = Object.freeze({
			notePaths: Object.freeze(notePaths),
			folderPrefixes: Object.freeze(folderPrefixes),
			partialPaths: Object.freeze(partialPaths),
			layoutPaths: Object.freeze(layoutPaths),
		});
		return this.cachedPaths;
	}

	public createProvider(
		deps: LanguageCatalogAdapterDeps,
		activeFilePath: string | null,
		fenceFromPath: string | null,
	): LanguageCatalogProvider {
		const vault = deps.app?.vault;
		const rhizomeFolder = normalizePathPrefix(deps.getRhizomeFolder() || 'Rhizome');
		const configDir = normalizePathPrefix(deps.getConfigDir?.() ?? vault?.configDir ?? '');
		const folderRole = resolveAuthoringFolderRole(activeFilePath, rhizomeFolder);

		const resolveIntlSource =
			deps.getSupportedValuesOf ??
			((key: 'timeZone' | 'currency'): readonly string[] =>
				typeof Intl !== 'undefined' && typeof Intl.supportedValuesOf === 'function'
					? Intl.supportedValuesOf(key)
					: key === 'timeZone'
						? ['UTC']
						: []);

		const getMemoizedIntlValues = (key: 'timeZone' | 'currency'): readonly string[] => {
			if (key === 'timeZone') {
				if (this.cachedIntlTimeZones === undefined) {
					this.cachedIntlTimeZones = Object.freeze([...resolveIntlSource('timeZone')]);
				}
				return this.cachedIntlTimeZones;
			}
			if (this.cachedIntlCurrencies === undefined) {
				this.cachedIntlCurrencies = Object.freeze([...resolveIntlSource('currency')]);
			}
			return this.cachedIntlCurrencies;
		};

		return {
			getVaultProperties: () => {
				this.agg.refreshDocAndPropSnapshots(deps);
				const hostTarget =
					fenceFromPath !== null
						? fenceFromPath
						: folderRole === 'partials' || folderRole === 'layouts'
							? null
							: activeFilePath;
				const hostDoc =
					hostTarget !== null
						? lookupNormalizedDoc(deps.documentCache, hostTarget)
						: null;
				const onThisKeys = new Set<string>();
				if (hostDoc) {
					for (const occ of hostDoc.propertyOccurrences) {
						onThisKeys.add(occ.key.trim().toLowerCase());
					}
				}
				const onThisList: CatalogPropertyEntry[] = [];
				const restList: CatalogPropertyEntry[] = [];
				for (const meta of this.agg.cachedSortedProps) {
					const isOnThis = onThisKeys.has(meta.lower);
					const entry: CatalogPropertyEntry = Object.freeze({
						rawKey: meta.rawKey,
						propertyType: meta.propertyType,
						onThis: isOnThis,
					});
					if (isOnThis) onThisList.push(entry);
					else restList.push(entry);
				}
				return [...onThisList, ...restList];
			},

			getClassifierContexts: (baseKeys) => {
				this.agg.refreshDocAndPropSnapshots(deps);
				if (baseKeys === '*') return this.agg.cachedAllContexts;
				const scoped: string[] = [];
				const seen = new Set<string>();
				for (const k of baseKeys) {
					const list = this.agg.cachedContextsByKey.get(k) ?? [];
					for (const c of list) {
						if (!seen.has(c)) {
							seen.add(c);
							scoped.push(c);
						}
					}
				}
				return scoped;
			},

			getPartialPaths: () =>
				this.getPathSnapshot(deps, rhizomeFolder, configDir).partialPaths,

			getLayoutPaths: () => this.getPathSnapshot(deps, rhizomeFolder, configDir).layoutPaths,

			resolveTargetContract: (
				kind: 'partial' | 'layout',
				rawPath: string,
			): CatalogTargetContractResult => {
				if (!deps.capabilityStore) return { status: 'missing' };
				const res = deps.capabilityStore.resolveTargetContract(kind, rawPath);
				return res.status === 'found'
					? { status: 'ok', contract: res.contract }
					: { status: 'missing' };
			},

			getExportEntries: () => this.agg.refreshExportSnapshot(deps),

			getVaultNotePaths: () => this.getPathSnapshot(deps, rhizomeFolder, configDir).notePaths,

			getVaultFolderPrefixes: () =>
				this.getPathSnapshot(deps, rhizomeFolder, configDir).folderPrefixes,

			getPositionMarkers: (staticTargetPath: string): readonly ScannedPositionMarker[] => {
				if (!deps.bodyScanCache) return [];
				const norm = normalizePathPrefix(staticTargetPath);
				if (norm.length === 0) return [];
				const direct = deps.bodyScanCache.getPositionMarkers(norm);
				if (direct.length > 0 || norm.toLowerCase().endsWith('.md')) return direct;
				return deps.bodyScanCache.getPositionMarkers(`${norm}.md`);
			},

			getSubpathsForReceiver: (receiver: CatalogSubpathReceiver) => {
				const target =
					receiver.kind === 'this' ? (fenceFromPath ?? activeFilePath) : receiver.target;
				if (!target) return null;
				const doc = lookupNormalizedDoc(deps.documentCache, target);
				if (!doc) return null;
				return {
					headings: doc.headings.map((h) => h.text),
					blocks: doc.blocks.map((b) => b.id),
				};
			},

			getVaultTags: () => {
				this.agg.refreshDocAndPropSnapshots(deps);
				return this.agg.cachedVaultTags;
			},

			isExternalSuggestionOpen: deps.isExternalSuggestionOpen,
			getActiveTimeZone: deps.getActiveTimeZone,
			getSupportedValuesOf: getMemoizedIntlValues,
		};
	}
}
