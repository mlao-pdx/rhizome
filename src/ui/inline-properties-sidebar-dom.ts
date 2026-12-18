import { setTooltip, type TFile } from 'obsidian';
import {
	areSidebarRowListsEqual,
	findActiveSidebarRowIndices,
	type InlinePropertySidebarRow,
} from './inline-properties-sidebar-model';

const TABLE_COLUMNS: ReadonlyArray<{ readonly cls: string; readonly label: string }> = [
	{ cls: 'rhizome-inline-properties-col-line', label: 'Line' },
	{ cls: 'rhizome-inline-properties-col-key', label: 'Key' },
	{ cls: 'rhizome-inline-properties-col-contexts', label: 'Contexts' },
	{ cls: 'rhizome-inline-properties-col-value', label: 'Value' },
];

function formatRowAriaLabel(row: InlinePropertySidebarRow): string {
	const header = row.contexts.length > 0 ? `${row.key} > ${row.contexts.join(' > ')}` : row.key;
	return `Line ${row.lineNumber}: ${header}: ${row.value ?? 'null'}`;
}

/** Resolves the 0-based `data-row-index` of the `.rhizome-inline-properties-row` ancestor of `target`. */
export function parseRowIndexFromTarget(target: EventTarget | null): number | null {
	const rowEl = (target as HTMLElement | null)?.closest?.('.rhizome-inline-properties-row');
	const raw = rowEl?.getAttribute('data-row-index') ?? null;
	if (raw === null) return null;
	const idx = Number(raw);
	return Number.isInteger(idx) && idx >= 0 ? idx : null;
}

/**
 * Owns DOM construction, incremental table reconciliation, and active-row `.is-active` / scroll
 * syncing for {@link InlinePropertiesSidebarView} without `innerHTML` or inline styles.
 */
export class InlinePropertiesSidebarDom {
	private renderMode: 'no-note' | 'empty-note' | 'table' | null = null;
	private rows: readonly InlinePropertySidebarRow[] = [];
	private rowElements: HTMLElement[] = [];
	private activeCaretLine: number | null = null;
	private headerNoteEl: HTMLElement | null = null;
	private headerCountEl: HTMLElement | null = null;
	private tbodyEl: HTMLElement | null = null;

	/** Returns the latest extracted sidebar rows (including fresh `jumpOffset`s). */
	getRows(): readonly InlinePropertySidebarRow[] {
		return this.rows;
	}

	/** Clears all rendered DOM state when the sidebar closes. */
	reset(contentEl: HTMLElement): void {
		this.renderMode = null;
		this.rows = [];
		this.rowElements = [];
		this.activeCaretLine = null;
		this.headerNoteEl = null;
		this.headerCountEl = null;
		this.tbodyEl = null;
		contentEl.empty();
		contentEl.classList.remove('rhizome-inline-properties-view');
	}

	/** Renders the workspace empty state when no Markdown note leaf is open. */
	renderNoNoteState(contentEl: HTMLElement): void {
		this.rows = [];
		this.rowElements = [];
		this.activeCaretLine = null;
		if (this.renderMode === 'no-note') return;
		this.renderMode = 'no-note';
		this.headerNoteEl = null;
		this.headerCountEl = null;
		this.tbodyEl = null;
		contentEl.empty();
		contentEl.createDiv({
			cls: 'rhizome-inline-properties-empty',
			text: 'Open a Markdown note to view its inline properties.',
		});
	}

	/** Reconciles the note header, property table / empty state, and primary-caret highlight. */
	applyRowsAndCaret(
		contentEl: HTMLElement,
		file: TFile,
		nextRows: readonly InlinePropertySidebarRow[],
		caretLine: number | null,
		forceScrollActive: boolean,
	): void {
		if (nextRows.length === 0) {
			this.rows = nextRows;
			this.rowElements = [];
			this.activeCaretLine = caretLine;
			if (this.renderMode === 'empty-note') {
				this.updateHeader(file, 0);
				return;
			}
			this.renderMode = 'empty-note';
			this.tbodyEl = null;
			contentEl.empty();
			this.renderHeader(contentEl, file, 0);
			contentEl.createDiv({
				cls: 'rhizome-inline-properties-empty',
				text: 'No inline properties in this note.',
			});
			return;
		}

		const rowsDisplayChanged = !areSidebarRowListsEqual(this.rows, nextRows);
		this.rows = nextRows;

		if (this.renderMode !== 'table') {
			this.renderMode = 'table';
			contentEl.empty();
			this.renderHeader(contentEl, file, nextRows.length);
			const wrapEl = contentEl.createDiv({ cls: 'rhizome-inline-properties-table-wrap' });
			const tableEl = wrapEl.createEl('table', { cls: 'rhizome-inline-properties-table' });
			const theadRow = tableEl.createEl('thead').createEl('tr');
			for (const col of TABLE_COLUMNS) {
				theadRow.createEl('th', {
					cls: col.cls,
					text: col.label,
					attr: { scope: 'col' },
				});
			}
			this.tbodyEl = tableEl.createEl('tbody');
			this.rebuildTableRows(nextRows);
			this.activeCaretLine = null;
			this.updateActiveRows(caretLine, true);
			return;
		}

		this.updateHeader(file, nextRows.length);
		if (rowsDisplayChanged) {
			this.rebuildTableRows(nextRows);
			const prevCaret = this.activeCaretLine;
			this.activeCaretLine = null;
			this.updateActiveRows(caretLine, forceScrollActive || prevCaret !== caretLine);
		} else {
			this.updateActiveRows(
				caretLine,
				forceScrollActive || this.activeCaretLine !== caretLine,
			);
		}
	}

	/** Updates `.is-active` classes in `O(rows)` without touching `<tbody>` children. */
	updateActiveRows(caretLine: number | null, scrollIfActive: boolean): void {
		const lineChanged = this.activeCaretLine !== caretLine;
		this.activeCaretLine = caretLine;
		const activeIndices = findActiveSidebarRowIndices(this.rows, caretLine);
		const activeSet = activeIndices.length > 0 ? new Set(activeIndices) : null;
		for (let i = 0; i < this.rowElements.length; i++) {
			this.rowElements[i]!.classList.toggle('is-active', activeSet?.has(i) ?? false);
		}
		if (scrollIfActive && lineChanged && activeIndices.length > 0) {
			const targetRow = this.rowElements[activeIndices[0]!];
			if (targetRow && typeof targetRow.scrollIntoView === 'function') {
				targetRow.scrollIntoView({ block: 'nearest' });
			}
		}
	}

	private renderHeader(contentEl: HTMLElement, file: TFile, count: number): void {
		const headerEl = contentEl.createDiv({ cls: 'rhizome-inline-properties-header' });
		this.headerNoteEl = headerEl.createSpan({
			cls: 'rhizome-inline-properties-note',
			text: file.basename,
		});
		setTooltip(this.headerNoteEl, file.path, { placement: 'bottom', delay: 200 });
		this.headerCountEl = headerEl.createSpan({
			cls: 'rhizome-inline-properties-count',
			text: String(count),
		});
	}

	private updateHeader(file: TFile, count: number): void {
		if (this.headerNoteEl) {
			this.headerNoteEl.textContent = file.basename;
			setTooltip(this.headerNoteEl, file.path, { placement: 'bottom', delay: 200 });
		}
		if (this.headerCountEl) {
			this.headerCountEl.textContent = String(count);
		}
	}

	private rebuildTableRows(rows: readonly InlinePropertySidebarRow[]): void {
		const tbody = this.tbodyEl;
		if (!tbody) return;
		tbody.empty();
		const built: HTMLElement[] = [];
		for (let i = 0; i < rows.length; i++) {
			const row = rows[i]!;
			const tr = tbody.createEl('tr', {
				cls: 'rhizome-inline-properties-row',
				attr: {
					tabindex: 0,
					'data-row-index': i,
					'data-line': row.lineNumber,
					'aria-label': formatRowAriaLabel(row),
				},
			});
			tr.createEl('td', {
				cls: 'rhizome-inline-properties-cell-line',
				text: String(row.lineNumber),
			});
			tr.createEl('td', { cls: 'rhizome-inline-properties-cell-key', text: row.key });
			if (row.contexts.length > 0) {
				tr.createEl('td', {
					cls: 'rhizome-inline-properties-cell-contexts',
					text: row.contexts.join(' > '),
				});
			} else {
				tr.createEl('td', {
					cls: ['rhizome-inline-properties-cell-contexts', 'is-empty'],
				});
			}
			if (row.value !== null) {
				tr.createEl('td', { cls: 'rhizome-inline-properties-cell-value', text: row.value });
			} else {
				tr.createEl('td', {
					cls: ['rhizome-inline-properties-cell-value', 'is-null'],
					text: 'null',
					attr: { 'data-null': 'true' },
				});
			}
			built.push(tr);
		}
		this.rowElements = built;
	}
}
