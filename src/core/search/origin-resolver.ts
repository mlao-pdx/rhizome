import type { NormalizedLink, ObsidianPosInput } from './types';

export interface OriginBlockInput {
	readonly id: string;
	readonly position?: ObsidianPosInput | undefined;
}

export interface OriginHeadingInput {
	readonly heading: string;
	readonly level: number;
	readonly position?: ObsidianPosInput | undefined;
}

const TARGET_SUBPATH_UNSAFE_RE = /[[\]#^|\r\n]/;

export function isValidNonNegativeOffset(val: unknown): val is number {
	return typeof val === 'number' && Number.isSafeInteger(val) && val >= 0;
}

interface PrecomputedBlockOrigin {
	readonly startOffset: number;
	readonly endOffset: number;
	readonly span: number;
	readonly orderIndex: number;
	readonly origin: string;
}

interface PrecomputedHeadingOrigin {
	readonly startOffset: number;
	readonly orderIndex: number;
	readonly origin: string;
}

export interface OriginTargetResolver {
	readonly noteOrigin: string;
	resolve(itemPos: ObsidianPosInput | null | undefined): string;
	forHeading(headingText: string): string;
	forBlock(cleanedBlockId: string): string;
}

/**
 * Precomputes a per-note lookup table of canonical `target` origin strings
 * (`"Folder/Note.md"`, `"Folder/Note.md#Heading"`, `"Folder/Note.md#^blockId"`)
 * so each unique origin string is allocated once per note.
 */
export function createOriginTargetResolver(
	filePath: string,
	blocks: Readonly<Record<string, OriginBlockInput>> | undefined,
	headings: readonly OriginHeadingInput[] | undefined,
): OriginTargetResolver {
	const noteOrigin = filePath;
	const blockEntries: PrecomputedBlockOrigin[] = [];
	const blockOriginCache = new Map<string, string>();
	const headingOriginCache = new Map<string, string>();

	const forBlock = (cleanedId: string): string => {
		if (cleanedId.trim().length === 0 || TARGET_SUBPATH_UNSAFE_RE.test(cleanedId)) {
			return noteOrigin;
		}
		let origin = blockOriginCache.get(cleanedId);
		if (origin === undefined) {
			origin = `${filePath}#^${cleanedId}`;
			blockOriginCache.set(cleanedId, origin);
		}
		return origin;
	};

	const forHeading = (headingText: string): string => {
		if (headingText.trim().length === 0 || TARGET_SUBPATH_UNSAFE_RE.test(headingText)) {
			return noteOrigin;
		}
		let origin = headingOriginCache.get(headingText);
		if (origin === undefined) {
			origin = `${filePath}#${headingText}`;
			headingOriginCache.set(headingText, origin);
		}
		return origin;
	};

	if (blocks) {
		let orderIndex = 0;
		for (const b of Object.values(blocks)) {
			const currentOrder = orderIndex++;
			const cleanedId = b.id.replace(/^\^+/, '');
			if (cleanedId.trim().length === 0 || TARGET_SUBPATH_UNSAFE_RE.test(cleanedId)) {
				continue;
			}
			const bStart = b.position?.start?.offset;
			const bEnd = b.position?.end?.offset;
			if (
				!isValidNonNegativeOffset(bStart) ||
				!isValidNonNegativeOffset(bEnd) ||
				bStart > bEnd
			) {
				continue;
			}
			const origin = forBlock(cleanedId);
			blockEntries.push({
				startOffset: bStart,
				endOffset: bEnd,
				span: bEnd - bStart,
				orderIndex: currentOrder,
				origin,
			});
		}
		blockEntries.sort(
			(a, b) =>
				a.span - b.span || b.startOffset - a.startOffset || a.orderIndex - b.orderIndex,
		);
	}

	const headingEntries: PrecomputedHeadingOrigin[] = [];
	if (headings) {
		for (let i = 0; i < headings.length; i++) {
			const h = headings[i]!;
			const hStart = h.position?.start?.offset;
			if (!isValidNonNegativeOffset(hStart)) {
				continue;
			}
			const origin = forHeading(h.heading);
			headingEntries.push({
				startOffset: hStart,
				orderIndex: i,
				origin,
			});
		}
		headingEntries.sort((a, b) => b.startOffset - a.startOffset || b.orderIndex - a.orderIndex);
	}

	return {
		noteOrigin,
		forHeading,
		forBlock,
		resolve(itemPos: ObsidianPosInput | null | undefined): string {
			const itemStartOffset = itemPos?.start?.offset;
			if (!isValidNonNegativeOffset(itemStartOffset)) {
				return noteOrigin;
			}

			for (let i = 0; i < blockEntries.length; i++) {
				const entry = blockEntries[i]!;
				if (entry.startOffset <= itemStartOffset && itemStartOffset <= entry.endOffset) {
					return entry.origin;
				}
			}

			for (let i = 0; i < headingEntries.length; i++) {
				const entry = headingEntries[i]!;
				if (entry.startOffset <= itemStartOffset) {
					return entry.origin;
				}
			}

			return noteOrigin;
		},
	};
}

/**
 * Resolves the narrowest canonical target string pointing to where an item starts
 * in the source note (block ID, active heading, or note-level path fallback).
 */
export function resolveOriginTarget(
	filePath: string,
	itemPos: ObsidianPosInput | null | undefined,
	blocks: Readonly<Record<string, OriginBlockInput>> | undefined,
	headings: readonly OriginHeadingInput[] | undefined,
): string {
	return createOriginTargetResolver(filePath, blocks, headings).resolve(itemPos);
}

/**
 * Rewrites a canonical `origin` target string when its source note moves from
 * `prevPath` to `nextPath`.
 */
export function rebindOriginTarget(origin: string, prevPath: string, nextPath: string): string {
	if (origin === prevPath) {
		return nextPath;
	}
	if (origin.startsWith(prevPath) && origin.charCodeAt(prevPath.length) === 35 /* '#' */) {
		return `${nextPath}${origin.slice(prevPath.length)}`;
	}
	return origin;
}

// ============================================================================
// PATH / TARGET DECOMPOSITION HELPERS
// ============================================================================

export function stripTargetSubpath(targetOrPath: string): string {
	const hashIdx = targetOrPath.indexOf('#');
	return hashIdx === -1 ? targetOrPath : targetOrPath.slice(0, hashIdx);
}

export function extractTargetSubpath(targetOrPath: string): string {
	const hashIdx = targetOrPath.indexOf('#');
	return hashIdx === -1 ? '' : targetOrPath.slice(hashIdx);
}

export function extractFileNameFromPath(pathOrTarget: string): string {
	const clean = stripTargetSubpath(pathOrTarget);
	const slashIdx = clean.lastIndexOf('/');
	return slashIdx === -1 ? clean : clean.slice(slashIdx + 1);
}

export function extractParentFromPath(pathOrTarget: string): string {
	const clean = stripTargetSubpath(pathOrTarget);
	const slashIdx = clean.lastIndexOf('/');
	return slashIdx <= 0 ? '' : clean.slice(0, slashIdx);
}

export function extractBasenameFromPath(pathOrTarget: string): string {
	const leaf = extractFileNameFromPath(pathOrTarget);
	const dotIdx = leaf.lastIndexOf('.');
	return dotIdx > 0 && dotIdx < leaf.length - 1 ? leaf.slice(0, dotIdx) : leaf;
}

export function extractExtensionFromPath(pathOrTarget: string): string {
	const leaf = extractFileNameFromPath(pathOrTarget);
	const dotIdx = leaf.lastIndexOf('.');
	return dotIdx > 0 && dotIdx < leaf.length - 1 ? leaf.slice(dotIdx + 1) : '';
}

// ============================================================================
// PARALLEL RAW LINK INPUT SIDE-TABLE (FOR INCREMENTAL LINK REBINDING)
// ============================================================================

const rawLinkInputsMap = new WeakMap<readonly NormalizedLink[], readonly string[]>();

export function setRawLinkInputs(
	links: readonly NormalizedLink[],
	rawLinks: readonly string[],
): void {
	if (links.length > 0 && rawLinks.length === links.length) {
		rawLinkInputsMap.set(links, rawLinks);
	}
}

export function getRawLinkInputs(links: readonly NormalizedLink[]): readonly string[] | undefined {
	return rawLinkInputsMap.get(links);
}

export function forwardRawLinkInputs(
	prevLinks: readonly NormalizedLink[],
	nextLinks: readonly NormalizedLink[],
): void {
	const raw = rawLinkInputsMap.get(prevLinks);
	if (raw !== undefined && nextLinks.length === raw.length) {
		rawLinkInputsMap.set(nextLinks, raw);
	}
}
