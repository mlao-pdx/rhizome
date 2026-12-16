import type { Editor, EditorPosition, ViewState, WorkspaceLeaf } from 'obsidian';
import type { ObsidianPropertyType } from '@core/search/types';
import type { RhizomeSettings } from '../../../src/settings';
import {
	type BddEditorPosition,
	type BddSelectionRangeSpec,
	getLeafCmView,
	offsetToLineCh,
	setCmCursor,
	setCmSelections,
} from './bdd-cm6-helpers';
import {
	awaitLeafReadingPreviewReady,
	type BddViewMode,
	findScenarioLeafForPath,
	isVaultFile,
	markScenarioLeaf,
	resolveLeafViewMode,
} from './bdd-probe-helpers';
import { setSeededTestPropertyType } from './bdd-property-type-helpers';
import { injectTopRightTestIconInLeaf, writeBddClipboardText } from './bdd-codeblock-helpers';
import {
	clickQuarantineRetryInLeaf,
	seedQuarantinedCodeBlockSentinel,
} from './bdd-workbench-helpers';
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
	| { readonly action: 'openEmptyTab' }
	| {
			readonly action: 'switchMode';
			readonly path: string;
			readonly mode: BddViewMode;
	  }
	| {
			readonly action: 'editorEdit';
			readonly path: string;
			readonly operation: 'setValue' | 'appendLine' | 'replaceRange';
			readonly text: string;
			readonly from?: EditorPosition | undefined;
			readonly to?: EditorPosition | undefined;
			readonly preserveCursor?: boolean | undefined;
	  }
	| {
			readonly action: 'setCursor';
			readonly path: string;
			readonly position: BddEditorPosition;
	  }
	| {
			readonly action: 'setSelections';
			readonly path: string;
			readonly ranges: readonly BddSelectionRangeSpec[];
			readonly mainIndex?: number | undefined;
	  }
	| {
			readonly action: 'seedQuarantine';
			readonly path: string;
			readonly blockIndex?: number | undefined;
			readonly records?: number | undefined;
			readonly outputChars?: number | undefined;
			readonly outputLines?: number | undefined;
	  }
	| {
			readonly action: 'clickQuarantineRetry';
			readonly path: string;
			readonly blockIndex?: number | undefined;
	  }
	| { readonly action: 'holdStandby' }
	| { readonly action: 'releaseStandby' }
	| {
			readonly action: 'injectTopRightIcon';
			readonly path: string;
			readonly blockIndex?: number | undefined;
	  }
	| {
			readonly action: 'updateSetting';
			readonly key: keyof RhizomeSettings;
			readonly value: unknown;
	  }
	| {
			readonly action: 'setTestPropertyType';
			readonly key: string;
			readonly propertyType: ObsidianPropertyType;
	  }
	| {
			readonly action: 'setClipboardText';
			readonly text: string;
	  };

/** Output returned by `bdd-editor-settings` operations. */
export interface BddEditorSettingsOutput {
	readonly action: BddEditorSettingsInput['action'];
	readonly path?: string | undefined;
	readonly activeMode?: BddViewMode | undefined;
	readonly cursor?:
		{ readonly line: number; readonly ch: number; readonly offset: number } | undefined;
	readonly sentinelHash?: string | undefined;
	readonly settings?: RhizomeSettings | undefined;
}

async function applyViewMode(leaf: WorkspaceLeaf, mode: BddViewMode): Promise<void> {
	const current = leaf.getViewState();
	const nextState: ViewState = {
		...current,
		state: {
			...(current.state ?? {}),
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

function requireOpenScenarioLeaf(
	app: Parameters<Parameters<typeof defineProbe>[0]>[0]['app'],
	rawPath: string,
): { readonly safePath: string; readonly leaf: WorkspaceLeaf } {
	const safePath = assertTestMutationPath(rawPath, app.vault.configDir);
	const leaf = findScenarioLeafForPath(app, safePath);
	if (!leaf) {
		throw new ProbeError(
			'INVALID_INPUT',
			`No open scenario tab found for "${safePath}". Open the note first.`,
		);
	}
	return { safePath, leaf };
}

export default defineProbe<BddEditorSettingsInput, BddEditorSettingsOutput>(
	async ({ app, input, cdp, cm }) => {
		const plugin = requireDevRhizomePlugin(app);
		const configDir = app.vault.configDir;
		await cdp?.suspendFocusEmulation?.();

		if (input.action === 'openEmptyTab') {
			const leaf = app.workspace.getLeaf('tab');
			markScenarioLeaf(leaf);
			await leaf.setViewState({ type: 'empty', active: true, state: {} });
			app.workspace.setActiveLeaf(leaf, { focus: true });
			await plugin.devFlushAndSettle();
			return { action: 'openEmptyTab' };
		}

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
			if (input.mode) await applyViewMode(leaf, input.mode);
			await awaitLeafReadingPreviewReady(leaf);
			await plugin.devFlushAndSettle();
			return { action: 'openNote', path: safePath, activeMode: resolveLeafViewMode(leaf) };
		}

		if (input.action === 'switchMode') {
			const { safePath, leaf } = requireOpenScenarioLeaf(app, input.path);
			app.workspace.setActiveLeaf(leaf, { focus: true });
			await applyViewMode(leaf, input.mode);
			await awaitLeafReadingPreviewReady(leaf);
			await plugin.devFlushAndSettle();
			return { action: 'switchMode', path: safePath, activeMode: resolveLeafViewMode(leaf) };
		}

		if (input.action === 'editorEdit') {
			const { safePath, leaf } = requireOpenScenarioLeaf(app, input.path);
			app.workspace.setActiveLeaf(leaf, { focus: true });
			if (resolveLeafViewMode(leaf) === 'Reading') await applyViewMode(leaf, 'Live Preview');
			const editor = getLeafEditor(leaf, safePath);
			if (input.operation === 'setValue') {
				editor.setValue(input.text);
			} else if (input.operation === 'replaceRange') {
				if (!input.from)
					throw new ProbeError('INVALID_INPUT', 'replaceRange requires "from".');
				editor.replaceRange(input.text, input.from, input.to);
			} else {
				const cur = editor.getValue();
				editor.setValue(
					cur.endsWith('\n') ? `${cur}${input.text}\n` : `${cur}\n${input.text}\n`,
				);
			}
			if (!input.preserveCursor) editor.setCursor({ line: 0, ch: 0 });
			await (leaf.view as { save?: () => Promise<void> }).save?.();
			await plugin.devFlushAndSettle();
			return { action: 'editorEdit', path: safePath, activeMode: resolveLeafViewMode(leaf) };
		}

		if (input.action === 'setCursor' || input.action === 'setSelections') {
			const { safePath, leaf } = requireOpenScenarioLeaf(app, input.path);
			app.workspace.setActiveLeaf(leaf, { focus: true });
			const view = getLeafCmView(leaf, safePath);
			if (input.action === 'setCursor') setCmCursor(view, cm, input.position);
			else setCmSelections(view, cm, input.ranges, input.mainIndex ?? 0);
			await plugin.devFlushAndSettle();
			const head = view.state.selection.main.head;
			const pos = offsetToLineCh(view, head);
			return {
				action: input.action,
				path: safePath,
				activeMode: resolveLeafViewMode(leaf),
				cursor: { line: pos.line, ch: pos.ch, offset: head },
			};
		}

		if (input.action === 'seedQuarantine') {
			const sentinelHash = await seedQuarantinedCodeBlockSentinel(app, plugin, input);
			await plugin.devFlushAndSettle();
			return { action: 'seedQuarantine', path: input.path, sentinelHash };
		}

		if (input.action === 'clickQuarantineRetry') {
			const { safePath, leaf } = requireOpenScenarioLeaf(app, input.path);
			clickQuarantineRetryInLeaf(leaf, input.blockIndex ?? 0);
			await new Promise<void>((r) => setTimeout(r, 32));
			await plugin.devFlushAndSettle();
			return {
				action: 'clickQuarantineRetry',
				path: safePath,
				activeMode: resolveLeafViewMode(leaf),
			};
		}

		if (input.action === 'holdStandby') {
			plugin.devHoldStandby?.();
			return { action: 'holdStandby' };
		}

		if (input.action === 'releaseStandby') {
			plugin.devReleaseStandby?.();
			await new Promise<void>((r) => setTimeout(r, 32));
			await plugin.devFlushAndSettle();
			return { action: 'releaseStandby' };
		}

		if (input.action === 'injectTopRightIcon') {
			const { safePath, leaf } = requireOpenScenarioLeaf(app, input.path);
			injectTopRightTestIconInLeaf(leaf, input.blockIndex ?? 0);
			return {
				action: 'injectTopRightIcon',
				path: safePath,
				activeMode: resolveLeafViewMode(leaf),
			};
		}

		if (input.action === 'updateSetting') {
			if (input.key === 'rhizomeFolder') {
				const safeFolder = assertTestMutationPath(input.value, configDir);
				await plugin.settingTab.setControlValue('rhizomeFolder', safeFolder);
			} else if (
				input.key === 'newNoteFallbackFolder' &&
				typeof input.value === 'string' &&
				input.value.trim() !== '' &&
				input.value.trim() !== '/'
			) {
				const safeFallback = assertTestMutationPath(input.value, configDir);
				await plugin.settingTab.setControlValue('newNoteFallbackFolder', safeFallback);
			} else {
				await plugin.settingTab.setControlValue(input.key, input.value);
			}
			await plugin.devFlushAndSettle();
			return {
				action: 'updateSetting',
				settings: {
					...plugin.settings,
					templateMappings: (plugin.settings.templateMappings ?? []).map((m) => ({
						...m,
					})),
					excludedFolders: [...(plugin.settings.excludedFolders ?? [])],
				},
			};
		}

		if (input.action === 'setTestPropertyType') {
			await setSeededTestPropertyType(app, plugin, input.key, input.propertyType);
			await plugin.devFlushAndSettle();
			return { action: 'setTestPropertyType' };
		}

		if (input.action === 'setClipboardText') {
			writeBddClipboardText(input.text);
			return { action: 'setClipboardText' };
		}

		throw new ProbeError(
			'INVALID_INPUT',
			`Unsupported bdd-editor-settings action: ${JSON.stringify(input)}`,
		);
	},
);
