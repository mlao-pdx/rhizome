import { type App, Notice, normalizePath, type TAbstractFile } from 'obsidian';
import { LOG_FILE_HEADER } from './logger-format';

const SEGMENT_FILE_RE = /(?:^|\/)\d+\.md$/;
const UTF8_ENCODER = new TextEncoder();
const HEADER_BYTES = UTF8_ENCODER.encode(LOG_FILE_HEADER).byteLength;

export interface LogSegmentWriterState {
	activeSegmentPath: string | undefined;
	activeSegmentBytes: number;
	lastSegmentEpoch: number;
	ensuredLogsFolder: string | undefined;
}

function byteLength(str: string): number {
	return UTF8_ENCODER.encode(str).byteLength;
}

async function nextVaultSegmentPath(
	app: App,
	logsFolder: string,
	state: LogSegmentWriterState,
): Promise<string> {
	const adapter = app.vault.adapter;
	let nextEpoch = Math.max(Date.now(), state.lastSegmentEpoch + 1);
	let candidate = normalizePath(`${logsFolder}/${nextEpoch}.md`);
	while (await adapter.exists(candidate)) {
		nextEpoch++;
		candidate = normalizePath(`${logsFolder}/${nextEpoch}.md`);
	}
	state.lastSegmentEpoch = nextEpoch;
	return candidate;
}

/**
 * Appends `lines` to the active `<epoch>.md` segment under `logsFolder`, rolling
 * over to a new segment whenever the file was externally modified or would exceed `segmentCapBytes`.
 */
export async function writeVaultLogBatch(
	app: App,
	logsFolder: string,
	lines: readonly string[],
	state: LogSegmentWriterState,
	segmentCapBytes: number,
): Promise<void> {
	if (lines.length === 0) {
		return;
	}
	const adapter = app.vault.adapter as
		| (typeof app.vault.adapter & {
				write?: (path: string, data: string) => Promise<void>;
		  })
		| undefined;
	if (typeof adapter?.write !== 'function') {
		return;
	}

	let currentSize = 0;
	let isNewSegment = false;

	if (
		state.activeSegmentPath !== undefined &&
		!state.activeSegmentPath.startsWith(`${logsFolder}/`)
	) {
		state.activeSegmentPath = undefined;
		state.activeSegmentBytes = 0;
		state.ensuredLogsFolder = undefined;
	}

	if (state.activeSegmentPath !== undefined) {
		const stat = await adapter.stat(state.activeSegmentPath);
		if (!stat || stat.size !== state.activeSegmentBytes) {
			state.activeSegmentPath = undefined;
			state.activeSegmentBytes = 0;
			if (!stat) {
				state.ensuredLogsFolder = undefined;
			}
		} else {
			currentSize = stat.size;
		}
	}

	if (state.ensuredLogsFolder !== logsFolder) {
		await ensureVaultLogsFolder(app, logsFolder);
		state.ensuredLogsFolder = logsFolder;
	}

	let chunk = '';
	let chunkBytes = 0;

	const flushChunk = async (): Promise<void> => {
		if (chunk.length === 0) {
			return;
		}
		if (isNewSegment || state.activeSegmentPath === undefined) {
			state.activeSegmentPath = await nextVaultSegmentPath(app, logsFolder, state);
			await adapter.write(state.activeSegmentPath, `${LOG_FILE_HEADER}${chunk}`);
			state.activeSegmentBytes = HEADER_BYTES + chunkBytes;
		} else {
			await adapter.append(state.activeSegmentPath, chunk);
			state.activeSegmentBytes += chunkBytes;
		}
		chunk = '';
		chunkBytes = 0;
		isNewSegment = false;
	};

	for (const line of lines) {
		const lineBytes = byteLength(line);

		if (state.activeSegmentPath === undefined && !isNewSegment) {
			isNewSegment = true;
			currentSize = HEADER_BYTES;
		} else if (currentSize + lineBytes > segmentCapBytes) {
			await flushChunk();
			state.activeSegmentPath = undefined;
			isNewSegment = true;
			currentSize = HEADER_BYTES;
		}

		chunk += line;
		chunkBytes += lineBytes;
		currentSize += lineBytes;
	}

	await flushChunk();
}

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

/**
 * Ensures `logsFolder` and all parent directories exist inside the vault.
 */
export async function ensureVaultLogsFolder(app: App, logsFolder: string): Promise<void> {
	const adapter = app.vault.adapter as
		| {
				exists?: (path: string) => Promise<boolean>;
				mkdir?: (path: string) => Promise<void>;
		  }
		| undefined;
	const vaultWithCreate = app.vault as {
		createFolder?: (path: string) => Promise<unknown>;
	};
	const segments = logsFolder.split('/').filter((seg) => seg.length > 0);
	let currentPrefix = '';
	for (const seg of segments) {
		currentPrefix = currentPrefix.length === 0 ? seg : `${currentPrefix}/${seg}`;
		const normPrefix = normalizePath(currentPrefix);
		if (typeof adapter?.exists === 'function' && (await adapter.exists(normPrefix))) {
			continue;
		}
		if (app.vault.getAbstractFileByPath(normPrefix) !== null) {
			continue;
		}
		if (typeof vaultWithCreate.createFolder === 'function') {
			try {
				await vaultWithCreate.createFolder(normPrefix);
				continue;
			} catch (err: unknown) {
				if (typeof adapter?.exists === 'function' && (await adapter.exists(normPrefix))) {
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

/**
 * Deletes all `<epoch>.md` log segment files inside `logsFolder` and removes the
 * directory when doing so leaves it empty.
 */
export async function removeVaultLogSegments(app: App, logsFolder: string): Promise<void> {
	const adapter = app.vault.adapter;
	if (!(await adapter.exists(logsFolder))) {
		return;
	}
	if (typeof adapter.list !== 'function') {
		return;
	}
	const listed = await adapter.list(logsFolder);
	for (const filePath of listed.files) {
		if (!SEGMENT_FILE_RE.test(filePath)) {
			continue;
		}
		try {
			await adapter.remove(filePath);
		} catch {
			if (await adapter.exists(filePath)) {
				await adapter.remove(filePath);
			}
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

/**
 * Reveals `logsFolder` in Notebook Navigator (when available and active),
 * falling back to Obsidian's core Files explorer, and finally to a `Notice`.
 */
export async function revealVaultLogFolder(app: App, logsFolder: string): Promise<void> {
	const folder = app.vault.getAbstractFileByPath(logsFolder);
	if (!folder) {
		new Notice('No log folder yet — enable logging in settings and trigger an action first.');
		return;
	}

	const navigation = (app as AppWithPlugins).plugins?.plugins?.['notebook-navigator']?.api
		?.navigation;
	if (typeof navigation?.navigateToFolder === 'function') {
		try {
			const revealedInNotebookNavigator = Boolean(await navigation.navigateToFolder(folder));
			if (revealedInNotebookNavigator) {
				return;
			}
		} catch {
			// Fall through to Obsidian's core Files plugin.
		}
	}

	const fileExplorerLeaf = app.workspace.getLeavesOfType('file-explorer')[0];
	if (fileExplorerLeaf) {
		try {
			await app.workspace.revealLeaf(fileExplorerLeaf);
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

	new Notice(`Log folder: ${logsFolder}`);
}
