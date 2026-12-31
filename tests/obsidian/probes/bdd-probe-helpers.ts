import type { App, TAbstractFile, TFile, TFolder, WorkspaceLeaf } from 'obsidian';
import { XxHash64Accumulator } from '@core/hash/xxhash64';
import type RhizomePlugin from '../../../src/main';
import type { RhizomeSettings } from '../../../src/settings';
import { assertTestMutationPath } from './probe-harness';

interface TaggedLeaf extends WorkspaceLeaf {
	__rhizomeBddScenarioLeaf?: boolean;
}

/** View modes supported by Live-Obsidian BDD workspace steps. */
export type BddViewMode = 'Reading' | 'Live Preview' | 'Source';

/** Decodes the active `BddViewMode` from a `WorkspaceLeaf`'s serialized view state. */
export function resolveLeafViewMode(leaf: WorkspaceLeaf): BddViewMode {
	const vs = leaf.getViewState();
	const state = (vs.state ?? {}) as { mode?: unknown; source?: unknown };
	if (state.mode === 'preview') {
		return 'Reading';
	}
	return state.source === true ? 'Source' : 'Live Preview';
}

/** Type guard checking whether a `Vault` abstract entry is a `TFile` without runtime `obsidian` imports. */
export function isVaultFile(entry: TAbstractFile | null | undefined): entry is TFile {
	return (
		entry != null &&
		'extension' in entry &&
		!Array.isArray((entry as { children?: unknown }).children)
	);
}

/** Type guard checking whether a `Vault` abstract entry is a `TFolder` without runtime `obsidian` imports. */
export function isVaultFolder(entry: TAbstractFile | null | undefined): entry is TFolder {
	return entry != null && Array.isArray((entry as { children?: unknown }).children);
}

/** Marks a disposable tab leaf opened by a BDD scenario so teardown detaches only test leaves. */
export function markScenarioLeaf(leaf: WorkspaceLeaf): void {
	(leaf as TaggedLeaf).__rhizomeBddScenarioLeaf = true;
}

/** Checks whether `leaf` was opened by a BDD scenario. */
export function isScenarioLeaf(leaf: WorkspaceLeaf): boolean {
	return (leaf as TaggedLeaf).__rhizomeBddScenarioLeaf === true;
}

/** Finds an open scenario leaf currently displaying `filePath`, if any. */
export function findScenarioLeafForPath(app: App, filePath: string): WorkspaceLeaf | null {
	let matched: WorkspaceLeaf | null = null;
	const allowPluginOpenedTestTab = filePath.startsWith('Test/');
	app.workspace.iterateAllLeaves((leaf) => {
		if (matched !== null || (!isScenarioLeaf(leaf) && !allowPluginOpenedTestTab)) return;
		const viewFile = (leaf.view as { file?: { path?: string } | null }).file;
		if (viewFile?.path === filePath) {
			matched = leaf;
		}
	});
	return matched;
}

/** Cleanly unloads scenario leaves and untagged non-quarantined `Test/...` leaves before detaching. */
export async function detachScenarioLeaves(
	app: App,
	quarantinedPrefixes: readonly string[] = [],
): Promise<number> {
	const targets: WorkspaceLeaf[] = [];
	app.workspace.iterateAllLeaves((leaf) => {
		const path = (leaf.view as { file?: { path?: string } | null }).file?.path;
		const untaggedTest =
			typeof path === 'string' &&
			path.startsWith('Test/') &&
			!isQuarantinedTestPath(path, quarantinedPrefixes);
		if (isScenarioLeaf(leaf) || untaggedTest) targets.push(leaf);
	});
	for (const leaf of targets) {
		try {
			await leaf.setViewState({ type: 'empty', state: {} });
		} catch {
			// Ignore if leaf was already detached by workspace state transitions.
		}
		leaf.detach();
	}
	const sidebarLeaves = [...app.workspace.getLeavesOfType('rhizome-inline-properties')];
	for (const sidebarLeaf of sidebarLeaves) {
		sidebarLeaf.detach();
	}
	return targets.length + sidebarLeaves.length;
}

/**
 * Waits for Obsidian's asynchronous `MarkdownPreviewRenderer` to mount Reading-mode DOM sections
 * on `leaf` using `setTimeout` ticks (safe even when the Electron window is occluded on macOS).
 */
export async function awaitLeafReadingPreviewReady(
	leaf: WorkspaceLeaf,
	timeoutMs: number = 3_000,
): Promise<void> {
	if (resolveLeafViewMode(leaf) !== 'Reading') {
		return;
	}
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const viewObj = leaf.view as {
			containerEl?: HTMLElement;
			previewMode?: {
				renderer?: {
					cancelRender?: unknown;
					parsing?: boolean;
					asyncSections?: readonly unknown[];
					onRender?: () => void;
				};
			};
		};
		const renderer = viewObj.previewMode?.renderer;
		if (renderer && !renderer.parsing && Boolean(renderer.cancelRender)) {
			// When the Obsidian window is occluded on macOS, Chromium throttles requestAnimationFrame;
			// invoking onRender() flushes queued preview section mounting without stealing OS focus.
			renderer.onRender?.();
		}
		const sizer = viewObj.containerEl?.querySelector<HTMLElement>('.markdown-preview-sizer');
		const renderedBodySections = sizer
			? Array.from(sizer.children).filter(
					(child) =>
						!child.classList.contains('markdown-preview-pusher') &&
						!child.classList.contains('mod-header') &&
						!child.classList.contains('mod-footer') &&
						!child.classList.contains('frontmatter') &&
						!child.classList.contains('el-yaml'),
				)
			: [];
		const asyncCount = Array.isArray(renderer?.asyncSections)
			? renderer.asyncSections.length
			: 0;
		const hasHeldStandby = sizer?.querySelector('[data-rhizome-standby="true"]') !== null;
		const rendererBusy =
			Boolean(renderer?.cancelRender) ||
			renderer?.parsing === true ||
			(asyncCount > 0 && !hasHeldStandby);
		if (!rendererBusy && renderedBodySections.length > 0) break;
		await new Promise<void>((r) => window.setTimeout(r, 16));
	}
	await new Promise<void>((r) => window.setTimeout(r, 16));
}

/** Dismisses open `.modal-container` modals via `.modal-close-button` or `.modal-bg` backdrop. */
export function dismissOpenModals(): number {
	if (typeof document === 'undefined') return 0;
	const containers = Array.from(document.querySelectorAll<HTMLElement>('.modal-container'));
	for (const container of containers) {
		const closeBtn = container.querySelector<HTMLElement>('.modal-close-button');
		const bgEl = container.querySelector<HTMLElement>('.modal-bg');
		if (closeBtn) closeBtn.click();
		else if (bgEl) bgEl.click();
		if (container.isConnected) container.remove();
	}
	return containers.length;
}

/** Deep-clones a `RhizomeSettings` snapshot. */
export function cloneRhizomeSettings(settings: RhizomeSettings): RhizomeSettings {
	const cloned: RhizomeSettings = {
		rhizomeFolder: settings.rhizomeFolder,
		newNoteDefaultFolderRung: settings.newNoteDefaultFolderRung,
		newNoteFallbackFolder: settings.newNoteFallbackFolder,
		templateMappings: (settings.templateMappings ?? []).map((m) => ({
			folder: m.folder,
			template: m.template,
		})),
		templateCommandIds: { ...(settings.templateCommandIds ?? {}) },
		excludedFolders: [...(settings.excludedFolders ?? [])],
		collapsePlainComments: Boolean(settings.collapsePlainComments),
		autoFormatCodeBlocks: Boolean(settings.autoFormatCodeBlocks),
		loggingEnabled: settings.loggingEnabled,
	};
	if (settings.rhizomeFolderInitialized !== undefined) {
		cloned.rhizomeFolderInitialized = Boolean(settings.rhizomeFolderInitialized);
	}
	return cloned;
}

function settingFieldEquals(
	a: RhizomeSettings,
	b: RhizomeSettings,
	key: keyof RhizomeSettings,
): boolean {
	if (key === 'excludedFolders') {
		const exA = a.excludedFolders ?? [];
		const exB = b.excludedFolders ?? [];
		return exA.length === exB.length && exA.every((item, idx) => item === exB[idx]);
	}
	if (key === 'templateMappings') {
		const mapA = a.templateMappings ?? [];
		const mapB = b.templateMappings ?? [];
		return (
			mapA.length === mapB.length &&
			mapA.every(
				(item, idx) =>
					item.folder === mapB[idx]?.folder && item.template === mapB[idx]?.template,
			)
		);
	}
	if (key === 'templateCommandIds') {
		const idsA = a.templateCommandIds ?? {};
		const idsB = b.templateCommandIds ?? {};
		const keysA = Object.keys(idsA);
		const keysB = Object.keys(idsB);
		return keysA.length === keysB.length && keysA.every((k) => idsA[k] === idsB[k]);
	}
	return a[key] === b[key];
}

/**
 * Restores drifted `RhizomeSettings` keys cleanly. When restoring `rhizomeFolder` back to a
 * non-`Test/` author folder (`afterEach` / `teardown`), updates settings and index exclusions
 * without calling `ensureRhizomeAuthoringFolders` on the author's real vault directory so
 * `authorFolderDigests` stays byte-for-byte invariant across the BDD suite.
 */
export async function applySettingsViaSettingTab(
	plugin: RhizomePlugin,
	target: RhizomeSettings,
	keys: ReadonlyArray<keyof RhizomeSettings>,
): Promise<void> {
	for (const key of keys) {
		if (!settingFieldEquals(plugin.settings, target, key)) {
			if (key === 'rhizomeFolder' && !target.rhizomeFolder.startsWith('Test/')) {
				const prevFallback = plugin.settings.newNoteFallbackFolder;
				plugin.settings = {
					...plugin.settings,
					rhizomeFolder: target.rhizomeFolder,
					...(target.rhizomeFolderInitialized !== undefined
						? { rhizomeFolderInitialized: Boolean(target.rhizomeFolderInitialized) }
						: {}),
				};
				await plugin.saveSettings();
				plugin.handleRhizomeFolderChanged?.();
				plugin.diagnosticsPanel?.sync();
				if (plugin.settings.loggingEnabled) {
					await plugin.loggerAdapter?.ensureLogsDirectory();
				}
				if (plugin.settings.newNoteFallbackFolder !== prevFallback) {
					plugin.codeBlockRenderCache?.clear();
					plugin.activeQueryRoster?.resetAll();
					plugin.settingTab?.update();
				}
				continue;
			}
			const nextVal =
				key === 'excludedFolders'
					? [...(target.excludedFolders ?? [])]
					: key === 'templateMappings'
						? (target.templateMappings ?? []).map((m) => ({ ...m }))
						: key === 'templateCommandIds'
							? { ...(target.templateCommandIds ?? {}) }
							: target[key];
			await plugin.settingTab.setControlValue(key, nextVal);
		}
	}
	if (
		target.rhizomeFolderInitialized !== undefined &&
		plugin.settings.rhizomeFolderInitialized !== Boolean(target.rhizomeFolderInitialized)
	) {
		plugin.settings = {
			...plugin.settings,
			rhizomeFolderInitialized: Boolean(target.rhizomeFolderInitialized),
		};
		await plugin.saveSettings();
	}
}

/** Checks whether `path` falls inside any preserved `Test/...` quarantine prefix. */
export function isQuarantinedTestPath(
	path: string,
	quarantinedPrefixes: readonly string[],
): boolean {
	return quarantinedPrefixes.some((p) => path === p || path.startsWith(`${p}/`));
}

/** Trashes all non-quarantined files and empty child folders under `Test/` via `FileManager.trashFile`. */
export async function trashNonQuarantinedTestEntries(
	app: App,
	quarantinedPrefixes: readonly string[],
): Promise<string[]> {
	const root = app.vault.getAbstractFileByPath('Test');
	if (!isVaultFolder(root)) return [];

	const files: TFile[] = [];
	const folders: TFolder[] = [];
	const visit = (folder: TFolder): void => {
		for (const child of [...folder.children]) {
			if (isQuarantinedTestPath(child.path, quarantinedPrefixes)) continue;
			if (isVaultFile(child)) {
				files.push(child);
			} else if (isVaultFolder(child)) {
				visit(child);
				folders.push(child);
			}
		}
	};
	visit(root);

	const trashed: string[] = [];
	for (const file of files) {
		assertTestMutationPath(file.path, app.vault.configDir);
		await app.fileManager.trashFile(file);
		trashed.push(file.path);
	}
	for (const folder of folders) {
		const live = app.vault.getAbstractFileByPath(folder.path);
		if (isVaultFolder(live) && live.children.length === 0) {
			assertTestMutationPath(live.path, app.vault.configDir);
			await app.fileManager.trashFile(live);
			trashed.push(live.path);
		}
	}
	return trashed;
}

function updateAccumulatorWithBytes(acc: XxHash64Accumulator, bytes: Uint8Array): void {
	acc.updateU32(bytes.byteLength);
	let i = 0;
	const limit = bytes.byteLength - 3;
	while (i < limit) {
		const word =
			bytes[i]! | (bytes[i + 1]! << 8) | (bytes[i + 2]! << 16) | (bytes[i + 3]! << 24);
		acc.updateU32(word);
		i += 4;
	}
	while (i < bytes.byteLength) {
		acc.updateU32(bytes[i]!);
		i++;
	}
}

/** Computes recursive xxHash64 path + raw-byte content digests for each unique folder path. */
export async function computeVaultFolderDigests(
	app: App,
	folderPaths: readonly string[],
): Promise<Record<string, string>> {
	const adapter = app.vault.adapter;
	const unique = [
		...new Set(
			folderPaths.map((p) => p.trim().replace(/^\/+|\/+$/g, '')).filter((p) => p.length > 0),
		),
	];
	const digests: Record<string, string> = {};
	for (const rootPath of unique) {
		const acc = new XxHash64Accumulator();
		acc.updateString(rootPath);
		if (!(await adapter.exists(rootPath))) {
			acc.updateString('__FOLDER_ABSENT__');
			digests[rootPath] = acc.digest().hex;
			continue;
		}
		acc.updateString('__FOLDER_PRESENT__');
		const walk = async (dirPath: string): Promise<void> => {
			const listed = await adapter.list(dirPath);
			for (const sub of [...listed.folders].sort()) {
				acc.updateString(`D:${sub}`);
				await walk(sub);
			}
			for (const filePath of [...listed.files].sort()) {
				acc.updateString(`F:${filePath}`);
				const buf = await adapter.readBinary(filePath);
				updateAccumulatorWithBytes(acc, new Uint8Array(buf));
			}
		};
		await walk(rootPath);
		digests[rootPath] = acc.digest().hex;
	}
	return digests;
}
