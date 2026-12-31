import {
	DEFAULT_RHIZOME_FOLDER,
	isNewNoteDefaultFolderRung,
	normalizeExcludedFolders,
	normalizeFallbackFolderPath,
	normalizeRhizomeFolderPath,
	normalizeTemplateCommandIds,
	normalizeTemplateMappings,
} from '@core/templates';
import type { RhizomeSettings } from '../settings';

export function areStringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((item, idx) => item === b[idx]);
}

export function areStringRecordsEqual(
	a: Readonly<Record<string, string>>,
	b: Readonly<Record<string, string>>,
): boolean {
	const keysA = Object.keys(a);
	const keysB = Object.keys(b);
	return keysA.length === keysB.length && keysA.every((k) => a[k] === b[k]);
}

export function areRhizomeSettingsEqual(a: RhizomeSettings, b: RhizomeSettings): boolean {
	return (
		a.rhizomeFolder === b.rhizomeFolder &&
		Boolean(a.rhizomeFolderInitialized) === Boolean(b.rhizomeFolderInitialized) &&
		a.newNoteDefaultFolderRung === b.newNoteDefaultFolderRung &&
		a.newNoteFallbackFolder === b.newNoteFallbackFolder &&
		a.collapsePlainComments === b.collapsePlainComments &&
		a.autoFormatCodeBlocks === b.autoFormatCodeBlocks &&
		a.loggingEnabled === b.loggingEnabled &&
		areStringArraysEqual(a.excludedFolders, b.excludedFolders) &&
		areStringRecordsEqual(a.templateCommandIds, b.templateCommandIds) &&
		a.templateMappings.length === b.templateMappings.length &&
		a.templateMappings.every(
			(m, i) =>
				m.folder === b.templateMappings[i]?.folder &&
				m.template === b.templateMappings[i]?.template,
		)
	);
}

export function cloneRhizomeSettingsSnapshot(s: RhizomeSettings): RhizomeSettings {
	return {
		...s,
		excludedFolders: Object.freeze([...s.excludedFolders]),
		templateMappings: Object.freeze(s.templateMappings.map((m) => Object.freeze({ ...m }))),
		templateCommandIds: Object.freeze({ ...s.templateCommandIds }),
	};
}

function coerceDefaultFolderRung(
	rawRung: unknown,
	fallbackRung: RhizomeSettings['newNoteDefaultFolderRung'] = 'notebookNavigator',
): RhizomeSettings['newNoteDefaultFolderRung'] {
	if (rawRung === 'vaultRoot') {
		return 'fallback';
	}
	return isNewNoteDefaultFolderRung(rawRung) ? rawRung : fallbackRung;
}

/**
 * Merges and normalizes a raw partial settings candidate against `defaults`.
 */
export function mergeSettings(
	defaults: RhizomeSettings,
	raw: unknown,
	configDir?: string,
): RhizomeSettings {
	const defaultRung = coerceDefaultFolderRung(defaults.newNoteDefaultFolderRung);
	if (raw === null || typeof raw !== 'object') {
		const rhizomeFolder = normalizeRhizomeFolderPath(
			defaults.rhizomeFolder,
			DEFAULT_RHIZOME_FOLDER,
			configDir,
		);
		const baseResult: RhizomeSettings = {
			...defaults,
			rhizomeFolder,
			newNoteDefaultFolderRung: defaultRung,
			newNoteFallbackFolder: normalizeFallbackFolderPath(
				defaults.newNoteFallbackFolder,
				rhizomeFolder,
				configDir,
			),
			templateMappings: normalizeTemplateMappings(defaults.templateMappings, [], {
				rhizomeFolder,
				configDir,
			}),
			templateCommandIds: normalizeTemplateCommandIds(
				defaults.templateCommandIds,
				{},
				{
					rhizomeFolder,
					configDir,
				},
			),
			excludedFolders: normalizeExcludedFolders(defaults.excludedFolders, [], configDir),
			collapsePlainComments: Boolean(defaults.collapsePlainComments),
			autoFormatCodeBlocks: Boolean(defaults.autoFormatCodeBlocks),
		};
		if (defaults.rhizomeFolderInitialized !== undefined) {
			return {
				...baseResult,
				rhizomeFolderInitialized: Boolean(defaults.rhizomeFolderInitialized),
			};
		}
		return baseResult;
	}
	const candidate = raw as Partial<Record<keyof RhizomeSettings, unknown>>;
	const rhizomeFolder = normalizeRhizomeFolderPath(
		typeof candidate.rhizomeFolder === 'string' ? candidate.rhizomeFolder : undefined,
		defaults.rhizomeFolder ?? DEFAULT_RHIZOME_FOLDER,
		configDir,
	);
	const merged: RhizomeSettings = {
		rhizomeFolder,
		newNoteDefaultFolderRung: coerceDefaultFolderRung(
			candidate.newNoteDefaultFolderRung,
			defaultRung,
		),
		newNoteFallbackFolder: normalizeFallbackFolderPath(
			candidate.newNoteFallbackFolder !== undefined
				? candidate.newNoteFallbackFolder
				: defaults.newNoteFallbackFolder,
			rhizomeFolder,
			configDir,
		),
		templateMappings: normalizeTemplateMappings(
			candidate.templateMappings,
			defaults.templateMappings,
			{ rhizomeFolder, configDir },
		),
		templateCommandIds: normalizeTemplateCommandIds(
			candidate.templateCommandIds,
			defaults.templateCommandIds,
			{ rhizomeFolder, configDir },
		),
		excludedFolders: normalizeExcludedFolders(
			candidate.excludedFolders,
			defaults.excludedFolders,
			configDir,
		),
		collapsePlainComments:
			typeof candidate.collapsePlainComments === 'boolean'
				? candidate.collapsePlainComments
				: Boolean(defaults.collapsePlainComments),
		autoFormatCodeBlocks:
			typeof candidate.autoFormatCodeBlocks === 'boolean'
				? candidate.autoFormatCodeBlocks
				: Boolean(defaults.autoFormatCodeBlocks),
		loggingEnabled:
			typeof candidate.loggingEnabled === 'boolean'
				? candidate.loggingEnabled
				: defaults.loggingEnabled,
	};
	if (
		candidate.rhizomeFolderInitialized !== undefined ||
		defaults.rhizomeFolderInitialized !== undefined
	) {
		return {
			...merged,
			rhizomeFolderInitialized:
				typeof candidate.rhizomeFolderInitialized === 'boolean'
					? candidate.rhizomeFolderInitialized
					: Boolean(defaults.rhizomeFolderInitialized),
		};
	}
	return merged;
}
