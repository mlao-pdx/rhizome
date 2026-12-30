import { Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { LanguageCompletionCandidate, LanguageCompletionResult } from '@core/templates';
import {
	type App,
	type Editor,
	type EditorPosition,
	EditorSuggest,
	type EditorSuggestContext,
	type EditorSuggestTriggerInfo,
	prepareFuzzySearch,
	renderResults,
	type SearchResult,
	setIcon,
	type TFile,
} from 'obsidian';
import type { NormalizedDocumentCache } from './normalized-document-cache';
import {
	type RebasedZoneCompletion,
	resolveLanguageZoneCompletionAt,
} from './rhizome-language-suggest-zone';

/**
 * Ranked suggestion item rendered by `RhizomeLanguageSuggest`.
 */
export interface RhizomeLanguageSuggestion {
	readonly candidate: LanguageCompletionCandidate;
	readonly slotKind: LanguageCompletionResult['slotKind'];
	readonly replaceFrom: EditorPosition;
	readonly replaceTo: EditorPosition;
	readonly isTableRow: boolean;
	readonly fuzzyResult: SearchResult | null;
}

/**
 * Runtime dependencies injected into `RhizomeLanguageSuggest` (`zero` disk I/O on keystrokes).
 */
export interface RhizomeLanguageSuggestOptions {
	readonly getRhizomeFolder?: (() => string) | undefined;
	readonly getConfigDir?: (() => string) | undefined;
	readonly documentCache?:
		Pick<NormalizedDocumentCache, 'entries' | 'mutationRevision'> | undefined;
}

function buildCmTextFromEditor(editor: Editor): Text {
	const count = editor.lineCount();
	const lines: string[] = [];
	for (let i = 0; i < count; i++) {
		lines.push(editor.getLine(i));
	}
	return Text.of(lines);
}

function docPosToEditorPos(doc: Text, offset: number): EditorPosition {
	const clamped = Math.max(0, Math.min(doc.length, offset));
	const line = doc.lineAt(clamped);
	return { line: line.number - 1, ch: clamped - line.from };
}

function escapeUnescapedTablePipes(text: string): {
	escaped: string;
	addedBefore: (idx: number) => number;
} {
	let escaped = '';
	const addedAt: number[] = [];
	let added = 0;
	let backslashRun = 0;
	for (let i = 0; i < text.length; i++) {
		addedAt.push(added);
		const ch = text[i]!;
		if (ch === '|' && backslashRun % 2 === 0) {
			escaped += '\\|';
			added++;
			backslashRun = 0;
		} else {
			escaped += ch;
			backslashRun = ch === '\\' ? backslashRun + 1 : 0;
		}
	}
	addedAt.push(added);
	return {
		escaped,
		addedBefore: (idx) => addedAt[Math.min(Math.max(0, idx), addedAt.length - 1)]!,
	};
}

function editorPosToDocOffset(doc: Text, pos: EditorPosition): number {
	const lineNum = Math.max(1, Math.min(doc.lines, pos.line + 1));
	const line = doc.line(lineNum);
	return Math.min(line.to, line.from + Math.max(0, pos.ch));
}

/**
 * Zone-aware Obsidian `EditorSuggest` serving Rhizome static grammar (Category 2) and contextual
 * follow-up (Category 4) completions at priority `#3` behind `RhizomeIconSuggest` and `RhizomeInlineSuggest`.
 */
export class RhizomeLanguageSuggest extends EditorSuggest<RhizomeLanguageSuggestion> {
	override limit = 50;
	private activeCompletion: RebasedZoneCompletion | null = null;
	private activeDoc: Text | null = null;
	private cachedUncertainRevision = -1;
	private cachedUncertainKeys: ReadonlySet<string> = new Set();

	constructor(
		app: App,
		private readonly options: RhizomeLanguageSuggestOptions = {},
	) {
		super(app);
		this.scope.register([], 'Tab', (evt: KeyboardEvent) => {
			const chooser = (
				this as unknown as {
					suggestions?: { useSelectedItem(e: MouseEvent | KeyboardEvent): void };
				}
			).suggestions;
			if (chooser) {
				evt.preventDefault();
				chooser.useSelectedItem(evt);
				return false;
			}
			return undefined;
		});
	}

	private hasUncertainProperty(propertyName: string): boolean {
		const cache = this.options.documentCache;
		if (!cache) return false;
		if (cache.mutationRevision !== this.cachedUncertainRevision) {
			const keys = new Set<string>();
			for (const [, doc] of cache.entries()) {
				for (const occ of doc.propertyOccurrences) {
					if (occ.typedValues.some((tv) => tv.kind === 'uncertain')) {
						keys.add(occ.key);
					}
				}
			}
			this.cachedUncertainKeys = keys;
			this.cachedUncertainRevision = cache.mutationRevision;
		}
		return this.cachedUncertainKeys.has(propertyName.trim().toLowerCase());
	}

	private resolveDoc(editor: Editor): Text {
		const cmView = (editor as unknown as { cm?: EditorView }).cm;
		return cmView ? cmView.state.doc : buildCmTextFromEditor(editor);
	}

	override onTrigger(
		cursor: EditorPosition,
		editor: Editor,
		file: TFile | null,
	): EditorSuggestTriggerInfo | null {
		const doc = this.resolveDoc(editor);
		const cursorOffset = editorPosToDocOffset(doc, cursor);
		const found = resolveLanguageZoneCompletionAt(
			doc,
			cursorOffset,
			file?.path ?? null,
			this.options.getRhizomeFolder?.() ?? null,
			this.options.getConfigDir?.() ?? null,
			(prop) => this.hasUncertainProperty(prop),
		);
		if (!found) {
			this.activeCompletion = null;
			this.activeDoc = null;
			return null;
		}
		this.activeCompletion = found;
		this.activeDoc = doc;
		return {
			start: docPosToEditorPos(doc, found.result.triggerFrom),
			end: docPosToEditorPos(doc, found.result.triggerTo),
			query: found.result.query,
		};
	}

	override getSuggestions(context: EditorSuggestContext): RhizomeLanguageSuggestion[] {
		const currentDoc = this.resolveDoc(context.editor);
		const cursorOffset = editorPosToDocOffset(currentDoc, context.end);
		if (
			!this.activeCompletion ||
			this.activeDoc !== currentDoc ||
			this.activeCompletion.result.triggerTo !== cursorOffset
		) {
			const refreshed = resolveLanguageZoneCompletionAt(
				currentDoc,
				cursorOffset,
				context.file?.path ?? null,
				this.options.getRhizomeFolder?.() ?? null,
				this.options.getConfigDir?.() ?? null,
				(prop) => this.hasUncertainProperty(prop),
			);
			this.activeCompletion = refreshed;
			this.activeDoc = refreshed ? currentDoc : null;
		}
		const active = this.activeCompletion;
		const doc = this.activeDoc;
		if (!active || !doc) return [];

		const replaceFrom = docPosToEditorPos(doc, active.result.replaceFrom);
		const replaceTo = docPosToEditorPos(doc, active.result.replaceTo);
		const rawQuery = context.query.trim();
		const matcher = rawQuery.length > 0 ? prepareFuzzySearch(rawQuery) : null;

		const scored: {
			item: RhizomeLanguageSuggestion;
			boost: number;
			score: number;
			order: number;
		}[] = [];
		for (const candidate of active.result.candidates) {
			let fuzzyResult: SearchResult | null = null;
			if (matcher) {
				fuzzyResult = matcher(candidate.label);
				if (
					!fuzzyResult &&
					candidate.label.startsWith('"') &&
					candidate.label.endsWith('"')
				) {
					const innerMatch = matcher(candidate.label.slice(1, -1));
					if (innerMatch) {
						fuzzyResult = {
							score: innerMatch.score,
							matches: innerMatch.matches.map(([s, e]) => [s + 1, e + 1]),
						};
					}
				}
				if (!fuzzyResult) continue;
			}
			scored.push({
				item: {
					candidate,
					slotKind: active.result.slotKind,
					replaceFrom,
					replaceTo,
					isTableRow: active.isTableRow,
					fuzzyResult,
				},
				boost: candidate.boostTier ?? 0,
				score: fuzzyResult?.score ?? 0,
				order: candidate.sortOrder,
			});
		}

		scored.sort((a, b) => {
			if (b.boost !== a.boost) return b.boost - a.boost;
			if (b.score !== a.score) return b.score - a.score;
			return a.order - b.order;
		});

		return scored.slice(0, this.limit).map((s) => s.item);
	}

	override renderSuggestion(value: RhizomeLanguageSuggestion, el: HTMLElement): void {
		el.classList.add('mod-complex');
		const iconWrap = el.createDiv({ cls: 'suggestion-icon' });
		const flair = iconWrap.createSpan({ cls: 'suggestion-flair' });
		if (value.candidate.isEmojiIcon) {
			flair.textContent = value.candidate.icon;
		} else {
			setIcon(flair, value.candidate.icon);
		}

		const content = el.createDiv({ cls: 'suggestion-content' });
		const title = content.createDiv({ cls: 'suggestion-title' });
		if (value.fuzzyResult && value.fuzzyResult.matches.length > 0) {
			renderResults(title, value.candidate.label, value.fuzzyResult);
		} else {
			title.textContent = value.candidate.label;
		}
		if (value.candidate.detail) {
			content.createDiv({ cls: 'suggestion-note', text: value.candidate.detail });
		}

		const aux = el.createDiv({ cls: 'suggestion-aux' });
		aux.createSpan({ cls: 'suggestion-note', text: value.candidate.categoryBadge });
	}

	override selectSuggestion(
		value: RhizomeLanguageSuggestion,
		_evt: MouseEvent | KeyboardEvent,
	): void {
		const ctx = this.context;
		if (!ctx) return;

		const insertRaw = value.candidate.insertText;
		const pipeEscaped = value.isTableRow ? escapeUnescapedTablePipes(insertRaw) : null;
		const insertText = pipeEscaped ? pipeEscaped.escaped : insertRaw;
		ctx.editor.replaceRange(insertText, value.replaceFrom, value.replaceTo);

		const rawCaretRel = value.candidate.cursorOffsetInInsert ?? insertRaw.length;
		const finalRel = rawCaretRel + (pipeEscaped ? pipeEscaped.addedBefore(rawCaretRel) : 0);
		const lines = insertText.slice(0, finalRel).split('\n');
		const targetLine = value.replaceFrom.line + lines.length - 1;
		const targetCh =
			lines.length === 1
				? value.replaceFrom.ch + lines[0]!.length
				: lines[lines.length - 1]!.length;

		this.close();
		this.context = null;
		ctx.editor.setCursor({ line: targetLine, ch: targetCh });

		if (value.slotKind === 'arg-option-key') {
			const suggestMgr = (
				this.app.workspace as unknown as {
					editorSuggest?: {
						trigger?: (editor: Editor, file: TFile | null, allowEmpty: boolean) => void;
					};
				}
			).editorSuggest;
			if (suggestMgr?.trigger) {
				const { editor, file } = ctx;
				queueMicrotask(() => {
					suggestMgr.trigger?.(editor, file, true);
				});
			}
		}
	}
}
