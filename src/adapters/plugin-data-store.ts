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

/** Owns `data.json` persistence, serializing all reads/writes/reloads through a single queue. */
export interface PluginData {
	settings: RhizomeSettings;
	readonly [extraKey: string]: unknown;
}

export interface ExternalSettingsReloadResult {
	readonly changed: boolean;
	readonly previous: RhizomeSettings;
	readonly current: RhizomeSettings;
	readonly skippedCorrupt: boolean;
}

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

function areRhizomeSettingsEqual(a: RhizomeSettings, b: RhizomeSettings): boolean {
	return (
		a.rhizomeFolder === b.rhizomeFolder &&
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

function cloneRhizomeSettings(s: RhizomeSettings): RhizomeSettings {
	return {
		...s,
		excludedFolders: Object.freeze([...s.excludedFolders]),
		templateMappings: Object.freeze(s.templateMappings.map((m) => Object.freeze({ ...m }))),
		templateCommandIds: Object.freeze({ ...s.templateCommandIds }),
	};
}

export class PluginDataStore {
	private cached: PluginData | undefined;
	private readInFlight: Promise<RhizomeSettings> | undefined;
	private corruptOnDisk = false;

	/**
	 * Serializes every `data.json` read, write, and external reload through one promise chain.
	 *
	 * @remarks
	 * (design, 2026-09-01) `saveData` rewrites the whole file, so concurrent
	 * settings loads, saves, and `onExternalSettingsChange()` reloads could clobber
	 * each other without serialization. Failures propagate to the awaiting caller
	 * while the chain itself stays alive for subsequent operations.
	 */
	private writeQueue: Promise<void> = Promise.resolve();

	constructor(
		private readonly loadData: () => Promise<unknown>,
		private readonly saveData: (data: PluginData) => Promise<void>,
		private readonly defaultSettings: RhizomeSettings,
		private readonly logger?: LoggerPort,
		private readonly configDir?: string,
	) {}

	/** Reads `data.json` (once, then cached) and returns an isolated settings snapshot. */
	loadSettings(): Promise<RhizomeSettings> {
		if (this.cached !== undefined) {
			return Promise.resolve(cloneRhizomeSettings(this.cached.settings));
		}
		this.readInFlight ??= this.enqueueOp(async () => {
			if (this.cached !== undefined) {
				return this.cached.settings;
			}
			const outcome = await this.readDiskPayload();
			if (!outcome.ok) {
				this.corruptOnDisk = true;
				return mergeSettings(this.defaultSettings, undefined, this.configDir);
			}
			this.corruptOnDisk = false;
			this.cached = outcome.data;
			return outcome.data.settings;
		}).finally(() => {
			this.readInFlight = undefined;
		});
		return this.readInFlight.then(cloneRhizomeSettings);
	}

	/** Persists the full settings object through the serialized write queue. */
	saveSettings(settings: RhizomeSettings): Promise<void> {
		const isolatedSettings = cloneRhizomeSettings(settings);
		return this.enqueueOp(async () => {
			let base = this.cached;
			if (this.corruptOnDisk || base === undefined) {
				const disk = await this.readDiskPayload();
				if (!disk.ok) {
					this.corruptOnDisk = true;
					this.logger?.log(
						'warn',
						'Skipped saving plugin data because data.json on disk is unreadable or corrupted',
						{ source: 'datastore' },
					);
					return;
				}
				this.corruptOnDisk = false;
				base = disk.data;
				this.cached = base;
			}
			const next: PluginData = { ...base, settings: isolatedSettings };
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
	}

	/** Reloads externally synced `data.json` serialized against pending writes. */
	reloadExternalSettings(fallback: RhizomeSettings): Promise<ExternalSettingsReloadResult> {
		const fallbackSnap = cloneRhizomeSettings(fallback);
		return this.enqueueOp(async () => {
			const previous = cloneRhizomeSettings(this.cached?.settings ?? fallbackSnap);
			const outcome = await this.readDiskPayload();
			if (!outcome.ok) {
				this.corruptOnDisk = true;
				return {
					changed: false,
					previous,
					current: cloneRhizomeSettings(previous),
					skippedCorrupt: true,
				};
			}
			this.corruptOnDisk = false;
			this.cached = outcome.data;
			const current = cloneRhizomeSettings(outcome.data.settings);
			return {
				changed: !areRhizomeSettingsEqual(previous, current),
				previous,
				current,
				skippedCorrupt: false,
			};
		});
	}

	private async readDiskPayload(): Promise<
		{ readonly ok: true; readonly data: PluginData } | { readonly ok: false }
	> {
		let raw: unknown;
		try {
			raw = await this.loadData();
		} catch (error) {
			this.logger?.log('error', 'Failed to load plugin data', {
				source: 'datastore',
				error: String(error),
			});
			return { ok: false };
		}
		const parsed = parsePluginData(raw, this.defaultSettings, this.configDir);
		if (!parsed.ok) {
			this.logger?.log('error', 'Corrupted non-object plugin data in data.json', {
				source: 'datastore',
				payloadType: Array.isArray(raw) ? 'array' : typeof raw,
			});
			return { ok: false };
		}
		return parsed;
	}

	private enqueueOp<T>(fn: () => Promise<T>): Promise<T> {
		const task = this.writeQueue.then(fn);
		this.writeQueue = task.then(
			() => undefined,
			() => undefined,
		);
		return task;
	}
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Forgiving read (design principle 6): `null`/`undefined` means no `data.json` yet,
 * and an object without a `settings` key is treated as the legacy flat settings shape.
 * Non-null non-object payloads (`string`, `number`, `Array`, or non-object `settings`)
 * are flagged as corrupted so sync write-protection never clobbers `data.json`.
 */
function parsePluginData(
	raw: unknown,
	defaults: RhizomeSettings,
	configDir?: string,
): { readonly ok: true; readonly data: PluginData } | { readonly ok: false } {
	if (raw === null || raw === undefined) {
		return { ok: true, data: { settings: mergeSettings(defaults, undefined, configDir) } };
	}
	if (!isPlainRecord(raw)) {
		return { ok: false };
	}
	if ('settings' in raw) {
		const rawSettings = raw['settings'];
		if (rawSettings !== undefined && !isPlainRecord(rawSettings)) {
			return { ok: false };
		}
		return {
			ok: true,
			data: { ...raw, settings: mergeSettings(defaults, rawSettings, configDir) },
		};
	}
	return { ok: true, data: { settings: mergeSettings(defaults, raw, configDir) } };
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
			autoFormatCodeBlocks: Boolean(defaults.autoFormatCodeBlocks),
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
		autoFormatCodeBlocks:
			typeof candidate.autoFormatCodeBlocks === 'boolean'
				? candidate.autoFormatCodeBlocks
				: Boolean(defaults.autoFormatCodeBlocks),
		loggingEnabled:
			typeof candidate.loggingEnabled === 'boolean'
				? candidate.loggingEnabled
				: defaults.loggingEnabled,
	};
}
