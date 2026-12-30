import { PROMPT_FIELD_TYPES } from '@ports/interactive-input-port';
import {
	BOOLEAN_LITERAL_ENUMS,
	CALLOUT_FOLD_ENUMS,
	TARGET_MD_MODE_ENUMS,
} from './completion-filter-enums';
import type { CompletionTagMeta } from './completion-registry';

function mkTag(
	name: string,
	signature: string,
	summary: string,
	opts: Partial<Omit<CompletionTagMeta, 'name' | 'signature' | 'summary'>> = {},
): readonly [string, CompletionTagMeta] {
	return [
		name,
		Object.freeze({
			name,
			signature,
			summary,
			outerOnly: opts.outerOnly ?? false,
			folderRestriction: opts.folderRestriction ?? 'any',
			topLevelOnly: opts.topLevelOnly ?? false,
			disallowedInLoop: opts.disallowedInLoop ?? false,
			requiresLoop: opts.requiresLoop ?? false,
			requiresPureExportBlock: opts.requiresPureExportBlock ?? false,
			pairedCloser: opts.pairedCloser ?? null,
			namedOptions: opts.namedOptions ?? Object.freeze([]),
			asBindingRule: opts.asBindingRule ?? 'none',
			...(opts.optionEnums ? { optionEnums: opts.optionEnums } : {}),
			...(opts.positionalEnums ? { positionalEnums: opts.positionalEnums } : {}),
			...(opts.statementSkeleton ? { statementSkeleton: opts.statementSkeleton } : {}),
		}),
	];
}

export const COMPLETION_TAGS_MAP: Readonly<Record<string, CompletionTagMeta>> = Object.freeze(
	Object.assign(
		Object.create(null) as Record<string, CompletionTagMeta>,
		Object.fromEntries([
			mkTag(
				'query',
				'query <name> [, cutoff: <Expr>]',
				'Query vault notes into query.<name>',
				{
					folderRestriction: 'outside-partial-layout',
					disallowedInLoop: true,
					pairedCloser: 'endquery',
					namedOptions: Object.freeze(['cutoff']),
				},
			),
			mkTag(
				'export',
				'export <Expr> [as <ExportPath>], ...',
				'Publish shared values to ExportGraph',
				{
					folderRestriction: 'outside-partial-layout',
					topLevelOnly: true,
					disallowedInLoop: true,
					requiresPureExportBlock: true,
					asBindingRule: 'all-positional',
				},
			),
			mkTag(
				'import',
				'import <ExportPath> [as <VarPath>], ...',
				'Read shared values into local variables',
				{
					asBindingRule: 'all-positional',
				},
			),
			mkTag(
				'target',
				'target <PathExpr> [, mode: ..., marker: ...]',
				'Set target note path and edit mode',
				{
					namedOptions: Object.freeze(['mode', 'marker']),
					optionEnums: Object.freeze({ mode: TARGET_MD_MODE_ENUMS }),
				},
			),
			mkTag(
				'frontmatter',
				'frontmatter <Expr> [as <VarPath>], ...',
				'Stage YAML frontmatter properties',
				{
					asBindingRule: 'all-positional',
				},
			),
			mkTag('heading', 'heading <LevelExpr>', 'Scope relative ATX heading depth', {
				pairedCloser: 'endheading',
			}),
			mkTag(
				'callout',
				'callout [<Type> [, <Title>]] [, fold: "open" | "closed"]',
				'Emit an Obsidian callout block',
				{
					pairedCloser: 'endcallout',
					namedOptions: Object.freeze(['fold']),
					optionEnums: Object.freeze({ fold: CALLOUT_FOLD_ENUMS }),
				},
			),
			mkTag(
				'cursor',
				'cursor [<SelectionExpr>]',
				'Place editor cursor or selection after creation',
			),
			mkTag(
				'prompt',
				'prompt <type>: <DefaultExpr> [as <VarPath>], ...',
				'Collect interactive scalar inputs into @input',
				{
					disallowedInLoop: true,
					namedOptions: PROMPT_FIELD_TYPES,
					asBindingRule: 'named-values',
				},
			),
			mkTag(
				'suggest',
				'suggest <CandidatesExpr> [as <VarPath>] [, multiple: <Bool>]',
				'Pick item(s) interactively into @input',
				{
					disallowedInLoop: true,
					namedOptions: Object.freeze(['multiple']),
					optionEnums: Object.freeze({ multiple: BOOLEAN_LITERAL_ENUMS }),
					asBindingRule: 'all-positional',
				},
			),
			mkTag('rhizome', 'rhizome ...', 'Multi-line delimiter-free tag script', {
				outerOnly: true,
			}),
			mkTag('echo', 'echo <FilteredExpr>', 'Evaluate and emit an expression'),
			mkTag('if', 'if <Condition>', 'Conditional branch (supports uncertain splits)', {
				pairedCloser: 'endif',
			}),
			mkTag('for', 'for <item> in <Collection>', 'Iterate array or integer range', {
				pairedCloser: 'endfor',
				statementSkeleton: Object.freeze({ insertText: 'for  in ', cursorOffset: 4 }),
			}),
			mkTag('break', 'break', 'Exit enclosing for loop', { requiresLoop: true }),
			mkTag('continue', 'continue', 'Skip to next for iteration', { requiresLoop: true }),
			mkTag(
				'assign',
				'assign <Expr> [as <VarPath>], ...',
				'Bind local variable or deep path',
				{
					asBindingRule: 'all-positional',
				},
			),
			mkTag(
				'mock',
				'mock <Expr> [as <VarPath>], ...',
				'Declare standalone-preview partial/layout input',
				{
					folderRestriction: 'partial-layout-only',
					asBindingRule: 'all-positional',
				},
			),
			mkTag('capture', 'capture <ident>', 'Capture rendered Markdown block into variable', {
				pairedCloser: 'endcapture',
			}),
			mkTag(
				'render',
				'render "<partial>" [, <Expr> [as <VarPath>], ...]',
				'Render isolated partial from partials/',
				{
					asBindingRule: 'second-plus-positional',
				},
			),
			mkTag(
				'layout',
				'layout "<layout>" [, <Expr> [as <VarPath>], ...]',
				'Wrap template output in a layout from layouts/',
				{
					topLevelOnly: true,
					disallowedInLoop: true,
					asBindingRule: 'second-plus-positional',
				},
			),
			mkTag('block', 'block <name>', 'Define or fill a named layout slot', {
				pairedCloser: 'endblock',
			}),
			mkTag('raw', 'raw', 'Emit verbatim unparsed text', {
				outerOnly: true,
				pairedCloser: 'endraw',
			}),
		]),
	),
);
