import { type App, type FuzzyMatch, FuzzySuggestModal } from 'obsidian';
import {
	extractSuggestNoteFileRecord,
	isDurationDropInstance,
	TemporalDrop,
	unwrapLiquidValue,
} from '@core/templates';
import type { SuggestRequestDescriptor, SuggestSingleResult } from '@ports/interactive-input-port';

export { SuggestMultipleModal } from './suggest-multiple-modal';

/** Formatted display metadata for a single `{% suggest %}` candidate. */
export interface SuggestCandidateEntry<T> {
	readonly index: number;
	readonly raw: T;
	readonly title: string;
	readonly subtitle: string | null;
	readonly searchText: string;
}

function extractNoteDisplayFields(val: unknown): {
	readonly title: string;
	readonly subtitle: string | null;
	readonly searchText: string;
} | null {
	const note = extractSuggestNoteFileRecord(val);
	if (note === null) return null;
	const pathWithoutMd = note.path.toLowerCase().endsWith('.md')
		? note.path.slice(0, -3)
		: note.path;
	const fallbackTitle = pathWithoutMd.slice(pathWithoutMd.lastIndexOf('/') + 1);
	const title = note.basename ?? fallbackTitle;
	const searchText = pathWithoutMd === title ? title : `${title} ${pathWithoutMd}`;
	return { title, subtitle: note.parent, searchText };
}

/** Formats a single `{% suggest %}` candidate for fuzzy matching and modal rendering. */
export function formatSuggestCandidate<T>(raw: T, index: number): SuggestCandidateEntry<T> {
	const unwrapped = unwrapLiquidValue(raw);
	const noteDisplay = extractNoteDisplayFields(unwrapped);
	if (noteDisplay !== null) {
		return { index, raw, ...noteDisplay };
	}
	let title = '';
	if (unwrapped instanceof Date) {
		title = Number.isNaN(unwrapped.getTime()) ? '' : unwrapped.toISOString();
	} else if (unwrapped instanceof TemporalDrop || isDurationDropInstance(unwrapped)) {
		title = unwrapped.toString();
	} else if (typeof unwrapped === 'string') {
		title = unwrapped;
	} else if (
		typeof unwrapped === 'number' ||
		typeof unwrapped === 'boolean' ||
		typeof unwrapped === 'bigint'
	) {
		title = String(unwrapped);
	} else if (unwrapped !== null && unwrapped !== undefined) {
		title = JSON.stringify(unwrapped) ?? '';
	}
	return { index, raw, title, subtitle: null, searchText: title };
}

/** Renders the shared title + optional folder subtitle block inside a suggestion row. */
export function renderCandidateRowContent<T>(
	entry: SuggestCandidateEntry<T>,
	containerEl: HTMLElement,
): void {
	const row = containerEl.createDiv({ cls: 'rhizome-suggest-row' });
	row.createDiv({ cls: 'rhizome-suggest-title', text: entry.title });
	if (entry.subtitle !== null) {
		row.createDiv({ cls: 'rhizome-suggest-folder', text: entry.subtitle });
	}
}

/**
 * Single-select `FuzzySuggestModal` backing `{% suggest %}` when `multiple` is omitted or `false`.
 */
export class SuggestSingleModal<T> extends FuzzySuggestModal<SuggestCandidateEntry<T>> {
	private readonly request: SuggestRequestDescriptor<T>;
	private readonly entries: readonly SuggestCandidateEntry<T>[];
	private readonly initialSelectedIndex: number | null;
	private readonly resolveResult: (result: SuggestSingleResult<T>) => void;
	private settled = false;

	public constructor(
		app: App,
		request: SuggestRequestDescriptor<T>,
		resolveResult: (result: SuggestSingleResult<T>) => void,
	) {
		super(app);
		this.request = request;
		this.entries = request.candidates.map((cand, idx) => formatSuggestCandidate(cand, idx));
		const seedIdx = request.initialSelectedIndices?.[0];
		this.initialSelectedIndex =
			typeof seedIdx === 'number' && seedIdx >= 0 && seedIdx < this.entries.length
				? seedIdx
				: null;
		this.resolveResult = resolveResult;
		this.setPlaceholder(`${request.label}…`);
		this.stampSuggestAttributes();
	}

	public override onOpen(): void {
		void super.onOpen();
		this.stampSuggestAttributes();
		if (this.initialSelectedIndex !== null) {
			this.applyInitialHighlight(this.initialSelectedIndex);
			if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
				const idx = this.initialSelectedIndex;
				window.setTimeout(() => {
					if (!this.settled && (!this.inputEl || this.inputEl.value.length === 0)) {
						this.applyInitialHighlight(idx);
					}
				}, 0);
			}
		}
	}

	public override getItems(): SuggestCandidateEntry<T>[] {
		return [...this.entries];
	}

	public override getItemText(item: SuggestCandidateEntry<T>): string {
		return item.searchText;
	}

	public override renderSuggestion(
		match: FuzzyMatch<SuggestCandidateEntry<T>>,
		el: HTMLElement,
	): void {
		el.empty();
		renderCandidateRowContent(match.item, el);
	}

	public override selectSuggestion(
		match: FuzzyMatch<SuggestCandidateEntry<T>>,
		evt: MouseEvent | KeyboardEvent,
	): void {
		if (!this.settled && match?.item !== undefined) {
			this.settled = true;
			const chosen = match.item.raw;
			super.selectSuggestion(match, evt);
			this.resolveResult({ cancelled: false, value: chosen });
			return;
		}
		super.selectSuggestion(match, evt);
	}

	public override onChooseItem(item: SuggestCandidateEntry<T>): void {
		if (!this.settled) {
			this.settled = true;
			this.resolveResult({ cancelled: false, value: item.raw });
		}
	}

	public override onClose(): void {
		super.onClose();
		if (!this.settled) {
			this.settled = true;
			this.resolveResult({ cancelled: true });
		}
	}

	private stampSuggestAttributes(): void {
		for (const el of [this.modalEl, this.inputEl]) {
			el?.setAttribute?.('data-rhizome-suggest-mode', 'single');
			el?.setAttribute?.('data-rhizome-suggest-path', this.request.canonicalPath);
			el?.setAttribute?.('data-rhizome-suggest-label', this.request.label);
		}
	}

	private applyInitialHighlight(index: number): void {
		const withChooser = this as unknown as {
			chooser?: { setSelectedItem?: (idx: number, evt?: boolean) => void };
		};
		if (typeof withChooser.chooser?.setSelectedItem === 'function') {
			withChooser.chooser.setSelectedItem(index, false);
		}
		const items = this.resultContainerEl?.querySelectorAll?.('.suggestion-item');
		if (items && items.length > index) {
			for (let i = 0; i < items.length; i++) {
				items[i]?.classList.toggle('is-selected', i === index);
			}
		}
	}
}
