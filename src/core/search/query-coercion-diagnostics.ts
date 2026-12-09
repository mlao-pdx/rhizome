import {
	compileClassifierSelector,
	type CompiledClassifierSelector,
} from '../scanner/classifier-selector';
import { FILE_SCALAR_FIELD_TYPES, OBJECT_COLLECTION_SCHEMAS } from './collection-schema';
import { classifyEmptyComparisonLowering, reduceElementTruths4VL } from './epistemic-4vl';
import {
	coerceQueryScalarsForProperty,
	resolveQueryScalarValues,
	type GraphEvaluationContext,
} from './graph-evaluator';
import { coerceHostScalarForUnassignedProperty, resolveThisReference } from './host-reference';
import {
	extractFrontmatterKeyTypesFromOccurrences,
	isExplicitlyTypedQueryProperty,
	isExplicitlyTypedUserProperty,
	joinInferredPropertyTypes,
	projectCoercedScalar,
} from './property-assessment';
import {
	coercePropertyValue,
	FORBIDDEN_KEYS,
	OMITTED_PROPERTY_VIEW_KEYS,
	resolveQueryPropertyType,
} from './property-coercion';
import {
	compareRuntimeOperands4VL,
	entryToRuntimeOperand,
	hostTargetToRuntimeOperand,
	stringifyValidEntryForTextOp,
	type RuntimeCoercibleOperand,
} from './target-coercion';
import { parseTemporalExpr } from './temporal';
import type {
	DocumentDiagnostic,
	DocumentDiagnosticCode,
	DocumentEvaluationContext,
	NormalizedDocument,
	ObsidianPropertyType,
	PropertyOccurrence,
	PropertyTypeRegistry,
	QueryScalarExpr,
	QuerySubjectAST,
	ResolvedEngineConfig,
	SanitizedScalar,
	SearchAST,
	TypedPropertyValue,
} from './types';

export type UnassignedExpectationSubject =
	| { readonly kind: 'key'; readonly key: string }
	| { readonly kind: 'classifier'; readonly selector: CompiledClassifierSelector };

export type UnassignedExpectationTarget =
	| {
			readonly kind: 'scalar';
			readonly operand: RuntimeCoercibleOperand;
			readonly expectedType: ObsidianPropertyType;
	  }
	| {
			readonly kind: 'this';
			readonly operands: ReadonlyArray<{
				readonly operand: RuntimeCoercibleOperand;
				readonly expectedType: ObsidianPropertyType;
			}>;
	  }
	| {
			readonly kind: 'query';
			readonly queryName: string;
			readonly segments: readonly string[];
	  };

export interface UnassignedTargetExpectation {
	readonly subject: UnassignedExpectationSubject;
	readonly baseOp: '==' | '<' | '<=' | '>' | '>=';
	readonly target: UnassignedExpectationTarget;
}

function expectedTypeForOperand(operand: RuntimeCoercibleOperand): ObsidianPropertyType {
	switch (operand.kind) {
		case 'number':
			return 'number';
		case 'checkbox':
			return 'checkbox';
		case 'temporal':
			return operand.interval.grain === 'minute' ||
				operand.interval.grain === 'second' ||
				operand.interval.grain === 'ms'
				? 'datetime'
				: 'date';
		case 'text':
			return 'text';
	}
}

export function selectorHasUnassignedKey(
	selector: CompiledClassifierSelector,
	propertyTypes: Readonly<PropertyTypeRegistry>,
): boolean {
	if (selector.hasWildcardKey) return true;
	return selector.literalKeys.some(
		(lk) => !isExplicitlyTypedQueryProperty(lk.lowerKey, propertyTypes),
	);
}

type DiagDomain = 'number' | 'temporal' | 'duration' | 'checkbox' | 'text' | null;

function diagExprCanProduceDuration(expr: QueryScalarExpr): boolean {
	if (expr.kind === 'duration') return true;
	if (expr.kind !== 'binary') return false;
	if (expr.operator === '%') return false;
	if (expr.operator === '-') return true;
	if (expr.operator === '/') return diagExprCanProduceDuration(expr.lhs);
	return diagExprCanProduceDuration(expr.lhs) || diagExprCanProduceDuration(expr.rhs);
}

function classifyDiagExprDomain(
	expr: QueryScalarExpr,
	resolvedConfig: ResolvedEngineConfig,
	hostDoc?: NormalizedDocument | null,
): DiagDomain {
	switch (expr.kind) {
		case 'boolean':
			return 'checkbox';
		case 'number':
			return 'number';
		case 'string':
		case 'wikilink':
			return 'text';
		case 'temporal':
			return 'temporal';
		case 'duration':
			return 'duration';
		case 'this': {
			if (!hostDoc) return null;
			const res = resolveThisReference(hostDoc, expr.segments);
			if (!res.resolved || res.values.length === 0) return null;
			const kinds = new Set(
				res.values.map(
					(v) =>
						hostTargetToRuntimeOperand(
							coerceHostScalarForUnassignedProperty(v, resolvedConfig.timeZone),
						).kind,
				),
			);
			if (kinds.size !== 1) return null;
			const only = [...kinds][0]!;
			return only === 'temporal'
				? 'temporal'
				: only === 'number'
					? 'number'
					: only === 'checkbox'
						? 'checkbox'
						: 'text';
		}
		case 'subject': {
			const s = expr.subject;
			let pt: ObsidianPropertyType | null = null;
			if (s.kind === 'property') {
				pt = isExplicitlyTypedQueryProperty(s.key, resolvedConfig.propertyTypes)
					? resolveQueryPropertyType(s.key, resolvedConfig.propertyTypes)
					: null;
			} else if (s.kind === 'classifier') {
				const sel = compileClassifierSelector(s.rawClassifier);
				if (
					sel.ok &&
					!selectorHasUnassignedKey(sel.selector, resolvedConfig.propertyTypes) &&
					sel.selector.literalKeys.length > 0
				) {
					pt = resolveQueryPropertyType(
						sel.selector.literalKeys[0]!.lowerKey,
						resolvedConfig.propertyTypes,
					);
				}
			} else if (s.kind === 'file_field') pt = FILE_SCALAR_FIELD_TYPES[s.field];
			else if (s.kind === 'string_collection') pt = 'multitext';
			else if (s.kind === 'collection_field')
				pt = OBJECT_COLLECTION_SCHEMAS[s.collection][s.field]?.propertyType ?? null;
			if (pt === null) return null;
			if (pt === 'date' || pt === 'datetime') return 'temporal';
			if (pt === 'text' || pt === 'multitext') return 'text';
			return pt;
		}
		case 'binary': {
			const op = expr.operator;
			if (op === '%') return 'number';
			const L = classifyDiagExprDomain(expr.lhs, resolvedConfig, hostDoc);
			const R = classifyDiagExprDomain(expr.rhs, resolvedConfig, hostDoc);
			const lCanDur = diagExprCanProduceDuration(expr.lhs);
			const rCanDur = diagExprCanProduceDuration(expr.rhs);
			if (op === '*') {
				if (L === 'duration' || R === 'duration') return 'duration';
				return !lCanDur && !rCanDur ? 'number' : null;
			}
			if (op === '/') {
				if (R === 'duration') return 'number';
				if (L === 'duration' && R === 'number') return 'duration';
				return !lCanDur && !rCanDur ? 'number' : null;
			}
			if (op === '+') {
				if (L === 'duration' && R === 'duration') return 'duration';
				if (L === 'duration' || R === 'duration') return 'temporal';
				return !lCanDur && !rCanDur ? 'number' : null;
			}
			if (L === 'duration' && R === 'duration') return 'duration';
			if (R === 'duration') return 'temporal';
			if (
				(L === 'temporal' && !rCanDur) ||
				(R === 'temporal' && !lCanDur && L !== 'duration')
			) {
				return 'duration';
			}
			return L === 'number' && R === 'number' ? 'number' : null;
		}
		default:
			return null;
	}
}

function flipBaseOp(op: '==' | '<' | '<=' | '>' | '>='): '==' | '<' | '<=' | '>' | '>=' {
	if (op === '<') return '>';
	if (op === '<=') return '>=';
	if (op === '>') return '<';
	if (op === '>=') return '<=';
	return '==';
}

const SYNTHETIC_DAY_OPERAND: RuntimeCoercibleOperand = Object.freeze({
	kind: 'temporal',
	interval: Object.freeze({ start: 0, end: 86_400_000, grain: 'day', raw: '1970-01-01' }),
	raw: '1970-01-01',
});

/**
 * Extracts query-scoped target-domain expectations for unassigned Open-World properties.
 */
export function extractUnassignedTargetExpectations(
	ast: SearchAST | null,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc?: NormalizedDocument | null,
): readonly UnassignedTargetExpectation[] {
	if (!ast) return [];
	const out: UnassignedTargetExpectation[] = [];

	const resolveUnassignedSubj = (subj: QuerySubjectAST): UnassignedExpectationSubject | null => {
		if (subj.kind === 'property') {
			return !isExplicitlyTypedQueryProperty(subj.key, resolvedConfig.propertyTypes)
				? { kind: 'key', key: subj.key }
				: null;
		}
		if (subj.kind === 'classifier') {
			const compiled = compileClassifierSelector(subj.rawClassifier);
			return compiled.ok &&
				selectorHasUnassignedKey(compiled.selector, resolvedConfig.propertyTypes)
				? { kind: 'classifier', selector: compiled.selector }
				: null;
		}
		return null;
	};

	const pushNumberExpectation = (subject: UnassignedExpectationSubject): void => {
		out.push({
			subject,
			baseOp: '==',
			target: {
				kind: 'scalar',
				operand: { kind: 'number', value: 0 },
				expectedType: 'number',
			},
		});
	};

	const pushTemporalExpectation = (subject: UnassignedExpectationSubject): void => {
		out.push({
			subject,
			baseOp: '==',
			target: {
				kind: 'scalar',
				operand: SYNTHETIC_DAY_OPERAND,
				expectedType: 'date',
			},
		});
	};

	const applySubjDomain = (child: QueryScalarExpr, dom: DiagDomain): void => {
		if (child.kind !== 'subject') return;
		const s = resolveUnassignedSubj(child.subject);
		if (!s) return;
		if (dom === 'number') pushNumberExpectation(s);
		else if (dom === 'temporal') pushTemporalExpectation(s);
	};

	const visitBinaryExpr = (expr: QueryScalarExpr, expectedDom: DiagDomain): void => {
		if (expr.kind !== 'binary') return;
		const op = expr.operator;
		const L = classifyDiagExprDomain(expr.lhs, resolvedConfig, hostDoc);
		const R = classifyDiagExprDomain(expr.rhs, resolvedConfig, hostDoc);
		const lCanDur = diagExprCanProduceDuration(expr.lhs);
		const rCanDur = diagExprCanProduceDuration(expr.rhs);

		let lDom: DiagDomain = null;
		let rDom: DiagDomain = null;
		if (op === '%') {
			lDom = 'number';
			rDom = 'number';
		} else if (op === '*') {
			if (L === 'duration') {
				lDom = 'duration';
				rDom = 'number';
			} else if (R === 'duration') {
				lDom = 'number';
				rDom = 'duration';
			} else if (expectedDom === 'duration') {
				if (lCanDur && !rCanDur) {
					lDom = 'duration';
					rDom = 'number';
				} else if (rCanDur && !lCanDur) {
					lDom = 'number';
					rDom = 'duration';
				}
			} else if (expectedDom === 'number' || (!lCanDur && !rCanDur)) {
				lDom = 'number';
				rDom = 'number';
			}
		} else if (op === '/') {
			if (R === 'duration') {
				lDom = 'duration';
				rDom = 'duration';
			} else if (L === 'duration') {
				lDom = 'duration';
				rDom =
					expectedDom === 'duration' || !rCanDur
						? 'number'
						: expectedDom === 'number'
							? 'duration'
							: null;
			} else if (expectedDom === 'duration') {
				lDom = 'duration';
				rDom = 'number';
			} else if (!lCanDur && !rCanDur) {
				lDom = 'number';
				rDom = 'number';
			}
		} else if (op === '+') {
			if (L === 'duration' && R === 'duration') {
				lDom = 'duration';
				rDom = 'duration';
			} else if (R === 'duration' || (expectedDom === 'temporal' && rCanDur && !lCanDur)) {
				lDom = expectedDom === 'duration' ? 'duration' : 'temporal';
				rDom = 'duration';
			} else if (L === 'duration' || (expectedDom === 'temporal' && lCanDur && !rCanDur)) {
				lDom = 'duration';
				rDom = expectedDom === 'duration' ? 'duration' : 'temporal';
			} else if (expectedDom === 'duration') {
				lDom = 'duration';
				rDom = 'duration';
			} else if (!lCanDur && !rCanDur) {
				lDom = 'number';
				rDom = 'number';
			}
		} else {
			// op === '-'
			if (L === 'duration' && R === 'duration') {
				lDom = 'duration';
				rDom = 'duration';
			} else if (R === 'duration' || (expectedDom === 'temporal' && rCanDur && !lCanDur)) {
				lDom = expectedDom === 'duration' ? 'duration' : 'temporal';
				rDom = 'duration';
			} else if (
				(L === 'temporal' && !rCanDur) ||
				(R === 'temporal' && !lCanDur && L !== 'duration') ||
				(expectedDom === 'duration' && !lCanDur && !rCanDur)
			) {
				lDom = 'temporal';
				rDom = 'temporal';
			} else if (
				expectedDom === 'number' ||
				(L === 'number' &&
					!rCanDur &&
					!(expr.lhs.kind === 'number' && /^\d{4}$/.test(expr.lhs.raw))) ||
				(R === 'number' &&
					!lCanDur &&
					!(expr.rhs.kind === 'number' && /^\d{4}$/.test(expr.rhs.raw)))
			) {
				lDom = 'number';
				rDom = 'number';
			}
		}

		visitBinaryExpr(expr.lhs, lDom);
		visitBinaryExpr(expr.rhs, rDom);
		applySubjDomain(expr.lhs, lDom);
		applySubjDomain(expr.rhs, rDom);
	};

	const recordComparePair = (
		subjExpr: QueryScalarExpr,
		peerExpr: QueryScalarExpr,
		baseOp: '==' | '<' | '<=' | '>' | '>=',
	): void => {
		if (subjExpr.kind !== 'subject') return;
		const subject = resolveUnassignedSubj(subjExpr.subject);
		if (!subject) return;

		switch (peerExpr.kind) {
			case 'number':
				out.push({
					subject,
					baseOp,
					target: {
						kind: 'scalar',
						operand: { kind: 'number', value: peerExpr.value },
						expectedType: 'number',
					},
				});
				return;
			case 'boolean':
				out.push({
					subject,
					baseOp,
					target: {
						kind: 'scalar',
						operand: { kind: 'checkbox', value: peerExpr.value },
						expectedType: 'checkbox',
					},
				});
				return;
			case 'temporal': {
				const parsed = parseTemporalExpr(peerExpr.raw, {
					allowYearOnly: true,
					allowRelative: true,
					timeZone: resolvedConfig.timeZone,
					referenceTimeMs,
				});
				if (!parsed.ok) return;
				const opnd: RuntimeCoercibleOperand = {
					kind: 'temporal',
					interval: parsed.interval,
					raw: peerExpr.raw,
				};
				out.push({
					subject,
					baseOp,
					target: {
						kind: 'scalar',
						operand: opnd,
						expectedType: expectedTypeForOperand(opnd),
					},
				});
				return;
			}
			case 'string':
			case 'wikilink': {
				const val = peerExpr.kind === 'string' ? peerExpr.value : peerExpr.target;
				out.push({
					subject,
					baseOp,
					target: {
						kind: 'scalar',
						operand: { kind: 'text', value: val },
						expectedType: 'text',
					},
				});
				return;
			}
			case 'this': {
				if (!hostDoc) return;
				const res = resolveThisReference(hostDoc, peerExpr.segments);
				if (!res.resolved) return;
				const operands = res.values.map((v) => {
					const t = coerceHostScalarForUnassignedProperty(v, resolvedConfig.timeZone);
					const operand = hostTargetToRuntimeOperand(t);
					return { operand, expectedType: expectedTypeForOperand(operand) };
				});
				if (operands.length > 0) {
					out.push({ subject, baseOp, target: { kind: 'this', operands } });
				}
				return;
			}
			case 'query':
				out.push({
					subject,
					baseOp,
					target: {
						kind: 'query',
						queryName: peerExpr.queryName,
						segments: peerExpr.segments,
					},
				});
				return;
			case 'binary': {
				const dom = classifyDiagExprDomain(peerExpr, resolvedConfig, hostDoc);
				if (dom === 'temporal') {
					pushTemporalExpectation(subject);
				} else if (dom === 'number') {
					pushNumberExpectation(subject);
				}
				return;
			}
			case 'null':
			case 'duration':
			case 'regex':
			case 'subject':
				return;
		}
	};

	const visit = (node: SearchAST, inCollection: boolean): void => {
		switch (node.type) {
			case 'MATCH_ALL':
			case 'TAG_FILTER':
			case 'SEARCH_PROSE':
				return;
			case 'NOT':
				visit(node.child, inCollection);
				return;
			case 'LOGICAL':
				for (const c of node.children) visit(c, inCollection);
				return;
			case 'COLLECTION_BLOCK':
				visit(node.filter, true);
				return;
			case 'SCOPE_GRAPH_FILTER':
			case 'PROPERTY_GRAPH_FILTER':
				if (node.target.kind === 'subquery') {
					visit(node.target.ast, false);
				}
				return;
			case 'PREDICATE': {
				if (inCollection || node.predicate.kind !== 'compare') return;
				const { lhs, operator, rhs } = node.predicate;
				const lhsExpected =
					operator === 'matches' || operator === 'contains'
						? 'text'
						: classifyDiagExprDomain(rhs, resolvedConfig, hostDoc);
				const rhsExpected =
					operator === 'matches' || operator === 'contains'
						? 'text'
						: classifyDiagExprDomain(lhs, resolvedConfig, hostDoc);
				visitBinaryExpr(lhs, lhsExpected);
				visitBinaryExpr(rhs, rhsExpected);
				if (operator === 'matches' || operator === 'contains') return;
				if (operator === '==' || operator === '!=') {
					for (const side of [rhs, lhs]) {
						if (
							side.kind === 'null' ||
							(side.kind === 'string' &&
								side.value === '' &&
								classifyEmptyComparisonLowering(operator, side, 'text').kind ===
									'epistemic_null')
						) {
							return;
						}
					}
				}
				const baseOp = operator === '!=' ? '==' : operator;
				recordComparePair(lhs, rhs, baseOp);
				recordComparePair(rhs, lhs, flipBaseOp(baseOp));
				return;
			}
		}
	};

	visit(ast, false);
	return out;
}

/**
 * Synthesizes query-scoped `DocumentDiagnostic` records when an unassigned property occurrence
 * evaluates to `4VL INVALID` against an active query target expectation.
 */
export function collectQueryTargetCoercionDiagnostics(
	doc: {
		readonly file: { readonly path: string; readonly basename?: string | undefined };
		readonly propertyOccurrences?: readonly PropertyOccurrence[] | undefined;
	},
	expectations: readonly UnassignedTargetExpectation[],
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	ctx?: DocumentEvaluationContext,
): DocumentDiagnostic[] {
	const occs = doc.propertyOccurrences;
	if (!occs || occs.length === 0 || expectations.length === 0) {
		return [];
	}

	const temporalCtx = { timeZone: resolvedConfig.timeZone, referenceTimeMs };
	const graphCtx = ctx?.graphContext as GraphEvaluationContext | undefined;
	const seen = new Set<string>();
	const out: DocumentDiagnostic[] = [];
	const fileBasename =
		doc.file.basename ??
		doc.file.path
			.split('/')
			.pop()
			?.replace(/\.[^.]+$/, '') ??
		'';

	for (let eIdx = 0; eIdx < expectations.length; eIdx++) {
		const exp = expectations[eIdx]!;
		let targetItems: ReadonlyArray<{
			readonly operand: RuntimeCoercibleOperand;
			readonly expectedType: ObsidianPropertyType;
		}>;

		if (exp.target.kind === 'scalar') {
			targetItems = [exp.target];
		} else if (exp.target.kind === 'this') {
			targetItems = exp.target.operands;
		} else {
			if (!graphCtx) continue;
			const scalars = resolveQueryScalarValues(
				graphCtx.priorQueryDocs?.get(exp.target.queryName),
				exp.target.segments,
				graphCtx.getBacklinksForDoc,
			);
			const coerced = coerceQueryScalarsForProperty(
				scalars,
				'text',
				resolvedConfig.timeZone,
				referenceTimeMs,
				true,
			);
			targetItems = coerced.map((c) => {
				const operand = hostTargetToRuntimeOperand(c);
				return { operand, expectedType: expectedTypeForOperand(operand) };
			});
		}
		if (targetItems.length === 0) continue;

		for (let occIdx = 0; occIdx < occs.length; occIdx++) {
			const occ = occs[occIdx]!;
			if (
				OMITTED_PROPERTY_VIEW_KEYS.has(occ.key) ||
				FORBIDDEN_KEYS.has(occ.key) ||
				isExplicitlyTypedUserProperty(occ.key, resolvedConfig.propertyTypes)
			) {
				continue;
			}
			const matchesSubj =
				exp.subject.kind === 'key'
					? occ.key === exp.subject.key
					: exp.subject.selector.matches(occ);
			if (!matchesSubj) continue;

			for (let valIdx = 0; valIdx < occ.typedValues.length; valIdx++) {
				const tv = occ.typedValues[valIdx]!;
				if (tv.kind === 'null' || tv.kind === 'invalid') continue;
				const entryOpnd = entryToRuntimeOperand(tv);
				let firstInvalidType: ObsidianPropertyType | undefined;
				const reduced = reduceElementTruths4VL(
					targetItems.map((t) => {
						const res = compareRuntimeOperands4VL(
							exp.baseOp,
							entryOpnd,
							t.operand,
							temporalCtx,
						);
						if (res === 'INVALID' && firstInvalidType === undefined) {
							firstInvalidType = t.expectedType;
						}
						return res;
					}),
				);
				if (reduced !== 'INVALID') continue;

				const expectedType = firstInvalidType ?? targetItems[0]!.expectedType;
				const dedupKey = `${occIdx}:${valIdx}:${expectedType}`;
				if (seen.has(dedupKey)) continue;
				seen.add(dedupKey);

				const rawStr = stringifyValidEntryForTextOp(tv);
				out.push({
					code: 'DOC_INVALID_PROPERTY_VALUE',
					filePath: doc.file.path,
					fileBasename,
					propertyKey: occ.key,
					rawKey: occ.rawKey,
					rawValue: rawStr,
					expectedType,
					source: occ.source,
					line: occ.line,
					occurrenceIndex: occIdx,
					valueIndex: valIdx,
					issue: `Value "${rawStr}" is not a valid ${expectedType}.`,
					hint: null,
				});
			}
		}
	}

	return out;
}

/**
 * Computes vault-wide Rung-2 frontmatter types across `docs` and returns an evaluation-time
 * overlay map only for standalone documents whose inline occurrences were normalized without
 * vault-wide `inferredFrontmatterTypes` (zero allocation when `docs` came from `NormalizedDocumentCache`).
 */
export function buildVaultFrontmatterEvalOverlay(
	docs: readonly NormalizedDocument[],
	resolvedConfig: ResolvedEngineConfig,
): ReadonlyMap<NormalizedDocument, NormalizedDocument> | null {
	const vaultFmTypes = Object.create(null) as PropertyTypeRegistry;
	let hasAnyFmType = false;
	for (let i = 0; i < docs.length; i++) {
		const local = extractFrontmatterKeyTypesFromOccurrences(
			docs[i]!.propertyOccurrences,
			resolvedConfig.propertyTypes,
		);
		for (const k of Object.keys(local)) {
			const joined = joinInferredPropertyTypes(vaultFmTypes[k], local[k]);
			if (joined !== undefined) {
				vaultFmTypes[k] = joined;
				hasAnyFmType = true;
			}
		}
	}
	if (!hasAnyFmType) return null;

	let overlay: Map<NormalizedDocument, NormalizedDocument> | null = null;
	for (let dIdx = 0; dIdx < docs.length; dIdx++) {
		const doc = docs[dIdx]!;
		let needsReCoerce = false;
		for (let i = 0; i < doc.propertyOccurrences.length; i++) {
			const occ = doc.propertyOccurrences[i]!;
			if (occ.source === 'frontmatter') continue;
			const propType = vaultFmTypes[occ.key];
			if (propType !== undefined && occ.propertyType !== propType) {
				needsReCoerce = true;
				break;
			}
		}
		if (!needsReCoerce) continue;

		let diagsByOccIdx: Map<number, DocumentDiagnostic[]> | null = null;
		if (doc.diagnostics.length > 0) {
			diagsByOccIdx = new Map<number, DocumentDiagnostic[]>();
			for (let j = 0; j < doc.diagnostics.length; j++) {
				const d = doc.diagnostics[j]!;
				let list = diagsByOccIdx.get(d.occurrenceIndex);
				if (!list) {
					list = [];
					diagsByOccIdx.set(d.occurrenceIndex, list);
				}
				list.push(d);
			}
		}

		const recoverOriginalScalar = (
			tv: TypedPropertyValue | undefined,
			fallback: SanitizedScalar,
			inArray: boolean,
		): SanitizedScalar => {
			if (!tv) return fallback;
			if (tv.kind === 'text') return tv.value;
			if (tv.kind === 'null') return inArray && fallback === '' ? '' : null;
			return tv.raw;
		};

		const nextOccs: PropertyOccurrence[] = [];
		const nextDiags: DocumentDiagnostic[] = [];
		for (let occIdx = 0; occIdx < doc.propertyOccurrences.length; occIdx++) {
			const occ = doc.propertyOccurrences[occIdx]!;
			const propagated = occ.source !== 'frontmatter' ? vaultFmTypes[occ.key] : undefined;
			if (propagated === undefined || occ.propertyType === propagated) {
				nextOccs.push(occ);
				const retained = diagsByOccIdx?.get(occIdx);
				if (retained) {
					nextDiags.push(...retained);
				}
				continue;
			}
			const pushInvalidDiag = (tv: TypedPropertyValue, valIdx: number): void => {
				if (tv.kind !== 'invalid') return;
				const code: DocumentDiagnosticCode =
					tv.reason === 'REVERSED_DATE_RANGE'
						? 'DOC_REVERSED_DATE_RANGE'
						: tv.reason === 'SKIPPED_DATE'
							? 'DOC_SKIPPED_DATE'
							: 'DOC_INVALID_PROPERTY_VALUE';
				nextDiags.push({
					code,
					filePath: doc.file.path,
					fileBasename: doc.file.basename,
					propertyKey: occ.key,
					rawKey: occ.rawKey,
					rawValue: tv.raw,
					expectedType: tv.expectedType,
					source: occ.source,
					line: occ.line,
					occurrenceIndex: occIdx,
					valueIndex: valIdx,
					issue: `Value "${tv.raw}" is not a valid ${tv.expectedType}.`,
					hint: tv.hint,
				});
			};
			if (Array.isArray(occ.rawValue)) {
				const rawList: SanitizedScalar[] = [];
				const tvs: TypedPropertyValue[] = [];
				for (let vIdx = 0; vIdx < occ.rawValue.length; vIdx++) {
					const rawItem = recoverOriginalScalar(
						occ.typedValues[vIdx],
						occ.rawValue[vIdx]!,
						true,
					);
					const tv = coercePropertyValue(rawItem, propagated, resolvedConfig.timeZone);
					rawList.push(projectCoercedScalar(tv, rawItem, true));
					tvs.push(tv);
					pushInvalidDiag(tv, vIdx);
				}
				nextOccs.push({
					...occ,
					propertyType: propagated,
					rawValue: rawList,
					typedValues: tvs,
				});
			} else {
				const rawItem = recoverOriginalScalar(occ.typedValues[0], occ.rawValue, false);
				const tv = coercePropertyValue(rawItem, propagated, resolvedConfig.timeZone);
				pushInvalidDiag(tv, 0);
				nextOccs.push({
					...occ,
					propertyType: propagated,
					rawValue: projectCoercedScalar(tv, rawItem, false),
					typedValues: [tv],
				});
			}
		}

		overlay ??= new Map<NormalizedDocument, NormalizedDocument>();
		overlay.set(doc, {
			...doc,
			propertyOccurrences: nextOccs,
			diagnostics: nextDiags,
		});
	}
	return overlay;
}
