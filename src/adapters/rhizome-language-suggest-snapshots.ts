import {
	formatCanonicalExportPath,
	getSystemScopeForPropertyKey,
	type NormalizedDocument,
	type ObsidianPropertyType,
} from '@core/search';
import type { CatalogExportEntry } from '@core/templates';
import type { LanguageCatalogAdapterDeps } from './rhizome-language-suggest-catalog';

const EXCLUDED_INTERNAL_KEYS: ReadonlySet<string> = new Set([
	'◊rhizome',
	'rhizomedonotindex',
	'rhizome-do-not-index',
	'rhizomecommand',
	'rhizome-command',
	'__proto__',
	'constructor',
	'prototype',
]);

export function isAllowedUserPropertyKey(lowerKey: string): boolean {
	if (lowerKey.length === 0 || lowerKey.startsWith('file.')) return false;
	if (EXCLUDED_INTERNAL_KEYS.has(lowerKey)) return false;
	return getSystemScopeForPropertyKey(lowerKey) === undefined;
}

export function normalizePathPrefix(raw: string): string {
	return raw
		.replace(/\\/g, '/')
		.replace(/^\/+|\/+$/g, '')
		.trim();
}

export function basenameWithoutMd(notePath: string): string {
	const leaf = notePath.split('/').pop() ?? notePath;
	return leaf.toLowerCase().endsWith('.md') ? leaf.slice(0, -3) : leaf;
}

export function lookupNormalizedDoc(
	cache: LanguageCatalogAdapterDeps['documentCache'],
	rawTarget: string,
): NormalizedDocument | null {
	if (!cache) return null;
	const cleaned = normalizePathPrefix(rawTarget);
	if (cleaned.length === 0) return null;
	const withMd = cleaned.toLowerCase().endsWith('.md') ? cleaned : `${cleaned}.md`;

	if (typeof cache.get === 'function') {
		const exact = cache.get(cleaned) ?? cache.get(withMd);
		if (exact) return exact;
	}

	const lowerWithMd = withMd.toLowerCase();
	const lowerBase = basenameWithoutMd(cleaned).toLowerCase();
	for (const [path, doc] of cache.entries()) {
		if (path.toLowerCase() === lowerWithMd) return doc;
		if (doc.file.basename.toLowerCase() === lowerBase) return doc;
	}
	return null;
}

export interface SortedBasePropMeta {
	readonly lower: string;
	readonly rawKey: string;
	readonly propertyType: ObsidianPropertyType;
}

/**
 * Memoized revision-keyed snapshot accumulator over `VaultPropertyTypeStore`,
 * `NormalizedDocumentCache`, and `ExportGraph`.
 */
export class CatalogRevisionAggregator {
	private propCacheSig = '';
	public cachedSortedProps: readonly SortedBasePropMeta[] = Object.freeze([]);
	public cachedContextsByKey = new Map<string, readonly string[]>();
	public cachedAllContexts: readonly string[] = Object.freeze([]);
	public cachedVaultTags: readonly string[] = Object.freeze([]);

	private exportRev = -1;
	private cachedExports: readonly CatalogExportEntry[] = Object.freeze([]);

	public refreshDocAndPropSnapshots(deps: LanguageCatalogAdapterDeps): void {
		const regDigest = deps.propertyTypeStore?.digest ?? '';
		const docRev = deps.documentCache?.mutationRevision ?? -1;
		const sig = `${regDigest}\0${docRev}`;
		if (sig === this.propCacheSig) return;
		this.propCacheSig = sig;

		const rung1 = deps.propertyTypeStore?.getRegistry() ?? {};
		const rung2 = deps.documentCache?.getFrontmatterTypes?.() ?? {};
		const propMap = new Map<
			string,
			{ readonly rawKey: string; readonly propertyType: ObsidianPropertyType }
		>();

		for (const [k, t] of Object.entries(rung1)) {
			const lower = k.trim().toLowerCase();
			if (isAllowedUserPropertyKey(lower)) {
				propMap.set(lower, { rawKey: k.trim(), propertyType: t });
			}
		}
		for (const [k, t] of Object.entries(rung2)) {
			const lower = k.trim().toLowerCase();
			if (isAllowedUserPropertyKey(lower) && !propMap.has(lower)) {
				propMap.set(lower, { rawKey: k.trim(), propertyType: t });
			}
		}

		const ctxMap = new Map<string, Set<string>>();
		const allCtxSet = new Set<string>();
		const tagSet = new Set<string>();

		if (deps.documentCache) {
			for (const [, doc] of deps.documentCache.entries()) {
				for (const t of doc.tags) {
					const withHash = t.startsWith('#') ? t : `#${t}`;
					if (withHash.length > 1) tagSet.add(withHash);
				}
				for (const occ of doc.propertyOccurrences) {
					const lower = occ.key.trim().toLowerCase();
					if (!isAllowedUserPropertyKey(lower)) continue;
					const effectiveType =
						(Object.hasOwn(rung1, lower) ? rung1[lower] : undefined) ??
						(Object.hasOwn(rung2, lower) ? rung2[lower] : undefined) ??
						occ.propertyType;
					const existing = propMap.get(lower);
					if (!existing) {
						propMap.set(lower, {
							rawKey: occ.rawKey.trim() || occ.key,
							propertyType: effectiveType,
						});
					} else if (existing.rawKey === lower && occ.rawKey.trim() !== lower) {
						propMap.set(lower, {
							rawKey: occ.rawKey.trim(),
							propertyType: effectiveType,
						});
					}
					if (occ.contexts.length > 0) {
						let setForKey = ctxMap.get(lower);
						if (!setForKey) {
							setForKey = new Set<string>();
							ctxMap.set(lower, setForKey);
						}
						for (const c of occ.contexts) {
							if (c.length > 0) {
								setForKey.add(c);
								allCtxSet.add(c);
							}
						}
					}
				}
			}
		}

		const sortedProps: SortedBasePropMeta[] = [];
		for (const [lower, meta] of propMap) {
			sortedProps.push(
				Object.freeze({
					lower,
					rawKey: meta.rawKey,
					propertyType: meta.propertyType,
				}),
			);
		}
		sortedProps.sort((a, b) => a.rawKey.localeCompare(b.rawKey));
		this.cachedSortedProps = Object.freeze(sortedProps);

		const frozenCtxByKey = new Map<string, readonly string[]>();
		for (const [k, s] of ctxMap) {
			frozenCtxByKey.set(k, Object.freeze([...s]));
		}
		this.cachedContextsByKey = frozenCtxByKey;
		this.cachedAllContexts = Object.freeze([...allCtxSet]);
		this.cachedVaultTags = Object.freeze([...tagSet].sort((a, b) => a.localeCompare(b)));
	}

	public refreshExportSnapshot(deps: LanguageCatalogAdapterDeps): readonly CatalogExportEntry[] {
		const graph = deps.exportGraph;
		if (!graph) return [];
		if (graph.graphRevision === this.exportRev) return this.cachedExports;
		this.exportRev = graph.graphRevision;

		const healthy = graph.getAllHealthyOwners();
		const allOwners = graph.getAllOwnersByPath();
		const entries: CatalogExportEntry[] = [];
		const nsOwners = new Map<string, { readonly basenames: Set<string> }>();

		for (const [canonicalPath, owners] of allOwners) {
			if (owners.length === 0) continue;
			const healthyOwner = healthy.get(canonicalPath);
			const segs = owners[0]!.segments;
			const uniqueOwnerBase =
				healthyOwner !== undefined ? basenameWithoutMd(healthyOwner.notePath) : null;
			entries.push(
				Object.freeze({
					canonicalPath,
					ownerBasename: uniqueOwnerBase,
					isNamespacePrefix: false,
				}),
			);

			for (let prefixLen = 1; prefixLen < segs.length; prefixLen++) {
				const subSegs = segs.slice(0, prefixLen);
				const nsCanonical = formatCanonicalExportPath(subSegs);
				let nsRec = nsOwners.get(nsCanonical);
				if (!nsRec) {
					nsRec = { basenames: new Set() };
					nsOwners.set(nsCanonical, nsRec);
				}
				for (const o of owners) {
					nsRec.basenames.add(basenameWithoutMd(o.notePath));
				}
			}
		}

		for (const [nsCanonical, rec] of nsOwners) {
			if (allOwners.has(nsCanonical)) continue;
			const singleBase = rec.basenames.size === 1 ? [...rec.basenames][0]! : null;
			entries.push(
				Object.freeze({
					canonicalPath: nsCanonical,
					ownerBasename: singleBase,
					isNamespacePrefix: true,
				}),
			);
		}

		entries.sort((a, b) => a.canonicalPath.localeCompare(b.canonicalPath));
		this.cachedExports = Object.freeze(entries);
		return this.cachedExports;
	}
}
