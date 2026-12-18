import type { App } from 'obsidian';

/** Snapshot of a single rendered `<tr>` in the Inline Properties Sidebar. */
export interface BddInlinePropertySidebarRowSnapshot {
	readonly line: string;
	readonly key: string;
	readonly contexts: string;
	readonly value: string;
	readonly isNull: boolean;
	readonly isActive: boolean;
}

/** Snapshot returned by `inspectInlinePropertiesSidebar`. */
export interface BddInlinePropertiesSidebarReport {
	readonly openLeafCount: number;
	readonly noteTitle: string | null;
	readonly countBadge: string | null;
	readonly emptyMessage: string | null;
	readonly rows: readonly BddInlinePropertySidebarRowSnapshot[];
}

/**
 * Reads the live DOM of the open `rhizome-inline-properties` leaf (if any) in Obsidian's workspace.
 */
export function inspectInlinePropertiesSidebar(app: App): BddInlinePropertiesSidebarReport {
	const leaves = app.workspace.getLeavesOfType('rhizome-inline-properties');
	if (leaves.length === 0) {
		return {
			openLeafCount: 0,
			noteTitle: null,
			countBadge: null,
			emptyMessage: null,
			rows: [],
		};
	}

	const containerEl =
		(leaves[0]!.view as { contentEl?: HTMLElement; containerEl?: HTMLElement }).contentEl ??
		leaves[0]!.view.containerEl;

	const noteEl = containerEl.querySelector<HTMLElement>('.rhizome-inline-properties-note');
	const countEl = containerEl.querySelector<HTMLElement>('.rhizome-inline-properties-count');
	const emptyEl = containerEl.querySelector<HTMLElement>('.rhizome-inline-properties-empty');
	const rowEls = Array.from(
		containerEl.querySelectorAll<HTMLElement>('.rhizome-inline-properties-row'),
	);

	const rows: BddInlinePropertySidebarRowSnapshot[] = rowEls.map((tr) => {
		const cells = tr.querySelectorAll('td');
		const valueCell = cells[3];
		return {
			line: (cells[0]?.textContent ?? '').trim(),
			key: (cells[1]?.textContent ?? '').trim(),
			contexts: (cells[2]?.textContent ?? '').trim(),
			value: (valueCell?.textContent ?? '').trim(),
			isNull: valueCell?.classList.contains('is-null') ?? false,
			isActive: tr.classList.contains('is-active'),
		};
	});

	return {
		openLeafCount: leaves.length,
		noteTitle: noteEl ? (noteEl.textContent ?? '').trim() : null,
		countBadge: countEl ? (countEl.textContent ?? '').trim() : null,
		emptyMessage: emptyEl ? (emptyEl.textContent ?? '').trim() : null,
		rows,
	};
}
