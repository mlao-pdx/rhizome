import { type Extension, Prec, StateField } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { scanHeaderAssignmentOffset } from '@core/scanner';
import {
	type CachedInlineEditorDoc,
	getCachedInlineEditorDoc,
	isRangeExcludedForProseInline,
} from './rhizome-inline-doc-cache';
import { setCompositionFrozenEffect } from './rhizome-inline-live-preview';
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
 * Deletes both halves of an empty auto-paired sigiled construct (`%%.^%%`, `%%!^%%`,
 * `%%~^::%%%%%%`) in a single Undo transaction, returning `true` when handled.
 */
export function applyEmptyPairBackspace(view: EditorView): boolean {
	return runEmptyPairBackspace(view, isComposingOrFrozen);
}

/**
 * Performs a popup-aware stateless `Tab` delimiter hop across `~` headers (`::%%`), closing `%%`
 * and `%%%%` delimiters, and closing backticks of evaluated `◊ ...` inline spans.
 */
export function applyStatelessTabHop(view: EditorView, isSuggestOpen?: () => boolean): boolean {
	return runStatelessTabHop(view, isComposingOrFrozen, isSuggestOpen);
}

/**
 * Dispatches prose inline typing-aid input logic for a single character insertion at `pos`.
 */
export function applyProseInlineCharInput(
	view: EditorView,
	from: number,
	to: number,
	text: string,
): boolean {
	if (from !== to || text.length !== 1) return false;
	if (isComposingOrFrozen(view)) return false;
	if (view.state.selection.ranges.length !== 1) return false;

	if (text === '.' || text === '!' || text === '~') {
		const cached = getCachedInlineEditorDoc(view.state.doc);
		return handleSigiledOpenerInput(view, cached, from, text);
	}
	if (text === ':') {
		const cached = getCachedInlineEditorDoc(view.state.doc);
		return handleDoubleColonInPairHeader(view, cached, from);
	}
	if (text === '%') {
		const cached = getCachedInlineEditorDoc(view.state.doc);
		return handlePercentInput(view, cached, from);
	}
	return false;
}

/**
 * Builds the CodeMirror 6 prose inline typing-aids extension (`%%.`, `%%!`, `%%~` paired openers,
 * `::` overtype & stateless `Tab` hops, `50% %%` percentage spacing, `%` eat-on-close, and
 * symmetric empty-pair `Backspace`).
 */
export function createRhizomeProseTypingAidsExtension(isSuggestOpen?: () => boolean): Extension {
	return [
		proseCompositionFrozenField,
		EditorView.inputHandler.of((view, from, to, text) =>
			applyProseInlineCharInput(view, from, to, text),
		),
		Prec.high(
			keymap.of([
				{
					key: 'Backspace',
					run: (view) => applyEmptyPairBackspace(view),
				},
				{
					key: 'Tab',
					run: (view) => applyStatelessTabHop(view, isSuggestOpen),
				},
			]),
		),
	];
}
