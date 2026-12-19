import { parseFlatInlineArrayLiteral } from './inline-array-assessment';
import {
	type DerivedInlinePropertyContent,
	deriveIndexedInlinePropertyValue,
	preparePositionedCacheTags,
} from './inline-tag-excision';
import type { InlinePropertyInput, ObsidianMetadataCacheInput } from './metadata-normalizer-file';
import {
	type PreparedInlineAttribution,
	sanitizeLinkPropertyKey,
} from './metadata-normalizer-links';
import { isValidNonNegativeOffset } from './origin-resolver';
import { EMPTY_FROZEN_ARRAY, type ObsidianPosInput, type PropertySource } from './types';

export type AddOccurrenceFn = (
	rawKey: string,
	val: unknown,
	source: PropertySource,
	rawLine?: number | null,
	rawPosition?: ObsidianPosInput | null,
	rawContexts?: readonly string[],
	rawTags?: readonly string[],
) => void;

export function processInlinePropertiesAndAttributions(
	inlineProperties: readonly InlinePropertyInput[],
	cacheTags: ObsidianMetadataCacheInput['tags'],
	timeZone: string,
	addOccurrence: AddOccurrenceFn,
): {
	readonly inlineAttributions: readonly PreparedInlineAttribution[];
	readonly positionedInlineAttributions: readonly PreparedInlineAttribution[];
} {
	const inlineAttributions: PreparedInlineAttribution[] = [];
	const positionedInlineAttributions: PreparedInlineAttribution[] = [];
	let seenPositionedAttributionKeys: Set<string> | null = null;

	const positionedCacheTags =
		inlineProperties.length > 0 ? preparePositionedCacheTags(cacheTags) : EMPTY_FROZEN_ARRAY;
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
		if (inlineSource === 'rhizome' && typeof effectiveValue === 'string') {
			const parsedArr = parseFlatInlineArrayLiteral(
				effectiveValue.trim(),
				inline.hasInlineCode === true,
				timeZone,
			);
			if (parsedArr !== null) effectiveValue = parsedArr;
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
		if (prop === null) continue;
		const pStart = inline.position?.start?.offset;
		const pEnd = inline.position?.end?.offset;
		const hasValidSpan =
			isValidNonNegativeOffset(pStart) && isValidNonNegativeOffset(pEnd) && pStart <= pEnd;
		if (hasValidSpan) {
			const spanKey = `${pStart}:${pEnd}:${prop}`;
			seenPositionedAttributionKeys ??= new Set<string>();
			if (seenPositionedAttributionKeys.has(spanKey)) continue;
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
		if (hasValidSpan) positionedInlineAttributions.push(entry);
	}
	if (positionedInlineAttributions.length > 1) {
		positionedInlineAttributions.sort(
			(a, b) =>
				a.span - b.span || b.startOffset! - a.startOffset! || a.orderIndex - b.orderIndex,
		);
	}
	return { inlineAttributions, positionedInlineAttributions };
}
