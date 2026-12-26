import type { Text } from '@codemirror/state';
import type { AtomicBlockCommandEdit } from './block-authoring-commands';
import { resolveEditorZone } from './codemirror/rhizome-editor-zone';

const INLINE_COMMENT_LINE_RE = /^([ \t]*)\{%-?[ \t]*#[ \t]?(.*?)[ \t]*-?%\}([ \t]*)$/;

/**
 * Toggles `# ` line comments inside `rhizome-script` or wraps/unwraps `{% # ... %}` per line
 * inside outer `template-outer` and `query-body` regions.
 */
export function computeToggleBlockCommentEdit(
	doc: Text,
	selFrom: number,
	selTo: number,
	configDir?: string | null,
): AtomicBlockCommandEdit | null {
	const startZone = resolveEditorZone(doc, selFrom, configDir);
	const block =
		startZone.zone === 'template-outer' ||
		startZone.zone === 'rhizome-script' ||
		startZone.zone === 'query-body'
			? startZone.enclosingBlock
			: startZone.zone === 'inert' && !startZone.inRawBlock && !startZone.onClosingFence
				? startZone.enclosingBlock
				: null;
	if (!block) return null;

	const firstLine = doc.lineAt(selFrom);
	let lastLine = doc.lineAt(selTo);
	if (selTo > selFrom && selTo === lastLine.from && lastLine.number > firstLine.number) {
		lastLine = doc.line(lastLine.number - 1);
	}
	if (firstLine.from < block.bodyFrom || lastLine.to > block.bodyTo) {
		return null;
	}
	if (block.closed && lastLine.from >= block.bodyTo) {
		return null;
	}

	for (let ln = firstLine.number; ln <= lastLine.number; ln++) {
		const line = doc.line(ln);
		const probe = resolveEditorZone(doc, line.from + Math.min(1, line.length), configDir);
		if (probe.zone === 'inert' && probe.inRawBlock) return null;
		if (probe.zone === 'query-body' && probe.inScript) return null;
	}

	const useHashMode =
		startZone.zone === 'rhizome-script' ||
		(startZone.zone === 'inert' && startZone.inRhizomeScript);

	const rawLines: string[] = [];
	for (let ln = firstLine.number; ln <= lastLine.number; ln++) {
		rawLines.push(doc.line(ln).text);
	}
	const nonBlankLines = rawLines.filter((l) => l.trim().length > 0);

	if (useHashMode) {
		if (rawLines.some((l) => /^\{%-?\s*rhizome\b|-?%\}\s*$/.test(l.trim()))) {
			return null;
		}
		const allCommented =
			nonBlankLines.length > 0 && nonBlankLines.every((l) => /^[ \t]*#/.test(l));
		const nextLines = rawLines.map((l) => {
			if (l.trim().length === 0) return rawLines.length === 1 ? `${l}# ` : l;
			if (allCommented) return l.replace(/^([ \t]*)# ?/, '$1');
			return l.replace(/^([ \t]*)/, '$1# ');
		});
		const insert = nextLines.join('\n');
		const anchor =
			firstLine.number === lastLine.number && selFrom === selTo
				? Math.max(
						firstLine.from,
						Math.min(
							firstLine.from + insert.length,
							selFrom + (insert.length - rawLines[0]!.length),
						),
					)
				: firstLine.from;
		const head =
			firstLine.number === lastLine.number && selFrom === selTo
				? anchor
				: firstLine.from + insert.length;
		return { from: firstLine.from, to: lastLine.to, insert, selAnchor: anchor, selHead: head };
	}

	const allWrapped =
		nonBlankLines.length > 0 && nonBlankLines.every((l) => INLINE_COMMENT_LINE_RE.test(l));

	if (!allWrapped && nonBlankLines.some((l) => l.includes('%}'))) {
		return null;
	}

	if (nonBlankLines.length === 0 && rawLines.length === 1) {
		const indent = rawLines[0]!;
		const insert = `${indent}{% #  %}`;
		const caret = firstLine.from + indent.length + 5;
		return { from: firstLine.from, to: lastLine.to, insert, selAnchor: caret, selHead: caret };
	}

	const nextLines = rawLines.map((l) => {
		if (l.trim().length === 0) return l;
		if (allWrapped) {
			const m = INLINE_COMMENT_LINE_RE.exec(l)!;
			return `${m[1]}${m[2]}${m[3]}`;
		}
		const mIndent = /^([ \t]*)(.*)$/.exec(l)!;
		return `${mIndent[1]}{% # ${mIndent[2]} %}`;
	});
	const insert = nextLines.join('\n');
	if (firstLine.number === lastLine.number && selFrom === selTo) {
		const delta = allWrapped ? -5 : 5;
		const caret = Math.max(
			firstLine.from,
			Math.min(firstLine.from + insert.length, selFrom + delta),
		);
		return { from: firstLine.from, to: lastLine.to, insert, selAnchor: caret, selHead: caret };
	}
	return {
		from: firstLine.from,
		to: lastLine.to,
		insert,
		selAnchor: firstLine.from,
		selHead: firstLine.from + insert.length,
	};
}
