import type { App } from 'obsidian';
import {
	type BddModalActionInput,
	type BddModalKind,
	type BddModalSnapshot,
	type BddPromptFieldSnapshot,
	type BddSuggestItemSnapshot,
	captureTopModalSnapshot,
	tryExecuteModalOverlayAction,
} from './bdd-modal-overlays';
import { markScenarioLeaf } from './bdd-probe-helpers';
import {
	type BddSettingsModalSnapshot,
	type BddSettingsUiAction,
	captureSettingsUiSnapshot,
	tryExecuteSettingsUiAction,
} from './bdd-settings-ui-helpers';
import {
	type BddSuggestAndMenuActionInput,
	type BddSuggestSnapshot,
	captureSuggestMenuAndNotices,
	checkObsidianCommandAvailable,
	drainDiskReadMonitor,
	tryExecuteSuggestOrMenuAction,
} from './bdd-suggest-overlays';
import { defineProbe, ProbeError, requireDevRhizomePlugin } from './probe-harness';

export type {
	BddModalKind,
	BddModalSnapshot,
	BddPromptFieldSnapshot,
	BddSettingsModalSnapshot,
	BddSuggestItemSnapshot,
	BddSuggestSnapshot,
};

/** Snapshot of the floating non-modal diagnostic logging recorder (`.rhizome-log-panel`). */
export interface BddLoggingPanelSnapshot {
	readonly isVisible: boolean;
}

/** Combined snapshot returned after every `bdd-ui-overlays` call. */
export interface BddUiOverlaysSnapshot {
	readonly modal: BddModalSnapshot | null;
	readonly settings: BddSettingsModalSnapshot;
	readonly loggingPanel: BddLoggingPanelSnapshot;
	readonly suggest: BddSuggestSnapshot;
	readonly menuItems: readonly string[];
	readonly notices: readonly string[];
	readonly checkedCommandAvailable?: boolean | undefined;
	readonly recordedDiskReads?: readonly string[] | undefined;
}

/** Discriminated input union for `bdd-ui-overlays` inspection and actions. */
export type BddUiOverlaysInput =
	| { readonly action: 'inspect' }
	| { readonly action: 'checkCommand'; readonly commandId: string }
	| { readonly action: 'addLoggingPanelMarker'; readonly note: string }
	| { readonly action: 'clickLoggingPanelButton'; readonly buttonText: string }
	| BddSettingsUiAction
	| BddModalActionInput
	| BddSuggestAndMenuActionInput;

function markAnyOpenedTestLeaves(app: App): void {
	app.workspace.iterateAllLeaves((leaf) => {
		const path = (leaf.view as { file?: { path?: string } | null })?.file?.path;
		if (typeof path === 'string' && path.startsWith('Test/')) {
			markScenarioLeaf(leaf);
		}
	});
}

function captureLoggingPanelSnapshot(app: App): BddLoggingPanelSnapshot {
	const root = app.workspace.containerEl?.querySelector<HTMLElement>('.rhizome-log-panel');
	return { isVisible: Boolean(root) };
}

function captureUiOverlaysSnapshot(
	app: App,
	savedRhizomeFolder: string,
	checkedCommandAvailable?: boolean,
	recordedDiskReads?: readonly string[],
): BddUiOverlaysSnapshot {
	const modal = captureTopModalSnapshot(app);
	const settings = captureSettingsUiSnapshot(app, savedRhizomeFolder);
	const loggingPanel = captureLoggingPanelSnapshot(app);
	const { suggest, menuItems, notices } = captureSuggestMenuAndNotices(app);
	return {
		modal,
		settings,
		loggingPanel,
		suggest,
		menuItems,
		notices,
		...(checkedCommandAvailable !== undefined ? { checkedCommandAvailable } : {}),
		...(recordedDiskReads !== undefined ? { recordedDiskReads } : {}),
	};
}

export default defineProbe<BddUiOverlaysInput, BddUiOverlaysSnapshot>(async ({ app, input }) => {
	const plugin = requireDevRhizomePlugin(app);
	let checkedCommandAvailable: boolean | undefined;
	let recordedDiskReads: readonly string[] | undefined;

	if (await tryExecuteSettingsUiAction(app, plugin, input)) {
		// Handled by settings UI helper.
	} else if (input.action === 'addLoggingPanelMarker') {
		const root = app.workspace.containerEl?.querySelector<HTMLElement>('.rhizome-log-panel');
		const inp = root?.querySelector<HTMLInputElement>('.rhizome-log-panel-input');
		const addBtn = root
			? Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(
					(b) => (b.textContent ?? '').trim() === 'Add note',
				)
			: undefined;
		if (!inp || !addBtn) {
			throw new ProbeError('OVERLAY_NOT_OPEN', 'Diagnostic logging panel is not visible.');
		}
		inp.value = input.note;
		inp.dispatchEvent(new Event('input', { bubbles: true }));
		addBtn.click();
	} else if (input.action === 'clickLoggingPanelButton') {
		const root = app.workspace.containerEl?.querySelector<HTMLElement>('.rhizome-log-panel');
		const btn = root
			? Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(
					(b) => (b.textContent ?? '').trim() === input.buttonText,
				)
			: undefined;
		if (!btn) {
			throw new ProbeError(
				'OVERLAY_NOT_OPEN',
				`Diagnostic logging panel button "${input.buttonText}" not found.`,
			);
		}
		btn.click();
	} else if (input.action === 'checkCommand') {
		checkedCommandAvailable = checkObsidianCommandAvailable(app, input.commandId);
	} else if (input.action === 'stopDiskReadMonitor') {
		recordedDiskReads = drainDiskReadMonitor();
	} else if (tryExecuteModalOverlayAction(app, input)) {
		// Handled by modal overlay helper.
	} else if (tryExecuteSuggestOrMenuAction(app, input)) {
		// Handled by EditorSuggest / context menu helper.
	} else if (input.action !== 'inspect') {
		throw new ProbeError(
			'INVALID_INPUT',
			`Unsupported overlay action: ${JSON.stringify(input)}`,
		);
	}

	if (
		typeof window !== 'undefined' &&
		input.action !== 'inspect' &&
		input.action !== 'checkCommand'
	) {
		await new Promise<void>((resolve) => window.setTimeout(resolve, 16));
	}
	await plugin.devFlushAndSettle();
	markAnyOpenedTestLeaves(app);

	return captureUiOverlaysSnapshot(
		app,
		plugin.settings.rhizomeFolder,
		checkedCommandAvailable,
		recordedDiskReads,
	);
});
