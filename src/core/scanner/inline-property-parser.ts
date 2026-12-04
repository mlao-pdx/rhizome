import { EMPTY_FROZEN_ARRAY } from '../search/types';
import {
	checkLeadingDiamond,
	extractDataviewFromPlainSlice,
	isValidPairHeaderComment,
	scanClassifierSlice,
	type ClassifierSliceScanResult,
	type DelimitedClassifierSliceScanResult,
} from './inline-property-helpers';
import { scanUnifiedMarkdown } from './unified-scanner';
import { matchBareLinePrefix, normalizeParserValue } from './unified-scanner-prefixes';
import type {
	ExcludedRange,
	InlineParseResult,
	InlineParseSegment,
	InlineParserFailureReport,
	ParsedDataviewProperty,
	ParsedPositionMarker,
	ParsedRhizomeProperty,
	ScannedInlineComment,
	TextRange,
	UnifiedScanResult,
} from './unified-scanner-types';

export {
	scanClassifierSlice,
	type ClassifierSliceScanResult,
	type DelimitedClassifierSliceScanResult,
};

/**
 * Parses Rhizome inline properties (`single` `.`/`!`, `pair` `~`, `bare`), standalone-line
 * `PositionMarkers`, §9 failure reports, coalesced `P1` segments, and §7 Dataview fallback.
 */
export function parseInlineDocument(
	text: string,
	precomputedScan?: UnifiedScanResult,
): InlineParseResult {
	const scan = precomputedScan ?? scanUnifiedMarkdown(text);
	if (text.length === 0) {
		return {
			scan,
			segments: EMPTY_FROZEN_ARRAY,
			properties: EMPTY_FROZEN_ARRAY,
			positionMarkers: EMPTY_FROZEN_ARRAY,
			dataviewProperties: EMPTY_FROZEN_ARRAY,
			failures: EMPTY_FROZEN_ARRAY,
		};
	}

	const properties: ParsedRhizomeProperty[] = [];
	const positionMarkers: ParsedPositionMarker[] = [];
	const dataviewProperties: ParsedDataviewProperty[] = [];
	const failures: InlineParserFailureReport[] = [];
	const nonTextSegments: InlineParseSegment[] = [];

	const { lines, excludedRanges, inlineComments, strays } = scan;
	let exclCursor = 0;
	let commentCursor = 0;
	let strayCursor = 0;

	for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
		const line = lines[lineIdx]!;

		while (exclCursor < excludedRanges.length && excludedRanges[exclCursor]!.to <= line.from) {
			exclCursor++;
		}

		const lineExcl: ExcludedRange[] = [];
		for (
			let e = exclCursor;
			e < excludedRanges.length && excludedRanges[e]!.from < line.to;
			e++
		) {
			if (excludedRanges[e]!.to > line.from) {
				lineExcl.push(excludedRanges[e]!);
			}
		}

		while (
			commentCursor < inlineComments.length &&
			inlineComments[commentCursor]!.lineIndex < lineIdx
		) {
			commentCursor++;
		}
		const lineComments: ScannedInlineComment[] = [];
		while (
			commentCursor < inlineComments.length &&
			inlineComments[commentCursor]!.lineIndex === lineIdx
		) {
			lineComments.push(inlineComments[commentCursor]!);
			commentCursor++;
		}

		while (strayCursor < strays.length && strays[strayCursor]!.lineIndex < lineIdx) {
			strayCursor++;
		}
		const lineStrays = [];
		while (strayCursor < strays.length && strays[strayCursor]!.lineIndex === lineIdx) {
			lineStrays.push(strays[strayCursor]!);
			strayCursor++;
		}

		if (line.from === line.to) {
			continue;
		}

		const fullLineExcluded =
			lineExcl.length === 1 &&
			lineExcl[0]!.from <= line.from &&
			lineExcl[0]!.to >= line.to &&
			lineExcl[0]!.kind !== 'inline-code';
		if (fullLineExcluded) {
			continue;
		}

		// Step 1: Bare property attempt (§4.1, §6)
		const lineStartExcluded = lineExcl.length > 0 && lineExcl[0]!.from <= line.from;
		if (!lineStartExcluded) {
			const classifierStart = matchBareLinePrefix(text, line);
			if (classifierStart !== null) {
				const bareScan = scanClassifierSlice(text, classifierStart, line.to, 'bare');
				if (bareScan.ok) {
					const assignmentEnd = bareScan.colonColonOffset + 2;
					const overlapsExcluded = lineExcl.some(
						(ex) => ex.from < assignmentEnd && ex.to > classifierStart,
					);
					if (!overlapsExcluded) {
						const rawContent = text.slice(assignmentEnd, line.to);
						const prop: ParsedRhizomeProperty = {
							source: 'rhizome',
							carrier: 'bare',
							sigil: null,
							entries: bareScan.entries,
							rawContent,
							value: normalizeParserValue(rawContent),
							range: { from: classifierStart, to: line.to },
							headerRange: { from: classifierStart, to: assignmentEnd },
							contentRange: { from: assignmentEnd, to: line.to },
							trailerRange: { from: line.to, to: line.to },
							lineIndex: lineIdx,
							lineNumber: line.lineNumber,
						};
						properties.push(prop);
						nonTextSegments.push({
							kind: 'property',
							from: classifierStart,
							to: line.to,
							property: prop,
						});
						continue;
					}
				}
			}
		}

		// Step 2: Left-to-right inline comments (§4.2, §5.2, §5.3)
		const lineBlockedForDataview: TextRange[] = [];
		const lineInlineCodes: ExcludedRange[] = [];
		for (const ex of lineExcl) {
			if (ex.kind === 'inline-code') {
				lineInlineCodes.push(ex);
			} else {
				lineBlockedForDataview.push({
					from: Math.max(line.from, ex.from),
					to: Math.min(line.to, ex.to),
				});
			}
		}

		let idx = 0;
		while (idx < lineComments.length) {
			const comment = lineComments[idx]!;
			lineBlockedForDataview.push({ from: comment.from, to: comment.to });

			const diamond = checkLeadingDiamond(text, line, comment);
			if (diamond.matched) {
				if (diamond.kind === 'marker') {
					positionMarkers.push(diamond.marker);
					nonTextSegments.push({
						kind: 'position-marker',
						from: comment.from,
						to: comment.to,
						marker: diamond.marker,
					});
				} else if (diamond.kind === 'failure') {
					failures.push({
						from: comment.from,
						to: comment.to,
						lineIndex: lineIdx,
						lineNumber: line.lineNumber,
						reason: diamond.reason,
						sigil: diamond.sigil,
						hasSingleColon: false,
					});
				}
				idx++;
				continue;
			}

			if (comment.payloadFrom >= comment.payloadTo) {
				idx++;
				continue;
			}

			const firstChar = text[comment.payloadFrom]!;
			if (firstChar === '.' || firstChar === '!') {
				const scanRes = scanClassifierSlice(
					text,
					comment.payloadFrom + 1,
					comment.payloadTo,
					'delimited',
				);
				if (!scanRes.ok) {
					failures.push({
						from: comment.from,
						to: comment.to,
						lineIndex: lineIdx,
						lineNumber: line.lineNumber,
						reason: scanRes.reason,
						sigil: firstChar,
						hasSingleColon: scanRes.hasSingleColon,
						classifierErrorReason: scanRes.classifierErrorReason,
					});
				} else {
					const assignmentEnd = scanRes.colonColonOffset + 2;
					const rawContent = text.slice(assignmentEnd, comment.payloadTo);
					const prop: ParsedRhizomeProperty = {
						source: 'rhizome',
						carrier: 'single',
						sigil: firstChar,
						entries: scanRes.entries,
						rawContent,
						value: normalizeParserValue(rawContent),
						range: { from: comment.from, to: comment.to },
						headerRange: { from: comment.from, to: assignmentEnd },
						contentRange: { from: assignmentEnd, to: comment.payloadTo },
						trailerRange: { from: comment.payloadTo, to: comment.to },
						lineIndex: lineIdx,
						lineNumber: line.lineNumber,
					};
					properties.push(prop);
					nonTextSegments.push({
						kind: 'property',
						from: comment.from,
						to: comment.to,
						property: prop,
					});
				}
				idx++;
				continue;
			}

			if (firstChar === '~') {
				const scanRes = scanClassifierSlice(
					text,
					comment.payloadFrom + 1,
					comment.payloadTo,
					'delimited',
				);
				if (!scanRes.ok) {
					failures.push({
						from: comment.from,
						to: comment.to,
						lineIndex: lineIdx,
						lineNumber: line.lineNumber,
						reason: scanRes.reason,
						sigil: '~',
						hasSingleColon: scanRes.hasSingleColon,
						classifierErrorReason: scanRes.classifierErrorReason,
					});
					idx++;
					continue;
				}

				if (scanRes.colonColonOffset + 2 !== comment.payloadTo) {
					failures.push({
						from: comment.from,
						to: comment.to,
						lineIndex: lineIdx,
						lineNumber: line.lineNumber,
						reason: 'text-after-header',
						sigil: '~',
						hasSingleColon: false,
					});
					idx++;
					continue;
				}

				if (idx + 1 >= lineComments.length) {
					failures.push({
						from: comment.from,
						to: comment.to,
						lineIndex: lineIdx,
						lineNumber: line.lineNumber,
						reason: 'no-closer',
						sigil: '~',
						hasSingleColon: false,
					});
					idx++;
					continue;
				}

				const closer = lineComments[idx + 1]!;
				const closerPayloadLen = closer.payloadTo - closer.payloadFrom;
				const validCloser =
					closerPayloadLen === 0 ||
					(text.charCodeAt(closer.payloadFrom) === 0x7e /* ~ */ &&
						!isValidPairHeaderComment(text, closer));
				if (!validCloser) {
					failures.push({
						from: comment.from,
						to: comment.to,
						lineIndex: lineIdx,
						lineNumber: line.lineNumber,
						reason: 'bad-closer',
						sigil: '~',
						hasSingleColon: false,
					});
					idx++;
					continue;
				}

				const rawContent = text.slice(comment.to, closer.from);
				const prop: ParsedRhizomeProperty = {
					source: 'rhizome',
					carrier: 'pair',
					sigil: '~',
					entries: scanRes.entries,
					rawContent,
					value: normalizeParserValue(rawContent),
					range: { from: comment.from, to: closer.to },
					headerRange: { from: comment.from, to: comment.to },
					contentRange: { from: comment.to, to: closer.from },
					trailerRange: { from: closer.from, to: closer.to },
					lineIndex: lineIdx,
					lineNumber: line.lineNumber,
				};
				properties.push(prop);
				nonTextSegments.push({
					kind: 'property',
					from: comment.from,
					to: closer.to,
					property: prop,
				});
				lineBlockedForDataview.push({ from: comment.from, to: closer.to });
				idx += 2;
				continue;
			}

			idx++;
		}

		for (const stray of lineStrays) {
			if (stray.nextChar === '.' || stray.nextChar === '!' || stray.nextChar === '~') {
				failures.push({
					from: stray.from,
					to: line.to,
					lineIndex: lineIdx,
					lineNumber: line.lineNumber,
					reason: 'unclosed',
					sigil: stray.nextChar,
					hasSingleColon: false,
				});
			}
		}

		// Step 3: §7 Legacy Dataview fallback on remaining non-comment, non-excluded slices
		let inlineCodeCursor = 0;
		if (lineBlockedForDataview.length === 0) {
			extractDataviewFromPlainSlice(
				text,
				line,
				line.from,
				line.to,
				lineInlineCodes,
				inlineCodeCursor,
				dataviewProperties,
			);
		} else {
			lineBlockedForDataview.sort((a, b) => a.from - b.from);
			let cursor = line.from;
			for (const blk of lineBlockedForDataview) {
				if (cursor < blk.from) {
					inlineCodeCursor = extractDataviewFromPlainSlice(
						text,
						line,
						cursor,
						blk.from,
						lineInlineCodes,
						inlineCodeCursor,
						dataviewProperties,
					);
				}
				if (blk.to > cursor) {
					cursor = blk.to;
				}
			}
			if (cursor < line.to) {
				extractDataviewFromPlainSlice(
					text,
					line,
					cursor,
					line.to,
					lineInlineCodes,
					inlineCodeCursor,
					dataviewProperties,
				);
			}
		}
	}

	// Build lossless coalesced segments (`P1`)
	const segments: InlineParseSegment[] = [];
	let segCursor = 0;
	for (const item of nonTextSegments) {
		if (segCursor < item.from) {
			segments.push({ kind: 'text', from: segCursor, to: item.from });
		}
		segments.push(item);
		segCursor = item.to;
	}
	if (segCursor < text.length) {
		segments.push({ kind: 'text', from: segCursor, to: text.length });
	}

	return {
		scan,
		segments: Object.freeze(segments),
		properties: Object.freeze(properties),
		positionMarkers: Object.freeze(positionMarkers),
		dataviewProperties: Object.freeze(dataviewProperties),
		failures: Object.freeze(failures),
	};
}
