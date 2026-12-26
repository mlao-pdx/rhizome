import {
	isExplicitlyTypedQueryProperty,
	parseComparisonOperator,
	parseTemporalExpr,
	resolveQueryPropertyType,
	type ObsidianPropertyType,
	type ResolvedEngineConfig,
} from '@core/search';
import { TokenKind, TypeGuards, type Token } from 'liquidjs';
import { offsetRangeToSourceSpan } from './query-tag';
import { ArrayLiteralToken } from './rhizome-array-literal';
import type { CodeBlockDiagnosticSpan } from './template-analyzer';
import { getRangeEvaluationCarrier } from './temporal-range-tokenizer';

export interface PostfixCarrier {
	readonly postfix?: readonly Token[];
}

export interface CompareOccurrence {
	readonly opTok: Token;
	readonly opStr: string;
	readonly lhsTok: Token;
	readonly rhsTok: Token;
}

export interface OperandStaticInfo {
	readonly nonNullable: boolean;
	readonly temporalGrain: string | null;
	readonly isNumericRange: boolean;
	readonly userPropSubject: string | null;
	readonly raw: string;
}

const SYSTEM_COLLECTION_NAMES: ReadonlySet<string> = new Set([
	'tags',
	'aliases',
	'cssclasses',
	'headings',
	'tasks',
	'links',
	'embeds',
	'blocks',
	'backlinks',
	'mentions',
]);

export function getExprPostfix(valTok: unknown): readonly Token[] {
	if (!valTok || typeof valTok !== 'object') return [];
	const initial = (valTok as { initial?: PostfixCarrier }).initial;
	if (initial?.postfix) return initial.postfix;
	const innerTok = (valTok as { token?: { initial?: PostfixCarrier } }).token;
	return innerTok?.initial?.postfix ?? [];
}

export function classifyOperandStaticInfo(
	tok: Token,
	config: ResolvedEngineConfig,
): OperandStaticInfo {
	const raw = tok.getText().trim();
	const rangeCarrier = getRangeEvaluationCarrier(tok);
	if (rangeCarrier) {
		const lRaw = rangeCarrier.lhsToken.getText().trim();
		const rRaw = rangeCarrier.rhsToken.getText().trim();
		const isDynamicEndpoint = (t: string): boolean =>
			t.startsWith('@import') || t.startsWith('@input');
		if (isDynamicEndpoint(lRaw) || isDynamicEndpoint(rRaw)) {
			return {
				nonNullable: false,
				temporalGrain: null,
				isNumericRange: false,
				userPropSubject: null,
				raw,
			};
		}
		const looksTemp =
			lRaw.startsWith('@') ||
			rRaw.startsWith('@') ||
			/^\d{4}-(?:Q\d|W\d|\d{2})/i.test(lRaw) ||
			/^\d{4}-(?:Q\d|W\d|\d{2})/i.test(rRaw);
		return {
			nonNullable: true,
			temporalGrain: looksTemp ? 'range' : null,
			isNumericRange: !looksTemp,
			userPropSubject: null,
			raw,
		};
	}

	if (tok instanceof ArrayLiteralToken || tok.kind === TokenKind.Number) {
		return {
			nonNullable: true,
			temporalGrain: null,
			isNumericRange: false,
			userPropSubject: null,
			raw,
		};
	}

	if (TypeGuards.isQuotedToken(tok)) {
		return {
			nonNullable: raw.slice(1, -1).length > 0,
			temporalGrain: null,
			isNumericRange: false,
			userPropSubject: null,
			raw,
		};
	}

	if (tok.kind === TokenKind.Literal) {
		return {
			nonNullable: raw === 'true' || raw === 'false',
			temporalGrain: null,
			isNumericRange: false,
			userPropSubject: null,
			raw,
		};
	}

	if (raw.startsWith('@') || /^\d{4}-(?:Q\d|W\d|\d{2})/i.test(raw)) {
		const parsed = parseTemporalExpr(raw, {
			allowYearOnly: false,
			allowRelative: true,
			timeZone: config.timeZone,
			referenceTimeMs: 0,
		});
		if (parsed.ok) {
			return {
				nonNullable: true,
				temporalGrain: parsed.interval.grain,
				isNumericRange: false,
				userPropSubject: null,
				raw,
			};
		}
	}

	if (
		SYSTEM_COLLECTION_NAMES.has(raw) ||
		raw.startsWith('this.tags') ||
		raw.startsWith('this.aliases') ||
		raw.startsWith('this.cssclasses')
	) {
		return {
			nonNullable: true,
			temporalGrain: null,
			isNumericRange: false,
			userPropSubject: null,
			raw,
		};
	}
	if (
		/^(?:this\.)?file\.(?:path|parent|name|basename|extension|size|created|modified)$/.test(
			raw,
		) ||
		/^(?:this\.)?prose\.(?:words|sentences|paragraphs|sentenceWords|paragraphSentences)$/.test(
			raw,
		)
	) {
		const isDateTime = raw.endsWith('.created') || raw.endsWith('.modified');
		return {
			nonNullable: true,
			temporalGrain: isDateTime ? 'minute' : null,
			isNumericRange: false,
			userPropSubject: null,
			raw,
		};
	}

	const propMatch = /^(?:this\.)?(?:properties\.|\.)([a-zA-Z_][a-zA-Z0-9_-]*)$/.exec(raw);
	if (propMatch) {
		const key = propMatch[1]!.toLowerCase();
		let pt: ObsidianPropertyType | null = null;
		if (isExplicitlyTypedQueryProperty(key, config.propertyTypes)) {
			pt = resolveQueryPropertyType(key, config.propertyTypes);
		}
		return {
			nonNullable: false,
			temporalGrain: pt === 'date' ? 'day' : pt === 'datetime' ? 'minute' : null,
			isNumericRange: false,
			userPropSubject: raw,
			raw,
		};
	}

	return {
		nonNullable: false,
		temporalGrain: null,
		isNumericRange: false,
		userPropSubject: raw.startsWith('.') ? raw : null,
		raw,
	};
}

const COARSE_GRAINS: ReadonlySet<string> = new Set(['year', 'quarter', 'month', 'week', 'range']);
const TEMPLATE_GRAIN_RANK: Readonly<Record<string, number>> = {
	ms: 1,
	second: 2,
	minute: 3,
	day: 4,
	week: 5,
	month: 6,
	quarter: 7,
	year: 8,
	range: 9,
};
export const EMPTY_CHECK_LITERALS: ReadonlySet<string> = new Set(['null', '""', "''"]);

export function emitSingleComparisonStaticLints(
	cmp: CompareOccurrence,
	source: string,
	config: ResolvedEngineConfig,
	out: CodeBlockDiagnosticSpan[],
): void {
	const parsed = parseComparisonOperator(cmp.opStr);
	if (!parsed) return;
	const L = classifyOperandStaticInfo(cmp.lhsTok, config);
	const R = classifyOperandStaticInfo(cmp.rhsTok, config);
	const opSpan = offsetRangeToSourceSpan(
		source,
		cmp.opTok.begin,
		Math.max(cmp.opTok.begin + 1, cmp.opTok.end),
	);
	const fullSpan = offsetRangeToSourceSpan(
		source,
		Math.min(cmp.lhsTok.begin, cmp.opTok.begin),
		Math.max(cmp.rhsTok.end, cmp.opTok.end),
	);

	for (const [isNullable, info, sideLabel, stripped] of [
		[
			parsed.lhsNullable,
			L,
			'Left',
			parsed.rhsNullable ? `${parsed.baseOp}?` : parsed.baseOp,
		] as const,
		[
			parsed.rhsNullable,
			R,
			'Right',
			parsed.lhsNullable ? `?${parsed.baseOp}` : parsed.baseOp,
		] as const,
	]) {
		if (isNullable && info.nonNullable) {
			out.push(
				Object.freeze({
					startOffset: opSpan.startOffset,
					endOffset: opSpan.endOffset,
					code: 'WARN_REDUNDANT_NULL_CHECK',
					severity: 'warning',
					issue: `${sideLabel}-side '?' on '${cmp.opStr}' is redundant because '${info.raw}' can never be null or missing.`,
					hint: `Use '${stripped}' instead of '${cmp.opStr}'.`,
					span: opSpan,
				}),
			);
		}
	}

	if (parsed.baseOp === '==' || parsed.baseOp === '!=') {
		const isNumericRangeEq =
			(L.isNumericRange && !R.isNumericRange) || (R.isNumericRange && !L.isNumericRange);
		const isCoarseR = R.temporalGrain !== null && COARSE_GRAINS.has(R.temporalGrain);
		const isCoarseL = L.temporalGrain !== null && COARSE_GRAINS.has(L.temporalGrain);
		const isTempMismatch =
			(L.temporalGrain !== null &&
				R.temporalGrain !== null &&
				(L.temporalGrain !== R.temporalGrain ||
					L.temporalGrain === 'range' ||
					R.temporalGrain === 'range')) ||
			(isCoarseR && L.userPropSubject !== null) ||
			(isCoarseL && R.userPropSubject !== null);
		if (isNumericRangeEq || isTempMismatch) {
			const lRank = L.temporalGrain ? TEMPLATE_GRAIN_RANK[L.temporalGrain] : undefined;
			const rRank = R.temporalGrain ? TEMPLATE_GRAIN_RANK[R.temporalGrain] : undefined;
			const containerOnRight =
				R.isNumericRange ||
				(lRank !== undefined && rRank !== undefined ? rRank > lRank : isCoarseR);
			const memberOp = containerOnRight ? 'in' : 'contains';
			const nullOp = `${parsed.lhsNullable ? '?' : ''}${memberOp}${parsed.rhsNullable ? '?' : ''}`;
			const suggestion =
				parsed.baseOp === '!='
					? `not (${L.raw} ${nullOp} ${R.raw})`
					: `${L.raw} ${nullOp} ${R.raw}`;
			out.push(
				Object.freeze({
					startOffset: fullSpan.startOffset,
					endOffset: fullSpan.endOffset,
					code: 'WARN_GRAIN_MISMATCH_EQ',
					severity: 'warning',
					issue: `"${L.raw} ${cmp.opStr} ${R.raw}" checks exact interval bound equality rather than containment.`,
					hint: `Use '${suggestion}' to test interval containment.`,
					span: fullSpan,
				}),
			);
		}
	}

	if (
		cmp.opStr === '!=' &&
		!EMPTY_CHECK_LITERALS.has(R.raw) &&
		!EMPTY_CHECK_LITERALS.has(L.raw) &&
		Boolean(L.userPropSubject) !== Boolean(R.userPropSubject)
	) {
		const subj = L.userPropSubject ?? R.userPropSubject!;
		const nullNeq = L.userPropSubject ? `${L.raw} ?!= ${R.raw}` : `${L.raw} !=? ${R.raw}`;
		out.push(
			Object.freeze({
				startOffset: fullSpan.startOffset,
				endOffset: fullSpan.endOffset,
				code: 'HINT_PROP_NEQ_EXISTENCE',
				severity: 'hint',
				issue: `"${L.raw} != ${R.raw}" requires "${subj}" to have a valid non-empty value.`,
				hint: `To also include items where "${subj}" is missing or empty, use '${nullNeq}'.`,
				span: fullSpan,
			}),
		);
	}
}
