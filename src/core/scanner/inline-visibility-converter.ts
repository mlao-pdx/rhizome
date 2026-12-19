import type { ClassifiedEntry } from './classifier';
import type {
	InlineParseResult,
	ParsedPositionMarker,
	ParsedRhizomeProperty,
	PositionMarkerSigil,
} from './unified-scanner-types';

/**
 * Single atomic text edit and resulting caret offset produced by {@link computeVisibilityCycleEdit}.
 */
export interface VisibilityCycleEdit {
	readonly from: number;
	readonly to: number;
	readonly insert: string;
	readonly cursorOffset: number;
}

/**
 * Escapes an atom (`key` or `context`) for a linear `.` or `!` header (`splitLinearContextPath`),
 * leaving `(`, `)`, and `|` unescaped while escaping `\`, `>`, boundary `U+0020`, and `:` sequences
 * that would prematurely trigger or fuse with `::`.
 */
export function escapeLinearHeaderAtom(atom: string, isFinalBeforeAssignment: boolean): string {
	let out = '';
	const lastIdx = atom.length - 1;
	for (let i = 0; i <= lastIdx; i++) {
		const ch = atom[i]!;
		if (ch === '\\' || ch === '>') {
			out += `\\${ch}`;
		} else if (
			ch === ':' &&
			(atom[i + 1] === ':' || (isFinalBeforeAssignment && i === lastIdx))
		) {
			out += '\\:';
		} else if (ch === ' ' && (i === 0 || i === lastIdx)) {
			out += '\\ ';
		} else {
			out += ch;
		}
	}
	return out;
}

/**
 * Escapes an atom (`key` or `context`) for a `pair` (`~`) header (`classify()`),
 * additionally escaping `(` and `)` so literal parenthesized names round-trip cleanly.
 */
export function escapePairHeaderAtom(atom: string, isFinalBeforeAssignment: boolean): string {
	let out = '';
	const lastIdx = atom.length - 1;
	for (let i = 0; i <= lastIdx; i++) {
		const ch = atom[i]!;
		if (ch === '\\' || ch === '>' || ch === '(' || ch === ')') {
			out += `\\${ch}`;
		} else if (
			ch === ':' &&
			(atom[i + 1] === ':' || (isFinalBeforeAssignment && i === lastIdx))
		) {
			out += '\\:';
		} else if (ch === ' ' && (i === 0 || i === lastIdx)) {
			out += '\\ ';
		} else {
			out += ch;
		}
	}
	return out;
}

/**
 * Formats a single `(key, contexts[])` entry for a `.` or `!` inline property header.
 */
export function formatLinearClassifierHeader(entry: ClassifiedEntry): string {
	const atoms = [entry.key, ...entry.contexts];
	const lastAtomIdx = atoms.length - 1;
	return atoms.map((atom, idx) => escapeLinearHeaderAtom(atom, idx === lastAtomIdx)).join(' > ');
}

/**
 * Formats one or more `(key, contexts[])` entries for a `~` (`pair`) inline property header.
 */
export function formatPairClassifierHeader(entries: readonly ClassifiedEntry[]): string {
	const lastEntryIdx = entries.length - 1;
	return entries
		.map((entry, entryIdx) => {
			const atoms = [entry.key, ...entry.contexts];
			const lastAtomIdx = atoms.length - 1;
			return atoms
				.map((atom, atomIdx) =>
					escapePairHeaderAtom(
						atom,
						entryIdx === lastEntryIdx && atomIdx === lastAtomIdx,
					),
				)
				.join(' > ');
		})
		.join(' | ');
}

/**
 * Returns `true` when any `key` or `context` contains literal `|`, which `classify()` (`pair` `~`)
 * cannot represent because both `|` and `\|` denote the alternate operator.
 */
export function entriesContainLiteralPipe(entries: readonly ClassifiedEntry[]): boolean {
	for (const entry of entries) {
		if (entry.key.includes('|')) return true;
		for (const ctx of entry.contexts) {
			if (ctx.includes('|')) return true;
		}
	}
	return false;
}

function endsWithOddBackslashes(text: string): boolean {
	let count = 0;
	for (let i = text.length - 1; i >= 0 && text[i] === '\\'; i--) {
		count++;
	}
	return (count & 1) === 1;
}

/**
 * Appends a single boundary space when `content` ends with `%` or an odd backslash run so
 * adjacent `%%` or `%%%%` closers never fuse with or become escaped by the value.
 */
export function guardCloserBoundary(content: string): string {
	if (content.endsWith('%') || endsWithOddBackslashes(content)) {
		return `${content} `;
	}
	return content;
}

function formatSingleFromPairContent(pairContent: string): string {
	if (pairContent.length === 0) return '';
	return guardCloserBoundary(` ${pairContent}`);
}

function formatPairFromSingleOrBareContent(rawContent: string): string {
	const stripped = rawContent.startsWith(' ') ? rawContent.slice(1) : rawContent;
	return guardCloserBoundary(stripped);
}

function findLineStart(markdown: string, offset: number): number {
	let idx = offset;
	while (idx > 0) {
		const code = markdown.charCodeAt(idx - 1);
		if (code === 0x0a || code === 0x0d) break;
		idx--;
	}
	return idx;
}

function canRepresentInPair(prop: ParsedRhizomeProperty, pairContent: string): boolean {
	if (entriesContainLiteralPipe(prop.entries)) return false;
	if (pairContent.includes('%%')) return false;
	return true;
}

function convertInlineProperty(prop: ParsedRhizomeProperty): VisibilityCycleEdit | null {
	const { from, to } = prop.range;
	if (prop.carrier === 'single' && prop.sigil === '.') {
		const header = formatLinearClassifierHeader(prop.entries[0]!);
		const content = guardCloserBoundary(prop.rawContent);
		const insert = `%%!${header}::${content}%%`;
		return { from, to, insert, cursorOffset: from + 3 };
	}

	if (prop.carrier === 'single' && prop.sigil === '!') {
		const pairContent = formatPairFromSingleOrBareContent(prop.rawContent);
		if (canRepresentInPair(prop, pairContent)) {
			const header = formatPairClassifierHeader(prop.entries);
			const insert = `%%~${header}::%%${pairContent}%%%%`;
			return { from, to, insert, cursorOffset: from + 3 };
		}
		const header = formatLinearClassifierHeader(prop.entries[0]!);
		const content = guardCloserBoundary(prop.rawContent);
		const insert = `%%.${header}::${content}%%`;
		return { from, to, insert, cursorOffset: from + 3 };
	}

	if (prop.carrier === 'bare') {
		const pairContent = formatPairFromSingleOrBareContent(prop.rawContent);
		if (canRepresentInPair(prop, pairContent)) {
			const header = formatPairClassifierHeader(prop.entries);
			const insert = `%%~${header}::%%${pairContent}%%%%`;
			return { from, to, insert, cursorOffset: from + 3 };
		}
		const header = formatLinearClassifierHeader(prop.entries[0]!);
		const content = guardCloserBoundary(prop.rawContent);
		const insert = `%%.${header}::${content}%%`;
		return { from, to, insert, cursorOffset: from + 3 };
	}

	if (prop.carrier === 'pair') {
		const singleContent = formatSingleFromPairContent(prop.rawContent);
		const insert = prop.entries
			.map((entry) => `%%.${formatLinearClassifierHeader(entry)}::${singleContent}%%`)
			.join('');
		return { from, to, insert, cursorOffset: from + 3 };
	}

	return null;
}

function nextMarkerSigil(current: PositionMarkerSigil): PositionMarkerSigil {
	if (current === null) return '.';
	if (current === '.') return '!';
	return null;
}

function convertPositionMarker(
	markdown: string,
	marker: ParsedPositionMarker,
): VisibilityCycleEdit | null {
	const { from, to } = marker.range;
	const rawComment = markdown.slice(from, to);
	if (!rawComment.startsWith('%%') || !rawComment.endsWith('%%') || rawComment.length < 4) {
		return null;
	}
	const payload = rawComment.slice(2, -2);
	const bodyAfterSigil = marker.sigil === null ? payload : payload.slice(1);
	const normalizedBody =
		bodyAfterSigil.startsWith(' ') || bodyAfterSigil.startsWith('\t')
			? bodyAfterSigil
			: ` ${bodyAfterSigil}`;
	const targetSigil = nextMarkerSigil(marker.sigil);
	const sigilPrefix = targetSigil ?? '';
	const insert = `%%${sigilPrefix}${normalizedBody}%%`;
	const directiveIdx = insert.indexOf('◊');
	const cursorOffset = directiveIdx === -1 ? from + 2 + sigilPrefix.length : from + directiveIdx;
	return { from, to, insert, cursorOffset };
}

function findMatchingProperty(
	markdown: string,
	properties: readonly ParsedRhizomeProperty[],
	selFrom: number,
	selTo: number,
): ParsedRhizomeProperty | null {
	let boundaryMatch: ParsedRhizomeProperty | null = null;
	for (const prop of properties) {
		const effectiveFrom =
			prop.carrier === 'bare' ? findLineStart(markdown, prop.range.from) : prop.range.from;
		const effectiveTo = prop.range.to;
		if (selFrom < effectiveFrom || selTo > effectiveTo) continue;
		if (selFrom > effectiveFrom && selTo < effectiveTo) {
			return prop;
		}
		if (selFrom === effectiveFrom && selFrom < effectiveTo) {
			return prop;
		}
		if (boundaryMatch === null) {
			boundaryMatch = prop;
		}
	}
	return boundaryMatch;
}

/**
 * Computes the single-transaction edit that cycles visibility mode on the Rhizome inline property
 * (`. -> ! -> ~ -> .`, with `bare` entering at `~` and literal-`|` entries skipping `~`) or
 * standalone `PositionMarker` (`plain -> . -> ! -> plain`) under `[selectionFrom, selectionTo]`.
 */
export function computeVisibilityCycleEdit(
	markdown: string,
	inlineDoc: InlineParseResult,
	selectionFrom: number,
	selectionTo: number,
): VisibilityCycleEdit | null {
	if (selectionFrom > selectionTo) return null;

	for (const marker of inlineDoc.positionMarkers) {
		if (selectionFrom >= marker.lineRange.from && selectionTo <= marker.lineRange.to) {
			return convertPositionMarker(markdown, marker);
		}
	}

	const prop = findMatchingProperty(markdown, inlineDoc.properties, selectionFrom, selectionTo);
	if (prop !== null) {
		return convertInlineProperty(prop);
	}

	return null;
}

/**
 * Converts a UTF-16 character `offset` in `rawText` into a 0-based `{ line, ch }` editor position.
 */
export function offsetToLineChPosition(
	rawText: string,
	offset: number,
): { readonly line: number; readonly ch: number } {
	const clamped = Math.max(0, Math.min(rawText.length, offset));
	let line = 0;
	let lineStart = 0;
	for (let i = 0; i < clamped; i++) {
		if (rawText.charCodeAt(i) === 0x0a) {
			line++;
			lineStart = i + 1;
		}
	}
	return { line, ch: clamped - lineStart };
}
