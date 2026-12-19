import { ChangeSet, EditorSelection, EditorState, type TransactionSpec } from '@codemirror/state';
import type {
	DataAdapter,
	Editor,
	EditorPosition,
	Stat,
	TFile as ObsidianTFile,
	WorkspaceLeaf,
} from 'obsidian';
import { MockElement, type MockDomElementOptions } from '../support/mock-dom';
import { MarkdownView, TFile } from '../support/mock-obsidian-app';

export interface FakeAdapterFileEntry {
	content: string;
	mtime: number;
	ctime?: number;
}

export interface FakeVaultAdapterController {
	readonly adapter: DataAdapter;
	readonly counts: { stat: number; read: number };
	setFile(path: string, content: string, mtime?: number): void;
	removeFile(path: string): void;
}

/**
 * Constructs a typed `DataAdapter` fake supporting `stat`, `read`, and `exists` with explicit
 * `(mtime, size)` control and call counters for `VaultPropertyTypeStore` tests.
 */
export function createFakeVaultAdapter(
	initialFiles: Readonly<Record<string, string | FakeAdapterFileEntry>> = {},
): FakeVaultAdapterController {
	const store = new Map<string, { content: string; mtime: number; ctime: number }>();
	let nextMtime = 1_700_000_000_000;
	for (const [p, entry] of Object.entries(initialFiles)) {
		if (typeof entry === 'string') {
			store.set(p, { content: entry, mtime: nextMtime++, ctime: 1_700_000_000_000 });
		} else {
			store.set(p, {
				content: entry.content,
				mtime: entry.mtime,
				ctime: entry.ctime ?? 1_700_000_000_000,
			});
		}
	}
	const counts = { stat: 0, read: 0 };
	const adapter = {
		exists: async (normalizedPath: string): Promise<boolean> => store.has(normalizedPath),
		stat: async (normalizedPath: string): Promise<Stat | null> => {
			counts.stat++;
			const found = store.get(normalizedPath);
			if (!found) {
				return null;
			}
			const size = new TextEncoder().encode(found.content).byteLength;
			return { type: 'file', ctime: found.ctime, mtime: found.mtime, size };
		},
		read: async (normalizedPath: string): Promise<string> => {
			counts.read++;
			const found = store.get(normalizedPath);
			if (!found) {
				throw new Error(`ENOENT: ${normalizedPath}`);
			}
			return found.content;
		},
	} as unknown as DataAdapter;

	return {
		adapter,
		counts,
		setFile(path: string, content: string, mtime = nextMtime++): void {
			const prev = store.get(path);
			store.set(path, {
				content,
				mtime,
				ctime: prev?.ctime ?? 1_700_000_000_000,
			});
		},
		removeFile(path: string): void {
			store.delete(path);
		},
	};
}

/**
 * Constructs a typed `TFile` instance backed by `mock-obsidian-app.ts`'s `TFile` class so
 * `instanceof TFile` checks in production adapters behave identically to Obsidian runtime.
 */
export function createFakeTFile(
	path: string,
	statOverrides?: Partial<{ ctime: number; mtime: number; size: number }>,
): ObsidianTFile {
	const slash = path.lastIndexOf('/');
	const name = slash === -1 ? path : path.slice(slash + 1);
	const dot = name.lastIndexOf('.');
	const f = new TFile();
	f.path = path;
	f.name = name;
	f.basename = dot === -1 ? name : name.slice(0, dot);
	f.extension = dot === -1 ? '' : name.slice(dot + 1);
	f.parent = { path: slash === -1 ? '' : path.slice(0, slash) };
	f.stat = {
		ctime: statOverrides?.ctime ?? Date.UTC(2026, 10, 20, 10, 0, 0),
		mtime: statOverrides?.mtime ?? Date.UTC(2026, 10, 21, 12, 0, 0),
		size: statOverrides?.size ?? 120,
	};
	return f as unknown as ObsidianTFile;
}

/**
 * Constructs a host `HTMLElement` backed by `MockElement` implementing Obsidian's DOM extensions
 * (`empty`, `createEl`, `createDiv`, `createSpan`, `setCssProps`, `querySelector`, event listeners).
 */
export function createFakeHostElement(
	tag = 'div',
	options?: MockDomElementOptions & { ownerDocument?: { defaultView?: unknown } },
): HTMLElement & MockElement {
	const el = new MockElement(tag, options);
	if (options?.ownerDocument !== undefined) {
		el.ownerDocument = options.ownerDocument;
	}
	return el as unknown as HTMLElement & MockElement;
}

export interface FakeCm6View {
	readonly state: EditorState;
	readonly dispatchCount: number;
	readonly dispatchedSpecs: readonly TransactionSpec[];
	readonly undoDepth: number;
	readonly focused: boolean;
	dispatch(spec: TransactionSpec): void;
	focus(): void;
	undo(): boolean;
	selectedTexts(): string[];
}

export interface FakeEditorWithCm6 {
	readonly editor: Editor & { readonly cm: FakeCm6View };
	readonly cm: FakeCm6View;
	getText(): string;
	undo(): boolean;
}

/**
 * Constructs a realistic Obsidian `Editor` backed by a real `@codemirror/state` `EditorState`
 * (`editor.cm`) and per-dispatch `ChangeSet.invert(...)` undo history so tests can assert
 * single-transaction (`dispatchCount === 1`) atomic undo behavior directly.
 */
export function createFakeEditorWithCm6(initialDoc: string): FakeEditorWithCm6 {
	let state = EditorState.create({ doc: initialDoc });
	const dispatchedSpecs: TransactionSpec[] = [];
	const undoStack: ChangeSet[] = [];
	let focused = false;

	const offsetToPos = (offset: number): EditorPosition => {
		const clamped = Math.max(0, Math.min(offset, state.doc.length));
		const lineObj = state.doc.lineAt(clamped);
		return { line: lineObj.number - 1, ch: clamped - lineObj.from };
	};

	const posToOffset = (pos: EditorPosition): number => {
		const lineNum = Math.max(1, Math.min(pos.line + 1, state.doc.lines));
		const lineObj = state.doc.line(lineNum);
		return Math.max(lineObj.from, Math.min(lineObj.from + pos.ch, lineObj.to));
	};

	const cm: FakeCm6View = {
		get state() {
			return state;
		},
		get dispatchCount() {
			return dispatchedSpecs.length;
		},
		get dispatchedSpecs() {
			return dispatchedSpecs;
		},
		get undoDepth() {
			return undoStack.length;
		},
		get focused() {
			return focused;
		},
		dispatch(spec: TransactionSpec) {
			dispatchedSpecs.push(spec);
			const tr = state.update(spec);
			if (!tr.changes.empty) {
				undoStack.push(tr.changes.invert(tr.startState.doc));
			}
			state = tr.state;
		},
		focus() {
			focused = true;
		},
		undo(): boolean {
			const inverse = undoStack.pop();
			if (!inverse) {
				return false;
			}
			state = state.update({ changes: inverse }).state;
			return true;
		},
		selectedTexts(): string[] {
			return state.selection.ranges.map((r) => state.doc.sliceString(r.from, r.to));
		},
	};

	const editorObj = {
		cm,
		getValue: () => state.doc.toString(),
		setValue: (next: string) => {
			cm.dispatch({ changes: { from: 0, to: state.doc.length, insert: next } });
		},
		replaceRange: (replacement: string, from: EditorPosition, to?: EditorPosition) => {
			const fromOff = posToOffset(from);
			const toOff = to ? posToOffset(to) : fromOff;
			cm.dispatch({ changes: { from: fromOff, to: toOff, insert: replacement } });
		},
		replaceSelection: (replacement: string) => {
			const main = state.selection.main;
			cm.dispatch({
				changes: { from: main.from, to: main.to, insert: replacement },
				selection: EditorSelection.cursor(main.from + replacement.length),
			});
		},
		getSelection: () => {
			const main = state.selection.main;
			return state.doc.sliceString(main.from, main.to);
		},
		offsetToPos,
		posToOffset,
		getCursor: (side?: 'from' | 'to' | 'head' | 'anchor'): EditorPosition => {
			const main = state.selection.main;
			const off =
				side === 'from'
					? main.from
					: side === 'to'
						? main.to
						: side === 'anchor'
							? main.anchor
							: main.head;
			return offsetToPos(off);
		},
		setCursor: (pos: EditorPosition | number, ch?: number) => {
			const target: EditorPosition =
				typeof pos === 'number' ? { line: pos, ch: ch ?? 0 } : pos;
			cm.dispatch({ selection: EditorSelection.cursor(posToOffset(target)) });
		},
		setSelection: (anchor: EditorPosition, head?: EditorPosition) => {
			const a = posToOffset(anchor);
			const h = head ? posToOffset(head) : a;
			cm.dispatch({ selection: EditorSelection.range(a, h) });
		},
		setSelections: (
			ranges: Array<{ anchor: EditorPosition; head?: EditorPosition }>,
			main?: number,
		) => {
			if (ranges.length === 0) return;
			const cmRanges = ranges.map((r) =>
				EditorSelection.range(posToOffset(r.anchor), posToOffset(r.head ?? r.anchor)),
			);
			cm.dispatch({ selection: EditorSelection.create(cmRanges, main ?? 0) });
		},
		listSelections: () =>
			state.selection.ranges.map((r) => ({
				anchor: offsetToPos(r.anchor),
				head: offsetToPos(r.head),
			})),
		transaction: (tx: {
			changes?: Array<{ from: EditorPosition; to?: EditorPosition; text: string }>;
			selections?: Array<{ from: EditorPosition; to?: EditorPosition }>;
			selection?: { from: EditorPosition; to?: EditorPosition };
		}) => {
			const changes = tx.changes?.map((c) => ({
				from: posToOffset(c.from),
				to: c.to ? posToOffset(c.to) : posToOffset(c.from),
				insert: c.text,
			}));
			const selection = tx.selections?.length
				? EditorSelection.create(
						tx.selections.map((s) =>
							EditorSelection.range(posToOffset(s.from), posToOffset(s.to ?? s.from)),
						),
					)
				: tx.selection
					? EditorSelection.range(
							posToOffset(tx.selection.from),
							posToOffset(tx.selection.to ?? tx.selection.from),
						)
					: undefined;
			cm.dispatch({
				...(changes !== undefined ? { changes } : {}),
				...(selection !== undefined ? { selection } : {}),
			});
		},
		focus: () => {
			cm.focus();
		},
		getLine: (line: number): string => {
			if (line < 0 || line >= state.doc.lines) return '';
			return state.doc.line(line + 1).text;
		},
		lineCount: () => state.doc.lines,
	};

	return {
		editor: editorObj as unknown as Editor & { readonly cm: FakeCm6View },
		cm,
		getText: () => state.doc.toString(),
		undo: () => cm.undo(),
	};
}

/**
 * Constructs a typed `WorkspaceLeaf` whose `view` is a `MarkdownView` with `view.file` and
 * optional `view.editor` + `view.save` wired to standard Obsidian property paths (never `leaf.path`).
 */
export function createFakeMarkdownLeaf(
	file: ObsidianTFile | null,
	options?: {
		readonly editor?: Editor | undefined;
		readonly save?: (() => Promise<void> | void) | undefined;
		readonly onOpenFile?:
			| ((nextFile: ObsidianTFile, openState?: { active?: boolean }) => Promise<void> | void)
			| undefined;
	},
): WorkspaceLeaf & { view: MarkdownView & { save?: () => Promise<void> | void } } {
	const view = new MarkdownView() as MarkdownView & { save?: () => Promise<void> | void };
	view.file = file;
	if (options?.editor !== undefined) {
		view.editor = options.editor as unknown as MarkdownView['editor'];
	}
	if (options?.save !== undefined) {
		view.save = options.save;
	}
	let currentType = 'markdown';
	let currentState: Record<string, unknown> = {
		mode: 'source',
		source: false,
		...(file ? { file: file.path } : {}),
	};
	const leaf = {
		view,
		openFile: async (nextFile: ObsidianTFile, openState?: { active?: boolean }) => {
			view.file = nextFile;
			currentType = 'markdown';
			currentState = { ...currentState, file: nextFile.path };
			await options?.onOpenFile?.(nextFile, openState);
		},
		getViewState: () => ({ type: currentType, state: { ...currentState } }),
		setViewState: async (vs: { type: string; state?: Record<string, unknown> }) => {
			currentType = vs.type;
			currentState = { ...(vs.state ?? {}) };
			if (vs.type === 'markdown') {
				view.mode = currentState.mode === 'preview' ? 'preview' : 'source';
			}
		},
	};
	view.leaf = leaf;
	return leaf as unknown as WorkspaceLeaf & {
		view: MarkdownView & { save?: () => Promise<void> | void };
	};
}
