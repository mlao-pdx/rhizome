import { type Extension, Prec, StateField } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { scanHeaderAssignmentOffset } from '@core/scanner';
import type { TemplateFolderConfig } from '@core/templates';
import { type BlockEnterContext, handleRhizomeBlockEnterKey } from './rhizome-block-enter-aids';
import {
	type CachedInlineEditorDoc,
	getCachedInlineEditorDoc,
	isRangeExcludedForProseInline,
} from './rhizome-inline-doc-cache';
import { setCompositionFrozenEffect } from './rhizome-inline-live-preview';
import {
	computeLanguageEmptyPairBackspaceSpec,
	computeLanguageTypingInputSpec,
} from './rhizome-language-typing-aids';
import {
	findPairHeaderCommentAt,
	isOddBackslashEscaped,
	isPairFourPercentCloser,
	runEmptyPairBackspace,
	runStatelessTabHop,
} from './rhizome-prose-navigation-keys';

const proseCompositionFrozenField = StateField.define<boolean>({
	create: () => false,
	update(prev, tr) {
		for (const eff of tr.effects) {
			if (eff.is(setCompositionFrozenEffect)) {
				return eff.value;
			}
		}
		return prev;
	},
});

function isComposingOrFrozen(view: EditorView): boolean {
	if (view.composing) return true;
	return view.state.field(proseCompositionFrozenField, false) === true;
}

function countUnescapedDoublePercents(lineText: string, startCh: number): number {
	let count = 0;
	let i = startCh;
	while (i + 1 < lineText.length) {
		if (lineText[i] === '\\') {
			i += 2;
			continue;
		}
		if (lineText[i] === '%' && lineText[i + 1] === '%') {
			count++;
			i += 2;
			continue;
		}
		i++;
	}
	return count;
}

function isDoublePercentOpenerAt(cached: CachedInlineEditorDoc, openOffset: number): boolean {
	const { scan } = cached.inlineDoc;
	if (scan.strays.some((s) => s.from === openOffset)) return true;
	if (scan.blockComments.some((b) => b.from === openOffset)) return true;
	if (scan.inlineComments.some((c) => c.from === openOffset)) return true;
	return false;
}

function handleSigiledOpenerInput(
	view: EditorView,
	cached: CachedInlineEditorDoc,
	pos: number,
	sigil: '.' | '!' | '~',
): boolean {
	const line = view.state.doc.lineAt(pos);
	const ch = pos - line.from;
	const lineText = line.text;
	if (ch < 2 || lineText.slice(ch - 2, ch) !== '%%') return false;
	const openCh = ch - 2;
	if (
		openCh > 0 &&
		lineText[openCh - 1] === '%' &&
		!isOddBackslashEscaped(lineText, openCh - 1)
	) {
		return false;
	}
	if (isOddBackslashEscaped(lineText, openCh)) return false;

	const openOffset = pos - 2;
	if (isRangeExcludedForProseInline(cached, openOffset, pos, openOffset)) {
		return false;
	}
	if (!isDoublePercentOpenerAt(cached, openOffset)) {
		return false;
	}

	const hasAutoPairedCloser =
		lineText.slice(ch, ch + 2) === '%%' &&
		cached.inlineDoc.scan.inlineComments.some(
			(c) => c.from === openOffset && c.to === pos + 2,
		) &&
		countUnescapedDoublePercents(lineText, ch) % 2 === 1;

	const replaceTo = hasAutoPairedCloser ? pos + 2 : pos;
	const insert = sigil === '~' ? '~::%%%%%%' : `${sigil}%%`;
	view.dispatch({
		changes: { from: pos, to: replaceTo, insert },
		selection: { anchor: pos + 1 },
		userEvent: 'input.type',
	});
	return true;
}

function handleDoubleColonInPairHeader(
	view: EditorView,
	cached: CachedInlineEditorDoc,
	pos: number,
): boolean {
	const comment = findPairHeaderCommentAt(cached, pos);
	if (comment === null) return false;

	const raw = cached.rawText;
	if (raw.slice(pos, pos + 4) !== '::%%') return false;
	if (pos <= comment.payloadFrom + 1) return false;
	if (raw[pos - 1] !== ':' || isOddBackslashEscaped(raw, pos - 1)) return false;

	view.dispatch({
		changes: { from: pos - 1, to: pos, insert: '' },
		selection: { anchor: pos + 3 },
		userEvent: 'input.type',
	});
	return true;
}

function handlePercentInput(view: EditorView, cached: CachedInlineEditorDoc, pos: number): boolean {
	const raw = cached.rawText;
	for (const comment of cached.inlineDoc.scan.inlineComments) {
		const sigil = raw[comment.payloadFrom];
		if (
			(sigil === '.' || sigil === '!') &&
			pos === comment.payloadTo &&
			pos > comment.payloadFrom + 3
		) {
			const prevCode = raw.charCodeAt(pos - 1);
			if (prevCode >= 0x30 && prevCode <= 0x39) {
				const headerScan = scanHeaderAssignmentOffset(
					raw,
					comment.payloadFrom + 1,
					pos,
					false,
				);
				if (headerScan.ok) {
					view.dispatch({
						changes: { from: pos, to: pos, insert: '% ' },
						selection: { anchor: pos + 2 },
						userEvent: 'input.type',
					});
					return true;
				}
			}
		}
	}

	for (const comment of cached.inlineDoc.scan.inlineComments) {
		if (isPairFourPercentCloser(cached, comment)) {
			if (pos >= comment.from && pos < comment.to && raw[pos] === '%') {
				view.dispatch({ selection: { anchor: pos + 1 } });
				return true;
			}
			continue;
		}
		if (
			comment.from < pos &&
			pos >= comment.payloadTo &&
			pos < comment.to &&
			raw[pos] === '%'
		) {
			view.dispatch({ selection: { anchor: pos + 1 } });
			return true;
		}
	}

	return false;
}

/**
 * Deletes both halves of an empty auto-paired construct across Zones 1, 3, 4, and 5 in a single
 * Undo transaction, returning `true` when handled.
 */
export function applyEmptyPairBackspace(view: EditorView, configDir?: string | null): boolean {
	if (runEmptyPairBackspace(view, isComposingOrFrozen)) return true;
	if (isComposingOrFrozen(view)) return false;
	const spec = computeLanguageEmptyPairBackspaceSpec(view.state, configDir);
	if (!spec) return false;
	view.dispatch({
		changes: { from: spec.from, to: spec.to, insert: spec.insert },
		selection: { anchor: spec.anchor },
		userEvent: 'delete.backward',
	});
	return true;
}

/**
 * Performs a popup-aware stateless `Tab` delimiter hop across Zones 1, 3, 4, and 5.
 */
export function applyStatelessTabHop(
	view: EditorView,
	isSuggestOpen?: () => boolean,
	configDir?: string | null,
): boolean {
	return runStatelessTabHop(view, isComposingOrFrozen, isSuggestOpen, configDir);
}

/**
 * Performs `Enter` auto-closing on the `8` paired block tags and multi-line expansion on
 * single-tag `{% rhizome ... %}`.
 */
export function applyRhizomeBlockEnter(
	view: EditorView,
	isSuggestOpen?: () => boolean,
	resolveContext?: (view: EditorView) => BlockEnterContext,
): boolean {
	return handleRhizomeBlockEnterKey(view, isComposingOrFrozen, isSuggestOpen, resolveContext);
}

/**
 * Dispatches Category 1 typing-aid input logic across Zones 1, 3, 4, and 5.
 */
export function applyProseInlineCharInput(
	view: EditorView,
	from: number,
	to: number,
	text: string,
	configDir?: string | null,
): boolean {
	if (isComposingOrFrozen(view)) return false;
	if (view.state.selection.ranges.length !== 1) return false;

	if (from === to && text.length === 1) {
		if (text === '.' || text === '!' || text === '~') {
			const cached = getCachedInlineEditorDoc(view.state.doc);
			if (handleSigiledOpenerInput(view, cached, from, text)) return true;
		} else if (text === ':') {
			const cached = getCachedInlineEditorDoc(view.state.doc);
			if (handleDoubleColonInPairHeader(view, cached, from)) return true;
		} else if (text === '%') {
			const cached = getCachedInlineEditorDoc(view.state.doc);
			if (handlePercentInput(view, cached, from)) return true;
		}
	}

	const spec = computeLanguageTypingInputSpec(view.state, from, to, text, configDir);
	if (!spec) return false;
	view.dispatch({
		changes: { from: spec.from, to: spec.to, insert: spec.insert },
		selection: { anchor: spec.anchor },
		userEvent: 'input.type',
	});
	return true;
}

export interface RhizomeTypingAidsOptions {
	readonly isSuggestOpen?: (() => boolean) | undefined;
	readonly resolveHostContext?: ((view: EditorView) => BlockEnterContext) | undefined;
	readonly getTemplateFolderConfig?: (() => TemplateFolderConfig) | undefined;
}

/**
 * Builds the CodeMirror 6 Category 1 typing-aids extension across Zones 1, 3, 4, and 5.
 */
export function createRhizomeProseTypingAidsExtension(
	optionsOrIsSuggestOpen?: (() => boolean) | RhizomeTypingAidsOptions,
): Extension {
	const opts: RhizomeTypingAidsOptions =
		typeof optionsOrIsSuggestOpen === 'function'
			? { isSuggestOpen: optionsOrIsSuggestOpen }
			: (optionsOrIsSuggestOpen ?? {});
	const getConfigDir = () => opts.getTemplateFolderConfig?.().configDir ?? null;

	const runBracketCharKey =
		(ch: string) =>
		(view: EditorView): boolean => {
			const main = view.state.selection.main;
			return applyProseInlineCharInput(view, main.from, main.to, ch, getConfigDir());
		};

	return [
		proseCompositionFrozenField,
		Prec.highest(
			EditorView.inputHandler.of((view, from, to, text) =>
				applyProseInlineCharInput(view, from, to, text, getConfigDir()),
			),
		),
		Prec.highest(
			keymap.of([
				{ key: '{', run: runBracketCharKey('{') },
				{ key: '}', run: runBracketCharKey('}') },
				{ key: '(', run: runBracketCharKey('(') },
				{ key: ')', run: runBracketCharKey(')') },
				{ key: '`', run: runBracketCharKey('`') },
				{
					key: 'Backspace',
					run: (view) => applyEmptyPairBackspace(view, getConfigDir()),
				},
				{
					key: 'Enter',
					run: (view) =>
						applyRhizomeBlockEnter(view, opts.isSuggestOpen, opts.resolveHostContext),
				},
				{
					key: 'Tab',
					run: (view) => applyStatelessTabHop(view, opts.isSuggestOpen, getConfigDir()),
				},
			]),
		),
	];
}
