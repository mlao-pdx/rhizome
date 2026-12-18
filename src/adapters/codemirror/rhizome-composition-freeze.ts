import { StateEffect } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

/**
 * StateEffect toggling IME composition freeze across Live Preview `StateField`s and typing aids.
 */
export const setCompositionFrozenEffect = StateEffect.define<boolean>();

interface CompositionListenerEntry {
	count: number;
	readonly targets: readonly EventTarget[];
	readonly onStart: () => void;
	readonly onEnd: () => void;
}

const compositionListenersByDom = new WeakMap<HTMLElement, CompositionListenerEntry>();

function resolveCompositionEventTargets(view: EditorView, dom: HTMLElement): EventTarget[] {
	const targets = new Set<EventTarget>([dom]);
	const obsCtx = (
		view as unknown as {
			observer?: { editContext?: { editContext?: EventTarget | null } | null };
		}
	).observer?.editContext?.editContext;
	if (obsCtx && typeof obsCtx.addEventListener === 'function') {
		targets.add(obsCtx);
	}
	const domEditCtx = (dom as unknown as { editContext?: EventTarget | null }).editContext;
	if (domEditCtx && typeof domEditCtx.addEventListener === 'function') {
		targets.add(domEditCtx);
	}
	return [...targets];
}

function scheduleFreezeDispatch(view: EditorView, frozen: boolean): void {
	const deliver = (): void => {
		try {
			view.dispatch({ effects: setCompositionFrozenEffect.of(frozen) });
		} catch {
			// Ignore if view was destroyed before microtask ran.
		}
	};
	if (!(view as { dom?: unknown }).dom) {
		deliver();
		return;
	}
	queueMicrotask(deliver);
}

/**
 * Attaches reference-counted `compositionstart` / `compositionend` listeners on `view`'s active
 * `EditContext` (when Chromium `EditContext` is enabled) and `view.contentDOM`, deferring the
 * `StateEffect` dispatch to a microtask on live DOM views so `EditContext` preedit state is never
 * reset synchronously inside `compositionstart`.
 */
export function attachIdempotentCompositionListeners(view: EditorView): (() => void) | null {
	const dom = (view as { contentDOM?: HTMLElement | undefined }).contentDOM ?? null;
	if (!dom || typeof dom.addEventListener !== 'function') {
		return null;
	}
	let entry = compositionListenersByDom.get(dom);
	if (!entry) {
		const targets = resolveCompositionEventTargets(view, dom);
		entry = {
			count: 0,
			targets,
			onStart: () => {
				scheduleFreezeDispatch(view, true);
			},
			onEnd: () => {
				scheduleFreezeDispatch(view, false);
			},
		};
		compositionListenersByDom.set(dom, entry);
		for (const t of targets) {
			t.addEventListener('compositionstart', entry.onStart);
			t.addEventListener('compositionend', entry.onEnd);
		}
	}
	entry.count++;
	let released = false;
	return () => {
		if (released) return;
		released = true;
		const current = compositionListenersByDom.get(dom);
		if (!current) return;
		current.count--;
		if (current.count <= 0) {
			for (const t of current.targets) {
				if (typeof t.removeEventListener === 'function') {
					t.removeEventListener('compositionstart', current.onStart);
					t.removeEventListener('compositionend', current.onEnd);
				}
			}
			compositionListenersByDom.delete(dom);
		}
	};
}
