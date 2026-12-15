import { normalizePath } from 'obsidian';
import { EMPTY_FROZEN_ARRAY } from '@core/search';
import {
	isPathInTemplateFolders,
	type TemplateFolderConfig,
	type VaultQueryMatch,
} from '@core/templates';
import type RhizomePlugin from '../main';

/** Single staged `CreateBlock` output recorded at its 1-based opening fence line. */
export interface StagedPreviewCreateBlock {
	readonly fenceStartLine: number;
	readonly match: VaultQueryMatch;
}

/** Ephemeral preview state stored per `ActiveNote.path` by `Collect template inputs`. */
export interface TemplatePreviewSnapshot {
	readonly input: Readonly<Record<string, unknown>>;
	readonly stagedBlocks: readonly StagedPreviewCreateBlock[];
	readonly finalCreated: readonly VaultQueryMatch[];
}

function normalizeSnapshotKey(rawPath: string): string {
	const trimmed = rawPath.trim();
	return trimmed.length > 0 ? normalizePath(trimmed) : '';
}

function collectOpenMarkdownPaths(plugin: RhizomePlugin): Set<string> {
	const openPaths = new Set<string>();
	for (const leaf of plugin.app.workspace.getLeavesOfType('markdown')) {
		const viewFile = (leaf.view as { readonly file?: { readonly path?: unknown } | null })
			?.file;
		if (typeof viewFile?.path === 'string' && viewFile.path.length > 0) {
			openPaths.add(normalizeSnapshotKey(viewFile.path));
			continue;
		}
		const leafWithState = leaf as {
			readonly getViewState?: () => { readonly state?: Record<string, unknown> };
		};
		const stateFile =
			typeof leafWithState.getViewState === 'function'
				? leafWithState.getViewState()?.state?.['file']
				: undefined;
		if (typeof stateFile === 'string' && stateFile.length > 0) {
			openPaths.add(normalizeSnapshotKey(stateFile));
		}
	}
	const activeFile = plugin.app.workspace.getActiveFile();
	if (activeFile && typeof activeFile.path === 'string' && activeFile.path.length > 0) {
		openPaths.add(normalizeSnapshotKey(activeFile.path));
	}
	return openPaths;
}

/**
 * Lifecycle-owned ephemeral store holding `@input` and simulated `@created` snapshots collected
 * via **Collect template inputs** for open notes inside `templates/`, `partials/`, and `layouts/`.
 */
export class TemplatePreviewInputStore {
	private readonly snapshots = new Map<string, TemplatePreviewSnapshot>();

	public has(path: string): boolean {
		const key = normalizeSnapshotKey(path);
		return key.length > 0 && this.snapshots.has(key);
	}

	public get(path: string): TemplatePreviewSnapshot | undefined {
		const key = normalizeSnapshotKey(path);
		return key.length > 0 ? this.snapshots.get(key) : undefined;
	}

	public set(path: string, snapshot: TemplatePreviewSnapshot): void {
		const key = normalizeSnapshotKey(path);
		if (key.length === 0) return;
		this.snapshots.set(
			key,
			Object.freeze({
				input: snapshot.input,
				stagedBlocks: Object.freeze([...snapshot.stagedBlocks]),
				finalCreated: Object.freeze([...snapshot.finalCreated]),
			}),
		);
	}

	public delete(path: string): boolean {
		const key = normalizeSnapshotKey(path);
		return key.length > 0 ? this.snapshots.delete(key) : false;
	}

	public clear(): void {
		this.snapshots.clear();
	}

	/**
	 * Resolves the simulated `{{ @created }}` list visible to a block opening at 1-based
	 * `fenceStartLine` (`entry.fenceStartLine < fenceStartLine`), or `finalCreated` when `<= 0`.
	 */
	public resolveCreatedForFenceLine(
		path: string,
		fenceStartLine: number,
	): readonly VaultQueryMatch[] {
		const snap = this.get(path);
		if (!snap) return EMPTY_FROZEN_ARRAY;
		if (!Number.isFinite(fenceStartLine) || fenceStartLine <= 0) {
			return snap.finalCreated;
		}
		const byLower = new Map<string, VaultQueryMatch>();
		const order: string[] = [];
		for (const entry of snap.stagedBlocks) {
			if (entry.fenceStartLine >= fenceStartLine) continue;
			const lower = normalizePath(entry.match.file.path).toLowerCase();
			if (!byLower.has(lower)) order.push(lower);
			byLower.set(lower, entry.match);
		}
		return order.length === 0
			? EMPTY_FROZEN_ARRAY
			: Object.freeze(order.map((k) => byLower.get(k)!));
	}

	/** Evicts snapshots whose paths no longer reside inside `templates/`, `partials/`, or `layouts/`. */
	public pruneOutsideTemplateFolders(folderConfig: TemplateFolderConfig): void {
		for (const key of [...this.snapshots.keys()]) {
			if (!isPathInTemplateFolders(key, folderConfig)) {
				this.snapshots.delete(key);
			}
		}
	}

	/** Evicts snapshots for notes that have zero open Markdown leaves in the workspace. */
	public evictClosedLeaves(plugin: RhizomePlugin): void {
		if (this.snapshots.size === 0) return;
		const openPaths = collectOpenMarkdownPaths(plugin);
		for (const key of [...this.snapshots.keys()]) {
			if (!openPaths.has(key)) {
				this.snapshots.delete(key);
			}
		}
	}

	/** Migrates or evicts a stored snapshot when its note is renamed. */
	public handleRename(
		oldPath: string,
		newPath: string,
		folderConfig: TemplateFolderConfig,
	): void {
		const oldKey = normalizeSnapshotKey(oldPath);
		if (oldKey.length === 0) return;
		const existing = this.snapshots.get(oldKey);
		if (!existing) return;
		this.snapshots.delete(oldKey);
		const newKey = normalizeSnapshotKey(newPath);
		if (newKey.length > 0 && isPathInTemplateFolders(newKey, folderConfig)) {
			this.snapshots.set(newKey, existing);
		}
	}

	/** Registers automatic workspace/vault cleanup listeners on `plugin`. */
	public register(plugin: RhizomePlugin): void {
		plugin.register(() => this.clear());
		plugin.registerEvent(
			plugin.app.workspace.on('layout-change', () => this.evictClosedLeaves(plugin)),
		);
		plugin.registerEvent(
			plugin.app.vault.on('rename', (file, oldPath) => {
				if (typeof oldPath === 'string' && typeof file?.path === 'string') {
					this.handleRename(oldPath, file.path, plugin.getTemplateFolderConfig());
				}
			}),
		);
		plugin.registerEvent(
			plugin.app.vault.on('delete', (file) => {
				if (typeof file?.path === 'string') {
					this.delete(file.path);
				}
			}),
		);
	}
}
