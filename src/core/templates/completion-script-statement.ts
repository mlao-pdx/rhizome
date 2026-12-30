const BARE_NEEDS_ARGS_TAG_RE =
	/^(?:frontmatter|target|prompt|suggest|export|import|echo|assign|mock|heading|if|elsif|for|render|layout)$/i;
const TRAILING_CONTINUATION_RE = /(?:[,|:=]|\b(?:and|or))$/i;
const QUERY_STATEMENT_START_RE = /^query(?:\s|$)/;
const ENDQUERY_LINE_RE = /^[ \t]*endquery(?:[ \t]+[\s\S]*?)?[ \t]*$/;

interface ScriptLineSpan {
	readonly start: number;
	readonly end: number;
	readonly rawText: string;
	readonly trimmed: string;
}

interface BalanceState {
	quote: '"' | "'" | null;
	escaped: boolean;
	parenDepth: number;
	bracketDepth: number;
}

export interface ResolvedScriptStatementSlice {
	readonly slice: string;
	readonly sliceStartInBlock: number;
	readonly isContinuationLine: boolean;
}

function splitScriptLines(input: string, rangeStart: number, rangeEnd: number): ScriptLineSpan[] {
	const lines: ScriptLineSpan[] = [];
	let lineStart = rangeStart;
	for (let i = rangeStart; i < rangeEnd; i++) {
		const code = input.charCodeAt(i);
		if (code === 10) {
			const lineEnd = i > lineStart && input.charCodeAt(i - 1) === 13 ? i - 1 : i;
			const rawText = input.slice(lineStart, lineEnd);
			lines.push({ start: lineStart, end: lineEnd, rawText, trimmed: rawText.trim() });
			lineStart = i + 1;
		} else if (code === 13 && (i + 1 >= rangeEnd || input.charCodeAt(i + 1) !== 10)) {
			const rawText = input.slice(lineStart, i);
			lines.push({ start: lineStart, end: i, rawText, trimmed: rawText.trim() });
			lineStart = i + 1;
		}
	}
	if (lineStart <= rangeEnd) {
		const rawText = input.slice(lineStart, rangeEnd);
		lines.push({ start: lineStart, end: rangeEnd, rawText, trimmed: rawText.trim() });
	}
	return lines;
}

function advanceBalanceState(text: string, state: BalanceState): void {
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		if (state.quote !== null) {
			if (state.escaped) state.escaped = false;
			else if (ch === '\\') state.escaped = true;
			else if (ch === state.quote) state.quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") state.quote = ch;
		else if (ch === '(') state.parenDepth++;
		else if (ch === ')') state.parenDepth = Math.max(0, state.parenDepth - 1);
		else if (ch === '[') state.bracketDepth++;
		else if (ch === ']') state.bracketDepth = Math.max(0, state.bracketDepth - 1);
	}
}

function maskRangesToSpaces(
	input: string,
	start: number,
	end: number,
	ranges: ReadonlyArray<readonly [number, number]>,
): string {
	if (ranges.length === 0) return input.slice(start, end);
	let out = '';
	let cur = start;
	for (const [rs, re] of ranges) {
		const cs = Math.max(start, rs);
		const ce = Math.min(end, re);
		if (ce <= cs) continue;
		if (cs > cur) out += input.slice(cur, cs);
		out += ' '.repeat(ce - cs);
		cur = ce;
	}
	if (cur < end) out += input.slice(cur, end);
	return out;
}

export function locateEnclosingScriptBody(
	blockSource: string,
	cursorRelInBlock: number,
): { readonly start: number; readonly end: number } | null {
	let pos = 0;
	while (pos < blockSource.length) {
		const open = blockSource.indexOf('{%', pos);
		if (open === -1 || open > cursorRelInBlock) return null;
		const close = blockSource.indexOf('%}', open + 2);
		const outerEnd = close === -1 ? blockSource.length : close + 2;
		const trimLeft = blockSource[open + 2] === '-' ? 1 : 0;
		const trimRight = close !== -1 && blockSource[close - 1] === '-' ? 1 : 0;
		const innerStart = open + 2 + trimLeft;
		const innerEnd = close === -1 ? blockSource.length : close - trimRight;
		const head = /^(\s*rhizome)(?![a-zA-Z0-9_-])/.exec(blockSource.slice(innerStart, innerEnd));
		if (
			head &&
			cursorRelInBlock >= innerStart + head[1]!.length &&
			cursorRelInBlock <= innerEnd
		) {
			return { start: innerStart + head[1]!.length, end: innerEnd };
		}
		if (close === -1) return null;
		pos = outerEnd;
	}
	return null;
}

/**
 * Resolves the full single- or multi-line statement containing `cursorRelInBlock` inside a
 * `{% rhizome ... %}` script body while preserving exact 1:1 character offsets.
 */
export function resolveEnclosingScriptStatement(
	blockSource: string,
	scriptStart: number,
	scriptEnd: number,
	cursorRelInBlock: number,
): ResolvedScriptStatementSlice {
	const lines = splitScriptLines(blockSource, scriptStart, scriptEnd);
	let cursorLineIdx = lines.findIndex(
		(l) => cursorRelInBlock >= l.start && cursorRelInBlock <= l.end,
	);
	if (cursorLineIdx === -1) cursorLineIdx = Math.max(0, lines.length - 1);

	let i = 0;
	while (i < lines.length) {
		const line = lines[i]!;
		if (line.trimmed.length === 0 || line.trimmed.startsWith('#')) {
			if (i === cursorLineIdx) {
				return {
					slice: line.rawText,
					sliceStartInBlock: line.start,
					isContinuationLine: false,
				};
			}
			i++;
			continue;
		}
		if (QUERY_STATEMENT_START_RE.test(line.trimmed)) {
			let closeIdx = i + 1;
			while (closeIdx < lines.length && !ENDQUERY_LINE_RE.test(lines[closeIdx]!.rawText)) {
				closeIdx++;
			}
			if (cursorLineIdx === i || cursorLineIdx === closeIdx) {
				const cur = lines[cursorLineIdx]!;
				return {
					slice: cur.rawText,
					sliceStartInBlock: cur.start,
					isContinuationLine: false,
				};
			}
			i = closeIdx + 1;
			continue;
		}

		const balance: BalanceState = {
			quote: null,
			escaped: false,
			parenDepth: 0,
			bracketDepth: 0,
		};
		const commentRanges: Array<readonly [number, number]> = [];
		advanceBalanceState(line.rawText, balance);
		let endIdx = i;

		while (endIdx + 1 < lines.length) {
			const unclosed =
				balance.quote !== null || balance.parenDepth > 0 || balance.bracketDepth > 0;
			const curMasked = maskRangesToSpaces(
				blockSource,
				line.start,
				lines[endIdx]!.end,
				commentRanges,
			).trim();
			const hasCont =
				unclosed ||
				TRAILING_CONTINUATION_RE.test(curMasked) ||
				BARE_NEEDS_ARGS_TAG_RE.test(curMasked);

			let nextMeaningful = endIdx + 1;
			while (nextMeaningful < lines.length) {
				const cand = lines[nextMeaningful]!;
				if (
					cand.trimmed.length === 0 ||
					(balance.quote === null && cand.trimmed.startsWith('#'))
				) {
					nextMeaningful++;
				} else {
					break;
				}
			}
			const nextLine = nextMeaningful < lines.length ? lines[nextMeaningful]! : null;
			const nextPipe =
				balance.quote === null && nextLine !== null && nextLine.trimmed.startsWith('|');
			const cursorInGap =
				hasCont &&
				cursorLineIdx > endIdx &&
				cursorLineIdx <= Math.min(lines.length - 1, nextMeaningful);

			if (!hasCont && !nextPipe) break;
			if (nextLine === null && !unclosed && !cursorInGap) break;

			endIdx++;
			const stepped = lines[endIdx]!;
			if (balance.quote === null && stepped.trimmed.startsWith('#')) {
				commentRanges.push([stepped.start, stepped.end]);
			} else {
				advanceBalanceState(stepped.rawText, balance);
			}
		}

		if (cursorLineIdx >= i && cursorLineIdx <= endIdx) {
			const stmtEnd = lines[endIdx]!.end;
			return {
				slice: maskRangesToSpaces(blockSource, line.start, stmtEnd, commentRanges),
				sliceStartInBlock: line.start,
				isContinuationLine: cursorLineIdx > i,
			};
		}
		i = endIdx + 1;
	}

	const fallback = lines[cursorLineIdx]!;
	return {
		slice: fallback.rawText,
		sliceStartInBlock: fallback.start,
		isContinuationLine: false,
	};
}
