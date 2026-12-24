import { compileClassifierSelector } from '../scanner/classifier-selector';
import { EMPTY_PROSE_HIERARCHY_STATS, type ProseHierarchyStats } from '../scanner/prose-hierarchy';
import type { UncertainSeedTuple } from '../uncertain/qmc-shuffle';
import { isUncertainSpec, type UncertainSpec } from '../uncertain/uncertain-spec';
import { filterOccurrencesBySelector, mergeOccurrencesCollisionValue } from './epistemic-4vl';
import { isClassifierSegment, unwrapClassifierSegment } from './literals';
import { extractExtensionFromPath, extractFileNameFromPath } from './origin-resolver';
import { assessIsoTemporalString } from './property-assessment';
import { FORBIDDEN_KEYS, STRICT_NUMBER_RE } from './property-coercion';
import { getOrBuildFrozenLocations, getOrBuildFrozenProperties } from './stage0-digests';
import { parseTemporalExpr } from './temporal';
import {
	EMPTY_FROZEN_ARRAY,
	type DateInterval,
	type MentionRef,
	type NormalizedDocument,
	type ObsidianPropertyType,
} from './types';

export type ResolvedHostScalar =
	| string
	| number
	| boolean
	| { readonly spec: UncertainSpec; readonly seedTuple: UncertainSeedTuple };

export type CoercedHostPropertyTarget =
	| { readonly ok: true; readonly kind: 'number'; readonly rhsNum: number }
	| { readonly ok: true; readonly kind: 'checkbox'; readonly rhsBool: boolean }
	| { readonly ok: true; readonly kind: 'temporal'; readonly rhsInterval: DateInterval }
	| {
			readonly ok: true;
			readonly kind: 'text';
			readonly rhsRaw: string;
			readonly rhsLower: string;
	  }
	| {
			readonly ok: true;
			readonly kind: 'uncertain';
			readonly spec: UncertainSpec;
			readonly seedTuple: UncertainSeedTuple;
	  }
	| { readonly ok: false; readonly raw: string };

export interface ResolvedThisReference {
	readonly resolved: boolean;
	readonly values: readonly ResolvedHostScalar[];
}

export function isClosedWorldStringCollectionSegments(segments: readonly string[]): boolean {
	if (segments.length === 1) {
		const root = segments[0]!.toLowerCase();
		return root === 'tags' || root === 'aliases' || root === 'cssclasses';
	}
	return (
		segments.length === 2 &&
		((segments[0]!.toLowerCase() === 'tasks' && segments[1]!.toLowerCase() === 'tags') ||
			(segments[0]!.toLowerCase() === 'prose' && segments[1] === 'sentenceWords') ||
			(segments[0]!.toLowerCase() === 'mentions' && segments[1] === 'path'))
	);
}

const ARRAY_INDEX_RE = /^(?:0|[1-9]\d*)$/;

function isPlainObject(val: unknown): val is Record<string, unknown> {
	return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function lookupObjectSegment(obj: Record<string, unknown>, segment: string): unknown {
	if (FORBIDDEN_KEYS.has(segment)) return undefined;
	if (Object.prototype.hasOwnProperty.call(obj, segment)) {
		return obj[segment];
	}
	const lower = segment.toLowerCase();
	if (FORBIDDEN_KEYS.has(lower)) return undefined;
	for (const key of Object.keys(obj)) {
		if (key.toLowerCase() === lower) {
			return obj[key];
		}
	}
	return undefined;
}

function lookupFileSegment(
	fileObj: Record<string, unknown>,
	segment: string,
	getTreeOrderRank?: (path: string) => number | null,
): unknown {
	const lower = segment.toLowerCase();
	if (lower === 'nnorder') {
		return typeof fileObj.path === 'string' && getTreeOrderRank
			? getTreeOrderRank(fileObj.path)
			: undefined;
	}
	if (lower === 'ext' || lower === 'extension') {
		return typeof fileObj.path === 'string'
			? extractExtensionFromPath(fileObj.path)
			: undefined;
	}
	if (lower === 'name') {
		return typeof fileObj.path === 'string' ? extractFileNameFromPath(fileObj.path) : undefined;
	}
	if (lower === 'ctime') return fileObj.created;
	if (lower === 'mtime') return fileObj.modified;
	return lookupObjectSegment(fileObj, segment);
}

const HOST_DOC_DIRECT_ROOT_KEYS: ReadonlySet<string> = new Set([
	'file',
	'aliases',
	'tags',
	'cssclasses',
	'headings',
	'links',
	'embeds',
	'blocks',
	'tasks',
]);

function lookupRootSegment(
	hostDoc: NormalizedDocument,
	segment: string,
	getProseStats?: (path: string) => ProseHierarchyStats,
	getMentionsForDoc?: (doc: NormalizedDocument) => readonly MentionRef[],
): unknown {
	const key = segment.toLowerCase();
	if (key === 'properties') return getOrBuildFrozenProperties(hostDoc);
	if (key === 'locations') return getOrBuildFrozenLocations(hostDoc);
	if (key === 'backlinks') return hostDoc.backlinks ?? EMPTY_FROZEN_ARRAY;
	if (key === 'mentions')
		return getMentionsForDoc
			? getMentionsForDoc(hostDoc)
			: (hostDoc.mentions ?? EMPTY_FROZEN_ARRAY);
	if (key === 'prose')
		return getProseStats ? getProseStats(hostDoc.file.path) : EMPTY_PROSE_HIERARCHY_STATS;
	if (HOST_DOC_DIRECT_ROOT_KEYS.has(key)) return hostDoc[key as keyof NormalizedDocument];
	return undefined;
}

function collectScalars(
	val: unknown,
	out: ResolvedHostScalar[],
	docPath: string,
	propKey: string,
): boolean {
	if (val === null || val === undefined || val === '') return true;
	if (typeof val === 'string' || typeof val === 'boolean') {
		out.push(val);
		return true;
	}
	if (typeof val === 'number') {
		if (Number.isFinite(val)) out.push(val === 0 ? 0 : val);
		return true;
	}
	if (isUncertainSpec(val)) {
		out.push({
			spec: val,
			seedTuple: {
				kind: 'prop',
				docPath,
				lowerPropertyKey: propKey,
				occurrenceIndex: out.length,
			},
		});
		return true;
	}
	if (Array.isArray(val)) {
		for (const item of val) {
			if (!collectScalars(item, out, docPath, propKey)) return false;
		}
		return true;
	}
	return false;
}

/**
 * Resolves a decoded `@this.<segments>` path against `hostDoc`.
 * Exposes the exact 13-field `VaultQueryMatch` surface (`file`, `aliases`, `aliasLocations`,
 * `tags`, `tagLocations`, `cssclasses`, `headings`, `links`, `embeds`, `blocks`, `properties`, `propertyLocations`,
 * `backlinks`)
 * with exact-then-case-insensitive key matching and array indexing/mapping.
 */
export function resolveThisReference(
	hostDoc: NormalizedDocument | null | undefined,
	segments: readonly string[],
	getTreeOrderRank?: (path: string) => number | null,
	getProseStats?: (path: string) => ProseHierarchyStats,
	getMentionsForDoc?: (doc: NormalizedDocument) => readonly MentionRef[],
): ResolvedThisReference {
	if (!hostDoc || segments.length === 0) {
		return { resolved: false, values: [] };
	}

	const firstSeg = segments[0]!;
	let current: unknown;
	let startIndex = 1;

	if (isClassifierSegment(firstSeg)) {
		const compiled = compileClassifierSelector(unwrapClassifierSegment(firstSeg));
		if (!compiled.ok) return { resolved: false, values: [] };
		current = mergeOccurrencesCollisionValue(
			filterOccurrencesBySelector(hostDoc.propertyOccurrences, compiled.selector),
		);
	} else if (
		firstSeg.toLowerCase() === 'properties' &&
		segments.length >= 2 &&
		isClassifierSegment(segments[1]!)
	) {
		const compiled = compileClassifierSelector(unwrapClassifierSegment(segments[1]!));
		if (!compiled.ok) return { resolved: false, values: [] };
		current = mergeOccurrencesCollisionValue(
			filterOccurrencesBySelector(hostDoc.propertyOccurrences, compiled.selector),
		);
		startIndex = 2;
	} else {
		current = lookupRootSegment(hostDoc, firstSeg, getProseStats, getMentionsForDoc);
	}
	if (current === undefined) {
		return { resolved: false, values: [] };
	}

	const isFileRoot = startIndex === 1 && firstSeg.toLowerCase() === 'file';

	for (let i = startIndex; i < segments.length; i++) {
		const seg = segments[i]!;
		if (current === null || current === undefined) {
			return { resolved: false, values: [] };
		}

		if (Array.isArray(current)) {
			if (ARRAY_INDEX_RE.test(seg)) {
				const idx = Number(seg);
				if (!Number.isSafeInteger(idx) || idx < 0 || idx >= current.length) {
					return { resolved: false, values: [] };
				}
				current = current[idx];
			} else {
				const mapped: unknown[] = [];
				for (const item of current) {
					if (isPlainObject(item)) {
						const v = lookupObjectSegment(item, seg);
						if (v !== undefined && v !== null) {
							if (Array.isArray(v)) {
								mapped.push(...(v as readonly unknown[]));
							} else {
								mapped.push(v);
							}
						}
					}
				}
				current = mapped;
			}
		} else if (isPlainObject(current)) {
			current =
				i === 1 && isFileRoot
					? lookupFileSegment(current, seg, getTreeOrderRank)
					: lookupObjectSegment(current, seg);
		} else {
			return { resolved: false, values: [] };
		}
	}

	const values: ResolvedHostScalar[] = [];
	const leafKey = segments[segments.length - 1]?.toLowerCase() ?? 'value';
	const ok = collectScalars(current, values, hostDoc.file.path, leafKey);
	if (!ok || values.length === 0) {
		return { resolved: false, values: [] };
	}
	return { resolved: true, values };
}

export function coerceHostScalarForProperty(
	val: ResolvedHostScalar,
	propType: ObsidianPropertyType,
	timeZone: string,
	referenceTimeMs: number,
): CoercedHostPropertyTarget {
	if (typeof val === 'object') {
		const dom = val.spec.domain;
		const ok =
			(propType === 'number' && dom === 'number') ||
			(propType === 'checkbox' && dom === 'boolean') ||
			((propType === 'date' || propType === 'datetime') &&
				(dom === 'date' || dom === 'datetime')) ||
			propType === 'text' ||
			propType === 'multitext';
		return ok
			? { ok: true, kind: 'uncertain', spec: val.spec, seedTuple: val.seedTuple }
			: { ok: false, raw: '~...~' };
	}
	const raw = String(val);
	if (propType === 'number') {
		const num =
			typeof val === 'number'
				? val
				: typeof val === 'string' && STRICT_NUMBER_RE.test(val.trim())
					? Number(val.trim())
					: NaN;
		return Number.isFinite(num)
			? { ok: true, kind: 'number', rhsNum: num === 0 ? 0 : num }
			: { ok: false, raw };
	}
	if (propType === 'checkbox') {
		if (typeof val === 'boolean') return { ok: true, kind: 'checkbox', rhsBool: val };
		const low = typeof val === 'string' ? val.trim().toLowerCase() : '';
		return low === 'true' || low === 'false'
			? { ok: true, kind: 'checkbox', rhsBool: low === 'true' }
			: { ok: false, raw };
	}
	if (propType === 'date' || propType === 'datetime') {
		if (typeof val !== 'string') return { ok: false, raw };
		const res = parseTemporalExpr(val, {
			allowYearOnly: true,
			allowRelative: true,
			timeZone,
			referenceTimeMs,
		});
		return res.ok
			? { ok: true, kind: 'temporal', rhsInterval: res.interval }
			: { ok: false, raw };
	}
	return { ok: true, kind: 'text', rhsRaw: raw, rhsLower: raw.toLowerCase() };
}

export function coerceHostScalarForUnassignedProperty(
	val: ResolvedHostScalar,
	timeZone: string,
): Exclude<CoercedHostPropertyTarget, { readonly ok: false }> {
	if (typeof val === 'object') {
		return { ok: true, kind: 'uncertain', spec: val.spec, seedTuple: val.seedTuple };
	}
	if (typeof val === 'number') return { ok: true, kind: 'number', rhsNum: val === 0 ? 0 : val };
	if (typeof val === 'boolean') return { ok: true, kind: 'checkbox', rhsBool: val };
	if (assessIsoTemporalString(val, timeZone) !== null) {
		const res = parseTemporalExpr(val, {
			allowYearOnly: false,
			allowRelative: false,
			timeZone,
		});
		if (res.ok) return { ok: true, kind: 'temporal', rhsInterval: res.interval };
	}
	return { ok: true, kind: 'text', rhsRaw: val, rhsLower: val.toLowerCase() };
}
