import type { TFile } from 'obsidian';
import type RhizomePlugin from '../main';
import { RhizomeSettingTab } from '../settings';
import { registerInlinePropertiesSidebar } from '../ui/inline-properties-sidebar-view';
import { resolveEditorHostFile } from './codemirror/rhizome-analysis-cache';
import { createRhizomeEditorExtension } from './codemirror/rhizome-editor-extension';
import { processRhizomeCodeBlock } from './rhizome-codeblock';
import { RhizomeIconSuggest } from './rhizome-icon-suggest';
import { processRhizomeInlineSpans } from './rhizome-inline-postprocessor';
import { RhizomeInlineSuggest } from './rhizome-inline-suggest';
import { RhizomeLanguageSuggest } from './rhizome-language-suggest';
import { registerRhizomeCommands } from './template-commands';
import { runLayoutReadyRhizomeFolderLifecycle } from './rhizome-folder-provisioner';
import { registerUnresolvedLinkAdapter } from './unresolved-link-adapter';

export interface RegisterPluginSurfacesOptions {
	readonly isIgnored: (file: TFile) => boolean;
	readonly unloadSignal: AbortSignal;
	readonly onRegisterEditorAppearanceRefresh: (fn: () => void) => void;
}

/**
 * Registers Rhizome's user-facing Obsidian surfaces (Settings tab, `rhizome` / `rhizome-sample`
 * codeblock processors, Reading-mode `◊` inline post-processor, `EditorSuggest` providers,
 * Inline Properties sidebar, commands, unresolved-link handlers, and CM6 editor extension).
 */
export function registerRhizomeSurfaceHandlers(
	plugin: RhizomePlugin,
	options: RegisterPluginSurfacesOptions,
): void {
	plugin.settingTab = new RhizomeSettingTab(plugin.app, plugin);
	plugin.addSettingTab(plugin.settingTab);
	plugin.registerMarkdownCodeBlockProcessor('rhizome', (s, el, ctx) =>
		processRhizomeCodeBlock(s, el, ctx, plugin, 'rhizome'),
	);
	plugin.registerMarkdownCodeBlockProcessor('rhizome-sample', (s, el, ctx) =>
		processRhizomeCodeBlock(s, el, ctx, plugin, 'rhizome-sample'),
	);
	plugin.registerMarkdownPostProcessor((el, ctx) => processRhizomeInlineSpans(el, ctx, plugin));
	// Deterministic EditorSuggest priority: 1. RhizomeIconSuggest -> 2. RhizomeInlineSuggest -> 3. RhizomeLanguageSuggest
	plugin.registerEditorSuggest(new RhizomeIconSuggest(plugin.app));
	plugin.registerEditorSuggest(new RhizomeInlineSuggest(plugin.app));
	plugin.registerEditorSuggest(
		new RhizomeLanguageSuggest(plugin.app, {
			getRhizomeFolder: () => plugin.settings.rhizomeFolder,
			getConfigDir: () => plugin.app.vault.configDir,
			propertyTypeStore: plugin.propertyTypeStore,
			documentCache: plugin.documentCache,
			bodyScanCache: plugin.bodyScanCache,
			exportGraph: plugin.exportGraph,
			capabilityStore: plugin.capabilityStore,
			isIgnoredFile: (file) => options.isIgnored(file),
		}),
	);
	const onSidebarEditorUpdate = registerInlinePropertiesSidebar(plugin);
	const onEditorUpdate = (
		view: import('@codemirror/view').EditorView,
		docChanged: boolean,
		selectionSet: boolean,
	): void => {
		onSidebarEditorUpdate(view, docChanged, selectionSet);
		if (docChanged) {
			const hostPath = resolveEditorHostFile(view)?.path ?? null;
			if (hostPath) plugin.capabilityStore?.notifyHostEditorChanged(hostPath);
		}
	};
	registerRhizomeCommands(plugin);
	registerUnresolvedLinkAdapter(plugin);
	plugin.registerEditorExtension(
		createRhizomeEditorExtension(
			plugin.app,
			plugin.loggerAdapter,
			plugin.backlinkIndex,
			plugin.documentCache,
			plugin.inlineHostResolver,
			(sig) => plugin.waitForVaultReady(sig),
			options.isIgnored,
			plugin.propertyTypeStore,
			options.unloadSignal,
			() => plugin.getTemplateFolderConfig(),
			{
				getCollapsePlainComments: () => plugin.settings.collapsePlainComments,
				getAutoFormatCodeBlocks: () => plugin.settings.autoFormatCodeBlocks,
				onRegisterRefresh: options.onRegisterEditorAppearanceRefresh,
				onEditorUpdate,
				exportGraph: plugin.exportGraph,
				exportValueCache: plugin.exportValueCache,
				inlineImportCoordinator: plugin.inlineImportCoordinator,
				capabilityStore: plugin.capabilityStore,
				isIgnoredHostFile: (path) => {
					const f = plugin.app.vault.getAbstractFileByPath(path);
					return f !== null && 'extension' in f
						? plugin.isIgnoredNote(f as import('obsidian').TFile)
						: false;
				},
			},
		),
	);
	plugin.app.workspace.onLayoutReady(() => {
		if (plugin.isUnloaded) return;
		void runLayoutReadyRhizomeFolderLifecycle(plugin);
	});
}
