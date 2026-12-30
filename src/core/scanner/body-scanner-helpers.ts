import type { ObsidianPosInput } from '../search/types';
import type { ObsidianSectionCacheInput } from './body-scanner';
import type { ScannedLine } from './unified-scanner-types';

const SKIPPED_SECTION_TYPES: ReadonlySet<string> = new Set([
	'yaml',
	'code',
	'math',
	'thematicBreak',
	'html',
]);

export function measureQuoteAndIndent(line: string): { quoteDepth: number; indent: number } {
	let quoteDepth = 0;
	let indent = 0;
	for (let i = 0; i < line.length; i++) {
		const code = line.charCodeAt(i);
		if (code === 32 /* ' ' */) {
			indent += 1;
		} else if (code === 9 /* '\t' */) {
			indent += 4;
		} else if (code === 62 /* '>' */) {
			quoteDepth += 1;
			indent = 0;
		} else {
			break;
		}
	}
	return { quoteDepth, indent };
}

export function buildSkippedLinesMask(
	lineCount: number,
	sections: readonly ObsidianSectionCacheInput[] | undefined,
): Uint8Array | null {
	if (!sections || sections.length === 0) return null;
	const skipped = new Uint8Array(lineCount);
	for (const sec of sections) {
		if (!SKIPPED_SECTION_TYPES.has(sec.type)) continue;
		const startLine = Math.max(0, sec.position.start.line);
		const endLine = Math.min(lineCount - 1, sec.position.end.line);
		for (let l = startLine; l <= endLine; l++) skipped[l] = 1;
	}
	return skipped;
}

export function toLinePosInput(
	scannedLine: ScannedLine,
	rangeFrom: number,
	rangeTo: number,
): ObsidianPosInput {
	return {
		start: {
			line: scannedLine.lineIndex,
			col: rangeFrom - scannedLine.from,
			offset: rangeFrom,
		},
		end: {
			line: scannedLine.lineIndex,
			col: rangeTo - scannedLine.from,
			offset: rangeTo,
		},
	};
}
