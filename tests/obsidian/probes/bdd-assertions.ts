import type { WorkspaceLeaf } from 'obsidian';
import { type BddCm6Snapshot, getLeafCmView, inspectCm6Snapshot } from './bdd-cm6-helpers';
import {
	extractInertNestedCodeblocks,
	extractRenderedCodeblockSnapshot,
	type InertNestedCodeblockSnapshot,
	readBddClipboardText,
	type RenderedCodeblockSnapshot,
} from './bdd-codeblock-helpers';
import {
	type BddRenderedInlineBadgeSnapshot,
	extractRenderedInlineBadges,
	readActiveObsidianTooltips,
} from './bdd-inline-decorations-helpers';
import {
	awaitLeafReadingPreviewReady,
	type BddViewMode,
	findScenarioLeafForPath,
	resolveLeafViewMode,
} from './bdd-probe-helpers';
import { extractWorkbenchSnapshot, type RenderedWorkbenchSnapshot } from './bdd-workbench-helpers';
import {
	type BddInlinePropertiesSidebarReport,
	inspectInlinePropertiesSidebar,
} from './bdd-sidebar-helpers';
import {
	type BddUncertainVisualsSnapshot,
	clickDriverLinkByHref,
	extractUncertainVisualsSnapshot,
	scrubFirstPlotAtRatio,
} from './bdd-uncertain-helpers';
import {
	assertTestMutationPath,
	defineProbe,
	ProbeError,
	requireDevRhizomePlugin,
} from './probe-harness';

export type {
	BddCm6Snapshot,
	BddInlinePropertiesSidebarReport,
	BddUncertainVisualsSnapshot,
	InertNestedCodeblockSnapshot,
	RenderedCodeblockSnapshot,
	RenderedWorkbenchSnapshot,
};

/** Input union for `bdd-assertions` inspection and programmatic query checks. */
export type BddAssertionsInput =
	| {
			readonly action: 'inspectNoteDom';
			readonly path: string;
	  }
	| {
			readonly action: 'inspectEditor';
			readonly path: string;
	  }
	| {
			readonly action: 'inspectInlinePropertiesSidebar';
	  }
	| {
			readonly action: 'scrubPlot';
			readonly path: string;
			readonly ratio: number;
	  }
	| {
			readonly action: 'clickDriverLink';
			readonly path: string;
			readonly href: string;
	  }
	| {
			readonly action: 'runQuery';
			readonly query: string;
	  };

/** Snapshot of a rendered `<mark>` highlight element inside the active note view. */
export interface BddRenderedHighlightSnapshot {
	readonly text: string;
	readonly color: string | null;
}

/** Snapshot of a rendered `.rhizome-icon` element inside the active note view. */
export interface BddRenderedIconSnapshot {
	readonly className: string;
	readonly hasSvg: boolean;
	readonly style: string;
}

/** Snapshot of a rendered `.rhizome-smallcaps` or `.rhizome-banner` element inside the active note view. */
export interface BddRenderedFormattingSnapshot {
	readonly text: string;
	readonly fontVariantCaps: string;
	readonly textAlign: string;
}

/** Snapshot of a rendered capability badge item inside `.rhizome-codeblock-capability-pill`. */
export interface BddCapabilityBadgeSnapshot {
	readonly icon: string;
	readonly color: string;
	readonly tooltip: string;
}

/** Output returned by `bdd-assertions` when inspecting a rendered note view. */
export interface BddNoteDomSnapshot {
	readonly action: 'inspectNoteDom';
	readonly path: string;
	readonly activeMode: BddViewMode;
	readonly viewText: string;
	readonly readingProseText: string;
	readonly readingCodeTexts: readonly string[];
	readonly modeHtmlSample: string;
	readonly codeblocks: readonly RenderedCodeblockSnapshot[];
	readonly inertNestedCodeblocks: readonly InertNestedCodeblockSnapshot[];
	readonly workbenches: readonly RenderedWorkbenchSnapshot[];
	readonly clipboardText: string;
	readonly inlineOutputs: readonly string[];
	readonly inlineErrors: readonly string[];
	readonly inlineEmptyBadges: readonly string[];
	readonly inlineBadges: readonly BddRenderedInlineBadgeSnapshot[];
	readonly activeTooltips: readonly string[];
	readonly renderedIcons: readonly BddRenderedIconSnapshot[];
	readonly capabilityBadges: readonly BddCapabilityBadgeSnapshot[];
	readonly renderedHighlights: readonly BddRenderedHighlightSnapshot[];
	readonly renderedSmallcaps: readonly BddRenderedFormattingSnapshot[];
	readonly renderedBanners: readonly BddRenderedFormattingSnapshot[];
	readonly rawCodeblockTexts: readonly string[];
	readonly uncertainVisuals: BddUncertainVisualsSnapshot;
	readonly leakedRawInlineExpressions: readonly string[];
	readonly leakedReadingCommentSyntax: readonly string[];
	readonly cm6: BddCm6Snapshot | null;
}

/** Output returned by `bdd-assertions` when inspecting CM6 state/lints directly. */
export interface BddEditorInspectionOutput {
	readonly action: 'inspectEditor';
	readonly path: string;
	readonly activeMode: BddViewMode;
	readonly cm6: BddCm6Snapshot;
}

/** Output returned by `bdd-assertions` when running a programmatic `plugin.query`. */
export interface BddQuerySnapshot {
	readonly action: 'runQuery';
	readonly matchedPaths: readonly string[];
}

/** Output returned by `bdd-assertions` when inspecting the Inline Properties Sidebar leaf. */
export interface BddInlinePropertiesSidebarSnapshot {
	readonly action: 'inspectInlinePropertiesSidebar';
	readonly sidebar: BddInlinePropertiesSidebarReport;
}

export interface BddPlotScrubOutput {
	readonly action: 'scrubPlot';
	readonly isScrubbing: boolean;
	readonly readout: string;
}

export interface BddDriverLinkClickOutput {
	readonly action: 'clickDriverLink';
}

/** Union of outputs returned by `bdd-assertions`. */
export type BddAssertionsOutput =
	| BddNoteDomSnapshot
	| BddEditorInspectionOutput
	| BddInlinePropertiesSidebarSnapshot
	| BddPlotScrubOutput
	| BddDriverLinkClickOutput
	| BddQuerySnapshot;

function resolveModeRootElement(leaf: WorkspaceLeaf, mode: BddViewMode): HTMLElement {
	const containerEl = (leaf.view as { containerEl?: HTMLElement }).containerEl;
	if (!containerEl) {
		throw new ProbeError('PROBE_RUNTIME_ERROR', 'WorkspaceLeaf view has no containerEl.');
	}
	if (mode === 'Reading') {
		const readingRoot = containerEl.querySelector<HTMLElement>(
			'.markdown-reading-view .markdown-preview-view',
		);
		if (!readingRoot) {
			throw new ProbeError(
				'PROBE_RUNTIME_ERROR',
				'Reading mode root (.markdown-preview-view) not found on leaf.',
			);
		}
		return readingRoot;
	}
	const cmContent = containerEl.querySelector<HTMLElement>('.markdown-source-view .cm-content');
	const sourceRoot = cmContent ?? containerEl.querySelector<HTMLElement>('.markdown-source-view');
	if (!sourceRoot) {
		throw new ProbeError(
			'PROBE_RUNTIME_ERROR',
			'Editor mode root (.markdown-source-view) not found on leaf.',
		);
	}
	return sourceRoot;
}

function normalizeText(value: string | null | undefined): string {
	return (value ?? '').replace(/\s+/g, ' ').trim();
}

export default defineProbe<BddAssertionsInput, BddAssertionsOutput>(async ({ app, input, cm }) => {
	const plugin = requireDevRhizomePlugin(app);
	await plugin.devFlushAndSettle();

	if (input.action === 'runQuery') {
		const res = await plugin.query({ match: input.query });
		return {
			action: 'runQuery',
			matchedPaths: [...(res.match ?? []).map((m) => m.file.path)].sort(),
		};
	}

	if (input.action === 'inspectInlinePropertiesSidebar') {
		return {
			action: 'inspectInlinePropertiesSidebar',
			sidebar: inspectInlinePropertiesSidebar(app),
		};
	}

	if (input.action === 'inspectEditor') {
		const safePath = assertTestMutationPath(input.path, app.vault.configDir);
		const leaf = findScenarioLeafForPath(app, safePath);
		if (!leaf) {
			throw new ProbeError(
				'INVALID_INPUT',
				`No open scenario tab found for "${safePath}". Open the note before inspecting editor state.`,
			);
		}
		const activeMode = resolveLeafViewMode(leaf);
		const cmView = getLeafCmView(leaf, safePath);
		return {
			action: 'inspectEditor',
			path: safePath,
			activeMode,
			cm6: await inspectCm6Snapshot(cmView, cm),
		};
	}

	if (input.action === 'scrubPlot' || input.action === 'clickDriverLink') {
		const safePath = assertTestMutationPath(input.path, app.vault.configDir);
		const leaf = findScenarioLeafForPath(app, safePath);
		if (!leaf) {
			throw new ProbeError('INVALID_INPUT', `No open scenario tab found for "${safePath}".`);
		}
		const activeMode = resolveLeafViewMode(leaf);
		if (activeMode === 'Reading') {
			await awaitLeafReadingPreviewReady(leaf);
			await plugin.devFlushAndSettle();
		}
		const modeRoot = resolveModeRootElement(leaf, activeMode);
		if (input.action === 'scrubPlot') {
			const res = scrubFirstPlotAtRatio(modeRoot, input.ratio);
			return { action: 'scrubPlot', ...res };
		}
		clickDriverLinkByHref(modeRoot, input.href);
		await new Promise<void>((r) => window.setTimeout(r, 120));
		await plugin.devFlushAndSettle();
		return { action: 'clickDriverLink' };
	}

	if (input.action === 'inspectNoteDom') {
		const safePath = assertTestMutationPath(input.path, app.vault.configDir);
		const leaf = findScenarioLeafForPath(app, safePath);
		if (!leaf) {
			throw new ProbeError(
				'INVALID_INPUT',
				`No open scenario tab found for "${safePath}". Open the note before asserting on its rendered view.`,
			);
		}
		const activeMode = resolveLeafViewMode(leaf);
		if (activeMode === 'Reading') {
			await awaitLeafReadingPreviewReady(leaf);
			await plugin.devFlushAndSettle();
		}
		const modeRoot = resolveModeRootElement(leaf, activeMode);

		const codeblockEls = Array.from(
			modeRoot.querySelectorAll<HTMLElement>(
				'.block-language-rhizome[data-rhizome-block="rhizome"]',
			),
		);
		const codeblocks: RenderedCodeblockSnapshot[] = codeblockEls.map(
			extractRenderedCodeblockSnapshot,
		);
		const rawCodeblockTexts: string[] = codeblockEls.map((el) => el.textContent ?? '');

		const inertNestedCodeblocks = extractInertNestedCodeblocks(modeRoot);

		const workbenches: RenderedWorkbenchSnapshot[] = Array.from(
			modeRoot.querySelectorAll<HTMLElement>(
				'.block-language-rhizome-sample[data-rhizome-block="rhizome-sample"]',
			),
		).map(extractWorkbenchSnapshot);

		const inlineOutputs = Array.from(
			modeRoot.querySelectorAll<HTMLElement>('.rhizome-inline-output'),
		)
			.filter((el) => el.parentElement?.closest('.rhizome-inline-output') === null)
			.map((el) => normalizeText(el.textContent));

		const inlineErrors = Array.from(
			modeRoot.querySelectorAll<HTMLElement>('.rhizome-inline-error'),
		).map((el) => normalizeText(el.textContent));

		const inlineEmptyBadges = Array.from(
			modeRoot.querySelectorAll<HTMLElement>('.rhizome-inline-empty'),
		).map((el) => normalizeText(el.textContent));

		const renderedIcons: BddRenderedIconSnapshot[] = Array.from(
			modeRoot.querySelectorAll<HTMLElement>('.rhizome-icon'),
		).map((el) => ({
			className: el.className,
			hasSvg: el.querySelector('svg') !== null,
			style: el.getAttribute('style') ?? '',
		}));

		const capabilityBadges: BddCapabilityBadgeSnapshot[] = Array.from(
			leaf.view.containerEl.querySelectorAll<HTMLElement>('[data-capability-icon]'),
		).map((el) => ({
			icon: el.getAttribute('data-capability-icon') ?? '',
			color: el.getAttribute('data-capability-color') ?? '',
			tooltip: el.getAttribute('aria-label') ?? '',
		}));

		const renderedHighlights: BddRenderedHighlightSnapshot[] = Array.from(
			modeRoot.querySelectorAll<HTMLElement>('mark'),
		).map((el) => ({
			text: normalizeText(el.textContent),
			color: el.getAttribute('data-highlight'),
		}));

		const renderedSmallcaps: BddRenderedFormattingSnapshot[] = Array.from(
			modeRoot.querySelectorAll<HTMLElement>('.rhizome-smallcaps'),
		).map((el) => {
			const cs = window.getComputedStyle(el);
			return {
				text: normalizeText(el.textContent),
				fontVariantCaps: cs.fontVariantCaps,
				textAlign: cs.textAlign,
			};
		});

		const renderedBanners: BddRenderedFormattingSnapshot[] = Array.from(
			modeRoot.querySelectorAll<HTMLElement>('.rhizome-banner'),
		).map((el) => {
			const cs = window.getComputedStyle(el);
			return {
				text: normalizeText(el.textContent),
				fontVariantCaps: cs.fontVariantCaps,
				textAlign: cs.textAlign,
			};
		});

		const leakedRawInlineExpressions = Array.from(
			modeRoot.querySelectorAll<HTMLElement>('code, .cm-inline-code'),
		)
			.filter((el) => !el.closest('pre') && /^\s*`?◊(?:\s|$)/.test(el.textContent ?? ''))
			.map((el) => normalizeText(el.textContent));

		const readingCodeTexts: string[] = [];
		const leakedReadingCommentSyntax: string[] = [];
		let readingProseText = '';

		if (activeMode === 'Reading') {
			for (const codeEl of Array.from(modeRoot.querySelectorAll<HTMLElement>('code'))) {
				const txt = normalizeText(codeEl.textContent);
				if (txt.length > 0) readingCodeTexts.push(txt);
			}
			const proseChunks: string[] = [];
			const walker = document.createTreeWalker(modeRoot, NodeFilter.SHOW_TEXT);
			let current: Node | null = walker.nextNode();
			while (current !== null) {
				const parent = current.parentElement;
				const rawText = current.nodeValue ?? '';
				if (
					parent !== null &&
					rawText.length > 0 &&
					parent.closest(
						'pre, code, .frontmatter, .metadata-container, .mod-header, .mod-footer, script, style',
					) === null
				) {
					proseChunks.push(rawText);
					if (/%%|◊prepend|◊append/.test(rawText)) {
						leakedReadingCommentSyntax.push(normalizeText(rawText));
					}
				}
				current = walker.nextNode();
			}
			readingProseText = normalizeText(proseChunks.join(' '));
		}

		const cm6 =
			activeMode !== 'Reading'
				? await inspectCm6Snapshot(getLeafCmView(leaf, safePath), cm)
				: null;

		return {
			action: 'inspectNoteDom',
			path: safePath,
			activeMode,
			viewText: normalizeText(modeRoot.textContent),
			readingProseText,
			readingCodeTexts,
			modeHtmlSample: modeRoot.innerHTML
				.replace(/<svg[\s\S]*?<\/svg>/g, '<svg/>')
				.slice(0, 900),
			codeblocks,
			inertNestedCodeblocks,
			workbenches,
			clipboardText: readBddClipboardText(),
			inlineOutputs,
			inlineErrors,
			inlineEmptyBadges,
			inlineBadges: extractRenderedInlineBadges(modeRoot),
			activeTooltips: readActiveObsidianTooltips(),
			renderedIcons,
			capabilityBadges,
			renderedHighlights,
			renderedSmallcaps,
			renderedBanners,
			rawCodeblockTexts,
			uncertainVisuals: extractUncertainVisualsSnapshot(modeRoot),
			leakedRawInlineExpressions,
			leakedReadingCommentSyntax,
			cm6,
		};
	}

	throw new ProbeError(
		'INVALID_INPUT',
		`Unsupported bdd-assertions action: ${JSON.stringify(input)}`,
	);
});
