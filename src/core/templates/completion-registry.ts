import { getSearchCompletionSchema, type SearchCompletionSchema } from '@core/search';
import { COMPLETION_FILTERS_MAP } from './completion-filter-catalog';
import { COMPLETION_AT_GLOBALS, COMPLETION_CONTINUATIONS } from './completion-globals-catalog';
import { COMPLETION_TAGS_MAP } from './completion-tag-catalog';
import {
	NEW_NOTE_DEFAULT_FOLDER_RUNGS,
	type TemplateFolderLadder,
	type TemplatePlatformFlags,
} from './template-platform-types';

/**
 * Authoring folder role of the active Markdown note in the vault.
 */
export type AuthoringFolderRole = 'note' | 'templates' | 'partials' | 'layouts';

/**
 * Active expression / authoring zone names served by `CompletionRegistry` and `RhizomeLanguageSuggest`.
 */
export type CompletionZoneKind =
	| 'fence-info'
	| 'template-outer'
	| 'rhizome-script'
	| 'query-body'
	| 'inline-lozenge'
	| 'inline-property';

/**
 * Rules governing `as <TargetPath>` support on a tag or filter `<ArgList>`.
 */
export type AsBindingRule =
	| 'none'
	| 'all-positional'
	| 'first-positional'
	| 'second-positional'
	| 'second-plus-positional'
	| 'two-plus-positional'
	| 'named-values'
	| 'named-reducers';

/**
 * Closed string-literal enum entry for a tag or filter option value slot.
 */
export interface CompletionEnumValueMeta {
	readonly value: string;
	readonly summary?: string | undefined;
	readonly emojiIcon?: string | undefined;
	readonly unquoted?: boolean | undefined;
}

/**
 * Metadata describing an active Rhizome Liquid tag in `CompletionRegistry`.
 */
export interface CompletionTagMeta {
	readonly name: string;
	readonly summary: string;
	readonly signature: string;
	readonly outerOnly: boolean;
	readonly folderRestriction: 'any' | 'outside-partial-layout' | 'partial-layout-only';
	readonly topLevelOnly: boolean;
	readonly disallowedInLoop: boolean;
	readonly requiresLoop: boolean;
	readonly requiresPureExportBlock: boolean;
	readonly pairedCloser: string | null;
	readonly namedOptions: readonly string[];
	readonly optionEnums?: Readonly<Record<string, readonly CompletionEnumValueMeta[]>> | undefined;
	readonly positionalEnums?:
		Readonly<Record<number, readonly CompletionEnumValueMeta[]>> | undefined;
	readonly asBindingRule: AsBindingRule;
	readonly statementSkeleton?:
		| {
				readonly insertText: string;
				readonly cursorOffset: number;
		  }
		| undefined;
}

/**
 * Metadata describing a context-gated continuation or closing tag (`elsif`, `else`, `end*`).
 */
export interface CompletionContinuationTagMeta {
	readonly name: string;
	readonly summary: string;
	readonly enclosingTag: string;
	readonly outerOnly: boolean;
	readonly isCloser: boolean;
	readonly suppressedInPartialOrLayout?: boolean | undefined;
}

/**
 * Metadata describing an active Rhizome filter in `CompletionRegistry`.
 */
export interface CompletionFilterMeta {
	readonly name: string;
	readonly summary: string;
	readonly signature: string;
	readonly isAsync: boolean;
	readonly isBlockLevel: boolean;
	readonly disallowedInExport: boolean;
	readonly isSyncItemClosure: boolean;
	readonly isShaping: boolean;
	readonly isTerminalRenderer: boolean;
	readonly namedOptions: readonly string[];
	readonly repeatableNamedOptions: readonly string[];
	readonly supportsDirectionModifiers: boolean;
	readonly asBindingRule: AsBindingRule;
	readonly optionEnums?: Readonly<Record<string, readonly CompletionEnumValueMeta[]>> | undefined;
	readonly positionalEnums?:
		Readonly<Record<number, readonly CompletionEnumValueMeta[]>> | undefined;
}

/**
 * Metadata describing a `@*` runtime global binding and its allowed activation zones.
 */
export interface CompletionAtGlobalMeta {
	readonly name: string;
	readonly summary: string;
	readonly zones: readonly (
		'query-body' | 'template-outer' | 'rhizome-script' | 'inline-lozenge'
	)[];
	readonly requiresForLoop?: boolean | undefined;
	readonly requiresItemClosure?: boolean | undefined;
	readonly boostedAfterWindow?: boolean | undefined;
	readonly trailingDotOnInsert?: boolean | undefined;
}

/**
 * Metadata describing closed-world Drop and structured output record subfields.
 */
export interface CompletionDropSubfieldCatalog {
	readonly uncertainAndInterval: readonly string[];
	readonly groupByBucket: readonly ('name' | 'items' | 'size' | 'groups')[];
	readonly treeNode: readonly ('item' | 'children' | 'depth' | 'size')[];
	readonly driverRow: readonly (
		| 'driver'
		| 'link'
		| 'share'
		| 'rho'
		| 'lowOutcome'
		| 'highOutcome'
		| 'swing'
		| 'evppi'
		| 'polarity'
		| 'items'
	)[];
}

/**
 * Canonical pure-TypeScript `@core` completion metadata catalog (`docs/spec/Editor Ergonomics and Autocomplete.md` §2.1).
 */
export interface CompletionRegistryCatalog {
	readonly search: SearchCompletionSchema;
	readonly tags: Readonly<Record<string, CompletionTagMeta>>;
	readonly continuationTags: readonly CompletionContinuationTagMeta[];
	readonly retiredTags: readonly string[];
	readonly filters: Readonly<Record<string, CompletionFilterMeta>>;
	readonly retiredFilters: readonly string[];
	readonly postCoreDeferredFilters: readonly ('visualize' | 'dependencies' | 'tasks')[];
	readonly atGlobals: readonly CompletionAtGlobalMeta[];
	readonly templateSubfields: readonly string[];
	readonly templateFolderRungs: readonly (keyof TemplateFolderLadder)[];
	readonly loopSubfields: readonly string[];
	readonly platformSubfields: readonly (keyof TemplatePlatformFlags)[];
	readonly dropSubfields: CompletionDropSubfieldCatalog;
}

const REGISTRY: CompletionRegistryCatalog = Object.freeze({
	search: getSearchCompletionSchema(),
	tags: COMPLETION_TAGS_MAP,
	continuationTags: COMPLETION_CONTINUATIONS,
	retiredTags: Object.freeze([
		'liquid',
		'include',
		'unless',
		'endunless',
		'case',
		'when',
		'endcase',
		'comment',
		'endcomment',
		'tablerow',
		'cycle',
		'increment',
		'decrement',
	]),
	filters: COMPLETION_FILTERS_MAP,
	retiredFilters: Object.freeze([
		'agg',
		'merge',
		'prune',
		'locations',
		'find',
		'compact',
		'percent',
		'int',
		'body',
		'strikethrough',
	]),
	postCoreDeferredFilters: Object.freeze(['visualize', 'dependencies', 'tasks'] as const),
	atGlobals: COMPLETION_AT_GLOBALS,
	templateSubfields: Object.freeze([...getSearchCompletionSchema().noteRootFields, 'folders']),
	templateFolderRungs: Object.freeze([...NEW_NOTE_DEFAULT_FOLDER_RUNGS, 'default'] as const),
	loopSubfields: Object.freeze([
		'index',
		'index0',
		'rindex',
		'rindex0',
		'first',
		'last',
		'length',
		'name',
		'prev',
		'next',
		'parentloop',
	]),
	platformSubfields: Object.freeze([
		'isDesktop',
		'isMobile',
		'isDesktopApp',
		'isMobileApp',
		'isIosApp',
		'isAndroidApp',
		'isPhone',
		'isTablet',
		'isMacOS',
		'isWin',
		'isLinux',
		'isSafari',
	] as const),
	dropSubfields: Object.freeze({
		uncertainAndInterval: Object.freeze([
			'mean',
			'p5',
			'p10',
			'p25',
			'p50',
			'p75',
			'p80',
			'p90',
			'p95',
			'low',
			'high',
			'spread',
			'min',
			'max',
			'start',
			'end',
			'duration',
			'width',
			'true',
			'match',
			'false',
			'early',
			'late',
			'both',
		]),
		groupByBucket: Object.freeze(['name', 'items', 'size', 'groups'] as const),
		treeNode: Object.freeze(['item', 'children', 'depth', 'size'] as const),
		driverRow: Object.freeze([
			'driver',
			'link',
			'share',
			'rho',
			'lowOutcome',
			'highOutcome',
			'swing',
			'evppi',
			'polarity',
			'items',
		] as const),
	}),
});

/**
 * Returns the canonical frozen `@core` `CompletionRegistry`.
 */
export function getCompletionRegistry(): CompletionRegistryCatalog {
	return REGISTRY;
}
