import { Tokenizer } from 'liquidjs';
import { splitTopLevelTagItems } from '../export-import-tag-args';
import { parseTargetPathFromTokenizer } from '../rhizome-arg-parser';
import { installTemporalTokenizerExtensions } from '../temporal-range-tokenizer';
import {
	DOC_LINE,
	docConcat,
	docGroup,
	docIndent,
	docJoin,
	lineLeadingIndentSpaces,
	printFormatDoc,
	type FormatDoc,
} from './doc-printer';
import {
	formatFilteredExprStringDoc,
	formatTagArgListStringDoc,
	formatTargetPathText,
	formatValueTokenDoc,
} from './expr-formatter';
import { formatQueryBodyString } from './query-formatter';

const ARG_LIST_TAG_NAMES: ReadonlySet<string> = new Set([
	'assign',
	'mock',
	'export',
	'frontmatter',
	'render',
	'layout',
	'target',
	'callout',
	'heading',
	'cursor',
	'prompt',
	'suggest',
]);

const BARE_TAG_NAMES: ReadonlySet<string> = new Set([
	'else',
	'endif',
	'endfor',
	'endcapture',
	'endheading',
	'endcallout',
	'endblock',
	'endquery',
	'break',
	'continue',
]);

function formatImportArgsDoc(rawArgs: string): FormatDoc {
	const items = splitTopLevelTagItems(rawArgs);
	const itemStrings: string[] = [];
	for (const item of items) {
		const tk = new Tokenizer(item.slice);
		tk.skipBlank();
		const exportPath = parseTargetPathFromTokenizer(tk);
		tk.skipBlank();
		let entry = formatTargetPathText(exportPath);
		if (!tk.end() && /^as(?![\p{L}\p{N}_-])/u.test(tk.remaining())) {
			tk.advance(2);
			tk.skipBlank();
			const aliasPath = parseTargetPathFromTokenizer(tk);
			entry += ` as ${formatTargetPathText(aliasPath)}`;
		}
		itemStrings.push(entry);
	}
	if (itemStrings.length <= 1) {
		return itemStrings[0] ? ` ${itemStrings[0]}` : '';
	}
	return docGroup(
		docIndent(docConcat([DOC_LINE, docJoin(docConcat([',', DOC_LINE]), itemStrings)])),
	);
}

function formatQueryHeaderArgsDoc(rawArgs: string): FormatDoc {
	const trimmed = rawArgs.trim();
	if (trimmed.length === 0) return '';
	const tk = new Tokenizer(trimmed);
	const id = tk.readIdentifier();
	const name = id.content;
	tk.skipBlank();
	if (tk.end()) return ` ${name}`;
	const fullTailDoc = formatTagArgListStringDoc(trimmed, 'query');
	const printedFull = printFormatDoc(fullTailDoc, 10_000, 0, 0).trimStart();
	return ` ${printedFull}`;
}

function formatForHeaderArgsDoc(rawArgs: string): FormatDoc {
	installTemporalTokenizerExtensions();
	const tk = new Tokenizer(rawArgs);
	tk.skipBlank();
	const varName = tk.readIdentifier().content;
	tk.skipBlank();
	tk.readIdentifier(); // 'in'
	tk.skipBlank();
	const coll = tk.readFilteredValue();
	const collDoc = formatValueTokenDoc(coll, { nestedInParen: false });
	return docConcat([` ${varName} in `, collDoc]);
}

/**
 * Builds the inner `<tagName>[ <args>]` `FormatDoc` for any single Rhizome tag/statement.
 */
export function buildTagStatementDoc(
	tagName: string,
	rawArgs: string,
): { readonly doc: FormatDoc; readonly forceOuterBreak: boolean } {
	const trimmedArgs = rawArgs.trim();
	if (BARE_TAG_NAMES.has(tagName) || (trimmedArgs.length === 0 && tagName !== 'echo')) {
		return { doc: tagName, forceOuterBreak: false };
	}
	if (tagName === 'query') {
		return {
			doc: docConcat(['query', formatQueryHeaderArgsDoc(trimmedArgs)]),
			forceOuterBreak: false,
		};
	}
	if (tagName === 'if' || tagName === 'elsif' || tagName === 'echo') {
		const exprRes = formatFilteredExprStringDoc(trimmedArgs, { nestedInParen: false });
		return {
			doc: docConcat([`${tagName} `, exprRes.doc]),
			forceOuterBreak: exprRes.forceOuterBreak,
		};
	}
	if (tagName === 'for') {
		return {
			doc: docConcat(['for', formatForHeaderArgsDoc(trimmedArgs)]),
			forceOuterBreak: false,
		};
	}
	if (tagName === 'capture' || tagName === 'block') {
		return { doc: `${tagName} ${trimmedArgs}`, forceOuterBreak: false };
	}
	if (tagName === 'layout' && /^none$/i.test(trimmedArgs)) {
		return { doc: 'layout none', forceOuterBreak: false };
	}
	if (tagName === 'import') {
		return {
			doc: docConcat(['import', formatImportArgsDoc(trimmedArgs)]),
			forceOuterBreak: false,
		};
	}
	if (ARG_LIST_TAG_NAMES.has(tagName)) {
		return {
			doc: docConcat([tagName, formatTagArgListStringDoc(trimmedArgs, tagName)]),
			forceOuterBreak: false,
		};
	}
	return { doc: `${tagName} ${trimmedArgs}`, forceOuterBreak: false };
}

/**
 * Formats an outer `{{[-]? <FilteredExpr> [-]?}}` output tag.
 */
export function formatOuterOutputTag(
	rawTag: string,
	sourceBeforePos: string,
	tagStartOffset: number,
	printWidth = 70,
): string {
	const m = /^\{\{(-?)\s*([\s\S]*?)\s*(-?)\}\}$/.exec(rawTag);
	if (!m) return rawTag;
	const [, lTrim, rawExpr, rTrim] = m;
	const openDelim = `{{${lTrim}`;
	const closeDelim = `${rTrim}}}`;
	const lineIndent = lineLeadingIndentSpaces(sourceBeforePos, tagStartOffset);
	const exprRes = formatFilteredExprStringDoc(rawExpr!, { nestedInParen: false });

	const outerDoc = docGroup(
		docConcat([openDelim, ' ', exprRes.doc, DOC_LINE, closeDelim]),
		exprRes.forceOuterBreak,
	);
	return printFormatDoc(outerDoc, printWidth, lineIndent, lineIndent);
}

/**
 * Formats an outer single `{%[-]? <tag ...> [-]?%}` tag (including `{% # ... %}` comments).
 */
export function formatOuterSingleTag(
	rawTag: string,
	sourceBeforePos: string,
	tagStartOffset: number,
	printWidth = 70,
): string {
	const commentMatch = /^\{%(-?)\s*#([\s\S]*?)(-?)%\}$/.exec(rawTag);
	if (commentMatch) {
		const [, lTrim, body, rTrim] = commentMatch;
		return !body!.includes('\n') ? `{%${lTrim} # ${body!.trim()} ${rTrim}%}` : rawTag;
	}

	const m = /^\{%(-?)\s*([a-zA-Z_][a-zA-Z0-9_-]*)(?:\s+([\s\S]*?))?\s*(-?)%\}$/.exec(rawTag);
	if (!m) return rawTag;
	const [, lTrim, tagName, rawArgs = '', rTrim] = m;
	if (tagName === 'raw' || tagName === 'endraw') return rawTag;

	const openDelim = `{%${lTrim}`;
	const closeDelim = `${rTrim}%}`;
	const lineIndent = lineLeadingIndentSpaces(sourceBeforePos, tagStartOffset);
	const stmtRes = buildTagStatementDoc(tagName!, rawArgs);

	const outerDoc = docGroup(
		docConcat([openDelim, ' ', stmtRes.doc, DOC_LINE, closeDelim]),
		stmtRes.forceOuterBreak,
	);
	return printFormatDoc(outerDoc, printWidth, lineIndent, lineIndent);
}

/**
 * Formats an outer `{% query ... %}...{% endquery %}` block into canonical multi-line layout.
 */
export function formatOuterQueryBlock(
	rawHeader: string,
	rawBody: string,
	rawClose: string,
	sourceBeforePos: string,
	headerStartOffset: number,
	printWidth = 70,
): string | null {
	const baseCol = lineLeadingIndentSpaces(sourceBeforePos, headerStartOffset);
	const formattedHeader = formatOuterSingleTag(
		rawHeader,
		sourceBeforePos,
		headerStartOffset,
		printWidth,
	);
	const closePad = ' '.repeat(baseCol);
	const formattedClose = formatOuterSingleTag(rawClose, '', 0, printWidth);
	const formattedBody = formatQueryBodyString(rawBody, baseCol + 2, printWidth);
	if (formattedBody === null) return null;

	return formattedBody.length === 0
		? `${formattedHeader}\n${closePad}${formattedClose}`
		: `${formattedHeader}\n${formattedBody}\n${closePad}${formattedClose}`;
}
