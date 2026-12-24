import type { IToken } from 'chevrotain';
import { isProseFieldName, lookupFileToProseFieldHint } from './collection-schema';
import { validateExportPath } from './export-path-schema';
import { decodeImportReference } from './import-reference';
import { decodeQueryReference, decodeThisReference, decodeWikiLinkValue } from './literals';
import { offsetToSpan } from './parser-diagnostics';
import type { LoweredExprValue, ScalarLoweringContext } from './scalar-expr-lowering';
import { tokenToSpan } from './subject-lowering';

function checkHostOrQueryProseAndFileHints(
	prefix: string,
	rawImage: string,
	segments: readonly string[],
	span: ReturnType<typeof tokenToSpan>,
	ctx: ScalarLoweringContext,
): void {
	if (segments.length === 0) return;
	const s0 = segments[0]!;
	if (s0.toLowerCase() === 'file' && segments.length >= 2) {
		const s1 = segments[1]!;
		if (s1.toLowerCase() === 'order') {
			ctx.diagnostics.push({
				code: 'ERROR_UNKNOWN_FIELD',
				severity: 'error',
				issue: `Unknown file metadata field "${rawImage}".`,
				hint: `Use "${prefix}.file.nnOrder" instead of "${rawImage}".`,
				span,
			});
			return;
		}
		const proseRedirect = lookupFileToProseFieldHint(s1);
		if (proseRedirect) {
			ctx.diagnostics.push({
				code: 'ERROR_UNKNOWN_FIELD',
				severity: 'error',
				issue: `Unknown file metadata field "${rawImage}".`,
				hint: `Use "${prefix}.prose.${proseRedirect}" instead of "${rawImage}".`,
				span,
			});
			return;
		}
	}
	if (s0 === 'prose') {
		if (segments.length === 1) {
			ctx.diagnostics.push({
				code: 'ERROR_UNKNOWN_FIELD',
				severity: 'error',
				issue: `"${rawImage}" requires a prose field name in queries.`,
				hint: `Use "${prefix}.prose.words", "${prefix}.prose.sentences", "${prefix}.prose.paragraphs", or "${prefix}.prose.sentenceWords".`,
				span,
			});
			return;
		}
		const s1 = segments[1]!;
		if (!isProseFieldName(s1) || segments.length > 2) {
			ctx.diagnostics.push({
				code: 'ERROR_UNKNOWN_FIELD',
				severity: 'error',
				issue: `Unknown prose field "${rawImage}".`,
				hint:
					s1 === 'paragraphSentences'
						? `"${prefix}.prose.paragraphSentences" is a nested object list for template shaping. In {% query %}, use "${prefix}.prose.words", "${prefix}.prose.sentences", "${prefix}.prose.paragraphs", or "${prefix}.prose.sentenceWords".`
						: `Supported query prose fields: ${prefix}.prose.words, ${prefix}.prose.sentences, ${prefix}.prose.paragraphs, ${prefix}.prose.sentenceWords.`,
				span,
			});
			return;
		}
	}
	if (s0 === 'mentions' && segments.length >= 2 && segments[1] !== 'path') {
		ctx.diagnostics.push({
			code: 'ERROR_UNKNOWN_FIELD',
			severity: 'error',
			issue: `Unknown "mentions" sub-field "${segments[1]!}" in "${rawImage}".`,
			hint: `Unlinked mentions only expose "${prefix}.mentions.path".`,
			span,
		});
	}
}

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
	checkHostOrQueryProseAndFileHints('this', thisTok.image, decoded.segments, span, ctx);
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
	} else {
		checkHostOrQueryProseAndFileHints(
			`query.${decoded.queryName}`,
			queryTok.image,
			decoded.segments,
			span,
			ctx,
		);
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
