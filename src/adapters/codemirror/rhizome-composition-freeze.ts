import { StateEffect } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

/**
 * StateEffect toggling IME composition freeze across Live Preview `StateField`s and typing aids.
 */
export const setCompositionFrozenEffect = StateEffect.define<boolean>();

interface CompositionListenerEntry {
	count: number;
	readonly onStart: () => void;
	readonly onEnd: () => void;
}

const compositionListenersByDom = new WeakMap<HTMLElement, CompositionListenerEntry>();

/**
 * Attaches reference-counted `compositionstart` / `compositionend` listeners on `view.contentDOM`
 * so multiple extensions on the same `EditorView` dispatch `setCompositionFrozenEffect` once per
 * event and clean up only when the final consumer is destroyed.
 */
export function attachIdempotentCompositionListeners(view: EditorView): (() => void) | null {
	const dom = (view as { contentDOM?: HTMLElement | undefined }).contentDOM ?? null;
	if (!dom || typeof dom.addEventListener !== 'function') {
		return null;
	}
	let entry = compositionListenersByDom.get(dom);
	if (!entry) {
		entry = {
			count: 0,
			onStart: () => {
				view.dispatch({ effects: setCompositionFrozenEffect.of(true) });
			},
			onEnd: () => {
				view.dispatch({ effects: setCompositionFrozenEffect.of(false) });
			},
		};
		compositionListenersByDom.set(dom, entry);
		dom.addEventListener('compositionstart', entry.onStart);
		dom.addEventListener('compositionend', entry.onEnd);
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
			if (typeof dom.removeEventListener === 'function') {
				dom.removeEventListener('compositionstart', current.onStart);
				dom.removeEventListener('compositionend', current.onEnd);
			}
			compositionListenersByDom.delete(dom);
		}
	};
}
