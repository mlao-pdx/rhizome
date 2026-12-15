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
}

/**
 * Obsidian `Modal` / `FuzzySuggestModal` implementation of {@link InteractiveInputPort}.
 */
export class ObsidianInteractiveInputAdapter implements InteractiveInputPort {
	private readonly app: App;
	private readonly wrapModalWait: (<R>(fn: () => Promise<R>) => Promise<R>) | undefined;

	public constructor(app: App, options?: ObsidianInteractiveInputAdapterOptions) {
		this.app = app;
		this.wrapModalWait = options?.wrapModalWait;
	}

	public promptFields(fields: readonly PromptFieldDescriptor[]): Promise<PromptModalResult> {
		return this.runModal(
			() =>
				new Promise<PromptModalResult>((resolve) => {
					new PromptModal(this.app, fields, resolve).open();
				}),
		);
	}

	public suggestSingle<T>(request: SuggestRequestDescriptor<T>): Promise<SuggestSingleResult<T>> {
		return this.runModal(
			() =>
				new Promise<SuggestSingleResult<T>>((resolve) => {
					new SuggestSingleModal(this.app, request, resolve).open();
				}),
		);
	}

	public suggestMultiple<T>(
		request: SuggestRequestDescriptor<T>,
	): Promise<SuggestMultipleResult<T>> {
		return this.runModal(
			() =>
				new Promise<SuggestMultipleResult<T>>((resolve) => {
					new SuggestMultipleModal(this.app, request, resolve).open();
				}),
		);
	}

	private runModal<R>(openAndAwait: () => Promise<R>): Promise<R> {
		return this.wrapModalWait ? this.wrapModalWait(openAndAwait) : openAndAwait();
	}
}
