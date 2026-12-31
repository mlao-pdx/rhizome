import { lineLeadingIndentSpaces, printFormatDoc } from './doc-printer';
import { formatQueryBodyString } from './query-formatter';
import { buildTagStatementDoc } from './tag-formatter';

const SCRIPT_BLOCK_OPENERS: ReadonlySet<string> = new Set([
	'if',
	'for',
	'capture',
	'heading',
	'callout',
	'block',
]);

const SCRIPT_BLOCK_MIDDLES: ReadonlySet<string> = new Set(['elsif', 'else']);

const SCRIPT_BLOCK_CLOSERS: ReadonlySet<string> = new Set([
	'endif',
	'endfor',
	'endcapture',
	'endheading',
	'endcallout',
	'endblock',
]);

const CONTINUATION_TRAIL_RE = /(?:[,|:=]|\b(?:and|or))$/i;
const CONTINUATION_LEAD_RE = /^(?:\||(?:and|or)(?:\s|$))/i;

interface ScriptScanState {
	quote: '"' | "'" | null;
	inTilde: boolean;
	parenDepth: number;
	bracketDepth: number;
}

function advanceScanState(text: string, state: ScriptScanState): void {
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		if (state.quote !== null) {
			if (ch === '\\') i++;
			else if (ch === state.quote) state.quote = null;
			continue;
		}
		if (state.inTilde) {
			if (ch === '~') state.inTilde = false;
			continue;
		}
		if (ch === '"' || ch === "'") state.quote = ch;
		else if (ch === '~') state.inTilde = true;
		else if (ch === '(') state.parenDepth++;
		else if (ch === ')' && state.parenDepth > 0) state.parenDepth--;
		else if (ch === '[') state.bracketDepth++;
		else if (ch === ']' && state.bracketDepth > 0) state.bracketDepth--;
	}
}

/**
 * Formats a complete `{%[-]? rhizome ... [-]?%}` multi-line script tag with `2`-space indentation,
 * `#` comment conservation, nested `query ... endquery` formatting, and `2+` blank-line collapsing.
 */
export function formatOuterRhizomeScriptTag(
	rawTag: string,
	sourceBeforePos: string,
	tagStartOffset: number,
	printWidth = 70,
): string | null {
	const m = /^\{%(-?)\s*rhizome(?:\s+([\s\S]*?))?\s*(-?)%\}$/.exec(rawTag);
	if (!m) return null;
	const [, lTrim, rawBody = '', rTrim] = m;
	const baseCol = lineLeadingIndentSpaces(sourceBeforePos, tagStartOffset);
	const basePad = ' '.repeat(baseCol);

	const rawLines = rawBody.split(/\r?\n/).map((ln) => ({ trimmed: ln.trim() }));
	const outLines: string[] = [];
	let depth = 1;
	let pendingBlankLine = false;

	let i = 0;
	while (i < rawLines.length) {
		const cur = rawLines[i]!;
		if (cur.trimmed.length === 0) {
			if (outLines.length > 0) pendingBlankLine = true;
			i++;
			continue;
		}

		if (cur.trimmed.startsWith('#')) {
			if (pendingBlankLine && outLines.length > 0) {
				outLines.push('');
				pendingBlankLine = false;
			}
			const commentRest = cur.trimmed.slice(1).trim();
			const indentStr = ' '.repeat(baseCol + depth * 2);
			outLines.push(
				commentRest.length > 0 ? `${indentStr}# ${commentRest}` : `${indentStr}#`,
			);
			i++;
			continue;
		}

		if (/^query(?:\s+|$)/i.test(cur.trimmed)) {
			if (pendingBlankLine && outLines.length > 0) {
				outLines.push('');
				pendingBlankLine = false;
			}
			const qHeaderParts: string[] = [cur.trimmed];
			const qBal: ScriptScanState = {
				quote: null,
				inTilde: false,
				parenDepth: 0,
				bracketDepth: 0,
			};
			advanceScanState(cur.trimmed, qBal);
			let qHeaderEndLine = i;
			while (
				qHeaderEndLine + 1 < rawLines.length &&
				(qBal.quote !== null ||
					qBal.inTilde ||
					qBal.parenDepth > 0 ||
					qBal.bracketDepth > 0 ||
					CONTINUATION_TRAIL_RE.test(qHeaderParts[qHeaderParts.length - 1]!))
			) {
				qHeaderEndLine++;
				const nxt = rawLines[qHeaderEndLine]!.trimmed;
				if (nxt.length > 0 && !nxt.startsWith('#')) {
					qHeaderParts.push(nxt);
					advanceScanState(nxt, qBal);
				}
			}

			const fullQHeader = qHeaderParts.join(' ').replace(/^query\s*/i, '');
			const qIndent = baseCol + depth * 2;
			const qPad = ' '.repeat(qIndent);
			const headerDoc = buildTagStatementDoc('query', fullQHeader).doc;
			outLines.push(`${qPad}${printFormatDoc(headerDoc, printWidth, qIndent, qIndent)}`);

			const qBodyLines: string[] = [];
			let j = qHeaderEndLine + 1;
			let foundEnd = false;
			while (j < rawLines.length) {
				if (/^endquery$/i.test(rawLines[j]!.trimmed)) {
					foundEnd = true;
					break;
				}
				qBodyLines.push(rawLines[j]!.trimmed);
				j++;
			}
			if (!foundEnd) return null;

			const formattedQBody = formatQueryBodyString(
				qBodyLines.join('\n'),
				qIndent + 2,
				printWidth,
			);
			if (formattedQBody === null) return null;
			if (formattedQBody.length > 0) outLines.push(formattedQBody);
			outLines.push(`${qPad}endquery`);
			i = j + 1;
			continue;
		}

		const stmtParts: string[] = [cur.trimmed];
		const interleavedComments: string[] = [];
		const balance: ScriptScanState = {
			quote: null,
			inTilde: false,
			parenDepth: 0,
			bracketDepth: 0,
		};
		advanceScanState(cur.trimmed, balance);

		let endLine = i;
		while (endLine < rawLines.length) {
			const unclosed =
				balance.quote !== null ||
				balance.inTilde ||
				balance.parenDepth > 0 ||
				balance.bracketDepth > 0;
			const lastPart = stmtParts[stmtParts.length - 1]!;
			const hasTrail = balance.quote === null && CONTINUATION_TRAIL_RE.test(lastPart);
			const isBareAssigned =
				stmtParts.length === 1 &&
				/^(?:assign|mock|export|import|frontmatter|target|prompt|suggest|render|layout|echo|if|elsif)$/i.test(
					lastPart,
				);

			let nextIdx = endLine + 1;
			const skippedComments: string[] = [];
			while (nextIdx < rawLines.length) {
				const cand = rawLines[nextIdx]!.trimmed;
				if (cand.length === 0) {
					nextIdx++;
					continue;
				}
				if (balance.quote === null && cand.startsWith('#')) {
					skippedComments.push(cand);
					nextIdx++;
					continue;
				}
				break;
			}
			const nextTrim = nextIdx < rawLines.length ? rawLines[nextIdx]!.trimmed : null;
			const hasLead =
				balance.quote === null && nextTrim !== null && CONTINUATION_LEAD_RE.test(nextTrim);

			if (!unclosed && !hasTrail && !isBareAssigned && !hasLead) break;
			if (nextTrim === null) break;

			interleavedComments.push(...skippedComments);
			stmtParts.push(nextTrim);
			advanceScanState(nextTrim, balance);
			endLine = nextIdx;
		}

		const fullStmt = stmtParts.join('\n');
		const kwMatch = /^([a-zA-Z_][a-zA-Z0-9_-]*)(?:\s+([\s\S]*))?$/.exec(fullStmt);
		if (!kwMatch) return null;
		const tagName = kwMatch[1]!;
		const tagArgs = kwMatch[2] ?? '';

		if (SCRIPT_BLOCK_CLOSERS.has(tagName) || SCRIPT_BLOCK_MIDDLES.has(tagName)) {
			depth = Math.max(1, depth - 1);
		}
		if (pendingBlankLine && outLines.length > 0) {
			outLines.push('');
			pendingBlankLine = false;
		}

		const stmtIndent = baseCol + depth * 2;
		const stmtPad = ' '.repeat(stmtIndent);
		for (const ic of interleavedComments) {
			const cRest = ic.slice(1).trim();
			outLines.push(cRest.length > 0 ? `${stmtPad}# ${cRest}` : `${stmtPad}#`);
		}

		const built = buildTagStatementDoc(tagName, tagArgs);
		outLines.push(`${stmtPad}${printFormatDoc(built.doc, printWidth, stmtIndent, stmtIndent)}`);

		if (SCRIPT_BLOCK_OPENERS.has(tagName) || SCRIPT_BLOCK_MIDDLES.has(tagName)) {
			depth++;
		}
		i = endLine + 1;
	}

	return outLines.length === 0
		? `{%${lTrim} rhizome ${rTrim}%}`
		: `{%${lTrim} rhizome\n${outLines.join('\n')}\n${basePad}${rTrim}%}`;
}
