import { validateExportPath, type ExportPathValidationResult } from '@core/search';
import {
	type ScannedAtExportHit,
	type ScannedAtImportHit,
	scanExpressionAtImportAndExport,
} from './at-import-scanner';
import { matchExpressionStartRegexLength } from './liquid-4vl-tokens';
import {
	maskQueryBlockBodies,
	offsetRangeToSourceSpan,
	type QueryTagEnvironment,
} from './query-tag';
import { scanRhizomeScriptCommentSpansInRange } from './rhizome-tag';
import type { TemplateDiagnostic } from './types';

export { type ScannedAtExportHit, type ScannedAtImportHit, scanExpressionAtImportAndExport };

const RAW_OR_COMMENT_BLOCK_RE =
	/\{%-?\s*raw\s*-?%\}[\s\S]*?\{%-?\s*endraw\s*-?%\}|\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}|\{#[\s\S]*?#\}/g;
const LIQUID_EXPR_DELIMITER_RE = /\{\{-?([\s\S]*?)-?\}\}|\{%-?([\s\S]*?)-?%\}/g;

function maskSpanRangesToSpaces(
	text: string,
	ranges: ReadonlyArray<readonly [number, number]>,
): string {
	if (ranges.length === 0) return text;
	const chars = text.split('');
	for (const [start, end] of ranges) {
		const s = Math.max(0, Math.min(chars.length, start));
		const e = Math.max(s, Math.min(chars.length, end));
		for (let i = s; i < e; i++) {
			const c = chars[i]!;
			if (c !== '\r' && c !== '\n') chars[i] = ' ';
		}
	}
	return chars.join('');
}

function makeSyntaxDiag(
	source: string,
	startOffset: number,
	endOffset: number,
	issue: string,
	hint: string | null,
	suggestedCanonicalPath: string | null = null,
): TemplateDiagnostic {
	const span = offsetRangeToSourceSpan(source, startOffset, Math.max(startOffset + 1, endOffset));
	return Object.freeze({
		code: 'TEMPLATE_SYNTAX_ERROR',
		severity: 'error',
		issue,
		hint,
		span,
		file: null,
		...(suggestedCanonicalPath !== null ? { suggestedCanonicalPath } : {}),
	});
}

export function precheckInlineExpressionSyntaxDiag(expr: string): TemplateDiagnostic | null {
	let quote: '"' | "'" | null = null;
	let quoteStart = 0;
	let escaped = false;
	let lastNonBlankChar = '';
	let lastNonBlankOffset = -1;

	for (let i = 0; i < expr.length; i++) {
		const ch = expr[i]!;
		if (quote !== null) {
			if (escaped) escaped = false;
			else if (ch === '\\') escaped = true;
			else if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			quoteStart = i;
			escaped = false;
			lastNonBlankChar = ch;
			lastNonBlankOffset = i;
			continue;
		}
		if (ch === '/') {
			const rxLen = matchExpressionStartRegexLength(expr, i);
			if (rxLen > 0) {
				lastNonBlankChar = expr[i + rxLen - 1] ?? '/';
				lastNonBlankOffset = i + rxLen - 1;
				i += rxLen - 1;
				continue;
			}
		}
		const two = expr.slice(i, i + 2);
		if (two === '{%' || two === '%}' || two === '{{' || two === '}}') {
			return makeSyntaxDiag(
				expr,
				i,
				i + 2,
				`Liquid delimiter '${two}' is not allowed inside an inline '◊' expression.`,
				"Write a single filtered expression without '{{ ... }}' or '{% ... %}' wrappers (for example, '`◊ this.file.basename`').",
			);
		}
		if (!/[\s\u00A0]/.test(ch)) {
			lastNonBlankChar = ch;
			lastNonBlankOffset = i;
		}
	}

	if (quote !== null) {
		return makeSyntaxDiag(
			expr,
			quoteStart,
			expr.length,
			`Unclosed ${quote === '"' ? 'double' : 'single'}-quoted string literal in inline expression.`,
			`Add a matching closing ${quote} quote.`,
		);
	}
	if (lastNonBlankChar === '|') {
		return makeSyntaxDiag(
			expr,
			lastNonBlankOffset,
			lastNonBlankOffset + 1,
			"Expected a filter name after '|' in inline expression.",
			"Add a filter name after '|' (for example, '| upcase' or '| default: \"none\"') or remove the trailing '|'.",
		);
	}

	const scanned = scanExpressionAtImportAndExport(expr);
	if (scanned.exports.length > 0) {
		const first = scanned.exports[0]!;
		return makeSyntaxDiag(
			expr,
			first.startOffset,
			first.endOffset,
			"Inline '◊' expressions are strictly read-only and cannot declare '@export'.",
			"Move '{% export ... %}' into a top-level 'rhizome' codeblock, or use '@import.<path>' to read an exported value.",
		);
	}
	for (const imp of scanned.imports) {
		const v: ExportPathValidationResult = validateExportPath(imp.segments, 'import');
		if (!v.ok) {
			return makeSyntaxDiag(
				expr,
				imp.pathStartOffset,
				imp.pathEndOffset,
				v.issue ?? `Invalid import path '${imp.rawPath}'.`,
				v.hint,
				v.suggestedCanonicalPath,
			);
		}
	}

	return null;
}

export function scanOuterTemplateExpressionsForAtExportAndImport(
	fileSource: string,
	currentFile: string | null,
	env: QueryTagEnvironment,
	pushDiag: (
		env: QueryTagEnvironment,
		fileSource: string,
		currentFile: string | null,
		startOffset: number,
		endOffset: number,
		issue: string,
		hint: string | null,
		suggestedCanonicalPath?: string | null,
	) => void,
): void {
	if (
		fileSource.length === 0 ||
		(!fileSource.includes('@export') && !fileSource.includes('@import'))
	) {
		return;
	}
	let masked = maskQueryBlockBodies(fileSource);
	masked = masked.replace(RAW_OR_COMMENT_BLOCK_RE, (m) => m.replace(/[^\r\n]/g, ' '));
	const scriptComments = scanRhizomeScriptCommentSpansInRange(masked, 0, masked.length);
	if (scriptComments.length > 0) masked = maskSpanRangesToSpaces(masked, scriptComments);

	LIQUID_EXPR_DELIMITER_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = LIQUID_EXPR_DELIMITER_RE.exec(masked)) !== null) {
		const isOutput = match[1] !== undefined;
		const body = (isOutput ? match[1] : match[2]) ?? '';
		const openLen =
			masked.startsWith('{{-', match.index) || masked.startsWith('{%-', match.index) ? 3 : 2;
		const bodyStartOffset = match.index + openLen;
		const scanned = scanExpressionAtImportAndExport(body);

		for (const expHit of scanned.exports) {
			pushDiag(
				env,
				fileSource,
				currentFile,
				bodyStartOffset + expHit.startOffset,
				bodyStartOffset + expHit.endOffset,
				"'@export' is not a valid expression namespace; use top-level '{% export <Expr> [as <ExportPath>] %}' to publish values.",
				"Use '{% export <Expr> as <ExportPath> %}' at the top level of the codeblock, or '@import.<ExportPath>' to read an exported value.",
			);
		}
		for (const impHit of scanned.imports) {
			const check = validateExportPath(impHit.segments, 'import');
			if (!check.ok) {
				pushDiag(
					env,
					fileSource,
					currentFile,
					bodyStartOffset + impHit.pathStartOffset,
					bodyStartOffset + impHit.pathEndOffset,
					check.issue ?? `Invalid import path '${impHit.rawPath}'.`,
					check.hint,
					check.suggestedCanonicalPath,
				);
			}
		}
	}
}
