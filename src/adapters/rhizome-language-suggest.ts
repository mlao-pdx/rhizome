import type { Text } from '@codemirror/state';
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
import type { BodyScanCache } from './body-scan-cache';
import type { AuthoringCapabilityStore } from './codeblock-capability-store';
import type { ExportGraph } from './export-graph';
import type { NormalizedDocumentCache } from './normalized-document-cache';
import { detectIconSuggestTrigger } from './rhizome-icon-suggest-triggers';
import { LanguageCatalogSnapshotStore } from './rhizome-language-suggest-catalog';
import {
	buildCmTextFromEditor,
	docPosToEditorPos,
	editorPosToDocOffset,
	escapeUnescapedTablePipes,
	type RebasedZoneCompletion,
	renderLanguageSuggestionRow,
	resolveLanguageZoneCompletionAt,
} from './rhizome-language-suggest-zone';
import type { VaultPropertyTypeStore } from './vault-property-type-store';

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
	readonly propertyTypeStore?: Pick<VaultPropertyTypeStore, 'getRegistry' | 'digest'> | undefined;
	readonly documentCache?:
		| (Pick<NormalizedDocumentCache, 'entries' | 'mutationRevision'> &
				Partial<Pick<NormalizedDocumentCache, 'get' | 'getFrontmatterTypes'>>)
		| undefined;
	readonly bodyScanCache?: Pick<BodyScanCache, 'getPositionMarkers'> | undefined;
	readonly exportGraph?:
		| Pick<ExportGraph, 'getAllHealthyOwners' | 'getAllOwnersByPath' | 'graphRevision'>
		| undefined;
	readonly capabilityStore?: Pick<AuthoringCapabilityStore, 'resolveTargetContract'> | undefined;
	readonly isIgnoredFile?: ((file: TFile) => boolean) | undefined;
	readonly isExternalSuggestionOpen?: (() => boolean) | undefined;
	readonly getActiveTimeZone?: (() => string) | undefined;
	readonly getSupportedValuesOf?:
		((key: 'timeZone' | 'currency') => readonly string[]) | undefined;
}

/**
 * Zone-aware Obsidian `EditorSuggest` serving Rhizome static grammar (Category 2), live zero-disk-I/O
 * vault/index catalogs (Category 3), and contextual follow-ups (Category 4) at priority `#3`
 * behind `RhizomeIconSuggest` and `RhizomeInlineSuggest`.
 */
export class RhizomeLanguageSuggest extends EditorSuggest<RhizomeLanguageSuggestion> {
	override limit = 50;
	private activeCompletion: RebasedZoneCompletion | null = null;
	private activeDoc: Text | null = null;
	private cachedUncertainRevision = -1;
	private cachedUncertainKeys: ReadonlySet<string> = new Set();
	private readonly catalogStore = new LanguageCatalogSnapshotStore();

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

	private isOtherSuggestionPopupOpen(): boolean {
		if (this.options.isExternalSuggestionOpen?.() === true) return true;
		const suggestMgr = (
			this.app?.workspace as unknown as
				| {
						editorSuggest?: { currentSuggest?: unknown };
				  }
				| undefined
		)?.editorSuggest;
		if (suggestMgr?.currentSuggest && suggestMgr.currentSuggest !== this) {
			return true;
		}
		if (typeof activeDocument !== 'undefined' && this.context === null) {
			return activeDocument.querySelector('.suggestion-container') !== null;
		}
		return false;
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

	private buildCatalog(activeFilePath: string | null, fenceFromPath: string | null) {
		return this.catalogStore.createProvider(
			{
				app: this.app,
				getRhizomeFolder: () => this.options.getRhizomeFolder?.() ?? 'Rhizome',
				getConfigDir: this.options.getConfigDir,
				propertyTypeStore: this.options.propertyTypeStore,
				documentCache: this.options.documentCache,
				bodyScanCache: this.options.bodyScanCache,
				exportGraph: this.options.exportGraph,
				capabilityStore: this.options.capabilityStore,
				isIgnoredFile: this.options.isIgnoredFile,
				isExternalSuggestionOpen: () => this.isOtherSuggestionPopupOpen(),
				getActiveTimeZone: this.options.getActiveTimeZone,
				getSupportedValuesOf: this.options.getSupportedValuesOf,
			},
			activeFilePath,
			fenceFromPath,
		);
	}

	override onTrigger(
		cursor: EditorPosition,
		editor: Editor,
		file: TFile | null,
	): EditorSuggestTriggerInfo | null {
		// Strict priority #3: never steal `| icon` / `lucide-*` / `icon: color:` slots from `RhizomeIconSuggest`.
		if (detectIconSuggestTrigger(editor, cursor) !== null) {
			this.activeCompletion = null;
			this.activeDoc = null;
			return null;
		}

		const doc = this.resolveDoc(editor);
		const cursorOffset = editorPosToDocOffset(doc, cursor);
		const filePath = file?.path ?? null;
		const found = resolveLanguageZoneCompletionAt(
			doc,
			cursorOffset,
			filePath,
			this.options.getRhizomeFolder?.() ?? null,
			this.options.getConfigDir?.() ?? null,
			(prop) => this.hasUncertainProperty(prop),
			(fromPath) => this.buildCatalog(filePath, fromPath),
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
		const filePath = context.file?.path ?? null;
		if (
			!this.activeCompletion ||
			this.activeDoc !== currentDoc ||
			this.activeCompletion.result.triggerTo !== cursorOffset
		) {
			const refreshed = resolveLanguageZoneCompletionAt(
				currentDoc,
				cursorOffset,
				filePath,
				this.options.getRhizomeFolder?.() ?? null,
				this.options.getConfigDir?.() ?? null,
				(prop) => this.hasUncertainProperty(prop),
				(fromPath) => this.buildCatalog(filePath, fromPath),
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
		renderLanguageSuggestionRow(value.candidate, value.fuzzyResult, el, {
			setIcon,
			renderResults,
		});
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

		if (
			value.slotKind === 'arg-option-key' ||
			(value.slotKind === 'fence-arg' && value.candidate.label === 'from ""')
		) {
			const suggestMgr = (
				this.app?.workspace as unknown as
					| {
							editorSuggest?: {
								trigger?: (
									editor: Editor,
									file: TFile | null,
									allowEmpty: boolean,
								) => void;
							};
					  }
					| undefined
			)?.editorSuggest;
			if (suggestMgr?.trigger) {
				const { editor, file } = ctx;
				queueMicrotask(() => {
					suggestMgr.trigger?.(editor, file, true);
				});
			}
		}
	}
}
