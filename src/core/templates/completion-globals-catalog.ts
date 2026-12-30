import type { CompletionAtGlobalMeta, CompletionContinuationTagMeta } from './completion-registry';

const ALL_EXPR_ZONES = Object.freeze([
	'query-body',
	'template-outer',
	'rhizome-script',
	'inline-lozenge',
] as const);
const INLINE_AND_TEMPLATE_ZONES = Object.freeze([
	'template-outer',
	'rhizome-script',
	'inline-lozenge',
] as const);
const TEMPLATE_ONLY_ZONES = Object.freeze(['template-outer', 'rhizome-script'] as const);

export const COMPLETION_CONTINUATIONS: readonly CompletionContinuationTagMeta[] = Object.freeze([
	Object.freeze({
		name: 'elsif',
		summary: 'Else-if branch condition',
		enclosingTag: 'if',
		outerOnly: false,
		isCloser: false,
	}),
	Object.freeze({
		name: 'else',
		summary: 'Fallback branch',
		enclosingTag: 'if',
		outerOnly: false,
		isCloser: false,
	}),
	Object.freeze({
		name: 'endif',
		summary: 'Close if block',
		enclosingTag: 'if',
		outerOnly: false,
		isCloser: true,
	}),
	Object.freeze({
		name: 'else',
		summary: 'Empty-collection fallback branch',
		enclosingTag: 'for',
		outerOnly: false,
		isCloser: false,
	}),
	Object.freeze({
		name: 'endfor',
		summary: 'Close for loop',
		enclosingTag: 'for',
		outerOnly: false,
		isCloser: true,
	}),
	Object.freeze({
		name: 'endquery',
		summary: 'Close query block',
		enclosingTag: 'query',
		outerOnly: false,
		isCloser: true,
		suppressedInPartialOrLayout: true,
	}),
	Object.freeze({
		name: 'endcapture',
		summary: 'Close capture block',
		enclosingTag: 'capture',
		outerOnly: false,
		isCloser: true,
	}),
	Object.freeze({
		name: 'endheading',
		summary: 'Close heading scope',
		enclosingTag: 'heading',
		outerOnly: false,
		isCloser: true,
	}),
	Object.freeze({
		name: 'endcallout',
		summary: 'Close callout block',
		enclosingTag: 'callout',
		outerOnly: false,
		isCloser: true,
	}),
	Object.freeze({
		name: 'endblock',
		summary: 'Close layout block',
		enclosingTag: 'block',
		outerOnly: false,
		isCloser: true,
	}),
	Object.freeze({
		name: 'endraw',
		summary: 'Close raw block',
		enclosingTag: 'raw',
		outerOnly: true,
		isCloser: true,
	}),
]);

export const COMPLETION_AT_GLOBALS: readonly CompletionAtGlobalMeta[] = Object.freeze([
	Object.freeze({
		name: '@import.',
		summary: 'Read shared vault or rhizome.* export',
		zones: ALL_EXPR_ZONES,
		trailingDotOnInsert: true,
	}),
	Object.freeze({
		name: '@vault',
		summary: 'Current Obsidian vault name',
		zones: INLINE_AND_TEMPLATE_ZONES,
	}),
	Object.freeze({
		name: '@tz',
		summary: 'Active IANA time zone',
		zones: INLINE_AND_TEMPLATE_ZONES,
	}),
	Object.freeze({
		name: '@language',
		summary: 'Active BCP-47 locale tag',
		zones: INLINE_AND_TEMPLATE_ZONES,
	}),
	Object.freeze({
		name: '@platform',
		summary: 'Host device and OS flags',
		zones: INLINE_AND_TEMPLATE_ZONES,
	}),
	Object.freeze({
		name: '@trigger',
		summary: 'Active execution mode ("newNote" | "atCursor" | "dynamicCodeblock")',
		zones: TEMPLATE_ONLY_ZONES,
	}),
	Object.freeze({
		name: '@template',
		summary: 'Source template note metadata and folder ladder',
		zones: TEMPLATE_ONLY_ZONES,
	}),
	Object.freeze({
		name: '@target',
		summary: 'Resolved target note path',
		zones: TEMPLATE_ONLY_ZONES,
	}),
	Object.freeze({
		name: '@frontmatter',
		summary: 'Staged YAML frontmatter snapshot',
		zones: TEMPLATE_ONLY_ZONES,
	}),
	Object.freeze({
		name: '@input',
		summary: 'Collected prompt and suggest inputs',
		zones: TEMPLATE_ONLY_ZONES,
	}),
	Object.freeze({
		name: '@created',
		summary: 'Notes created earlier in multi-block run',
		zones: TEMPLATE_ONLY_ZONES,
	}),
	Object.freeze({
		name: '@active',
		summary: 'Active workspace note in one-time runs',
		zones: TEMPLATE_ONLY_ZONES,
	}),
	Object.freeze({
		name: '@selection',
		summary: 'Primary editor selection text',
		zones: TEMPLATE_ONLY_ZONES,
	}),
	Object.freeze({
		name: '@selections',
		summary: 'All editor selection strings',
		zones: TEMPLATE_ONLY_ZONES,
	}),
	Object.freeze({
		name: '@clipboard',
		summary: 'System clipboard text in one-time runs',
		zones: TEMPLATE_ONLY_ZONES,
	}),
	Object.freeze({
		name: '@loop',
		summary: 'Current for-loop index and neighbor metadata',
		zones: TEMPLATE_ONLY_ZONES,
		requiresForLoop: true,
	}),
	Object.freeze({
		name: '@item',
		summary: 'Current item inside collection filter',
		zones: INLINE_AND_TEMPLATE_ZONES,
		requiresItemClosure: true,
	}),
	Object.freeze({
		name: '@index',
		summary: '0-based item index inside collection filter',
		zones: INLINE_AND_TEMPLATE_ZONES,
		requiresItemClosure: true,
	}),
	Object.freeze({
		name: '@prev',
		summary: 'Previous sequence item after | window',
		zones: INLINE_AND_TEMPLATE_ZONES,
		requiresItemClosure: true,
		boostedAfterWindow: true,
	}),
	Object.freeze({
		name: '@next',
		summary: 'Next sequence item after | window',
		zones: INLINE_AND_TEMPLATE_ZONES,
		requiresItemClosure: true,
		boostedAfterWindow: true,
	}),
]);
