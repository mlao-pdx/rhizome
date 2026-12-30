import type { Text } from '@codemirror/state';
import {
	type LanguageCompletionResult,
	resolveAuthoringFolderRole,
	resolveStaticLanguageCompletions,
} from '@core/templates';
import { resolveEditorZone } from './codemirror/rhizome-editor-zone';

export interface RebasedZoneCompletion {
	readonly result: LanguageCompletionResult;
	readonly isTableRow: boolean;
}

function shiftResultOffsets(
	res: LanguageCompletionResult,
	delta: number,
): LanguageCompletionResult {
	return {
		...res,
		triggerFrom: res.triggerFrom + delta,
		triggerTo: res.triggerTo + delta,
		replaceFrom: res.replaceFrom + delta,
		replaceTo: res.replaceTo + delta,
	};
}

/**
 * Resolves `resolveEditorZone` at `cursorOffset` without allocating full-note strings and maps
 * the active zone slice into `resolveStaticLanguageCompletions`.
 */
export function resolveLanguageZoneCompletionAt(
	doc: Text,
	cursorOffset: number,
	filePath: string | null,
	rhizomeFolder: string | null,
	configDir: string | null,
	hasUncertainProperty: (propertyName: string) => boolean,
): RebasedZoneCompletion | null {
	const resolved = resolveEditorZone(doc, cursorOffset, configDir);
	if (resolved.zone === 'inert' || resolved.zone === 'task-line') {
		return null;
	}

	const folderRole = resolveAuthoringFolderRole(filePath, rhizomeFolder);

	if (resolved.zone === 'fence-info') {
		const base = resolved.fenceFrom;
		const fenceLine = doc.sliceString(base, resolved.fenceTo);
		const markerEnd = fenceLine.length - resolved.infoText.length;
		const res = resolveStaticLanguageCompletions({
			zone: 'fence-info',
			docText: fenceLine,
			cursorOffset: cursorOffset - base,
			folderRole,
			fenceLineFrom: 0,
			fenceMarkerEndOffset: markerEnd,
			fenceInfoText: resolved.infoText,
		});
		return res ? { result: shiftResultOffsets(res, base), isTableRow: false } : null;
	}

	if (resolved.zone === 'query-body') {
		const base = resolved.bodyFrom;
		const qSlice = doc.sliceString(resolved.bodyFrom, resolved.bodyTo);
		const res = resolveStaticLanguageCompletions({
			zone: 'query-body',
			docText: qSlice,
			cursorOffset: cursorOffset - base,
			folderRole,
			activeSlice: qSlice,
			activeSliceFrom: 0,
			hasUncertainProperty,
		});
		return res ? { result: shiftResultOffsets(res, base), isTableRow: false } : null;
	}

	if (resolved.zone === 'template-outer' || resolved.zone === 'rhizome-script') {
		const base = resolved.enclosingBlock.bodyFrom;
		const blockSource = doc.sliceString(base, resolved.enclosingBlock.bodyTo);
		const relCursor = cursorOffset - base;

		if (resolved.zone === 'template-outer') {
			const d = resolved.delimiter;
			if (!d) return null;
			const res = resolveStaticLanguageCompletions({
				zone: 'template-outer',
				docText: blockSource,
				cursorOffset: relCursor,
				folderRole,
				blockSource,
				blockBodyFrom: 0,
				delimiter: {
					kind: d.kind,
					tagName: d.tagName,
					from: d.from - base,
					to: d.to - base,
					innerFrom: d.innerFrom - base + (d.leftTrim ? 1 : 0),
					innerTo: d.innerTo - base - (d.rightTrim ? 1 : 0),
					closed: d.closed,
				},
				hasUncertainProperty,
			});
			return res ? { result: shiftResultOffsets(res, base), isTableRow: false } : null;
		}

		const res = resolveStaticLanguageCompletions({
			zone: 'rhizome-script',
			docText: blockSource,
			cursorOffset: relCursor,
			folderRole,
			blockSource,
			blockBodyFrom: 0,
			scriptBodyFrom: resolved.scriptBodyFrom - base,
			scriptBodyTo: resolved.scriptBodyTo - base,
			activeSlice: resolved.lineSlice,
			activeSliceFrom: resolved.lineStartOffset - base,
			hasUncertainProperty,
		});
		return res ? { result: shiftResultOffsets(res, base), isTableRow: false } : null;
	}

	if (resolved.zone === 'inline-lozenge') {
		const base = resolved.interiorFrom;
		const slice = resolved.rawInterior;
		const res = resolveStaticLanguageCompletions({
			zone: 'inline-lozenge',
			docText: slice,
			cursorOffset: cursorOffset - base,
			folderRole,
			activeSlice: slice,
			activeSliceFrom: 0,
			isTableRow: resolved.isTableRow,
			hasUncertainProperty,
		});
		return res
			? { result: shiftResultOffsets(res, base), isTableRow: resolved.isTableRow }
			: null;
	}

	const base = resolved.from;
	const slice = doc.sliceString(base, resolved.to);
	const res = resolveStaticLanguageCompletions({
		zone: 'inline-property',
		docText: slice,
		cursorOffset: cursorOffset - base,
		folderRole,
		activeSlice: slice,
		activeSliceFrom: 0,
		inlineCarrier: resolved.carrier,
	});
	return res ? { result: shiftResultOffsets(res, base), isTableRow: false } : null;
}
