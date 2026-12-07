import * as fc from 'fast-check';
import {
	FILE_SCALAR_FIELD_TYPES,
	MAX_QUERY_LENGTH,
	MAX_SYNTACTIC_DEPTH,
	resolveQueryPropertyType,
	type CollectionBlockNode,
	type DurationUnit,
	type EpistemicStateKeyword,
	type FileScalarFieldName,
	type NormalizedDocument,
	type ObsidianPropertyType,
	type PredicateNode,
	type PreparedQuery,
	type QueryComparisonOperator,
	type QueryRhsOperandAST,
	type QueryScalarExpr,
	type QuerySubjectAST,
	type ResolvedEngineConfig,
	type SearchAST,
	type SearchProseNode,
	type TagFilterNode,
} from '../../src/core/search';
import {
	documentInputArb,
	evaluationCaseArb,
	evaluatorConfig,
	evaluatorQuery,
	evaluatorVault,
} from './search-evaluator-documents';
import {
	printableTemporalLiteralArb,
	quotedValueArb,
	structuralRegexRhsArb,
} from './search-leaf-arbitraries';
import { computeSyntacticDepth, encodeDoubleQuoted, printAST } from './search-printer';

const epistemicKeywordArb: fc.Arbitrary<EpistemicStateKeyword> = fc.constantFrom(
	'null',
	'present',
	'missing',
	'valid',
	'invalid',
);

export const signedNumberArb: fc.Arbitrary<number> = fc.oneof(
	fc.integer({ min: -500, max: 500 }),
	fc.integer({ min: -1000, max: 1000 }).map((n) => n / 10),
);

function rhsForPropertyTypeArb(
	propType: ObsidianPropertyType,
	resolvedConfig: ResolvedEngineConfig,
	refMs: number,
): fc.Arbitrary<{ readonly operator: QueryComparisonOperator; readonly rhs: QueryRhsOperandAST }> {
	if (propType === 'checkbox') {
		return fc
			.tuple(fc.constantFrom<'==' | '!='>('==', '!='), fc.boolean())
			.map(([operator, value]) => ({
				operator,
				rhs: { kind: 'boolean', value, raw: String(value) },
			}));
	}
	if (propType === 'number') {
		return fc
			.tuple(
				fc.constantFrom<QueryComparisonOperator>('==', '!=', '<', '<=', '>', '>='),
				signedNumberArb,
			)
			.map(([operator, value]) => ({
				operator,
				rhs: {
					kind: 'number',
					value: value === 0 ? 0 : value,
					raw: String(value === 0 ? 0 : value),
				},
			}));
	}
	if (propType === 'date' || propType === 'datetime') {
		return fc
			.tuple(
				fc.constantFrom<QueryComparisonOperator>('==', '!=', '<', '<=', '>', '>='),
				printableTemporalLiteralArb(resolvedConfig, refMs),
			)
			.map(([operator, raw]) => ({
				operator,
				rhs: /^\d{4}$/.test(raw)
					? { kind: 'number', value: Number(raw), raw }
					: { kind: 'temporal', raw },
			}));
	}
	// text / multitext
	const strCompareArb = fc
		.tuple(
			fc.constantFrom<QueryComparisonOperator>('==', '!=', '<', '<=', '>', '>=', 'contains'),
			quotedValueArb,
		)
		.map(([operator, value]) => ({
			operator,
			rhs: {
				kind: 'string' as const,
				value,
				quoted: true as const,
				raw: encodeDoubleQuoted(value),
			},
		}));
	const regexCompareArb = structuralRegexRhsArb.map((rhs) => ({
		operator: 'matches' as const,
		rhs,
	}));
	const nullEqArb = fc.constantFrom<'==' | '!='>('==', '!=').map((operator) => ({
		operator,
		rhs: { kind: 'null' as const },
	}));
	return fc.oneof({ weight: 4, arbitrary: strCompareArb }, regexCompareArb, nullEqArb);
}

export const printableTagFilterArb: fc.Arbitrary<TagFilterNode> = fc
	.constantFrom('work', 'work/urgent', 'sprint', 'note', 'alpha')
	.map((tag) => ({ type: 'TAG_FILTER', tag, rawTag: `#${tag}` }));

export const printableSearchProseArb: fc.Arbitrary<SearchProseNode> = fc
	.tuple(
		fc.array(fc.constantFrom('synaptic plasticity', 'neuro*', 'action items', 'hippocampal'), {
			minLength: 1,
			maxLength: 2,
		}),
		fc.option(fc.constantFrom('work', 'sprint'), { nil: null }),
		fc.constantFrom<number | null>(null, 4, 8),
		fc.constantFrom<0 | 1 | 2>(0, 1, 2),
	)
	.map(([phrases, optTag, near, fuzzy]) => ({
		type: 'SEARCH_PROSE',
		items: [
			...phrases.map((v) => ({
				kind: 'phrase' as const,
				value: v,
				raw: encodeDoubleQuoted(v),
			})),
			...(optTag ? [{ kind: 'tag' as const, tag: optTag, raw: `#${optTag}` }] : []),
		],
		near,
		fuzzy,
	}));

export function printableClosedWorldAtomArb(
	resolvedConfig: ResolvedEngineConfig,
	refMs: number,
): fc.Arbitrary<SearchAST> {
	const fileFields = Object.keys(FILE_SCALAR_FIELD_TYPES) as FileScalarFieldName[];
	const filePredArb: fc.Arbitrary<PredicateNode> = fc
		.constantFrom(...fileFields)
		.chain((field) => {
			const propType = FILE_SCALAR_FIELD_TYPES[field];
			const subj: QuerySubjectAST = {
				kind: 'file_field',
				field,
				rawPath: `file.${field}`,
			};
			return fc.oneof(
				rhsForPropertyTypeArb(propType, resolvedConfig, refMs).map(
					({ operator, rhs }): PredicateNode => ({
						type: 'PREDICATE',
						predicate: {
							kind: 'compare',
							lhs: { kind: 'subject', subject: subj },
							operator,
							rhs,
						},
					}),
				),
				fc
					.tuple(epistemicKeywordArb, fc.boolean())
					.map(([state, negated]): PredicateNode => ({
						type: 'PREDICATE',
						predicate: { kind: 'epistemic', subject: subj, state, negated },
					})),
			);
		});

	const strCollArb: fc.Arbitrary<PredicateNode> = fc
		.constantFrom<'tags' | 'aliases' | 'cssclasses'>('tags', 'aliases', 'cssclasses')
		.chain((collection) => {
			const subj: QuerySubjectAST = { kind: 'string_collection', collection };
			return fc.oneof(
				fc.constant<PredicateNode>({
					type: 'PREDICATE',
					predicate: { kind: 'bare', subject: subj },
				}),
				rhsForPropertyTypeArb('multitext', resolvedConfig, refMs).map(
					({ operator, rhs }): PredicateNode => ({
						type: 'PREDICATE',
						predicate: {
							kind: 'compare',
							lhs: { kind: 'subject', subject: subj },
							operator,
							rhs,
						},
					}),
				),
			);
		});

	const collBlockArb: fc.Arbitrary<CollectionBlockNode> = fc.oneof(
		fc.constant<CollectionBlockNode>({
			type: 'COLLECTION_BLOCK',
			collection: 'headings',
			rawCollection: 'headings',
			filter: {
				type: 'PREDICATE',
				predicate: {
					kind: 'compare',
					lhs: { kind: 'subject', subject: { kind: 'item_field', field: 'level' } },
					operator: '<=',
					rhs: { kind: 'number', value: 3, raw: '3' },
				},
			},
		}),
		fc.constant<CollectionBlockNode>({
			type: 'COLLECTION_BLOCK',
			collection: 'tasks',
			rawCollection: 'tasks',
			filter: {
				type: 'PREDICATE',
				predicate: {
					kind: 'compare',
					lhs: { kind: 'subject', subject: { kind: 'item_field', field: 'status' } },
					operator: '==',
					rhs: { kind: 'string', value: 'open', quoted: true, raw: '"open"' },
				},
			},
		}),
	);

	return fc.oneof(printableTagFilterArb, filePredArb, strCollArb, collBlockArb);
}

export function printablePropertyPredicateArb(
	resolvedConfig: ResolvedEngineConfig,
	refMs: number,
): fc.Arbitrary<PredicateNode> {
	const propKeys = [
		...Object.keys(resolvedConfig.propertyTypes),
		'status',
		'category',
		'Due Date',
	];

	const keySubjArb: fc.Arbitrary<{ subject: QuerySubjectAST; propType: ObsidianPropertyType }> =
		fc.tuple(fc.constantFrom(...propKeys), fc.boolean()).map(([rawKey, explicitNamespace]) => {
			const key = rawKey.trim().toLowerCase();
			return {
				subject: { kind: 'property', key, rawKey: rawKey.trim(), explicitNamespace },
				propType: resolveQueryPropertyType(key, resolvedConfig.propertyTypes),
			};
		});

	const clsSubjArb: fc.Arbitrary<{ subject: QuerySubjectAST; propType: ObsidianPropertyType }> =
		fc
			.tuple(
				fc.constantFrom(
					{ raw: 'status > primary', type: 'text' as const },
					{ raw: 'score > (q1 | q2)', type: 'number' as const },
					{ raw: '(status | category)', type: 'text' as const },
				),
				fc.boolean(),
			)
			.map(([spec, explicitNamespace]) => ({
				subject: {
					kind: 'classifier',
					rawClassifier: spec.raw,
					explicitNamespace,
				},
				propType: spec.type,
			}));

	const durationUnitArb = fc.constantFrom<DurationUnit>(
		'y',
		'q',
		'mo',
		'w',
		'd',
		'h',
		'min',
		's',
		'ms',
	);
	const durationLiteralArb: fc.Arbitrary<QueryScalarExpr> = fc
		.tuple(fc.integer({ min: 1, max: 14 }), durationUnitArb)
		.map(([amount, unit]) => ({
			kind: 'duration' as const,
			amount,
			unit,
			raw: `${String(amount)}${unit}`,
		}));

	const arithmeticOrShiftPredArb: fc.Arbitrary<PredicateNode> = fc.oneof(
		fc
			.tuple(
				fc.constantFrom<'*' | '/' | '%' | '+' | '-'>('*', '/', '%', '+', '-'),
				fc.integer({ min: -10, max: 10 }),
				fc.constantFrom<QueryComparisonOperator>('==', '!=', '<', '<=', '>', '>='),
				fc.integer({ min: -50, max: 50 }),
				fc.boolean(),
			)
			.map(([arithOp, k, cmpOp, target, flipped]): PredicateNode => {
				const binExpr: QueryScalarExpr = {
					kind: 'binary',
					operator: arithOp,
					lhs: {
						kind: 'subject',
						subject: {
							kind: 'property',
							key: 'score',
							rawKey: 'score',
							explicitNamespace: false,
						},
					},
					rhs: { kind: 'number', value: k, raw: String(k) },
				};
				const numExpr: QueryScalarExpr = {
					kind: 'number',
					value: target,
					raw: String(target),
				};
				return {
					type: 'PREDICATE',
					predicate: {
						kind: 'compare',
						lhs: flipped ? numExpr : binExpr,
						operator: cmpOp,
						rhs: flipped ? binExpr : numExpr,
					},
				};
			}),
		fc
			.tuple(
				fc.constantFrom<'+' | '-'>('+', '-'),
				durationLiteralArb,
				fc.constantFrom<QueryComparisonOperator>('==', '!=', '<', '<=', '>', '>='),
				fc.constantFrom('@today', '2026-Q4', '2026-W44', '2026-10-22'),
				fc.boolean(),
			)
			.map(([shiftOp, dur, cmpOp, anchorRaw, shiftLhs]): PredicateNode => {
				const dueExpr: QueryScalarExpr = {
					kind: 'subject',
					subject: {
						kind: 'property',
						key: 'due',
						rawKey: 'due',
						explicitNamespace: false,
					},
				};
				const anchorExpr: QueryScalarExpr = { kind: 'temporal', raw: anchorRaw };
				return {
					type: 'PREDICATE',
					predicate: {
						kind: 'compare',
						lhs: shiftLhs
							? { kind: 'binary', operator: shiftOp, lhs: dueExpr, rhs: dur }
							: dueExpr,
						operator: cmpOp,
						rhs: shiftLhs
							? anchorExpr
							: { kind: 'binary', operator: shiftOp, lhs: anchorExpr, rhs: dur },
					},
				};
			}),
	);

	return fc.oneof(
		{
			weight: 4,
			arbitrary: fc
				.oneof({ weight: 3, arbitrary: keySubjArb }, clsSubjArb)
				.chain(({ subject, propType }) =>
					fc.oneof(
						fc.constant<PredicateNode>({
							type: 'PREDICATE',
							predicate: { kind: 'bare', subject },
						}),
						fc
							.tuple(epistemicKeywordArb, fc.boolean())
							.map(([state, negated]): PredicateNode => ({
								type: 'PREDICATE',
								predicate: { kind: 'epistemic', subject, state, negated },
							})),
						rhsForPropertyTypeArb(propType, resolvedConfig, refMs).map(
							({ operator, rhs }): PredicateNode => ({
								type: 'PREDICATE',
								predicate: {
									kind: 'compare',
									lhs: { kind: 'subject', subject },
									operator,
									rhs,
								},
							}),
						),
					),
				),
		},
		arithmeticOrShiftPredArb,
	);
}

function buildAstFromAtomArb(atomAstArb: fc.Arbitrary<SearchAST>): fc.Arbitrary<SearchAST> {
	function buildAstRec(depth: number): fc.Arbitrary<SearchAST> {
		if (depth <= 0) return atomAstArb;
		const subArb = buildAstRec(depth - 1);
		const notArb: fc.Arbitrary<SearchAST> = subArb.map((child) => ({
			type: 'NOT' as const,
			child,
		}));
		const logicalArb: fc.Arbitrary<SearchAST> = fc
			.tuple(
				fc.constantFrom('AND' as const, 'OR' as const),
				fc.boolean(),
				fc.array(subArb, { minLength: 2, maxLength: 3 }),
			)
			.map(([operator, parenthesized, children]) => ({
				type: 'LOGICAL' as const,
				operator,
				...(parenthesized ? { parenthesized: true } : {}),
				children,
			}));
		return fc.oneof({ weight: 3, arbitrary: atomAstArb }, notArb, logicalArb);
	}

	return fc
		.oneof(fc.constant<SearchAST>({ type: 'MATCH_ALL' }), buildAstRec(3))
		.filter(
			(ast) =>
				printAST(ast).length <= MAX_QUERY_LENGTH &&
				computeSyntacticDepth(ast) <= MAX_SYNTACTIC_DEPTH,
		);
}

/** Generates arbitrary executable `SearchAST` trees (both Open-World 4VL and Closed-World 2VL). */
export function printableExecutableAstArb(
	resolvedConfig: ResolvedEngineConfig,
	refMs: number,
): fc.Arbitrary<SearchAST> {
	return buildAstFromAtomArb(
		fc.oneof(
			printableClosedWorldAtomArb(resolvedConfig, refMs),
			printablePropertyPredicateArb(resolvedConfig, refMs),
			printableSearchProseArb,
		),
	);
}

/**
 * Generates strictly 2VL Closed-World `SearchAST` trees where Classical Law of Excluded Middle
 * (`A or not A = U`, `A and not A = ∅`) holds alongside De Morgan's Laws.
 */
export function printableClosedWorldAstArb(
	resolvedConfig: ResolvedEngineConfig,
	refMs: number,
): fc.Arbitrary<SearchAST> {
	return buildAstFromAtomArb(printableClosedWorldAtomArb(resolvedConfig, refMs));
}

export function normalizedDocumentArb(
	resolvedConfig: ResolvedEngineConfig,
): fc.Arbitrary<NormalizedDocument> {
	return documentInputArb.map((input) => evaluatorVault([input], resolvedConfig)[0]!);
}

export function normalizedVaultArb(
	resolvedConfig: ResolvedEngineConfig,
): fc.Arbitrary<NormalizedDocument[]> {
	return fc
		.array(documentInputArb, { maxLength: 6 })
		.map((inputs) => evaluatorVault(inputs, resolvedConfig));
}

export const queryCaseArb: fc.Arbitrary<{
	config: ResolvedEngineConfig;
	prepared: PreparedQuery;
	docs: NormalizedDocument[];
	ast: SearchAST;
	query: string;
	referenceTimeMs: number;
}> = evaluationCaseArb.chain((sample) => {
	const config = evaluatorConfig(sample.timeZone);
	const docs = evaluatorVault(sample.documents, config);
	return printableExecutableAstArb(config, sample.referenceTimeMs).map((ast) => {
		const query = printAST(ast);
		return {
			config,
			docs,
			ast,
			query,
			prepared: evaluatorQuery(query, config, sample.referenceTimeMs),
			referenceTimeMs: sample.referenceTimeMs,
		};
	});
});
