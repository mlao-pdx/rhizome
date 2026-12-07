import { Temporal } from '@js-temporal/polyfill';
import { classify } from '../scanner/classifier';
import { compileClassifierSelector } from '../scanner/classifier-selector';
import { parseSearchQueryPhrase } from '../scanner/prose-stopwords';
import { collectReferencedPropertyKeys, walkScalarExpr } from './ast-utils';
import {
	FILE_SCALAR_FIELD_TYPES,
	OBJECT_COLLECTION_SCHEMAS,
	type ObjectCollectionName,
} from './collection-schema';
import { initEngineConfig } from './config';
import { type ExplainConceptKey, formatPropertyTypeInlineBadge } from './explain-concepts';
import {
	buildRegex101Url,
	describeHopBounds,
	extractAstSlice,
	formatDateIntervalWindow,
	formatInlineCode,
	formatRhsOperandDisplay,
	resolvePropertyTypeWithOrigin,
} from './explain-helpers';
import { astUsesHostReference, collectQueryReferences } from './graph-dag';
import { resolveThisReference } from './host-reference';
import { lintQueryAST } from './linter';
import { parseAndLowerQuery } from './parser';
import { FORBIDDEN_KEYS } from './property-coercion';
import { compileScalarExpr } from './scalar-expr-plan';
import { isValidReferenceTimeMs, parseTemporalExpr } from './temporal';
import {
	type EngineConfig,
	isValidPropertyType,
	type NormalizedDocument,
	type ObsidianPropertyType,
	type PropertyTypeRegistry,
	type QueryScalarExpr,
	type QuerySubjectAST,
	type ResolvedEngineConfig,
	type SearchAST,
	type SearchDiagnostic,
	type SourceSpan,
} from './types';
import { formatSubjectDisplay, validateQueryAST } from './validator';

export interface AnalyzeQueryExplainOptions {
	readonly knownQueryNames?: ReadonlySet<string> | undefined;
	readonly extraDiagnostics?: readonly SearchDiagnostic[] | undefined;
	readonly hostDoc?: NormalizedDocument | null | undefined;
}

export interface QueryExplainAnalysis {
	readonly input: string;
	readonly executable: boolean;
	readonly ast: SearchAST | null;
	readonly effectiveTimeZone: string;
	readonly displayTimeZone: string;
	readonly timeZoneValid: boolean;
	readonly referenceTimeMs: number;
	readonly validReferenceTime: boolean;
	readonly nowLocalIso: string | null;
	readonly todayLocalWindow: string;
	readonly astBullets: readonly string[];
	readonly diagnostics: readonly SearchDiagnostic[];
	readonly errorCount: number;
	readonly warningCount: number;
	readonly hintCount: number;
	readonly queriedKeys: ReadonlySet<string>;
	readonly pathFilterLiterals: readonly string[];
	readonly queryDependencies: readonly string[];
	readonly usesHostReference: boolean;
	readonly concepts: ReadonlySet<ExplainConceptKey>;
}

function isResolvedEngineConfig(
	cfg: ResolvedEngineConfig | EngineConfig,
): cfg is ResolvedEngineConfig {
	return (
		typeof cfg === 'object' &&
		cfg !== null &&
		'__brand' in cfg &&
		cfg.__brand === 'ResolvedEngineConfig'
	);
}

function buildFallbackResolvedConfig(raw: EngineConfig): ResolvedEngineConfig {
	const cleanTypes = Object.create(null) as PropertyTypeRegistry;
	for (const [rawKey, val] of Object.entries(raw?.propertyTypes ?? {})) {
		const key = rawKey.trim().toLowerCase();
		if (!key || FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(rawKey)) continue;
		if (isValidPropertyType(val) && !Object.prototype.hasOwnProperty.call(cleanTypes, key)) {
			cleanTypes[key] = val;
		}
	}
	const rawTz = typeof raw?.timeZone === 'string' ? raw.timeZone.trim() : '';
	const withTz = initEngineConfig({ timeZone: rawTz || 'UTC', propertyTypes: cleanTypes });
	if (withTz.ok) return withTz.config;
	const fallbackUtc = initEngineConfig({ timeZone: 'UTC', propertyTypes: cleanTypes });
	if (fallbackUtc.ok) return fallbackUtc.config;
	const minimal = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
	if (!minimal.ok) throw new Error('Unreachable: UTC empty config must succeed');
	return minimal.config;
}

function tryResolveStaticTemporalInterval(
	expr: QueryScalarExpr,
	propType: ObsidianPropertyType,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc?: NormalizedDocument | null,
) {
	if (
		expr.kind === 'temporal' ||
		((propType === 'date' || propType === 'datetime') &&
			expr.kind === 'number' &&
			/^\d{4}$/.test(expr.raw))
	) {
		const parsed = parseTemporalExpr(expr.raw, {
			allowYearOnly: true,
			allowRelative: true,
			timeZone: resolvedConfig.timeZone,
			referenceTimeMs,
		});
		return parsed.ok ? parsed.interval : null;
	}
	if (expr.kind === 'binary') {
		try {
			const compiled = compileScalarExpr(
				expr,
				null,
				resolvedConfig,
				referenceTimeMs,
				hostDoc,
				null,
			);
			if (compiled.tier === 1 && compiled.singleInterval !== null) {
				return compiled.singleInterval;
			}
		} catch {
			return null;
		}
	}
	return null;
}

function describeRhsForExplain(
	rhs: QueryScalarExpr,
	operator: string,
	propType: ObsidianPropertyType,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	validRefTime: boolean,
	concepts: Set<ExplainConceptKey>,
	hostDoc?: NormalizedDocument | null,
): string {
	const timeZone = resolvedConfig.timeZone;
	if (rhs.kind === 'regex') {
		const url = buildRegex101Url(rhs.pattern, rhs.flags);
		return `matches [${formatInlineCode(rhs.raw)}](${url})`;
	}
	if (rhs.kind === 'this') {
		const rawCode = formatInlineCode(rhs.raw);
		if (hostDoc === undefined) return `${operator} host value ${rawCode}`;
		const res = resolveThisReference(hostDoc, rhs.segments);
		if (!res.resolved) {
			return `⚠️ ${rawCode} is missing/empty on host note (evaluates to \`VACUOUS\`)`;
		}
		return `${operator} ${res.values.map((v) => formatInlineCode(String(v))).join(' | ')} (from ${rawCode})`;
	}
	if (rhs.kind === 'query') {
		concepts.add('cross-query-waves');
		return `${operator} projected scalar(s) from ${formatInlineCode(rhs.raw)}`;
	}
	if (validRefTime) {
		const staticInterval = tryResolveStaticTemporalInterval(
			rhs,
			propType,
			resolvedConfig,
			referenceTimeMs,
			hostDoc,
		);
		if (
			staticInterval &&
			(operator === '==' ||
				operator === '!=' ||
				operator === '<' ||
				operator === '<=' ||
				operator === '>' ||
				operator === '>=')
		) {
			concepts.add('temporal-intervals');
			return formatDateIntervalWindow(staticInterval, operator, timeZone).plainEnglish;
		}
	}
	const valCode = formatInlineCode(
		rhs.kind === 'string' ? rhs.value : formatRhsOperandDisplay(rhs),
	);
	if (operator === 'contains') return `contains ${valCode} (case-sensitive)`;
	if (operator === '==') return `equals ${valCode}`;
	if (operator === '!=') return `does not equal ${valCode}`;
	return `${operator} ${valCode}`;
}

/**
 * Analyzes `input` into a structured `QueryExplainAnalysis` describing 4VL semantics,
 * classifier expansions/DAGs, correlated collection blocks, graph traversals, and `search(...)` plans.
 */
export function analyzeQueryExplain(
	input: string,
	config: ResolvedEngineConfig | EngineConfig,
	referenceTimeMs: number,
	options?: AnalyzeQueryExplainOptions,
): QueryExplainAnalysis {
	const allDiagnostics: SearchDiagnostic[] = [];
	const concepts = new Set<ExplainConceptKey>();

	let effectiveConfig: ResolvedEngineConfig;
	let displayTimeZone: string;
	let tzValid = true;

	if (isResolvedEngineConfig(config)) {
		effectiveConfig = config;
		displayTimeZone = config.timeZone;
	} else {
		const cfgRes = initEngineConfig(config);
		if (cfgRes.ok) {
			effectiveConfig = cfgRes.config;
			displayTimeZone = cfgRes.config.timeZone;
		} else {
			tzValid = false;
			allDiagnostics.push(...cfgRes.diagnostics);
			effectiveConfig = buildFallbackResolvedConfig(config);
			displayTimeZone =
				typeof config?.timeZone === 'string' && config.timeZone.trim().length > 0
					? config.timeZone.trim()
					: effectiveConfig.timeZone;
		}
	}

	const validRefTime = isValidReferenceTimeMs(referenceTimeMs);
	const effectiveRefTimeMs = validRefTime ? referenceTimeMs : 0;
	if (!validRefTime) {
		allDiagnostics.push({
			code: 'ERROR_INVALID_CONFIG',
			severity: 'error',
			issue: `Invalid referenceTimeMs "${String(referenceTimeMs)}".`,
			hint: 'Provide a safe UTC epoch millisecond timestamp.',
			span: null,
		});
	}

	let nowLocalIso: string | null = null;
	let todayLocalWindow = '(unavailable)';
	if (validRefTime) {
		try {
			const zdt = Temporal.Instant.fromEpochMilliseconds(
				effectiveRefTimeMs,
			).toZonedDateTimeISO(effectiveConfig.timeZone);
			nowLocalIso = zdt.toString({ timeZoneName: 'never' });
			const todayRes = parseTemporalExpr('@today', {
				allowYearOnly: false,
				allowRelative: true,
				timeZone: effectiveConfig.timeZone,
				referenceTimeMs: effectiveRefTimeMs,
			});
			if (todayRes.ok) {
				todayLocalWindow = formatDateIntervalWindow(
					todayRes.interval,
					'==',
					effectiveConfig.timeZone,
				).localWindow;
			}
		} catch {
			nowLocalIso = null;
		}
	}

	const parsed = parseAndLowerQuery(input);
	allDiagnostics.push(...parsed.diagnostics);

	let resolvedAst: SearchAST | null = null;
	const hostDoc = options?.hostDoc;

	if (parsed.ast) {
		const validated = validateQueryAST(
			parsed.ast,
			effectiveConfig,
			effectiveRefTimeMs,
			parsed.invalidPredicateNodes,
			hostDoc,
			options?.knownQueryNames,
		);
		resolvedAst = validated.ast;
		allDiagnostics.push(...validated.diagnostics);
		allDiagnostics.push(
			...lintQueryAST(resolvedAst, validated.invalidPredicateNodes, effectiveConfig),
		);
	}

	if (options?.extraDiagnostics) {
		allDiagnostics.push(...options.extraDiagnostics);
	}

	const errorCount = allDiagnostics.filter((d) => d.severity === 'error').length;
	const warningCount = allDiagnostics.filter((d) => d.severity === 'warning').length;
	const hintCount = allDiagnostics.filter((d) => d.severity === 'hint').length;
	const executable = resolvedAst !== null && errorCount === 0;

	const queriedKeys: ReadonlySet<string> = resolvedAst
		? collectReferencedPropertyKeys(resolvedAst)
		: new Set();
	const queryDepsSet = new Set<string>();
	const pathFilterLiterals: string[] = [];
	const usesHostReference = resolvedAst !== null && astUsesHostReference(resolvedAst);

	if (resolvedAst) {
		for (const ref of collectQueryReferences(resolvedAst)) {
			if (ref.queryName) queryDepsSet.add(ref.queryName);
		}
	}

	const bulletLines: string[] = [];
	const formatDiagBadges = (span: SourceSpan | undefined): string => {
		if (!span) return '';
		const hits = allDiagnostics.filter(
			(d) =>
				d.span !== null &&
				d.span.startOffset === span.startOffset &&
				d.span.endOffset === span.endOffset,
		);
		if (hits.length === 0) return '';
		return (
			' ' +
			hits
				.map(
					(d) =>
						`${d.severity === 'error' ? '❌' : d.severity === 'warning' ? '⚠️' : 'ℹ️'} \`${d.code}\``,
				)
				.join(' ')
		);
	};

	const renderNode = (
		node: SearchAST,
		indent: string,
		collectionCtx: ObjectCollectionName | null,
	): void => {
		const sliceCode = formatInlineCode(extractAstSlice(input, node));
		const badges = formatDiagBadges(
			'span' in node ? (node as { span?: SourceSpan }).span : undefined,
		);

		switch (node.type) {
			case 'MATCH_ALL':
				bulletLines.push(`${indent}- **Match all notes** *(empty query → \`TRUE\`)*`);
				return;
			case 'NOT':
				bulletLines.push(
					`${indent}- **4VL \`not\`** *(swaps \`TRUE\` ↔ \`FALSE\`; preserves \`VACUOUS\` & \`INVALID\`)*:${badges}`,
				);
				renderNode(node.child, `${indent}  `, collectionCtx);
				return;
			case 'LOGICAL':
				bulletLines.push(
					node.operator === 'AND'
						? `${indent}- **All of (\`and\`)** *(\`FALSE\` dominates; \`INVALID\` beats \`VACUOUS\`)*:${badges}`
						: `${indent}- **Any of (\`or\`)** *(\`TRUE\` dominates; \`INVALID\` beats \`VACUOUS\`)*:${badges}`,
				);
				for (const c of node.children) renderNode(c, `${indent}  `, collectionCtx);
				return;
			case 'TAG_FILTER':
				bulletLines.push(`${indent}- ${sliceCode}`);
				bulletLines.push(
					`${indent}  Closed-World \`2VL\`: matches tag ${formatInlineCode(`#${node.tag}`)} or any nested subtag ${formatInlineCode(`#${node.tag}/...`)} (case-insensitive).${badges}`,
				);
				return;
			case 'SEARCH_PROSE': {
				concepts.add('prose-search');
				const parts: string[] = [];
				for (const it of node.items) {
					if (it.kind === 'phrase') {
						const parsedP = parseSearchQueryPhrase(it.value);
						const tokDesc = parsedP.tokens
							.map((t) =>
								t.prefix
									? `prefix ${formatInlineCode(`${t.term}*`)} (@+${t.relOffset})`
									: `word ${formatInlineCode(t.term)} (@+${t.relOffset})`,
							)
							.join(', ');
						parts.push(
							`phrase ${formatInlineCode(it.value)} (${tokDesc || 'stopwords only'})`,
						);
					} else {
						parts.push(`inline tag ${formatInlineCode(it.raw)}`);
					}
				}
				const opts: string[] = ['same logical prose block'];
				if (node.near !== null) opts.push(`near window ≤ ${node.near} tokens`);
				if (node.fuzzy > 0)
					opts.push(`Levenshtein fuzzy ≤ ${node.fuzzy} on unstarred words`);
				bulletLines.push(`${indent}- ${sliceCode}`);
				bulletLines.push(
					`${indent}  Closed-World \`2VL\` prose search (${opts.join('; ')}): ${parts.join(' + ')}.${badges}`,
				);
				return;
			}
			case 'COLLECTION_BLOCK':
				bulletLines.push(`${indent}- ${sliceCode}`);
				bulletLines.push(
					`${indent}  Closed-World \`2VL\` existential block over ${formatInlineCode(node.collection)} items (matches iff ≥ 1 item evaluates to \`TRUE\`):${badges}`,
				);
				renderNode(node.filter, `${indent}  `, node.collection);
				return;
			case 'SCOPE_GRAPH_FILTER': {
				concepts.add('graph-traversal');
				if (node.target.kind === 'query_ref') concepts.add('cross-query-waves');
				bulletLines.push(`${indent}- ${sliceCode}`);
				bulletLines.push(
					`${indent}  Closed-World \`2VL\` graph traversal on ${formatInlineCode(node.scope)} (${node.direction}) ${describeHopBounds(node.hops)}.${badges}`,
				);
				if (node.target.kind === 'subquery') {
					renderNode(node.target.ast, `${indent}  `, null);
				}
				return;
			}
			case 'PROPERTY_GRAPH_FILTER': {
				concepts.add('graph-traversal');
				if (node.selector.kind === 'classifier') concepts.add('classifier-selectors');
				if (node.target.kind === 'query_ref') concepts.add('cross-query-waves');
				bulletLines.push(`${indent}- ${sliceCode}`);
				const selDesc =
					node.selector.kind === 'key'
						? `property ${formatInlineCode(`.${node.selector.rawKey}`)}`
						: `classifier selector ${formatInlineCode(`.(${node.selector.rawClassifier})`)}`;
				bulletLines.push(
					`${indent}  Graph traversal via ${selDesc} (${node.direction}) ${describeHopBounds(node.hops)}.${badges}`,
				);
				if (node.target.kind === 'subquery') {
					renderNode(node.target.ast, `${indent}  `, null);
				}
				return;
			}
			case 'PREDICATE': {
				const { predicate } = node;
				const resolveSubjExplain = (
					subject: QuerySubjectAST,
				): {
					subjLabel: string;
					typeBadge: string;
					propType: ObsidianPropertyType;
					isOpenWorld: boolean;
				} => {
					const subjLabel = formatInlineCode(formatSubjectDisplay(subject));
					const isOpenWorld =
						subject.kind === 'property' || subject.kind === 'classifier';
					if (isOpenWorld) {
						concepts.add('epistemic-4vl');
						concepts.add('property-coercion');
					}
					if (subject.kind === 'classifier') concepts.add('classifier-selectors');
					let typeBadge = '';
					let propType: ObsidianPropertyType = 'text';
					if (subject.kind === 'property') {
						const ti = resolvePropertyTypeWithOrigin(
							subject.key,
							effectiveConfig.propertyTypes,
						);
						propType = ti.type;
						typeBadge = ` ${formatPropertyTypeInlineBadge(ti)}`;
					} else if (subject.kind === 'classifier') {
						const std = classify(subject.rawClassifier);
						const sel = compileClassifierSelector(subject.rawClassifier);
						if (sel.ok && sel.selector.literalKeys.length > 0) {
							const ti = resolvePropertyTypeWithOrigin(
								sel.selector.literalKeys[0]!.lowerKey,
								effectiveConfig.propertyTypes,
							);
							propType = ti.type;
							const modeNote = std.ok
								? `${std.entries.length} outcome(s)`
								: 'DAG selector (>32 outcomes / wildcard)';
							typeBadge = ` *(${modeNote}, \`${propType}\`)*`;
						} else {
							typeBadge = ' *(DAG wildcard selector)*';
						}
					} else if (subject.kind === 'file_field') {
						propType = FILE_SCALAR_FIELD_TYPES[subject.field];
						typeBadge = ` *(Closed-World \`${propType}\`)*`;
					} else if (subject.kind === 'collection_field') {
						propType =
							OBJECT_COLLECTION_SCHEMAS[subject.collection][subject.field]
								?.propertyType ?? 'text';
						typeBadge = ` *(Closed-World \`${propType}\`)*`;
					} else if (subject.kind === 'item_field' && collectionCtx !== null) {
						propType =
							OBJECT_COLLECTION_SCHEMAS[collectionCtx][subject.field]?.propertyType ??
							'text';
					}
					return { subjLabel, typeBadge, propType, isOpenWorld };
				};

				bulletLines.push(`${indent}- ${sliceCode}`);

				if (predicate.kind === 'bare') {
					const info = resolveSubjExplain(predicate.subject);
					const worldTag = info.isOpenWorld ? 'Open-World `4VL`' : 'Closed-World `2VL`';
					bulletLines.push(
						`${indent}  ${worldTag}: ${info.subjLabel}${info.typeBadge} is truthy (non-empty and not \`false\`).${badges}`,
					);
					return;
				}
				if (predicate.kind === 'epistemic') {
					const info = resolveSubjExplain(predicate.subject);
					bulletLines.push(
						`${indent}  Crisp \`2VL\` epistemic check: ${info.subjLabel}${info.typeBadge} \`is ${predicate.negated ? 'not ' : ''}${predicate.state}\`.${badges}`,
					);
					return;
				}

				for (const [fSide, sSide] of [
					[predicate.lhs, predicate.rhs] as const,
					[predicate.rhs, predicate.lhs] as const,
				]) {
					if (
						fSide.kind === 'subject' &&
						fSide.subject.kind === 'file_field' &&
						(fSide.subject.field === 'path' || fSide.subject.field === 'parent') &&
						sSide.kind === 'string' &&
						sSide.value.length > 0
					) {
						pathFilterLiterals.push(sSide.value);
					}
				}

				let hasOpenWorld = false;
				const scanExpr = (exprNode: QueryScalarExpr): void => {
					if (exprNode.kind === 'subject') {
						const info = resolveSubjExplain(exprNode.subject);
						if (info.isOpenWorld) hasOpenWorld = true;
					} else if (exprNode.kind === 'temporal' || exprNode.kind === 'duration') {
						concepts.add('temporal-intervals');
					} else if (exprNode.kind === 'query') {
						concepts.add('cross-query-waves');
					}
				};
				walkScalarExpr(predicate.lhs, scanExpr);
				walkScalarExpr(predicate.rhs, scanExpr);

				let lhsLabel: string;
				let lhsPropType: ObsidianPropertyType = 'text';
				if (predicate.lhs.kind === 'subject') {
					const info = resolveSubjExplain(predicate.lhs.subject);
					lhsLabel = `${info.subjLabel}${info.typeBadge}`;
					lhsPropType = info.propType;
				} else {
					lhsLabel = formatInlineCode(formatRhsOperandDisplay(predicate.lhs));
				}

				const worldTag = hasOpenWorld ? 'Open-World `4VL`' : 'Closed-World `2VL`';
				const rhsDesc = describeRhsForExplain(
					predicate.rhs,
					predicate.operator,
					lhsPropType,
					effectiveConfig,
					effectiveRefTimeMs,
					validRefTime,
					concepts,
					hostDoc,
				);
				bulletLines.push(`${indent}  ${worldTag}: ${lhsLabel} ${rhsDesc}.${badges}`);
				return;
			}
		}
	};

	if (resolvedAst) {
		renderNode(resolvedAst, '', null);
	}

	return Object.freeze({
		input,
		executable,
		ast: resolvedAst,
		effectiveTimeZone: effectiveConfig.timeZone,
		displayTimeZone,
		timeZoneValid: tzValid,
		referenceTimeMs: effectiveRefTimeMs,
		validReferenceTime: validRefTime,
		nowLocalIso,
		todayLocalWindow,
		astBullets: Object.freeze(bulletLines),
		diagnostics: Object.freeze(allDiagnostics),
		errorCount,
		warningCount,
		hintCount,
		queriedKeys,
		pathFilterLiterals: Object.freeze(pathFilterLiterals),
		queryDependencies: Object.freeze([...queryDepsSet]),
		usesHostReference,
		concepts,
	});
}
