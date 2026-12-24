import { XxHash64Accumulator } from '@core/hash/xxhash64';
import type { TaskBlockEntry, TaskBlockIndexPort } from '@ports/task-block-index-port';
import type RhizomePlugin from '../main';
import { MentionIndex } from './mention-index';
import type { NotebookNavigatorOrderAdapter } from './notebook-navigator-order-adapter';
import type { VaultTreeOrderIndex } from './vault-tree-order-index';
import type { BodyExportsChangeEvent, BodyTasksChangeEvent } from './body-scan-prehydration';

export interface EffectiveTaskIdSnapshot {
	readonly conflicted: boolean;
	readonly entry: TaskBlockEntry | undefined;
}

export function compareStringsLex(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

export function compareTaskEntries(a: TaskBlockEntry, b: TaskBlockEntry): number {
	const pathCmp = compareStringsLex(a.path, b.path);
	return pathCmp !== 0 ? pathCmp : a.taskIndex - b.taskIndex;
}

export function taskSnapshotsEqual(
	a: EffectiveTaskIdSnapshot,
	b: EffectiveTaskIdSnapshot,
): boolean {
	if (a.conflicted !== b.conflicted) return false;
	const ea = a.entry;
	const eb = b.entry;
	if (ea === eb) return true;
	if (!ea || !eb) return false;
	if (
		ea.path !== eb.path ||
		ea.taskIndex !== eb.taskIndex ||
		ea.status !== eb.status ||
		ea.text !== eb.text ||
		ea.recurrence !== eb.recurrence ||
		ea.dependsOn.length !== eb.dependsOn.length
	) {
		return false;
	}
	for (let i = 0; i < ea.dependsOn.length; i++) {
		if (ea.dependsOn[i] !== eb.dependsOn[i]) return false;
	}
	return true;
}

export function hashTaskBlockEntry(acc: XxHash64Accumulator, e: TaskBlockEntry): void {
	acc.updateString(e.path);
	acc.updateU32(e.taskIndex);
	acc.updateString(e.status);
	acc.updateString(e.text);
	acc.updateValue(e.recurrence);
	acc.updateU32(e.dependsOn.length);
	for (let i = 0; i < e.dependsOn.length; i++) {
		acc.updateString(e.dependsOn[i]!);
	}
}

export function computeHeadingStructureKey(
	headings:
		| ReadonlyArray<{
				readonly level?: number;
				readonly position?: { readonly start?: { readonly line?: number } };
		  }>
		| null
		| undefined,
): string {
	if (!headings || headings.length === 0) return '';
	const parts: string[] = [];
	for (let i = 0; i < headings.length; i++) {
		const h = headings[i]!;
		parts.push(`${h.position?.start?.line ?? -1}:${h.level ?? 0}`);
	}
	return parts.join(',');
}

/**
 * Computes a deterministic xxhash64 hex digest over the current `TaskBlockIndexPort`
 * resolution state of every consulted task ID (`'conflicted'`, `'missing'`, or active entry).
 */
export function computeTaskIdsStateHash(
	taskBlockIndex: TaskBlockIndexPort | undefined,
	taskIds: readonly string[] | undefined,
): string | undefined {
	if (!taskIds || taskIds.length === 0) return undefined;
	const sorted = [...new Set(taskIds)].sort(compareStringsLex);
	if (sorted.length === 0) return undefined;
	const acc = new XxHash64Accumulator();
	acc.updateU32(sorted.length);
	for (const id of sorted) {
		acc.updateString(id);
		if (!taskBlockIndex) {
			acc.updateU32(0);
			continue;
		}
		if (taskBlockIndex.isConflicted(id)) {
			acc.updateU32(2);
			continue;
		}
		const entry = taskBlockIndex.get(id);
		if (entry === undefined) {
			acc.updateU32(0);
			continue;
		}
		acc.updateU32(1);
		hashTaskBlockEntry(acc, entry);
	}
	return acc.digest().hex;
}

export function propagateBodyTasksChangeEvent(
	plugin: RhizomePlugin,
	evt: BodyTasksChangeEvent,
	isReadyForLiveInvalidation: boolean,
	scheduleRefresh: () => void,
): void {
	if (evt.kind === 'clear') {
		plugin.taskBlockIndex.clear();
		return;
	}
	const summary =
		evt.kind === 'rename'
			? plugin.taskBlockIndex.renameNote(evt.oldPath, evt.newPath)
			: evt.kind === 'delete'
				? plugin.taskBlockIndex.deleteNote(evt.path)
				: plugin.taskBlockIndex.upsertNote(evt.path, evt.tasks);
	if (!isReadyForLiveInvalidation || !summary.changed) return;
	if (summary.affectedIds.size > 0) {
		plugin.inlineHostResolver.notifyTaskIdsChanged?.(summary.affectedIds);
		const staleExports = plugin.exportValueCache?.invalidateByTaskIds?.(summary.affectedIds);
		if (staleExports && staleExports.size > 0) {
			plugin.inlineImportCoordinator?.notifyChangedPaths(staleExports);
		}
	}
	if (plugin.activeQueryRoster.size > 0) scheduleRefresh();
}

export function propagateBodyExportsChangeEvent(
	plugin: RhizomePlugin,
	evt: BodyExportsChangeEvent,
	isReadyForLiveInvalidation: boolean,
	scheduleRefresh: () => void,
): void {
	if (evt.kind === 'clear') {
		plugin.exportGraph?.clear();
		plugin.exportValueCache?.clear();
		plugin.handleEditorAppearanceSettingsChanged();
		return;
	}
	if (evt.kind === 'rename') {
		const moved = plugin.exportGraph?.renameNote(evt.oldPath, evt.newPath);
		if (moved) {
			plugin.exportValueCache?.renameNote(
				evt.oldPath,
				evt.newPath,
				moved.movedProducers,
				moved.overwrittenEvictedIds,
			);
		}
		plugin.inlineImportCoordinator?.notifyAll();
		plugin.handleEditorAppearanceSettingsChanged();
		if (plugin.activeQueryRoster.size > 0) scheduleRefresh();
		return;
	}
	if (!isReadyForLiveInvalidation) {
		plugin.exportGraph?.seedNoteFromHydration(
			evt.path,
			evt.kind === 'delete' ? [] : evt.codeblocks,
		);
		return;
	}
	const delta =
		evt.kind === 'delete'
			? plugin.exportGraph?.deleteNote(evt.path)
			: plugin.exportGraph?.upsertNote(evt.path, evt.codeblocks);
	if (delta?.changed) {
		plugin.exportValueCache?.applyGraphDelta(delta);
		plugin.inlineImportCoordinator?.notifyChangedPaths(delta.affectedCanonicalPaths);
		plugin.handleEditorAppearanceSettingsChanged();
		if (plugin.activeQueryRoster.size > 0) scheduleRefresh();
	}
}

export class InlineTaskDependencyTracker {
	private readonly idsByHostPath = new Map<string, Set<string>>();

	record(hostPath: string, taskId: string): void {
		if (!hostPath || !taskId) return;
		let set = this.idsByHostPath.get(hostPath);
		if (!set) {
			set = new Set<string>();
			this.idsByHostPath.set(hostPath, set);
		}
		set.add(taskId);
	}

	clearPath(hostPath: string): void {
		this.idsByHostPath.delete(hostPath);
	}

	renamePath(oldPath: string, newPath: string): void {
		const prev = this.idsByHostPath.get(oldPath);
		if (!prev) return;
		this.idsByHostPath.delete(oldPath);
		const target = this.idsByHostPath.get(newPath);
		if (!target) {
			this.idsByHostPath.set(newPath, prev);
		} else {
			for (const id of prev) target.add(id);
		}
	}

	clearAll(): void {
		this.idsByHostPath.clear();
	}

	matchingHostPaths(affectedIds: ReadonlySet<string>): string[] {
		if (affectedIds.size === 0 || this.idsByHostPath.size === 0) return [];
		const out: string[] = [];
		for (const [hostPath, set] of this.idsByHostPath.entries()) {
			for (const id of affectedIds) {
				if (set.has(id)) {
					out.push(hostPath);
					break;
				}
			}
		}
		return out;
	}
}

export function propagateTreeOrderChangedEvent(
	plugin: RhizomePlugin,
	isLive: boolean,
	scheduleRefresh: () => void,
): void {
	const stalePaths = plugin.exportValueCache?.invalidateStaleEvaluatedProducers();
	if (stalePaths && stalePaths.size > 0) {
		plugin.inlineImportCoordinator?.notifyChangedPaths(stalePaths);
	}
	if (!isLive) return;
	plugin.inlineHostResolver.notifyTreeOrderChanged();
	if (
		plugin.activeQueryRoster.hasTreeOrderSubscribers() ||
		(stalePaths !== undefined && stalePaths.size > 0 && plugin.activeQueryRoster.size > 0)
	) {
		scheduleRefresh();
	}
}

export function registerTreeOrderVaultListeners(
	plugin: RhizomePlugin,
	treeOrderAdapter: NotebookNavigatorOrderAdapter,
	treeOrderIndex: VaultTreeOrderIndex,
): void {
	plugin.registerEvent(plugin.app.vault.on('create', () => treeOrderIndex.scheduleRecompute()));
	plugin.registerEvent(
		(
			plugin.app.vault as unknown as {
				on(name: 'raw', cb: (path: string) => void): ReturnType<typeof plugin.app.vault.on>;
			}
		).on('raw', (rawPath) => {
			const cfg = plugin.app.vault.configDir;
			if (
				rawPath === `${cfg}/plugins/notebook-navigator/data.json` ||
				rawPath === `${cfg}/community-plugins.json`
			) {
				treeOrderAdapter.notifyExternalStateMaybeChanged();
			}
		}),
	);
	plugin.app.workspace.onLayoutReady(() => {
		treeOrderAdapter.notifyExternalStateMaybeChanged();
	});
}

export function createVaultMentionIndex(
	plugin: RhizomePlugin,
	isIndexExcluded: (path: string) => boolean,
	getLocale: () => string,
): MentionIndex {
	const idx = new MentionIndex({
		getProseIndex: () => plugin.bodyScanCache.hydratedProseIndex,
		getProseRevision: () => plugin.bodyScanCache.proseRevision,
		getBacklinkSnapshot: () =>
			plugin.backlinkIndex.isBuilt
				? plugin.backlinkIndex.currentSnapshot
				: plugin.backlinkIndex.snapshot(),
		getBacklinkProjectionRevision: () => plugin.backlinkIndex.projectionRevision,
		getLiveDocuments: function* () {
			for (const [, doc] of plugin.documentCache.entries()) yield doc;
		},
		getLiveDocumentCount: () => plugin.documentCache.size,
		getDocumentByPath: (p) => plugin.documentCache.get(p),
		getFileByPath: (p) => plugin.app.vault.getFileByPath(p),
		isEligibleSource: (p) => !isIndexExcluded(p),
		getDocumentMutationRevision: () => plugin.documentCache.mutationRevision,
		getLocale,
	});
	plugin.bodyScanCache.setLocaleResolver(getLocale);
	plugin.activeQueryRoster.setMentionIndex(idx);
	plugin.inlineHostResolver.setMentionIndex(idx);
	return idx;
}

export function propagateProseChangedEvent(
	plugin: RhizomePlugin,
	isLive: boolean,
	scheduleRefresh: () => void,
	changedPaths?: ReadonlySet<string>,
): void {
	const stalePaths = plugin.exportValueCache?.invalidateStaleEvaluatedProducers();
	if (stalePaths && stalePaths.size > 0) {
		plugin.inlineImportCoordinator?.notifyChangedPaths(stalePaths);
	}
	if (!isLive) return;
	plugin.inlineHostResolver.notifyProseChanged(changedPaths);
	if (plugin.activeQueryRoster.size > 0) {
		scheduleRefresh();
	}
}
