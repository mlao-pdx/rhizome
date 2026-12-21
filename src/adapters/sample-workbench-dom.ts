import { MarkdownRenderChild, MarkdownRenderer } from 'obsidian';
import type { NormalizedDocument, UnassignedTargetExpectation } from '@core/search';
import type { QuerySampleMetrics, RenderTelemetryCollector } from '@core/templates';
import type { CodeBlockMountHandle } from './codeblock-mount-controller';
import { hydrateUncertainInteractiveElements } from './uncertain-plot-hydration';

export interface SampleWorkbenchRenderBundle {
	readonly headerSummary: string;
	readonly targetPathPill: string | null;
	readonly tabModePill: string | null;
	readonly fromPathPill: string | null;
	readonly previewMarkdown: string;
	readonly explainMarkdown: string;
	readonly queriedKeysUnion: ReadonlySet<string>;
	readonly unassignedExpectations: readonly UnassignedTargetExpectation[];
	readonly coercionDigest: string;
	readonly metricsByName: ReadonlyMap<string, QuerySampleMetrics>;
	readonly lazyHostDocsByName: ReadonlyMap<string, NormalizedDocument | null>;
	readonly telemetry: RenderTelemetryCollector;
	readonly stagedYamlChars: number;
}

export function isSampleWorkbenchRenderBundle(val: unknown): val is SampleWorkbenchRenderBundle {
	return (
		val !== null &&
		typeof val === 'object' &&
		typeof (val as Partial<SampleWorkbenchRenderBundle>).previewMarkdown === 'string' &&
		typeof (val as Partial<SampleWorkbenchRenderBundle>).explainMarkdown === 'string'
	);
}

function isNavigationAnchorEvent(evt: Event, stopAt: HTMLElement): boolean {
	let cur = evt.target as {
		tagName?: string;
		classList?: { contains?: (cls: string) => boolean };
		parentElement?: unknown;
	} | null;
	while (cur && cur !== (stopAt as unknown)) {
		if (
			cur.tagName?.toUpperCase() === 'A' ||
			cur.classList?.contains?.('internal-link') ||
			cur.classList?.contains?.('external-link')
		) {
			return true;
		}
		cur = (cur.parentElement as typeof cur) ?? null;
	}
	return false;
}

function attachExplainStackEventGuard(explainStackEl: HTMLElement): void {
	const stopAlways = (evt: Event): void => {
		evt.stopPropagation();
	};
	explainStackEl.addEventListener('mousedown', stopAlways);
	explainStackEl.addEventListener('pointerdown', stopAlways);
	explainStackEl.addEventListener('click', (evt: Event) => {
		if (!isNavigationAnchorEvent(evt, explainStackEl)) {
			evt.stopPropagation();
		}
	});
}

export interface SampleWorkbenchDomView {
	hasActiveExplainContainer(): boolean;
	prepareQuarantineContainer(): MarkdownRenderChild;
	renderWorkbenchDom(
		bundle: SampleWorkbenchRenderBundle,
		generation: number,
		cycleSignal: AbortSignal,
	): Promise<true | null>;
	refreshExplainStackOnly(
		explainMarkdown: string,
		generation: number,
		cycleSignal: AbortSignal,
	): Promise<void>;
}

/**
 * Manages the two-region `rhizome-sample` DOM tree (`Sample preview` header/pills/body +
 * `.rhizome-sample-explain-stack` with Live Preview collapse guards) for a mounted workbench.
 */
export function createSampleWorkbenchDomView(mount: CodeBlockMountHandle): SampleWorkbenchDomView {
	let activePreviewChild: MarkdownRenderChild | null = null;
	let activeExplainChild: MarkdownRenderChild | null = null;
	let activeExplainEl: HTMLElement | null = null;
	let lastCommittedPreviewMd: string | null = null;
	let lastCommittedExplainMd: string | null = null;

	const detachChildren = (): void => {
		if (activePreviewChild !== null) {
			mount.outerChild.removeChild(activePreviewChild);
			activePreviewChild = null;
		}
		if (activeExplainChild !== null) {
			mount.outerChild.removeChild(activeExplainChild);
			activeExplainChild = null;
		}
	};

	return {
		hasActiveExplainContainer: () => activeExplainEl !== null,
		prepareQuarantineContainer: () => {
			detachChildren();
			activeExplainEl = null;
			lastCommittedPreviewMd = null;
			lastCommittedExplainMd = null;
			mount.el.empty();
			const qChild = new MarkdownRenderChild(mount.el);
			activePreviewChild = qChild;
			mount.outerChild.addChild(qChild);
			return qChild;
		},
		renderWorkbenchDom: async (bundle, generation, cycleSignal) => {
			if (!mount.isCurrent(generation, cycleSignal)) return null;
			if (
				lastCommittedPreviewMd === bundle.previewMarkdown &&
				lastCommittedExplainMd === bundle.explainMarkdown &&
				activeExplainEl !== null
			) {
				return true;
			}

			detachChildren();
			mount.el.empty();

			const rootEl = mount.el.createDiv({ cls: 'rhizome-sample-workbench' });
			const headerEl = rootEl.createDiv({ cls: 'rhizome-sample-header' });
			headerEl.createSpan({ cls: 'rhizome-sample-badge', text: 'Sample preview' });
			headerEl.createSpan({ cls: 'rhizome-sample-summary', text: bundle.headerSummary });

			const previewRegionEl = rootEl.createDiv({ cls: 'rhizome-sample-preview' });
			if (bundle.targetPathPill !== null || bundle.fromPathPill !== null) {
				const pillBar = previewRegionEl.createDiv({ cls: 'rhizome-sample-target-bar' });
				if (bundle.fromPathPill !== null) {
					pillBar.createSpan({
						cls: 'rhizome-sample-pill rhizome-sample-from-pill',
						text: `From: ${bundle.fromPathPill}`,
					});
				}
				if (bundle.targetPathPill !== null) {
					pillBar.createSpan({
						cls: 'rhizome-sample-pill',
						text: `Target: ${bundle.targetPathPill}`,
					});
					if (bundle.tabModePill !== null) {
						pillBar.createSpan({
							cls: 'rhizome-sample-pill rhizome-sample-pill-muted',
							text: `Tab: ${bundle.tabModePill}`,
						});
					}
				}
			}

			if (bundle.previewMarkdown.length > 0) {
				const bodyHostEl = previewRegionEl.createDiv({
					cls: 'rhizome-sample-preview-body',
				});
				const previewChild = new MarkdownRenderChild(bodyHostEl);
				activePreviewChild = previewChild;
				mount.outerChild.addChild(previewChild);
				await MarkdownRenderer.render(
					mount.plugin.app,
					bundle.previewMarkdown,
					bodyHostEl,
					mount.getSourcePath(),
					previewChild,
				);
				hydrateUncertainInteractiveElements(
					bodyHostEl,
					previewChild,
					mount.plugin.app,
					mount.getSourcePath(),
				);
			}

			if (!mount.isCurrent(generation, cycleSignal)) return null;

			if (bundle.explainMarkdown.length > 0) {
				rootEl.createDiv({ cls: 'rhizome-sample-divider' });
				const explainStackEl = rootEl.createDiv({ cls: 'rhizome-sample-explain-stack' });
				attachExplainStackEventGuard(explainStackEl);
				activeExplainEl = explainStackEl;
				const explainChild = new MarkdownRenderChild(explainStackEl);
				activeExplainChild = explainChild;
				mount.outerChild.addChild(explainChild);
				await MarkdownRenderer.render(
					mount.plugin.app,
					bundle.explainMarkdown,
					explainStackEl,
					mount.getSourcePath(),
					explainChild,
				);
			} else {
				activeExplainEl = null;
			}

			lastCommittedPreviewMd = bundle.previewMarkdown;
			lastCommittedExplainMd = bundle.explainMarkdown;
			return mount.isCurrent(generation, cycleSignal) ? true : null;
		},
		refreshExplainStackOnly: async (explainMarkdown, generation, cycleSignal) => {
			if (!mount.isCurrent(generation, cycleSignal) || activeExplainEl === null) return;
			lastCommittedExplainMd = explainMarkdown;
			if (activeExplainChild !== null) {
				mount.outerChild.removeChild(activeExplainChild);
			}
			const nextExplainChild = new MarkdownRenderChild(activeExplainEl);
			activeExplainChild = nextExplainChild;
			mount.outerChild.addChild(nextExplainChild);
			activeExplainEl.empty();
			await MarkdownRenderer.render(
				mount.plugin.app,
				explainMarkdown,
				activeExplainEl,
				mount.getSourcePath(),
				nextExplainChild,
			);
		},
	};
}
