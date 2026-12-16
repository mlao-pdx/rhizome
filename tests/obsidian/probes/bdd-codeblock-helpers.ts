import type { WorkspaceLeaf } from 'obsidian';
import {
	isWithinTopBandObstacleBounds,
	TOP_RIGHT_OBSTACLE_SELECTOR,
} from '../../../src/adapters/codeblock-placement';
import type RhizomePlugin from '../../../src/main';
import { resolveLeafViewMode } from './bdd-probe-helpers';
import { inspectQuarantineControls } from './bdd-workbench-helpers';
import { ProbeError } from './probe-harness';

/** Structured snapshot of a rendered heading inside a codeblock or workbench preview. */
export interface RenderedHeadingSnapshot {
	readonly level: number;
	readonly text: string;
}

/** Structured snapshot of an inert nested fenced Rhizome block (`[data-rhizome-nested-inert="true"]`). */
export interface InertNestedCodeblockSnapshot {
	readonly flavor: string;
	readonly codeText: string;
}

/** Structured snapshot of a single rendered `rhizome` codeblock inside an open view. */
export interface RenderedCodeblockSnapshot {
	readonly text: string;
	readonly items: readonly string[];
	readonly headings: readonly RenderedHeadingSnapshot[];
	readonly links: ReadonlyArray<{ readonly text: string; readonly href: string }>;
	readonly hasStandbyCallout: boolean;
	readonly hasErrorCallout: boolean;
	readonly hasQuarantineCallout: boolean;
	readonly hasRetryButton: boolean;
	readonly hasCopyButton: boolean;
	readonly isCopyButtonVisible: boolean;
	readonly isCopyButtonCopied: boolean;
	readonly topRightIconCount: number;
	readonly copyButtonOverlapsTopRightIcons: boolean;
	readonly copyButtonLeftOfTopRightIcons: boolean;
}

interface BddClipboardState {
	installed: boolean;
	buffer: string;
	targetObj: object | null;
	hadOwnWriteText: boolean;
	originalWriteTextDescriptor: PropertyDescriptor | undefined;
	hadOwnReadText: boolean;
	originalReadTextDescriptor: PropertyDescriptor | undefined;
}

interface WindowWithCodeblockBdd {
	__rhizomeBddClipboard?: BddClipboardState;
}

function getClipboardState(): BddClipboardState {
	const g = (typeof window !== 'undefined' ? window : globalThis) as WindowWithCodeblockBdd;
	if (!g.__rhizomeBddClipboard) {
		g.__rhizomeBddClipboard = {
			installed: false,
			buffer: '',
			targetObj: null,
			hadOwnWriteText: false,
			originalWriteTextDescriptor: undefined,
			hadOwnReadText: false,
			originalReadTextDescriptor: undefined,
		};
	}
	return g.__rhizomeBddClipboard;
}

/** Installs an in-window virtual `clipboard.writeText`/`readText` shim so BDD never touches OS clipboard. */
export function installBddClipboardShim(): void {
	if (typeof navigator === 'undefined' || !navigator.clipboard) return;
	const state = getClipboardState();
	state.buffer = '';
	if (state.installed) return;
	const clip = navigator.clipboard as unknown as Record<string, unknown>;
	const proto = Object.getPrototypeOf(clip) as Record<string, unknown> | null;
	const target: Record<string, unknown> = Object.isExtensible(clip) ? clip : (proto ?? clip);
	state.targetObj = target;
	state.hadOwnWriteText = Object.prototype.hasOwnProperty.call(target, 'writeText');
	state.originalWriteTextDescriptor = Object.getOwnPropertyDescriptor(target, 'writeText');
	state.hadOwnReadText = Object.prototype.hasOwnProperty.call(target, 'readText');
	state.originalReadTextDescriptor = Object.getOwnPropertyDescriptor(target, 'readText');
	Object.defineProperty(target, 'writeText', {
		configurable: true,
		writable: true,
		value: async (text: string): Promise<void> => {
			state.buffer = String(text);
		},
	});
	Object.defineProperty(target, 'readText', {
		configurable: true,
		writable: true,
		value: async (): Promise<string> => state.buffer,
	});
	state.installed = true;
}

/** Reads the current string written to the virtual BDD clipboard buffer. */
export function readBddClipboardText(): string {
	return getClipboardState().buffer;
}

/** Seeds the virtual BDD clipboard buffer for `@clipboard` tests. */
export function writeBddClipboardText(text: string): void {
	getClipboardState().buffer = String(text);
}

/** Clears the virtual clipboard buffer, releases any held standby gate, and removes test icons. */
export function resetBddCodeblockTestState(plugin: RhizomePlugin): void {
	getClipboardState().buffer = '';
	(plugin as { devReleaseStandby?: () => void }).devReleaseStandby?.();
	plugin.previewInputStore?.clear();
	if (typeof document !== 'undefined') {
		for (const el of Array.from(document.querySelectorAll('[data-rhizome-test-top-icon]'))) {
			el.remove();
		}
	}
}

/** Restores the original `clipboard.writeText`/`readText` descriptors on suite teardown. */
export function restoreBddClipboardShim(plugin: RhizomePlugin): void {
	resetBddCodeblockTestState(plugin);
	const state = getClipboardState();
	if (!state.installed || !state.targetObj) return;
	if (state.hadOwnWriteText && state.originalWriteTextDescriptor) {
		Object.defineProperty(state.targetObj, 'writeText', state.originalWriteTextDescriptor);
	} else {
		Reflect.deleteProperty(state.targetObj, 'writeText');
	}
	if (state.hadOwnReadText && state.originalReadTextDescriptor) {
		Object.defineProperty(state.targetObj, 'readText', state.originalReadTextDescriptor);
	} else {
		Reflect.deleteProperty(state.targetObj, 'readText');
	}
	state.installed = false;
	state.targetObj = null;
	state.originalWriteTextDescriptor = undefined;
	state.originalReadTextDescriptor = undefined;
}

function normalizeText(value: string | null | undefined): string {
	return (value ?? '').replace(/\s+/g, ' ').trim();
}

/** Extracts DOM, standby, and Copy Markdown geometry state for one executed `.block-language-rhizome`. */
export function extractRenderedCodeblockSnapshot(el: HTMLElement): RenderedCodeblockSnapshot {
	const quarantine = inspectQuarantineControls(el);
	const infoText = normalizeText(el.querySelector('.callout[data-callout="info"]')?.textContent);
	const hasStandbyCallout =
		el.getAttribute('data-rhizome-standby') === 'true' || infoText.includes('Please stand-by.');
	const copyBtn = el.querySelector<HTMLButtonElement>('.rhizome-copy-markdown-button');
	const ownerWin = el.ownerDocument?.defaultView ?? window;
	let isCopyButtonVisible = false;
	let topRightIconCount = 0;
	let copyButtonOverlapsTopRightIcons = false;
	let copyButtonLeftOfTopRightIcons = true;

	if (copyBtn) {
		const btnStyle = ownerWin.getComputedStyle(copyBtn);
		const btnRect = copyBtn.getBoundingClientRect();
		const opacity = Number.parseFloat(btnStyle.opacity || '0');
		isCopyButtonVisible =
			btnStyle.display !== 'none' &&
			btnStyle.visibility !== 'hidden' &&
			opacity >= 0.9 &&
			btnRect.width > 0 &&
			btnRect.height > 0;

		const positioningHost = el.closest<HTMLElement>('.cm-embed-block') ?? el;
		const hoverHost = positioningHost.parentElement?.classList.contains('el-pre')
			? positioningHost.parentElement
			: positioningHost;
		const hostRect = positioningHost.getBoundingClientRect();
		const candidates = Array.from(
			hoverHost.querySelectorAll<HTMLElement>(TOP_RIGHT_OBSTACLE_SELECTOR),
		).filter((cand) => {
			if (cand === copyBtn || cand.classList.contains('rhizome-copy-markdown-button')) {
				return false;
			}
			const r = cand.getBoundingClientRect();
			if (!isWithinTopBandObstacleBounds(r, hostRect.top) || hostRect.right - r.right > 140) {
				return false;
			}
			const st = ownerWin.getComputedStyle(cand);
			return st.display !== 'none' && st.visibility !== 'hidden';
		});
		topRightIconCount = candidates.length;
		for (const icon of candidates) {
			const r = icon.getBoundingClientRect();
			const overlaps =
				btnRect.left < r.right &&
				btnRect.right > r.left &&
				btnRect.top < r.bottom &&
				btnRect.bottom > r.top;
			if (overlaps) copyButtonOverlapsTopRightIcons = true;
			if (btnRect.right > r.left + 0.5 || Math.abs(btnRect.top - r.top) > 8) {
				copyButtonLeftOfTopRightIcons = false;
			}
		}
	}

	return {
		text: normalizeText(el.textContent),
		items: Array.from(el.querySelectorAll<HTMLElement>('li')).map((li) =>
			normalizeText(li.textContent),
		),
		headings: Array.from(el.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')).map(
			(h) => ({
				level: Number(h.tagName.slice(1)),
				text: normalizeText(h.textContent),
			}),
		),
		links: Array.from(el.querySelectorAll<HTMLAnchorElement>('a.internal-link')).map((a) => ({
			text: normalizeText(a.textContent),
			href: a.getAttribute('data-href') ?? a.getAttribute('href') ?? '',
		})),
		hasStandbyCallout,
		hasErrorCallout:
			el.querySelector(
				'.callout[data-callout="danger"], .callout[data-callout="warning"]',
			) !== null,
		hasQuarantineCallout: quarantine.hasQuarantineCallout,
		hasRetryButton: quarantine.hasRetryButton,
		hasCopyButton: copyBtn !== null,
		isCopyButtonVisible,
		isCopyButtonCopied: copyBtn?.classList.contains('is-copied') === true,
		topRightIconCount,
		copyButtonOverlapsTopRightIcons,
		copyButtonLeftOfTopRightIcons,
	};
}

/** Extracts inert nested `[data-rhizome-nested-inert="true"]` `<pre><code>` blocks from `modeRoot`. */
export function extractInertNestedCodeblocks(
	modeRoot: HTMLElement,
): readonly InertNestedCodeblockSnapshot[] {
	return Array.from(
		modeRoot.querySelectorAll<HTMLElement>('[data-rhizome-nested-inert="true"]'),
	).map((el) => {
		const codeEl = el.querySelector<HTMLElement>('pre > code');
		const cls = Array.from(el.classList).find((c) => c.startsWith('block-language-')) ?? '';
		return {
			flavor: cls.replace(/^block-language-/, ''),
			codeText: (codeEl?.textContent ?? '').trim(),
		};
	});
}

/** Injects a synthetic top-right plugin icon into a codeblock's positioning host to test sweep-left layout. */
export function injectTopRightTestIconInLeaf(leaf: WorkspaceLeaf, blockIndex: number = 0): void {
	const rawContainer = (leaf.view as { containerEl?: HTMLElement }).containerEl;
	const modeSel =
		resolveLeafViewMode(leaf) === 'Reading'
			? '.markdown-reading-view'
			: '.markdown-source-view';
	const modeRoot = rawContainer?.querySelector<HTMLElement>(modeSel) ?? rawContainer;
	const blocks = modeRoot
		? Array.from(
				modeRoot.querySelectorAll<HTMLElement>(
					'.block-language-rhizome[data-rhizome-block="rhizome"]',
				),
			)
		: [];
	const targetBlock = blocks[blockIndex];
	if (!targetBlock) {
		throw new ProbeError(
			'INVALID_INPUT',
			`No executed rhizome block at index ${blockIndex} on scenario leaf.`,
		);
	}
	const host = targetBlock.closest<HTMLElement>('.cm-embed-block') ?? targetBlock;
	const hasEditBtn = host.querySelector('.edit-block-button') !== null;
	const iconEl = host.createDiv({
		cls: 'clickable-icon',
		attr: {
			role: 'button',
			'aria-label': 'Synthetic third-party block icon',
			'data-rhizome-test-top-icon': 'true',
		},
	});
	iconEl.style.position = 'absolute';
	iconEl.style.top = hasEditBtn ? '6px' : '4px';
	iconEl.style.right = hasEditBtn ? '36px' : '4px';
	iconEl.style.width = '28px';
	iconEl.style.height = '24px';
	iconEl.style.display = 'flex';
	iconEl.style.zIndex = '2';
}
