import { type Extension, type Range, StateEffect } from '@codemirror/state';
import {
	Decoration,
	type DecorationSet,
	type EditorView,
	type PluginValue,
	ViewPlugin,
	type ViewUpdate,
} from '@codemirror/view';
import type { App, TFile } from 'obsidian';
import {
	analyzeInlineRhizomeSpan,
	type CodeBlockTokenKind,
	type TemplateFolderConfig,
} from '@core/templates';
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
import { findRhizomeCodeBlocks } from './rhizome-code-blocks';
import { createCodeBlockCapabilityDecorationsExtension } from './rhizome-codeblock-capability-decorations';
import {
	createInlineLivePreviewExtension,
	getInlineLivePreviewDecorations,
	hostInlineRefreshEffect,
	setCompositionFrozenEffect,
} from './rhizome-inline-live-preview';
import {
	createInlinePropertyLivePreviewExtension,
	getCollapsedBangClusters,
	getInlinePropertyLivePreviewDecorations,
	isInlinePropertyCompositionFrozen,
} from './rhizome-inline-property-live-preview';
import { findRhizomeInlineSpans } from './rhizome-inline-spans';
import { createRhizomeLintExtension } from './rhizome-lint';
import { createRhizomeProseTypingAidsExtension } from './rhizome-prose-typing-aids';

export { findRhizomeCodeBlocks, type FencedRhizomeBlock } from './rhizome-code-blocks';
export { resolveEditorHostFile } from './rhizome-analysis-cache';
export {
	findRhizomeInlineSpans,
	getCachedRhizomeInlineSpans,
	type ScannedInlineSpan,
} from './rhizome-inline-spans';
export {
	getCollapsedBangClusters,
	getInlineLivePreviewDecorations,
	getInlinePropertyLivePreviewDecorations,
	hostInlineRefreshEffect,
	isInlinePropertyCompositionFrozen,
	setCompositionFrozenEffect,
};

/**
 * Appearance options wired into `createRhizomeEditorExtension` for Live Preview comment/property
 * decorations and cross-editor refresh.
 */
export interface RhizomeEditorAppearanceOptions {
	readonly getCollapsePlainComments?: (() => boolean) | undefined;
	readonly onRegisterRefresh?: ((refresh: () => void) => void) | undefined;
	readonly onEditorUpdate?:
		((view: EditorView, docChanged: boolean, selectionSet: boolean) => void) | undefined;
	readonly exportGraph?: ExportGraph | undefined;
	readonly exportValueCache?: ExportValueCache | undefined;
	readonly inlineImportCoordinator?: InlineImportCoordinator | undefined;
	readonly capabilityStore?: AuthoringCapabilityStore | undefined;
	readonly isIgnoredHostFile?: ((path: string) => boolean) | undefined;
}

const TOKEN_DECORATIONS: Readonly<Record<CodeBlockTokenKind, Decoration>> = {
	'liquid-delimiter': Decoration.mark({ class: 'cm-rhizome-tok-liquid-delimiter' }),
	'liquid-keyword': Decoration.mark({ class: 'cm-rhizome-tok-liquid-keyword' }),
	'liquid-filter': Decoration.mark({ class: 'cm-rhizome-tok-liquid-filter' }),
	'liquid-variable': Decoration.mark({ class: 'cm-rhizome-tok-liquid-variable' }),
	'liquid-string': Decoration.mark({ class: 'cm-rhizome-tok-liquid-string' }),
	'liquid-number': Decoration.mark({ class: 'cm-rhizome-tok-liquid-number' }),
	comment: Decoration.mark({ class: 'cm-rhizome-tok-comment' }),
	'query-scope': Decoration.mark({ class: 'cm-rhizome-tok-query-scope' }),
	'query-property': Decoration.mark({ class: 'cm-rhizome-tok-query-property' }),
	'query-keyword': Decoration.mark({ class: 'cm-rhizome-tok-query-keyword' }),
	'query-operator': Decoration.mark({ class: 'cm-rhizome-tok-query-operator' }),
	'query-date': Decoration.mark({ class: 'cm-rhizome-tok-query-date' }),
	'query-regex': Decoration.mark({ class: 'cm-rhizome-tok-query-regex' }),
	'query-string': Decoration.mark({ class: 'cm-rhizome-tok-query-string' }),
	'query-tag': Decoration.mark({ class: 'cm-rhizome-tok-query-tag' }),
	'query-wikilink': Decoration.mark({ class: 'cm-rhizome-tok-query-wikilink' }),
	'query-identifier': Decoration.mark({ class: 'cm-rhizome-tok-query-identifier' }),
	'query-paren': Decoration.mark({ class: 'cm-rhizome-tok-query-paren' }),
};

/**
 * Creates the CodeMirror 6 editor extension providing syntax highlighting inside fenced `rhizome`
 * codeblocks and lint-backed diagnostic underlines and tooltips.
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
					tr.effects.some((e) => e.is(configRefreshEffect)),
				);
				const prevInlineDecos = getInlineLivePreviewDecorations(update.startState);
				const nextInlineDecos = getInlineLivePreviewDecorations(update.state);
				if (
					update.docChanged ||
					update.viewportChanged ||
					configChanged ||
					prevInlineDecos !== nextInlineDecos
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
				const visible = view.visibleRanges;
				const winFrom = visible.length > 0 ? visible[0]!.from : 0;
				const winTo =
					visible.length > 0 ? visible[visible.length - 1]!.to : view.state.doc.length;
				const blocks = findRhizomeCodeBlocks(
					view.state.doc,
					winFrom,
					winTo,
					app.vault.configDir,
				);
				const inlineSpans = findRhizomeInlineSpans(view.state.doc, winFrom, winTo);
				if (blocks.length === 0 && inlineSpans.length === 0) {
					return Decoration.none;
				}

				const ranges: Array<Range<Decoration>> = [];

				for (const block of blocks) {
					const analysis = analysisCache.getCachedAnalysis(
						block.source,
						view,
						block.fromPath,
					);

					for (const tok of analysis.tokens) {
						const from = block.bodyFrom + tok.startOffset;
						const to = block.bodyFrom + tok.endOffset;
						if (to > from && to <= view.state.doc.length) {
							ranges.push(TOKEN_DECORATIONS[tok.kind].range(from, to));
						}
					}
				}

				if (inlineSpans.length > 0) {
					const replacedDecos = getInlineLivePreviewDecorations(view.state);
					for (const span of inlineSpans) {
						let isReplaced = false;
						replacedDecos.between(span.spanFrom, span.spanTo, (from, to) => {
							if (from <= span.spanFrom && to >= span.spanTo) {
								isReplaced = true;
								return false;
							}
							return undefined;
						});
						if (isReplaced) {
							continue;
						}
						const inlineAnalysis = analyzeInlineRhizomeSpan(span.rawInterior, {
							unescapeTablePipes: span.unescapeTablePipes,
						});
						for (const tok of inlineAnalysis.tokens) {
							const from = span.interiorFrom + tok.startOffset;
							const to = span.interiorFrom + tok.endOffset;
							if (to > from && to <= view.state.doc.length) {
								ranges.push(TOKEN_DECORATIONS[tok.kind].range(from, to));
							}
						}
					}
				}

				return ranges.length === 0 ? Decoration.none : Decoration.set(ranges, true);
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
		createRhizomeProseTypingAidsExtension(),
		createCodeBlockCapabilityDecorationsExtension({
			configRefreshEffect,
			getTemplateFolderConfig: () =>
				getTemplateFolderConfig?.() ?? { configDir: app.vault.configDir },
			capabilityStore: appearanceOptions?.capabilityStore,
			isIgnoredHostFile: appearanceOptions?.isIgnoredHostFile,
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
				};
			},
			[hostInlineRefreshEffect],
		),
	);
	return extensions;
}
