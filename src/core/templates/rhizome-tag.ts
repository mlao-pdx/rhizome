import { readUndelimitedLiquidTagName } from '@core/search';
import {
	Tag,
	Tokenizer,
	type Context,
	type Emitter,
	type Liquid,
	type Parser,
	type TagToken,
	type Template,
	type TopLevelToken,
} from 'liquidjs';

type LiquidTagTokenInstance = ReturnType<Tokenizer['readLiquidTagTokens']>[number];

type LiquidTagTokenConstructor = new (
	input: string,
	begin: number,
	end: number,
	options: Liquid['options'],
	file?: string,
) => LiquidTagTokenInstance;

let cachedLiquidTagTokenCtor: LiquidTagTokenConstructor | null = null;

function getLiquidTagTokenCtor(): LiquidTagTokenConstructor {
	if (!cachedLiquidTagTokenCtor) {
		const sample = new Tokenizer('echo 1').readLiquidTagTokens()[0];
		if (!sample) {
			throw new Error('Failed to locate LiquidJS LiquidTagToken constructor.');
		}
		cachedLiquidTagTokenCtor = sample.constructor as unknown as LiquidTagTokenConstructor;
	}
	return cachedLiquidTagTokenCtor;
}

const BARE_NEEDS_ARGS_TAG_RE =
	/^(?:frontmatter|target|echo|assign|heading|if|elsif|unless|case|when|for|render|layout)$/i;
const TRAILING_CONTINUATION_RE = /(?:[,|:=]|\b(?:and|or))$/i;
const QUERY_STATEMENT_START_RE = /^query(?:\s|$)/;
const ENDQUERY_LINE_RE = /^[ \t]*endquery(?:[ \t]+[\s\S]*?)?[ \t]*$/;

interface ScriptLineSpan {
	readonly start: number;
	readonly end: number;
	readonly rawText: string;
	readonly trimmed: string;
}

export interface ScannedScriptQuerySpan {
	readonly headerStart: number;
	readonly headerEnd: number;
	readonly rawArgs: string;
	readonly bodyStart: number;
	readonly bodyEnd: number;
	readonly closeStart: number | null;
	readonly closeEnd: number | null;
}

interface BalanceState {
	quote: '"' | "'" | null;
	escaped: boolean;
	parenDepth: number;
	bracketDepth: number;
}

function splitScriptLines(input: string, rangeStart: number, rangeEnd: number): ScriptLineSpan[] {
	const lines: ScriptLineSpan[] = [];
	let lineStart = rangeStart;
	for (let i = rangeStart; i < rangeEnd; i++) {
		const code = input.charCodeAt(i);
		if (code === 10 /* \n */) {
			const lineEnd = i > lineStart && input.charCodeAt(i - 1) === 13 /* \r */ ? i - 1 : i;
			const rawText = input.slice(lineStart, lineEnd);
			lines.push({ start: lineStart, end: lineEnd, rawText, trimmed: rawText.trim() });
			lineStart = i + 1;
		} else if (code === 13 /* \r */ && (i + 1 >= rangeEnd || input.charCodeAt(i + 1) !== 10)) {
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
			if (state.escaped) {
				state.escaped = false;
			} else if (ch === '\\') {
				state.escaped = true;
			} else if (ch === state.quote) {
				state.quote = null;
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			state.quote = ch;
			continue;
		}
		if (ch === '(') {
			state.parenDepth++;
		} else if (ch === ')') {
			state.parenDepth = Math.max(0, state.parenDepth - 1);
		} else if (ch === '[') {
			state.bracketDepth++;
		} else if (ch === ']') {
			state.bracketDepth = Math.max(0, state.bracketDepth - 1);
		}
	}
}

function findScriptQueryHeaderEndIdx(
	lines: readonly ScriptLineSpan[],
	startIdx: number,
): { readonly headerEndIdx: number; readonly commentLineIndices: readonly number[] } {
	const balance: BalanceState = {
		quote: null,
		escaped: false,
		parenDepth: 0,
		bracketDepth: 0,
	};
	const commentLineIndices: number[] = [];
	advanceBalanceState(lines[startIdx]!.rawText, balance);
	let lastMeaningfulTrimmed = lines[startIdx]!.trimmed;
	let headerEndIdx = startIdx;

	while (
		headerEndIdx + 1 < lines.length &&
		(balance.quote !== null ||
			balance.parenDepth > 0 ||
			balance.bracketDepth > 0 ||
			lastMeaningfulTrimmed.endsWith(','))
	) {
		const nextIdx = headerEndIdx + 1;
		const nextLine = lines[nextIdx]!;
		if (balance.quote === null && nextLine.trimmed.startsWith('#')) {
			commentLineIndices.push(nextIdx);
			headerEndIdx = nextIdx;
			continue;
		}
		headerEndIdx = nextIdx;
		advanceBalanceState(nextLine.rawText, balance);
		if (nextLine.trimmed.length > 0) {
			lastMeaningfulTrimmed = nextLine.trimmed;
		}
	}

	return { headerEndIdx, commentLineIndices };
}

function maskSpanRangesToSpaces(
	input: string,
	ranges: ReadonlyArray<readonly [number, number]>,
): string {
	if (ranges.length === 0) return input;
	let out = '';
	let cursor = 0;
	for (const [start, end] of ranges) {
		if (start > cursor) {
			out += input.slice(cursor, start);
		}
		if (end > start) {
			out += ' '.repeat(end - start);
			cursor = end;
		}
	}
	if (cursor < input.length) {
		out += input.slice(cursor);
	}
	return out;
}

function getScriptLineTagName(line: ScriptLineSpan): string {
	const leadWs = line.rawText.length - line.rawText.trimStart().length;
	return readUndelimitedLiquidTagName(line.rawText, leadWs, line.rawText.length);
}

function findMatchingScriptEndCommentIdx(
	lines: readonly ScriptLineSpan[],
	openIdx: number,
): number {
	let depth = 1;
	for (let k = openIdx + 1; k < lines.length; k++) {
		const tagName = getScriptLineTagName(lines[k]!);
		if (tagName === 'comment') {
			depth++;
		} else if (tagName === 'endcomment' && --depth === 0) {
			return k;
		}
	}
	return -1;
}

interface ScannedScriptSections {
	readonly querySpans: readonly ScannedScriptQuerySpan[];
	readonly blockCommentSpans: ReadonlyArray<readonly [number, number]>;
	readonly hashCommentSpans: ReadonlyArray<readonly [number, number]>;
}

function scanRhizomeScriptSections(
	source: string,
	scriptBodyStart: number,
	scriptBodyEnd: number,
	collectQueries: boolean,
): ScannedScriptSections {
	const lines = splitScriptLines(source, scriptBodyStart, scriptBodyEnd);
	const querySpans: ScannedScriptQuerySpan[] = [];
	const blockCommentSpans: Array<readonly [number, number]> = [];
	const hashCommentSpans: Array<readonly [number, number]> = [];
	const outerBalance: BalanceState = {
		quote: null,
		escaped: false,
		parenDepth: 0,
		bracketDepth: 0,
	};

	let i = 0;
	while (i < lines.length) {
		const line = lines[i]!;
		if (line.trimmed.length === 0) {
			i++;
			continue;
		}
		if (outerBalance.quote === null && line.trimmed.startsWith('#')) {
			const leadWs = line.rawText.length - line.rawText.trimStart().length;
			hashCommentSpans.push([line.start + leadWs, line.end]);
			i++;
			continue;
		}
		if (
			outerBalance.quote === null &&
			outerBalance.parenDepth === 0 &&
			outerBalance.bracketDepth === 0
		) {
			if (getScriptLineTagName(line) === 'comment') {
				const closeCommentIdx = findMatchingScriptEndCommentIdx(lines, i);
				if (closeCommentIdx !== -1) {
					const leadWs = line.rawText.length - line.rawText.trimStart().length;
					blockCommentSpans.push([line.start + leadWs, lines[closeCommentIdx]!.end]);
					i = closeCommentIdx + 1;
				} else {
					i++;
				}
				continue;
			}
			if (QUERY_STATEMENT_START_RE.test(line.trimmed)) {
				const leadWs = line.rawText.length - line.rawText.trimStart().length;
				const headerStart = line.start + leadWs;
				const { headerEndIdx, commentLineIndices } = findScriptQueryHeaderEndIdx(lines, i);
				const headerEnd = lines[headerEndIdx]!.end;
				for (const idx of commentLineIndices) {
					const cLine = lines[idx]!;
					const cLeadWs = cLine.rawText.length - cLine.rawText.trimStart().length;
					hashCommentSpans.push([cLine.start + cLeadWs, cLine.end]);
				}

				let closeIdx = headerEndIdx + 1;
				let matchedClose = false;
				while (closeIdx < lines.length) {
					if (ENDQUERY_LINE_RE.test(lines[closeIdx]!.rawText)) {
						if (collectQueries) {
							const maskedHeaderSource = maskSpanRangesToSpaces(
								source,
								commentLineIndices.map(
									(idx) => [lines[idx]!.start, lines[idx]!.end] as const,
								),
							);
							const rawArgs = maskedHeaderSource
								.slice(headerStart, headerEnd)
								.replace(/^query(?:\s+|$)/, '');
							const endLine = lines[closeIdx]!;
							const endLeadWs =
								endLine.rawText.length - endLine.rawText.trimStart().length;
							querySpans.push(
								Object.freeze({
									headerStart,
									headerEnd,
									rawArgs,
									bodyStart: headerEnd,
									bodyEnd: endLine.start + endLeadWs,
									closeStart: endLine.start + endLeadWs,
									closeEnd: endLine.end,
								}),
							);
						}
						closeIdx++;
						matchedClose = true;
						break;
					}
					closeIdx++;
				}
				if (!matchedClose && collectQueries) {
					const maskedHeaderSource = maskSpanRangesToSpaces(
						source,
						commentLineIndices.map(
							(idx) => [lines[idx]!.start, lines[idx]!.end] as const,
						),
					);
					const rawArgs = maskedHeaderSource
						.slice(headerStart, headerEnd)
						.replace(/^query(?:\s+|$)/, '');
					querySpans.push(
						Object.freeze({
							headerStart,
							headerEnd,
							rawArgs,
							bodyStart: headerEnd,
							bodyEnd: scriptBodyEnd,
							closeStart: null,
							closeEnd: null,
						}),
					);
				}
				i = closeIdx;
				continue;
			}
		}

		advanceBalanceState(line.rawText, outerBalance);
		i++;
	}

	return { querySpans, blockCommentSpans, hashCommentSpans };
}

/**
 * Shared scanner locating nested `query <name> [, cutoff: <Expr>] ... endquery` spans inside
 * `[scriptBodyStart, scriptBodyEnd)` of a `{% rhizome ... %}` script block, supporting multi-line
 * `query` headers and skipping `#` comment lines and balanced `comment ... endcomment` blocks.
 */
export function scanRhizomeScriptQuerySpansInRange(
	source: string,
	scriptBodyStart: number,
	scriptBodyEnd: number,
): readonly ScannedScriptQuerySpan[] {
	return scanRhizomeScriptSections(source, scriptBodyStart, scriptBodyEnd, true).querySpans;
}

/**
 * Scans `[scriptBodyStart, scriptBodyEnd)` inside a `{% rhizome ... %}` block for depth-balanced
 * `comment ... endcomment` spans (and optionally `# ...` inline comment lines outside quotes and
 * `query ... endquery` bodies).
 */
export function scanRhizomeScriptCommentSpansInRange(
	source: string,
	scriptBodyStart: number,
	scriptBodyEnd: number,
	options?: { readonly includeHashLines?: boolean },
): ReadonlyArray<readonly [number, number]> {
	const { blockCommentSpans, hashCommentSpans } = scanRhizomeScriptSections(
		source,
		scriptBodyStart,
		scriptBodyEnd,
		false,
	);
	if (!options?.includeHashLines || hashCommentSpans.length === 0) {
		return blockCommentSpans;
	}
	return [...blockCommentSpans, ...hashCommentSpans].sort((a, b) => a[0] - b[0]);
}

/**
 * Splits the interior `[rangeStart, rangeEnd)` of a `{% rhizome ... %}` script tag into
 * `LiquidTagToken` statements while supporting:
 * - `# ...` inline comment lines (both standalone and interleaved inside multi-line continuations);
 * - multi-line statements spanning `(...)`, `[...]`, trailing `,` / `|` / `=`, leading `|` pipes,
 *   and indented arguments under `frontmatter` / `target` / `echo`;
 * - nested `query <name> [, cutoff: <Expr>] ... endquery` blocks without inner `{% %}` delimiters.
 */
export function tokenizeRhizomeScriptBody(
	input: string,
	rangeStart: number,
	rangeEnd: number,
	options: Liquid['options'],
	file?: string,
): TopLevelToken[] {
	const Ctor = getLiquidTagTokenCtor();
	const lines = splitScriptLines(input, rangeStart, rangeEnd);
	const tokens: TopLevelToken[] = [];

	let i = 0;
	while (i < lines.length) {
		const line = lines[i]!;
		if (line.trimmed.length === 0 || line.trimmed.startsWith('#')) {
			i++;
			continue;
		}

		const leadWs = line.rawText.length - line.rawText.trimStart().length;
		const stmtBegin = line.start + leadWs;

		if (getScriptLineTagName(line) === 'comment') {
			tokens.push(new Ctor(input, stmtBegin, line.end, options, file));
			const closeCommentIdx = findMatchingScriptEndCommentIdx(lines, i);
			if (closeCommentIdx === -1) {
				break;
			}
			const closeLine = lines[closeCommentIdx]!;
			const closeLeadWs = closeLine.rawText.length - closeLine.rawText.trimStart().length;
			tokens.push(
				new Ctor(input, closeLine.start + closeLeadWs, closeLine.end, options, file),
			);
			i = closeCommentIdx + 1;
			continue;
		}

		if (QUERY_STATEMENT_START_RE.test(line.trimmed)) {
			const { headerEndIdx, commentLineIndices } = findScriptQueryHeaderEndIdx(lines, i);
			const headerEnd = lines[headerEndIdx]!.end;
			const tokenInput = maskSpanRangesToSpaces(
				input,
				commentLineIndices.map((idx) => [lines[idx]!.start, lines[idx]!.end] as const),
			);
			tokens.push(new Ctor(tokenInput, stmtBegin, headerEnd, options, file));

			let closeIdx = headerEndIdx + 1;
			while (closeIdx < lines.length) {
				if (ENDQUERY_LINE_RE.test(lines[closeIdx]!.rawText)) {
					const endLine = lines[closeIdx]!;
					const endLeadWs = endLine.rawText.length - endLine.rawText.trimStart().length;
					tokens.push(
						new Ctor(input, endLine.start + endLeadWs, endLine.end, options, file),
					);
					closeIdx++;
					break;
				}
				closeIdx++;
			}
			i = closeIdx;
			continue;
		}

		const balance: BalanceState = {
			quote: null,
			escaped: false,
			parenDepth: 0,
			bracketDepth: 0,
		};
		const stmtCommentRanges: Array<readonly [number, number]> = [];
		advanceBalanceState(line.rawText, balance);
		let endIdx = i;

		while (endIdx + 1 < lines.length) {
			const unclosed =
				balance.quote !== null || balance.parenDepth > 0 || balance.bracketDepth > 0;
			const maskedSoFar = maskSpanRangesToSpaces(input, stmtCommentRanges);
			const curSlice = maskedSoFar.slice(stmtBegin, lines[endIdx]!.end).trim();
			const hasTrailingCont = TRAILING_CONTINUATION_RE.test(curSlice);
			const isBareTagKeyword = BARE_NEEDS_ARGS_TAG_RE.test(curSlice);

			// Peek next non-blank, non-comment line (when outside quotes) for leading `|` continuation
			let nextMeaningfulIdx = endIdx + 1;
			while (nextMeaningfulIdx < lines.length) {
				const cand = lines[nextMeaningfulIdx]!;
				if (cand.trimmed.length === 0) {
					nextMeaningfulIdx++;
					continue;
				}
				if (balance.quote === null && cand.trimmed.startsWith('#')) {
					nextMeaningfulIdx++;
					continue;
				}
				break;
			}
			const nextLine = nextMeaningfulIdx < lines.length ? lines[nextMeaningfulIdx]! : null;
			const nextStartsPipe =
				balance.quote === null && nextLine !== null && nextLine.trimmed.startsWith('|');

			if (!unclosed && !hasTrailingCont && !isBareTagKeyword && !nextStartsPipe) {
				break;
			}
			if (nextLine === null && !unclosed) {
				break;
			}

			endIdx++;
			const stepped = lines[endIdx]!;
			if (balance.quote === null && stepped.trimmed.startsWith('#')) {
				stmtCommentRanges.push([stepped.start, stepped.end]);
			} else {
				advanceBalanceState(stepped.rawText, balance);
			}
		}

		const stmtEnd = lines[endIdx]!.end;
		const stmtInput = maskSpanRangesToSpaces(input, stmtCommentRanges);
		tokens.push(new Ctor(stmtInput, stmtBegin, stmtEnd, options, file));
		i = endIdx + 1;
	}

	return tokens;
}

/**
 * Registers the `{% rhizome %}` multi-line script tag (replacing LiquidJS's retired `{% liquid %}`).
 */
export function registerRhizomeScriptTag(liquid: Liquid): void {
	class RhizomeScriptTag extends Tag {
		public readonly templates: Template[];

		public constructor(
			token: TagToken,
			remainTokens: TopLevelToken[],
			liquidInstance: Liquid,
			parser: Parser,
		) {
			super(token, remainTokens, liquidInstance);
			const rangeStart = this.tokenizer.p;
			const rangeEnd = (this.tokenizer as unknown as { readonly N: number }).N;
			const stmtTokens = tokenizeRhizomeScriptBody(
				token.input,
				rangeStart,
				rangeEnd,
				liquidInstance.options,
				token.file,
			);
			this.templates = parser.parseTokens(stmtTokens);
		}

		public *render(ctx: Context, emitter: Emitter): Generator<unknown, void, unknown> {
			yield this.liquid.renderer.renderTemplates(this.templates, ctx, emitter);
		}

		// eslint-disable-next-line require-yield -- LiquidJS Tag.children generator signature
		public *children(): Generator<unknown, Template[], unknown> {
			return this.templates;
		}
	}

	liquid.registerTag('rhizome', RhizomeScriptTag);
}
