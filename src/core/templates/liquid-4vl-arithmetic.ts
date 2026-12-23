import {
	assessIsoTemporalString,
	combineScalarOutcomes,
	entryToRuntimeOperand,
	parseTemporalExpr,
	type QueryArithmeticOperator,
	type RuntimeCoercibleOperand,
	type ScalarExprValue,
	type ScalarOutcome,
	type SetIntervalOperandShape,
} from '@core/search';
import { isAnyUncertainDrop } from '@core/uncertain';
import type { Context } from 'liquidjs';
import { coerceToDurationSpan, isDurationDropInstance } from './duration-drop';
import {
	ClosedWorldValueCarrier,
	Computed4VLCarrier,
	OpenWorldPropertyCarrier,
} from './liquid-4vl-tokens';
import { NumericIntervalDrop } from './numeric-interval-drop';
import { isExportInvalidSentinel } from './export-conflict-sentinel';
import { isExplicitArrayLiteralValue } from './rhizome-array-literal';
import { normalizeRelativeTemporalString, TemporalDrop, unwrapLiquidValue } from './temporal-drop';
import { readContextTemporalMeta } from './temporal-liquid-extensions';
import { PercentScalarCarrier } from './uncertain-liquid-tokens';

export function plainScalarTo4VLRuntimeOperand(
	val: unknown,
	ctx?: Context,
): RuntimeCoercibleOperand | null {
	if (val instanceof TemporalDrop) {
		return { kind: 'temporal', interval: val.toDateInterval(), raw: val.raw };
	}
	if (typeof val === 'number') {
		if (!Number.isFinite(val)) return null;
		return { kind: 'number', value: val === 0 ? 0 : val };
	}
	if (typeof val === 'boolean') {
		return { kind: 'checkbox', value: val };
	}
	if (typeof val === 'string') {
		const trimmed = val.trim();
		const { timeZone, referenceTimeMs } = readContextTemporalMeta(ctx);
		if (assessIsoTemporalString(trimmed, timeZone) !== null) {
			const parsed = parseTemporalExpr(trimmed, {
				allowYearOnly: false,
				allowRelative: false,
				timeZone,
				referenceTimeMs,
			});
			if (parsed.ok) return { kind: 'temporal', interval: parsed.interval, raw: val };
		}
		const norm = normalizeRelativeTemporalString(trimmed);
		if (norm.includes('@')) {
			const parsed = parseTemporalExpr(norm, {
				allowYearOnly: false,
				allowRelative: true,
				timeZone,
				referenceTimeMs,
			});
			if (parsed.ok) return { kind: 'temporal', interval: parsed.interval, raw: val };
		}
		return { kind: 'text', value: val };
	}
	return null;
}

export function plainScalarTo4VLValue(val: unknown, ctx?: Context): ScalarExprValue | null {
	if (isAnyUncertainDrop(val)) {
		return {
			kind: 'uncertain',
			spec: null,
			seedTuple: null,
			drop: val,
			raw: val.toString(),
		};
	}
	if (val instanceof NumericIntervalDrop) {
		return { kind: 'numeric_interval', interval: val.toNumericInterval(), raw: val.raw };
	}
	if (isDurationDropInstance(val)) {
		const span = coerceToDurationSpan(val);
		return span ? { kind: 'duration', span, raw: val.toString() } : null;
	}
	return plainScalarTo4VLRuntimeOperand(val, ctx);
}

export function liquidOperandToSetIntervalShape(
	val: unknown,
	ctx?: Context,
): SetIntervalOperandShape {
	if (isExportInvalidSentinel(val)) {
		return {
			outcomes: [{ state: 'invalid' }],
			closedWorld: false,
			isExplicitSet: false,
			isCollection: false,
		};
	}
	if (val instanceof Computed4VLCarrier) {
		return {
			outcomes: val.outcomes,
			closedWorld: val.closedWorld,
			isExplicitSet: false,
			isCollection: false,
		};
	}
	if (val instanceof OpenWorldPropertyCarrier) {
		if (!val.hasOccurrence || val.entries.length === 0) {
			return {
				outcomes: [{ state: 'vacuous' }],
				closedWorld: false,
				isExplicitSet: false,
				isCollection: false,
			};
		}
		const out: ScalarOutcome[] = [];
		let idx = 0;
		for (const occ of val.occurrences) {
			for (let j = 0; j < occ.typedValues.length; j++) {
				const e = occ.typedValues[j]!;
				if (e.kind === 'null') out.push({ state: 'vacuous' });
				else if (e.kind === 'invalid') out.push({ state: 'invalid' });
				else {
					out.push({
						state: 'value',
						value: entryToRuntimeOperand(e, {
							kind: 'prop',
							docPath: val.docPath,
							lowerPropertyKey: occ.key,
							occurrenceIndex: idx * 1024 + j,
						}),
					});
				}
			}
			idx++;
		}
		if (val.occurrences.length === 0) {
			for (const e of val.entries) {
				if (e.kind === 'null') out.push({ state: 'vacuous' });
				else if (e.kind === 'invalid') out.push({ state: 'invalid' });
				else out.push({ state: 'value', value: entryToRuntimeOperand(e) });
			}
		}
		return {
			outcomes: out.length > 0 ? out : [{ state: 'vacuous' }],
			closedWorld: false,
			isExplicitSet: false,
			isCollection: val.propType === 'multitext' || Array.isArray(val.rawValue),
		};
	}
	if (val instanceof ClosedWorldValueCarrier) {
		const u = unwrapLiquidValue(val.rawValue);
		const isColl = val.isCollection || Array.isArray(u);
		if (!isColl && (u === null || u === undefined)) {
			return {
				outcomes: [{ state: 'vacuous' }],
				closedWorld: false,
				isExplicitSet: false,
				isCollection: false,
			};
		}
		const arr = Array.isArray(u) ? u : u === '' ? [] : [u];
		const out: ScalarOutcome[] = [];
		for (const el of arr) {
			const rawEl = unwrapLiquidValue(el);
			if (rawEl === null || rawEl === undefined || rawEl === '') continue;
			const opnd = plainScalarTo4VLValue(rawEl, ctx);
			if (opnd) out.push({ state: 'value', value: opnd });
		}
		return {
			outcomes: out,
			closedWorld: val.isCollection || val.keyPresent,
			isExplicitSet: false,
			isCollection: isColl,
		};
	}
	if (val instanceof NumericIntervalDrop) {
		return {
			outcomes: [
				{
					state: 'value',
					value: {
						kind: 'numeric_interval',
						interval: val.toNumericInterval(),
						raw: val.raw,
					},
				},
			],
			closedWorld: false,
			isExplicitSet: false,
			isCollection: false,
		};
	}
	if (isDurationDropInstance(val)) {
		const span = coerceToDurationSpan(val);
		return {
			outcomes: span
				? [{ state: 'value', value: { kind: 'duration', span, raw: val.toString() } }]
				: [{ state: 'vacuous' }],
			closedWorld: false,
			isExplicitSet: false,
			isCollection: false,
		};
	}
	if (val instanceof PercentScalarCarrier) {
		return {
			outcomes: [
				{
					state: 'value',
					value: { kind: 'number', value: val.numericValue, isPercent: true },
				},
			],
			closedWorld: false,
			isExplicitSet: false,
			isCollection: false,
		};
	}
	const u = unwrapLiquidValue(val);
	if (u instanceof NumericIntervalDrop) {
		return {
			outcomes: [
				{
					state: 'value',
					value: {
						kind: 'numeric_interval',
						interval: u.toNumericInterval(),
						raw: u.raw,
					},
				},
			],
			closedWorld: false,
			isExplicitSet: false,
			isCollection: false,
		};
	}
	if (u instanceof TemporalDrop) {
		return {
			outcomes: [
				{
					state: 'value',
					value: { kind: 'temporal', interval: u.toDateInterval(), raw: u.raw },
				},
			],
			closedWorld: false,
			isExplicitSet: false,
			isCollection: false,
		};
	}
	if (isDurationDropInstance(u)) {
		const span = coerceToDurationSpan(u);
		return {
			outcomes: span
				? [{ state: 'value', value: { kind: 'duration', span, raw: u.toString() } }]
				: [{ state: 'vacuous' }],
			closedWorld: false,
			isExplicitSet: false,
			isCollection: false,
		};
	}
	if (u === null || u === undefined || u === '') {
		return {
			outcomes: [{ state: 'vacuous' }],
			closedWorld: false,
			isExplicitSet: false,
			isCollection: false,
		};
	}
	if (Array.isArray(u)) {
		const explicit = isExplicitArrayLiteralValue(u) || isExplicitArrayLiteralValue(val);
		const out: ScalarOutcome[] = [];
		const kinds = new Set<string>();
		for (const el of u) {
			const rawEl = unwrapLiquidValue(el);
			if (rawEl === null || rawEl === undefined || rawEl === '') continue;
			const opnd = plainScalarTo4VLValue(rawEl, ctx);
			if (opnd) {
				kinds.add(opnd.kind === 'numeric_interval' ? 'number' : opnd.kind);
				out.push({ state: 'value', value: opnd });
			} else {
				out.push({ state: 'invalid' });
			}
		}
		return {
			outcomes: out,
			closedWorld: true,
			isExplicitSet: explicit,
			isCollection: true,
			isHeterogeneousArrayLiteral: explicit && kinds.size > 1,
		};
	}
	const opnd = plainScalarTo4VLValue(u, ctx);
	return {
		outcomes: opnd ? [{ state: 'value', value: opnd }] : [{ state: 'invalid' }],
		closedWorld: false,
		isExplicitSet: false,
		isCollection: false,
	};
}

export function liquidOperandTo4VLOutcomes(
	val: unknown,
	ctx?: Context,
): { readonly outcomes: readonly ScalarOutcome[]; readonly closedWorld: boolean } {
	const shape = liquidOperandToSetIntervalShape(val, ctx);
	if (shape.isExplicitSet && shape.outcomes.length === 0) {
		return { outcomes: [{ state: 'vacuous' }], closedWorld: false };
	}
	return { outcomes: shape.outcomes, closedWorld: shape.closedWorld };
}

export function evalLiquid4VLArithmetic(
	op: QueryArithmeticOperator,
	lhs: unknown,
	rhs: unknown,
	ctx: Context,
): Computed4VLCarrier {
	const L = liquidOperandTo4VLOutcomes(lhs, ctx);
	const R = liquidOperandTo4VLOutcomes(rhs, ctx);
	const { timeZone } = readContextTemporalMeta(ctx);
	const combined = combineScalarOutcomes(L.outcomes, op, R.outcomes, timeZone);
	return new Computed4VLCarrier(combined, L.closedWorld || R.closedWorld);
}
