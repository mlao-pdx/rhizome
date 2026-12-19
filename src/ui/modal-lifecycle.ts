export interface ClosableModalLike {
	open(): void;
	close(): void;
	onClose?: () => void;
}

/**
 * Opens `modal` and registers a one-shot `abort` listener on `signal` (when provided) so the
 * modal closes automatically on plugin unload, removing the listener when `modal.onClose` runs.
 */
export function openModalWithUnloadSignal<T extends ClosableModalLike>(
	modal: T,
	signal: AbortSignal | null | undefined,
): void {
	if (signal?.aborted) {
		return;
	}
	if (!signal) {
		modal.open();
		return;
	}
	const onAbort = (): void => {
		modal.close();
	};
	const origOnClose = modal.onClose?.bind(modal);
	modal.onClose = (): void => {
		signal.removeEventListener('abort', onAbort);
		origOnClose?.();
	};
	signal.addEventListener('abort', onAbort, { once: true });
	modal.open();
	if (signal.aborted) {
		modal.close();
	}
}
