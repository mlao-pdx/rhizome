import { classify } from '../scanner/classifier';
import type { ExtractedTaskInput } from '../scanner/task-extractor';
import {
	deriveIndexedInlinePropertyValue,
	preparePositionedCacheTags,
	type DerivedInlinePropertyContent,
} from './inline-tag-excision';
import {
	createOriginTargetResolver,
	extractExtensionFromPath,
	extractFileNameFromPath,
	isValidNonNegativeOffset,
	resolveOriginTarget,
	setRawLinkInputs,
} from './origin-resolver';
import {
	assessFrontmatterScalarType,
	assessFrontmatterValueType,
	assessInlineStringType,
	assessInlineValueType,
	isExplicitlyTypedUserProperty,
	joinInferredPropertyTypes,
	projectCoercedScalar,
} from './property-assessment';
import {
	coercePropertyValue,
	FORBIDDEN_KEYS,
	OMITTED_PROPERTY_VIEW_KEYS,
	resolveUserPropertyType,
	sanitizeLineNumber,
	sanitizeScalar,
} from './property-coercion';
import { stripTagHash } from './scopes';
import {
	computeTopologyDigest,
	extractValidSpan,
	packSpanPairs,
	setDocumentSpanTable,
} from './span-table';
import { computeCoreDigest, computeLocationsDigest } from './stage0-digests';
import { formatEpochMsToMinuteIso, MAX_SAFE_EPOCH_MS } from './temporal';
import {
	EMPTY_FROZEN_ARRAY,
	getSystemScopeForPropertyKey,
	type DocumentDiagnostic,
	type DocumentDiagnosticCode,
	type NormalizedBlock,
	type NormalizedDocument,
	type NormalizedFileInfo,
	type NormalizedHeading,
	type NormalizedLink,
	type NormalizedTask,
	type ObsidianPosInput,
	type ObsidianPropertyType,
	type PropertyOccurrence,
	type PropertySource,
	type PropertyTypeRegistry,
	type ResolvedEngineConfig,
	type SanitizedScalar,
	type TypedPropertyValue,
} from './types';

export type { ExtractedTaskInput, ObsidianPosInput };
export { createOriginTargetResolver, resolveOriginTarget };

const internalFileEpochMsMap = new WeakMap<
	NormalizedFileInfo,
	{ readonly ctime: number; readonly mtime: number }
>();

/**
 * Returns the internal UTC epoch-millisecond `{ ctime, mtime }` recorded when `file`
 * was normalized by `normalizeObsidianMetadata`, if available.
 */
export function getInternalFileEpochMs(
	file: NormalizedFileInfo,
): { readonly ctime: number; readonly mtime: number } | undefined {
	return internalFileEpochMsMap.get(file);
}

/**
 * Registers the internal UTC epoch-millisecond `{ ctime, mtime }` for a `NormalizedFileInfo`
 * constructed during normalization or incremental rebinding.
 */
export function setInternalFileEpochMs(
	file: NormalizedFileInfo,
	epochs: { readonly ctime: number; readonly mtime: number },
): void {
	internalFileEpochMsMap.set(file, epochs);
}

export interface NormalizedFileInfoFields {
	readonly path: string;
	readonly parent: string;
	readonly name?: string | undefined;
	readonly basename: string;
	readonly extension?: string | undefined;
	readonly created: string;
	readonly modified: string;
	readonly size: number;
}

export function resolveObsidianFileName(tfile: Pick<ObsidianFileInput, 'path' | 'name'>): string {
	return typeof tfile.name === 'string' && tfile.name.length > 0
		? tfile.name
		: extractFileNameFromPath(tfile.path);
}

export function resolveObsidianFileExtension(
	tfile: Pick<ObsidianFileInput, 'path' | 'extension'>,
): string {
	const raw =
		typeof tfile.extension === 'string'
			? tfile.extension
			: extractExtensionFromPath(tfile.path);
	return raw.replace(/^\.+/, '').toLowerCase();
}

/**
 * Constructs a monomorphic 8-key `NormalizedFileInfo` plain object.
 */
export function createNormalizedFileInfo(fields: NormalizedFileInfoFields): NormalizedFileInfo {
	const name =
		typeof fields.name === 'string' && fields.name.length > 0
			? fields.name
			: extractFileNameFromPath(fields.path);
	const rawExt =
		typeof fields.extension === 'string'
			? fields.extension
			: extractExtensionFromPath(fields.path);
	return {
		path: fields.path,
		parent: fields.parent,
		name,
		basename: fields.basename,
		extension: rawExt.replace(/^\.+/, '').toLowerCase(),
		created: fields.created,
		modified: fields.modified,
		size: fields.size,
	};
}

export interface ObsidianLocInput {
	readonly line: number;
	readonly col: number;
	readonly offset: number;
}

export interface ObsidianFileInput {
	readonly path: string;
	readonly name?: string | undefined;
	readonly basename: string;
	readonly extension?: string | undefined;
	readonly parent?: { readonly path: string } | null | undefined;
	readonly stat: {
		readonly ctime: number;
		readonly mtime: number;
		readonly size: number;
	};
}

export interface ObsidianLinkCacheInput {
	readonly link: string;
	readonly original?: string | undefined;
	readonly displayText?: string | undefined;
	readonly key?: string | undefined;
	readonly position?: ObsidianPosInput | undefined;
}

export interface ObsidianMetadataCacheInput {
	readonly frontmatter?: Readonly<Record<string, unknown>> | undefined;
	readonly tags?:
		| ReadonlyArray<{
				readonly tag: string;
				readonly position?: ObsidianPosInput | undefined;
		  }>
		| undefined;
	readonly headings?:
		| ReadonlyArray<{
				readonly heading: string;
				readonly level: number;
				readonly position?: ObsidianPosInput | undefined;
		  }>
		| undefined;
	readonly links?: readonly ObsidianLinkCacheInput[] | undefined;
	readonly frontmatterLinks?: readonly ObsidianLinkCacheInput[] | undefined;
	readonly embeds?: readonly ObsidianLinkCacheInput[] | undefined;
	readonly blocks?:
		| Readonly<
				Record<
					string,
					{
						readonly id: string;
						readonly position?: ObsidianPosInput | undefined;
					}
				>
		  >
		| undefined;
}

export interface InlinePropertyInput {
	readonly key: string;
	readonly value: unknown;
	readonly contexts?: readonly string[] | undefined;
	readonly tags?: readonly string[] | undefined;
	readonly rawContent?: string | undefined;
	readonly contentRange?: { readonly from: number; readonly to: number } | null | undefined;
	readonly source?: 'dataview' | 'rhizome' | undefined;
	readonly line?: number | null | undefined;
	readonly position?: ObsidianPosInput | null | undefined;
}

export type ResolveLinkPathFn = (rawTarget: string, sourcePath: string) => string | null;

function validateIntegerTimestampMs(val: number, fieldName: string): number {
	if (!Number.isSafeInteger(val) || Math.abs(val) > MAX_SAFE_EPOCH_MS) {
		throw new Error(`Invalid file stat ${fieldName}: ${val}`);
	}
	return val === 0 ? 0 : val;
}

export function validateFileStat(tfile: ObsidianFileInput): {
	readonly ctime: number;
	readonly mtime: number;
	readonly size: number;
} {
	const ctime = validateIntegerTimestampMs(tfile.stat.ctime, 'ctime');
	const mtime = validateIntegerTimestampMs(tfile.stat.mtime, 'mtime');
	if (!Number.isSafeInteger(tfile.stat.size) || tfile.stat.size < 0) {
		throw new Error(`Invalid file stat size: ${tfile.stat.size}`);
	}
	const size = tfile.stat.size === 0 ? 0 : tfile.stat.size;
	return { ctime, mtime, size };
}

const INLINE_WIKILINK_RE = /\[\[([^[\]\r\n]+)\]\]/g;

function sanitizeLinkPropertyKey(rawKey: string): string | null {
	const trimmed = rawKey.trim();
	const lower = trimmed.toLowerCase();
	if (
		trimmed.length === 0 ||
		FORBIDDEN_KEYS.has(trimmed) ||
		FORBIDDEN_KEYS.has(lower) ||
		FORBIDDEN_KEYS.has(rawKey) ||
		OMITTED_PROPERTY_VIEW_KEYS.has(lower)
	) {
		return null;
	}
	return trimmed;
}

function resolveFrontmatterLinkProperties(
	rawKey: string | undefined,
	frontmatter: Readonly<Record<string, unknown>> | undefined,
): readonly (string | null)[] {
	if (typeof rawKey !== 'string') {
		return [null];
	}
	const baseKey =
		frontmatter &&
		typeof frontmatter === 'object' &&
		Object.prototype.hasOwnProperty.call(frontmatter, rawKey)
			? rawKey
			: rawKey.replace(/(?:\.\d+)+$/, '');
	const classified = classify(baseKey);
	if (!classified.ok) {
		return [sanitizeLinkPropertyKey(baseKey)];
	}
	const props: string[] = [];
	const seen = new Set<string>();
	for (let i = 0; i < classified.entries.length; i++) {
		const clean = sanitizeLinkPropertyKey(classified.entries[i]!.key);
		if (clean !== null && !seen.has(clean)) {
			seen.add(clean);
			props.push(clean);
		}
	}
	return props.length === 0 ? [null] : props;
}

function extractWikilinksFromValue(val: unknown): ObsidianLinkCacheInput[] {
	const texts: string[] = [];
	if (typeof val === 'string') {
		if (val.includes('[[')) {
			texts.push(val);
		}
	} else if (Array.isArray(val)) {
		for (const item of val as readonly unknown[]) {
			if (typeof item === 'string' && item.includes('[[')) {
				texts.push(item);
			}
		}
	}
	if (texts.length === 0) {
		return [];
	}

	const out: ObsidianLinkCacheInput[] = [];
	for (const str of texts) {
		INLINE_WIKILINK_RE.lastIndex = 0;
		let match: RegExpExecArray | null;
		while ((match = INLINE_WIKILINK_RE.exec(str)) !== null) {
			if (match.index > 0 && str[match.index - 1] === '!') {
				continue;
			}
			const inner = match[1]!;
			const pipeIdx = inner.indexOf('|');
			if (pipeIdx === -1) {
				const link = inner.trim();
				if (link.length > 0) {
					out.push({ link, original: match[0] });
				}
			} else {
				const rawLink = inner.slice(0, pipeIdx);
				const unescaped = rawLink.endsWith('\\') ? rawLink.slice(0, -1) : rawLink;
				const link = unescaped.trim();
				if (link.length === 0) {
					continue;
				}
				const alias = inner.slice(pipeIdx + 1).trim();
				out.push({
					link,
					original: match[0],
					...(alias.length > 0 ? { displayText: alias } : {}),
				});
			}
		}
	}
	return out;
}

interface PreparedInlineAttribution {
	readonly property: string;
	readonly value: unknown;
	readonly position: ObsidianPosInput | null | undefined;
	readonly startOffset: number | null;
	readonly endOffset: number | null;
	readonly span: number;
	readonly orderIndex: number;
	readonly coveredLinks: Map<string, number>;
}

function resolveLinkLabel(l: ObsidianLinkCacheInput, raw: string): string | null {
	if (typeof l.original === 'string' && l.original.length > 0) {
		const orig = l.original;
		if (orig.startsWith('[[') || orig.startsWith('![[')) {
			const pipeIdx = orig.indexOf('|');
			if (pipeIdx === -1) {
				return null;
			}
			const innerEnd = orig.endsWith(']]') ? orig.length - 2 : orig.length;
			const rawAlias = orig.slice(pipeIdx + 1, innerEnd).trim();
			if (rawAlias.length === 0) {
				return null;
			}
			return typeof l.displayText === 'string' && l.displayText.length > 0
				? l.displayText
				: rawAlias;
		}
		return typeof l.displayText === 'string' && l.displayText.length > 0 ? l.displayText : null;
	}
	if (typeof l.displayText === 'string' && l.displayText.length > 0 && l.displayText !== raw) {
		return l.displayText;
	}
	return null;
}

function normalizeLinkItem(
	l: ObsidianLinkCacheInput,
	source: 'frontmatter' | 'inline' | 'embed',
	sourcePath: string,
	origin: string,
	resolveLinkPath: ResolveLinkPathFn | undefined,
	property: string | null,
): NormalizedLink {
	const raw = l.link;
	let rawTarget = raw;
	let subpath = '';
	const hashIdx = raw.indexOf('#');
	const blockIdx = raw.indexOf('^');
	const splitIdx =
		hashIdx !== -1 && blockIdx !== -1
			? Math.min(hashIdx, blockIdx)
			: hashIdx !== -1
				? hashIdx
				: blockIdx;

	if (splitIdx === 0) {
		rawTarget = sourcePath;
		subpath = raw;
	} else if (splitIdx > 0) {
		rawTarget = raw.slice(0, splitIdx);
		subpath = raw.slice(splitIdx);
	}

	const path =
		splitIdx === 0
			? sourcePath
			: resolveLinkPath
				? resolveLinkPath(rawTarget, sourcePath)
				: null;

	const targetSubpath = subpath.startsWith('^') ? `#${subpath}` : subpath;

	return {
		target: `${path ?? rawTarget}${targetSubpath}`,
		path,
		subpath,
		label: resolveLinkLabel(l, raw),
		source,
		property,
		origin,
	};
}

function clampHeadingLevel(rawLevel: number): 1 | 2 | 3 | 4 | 5 | 6 {
	return (Number.isFinite(rawLevel) ? Math.min(6, Math.max(1, Math.trunc(rawLevel))) : 1) as
		1 | 2 | 3 | 4 | 5 | 6;
}

/**
 * Normalizes an Obsidian `TFile`, `CachedMetadata`, inline properties, and extracted tasks
 * into a lean Stage-0 `NormalizedDocument` with precomputed `(coreDigest, locationsDigest, topologyDigest)`
 * and packed UTF-16 `spanTable`.
 */
export function normalizeObsidianMetadata(
	tfile: ObsidianFileInput,
	cache: ObsidianMetadataCacheInput | null,
	resolvedConfig: ResolvedEngineConfig,
	inlineProperties: readonly InlinePropertyInput[] = [],
	resolveLinkPath?: ResolveLinkPathFn,
	extractedTasks: readonly ExtractedTaskInput[] = [],
	inferredFrontmatterTypes?: Readonly<PropertyTypeRegistry>,
): NormalizedDocument {
	const { ctime, mtime, size } = validateFileStat(tfile);
	const { timeZone, propertyTypes, normalizationFingerprint } = resolvedConfig;
	const localFrontmatterTypes = Object.create(null) as PropertyTypeRegistry;

	const originResolver = createOriginTargetResolver(tfile.path, cache?.blocks, cache?.headings);

	let maxObservedOffset = size;
	const observeSpan = (pair: readonly [number, number] | null): void => {
		if (pair !== null && pair[1] > maxObservedOffset) {
			maxObservedOffset = pair[1];
		}
	};

	const propertyOccurrencesBuf: PropertyOccurrence[] = [];
	const propertySpanPairs: Array<readonly [number, number] | null> = [];
	const diagnosticsBuf: DocumentDiagnostic[] = [];

	const recordDocDiagnosticIfInvalid = (
		tv: TypedPropertyValue,
		key: string,
		rawKey: string,
		source: PropertySource,
		line: number | null,
		occurrenceIndex: number,
		valueIndex: number,
	): void => {
		if (tv.kind !== 'invalid') return;
		const code: DocumentDiagnosticCode =
			tv.reason === 'REVERSED_DATE_RANGE'
				? 'DOC_REVERSED_DATE_RANGE'
				: tv.reason === 'SKIPPED_DATE'
					? 'DOC_SKIPPED_DATE'
					: 'DOC_INVALID_PROPERTY_VALUE';

		diagnosticsBuf.push({
			code,
			filePath: tfile.path,
			fileBasename: tfile.basename,
			propertyKey: key,
			rawKey,
			rawValue: tv.raw,
			expectedType: tv.expectedType,
			source,
			line,
			occurrenceIndex,
			valueIndex,
			issue:
				code === 'DOC_REVERSED_DATE_RANGE'
					? `The left endpoint starts on or after the exclusive end contributed by the right endpoint in "${tv.raw}".`
					: code === 'DOC_SKIPPED_DATE'
						? `Date "${tv.raw}" does not exist in timezone "${timeZone}".`
						: `Value "${tv.raw}" is not a valid ${tv.expectedType}.`,
			hint: tv.hint,
		});
	};

	const aliasSet = new Set<string>();
	const aliasLocationTuplesBuf: string[] = [];
	const aliasSpanPairs: Array<readonly [number, number] | null> = [];

	const tagSet = new Set<string>();
	const tagLocationTuplesBuf: string[] = [];
	const tagSpanPairs: Array<readonly [number, number] | null> = [];

	const cssclassSet = new Set<string>();

	const recordSystemScopeEntry = (
		systemScope: 'tag' | 'aliases' | 'cssclasses',
		val: unknown,
		source: PropertySource,
		rawPosition?: ObsidianPosInput | null,
	): void => {
		const items = Array.isArray(val) ? (val as readonly unknown[]) : [val];
		if (systemScope === 'cssclasses') {
			if (source !== 'frontmatter') return;
			for (const item of items) {
				if (typeof item !== 'string') continue;
				for (const tok of item.split(/\s+/)) {
					if (tok.length > 0) {
						cssclassSet.add(tok);
					}
				}
			}
			return;
		}

		const occOrigin =
			source === 'frontmatter'
				? originResolver.noteOrigin
				: originResolver.resolve(rawPosition);
		const itemSpan = source === 'frontmatter' ? null : extractValidSpan(rawPosition);
		observeSpan(itemSpan);

		if (systemScope === 'aliases') {
			for (const item of items) {
				const s = sanitizeScalar(item);
				if (!s.valid) continue;
				const tv = coercePropertyValue(item, 'multitext', timeZone);
				if (tv.kind === 'text') {
					aliasSet.add(tv.value);
					aliasLocationTuplesBuf.push(tv.value, source, occOrigin);
					aliasSpanPairs.push(itemSpan);
				}
			}
			return;
		}

		for (const item of items) {
			const s = sanitizeScalar(item);
			if (!s.valid) continue;
			const tv = coercePropertyValue(item, 'text', timeZone);
			if (tv.kind === 'text') {
				const stripped = stripTagHash(tv.value);
				if (stripped) {
					tagSet.add(stripped);
					tagLocationTuplesBuf.push(stripped, source, occOrigin);
					tagSpanPairs.push(itemSpan);
				}
			}
		}
	};

	const addOccurrence = (
		rawKey: string,
		val: unknown,
		source: PropertySource,
		rawLine?: number | null,
		rawPosition?: ObsidianPosInput | null,
		rawContexts?: readonly string[],
		rawTags?: readonly string[],
	): void => {
		if (source === 'frontmatter' && rawKey === 'position') return;
		const trimmedKey = rawKey.trim();
		const key = trimmedKey.toLowerCase();
		if (
			!key ||
			FORBIDDEN_KEYS.has(key) ||
			FORBIDDEN_KEYS.has(trimmedKey) ||
			FORBIDDEN_KEYS.has(rawKey)
		) {
			return;
		}

		const systemScope = getSystemScopeForPropertyKey(key);
		if (systemScope !== undefined) {
			recordSystemScopeEntry(systemScope, val, source, rawPosition);
			return;
		}
		if (OMITTED_PROPERTY_VIEW_KEYS.has(key)) {
			return;
		}

		const line = sanitizeLineNumber(rawLine);
		const isExplicit = isExplicitlyTypedUserProperty(key, propertyTypes);
		let propertyType: ObsidianPropertyType;
		let isConstrainedType = isExplicit;

		if (isExplicit) {
			propertyType = resolveUserPropertyType(key, propertyTypes);
		} else if (source === 'frontmatter') {
			if (!Array.isArray(val) && !sanitizeScalar(val).valid) return;
			const assessed = assessFrontmatterValueType(val, timeZone);
			if (assessed !== undefined) {
				const joined = joinInferredPropertyTypes(localFrontmatterTypes[key], assessed);
				if (joined !== undefined) {
					localFrontmatterTypes[key] = joined;
				}
			}
			propertyType = assessed ?? (Array.isArray(val) ? 'multitext' : 'text');
		} else {
			const vaultPropagated =
				inferredFrontmatterTypes !== undefined &&
				Object.prototype.hasOwnProperty.call(inferredFrontmatterTypes, key)
					? inferredFrontmatterTypes[key]
					: undefined;
			const propagated = joinInferredPropertyTypes(
				localFrontmatterTypes[key],
				vaultPropagated,
			);
			if (propagated !== undefined) {
				propertyType = propagated;
				isConstrainedType = true;
			} else {
				const assessed = assessInlineValueType(val, timeZone);
				propertyType = assessed ?? (Array.isArray(val) ? 'multitext' : 'text');
			}
		}

		const occurrenceIndex = propertyOccurrencesBuf.length;
		const occOrigin =
			source === 'frontmatter'
				? originResolver.noteOrigin
				: originResolver.resolve(rawPosition);
		const occSpan = source === 'frontmatter' ? null : extractValidSpan(rawPosition);
		observeSpan(occSpan);

		const contexts: readonly string[] =
			rawContexts && rawContexts.length > 0 ? [...rawContexts] : EMPTY_FROZEN_ARRAY;
		const occTags: readonly string[] =
			rawTags && rawTags.length > 0 ? [...rawTags] : EMPTY_FROZEN_ARRAY;

		if (Array.isArray(val)) {
			const sanitizedList: SanitizedScalar[] = [];
			const typedValues: TypedPropertyValue[] = [];
			const assessEachMultitextElement = !isConstrainedType && propertyType === 'multitext';
			for (const item of val as readonly unknown[]) {
				const s = sanitizeScalar(item);
				if (!s.valid) continue;
				const valueIndex = typedValues.length;
				const elemType = assessEachMultitextElement
					? source === 'frontmatter'
						? (assessFrontmatterScalarType(item, timeZone) ?? 'text')
						: typeof item === 'string'
							? (assessInlineStringType(item, timeZone) ?? 'text')
							: (assessFrontmatterScalarType(item, timeZone) ?? 'text')
					: propertyType;
				const tv = coercePropertyValue(item, elemType, timeZone);
				sanitizedList.push(projectCoercedScalar(tv, s.scalar, true));
				typedValues.push(tv);
				recordDocDiagnosticIfInvalid(
					tv,
					key,
					rawKey,
					source,
					line,
					occurrenceIndex,
					valueIndex,
				);
			}
			propertyOccurrencesBuf.push({
				key,
				rawKey,
				contexts,
				tags: occTags,
				source,
				origin: occOrigin,
				line,
				propertyType,
				rawValue: sanitizedList,
				typedValues,
			});
			propertySpanPairs.push(occSpan);
		} else {
			const s = sanitizeScalar(val);
			if (!s.valid) return;
			const tv = coercePropertyValue(val, propertyType, timeZone);
			recordDocDiagnosticIfInvalid(tv, key, rawKey, source, line, occurrenceIndex, 0);
			propertyOccurrencesBuf.push({
				key,
				rawKey,
				contexts,
				tags: occTags,
				source,
				origin: occOrigin,
				line,
				propertyType,
				rawValue: projectCoercedScalar(tv, s.scalar, false),
				typedValues: [tv],
			});
			propertySpanPairs.push(occSpan);
		}
	};

	for (const [k, v] of Object.entries(cache?.frontmatter ?? {})) {
		if (k === 'position') continue;
		const classified = classify(k);
		if (classified.ok) {
			for (let i = 0; i < classified.entries.length; i++) {
				const entry = classified.entries[i]!;
				addOccurrence(entry.key, v, 'frontmatter', null, null, entry.contexts);
			}
		} else {
			addOccurrence(k, v, 'frontmatter', null, null);
		}
	}
	const inlineAttributions: PreparedInlineAttribution[] = [];
	const positionedInlineAttributions: PreparedInlineAttribution[] = [];
	let seenPositionedAttributionKeys: Set<string> | null = null;

	const positionedCacheTags =
		inlineProperties.length > 0 ? preparePositionedCacheTags(cache?.tags) : EMPTY_FROZEN_ARRAY;
	let prevRawContent: string | undefined;
	let prevContentFrom: number | null | undefined;
	let prevContentTo: number | null | undefined;
	let prevDerivedContent: DerivedInlinePropertyContent | undefined;

	for (let i = 0; i < inlineProperties.length; i++) {
		const inline = inlineProperties[i]!;
		const inlineSource: PropertySource = inline.source === 'rhizome' ? 'rhizome' : 'dataview';

		let effectiveValue: unknown = inline.value;
		let effectiveTags: readonly string[] | undefined = inline.tags;
		if (typeof inline.rawContent === 'string') {
			const cFrom = inline.contentRange?.from ?? null;
			const cTo = inline.contentRange?.to ?? null;
			if (
				prevDerivedContent !== undefined &&
				inline.rawContent === prevRawContent &&
				cFrom === prevContentFrom &&
				cTo === prevContentTo
			) {
				effectiveValue = prevDerivedContent.value;
				effectiveTags = prevDerivedContent.tags;
			} else {
				const derived = deriveIndexedInlinePropertyValue(
					inline.rawContent,
					inline.contentRange,
					positionedCacheTags,
				);
				prevRawContent = inline.rawContent;
				prevContentFrom = cFrom;
				prevContentTo = cTo;
				prevDerivedContent = derived;
				effectiveValue = derived.value;
				effectiveTags = derived.tags;
			}
		}

		addOccurrence(
			inline.key,
			effectiveValue,
			inlineSource,
			inline.line,
			inline.position,
			inline.contexts,
			effectiveTags,
		);

		const prop = typeof inline.key === 'string' ? sanitizeLinkPropertyKey(inline.key) : null;
		if (prop === null) {
			continue;
		}
		const pStart = inline.position?.start?.offset;
		const pEnd = inline.position?.end?.offset;
		const hasValidSpan =
			isValidNonNegativeOffset(pStart) && isValidNonNegativeOffset(pEnd) && pStart <= pEnd;
		if (hasValidSpan) {
			const spanKey = `${pStart}:${pEnd}:${prop}`;
			seenPositionedAttributionKeys ??= new Set<string>();
			if (seenPositionedAttributionKeys.has(spanKey)) {
				continue;
			}
			seenPositionedAttributionKeys.add(spanKey);
		}
		const entry: PreparedInlineAttribution = {
			property: prop,
			value: effectiveValue,
			position: inline.position,
			startOffset: hasValidSpan ? pStart : null,
			endOffset: hasValidSpan ? pEnd : null,
			span: hasValidSpan ? pEnd - pStart : 0,
			orderIndex: i,
			coveredLinks: new Map<string, number>(),
		};
		inlineAttributions.push(entry);
		if (hasValidSpan) {
			positionedInlineAttributions.push(entry);
		}
	}
	if (positionedInlineAttributions.length > 1) {
		positionedInlineAttributions.sort(
			(a, b) =>
				a.span - b.span || b.startOffset! - a.startOffset! || a.orderIndex - b.orderIndex,
		);
	}

	for (const t of cache?.tags ?? []) {
		const stripped = stripTagHash(t.tag);
		if (stripped) {
			tagSet.add(stripped);
			tagLocationTuplesBuf.push(stripped, 'inline', originResolver.resolve(t.position));
			const tagSpan = extractValidSpan(t.position);
			observeSpan(tagSpan);
			tagSpanPairs.push(tagSpan);
		}
	}

	const linksBuf: NormalizedLink[] = [];
	const rawLinkStrings: string[] = [];
	const linkSpanPairs: Array<readonly [number, number] | null> = [];

	for (const l of cache?.frontmatterLinks ?? []) {
		const props = resolveFrontmatterLinkProperties(l.key, cache?.frontmatter);
		for (let i = 0; i < props.length; i++) {
			linksBuf.push(
				normalizeLinkItem(
					l,
					'frontmatter',
					tfile.path,
					originResolver.noteOrigin,
					resolveLinkPath,
					props[i]!,
				),
			);
			rawLinkStrings.push(l.link);
			linkSpanPairs.push(null);
		}
	}

	for (const l of cache?.links ?? []) {
		let matchedProperty: string | null = null;
		let extraMatchedProperties: string[] | null = null;
		let matchStart = -1;
		let matchEnd = -1;
		const lStart = l.position?.start?.offset;
		const lEnd = l.position?.end?.offset;
		if (isValidNonNegativeOffset(lStart) && positionedInlineAttributions.length > 0) {
			const effectiveEnd = isValidNonNegativeOffset(lEnd) && lStart <= lEnd ? lEnd : lStart;
			const trimmedLinkKey = l.link.trim();
			for (let i = 0; i < positionedInlineAttributions.length; i++) {
				const attr = positionedInlineAttributions[i]!;
				const aStart = attr.startOffset!;
				const aEnd = attr.endOffset!;
				if (aStart <= lStart && effectiveEnd <= aEnd) {
					if (matchedProperty === null) {
						matchedProperty = attr.property;
						matchStart = aStart;
						matchEnd = aEnd;
					} else if (aStart === matchStart && aEnd === matchEnd) {
						extraMatchedProperties ??= [];
						extraMatchedProperties.push(attr.property);
					}
				}
				const overlaps =
					lStart === effectiveEnd
						? aStart <= lStart && lStart <= aEnd
						: lStart < aEnd && effectiveEnd > aStart;
				if (overlaps) {
					attr.coveredLinks.set(
						trimmedLinkKey,
						(attr.coveredLinks.get(trimmedLinkKey) ?? 0) + 1,
					);
				}
			}
		}
		const resolvedOrigin = originResolver.resolve(l.position);
		const linkSpan = extractValidSpan(l.position);
		observeSpan(linkSpan);
		linksBuf.push(
			normalizeLinkItem(
				l,
				'inline',
				tfile.path,
				resolvedOrigin,
				resolveLinkPath,
				matchedProperty,
			),
		);
		rawLinkStrings.push(l.link);
		linkSpanPairs.push(linkSpan);
		if (extraMatchedProperties !== null) {
			for (let i = 0; i < extraMatchedProperties.length; i++) {
				linksBuf.push(
					normalizeLinkItem(
						l,
						'inline',
						tfile.path,
						resolvedOrigin,
						resolveLinkPath,
						extraMatchedProperties[i]!,
					),
				);
				rawLinkStrings.push(l.link);
				linkSpanPairs.push(linkSpan);
			}
		}
	}

	for (let i = 0; i < inlineAttributions.length; i++) {
		const attr = inlineAttributions[i]!;
		const extracted = extractWikilinksFromValue(attr.value);
		if (extracted.length === 0) {
			continue;
		}
		const inlineOrigin = originResolver.resolve(attr.position);
		const fallbackSpan = extractValidSpan(attr.position);
		observeSpan(fallbackSpan);
		for (let j = 0; j < extracted.length; j++) {
			const ext = extracted[j]!;
			const trimmedLinkKey = ext.link.trim();
			const remaining = attr.coveredLinks.get(trimmedLinkKey) ?? 0;
			if (remaining > 0) {
				attr.coveredLinks.set(trimmedLinkKey, remaining - 1);
				continue;
			}
			linksBuf.push(
				normalizeLinkItem(
					ext,
					'inline',
					tfile.path,
					inlineOrigin,
					resolveLinkPath,
					attr.property,
				),
			);
			rawLinkStrings.push(ext.link);
			linkSpanPairs.push(fallbackSpan);
		}
	}

	const embedsBuf: NormalizedLink[] = [];
	const rawEmbedStrings: string[] = [];
	const embedSpanPairs: Array<readonly [number, number] | null> = [];
	for (const e of cache?.embeds ?? []) {
		embedsBuf.push(
			normalizeLinkItem(
				e,
				'embed',
				tfile.path,
				originResolver.resolve(e.position),
				resolveLinkPath,
				null,
			),
		);
		rawEmbedStrings.push(e.link);
		const embedSpan = extractValidSpan(e.position);
		observeSpan(embedSpan);
		embedSpanPairs.push(embedSpan);
	}

	const blocksBuf: NormalizedBlock[] = [];
	const blockSpanPairs: Array<readonly [number, number] | null> = [];
	for (const b of Object.values(cache?.blocks ?? {})) {
		const cleanedId = b.id.replace(/^\^+/, '');
		if (cleanedId.length > 0) {
			blocksBuf.push({
				id: cleanedId,
				origin: originResolver.forBlock(cleanedId),
			});
			const blkSpan = extractValidSpan(b.position);
			observeSpan(blkSpan);
			blockSpanPairs.push(blkSpan);
		}
	}

	const tasksBuf: NormalizedTask[] = [];
	const taskSpanPairs: Array<readonly [number, number] | null> = [];
	for (let i = 0; i < extractedTasks.length; i++) {
		const t = extractedTasks[i]!;
		const cleanedTaskBlockId = t.blockId ? t.blockId.replace(/^\^+/, '') : '';
		const taskOrigin =
			cleanedTaskBlockId.length > 0
				? originResolver.forBlock(cleanedTaskBlockId)
				: originResolver.resolve(t.position);

		tasksBuf.push({
			text: t.text,
			status: t.status,
			symbol: t.symbol,
			done: t.done,
			priority: t.priority,
			due: t.due,
			scheduled: t.scheduled,
			start: t.start,
			created: t.created,
			completed: t.completed,
			cancelled: t.cancelled,
			repeat: t.repeat,
			id: t.id,
			dependsOn: t.dependsOn.length === 0 ? EMPTY_FROZEN_ARRAY : [...t.dependsOn],
			tags: t.tags.length === 0 ? EMPTY_FROZEN_ARRAY : [...t.tags],
			origin: taskOrigin,
		});
		const taskSpan = extractValidSpan(t.position, t.subtreeEndOffset);
		observeSpan(taskSpan);
		taskSpanPairs.push(taskSpan);
	}

	const rawHeadings = cache?.headings ?? [];
	const headingsBuf: NormalizedHeading[] = [];
	const rawHeadingLineSpans: Array<readonly [number, number] | null> = [];
	for (let i = 0; i < rawHeadings.length; i++) {
		const h = rawHeadings[i]!;
		const level = clampHeadingLevel(h.level);
		headingsBuf.push({
			text: h.heading,
			level,
			origin: originResolver.forHeading(h.heading),
		});
		const hSpan = extractValidSpan(h.position);
		observeSpan(hSpan);
		rawHeadingLineSpans.push(hSpan);
	}

	// Heading section spans run from heading start up to next heading with level <= h.level or EOF
	const headingSectionSpanPairs: Array<readonly [number, number] | null> = [];
	for (let i = 0; i < headingsBuf.length; i++) {
		const hLineSpan = rawHeadingLineSpans[i]!;
		if (hLineSpan === null) {
			headingSectionSpanPairs.push(null);
			continue;
		}
		const hLevel = headingsBuf[i]!.level;
		const startOffset = hLineSpan[0];
		let sectionEnd = Math.max(hLineSpan[1], maxObservedOffset);
		for (let j = i + 1; j < headingsBuf.length; j++) {
			const nextSpan = rawHeadingLineSpans[j]!;
			if (
				nextSpan !== null &&
				nextSpan[0] >= startOffset &&
				headingsBuf[j]!.level <= hLevel
			) {
				sectionEnd = Math.max(hLineSpan[1], nextSpan[0]);
				break;
			}
		}
		const clampedPair = extractValidSpan(
			{
				start: { line: 0, col: 0, offset: startOffset },
				end: { line: 0, col: 0, offset: sectionEnd },
			},
			sectionEnd,
		);
		headingSectionSpanPairs.push(clampedPair);
	}

	const aliases: readonly string[] =
		aliasSet.size === 0 ? EMPTY_FROZEN_ARRAY : Array.from(aliasSet);
	const tags: readonly string[] =
		tagSet.size === 0 ? EMPTY_FROZEN_ARRAY : Array.from(tagSet).sort();
	const cssclasses: readonly string[] =
		cssclassSet.size === 0 ? EMPTY_FROZEN_ARRAY : Array.from(cssclassSet);
	const headings: readonly NormalizedHeading[] =
		headingsBuf.length === 0 ? EMPTY_FROZEN_ARRAY : headingsBuf;
	const links: readonly NormalizedLink[] = linksBuf.length === 0 ? EMPTY_FROZEN_ARRAY : linksBuf;
	const embeds: readonly NormalizedLink[] =
		embedsBuf.length === 0 ? EMPTY_FROZEN_ARRAY : embedsBuf;
	const blocks: readonly NormalizedBlock[] =
		blocksBuf.length === 0 ? EMPTY_FROZEN_ARRAY : blocksBuf;
	const tasks: readonly NormalizedTask[] = tasksBuf.length === 0 ? EMPTY_FROZEN_ARRAY : tasksBuf;
	const propertyOccurrences: readonly PropertyOccurrence[] =
		propertyOccurrencesBuf.length === 0 ? EMPTY_FROZEN_ARRAY : propertyOccurrencesBuf;
	const aliasLocationTuples: readonly string[] =
		aliasLocationTuplesBuf.length === 0 ? EMPTY_FROZEN_ARRAY : aliasLocationTuplesBuf;
	const tagLocationTuples: readonly string[] =
		tagLocationTuplesBuf.length === 0 ? EMPTY_FROZEN_ARRAY : tagLocationTuplesBuf;
	const diagnostics: readonly DocumentDiagnostic[] =
		diagnosticsBuf.length === 0 ? EMPTY_FROZEN_ARRAY : diagnosticsBuf;

	if (links.length > 0) {
		setRawLinkInputs(links, rawLinkStrings);
	}
	if (embeds.length > 0) {
		setRawLinkInputs(embeds, rawEmbedStrings);
	}

	const file: NormalizedFileInfo = createNormalizedFileInfo({
		path: tfile.path,
		parent: tfile.parent?.path && tfile.parent.path !== '/' ? tfile.parent.path : '',
		name: resolveObsidianFileName(tfile),
		basename: tfile.basename,
		extension: resolveObsidianFileExtension(tfile),
		created: formatEpochMsToMinuteIso(ctime, timeZone),
		modified: formatEpochMsToMinuteIso(mtime, timeZone),
		size,
	});
	setInternalFileEpochMs(file, { ctime, mtime });

	const allSpanPairs: Array<readonly [number, number] | null> = [
		...headingSectionSpanPairs,
		...blockSpanPairs,
		...taskSpanPairs,
		...linkSpanPairs,
		...embedSpanPairs,
		...aliasSpanPairs,
		...tagSpanPairs,
		...propertySpanPairs,
	];
	const spanTable = packSpanPairs(allSpanPairs);

	const kindCounts: readonly [number, number, number, number, number, number, number, number] = [
		headings.length,
		blocks.length,
		tasks.length,
		links.length,
		embeds.length,
		Math.floor(aliasLocationTuples.length / 3),
		Math.floor(tagLocationTuples.length / 3),
		propertyOccurrences.length,
	];

	const coreDigest = computeCoreDigest({
		file,
		aliases,
		tags,
		cssclasses,
		headings,
		links,
		embeds,
		blocks,
		tasks,
		propertyOccurrences,
	});
	const locationsDigest = computeLocationsDigest(
		aliasLocationTuples,
		tagLocationTuples,
		propertyOccurrences,
	);
	const topologyDigest = computeTopologyDigest(spanTable, kindCounts);

	const doc: NormalizedDocument = {
		normalizationFingerprint,
		file,
		aliases,
		tags,
		cssclasses,
		headings,
		links,
		embeds,
		blocks,
		tasks,
		propertyOccurrences,
		aliasLocationTuples,
		tagLocationTuples,
		coreDigest,
		locationsDigest,
		topologyDigest,
		diagnostics,
	};
	setDocumentSpanTable(doc, spanTable);
	return doc;
}
