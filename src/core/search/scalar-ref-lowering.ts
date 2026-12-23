import type { IToken } from 'chevrotain';
import { validateExportPath } from './export-path-schema';
import { decodeImportReference } from './import-reference';
import { decodeQueryReference, decodeThisReference, decodeWikiLinkValue } from './literals';
import { offsetToSpan } from './parser-diagnostics';
import type { LoweredExprValue, ScalarLoweringContext } from './scalar-expr-lowering';
import { tokenToSpan } from './subject-lowering';

export function lowerWikiLinkAtom(wikiTok: IToken, ctx: ScalarLoweringContext): LoweredExprValue {
	const span = tokenToSpan(wikiTok);
	const target = decodeWikiLinkValue(wikiTok.image);
	if (target.length === 0) {
		ctx.diagnostics.push({
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: 'Wikilink value cannot have an empty target.',
			hint: null,
			span,
		});
	} else {
		ctx.diagnostics.push({
			code: 'HINT_WIKILINK_BRACKETS_IN_SCOPE',
			severity: 'hint',
			issue: 'Wikilink brackets "[[...]]" are not needed.',
			hint: 'Stripped "[[...]]" automatically.',
			span,
		});
	}
	return {
		form: 'scalar',
		expr: { kind: 'wikilink', target, raw: wikiTok.image, span },
		bareSubject: null,
		span,
	};
}

export function lowerThisRefAtom(thisTok: IToken, ctx: ScalarLoweringContext): LoweredExprValue {
	const span = tokenToSpan(thisTok);
	const decoded = decodeThisReference(thisTok.image);
	if (!decoded.ok) {
		ctx.diagnostics.push({
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: decoded.issue,
			hint: decoded.hint,
			span,
		});
		return {
			form: 'scalar',
			expr: { kind: 'this', raw: thisTok.image, segments: [], span },
			bareSubject: null,
			span,
		};
	}
	if (
		decoded.segments.length >= 2 &&
		decoded.segments[0]!.toLowerCase() === 'file' &&
		decoded.segments[1]!.toLowerCase() === 'order'
	) {
		ctx.diagnostics.push({
			code: 'ERROR_UNKNOWN_FIELD',
			severity: 'error',
			issue: `Unknown file metadata field "${thisTok.image}".`,
			hint: 'Use "this.file.nnOrder" instead of "this.file.order".',
			span,
		});
	}
	return {
		form: 'scalar',
		expr: { kind: 'this', raw: thisTok.image, segments: decoded.segments, span },
		bareSubject: null,
		span,
	};
}

export function lowerQueryRefAtom(queryTok: IToken, ctx: ScalarLoweringContext): LoweredExprValue {
	const span = tokenToSpan(queryTok);
	const decoded = decodeQueryReference(queryTok.image);
	if (!decoded.ok) {
		ctx.diagnostics.push({
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: decoded.issue,
			hint: decoded.hint,
			span,
		});
		return {
			form: 'scalar',
			expr: { kind: 'query', raw: queryTok.image, queryName: '', segments: [], span },
			bareSubject: null,
			span,
		};
	}
	if (decoded.segments.length === 0) {
		ctx.diagnostics.push({
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: `Query reference "${queryTok.image}" requires a field path when used as a scalar value (e.g. "${queryTok.image}.file.basename").`,
			hint: `Specify a field path such as "${queryTok.image}.file.basename", or use a graph arrow ("links -> ${queryTok.image}").`,
			span,
		});
	} else if (
		decoded.segments.length >= 2 &&
		decoded.segments[0]!.toLowerCase() === 'file' &&
		decoded.segments[1]!.toLowerCase() === 'order'
	) {
		ctx.diagnostics.push({
			code: 'ERROR_UNKNOWN_FIELD',
			severity: 'error',
			issue: `Unknown file metadata field "${queryTok.image}".`,
			hint: `Use "query.${decoded.queryName}.file.nnOrder" instead of "${queryTok.image}".`,
			span,
		});
	}
	return {
		form: 'scalar',
		expr: {
			kind: 'query',
			raw: queryTok.image,
			queryName: decoded.queryName,
			segments: decoded.segments,
			span,
		},
		bareSubject: null,
		span,
	};
}

export function lowerImportRefAtom(
	importTok: IToken,
	ctx: ScalarLoweringContext,
): LoweredExprValue {
	const span = tokenToSpan(importTok);
	const decoded = decodeImportReference(importTok.image);
	if (!decoded.ok) {
		ctx.diagnostics.push({
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: decoded.issue,
			hint: decoded.hint,
			span,
		});
		return {
			form: 'scalar',
			expr: { kind: 'import', raw: importTok.image, segments: [], span },
			bareSubject: null,
			span,
		};
	}

	const checked = validateExportPath(decoded.segments, 'import');
	if (!checked.ok) {
		const pathStart = importTok.startOffset + decoded.pathOffset;
		const pathLen = Math.max(1, importTok.image.length - decoded.pathOffset);
		const pathSpan = ctx.input.length > 0 ? offsetToSpan(ctx.input, pathStart, pathLen) : span;
		ctx.diagnostics.push({
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: checked.issue ?? `Invalid import path in "${importTok.image}".`,
			hint: checked.hint,
			span: pathSpan,
			...(checked.suggestedCanonicalPath
				? { suggestedCanonicalPath: checked.suggestedCanonicalPath }
				: {}),
		});
	}

	return {
		form: 'scalar',
		expr: {
			kind: 'import',
			raw: importTok.image,
			segments: decoded.segments,
			span,
		},
		bareSubject: null,
		span,
	};
}
