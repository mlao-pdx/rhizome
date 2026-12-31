import { type Extension, StateEffect } from '@codemirror/state';
import {
	type DecorationSet,
	type EditorView,
	type PluginValue,
	ViewPlugin,
	type ViewUpdate,
} from '@codemirror/view';
import type { App, TFile } from 'obsidian';
import type { TemplateFolderConfig } from '@core/templates';
import type { LoggerPort } from '@ports/logger-port';
import type { BacklinkIndex } from '../backlink-index';
import type { AuthoringCapabilityStore } from '../codeblock-capability-store';
import type { ExportGraph } from '../export-graph';
import type { ExportValueCache } from '../export-value-cache';
import type { InlineHostResolver } from '../inline-host-resolver';
import type { InlineImportCoordinator } from '../inline-import-coordinator';
import type { NormalizedDocumentCache } from '../normalized-document-cache';
import type { VaultPropertyTypeStore } from '../vault-property-type-store';
import { createRhizomeAnalysisCache, resolveEditorHostFile } from './rhizome-analysis-cache';
import { createRhizomeAutoFormatExtension } from './rhizome-codeblock-auto-format';
import { createCodeBlockCapabilityDecorationsExtension } from './rhizome-codeblock-capability-decorations';
import {
	computeRhizomeHighlightDecorations,
	didInlineLivePreviewDecorationsChange,
} from './rhizome-highlight-decorations';
import {
	createInlineLivePreviewExtension,
	getInlineLivePreviewDecorations,
	hostInlineRefreshEffect,
	setCompositionFrozenEffect,
} from './rhizome-inline-live-preview';
import { createInlinePropertyLivePreviewExtension } from './rhizome-inline-property-live-preview';
import { createRhizomeLintExtension } from './rhizome-lint';
import { createRhizomeProseTypingAidsExtension } from './rhizome-prose-typing-aids';

export { findRhizomeCodeBlocks } from './rhizome-code-blocks';
export { resolveEditorHostFile } from './rhizome-analysis-cache';
export { findRhizomeInlineSpans } from './rhizome-inline-spans';
export { getInlineLivePreviewDecorations, setCompositionFrozenEffect };

/**
 * Appearance options wired into `createRhizomeEditorExtension` for Live Preview comment/property
 * decorations and cross-editor refresh.
 */
export interface RhizomeEditorAppearanceOptions {
	readonly getCollapsePlainComments?: (() => boolean) | undefined;
	readonly getAutoFormatCodeBlocks?: (() => boolean) | undefined;
	readonly onRegisterRefresh?: ((refresh: () => void) => void) | undefined;
	readonly onEditorUpdate?:
		((view: EditorView, docChanged: boolean, selectionSet: boolean) => void) | undefined;
	readonly exportGraph?: ExportGraph | undefined;
	readonly exportValueCache?: ExportValueCache | undefined;
	readonly inlineImportCoordinator?: InlineImportCoordinator | undefined;
	readonly capabilityStore?: AuthoringCapabilityStore | undefined;
	readonly isIgnoredHostFile?: ((path: string) => boolean) | undefined;
}

/**
 * Creates the CodeMirror 6 editor extension providing syntax highlighting and 1-based line numbers
 * inside fenced `rhizome` / `rhizome-sample` codeblocks alongside lint-backed diagnostic underlines.
 */
export function createRhizomeEditorExtension(
	app: App,
	logger?: LoggerPort,
	backlinkIndex?: BacklinkIndex,
	documentCache?: NormalizedDocumentCache,
	inlineHostResolver?: InlineHostResolver,
	waitForVaultReady?: (signal?: AbortSignal) => Promise<void>,
	isIgnoredFile?: (file: TFile) => boolean,
	propertyTypeStore?: VaultPropertyTypeStore,
	abortSignal?: AbortSignal,
	getTemplateFolderConfig?: () => TemplateFolderConfig,
	appearanceOptions?: RhizomeEditorAppearanceOptions,
): Extension {
	void logger;
	const activeViewCounts = new Map<EditorView, number>();
	const configRefreshEffect = StateEffect.define<void>();
	const safeDispatchRefresh = (view: EditorView): void => {
		if ((view as unknown as { destroyed?: boolean }).destroyed === true) {
			activeViewCounts.delete(view);
			return;
		}
		const run = (): void => {
			if ((view as unknown as { destroyed?: boolean }).destroyed === true) {
				activeViewCounts.delete(view);
				return;
			}
			try {
				view.dispatch({ effects: configRefreshEffect.of(undefined) });
			} catch {
				activeViewCounts.delete(view);
			}
		};
		if (((view as unknown as { updateState?: number }).updateState ?? 0) !== 0) {
			queueMicrotask(run);
		} else {
			run();
		}
	};
	const dispatchConfigRefreshToActiveViews = (): void => {
		for (const view of [...activeViewCounts.keys()]) {
			safeDispatchRefresh(view);
		}
	};
	appearanceOptions?.onRegisterRefresh?.(dispatchConfigRefreshToActiveViews);
	const analysisCache = createRhizomeAnalysisCache(
		app,
		backlinkIndex,
		documentCache,
		propertyTypeStore?.getEngineConfig(),
		isIgnoredFile,
		getTemplateFolderConfig,
		appearanceOptions?.capabilityStore,
	);

	if (propertyTypeStore) {
		propertyTypeStore.subscribe(() => {
			analysisCache.setConfig(propertyTypeStore.getEngineConfig());
			dispatchConfigRefreshToActiveViews();
		}, abortSignal);
	}
	inlineHostResolver?.subscribeIndexRebuilt(dispatchConfigRefreshToActiveViews, abortSignal);
	if (typeof app.vault.on === 'function' && !abortSignal?.aborted) {
		const renameRef = app.vault.on('rename', (file, oldPath) => {
			const newPath = file?.path ?? '';
			for (const view of [...activeViewCounts.keys()]) {
				const viewPath = resolveEditorHostFile(view)?.path ?? '';
				if (
					viewPath.length > 0 &&
					(viewPath === newPath ||
						viewPath === oldPath ||
						(newPath.length > 0 && viewPath.startsWith(`${newPath}/`)) ||
						(typeof oldPath === 'string' &&
							oldPath.length > 0 &&
							viewPath.startsWith(`${oldPath}/`)))
				) {
					safeDispatchRefresh(view);
				}
			}
		});
		abortSignal?.addEventListener(
			'abort',
			() => {
				if (typeof app.vault.offref === 'function') app.vault.offref(renameRef);
			},
			{ once: true },
		);
	}

	const highlighterPlugin = ViewPlugin.fromClass(
		class implements PluginValue {
			decorations: DecorationSet;
			private readonly view: EditorView;

			constructor(view: EditorView) {
				this.view = view;
				activeViewCounts.set(view, (activeViewCounts.get(view) ?? 0) + 1);
				this.decorations = this.computeDecorations(view);
			}

			destroy(): void {
				const next = (activeViewCounts.get(this.view) ?? 1) - 1;
				if (next <= 0) activeViewCounts.delete(this.view);
				else activeViewCounts.set(this.view, next);
			}

			update(update: ViewUpdate): void {
				const configChanged = update.transactions.some((tr) =>
					tr.effects.some(
						(e) => e.is(configRefreshEffect) || e.is(hostInlineRefreshEffect),
					),
				);
				if (
					update.docChanged ||
					update.viewportChanged ||
					configChanged ||
					didInlineLivePreviewDecorationsChange(update)
				) {
					this.decorations = this.computeDecorations(update.view);
				}
				if (update.docChanged || update.selectionSet) {
					appearanceOptions?.onEditorUpdate?.(
						update.view,
						update.docChanged,
						update.selectionSet,
					);
				}
			}

			private computeDecorations(view: EditorView): DecorationSet {
				return computeRhizomeHighlightDecorations(view, {
					analysisCache,
					defaultConfigDir: app.vault.configDir,
					getTemplateFolderConfig,
					exportGraph: appearanceOptions?.exportGraph,
					isIgnoredHostFile: appearanceOptions?.isIgnoredHostFile,
				});
			}
		},
		{
			decorations: (v) => v.decorations,
		},
	);

	const extensions: Extension[] = [];
	if (inlineHostResolver) {
		extensions.push(
			createInlineLivePreviewExtension(
				app,
				inlineHostResolver,
				configRefreshEffect,
				waitForVaultReady,
				appearanceOptions?.exportValueCache,
				appearanceOptions?.inlineImportCoordinator,
			),
		);
	}
	extensions.push(
		createInlinePropertyLivePreviewExtension({
			getCollapsePlainComments: appearanceOptions?.getCollapsePlainComments,
			configRefreshEffect,
		}),
		createRhizomeProseTypingAidsExtension({
			getTemplateFolderConfig: () =>
				getTemplateFolderConfig?.() ?? { configDir: app.vault.configDir },
			resolveHostContext: (view) => ({
				hostPath: resolveEditorHostFile(view)?.path ?? null,
				folderConfig: getTemplateFolderConfig?.() ?? { configDir: app.vault.configDir },
			}),
		}),
		createRhizomeAutoFormatExtension({
			isAutoFormatEnabled: () => appearanceOptions?.getAutoFormatCodeBlocks?.() === true,
			getTemplateFolderConfig: () =>
				getTemplateFolderConfig?.() ?? { configDir: app.vault.configDir },
		}),
		createCodeBlockCapabilityDecorationsExtension({
			configRefreshEffect,
			getTemplateFolderConfig: () =>
				getTemplateFolderConfig?.() ?? { configDir: app.vault.configDir },
			capabilityStore: appearanceOptions?.capabilityStore,
		}),
		highlighterPlugin,
		createRhizomeLintExtension(
			(source, view, fromPath) => analysisCache.getCachedAnalysis(source, view, fromPath),
			configRefreshEffect,
			app.vault.configDir,
			(view) => {
				const hostFile = resolveEditorHostFile(view);
				return {
					hostPath: hostFile?.path ?? null,
					folderConfig: getTemplateFolderConfig?.() ?? { configDir: app.vault.configDir },
					exportGraph: appearanceOptions?.exportGraph,
					isIgnoredHost: hostFile
						? (appearanceOptions?.isIgnoredHostFile?.(hostFile.path) ?? false)
						: false,
					readPartialOrLayoutSync:
						appearanceOptions?.capabilityStore?.createPerPassPartialReader(),
				};
			},
			[hostInlineRefreshEffect],
		),
	);
	return extensions;
}
