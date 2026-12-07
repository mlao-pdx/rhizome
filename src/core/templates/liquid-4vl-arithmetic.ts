import {
	assessIsoTemporalString,
	combineScalarOutcomes,
	entryToRuntimeOperand,
	parseTemporalExpr,
	type DurationStep,
	type QueryArithmeticOperator,
	type RuntimeCoercibleOperand,
	type ScalarOutcome,
} from '@core/search';
import type { Context } from 'liquidjs';
import {
	ClosedWorldValueCarrier,
	Computed4VLCarrier,
	OpenWorldPropertyCarrier,
} from './liquid-4vl-tokens';
import { normalizeRelativeTemporalString, TemporalDrop, unwrapLiquidValue } from './temporal-drop';
import { readContextTemporalMeta } from './temporal-liquid-extensions';

interface DurationCarrierLike {
	readonly steps: readonly DurationStep[];
	readonly raw: string;
}

function isDurationCarrierLike(val: unknown): val is DurationCarrierLike {
	return (
		typeof val === 'object' &&
		val !== null &&
		Array.isArray((val as { steps?: unknown }).steps) &&
		typeof (val as { raw?: unknown }).raw === 'string'
	);
}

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

export function liquidOperandTo4VLOutcomes(
	val: unknown,
	ctx?: Context,
): { readonly outcomes: readonly ScalarOutcome[]; readonly closedWorld: boolean } {
	if (val instanceof Computed4VLCarrier) {
		return { outcomes: val.outcomes, closedWorld: val.closedWorld };
	}
	if (val instanceof OpenWorldPropertyCarrier) {
		if (!val.hasOccurrence || val.entries.length === 0) {
			return { outcomes: [{ state: 'vacuous' }], closedWorld: false };
		}
		const out: ScalarOutcome[] = [];
		for (const e of val.entries) {
			if (e.kind === 'null') out.push({ state: 'vacuous' });
			else if (e.kind === 'invalid') out.push({ state: 'invalid' });
			else out.push({ state: 'value', value: entryToRuntimeOperand(e) });
		}
		return {
			outcomes: out.length > 0 ? out : [{ state: 'vacuous' }],
			closedWorld: false,
		};
	}
	if (val instanceof ClosedWorldValueCarrier) {
		const u = unwrapLiquidValue(val.rawValue);
		const arr = Array.isArray(u) ? u : u === null || u === undefined || u === '' ? [] : [u];
		const out: ScalarOutcome[] = [];
		for (const el of arr) {
			const rawEl = unwrapLiquidValue(el);
			if (rawEl === null || rawEl === undefined || rawEl === '') continue;
			const opnd = plainScalarTo4VLRuntimeOperand(rawEl, ctx);
			if (opnd) out.push({ state: 'value', value: opnd });
		}
		return { outcomes: out, closedWorld: true };
	}
	if (isDurationCarrierLike(val)) {
		return {
			outcomes: [
				{ state: 'value', value: { kind: 'duration', steps: val.steps, raw: val.raw } },
			],
			closedWorld: false,
		};
	}
	const u = unwrapLiquidValue(val);
	if (u instanceof TemporalDrop) {
		return {
			outcomes: [
				{
					state: 'value',
					value: { kind: 'temporal', interval: u.toDateInterval(), raw: u.raw },
				},
			],
			closedWorld: false,
		};
	}
	if (isDurationCarrierLike(u)) {
		return {
			outcomes: [{ state: 'value', value: { kind: 'duration', steps: u.steps, raw: u.raw } }],
			closedWorld: false,
		};
	}
	if (u === null || u === undefined || u === '') {
		return { outcomes: [{ state: 'vacuous' }], closedWorld: false };
	}
	if (Array.isArray(u)) {
		if (u.length === 0) return { outcomes: [{ state: 'vacuous' }], closedWorld: false };
		const out: ScalarOutcome[] = [];
		for (const el of u) {
			const rawEl = unwrapLiquidValue(el);
			if (rawEl === null || rawEl === undefined || rawEl === '') {
				out.push({ state: 'vacuous' });
			} else {
				const opnd = plainScalarTo4VLRuntimeOperand(rawEl, ctx);
				out.push(opnd ? { state: 'value', value: opnd } : { state: 'invalid' });
			}
		}
		return { outcomes: out, closedWorld: false };
	}
	const opnd = plainScalarTo4VLRuntimeOperand(u, ctx);
	return {
		outcomes: opnd ? [{ state: 'value', value: opnd }] : [{ state: 'invalid' }],
		closedWorld: false,
	};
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
