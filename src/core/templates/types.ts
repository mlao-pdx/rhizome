import type { ContentPort } from '@ports/content-port';
import type { IconPort } from '@ports/icon-port';
import type { LoggerPort } from '@ports/logger-port';
import type { TaskBlockIndexPort } from '@ports/task-block-index-port';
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
import type { TemplateImportSnapshot } from './export-conflict-sentinel';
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
import {
	isNewNoteDefaultFolderRung,
	NEW_NOTE_DEFAULT_FOLDER_RUNGS,
	type NewNoteDefaultFolderRung,
	type TemplateFolderLadder,
	type TemplateMetadataObject,
	type TemplatePlatformFlags,
} from './template-platform-types';
import type { HeadingContextState } from './temporal-liquid-extensions';
import {
	GROUP_BY_BUCKET_SYMBOL,
	isRawNormalizedDocument,
	NULL_MATCH_PROTO,
	type ProjectedFileInfo,
	projectVaultQueryMatch,
	type VaultQueryMatch,
} from './vault-query-match';
import type {
	DiagnosticCode,
	NormalizedDocument,
	ResolvedEngineConfig,
	ResolveLinkPathFn,
	SourceSpan,
} from '@core/search';

export {
	formatCanonicalTargetPath,
	GROUP_BY_BUCKET_SYMBOL,
	humanizeTargetPathLabel,
	isNewNoteDefaultFolderRung,
	isPromptFieldType,
	isRawNormalizedDocument,
	NEW_NOTE_DEFAULT_FOLDER_RUNGS,
	NULL_MATCH_PROTO,
	projectVaultQueryMatch,
	PROMPT_FIELD_TYPES,
};
export type {
	ContentPort,
	IconPort,
	InteractiveInputPort,
	NewNoteDefaultFolderRung,
	ProjectedFileInfo,
	PromptFieldDescriptor,
	PromptFieldType,
	PromptModalResult,
	PromptScalarValue,
	SuggestMultipleResult,
	SuggestRequestDescriptor,
	SuggestSingleResult,
	TaskBlockIndexPort,
	TemplateFolderLadder,
	TemplateImportSnapshot,
	TemplateMetadataObject,
	TemplatePlatformFlags,
	VaultQueryMatch,
};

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
	| 'HIGHLIGHT_COLOR_FALLBACK_WARNING'
	| 'UNCLOSED_DIALOGUE_QUOTE_WARNING'
	| 'TYPOGRAPHY_NBSP_HINT'
	| 'CONTENT_TRANSCLUSION_WARNING'
	| 'CONTENT_INLINE_WARNING'
	| 'DIST_HYDRATION_WARNING'
	| 'CMP_HYDRATION_WARNING'
	| 'FAN_HYDRATION_WARNING'
	| 'SPAWN_BOOTSTRAP_WARNING'
	| 'EXPORT_CONFLICT_WARNING'
	| 'UNEXPECTED_RENDER_PARAM_WARNING'
	| 'WARN_GRAIN_MISMATCH_EQ'
	| 'WARN_CONTRADICTORY_NULL_CHECK'
	| 'WARN_REDUNDANT_NULL_CHECK'
	| 'WARN_PERCENT_ADDITION'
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
	readonly suggestedCanonicalPath?: string | null;
}

/**
 * Vault-relative Rhizome root folder configuration. Subdirectories (`templates`, `partials`,
 * `layouts`, and `logs`) are rigidly derived underneath `rhizomeFolder`.
 */
export interface TemplateFolderConfig {
	readonly rhizomeFolder?: string | undefined;
	readonly configDir?: string | undefined;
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
	readonly previewMode?: boolean | undefined;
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
	readonly logger?: LoggerPort | undefined;
	readonly inputState?: TemplateInputState | undefined;
	readonly importSnapshot?: TemplateImportSnapshot | undefined;
	readonly exportSeedKey?: string | null | undefined;
	readonly taskBlockIndex?: TaskBlockIndexPort | undefined;
	readonly onTaskIdConsulted?: ((id: string) => void) | undefined;
	readonly resolveLinkPath?: ResolveLinkPathFn | undefined;
	readonly resolveTargetDocument?:
		| ((targetPath: string) => Promise<NormalizedDocument | null> | NormalizedDocument | null)
		| undefined;
	readonly resolveTreeOrderRank?: ((path: string) => number | null) | undefined;
	readonly isTreeOrderActive?: boolean | undefined;
	readonly randomValues?: ((buf: Uint32Array) => Uint32Array | void) | undefined;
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

/** Result returned by `renderRhizomeTemplate`. */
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
	readonly consultedTaskIds?: readonly string[] | undefined;
	readonly cursorSelections?: readonly CursorSelectionRange[] | undefined;
	readonly exportedValues?: Readonly<Record<string, unknown>> | undefined;
	readonly unresolvedImportPaths?: readonly string[] | undefined;
}
