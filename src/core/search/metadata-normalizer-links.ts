import { resolveFrontmatterClassifierEntry } from './inline-array-assessment';
import type {
	ObsidianLinkCacheInput,
	ObsidianMetadataCacheInput,
	ResolveLinkPathFn,
} from './metadata-normalizer-file';
import {
	isValidNonNegativeOffset,
	type OriginTargetResolver,
	setRawLinkInputs,
} from './origin-resolver';
import { FORBIDDEN_KEYS, OMITTED_PROPERTY_VIEW_KEYS } from './property-coercion';
import { extractValidSpan } from './span-table';
import {
	EMPTY_FROZEN_ARRAY,
	type NormalizedLink,
	type ObsidianPosInput,
	type PropertyTypeRegistry,
} from './types';

const INLINE_WIKILINK_RE = /\[\[([^[\]\r\n]+)\]\]/g;

export interface PreparedInlineAttribution {
	readonly property: string;
	readonly value: unknown;
	readonly position: ObsidianPosInput | null | undefined;
	readonly startOffset: number | null;
	readonly endOffset: number | null;
	readonly span: number;
	readonly orderIndex: number;
	readonly coveredLinks: Map<string, number>;
}

export function sanitizeLinkPropertyKey(rawKey: string): string | null {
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

function resolveFrontmatterLinkProperty(
	rawKey: string | undefined,
	frontmatter: Readonly<Record<string, unknown>> | undefined,
	propertyTypes: Readonly<PropertyTypeRegistry>,
): string | null {
	if (typeof rawKey !== 'string') return null;
	const baseKey =
		frontmatter &&
		typeof frontmatter === 'object' &&
		Object.prototype.hasOwnProperty.call(frontmatter, rawKey)
			? rawKey
			: rawKey.replace(/(?:\.\d+)+$/, '');
	const entry = resolveFrontmatterClassifierEntry(baseKey, propertyTypes);
	return sanitizeLinkPropertyKey(entry.key);
}

function extractWikilinksFromValue(val: unknown): ObsidianLinkCacheInput[] {
	const texts: string[] = [];
	if (typeof val === 'string') {
		if (val.includes('[[')) texts.push(val);
	} else if (Array.isArray(val)) {
		for (const item of val as readonly unknown[]) {
			if (typeof item === 'string' && item.includes('[[')) texts.push(item);
		}
	}
	if (texts.length === 0) return [];

	const out: ObsidianLinkCacheInput[] = [];
	for (const str of texts) {
		INLINE_WIKILINK_RE.lastIndex = 0;
		let match: RegExpExecArray | null;
		while ((match = INLINE_WIKILINK_RE.exec(str)) !== null) {
			if (match.index > 0 && str[match.index - 1] === '!') continue;
			const inner = match[1]!;
			const pipeIdx = inner.indexOf('|');
			if (pipeIdx === -1) {
				const link = inner.trim();
				if (link.length > 0) out.push({ link, original: match[0] });
			} else {
				const rawLink = inner.slice(0, pipeIdx);
				const unescaped = rawLink.endsWith('\\') ? rawLink.slice(0, -1) : rawLink;
				const link = unescaped.trim();
				if (link.length === 0) continue;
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

function resolveLinkLabel(l: ObsidianLinkCacheInput, raw: string): string | null {
	if (typeof l.original === 'string' && l.original.length > 0) {
		const orig = l.original;
		if (orig.startsWith('[[') || orig.startsWith('![[')) {
			const pipeIdx = orig.indexOf('|');
			if (pipeIdx === -1) return null;
			const innerEnd = orig.endsWith(']]') ? orig.length - 2 : orig.length;
			const rawAlias = orig.slice(pipeIdx + 1, innerEnd).trim();
			if (rawAlias.length === 0) return null;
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

export function normalizeLinksAndEmbeds(
	sourcePath: string,
	cache: ObsidianMetadataCacheInput | null,
	propertyTypes: Readonly<PropertyTypeRegistry>,
	originResolver: OriginTargetResolver,
	resolveLinkPath: ResolveLinkPathFn | undefined,
	inlineAttributions: readonly PreparedInlineAttribution[],
	positionedInlineAttributions: readonly PreparedInlineAttribution[],
	observeSpan: (pair: readonly [number, number] | null) => void,
): {
	readonly links: readonly NormalizedLink[];
	readonly linkSpanPairs: ReadonlyArray<readonly [number, number] | null>;
	readonly embeds: readonly NormalizedLink[];
	readonly embedSpanPairs: ReadonlyArray<readonly [number, number] | null>;
} {
	const linksBuf: NormalizedLink[] = [];
	const rawLinkStrings: string[] = [];
	const linkSpanPairs: Array<readonly [number, number] | null> = [];

	for (const l of cache?.frontmatterLinks ?? []) {
		const prop = resolveFrontmatterLinkProperty(l.key, cache?.frontmatter, propertyTypes);
		linksBuf.push(
			normalizeLinkItem(
				l,
				'frontmatter',
				sourcePath,
				originResolver.noteOrigin,
				resolveLinkPath,
				prop,
			),
		);
		rawLinkStrings.push(l.link);
		linkSpanPairs.push(null);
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
				sourcePath,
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
						sourcePath,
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
		if (extracted.length === 0) continue;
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
					sourcePath,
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
				sourcePath,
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

	const links: readonly NormalizedLink[] = linksBuf.length === 0 ? EMPTY_FROZEN_ARRAY : linksBuf;
	const embeds: readonly NormalizedLink[] =
		embedsBuf.length === 0 ? EMPTY_FROZEN_ARRAY : embedsBuf;
	if (links.length > 0) setRawLinkInputs(links, rawLinkStrings);
	if (embeds.length > 0) setRawLinkInputs(embeds, rawEmbedStrings);

	return { links, linkSpanPairs, embeds, embedSpanPairs };
}
