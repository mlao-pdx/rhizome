import type { Digest64 } from '../hash/xxhash64';
import type { UncertainSpec } from '../uncertain/uncertain-spec';
import type { DurationSpanValue } from './duration-algebra';
import type {
	ObsidianPropertyType,
	PropertySource,
	SanitizedScalar,
	TagSource,
	TypedPropertyValue,
} from './types';

export interface ObsidianPosInput {
	readonly start: { readonly line: number; readonly col: number; readonly offset: number };
	readonly end: { readonly line: number; readonly col: number; readonly offset: number };
}

export interface PropertyOccurrence {
	key: string; // Normalized: rawKey.trim().toLowerCase()
	rawKey: string; // Key casing as provided in cache/inline
	contexts: readonly string[]; // Classifier contexts (EMPTY_FROZEN_ARRAY when none)
	tags: readonly string[]; // Attributed '#'-stripped tags (EMPTY_FROZEN_ARRAY when none)
	source: PropertySource;
	origin: string; // Canonical target: "Folder/Note.md" | "Folder/Note.md#Heading" | "Folder/Note.md#^blockId"
	line: number | null; // Positive safe integer (1-based) when available; null otherwise
	propertyType: ObsidianPropertyType;
	rawValue: SanitizedScalar | SanitizedScalar[];
	typedValues: TypedPropertyValue[];
}

export type DocumentDiagnosticCode =
	'DOC_REVERSED_DATE_RANGE' | 'DOC_SKIPPED_DATE' | 'DOC_INVALID_PROPERTY_VALUE';

export interface DocumentDiagnostic {
	code: DocumentDiagnosticCode;
	filePath: string;
	fileBasename: string;
	propertyKey: string;
	rawKey: string;
	rawValue: string;
	expectedType: ObsidianPropertyType;
	source: PropertySource;
	line: number | null;
	occurrenceIndex: number;
	valueIndex: number;
	issue: string;
	hint: string | null;
}

export interface NormalizedFileInfo {
	path: string;
	parent: string;
	name: string;
	basename: string;
	extension: string;
	created: string;
	modified: string;
	size: number;
}

export interface NormalizedHeading {
	text: string;
	level: 1 | 2 | 3 | 4 | 5 | 6;
	origin: string;
}

export interface NormalizedBlock {
	id: string;
	origin: string;
}

export interface NormalizedLink {
	target: string;
	path: string | null;
	subpath: string;
	label: string | null;
	source: 'frontmatter' | 'inline' | 'embed';
	readonly property: string | null;
	origin: string;
}

export interface NormalizedTagLocation {
	readonly tag: string;
	readonly source: TagSource;
	readonly origin: string;
}

export interface NormalizedAliasLocation {
	readonly alias: string;
	readonly source: PropertySource;
	readonly origin: string;
}

export interface NormalizedPropertyLocation {
	readonly property: string;
	readonly contexts: readonly string[];
	readonly tags: readonly string[];
	readonly value: SanitizedScalar | SanitizedScalar[];
	readonly source: PropertySource;
	readonly origin: string;
}

export interface NormalizedLocations {
	readonly aliases: readonly NormalizedAliasLocation[];
	readonly tags: readonly NormalizedTagLocation[];
	readonly properties: readonly NormalizedPropertyLocation[];
}

export type TaskStatus = 'todo' | 'in_progress' | 'done' | 'cancelled' | 'non_task';

export type TaskPriority = 'highest' | 'high' | 'medium' | 'normal' | 'low' | 'lowest';

export const TASK_PRIORITY_RANK: Readonly<Record<TaskPriority, number>> = Object.freeze({
	lowest: 0,
	low: 1,
	normal: 2,
	medium: 3,
	high: 4,
	highest: 5,
});

export function isTaskPriority(val: unknown): val is TaskPriority {
	return typeof val === 'string' && Object.prototype.hasOwnProperty.call(TASK_PRIORITY_RANK, val);
}

export interface NormalizedTask {
	readonly text: string;
	readonly status: TaskStatus;
	readonly symbol: string;
	readonly done: boolean;
	readonly cancelled: boolean;
	readonly priority: TaskPriority;
	readonly planned: string | null;
	readonly started: string | null;
	readonly due: string | null;
	readonly ended: string | null;
	readonly duration: number | null;
	readonly effort: number | DurationSpanValue | UncertainSpec | null;
	readonly recurrence: string | null;
	readonly created: string | null;
	readonly modified: string | null;
	readonly id: string | null;
	readonly dependsOn: readonly string[];
	readonly blocked: boolean;
	readonly tags: readonly string[];
	readonly origin: string;
}

export interface BacklinkRef {
	readonly path: string;
	readonly count: number;
	readonly origin: string;
}

export interface MentionRef {
	/** Vault-relative path of a QueryEligibleNote that mentions this note without linking to it. */
	readonly path: string;
}

export interface NormalizedDocument {
	normalizationFingerprint: string;
	file: NormalizedFileInfo;
	aliases: readonly string[];
	tags: readonly string[];
	cssclasses: readonly string[];
	headings: readonly NormalizedHeading[];
	links: readonly NormalizedLink[];
	embeds: readonly NormalizedLink[];
	blocks: readonly NormalizedBlock[];
	tasks: readonly NormalizedTask[];
	propertyOccurrences: readonly PropertyOccurrence[];
	aliasLocationTuples: readonly string[];
	tagLocationTuples: readonly string[];
	coreDigest: Digest64;
	locationsDigest: Digest64;
	topologyDigest: Digest64;
	diagnostics: readonly DocumentDiagnostic[];
	backlinks?: readonly BacklinkRef[];
	mentions?: readonly MentionRef[];
}
