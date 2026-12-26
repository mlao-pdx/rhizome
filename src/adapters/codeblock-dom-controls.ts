import { type MarkdownRenderChild, setIcon, setTooltip } from 'obsidian';
import type { RhizomeCodeBlockFlavor } from '@core/templates';
import {
	type BoxRect,
	computeTopRightButtonPlacement,
	COPY_MARKDOWN_FEEDBACK_MS,
	DEFAULT_COPY_BUTTON_HEIGHT,
	DEFAULT_COPY_BUTTON_WIDTH,
	isRightEdgeOverlayObstacleBounds,
	isWithinTopBandObstacleBounds,
	LEAF_RIGHT_EDGE_OBSTACLE_SELECTOR,
	RHIZOME_BLOCK_ATTR,
	RHIZOME_NESTED_INERT_ATTR,
	RHIZOME_STANDBY_ATTR,
	TOP_RIGHT_OBSTACLE_SELECTOR,
	type TopRightButtonPlacement,
} from './codeblock-placement';

export {
	type BoxRect,
	computeTopRightButtonPlacement,
	COPY_MARKDOWN_FEEDBACK_MS,
	RHIZOME_BLOCK_ATTR,
	RHIZOME_NESTED_INERT_ATTR,
	RHIZOME_STANDBY_ATTR,
	TOP_RIGHT_OBSTACLE_SELECTOR,
	type TopRightButtonPlacement,
};

/** Custom DOM event name dispatched on hover hosts to re-run top-right control obstacle placement. */
export const RHIZOME_TOP_RIGHT_LAYOUT_EVENT = 'rhizome:top-right-layout';

function hasRhizomeBlockAncestor(el: HTMLElement): boolean {
	const parent = (el as { parentElement?: HTMLElement | null }).parentElement ?? null;
	if (!parent) return false;
	if (typeof parent.closest === 'function') {
		return parent.closest(`[${RHIZOME_BLOCK_ATTR}]`) !== null;
	}
	let cur: HTMLElement | null = parent;
	while (cur !== null) {
		if (
			typeof cur.getAttribute === 'function' &&
			cur.getAttribute(RHIZOME_BLOCK_ATTR) !== null
		) {
			return true;
		}
		cur = (cur as { parentElement?: HTMLElement | null }).parentElement ?? null;
	}
	return false;
}

/**
 * Checks whether `el` sits inside an already-rendered `[data-rhizome-block]` container.
 * When nested, populates `el` with an inert `<pre><code>` block displaying literal `source`
 * and returns `true`; otherwise stamps `data-rhizome-block` on `el` and returns `false`.
 */
export function guardOrMarkRhizomeBlock(
	el: HTMLElement,
	source: string,
	flavor: RhizomeCodeBlockFlavor,
): boolean {
	if (hasRhizomeBlockAncestor(el)) {
		el.empty();
		el.setAttribute(RHIZOME_NESTED_INERT_ATTR, 'true');
		const preEl = el.createEl('pre', { cls: `language-${flavor}` });
		preEl.createEl('code', { cls: `language-${flavor} is-loaded`, text: source });
		return true;
	}
	el.setAttribute(RHIZOME_BLOCK_ATTR, flavor);
	return false;
}

/**
 * Mounts an accessible, hover-revealed Copy Markdown icon button inside a committed `rhizome`
 * container, stopping pointer propagation in Live Preview and copying `getMarkdown()`.
 */
export function appendCopyMarkdownButton(
	containerEl: HTMLElement,
	renderChild: MarkdownRenderChild,
	getMarkdown: () => string,
): HTMLButtonElement {
	const buttonEl = containerEl.createEl('button', {
		cls: 'rhizome-copy-markdown-button clickable-icon',
		attr: { type: 'button', 'aria-label': 'Copy Markdown' },
	});
	setIcon(buttonEl, 'copy');
	setTooltip(buttonEl, 'Copy Markdown');

	const embedAncestor =
		typeof containerEl.closest === 'function'
			? containerEl.closest<HTMLElement>('.cm-embed-block')
			: null;
	const positioningHost = embedAncestor ?? containerEl;
	const parentEl = (positioningHost as { parentElement?: HTMLElement | null }).parentElement;
	const hoverHost = parentEl?.classList?.contains?.('el-pre') ? parentEl : positioningHost;

	const syncPlacement = (): void => {
		if (typeof positioningHost.getBoundingClientRect !== 'function') return;
		const hostRect = positioningHost.getBoundingClientRect();
		const btnRect =
			typeof buttonEl.getBoundingClientRect === 'function'
				? buttonEl.getBoundingClientRect()
				: { width: DEFAULT_COPY_BUTTON_WIDTH, height: DEFAULT_COPY_BUTTON_HEIGHT };
		const ownerWin = (hoverHost as { ownerDocument?: { defaultView?: Window | null } })
			.ownerDocument?.defaultView;
		const queryAllFn = (
			hoverHost as { querySelectorAll?: (selector: string) => ArrayLike<HTMLElement> }
		).querySelectorAll;
		const candidates =
			typeof queryAllFn === 'function'
				? Array.from(queryAllFn.call(hoverHost, TOP_RIGHT_OBSTACLE_SELECTOR))
				: [];
		const leafRoot =
			typeof hoverHost.closest === 'function'
				? hoverHost.closest<HTMLElement>('.view-content')
				: null;
		const leafQueryFn = (
			leafRoot as { querySelectorAll?: (selector: string) => ArrayLike<HTMLElement> } | null
		)?.querySelectorAll;
		const leafOverlays =
			typeof leafQueryFn === 'function'
				? Array.from(leafQueryFn.call(leafRoot, LEAF_RIGHT_EDGE_OBSTACLE_SELECTOR))
				: [];
		const obstacleRects: BoxRect[] = [];
		for (const cand of candidates) {
			if (cand === buttonEl || cand.classList?.contains?.('rhizome-copy-markdown-button')) {
				continue;
			}
			if (typeof cand.getBoundingClientRect !== 'function') continue;
			const r = cand.getBoundingClientRect();
			if (!isWithinTopBandObstacleBounds(r, hostRect.top)) continue;
			if (
				ownerWin?.getComputedStyle &&
				ownerWin.getComputedStyle(cand).visibility === 'hidden'
			) {
				continue;
			}
			obstacleRects.push(r);
		}
		const rightEdgeOverlayRects: BoxRect[] = [];
		for (const overlay of leafOverlays) {
			if (typeof overlay.getBoundingClientRect !== 'function') continue;
			const r = overlay.getBoundingClientRect();
			if (!isRightEdgeOverlayObstacleBounds(r, hostRect)) continue;
			if (ownerWin?.getComputedStyle) {
				const st = ownerWin.getComputedStyle(overlay);
				if (
					st.display === 'none' ||
					st.visibility === 'hidden' ||
					st.pointerEvents === 'none'
				) {
					continue;
				}
			}
			rightEdgeOverlayRects.push(r);
		}
		const placement = computeTopRightButtonPlacement({
			hostRect,
			buttonSize: { width: btnRect.width, height: btnRect.height },
			obstacleRects,
			rightEdgeOverlayRects,
		});
		if (typeof buttonEl.setCssProps === 'function') {
			buttonEl.setCssProps({
				'--rhizome-copy-top': `${placement.top}px`,
				'--rhizome-copy-right': `${placement.right}px`,
			});
		}
	};
	syncPlacement();

	let disposed = false;
	let resetTimerId: number | null = null;
	const clearResetTimer = (): void => {
		if (resetTimerId !== null) {
			window.clearTimeout(resetTimerId);
			resetTimerId = null;
		}
	};
	const stopEvent = (evt: Event): void => {
		evt.preventDefault();
		evt.stopPropagation();
	};
	const onClick = (evt: Event): void => {
		evt.preventDefault();
		evt.stopPropagation();
		const markdown = getMarkdown();
		void (async () => {
			try {
				if (
					typeof navigator !== 'undefined' &&
					typeof navigator.clipboard?.writeText === 'function'
				) {
					await navigator.clipboard.writeText(markdown);
				}
			} catch {
				return;
			}
			if (disposed) return;
			clearResetTimer();
			buttonEl.classList.add('is-copied');
			setIcon(buttonEl, 'check');
			setTooltip(buttonEl, 'Copied!');
			resetTimerId = window.setTimeout(() => {
				resetTimerId = null;
				if (disposed) return;
				buttonEl.classList.remove('is-copied');
				setIcon(buttonEl, 'copy');
				setTooltip(buttonEl, 'Copy Markdown');
			}, COPY_MARKDOWN_FEEDBACK_MS);
		})();
	};

	const pointerEvents = ['pointerdown', 'mousedown', 'pointerup', 'mouseup'] as const;
	const hoverEvents = ['pointerenter', 'focusin', RHIZOME_TOP_RIGHT_LAYOUT_EVENT] as const;
	if (typeof hoverHost.addEventListener === 'function') {
		for (const ev of hoverEvents) hoverHost.addEventListener(ev, syncPlacement);
	}
	if (typeof buttonEl.addEventListener === 'function') {
		for (const ev of pointerEvents) buttonEl.addEventListener(ev, stopEvent);
		buttonEl.addEventListener('click', onClick);
	}
	renderChild.register(() => {
		disposed = true;
		clearResetTimer();
		if (typeof hoverHost.removeEventListener === 'function') {
			for (const ev of hoverEvents) hoverHost.removeEventListener(ev, syncPlacement);
		}
		if (typeof buttonEl.removeEventListener === 'function') {
			for (const ev of pointerEvents) buttonEl.removeEventListener(ev, stopEvent);
			buttonEl.removeEventListener('click', onClick);
		}
	});
	return buttonEl;
}
