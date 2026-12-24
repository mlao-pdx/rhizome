import { type Digest64, XxHash64Accumulator } from '@core/hash/xxhash64';
import {
	computeCoreDigestFromResolvedProperties,
	getMatchDocument,
	type NormalizedDocument,
	type PropertyTypeRegistry,
	rawQueryPlane2Usage,
	rawQueryUsesTreeOrder,
} from '@core/search';
import { HOST_QUERY_KEY } from '@core/templates';
import {
	resolveDefaultTimeZone,
	type VaultQueryCallback,
	type VaultQueryMatch,
	type VaultQueryResult,
} from './vault-query-runner';

function computeMatchDigestFromCore(
	coreDigest: Digest64,
	match: VaultQueryMatch,
	includeLocations: boolean,
	includeTopology: boolean,
	includeTreeOrder: boolean,
	includeProse: boolean,
	includeMentions: boolean,
	doc: NormalizedDocument | undefined,
): Digest64 {
	const acc = new XxHash64Accumulator();
	acc.updateTag(
		0x30,
		(includeLocations ? 1 : 0) |
			(includeTopology ? 2 : 0) |
			(includeTreeOrder ? 4 : 0) |
			(includeProse ? 8 : 0) |
			(includeMentions ? 16 : 0),
	);
	acc.updateU32(coreDigest.hi);
	acc.updateU32(coreDigest.lo);

	const backlinks = match.backlinks;
	acc.updateTag(0x29, backlinks.length);
	for (let i = 0; i < backlinks.length; i++) {
		const backlink = backlinks[i]!;
		acc.updateString(backlink.path);
		acc.updateNumber(backlink.count);
	}

	if (includeLocations) {
		if (doc !== undefined) {
			acc.updateU32(doc.locationsDigest.hi);
			acc.updateU32(doc.locationsDigest.lo);
		} else {
			acc.updateValue(match.locations);
		}
	}
	if (includeTopology && doc !== undefined) {
		acc.updateU32(doc.topologyDigest.hi);
		acc.updateU32(doc.topologyDigest.lo);
	}
	if (includeTreeOrder) {
		acc.updateValue(match.file.nnOrder);
	}
	if (includeProse && match.prose) {
		acc.updateNumber(match.prose.words);
		acc.updateNumber(match.prose.sentences);
		acc.updateNumber(match.prose.paragraphs);
		if (match.prose.sentences > 0) {
			const sw = match.prose.sentenceWords;
			acc.updateTag(0x55, sw.length);
			for (let i = 0; i < sw.length; i++) acc.updateU32(sw[i]!);
			const ps = match.prose.paragraphSentences;
			acc.updateTag(0x56, ps.length);
			for (let i = 0; i < ps.length; i++) acc.updateU32(ps[i]!.sentences);
		}
	}
	if (includeMentions) {
		const mRefs = match.mentions;
		acc.updateTag(0x57, mRefs.length);
		for (let i = 0; i < mRefs.length; i++) {
			acc.updateString(mRefs[i]!.path);
		}
	}
	return acc.digest();
}

type MatchDigestSlotArray = (Digest64 | undefined)[];

const matchDigestCache = new WeakMap<VaultQueryMatch, MatchDigestSlotArray>();

export function getMatchDigest(
	match: VaultQueryMatch,
	includeLocations: boolean = false,
	includeTopology: boolean = false,
	includeTreeOrder: boolean = false,
	includeProse: boolean = false,
	includeMentions: boolean = false,
): Digest64 {
	const slotIdx =
		(includeLocations ? 1 : 0) |
		(includeTopology ? 2 : 0) |
		(includeTreeOrder ? 4 : 0) |
		(includeProse ? 8 : 0) |
		(includeMentions ? 16 : 0);
	let slots = matchDigestCache.get(match);
	if (slots !== undefined) {
		const hit = slots[slotIdx];
		if (hit !== undefined) return hit;
	} else {
		slots = new Array<Digest64 | undefined>(32);
		matchDigestCache.set(match, slots);
	}

	const doc = getMatchDocument(match);
	const coreDigest =
		doc !== undefined
			? doc.coreDigest
			: computeCoreDigestFromResolvedProperties({
					file: match.file,
					aliases: match.aliases,
					tags: match.tags,
					cssclasses: match.cssclasses,
					headings: match.headings,
					links: match.links,
					embeds: match.embeds,
					blocks: match.blocks,
					tasks: match.tasks,
					properties: match.properties,
				});
	const digest = computeMatchDigestFromCore(
		coreDigest,
		match,
		includeLocations,
		includeTopology,
		includeTreeOrder,
		includeProse,
		includeMentions,
		doc,
	);
	slots[slotIdx] = digest;
	return digest;
}

export interface HashVaultQueryMatchOptions {
	readonly includeLocations?: boolean | undefined;
	readonly includeTopology?: boolean | undefined;
	readonly includeTreeOrder?: boolean | undefined;
	readonly includeProse?: boolean | undefined;
	readonly includeMentions?: boolean | undefined;
}

/**
 * Computes a deterministic 64-bit xxHash hex digest for a single `VaultQueryMatch`.
 */
export function hashVaultQueryMatch(
	match: VaultQueryMatch,
	options?: HashVaultQueryMatchOptions,
): string {
	return getMatchDigest(
		match,
		options?.includeLocations === true,
		options?.includeTopology === true,
		options?.includeTreeOrder === true,
		options?.includeProse === true,
		options?.includeMentions === true,
	).hex;
}

/** Options for `hashVaultQueryResult`. */
export interface HashVaultQueryResultOptions {
	readonly includeHost?: boolean | undefined;
	readonly includeLocations?: boolean | undefined;
	readonly includeTopology?: boolean | undefined;
	readonly includeTreeOrder?: boolean | undefined;
	readonly includeProse?: boolean | undefined;
	readonly includeMentions?: boolean | undefined;
	readonly headingLevel?: number | undefined;
}

/**
 * Computes a deterministic 64-bit xxHash hex digest for a `VaultQueryResult` payload.
 */
export function hashVaultQueryResult(
	result: VaultQueryResult,
	options?: HashVaultQueryResultOptions,
): string {
	const includeHost = options?.includeHost ?? true;
	const includeLocations = options?.includeLocations === true;
	const includeTopology = options?.includeTopology === true;
	const includeTreeOrder = options?.includeTreeOrder === true;
	const includeProse = options?.includeProse === true;
	const includeMentions = options?.includeMentions === true;
	const acc = new XxHash64Accumulator();
	const keys = Object.keys(result)
		.filter((k) => includeHost || k !== HOST_QUERY_KEY)
		.sort();
	acc.updateTag(0x40, keys.length);
	for (let i = 0; i < keys.length; i++) {
		const key = keys[i]!;
		acc.updateString(key);
		const matches = result[key];
		if (!Array.isArray(matches)) {
			acc.updateU32(0x41000000);
			continue;
		}
		acc.updateTag(0x42, matches.length);
		for (let j = 0; j < matches.length; j++) {
			const d = getMatchDigest(
				matches[j]!,
				includeLocations,
				includeTopology,
				includeTreeOrder,
				includeProse,
				includeMentions,
			);
			acc.updateU32(d.hi);
			acc.updateU32(d.lo);
		}
	}
	if (typeof options?.headingLevel === 'number' && Number.isFinite(options.headingLevel)) {
		acc.updateTag(0x43, Math.max(0, Math.trunc(options.headingLevel)));
	}
	return acc.digest().hex;
}

export function resolveHeadingLevelOption(
	headingLevel: number | (() => number) | undefined,
): number | undefined {
	if (typeof headingLevel === 'function') {
		try {
			const val = headingLevel();
			return typeof val === 'number' && Number.isFinite(val) ? val : 0;
		} catch {
			return 0;
		}
	}
	return typeof headingLevel === 'number' && Number.isFinite(headingLevel)
		? headingLevel
		: undefined;
}

export function resolveExtraHashOption(
	extraHash: string | (() => string | undefined) | undefined,
): string | undefined {
	if (typeof extraHash === 'function') {
		try {
			const val = extraHash();
			return typeof val === 'string' && val.length > 0 ? val : undefined;
		} catch {
			return undefined;
		}
	}
	return typeof extraHash === 'string' && extraHash.length > 0 ? extraHash : undefined;
}

export interface ActiveSubscription {
	readonly id: number;
	readonly groupKey: string;
	readonly usesProseSearch: boolean;
	readonly usesTreeOrder: boolean;
	readonly usesProse: boolean;
	readonly usesMentions: boolean;
	readonly entries: ReadonlyArray<readonly [string, string]>;
	readonly timeZone: string | undefined;
	readonly propertyTypes: PropertyTypeRegistry | undefined;
	readonly signal: AbortSignal | undefined;
	readonly onAbort: () => void;
	readonly onUpdate: VaultQueryCallback | undefined;
	readonly onReset: (() => void) | undefined;
	readonly onSourcePathRename: ((newPath: string) => void) | undefined;
	readonly onUnchangedPayload: ((stateRevision: number, payloadHash: string) => void) | undefined;
	readonly includeHostInHash: boolean;
	readonly includeLocationsInHash: boolean;
	readonly includeTopologyInHash: boolean;
	readonly headingLevel: number | (() => number) | undefined;
	lastHeadingLevel: number | undefined;
	readonly extraHash: string | (() => string | undefined) | undefined;
	readonly watchesExcludedFiles: boolean;
	lastExtraHash: string | undefined;
	sourcePath: string | undefined;
	mountSourcePath: string | undefined;
	readonly pinnedFromPath: string | null;
	lastPayloadHash: string | null;
}

export interface GroupObservedRevisions {
	readonly docMutationRev: number;
	readonly backlinkProjectionRev: number;
	readonly renameRevision: number;
	readonly proseBodyRev: number;
	readonly taskBlockDigest: string;
	readonly treeOrderDigest: string;
}

const PROSE_SEARCH_MENTION_RE = /\bsearch\s*\(/;

export function entriesReferenceProseSearch(
	entries: ReadonlyArray<readonly [string, string]>,
): boolean {
	for (let i = 0; i < entries.length; i++) {
		const q = entries[i]![1];
		if (PROSE_SEARCH_MENTION_RE.test(q)) return true;
		const p2 = rawQueryPlane2Usage(q);
		if (p2.usesProse || p2.usesMentions) return true;
	}
	return false;
}

export function entriesReferenceProseHierarchy(
	entries: ReadonlyArray<readonly [string, string]>,
): boolean {
	for (let i = 0; i < entries.length; i++) {
		if (rawQueryPlane2Usage(entries[i]![1]).usesProse) return true;
	}
	return false;
}

export function entriesReferenceMentions(
	entries: ReadonlyArray<readonly [string, string]>,
): boolean {
	for (let i = 0; i < entries.length; i++) {
		if (rawQueryPlane2Usage(entries[i]![1]).usesMentions) return true;
	}
	return false;
}

export function entriesReferenceTreeOrder(
	entries: ReadonlyArray<readonly [string, string]>,
): boolean {
	for (let i = 0; i < entries.length; i++) {
		if (rawQueryUsesTreeOrder(entries[i]![1])) {
			return true;
		}
	}
	return false;
}

export function buildConfigGroupKey(
	timeZone: string | undefined,
	propertyTypes: PropertyTypeRegistry | undefined,
	usesProseSearch: boolean,
	usesTreeOrder: boolean = false,
	usesMentions: boolean = false,
): string {
	const resolvedTz = timeZone !== undefined ? timeZone : resolveDefaultTimeZone();
	const acc = new XxHash64Accumulator();
	acc.updateString(resolvedTz);
	acc.updateValue(propertyTypes ?? null);
	acc.updateU32((usesProseSearch ? 1 : 0) | (usesTreeOrder ? 2 : 0) | (usesMentions ? 4 : 0));
	return acc.digest().hex;
}
