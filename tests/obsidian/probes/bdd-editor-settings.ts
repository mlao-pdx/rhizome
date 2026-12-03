import type { Editor, ViewState, WorkspaceLeaf } from 'obsidian';
import type { RhizomeSettings } from '../../../src/settings';
import {
	awaitLeafReadingPreviewReady,
	type BddViewMode,
	findScenarioLeafForPath,
	isVaultFile,
	markScenarioLeaf,
	resolveLeafViewMode,
} from './bdd-probe-helpers';
import {
	assertTestMutationPath,
	defineProbe,
	ProbeError,
	requireDevRhizomePlugin,
} from './probe-harness';

/** Discriminated input union for `bdd-editor-settings` Rung 1 & Rung 2 operations. */
export type BddEditorSettingsInput =
	| {
			readonly action: 'openNote';
			readonly path: string;
			readonly mode?: BddViewMode | undefined;
	  }
	| {
			readonly action: 'switchMode';
			readonly path: string;
			readonly mode: BddViewMode;
	  }
	| {
			readonly action: 'editorEdit';
			readonly path: string;
			readonly operation: 'setValue' | 'appendLine';
			readonly text: string;
	  }
	| {
			readonly action: 'updateSetting';
			readonly key: keyof RhizomeSettings;
			readonly value: unknown;
	  };

/** Output returned by `bdd-editor-settings` operations. */
export interface BddEditorSettingsOutput {
	readonly action: BddEditorSettingsInput['action'];
	readonly path?: string | undefined;
	readonly activeMode?: BddViewMode | undefined;
	readonly settings?: RhizomeSettings | undefined;
}

async function applyViewMode(leaf: WorkspaceLeaf, mode: BddViewMode): Promise<void> {
	const current = leaf.getViewState();
	const prevState = current.state ?? {};
	const nextState: ViewState = {
		...current,
		state: {
			...prevState,
			mode: mode === 'Reading' ? 'preview' : 'source',
			source: mode === 'Source',
		},
	};
	await leaf.setViewState(nextState, { focus: true });
	if (mode === 'Live Preview') {
		const editor = (leaf.view as { editor?: Editor }).editor;
		if (editor && typeof editor.setCursor === 'function') {
			editor.setCursor({ line: 0, ch: 0 });
		}
	}
}

function getLeafEditor(leaf: WorkspaceLeaf, path: string): Editor {
	const candidate = (leaf.view as { editor?: Editor }).editor;
	if (!candidate || typeof candidate.getValue !== 'function') {
		throw new ProbeError(
			'PROBE_RUNTIME_ERROR',
			`Scenario leaf for "${path}" does not expose an active MarkdownView.editor (switch to Live Preview or Source mode before editing).`,
		);
	}
	return candidate;
}

export default defineProbe<BddEditorSettingsInput, BddEditorSettingsOutput>(
	async ({ app, input }) => {
		const plugin = requireDevRhizomePlugin(app);
		const configDir = app.vault.configDir;

		if (input.action === 'openNote') {
			const safePath = assertTestMutationPath(input.path, configDir);
			const file = app.vault.getAbstractFileByPath(safePath);
			if (!isVaultFile(file)) {
				throw new ProbeError('INVALID_INPUT', `Cannot open missing note "${safePath}".`);
			}
			let leaf = findScenarioLeafForPath(app, safePath);
			if (!leaf) {
				leaf = app.workspace.getLeaf('tab');
				markScenarioLeaf(leaf);
				await leaf.openFile(file, { active: true });
			} else {
				app.workspace.setActiveLeaf(leaf, { focus: true });
			}
			if (input.mode) {
				await applyViewMode(leaf, input.mode);
			}
			await awaitLeafReadingPreviewReady(leaf);
			await plugin.devFlushAndSettle();
			return {
				action: 'openNote',
				path: safePath,
				activeMode: resolveLeafViewMode(leaf),
			};
		}

		if (input.action === 'switchMode') {
			const safePath = assertTestMutationPath(input.path, configDir);
			const leaf = findScenarioLeafForPath(app, safePath);
			if (!leaf) {
				throw new ProbeError(
					'INVALID_INPUT',
					`No open scenario tab found for "${safePath}". Open the note first.`,
				);
			}
			app.workspace.setActiveLeaf(leaf, { focus: true });
			await applyViewMode(leaf, input.mode);
			await awaitLeafReadingPreviewReady(leaf);
			await plugin.devFlushAndSettle();
			return {
				action: 'switchMode',
				path: safePath,
				activeMode: resolveLeafViewMode(leaf),
			};
		}

		if (input.action === 'editorEdit') {
			const safePath = assertTestMutationPath(input.path, configDir);
			const leaf = findScenarioLeafForPath(app, safePath);
			if (!leaf) {
				throw new ProbeError(
					'INVALID_INPUT',
					`No open scenario tab found for "${safePath}". Open the note first.`,
				);
			}
			app.workspace.setActiveLeaf(leaf, { focus: true });
			const currentMode = resolveLeafViewMode(leaf);
			if (currentMode === 'Reading') {
				await applyViewMode(leaf, 'Live Preview');
			}
			const editor = getLeafEditor(leaf, safePath);
			if (input.operation === 'setValue') {
				editor.setValue(input.text);
			} else {
				const existing = editor.getValue();
				const next = existing.endsWith('\n')
					? `${existing}${input.text}\n`
					: `${existing}\n${input.text}\n`;
				editor.setValue(next);
			}
			// Keep the caret at line 0 ch 0 so Live Preview body inline widgets stay rendered.
			editor.setCursor({ line: 0, ch: 0 });
			await plugin.devFlushAndSettle();
			return {
				action: 'editorEdit',
				path: safePath,
				activeMode: resolveLeafViewMode(leaf),
			};
		}

		if (input.action === 'updateSetting') {
			if (input.key === 'rhizomeFolder') {
				const safeFolder = assertTestMutationPath(input.value, configDir);
				await plugin.settingTab.setControlValue('rhizomeFolder', safeFolder);
			} else {
				await plugin.settingTab.setControlValue(input.key, input.value);
			}
			await plugin.devFlushAndSettle();
			return {
				action: 'updateSetting',
				settings: {
					...plugin.settings,
					excludedFolders: [...plugin.settings.excludedFolders],
				},
			};
		}

		throw new ProbeError(
			'INVALID_INPUT',
			`Unsupported bdd-editor-settings action: ${JSON.stringify(input)}`,
		);
	},
);
