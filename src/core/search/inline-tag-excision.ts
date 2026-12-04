import { normalizeParserValue } from '../scanner/unified-scanner-prefixes';
import { isValidNonNegativeOffset } from './origin-resolver';
import { stripTagHash } from './scopes';
import { EMPTY_FROZEN_ARRAY, type ObsidianPosInput } from './types';

/** Pre-validated `CachedMetadata.tags` entry with `'#'`-stripped tag name and UTF-16 span. */
export interface PositionedCacheTag {
	readonly strippedTag: string;
	readonly startOffset: number;
	readonly endOffset: number;
}

/** Output of §8 tag containment attribution, excision, `\#` unescaping, and null normalization. */
export interface DerivedInlinePropertyContent {
	readonly value: string | null;
	readonly tags: readonly string[];
}

/**
 * Pre-filters `CachedMetadata.tags` to entries with valid half-open UTF-16 spans
 * (`0 <= start < end`), sorted in ascending `startOffset` order.
 */
export function preparePositionedCacheTags(
	rawTags:
		| ReadonlyArray<{
				readonly tag: string;
				readonly position?: ObsidianPosInput | undefined;
		  }>
		| undefined,
): readonly PositionedCacheTag[] {
	if (!rawTags || rawTags.length === 0) {
		return EMPTY_FROZEN_ARRAY;
	}

	const positioned: PositionedCacheTag[] = [];
	let needsSort = false;

	for (let i = 0; i < rawTags.length; i++) {
		const item = rawTags[i]!;
		const start = item.position?.start?.offset;
		const end = item.position?.end?.offset;
		if (!isValidNonNegativeOffset(start) || !isValidNonNegativeOffset(end) || start >= end) {
			continue;
		}
		const stripped = stripTagHash(item.tag);
		if (stripped.length === 0) {
			continue;
		}
		if (positioned.length > 0 && positioned[positioned.length - 1]!.startOffset > start) {
			needsSort = true;
		}
		positioned.push({
			strippedTag: stripped,
			startOffset: start,
			endOffset: end,
		});
	}

	if (positioned.length === 0) {
		return EMPTY_FROZEN_ARRAY;
	}
	if (needsSort) {
		positioned.sort((a, b) => a.startOffset - b.startOffset || a.endOffset - b.endOffset);
	}
	return positioned;
}

/**
 * Unescapes odd-length contiguous backslash runs immediately preceding `#` (§8.2.4):
 * `2k + 1` backslashes before `#` become `k` backslashes followed by `#`
 * (e.g. `\#` becomes `#`, `\\\#` becomes `\#`), leaving even runs and non-`#` backslashes untouched.
 */
export function unescapeOddBackslashHashes(input: string): string {
	if (!input.includes('\\#')) {
		return input;
	}

	const len = input.length;
	let out = '';
	let lastCopy = 0;

	for (let i = 0; i < len; i++) {
		if (input.charCodeAt(i) !== 0x5c /* \\ */) {
			continue;
		}
		let runEnd = i + 1;
		while (runEnd < len && input.charCodeAt(runEnd) === 0x5c /* \\ */) {
			runEnd++;
		}
		const runLen = runEnd - i;
		if (runEnd < len && input.charCodeAt(runEnd) === 0x23 /* # */ && (runLen & 1) === 1) {
			const keepCount = runLen >> 1;
			out += input.slice(lastCopy, i + keepCount);
			lastCopy = runEnd;
			i = runEnd;
		} else {
			i = runEnd - 1;
		}
	}

	if (lastCopy === 0) {
		return input;
	}
	return out + input.slice(lastCopy);
}

/**
 * Computes the §8 attributed tags and derived index value for an inline property's
 * `rawContent` and UTF-16 `contentRange` against pre-filtered `CachedMetadata.tags`.
 */
export function deriveIndexedInlinePropertyValue(
	rawContent: string,
	contentRange: { readonly from: number; readonly to: number } | null | undefined,
	positionedTags: readonly PositionedCacheTag[],
): DerivedInlinePropertyContent {
	let excised = rawContent;
	let tags: readonly string[] = EMPTY_FROZEN_ARRAY;

	if (
		positionedTags.length > 0 &&
		contentRange !== null &&
		contentRange !== undefined &&
		isValidNonNegativeOffset(contentRange.from) &&
		isValidNonNegativeOffset(contentRange.to) &&
		contentRange.from < contentRange.to
	) {
		const rangeFrom = contentRange.from;
		const rangeTo = contentRange.to;
		const rawLen = rawContent.length;
		const uniqueTags: string[] = [];
		let seenSet: Set<string> | null = null;
		const intervals: Array<readonly [number, number]> = [];

		let lo = 0;
		let hi = positionedTags.length;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			if (positionedTags[mid]!.startOffset < rangeFrom) {
				lo = mid + 1;
			} else {
				hi = mid;
			}
		}

		for (let i = lo; i < positionedTags.length; i++) {
			const tag = positionedTags[i]!;
			if (tag.startOffset >= rangeTo) {
				break;
			}
			if (tag.startOffset < rangeFrom || tag.endOffset > rangeTo) {
				continue;
			}
			const relStart = tag.startOffset - rangeFrom;
			const relEnd = tag.endOffset - rangeFrom;
			if (relStart < 0 || relEnd > rawLen || relStart >= relEnd) {
				continue;
			}

			if (uniqueTags.length === 0) {
				uniqueTags.push(tag.strippedTag);
			} else if (seenSet !== null) {
				if (!seenSet.has(tag.strippedTag)) {
					seenSet.add(tag.strippedTag);
					uniqueTags.push(tag.strippedTag);
				}
			} else if (uniqueTags[0] !== tag.strippedTag) {
				seenSet = new Set(uniqueTags);
				seenSet.add(tag.strippedTag);
				uniqueTags.push(tag.strippedTag);
			}

			let exStart = relStart;
			while (exStart > 0) {
				const code = rawContent.charCodeAt(exStart - 1);
				if (code !== 0x20 /* ' ' */ && code !== 0x09 /* '\t' */) {
					break;
				}
				exStart--;
			}

			let mergedStart = exStart;
			let mergedEnd = relEnd;
			while (intervals.length > 0 && intervals[intervals.length - 1]![1] >= mergedStart) {
				const prev = intervals.pop()!;
				if (prev[0] < mergedStart) {
					mergedStart = prev[0];
				}
				if (prev[1] > mergedEnd) {
					mergedEnd = prev[1];
				}
			}
			intervals.push([mergedStart, mergedEnd]);
		}

		if (uniqueTags.length > 0) {
			tags = Object.freeze(uniqueTags);
			let built = '';
			let cursor = 0;
			for (let i = 0; i < intervals.length; i++) {
				const [from, to] = intervals[i]!;
				if (cursor < from) {
					built += rawContent.slice(cursor, from);
				}
				cursor = to;
			}
			if (cursor < rawLen) {
				built += rawContent.slice(cursor);
			}
			excised = built;
		}
	}

	const unescaped = unescapeOddBackslashHashes(excised);
	return {
		value: normalizeParserValue(unescaped),
		tags,
	};
}
