import type {
	BacklinkRef,
	NormalizedBlock,
	NormalizedDocument,
	NormalizedHeading,
	NormalizedLink,
	NormalizedTask,
	ObsidianPropertyType,
} from './types';

export type FileScalarFieldName =
	'path' | 'parent' | 'name' | 'basename' | 'extension' | 'created' | 'modified' | 'size';

export type StringCollectionName = 'tags' | 'aliases' | 'cssclasses';

export type ObjectCollectionName =
	'headings' | 'tasks' | 'links' | 'embeds' | 'blocks' | 'backlinks';

export interface CollectionSubfieldMeta {
	readonly name: string;
	readonly propertyType: ObsidianPropertyType;
	readonly nullable: boolean;
	readonly isArray: boolean;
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
	});

export const FILE_LEGACY_FIELD_HINTS: Readonly<Record<string, FileScalarFieldName>> = Object.freeze(
	{
		ext: 'extension',
		ctime: 'created',
		mtime: 'modified',
	},
);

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

const TASKS_FIELDS = Object.freeze({
	text: { name: 'text', propertyType: 'text', nullable: false, isArray: false },
	status: { name: 'status', propertyType: 'text', nullable: false, isArray: false },
	symbol: { name: 'symbol', propertyType: 'text', nullable: false, isArray: false },
	done: { name: 'done', propertyType: 'checkbox', nullable: false, isArray: false },
	priority: { name: 'priority', propertyType: 'text', nullable: false, isArray: false },
	due: { name: 'due', propertyType: 'date', nullable: true, isArray: false },
	scheduled: { name: 'scheduled', propertyType: 'date', nullable: true, isArray: false },
	start: { name: 'start', propertyType: 'date', nullable: true, isArray: false },
	created: { name: 'created', propertyType: 'date', nullable: true, isArray: false },
	completed: { name: 'completed', propertyType: 'date', nullable: true, isArray: false },
	cancelled: { name: 'cancelled', propertyType: 'date', nullable: true, isArray: false },
	repeat: { name: 'repeat', propertyType: 'text', nullable: true, isArray: false },
	id: { name: 'id', propertyType: 'text', nullable: true, isArray: false },
	dependsOn: { name: 'dependsOn', propertyType: 'multitext', nullable: false, isArray: true },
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

export const OBJECT_COLLECTION_SCHEMAS: Readonly<
	Record<ObjectCollectionName, Readonly<Record<string, CollectionSubfieldMeta>>>
> = Object.freeze({
	headings: HEADINGS_FIELDS,
	tasks: TASKS_FIELDS,
	links: LINKS_FIELDS,
	embeds: LINKS_FIELDS,
	blocks: BLOCKS_FIELDS,
	backlinks: BACKLINKS_FIELDS,
});

export function isObjectCollectionName(name: string): name is ObjectCollectionName {
	return Object.prototype.hasOwnProperty.call(OBJECT_COLLECTION_SCHEMAS, name);
}

export function getObjectCollectionItems(
	doc: NormalizedDocument,
	collection: ObjectCollectionName,
	getBacklinks?: () => readonly BacklinkRef[],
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
