import {
	astSiteGroupKey,
	attachUncertainSubjectMeta,
	cloneUncertainDropWithSources,
	readUncertainSubjectMeta,
} from './uncertain-driver-helpers';
import { type AnyUncertainDrop, isAnyUncertainDrop } from './uncertain-drops';
import type { UncertainLeafSource } from './uncertain-provenance';

/**
 * Stamps `docPath` and `exportPath` onto a newly exported Uncertain Drop (`Exports and Imports.md` §4.2):
 * - Preserves upstream `docPath` / `propOrVar` on leaves imported from other notes or queried properties.
 * - Uses `exportPath` when all local leaves belong to a single AST site, qualifies anonymous leaves in
 *   multi-leaf exports as `exportPath (~...~)`, and preserves deeper named local variables.
 * - Never mutates shared upstream Drops in place.
 */
export function stampExportedUncertainProvenance<T extends AnyUncertainDrop>(
	drop: T,
	exportPath: string,
	docPath: string | null,
): T {
	const normalizedDoc = docPath && docPath.trim().length > 0 ? docPath : null;
	const ownerTag = `assign:${exportPath}`;
	const siteKeys = new Set<string>();
	for (const src of drop.sources) {
		siteKeys.add(astSiteGroupKey(src));
	}
	const isSingleAstSite = siteKeys.size === 1;
	const isSoleSource = drop.sources.length === 1;

	let mutated = false;
	const nextSources: UncertainLeafSource[] = drop.sources.map((src) => {
		const isLocalToProducer =
			src.seedTuple.kind !== 'prop' &&
			(src.docPath === null || src.docPath === normalizedDoc);
		if (!isLocalToProducer) {
			return src;
		}
		const isDirectExportOwner =
			(src.seedTuple.kind === 'export' || src.seedTuple.kind === 'local') &&
			src.seedTuple.ownerName === ownerTag;
		const nextDocPath = src.docPath ?? normalizedDoc;
		let nextPropOrVar = src.propOrVar;
		let nextLabel = src.label;
		if (isSoleSource || (isSingleAstSite && (isDirectExportOwner || src.propOrVar === null))) {
			nextPropOrVar = exportPath;
			nextLabel = exportPath;
		} else if (!isSingleAstSite && (src.propOrVar === null || isDirectExportOwner)) {
			const rawLeafName = src.propOrVar ?? src.label;
			const qualified =
				rawLeafName === exportPath || rawLeafName.startsWith(`${exportPath} (`)
					? rawLeafName
					: `${exportPath} (${rawLeafName})`;
			nextPropOrVar = qualified;
			nextLabel = qualified;
		}
		if (
			nextDocPath === src.docPath &&
			nextPropOrVar === src.propOrVar &&
			nextLabel === src.label
		) {
			return src;
		}
		mutated = true;
		return Object.freeze({
			...src,
			docPath: nextDocPath,
			propOrVar: nextPropOrVar,
			label: nextLabel,
		});
	});

	const cloned = cloneUncertainDropWithSources(
		drop,
		mutated ? Object.freeze(nextSources) : drop.sources,
	) as T;
	return attachUncertainSubjectMeta(cloned, { name: exportPath, docPath: normalizedDoc });
}

/**
 * Re-keys `docPath` (`oldPath -> newPath`) on cached exported Uncertain Drops and nested arrays /
 * `null`-prototype records in `O(k)` over provenance leaves without recomputing
 * `Float64Array(UNCERTAIN_SCENARIO_COUNT)` scenario buffers (`Exports and Imports.md` §2.3).
 */
export function rekeyExportedValueNotePath<T>(value: T, oldPath: string, newPath: string): T {
	if (value === null || typeof value !== 'object') {
		return value;
	}
	if (isAnyUncertainDrop(value)) {
		let sourcesChanged = false;
		const nextSources = value.sources.map((src) => {
			if (src.docPath !== oldPath) return src;
			sourcesChanged = true;
			return Object.freeze({ ...src, docPath: newPath });
		});
		const prevMeta = readUncertainSubjectMeta(value);
		const metaChanged = prevMeta !== null && prevMeta.docPath === oldPath;
		if (!sourcesChanged && !metaChanged) {
			return value;
		}
		const cloned = cloneUncertainDropWithSources(
			value,
			sourcesChanged ? Object.freeze(nextSources) : value.sources,
		) as unknown as T & object;
		if (prevMeta) {
			attachUncertainSubjectMeta(cloned, {
				name: prevMeta.name,
				docPath: prevMeta.docPath === oldPath ? newPath : prevMeta.docPath,
			});
		}
		return cloned;
	}
	if (Array.isArray(value)) {
		let anyChanged = false;
		const mapped = value.map((item: unknown) => {
			const next = rekeyExportedValueNotePath(item, oldPath, newPath);
			if (next !== item) anyChanged = true;
			return next;
		});
		return anyChanged ? (Object.freeze(mapped) as unknown as T) : value;
	}
	const proto = Object.getPrototypeOf(value) as object | null;
	if (proto === null || proto === Object.prototype) {
		let anyChanged = false;
		const out = Object.create(null) as Record<string, unknown>;
		for (const key of Object.keys(value)) {
			const cur = (value as Record<string, unknown>)[key];
			const next = rekeyExportedValueNotePath(cur, oldPath, newPath);
			if (next !== cur) anyChanged = true;
			out[key] = next;
		}
		return anyChanged ? (Object.freeze(out) as unknown as T) : value;
	}
	return value;
}
