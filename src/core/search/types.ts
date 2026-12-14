import type { Digest64 } from '../hash/xxhash64';
import type {
	FileScalarFieldName,
	ObjectCollectionName,
	StringCollectionName,
} from './collection-schema';
import type { EpistemicStateKeyword } from './epistemic-4vl';
import type { ProseIndex } from './prose-index';
import type { DurationUnit } from './temporal-shift';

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
			hint: string | null; // e.g., "Use 2026-01-01..2026-10-01"
	  };

/**
 * Target-Type Consistency Invariant:
 * Coercing a value for target type `T` MUST ONLY produce:
 * - `{ kind: 'null' }` (when input is `null` or `undefined`)
 * - `{ kind: 'invalid', raw, expectedType: T, reason, hint }` (when input is incompatible with `T`)
 * - `{ kind: 'text' }` (when `T` is `'text' | 'multitext'`)
 * - `{ kind: T }` (when `T` is `'number' | 'checkbox' | 'date' | 'datetime'`)
 */
export type TypedPropertyValue =
	| { kind: 'text'; value: string }
	| { kind: 'number'; value: number; raw: string }
	| { kind: 'checkbox'; value: boolean; raw: string }
	| { kind: 'date' | 'datetime'; interval: DateInterval; raw: string }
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

export type SanitizedScalar = string | number | boolean | null;

export type PropertySource = 'frontmatter' | 'dataview' | 'rhizome';

export type TagSource = PropertySource | 'inline';

export interface ObsidianPosInput {
	readonly start: {
		readonly line: number;
		readonly col: number;
		readonly offset: number;
	};
	readonly end: {
		readonly line: number;
		readonly col: number;
		readonly offset: number;
	};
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

/**
 * Pure POJO diagnostic for a malformed property value on a `NormalizedDocument`.
 * Emitted in occurrence order and array-element order (one diagnostic per invalid scalar element).
 * Uses `null` instead of `undefined` for strict LiquidJS template compatibility.
 */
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
	parent: string; // "" for vault root
	name: string; // Full filename including extension (e.g. "Design.md")
	basename: string;
	extension: string; // Lowercase dot-stripped extension (e.g. "md", "" when none)
	created: string; // Minute-grain ISO-8601 datetime ("YYYY-MM-DDTHH:mm") in normalization timeZone
	modified: string; // Minute-grain ISO-8601 datetime ("YYYY-MM-DDTHH:mm") in normalization timeZone
	size: number; // Safe integer >= 0 (bytes)
}

export interface NormalizedHeading {
	text: string;
	level: 1 | 2 | 3 | 4 | 5 | 6;
	origin: string; // Canonical target: "Folder/Note.md#Heading" | "Folder/Note.md"
}

export interface NormalizedBlock {
	id: string;
	origin: string; // Canonical target: "Folder/Note.md#^id" | "Folder/Note.md"
}

export interface NormalizedLink {
	target: string; // Canonical destination: (path ?? rawTarget) + subpath
	path: string | null; // Vault path via resolveLinkPath(), or null if unresolved
	subpath: string; // "#Heading" or "^block", or ""
	label: string | null; // Explicit authored alias ("Alias" in [[Note|Alias]]), or null when unaliased
	source: 'frontmatter' | 'inline' | 'embed';
	readonly property: string | null; // Trimmed authored-case property key, or null for prose links and embeds
	origin: string; // Canonical target: "Folder/Note.md#^BlockId" | "Folder/Note.md#Heading" | "Folder/Note.md"
}

export interface NormalizedTagLocation {
	readonly tag: string; // Authored-case tag with leading '#' stripped
	readonly source: TagSource;
	readonly origin: string; // Canonical target string
}

export interface NormalizedAliasLocation {
	readonly alias: string; // Authored-case alias string
	readonly source: PropertySource;
	readonly origin: string; // Canonical target string
}

export interface NormalizedPropertyLocation {
	readonly property: string; // Trimmed authored-case property key
	readonly contexts: readonly string[]; // Classifier contexts (EMPTY_FROZEN_ARRAY when none)
	readonly tags: readonly string[]; // Attributed '#'-stripped tags (EMPTY_FROZEN_ARRAY when none)
	readonly value: SanitizedScalar | SanitizedScalar[]; // Sanitized per-occurrence value (vacuous scalar -> null)
	readonly source: PropertySource;
	readonly origin: string; // Canonical target string
}

export interface NormalizedLocations {
	readonly aliases: readonly NormalizedAliasLocation[];
	readonly tags: readonly NormalizedTagLocation[];
	readonly properties: readonly NormalizedPropertyLocation[];
}

export type TaskStatus = 'todo' | 'in_progress' | 'on_hold' | 'done' | 'cancelled' | 'non_task';

export type TaskPriority = 'highest' | 'high' | 'medium' | 'normal' | 'low' | 'lowest';

export const TASK_PRIORITY_RANK: Readonly<Record<TaskPriority, number>> = Object.freeze({
	highest: 0,
	high: 1,
	medium: 2,
	normal: 3,
	low: 4,
	lowest: 5,
});

export interface NormalizedTask {
	readonly text: string; // Description with 11 signifiers + trailing ^block-id stripped
	readonly status: TaskStatus;
	readonly symbol: string; // Raw 1-char checkbox symbol inside [...]
	readonly done: boolean; // status === 'done' || status === 'cancelled' || status === 'non_task'
	readonly priority: TaskPriority;
	readonly due: string | null; // YYYY-MM-DD
	readonly scheduled: string | null; // YYYY-MM-DD
	readonly start: string | null; // YYYY-MM-DD
	readonly created: string | null; // YYYY-MM-DD
	readonly completed: string | null; // YYYY-MM-DD (from ✅ or [completion::])
	readonly cancelled: string | null; // YYYY-MM-DD (from ❌ or [cancelled::])
	readonly repeat: string | null;
	readonly id: string | null; // 🆔 or [id::]
	readonly dependsOn: readonly string[]; // ⛔ or [dependsOn::], EMPTY_FROZEN_ARRAY default
	readonly tags: readonly string[]; // Authored-case, '#'-stripped, deduplicated tags on task line (EMPTY_FROZEN_ARRAY default)
	readonly origin: string; // Canonical target string
}

/**
 * A single resolved backlink: a source note that links to the document it is attached to.
 */
export interface BacklinkRef {
	readonly path: string;
	readonly count: number;
	readonly origin: string;
}

export interface NormalizedDocument {
	/** Fingerprint of the `ResolvedEngineConfig` (`timeZone` + `propertyTypes`) used to normalize this document */
	normalizationFingerprint: string;
	file: NormalizedFileInfo;
	aliases: readonly string[]; // Authored-case, deduplicated aliases in first-seen order across all occurrences
	tags: readonly string[]; // Authored-case, '#'-stripped, deduplicated, sorted set of tags across all occurrences
	cssclasses: readonly string[];
	headings: readonly NormalizedHeading[];
	links: readonly NormalizedLink[]; // Outgoing links (frontmatterLinks + inline links, excluding embeds)
	embeds: readonly NormalizedLink[]; // Outgoing embeds
	blocks: readonly NormalizedBlock[];
	tasks: readonly NormalizedTask[]; // Tasks extracted from the note body in line order
	propertyOccurrences: readonly PropertyOccurrence[]; // Cache-level occurrence stream
	aliasLocationTuples: readonly string[]; // Flat 3-tuples: [alias0, source0, origin0, ...]
	tagLocationTuples: readonly string[]; // Flat 3-tuples: [tag0, source0, origin0, ...]
	coreDigest: Digest64; // Precomputed Stage-0/1 intrinsic note-state digest
	locationsDigest: Digest64; // Precomputed Stage-2 provenance occurrences digest
	topologyDigest: Digest64; // Precomputed sweep-line interval boundary topology digest
	diagnostics: readonly DocumentDiagnostic[]; // Non-fatal document property diagnostics
	/** Resolved backlinks attached downstream by the adapter; optional for pure test fixtures. */
	backlinks?: readonly BacklinkRef[];
}

// ============================================================================
// AST, CONFIG, PREPARED QUERY & EVALUATION REPORT TYPES
// ============================================================================

/**
 * UTF-16 code-unit offsets and 1-based line/column coordinates.
 * `startOffset` is inclusive (0-based); `endOffset` is exclusive (0-based, `endOffset >= startOffset`).
 */
export interface SourceSpan {
	readonly startOffset: number;
	readonly endOffset: number;
	readonly startLine: number; // 1-based
	readonly startColumn: number; // 1-based
}

export type SearchAST =
	| MatchAllNode
	| LogicalNode
	| NotNode
	| TagFilterNode
	| SearchProseNode
	| PredicateNode
	| CollectionBlockNode
	| ScopeGraphFilterNode
	| PropertyGraphFilterNode;

export interface MatchAllNode {
	readonly type: 'MATCH_ALL';
}

export interface LogicalNode {
	readonly type: 'LOGICAL';
	readonly operator: 'AND' | 'OR';
	readonly implicit?: boolean;
	readonly parenthesized?: boolean;
	readonly children: readonly SearchAST[];
	readonly span?: SourceSpan;
}

export interface NotNode {
	readonly type: 'NOT';
	readonly child: SearchAST;
	readonly span?: SourceSpan;
}

export interface TagFilterNode {
	readonly type: 'TAG_FILTER';
	/** Lowercased tag body without leading `#`. */
	readonly tag: string;
	readonly rawTag: string;
	readonly span?: SourceSpan;
}

export type SearchProseItemAST =
	| {
			readonly kind: 'phrase';
			readonly value: string;
			readonly raw: string;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'tag';
			readonly tag: string;
			readonly raw: string;
			readonly span?: SourceSpan;
	  };

export interface SearchProseNode {
	readonly type: 'SEARCH_PROSE';
	readonly items: readonly SearchProseItemAST[];
	readonly near: number | null;
	readonly fuzzy: 0 | 1 | 2;
	readonly span?: SourceSpan;
}

export type QuerySubjectAST =
	| {
			readonly kind: 'property';
			readonly key: string;
			readonly rawKey: string;
			readonly explicitNamespace: boolean;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'classifier';
			readonly rawClassifier: string;
			readonly explicitNamespace: boolean;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'file_field';
			readonly field: FileScalarFieldName;
			readonly rawPath: string;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'string_collection';
			readonly collection: StringCollectionName;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'object_collection';
			readonly collection: ObjectCollectionName;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'collection_field';
			readonly collection: ObjectCollectionName;
			readonly field: string;
			readonly rawPath: string;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'item_field';
			readonly field: string;
			readonly span?: SourceSpan;
	  };

export type QueryComparisonOperator =
	'==' | '!=' | '<' | '<=' | '>' | '>=' | 'contains' | 'matches';

export type QueryArithmeticOperator = '*' | '/' | '%' | '+' | '-';

export type QueryScalarExpr =
	| { readonly kind: 'null'; readonly span?: SourceSpan }
	| {
			readonly kind: 'boolean';
			readonly value: boolean;
			readonly raw: string;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'number';
			readonly value: number;
			readonly raw: string;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'string';
			readonly value: string;
			readonly quoted: true;
			readonly raw: string;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'wikilink';
			readonly target: string;
			readonly raw: string;
			readonly span?: SourceSpan;
	  }
	| { readonly kind: 'temporal'; readonly raw: string; readonly span?: SourceSpan }
	| {
			readonly kind: 'duration';
			readonly amount: number;
			readonly unit: DurationUnit;
			readonly raw: string;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'regex';
			readonly pattern: string;
			readonly flags: string;
			readonly raw: string;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'subject';
			readonly subject: QuerySubjectAST;
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'this';
			readonly raw: string;
			readonly segments: readonly string[];
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'query';
			readonly raw: string;
			readonly queryName: string;
			readonly segments: readonly string[];
			readonly span?: SourceSpan;
	  }
	| {
			readonly kind: 'binary';
			readonly operator: QueryArithmeticOperator;
			readonly lhs: QueryScalarExpr;
			readonly rhs: QueryScalarExpr;
			readonly parenthesized?: boolean;
			readonly span?: SourceSpan;
	  };

export type QueryRhsOperandAST = QueryScalarExpr;

export type QueryPredicateOpAST =
	| { readonly kind: 'bare'; readonly subject: QuerySubjectAST }
	| {
			readonly kind: 'epistemic';
			readonly subject: QuerySubjectAST;
			readonly state: EpistemicStateKeyword;
			readonly negated: boolean;
	  }
	| {
			readonly kind: 'compare';
			readonly lhs: QueryScalarExpr;
			readonly operator: QueryComparisonOperator;
			readonly rhs: QueryScalarExpr;
			readonly opSpan?: SourceSpan;
	  };

export interface PredicateNode {
	readonly type: 'PREDICATE';
	readonly predicate: QueryPredicateOpAST;
	readonly span?: SourceSpan;
}

export interface CollectionBlockNode {
	readonly type: 'COLLECTION_BLOCK';
	readonly collection: ObjectCollectionName;
	readonly rawCollection: string;
	readonly filter: SearchAST;
	readonly span?: SourceSpan;
}

export type GraphScopeName = 'links' | 'embeds' | 'backlinks';

export type GraphDirection = 'outgoing' | 'incoming';

export interface HopBounds {
	readonly minHops: number;
	readonly maxHops: number;
	readonly unbounded: boolean;
	readonly raw: string;
}

export type GraphTargetAST =
	| { readonly kind: 'subquery'; readonly ast: SearchAST; readonly span?: SourceSpan }
	| {
			readonly kind: 'query_ref';
			readonly raw: string;
			readonly queryName: string;
			readonly span?: SourceSpan;
	  }
	| { readonly kind: 'this_ref'; readonly raw: string; readonly span?: SourceSpan };

export interface ScopeGraphFilterNode {
	readonly type: 'SCOPE_GRAPH_FILTER';
	readonly scope: GraphScopeName;
	readonly rawScope: string;
	readonly direction: GraphDirection;
	readonly hops: HopBounds;
	readonly target: GraphTargetAST;
	readonly span?: SourceSpan;
}

export type PropertyGraphSelectorAST =
	| { readonly kind: 'key'; readonly key: string; readonly rawKey: string }
	| { readonly kind: 'classifier'; readonly rawClassifier: string };

export interface PropertyGraphFilterNode {
	readonly type: 'PROPERTY_GRAPH_FILTER';
	readonly selector: PropertyGraphSelectorAST;
	readonly direction: GraphDirection;
	readonly hops: HopBounds;
	readonly target: GraphTargetAST;
	readonly span?: SourceSpan;
}

export type ScopeOperator = ':' | '=' | '==' | '!=' | '<' | '>' | '<=' | '>=';

export type PropertyOperator =
	'EXISTS' | 'EMPTY' | ':' | '=' | '==' | '!=' | '<' | '>' | '<=' | '>=';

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
}

/**
 * Per-pass evaluation context supplied by the adapter.
 *
 * @remarks
 * (design, 2026-11-18) Cached documents never carry backlinks, so evaluation reads a document's
 * backlinks through this context instead of from `doc.backlinks`. The accessor is lazy and
 * memoized by the adapter, so a pass that never references `backlinks` never projects anything.
 */
export interface DocumentEvaluationContext {
	readonly backlinks: () => readonly BacklinkRef[];
	readonly graphContext?: unknown;
	readonly proseIndex?: ProseIndex | undefined;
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
	/** Deterministic fingerprint of `timeZone` + `propertyTypes` for verifying document normalization compatibility */
	readonly normalizationFingerprint: string;
	readonly getScope: (nameOrAlias: string) => ScopeDefinition | undefined;
	readonly getAllScopeNames: () => readonly string[];
}

export type ConfigResult =
	| { ok: true; config: ResolvedEngineConfig; diagnostics: readonly [] }
	| { ok: false; config: null; diagnostics: readonly SearchDiagnostic[] };

/**
 * Deeply frozen prepared query produced by `compileQuery`.
 */
export interface PreparedQuery {
	readonly __brand: 'PreparedQuery';
	readonly ast: SearchAST;
	readonly resolvedConfig: ResolvedEngineConfig;
	readonly referenceTimeMs: number;
	readonly hostDoc?: NormalizedDocument | null | undefined;
}

export interface CompileResult {
	ast: SearchAST | null;
	prepared: PreparedQuery | null;
	diagnostics: SearchDiagnostic[];
	executable: boolean;
}

export interface VaultEvaluationReport {
	/** Matched documents in exact input vault order */
	matches: NormalizedDocument[];
	/**
	 * All `DocumentDiagnostic` items from vault documents whose `propertyKey` was referenced
	 * by at least one non-virtual `PropertyFilterNode` in `ast` (in document, occurrence, and value order).
	 */
	propertyDiagnostics: DocumentDiagnostic[];
}
