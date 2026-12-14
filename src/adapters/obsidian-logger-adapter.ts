import { App, Notice, type TAbstractFile, normalizePath } from 'obsidian';
import { normalizeRhizomeFolderPath, resolveTemplateFolders } from '@core/templates';
import type { LogEntryMeta, LoggerPort, LogLevel } from '@ports/logger-port';
import { formatLogLine, isLogLevel, LOG_FILE_HEADER } from './logger-format';

/** Maximum size, in bytes, of a single Markdown log segment before rolling over to a new epoch file. */
export const SEGMENT_CAP_BYTES = 512 * 1024;

/** Debounce interval, in milliseconds, used to coalesce bursts of `log()` calls into one disk write. */
export const FLUSH_DEBOUNCE_MS = 50;

const UTF8_ENCODER = new TextEncoder();
const HEADER_BYTES = UTF8_ENCODER.encode(LOG_FILE_HEADER).byteLength;
const SEGMENT_FILE_RE = /(?:^|\/)\d+\.md$/;

interface NotebookNavigatorNavigationApi {
	navigateToFolder?: (folder: TAbstractFile | string) => Promise<boolean>;
}

interface AppWithPlugins extends App {
	plugins?: {
		plugins?: {
			'notebook-navigator'?: {
				api?: {
					navigation?: NotebookNavigatorNavigationApi;
				};
			};
		};
	};
}

export interface ObsidianLoggerSettings {
	readonly rhizomeFolder?: string;
	readonly loggingEnabled: boolean;
}

function byteLength(str: string): number {
	return UTF8_ENCODER.encode(str).byteLength;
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
 * (design, 2026-11-29) Writes Markdown table segments under
 * `<rhizomeFolder>/logs/<epochMs>.md` (defaulting to `◊Rhizome/logs/<epochMs>.md`)
 * with `◊Rhizome: \{ "001": ... \}` frontmatter, coalescing burst writes via a
 * short debounce, opening a new `<epochMs>.md` segment whenever the active file
 * would exceed 512 KB, and lazily creating/removing `<rhizomeFolder>/logs`.
 *
 * SUPERSEDED (design, 2026-08-01): Originally wrote plain-text lines to
 * `_<pluginId>/logs/<pluginId>.log` with single-backup `.log.1` rotation at
 * 5 MB. Replaced by `<rhizomeFolder>/logs/<epochMs>.md` Markdown segments so users
 * can inspect logs directly in Obsidian and delete the `‼️Description‼️`
 * column before sharing.
 */
export class ObsidianLoggerAdapter implements LoggerPort {
	private readonly defaultRootPath: string;

	private pendingLines: string[] = [];
	private flushTimer: number | undefined;
	private writeQueue: Promise<void> = Promise.resolve();
	private activeSegmentPath: string | undefined;
	private activeSegmentBytes = 0;
	private lastSegmentEpoch = 0;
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
		this.defaultRootPath = normalizePath(`◊${normalizedTitle}`);
	}

	/** Live normalized Rhizome root folder path (defaults to `◊Rhizome`). */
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
		return this.activeSegmentPath;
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
				this.activeSegmentPath !== undefined ||
				(typeof adapter?.exists === 'function' && (await adapter.exists(logsFolder))) ||
				(typeof this.app.vault.getAbstractFileByPath === 'function' &&
					this.app.vault.getAbstractFileByPath(logsFolder) !== null);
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
		const task = this.writeQueue.then(() => {
			if (this.disposed || !this.getSettings().loggingEnabled) {
				return;
			}
			return this.ensureLogsFolder(this.logsFolderPath);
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

	private async nextSegmentPath(logsFolder: string): Promise<string> {
		const adapter = this.app.vault.adapter;
		let nextEpoch = Math.max(Date.now(), this.lastSegmentEpoch + 1);
		let candidate = normalizePath(`${logsFolder}/${nextEpoch}.md`);
		while (await adapter.exists(candidate)) {
			nextEpoch++;
			candidate = normalizePath(`${logsFolder}/${nextEpoch}.md`);
		}
		this.lastSegmentEpoch = nextEpoch;
		return candidate;
	}

	private async ensureLogsFolder(logsFolder: string): Promise<void> {
		const adapter = this.app.vault.adapter as
			| {
					exists?: (path: string) => Promise<boolean>;
					mkdir?: (path: string) => Promise<void>;
			  }
			| undefined;
		const vaultWithCreate = this.app.vault as {
			createFolder?: (path: string) => Promise<unknown>;
			getAbstractFileByPath?: (path: string) => TAbstractFile | null;
		};
		const segments = logsFolder.split('/').filter((seg) => seg.length > 0);
		let currentPrefix = '';
		for (const seg of segments) {
			currentPrefix = currentPrefix.length === 0 ? seg : `${currentPrefix}/${seg}`;
			const normPrefix = normalizePath(currentPrefix);
			if (typeof adapter?.exists === 'function' && (await adapter.exists(normPrefix))) {
				continue;
			}
			if (
				typeof vaultWithCreate.getAbstractFileByPath === 'function' &&
				vaultWithCreate.getAbstractFileByPath(normPrefix) !== null
			) {
				continue;
			}
			if (typeof vaultWithCreate.createFolder === 'function') {
				try {
					await vaultWithCreate.createFolder(normPrefix);
					continue;
				} catch (err: unknown) {
					if (
						typeof adapter?.exists === 'function' &&
						(await adapter.exists(normPrefix))
					) {
						continue;
					}
					if (typeof adapter?.mkdir !== 'function') {
						throw err;
					}
				}
			}
			if (typeof adapter?.mkdir === 'function') {
				await adapter.mkdir(normPrefix);
			}
		}
	}

	private async writeBatch(lines: readonly string[]): Promise<void> {
		if (lines.length === 0) {
			return;
		}
		const adapter = this.app.vault.adapter as
			| (typeof this.app.vault.adapter & {
					write?: (path: string, data: string) => Promise<void>;
			  })
			| undefined;
		if (typeof adapter?.write !== 'function') {
			return;
		}
		const logsFolder = this.logsFolderPath;
		await this.ensureLogsFolder(logsFolder);

		let currentSize = 0;
		let isNewSegment = false;

		if (
			this.activeSegmentPath !== undefined &&
			!this.activeSegmentPath.startsWith(`${logsFolder}/`)
		) {
			this.activeSegmentPath = undefined;
			this.activeSegmentBytes = 0;
		}

		if (this.activeSegmentPath !== undefined) {
			const stat = (await adapter.exists(this.activeSegmentPath))
				? await adapter.stat(this.activeSegmentPath)
				: null;
			// Seal the active segment and roll over to a new file if it was
			// removed or modified externally (e.g. user deleted the
			// ‼️Description‼️ column while logging is still enabled).
			if (!stat || stat.size !== this.activeSegmentBytes) {
				this.activeSegmentPath = undefined;
				this.activeSegmentBytes = 0;
			} else {
				currentSize = stat.size;
			}
		}

		let chunk = '';
		let chunkBytes = 0;

		const flushChunk = async (): Promise<void> => {
			if (chunk.length === 0) {
				return;
			}
			if (isNewSegment || this.activeSegmentPath === undefined) {
				this.activeSegmentPath = await this.nextSegmentPath(logsFolder);
				await adapter.write(this.activeSegmentPath, `${LOG_FILE_HEADER}${chunk}`);
				this.activeSegmentBytes = HEADER_BYTES + chunkBytes;
			} else {
				await adapter.append(this.activeSegmentPath, chunk);
				this.activeSegmentBytes += chunkBytes;
			}
			chunk = '';
			chunkBytes = 0;
			isNewSegment = false;
		};

		for (const line of lines) {
			const lineBytes = byteLength(line);

			if (this.activeSegmentPath === undefined && !isNewSegment) {
				isNewSegment = true;
				currentSize = HEADER_BYTES;
			} else if (currentSize + lineBytes > SEGMENT_CAP_BYTES) {
				await flushChunk();
				this.activeSegmentPath = undefined;
				isNewSegment = true;
				currentSize = HEADER_BYTES;
			}

			chunk += line;
			chunkBytes += lineBytes;
			currentSize += lineBytes;
		}

		await flushChunk();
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
			const adapter = this.app.vault.adapter;
			const logsFolder = this.logsFolderPath;
			this.activeSegmentPath = undefined;
			this.activeSegmentBytes = 0;
			if (!(await adapter.exists(logsFolder))) {
				return;
			}
			if (typeof adapter.list === 'function') {
				const listed = await adapter.list(logsFolder);
				for (const filePath of listed.files) {
					if (!SEGMENT_FILE_RE.test(filePath)) {
						continue;
					}
					if (await adapter.exists(filePath)) {
						await adapter.remove(filePath);
					}
				}
				const remaining = await adapter.list(logsFolder);
				if (
					remaining.files.length === 0 &&
					remaining.folders.length === 0 &&
					typeof adapter.rmdir === 'function'
				) {
					// Electron's FileSystemAdapter#rmdir forwards `recursive` to `fsPromises.rm`,
					// which throws EISDIR when `recursive` is false even on an empty directory.
					await adapter.rmdir(logsFolder, true);
				}
			}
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
		const folder = this.app.vault.getAbstractFileByPath(this.logsFolderPath);
		if (!folder) {
			new Notice(
				'No log folder yet — enable logging in settings and trigger an action first.',
			);
			return;
		}

		const navigation = (this.app as AppWithPlugins).plugins?.plugins?.['notebook-navigator']
			?.api?.navigation;
		if (typeof navigation?.navigateToFolder === 'function') {
			try {
				const revealedInNotebookNavigator = Boolean(
					await navigation.navigateToFolder(folder),
				);
				if (revealedInNotebookNavigator) {
					return;
				}
			} catch {
				// Fall through to Obsidian's core Files plugin.
			}
		}

		const fileExplorerLeaf = this.app.workspace.getLeavesOfType('file-explorer')[0];
		if (fileExplorerLeaf) {
			try {
				await this.app.workspace.revealLeaf(fileExplorerLeaf);
				const view = fileExplorerLeaf.view as unknown as
					{ revealInFolder?: (file: typeof folder) => void } | undefined;
				if (typeof view?.revealInFolder === 'function') {
					view.revealInFolder(folder);
					return;
				}
			} catch {
				// Fall through to fallback Notice.
			}
		}

		new Notice(`Log folder: ${this.logsFolderPath}`);
	}
}
