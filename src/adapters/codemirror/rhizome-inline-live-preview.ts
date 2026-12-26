import {
	type EditorState,
	type Extension,
	Facet,
	Prec,
	type Range,
	StateEffect,
	type StateEffectType,
	StateField,
} from '@codemirror/state';
import {
	Decoration,
	type DecorationSet,
	EditorView,
	type PluginValue,
	ViewPlugin,
	type ViewUpdate,
} from '@codemirror/view';
import { type App, editorInfoField, editorLivePreviewField } from 'obsidian';
import { evaluateInlineRhizomeExpression } from '@core/templates';
import type { ExportValueCache } from '../export-value-cache';
import type { InlineHostResolver } from '../inline-host-resolver';
import {
	bindLivePreviewInlineImports,
	collectInlineExpressionsImportSegments,
	type InlineImportCoordinator,
} from '../inline-import-coordinator';
import { resolveEditorHostFile } from './rhizome-analysis-cache';
import {
	attachIdempotentCompositionListeners,
	setCompositionFrozenEffect,
} from './rhizome-composition-freeze';
import {
	didTouchedSpansChange,
	getCachedRhizomeInlineSpans,
	selectionTouchesRange,
} from './rhizome-inline-spans';
import { InlineRhizomeWidget } from './rhizome-inline-widget';

export { attachIdempotentCompositionListeners, setCompositionFrozenEffect };

/**
 * StateEffect dispatched when the editor's host note metadata, backlinks, or property types change.
 */
export const hostInlineRefreshEffect = StateEffect.define<void>();

/**
 * Value held by `InlineLivePreviewField`, pairing the active replacement `DecorationSet` with
 * the per-editor IME composition freeze flag.
 */
export interface InlineLivePreviewFieldValue {
	readonly decorations: DecorationSet;
	readonly compositionFrozen: boolean;
}

const inlineDecorationsFacet = Facet.define<DecorationSet, DecorationSet>({
	combine: (values) => values[0] ?? Decoration.none,
});

/**
 * Reads the active Live Preview replacement `DecorationSet` from `state` (`Decoration.none` in
 * Source mode or when no inline Live Preview field is installed on `state`).
 */
export function getInlineLivePreviewDecorations(state: EditorState): DecorationSet {
	return state.facet(inlineDecorationsFacet);
}

function isLivePreviewActive(state: EditorState): boolean {
	return state.field(editorLivePreviewField, false) === true;
}

function resolveStateSourcePath(state: EditorState): string {
	return state.field(editorInfoField, false)?.file?.path ?? '';
}

function computeLivePreviewDecorations(
	state: EditorState,
	app: App,
	inlineHostResolver: InlineHostResolver,
	exportValueCache?: ExportValueCache,
): DecorationSet {
	if (!isLivePreviewActive(state)) return Decoration.none;
	const spans = getCachedRhizomeInlineSpans(state.doc);
	if (spans.length === 0) return Decoration.none;

	const sourcePath = resolveStateSourcePath(state);
	const resolvedHost = inlineHostResolver.resolveSync(sourcePath);
	const baseRuntimeCtx = inlineHostResolver.buildRuntimeContext(sourcePath, 0);
	const hasAnyAtImport =
		collectInlineExpressionsImportSegments(spans.map((s) => s.expr)).length > 0;
	const importSnapshot = hasAnyAtImport
		? exportValueCache?.buildTemplateImportSnapshot()
		: undefined;
	const items: Array<Range<Decoration>> = [];

	for (let i = 0; i < spans.length; i++) {
		const span = spans[i]!;
		if (selectionTouchesRange(state, span.spanFrom, span.spanTo)) continue;
		const runtimeCtx = {
			...baseRuntimeCtx,
			headingLevel: span.headingLevel,
			inlineSpanOrdinal: i,
			...(importSnapshot !== undefined ? { importSnapshot } : {}),
		};
		const evalResult = evaluateInlineRhizomeExpression(
			span.expr,
			resolvedHost.hostMatch,
			runtimeCtx,
		);
		if (!evalResult.ok) {
			inlineHostResolver.logInlineWarningOnce(sourcePath, span.expr, evalResult.diagnostic);
		} else if (evalResult.diagnostics !== undefined) {
			for (let d = 0; d < evalResult.diagnostics.length; d++) {
				inlineHostResolver.logInlineWarningOnce(
					sourcePath,
					span.expr,
					evalResult.diagnostics[d]!,
				);
			}
		}
		const hostRevisionHash = span.usesMentions
			? resolvedHost.mentionsRevisionHash
			: span.usesProse
				? resolvedHost.proseRevisionHash
				: span.usesTreeOrder
					? resolvedHost.treeOrderRevisionHash
					: resolvedHost.revisionHash;
		const widget = new InlineRhizomeWidget({
			app,
			expr: span.expr,
			sourcePath,
			headingLevel: span.headingLevel,
			hostRevisionHash,
			depth: 1,
			spanFrom: span.spanFrom,
			spanTo: span.spanTo,
			backtickCount: span.backtickCount,
			result: evalResult,
		});
		items.push(Decoration.replace({ widget }).range(span.spanFrom, span.spanTo));
	}

	return items.length === 0 ? Decoration.none : Decoration.set(items, true);
}

/**
 * Creates the CodeMirror 6 Live Preview `StateField` and companion `ViewPlugin` (IME composition
 * freeze + per-editor `InlineHostResolver` subscription) for inline `◊ <expr>` expressions.
 */
export function createInlineLivePreviewExtension(
	app: App,
	inlineHostResolver: InlineHostResolver,
	configRefreshEffect?: StateEffectType<void>,
	waitForVaultReady?: (signal?: AbortSignal) => Promise<void>,
	exportValueCache?: ExportValueCache,
	inlineImportCoordinator?: InlineImportCoordinator,
): Extension {
	const inlineLivePreviewField = StateField.define<InlineLivePreviewFieldValue>({
		create(state) {
			return {
				decorations: computeLivePreviewDecorations(
					state,
					app,
					inlineHostResolver,
					exportValueCache,
				),
				compositionFrozen: false,
			};
		},
		update(prev, tr) {
			let compositionFrozen = prev.compositionFrozen;
			let hostRefreshed = false;
			for (let i = 0; i < tr.effects.length; i++) {
				const eff = tr.effects[i]!;
				if (eff.is(setCompositionFrozenEffect)) {
					compositionFrozen = eff.value;
				} else if (
					eff.is(hostInlineRefreshEffect) ||
					(configRefreshEffect !== undefined && eff.is(configRefreshEffect))
				) {
					hostRefreshed = true;
				}
			}

			const livePreviewNow = isLivePreviewActive(tr.state);
			if (!livePreviewNow) {
				if (
					prev.decorations === Decoration.none &&
					prev.compositionFrozen === compositionFrozen
				) {
					return prev;
				}
				return { decorations: Decoration.none, compositionFrozen };
			}

			if (compositionFrozen || tr.isUserEvent('input.type.compose')) {
				const mapped = tr.docChanged ? prev.decorations.map(tr.changes) : prev.decorations;
				if (mapped === prev.decorations && prev.compositionFrozen === compositionFrozen) {
					return prev;
				}
				return { decorations: mapped, compositionFrozen };
			}

			const livePreviewWas = isLivePreviewActive(tr.startState);
			const unfroze = prev.compositionFrozen && !compositionFrozen;
			const prevSourcePath = resolveStateSourcePath(tr.startState);
			const nextSourcePath = resolveStateSourcePath(tr.state);

			if (
				!tr.docChanged &&
				!hostRefreshed &&
				!unfroze &&
				livePreviewWas === livePreviewNow &&
				prevSourcePath === nextSourcePath
			) {
				if (tr.selection === undefined) {
					return prev;
				}
				const spans = getCachedRhizomeInlineSpans(tr.state.doc);
				if (spans.length === 0 || !didTouchedSpansChange(tr.startState, tr.state, spans)) {
					return prev;
				}
			}

			return {
				decorations: computeLivePreviewDecorations(
					tr.state,
					app,
					inlineHostResolver,
					exportValueCache,
				),
				compositionFrozen,
			};
		},
		provide: (field) => [
			Prec.highest(EditorView.decorations.from(field, (val) => val.decorations)),
			inlineDecorationsFacet.from(field, (val) => val.decorations),
		],
	});

	const lifecyclePlugin = ViewPlugin.fromClass(
		class implements PluginValue {
			private readonly view: EditorView;
			private readonly abortController = new AbortController();
			private subscribedPath = '';
			private subscribedUsesFlags = 0;
			private subscribedImportsKey = '';
			private unsubscribeHost: (() => void) | null = null;
			private unsubscribeImports: (() => void) | null = null;
			private cleanupComposition: (() => void) | null = null;

			constructor(view: EditorView) {
				this.view = view;
				this.cleanupComposition = attachIdempotentCompositionListeners(view);

				this.syncSubscription();

				if (waitForVaultReady) {
					void waitForVaultReady(this.abortController.signal).then(() => {
						if (
							!this.abortController.signal.aborted &&
							getCachedRhizomeInlineSpans(this.view.state.doc).length > 0
						) {
							this.view.dispatch({ effects: hostInlineRefreshEffect.of(undefined) });
						}
					});
				}
			}

			update(_update: ViewUpdate): void {
				this.syncSubscription();
			}

			destroy(): void {
				this.abortController.abort();
				this.unsubscribeHost?.();
				this.unsubscribeHost = null;
				this.unsubscribeImports?.();
				this.unsubscribeImports = null;
				this.cleanupComposition?.();
				this.cleanupComposition = null;
			}

			private syncSubscription(): void {
				const spans = getCachedRhizomeInlineSpans(this.view.state.doc);
				const hasInlineSpans = spans.length > 0;
				const importSegs = hasInlineSpans
					? collectInlineExpressionsImportSegments(spans.map((s) => s.expr))
					: [];
				const nextImportsKey = importSegs.map((s) => s.join('\0')).join('\n');
				if (nextImportsKey !== this.subscribedImportsKey) {
					this.unsubscribeImports?.();
					this.unsubscribeImports = bindLivePreviewInlineImports(
						importSegs,
						exportValueCache,
						inlineImportCoordinator,
						this.abortController.signal,
						() =>
							this.view.dispatch({ effects: hostInlineRefreshEffect.of(undefined) }),
						app,
					);
					this.subscribedImportsKey = nextImportsKey;
				}
				const nextPath = hasInlineSpans
					? (resolveEditorHostFile(this.view)?.path ?? '')
					: '';
				const nextUsesTree = spans.some((s) => s.usesTreeOrder);
				const nextUsesProse = spans.some((s) => s.usesProse);
				const nextUsesMentions = spans.some((s) => s.usesMentions);
				const nextFlags =
					(nextUsesTree ? 1 : 0) | (nextUsesProse ? 2 : 0) | (nextUsesMentions ? 4 : 0);
				if (nextPath === this.subscribedPath && nextFlags === this.subscribedUsesFlags) {
					return;
				}
				this.unsubscribeHost?.();
				this.unsubscribeHost = null;
				this.subscribedPath = nextPath;
				this.subscribedUsesFlags = nextFlags;
				if (nextPath.length > 0) {
					this.unsubscribeHost = inlineHostResolver.subscribe(
						nextPath,
						{
							usesTreeOrder: nextUsesTree,
							usesProse: nextUsesProse,
							usesMentions: nextUsesMentions,
							onChange: () => {
								if (!this.abortController.signal.aborted) {
									this.view.dispatch({
										effects: hostInlineRefreshEffect.of(undefined),
									});
								}
							},
							onRename: (renamedPath) => {
								this.subscribedPath = renamedPath;
							},
						},
						this.abortController.signal,
					);
				}
			}
		},
	);

	return [inlineLivePreviewField, lifecyclePlugin];
}
