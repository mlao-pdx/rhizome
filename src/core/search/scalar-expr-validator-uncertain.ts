import { durationAmountToDaysOrMs } from '../uncertain/static-endpoint-parser';
import { validateUncertainOrdering } from '../uncertain/uncertain-syntax';
import type {
	InferredExprInfo,
	ScalarStaticDomain,
	ScalarValidationEnv,
} from './scalar-expr-validator-subject';
import { parseTemporalExpr } from './temporal';
import type {
	ObsidianPropertyType,
	PredicateNode,
	QueryScalarExpr,
	QueryUncertainExpr,
	SourceSpan,
	ThresholdCompareNode,
} from './types';

type InferChildFn = (
	expr: QueryScalarExpr,
	node: PredicateNode,
	checkClassifierDomainMix: boolean,
	env: ScalarValidationEnv,
) => InferredExprInfo;

function tryConstantEndpointScalar(
	expr: QueryScalarExpr,
	env: ScalarValidationEnv,
	coerceYearAsTemporal: boolean,
): { readonly kind: 'number' | 'percent' | 'duration' | 'temporal'; readonly num: number } | null {
	if (expr.kind === 'number') {
		if (
			coerceYearAsTemporal &&
			!expr.isPercent &&
			Number.isInteger(expr.value) &&
			expr.value >= 1000 &&
			expr.value <= 9999
		) {
			const parsedYear = parseTemporalExpr(String(expr.value), {
				allowYearOnly: true,
				allowRelative: false,
				timeZone: env.resolvedConfig.timeZone,
				referenceTimeMs: env.referenceTimeMs,
			});
			if (parsedYear.ok) {
				return { kind: 'temporal', num: parsedYear.interval.start };
			}
		}
		return { kind: expr.isPercent ? 'percent' : 'number', num: expr.value };
	}
	if (expr.kind === 'duration') {
		const conv = durationAmountToDaysOrMs(expr.amount, expr.unit);
		return { kind: 'duration', num: conv.ms };
	}
	if (expr.kind === 'temporal') {
		const parsed = parseTemporalExpr(expr.raw, {
			allowYearOnly: true,
			allowRelative: true,
			timeZone: env.resolvedConfig.timeZone,
			referenceTimeMs: env.referenceTimeMs,
		});
		if (!parsed.ok) return null;
		return { kind: 'temporal', num: parsed.interval.start };
	}
	return null;
}

export function inferUncertainExprInfo(
	expr: QueryUncertainExpr,
	node: PredicateNode,
	span: SourceSpan | null,
	label: string,
	env: ScalarValidationEnv,
	inferChild: InferChildFn,
): InferredExprInfo {
	const make = (
		domain: ScalarStaticDomain,
		propType: ObsidianPropertyType | null = null,
		extra?: Partial<InferredExprInfo>,
	): InferredExprInfo => ({
		domain,
		propType,
		isFourDigitYear: false,
		isEmptyString: false,
		canBeDuration: domain === 'duration',
		label,
		span,
		hostExpr: null,
		...extra,
	});

	if (expr.arity === 1 && expr.isPercentEvent) {
		const sub = inferChild(expr.lowExpr, node, true, env);
		if (sub.domain === 'error') return make('error');
		return make('checkbox', 'checkbox');
	}

	const rawParts = [expr.minExpr, expr.lowExpr, expr.likelyExpr, expr.highExpr, expr.maxExpr];
	const infos: (InferredExprInfo | null)[] = [];
	for (const p of rawParts) {
		if (!p) {
			infos.push(null);
			continue;
		}
		const inf = inferChild(p, node, true, env);
		if (inf.domain === 'error') return make('error');
		if (
			inf.domain === 'null' ||
			inf.domain === 'checkbox' ||
			inf.domain === 'text' ||
			inf.domain === 'regex' ||
			inf.domain === 'array'
		) {
			env.diagnostics.push({
				code: 'ERROR_TYPE_MISMATCH',
				severity: 'error',
				issue: `Uncertain endpoint "${inf.label}" in "${expr.raw}" has unsupported type ${inf.domain}.`,
				hint: 'Endpoints in ~...~ must be numbers, percentages, durations, or dates.',
				span: inf.span ?? span,
			});
			env.invalidPredicateNodes.add(node);
			return make('error');
		}
		infos.push(inf);
	}

	const nonNullParts = rawParts.filter((p): p is QueryScalarExpr => p !== null);
	const nonNullInfos = infos.filter((x): x is InferredExprInfo => x !== null);

	// Check percent vs plain number literal mixing
	let sawPctLiteral = false;
	let sawPlainNumLiteral = false;
	for (const p of nonNullParts) {
		if (p.kind === 'number') {
			if (p.isPercent) sawPctLiteral = true;
			else sawPlainNumLiteral = true;
		}
	}
	if (sawPctLiteral && sawPlainNumLiteral) {
		env.diagnostics.push({
			code: 'ERROR_TYPE_MISMATCH',
			severity: 'error',
			issue: `Cannot mix percentage and plain number endpoints in "${expr.raw}".`,
			hint: 'Write all endpoints as percentages (e.g. ~2%, 4%, 8%~) or all as plain numbers.',
			span,
		});
		env.invalidPredicateNodes.add(node);
		return make('error');
	}

	const knownDomains = new Set(nonNullInfos.map((i) => i.domain).filter((d) => d !== 'open'));
	if (knownDomains.size > 1) {
		const onlyTemporalAndYear =
			knownDomains.size === 2 &&
			knownDomains.has('temporal') &&
			knownDomains.has('number') &&
			nonNullInfos.every((i) => i.domain !== 'number' || i.isFourDigitYear);
		if (!onlyTemporalAndYear) {
			env.diagnostics.push({
				code: 'ERROR_TYPE_MISMATCH',
				severity: 'error',
				issue: `Endpoints in "${expr.raw}" mix incompatible domains (${[...knownDomains].join(', ')}).`,
				hint: 'All endpoints in an uncertain range must share the same domain.',
				span,
			});
			env.invalidPredicateNodes.add(node);
			return make('error');
		}
	}

	// Constant-fold ordering validation at Pass 1 when all present endpoints are literal constants
	const isTemporalDomain = knownDomains.has('temporal');
	const consts = rawParts.map((p) =>
		p ? tryConstantEndpointScalar(p, env, isTemporalDomain) : null,
	);
	const allConstantsResolved = rawParts.every((p, idx) => p === null || consts[idx] !== null);
	if (allConstantsResolved && consts[1] && consts[3]) {
		const ordErr = validateUncertainOrdering(
			consts[0]?.num ?? null,
			consts[1].num,
			consts[2]?.num ?? null,
			consts[3].num,
			consts[4]?.num ?? null,
			expr.raw,
		);
		if (ordErr !== null) {
			env.diagnostics.push({
				code: 'ERROR_TYPE_MISMATCH',
				severity: 'error',
				issue: ordErr.message,
				hint: ordErr.hint,
				span,
			});
			env.invalidPredicateNodes.add(node);
			return make('error');
		}
	}

	if (knownDomains.has('temporal')) return make('temporal', 'date', { isInterval: true });
	if (knownDomains.has('duration')) return make('duration');
	if (knownDomains.has('number')) return make('number', 'number');
	return make('open');
}

export function validateThresholdCompareNode(
	node: ThresholdCompareNode,
	env: ScalarValidationEnv,
	inferChild: InferChildFn,
): void {
	const dummyPred: PredicateNode = {
		type: 'PREDICATE',
		predicate: {
			kind: 'bare',
			subject: { kind: 'property', key: '', rawKey: '', explicitNamespace: false },
		},
		...(node.span ? { span: node.span } : {}),
	};
	const info = inferChild(node.threshold, dummyPred, true, env);
	if (info.domain === 'error') return;
	if (info.domain !== 'number' && info.domain !== 'open') {
		env.diagnostics.push({
			code: 'ERROR_TYPE_MISMATCH',
			severity: 'error',
			issue: `Confidence threshold "${info.label}" must be a percentage or number between 0 and 1 (got ${info.domain}).`,
			hint: 'Use a percentage threshold such as "(.finish <= 2027-03-15) >= 90%".',
			span: info.span ?? node.span ?? null,
		});
		return;
	}
	if (node.threshold.kind === 'number') {
		const v = node.threshold.value;
		if (v < 0 || v > 1) {
			env.diagnostics.push({
				code: 'ERROR_TYPE_MISMATCH',
				severity: 'error',
				issue: `Confidence threshold "${node.threshold.raw}" must be between 0% and 100% (0.0 to 1.0).`,
				hint: node.threshold.isPercent
					? 'Write a percentage between 0% and 100%.'
					: `Did you mean "${String(v)}%"?`,
				span: node.threshold.span ?? node.span ?? null,
			});
		}
	}
}
