import type { CstElement, CstNode, IToken } from 'chevrotain';
import { parseSearchQueryPhrase } from '../scanner/prose-stopwords';
import {
	FILE_LEGACY_FIELD_HINTS,
	isFileScalarFieldName,
	isObjectCollectionName,
	isStringCollectionName,
	OBJECT_COLLECTION_SCHEMAS,
	type ObjectCollectionName,
} from './collection-schema';
import { isEpistemicStateKeyword } from './epistemic-4vl';
import { isGraphScopeCanonicalName, parseGraphArrow } from './graph-dag';
import {
	decodeQueryReference,
	decodeQuotedString,
	decodeRegexLiteral,
	decodeThisReference,
	decodeWikiLinkValue,
	isClassifierSegment,
	parseDotSegments,
	unwrapClassifierSegment,
} from './literals';
import {
	getSystemScopeForPropertyKey,
	type GraphTargetAST,
	type PredicateNode,
	type QueryComparisonOperator,
	type QueryRhsOperandAST,
	type QuerySubjectAST,
	type SearchAST,
	type SearchDiagnostic,
	type SearchProseItemAST,
	type SourceSpan,
} from './types';

export interface LoweredQueryResult {
	readonly ast: SearchAST;
	readonly diagnostics: SearchDiagnostic[];
	readonly invalidPredicateNodes: ReadonlySet<PredicateNode>;
}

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

function asNodes(elems: CstElement[] | undefined): CstNode[] {
	return (elems ?? []) as CstNode[];
}

function asTokens(elems: CstElement[] | undefined): IToken[] {
	return (elems ?? []) as IToken[];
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

/**
 * Lowers a Chevrotain `query` CST into a `SearchAST` and collects lowering-time diagnostics.
 */
export function lowerQueryCst(cst: CstNode): LoweredQueryResult {
	const diagnostics: SearchDiagnostic[] = [];
	const invalidPredicateNodes = new Set<PredicateNode>();
	let activeCollection: ObjectCollectionName | null = null;

	function lowerSubquery(
		subNode: CstNode,
		collectionCtx: ObjectCollectionName | null,
	): { ast: SearchAST; span: SourceSpan } {
		const lbrace = asTokens(subNode.children.LBrace)[0]!;
		const rbrace = asTokens(subNode.children.RBrace)[0]!;
		const span = mergeSpans(tokenToSpan(lbrace), tokenToSpan(rbrace));
		const prevCtx = activeCollection;
		activeCollection = collectionCtx;
		try {
			const innerOr = asNodes(subNode.children.orExpression)[0];
			const ast: SearchAST = innerOr ? lowerOrExpression(innerOr) : { type: 'MATCH_ALL' };
			return { ast, span };
		} finally {
			activeCollection = prevCtx;
		}
	}

	function lowerGraphTarget(gtNode: CstNode): { target: GraphTargetAST; span: SourceSpan } {
		const subNode = asNodes(gtNode.children.subquery)[0];
		if (subNode) {
			const lowered = lowerSubquery(subNode, null);
			return {
				target: { kind: 'subquery', ast: lowered.ast, span: lowered.span },
				span: lowered.span,
			};
		}
		const queryTok = asTokens(gtNode.children.QueryReference)[0];
		if (queryTok) {
			const span = tokenToSpan(queryTok);
			const decoded = decodeQueryReference(queryTok.image);
			if (!decoded.ok) {
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: decoded.issue,
					hint: decoded.hint,
					span,
				});
				return {
					target: { kind: 'query_ref', raw: queryTok.image, queryName: '', span },
					span,
				};
			}
			if (decoded.segments.length > 0) {
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: `Graph target "${queryTok.image}" must reference "@query.${decoded.queryName}" without a field path.`,
					hint: `Use "@query.${decoded.queryName}" to traverse links to matched notes.`,
					span,
				});
			}
			return {
				target: {
					kind: 'query_ref',
					raw: queryTok.image,
					queryName: decoded.queryName,
					span,
				},
				span,
			};
		}

		const thisTok = asTokens(gtNode.children.ThisReference)[0]!;
		const span = tokenToSpan(thisTok);
		if (thisTok.image !== '@this') {
			diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: `Graph target "${thisTok.image}" must be bare "@this" without a field path.`,
				hint: 'Use "@this" to traverse links to the hosting note.',
				span,
			});
		}
		return { target: { kind: 'this_ref', raw: thisTok.image, span }, span };
	}

	function lowerRhsOperand(rhsNode: CstNode): { rhs: QueryRhsOperandAST; span: SourceSpan } {
		const ch = rhsNode.children;
		const nullTok = asTokens(ch.NullKw)[0];
		if (nullTok) {
			const span = tokenToSpan(nullTok);
			return { rhs: { kind: 'null', span }, span };
		}
		const boolTok = asTokens(ch.BooleanLiteral)[0];
		if (boolTok) {
			const span = tokenToSpan(boolTok);
			return {
				rhs: { kind: 'boolean', value: boolTok.image === 'true', raw: boolTok.image, span },
				span,
			};
		}
		const numTok = asTokens(ch.NumberLiteral)[0];
		if (numTok) {
			const span = tokenToSpan(numTok);
			const val = Number(numTok.image);
			if (!Number.isFinite(val)) {
				diagnostics.push({
					code: 'ERROR_TYPE_MISMATCH',
					severity: 'error',
					issue: `Numeric literal "${numTok.image}" is out of range.`,
					hint: null,
					span,
				});
			}
			return {
				rhs: {
					kind: 'number',
					value: Number.isFinite(val) ? val : 0,
					raw: numTok.image,
					span,
				},
				span,
			};
		}
		const dtTok = asTokens(ch.DateTimeLiteral)[0];
		if (dtTok) {
			const span = tokenToSpan(dtTok);
			return { rhs: { kind: 'temporal', raw: dtTok.image, span }, span };
		}
		const strTok = asTokens(ch.QuotedString)[0];
		if (strTok) {
			const span = tokenToSpan(strTok);
			return {
				rhs: {
					kind: 'string',
					value: decodeQuotedString(strTok.image),
					quoted: true,
					raw: strTok.image,
					span,
				},
				span,
			};
		}
		const rxTok = asTokens(ch.RegexLiteral)[0];
		if (rxTok) {
			const span = tokenToSpan(rxTok);
			const { pattern, flags } = decodeRegexLiteral(rxTok.image);
			return { rhs: { kind: 'regex', pattern, flags, raw: rxTok.image, span }, span };
		}
		const wikiTok = asTokens(ch.WikiLinkValue)[0];
		if (wikiTok) {
			const span = tokenToSpan(wikiTok);
			const target = decodeWikiLinkValue(wikiTok.image);
			if (target.length === 0) {
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: 'Wikilink value cannot have an empty target.',
					hint: null,
					span,
				});
			} else {
				diagnostics.push({
					code: 'HINT_WIKILINK_BRACKETS_IN_SCOPE',
					severity: 'hint',
					issue: 'Wikilink brackets "[[...]]" are not needed.',
					hint: 'Stripped "[[...]]" automatically.',
					span,
				});
			}
			return {
				rhs: { kind: 'string', value: target, quoted: true, raw: wikiTok.image, span },
				span,
			};
		}
		const thisTok = asTokens(ch.ThisReference)[0];
		if (thisTok) {
			const span = tokenToSpan(thisTok);
			const decoded = decodeThisReference(thisTok.image);
			if (!decoded.ok) {
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: decoded.issue,
					hint: decoded.hint,
					span,
				});
				return { rhs: { kind: 'this', raw: thisTok.image, segments: [], span }, span };
			}
			return {
				rhs: { kind: 'this', raw: thisTok.image, segments: decoded.segments, span },
				span,
			};
		}
		const queryTok = asTokens(ch.QueryReference)[0];
		if (queryTok) {
			const span = tokenToSpan(queryTok);
			const decoded = decodeQueryReference(queryTok.image);
			if (!decoded.ok) {
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: decoded.issue,
					hint: decoded.hint,
					span,
				});
				return {
					rhs: { kind: 'query', raw: queryTok.image, queryName: '', segments: [], span },
					span,
				};
			}
			if (decoded.segments.length === 0) {
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: `Query reference "${queryTok.image}" requires a field path when used as a scalar value (e.g. "${queryTok.image}.file.basename").`,
					hint: `Specify a field path such as "${queryTok.image}.file.basename", or use a graph arrow ("links -> ${queryTok.image}").`,
					span,
				});
			}
			return {
				rhs: {
					kind: 'query',
					raw: queryTok.image,
					queryName: decoded.queryName,
					segments: decoded.segments,
					span,
				},
				span,
			};
		}

		const identTok = asTokens(ch.unquotedIdent)[0]!;
		const span = tokenToSpan(identTok);
		if (identTok.image === 'nil') {
			diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: '"nil" is not supported in Rhizome.',
				hint: 'Use "null" instead of "nil".',
				span,
			});
			return { rhs: { kind: 'null', span }, span };
		}
		diagnostics.push({
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: `Unquoted text "${identTok.image}" is not valid as a comparison value.`,
			hint: `Wrap string literals in quotes (e.g. "${identTok.image}").`,
			span,
		});
		return {
			rhs: {
				kind: 'string',
				value: identTok.image,
				quoted: true,
				raw: identTok.image,
				span,
			},
			span,
		};
	}

	function lowerSubject(
		subjNode: CstNode,
		hasPredicateTail: boolean,
	): { subject: QuerySubjectAST; span: SourceSpan } {
		const ch = subjNode.children;
		const dotSelTok = asTokens(ch.DotSelector)[0];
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
					subject: {
						kind: 'property',
						key: '',
						rawKey: '',
						explicitNamespace: false,
						span,
					},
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

		const dottedTok = asTokens(ch.DottedPath)[0];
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
					subject: {
						kind: 'property',
						key: '',
						rawKey: '',
						explicitNamespace: true,
						span,
					},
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
					return {
						subject: { kind: 'file_field', field: seg0, rawPath: raw, span },
						span,
					};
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
				return {
					subject: { kind: 'file_field', field: 'path', rawPath: raw, span },
					span,
				};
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

		const idTok = asTokens(ch.Identifier)[0]!;
		const span = tokenToSpan(idTok);
		const name = idTok.image;

		if (activeCollection !== null) {
			const schema = OBJECT_COLLECTION_SCHEMAS[activeCollection];
			if (Object.prototype.hasOwnProperty.call(schema, name)) {
				return { subject: { kind: 'item_field', field: name, span }, span };
			}
			diagnostics.push({
				code: 'ERROR_UNKNOWN_FIELD',
				severity: 'error',
				issue: `Unknown sub-field "${name}" inside "${activeCollection} { ... }".`,
				hint: `Supported "${activeCollection}" fields: ${Object.keys(schema).join(', ')}.`,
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
		if (!hasPredicateTail) {
			diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: `Bare word "${name}" is not a valid query filter.`,
				hint: plural
					? `Did you mean "${plural}"? Otherwise use 'search("${name}")' for prose, ".${name}" for a property, or "#${name}" for a tag.`
					: `Use 'search("${name}")' for prose search, ".${name}" for a property, or "#${name}" for a tag.`,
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

	function lowerSearchClause(node: CstNode): SearchAST {
		const searchTok = asTokens(node.children.SearchKw)[0]!;
		const rparenTok = asTokens(node.children.RParen)[0]!;
		const span = mergeSpans(tokenToSpan(searchTok), tokenToSpan(rparenTok));

		if (activeCollection !== null) {
			diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: `"search(...)" cannot be used inside "${activeCollection} { ... }".`,
				hint: 'Place "search(...)" at the note level outside the collection block.',
				span,
			});
		}

		const argNodes = [...asNodes(node.children.firstArg), ...asNodes(node.children.restArgs)];

		const items: SearchProseItemAST[] = [];
		let near: number | null = null;
		let fuzzy: 0 | 1 | 2 = 0;
		let sawNear = false;
		let sawFuzzy = false;
		let sawKwarg = false;
		let phraseCount = 0;
		let totalParsedTokens = 0;
		let allTokensPrefix = true;

		for (const arg of argNodes) {
			const ach = arg.children;
			const kwNameTok = asTokens(ach.kwName)[0];
			if (kwNameTok) {
				sawKwarg = true;
				const kwValTok = asTokens(ach.kwNumber)[0] ?? asTokens(ach.kwInvalidVal)[0]!;
				const kwSpan = mergeSpans(tokenToSpan(kwNameTok), tokenToSpan(kwValTok));
				const kw = kwNameTok.image;
				const numVal = asTokens(ach.kwNumber)[0] ? Number(kwValTok.image) : NaN;

				if (kw === 'near') {
					if (sawNear) {
						diagnostics.push({
							code: 'SYNTAX_ERROR',
							severity: 'error',
							issue: 'Duplicate "near:" option in "search(...)".',
							hint: null,
							span: kwSpan,
						});
					}
					sawNear = true;
					if (!Number.isSafeInteger(numVal) || numVal < 1 || numVal > 65535) {
						diagnostics.push({
							code: 'SYNTAX_ERROR',
							severity: 'error',
							issue: `"near:" expects an integer >= 1 (got "${kwValTok.image}").`,
							hint: 'Use a positive word distance such as "near: 8".',
							span: kwSpan,
						});
					} else {
						near = numVal;
					}
				} else if (kw === 'fuzzy') {
					if (sawFuzzy) {
						diagnostics.push({
							code: 'SYNTAX_ERROR',
							severity: 'error',
							issue: 'Duplicate "fuzzy:" option in "search(...)".',
							hint: null,
							span: kwSpan,
						});
					}
					sawFuzzy = true;
					if (numVal !== 0 && numVal !== 1 && numVal !== 2) {
						diagnostics.push({
							code: 'SYNTAX_ERROR',
							severity: 'error',
							issue: `"fuzzy:" expects 0, 1, or 2 (got "${kwValTok.image}").`,
							hint: 'Use "fuzzy: 1" or "fuzzy: 2" for bounded Levenshtein typo tolerance.',
							span: kwSpan,
						});
					} else {
						fuzzy = numVal;
					}
				} else {
					diagnostics.push({
						code: 'SYNTAX_ERROR',
						severity: 'error',
						issue: `Unknown option "${kw}:" in "search(...)".`,
						hint: 'Supported options are "near: <PositiveInt>" and "fuzzy: <0 | 1 | 2>".',
						span: kwSpan,
					});
				}
				continue;
			}

			if (sawKwarg) {
				const posTok = (asTokens(ach.phrase)[0] ?? asTokens(ach.tag)[0])!;
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: 'Positional search items must appear before keyword options ("near:", "fuzzy:").',
					hint: null,
					span: tokenToSpan(posTok),
				});
			}

			const phraseTok = asTokens(ach.phrase)[0];
			if (phraseTok) {
				phraseCount++;
				const pSpan = tokenToSpan(phraseTok);
				const decoded = decodeQuotedString(phraseTok.image);
				const parsedPhrase = parseSearchQueryPhrase(decoded);

				for (const d of parsedPhrase.diagnostics) {
					if (d.kind === 'REDUNDANT_PREFIX_WILDCARD') {
						diagnostics.push({
							code: 'HINT_REDUNDANT_PREFIX_WILDCARD',
							severity: 'hint',
							issue: `Redundant "*" in "${d.rawFragment}" collapsed to "${d.collapsedStem}".`,
							hint: 'A single trailing "*" matches any prefix; also check for pasted Markdown "**bold**".',
							span: pSpan,
						});
					} else if (d.kind === 'LEADING_WILDCARD') {
						diagnostics.push({
							code: 'SYNTAX_ERROR',
							severity: 'error',
							issue: `Leading "*" wildcard in "${d.rawFragment}" is not supported.`,
							hint: 'Only trailing prefix wildcards (e.g. "stem*") are supported; if pasting Markdown "*italics*" or "**bold**", remove the asterisks.',
							span: pSpan,
						});
					} else if (d.kind === 'INTERIOR_WILDCARD') {
						diagnostics.push({
							code: 'SYNTAX_ERROR',
							severity: 'error',
							issue: `Interior "*" wildcard in "${d.rawFragment}" is not supported.`,
							hint: 'Move "*" to the end of a stem of 2+ characters (e.g. "consolidat*").',
							span: pSpan,
						});
					} else if (d.kind === 'SHORT_PREFIX_STEM') {
						diagnostics.push({
							code: 'SYNTAX_ERROR',
							severity: 'error',
							issue: `Prefix wildcard "${d.rawFragment}" requires at least 2 word characters before "*".`,
							hint: 'Provide at least 2 characters before "*" (e.g. "co*").',
							span: pSpan,
						});
					} else if (d.kind === 'LONG_PREFIX_STEM') {
						diagnostics.push({
							code: 'SYNTAX_ERROR',
							severity: 'error',
							issue: `Prefix stem "${d.rawFragment}" exceeds the 32-character token limit.`,
							hint: 'Shorten the prefix stem to 32 characters or fewer.',
							span: pSpan,
						});
					} else if (d.kind === 'EMPTY_PHRASE') {
						diagnostics.push({
							code: 'SYNTAX_ERROR',
							severity: 'error',
							issue: 'Search string in "search(...)" cannot be empty.',
							hint: 'Provide at least one search word inside quotes.',
							span: pSpan,
						});
					}
				}

				for (const tok of parsedPhrase.tokens) {
					totalParsedTokens++;
					if (!tok.prefix) allTokensPrefix = false;
				}
				items.push({ kind: 'phrase', value: decoded, raw: phraseTok.image, span: pSpan });
				continue;
			}

			const tagTok = asTokens(ach.tag)[0]!;
			const tSpan = tokenToSpan(tagTok);
			items.push({
				kind: 'tag',
				tag: tagTok.image.slice(1).toLowerCase(),
				raw: tagTok.image,
				span: tSpan,
			});
		}

		if (phraseCount === 0) {
			diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: '"search(...)" requires at least one quoted search string.',
				hint: 'Add a quoted word or phrase, e.g. \'search("synaptic plasticity")\'.',
				span,
			});
		} else if (fuzzy > 0 && totalParsedTokens > 0 && allTokensPrefix) {
			diagnostics.push({
				code: 'WARN_FUZZY_ON_PREFIX_ONLY',
				severity: 'warning',
				issue: `"fuzzy: ${fuzzy}" has no effect because all prose search terms use trailing "*" prefix wildcards.`,
				hint: 'Remove "fuzzy:" or remove trailing "*" to enable Levenshtein typo matching on whole words.',
				span,
			});
		}

		return { type: 'SEARCH_PROSE', items, near, fuzzy, span };
	}

	function lowerSubjectClause(node: CstNode): SearchAST {
		const ch = node.children;
		const diagBefore = diagnostics.length;
		const graphArrowTok = asTokens(ch.GraphArrow)[0];
		const collBlockNode = asNodes(ch.collectionBlock)[0];
		const epistemicNode = asNodes(ch.epistemicTail)[0];
		const compNode = asNodes(ch.comparisonTail)[0];
		const hasTail = Boolean(graphArrowTok || collBlockNode || epistemicNode || compNode);

		const loweredSubj = lowerSubject(asNodes(ch.subject)[0]!, hasTail);
		const subj = loweredSubj.subject;

		if (graphArrowTok) {
			const parsedArrow = parseGraphArrow(graphArrowTok.image);
			if (!parsedArrow.ok) {
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: parsedArrow.issue,
					hint: parsedArrow.hint,
					span: tokenToSpan(graphArrowTok),
				});
			}
			const gt = lowerGraphTarget(asNodes(ch.graphTarget)[0]!);
			const span = mergeSpans(loweredSubj.span, gt.span);

			if (activeCollection !== null) {
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: `Graph arrow "${graphArrowTok.image}" is not valid inside "${activeCollection} { ... }".`,
					hint: 'Move graph traversal to the note level.',
					span,
				});
			}

			if (subj.kind === 'object_collection' && isGraphScopeCanonicalName(subj.collection)) {
				return {
					type: 'SCOPE_GRAPH_FILTER',
					scope: subj.collection,
					rawScope: subj.collection,
					direction: parsedArrow.direction,
					hops: parsedArrow.hops,
					target: gt.target,
					span,
				};
			}

			if (subj.kind === 'property') {
				return {
					type: 'PROPERTY_GRAPH_FILTER',
					selector: { kind: 'key', key: subj.key, rawKey: subj.rawKey },
					direction: parsedArrow.direction,
					hops: parsedArrow.hops,
					target: gt.target,
					span,
				};
			}

			if (subj.kind === 'classifier') {
				return {
					type: 'PROPERTY_GRAPH_FILTER',
					selector: { kind: 'classifier', rawClassifier: subj.rawClassifier },
					direction: parsedArrow.direction,
					hops: parsedArrow.hops,
					target: gt.target,
					span,
				};
			}

			diagnostics.push({
				code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
				severity: 'error',
				issue: `Graph arrow "${graphArrowTok.image}" applies only to "links", "embeds", "backlinks", or property selectors (".prop", ".(Classifier)").`,
				hint: null,
				span,
			});
			return {
				type: 'SCOPE_GRAPH_FILTER',
				scope: 'links',
				rawScope: 'links',
				direction: parsedArrow.direction,
				hops: parsedArrow.hops,
				target: gt.target,
				span,
			};
		}

		if (collBlockNode) {
			if (subj.kind !== 'object_collection') {
				const rawSubSpan = loweredSubj.span;
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: 'Correlated "{ ... }" blocks apply only to object collections (headings, tasks, links, embeds, blocks, backlinks).',
					hint: 'Use "->" before "{ ... }" for property/link graph traversal, or use an object collection such as "tasks { status == \\"open\\" }".',
					span: rawSubSpan,
				});
				const dummy = lowerSubquery(collBlockNode, null);
				return {
					type: 'COLLECTION_BLOCK',
					collection: 'tasks',
					rawCollection: 'tasks',
					filter: dummy.ast,
					span: mergeSpans(rawSubSpan, dummy.span),
				};
			}
			const loweredBlock = lowerSubquery(collBlockNode, subj.collection);
			return {
				type: 'COLLECTION_BLOCK',
				collection: subj.collection,
				rawCollection: subj.collection,
				filter: loweredBlock.ast,
				span: mergeSpans(loweredSubj.span, loweredBlock.span),
			};
		}

		if (epistemicNode) {
			const ech = epistemicNode.children;
			const negated = asTokens(ech.Not).length > 0;
			const nullTok = asTokens(ech.NullKw)[0];
			const wordTok = asTokens(ech.stateWord)[0];
			const endTok = (nullTok ?? wordTok)!;
			const span = mergeSpans(loweredSubj.span, tokenToSpan(endTok));

			let stateKw = nullTok ? 'null' : wordTok!.image;
			if (stateKw === 'nil') {
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: '"nil" is not supported in Rhizome.',
					hint: `Use "is ${negated ? 'not ' : ''}null" instead.`,
					span: tokenToSpan(endTok),
				});
				stateKw = 'null';
			} else if (!isEpistemicStateKeyword(stateKw)) {
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: `Unknown epistemic check "is ${negated ? 'not ' : ''}${stateKw}".`,
					hint: 'Supported epistemic checks: is [not] null, present, missing, valid, invalid.',
					span: tokenToSpan(endTok),
				});
				stateKw = 'null';
			}

			const predNode: PredicateNode = {
				type: 'PREDICATE',
				subject: subj,
				predicate: {
					kind: 'epistemic',
					state: isEpistemicStateKeyword(stateKw) ? stateKw : 'null',
					negated,
				},
				span,
			};
			if (diagnostics.length > diagBefore) invalidPredicateNodes.add(predNode);
			return predNode;
		}

		if (compNode) {
			const cch = compNode.children;
			const opTok = (asTokens(cch.CompOp)[0] ??
				asTokens(cch.ContainsKw)[0] ??
				asTokens(cch.MatchesKw)[0])!;
			const operator = opTok.image as QueryComparisonOperator;
			const loweredRhs = lowerRhsOperand(asNodes(cch.rhsOperand)[0]!);
			const span = mergeSpans(loweredSubj.span, loweredRhs.span);

			if (subj.kind === 'object_collection') {
				const fields = Object.keys(OBJECT_COLLECTION_SCHEMAS[subj.collection]);
				diagnostics.push({
					code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
					severity: 'error',
					issue: `Object collection "${subj.collection}" cannot be compared directly with "${operator}".`,
					hint: `Specify a sub-field such as "${subj.collection}.${fields[0]} ${operator} ..." or use "${subj.collection} { ... }" or "${subj.collection} is not null".`,
					span,
				});
			}

			const predNode: PredicateNode = {
				type: 'PREDICATE',
				subject: subj,
				predicate: { kind: 'compare', operator, rhs: loweredRhs.rhs },
				span,
			};
			if (diagnostics.length > diagBefore) invalidPredicateNodes.add(predNode);
			return predNode;
		}

		const predNode: PredicateNode = {
			type: 'PREDICATE',
			subject: subj,
			predicate: { kind: 'bare' },
			span: loweredSubj.span,
		};
		if (diagnostics.length > diagBefore) invalidPredicateNodes.add(predNode);
		return predNode;
	}

	function lowerPrimary(node: CstNode): SearchAST {
		const ch = node.children;
		const paren = asNodes(ch.parenthesized)[0];
		if (paren) {
			const lparen = asTokens(paren.children.LParen)[0]!;
			const rparen = asTokens(paren.children.RParen)[0]!;
			const span = mergeSpans(tokenToSpan(lparen), tokenToSpan(rparen));
			const inner = lowerOrExpression(asNodes(paren.children.orExpression)[0]!);
			if (inner.type === 'MATCH_ALL') return inner;
			if (inner.type === 'LOGICAL') return { ...inner, parenthesized: true, span };
			return { ...inner, span };
		}

		const tagShort = asNodes(ch.tagShorthand)[0];
		if (tagShort) {
			const tagTok = asTokens(tagShort.children.TagLiteral)[0]!;
			const span = tokenToSpan(tagTok);
			if (activeCollection !== null && activeCollection !== 'tasks') {
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: `Tag shorthand "${tagTok.image}" is not valid inside "${activeCollection} { ... }".`,
					hint: 'Only note-level queries and "tasks { ... }" blocks support "#tag" filters.',
					span,
				});
			}
			return {
				type: 'TAG_FILTER',
				tag: tagTok.image.slice(1).toLowerCase(),
				rawTag: tagTok.image,
				span,
			};
		}

		const searchNode = asNodes(ch.searchClause)[0];
		if (searchNode) {
			return lowerSearchClause(searchNode);
		}

		return lowerSubjectClause(asNodes(ch.subjectClause)[0]!);
	}

	function lowerNotExpression(node: CstNode): SearchAST {
		const notTok = asTokens(node.children.Not)[0];
		if (notTok) {
			const child = lowerNotExpression(asNodes(node.children.operand)[0]!);
			const childSpan = 'span' in child && child.span ? child.span : tokenToSpan(notTok);
			return {
				type: 'NOT',
				child,
				span: mergeSpans(tokenToSpan(notTok), childSpan),
			};
		}
		return lowerPrimary(asNodes(node.children.primary)[0]!);
	}

	function lowerAndExpression(node: CstNode): SearchAST {
		const subNodes = [...asNodes(node.children.lhs), ...asNodes(node.children.rhs)];
		const andTokens = asTokens(node.children.And);
		const children = subNodes.map(lowerNotExpression);
		if (children.length === 1) return children[0]!;
		const first = children[0]!;
		const last = children[children.length - 1]!;
		const span =
			'span' in first && first.span && 'span' in last && last.span
				? mergeSpans(first.span, last.span)
				: undefined;
		return {
			type: 'LOGICAL',
			operator: 'AND',
			implicit: andTokens.length < children.length - 1,
			children,
			...(span ? { span } : {}),
		};
	}

	function lowerOrExpression(node: CstNode): SearchAST {
		const subNodes = [...asNodes(node.children.lhs), ...asNodes(node.children.rhs)];
		const children = subNodes.map(lowerAndExpression);
		if (children.length === 1) return children[0]!;
		const first = children[0]!;
		const last = children[children.length - 1]!;
		const span =
			'span' in first && first.span && 'span' in last && last.span
				? mergeSpans(first.span, last.span)
				: undefined;
		return {
			type: 'LOGICAL',
			operator: 'OR',
			children,
			...(span ? { span } : {}),
		};
	}

	const rootOr = asNodes(cst.children.orExpression)[0];
	const ast: SearchAST = rootOr ? lowerOrExpression(rootOr) : { type: 'MATCH_ALL' };
	return { ast, diagnostics, invalidPredicateNodes };
}
