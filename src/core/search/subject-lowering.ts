import type { CstElement, CstNode, IToken } from 'chevrotain';
import {
	FILE_LEGACY_FIELD_HINTS,
	isFileScalarFieldName,
	isObjectCollectionName,
	isStringCollectionName,
	OBJECT_COLLECTION_SCHEMAS,
	type ObjectCollectionName,
} from './collection-schema';
import { isClassifierSegment, parseDotSegments, unwrapClassifierSegment } from './literals';
import {
	getSystemScopeForPropertyKey,
	type QuerySubjectAST,
	type SearchDiagnostic,
	type SourceSpan,
} from './types';

export type SubjectUsageRole = 'standalone' | 'lhs_tail' | 'scalar_operand';

const SINGULAR_COLLECTION_HINTS: Readonly<Record<string, string>> = Object.freeze({
	tag: 'tags',
	alias: 'aliases',
	cssclass: 'cssclasses',
	heading: 'headings',
	task: 'tasks',
	link: 'links',
	embed: 'embeds',
	block: 'blocks',
	backlink: 'backlinks',
	property: 'properties',
});

export function asCstNodes(elems: CstElement[] | undefined): CstNode[] {
	return (elems ?? []) as CstNode[];
}

export function asCstTokens(elems: CstElement[] | undefined): IToken[] {
	return (elems ?? []) as IToken[];
}

export function endOfInputSpan(input: string): SourceSpan {
	let line = 1;
	let col = 1;
	for (let i = 0; i < input.length; i++) {
		if (input[i] === '\n') {
			line++;
			col = 1;
		} else {
			col++;
		}
	}
	return {
		startOffset: input.length,
		endOffset: input.length,
		startLine: line,
		startColumn: col,
	};
}

export function tokenToSpan(
	token: IToken | undefined,
	fallbackToken?: IToken,
	input = '',
): SourceSpan {
	const isValid = (t: IToken | undefined): t is IToken =>
		Boolean(t && Number.isSafeInteger(t.startOffset) && t.startOffset >= 0);
	const tok = isValid(token) ? token : isValid(fallbackToken) ? fallbackToken : undefined;
	if (!tok) return endOfInputSpan(input);
	const startOffset = tok.startOffset;
	const rawEnd =
		tok.endOffset !== undefined && Number.isSafeInteger(tok.endOffset) && tok.endOffset >= 0
			? tok.endOffset + 1
			: startOffset + tok.image.length;
	return {
		startOffset,
		endOffset: Math.max(startOffset, rawEnd),
		startLine:
			tok.startLine !== undefined && Number.isSafeInteger(tok.startLine) && tok.startLine >= 1
				? tok.startLine
				: 1,
		startColumn:
			tok.startColumn !== undefined &&
			Number.isSafeInteger(tok.startColumn) &&
			tok.startColumn >= 1
				? tok.startColumn
				: 1,
	};
}

export function mergeSpans(start: SourceSpan, end: SourceSpan): SourceSpan {
	return {
		startOffset: start.startOffset,
		endOffset: end.endOffset,
		startLine: start.startLine,
		startColumn: start.startColumn,
	};
}

function checkSystemPropertyKey(
	rawKey: string,
	span: SourceSpan,
	diagnostics: SearchDiagnostic[],
): void {
	const sys = getSystemScopeForPropertyKey(rawKey);
	if (sys !== undefined) {
		const replacement =
			sys === 'tag'
				? '"#tag" (hierarchical) or "tags == ..."'
				: `"${sys} == ..." or "${sys} contains ..."`;
		diagnostics.push({
			code: 'ERROR_UNKNOWN_FIELD',
			severity: 'error',
			issue: `Frontmatter "${rawKey}" is normalized onto the document root rather than "properties".`,
			hint: `Use ${replacement} without a leading "." or "properties.".`,
			span,
		});
	}
}

export function lowerSubjectNode(
	subjNode: CstNode,
	role: SubjectUsageRole,
	activeCollection: ObjectCollectionName | null,
	diagnostics: SearchDiagnostic[],
): { subject: QuerySubjectAST; span: SourceSpan } {
	const ch = subjNode.children;

	const dotSelTok = asCstTokens(ch.DotSelector)[0];
	if (dotSelTok) {
		const span = tokenToSpan(dotSelTok);
		if (activeCollection !== null) {
			diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: `Leading-dot property selector "${dotSelTok.image}" is not valid inside "${activeCollection} { ... }".`,
				hint: `Reference sub-fields of "${activeCollection}" directly without a leading "." (e.g. "${Object.keys(OBJECT_COLLECTION_SCHEMAS[activeCollection])[0]}").`,
				span,
			});
		}
		const parsed = parseDotSegments(dotSelTok.image, dotSelTok.image, {
			requireNonEmpty: true,
			bareErrorIssue: 'Empty "." property selector.',
			bareErrorHint: 'Specify a property name after "." (e.g. ".status").',
			trailingDotHint: 'Specify a property name after "." (e.g. ".status").',
		});
		if (!parsed.ok) {
			diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: parsed.issue,
				hint: parsed.hint,
				span,
			});
			return {
				subject: { kind: 'property', key: '', rawKey: '', explicitNamespace: false, span },
				span,
			};
		}
		if (parsed.segments.length > 1) {
			const withoutDot = dotSelTok.image.slice(1);
			diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: `Multi-segment leading-dot path "${dotSelTok.image}" is not valid.`,
				hint: `Use "${withoutDot}" without a leading "." for document fields, or '."${withoutDot}"' for a literal property name containing a dot.`,
				span,
			});
		}
		const first = parsed.segments[0] ?? '';
		if (isClassifierSegment(first)) {
			return {
				subject: {
					kind: 'classifier',
					rawClassifier: unwrapClassifierSegment(first),
					explicitNamespace: false,
					span,
				},
				span,
			};
		}
		checkSystemPropertyKey(first, span, diagnostics);
		return {
			subject: {
				kind: 'property',
				key: first.trim().toLowerCase(),
				rawKey: first,
				explicitNamespace: false,
				span,
			},
			span,
		};
	}

	const dottedTok = asCstTokens(ch.DottedPath)[0];
	if (dottedTok) {
		const span = tokenToSpan(dottedTok);
		const raw = dottedTok.image;
		const dotIdx = raw.indexOf('.');
		const head = raw.slice(0, dotIdx);
		const rest = raw.slice(dotIdx);
		if (activeCollection !== null) {
			diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: `Dotted path "${raw}" is not valid inside "${activeCollection} { ... }".`,
				hint: `Reference sub-fields of "${activeCollection}" directly inside "{ ... }".`,
				span,
			});
		}
		const parsed = parseDotSegments(rest, raw, {
			requireNonEmpty: true,
			bareErrorIssue: `Invalid field path "${raw}".`,
			bareErrorHint: `Specify a field name after "${head}."`,
			trailingDotHint: `Specify a field name after "${head}."`,
		});
		if (!parsed.ok) {
			diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: parsed.issue,
				hint: parsed.hint,
				span,
			});
			return {
				subject: { kind: 'property', key: '', rawKey: '', explicitNamespace: true, span },
				span,
			};
		}
		const seg0 = parsed.segments[0] ?? '';
		if (parsed.segments.length > 1) {
			diagnostics.push({
				code: 'ERROR_UNKNOWN_FIELD',
				severity: 'error',
				issue: `Nested path "${raw}" has too many segments.`,
				hint: null,
				span,
			});
		}
		if (head === 'properties') {
			if (isClassifierSegment(seg0)) {
				return {
					subject: {
						kind: 'classifier',
						rawClassifier: unwrapClassifierSegment(seg0),
						explicitNamespace: true,
						span,
					},
					span,
				};
			}
			checkSystemPropertyKey(seg0, span, diagnostics);
			return {
				subject: {
					kind: 'property',
					key: seg0.trim().toLowerCase(),
					rawKey: seg0,
					explicitNamespace: true,
					span,
				},
				span,
			};
		}
		if (head === 'file') {
			if (isFileScalarFieldName(seg0)) {
				return { subject: { kind: 'file_field', field: seg0, rawPath: raw, span }, span };
			}
			const legacyReplacement = FILE_LEGACY_FIELD_HINTS[seg0.toLowerCase()];
			diagnostics.push({
				code: 'ERROR_UNKNOWN_FIELD',
				severity: 'error',
				issue: `Unknown file metadata field "${raw}".`,
				hint: legacyReplacement
					? `Use "file.${legacyReplacement}" instead of "${raw}".`
					: 'Supported file fields: file.path, file.parent, file.name, file.basename, file.extension, file.created, file.modified, file.size.',
				span,
			});
			return { subject: { kind: 'file_field', field: 'path', rawPath: raw, span }, span };
		}
		if (isObjectCollectionName(head)) {
			const schema = OBJECT_COLLECTION_SCHEMAS[head];
			if (Object.prototype.hasOwnProperty.call(schema, seg0)) {
				return {
					subject: {
						kind: 'collection_field',
						collection: head,
						field: seg0,
						rawPath: raw,
						span,
					},
					span,
				};
			}
			diagnostics.push({
				code: 'ERROR_UNKNOWN_FIELD',
				severity: 'error',
				issue: `Unknown "${head}" sub-field "${seg0}" in "${raw}".`,
				hint: `Supported "${head}" fields: ${Object.keys(schema).join(', ')}.`,
				span,
			});
			return {
				subject: {
					kind: 'collection_field',
					collection: head,
					field: Object.keys(schema)[0]!,
					rawPath: raw,
					span,
				},
				span,
			};
		}
		const pluralHint = SINGULAR_COLLECTION_HINTS[head.toLowerCase()];
		diagnostics.push({
			code: 'ERROR_UNKNOWN_FIELD',
			severity: 'error',
			issue: `Unknown namespace "${head}" in "${raw}".`,
			hint: pluralHint
				? `Did you mean "${pluralHint}.${seg0}"?`
				: head.toLowerCase() === 'file'
					? `Use lowercase "file.${seg0}".`
					: `Prefix user properties with "." or "properties." (e.g. 'properties."${raw}"').`,
			span,
		});
		return {
			subject: {
				kind: 'property',
				key: raw.toLowerCase(),
				rawKey: raw,
				explicitNamespace: false,
				span,
			},
			span,
		};
	}

	const idTok = asCstTokens(ch.Identifier)[0]!;
	const span = tokenToSpan(idTok);
	const name = idTok.image;

	if (activeCollection !== null) {
		const schema = OBJECT_COLLECTION_SCHEMAS[activeCollection];
		if (Object.prototype.hasOwnProperty.call(schema, name)) {
			return { subject: { kind: 'item_field', field: name, span }, span };
		}
		diagnostics.push({
			code: role === 'scalar_operand' ? 'SYNTAX_ERROR' : 'ERROR_UNKNOWN_FIELD',
			severity: 'error',
			issue: `Unknown sub-field "${name}" inside "${activeCollection} { ... }".`,
			hint:
				role === 'scalar_operand'
					? `Wrap string literals in quotes (e.g. "${name}"), or use a "${activeCollection}" field: ${Object.keys(schema).join(', ')}.`
					: `Supported "${activeCollection}" fields: ${Object.keys(schema).join(', ')}.`,
			span,
		});
		return { subject: { kind: 'item_field', field: name, span }, span };
	}

	if (isStringCollectionName(name)) {
		return { subject: { kind: 'string_collection', collection: name, span }, span };
	}
	if (isObjectCollectionName(name)) {
		return { subject: { kind: 'object_collection', collection: name, span }, span };
	}

	const plural = SINGULAR_COLLECTION_HINTS[name.toLowerCase()];
	if (role === 'standalone') {
		diagnostics.push({
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: `Bare word "${name}" is not a valid query filter.`,
			hint: plural
				? `Did you mean "${plural}"? Otherwise use 'search("${name}")' for prose, ".${name}" for a property, or "#${name}" for a tag.`
				: `Use 'search("${name}")' for prose search, ".${name}" for a property, or "#${name}" for a tag.`,
			span,
		});
	} else if (role === 'scalar_operand') {
		diagnostics.push({
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: `Unquoted text "${name}" is not valid as an expression operand.`,
			hint: `Wrap string literals in quotes (e.g. "${name}"), or prefix property names with "." (e.g. ".${name}").`,
			span,
		});
	} else {
		diagnostics.push({
			code: 'ERROR_UNKNOWN_FIELD',
			severity: 'error',
			issue: `Unknown document field "${name}".`,
			hint: plural
				? `Did you mean "${plural}"? Otherwise prefix user properties with "." (e.g. ".${name}").`
				: `Prefix user properties with "." (e.g. ".${name}") or "properties.${name}".`,
			span,
		});
	}
	return {
		subject: {
			kind: 'property',
			key: name.toLowerCase(),
			rawKey: name,
			explicitNamespace: false,
			span,
		},
		span,
	};
}
