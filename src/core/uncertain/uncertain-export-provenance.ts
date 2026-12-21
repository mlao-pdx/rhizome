import {
	attachUncertainSubjectMeta,
	cloneUncertainDropWithSources,
	readUncertainSubjectMeta,
} from './uncertain-driver-helpers';
import { type AnyUncertainDrop, isAnyUncertainDrop } from './uncertain-drops';
import type { UncertainLeafSource } from './uncertain-provenance';

/**
 * Stamps `docPath` and `exportPath` onto a newly exported Uncertain Drop (`Exports and Imports.md` §4.2):
 * - Preserves upstream `docPath` / `propOrVar` on leaves imported from other notes or queried properties.
 * - Ensures local leaves defined inside the producer carry `docPath` and public `exportPath` when
 *   unnamed, created inside `assign:<exportPath>`, or acting as the sole local leaf of the export.
 * - Never mutates shared upstream Drops in place.
 */
export function stampExportedUncertainProvenance<T extends AnyUncertainDrop>(
	drop: T,
	exportPath: string,
	docPath: string | null,
): T {
	const normalizedDoc = docPath && docPath.trim().length > 0 ? docPath : null;
	const singleLocalLeaf =
		drop.sources.length === 1 &&
		drop.sources[0]!.seedTuple.kind !== 'prop' &&
		(drop.sources[0]!.docPath === null || drop.sources[0]!.docPath === normalizedDoc);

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
			src.seedTuple.ownerName === `assign:${exportPath}`;
		const shouldRelabel = singleLocalLeaf || isDirectExportOwner || src.propOrVar === null;
		const nextDocPath = src.docPath ?? normalizedDoc;
		const nextPropOrVar = shouldRelabel ? exportPath : src.propOrVar;
		const nextLabel = shouldRelabel ? exportPath : src.label;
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
 * `null`-prototype records in $O(k)$ over provenance leaves without recomputing `Float64Array(2000)`
 * scenario buffers (`Exports and Imports.md` §2.3).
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
