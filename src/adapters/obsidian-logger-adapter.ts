import { App, normalizePath } from 'obsidian';
import { normalizeRhizomeFolderPath, resolveTemplateFolders } from '@core/templates';
import type { LogEntryMeta, LoggerPort, LogLevel } from '@ports/logger-port';
import { formatLogLine, formatVerbatimUserMarkerLine, isLogLevel } from './logger-format';
import {
	ensureVaultLogsFolder,
	type LogSegmentWriterState,
	removeVaultLogSegments,
	revealVaultLogFolder,
	writeVaultLogBatch,
} from './obsidian-logger-fs';

/** Maximum size, in bytes, of a single Markdown log segment before rolling over to a new epoch file. */
export const SEGMENT_CAP_BYTES = 512 * 1024;

/** Debounce interval, in milliseconds, used to coalesce bursts of `log()` calls into one disk write. */
const FLUSH_DEBOUNCE_MS = 50;

export interface ObsidianLoggerSettings {
	readonly rhizomeFolder?: string;
	readonly loggingEnabled: boolean;
}

/**
 * Obsidian-backed `LoggerPort` adapter. Owns the enabled/level checks,
 * Markdown table formatting, debounced batch queueing, 512 KB epoch-file
 * segmentation, and vault file writes — via `Vault.adapter` (`DataAdapter`).
 *
 * Sensitivity marking of vault-derived content is the *caller's*
 * responsibility (see `LoggerPort`); this adapter delegates `‼️...‼️`
 * redaction to `logger-format.ts`.
 *
 * @remarks
 * (design, 2026-12-31) Dropped the 7th unredacted `‼️Description‼️` column so
 * 6-column `<rhizomeFolder>/logs/<epochMs>.md` segments are safe to attach
 * directly to bug reports without manual column deletion, paired with
 * {@link recordUserMarker} (`source: 'user.note'`) from the floating log bar.
 *
 * (design, 2026-11-29) Writes frontmatter-free Markdown table segments under
 * `<rhizomeFolder>/logs/<epochMs>.md` (defaulting to `Rhizome/logs/<epochMs>.md`),
 * coalescing burst writes via a short debounce, opening a new `<epochMs>.md`
 * segment whenever the active file would exceed 512 KB, and lazily
 * creating/removing `<rhizomeFolder>/logs`.
 *
 * SUPERSEDED (design, 2026-08-01): Originally wrote plain-text lines to
 * `_<pluginId>/logs/<pluginId>.log` with single-backup `.log.1` rotation at
 * 5 MB.
 */
export class ObsidianLoggerAdapter implements LoggerPort {
	private readonly defaultRootPath: string;

	private pendingLines: string[] = [];
	private flushTimer: number | undefined;
	private writeQueue: Promise<void> = Promise.resolve();
	private readonly segmentState: LogSegmentWriterState = {
		activeSegmentPath: undefined,
		activeSegmentBytes: 0,
		lastSegmentEpoch: 0,
		ensuredLogsFolder: undefined,
	};
	private disposed = false;

	constructor(
		private readonly app: App,
		/**
		 * Live settings accessor.
		 *
		 * @remarks
		 * Read so that settings changes take effect on the next call
		 * without needing to re-wire this adapter.
		 */
		private readonly getSettings: () => ObsidianLoggerSettings,
		pluginName: string = 'Rhizome',
		private readonly debounceMs: number = FLUSH_DEBOUNCE_MS,
	) {
		const trimmed = pluginName.trim() || 'Rhizome';
		const normalizedTitle = `${trimmed[0]!.toUpperCase()}${trimmed.slice(1)}`;
		this.defaultRootPath = normalizePath(normalizedTitle);
	}

	/** Live normalized Rhizome root folder path (defaults to `Rhizome`). */
	get systemRootPath(): string {
		const settings = this.getSettings();
		const configDir = (this.app.vault as { configDir?: string }).configDir;
		return normalizePath(
			normalizeRhizomeFolderPath(settings.rhizomeFolder, this.defaultRootPath, configDir),
		);
	}

	/** Live normalized diagnostic logs folder path (`<rhizomeFolder>/logs`). */
	get logsFolderPath(): string {
		const configDir = (this.app.vault as { configDir?: string }).configDir;
		const resolved = resolveTemplateFolders({
			rhizomeFolder: this.systemRootPath,
			...(configDir !== undefined ? { configDir } : {}),
		});
		return normalizePath(resolved.logsFolder);
	}

	/** Path of the currently active `<epochMs>.md` segment file, if one has been opened. */
	get currentLogPath(): string | undefined {
		return this.segmentState.activeSegmentPath;
	}

	/** Whether {@link dispose} has been called on this adapter. */
	get isDisposed(): boolean {
		return this.disposed;
	}

	log(level: LogLevel, message: string, meta: LogEntryMeta): void {
		if (this.disposed) {
			return;
		}
		const settings = this.getSettings();
		// No I/O at all while disabled — this check happens before any file access.
		if (!settings.loggingEnabled || !isLogLevel(level)) {
			return;
		}
		const line = formatLogLine(new Date().toISOString(), level, message, meta);
		this.pendingLines.push(line);
		this.scheduleFlush();
	}

	/**
	 * Records a user-authored troubleshooting step marker (`source: 'user.note'`)
	 * verbatim into the active log segment and flushes immediately.
	 */
	recordUserMarker(note: string): Promise<void> {
		if (this.disposed || !this.getSettings().loggingEnabled) {
			return this.writeQueue;
		}
		const trimmed = note.trim();
		if (trimmed.length === 0) {
			return this.writeQueue;
		}
		const line = formatVerbatimUserMarkerLine(new Date().toISOString(), trimmed);
		this.pendingLines.push(line);
		return this.flush();
	}

	/**
	 * Records an immediate lifecycle log entry when diagnostic logging is turned
	 * on or off so the user sees immediate confirmation in `<rhizomeFolder>/logs/`.
	 */
	recordLoggingStateChange(enabled: boolean): Promise<void> {
		if (this.disposed) {
			return this.writeQueue;
		}
		if (enabled) {
			const onLine = formatLogLine(
				new Date().toISOString(),
				'debug',
				'Diagnostic logging turned on',
				{ source: 'lifecycle' },
			);
			this.pendingLines.push(onLine);
			return this.flush();
		}

		if (this.flushTimer !== undefined) {
			window.clearTimeout(this.flushTimer);
			this.flushTimer = undefined;
		}
		const buffered = this.pendingLines.splice(0, this.pendingLines.length);
		const offLine = formatLogLine(
			new Date().toISOString(),
			'debug',
			'Diagnostic logging turned off',
			{ source: 'lifecycle' },
		);
		const task = this.writeQueue.then(async () => {
			if (buffered.length > 0) {
				await this.writeBatch([...buffered, offLine]);
				return;
			}
			const adapter = this.app.vault.adapter as
				{ exists?: (path: string) => Promise<boolean> } | undefined;
			const logsFolder = this.logsFolderPath;
			const folderExists =
				this.segmentState.activeSegmentPath !== undefined ||
				(typeof adapter?.exists === 'function' && (await adapter.exists(logsFolder))) ||
				this.app.vault.getAbstractFileByPath(logsFolder) !== null;
			if (folderExists) {
				await this.writeBatch([offLine]);
			}
		});
		this.writeQueue = task.catch((err: unknown) => {
			console.error('[Rhizome] Failed to write diagnostic log segment:', err);
		});
		return this.writeQueue;
	}

	/**
	 * Immediately flushes any buffered log rows onto the serialized write queue
	 * and resolves once all queued writes have settled.
	 */
	flush(): Promise<void> {
		if (this.flushTimer !== undefined) {
			window.clearTimeout(this.flushTimer);
			this.flushTimer = undefined;
		}
		if (this.pendingLines.length > 0) {
			const batch = this.pendingLines.splice(0, this.pendingLines.length);
			this.writeQueue = this.writeQueue
				.then(() => this.writeBatch(batch))
				.catch((err: unknown) => {
					console.error('[Rhizome] Failed to write diagnostic log segment:', err);
				});
		}
		return this.writeQueue;
	}

	/**
	 * Cancels any pending `flushTimer`, flushes remaining buffered rows onto `writeQueue`,
	 * and permanently disables subsequent `log()` calls and timer scheduling after unload.
	 */
	dispose(): Promise<void> {
		if (this.disposed) {
			return this.writeQueue;
		}
		this.disposed = true;
		return this.flush();
	}

	/**
	 * Ensures `logsFolderPath` exists while logging is enabled, serialized on the write queue.
	 */
	ensureLogsDirectory(): Promise<void> {
		if (this.disposed || !this.getSettings().loggingEnabled) {
			return Promise.resolve();
		}
		const task = this.writeQueue.then(async () => {
			if (this.disposed || !this.getSettings().loggingEnabled) {
				return;
			}
			const folder = this.logsFolderPath;
			await ensureVaultLogsFolder(this.app, folder);
			this.segmentState.ensuredLogsFolder = folder;
		});
		this.writeQueue = task.catch((err: unknown) => {
			console.error('[Rhizome] Failed to create diagnostic logs folder:', err);
		});
		return this.writeQueue;
	}

	private scheduleFlush(): void {
		if (this.disposed) {
			return;
		}
		if (this.debounceMs <= 0) {
			void this.flush();
			return;
		}
		if (this.flushTimer !== undefined) {
			return;
		}
		this.flushTimer = window.setTimeout(() => {
			this.flushTimer = undefined;
			void this.flush();
		}, this.debounceMs);
	}

	private writeBatch(lines: readonly string[]): Promise<void> {
		return writeVaultLogBatch(
			this.app,
			this.logsFolderPath,
			lines,
			this.segmentState,
			SEGMENT_CAP_BYTES,
		);
	}

	/**
	 * Deletes all `<epoch>.md` log segment files inside `logsFolderPath`, if present,
	 * and removes the `logsFolderPath` directory when doing so leaves it empty.
	 */
	async clearLogs(): Promise<void> {
		if (this.flushTimer !== undefined) {
			window.clearTimeout(this.flushTimer);
			this.flushTimer = undefined;
		}
		this.pendingLines.length = 0;

		const task = this.writeQueue.then(async () => {
			this.segmentState.activeSegmentPath = undefined;
			this.segmentState.activeSegmentBytes = 0;
			this.segmentState.ensuredLogsFolder = undefined;
			await removeVaultLogSegments(this.app, this.logsFolderPath);
		});
		this.writeQueue = task.catch((err: unknown) => {
			console.error('[Rhizome] Failed to clear diagnostic logs:', err);
		});
		await task;
	}

	/**
	 * Reveals the log folder in Notebook Navigator (when available and active),
	 * falling back to Obsidian's core Files explorer, and finally to a `Notice`
	 * stating the path when neither navigation target can reveal it.
	 */
	async revealLogFolder(): Promise<void> {
		await this.flush();
		await revealVaultLogFolder(this.app, this.logsFolderPath);
	}
}
