import type { Text } from '@codemirror/state';
import type { ResolvedEditorZone } from './rhizome-editor-zone';
import { makeInertZone } from './rhizome-editor-zone-delims';
import { getCachedInlineEditorDoc } from './rhizome-inline-doc-cache';

const BARE_LIST_CONTEXT_CANDIDATE_RE = /^([ \t]*[-*+][ \t]+)(?!\[.\][ \t])([^`(\n]*?>[^`(\n]*)$/;
const BARE_LIST_COLON_CANDIDATE_RE = /^([ \t]*[-*+][ \t]+)(?!\[.\][ \t])([^`(\n]*?)::(.*)$/;
const STANDALONE_MARKER_CANDIDATE_RE = /^\s*(?:\u25CA\S*(?:\s[\s\S]*)?)?$/;

/**
 * Resolves Zone 4 (`inline-property`) across `single` (`.`/`!`), `pair` headers (`~`), `bare`
 * prefixes (`- key::`), and `0..3`-space standalone `PositionMarkers`, or `inert` inside plain
 * `%%...%%` comments.
 */
export function resolveZone4OrComment(doc: Text, cursorOffset: number): ResolvedEditorZone | null {
	const cached = getCachedInlineEditorDoc(doc);
	const raw = cached.rawText;

	for (const pm of cached.inlineDoc.positionMarkers) {
		if (cursorOffset >= pm.range.from + 2 && cursorOffset <= pm.range.to - 2) {
			return {
				zone: 'inline-property',
				carrier: 'position-marker',
				from: pm.range.from,
				to: pm.range.to,
				colonColonOffset: null,
			};
		}
	}

	for (const c of cached.inlineDoc.scan.inlineComments) {
		if (cursorOffset < c.from || cursorOffset > c.to) continue;
		const sigil = raw[c.payloadFrom];
		if (sigil === '.' || sigil === '!' || sigil === '~') {
			if (cursorOffset >= c.payloadFrom && cursorOffset <= c.payloadTo) {
				const payload = raw.slice(c.payloadFrom, c.payloadTo);
				const sepIdx = payload.indexOf('::');
				if (sigil !== '~') {
					const line = doc.lineAt(c.from);
					const before = raw.slice(line.from, c.from);
					const after = raw.slice(c.to, line.to);
					if (
						/^ {0,3}$/.test(before) &&
						/^[ \t]*$/.test(after) &&
						sepIdx === -1 &&
						STANDALONE_MARKER_CANDIDATE_RE.test(payload.slice(1))
					) {
						return {
							zone: 'inline-property',
							carrier: 'position-marker',
							from: c.from,
							to: c.to,
							colonColonOffset: null,
						};
					}
				}
				return {
					zone: 'inline-property',
					carrier: sigil === '~' ? 'pair' : 'single',
					from: c.from,
					to: c.to,
					colonColonOffset: sepIdx === -1 ? null : c.payloadFrom + sepIdx,
				};
			}
			if (cursorOffset > c.from && cursorOffset < c.to) {
				return makeInertZone({ inComment: true });
			}
			continue;
		}
		const line = doc.lineAt(c.from);
		const before = raw.slice(line.from, c.from);
		const after = raw.slice(c.to, line.to);
		const payload = raw.slice(c.payloadFrom, c.payloadTo);
		if (
			cursorOffset >= c.payloadFrom &&
			cursorOffset <= c.payloadTo &&
			/^ {0,3}$/.test(before) &&
			/^[ \t]*$/.test(after) &&
			STANDALONE_MARKER_CANDIDATE_RE.test(payload)
		) {
			return {
				zone: 'inline-property',
				carrier: 'position-marker',
				from: c.from,
				to: c.to,
				colonColonOffset: null,
			};
		}
		if (cursorOffset > c.from && cursorOffset < c.to) {
			return makeInertZone({ inComment: true });
		}
	}

	for (const bc of cached.inlineDoc.scan.blockComments) {
		if (cursorOffset > bc.from && cursorOffset < bc.to) {
			return makeInertZone({ inComment: true });
		}
	}

	for (const stray of cached.inlineDoc.scan.strays) {
		const sigil = stray.nextChar;
		if (sigil !== '.' && sigil !== '!' && sigil !== '~') continue;
		const line = doc.lineAt(stray.from);
		if (cursorOffset >= stray.from + 2 && cursorOffset <= line.to) {
			const payload = raw.slice(stray.from + 2, line.to);
			const sepIdx = payload.indexOf('::');
			return {
				zone: 'inline-property',
				carrier: sigil === '~' ? 'pair' : 'single',
				from: stray.from,
				to: line.to,
				colonColonOffset: sepIdx === -1 ? null : stray.from + 2 + sepIdx,
			};
		}
	}

	for (const prop of cached.inlineDoc.properties) {
		if (prop.source !== 'rhizome' || prop.carrier !== 'bare') continue;
		const headerSlice = raw.slice(prop.headerRange.from, prop.headerRange.to);
		const sepRel = headerSlice.lastIndexOf('::');
		if (sepRel === -1) continue;
		const sepAbs = prop.headerRange.from + sepRel;
		const bulletMatch = /^[ \t]*[-*+][ \t]+/.exec(headerSlice);
		const keyStart = prop.headerRange.from + (bulletMatch ? bulletMatch[0].length : 0);
		if (cursorOffset >= keyStart && cursorOffset <= sepAbs + 2) {
			return {
				zone: 'inline-property',
				carrier: 'bare',
				from: prop.range.from,
				to: prop.range.to,
				colonColonOffset: sepAbs,
			};
		}
	}

	const line = doc.lineAt(cursorOffset);
	const mBareColon = BARE_LIST_COLON_CANDIDATE_RE.exec(line.text);
	if (mBareColon) {
		const keyStart = line.from + mBareColon[1]!.length;
		const sepAbs = keyStart + mBareColon[2]!.length;
		if (cursorOffset >= keyStart && cursorOffset <= sepAbs + 2) {
			return {
				zone: 'inline-property',
				carrier: 'bare',
				from: line.from,
				to: line.to,
				colonColonOffset: sepAbs,
			};
		}
	}
	const mBareCtx = BARE_LIST_CONTEXT_CANDIDATE_RE.exec(line.text);
	if (mBareCtx) {
		const keyStart = line.from + mBareCtx[1]!.length;
		if (cursorOffset >= keyStart && cursorOffset <= line.to) {
			return {
				zone: 'inline-property',
				carrier: 'bare',
				from: line.from,
				to: line.to,
				colonColonOffset: null,
			};
		}
	}

	return null;
}
