import type { WorkspaceLeaf } from 'obsidian';
import { resolveLeafViewMode } from './bdd-probe-helpers';
import { type ProbeCdpBridge, ProbeError } from './probe-harness';

/** Target container scope when resolving a CSS selector for Rung 1 mouse/scroll events. */
export type CdpSelectorScope = 'auto' | 'leaf' | 'modal' | 'suggest' | 'sidebar';

/** Pointer/scroll target options shared across `hover`, `click`, and `scroll`. */
export interface CdpTargetOptions {
	readonly path?: string | undefined;
	readonly selector?: string | undefined;
	readonly text?: string | undefined;
	readonly index?: number | undefined;
	readonly scope?: CdpSelectorScope | undefined;
	readonly x?: number | undefined;
	readonly y?: number | undefined;
	readonly waitMs?: number | undefined;
	readonly settle?: boolean | undefined;
}

const queryEls = (s: string): HTMLElement[] =>
	typeof document !== 'undefined' ? Array.from(document.querySelectorAll<HTMLElement>(s)) : [];

/** Resolves viewport-relative `{ x, y }` pointer coordinates from explicit coords or a selector. */
export function resolvePointerCoords(
	leaf: WorkspaceLeaf | null,
	params: CdpTargetOptions,
	defaultSelector?: string,
): { readonly x: number; readonly y: number } {
	if (typeof params.x === 'number' && typeof params.y === 'number') {
		return { x: Math.round(params.x), y: Math.round(params.y) };
	}
	const selector = params.selector ?? defaultSelector;
	if (!selector)
		throw new ProbeError('INVALID_INPUT', 'Pointer/scroll requires { x, y } or selector.');

	const scope = params.scope ?? 'auto';
	const rawContainer = (leaf?.view as { containerEl?: HTMLElement })?.containerEl ?? null;
	const modeSel =
		leaf && resolveLeafViewMode(leaf) === 'Reading'
			? '.markdown-reading-view'
			: '.markdown-source-view';
	const leafRoots = rawContainer
		? [rawContainer.querySelector<HTMLElement>(modeSel) ?? rawContainer]
		: [];
	const rootsByScope: Record<CdpSelectorScope, HTMLElement[]> = {
		suggest: queryEls('.suggestion-container'),
		modal: queryEls('.modal-container'),
		sidebar: queryEls('.rhizome-inline-properties-view'),
		leaf: leafRoots,
		auto: [
			...queryEls('.cm-tooltip'),
			...queryEls('.suggestion-container'),
			...queryEls('.modal-container'),
			...leafRoots,
		],
	};

	const rawMatches = [
		...new Set(
			rootsByScope[scope].flatMap((r) =>
				Array.from(r.querySelectorAll<HTMLElement>(selector)),
			),
		),
	];
	const matches =
		params.text !== undefined
			? rawMatches.filter(
					(el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim() === params.text,
				)
			: rawMatches;
	const targetEl = matches[params.index ?? 0];
	if (!targetEl)
		throw new ProbeError('INVALID_INPUT', `Selector "${selector}" matched 0 elements.`);

	let rect = targetEl.getBoundingClientRect();
	const vw = typeof window !== 'undefined' ? window.innerWidth : 0;
	const vh = typeof window !== 'undefined' ? window.innerHeight : 0;
	if (
		typeof targetEl.scrollIntoView === 'function' &&
		vw > 0 &&
		vh > 0 &&
		(rect.bottom <= 0 || rect.top >= vh || rect.right <= 0 || rect.left >= vw)
	) {
		targetEl.scrollIntoView({ block: 'center', inline: 'center' });
		rect = targetEl.getBoundingClientRect();
	}
	if (typeof targetEl.getClientRects === 'function') {
		const fragments = Array.from(targetEl.getClientRects()).filter(
			(r) => r.width > 0 && r.height > 0,
		);
		if (fragments.length > 1) {
			rect = fragments.reduce((best, cur) => (cur.width > best.width ? cur : best));
		}
	}
	if (rect.width <= 0 || rect.height <= 0) {
		throw new ProbeError('INVALID_INPUT', `Target "${selector}" has zero visible area.`);
	}
	return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
}

/** Dispatches a single CDP `Input.dispatchMouseEvent` payload. */
export async function sendMouse(
	cdp: ProbeCdpBridge,
	type: 'mouseMoved' | 'mousePressed' | 'mouseReleased',
	c: { readonly x: number; readonly y: number },
	button: 'none' | 'left' | 'right',
	buttons: number,
	clickCount?: number,
	modifiers = 0,
): Promise<void> {
	const extra = clickCount !== undefined ? { clickCount } : {};
	await cdp.sendCommand('Input.dispatchMouseEvent', {
		type,
		x: c.x,
		y: c.y,
		button,
		buttons,
		modifiers,
		...extra,
	});
}
