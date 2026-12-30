import type { EditorView } from '@codemirror/view';
import { scanHeaderAssignmentOffset, type ScannedInlineComment } from '@core/scanner';
import { resolveEditorZone } from './rhizome-editor-zone';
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
			(p) =>
				p.source === 'rhizome' &&
				p.carrier === 'pair' &&
				p.trailerRange.from === comment.from,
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

export function isEditorSuggestPopupOpen(view: EditorView, isSuggestOpen?: () => boolean): boolean {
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

function findInnermostSubDelimiterHopOnLine(
	lineAfterCursor: string,
	beforeInScope: string,
): number | null {
	let bestRel: number | null = null;
	const consider = (relEnd: number): void => {
		if (bestRel === null || relEnd < bestRel) bestRel = relEnd;
	};

	if ((beforeInScope.match(/~/g)?.length ?? 0) % 2 === 1) {
		const idx = lineAfterCursor.indexOf('~');
		if (idx !== -1 && lineAfterCursor[idx + 1] !== '~') {
			const commaIdx = lineAfterCursor.slice(0, idx).indexOf(',');
			if (commaIdx !== -1) {
				consider(commaIdx + (lineAfterCursor[commaIdx + 1] === ' ' ? 2 : 1));
			} else {
				consider(idx + 1);
			}
		}
	}

	if (/^\s*for\s+[a-zA-Z_][a-zA-Z0-9_-]*$/.test(beforeInScope)) {
		const inHop = /^([ \t]+in[ \t])/.exec(lineAfterCursor);
		if (inHop) consider(inHop[1]!.length);
	}

	if (
		/(?:\?matches|\bnot\s+matches|\bmatches|\bexclude\s*:\s*(?:\[[^\]]*)?)\s*\/[^/\n]*$/.test(
			beforeInScope,
		)
	) {
		for (let i = 0; i < lineAfterCursor.length; i++) {
			if (lineAfterCursor[i] === '/' && lineAfterCursor[i - 1] !== '\\') {
				consider(i + 1);
				break;
			}
		}
	}

	const openParens =
		(beforeInScope.match(/\(/g)?.length ?? 0) - (beforeInScope.match(/\)/g)?.length ?? 0);
	if (openParens > 0) {
		const idx = lineAfterCursor.indexOf(')');
		if (idx !== -1) consider(idx + 1);
	}

	return bestRel;
}

/**
 * Performs a popup-aware stateless `Tab` delimiter hop across `~` headers (`::%%`), closing `%%`
 * and `%%%%` delimiters, closing backticks of `◊ ...` inline spans, Zone 1 `}}`/`-}}` & `%}`/`-%}`
 * tags, and innermost `~`, `/`, and `)` sub-expression closers (`Editor Ergonomics.md` §1.3, `I001`).
 */
export function runStatelessTabHop(
	view: EditorView,
	isComposingOrFrozen: (v: EditorView) => boolean,
	isSuggestOpen?: () => boolean,
	configDir?: string | null,
): boolean {
	if (isComposingOrFrozen(view) || isEditorSuggestPopupOpen(view, isSuggestOpen)) return false;
	const sel = view.state.selection;
	if (sel.ranges.length !== 1 || !sel.main.empty) return false;

	const pos = sel.main.head;
	const doc = view.state.doc;
	const line = doc.lineAt(pos);
	const lineAfter = doc.sliceString(pos, line.to);
	const cached = getCachedInlineEditorDoc(doc);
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

	for (const prop of cached.inlineDoc.properties) {
		if (prop.source !== 'rhizome') continue;
		if (pos >= prop.contentRange.from && pos <= prop.contentRange.to) {
			const subHop = findInnermostSubDelimiterHopOnLine(
				raw.slice(pos, Math.min(line.to, prop.contentRange.to)),
				raw.slice(prop.contentRange.from, pos),
			);
			if (subHop !== null) {
				view.dispatch({ selection: { anchor: pos + subHop } });
				return true;
			}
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
		const sigil = raw[comment.payloadFrom];
		if ((sigil === '.' || sigil === '!') && pos >= comment.payloadFrom && pos < comment.to) {
			view.dispatch({ selection: { anchor: comment.to } });
			return true;
		}
		if (comment.from < pos && pos >= comment.payloadTo && pos < comment.to) {
			view.dispatch({ selection: { anchor: comment.to } });
			return true;
		}
	}

	for (const span of getCachedRhizomeInlineSpans(doc)) {
		const closeFrom = span.spanTo - span.backtickCount;
		if (pos >= span.interiorFrom && pos < span.spanTo) {
			if (pos <= closeFrom) {
				const subHop = findInnermostSubDelimiterHopOnLine(
					doc.sliceString(pos, Math.min(line.to, closeFrom)),
					doc.sliceString(span.interiorFrom, pos),
				);
				if (subHop !== null) {
					view.dispatch({ selection: { anchor: pos + subHop } });
					return true;
				}
			}
			view.dispatch({ selection: { anchor: span.spanTo } });
			return true;
		}
	}

	const resolved = resolveEditorZone(doc, pos, configDir);
	if (resolved.zone === 'template-outer' && resolved.delimiter?.closed) {
		const d = resolved.delimiter;
		const subHop = findInnermostSubDelimiterHopOnLine(
			doc.sliceString(pos, Math.min(line.to, d.innerTo)),
			doc.sliceString(d.innerFrom, pos),
		);
		if (subHop !== null) {
			view.dispatch({ selection: { anchor: pos + subHop } });
			return true;
		}
		if (/^[ \t]*-?$/.test(doc.sliceString(pos, d.innerTo))) {
			view.dispatch({ selection: { anchor: d.to } });
			return true;
		}
		return false;
	}
	if (resolved.zone === 'inert' && resolved.touchingDelimiter?.closed) {
		const d = resolved.touchingDelimiter;
		if (pos >= d.innerTo && pos < d.to) {
			view.dispatch({ selection: { anchor: d.to } });
			return true;
		}
	}
	if (resolved.zone === 'rhizome-script') {
		const subHop = findInnermostSubDelimiterHopOnLine(
			lineAfter,
			doc.sliceString(resolved.lineStartOffset, pos),
		);
		if (subHop !== null) {
			view.dispatch({ selection: { anchor: pos + subHop } });
			return true;
		}
	}
	if (resolved.zone === 'query-body') {
		const subHop = findInnermostSubDelimiterHopOnLine(lineAfter, resolved.slice);
		if (subHop !== null) {
			view.dispatch({ selection: { anchor: pos + subHop } });
			return true;
		}
	}
	if (resolved.zone === 'task-line') {
		const subHop = findInnermostSubDelimiterHopOnLine(
			lineAfter,
			doc.sliceString(resolved.lineFrom, pos),
		);
		if (subHop !== null) {
			view.dispatch({ selection: { anchor: pos + subHop } });
			return true;
		}
	}

	return false;
}
