import type { Action, Diagnostic } from '@codemirror/lint';
import type { EditorView } from '@codemirror/view';
import {
	type BlockCommentObservation,
	type ClassifierErrorReason,
	guardCloserBoundary,
	type InlineParserFailureReport,
	isPlainCommentPrefix,
	scanHeaderAssignmentOffset,
} from '@core/scanner';
import type { CachedInlineEditorDoc } from './rhizome-inline-doc-cache';

export type RhizomeLintSeverity = 'error' | 'warning' | 'info' | 'hint';

export interface RhizomeLintCardSpec {
	readonly severity: RhizomeLintSeverity;
	readonly code: string;
	readonly issue: string;
	readonly hint?: string | null | undefined;
}

/**
 * Candidate prose inline lint diagnostic paired with its caret-touch suppression bounds.
 */
export interface ProseInlineLintCandidate {
	readonly diagnostic: Diagnostic;
	readonly suppressionFrom: number;
	readonly suppressionTo: number;
}

/**
 * Renders the unified Rhizome tooltip card inside `@codemirror/lint` popups.
 */
export function renderRhizomeLintTooltipDom(spec: RhizomeLintCardSpec): HTMLElement {
	const item = createDiv({
		cls: `cm-rhizome-tooltip-item cm-rhizome-tooltip-${spec.severity}`,
	});
	const header = item.createDiv({ cls: 'cm-rhizome-tooltip-header' });
	header.createSpan({
		cls: `cm-rhizome-tooltip-badge cm-rhizome-tooltip-badge-${spec.severity}`,
		text: spec.severity.toUpperCase(),
	});
	header.createEl('code', { cls: 'cm-rhizome-tooltip-code', text: spec.code });
	item.createDiv({ cls: 'cm-rhizome-tooltip-issue', text: spec.issue });
	if (spec.hint) {
		item.createDiv({ cls: 'cm-rhizome-tooltip-hint', text: `Fix: ${spec.hint}` });
	}
	return item;
}

export function makeProseLintCandidate(
	from: number,
	to: number,
	suppressionFrom: number,
	suppressionTo: number,
	spec: RhizomeLintCardSpec,
	actions?: readonly Action[],
): ProseInlineLintCandidate {
	const diagnostic: Diagnostic = {
		from,
		to,
		severity: spec.severity,
		source: 'rhizome',
		message: spec.issue,
		renderMessage: () => renderRhizomeLintTooltipDom(spec),
		...(actions && actions.length > 0 ? { actions } : {}),
	};
	return { diagnostic, suppressionFrom, suppressionTo };
}

export function appendBlockCommentCandidates(
	cached: CachedInlineEditorDoc,
	block: BlockCommentObservation,
	out: ProseInlineLintCandidate[],
): void {
	const openLine = cached.inlineDoc.scan.lines[block.startLineNumber - 1];
	const from = block.from;
	const to = Math.min(cached.rawText.length, from + 2);
	if (to <= from) return;
	const supFrom = openLine ? openLine.from : from;
	const supTo = openLine ? openLine.to : to;
	const lineWord = block.lineCount === 1 ? 'line' : 'lines';

	if (block.kind === 'plain' && block.terminator === 'eof') {
		out.push(
			makeProseLintCandidate(from, to, supFrom, supTo, {
				severity: 'warning',
				code: 'INLINE_COMMENT_UNCLOSED',
				issue: `Unclosed %% comment hides ${block.lineCount} ${lineWord} through line ${block.endLineNumber} (end of note).`,
				hint: 'Add closing %% where the comment should end.',
			}),
		);
	} else if (block.terminator === 'closed' && block.closedInTable) {
		out.push(
			makeProseLintCandidate(from, to, supFrom, supTo, {
				severity: 'warning',
				code: 'INLINE_COMMENT_BOUNDARY',
				issue: `Multi-line %% comment closes inside a Markdown table on line ${block.endLineNumber} (${block.lineCount} ${lineWord} hidden).`,
				hint: 'Close the %% comment before the table begins.',
			}),
		);
	} else if (block.terminator === 'closed' && block.mismatchedContainer) {
		out.push(
			makeProseLintCandidate(from, to, supFrom, supTo, {
				severity: 'warning',
				code: 'INLINE_COMMENT_BOUNDARY',
				issue: `Multi-line %% comment closes across a different quote or list block on line ${block.endLineNumber} (${block.lineCount} ${lineWord} hidden).`,
				hint: 'Close the %% comment inside the same quote or list block.',
			}),
		);
	} else if (block.kind === 'container' && block.terminator !== 'closed') {
		const stopText =
			block.terminator === 'blank-line'
				? `the blank line after line ${block.endLineNumber}`
				: `line ${block.endLineNumber} (end of note)`;
		out.push(
			makeProseLintCandidate(from, to, supFrom, supTo, {
				severity: 'info',
				code: 'INLINE_COMMENT_CONTAINER',
				issue: `Unclosed %% comment hides ${block.lineCount} ${lineWord} up to ${stopText}.`,
				hint: 'Add closing %% on the same line if you intended an inline comment.',
			}),
		);
	}
}

/**
 * Maps a `ClassifierErrorReason` to plain, jargon-free editor tooltip copy.
 */
export function describeClassifierError(reason: ClassifierErrorReason | undefined): {
	readonly issue: string;
	readonly hint: string;
} {
	switch (reason) {
		case 'empty-entries':
			return {
				issue: 'Inline property name cannot be empty before ::.',
				hint: 'Enter a property name between the sigil and ::.',
			};
		case 'unmatched-paren':
			return {
				issue: "Unmatched parenthesis in '~' inline property header.",
				hint: 'Close the group with ) or escape literal parentheses as \\( and \\).',
			};
		case 'trailing-escape':
			return {
				issue: 'Inline property header cannot end with a trailing backslash before ::.',
				hint: 'Remove the trailing \\ or escape a literal backslash as \\\\.',
			};
		case 'too-many-outcomes':
			return {
				issue: "'~' inline property header expands to more than 32 property combinations.",
				hint: 'Split the header into smaller inline properties.',
			};
		case 'control-character':
		default:
			return {
				issue: 'Inline property header contains an unsupported control character before ::.',
				hint: 'Use spaces instead of tabs inside the property header.',
			};
	}
}

export function createSingleColonQuickFix(): Action {
	return {
		name: "Change ':' to '::'",
		apply(view: EditorView, from: number, to: number) {
			const slice = view.state.doc.sliceString(from, to);
			if (!slice.startsWith('%%') || !slice.endsWith('%%') || slice.length < 5) return;
			const payload = slice.slice(3, -2);
			for (let i = 0; i < payload.length; i++) {
				if (payload[i] === '\\') {
					i++;
					continue;
				}
				if (payload[i] === ':' && payload[i + 1] !== ':') {
					const colonDocPos = from + 3 + i;
					view.dispatch({
						changes: { from: colonDocPos, to: colonDocPos + 1, insert: '::' },
					});
					return;
				}
			}
		},
	};
}

export function canDeterministicallyMovePairValue(
	cached: CachedInlineEditorDoc,
	failure: InlineParserFailureReport,
): boolean {
	const lineComments = cached.inlineDoc.scan.inlineComments.filter(
		(c) => c.lineIndex === failure.lineIndex,
	);
	const idx = lineComments.findIndex((c) => c.from === failure.from && c.to === failure.to);
	if (idx === -1 || idx + 1 >= lineComments.length) return true;
	const next = lineComments[idx + 1]!;
	return next.from === failure.to && next.payloadFrom === next.payloadTo;
}

export function createMoveValueIntoPairQuickFix(): Action {
	return {
		name: "Move value into '~' content",
		apply(view: EditorView, from: number, to: number) {
			const slice = view.state.doc.sliceString(from, to);
			if (!slice.startsWith('%%~') || !slice.endsWith('%%')) return;
			const assign = scanHeaderAssignmentOffset(slice, 3, slice.length - 2, false);
			if (!assign.ok) return;
			const headerSlice = slice.slice(3, assign.colonColonOffset);
			const rawAfter = slice.slice(assign.colonColonOffset + 2, -2);
			const trimmed = rawAfter.startsWith(' ') ? rawAfter.slice(1) : rawAfter;
			const guarded = guardCloserBoundary(trimmed);
			const hasImmediateCloser = view.state.doc.sliceString(to, to + 4) === '%%%%';
			const replacement = hasImmediateCloser
				? `%%~${headerSlice}::%%${guarded}`
				: `%%~${headerSlice}::%%${guarded}%%%%`;
			view.dispatch({ changes: { from, to, insert: replacement } });
		},
	};
}

function editDistance(a: string, b: string): number {
	const dp: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
	for (let i = 1; i <= a.length; i++) {
		let prevDiag = dp[0]!;
		dp[0] = i;
		for (let j = 1; j <= b.length; j++) {
			const temp = dp[j]!;
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prevDiag + cost);
			prevDiag = temp;
		}
	}
	return dp[b.length]!;
}

export function createPositionMarkerQuickFixes(
	cached: CachedInlineEditorDoc,
	failure: InlineParserFailureReport,
): readonly Action[] {
	const line = cached.inlineDoc.scan.lines[failure.lineIndex];
	if (!line || !isPlainCommentPrefix(cached.rawText.slice(line.from, failure.from))) return [];
	if (cached.rawText.slice(failure.to, line.to).trim().length > 0) return [];

	const slice = cached.rawText.slice(failure.from, failure.to);
	const diamondIdx = slice.indexOf('◊');
	if (diamondIdx === -1 || diamondIdx >= slice.length - 2) return [];
	let wordEnd = diamondIdx + 1;
	while (wordEnd < slice.length - 2 && slice[wordEnd] !== ' ' && slice[wordEnd] !== '\t') {
		wordEnd++;
	}
	const typedWord = slice.slice(diamondIdx + 1, wordEnd).toLowerCase();
	if (typedWord === 'prepend' || typedWord === 'append') return [];

	const targets: ReadonlyArray<'prepend' | 'append'> =
		editDistance(typedWord, 'append') < editDistance(typedWord, 'prepend')
			? ['append', 'prepend']
			: ['prepend', 'append'];

	return targets.map((target) => ({
		name: `Change to '◊${target}'`,
		apply(view: EditorView, from: number, to: number) {
			const cur = view.state.doc.sliceString(from, to);
			const dIdx = cur.indexOf('◊');
			if (dIdx === -1 || dIdx >= cur.length - 2) return;
			let wEnd = dIdx + 1;
			while (wEnd < cur.length - 2 && cur[wEnd] !== ' ' && cur[wEnd] !== '\t') wEnd++;
			view.dispatch({
				changes: { from: from + dIdx, to: from + wEnd, insert: `◊${target}` },
			});
		},
	}));
}

export function createInsertSpaceBeforeCloserAction(closerWidth: 2 | 4): Action {
	return {
		name: "Insert space before '%%'",
		apply(view: EditorView, from: number, to: number) {
			if (to - from < closerWidth + 2) return;
			const insertAt = to - closerWidth;
			if (view.state.doc.sliceString(insertAt, to) !== '%'.repeat(closerWidth)) return;
			view.dispatch({ changes: { from: insertAt, to: insertAt, insert: ' ' } });
		},
	};
}
