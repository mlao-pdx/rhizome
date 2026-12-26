import {
	EMPTY_FROZEN_ARRAY,
	type ObsidianPosInput,
	type TaskPriority,
	type TaskStatus,
} from '../search/types';
import { extractDataviewWrappedSpans } from './dataview-inline-extractor';
import { combineLegacyPlannedDates, computeTaskHalfOpenDurationDays } from './task-date-duration';
import {
	createEmptySignifierState,
	mapTaskStatusSymbol,
	parseDataviewSignifier,
	tryPeelEmojiSignifier,
} from './task-signifiers';

export { mapTaskStatusSymbol };

export interface ExtractedTaskInput {
	readonly text: string;
	readonly status: TaskStatus;
	readonly symbol: string;
	readonly done: boolean;
	readonly cancelled: boolean;
	readonly priority: TaskPriority;
	readonly planned: string | null;
	readonly started: string | null;
	readonly due: string | null;
	readonly ended: string | null;
	readonly duration: number | null;
	readonly effort: null;
	readonly recurrence: string | null;
	readonly created: string | null;
	readonly modified: null;
	readonly id: string | null;
	readonly dependsOn: readonly string[];
	readonly tags: readonly string[];
	readonly blockId: string | null;
	readonly position?: ObsidianPosInput | null | undefined;
	readonly subtreeEndOffset?: number | undefined;
}

export const TASK_LINE_RE = /^([\s\t>]*)([-*+]|[0-9]+[.)]) +\[(.)\] *(.*)$/u;

const BLOCK_ID_SUFFIX_RE = / +\^([a-zA-Z0-9-]+)$/;
const TRAILING_TAG_RE = /(?:^|\s)(#[^ !@#$%^&*(),.?":{}|<>[\]\\]+)$/;
const INLINE_TAG_GLOBAL_RE = /(?:^|[\s\t])#([^ !@#$%^&*(),.?":{}|<>[\]\\]+)/g;

/**
 * Parses a single Markdown line as an `obsidian-tasks` / Dataview compatible task item,
 * migrating legacy task signifiers into the clean-break 20-field Tasks schema, or returns
 * `null` if the line is not a task list item.
 */
export function extractTaskFromLine(
	line: string,
	maskedLine: string,
	lineNumberOneBased: number,
	lineStartOffset: number,
): ExtractedTaskInput | null {
	const headerMatch = TASK_LINE_RE.exec(maskedLine);
	if (!headerMatch) {
		return null;
	}

	const bodyLen = headerMatch[4]!.length;
	const bodyStartCol = line.length - bodyLen;
	const symbol = headerMatch[3]!;
	const status = mapTaskStatusSymbol(symbol);

	let rawBody = line.slice(bodyStartCol).replace(/[ \t]+$/, '');
	let maskedBody = maskedLine.slice(bodyStartCol, bodyStartCol + rawBody.length);

	// 1. Strip trailing ^block-id before signifier peeling
	let blockId: string | null = null;
	const blockMatch = BLOCK_ID_SUFFIX_RE.exec(maskedBody);
	if (blockMatch && blockMatch[1]) {
		blockId = blockMatch[1];
		rawBody = rawBody.slice(0, blockMatch.index).replace(/[ \t]+$/, '');
		maskedBody = maskedBody.slice(0, rawBody.length);
	}

	const state = createEmptySignifierState();

	// 2. Right-to-left signifier peeling loop (preserving interleaved trailing #tags and custom [key:: val])
	const trailingPreservedRaw: string[] = [];
	const trailingPreservedMasked: string[] = [];
	let runs = 0;
	let matched = false;

	do {
		matched = false;
		runs++;

		// 2a. Try emoji signifiers at end of line
		const emojiRes = tryPeelEmojiSignifier(rawBody, maskedBody, state);
		if (emojiRes) {
			rawBody = emojiRes.nextRaw;
			maskedBody = emojiRes.nextMasked;
			matched = true;
			continue;
		}

		// 2b. Try wrapped [key:: val] or (key:: val) at end of line (with optional trailing comma)
		const commaStrippedMasked = maskedBody.replace(/ *,$/, '');
		const spans = extractDataviewWrappedSpans(
			rawBody.slice(0, commaStrippedMasked.length),
			commaStrippedMasked,
		);
		const lastSpan = spans.length > 0 ? spans[spans.length - 1]! : undefined;
		if (
			lastSpan &&
			lastSpan.endCol === commaStrippedMasked.length &&
			(lastSpan.startCol === 0 ||
				maskedBody[lastSpan.startCol - 1] === ' ' ||
				maskedBody[lastSpan.startCol - 1] === '\t')
		) {
			const lowerKey = lastSpan.key.toLowerCase();
			const dvSig = parseDataviewSignifier(lowerKey, lastSpan.value);
			if (dvSig.matched) {
				dvSig.apply(state);
			} else {
				trailingPreservedRaw.unshift(
					rawBody.slice(lastSpan.startCol, commaStrippedMasked.length),
				);
				trailingPreservedMasked.unshift(
					maskedBody.slice(lastSpan.startCol, commaStrippedMasked.length),
				);
			}
			rawBody = rawBody.slice(0, lastSpan.startCol).replace(/[ \t]+$/, '');
			maskedBody = maskedBody.slice(0, rawBody.length);
			matched = true;
			continue;
		}

		// 2c. Pop trailing #tag so signifiers to its left can be peeled, then re-append later
		const tagMatch = TRAILING_TAG_RE.exec(maskedBody);
		if (tagMatch && tagMatch[1]) {
			const tagTokenLen = tagMatch[1].length;
			const tagStart = rawBody.length - tagTokenLen;
			trailingPreservedRaw.unshift(rawBody.slice(tagStart));
			trailingPreservedMasked.unshift(maskedBody.slice(tagStart));
			rawBody = rawBody.slice(0, tagMatch.index).replace(/[ \t]+$/, '');
			maskedBody = maskedBody.slice(0, rawBody.length);
			matched = true;
		}
	} while (matched && runs <= 20);

	if (trailingPreservedRaw.length > 0) {
		const suffixRaw = trailingPreservedRaw.join(' ');
		const suffixMasked = trailingPreservedMasked.join(' ');
		rawBody = rawBody.length > 0 ? `${rawBody} ${suffixRaw}` : suffixRaw;
		maskedBody = maskedBody.length > 0 ? `${maskedBody} ${suffixMasked}` : suffixMasked;
	}

	// 3. Strip mid-line Dataview task signifiers if present
	const remainingSpans = extractDataviewWrappedSpans(rawBody, maskedBody);
	const midLineSignifierSpans: Array<{ startCol: number; endCol: number }> = [];

	for (const span of remainingSpans) {
		const lowerKey = span.key.toLowerCase();
		const dvSig = parseDataviewSignifier(lowerKey, span.value);
		if (dvSig.matched) {
			dvSig.apply(state);
			midLineSignifierSpans.push({ startCol: span.startCol, endCol: span.endCol });
		}
	}

	if (midLineSignifierSpans.length > 0) {
		let nextRaw = '';
		let nextMasked = '';
		let cursor = 0;
		for (const sp of midLineSignifierSpans) {
			nextRaw += rawBody.slice(cursor, sp.startCol);
			nextMasked += maskedBody.slice(cursor, sp.startCol);
			cursor = sp.endCol;
		}
		nextRaw += rawBody.slice(cursor);
		nextMasked += maskedBody.slice(cursor);
		rawBody = nextRaw.replace(/[ \t]{2,}/g, ' ').trim();
		maskedBody = nextMasked.replace(/[ \t]{2,}/g, ' ').trim();
	}

	// 4. Collect all inline #tags on the task line (outside code/math)
	const tagSet = new Set<string>();
	INLINE_TAG_GLOBAL_RE.lastIndex = 0;
	let tagExec: RegExpExecArray | null;
	while ((tagExec = INLINE_TAG_GLOBAL_RE.exec(maskedBody)) !== null) {
		const capturedLen = tagExec[1]!.length;
		const tagBodyStart = tagExec.index + tagExec[0].length - capturedLen;
		const rawTagName = rawBody.slice(tagBodyStart, tagBodyStart + capturedLen);
		if (rawTagName.length > 0) {
			tagSet.add(rawTagName);
		}
	}

	const text = rawBody.trim();
	const priority: TaskPriority = state.priority ?? (symbol === '!' ? 'highest' : 'normal');
	const done = status === 'done';
	const cancelled = status === 'cancelled';
	const planned = combineLegacyPlannedDates(state.legacyStart, state.legacyScheduled);
	const started: string | null = null;
	const ended =
		status === 'cancelled'
			? (state.legacyCancelled ?? state.legacyCompletion)
			: (state.legacyCompletion ?? state.legacyCancelled);
	const duration = computeTaskHalfOpenDurationDays(planned, started, state.due, ended);

	const zeroBasedLine = lineNumberOneBased - 1;
	const endOffset = lineStartOffset + line.length;
	const position: ObsidianPosInput = {
		start: { line: zeroBasedLine, col: 0, offset: lineStartOffset },
		end: { line: zeroBasedLine, col: line.length, offset: endOffset },
	};

	return {
		text,
		status,
		symbol,
		done,
		cancelled,
		priority,
		planned,
		started,
		due: state.due,
		ended,
		duration,
		effort: null,
		recurrence: state.recurrence,
		created: state.created,
		modified: null,
		id: blockId ?? state.legacyId,
		dependsOn: state.dependsOn ?? EMPTY_FROZEN_ARRAY,
		tags: tagSet.size === 0 ? EMPTY_FROZEN_ARRAY : Array.from(tagSet),
		blockId,
		position,
		subtreeEndOffset: endOffset,
	};
}

/**
 * Inspects a candidate Markdown line (outside excluded YAML/code/comment/math ranges) and returns
 * its checkbox `symbol` plus whether it carries foreign `obsidian-tasks` emoji or Dataview
 * `[key:: value]` / `(key:: value)` signifiers (`Task Management.md` §1.1, `Editor Ergonomics.md` Zone 5).
 */
export function inspectMarkdownTaskLineOwnership(
	line: string,
	maskedLine: string,
): { readonly symbol: string; readonly isForeign: boolean } | null {
	const headerMatch = TASK_LINE_RE.exec(maskedLine);
	if (!headerMatch) {
		return null;
	}
	const symbol = headerMatch[3]!;
	const bodyStartCol = headerMatch[0].length - headerMatch[4]!.length;
	let rawBody = line.slice(bodyStartCol);
	let maskedBody = maskedLine.slice(bodyStartCol);

	if (extractDataviewWrappedSpans(rawBody, maskedBody).length > 0) {
		return { symbol, isForeign: true };
	}

	const blockMatch = BLOCK_ID_SUFFIX_RE.exec(maskedBody);
	if (blockMatch) {
		const cut = maskedBody.length - blockMatch[0].length;
		rawBody = rawBody.slice(0, cut);
		maskedBody = maskedBody.slice(0, cut);
	}

	const state = createEmptySignifierState();
	for (let iter = 0; iter < 64; iter++) {
		const trimmedLen = maskedBody.trimEnd().length;
		if (trimmedLen === 0) break;
		rawBody = rawBody.slice(0, trimmedLen);
		maskedBody = maskedBody.slice(0, trimmedLen);

		if (tryPeelEmojiSignifier(rawBody, maskedBody, state) !== null) {
			return { symbol, isForeign: true };
		}
		const tagMatch = TRAILING_TAG_RE.exec(maskedBody);
		if (tagMatch) {
			const cut = maskedBody.length - tagMatch[1]!.length;
			rawBody = rawBody.slice(0, cut);
			maskedBody = maskedBody.slice(0, cut);
			continue;
		}
		break;
	}

	return { symbol, isForeign: false };
}
