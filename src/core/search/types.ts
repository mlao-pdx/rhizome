import type { TaskBlockIndexPort } from '@ports/task-block-index-port';
import {
	type BacklinkRef,
	type DocumentDiagnostic,
	type DocumentDiagnosticCode,
	isTaskPriority,
	type MentionRef,
	type NormalizedAliasLocation,
	type NormalizedBlock,
	type NormalizedDocument,
	type NormalizedFileInfo,
	type NormalizedHeading,
	type NormalizedLink,
	type NormalizedLocations,
	type NormalizedPropertyLocation,
	type NormalizedTagLocation,
	type NormalizedTask,
	type ObsidianPosInput,
	type PropertyOccurrence,
	TASK_PRIORITY_RANK,
	type TaskPriority,
	type TaskStatus,
} from './normalized-document-types';
import type { ProseHierarchyStats } from '../scanner/prose-hierarchy';
import type { ProseIndex } from './prose-index';
import type { UncertainSpec } from '../uncertain/uncertain-spec';
import type { SearchAST, SourceSpan } from './ast-types';

export * from './ast-types';
export type { ProseHierarchyStats, UncertainSpec };
export {
	isTaskPriority,
	TASK_PRIORITY_RANK,
	type BacklinkRef,
	type DocumentDiagnostic,
	type DocumentDiagnosticCode,
	type MentionRef,
	type NormalizedAliasLocation,
	type NormalizedBlock,
	type NormalizedDocument,
	type NormalizedFileInfo,
	type NormalizedHeading,
	type NormalizedLink,
	type NormalizedLocations,
	type NormalizedPropertyLocation,
	type NormalizedTagLocation,
	type NormalizedTask,
	type ObsidianPosInput,
	type PropertyOccurrence,
	type TaskPriority,
	type TaskStatus,
};

/** Shared zero-allocation frozen empty array singleton across all `@core` and `@adapters` collections. */
export const EMPTY_FROZEN_ARRAY: readonly never[] = Object.freeze([]);

/** Shared zero-allocation frozen null-prototype empty record singleton. */
export const EMPTY_FROZEN_RECORD: Readonly<Record<string, never>> = Object.freeze(
	Object.create(null) as Record<string, never>,
);

export type ObsidianPropertyType =
	'text' | 'multitext' | 'number' | 'checkbox' | 'date' | 'datetime';

export const VALID_PROPERTY_TYPES_LIST: readonly ObsidianPropertyType[] = Object.freeze([
	'text',
	'multitext',
	'number',
	'checkbox',
	'date',
	'datetime',
]);

const PRIVATE_VALID_PROPERTY_TYPES: ReadonlySet<string> = new Set<string>(
	VALID_PROPERTY_TYPES_LIST,
);

export function isValidPropertyType(val: unknown): val is ObsidianPropertyType {
	return typeof val === 'string' && PRIVATE_VALID_PROPERTY_TYPES.has(val);
}

const SYSTEM_SCOPE_PROPERTY_KEYS: ReadonlyMap<string, 'tag' | 'aliases' | 'cssclasses'> = new Map([
	['tag', 'tag'],
	['tags', 'tag'],
	['alias', 'aliases'],
	['aliases', 'aliases'],
	['cssclass', 'cssclasses'],
	['cssclasses', 'cssclasses'],
]);

export function getSystemScopeForPropertyKey(
	lowerKey: string,
): 'tag' | 'aliases' | 'cssclasses' | undefined {
	return SYSTEM_SCOPE_PROPERTY_KEYS.get(lowerKey.trim().toLowerCase());
}

export const VIRTUAL_FILE_KEYS_LIST: readonly string[] = Object.freeze([
	'file.modified',
	'file.created',
	'file.size',
	'file.extension',
	'file.name',
	'file.basename',
	'file.path',
	'file.parent',
	'file.nnOrder',
]);

const PRIVATE_VIRTUAL_FILE_KEYS: ReadonlySet<string> = new Set<string>(VIRTUAL_FILE_KEYS_LIST);

export function isVirtualFileKey(key: string): boolean {
	return PRIVATE_VIRTUAL_FILE_KEYS.has(key);
}

export type PropertyTypeRegistry = Record<string, ObsidianPropertyType>;

/**
 * Reserved frontmatter property key used by Rhizome to mark system or internal notes
 * with structured handling codes (e.g. `{"001": "Do not index or query."}`).
 */
export const INTERNAL_RHIZOME_PROPERTY_KEY = '◊Rhizome';

/**
 * Recognized flag codes inside the `◊Rhizome` frontmatter object.
 */
export const INTERNAL_RHIZOME_CODES = Object.freeze({
	DO_NOT_INDEX_OR_QUERY: '001',
} as const);

export type InternalRhizomeCode =
	(typeof INTERNAL_RHIZOME_CODES)[keyof typeof INTERNAL_RHIZOME_CODES];

/**
 * Returns `true` when `frontmatter` declares a `◊Rhizome` object containing `code`.
 */
export function hasInternalRhizomeFlag(
	frontmatter: Readonly<Record<string, unknown>> | null | undefined,
	code: InternalRhizomeCode,
): boolean {
	if (!frontmatter || typeof frontmatter !== 'object') {
		return false;
	}
	const flags = frontmatter[INTERNAL_RHIZOME_PROPERTY_KEY];
	if (typeof flags !== 'object' || flags === null || Array.isArray(flags)) {
		return false;
	}
	return Object.prototype.hasOwnProperty.call(flags, code);
}

export type DateGrain =
	'year' | 'quarter' | 'month' | 'week' | 'day' | 'minute' | 'second' | 'ms' | 'range';

export interface DateInterval {
	/** Inclusive UTC epoch ms (safe integer within `[-8.64e15, 8.64e15]`) */
	readonly start: number;
	/** Exclusive UTC epoch ms (safe integer, strictly `start < end`; may equal `MAX_SAFE_EPOCH_MS + 1`) */
	readonly end: number;
	readonly grain: DateGrain;
	readonly raw: string;
}

export type DateParseResult =
	| { ok: true; interval: DateInterval }
	| { ok: false; reason: 'INVALID_FORMAT' | 'SKIPPED_DATE' | 'RELATIVE_NOT_ALLOWED' }
	| {
			ok: false;
			reason: 'REVERSED_RANGE';
			leftRaw: string;
			rightRaw: string;
			hint: string | null;
	  };

/**
 * Target-Type Consistency Invariant:
 * Coercing a value for target type `T` MUST ONLY produce:
 * - `{ kind: 'null' }` (when input is `null` or `undefined`)
 * - `{ kind: 'invalid', raw, expectedType: T, reason, hint }` (when input is incompatible with `T`)
 * - `{ kind: 'uncertain', spec, raw }` (when input is a valid domain-compatible static `~...~` uncertain range/event)
 * - `{ kind: 'text' }` (when `T` is `'text' | 'multitext'`)
 * - `{ kind: T }` (when `T` is `'number' | 'checkbox' | 'date' | 'datetime'`)
 */
export type TypedPropertyValue =
	| { kind: 'text'; value: string }
	| { kind: 'number'; value: number; raw: string }
	| { kind: 'checkbox'; value: boolean; raw: string }
	| { kind: 'date' | 'datetime'; interval: DateInterval; raw: string }
	| { kind: 'uncertain'; spec: UncertainSpec; raw: string }
	| { kind: 'null' }
	| {
			kind: 'invalid';
			raw: string;
			expectedType: ObsidianPropertyType;
			reason:
				| 'INVALID_VALUE'
				| 'REVERSED_DATE_RANGE'
				| 'SKIPPED_DATE'
				| 'RELATIVE_IN_STORED_PROPERTY';
			hint: string | null;
	  };

export type SanitizedScalar = string | number | boolean | UncertainSpec | null;

export type PropertySource = 'frontmatter' | 'dataview' | 'rhizome';

export type TagSource = PropertySource | 'inline';

export type ScopeOperator = ':' | '=' | '==' | '!=' | '<' | '>' | '<=' | '>=';

export type PropertyOperator =
	| 'EXISTS'
	| 'EMPTY'
	| ':'
	| '='
	| '=='
	| '!='
	| '<'
	| '>'
	| '<='
	| '>='
	| 'in'
	| 'contains'
	| 'overlaps';

export type DiagnosticSeverity = 'error' | 'warning' | 'hint';

export type DiagnosticCode =
	| 'SYNTAX_ERROR'
	| 'ERROR_INVALID_CONFIG'
	| 'ERROR_UNKNOWN_SCOPE'
	| 'ERROR_UNKNOWN_FIELD'
	| 'ERROR_UNKNOWN_QUERY_REF'
	| 'ERROR_CIRCULAR_QUERY_REF'
	| 'ERROR_TYPE_MISMATCH'
	| 'ERROR_INVALID_OPERATOR_FOR_TYPE'
	| 'WARN_SINGLE_VALUE_CONTRADICTION'
	| 'WARN_MISSING_THIS_VALUE'
	| 'WARN_THIS_TYPE_MISMATCH'
	| 'WARN_FUZZY_ON_PREFIX_ONLY'
	| 'WARN_GRAIN_MISMATCH_EQ'
	| 'WARN_CONTRADICTORY_NULL_CHECK'
	| 'WARN_REDUNDANT_NULL_CHECK'
	| 'WARN_PERCENT_ADDITION'
	| 'HINT_PROP_NEQ_EXISTENCE'
	| 'HINT_PROPERTY_MATCHES_SCOPE'
	| 'HINT_AMBIGUOUS_PRECEDENCE'
	| 'HINT_WIKILINK_BRACKETS_IN_SCOPE'
	| 'HINT_UNCLOSED_REGEX'
	| 'HINT_REDUNDANT_PREFIX_WILDCARD';

export interface SearchDiagnostic {
	code: DiagnosticCode;
	severity: DiagnosticSeverity;
	issue: string;
	hint: string | null;
	span: SourceSpan | null;
	suggestedCanonicalPath?: string | null | undefined;
}

export interface BorderlineUncertainNoteEntry {
	readonly path: string;
	readonly basename: string;
	readonly matchProbability: number;
}

export interface DocumentEvaluationContext {
	readonly backlinks: () => readonly BacklinkRef[];
	readonly mentions?: (() => readonly MentionRef[]) | undefined;
	readonly graphContext?: unknown;
	readonly proseIndex?: ProseIndex | undefined;
	readonly taskBlockIndex?: TaskBlockIndexPort | undefined;
	readonly onTaskIdConsulted?: ((id: string) => void) | undefined;
	readonly recordBorderlineUncertain?: (entry: BorderlineUncertainNoteEntry) => void;
	readonly getTreeOrderRank?: ((path: string) => number | null) | undefined;
	readonly getProseStats?: ((path: string) => ProseHierarchyStats) | undefined;
}

export interface ScopeDefinition {
	readonly canonicalName: string;
	readonly aliases: readonly string[];
	readonly extract: (
		doc: NormalizedDocument,
		ctx?: DocumentEvaluationContext,
	) => readonly string[];
	readonly matchString: (target: string, queryValue: string, quoted: boolean) => boolean;
}

export interface EngineConfig {
	timeZone: string;
	propertyTypes: PropertyTypeRegistry;
	customScopes?: readonly ScopeDefinition[];
}

export interface ResolvedEngineConfig {
	readonly __brand: 'ResolvedEngineConfig';
	readonly timeZone: string;
	readonly propertyTypes: Readonly<PropertyTypeRegistry>;
	readonly normalizationFingerprint: string;
	readonly getScope: (nameOrAlias: string) => ScopeDefinition | undefined;
	readonly getAllScopeNames: () => readonly string[];
}

export type ConfigResult =
	| { ok: true; config: ResolvedEngineConfig; diagnostics: readonly [] }
	| { ok: false; config: null; diagnostics: readonly SearchDiagnostic[] };

export interface PreparedQuery {
	readonly __brand: 'PreparedQuery';
	readonly ast: SearchAST;
	readonly resolvedConfig: ResolvedEngineConfig;
	readonly referenceTimeMs: number;
	readonly hostDoc?: NormalizedDocument | null | undefined;
	readonly imports?: import('./import-reference').QueryImportsMap | undefined;
}

export interface CompileResult {
	ast: SearchAST | null;
	prepared: PreparedQuery | null;
	diagnostics: SearchDiagnostic[];
	executable: boolean;
}

export interface EvaluateVaultOptions {
	readonly proseIndex?: ProseIndex | undefined;
	readonly taskBlockIndex?: TaskBlockIndexPort | undefined;
	readonly onTaskIdConsulted?: ((id: string) => void) | undefined;
	readonly getTreeOrderRank?: ((path: string) => number | null) | undefined;
	readonly getProseStats?: ((path: string) => ProseHierarchyStats) | undefined;
	readonly getMentionsForDoc?: ((doc: NormalizedDocument) => readonly MentionRef[]) | undefined;
}

export interface VaultEvaluationReport {
	matches: NormalizedDocument[];
	propertyDiagnostics: DocumentDiagnostic[];
	borderlineUncertain?: readonly BorderlineUncertainNoteEntry[];
}
