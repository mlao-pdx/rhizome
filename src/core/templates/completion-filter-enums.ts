import { ALLOWED_DIST_DOMAINS, ALLOWED_DIST_DURATION_UNITS } from '@core/uncertain';
import type { CompletionEnumValueMeta } from './completion-registry';
import { HIGHLIGHT_COLOR_EMOJIS, HIGHLIGHT_COLOR_TOKENS } from './formatting-pass1-validators';
import { QUOTES_PRESETS } from './typography-config';

function enumItems(
	values: readonly string[],
	unquoted = false,
): readonly CompletionEnumValueMeta[] {
	return Object.freeze(
		values.map((value) => Object.freeze(unquoted ? { value, unquoted: true } : { value })),
	);
}

export const TARGET_MD_MODE_ENUMS: readonly CompletionEnumValueMeta[] = enumItems([
	'create',
	'if_missing',
	'prepend',
	'append',
]);

export const CALLOUT_FOLD_ENUMS: readonly CompletionEnumValueMeta[] = enumItems(['open', 'closed']);

export const NUMBER_STYLE_ENUMS: readonly CompletionEnumValueMeta[] = enumItems([
	'decimal',
	'percent',
	'compact',
]);

export const NUMBER_SIGN_ENUMS: readonly CompletionEnumValueMeta[] = enumItems(['auto', 'always']);

export const TRIM_SIDE_ENUMS: readonly CompletionEnumValueMeta[] = enumItems(['left', 'right']);

export const REPLACE_AT_ENUMS: readonly CompletionEnumValueMeta[] = enumItems(['first', 'last']);

export const TRUNCATE_BY_ENUMS: readonly CompletionEnumValueMeta[] = enumItems(['words', 'chars']);

export const URI_MODE_ENUMS: readonly CompletionEnumValueMeta[] = enumItems(['component', 'full']);

export const DATE_PRESET_ENUMS: readonly CompletionEnumValueMeta[] = enumItems([
	'iso',
	'short',
	'medium',
	'long',
	'full',
]);

export const DURATION_STYLE_ENUMS: readonly CompletionEnumValueMeta[] = enumItems([
	'compact',
	'short',
	'long',
	'digital',
]);

export const LIST_MARKERS_ENUMS: readonly CompletionEnumValueMeta[] = enumItems([
	'-',
	'1.',
	'- [ ]',
	'- [x]',
	'...',
]);

export const HIGHLIGHT_COLOR_ENUMS: readonly CompletionEnumValueMeta[] = Object.freeze(
	HIGHLIGHT_COLOR_TOKENS.map((token) =>
		Object.freeze({
			value: token,
			emojiIcon: HIGHLIGHT_COLOR_EMOJIS[token],
		}),
	),
);

export const TYPOGRAPHY_QUOTES_ENUMS: readonly CompletionEnumValueMeta[] = enumItems(
	Object.keys(QUOTES_PRESETS),
);

export const TYPOGRAPHY_ELLIPSIS_ENUMS: readonly CompletionEnumValueMeta[] = enumItems([
	'cmos',
	'unicode',
	'ascii',
	'none',
]);

export const TYPOGRAPHY_DASHES_ENUMS: readonly CompletionEnumValueMeta[] = enumItems([
	'cmos',
	'spaced-em',
	'endash',
	'none',
]);

export const DRIVERS_GOAL_ENUMS: readonly CompletionEnumValueMeta[] = enumItems(['max', 'min']);

export const DIST_DOMAIN_ENUMS: readonly CompletionEnumValueMeta[] = enumItems([
	...ALLOWED_DIST_DOMAINS,
]);

export const FAN_DOMAIN_ENUMS: readonly CompletionEnumValueMeta[] = enumItems([
	'number',
	'percent',
	'duration',
	'date',
	'datetime',
]);

export const DIST_UNIT_ENUMS: readonly CompletionEnumValueMeta[] = enumItems([
	...ALLOWED_DIST_DURATION_UNITS,
]);

/**
 * The 18 `| content` `exclude:` rules (`13` boolean keywords + `4` prefix templates + `/regex/`).
 */
export const CONTENT_EXCLUDE_ENUMS: readonly CompletionEnumValueMeta[] = Object.freeze([
	...enumItems([
		'title',
		'#Heading',
		'^block-id',
		'blockids',
		'comments',
		'properties',
		'codeblocks',
		'```lang',
		'callouts',
		'[!note]',
		'embeds',
		'links',
		'tags',
		'tasks',
		'footnotes',
		'tables',
		'highlights',
	]),
	Object.freeze({
		value: '//',
		unquoted: true,
		summary: 'Exclude lines matching /regex/',
	}),
]);

export const BOOLEAN_LITERAL_ENUMS: readonly CompletionEnumValueMeta[] = enumItems(
	['true', 'false'],
	true,
);
