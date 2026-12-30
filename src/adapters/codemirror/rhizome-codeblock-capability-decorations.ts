import type { Extension, Range, StateEffectType, Text } from '@codemirror/state';
import {
	Decoration,
	type DecorationSet,
	type EditorView,
	type PluginValue,
	ViewPlugin,
	type ViewUpdate,
	WidgetType,
} from '@codemirror/view';
import {
	type CodeBlockCapabilityBadge,
	resolveCodeBlockAuthoringFolderKind,
	type ResolvedDocumentBlockCapabilityEntry,
	resolveDocumentCodeBlockCapabilities,
	type TemplateFolderConfig,
} from '@core/templates';
import { buildCodeBlockCapabilityPillElement } from '../codeblock-capability-pill';
import type { AuthoringCapabilityStore } from '../codeblock-capability-store';
import { resolveEditorHostFile } from './rhizome-analysis-cache';

function areBadgeArraysEqual(
	a: readonly CodeBlockCapabilityBadge[],
	b: readonly CodeBlockCapabilityBadge[],
): boolean {
	if (a === b) return true;
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		const left = a[i]!;
		const right = b[i]!;
		if (
			left.icon !== right.icon ||
			left.color !== right.color ||
			left.tooltip !== right.tooltip
		) {
			return false;
		}
	}
	return true;
}

/**
 * End-of-fence CodeMirror 6 widget displaying the active capability icon pill for a
 * `rhizome` or `rhizome-sample` codeblock inside `<Rhizome folder>/{templates,partials,layouts}`.
 */
export class CodeBlockCapabilityFenceWidget extends WidgetType {
	readonly badges: readonly CodeBlockCapabilityBadge[];

	constructor(badges: readonly CodeBlockCapabilityBadge[]) {
		super();
		this.badges = badges;
	}

	override eq(other: CodeBlockCapabilityFenceWidget): boolean {
		return areBadgeArraysEqual(this.badges, other.badges);
	}

	override toDOM(): HTMLElement {
		return buildCodeBlockCapabilityPillElement(
			this.badges,
			'cm-rhizome-codeblock-capability-pill',
		);
	}
}

export interface CodeBlockCapabilityDecorationOptions {
	readonly configRefreshEffect: StateEffectType<void>;
	readonly getTemplateFolderConfig: () => TemplateFolderConfig;
	readonly capabilityStore?: AuthoringCapabilityStore | undefined;
	readonly isIgnoredHostFile?: ((path: string) => boolean) | undefined;
}

interface CachedViewCapabilityPlan {
	readonly doc: Text;
	readonly hostPath: string;
	readonly rhizomeFolder: string;
	readonly configDir: string;
	readonly storeRevision: number;
	readonly entries: readonly ResolvedDocumentBlockCapabilityEntry[];
}

/**
 * Creates the CodeMirror 6 `ViewPlugin` that renders end-of-line capability pills on opening
 * `rhizome` and `rhizome-sample` fences inside `<Rhizome folder>/{templates,partials,layouts}`.
 */
export function createCodeBlockCapabilityDecorationsExtension(
	options: CodeBlockCapabilityDecorationOptions,
): Extension {
	return ViewPlugin.fromClass(
		class implements PluginValue {
			decorations: DecorationSet;
			private cachedPlan: CachedViewCapabilityPlan | null = null;

			constructor(view: EditorView) {
				this.decorations = this.computeDecorations(view, false);
			}

			update(update: ViewUpdate): void {
				const configChanged = update.transactions.some((tr) =>
					tr.effects.some((e) => e.is(options.configRefreshEffect)),
				);
				if (update.docChanged || update.viewportChanged || configChanged) {
					this.decorations = this.computeDecorations(update.view, configChanged);
				}
			}

			private resolvePlan(
				view: EditorView,
				forceRecompute: boolean,
			): readonly ResolvedDocumentBlockCapabilityEntry[] {
				const hostPath = resolveEditorHostFile(view)?.path ?? null;
				if (!hostPath) {
					this.cachedPlan = null;
					return [];
				}
				const folderConfig = options.getTemplateFolderConfig();
				const folderKind = resolveCodeBlockAuthoringFolderKind(hostPath, folderConfig);
				if (folderKind === 'note' || options.isIgnoredHostFile?.(hostPath) === true) {
					this.cachedPlan = null;
					return [];
				}
				const doc = view.state.doc;
				if (doc.length === 0) {
					this.cachedPlan = null;
					return [];
				}

				const storeRev = options.capabilityStore?.revision ?? 0;
				const rhizomeFolder = folderConfig.rhizomeFolder ?? '';
				const configDir = folderConfig.configDir ?? '';
				if (
					!forceRecompute &&
					this.cachedPlan !== null &&
					this.cachedPlan.doc === doc &&
					this.cachedPlan.hostPath === hostPath &&
					this.cachedPlan.rhizomeFolder === rhizomeFolder &&
					this.cachedPlan.configDir === configDir &&
					this.cachedPlan.storeRevision === storeRev
				) {
					return this.cachedPlan.entries;
				}

				const docText = doc.toString();
				const entries = options.capabilityStore
					? options.capabilityStore.resolveDocumentCapabilities(hostPath, docText)
					: resolveDocumentCodeBlockCapabilities(
							folderKind,
							docText,
							folderConfig,
							undefined,
							hostPath,
						);
				this.cachedPlan = {
					doc,
					hostPath,
					rhizomeFolder,
					configDir,
					storeRevision: storeRev,
					entries,
				};
				return entries;
			}

			private computeDecorations(view: EditorView, forceRecompute: boolean): DecorationSet {
				const entries = this.resolvePlan(view, forceRecompute);
				if (entries.length === 0) return Decoration.none;

				const doc = view.state.doc;
				const visible = view.visibleRanges;
				const winFrom = visible.length > 0 ? visible[0]!.from : 0;
				const winTo = visible.length > 0 ? visible[visible.length - 1]!.to : doc.length;

				const ranges: Array<Range<Decoration>> = [];
				for (const entry of entries) {
					if (entry.badges.length === 0) continue;
					if (entry.fenceStartLine < 1 || entry.fenceStartLine > doc.lines) continue;
					const line = doc.line(entry.fenceStartLine);
					if (line.to < winFrom || line.from > winTo) continue;
					const widget = new CodeBlockCapabilityFenceWidget(entry.badges);
					ranges.push(Decoration.widget({ widget, side: 1 }).range(line.to));
				}
				return ranges.length === 0 ? Decoration.none : Decoration.set(ranges, true);
			}
		},
		{
			decorations: (v) => v.decorations,
		},
	);
}
