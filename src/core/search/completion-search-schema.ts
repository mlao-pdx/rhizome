import {
	type CollectionSubfieldMeta,
	FILE_SCALAR_FIELD_TYPES,
	type FileScalarFieldName,
	OBJECT_COLLECTION_SCHEMAS,
	type ObjectCollectionName,
	PROSE_FIELD_TYPES,
	type ProseFieldName,
	STRING_COLLECTION_SET,
	type StringCollectionName,
} from './collection-schema';
import {
	ALL_QUERY_COMPARISON_OPERATORS,
	isNullableComparisonOperator,
	type QueryComparisonOperator,
} from './comparison-operator';
import { EPISTEMIC_STATE_KEYWORDS, type EpistemicStateKeyword } from './epistemic-4vl';
import { GRAPH_SCOPE_NAMES } from './graph-arrow-parser';
import { TASK_PRIORITY_RANK } from './normalized-document-types';
import type { DurationUnit } from './temporal-shift';
import type { ObsidianPropertyType } from './types';

/**
 * Metadata describing a closed-world scalar field on `file.*`, `prose.*`, or `prose.paragraphSentences.*`.
 */
export interface CompletionScalarFieldMeta {
	readonly name: string;
	readonly propertyType: ObsidianPropertyType;
	readonly summary: string;
}

/**
 * Metadata describing a Query `search(...)` named keyword option.
 */
export interface CompletionSearchKwargMeta {
	readonly key: 'near' | 'fuzzy';
	readonly summary: string;
	readonly enumValues?: readonly string[] | undefined;
}

/**
 * Metadata describing a Query graph arrow completion template.
 */
export interface CompletionGraphArrowMeta {
	readonly label: string;
	readonly insertText: string;
	readonly cursorBackOffset: number;
	readonly direction: 'outgoing' | 'incoming';
	readonly summary: string;
}

/**
 * Pure `@core/search` schema slice of `CompletionRegistry` (zero `obsidian` or DOM imports).
 */
export interface SearchCompletionSchema {
	readonly relationalOperators: readonly QueryComparisonOperator[];
	readonly keywordOperators: readonly ('in' | 'contains' | 'overlaps' | 'matches')[];
	readonly nullableRelationalOperators: readonly QueryComparisonOperator[];
	readonly epistemicChecks: readonly ('is' | 'is not')[];
	readonly epistemicStatuses: readonly EpistemicStateKeyword[];
	readonly temporalAnchors: readonly string[];
	readonly durationUnits: readonly DurationUnit[];
	readonly fileFields: Readonly<Record<FileScalarFieldName, CompletionScalarFieldMeta>>;
	readonly proseFields: Readonly<Record<ProseFieldName, CompletionScalarFieldMeta>>;
	readonly templateOnlyProseFields: Readonly<
		Record<
			'paragraphSentences',
			{ readonly summary: string; readonly subfields: readonly string[] }
		>
	>;
	readonly noteRootFields: readonly string[];
	readonly locationsSubfields: readonly ('properties' | 'tags' | 'aliases')[];
	readonly stringCollections: readonly StringCollectionName[];
	readonly objectCollections: Readonly<
		Record<ObjectCollectionName, Readonly<Record<string, CollectionSubfieldMeta>>>
	>;
	readonly querySearchKwargs: readonly CompletionSearchKwargMeta[];
	readonly graphScopes: readonly ('links' | 'embeds' | 'backlinks' | 'mentions')[];
	readonly graphArrows: readonly CompletionGraphArrowMeta[];
	readonly queryFieldEnums: Readonly<
		Record<'tasks.status' | 'tasks.priority', readonly string[]>
	>;
	readonly positionMarkerDirectives: readonly ('◊prepend' | '◊append')[];
}

const RELATIONAL_OPERATORS: readonly QueryComparisonOperator[] = ALL_QUERY_COMPARISON_OPERATORS;

const NULLABLE_RELATIONAL_OPERATORS: readonly QueryComparisonOperator[] = Object.freeze(
	RELATIONAL_OPERATORS.filter((op) => isNullableComparisonOperator(op)),
);

const TEMPORAL_ANCHORS: readonly string[] = Object.freeze([
	'@now',
	'@today',
	'@yesterday',
	'@tomorrow',
	'@lastday',
	'@thisday',
	'@nextday',
	'@lastweek',
	'@thisweek',
	'@nextweek',
	'@lastmonth',
	'@thismonth',
	'@nextmonth',
	'@lastquarter',
	'@thisquarter',
	'@nextquarter',
	'@lastyear',
	'@thisyear',
	'@nextyear',
]);

const FILE_FIELD_SUMMARIES: Readonly<Record<FileScalarFieldName, string>> = Object.freeze({
	path: 'Vault-relative file path',
	parent: 'Parent folder path ("" at vault root)',
	name: 'Filename with extension',
	basename: 'Filename without extension',
	extension: 'File extension (e.g. "md")',
	created: 'File creation timestamp',
	modified: 'Last modified timestamp',
	size: 'File size in bytes',
	nnOrder: 'Whole-vault binder / tree order rank',
});

const PROSE_FIELD_SUMMARIES: Readonly<Record<ProseFieldName, string>> = Object.freeze({
	words: 'Prose word count',
	sentences: 'Prose sentence count',
	paragraphs: 'Prose paragraph count',
	sentenceWords: 'Per-sentence word counts',
});

const FILE_FIELDS: Readonly<Record<FileScalarFieldName, CompletionScalarFieldMeta>> = Object.freeze(
	{
		path: Object.freeze({
			name: 'path',
			propertyType: FILE_SCALAR_FIELD_TYPES.path,
			summary: FILE_FIELD_SUMMARIES.path,
		}),
		parent: Object.freeze({
			name: 'parent',
			propertyType: FILE_SCALAR_FIELD_TYPES.parent,
			summary: FILE_FIELD_SUMMARIES.parent,
		}),
		name: Object.freeze({
			name: 'name',
			propertyType: FILE_SCALAR_FIELD_TYPES.name,
			summary: FILE_FIELD_SUMMARIES.name,
		}),
		basename: Object.freeze({
			name: 'basename',
			propertyType: FILE_SCALAR_FIELD_TYPES.basename,
			summary: FILE_FIELD_SUMMARIES.basename,
		}),
		extension: Object.freeze({
			name: 'extension',
			propertyType: FILE_SCALAR_FIELD_TYPES.extension,
			summary: FILE_FIELD_SUMMARIES.extension,
		}),
		created: Object.freeze({
			name: 'created',
			propertyType: FILE_SCALAR_FIELD_TYPES.created,
			summary: FILE_FIELD_SUMMARIES.created,
		}),
		modified: Object.freeze({
			name: 'modified',
			propertyType: FILE_SCALAR_FIELD_TYPES.modified,
			summary: FILE_FIELD_SUMMARIES.modified,
		}),
		size: Object.freeze({
			name: 'size',
			propertyType: FILE_SCALAR_FIELD_TYPES.size,
			summary: FILE_FIELD_SUMMARIES.size,
		}),
		nnOrder: Object.freeze({
			name: 'nnOrder',
			propertyType: FILE_SCALAR_FIELD_TYPES.nnOrder,
			summary: FILE_FIELD_SUMMARIES.nnOrder,
		}),
	},
);

const PROSE_FIELDS: Readonly<Record<ProseFieldName, CompletionScalarFieldMeta>> = Object.freeze({
	words: Object.freeze({
		name: 'words',
		propertyType: PROSE_FIELD_TYPES.words,
		summary: PROSE_FIELD_SUMMARIES.words,
	}),
	sentences: Object.freeze({
		name: 'sentences',
		propertyType: PROSE_FIELD_TYPES.sentences,
		summary: PROSE_FIELD_SUMMARIES.sentences,
	}),
	paragraphs: Object.freeze({
		name: 'paragraphs',
		propertyType: PROSE_FIELD_TYPES.paragraphs,
		summary: PROSE_FIELD_SUMMARIES.paragraphs,
	}),
	sentenceWords: Object.freeze({
		name: 'sentenceWords',
		propertyType: PROSE_FIELD_TYPES.sentenceWords,
		summary: PROSE_FIELD_SUMMARIES.sentenceWords,
	}),
});

const SEARCH_COMPLETION_SCHEMA: SearchCompletionSchema = Object.freeze({
	relationalOperators: RELATIONAL_OPERATORS,
	keywordOperators: Object.freeze(['in', 'contains', 'overlaps', 'matches'] as const),
	nullableRelationalOperators: NULLABLE_RELATIONAL_OPERATORS,
	epistemicChecks: Object.freeze(['is', 'is not'] as const),
	epistemicStatuses: Object.freeze([...EPISTEMIC_STATE_KEYWORDS]),
	temporalAnchors: TEMPORAL_ANCHORS,
	durationUnits: Object.freeze(['d', 'w', 'mo', 'q', 'y', 'h', 'min', 's', 'ms'] as const),
	fileFields: FILE_FIELDS,
	proseFields: PROSE_FIELDS,
	templateOnlyProseFields: Object.freeze({
		paragraphSentences: Object.freeze({
			summary: 'Per-paragraph pacing records ({ words, sentences, sentenceWords })',
			subfields: Object.freeze(['words', 'sentences', 'sentenceWords']),
		}),
	}),
	noteRootFields: Object.freeze([
		'file',
		'prose',
		'properties',
		'tags',
		'aliases',
		'cssclasses',
		'headings',
		'tasks',
		'links',
		'embeds',
		'blocks',
		'backlinks',
		'mentions',
		'locations',
	]),
	locationsSubfields: Object.freeze(['properties', 'tags', 'aliases'] as const),
	stringCollections: Object.freeze([...STRING_COLLECTION_SET]),
	objectCollections: OBJECT_COLLECTION_SCHEMAS,
	querySearchKwargs: Object.freeze([
		Object.freeze({
			key: 'near' as const,
			summary: 'Maximum word distance between search terms',
		}),
		Object.freeze({
			key: 'fuzzy' as const,
			summary: 'Enable typo-tolerant matching',
			enumValues: Object.freeze(['true', 'false']),
		}),
	]),
	graphScopes: GRAPH_SCOPE_NAMES,
	graphArrows: Object.freeze([
		Object.freeze({
			label: '-> { }',
			insertText: '-> {  }',
			cursorBackOffset: 2,
			direction: 'outgoing' as const,
			summary: 'Outgoing 1-hop target filter block',
		}),
		Object.freeze({
			label: '<- { }',
			insertText: '<- {  }',
			cursorBackOffset: 2,
			direction: 'incoming' as const,
			summary: 'Incoming 1-hop source filter block',
		}),
		Object.freeze({
			label: '->*',
			insertText: '->* ',
			cursorBackOffset: 0,
			direction: 'outgoing' as const,
			summary: 'Transitive outgoing graph reachability',
		}),
		Object.freeze({
			label: '<-*',
			insertText: '<-* ',
			cursorBackOffset: 0,
			direction: 'incoming' as const,
			summary: 'Transitive incoming graph reachability',
		}),
		Object.freeze({
			label: '-> this',
			insertText: '-> this',
			cursorBackOffset: 0,
			direction: 'outgoing' as const,
			summary: 'Links pointing to the hosting note',
		}),
		Object.freeze({
			label: '-> query.',
			insertText: '-> query.',
			cursorBackOffset: 0,
			direction: 'outgoing' as const,
			summary: 'Links pointing into an earlier query result set',
		}),
	]),
	queryFieldEnums: Object.freeze({
		'tasks.status': Object.freeze(['todo', 'in_progress', 'done', 'cancelled', 'non_task']),
		'tasks.priority': Object.freeze([...Object.keys(TASK_PRIORITY_RANK)].reverse()),
	}),
	positionMarkerDirectives: Object.freeze(['◊prepend', '◊append'] as const),
});

/**
 * Returns the frozen `@core/search` completion schema catalog.
 */
export function getSearchCompletionSchema(): SearchCompletionSchema {
	return SEARCH_COMPLETION_SCHEMA;
}
