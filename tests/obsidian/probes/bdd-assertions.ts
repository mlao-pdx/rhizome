import type { WorkspaceLeaf } from 'obsidian';
import { type BddCm6Snapshot, getLeafCmView, inspectCm6Snapshot } from './bdd-cm6-helpers';
import {
	awaitLeafReadingPreviewReady,
	type BddViewMode,
	findScenarioLeafForPath,
	resolveLeafViewMode,
} from './bdd-probe-helpers';
import {
	extractWorkbenchSnapshot,
	inspectQuarantineControls,
	type RenderedWorkbenchSnapshot,
} from './bdd-workbench-helpers';
import {
	assertTestMutationPath,
	defineProbe,
	ProbeError,
	requireDevRhizomePlugin,
} from './probe-harness';

export type { BddCm6Snapshot, RenderedWorkbenchSnapshot };

/** Structured snapshot of a single rendered `rhizome` codeblock inside an open view. */
export interface RenderedCodeblockSnapshot {
	readonly text: string;
	readonly items: readonly string[];
	readonly links: ReadonlyArray<{ readonly text: string; readonly href: string }>;
	readonly hasErrorCallout: boolean;
	readonly hasQuarantineCallout: boolean;
	readonly hasRetryButton: boolean;
}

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
			readonly action: 'runQuery';
			readonly query: string;
	  };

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
	readonly workbenches: readonly RenderedWorkbenchSnapshot[];
	readonly inlineOutputs: readonly string[];
	readonly inlineErrors: readonly string[];
	readonly inlineEmptyBadges: readonly string[];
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

/** Union of outputs returned by `bdd-assertions`. */
export type BddAssertionsOutput = BddNoteDomSnapshot | BddEditorInspectionOutput | BddQuerySnapshot;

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

		const codeblocks: RenderedCodeblockSnapshot[] = Array.from(
			modeRoot.querySelectorAll<HTMLElement>('.block-language-rhizome'),
		).map((el) => {
			const quarantine = inspectQuarantineControls(el);
			return {
				text: normalizeText(el.textContent),
				items: Array.from(el.querySelectorAll<HTMLElement>('li')).map((li) =>
					normalizeText(li.textContent),
				),
				links: Array.from(el.querySelectorAll<HTMLAnchorElement>('a.internal-link')).map(
					(a) => ({
						text: normalizeText(a.textContent),
						href: a.getAttribute('data-href') ?? a.getAttribute('href') ?? '',
					}),
				),
				hasErrorCallout:
					el.querySelector(
						'.callout[data-callout="danger"], .callout[data-callout="warning"]',
					) !== null,
				hasQuarantineCallout: quarantine.hasQuarantineCallout,
				hasRetryButton: quarantine.hasRetryButton,
			};
		});

		const workbenches: RenderedWorkbenchSnapshot[] = Array.from(
			modeRoot.querySelectorAll<HTMLElement>('.block-language-rhizome-sample'),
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
			workbenches,
			inlineOutputs,
			inlineErrors,
			inlineEmptyBadges,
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
