import { type App, normalizePath, TFile, TFolder } from 'obsidian';
import type {
	TreeOrderChangeListener,
	TreeOrderPort,
	TreeOrderSnapshot,
} from '@ports/tree-order-port';
import {
	compareNaturalStrings,
	type NormalizedNnSettings,
	parseNnSettings,
	resolveDisplayTitleFromFrontmatter,
	resolveExpectedFolderNoteBasename,
	sortDirectNotesInFolder,
} from './notebook-navigator-comparators';

const NN_PLUGIN_ID = 'notebook-navigator';
const NN_LISTENER_ID = 'rhizome-tree-order';
const EMPTY_RANKS: ReadonlyMap<string, number> = new Map<string, number>();

interface NarrowedNnInstance {
	readonly raw: Record<string, unknown>;
	readonly settings: Record<string, unknown>;
	readonly registerSettingsUpdateListener?: ((id: string, cb: () => void) => void) | undefined;
	readonly unregisterSettingsUpdateListener?: ((id: string) => void) | undefined;
}

function isNonArrayObject(val: unknown): val is Record<string, unknown> {
	return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function discoverActiveNotebookNavigator(app: unknown): NarrowedNnInstance | null {
	if (!isNonArrayObject(app)) return null;
	const pluginsMgr = app['plugins'];
	if (!isNonArrayObject(pluginsMgr)) return null;
	const enabled = pluginsMgr['enabledPlugins'];
	if (!(enabled instanceof Set) || !enabled.has(NN_PLUGIN_ID)) return null;
	const pluginsMap = pluginsMgr['plugins'];
	if (!isNonArrayObject(pluginsMap)) return null;
	const nn = pluginsMap[NN_PLUGIN_ID];
	if (!isNonArrayObject(nn)) return null;
	if ('hasStartedWithSettings' in nn && nn['hasStartedWithSettings'] === false) {
		return null;
	}
	const settings = nn['settings'];
	if (!isNonArrayObject(settings)) return null;
	return {
		raw: nn,
		settings,
		registerSettingsUpdateListener:
			typeof nn['registerSettingsUpdateListener'] === 'function'
				? (
						nn['registerSettingsUpdateListener'] as (id: string, cb: () => void) => void
					).bind(nn)
				: undefined,
		unregisterSettingsUpdateListener:
			typeof nn['unregisterSettingsUpdateListener'] === 'function'
				? (nn['unregisterSettingsUpdateListener'] as (id: string) => void).bind(nn)
				: undefined,
	};
}

/**
 * Clean-room runtime adapter reading live in-memory `notebook-navigator` v3.5.x settings
 * via defensive `unknown` narrowing with `0` third-party code or declarations bundled.
 *
 * @see docs/spec/Tree Order.md
 * @remarks
 * (design, 2026-12-23) Dynamically re-binds `'rhizome-tree-order'` across plugin reload
 * or enable/disable transitions and detaches cleanly on `dispose()`.
 */
export class NotebookNavigatorOrderAdapter implements TreeOrderPort {
	private readonly listeners = new Set<TreeOrderChangeListener>();
	private boundRawPlugin: Record<string, unknown> | null = null;
	private boundUnregister: ((id: string) => void) | undefined;
	private disposed = false;

	private readonly handleExternalUpdate = (): void => {
		if (this.disposed) return;
		for (const listener of [...this.listeners]) {
			try {
				listener();
			} catch {
				// Isolate subscriber errors
			}
		}
	};

	public constructor(
		private readonly app: App,
		private readonly isIgnoredFile: (file: TFile) => boolean,
	) {}

	public isActive(): boolean {
		if (this.disposed) return false;
		const active = discoverActiveNotebookNavigator(this.app);
		this.rebindPluginListener(active);
		return active !== null;
	}

	public computeOrder(): TreeOrderSnapshot {
		if (this.disposed) {
			return { active: false, providerId: null, ranks: EMPTY_RANKS };
		}
		const active = discoverActiveNotebookNavigator(this.app);
		this.rebindPluginListener(active);
		if (!active) {
			return { active: false, providerId: null, ranks: EMPTY_RANKS };
		}

		const settings = parseNnSettings(active.settings);
		const configDirNorm =
			typeof this.app.vault.configDir === 'string' && this.app.vault.configDir.trim() !== ''
				? normalizePath(this.app.vault.configDir.trim()).toLowerCase()
				: '';

		const getFrontmatter = (file: TFile): Record<string, unknown> | null | undefined =>
			this.app.metadataCache.getFileCache(file)?.frontmatter;

		const isConfigFolder = (folder: TFolder): boolean => {
			if (!configDirNorm) return false;
			const lower = normalizePath(folder.path).toLowerCase();
			return lower === configDirNorm || lower.startsWith(`${configDirNorm}/`);
		};

		const resolveSubfolderSortLabel = (
			subfolder: TFolder,
			parsed: NormalizedNnSettings,
		): string => {
			if (!parsed.enableFolderNotes || !parsed.useFrontmatterMetadata) {
				return subfolder.name;
			}
			const expectedBase = resolveExpectedFolderNoteBasename(subfolder.name, parsed);
			if (!expectedBase) return subfolder.name;
			for (const child of subfolder.children) {
				if (
					child instanceof TFile &&
					child.extension.toLowerCase() === 'md' &&
					child.basename === expectedBase
				) {
					return resolveDisplayTitleFromFrontmatter(
						subfolder.name,
						getFrontmatter(child),
						parsed,
					);
				}
			}
			return subfolder.name;
		};

		const ranks = new Map<string, number>();
		let nextRank = 1;

		const visitFolder = (folder: TFolder): void => {
			const isRoot = folder.path === '' || folder.path === '/';
			const parentKey = isRoot ? '/' : folder.path;

			const directNotes: TFile[] = [];
			const directFolders: TFolder[] = [];
			for (const child of folder.children) {
				if (child instanceof TFolder) {
					if (!isConfigFolder(child)) directFolders.push(child);
				} else if (
					child instanceof TFile &&
					child.extension.toLowerCase() === 'md' &&
					!(child as { deleted?: boolean }).deleted &&
					!this.isIgnoredFile(child)
				) {
					directNotes.push(child);
				}
			}

			// Step 1: Hoist Markdown Folder Note (#1 in non-root folder F)
			let hoistedNote: TFile | undefined;
			if (!isRoot) {
				const expectedBase = resolveExpectedFolderNoteBasename(folder.name, settings);
				if (expectedBase !== null) {
					hoistedNote = directNotes.find((f) => f.basename === expectedBase);
					if (hoistedNote) {
						ranks.set(hoistedNote.path, nextRank++);
					}
				}
			}

			// Step 2: Remaining direct notes sorted by effective folder sort option
			const remainingNotes = hoistedNote
				? directNotes.filter((f) => f !== hoistedNote)
				: directNotes;
			sortDirectNotesInFolder(remainingNotes, parentKey, settings, getFrontmatter);
			for (const note of remainingNotes) {
				ranks.set(note.path, nextRank++);
			}

			// Step 3: Direct subfolders ordered by folderChildOrder + natural fallback
			if (directFolders.length === 0) return;
			const byPath = new Map<string, TFolder>();
			const byName = new Map<string, TFolder>();
			for (const sub of directFolders) {
				byPath.set(sub.path, sub);
				byName.set(sub.name, sub);
			}

			const orderedSubfolders: TFolder[] = [];
			const visitedSubfolders = new Set<TFolder>();
			const pinnedList = Object.prototype.hasOwnProperty.call(
				settings.folderChildOrder,
				parentKey,
			)
				? settings.folderChildOrder[parentKey]!
				: isRoot
					? settings.legacyRootFolderOrder
					: [];

			for (const rawEntry of pinnedList) {
				const matched = byPath.get(rawEntry) ?? byName.get(rawEntry);
				if (matched && !visitedSubfolders.has(matched)) {
					visitedSubfolders.add(matched);
					orderedSubfolders.push(matched);
				}
			}

			const unlisted = directFolders.filter((sub) => !visitedSubfolders.has(sub));
			if (unlisted.length > 0) {
				const dir = Object.prototype.hasOwnProperty.call(
					settings.folderTreeSortOverrides,
					parentKey,
				)
					? settings.folderTreeSortOverrides[parentKey]!
					: settings.folderSortOrder;
				const sign = dir === 'alpha-desc' ? -1 : 1;
				const labelByFolder = new Map<TFolder, string>();
				for (const sub of unlisted) {
					labelByFolder.set(sub, resolveSubfolderSortLabel(sub, settings));
				}
				unlisted.sort(
					(a, b) =>
						compareNaturalStrings(labelByFolder.get(a)!, labelByFolder.get(b)!) *
							sign || a.path.localeCompare(b.path),
				);
				orderedSubfolders.push(...unlisted);
			}

			for (const sub of orderedSubfolders) {
				visitFolder(sub);
			}
		};

		const root = this.app.vault.getRoot();
		visitFolder(root);

		return {
			active: true,
			providerId: 'notebook-navigator',
			ranks,
		};
	}

	public subscribe(listener: TreeOrderChangeListener): () => void {
		if (this.disposed) return () => {};
		this.listeners.add(listener);
		this.rebindPluginListener(discoverActiveNotebookNavigator(this.app));
		return () => {
			this.listeners.delete(listener);
			if (this.listeners.size === 0) {
				this.detachBoundListener();
			}
		};
	}

	public notifyExternalStateMaybeChanged(): void {
		if (this.disposed) return;
		this.rebindPluginListener(discoverActiveNotebookNavigator(this.app));
		this.handleExternalUpdate();
	}

	public dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.listeners.clear();
		this.detachBoundListener();
		const current = discoverActiveNotebookNavigator(this.app);
		if (current?.unregisterSettingsUpdateListener) {
			try {
				current.unregisterSettingsUpdateListener(NN_LISTENER_ID);
			} catch {
				// Ignore third-party teardown errors
			}
		}
	}

	private rebindPluginListener(active: NarrowedNnInstance | null): void {
		if (this.listeners.size === 0) {
			this.detachBoundListener();
			return;
		}
		const targetRaw = active?.raw ?? null;
		if (targetRaw === this.boundRawPlugin) return;
		this.detachBoundListener();
		if (active?.registerSettingsUpdateListener) {
			try {
				active.registerSettingsUpdateListener(NN_LISTENER_ID, this.handleExternalUpdate);
				this.boundRawPlugin = active.raw;
				this.boundUnregister = active.unregisterSettingsUpdateListener;
			} catch {
				this.boundRawPlugin = null;
				this.boundUnregister = undefined;
			}
		}
	}

	private detachBoundListener(): void {
		if (this.boundUnregister) {
			try {
				this.boundUnregister(NN_LISTENER_ID);
			} catch {
				// Ignore third-party teardown errors
			}
		}
		this.boundRawPlugin = null;
		this.boundUnregister = undefined;
	}
}
