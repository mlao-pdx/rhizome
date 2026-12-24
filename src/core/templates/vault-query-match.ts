import { EMPTY_PROSE_HIERARCHY_STATS, type ProseHierarchyStats } from '@core/scanner';
import {
	EMPTY_FROZEN_ARRAY,
	EMPTY_FROZEN_LOCATIONS,
	getMatchDocument,
	getOrBuildFrozenLocations,
	getOrBuildFrozenProperties,
	registerMatchDocument,
	type BacklinkRef,
	type MentionRef,
	type NormalizedBlock,
	type NormalizedDocument,
	type NormalizedFileInfo,
	type NormalizedHeading,
	type NormalizedLink,
	type NormalizedLocations,
	type NormalizedTask,
} from '@core/search';

/** Projected 9-field `file` metadata on `VaultQueryMatch` (leaving `NormalizedFileInfo` 8-field). */
export interface ProjectedFileInfo extends NormalizedFileInfo {
	readonly nnOrder: number | null;
}

/** Non-enumerable symbol branding `GroupByBucket` records created by `| group`. */
export const GROUP_BY_BUCKET_SYMBOL = Symbol.for('rhizome.groupByBucket');

/** Shared frozen null-prototype base for `VaultQueryMatch` and `TemplateMetadataObject`. */
export const NULL_MATCH_PROTO: object = Object.freeze(
	Object.defineProperty(Object.create(null) as object, 'locations', {
		enumerable: false,
		configurable: false,
		get(this: unknown): NormalizedLocations {
			if (typeof this !== 'object' || this === null) return EMPTY_FROZEN_LOCATIONS;
			const doc = getMatchDocument(this);
			return doc !== undefined ? getOrBuildFrozenLocations(doc) : EMPTY_FROZEN_LOCATIONS;
		},
	}),
);

/** Stage-1 matched note metadata exposed in `VaultQueryResult`, `query.<name>`, and `this`. */
export interface VaultQueryMatch {
	readonly file: ProjectedFileInfo;
	readonly aliases: readonly string[];
	readonly tags: readonly string[];
	readonly cssclasses: readonly string[];
	readonly headings: readonly NormalizedHeading[];
	readonly links: readonly NormalizedLink[];
	readonly embeds: readonly NormalizedLink[];
	readonly blocks: readonly NormalizedBlock[];
	readonly tasks: readonly NormalizedTask[];
	readonly properties: Readonly<Record<string, unknown>>;
	readonly backlinks: readonly BacklinkRef[];
	readonly prose: ProseHierarchyStats;
	readonly mentions: readonly MentionRef[];
	readonly locations: NormalizedLocations;
}

/**
 * Projects a Stage-0 `NormalizedDocument` and resolved `backlinks` into a deeply frozen
 * Stage-1 `VaultQueryMatch`, registering `(match -> doc)` and Stage-1 spatial spans.
 */
export function projectVaultQueryMatch(
	doc: NormalizedDocument,
	backlinks: readonly BacklinkRef[] = EMPTY_FROZEN_ARRAY,
	nnOrder: number | null = null,
	prose: ProseHierarchyStats = EMPTY_PROSE_HIERARCHY_STATS,
	mentions: readonly MentionRef[] = doc.mentions ?? EMPTY_FROZEN_ARRAY,
): VaultQueryMatch {
	const projectedFile: ProjectedFileInfo = Object.freeze({
		...doc.file,
		nnOrder,
	});
	const match = Object.assign(Object.create(NULL_MATCH_PROTO) as Record<string, unknown>, {
		file: projectedFile,
		aliases: doc.aliases,
		tags: doc.tags,
		cssclasses: doc.cssclasses,
		headings: doc.headings,
		links: doc.links,
		embeds: doc.embeds,
		blocks: doc.blocks,
		tasks: doc.tasks,
		properties: getOrBuildFrozenProperties(doc),
		backlinks,
		prose,
		mentions,
	}) as unknown as VaultQueryMatch;
	registerMatchDocument(match, doc);
	return Object.freeze(match);
}

/**
 * Detects whether `val` is an unprojected Stage-0 `NormalizedDocument` passed directly
 * by pure `@core` callers/tests rather than a Stage-1 `VaultQueryMatch`.
 */
export function isRawNormalizedDocument(val: unknown): val is NormalizedDocument {
	return (
		typeof val === 'object' &&
		val !== null &&
		Object.getPrototypeOf(val) !== NULL_MATCH_PROTO &&
		Object.prototype.hasOwnProperty.call(val, 'normalizationFingerprint') &&
		Object.prototype.hasOwnProperty.call(val, 'propertyOccurrences') &&
		!Object.prototype.hasOwnProperty.call(val, 'properties')
	);
}
