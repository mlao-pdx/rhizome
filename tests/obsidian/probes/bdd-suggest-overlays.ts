import type { App } from 'obsidian';
import { normOverlayText } from './bdd-modal-overlays';
import { findScenarioLeafForPath } from './bdd-probe-helpers';
import { getEditorSuggestManager } from './bdd-settings-ui-helpers';
import { ProbeError } from './probe-harness';

/** Snapshot of any active `EditorSuggest` popup. */
export interface BddSuggestSnapshot {
	readonly isOpen: boolean;
	readonly items: readonly string[];
	readonly selectedIndex: number;
}

export type BddSuggestAndMenuActionInput =
	| { readonly action: 'acceptSuggestion'; readonly index?: number }
	| { readonly action: 'closeSuggestion' }
	| { readonly action: 'openEditorContextMenu'; readonly path: string }
	| { readonly action: 'clickContextMenuItem'; readonly title: string }
	| { readonly action: 'dismissContextMenu' }
	| { readonly action: 'startDiskReadMonitor' }
	| { readonly action: 'stopDiskReadMonitor' };

interface ActiveDiskReadMonitor {
	readonly reads: string[];
	readonly restore: () => void;
}

function getMonitorHost(): { __rhizomeBddDiskReadMonitor?: ActiveDiskReadMonitor | undefined } {
	return (typeof window !== 'undefined' ? window : globalThis) as unknown as {
		__rhizomeBddDiskReadMonitor?: ActiveDiskReadMonitor | undefined;
	};
}

export function drainDiskReadMonitor(): readonly string[] {
	const host = getMonitorHost();
	const active = host.__rhizomeBddDiskReadMonitor;
	if (!active) return [];
	active.restore();
	host.__rhizomeBddDiskReadMonitor = undefined;
	return [...active.reads];
}

export function checkObsidianCommandAvailable(app: App, commandId: string): boolean {
	const commandsMap = (
		app as unknown as {
			commands?: {
				commands?: Record<
					string,
					{
						checkCallback?: (checking: boolean) => boolean | void;
						editorCheckCallback?: (
							checking: boolean,
							ed: unknown,
							ctx: unknown,
						) => boolean | void;
						editorCallback?: unknown;
						callback?: unknown;
					}
				>;
			};
		}
	).commands?.commands;
	const cmd = commandsMap?.[commandId];
	if (!cmd) return false;
	if (typeof cmd.checkCallback === 'function') {
		return Boolean(cmd.checkCallback(true));
	}
	return typeof cmd.callback === 'function' || typeof cmd.editorCallback === 'function';
}

export function captureSuggestMenuAndNotices(app: App): {
	readonly suggest: BddSuggestSnapshot;
	readonly menuItems: readonly string[];
	readonly notices: readonly string[];
} {
	const es = getEditorSuggestManager(app);
	const suggestContainers =
		typeof document !== 'undefined'
			? Array.from(document.querySelectorAll<HTMLElement>('.suggestion-container'))
			: [];
	const suggestContainer =
		suggestContainers.length > 0 ? suggestContainers[suggestContainers.length - 1]! : null;
	const suggestItemEls = suggestContainer
		? Array.from(suggestContainer.querySelectorAll<HTMLElement>('.suggestion-item'))
		: [];

	const editorSuggestOpen = es
		? typeof es.isShowingSuggestion === 'function'
			? Boolean(es.isShowingSuggestion())
			: Boolean(es.currentSuggest?.isOpen)
		: false;
	const suggestOpen = editorSuggestOpen || suggestItemEls.length > 0;

	const menuItems =
		typeof document !== 'undefined'
			? Array.from(document.querySelectorAll<HTMLElement>('.menu .menu-item'))
					.map((el) =>
						normOverlayText(
							el.querySelector('.menu-item-title')?.textContent ?? el.textContent,
						),
					)
					.filter((t) => t.length > 0)
			: [];

	const notices =
		typeof document !== 'undefined'
			? Array.from(document.querySelectorAll<HTMLElement>('.notice'))
					.map((el) => normOverlayText(el.textContent))
					.filter((t) => t.length > 0)
			: [];

	return {
		suggest: {
			isOpen: suggestOpen,
			items: suggestOpen ? suggestItemEls.map((el) => normOverlayText(el.textContent)) : [],
			selectedIndex: suggestOpen
				? suggestItemEls.findIndex((el) => el.classList.contains('is-selected'))
				: -1,
		},
		menuItems,
		notices,
	};
}

export function tryExecuteSuggestOrMenuAction(
	app: App,
	input: { readonly action: string },
): boolean {
	if (input.action === 'acceptSuggestion') {
		const act = input as Extract<
			BddSuggestAndMenuActionInput,
			{ readonly action: 'acceptSuggestion' }
		>;
		const container =
			typeof document !== 'undefined'
				? document.querySelector<HTMLElement>('.suggestion-container')
				: null;
		const item = container?.querySelectorAll<HTMLElement>('.suggestion-item')[act.index ?? 0];
		if (!item) throw new ProbeError('OVERLAY_NOT_OPEN', 'EditorSuggest popup is not open.');
		item.click();
		return true;
	}
	if (input.action === 'closeSuggestion') {
		const es = getEditorSuggestManager(app);
		es?.currentSuggest?.close?.();
		for (const s of es?.suggests ?? []) s.close?.();
		if (typeof document !== 'undefined') {
			(document.activeElement as HTMLElement | null)?.blur?.();
			for (const el of Array.from(
				document.querySelectorAll<HTMLElement>('.suggestion-container'),
			)) {
				el.remove();
			}
		}
		return true;
	}
	if (input.action === 'openEditorContextMenu') {
		const act = input as Extract<
			BddSuggestAndMenuActionInput,
			{ readonly action: 'openEditorContextMenu' }
		>;
		if (typeof document !== 'undefined') {
			for (const el of Array.from(document.querySelectorAll<HTMLElement>('.menu'))) {
				el.remove();
			}
		}
		const leaf = findScenarioLeafForPath(app, act.path);
		const view = leaf?.view as { editor?: unknown; containerEl?: HTMLElement } | null;
		const cmContent = view?.containerEl?.querySelector<HTMLElement>('.cm-content');
		if (!leaf || !view?.editor || !cmContent) {
			throw new ProbeError(
				'INVALID_INPUT',
				`No open Markdown editor for scenario path "${act.path}".`,
			);
		}
		const cfgVault = app.vault as unknown as {
			getConfig?: (k: string) => unknown;
			setConfig?: (k: string, v: unknown) => void;
		};
		const prevNative = cfgVault.getConfig?.('nativeMenus');
		cfgVault.setConfig?.('nativeMenus', false);
		try {
			const cm = (
				view.editor as {
					cm?: {
						state?: { selection?: { main?: { head?: number } } };
						coordsAtPos?: (
							pos: number,
						) => { left: number; right: number; top: number; bottom: number } | null;
					};
				}
			).cm;
			const head = cm?.state?.selection?.main?.head ?? 0;
			const coords = cm?.coordsAtPos?.(head) ?? null;
			const rect = cmContent.getBoundingClientRect();
			const cx = coords
				? Math.round((coords.left + coords.right) / 2)
				: Math.round(rect.left + 12);
			const cy = coords
				? Math.round((coords.top + coords.bottom) / 2)
				: Math.round(rect.top + 12);
			cmContent.dispatchEvent(
				new MouseEvent('contextmenu', {
					bubbles: true,
					cancelable: true,
					button: 2,
					buttons: 2,
					clientX: cx,
					clientY: cy,
				}),
			);
		} finally {
			cfgVault.setConfig?.('nativeMenus', prevNative);
		}
		return true;
	}
	if (input.action === 'clickContextMenuItem') {
		const act = input as Extract<
			BddSuggestAndMenuActionInput,
			{ readonly action: 'clickContextMenuItem' }
		>;
		const items =
			typeof document !== 'undefined'
				? Array.from(document.querySelectorAll<HTMLElement>('.menu .menu-item'))
				: [];
		const match = items.find(
			(el) =>
				normOverlayText(
					el.querySelector('.menu-item-title')?.textContent ?? el.textContent,
				) === act.title,
		);
		if (!match) {
			throw new ProbeError('OVERLAY_NOT_OPEN', `Context menu item "${act.title}" not found.`);
		}
		match.click();
		return true;
	}
	if (input.action === 'dismissContextMenu') {
		if (typeof document !== 'undefined') {
			for (const el of Array.from(document.querySelectorAll<HTMLElement>('.menu'))) {
				el.remove();
			}
		}
		return true;
	}
	if (input.action === 'startDiskReadMonitor') {
		drainDiskReadMonitor();
		const reads: string[] = [];
		const vaultObj = app.vault as unknown as Record<string, unknown>;
		const origRead = vaultObj['read'] as typeof app.vault.read;
		const origCachedRead = vaultObj['cachedRead'] as typeof app.vault.cachedRead;
		const adapter = app.vault.adapter as unknown as {
			read?: (p: string) => Promise<string>;
		};
		const origAdapterRead = adapter.read;

		const shouldRecord = (targetPath: string): boolean => {
			const stack = new Error().stack ?? '';
			const activePath = app.workspace.getActiveFile()?.path ?? null;
			// Ignore Obsidian's background 2-second autosave `modify` re-scan on the open editor buffer itself,
			// while recording EVERY EditorSuggest read and EVERY read of any non-active vault/config file!
			if (stack.includes('Suggest') || stack.includes('suggest')) return true;
			return targetPath !== activePath;
		};

		app.vault.read = function (file) {
			if (shouldRecord(file.path)) reads.push(`vault.read:${file.path}`);
			return origRead.call(this, file);
		};
		app.vault.cachedRead = function (file) {
			if (shouldRecord(file.path)) reads.push(`vault.cachedRead:${file.path}`);
			return origCachedRead.call(this, file);
		};
		if (typeof origAdapterRead === 'function') {
			adapter.read = function (p: string) {
				if (shouldRecord(p)) reads.push(`adapter.read:${p}`);
				return origAdapterRead.call(this, p);
			};
		}

		getMonitorHost().__rhizomeBddDiskReadMonitor = {
			reads,
			restore: () => {
				vaultObj['read'] = origRead;
				vaultObj['cachedRead'] = origCachedRead;
				if (typeof origAdapterRead === 'function') {
					adapter.read = origAdapterRead;
				}
			},
		};
		return true;
	}
	if (input.action === 'stopDiskReadMonitor') {
		return true;
	}
	return false;
}
