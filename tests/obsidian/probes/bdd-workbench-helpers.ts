import type { App, WorkspaceLeaf } from 'obsidian';
import { XxHash64Accumulator } from '@core/hash/xxhash64';
import {
	extractTopLevelRhizomeBlocks,
	type RhizomeCodeBlockFlavor,
} from '@core/templates/template-blocks';
import type RhizomePlugin from '../../../src/main';
import { isVaultFile, resolveLeafViewMode } from './bdd-probe-helpers';
import { assertTestMutationPath, ProbeError } from './probe-harness';

/** Structured snapshot of a single Explain Plan callout inside a `rhizome-sample` workbench. */
export interface BddExplainCalloutSnapshot {
	readonly type: string;
	readonly title: string;
	readonly collapsed: boolean;
	readonly text: string;
}

/** Structured snapshot of a rendered `rhizome-sample` two-region workbench. */
export interface RenderedWorkbenchSnapshot {
	readonly text: string;
	readonly badge: string | null;
	readonly headerSummary: string | null;
	readonly targetPathPill: string | null;
	readonly tabModePill: string | null;
	readonly fromPathPill: string | null;
	readonly previewEmptyNotice: string | null;
	readonly previewBodyText: string;
	readonly previewItems: readonly string[];
	readonly previewHeadings: ReadonlyArray<{ readonly level: number; readonly text: string }>;
	readonly explainCallouts: readonly BddExplainCalloutSnapshot[];
	readonly hasErrorCallout: boolean;
	readonly hasQuarantineCallout: boolean;
	readonly hasRetryButton: boolean;
}

interface InternalSentinelRecord {
	readonly hash: string;
	readonly status: 'running' | 'ok' | 'probation' | 'quarantined';
	readonly runId: string;
	readonly records: number;
	readonly outputChars: number;
	readonly outputLines: number;
	readonly lastOkDurationMs: number | null;
	readonly lastOkChars: number | null;
	readonly lastOkLines: number | null;
	readonly updatedAt: number;
}

interface InternalSentinelStore {
	ensureHydrated(): Promise<void>;
	readonly store: Map<string, InternalSentinelRecord>;
	readonly idb: {
		put(record: InternalSentinelRecord): Promise<void>;
		delete(hash: string): Promise<void>;
	};
}

interface WindowWithSeededSentinels {
	__rhizomeBddSeededSentinels?: Set<string>;
}

function getSeededSentinelSet(): Set<string> {
	const g = (typeof window !== 'undefined' ? window : globalThis) as WindowWithSeededSentinels;
	if (!g.__rhizomeBddSeededSentinels) {
		g.__rhizomeBddSeededSentinels = new Set<string>();
	}
	return g.__rhizomeBddSeededSentinels;
}

function normalizeText(value: string | null | undefined): string {
	return (value ?? '').replace(/\s+/g, ' ').trim();
}

/** Checks whether a mounted `rhizome` or `rhizome-sample` block displays a crash-quarantine callout. */
export function inspectQuarantineControls(blockEl: HTMLElement): {
	readonly hasQuarantineCallout: boolean;
	readonly hasRetryButton: boolean;
} {
	const retryBtn = blockEl.querySelector<HTMLButtonElement>('.rhizome-quarantine-actions button');
	const dangerTitle = normalizeText(
		blockEl.querySelector('.callout[data-callout="danger"] .callout-title')?.textContent,
	);
	const hasQuarantineCallout =
		retryBtn !== null || dangerTitle.includes('Render paused after a previous crash');
	return {
		hasQuarantineCallout,
		hasRetryButton: retryBtn !== null,
	};
}

/** Extracts structured preview/pill/explain-callout fields from `.block-language-rhizome-sample`. */
export function extractWorkbenchSnapshot(el: HTMLElement): RenderedWorkbenchSnapshot {
	const badgeEl = el.querySelector<HTMLElement>('.rhizome-sample-badge');
	const summaryEl = el.querySelector<HTMLElement>('.rhizome-sample-summary');
	const targetPillEl = el.querySelector<HTMLElement>(
		'.rhizome-sample-target-bar .rhizome-sample-pill:not(.rhizome-sample-pill-muted):not(.rhizome-sample-from-pill)',
	);
	const tabModePillEl = el.querySelector<HTMLElement>(
		'.rhizome-sample-target-bar .rhizome-sample-pill.rhizome-sample-pill-muted',
	);
	const fromPillEl = el.querySelector<HTMLElement>(
		'.rhizome-sample-target-bar .rhizome-sample-from-pill',
	);
	const emptyEl = el.querySelector<HTMLElement>('.rhizome-sample-empty');
	const previewBodyEl = el.querySelector<HTMLElement>('.rhizome-sample-preview-body');
	const explainStackEl = el.querySelector<HTMLElement>('.rhizome-sample-explain-stack');

	const explainCallouts: BddExplainCalloutSnapshot[] = [];
	if (explainStackEl) {
		const topCallouts = Array.from(explainStackEl.children).filter(
			(child): child is HTMLElement =>
				child instanceof HTMLElement && child.classList.contains('callout'),
		);
		for (const calloutEl of topCallouts) {
			const titleInner = Array.from(calloutEl.children).find((c) =>
				c.classList.contains('callout-title'),
			);
			const titleText = normalizeText(
				titleInner?.querySelector('.callout-title-inner')?.textContent ??
					titleInner?.textContent,
			);
			explainCallouts.push({
				type: calloutEl.getAttribute('data-callout') ?? '',
				title: titleText,
				collapsed: calloutEl.classList.contains('is-collapsed'),
				text: normalizeText(calloutEl.textContent),
			});
		}
	}

	const quarantine = inspectQuarantineControls(el);
	const hasErrorCallout =
		el.querySelector('.callout[data-callout="danger"], .callout[data-callout="warning"]') !==
		null;

	return {
		text: normalizeText(el.textContent),
		badge: badgeEl ? normalizeText(badgeEl.textContent) : null,
		headerSummary: summaryEl ? normalizeText(summaryEl.textContent) : null,
		targetPathPill: targetPillEl ? normalizeText(targetPillEl.textContent) : null,
		tabModePill: tabModePillEl ? normalizeText(tabModePillEl.textContent) : null,
		fromPathPill: fromPillEl ? normalizeText(fromPillEl.textContent) : null,
		previewEmptyNotice: emptyEl ? normalizeText(emptyEl.textContent) : null,
		previewBodyText: previewBodyEl ? normalizeText(previewBodyEl.textContent) : '',
		previewItems: previewBodyEl
			? Array.from(previewBodyEl.querySelectorAll<HTMLElement>('li')).map((li) =>
					normalizeText(li.textContent),
				)
			: [],
		previewHeadings: previewBodyEl
			? Array.from(previewBodyEl.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')).map(
					(h) => ({
						level: Number(h.tagName.slice(1)),
						text: normalizeText(h.textContent),
					}),
				)
			: [],
		explainCallouts,
		hasErrorCallout,
		hasQuarantineCallout: quarantine.hasQuarantineCallout,
		hasRetryButton: quarantine.hasRetryButton,
	};
}

function computeSentinelDigest(
	sourcePath: string,
	source: string,
	fileSources: ReadonlyMap<string, string>,
	flavor: RhizomeCodeBlockFlavor,
	fromPath: string | null = null,
): string {
	const acc = new XxHash64Accumulator();
	acc.updateTag(0x53, 3);
	acc.updateString(flavor);
	acc.updateString(sourcePath);
	acc.updateString(fromPath ?? '');
	acc.updateString(source);
	const entries = [...fileSources.entries()].sort((a, b) =>
		a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
	);
	acc.updateTag(0x54, entries.length);
	for (const [p, content] of entries) {
		acc.updateString(p);
		acc.updateString(content);
	}
	return acc.digest().hex;
}

/** Seeds a tracked `'quarantined'` crash sentinel for a `Test/...` note's codeblock and refreshes views. */
export async function seedQuarantinedCodeBlockSentinel(
	app: App,
	plugin: RhizomePlugin,
	options: {
		readonly path: string;
		readonly blockIndex?: number | undefined;
		readonly records?: number | undefined;
		readonly outputChars?: number | undefined;
		readonly outputLines?: number | undefined;
	},
): Promise<string> {
	const safePath = assertTestMutationPath(options.path, app.vault.configDir);
	const file = app.vault.getAbstractFileByPath(safePath);
	if (!isVaultFile(file)) {
		throw new ProbeError(
			'INVALID_INPUT',
			`Cannot seed sentinel for missing note "${safePath}".`,
		);
	}
	const text = await app.vault.read(file);
	const blocks = extractTopLevelRhizomeBlocks(text, { configDir: app.vault.configDir });
	const idx = options.blockIndex ?? 0;
	const targetBlock = blocks[idx];
	if (!targetBlock) {
		throw new ProbeError(
			'INVALID_INPUT',
			`Note "${safePath}" has ${blocks.length} top-level Rhizome blocks; blockIndex ${idx} is out of range.`,
		);
	}
	const rootFolder = plugin.settings.rhizomeFolder.replace(/\/+$/g, '');
	const fileSources = new Map<string, string>();
	const refRe = /\{%-?\s*(include|render|layout)\s+['"]([^'"]+)['"]/g;
	let match: RegExpExecArray | null;
	while ((match = refRe.exec(targetBlock.source)) !== null) {
		const kind = match[1]!;
		const rawRef = match[2]!.endsWith('.md') ? match[2]! : `${match[2]!}.md`;
		const sub = kind === 'layout' ? 'layouts' : 'partials';
		const relPath = `${rootFolder}/${sub}/${rawRef}`;
		const refFile = app.vault.getAbstractFileByPath(relPath);
		if (isVaultFile(refFile)) {
			fileSources.set(relPath, await app.vault.cachedRead(refFile));
		}
	}
	const hash = computeSentinelDigest(
		safePath,
		targetBlock.source,
		fileSources,
		targetBlock.flavor,
		targetBlock.fromPath,
	);

	const internalStore = plugin.renderSentinelStore as unknown as InternalSentinelStore;
	await internalStore.ensureHydrated();
	const record: InternalSentinelRecord = {
		hash,
		status: 'quarantined',
		runId: 'bdd-simulated-crash',
		records: options.records ?? 1200,
		outputChars: options.outputChars ?? 90_000,
		outputLines: options.outputLines ?? 6_000,
		lastOkDurationMs: null,
		lastOkChars: null,
		lastOkLines: null,
		updatedAt: Date.now(),
	};
	internalStore.store.set(hash, record);
	await internalStore.idb.put(record);
	getSeededSentinelSet().add(hash);

	plugin.codeBlockRenderCache.clear();
	plugin.activeQueryRoster.markVaultDirty();
	plugin.activeQueryRoster.resetAll();
	return hash;
}

/** Clicks the **Retry** button on a quarantined codeblock inside `leaf`'s active view mode. */
export function clickQuarantineRetryInLeaf(leaf: WorkspaceLeaf, blockIndex: number = 0): void {
	const rawContainer = (leaf.view as { containerEl?: HTMLElement }).containerEl;
	const modeSel =
		resolveLeafViewMode(leaf) === 'Reading'
			? '.markdown-reading-view'
			: '.markdown-source-view';
	const modeRoot = rawContainer?.querySelector<HTMLElement>(modeSel) ?? rawContainer;
	const buttons = modeRoot
		? Array.from(
				modeRoot.querySelectorAll<HTMLButtonElement>('.rhizome-quarantine-actions button'),
			)
		: [];
	const btn = buttons[blockIndex];
	if (!btn) {
		throw new ProbeError(
			'OVERLAY_NOT_OPEN',
			`No quarantine Retry button found at index ${blockIndex} on scenario leaf.`,
		);
	}
	btn.click();
}

/** Purges all test-seeded crash sentinel hashes recorded in `window.__rhizomeBddSeededSentinels`. */
export async function purgeSeededSentinels(plugin: RhizomePlugin): Promise<number> {
	const seeded = getSeededSentinelSet();
	if (seeded.size === 0) return 0;
	const internalStore = plugin.renderSentinelStore as unknown as InternalSentinelStore;
	await internalStore.ensureHydrated();
	const hashes = [...seeded];
	seeded.clear();
	for (const hash of hashes) {
		internalStore.store.delete(hash);
		await internalStore.idb.delete(hash);
	}
	return hashes.length;
}
