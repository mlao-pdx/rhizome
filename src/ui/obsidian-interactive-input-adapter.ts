import type { App } from 'obsidian';
import type {
	InteractiveInputPort,
	PromptFieldDescriptor,
	PromptModalResult,
	SuggestMultipleResult,
	SuggestRequestDescriptor,
	SuggestSingleResult,
} from '@ports/interactive-input-port';
import { PromptModal } from './prompt-modal';
import { SuggestMultipleModal, SuggestSingleModal } from './suggest-modal';

export interface ObsidianInteractiveInputAdapterOptions {
	/**
	 * Optional `__DEV__` wrapper releasing the active quiescence cycle ticket while an interactive
	 * modal awaits user input and re-acquiring it synchronously before resolving back to Pass 2.
	 */
	readonly wrapModalWait?: (<R>(fn: () => Promise<R>) => Promise<R>) | undefined;
	/**
	 * Optional lifecycle `AbortSignal` (e.g. `plugin.unloadSignal`) that automatically closes any
	 * open `PromptModal`, `SuggestSingleModal`, or `SuggestMultipleModal` (`cancelled: true`) on abort.
	 */
	readonly signal?: AbortSignal | undefined;
}

/**
 * Obsidian `Modal` / `FuzzySuggestModal` implementation of {@link InteractiveInputPort}.
 */
export class ObsidianInteractiveInputAdapter implements InteractiveInputPort {
	private readonly app: App;
	private readonly wrapModalWait: (<R>(fn: () => Promise<R>) => Promise<R>) | undefined;
	private readonly signal: AbortSignal | undefined;

	public constructor(app: App, options?: ObsidianInteractiveInputAdapterOptions) {
		this.app = app;
		this.wrapModalWait = options?.wrapModalWait;
		this.signal = options?.signal;
	}

	public promptFields(fields: readonly PromptFieldDescriptor[]): Promise<PromptModalResult> {
		return this.runModal<PromptModalResult>(
			(resolve) => new PromptModal(this.app, fields, resolve),
			{ cancelled: true },
		);
	}

	public suggestSingle<T>(request: SuggestRequestDescriptor<T>): Promise<SuggestSingleResult<T>> {
		return this.runModal<SuggestSingleResult<T>>(
			(resolve) => new SuggestSingleModal(this.app, request, resolve),
			{ cancelled: true },
		);
	}

	public suggestMultiple<T>(
		request: SuggestRequestDescriptor<T>,
	): Promise<SuggestMultipleResult<T>> {
		return this.runModal<SuggestMultipleResult<T>>(
			(resolve) => new SuggestMultipleModal(this.app, request, resolve),
			{ cancelled: true },
		);
	}

	private runModal<R>(
		createModal: (resolve: (result: R) => void) => { open(): void; close(): void },
		cancelledFallback: R,
	): Promise<R> {
		const openAndAwait = (): Promise<R> => {
			if (this.signal?.aborted) {
				return Promise.resolve(cancelledFallback);
			}
			return new Promise<R>((resolve) => {
				let settled = false;
				let modalRef: { close(): void } | null = null;
				const onAbort = (): void => {
					modalRef?.close();
				};
				const finish = (result: R): void => {
					if (settled) return;
					settled = true;
					this.signal?.removeEventListener('abort', onAbort);
					resolve(result);
				};
				const modal = createModal(finish);
				modalRef = modal;
				this.signal?.addEventListener('abort', onAbort, { once: true });
				modal.open();
				if (this.signal?.aborted && !settled) {
					modal.close();
				}
			});
		};
		return this.wrapModalWait ? this.wrapModalWait(openAndAwait) : openAndAwait();
	}
}
