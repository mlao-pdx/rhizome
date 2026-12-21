import type { ContentPort } from '@ports/content-port';
import type { IconPort } from '@ports/icon-port';
import {
	formatCanonicalTargetPath,
	humanizeTargetPathLabel,
	type InteractiveInputPort,
	isPromptFieldType,
	PROMPT_FIELD_TYPES,
	type PromptFieldDescriptor,
	type PromptFieldType,
	type PromptModalResult,
	type PromptScalarValue,
	type SuggestMultipleResult,
	type SuggestRequestDescriptor,
	type SuggestSingleResult,
} from '@ports/interactive-input-port';
import type { NormalizedTargetMode } from './target-mode-options';
import type {
	ClaimIfMissingResult,
	InspectVaultPathFn,
	OccupyExactResult,
	TargetClaimDiagnosticSite,
	TargetPathClaimPort,
	VaultPathEntryKind,
	VaultPathInspection,
} from './target-path';
import type { TemplateInputState } from './template-input-state';
import type { HeadingContextState } from './temporal-liquid-extensions';
import {
	EMPTY_FROZEN_ARRAY,
	EMPTY_FROZEN_LOCATIONS,
	getMatchDocument,
	getOrBuildFrozenLocations,
	getOrBuildFrozenProperties,
	registerMatchDocument,
	type BacklinkRef,
	type DiagnosticCode,
	type NormalizedBlock,
	type NormalizedDocument,
	type NormalizedFileInfo,
	type NormalizedHeading,
	type NormalizedLink,
	type NormalizedLocations,
	type NormalizedTask,
	type ResolvedEngineConfig,
	type ResolveLinkPathFn,
	type SourceSpan,
} from '@core/search';

export {
	formatCanonicalTargetPath,
	humanizeTargetPathLabel,
	isPromptFieldType,
	PROMPT_FIELD_TYPES,
};
export type {
	ContentPort,
	IconPort,
	InteractiveInputPort,
	PromptFieldDescriptor,
	PromptFieldType,
	PromptModalResult,
	PromptScalarValue,
	SuggestMultipleResult,
	SuggestRequestDescriptor,
	SuggestSingleResult,
};

/**
 *Non-enumerable symbol branding `GroupByBucket` records created by `| group` (and preserved
 * across `shallowClonePlainRecord` in `| cumulative`) for downstream renderers.
 */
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

/**
 * Stage-1 matched note metadata exposed in `VaultQueryResult`, `query.<name>`, and `this`.
 * Contains 11 enumerable own properties plus the non-enumerable Stage-2 `locations` getter.
 */
export interface VaultQueryMatch {
	readonly file: NormalizedFileInfo;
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
	readonly locations: NormalizedLocations;
}

/**
 * Projects a Stage-0 `NormalizedDocument` and resolved `backlinks` into a deeply frozen
 * Stage-1 `VaultQueryMatch`, registering `(match -> doc)` and Stage-1 spatial spans.
 */
export function projectVaultQueryMatch(
	doc: NormalizedDocument,
	backlinks: readonly BacklinkRef[] = EMPTY_FROZEN_ARRAY,
): VaultQueryMatch {
	const match = Object.assign(Object.create(NULL_MATCH_PROTO) as Record<string, unknown>, {
		file: doc.file,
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

/**
 * Execution mode exposed at `@trigger` in the root Liquid template scope.
 */
export type TemplateTrigger = 'newNote' | 'atCursor' | 'dynamicCodeblock';

/**
 * Pass 2 render budget class: `'interactive'` for live/reactive DOM views and interactive
 * editor triggers, or `'longForm'` for one-time `NewNoteFromTemplate` note generation.
 */
export type RenderBudgetKind = 'interactive' | 'longForm';

/** Resolved Pass 2 render budget tier (`'interactive'`, `'mobile'`, or `'desktop'`). */
export type RenderBudgetTier = 'interactive' | 'mobile' | 'desktop';

/** Frozen Pass 2 execution ceilings governing render time, filter memory, and output characters. */
export interface RenderBudget {
	readonly kind: RenderBudgetKind;
	readonly tier: RenderBudgetTier;
	readonly renderLimitMs: number;
	readonly memoryLimit: number;
	readonly maxOutputChars: number;
}

/**
 * Unshadowable `Symbol` key storing `TemplateTargetState` on `rootScope` (`ctx.globals`),
 * shared between `template-target-state.ts` and `render-limits.ts`.
 */
export const TEMPLATE_TARGET_STATE_SYMBOL = Symbol.for('rhizome.templateTargetState');

/**
 * Symbol branding output-participating emitters (`BoundedEmitter` for `'root'`/`'layout'` and
 * `CalloutLocalEmitter`) that record `{% cursor %}` UTF-16 selection ranges.
 */
export const CURSOR_TRACKING_EMITTER_SYMBOL = Symbol.for('rhizome.cursorTrackingEmitter');

/**
 * Symbol branding anonymous `{% layout %}` store chunks that carry deferred `{% cursor %}` ranges.
 */
export const CURSOR_ANNOTATED_CHUNK_SYMBOL = Symbol.for('rhizome.cursorAnnotatedChunk');
export const CUSTOM_REACTIVE_OUTPUT_SYMBOL = Symbol.for('rhizome.customReactiveOutput');

/**
 * Post-creation tab behavior for a `"newNote"` template block, controlled on the opening
 * codeblock fence (`rhizome [active|closed]`).
 */
export type TemplateTargetTabMode = 'background' | 'active' | 'closed';

/**
 * Body-relative or emitter-relative UTF-16 code-unit selection range `[anchor, head]`
 * recorded by `{% cursor [<Expr>] %}` in non-reactive template runs.
 */
export interface CursorSelectionRange {
	readonly anchor: number;
	readonly head: number;
}

/**
 * Configurable starting rung on the graceful-degradation folder ladder for `template.folders.default`.
 */
export type NewNoteDefaultFolderRung =
	'notebookNavigator' | 'obsidianFiles' | 'activeNote' | 'fallback';

export const NEW_NOTE_DEFAULT_FOLDER_RUNGS: readonly NewNoteDefaultFolderRung[] = Object.freeze([
	'notebookNavigator',
	'obsidianFiles',
	'activeNote',
	'fallback',
]);

export function isNewNoteDefaultFolderRung(value: unknown): value is NewNoteDefaultFolderRung {
	return (
		typeof value === 'string' &&
		(NEW_NOTE_DEFAULT_FOLDER_RUNGS as readonly string[]).includes(value)
	);
}

/**
 * Graceful-degradation folder ladder rungs exposed at `template.folders.*`.
 * Each rung resolves to a vault-relative folder path (no leading/trailing `/`) or `""` for vault root.
 */
export interface TemplateFolderLadder {
	readonly notebookNavigator: string;
	readonly obsidianFiles: string;
	readonly activeNote: string;
	readonly fallback: string;
	readonly default: string;
}

/**
 * Normalized metadata snapshot of the source template note exposed under `template` in `"newNote"`
 * and `"atCursor"` modes (`null` in `"dynamicCodeblock"` outside `templatesFolder`).
 */
export interface TemplateMetadataObject {
	readonly file: NormalizedFileInfo;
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
	readonly folders: TemplateFolderLadder;
	readonly locations: NormalizedLocations;
}

export type {
	ClaimIfMissingResult,
	InspectVaultPathFn,
	OccupyExactResult,
	TargetClaimDiagnosticSite,
	TargetPathClaimPort,
	VaultPathEntryKind,
	VaultPathInspection,
};

/**
 * Options passed to `TemplateExecutionCallbacks.runQueries` when evaluating deferred `@this.*`
 * queries lazily during Pass 2 in `"newNote"` mode.
 */
export interface TemplateLazyQueryOptions {
	readonly hostDoc?: NormalizedDocument | null | undefined;
	readonly priorQueryPaths?: Readonly<Record<string, readonly string[]>> | undefined;
	readonly cutoffOverride?: number | undefined;
}

/**
 * Metadata and source spans for a single `{% query <name> [cutoff: <int>] %} ... {% endquery %}`
 * block extracted during Pass 1 of template compilation.
 */
export interface ExtractedQueryBlock {
	readonly name: string;
	readonly query: string;
	readonly cutoff: number;
	readonly explicitCutoff: boolean;
	readonly headerSpan: SourceSpan;
	readonly bodySpan: SourceSpan;
	readonly fullSpan: SourceSpan;
	readonly file?: string | null;
}

/**
 * Diagnostic codes emitted by the LiquidJS template parser, `{% query %}` tag validator,
 * and runtime renderer.
 */
export type TemplateDiagnosticCode =
	| 'TEMPLATE_SYNTAX_ERROR'
	| 'INVALID_QUERY_TAG_ARGS'
	| 'INVALID_HEADING_TAG_ARGS'
	| 'INVALID_CALLOUT_TAG_ARGS'
	| 'INVALID_CURSOR_TAG_ARGS'
	| 'INVALID_TARGET_PATH_ARGS'
	| 'INVALID_TARGET_PATH'
	| 'INVALID_FRONTMATTER_TAG_ARGS'
	| 'INVALID_PROMPT_TAG_ARGS'
	| 'INVALID_SUGGEST_TAG_ARGS'
	| 'DUPLICATE_QUERY_NAME'
	| 'QUERY_IN_LOOP_ERROR'
	| 'INTERACTIVE_TAG_IN_LOOP_ERROR'
	| 'TEMPLATE_RENDER_ERROR'
	| 'INLINE_QUERY_SCOPE_UNAVAILABLE'
	| 'LAYOUT_INPUT_OUTSIDE_BLOCK_WARNING'
	| 'ICON_FALLBACK_WARNING'
	| 'CONTENT_TRANSCLUSION_WARNING'
	| 'CONTENT_INLINE_WARNING'
	| 'DIST_HYDRATION_WARNING'
	| 'CMP_HYDRATION_WARNING'
	| 'WARN_GRAIN_MISMATCH_EQ'
	| 'WARN_CONTRADICTORY_NULL_CHECK'
	| 'WARN_REDUNDANT_NULL_CHECK'
	| 'HINT_PROP_NEQ_EXISTENCE';

/**
 * Pure POJO diagnostic describing a template-level or query-level syntax, argument, duplicate-name,
 * validation, or render failure. Uses `null` (never `undefined`) for optional fields.
 */
export interface TemplateDiagnostic {
	readonly code: TemplateDiagnosticCode | DiagnosticCode;
	readonly severity: 'error' | 'warning' | 'hint';
	readonly issue: string;
	readonly hint: string | null;
	readonly span: SourceSpan | null;
	readonly file?: string | null;
}

/**
 * Vault-relative Rhizome root folder configuration. Subdirectories (`templates`, `partials`,
 * `layouts`, and `logs`) are rigidly derived underneath `rhizomeFolder`.
 */
export interface TemplateFolderConfig {
	readonly rhizomeFolder?: string | undefined;
	readonly configDir?: string | undefined;
}

/**
 * Pure boolean platform flags exposed under `platform.*` in the root Liquid template context.
 */
export interface TemplatePlatformFlags {
	readonly isDesktop: boolean;
	readonly isMobile: boolean;
	readonly isDesktopApp: boolean;
	readonly isMobileApp: boolean;
	readonly isIosApp: boolean;
	readonly isAndroidApp: boolean;
	readonly isPhone: boolean;
	readonly isTablet: boolean;
	readonly isMacOS: boolean;
	readonly isWin: boolean;
	readonly isLinux: boolean;
	readonly isSafari: boolean;
}

/** Runtime environment metadata injected into Pass 2 template rendering. */
export interface TemplateRuntimeContext {
	readonly sourcePath?: string | undefined;
	readonly referenceTimeMs?: number | undefined;
	readonly timeZone?: string | undefined;
	readonly vault?: string | undefined;
	readonly language?: string | undefined;
	readonly platform?: Partial<TemplatePlatformFlags> | undefined;
	readonly headingLevel?: number | undefined;
	readonly headingState?: HeadingContextState | undefined;
	readonly initialFrontmatter?: Readonly<Record<string, unknown>> | undefined;
	readonly hasInitialFrontmatterMutations?: boolean | undefined;
	readonly trigger?: TemplateTrigger | undefined;
	readonly isReactive?: boolean | undefined;
	readonly renderBudget?: RenderBudgetKind | undefined;
	readonly tabMode?: TemplateTargetTabMode | undefined;
	readonly template?: TemplateMetadataObject | null | undefined;
	readonly activeNote?: VaultQueryMatch | NormalizedDocument | null | undefined;
	readonly activeBaseDoc?: NormalizedDocument | null | undefined;
	readonly createdNotes?: readonly (VaultQueryMatch | NormalizedDocument)[] | undefined;
	readonly selections?: readonly string[] | undefined;
	readonly selection?: string | undefined;
	readonly clipboard?: string | undefined;
	readonly enableTargetStaging?: boolean | undefined;
	readonly lockTargetPath?: boolean | undefined;
	readonly initialTargetPath?: string | undefined;
	readonly blockIndex?: number | undefined;
	readonly inlineSpanOrdinal?: number | undefined;
	readonly claimRegistry?: TargetPathClaimPort | undefined;
	readonly resolvedConfig?: ResolvedEngineConfig | undefined;
	readonly configDir?: string | null | undefined;
	readonly rhizomeFolder?: string | null | undefined;
	readonly hostPinned?: boolean | undefined;
	readonly iconPort?: IconPort | undefined;
	readonly contentPort?: ContentPort | undefined;
	readonly inputPort?: InteractiveInputPort | undefined;
	readonly inputState?: TemplateInputState | undefined;
	readonly resolveLinkPath?: ResolveLinkPathFn | undefined;
	readonly resolveTargetDocument?:
		| ((targetPath: string) => Promise<NormalizedDocument | null> | NormalizedDocument | null)
		| undefined;
}

/** Host callbacks injected into `renderRhizomeTemplate` without coupling `@core/templates` to Obsidian. */
export interface TemplateExecutionCallbacks {
	runQueries(
		queries: Readonly<Record<string, string>>,
		lazyOptions?: TemplateLazyQueryOptions,
	): Promise<Record<string, unknown[]>>;
	resolveHost?: (sourcePath: string) => Promise<object | null> | object | null;
	readTemplateFile?: (vaultRelativePath: string) => Promise<string | null>;
	folders?: TemplateFolderConfig;
	runtimeContext?: TemplateRuntimeContext;
	fromPath?: string | null | undefined;
}

/**
 * Result returned by `renderRhizomeTemplate`.
 */
export interface TemplateRenderResult {
	readonly ok: boolean;
	readonly cancelled?: boolean | undefined;
	readonly markdown: string;
	readonly queries: readonly ExtractedQueryBlock[];
	readonly diagnostics: readonly TemplateDiagnostic[];
	readonly targetPath?: string | undefined;
	readonly tabMode?: TemplateTargetTabMode | undefined;
	readonly targetReached?: boolean | undefined;
	readonly targetMode?: NormalizedTargetMode | undefined;
	readonly targetMarkers?: readonly string[] | null | undefined;
	readonly targetSkipped?: boolean | undefined;
	readonly frontmatter?: Readonly<Record<string, unknown>> | undefined;
	readonly hasFrontmatterMutations?: boolean | undefined;
	readonly contentReadPaths?: readonly string[] | undefined;
	readonly cursorSelections?: readonly CursorSelectionRange[] | undefined;
}
