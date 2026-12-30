import {
	DEFAULT_RHIZOME_FOLDER,
	isNewNoteDefaultFolderRung,
	normalizeExcludedFolders,
	normalizeFallbackFolderPath,
	normalizeRhizomeFolderPath,
	normalizeTemplateCommandIds,
	normalizeTemplateMappings,
} from '@core/templates';
import type { LoggerPort } from '@ports/logger-port';
import type { RhizomeSettings } from '../settings';

/**
 * Owns the shape of `data.json` and is the only caller of
 * `Plugin.saveData` — keeping `main.ts` minimal per AGENTS.md. Constructed
 * with the plugin's bound `loadData`/`saveData` functions and the settings
 * defaults; owns no Obsidian import of its own beyond a type.
 */

/**
 * The full persisted shape of `data.json`.
 */
export interface PluginData {
	settings: RhizomeSettings;
}

export class PluginDataStore {
	private cached: PluginData | undefined;
	private readInFlight: Promise<PluginData> | undefined;

	/**
	 * Serializes every `data.json` write through one promise chain.
	 *
	 * @remarks
	 * (design, 2026-09-01) `saveData` rewrites the whole file, so concurrent
	 * settings saves could clobber each other without serialization.
	 * Mirrors the `writeQueue` precedent in `obsidian-logger-adapter.ts`,
	 * except failures propagate to the awaiting caller (a rejected write
	 * must be visible, not swallowed) while the chain itself stays alive
	 * for subsequent writes.
	 */
	private writeQueue: Promise<void> = Promise.resolve();

	constructor(
		private readonly loadData: () => Promise<unknown>,
		private readonly saveData: (data: PluginData) => Promise<void>,
		private readonly defaultSettings: RhizomeSettings,
		private readonly logger?: LoggerPort,
		private readonly configDir?: string,
	) {}

	/** Reads `data.json` (once, then cached) and returns the merged settings. */
	async loadSettings(): Promise<RhizomeSettings> {
		const data = await this.read();
		return data.settings;
	}

	/** Persists the full settings object through the serialized write queue. */
	saveSettings(settings: RhizomeSettings): Promise<void> {
		return this.enqueueWrite((data) => ({ ...data, settings }));
	}

	private read(): Promise<PluginData> {
		if (this.cached !== undefined) {
			return Promise.resolve(this.cached);
		}
		this.readInFlight ??= (async () => {
			try {
				const raw = await this.loadData();
				this.cached = parsePluginData(raw, this.defaultSettings, this.configDir);
				return this.cached;
			} catch (error) {
				this.logger?.log('error', 'Failed to load plugin data', {
					source: 'datastore',
					error: String(error),
				});
				throw error;
			} finally {
				this.readInFlight = undefined;
			}
		})();
		return this.readInFlight;
	}

	private enqueueWrite(mutate: (data: PluginData) => PluginData): Promise<void> {
		const task = this.writeQueue.then(async () => {
			const current = await this.read();
			const next = mutate(current);
			try {
				await this.saveData(next);
			} catch (error) {
				this.logger?.log('error', 'Failed to save plugin data', {
					source: 'datastore',
					error: String(error),
				});
				throw error;
			}
			this.cached = next;
		});
		// A failed write rejects the caller's promise but must not poison
		// the chain for subsequent writes.
		this.writeQueue = task.catch(() => undefined);
		return task;
	}
}

/**
 * Forgiving read (design principle 6): an object without a `settings` key
 * is treated as the legacy flat settings shape rather than discarded.
 */
function parsePluginData(raw: unknown, defaults: RhizomeSettings, configDir?: string): PluginData {
	if (raw !== null && typeof raw === 'object' && 'settings' in raw) {
		const obj = raw as { settings?: unknown };
		return { settings: mergeSettings(defaults, obj.settings, configDir) };
	}
	return { settings: mergeSettings(defaults, raw, configDir) };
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
		return {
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
		};
	}
	const candidate = raw as Partial<Record<keyof RhizomeSettings, unknown>>;
	const rhizomeFolder = normalizeRhizomeFolderPath(
		typeof candidate.rhizomeFolder === 'string' ? candidate.rhizomeFolder : undefined,
		defaults.rhizomeFolder ?? DEFAULT_RHIZOME_FOLDER,
		configDir,
	);
	return {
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
		loggingEnabled:
			typeof candidate.loggingEnabled === 'boolean'
				? candidate.loggingEnabled
				: defaults.loggingEnabled,
	};
}
