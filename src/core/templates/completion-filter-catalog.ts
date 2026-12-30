import {
	BOOLEAN_LITERAL_ENUMS,
	NUMBER_SIGN_ENUMS,
	NUMBER_STYLE_ENUMS,
} from './completion-filter-enums';
import { OUTPUT_AND_TEXT_FILTER_SEEDS } from './completion-filter-catalog-output';
import type {
	AsBindingRule,
	CompletionEnumValueMeta,
	CompletionFilterMeta,
} from './completion-registry';
import { REDUCER_KIND_SET } from './reducer-specs';

export interface FilterSeed {
	readonly name: string;
	readonly signature: string;
	readonly summary: string;
	readonly isAsync?: boolean;
	readonly isBlockLevel?: boolean;
	readonly disallowedInExport?: boolean;
	readonly isSyncItemClosure?: boolean;
	readonly isShaping?: boolean;
	readonly isTerminalRenderer?: boolean;
	readonly namedOptions?: readonly string[];
	readonly repeatableNamedOptions?: readonly string[];
	readonly supportsDirectionModifiers?: boolean;
	readonly asBindingRule?: AsBindingRule;
	readonly optionEnums?: Readonly<Record<string, readonly CompletionEnumValueMeta[]>>;
	readonly positionalEnums?: Readonly<Record<number, readonly CompletionEnumValueMeta[]>>;
}

const REDUCER_KEYS: readonly string[] = Object.freeze([...REDUCER_KIND_SET]);

function mkFilter(seed: FilterSeed): CompletionFilterMeta {
	return Object.freeze({
		name: seed.name,
		signature: seed.signature,
		summary: seed.summary,
		isAsync: seed.isAsync ?? false,
		isBlockLevel: seed.isBlockLevel ?? false,
		disallowedInExport: seed.disallowedInExport ?? false,
		isSyncItemClosure: seed.isSyncItemClosure ?? false,
		isShaping: seed.isShaping ?? false,
		isTerminalRenderer: seed.isTerminalRenderer ?? false,
		namedOptions: seed.namedOptions ?? Object.freeze([]),
		repeatableNamedOptions: seed.repeatableNamedOptions ?? Object.freeze([]),
		supportsDirectionModifiers: seed.supportsDirectionModifiers ?? false,
		asBindingRule: seed.asBindingRule ?? 'none',
		...(seed.optionEnums ? { optionEnums: seed.optionEnums } : {}),
		...(seed.positionalEnums ? { positionalEnums: seed.positionalEnums } : {}),
	});
}

const COLLECTION_AND_MATH_FILTER_SEEDS: readonly FilterSeed[] = [
	{
		name: 'where',
		signature: 'where: <PredicateExpr>',
		summary: 'Keep items matching predicate',
		isSyncItemClosure: true,
	},
	{
		name: 'reject',
		signature: 'reject: <PredicateExpr>',
		summary: 'Drop items matching predicate',
		isSyncItemClosure: true,
	},
	{
		name: 'has',
		signature: 'has: <PredicateExpr>',
		summary: 'True when any item matches predicate',
		isSyncItemClosure: true,
	},
	{
		name: 'choose',
		signature: 'choose: <WhenTrueExpr>, <WhenFalseExpr>',
		summary: 'Scenario-wise conditional choice',
	},
	{
		name: 'map',
		signature: 'map: <Expr>',
		summary: 'Project each item to a value',
		isSyncItemClosure: true,
	},
	{
		name: 'pick',
		signature: 'pick: <Expr> [as <VarPath>], ...',
		summary: 'Project named fields into records',
		isSyncItemClosure: true,
		isShaping: true,
		asBindingRule: 'all-positional',
	},
	{ name: 'flatten', signature: 'flatten [: <DepthExpr>]', summary: 'Flatten nested arrays' },
	{
		name: 'group',
		signature: 'group: <KeyExpr>, ... [, sum: ...]',
		summary: 'Group items into buckets with optional rollups',
		isSyncItemClosure: true,
		isShaping: true,
		repeatableNamedOptions: REDUCER_KEYS,
		asBindingRule: 'named-reducers',
	},
	{
		name: 'pivot',
		signature: 'pivot: <RowExpr> [as <VarPath>], <ColExpr>',
		summary: 'Cross-tabulate rows and columns',
		isSyncItemClosure: true,
		isShaping: true,
		namedOptions: Object.freeze(['sum', 'count', 'avg', 'min', 'max', 'value', 'empty']),
		asBindingRule: 'first-positional',
	},
	{ name: 'window', signature: 'window', summary: 'Pin @prev and @next sequence neighbors' },
	{
		name: 'sort',
		signature: 'sort [: <Expr> [asc|desc], ...] [, exact: <Bool>]',
		summary: 'Stable multi-key sort (NULLS LAST)',
		isSyncItemClosure: true,
		namedOptions: Object.freeze(['exact']),
		supportsDirectionModifiers: true,
		optionEnums: Object.freeze({ exact: BOOLEAN_LITERAL_ENUMS }),
	},
	{
		name: 'unique',
		signature: 'unique [: <Expr>]',
		summary: 'Deduplicate items in first-seen order',
		isSyncItemClosure: true,
	},
	{
		name: 'default',
		signature: 'default: <Expr> [, allowFalse: <Bool>]',
		summary: 'Fallback value when input is empty or null',
		namedOptions: Object.freeze(['allowFalse']),
		optionEnums: Object.freeze({ allowFalse: BOOLEAN_LITERAL_ENUMS }),
	},
	{ name: 'size', signature: 'size', summary: 'Element, character, or key count' },
	{ name: 'first', signature: 'first', summary: 'First item or character' },
	{ name: 'last', signature: 'last', summary: 'Last item or character' },
	{ name: 'reverse', signature: 'reverse', summary: 'Reverse sequence order' },
	{ name: 'slice', signature: 'slice: <Start> [, <Length>]', summary: 'Extract a subsequence' },
	{ name: 'concat', signature: 'concat: <ArrayExpr>', summary: 'Concatenate two sequences' },
	{
		name: 'targets',
		signature: 'targets [: <PropertyExpr>]',
		summary: 'Extract deduplicated target paths',
	},
	{
		name: 'lookup',
		signature: 'lookup: <OtherExpr>, <LocalKeyExpr> [as <VarPath>] [, by: <Expr>]',
		summary: 'Join records against another collection',
		namedOptions: Object.freeze(['by']),
		asBindingRule: 'second-positional',
	},
	{
		name: 'tree',
		signature: 'tree: <ParentExpr> [, roots: <Expr>, id: <Expr>]',
		summary: 'Build cycle-safe parent/child hierarchy',
		isShaping: true,
		namedOptions: Object.freeze(['roots', 'id']),
	},
	{
		name: 'inside',
		signature: 'inside: <ContainersExpr> [as <VarPath>, direct: true]',
		summary: 'Filter or enrich items enclosed by containers',
		namedOptions: Object.freeze(['direct']),
		asBindingRule: 'all-positional',
		optionEnums: Object.freeze({ direct: BOOLEAN_LITERAL_ENUMS }),
	},
	{
		name: 'encloses',
		signature: 'encloses: <ItemsExpr> [as <VarPath>, direct: true]',
		summary: 'Filter or enrich containers enclosing items',
		namedOptions: Object.freeze(['direct']),
		asBindingRule: 'all-positional',
		optionEnums: Object.freeze({ direct: BOOLEAN_LITERAL_ENUMS }),
	},
	{ name: 'path', signature: 'path', summary: 'Extract vault file path' },
	{ name: 'parent', signature: 'parent', summary: 'Extract parent folder path' },
	{ name: 'basename', signature: 'basename', summary: 'Extract filename without extension' },
	{
		name: 'wikilink',
		signature: 'wikilink [: <LabelExpr>, subpath: <Expr>]',
		summary: 'Format Obsidian [[wikilink]]',
		namedOptions: Object.freeze(['subpath']),
	},
	{
		name: 'embed',
		signature: 'embed [: subpath: <Expr>, size: <Expr>, page: <Expr>, alt: <Expr>]',
		summary: 'Format Obsidian ![[embed]]',
		namedOptions: Object.freeze(['subpath', 'size', 'page', 'alt']),
	},
	{
		name: 'round',
		signature: 'round [: <PrecisionExpr>]',
		summary: 'Round number to decimal precision',
	},
	{ name: 'floor', signature: 'floor', summary: 'Round number down' },
	{ name: 'ceil', signature: 'ceil', summary: 'Round number up' },
	{ name: 'abs', signature: 'abs', summary: 'Absolute value' },
	{
		name: 'clamp',
		signature: 'clamp: [min: <Expr>] [, max: <Expr>]',
		summary: 'Clamp number within bounds',
		namedOptions: Object.freeze(['min', 'max']),
	},
	{
		name: 'number',
		signature: 'number [: <Decimals>, style: ..., currency: ..., sign: ...]',
		summary: 'Format number with locale grouping, percent, or currency',
		namedOptions: Object.freeze(['style', 'currency', 'sign']),
		optionEnums: Object.freeze({ style: NUMBER_STYLE_ENUMS, sign: NUMBER_SIGN_ENUMS }),
	},
	{
		name: 'sum',
		signature: 'sum [: <Expr>]',
		summary: 'Sum numbers, durations, or uncertain ranges',
	},
	{ name: 'avg', signature: 'avg [: <Expr>]', summary: 'Arithmetic mean across items' },
	{ name: 'min', signature: 'min [: <Expr>]', summary: 'Minimum value across items' },
	{ name: 'max', signature: 'max [: <Expr>]', summary: 'Maximum value across items' },
	{
		name: 'estimate',
		signature: 'estimate [: <Expr>]',
		summary: 'Small-sample predictive range from observations',
	},
	{
		name: 'spawn',
		signature: 'spawn [: <CountExpr>]',
		summary: 'Spawn independent uncertain outcomes',
	},
	{
		name: 'draw',
		signature: 'draw [: <CountExpr>, replace: <Bool>]',
		summary: 'Draw concrete random sample(s)',
		disallowedInExport: true,
		namedOptions: Object.freeze(['replace']),
		optionEnums: Object.freeze({ replace: BOOLEAN_LITERAL_ENUMS }),
	},
	{
		name: 'cumulative',
		signature: 'cumulative: <Reducer>: <Expr> [as <VarPath>], ...',
		summary: 'Attach running step totals across items',
		isSyncItemClosure: true,
		isShaping: true,
		repeatableNamedOptions: REDUCER_KEYS,
		asBindingRule: 'named-reducers',
	},
];

export const COMPLETION_FILTERS_MAP: Readonly<Record<string, CompletionFilterMeta>> = Object.freeze(
	Object.assign(
		Object.create(null) as Record<string, CompletionFilterMeta>,
		Object.fromEntries(
			[...COLLECTION_AND_MATH_FILTER_SEEDS, ...OUTPUT_AND_TEXT_FILTER_SEEDS].map((seed) => {
				const meta = mkFilter(seed);
				return [meta.name, meta];
			}),
		),
	),
);
