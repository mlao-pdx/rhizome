import type { EditorView } from '@codemirror/view';
import { scanHeaderAssignmentOffset, type ScannedInlineComment } from '@core/scanner';
import { type CachedInlineEditorDoc, getCachedInlineEditorDoc } from './rhizome-inline-doc-cache';
import { getCachedRhizomeInlineSpans } from './rhizome-inline-spans';

export function isOddBackslashEscaped(text: string, index: number): boolean {
	let count = 0;
	for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) {
		count++;
	}
	return (count & 1) === 1;
}

export function findPairHeaderCommentAt(
	cached: CachedInlineEditorDoc,
	pos: number,
): ScannedInlineComment | null {
	for (const c of cached.inlineDoc.scan.inlineComments) {
		if (pos > c.payloadFrom && pos <= c.payloadTo && cached.rawText[c.payloadFrom] === '~') {
			return c;
		}
	}
	return null;
}

export function isPairFourPercentCloser(
	cached: CachedInlineEditorDoc,
	comment: ScannedInlineComment,
): boolean {
	if (comment.payloadFrom !== comment.payloadTo) return false;
	if (
		cached.inlineDoc.properties.some(
			(p) => p.carrier === 'pair' && p.trailerRange.from === comment.from,
		)
	) {
		return true;
	}
	return cached.inlineDoc.scan.inlineComments.some(
		(prev) =>
			prev.lineIndex === comment.lineIndex &&
			prev.to <= comment.from &&
			cached.rawText[prev.payloadFrom] === '~',
	);
}

function isEditorSuggestPopupOpen(view: EditorView, isSuggestOpen?: () => boolean): boolean {
	if (isSuggestOpen?.() === true) return true;
	const ownerDoc =
		view.dom?.ownerDocument ?? (typeof activeDocument !== 'undefined' ? activeDocument : null);
	if (ownerDoc && typeof ownerDoc.getElementsByClassName === 'function') {
		return ownerDoc.getElementsByClassName('suggestion-container').length > 0;
	}
	return false;
}

/**
 * Deletes both halves of an empty auto-paired sigiled construct (`%%.^%%`, `%%!^%%`,
 * `%%~^::%%%%%%`) in a single Undo transaction, returning `true` when handled.
 */
export function runEmptyPairBackspace(
	view: EditorView,
	isComposingOrFrozen: (v: EditorView) => boolean,
): boolean {
	if (isComposingOrFrozen(view)) return false;
	const sel = view.state.selection;
	if (sel.ranges.length !== 1 || !sel.main.empty) return false;
	const pos = sel.main.head;
	if (pos < 3) return false;

	const cached = getCachedInlineEditorDoc(view.state.doc);
	const raw = cached.rawText;
	const openOffset = pos - 3;
	if (raw.slice(openOffset, pos - 1) !== '%%' || isOddBackslashEscaped(raw, openOffset)) {
		return false;
	}

	const sigil = raw[pos - 1];
	if ((sigil === '.' || sigil === '!') && raw.slice(pos, pos + 2) === '%%') {
		const matchesEmptySingle = cached.inlineDoc.scan.inlineComments.some(
			(c) => c.from === openOffset && c.to === pos + 2,
		);
		if (matchesEmptySingle) {
			view.dispatch({
				changes: { from: openOffset, to: pos + 2, insert: '' },
				selection: { anchor: openOffset },
				userEvent: 'delete.backward',
			});
			return true;
		}
	}

	if (sigil === '~' && raw.slice(pos, pos + 8) === '::%%%%%%') {
		const matchesEmptyPairHeader = cached.inlineDoc.scan.inlineComments.some(
			(c) => c.from === openOffset && c.to === pos + 4,
		);
		if (matchesEmptyPairHeader) {
			view.dispatch({
				changes: { from: openOffset, to: pos + 8, insert: '' },
				selection: { anchor: openOffset },
				userEvent: 'delete.backward',
			});
			return true;
		}
	}

	return false;
}

/**
 * Performs a popup-aware stateless `Tab` delimiter hop across `~` headers (`::%%`), closing `%%`
 * and `%%%%` delimiters, and closing backticks of evaluated `◊ ...` inline spans.
 */
export function runStatelessTabHop(
	view: EditorView,
	isComposingOrFrozen: (v: EditorView) => boolean,
	isSuggestOpen?: () => boolean,
): boolean {
	if (isComposingOrFrozen(view)) return false;
	if (isEditorSuggestPopupOpen(view, isSuggestOpen)) return false;
	const sel = view.state.selection;
	if (sel.ranges.length !== 1 || !sel.main.empty) return false;

	const pos = sel.main.head;
	const cached = getCachedInlineEditorDoc(view.state.doc);
	const raw = cached.rawText;

	const pairHeader = findPairHeaderCommentAt(cached, pos);
	if (pairHeader !== null) {
		const assign = scanHeaderAssignmentOffset(
			raw,
			pairHeader.payloadFrom + 1,
			pairHeader.payloadTo,
			false,
		);
		if (
			assign.ok &&
			assign.colonColonOffset + 2 === pairHeader.payloadTo &&
			pos <= assign.colonColonOffset
		) {
			view.dispatch({ selection: { anchor: pairHeader.to } });
			return true;
		}
	}

	for (const comment of cached.inlineDoc.scan.inlineComments) {
		if (isPairFourPercentCloser(cached, comment)) {
			if (pos >= comment.from && pos < comment.to) {
				view.dispatch({ selection: { anchor: comment.to } });
				return true;
			}
			continue;
		}
		if (comment.from < pos && pos >= comment.payloadTo && pos < comment.to) {
			view.dispatch({ selection: { anchor: comment.to } });
			return true;
		}
	}

	for (const span of getCachedRhizomeInlineSpans(view.state.doc)) {
		if (
			span.backtickCount > 0 &&
			pos >= span.spanTo - span.backtickCount &&
			pos < span.spanTo
		) {
			view.dispatch({ selection: { anchor: span.spanTo } });
			return true;
		}
	}

	return false;
}
