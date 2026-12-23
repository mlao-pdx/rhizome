const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export type NnFolderAlphaOrder = 'alpha-asc' | 'alpha-desc';
export type NnNoteSortOption =
	| 'modified-desc'
	| 'modified-asc'
	| 'created-desc'
	| 'created-asc'
	| 'title-asc'
	| 'title-desc'
	| 'filename-asc'
	| 'filename-desc'
	| 'property-asc'
	| 'property-desc';
export type NnSecondarySort = 'title' | 'filename' | 'created' | 'modified';

export interface ResolvedFolderSortRule {
	readonly option: NnNoteSortOption;
	readonly propertyKey: string;
}

export interface NormalizedNnSettings {
	readonly folderChildOrder: Readonly<Record<string, readonly string[]>>;
	readonly legacyRootFolderOrder: readonly string[];
	readonly folderSortOrder: NnFolderAlphaOrder;
	readonly folderTreeSortOverrides: Readonly<Record<string, NnFolderAlphaOrder>>;
	readonly defaultFolderSort: NnNoteSortOption;
	readonly defaultPropertyKey: string;
	readonly manualSortPropertyKey: string;
	readonly propertySortSecondary: NnSecondarySort;
	readonly folderSortOverrides: Readonly<Record<string, ResolvedFolderSortRule>>;
	readonly enableFolderNotes: boolean;
	readonly folderNoteIsMarkdown: boolean;
	readonly folderNotePattern: string;
	readonly useFrontmatterMetadata: boolean;
	readonly frontmatterNameFields: readonly string[];
	readonly frontmatterCreatedFields: readonly string[];
	readonly frontmatterModifiedFields: readonly string[];
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
	return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function isNoteSortOption(val: unknown): val is NnNoteSortOption {
	return (
		val === 'modified-desc' ||
		val === 'modified-asc' ||
		val === 'created-desc' ||
		val === 'created-asc' ||
		val === 'title-asc' ||
		val === 'title-desc' ||
		val === 'filename-asc' ||
		val === 'filename-desc' ||
		val === 'property-asc' ||
		val === 'property-desc'
	);
}

function splitFieldList(raw: unknown): readonly string[] {
	if (typeof raw !== 'string' || raw.trim().length === 0) return [];
	return raw
		.split(',')
		.map((s) => s.trim())
		.filter((s) => s.length > 0);
}

export function parseNnSettings(raw: Record<string, unknown>): NormalizedNnSettings {
	const folderChildOrder = Object.create(null) as Record<string, readonly string[]>;
	const rawChildMap = isPlainRecord(raw['folderChildOrder'])
		? raw['folderChildOrder']
		: isPlainRecord(raw['folderChildOrders'])
			? raw['folderChildOrders']
			: null;
	if (rawChildMap) {
		for (const [k, v] of Object.entries(rawChildMap)) {
			if (FORBIDDEN_KEYS.has(k) || !Array.isArray(v)) continue;
			folderChildOrder[k] = v.filter((item): item is string => typeof item === 'string');
		}
	}
	const legacyRootFolderOrder = Array.isArray(raw['rootFolderOrder'])
		? raw['rootFolderOrder'].filter((item): item is string => typeof item === 'string')
		: [];

	const folderTreeSortOverrides = Object.create(null) as Record<string, NnFolderAlphaOrder>;
	for (const keyName of ['childSortOrderOverrides', 'folderTreeSortOverrides'] as const) {
		const mapCandidate = raw[keyName];
		if (!isPlainRecord(mapCandidate)) continue;
		for (const [k, v] of Object.entries(mapCandidate)) {
			if (FORBIDDEN_KEYS.has(k)) continue;
			if (v === 'alpha-asc' || v === 'alpha-desc') folderTreeSortOverrides[k] = v;
		}
	}

	const manualSortPropertyKey =
		typeof raw['manualSortPropertyKey'] === 'string' &&
		raw['manualSortPropertyKey'].trim().length > 0
			? raw['manualSortPropertyKey'].trim()
			: 'sort_index';
	const defaultPropertyKey =
		(typeof raw['defaultFolderSortPropertyKey'] === 'string' &&
			raw['defaultFolderSortPropertyKey'].trim()) ||
		(typeof raw['propertySortKey'] === 'string' && raw['propertySortKey'].trim()) ||
		manualSortPropertyKey;

	const folderSortOverrides = Object.create(null) as Record<string, ResolvedFolderSortRule>;
	if (isPlainRecord(raw['folderSortOverrides'])) {
		for (const [k, v] of Object.entries(raw['folderSortOverrides'])) {
			if (FORBIDDEN_KEYS.has(k)) continue;
			if (isNoteSortOption(v)) {
				folderSortOverrides[k] = { option: v, propertyKey: defaultPropertyKey };
			} else if (isPlainRecord(v) && isNoteSortOption(v['option'])) {
				const pk =
					typeof v['propertyKey'] === 'string' && v['propertyKey'].trim().length > 0
						? v['propertyKey'].trim()
						: defaultPropertyKey;
				folderSortOverrides[k] = { option: v['option'], propertyKey: pk };
			}
		}
	}

	const rawNoteType =
		typeof raw['folderNoteType'] === 'string' ? raw['folderNoteType'].trim().toLowerCase() : '';
	const folderNoteIsMarkdown =
		rawNoteType === '' ||
		rawNoteType === 'markdown' ||
		rawNoteType === 'md' ||
		rawNoteType === 'ask';

	const folderNotePattern =
		(typeof raw['folderNoteNamePattern'] === 'string' && raw['folderNoteNamePattern'].trim()) ||
		(typeof raw['folderNoteName'] === 'string' && raw['folderNoteName'].trim()) ||
		'{{folder}}';

	const sec = raw['propertySortSecondary'];
	const propertySortSecondary: NnSecondarySort =
		sec === 'filename' || sec === 'created' || sec === 'modified' ? sec : 'title';

	return {
		folderChildOrder,
		legacyRootFolderOrder,
		folderSortOrder: raw['folderSortOrder'] === 'alpha-desc' ? 'alpha-desc' : 'alpha-asc',
		folderTreeSortOverrides,
		defaultFolderSort: isNoteSortOption(raw['defaultFolderSort'])
			? raw['defaultFolderSort']
			: 'modified-desc',
		defaultPropertyKey,
		manualSortPropertyKey,
		propertySortSecondary,
		folderSortOverrides,
		enableFolderNotes: raw['enableFolderNotes'] === true,
		folderNoteIsMarkdown,
		folderNotePattern,
		useFrontmatterMetadata: raw['useFrontmatterMetadata'] === true,
		frontmatterNameFields: splitFieldList(raw['frontmatterNameField']),
		frontmatterCreatedFields: splitFieldList(raw['frontmatterCreatedField']),
		frontmatterModifiedFields: splitFieldList(raw['frontmatterModifiedField']),
	};
}
