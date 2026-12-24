import type { ProseHierarchyStats } from '@core/scanner';
import type {
	BacklinkRef,
	MentionRef,
	NormalizedBlock,
	NormalizedFileInfo,
	NormalizedHeading,
	NormalizedLink,
	NormalizedLocations,
	NormalizedTask,
} from '@core/search';

/**
 * Configurable starting rung on the graceful-degradation folder ladder for `template.folders.default`.
 */
export type NewNoteDefaultFolderRung =
	'notebookNavigator' | 'obsidianFiles' | 'activeNote' | 'fallback';

export const NEW_NOTE_DEFAULT_FOLDER_RUNGS: readonly NewNoteDefaultFolderRung[] = Object.freeze([
	'notebookNavigator',
	'obsidianFiles',
	'activeNote',
	'fallback',
]);

export function isNewNoteDefaultFolderRung(value: unknown): value is NewNoteDefaultFolderRung {
	return (
		typeof value === 'string' &&
		(NEW_NOTE_DEFAULT_FOLDER_RUNGS as readonly string[]).includes(value)
	);
}

/**
 * Graceful-degradation folder ladder rungs exposed at `template.folders.*`.
 * Each rung resolves to a vault-relative folder path (no leading/trailing `/`) or `""` for vault root.
 */
export interface TemplateFolderLadder {
	readonly notebookNavigator: string;
	readonly obsidianFiles: string;
	readonly activeNote: string;
	readonly fallback: string;
	readonly default: string;
}

/**
 * Normalized metadata snapshot of the source template note exposed under `template` in `"newNote"`
 * and `"atCursor"` modes (`null` in `"dynamicCodeblock"` outside `templatesFolder`).
 */
export interface TemplateMetadataObject {
	readonly file: NormalizedFileInfo;
	readonly aliases: readonly string[];
	readonly tags: readonly string[];
	readonly cssclasses: readonly string[];
	readonly headings: readonly NormalizedHeading[];
	readonly links: readonly NormalizedLink[];
	readonly embeds: readonly NormalizedLink[];
	readonly blocks: readonly NormalizedBlock[];
	readonly tasks: readonly NormalizedTask[];
	readonly properties: Readonly<Record<string, unknown>>;
	readonly backlinks: readonly BacklinkRef[];
	readonly prose: ProseHierarchyStats;
	readonly mentions: readonly MentionRef[];
	readonly folders: TemplateFolderLadder;
	readonly locations: NormalizedLocations;
}

/**
 * Pure boolean platform flags exposed under `platform.*` in the root Liquid template context.
 */
export interface TemplatePlatformFlags {
	readonly isDesktop: boolean;
	readonly isMobile: boolean;
	readonly isDesktopApp: boolean;
	readonly isMobileApp: boolean;
	readonly isIosApp: boolean;
	readonly isAndroidApp: boolean;
	readonly isPhone: boolean;
	readonly isTablet: boolean;
	readonly isMacOS: boolean;
	readonly isWin: boolean;
	readonly isLinux: boolean;
	readonly isSafari: boolean;
}
