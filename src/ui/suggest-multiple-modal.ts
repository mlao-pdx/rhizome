import { type App, Modal, prepareFuzzySearch, Setting } from 'obsidian';
import type {
	SuggestMultipleResult,
	SuggestRequestDescriptor,
} from '@ports/interactive-input-port';
import {
	formatSuggestCandidate,
	renderCandidateRowContent,
	type SuggestCandidateEntry,
} from './suggest-modal';

interface RenderedMultiRow {
	readonly itemEl: HTMLElement;
	readonly checkbox: HTMLInputElement;
	readonly candidateIndex: number;
}

function findFilteredPosFromTarget(start: EventTarget | null, stopAt: HTMLElement): number | null {
	let cur = start as HTMLElement | null;
	while (cur && cur !== stopAt) {
		const rawPos = cur.getAttribute?.('data-filtered-pos');
		if (typeof rawPos === 'string' && rawPos.length > 0) {
			const parsed = Number(rawPos);
			return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
		}
		cur = cur.parentElement;
	}
	return null;
}

/**
 * Multi-select fuzzy picker modal backing `{% suggest ..., multiple: true %}`.
 * Preserves source candidate list order in the returned frozen `readonly T[]` array.
 */
export class SuggestMultipleModal<T> extends Modal {
	private readonly request: SuggestRequestDescriptor<T>;
	private readonly entries: readonly SuggestCandidateEntry<T>[];
	private readonly selected = new Set<number>();
	private readonly resolveResult: (result: SuggestMultipleResult<T>) => void;
	private filtered: SuggestCandidateEntry<T>[] = [];
	private rowEls: RenderedMultiRow[] = [];
	private activeFilteredPos = 0;
	private filterInputEl: HTMLInputElement | null = null;
	private listEl: HTMLElement | null = null;
	private statusEl: HTMLElement | null = null;
	private settled = false;

	public constructor(
		app: App,
		request: SuggestRequestDescriptor<T>,
		resolveResult: (result: SuggestMultipleResult<T>) => void,
	) {
		super(app);
		this.request = request;
		this.entries = request.candidates.map((cand, idx) => formatSuggestCandidate(cand, idx));
		for (const idx of request.initialSelectedIndices ?? []) {
			if (Number.isInteger(idx) && idx >= 0 && idx < this.entries.length) {
				this.selected.add(idx);
			}
		}
		const firstSeed = request.initialSelectedIndices?.[0];
		if (typeof firstSeed === 'number' && firstSeed >= 0 && firstSeed < this.entries.length) {
			this.activeFilteredPos = firstSeed;
		}
		this.resolveResult = resolveResult;
	}

	public override onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		this.rowEls = [];
		this.setTitle(this.request.label);
		this.modalEl?.classList?.add('rhizome-suggest-multi-modal');
		this.modalEl?.setAttribute?.('data-rhizome-suggest-mode', 'multiple');
		this.modalEl?.setAttribute?.('data-rhizome-suggest-path', this.request.canonicalPath);

		const rootEl = contentEl.createDiv({
			cls: 'rhizome-suggest-multi',
			attr: {
				'data-rhizome-suggest-mode': 'multiple',
				'data-rhizome-suggest-path': this.request.canonicalPath,
			},
		});

		const filterInput = rootEl.createEl('input', {
			cls: 'rhizome-suggest-multi-filter',
			attr: {
				type: 'search',
				placeholder: 'Type to filter…',
				'aria-label': this.request.label,
			},
		});
		this.filterInputEl = filterInput;
		const listEl = rootEl.createDiv({ cls: 'rhizome-suggest-multi-list' });
		this.listEl = listEl;
		this.statusEl = rootEl.createDiv({ cls: 'rhizome-suggest-multi-status' });

		listEl.addEventListener('click', (evt) => {
			const pos = findFilteredPosFromTarget(evt.target, listEl);
			if (pos === null || pos >= this.rowEls.length) return;
			evt.preventDefault();
			this.setActiveFilteredPos(pos, false);
			this.toggleFilteredPos(pos);
			if (this.filterInputEl && typeof this.filterInputEl.focus === 'function') {
				this.filterInputEl.focus();
			}
		});

		filterInput.addEventListener('input', () => {
			this.activeFilteredPos = 0;
			this.refreshFilteredList();
		});

		rootEl.addEventListener('keydown', (evt) => {
			this.handleKeydown(evt);
		});

		const footer = new Setting(rootEl);
		footer.settingEl.classList.add('rhizome-suggest-multi-actions');
		footer
			.addButton((btn) =>
				btn.setButtonText('Cancel').onClick(() => {
					this.close();
				}),
			)
			.addButton((btn) =>
				btn
					.setButtonText('Submit')
					.setCta()
					.onClick(() => {
						this.submitSelection();
					}),
			);

		this.refreshFilteredList();
		if (typeof filterInput.focus === 'function') filterInput.focus();
		if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
			window.setTimeout(() => {
				if (!this.settled && typeof filterInput.focus === 'function') filterInput.focus();
			}, 0);
		}
	}

	public override onClose(): void {
		this.rowEls = [];
		this.contentEl.empty();
		if (!this.settled) {
			this.settled = true;
			this.resolveResult({ cancelled: true });
		}
	}

	private handleKeydown(evt: KeyboardEvent): void {
		if (evt.isComposing) return;
		if (evt.key === 'Escape') {
			evt.preventDefault();
			evt.stopPropagation();
			this.close();
			return;
		}
		if ((evt.metaKey || evt.ctrlKey) && evt.key === 'Enter') {
			evt.preventDefault();
			evt.stopPropagation();
			this.submitSelection();
			return;
		}
		if (evt.key === 'ArrowDown') {
			if (this.filtered.length > 0) {
				evt.preventDefault();
				this.setActiveFilteredPos(
					(this.activeFilteredPos + 1) % this.filtered.length,
					true,
				);
			}
			return;
		}
		if (evt.key === 'ArrowUp') {
			if (this.filtered.length > 0) {
				evt.preventDefault();
				this.setActiveFilteredPos(
					(this.activeFilteredPos - 1 + this.filtered.length) % this.filtered.length,
					true,
				);
			}
			return;
		}
		if (evt.key === 'Enter' && evt.target === this.filterInputEl) {
			evt.preventDefault();
			if (this.entries.length === 0) {
				this.submitSelection();
				return;
			}
			this.toggleFilteredPos(this.activeFilteredPos);
			return;
		}
		if (
			evt.key === 'Tab' &&
			!evt.shiftKey &&
			!evt.metaKey &&
			!evt.ctrlKey &&
			!evt.altKey &&
			evt.target === this.filterInputEl &&
			this.filtered.length > 0
		) {
			evt.preventDefault();
			this.toggleFilteredPos(this.activeFilteredPos);
		}
	}

	private setActiveFilteredPos(nextPos: number, scrollIntoView: boolean): void {
		const prev = this.rowEls[this.activeFilteredPos];
		if (prev && this.activeFilteredPos !== nextPos) {
			prev.itemEl.classList.remove('is-selected');
		}
		this.activeFilteredPos = nextPos;
		const curr = this.rowEls[nextPos];
		if (curr) {
			curr.itemEl.classList.add('is-selected');
			if (scrollIntoView) {
				const scrollable = curr.itemEl as { scrollIntoView?: (arg?: unknown) => void };
				scrollable.scrollIntoView?.({ block: 'nearest' });
			}
		}
	}

	private toggleFilteredPos(pos: number): void {
		const row = this.rowEls[pos];
		if (!row) return;
		const isChecked = !this.selected.has(row.candidateIndex);
		if (isChecked) this.selected.add(row.candidateIndex);
		else this.selected.delete(row.candidateIndex);
		row.itemEl.classList.toggle('is-checked', isChecked);
		row.itemEl.setAttribute('data-checked', isChecked ? 'true' : 'false');
		row.checkbox.checked = isChecked;
		this.updateStatusText();
	}

	private updateStatusText(): void {
		if (this.statusEl) {
			this.statusEl.textContent = `${this.selected.size} of ${this.entries.length} selected`;
		}
	}

	private refreshFilteredList(): void {
		const rawQuery = this.filterInputEl?.value ?? '';
		const trimmed = rawQuery.trim();
		if (trimmed.length === 0) {
			this.filtered = [...this.entries];
		} else {
			const matcher = prepareFuzzySearch(trimmed);
			const scored: Array<{ entry: SuggestCandidateEntry<T>; score: number }> = [];
			for (const entry of this.entries) {
				const res = matcher(entry.searchText);
				if (res !== null) scored.push({ entry, score: res.score });
			}
			scored.sort((a, b) => b.score - a.score || a.entry.index - b.entry.index);
			this.filtered = scored.map((s) => s.entry);
		}
		if (this.activeFilteredPos >= this.filtered.length) {
			this.activeFilteredPos = 0;
		}
		this.rebuildRowsDom();
	}

	private rebuildRowsDom(): void {
		const listEl = this.listEl;
		if (!listEl) return;
		listEl.empty();
		this.rowEls = [];
		this.updateStatusText();
		if (this.entries.length === 0) {
			listEl.createDiv({ cls: 'rhizome-suggest-multi-empty', text: 'No items available.' });
			return;
		}
		if (this.filtered.length === 0) {
			listEl.createDiv({ cls: 'rhizome-suggest-multi-empty', text: 'No matching items.' });
			return;
		}
		for (let pos = 0; pos < this.filtered.length; pos++) {
			const entry = this.filtered[pos]!;
			const isChecked = this.selected.has(entry.index);
			const isActive = pos === this.activeFilteredPos;
			const itemEl = listEl.createDiv({
				cls: [
					'suggestion-item',
					'rhizome-suggest-multi-item',
					...(isActive ? ['is-selected'] : []),
					...(isChecked ? ['is-checked'] : []),
				],
				attr: {
					'data-filtered-pos': String(pos),
					'data-candidate-index': String(entry.index),
					'data-checked': isChecked ? 'true' : 'false',
				},
			});
			const checkbox = itemEl.createEl('input', {
				cls: 'rhizome-suggest-multi-checkbox',
				attr: {
					type: 'checkbox',
					tabindex: '-1',
					...(isChecked ? { checked: 'checked' } : {}),
				},
			});
			checkbox.checked = isChecked;
			renderCandidateRowContent(entry, itemEl);
			this.rowEls.push({ itemEl, checkbox, candidateIndex: entry.index });
			if (isActive) {
				const scrollable = itemEl as { scrollIntoView?: (arg?: unknown) => void };
				scrollable.scrollIntoView?.({ block: 'nearest' });
			}
		}
	}

	private submitSelection(): void {
		if (this.settled) return;
		this.settled = true;
		const ordered = Object.freeze(
			this.request.candidates.filter((_, idx) => this.selected.has(idx)),
		);
		this.close();
		this.resolveResult({ cancelled: false, values: ordered });
	}
}
