import {
	checkFilterOutputSize,
	createTemplateOutputLimitError,
	CURSOR_TRACKING_EMITTER_SYMBOL,
	type CursorTrackingEmitter,
	forwardChunkCursorsToEmitter,
	MAX_TEMPLATE_OUTPUT_CHARS,
	stringifyChunkWithBudget,
} from './render-limits';
import type { CursorSelectionRange } from './types';

export type CalloutFoldMode = 'open' | 'closed';

/**
 * Local bounded emitter used inside `{% callout %}` and uncertain `{% if %}` branches,
 * preserving `isReactive` formatting and tracking inner `{% cursor %}` offsets.
 */
export class CalloutLocalEmitter implements CursorTrackingEmitter {
	public readonly [CURSOR_TRACKING_EMITTER_SYMBOL] = true as const;
	public readonly cursorRanges: CursorSelectionRange[] = [];
	public buffer = '';
	private readonly maxOutputChars: number;
	private readonly isReactive: boolean;

	public constructor(maxOutputChars: number = MAX_TEMPLATE_OUTPUT_CHARS, isReactive = true) {
		this.maxOutputChars = maxOutputChars;
		this.isReactive = isReactive;
	}

	public write(html: unknown): void {
		const maxAllowed = this.maxOutputChars - this.buffer.length;
		if (maxAllowed < 0) {
			throw createTemplateOutputLimitError(this.maxOutputChars);
		}
		const chunk = stringifyChunkWithBudget(
			html,
			maxAllowed,
			this.maxOutputChars,
			this.isReactive,
		);
		forwardChunkCursorsToEmitter(this, html);
		if (chunk.length > 0) this.buffer += chunk;
	}
}

/**
 * Formats the opening `> [!type]± Title` line of an Obsidian callout block.
 */
export function formatCalloutHeaderLine(
	rawType: string,
	rawTitle: string,
	fold: CalloutFoldMode | null,
): string {
	const cleanType = rawType
		.replace(/\r\n|\r|\n/g, ' ')
		.replace(/[[\]]+/g, '')
		.trim();
	const effectiveType = cleanType.length > 0 ? cleanType : 'note';
	const foldSuffix = fold === 'open' ? '+' : fold === 'closed' ? '-' : '';
	const cleanTitle = rawTitle.replace(/\r\n|\r|\n/g, ' ').trim();
	return cleanTitle.length > 0
		? `> [!${effectiveType}]${foldSuffix} ${cleanTitle}`
		: `> [!${effectiveType}]${foldSuffix}`;
}

/**
 * Formats a rendered callout header + verbatim inner body into an Obsidian callout block.
 */
export function formatCalloutBlockMarkdown(
	rawType: string,
	rawTitle: string,
	fold: CalloutFoldMode | null,
	innerBody: string,
	maxOutputChars: number = MAX_TEMPLATE_OUTPUT_CHARS,
): string {
	const headerLine = formatCalloutHeaderLine(rawType, rawTitle, fold);
	if (innerBody.length === 0) return headerLine;

	const rawLines = innerBody.split(/\r\n|\r|\n/);
	const outLines: string[] = new Array<string>(rawLines.length + 1);
	outLines[0] = headerLine;
	let totalChars = headerLine.length;
	for (let i = 0; i < rawLines.length; i++) {
		const ln = rawLines[i]!;
		const prefixed = ln.length > 0 ? `> ${ln}` : '>';
		totalChars += 1 + prefixed.length;
		checkFilterOutputSize(totalChars, maxOutputChars);
		outLines[i + 1] = prefixed;
	}
	return outLines.join('\n');
}
