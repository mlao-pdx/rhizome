import type { App, WorkspaceLeaf } from 'obsidian';
import {
	findScenarioLeafForPath,
	isScenarioLeaf,
	markScenarioLeaf,
	resolveLeafViewMode,
} from './bdd-probe-helpers';
import { buildPressKeySteps, buildTypeTextSteps, type CdpKeyEventStep } from './cdp-key-map';
import {
	assertTestMutationPath,
	defineProbe,
	type ProbeCdpBridge,
	ProbeError,
	requireDevRhizomePlugin,
} from './probe-harness';

/** Target container scope when resolving a CSS selector for Rung 1 mouse/scroll events. */
export type CdpSelectorScope = 'auto' | 'leaf' | 'modal' | 'suggest';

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

/** Keyboard target options shared across `typeText` and `pressKey`. */
export interface CdpKeyOptions {
	readonly path?: string | undefined;
	readonly target?: 'active' | 'editor' | 'modalInput' | undefined;
	readonly settle?: boolean | undefined;
}

/** Discriminated input union for `bdd-cdp-input` Rung 1 focus-free interactions. */
export type BddCdpInput =
	| ({
			readonly action: 'typeText';
			readonly text: string;
			readonly selector?: string;
	  } & CdpKeyOptions)
	| ({ readonly action: 'pressKey'; readonly key: string } & CdpKeyOptions)
	| ({ readonly action: 'hover' } & CdpTargetOptions)
	| ({
			readonly action: 'click';
			readonly button?: 'left' | 'right';
			readonly clickCount?: number;
			readonly modifiers?: number;
	  } & CdpTargetOptions)
	| ({
			readonly action: 'scroll';
			readonly deltaY: number;
			readonly deltaX?: number;
	  } & CdpTargetOptions);

/** Structured result returned by `bdd-cdp-input` after input dispatch and optional quiescence. */
export interface BddCdpInputOutput {
	readonly action: BddCdpInput['action'];
	readonly windowFocusedBefore: boolean;
	readonly windowFocusedAfter: boolean;
	readonly activeElementTag: string | null;
	readonly activeElementClass: string | null;
	readonly dispatchedEvents: number;
	readonly coords?: { readonly x: number; readonly y: number } | undefined;
}

function resolveScenarioLeaf(app: App, rawPath: string | undefined): WorkspaceLeaf | null {
	if (rawPath !== undefined) {
		const safePath = assertTestMutationPath(rawPath, app.vault.configDir);
		const leaf = findScenarioLeafForPath(app, safePath);
		if (!leaf) throw new ProbeError('INVALID_INPUT', `No open scenario tab for "${safePath}".`);
		return leaf;
	}
	let found: WorkspaceLeaf | null = null;
	app.workspace.iterateAllLeaves((l) => {
		if (!found && isScenarioLeaf(l)) found = l;
	});
	return found;
}

async function focusTargetBeforeKeys(
	app: App,
	cdp: ProbeCdpBridge,
	leaf: WorkspaceLeaf | null,
	target: 'active' | 'editor' | 'modalInput',
	selector?: string,
): Promise<void> {
	if (typeof document === 'undefined') return;
	const openModal = document.querySelector<HTMLElement>('.modal-container');
	const leafEl = (leaf?.view as { containerEl?: HTMLElement })?.containerEl;

	if (selector !== undefined) {
		const match =
			openModal?.querySelector<HTMLElement>(selector) ??
			leafEl?.querySelector<HTMLElement>(selector);
		if (!match) throw new ProbeError('INVALID_INPUT', `Selector "${selector}" not found.`);
		match.focus({ preventScroll: true });
		return;
	}
	if (target === 'modalInput') {
		if (!openModal) throw new ProbeError('OVERLAY_NOT_OPEN', 'No modal open for modalInput.');
		const field = openModal.querySelector<HTMLElement>(
			'input:not([type="hidden"]):not([type="checkbox"]), textarea, .prompt-input',
		);
		if (!field) throw new ProbeError('INVALID_INPUT', 'Active modal has no text input.');
		field.focus({ preventScroll: true });
		return;
	}
	if (target === 'active' && openModal) {
		const activeEl = document.activeElement as HTMLElement | null;
		if (!activeEl || !openModal.contains(activeEl)) {
			openModal
				.querySelector<HTMLElement>(
					'.prompt-input, input:not([type="hidden"]), textarea, select, button',
				)
				?.focus({ preventScroll: true });
		}
		return;
	}
	if (leaf && (target === 'editor' || !openModal)) {
		if ((app.workspace as { activeLeaf?: WorkspaceLeaf | null }).activeLeaf !== leaf) {
			await cdp.suspendFocusEmulation?.();
			app.workspace.setActiveLeaf(leaf, { focus: true });
		}
		await cdp.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
		const cmView = (leaf.view as { editor?: { cm?: { focus?: () => void } } }).editor?.cm;
		if (typeof cmView?.focus === 'function') cmView.focus();
		else leafEl?.querySelector<HTMLElement>('.cm-content')?.focus({ preventScroll: true });
	}
}

const queryEls = (s: string): HTMLElement[] =>
	typeof document !== 'undefined' ? Array.from(document.querySelectorAll<HTMLElement>(s)) : [];

function resolvePointerCoords(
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
	if (rect.width <= 0 || rect.height <= 0) {
		throw new ProbeError('INVALID_INPUT', `Target "${selector}" has zero visible area.`);
	}
	return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
}

function tryHandleEditorHistoryChord(leaf: WorkspaceLeaf | null, rawKey: string): boolean {
	const norm = rawKey.replace(/\s+/g, '').toLowerCase();
	const ed = (leaf?.view as { editor?: { undo?: () => void; redo?: () => void } })?.editor;
	if (/^(mod|meta|cmd)\+z$/.test(norm) && ed?.undo) return (ed.undo(), true);
	if ((/^(mod|meta|cmd)\+shift\+z$/.test(norm) || norm === 'mod+y') && ed?.redo)
		return (ed.redo(), true);
	return false;
}

async function sendKeySteps(
	cdp: ProbeCdpBridge,
	steps: readonly CdpKeyEventStep[],
): Promise<number> {
	for (const step of steps) await cdp.sendCommand('Input.dispatchKeyEvent', { ...step });
	return steps.length;
}

async function sendMouse(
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

export default defineProbe<BddCdpInput, BddCdpInputOutput>(async ({ app, input, cdp }) => {
	const plugin = requireDevRhizomePlugin(app);
	if (!cdp)
		throw new ProbeError('CDP_UNAVAILABLE', 'Electron CDP bridge (ctx.cdp) is unavailable.');
	const windowFocusedBefore = cdp.isWindowFocused();
	const leaf = resolveScenarioLeaf(app, input.path);
	let dispatchedEvents = 0;
	let coords: { readonly x: number; readonly y: number } | undefined;

	if (input.action === 'typeText') {
		await focusTargetBeforeKeys(app, cdp, leaf, input.target ?? 'editor', input.selector);
		dispatchedEvents = await sendKeySteps(cdp, buildTypeTextSteps(input.text));
	} else if (input.action === 'pressKey') {
		await focusTargetBeforeKeys(app, cdp, leaf, input.target ?? 'active');
		if (tryHandleEditorHistoryChord(leaf, input.key)) {
			dispatchedEvents = 1;
		} else {
			let steps: CdpKeyEventStep[];
			try {
				steps = buildPressKeySteps(input.key);
			} catch (err) {
				throw new ProbeError(
					'INVALID_INPUT',
					err instanceof Error ? err.message : String(err),
				);
			}
			dispatchedEvents = await sendKeySteps(cdp, steps);
		}
	} else if (input.action === 'hover') {
		coords = resolvePointerCoords(leaf, input);
		await sendMouse(cdp, 'mouseMoved', coords, 'none', 0);
		dispatchedEvents = 1;
	} else if (input.action === 'click') {
		coords = resolvePointerCoords(leaf, input);
		const btn = input.button ?? 'left';
		const count = input.clickCount ?? 1;
		const mods = input.modifiers ?? 0;
		await sendMouse(cdp, 'mouseMoved', coords, 'none', 0, undefined, mods);
		await sendMouse(cdp, 'mousePressed', coords, btn, btn === 'right' ? 2 : 1, count, mods);
		await sendMouse(cdp, 'mouseReleased', coords, btn, 0, count, mods);
		dispatchedEvents = 3;
	} else if (input.action === 'scroll') {
		coords = resolvePointerCoords(leaf, input, '.cm-scroller, .markdown-preview-view');
		await cdp.sendCommand('Input.synthesizeScrollGesture', {
			x: coords.x,
			y: coords.y,
			xDistance: -Math.round(input.deltaX ?? 0) || 0,
			yDistance: -Math.round(input.deltaY) || 0,
		});
		dispatchedEvents = 1;
	} else {
		throw new ProbeError(
			'INVALID_INPUT',
			`Unsupported bdd-cdp-input: ${JSON.stringify(input)}`,
		);
	}

	const defaultDelayMs = input.action === 'click' ? 180 : input.action === 'typeText' ? 80 : 32;
	const rawWaitMs =
		'waitMs' in input && typeof input.waitMs === 'number'
			? Math.max(0, Math.min(2000, Math.round(input.waitMs)))
			: defaultDelayMs;
	if (typeof window !== 'undefined')
		await new Promise<void>((r) => window.setTimeout(r, rawWaitMs));
	if (input.settle !== false) await plugin.devFlushAndSettle();
	app.workspace.iterateAllLeaves((l) => {
		const p = (l.view as { file?: { path?: string } | null })?.file?.path;
		if (typeof p === 'string' && p.startsWith('Test/')) markScenarioLeaf(l);
	});

	const activeEl =
		typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
	return {
		action: input.action,
		windowFocusedBefore,
		windowFocusedAfter: cdp.isWindowFocused(),
		activeElementTag: activeEl ? activeEl.tagName.toLowerCase() : null,
		activeElementClass: typeof activeEl?.className === 'string' ? activeEl.className : null,
		dispatchedEvents,
		...(coords !== undefined ? { coords } : {}),
	};
});
