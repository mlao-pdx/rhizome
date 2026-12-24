import type {
	BacklinkRef,
	MentionRef,
	NormalizedBlock,
	NormalizedDocument,
	NormalizedHeading,
	NormalizedLink,
	NormalizedTask,
	ObsidianPropertyType,
} from './types';

export type FileScalarFieldName =
	| 'path'
	| 'parent'
	| 'name'
	| 'basename'
	| 'extension'
	| 'created'
	| 'modified'
	| 'size'
	| 'nnOrder';

export type ProseFieldName = 'words' | 'sentences' | 'paragraphs' | 'sentenceWords';

export type StringCollectionName = 'tags' | 'aliases' | 'cssclasses';

export type ObjectCollectionName =
	'headings' | 'tasks' | 'links' | 'embeds' | 'blocks' | 'backlinks' | 'mentions';

export type CollectionSubfieldExprDomain = 'duration' | 'effort' | 'taskPriority' | 'taskBlocked';

export interface CollectionSubfieldMeta {
	readonly name: string;
	readonly propertyType: ObsidianPropertyType;
	readonly nullable: boolean;
	readonly isArray: boolean;
	readonly exprDomain?: CollectionSubfieldExprDomain | undefined;
}

export const FILE_SCALAR_FIELD_TYPES: Readonly<Record<FileScalarFieldName, ObsidianPropertyType>> =
	Object.freeze({
		path: 'text',
		parent: 'text',
		name: 'text',
		basename: 'text',
		extension: 'text',
		created: 'datetime',
		modified: 'datetime',
		size: 'number',
		nnOrder: 'number',
	});

export const PROSE_FIELD_TYPES: Readonly<Record<ProseFieldName, ObsidianPropertyType>> =
	Object.freeze({
		words: 'number',
		sentences: 'number',
		paragraphs: 'number',
		sentenceWords: 'number',
	});

export function isProseFieldName(name: string): name is ProseFieldName {
	return Object.prototype.hasOwnProperty.call(PROSE_FIELD_TYPES, name);
}

export const FILE_TO_PROSE_FIELD_HINTS: Readonly<Record<string, ProseFieldName>> = Object.freeze({
	words: 'words',
	wordcount: 'words',
	sentences: 'sentences',
	sentencecount: 'sentences',
	paragraphs: 'paragraphs',
	paragraphcount: 'paragraphs',
});

export function lookupFileToProseFieldHint(field: string): ProseFieldName | undefined {
	const k = field.toLowerCase();
	return Object.prototype.hasOwnProperty.call(FILE_TO_PROSE_FIELD_HINTS, k)
		? FILE_TO_PROSE_FIELD_HINTS[k]
		: undefined;
}

export const FILE_LEGACY_FIELD_HINTS: Readonly<Record<string, FileScalarFieldName>> = Object.freeze(
	{
		ext: 'extension',
		ctime: 'created',
		mtime: 'modified',
		order: 'nnOrder',
	},
);

export const TASKS_LEGACY_FIELD_HINTS: Readonly<
	Record<string, { readonly dotted: string; readonly correlated: string }>
> = Object.freeze({
	scheduled: {
		dotted: 'Use "tasks.planned" instead of retired "tasks.scheduled".',
		correlated: 'Use "planned" instead of retired "scheduled" inside "tasks { ... }".',
	},
	start: {
		dotted: 'Use "tasks.planned" or "tasks.started" instead of retired "tasks.start".',
		correlated: 'Use "planned" or "started" instead of retired "start" inside "tasks { ... }".',
	},
	repeat: {
		dotted: 'Use "tasks.recurrence" instead of retired "tasks.repeat".',
		correlated: 'Use "recurrence" instead of retired "repeat" inside "tasks { ... }".',
	},
	completed: {
		dotted: 'Use "tasks.done" (boolean) or "tasks.ended" (date) instead of retired "tasks.completed".',
		correlated:
			'Use "done" (boolean) or "ended" (date) instead of retired "completed" inside "tasks { ... }".',
	},
});

export const SINGULAR_COLLECTION_HINTS: Readonly<Record<string, string>> = Object.freeze({
	tag: 'tags',
	alias: 'aliases',
	cssclass: 'cssclasses',
	heading: 'headings',
	task: 'tasks',
	link: 'links',
	embed: 'embeds',
	block: 'blocks',
	backlink: 'backlinks',
	mention: 'mentions',
});

export function resolveUnknownCollectionFieldHint(
	collection: ObjectCollectionName,
	field: string,
): string {
	if (collection === 'mentions') {
		return 'Unlinked mentions are location-free and only expose "mentions.path" (use "backlinks.count" or "backlinks.origin" for resolved links).';
	}
	const legacy =
		collection === 'tasks' ? TASKS_LEGACY_FIELD_HINTS[field.toLowerCase()] : undefined;
	return legacy
		? legacy.dotted
		: `Supported "${collection}" fields: ${Object.keys(OBJECT_COLLECTION_SCHEMAS[collection]).join(', ')}.`;
}

export function resolveUnknownCorrelatedFieldDiagnostic(
	collection: ObjectCollectionName,
	field: string,
	isScalarOperand: boolean,
): { readonly code: 'ERROR_UNKNOWN_FIELD' | 'SYNTAX_ERROR'; readonly hint: string } {
	if (collection === 'mentions' && !isScalarOperand) {
		return {
			code: 'ERROR_UNKNOWN_FIELD',
			hint: 'Unlinked mentions are location-free and only expose "path" inside "mentions { ... }" (or "mentions.path").',
		};
	}
	const legacy =
		collection === 'tasks' ? TASKS_LEGACY_FIELD_HINTS[field.toLowerCase()] : undefined;
	if (legacy !== undefined) {
		return { code: 'ERROR_UNKNOWN_FIELD', hint: legacy.correlated };
	}
	const keys = Object.keys(OBJECT_COLLECTION_SCHEMAS[collection]).join(', ');
	return isScalarOperand
		? {
				code: 'SYNTAX_ERROR',
				hint: `Wrap string literals in quotes (e.g. "${field}"), or use a "${collection}" field: ${keys}.`,
			}
		: { code: 'ERROR_UNKNOWN_FIELD', hint: `Supported "${collection}" fields: ${keys}.` };
}

export function isFileScalarFieldName(name: string): name is FileScalarFieldName {
	return Object.prototype.hasOwnProperty.call(FILE_SCALAR_FIELD_TYPES, name);
}

export const STRING_COLLECTION_SET: ReadonlySet<StringCollectionName> = new Set([
	'tags',
	'aliases',
	'cssclasses',
]);

export function isStringCollectionName(name: string): name is StringCollectionName {
	return (STRING_COLLECTION_SET as ReadonlySet<string>).has(name);
}

const HEADINGS_FIELDS = Object.freeze({
	text: { name: 'text', propertyType: 'text', nullable: false, isArray: false },
	level: { name: 'level', propertyType: 'number', nullable: false, isArray: false },
	origin: { name: 'origin', propertyType: 'text', nullable: false, isArray: false },
} satisfies Record<keyof NormalizedHeading, CollectionSubfieldMeta>);

export const TASKS_FIELDS = Object.freeze({
	text: { name: 'text', propertyType: 'text', nullable: false, isArray: false },
	status: { name: 'status', propertyType: 'text', nullable: false, isArray: false },
	symbol: { name: 'symbol', propertyType: 'text', nullable: false, isArray: false },
	done: { name: 'done', propertyType: 'checkbox', nullable: false, isArray: false },
	cancelled: { name: 'cancelled', propertyType: 'checkbox', nullable: false, isArray: false },
	priority: {
		name: 'priority',
		propertyType: 'text',
		nullable: false,
		isArray: false,
		exprDomain: 'taskPriority',
	},
	planned: { name: 'planned', propertyType: 'date', nullable: true, isArray: false },
	started: { name: 'started', propertyType: 'date', nullable: true, isArray: false },
	due: { name: 'due', propertyType: 'date', nullable: true, isArray: false },
	ended: { name: 'ended', propertyType: 'date', nullable: true, isArray: false },
	duration: {
		name: 'duration',
		propertyType: 'number',
		nullable: true,
		isArray: false,
		exprDomain: 'duration',
	},
	effort: {
		name: 'effort',
		propertyType: 'number',
		nullable: true,
		isArray: false,
		exprDomain: 'effort',
	},
	recurrence: { name: 'recurrence', propertyType: 'text', nullable: true, isArray: false },
	created: { name: 'created', propertyType: 'date', nullable: true, isArray: false },
	modified: { name: 'modified', propertyType: 'date', nullable: true, isArray: false },
	id: { name: 'id', propertyType: 'text', nullable: true, isArray: false },
	dependsOn: { name: 'dependsOn', propertyType: 'multitext', nullable: false, isArray: true },
	blocked: {
		name: 'blocked',
		propertyType: 'checkbox',
		nullable: false,
		isArray: false,
		exprDomain: 'taskBlocked',
	},
	tags: { name: 'tags', propertyType: 'multitext', nullable: false, isArray: true },
	origin: { name: 'origin', propertyType: 'text', nullable: false, isArray: false },
} satisfies Record<keyof NormalizedTask, CollectionSubfieldMeta>);

const LINKS_FIELDS = Object.freeze({
	target: { name: 'target', propertyType: 'text', nullable: false, isArray: false },
	path: { name: 'path', propertyType: 'text', nullable: true, isArray: false },
	subpath: { name: 'subpath', propertyType: 'text', nullable: false, isArray: false },
	label: { name: 'label', propertyType: 'text', nullable: true, isArray: false },
	source: { name: 'source', propertyType: 'text', nullable: false, isArray: false },
	property: { name: 'property', propertyType: 'text', nullable: true, isArray: false },
	origin: { name: 'origin', propertyType: 'text', nullable: false, isArray: false },
} satisfies Record<keyof NormalizedLink, CollectionSubfieldMeta>);

const BLOCKS_FIELDS = Object.freeze({
	id: { name: 'id', propertyType: 'text', nullable: false, isArray: false },
	origin: { name: 'origin', propertyType: 'text', nullable: false, isArray: false },
} satisfies Record<keyof NormalizedBlock, CollectionSubfieldMeta>);

const BACKLINKS_FIELDS = Object.freeze({
	path: { name: 'path', propertyType: 'text', nullable: false, isArray: false },
	count: { name: 'count', propertyType: 'number', nullable: false, isArray: false },
	origin: { name: 'origin', propertyType: 'text', nullable: false, isArray: false },
} satisfies Record<keyof BacklinkRef, CollectionSubfieldMeta>);

const MENTIONS_FIELDS = Object.freeze({
	path: { name: 'path', propertyType: 'text', nullable: false, isArray: false },
} satisfies Record<keyof MentionRef, CollectionSubfieldMeta>);

export const OBJECT_COLLECTION_SCHEMAS: Readonly<
	Record<ObjectCollectionName, Readonly<Record<string, CollectionSubfieldMeta>>>
> = Object.freeze({
	headings: HEADINGS_FIELDS,
	tasks: TASKS_FIELDS,
	links: LINKS_FIELDS,
	embeds: LINKS_FIELDS,
	blocks: BLOCKS_FIELDS,
	backlinks: BACKLINKS_FIELDS,
	mentions: MENTIONS_FIELDS,
});

export function isObjectCollectionName(name: string): name is ObjectCollectionName {
	return Object.prototype.hasOwnProperty.call(OBJECT_COLLECTION_SCHEMAS, name);
}

export function getObjectCollectionItems(
	doc: NormalizedDocument,
	collection: ObjectCollectionName,
	getBacklinks?: () => readonly BacklinkRef[],
	getMentions?: () => readonly MentionRef[],
): readonly Record<string, unknown>[] {
	switch (collection) {
		case 'headings':
			return doc.headings as unknown as readonly Record<string, unknown>[];
		case 'tasks':
			return doc.tasks as unknown as readonly Record<string, unknown>[];
		case 'links':
			return doc.links as unknown as readonly Record<string, unknown>[];
		case 'embeds':
			return doc.embeds as unknown as readonly Record<string, unknown>[];
		case 'blocks':
			return doc.blocks as unknown as readonly Record<string, unknown>[];
		case 'backlinks':
			return (getBacklinks
				? getBacklinks()
				: (doc.backlinks ?? [])) as unknown as readonly Record<string, unknown>[];
		case 'mentions':
			return (getMentions
				? getMentions()
				: (doc.mentions ?? [])) as unknown as readonly Record<string, unknown>[];
	}
}

/** Suggests the Liquid-harmonized replacement for retired colon-scope names. */
export const LEGACY_SCOPE_MIGRATION_HINTS: Readonly<Record<string, string>> = Object.freeze({
	tag: 'Use "#tag" for hierarchical tag matching or \'tags contains "tag"\' for exact tag membership.',
	tags: 'Use "#tag" for hierarchical tag matching or \'tags contains "tag"\' for exact tag membership.',
	file: 'Use \'file.basename contains "..."\' or \'file.name == "..."\'.',
	path: 'Use \'file.path contains "..."\' or \'file.parent == "..."\'.',
	folder: 'Use \'file.parent == "..."\' or \'file.path contains "..."\'.',
	ext: 'Use \'file.extension == "md"\'.',
	extension: 'Use \'file.extension == "md"\'.',
	alias: 'Use \'aliases contains "..."\' or \'aliases == "..."\'.',
	aliases: 'Use \'aliases contains "..."\' or \'aliases == "..."\'.',
	heading:
		'Use \'headings.text contains "..."\' or \'headings { level == 2 and text contains "..." }\'.',
	headings:
		'Use \'headings.text contains "..."\' or \'headings { level == 2 and text contains "..." }\'.',
	section: 'Use \'headings.text contains "..."\'.',
	link: "Use 'links -> { ... }' or 'links.target contains \"...\"'.",
	links: "Use 'links -> { ... }' or 'links.target contains \"...\"'.",
	outlink: "Use 'links -> { ... }' or 'links.target contains \"...\"'.",
	embed: "Use 'embeds -> { ... }' or 'embeds.target contains \"...\"'.",
	embeds: "Use 'embeds -> { ... }' or 'embeds.target contains \"...\"'.",
	backlink: "Use 'backlinks -> { ... }' or 'backlinks.path contains \"...\"'.",
	backlinks: "Use 'backlinks -> { ... }' or 'backlinks.path contains \"...\"'.",
	mention: "Use 'mentions <- this', 'mentions -> this', or 'mentions.path contains \"...\"'.",
	mentions: "Use 'mentions <- this', 'mentions -> this', or 'mentions.path contains \"...\"'.",
	inlink: "Use 'backlinks -> { ... }'.",
	block: 'Use \'blocks.id == "block-id"\'.',
	blocks: 'Use \'blocks.id == "block-id"\'.',
	task: 'Use \'tasks { status == "todo" and text contains "..." }\' or \'tasks.text contains "..."\'.',
	tasks: 'Use \'tasks { status == "todo" and text contains "..." }\' or \'tasks.text contains "..."\'.',
	'task-todo': 'Use \'tasks { status == "todo" and text contains "..." }\'.',
	'task-done': 'Use \'tasks { status == "done" and text contains "..." }\'.',
	cssclass: 'Use \'cssclasses contains "..."\'.',
	cssclasses: 'Use \'cssclasses contains "..."\'.',
});
