import { getObjectCollectionItems } from './collection-schema';
import { compareDurationSpans } from './duration-algebra';
import {
	filterOccurrencesByKey,
	filterOccurrencesBySelector,
	fromBoolean2VL,
	not4VL,
	reduceElementTruths4VL,
	type Truth4VL,
} from './epistemic-4vl';
import {
	coerceQueryScalarsForProperty,
	resolveQueryScalarValues,
	type GraphEvaluationContext,
} from './graph-evaluator';
import { getInternalFileEpochMs } from './metadata-normalizer';
import { parseFiniteJsonNumber } from './property-assessment';
import {
	combineScalarOutcomes,
	type CompiledScalarExpr,
	type CompiledSubjectPlan,
	type ScalarOutcome,
} from './scalar-expr-plan';
import {
	compareFastDurRegs,
	divideFastDurRegs,
	DUR_POOL_L,
	DUR_POOL_R,
	DUR_REG_L,
	DUR_REG_R,
	evalFastDurationInto,
} from './scalar-expr-fast-duration';
import {
	compareNumbers,
	compareRuntimeOperands4VL,
	entryToRuntimeOperand,
	hostTargetToRuntimeOperand,
	stringifyRuntimeOperand,
	type TemporalCoercionContext,
} from './target-coercion';
import { compareDateIntervals, parseTemporalExpr } from './temporal';
import { shiftDateIntervalBySteps, type CalendarShiftMemo } from './temporal-shift';
import type {
	DateInterval,
	DocumentEvaluationContext,
	NormalizedDocument,
	ObsidianPropertyType,
	PropertyOccurrence,
	QueryComparisonOperator,
	TypedPropertyValue,
} from './types';

function findSingleOccurrenceValue(
	occurrences: readonly PropertyOccurrence[],
	lowerKey: string,
): TypedPropertyValue | 'missing' | 'multi' {
	let found: TypedPropertyValue | 'missing' = 'missing';
	for (let i = 0; i < occurrences.length; i++) {
		const occ = occurrences[i]!;
		if (occ.key !== lowerKey) continue;
		if (found !== 'missing' || occ.typedValues.length > 1) return 'multi';
		found = occ.typedValues.length === 1 ? occ.typedValues[0]! : 'missing';
	}
	return found;
}

const MAX_FAST_EXPR_DEPTH = 64;

interface NumReg {
	tag: 'num' | 'vacuous' | 'invalid' | 'host_vacuous' | 'multi';
	num: number;
}
const NUM_REG_L: NumReg = { tag: 'vacuous', num: 0 };
const NUM_REG_R: NumReg = { tag: 'vacuous', num: 0 };
const NUM_REG_POOL_L: readonly NumReg[] = Array.from({ length: MAX_FAST_EXPR_DEPTH }, () => ({
	tag: 'vacuous',
	num: 0,
}));
const NUM_REG_POOL_R: readonly NumReg[] = Array.from({ length: MAX_FAST_EXPR_DEPTH }, () => ({
	tag: 'vacuous',
	num: 0,
}));

function evalFastNumericInto(
	expr: CompiledScalarExpr,
	doc: NormalizedDocument,
	out: NumReg,
	timeZone = 'UTC',
	memo?: CalendarShiftMemo,
	depth = 0,
): void {
	if (expr.tier === 1) {
		if (expr.singleNumber !== null) {
			out.tag = 'num';
			out.num = expr.singleNumber;
			return;
		}
		if (expr.outcomes.length === 1) {
			const s = expr.outcomes[0]!.state;
			if (s === 'vacuous' || s === 'invalid' || s === 'host_vacuous') {
				out.tag = s;
				return;
			}
		}
		out.tag = 'multi';
		return;
	}
	if (expr.tier === 2 || depth >= MAX_FAST_EXPR_DEPTH) {
		out.tag = 'multi';
		return;
	}
	if (expr.kind === 'subject') {
		const subj = expr.subject;
		if (subj.kind === 'file_field' && subj.field === 'size') {
			out.tag = 'num';
			out.num = doc.file.size;
			return;
		}
		if (subj.kind !== 'property') {
			out.tag = 'multi';
			return;
		}
		const single = findSingleOccurrenceValue(doc.propertyOccurrences, subj.key);
		if (single === 'multi') {
			out.tag = 'multi';
			return;
		}
		if (single === 'missing' || single.kind === 'null') {
			out.tag = 'vacuous';
			return;
		}
		if (single.kind === 'invalid') {
			out.tag = 'invalid';
			return;
		}
		if (single.kind === 'number') {
			out.tag = 'num';
			out.num = single.value;
			return;
		}
		if (subj.unassigned && (single.kind === 'date' || single.kind === 'datetime')) {
			out.tag = 'multi';
			return;
		}
		if (subj.unassigned && single.kind === 'text') {
			const n = parseFiniteJsonNumber(single.value);
			if (n === null) {
				out.tag = 'multi';
			} else {
				out.tag = 'num';
				out.num = n;
			}
			return;
		}
		out.tag = 'invalid';
		return;
	}

	if (
		expr.operator === '/' &&
		depth < DUR_POOL_L.length &&
		isFastDurationCandidate(expr.lhs) &&
		isFastDurationCandidate(expr.rhs)
	) {
		const dL = DUR_POOL_L[depth]!;
		evalFastDurationInto(
			expr.lhs,
			doc,
			timeZone,
			memo,
			evalFastTemporalInto,
			evalFastNumericInto,
			isFastDurationCandidate,
			dL,
			depth,
		);
		if (dL.tag === 'multi') {
			out.tag = 'multi';
			return;
		}
		const dR = DUR_POOL_R[depth]!;
		evalFastDurationInto(
			expr.rhs,
			doc,
			timeZone,
			memo,
			evalFastTemporalInto,
			evalFastNumericInto,
			isFastDurationCandidate,
			dR,
			depth,
		);
		if (dR.tag === 'multi') {
			out.tag = 'multi';
			return;
		}
		if (dL.tag === 'host_vacuous' || dR.tag === 'host_vacuous') {
			out.tag = 'host_vacuous';
			return;
		}
		if (dL.tag === 'invalid' || dR.tag === 'invalid') {
			out.tag = 'invalid';
			return;
		}
		if (dL.tag === 'vacuous' || dR.tag === 'vacuous') {
			out.tag = 'vacuous';
			return;
		}
		const ratio = divideFastDurRegs(dL, dR, memo);
		if (ratio === null) {
			out.tag = 'vacuous';
			return;
		}
		out.tag = 'num';
		out.num = ratio;
		return;
	}

	const lReg = NUM_REG_POOL_L[depth]!;
	evalFastNumericInto(expr.lhs, doc, lReg, timeZone, memo, depth + 1);
	if (lReg.tag === 'multi') {
		out.tag = 'multi';
		return;
	}
	const rReg = NUM_REG_POOL_R[depth]!;
	evalFastNumericInto(expr.rhs, doc, rReg, timeZone, memo, depth + 1);
	if (rReg.tag === 'multi') {
		out.tag = 'multi';
		return;
	}
	if (lReg.tag === 'host_vacuous' || rReg.tag === 'host_vacuous') {
		out.tag = 'host_vacuous';
		return;
	}
	if (lReg.tag === 'invalid' || rReg.tag === 'invalid') {
		out.tag = 'invalid';
		return;
	}
	if (lReg.tag === 'vacuous' || rReg.tag === 'vacuous') {
		out.tag = 'vacuous';
		return;
	}
	const op = expr.operator;
	if ((op === '/' || op === '%') && rReg.num === 0) {
		out.tag = 'vacuous';
		return;
	}
	const v =
		op === '*'
			? lReg.num * rReg.num
			: op === '/'
				? lReg.num / rReg.num
				: op === '%'
					? lReg.num % rReg.num
					: op === '+'
						? lReg.num + rReg.num
						: lReg.num - rReg.num;
	if (!Number.isFinite(v)) {
		out.tag = 'vacuous';
		return;
	}
	out.tag = 'num';
	out.num = v === 0 ? 0 : v;
}

interface TempReg {
	tag: 'int' | 'vacuous' | 'invalid' | 'host_vacuous' | 'multi';
	interval: DateInterval | null;
}
const TEMP_REG_L: TempReg = { tag: 'vacuous', interval: null };
const TEMP_REG_R: TempReg = { tag: 'vacuous', interval: null };
const TEMP_REG_POOL: readonly TempReg[] = Array.from({ length: MAX_FAST_EXPR_DEPTH }, () => ({
	tag: 'vacuous',
	interval: null,
}));

function evalFastTemporalInto(
	expr: CompiledScalarExpr,
	doc: NormalizedDocument,
	timeZone: string,
	memo: CalendarShiftMemo | undefined,
	out: TempReg,
	depth = 0,
	strictNormalizedOnly = false,
): void {
	if (expr.tier === 1) {
		if (expr.singleInterval !== null) {
			out.tag = 'int';
			out.interval = expr.singleInterval;
			return;
		}
		if (expr.outcomes.length === 1) {
			const s = expr.outcomes[0]!.state;
			if (s === 'vacuous' || s === 'invalid' || s === 'host_vacuous') {
				out.tag = s;
				out.interval = null;
				return;
			}
		}
		out.tag = 'multi';
		out.interval = null;
		return;
	}
	if (expr.tier === 2 || depth >= MAX_FAST_EXPR_DEPTH) {
		out.tag = 'multi';
		out.interval = null;
		return;
	}
	if (expr.kind === 'subject') {
		const subj = expr.subject;
		if (subj.kind === 'file_field' && (subj.field === 'created' || subj.field === 'modified')) {
			const epochs = getInternalFileEpochMs(doc.file);
			if (epochs !== undefined) {
				const ms = subj.field === 'created' ? epochs.ctime : epochs.mtime;
				out.tag = 'int';
				out.interval = { start: ms, end: ms + 1, grain: 'ms', raw: '' };
				return;
			}
			const parsed = parseTemporalExpr(String(doc.file[subj.field]), {
				allowYearOnly: false,
				allowRelative: false,
				timeZone,
			});
			out.tag = parsed.ok ? 'int' : 'vacuous';
			out.interval = parsed.ok ? parsed.interval : null;
			return;
		}
		if (subj.kind !== 'property') {
			out.tag = 'multi';
			return;
		}
		const single = findSingleOccurrenceValue(doc.propertyOccurrences, subj.key);
		if (single === 'multi') {
			out.tag = 'multi';
			return;
		}
		if (single === 'missing' || single.kind === 'null') {
			out.tag = 'vacuous';
			return;
		}
		if (single.kind === 'invalid') {
			out.tag = 'invalid';
			return;
		}
		if (single.kind === 'date' || single.kind === 'datetime') {
			out.tag = 'int';
			out.interval = single.interval;
			return;
		}
		if (subj.unassigned) {
			if (strictNormalizedOnly) {
				out.tag = 'multi';
				out.interval = null;
				return;
			}
			if (single.kind === 'text') {
				const p = parseTemporalExpr(single.value, {
					allowYearOnly: true,
					allowRelative: false,
					timeZone,
				});
				out.tag = p.ok ? 'int' : 'invalid';
				out.interval = p.ok ? p.interval : null;
				return;
			}
			if (
				single.kind === 'number' &&
				Number.isSafeInteger(single.value) &&
				single.value >= 1000 &&
				single.value <= 9999
			) {
				const p = parseTemporalExpr(String(single.value), {
					allowYearOnly: true,
					allowRelative: false,
					timeZone,
				});
				out.tag = p.ok ? 'int' : 'invalid';
				out.interval = p.ok ? p.interval : null;
				return;
			}
		}
		out.tag = 'invalid';
		return;
	}

	if (expr.operator !== '+' && expr.operator !== '-') {
		out.tag = 'multi';
		return;
	}
	const rDur = expr.rhs.tier === 1 ? expr.rhs.singleDurationSteps : null;
	const lDur = expr.operator === '+' && expr.lhs.tier === 1 ? expr.lhs.singleDurationSteps : null;
	if (!rDur && !lDur) {
		out.tag = 'multi';
		return;
	}
	const baseExpr = rDur ? expr.lhs : expr.rhs;
	const steps = (rDur ?? lDur)!;
	const sign: 1 | -1 = rDur && expr.operator === '-' ? -1 : 1;

	const subReg = TEMP_REG_POOL[depth]!;
	evalFastTemporalInto(baseExpr, doc, timeZone, memo, subReg, depth + 1, strictNormalizedOnly);
	if (subReg.tag !== 'int' || !subReg.interval) {
		out.tag = subReg.tag;
		out.interval = null;
		return;
	}
	const shifted = shiftDateIntervalBySteps(subReg.interval, steps, sign, timeZone, memo);
	if (!shifted) {
		out.tag = 'vacuous';
		out.interval = null;
		return;
	}
	out.tag = 'int';
	out.interval = shifted;
}

export function hasKnownDurationDomain(expr: CompiledScalarExpr): boolean {
	if (expr.tier === 1) return expr.singleDurationSpan !== null;
	if (expr.tier === 2 || expr.kind === 'subject') return false;
	const op = expr.operator;
	if (op === '%') return false;
	if (op === '*') return hasKnownDurationDomain(expr.lhs) || hasKnownDurationDomain(expr.rhs);
	if (op === '/') return hasKnownDurationDomain(expr.lhs) && hasKnownNumericDomain(expr.rhs);
	if (op === '+') return hasKnownDurationDomain(expr.lhs) && hasKnownDurationDomain(expr.rhs);
	// op === '-'
	return (
		(hasKnownDurationDomain(expr.lhs) && hasKnownDurationDomain(expr.rhs)) ||
		((hasKnownTemporalDomain(expr.lhs) || hasKnownTemporalDomain(expr.rhs)) &&
			!hasKnownDurationDomain(expr.lhs) &&
			!hasKnownDurationDomain(expr.rhs))
	);
}

export function hasKnownNumericDomain(expr: CompiledScalarExpr): boolean {
	if (expr.tier === 1) return expr.singleNumber !== null;
	if (expr.tier === 2) return false;
	if (expr.kind === 'subject') {
		return (
			(expr.subject.kind === 'property' &&
				!expr.subject.unassigned &&
				expr.subject.propType === 'number') ||
			(expr.subject.kind === 'file_field' && expr.subject.field === 'size')
		);
	}
	if (expr.operator === '%') return true;
	if (expr.operator === '/') {
		if (hasKnownDurationDomain(expr.lhs) && hasKnownDurationDomain(expr.rhs)) return true;
	}
	return hasKnownNumericDomain(expr.lhs) && hasKnownNumericDomain(expr.rhs);
}

export function hasKnownTemporalDomain(expr: CompiledScalarExpr): boolean {
	if (expr.tier === 1) return expr.singleInterval !== null;
	if (expr.tier === 2) return false;
	if (expr.kind === 'subject') {
		return (
			(expr.subject.kind === 'property' &&
				!expr.subject.unassigned &&
				(expr.subject.propType === 'date' || expr.subject.propType === 'datetime')) ||
			(expr.subject.kind === 'file_field' &&
				(expr.subject.field === 'created' || expr.subject.field === 'modified'))
		);
	}
	if (expr.operator !== '+' && expr.operator !== '-') return false;
	if (hasKnownDurationDomain(expr.rhs) && !hasKnownDurationDomain(expr.lhs)) return true;
	if (
		expr.operator === '+' &&
		hasKnownDurationDomain(expr.lhs) &&
		!hasKnownDurationDomain(expr.rhs)
	) {
		return true;
	}
	return false;
}

export function isFastDurationCandidate(expr: CompiledScalarExpr): boolean {
	if (expr.tier === 1) {
		if (expr.singleDurationSpan !== null) return true;
		return (
			expr.outcomes.length === 1 &&
			(expr.outcomes[0]!.state === 'vacuous' ||
				expr.outcomes[0]!.state === 'invalid' ||
				expr.outcomes[0]!.state === 'host_vacuous')
		);
	}
	if (expr.tier === 2 || expr.kind === 'subject') return false;
	const op = expr.operator;
	if (op === '%') return false;
	if (op === '+') {
		return isFastDurationCandidate(expr.lhs) && isFastDurationCandidate(expr.rhs);
	}
	if (op === '*') {
		return (
			(isFastDurationCandidate(expr.lhs) && isFastNumericCandidate(expr.rhs)) ||
			(isFastNumericCandidate(expr.lhs) && isFastDurationCandidate(expr.rhs))
		);
	}
	if (op === '/') {
		return (
			isFastDurationCandidate(expr.lhs) &&
			hasKnownNumericDomain(expr.rhs) &&
			isFastNumericCandidate(expr.rhs)
		);
	}
	return (
		(isFastDurationCandidate(expr.lhs) && isFastDurationCandidate(expr.rhs)) ||
		((hasKnownTemporalDomain(expr.lhs) || hasKnownTemporalDomain(expr.rhs)) &&
			isFastTemporalCandidate(expr.lhs) &&
			isFastTemporalCandidate(expr.rhs))
	);
}

export function isFastNumericCandidate(expr: CompiledScalarExpr): boolean {
	if (expr.tier === 1) {
		if (expr.singleNumber !== null) return true;
		return (
			expr.outcomes.length === 1 &&
			(expr.outcomes[0]!.state === 'vacuous' ||
				expr.outcomes[0]!.state === 'invalid' ||
				expr.outcomes[0]!.state === 'host_vacuous')
		);
	}
	if (expr.tier === 2) return false;
	if (expr.kind === 'subject') {
		return (
			(expr.subject.kind === 'property' &&
				(expr.subject.propType === 'number' || expr.subject.unassigned)) ||
			(expr.subject.kind === 'file_field' && expr.subject.field === 'size')
		);
	}
	if (
		expr.operator === '/' &&
		isFastDurationCandidate(expr.lhs) &&
		isFastDurationCandidate(expr.rhs)
	) {
		return true;
	}
	return (
		!hasKnownDurationDomain(expr.lhs) &&
		!hasKnownDurationDomain(expr.rhs) &&
		!hasKnownTemporalDomain(expr.lhs) &&
		!hasKnownTemporalDomain(expr.rhs) &&
		isFastNumericCandidate(expr.lhs) &&
		isFastNumericCandidate(expr.rhs)
	);
}

export function isFastTemporalCandidate(expr: CompiledScalarExpr): boolean {
	if (expr.tier === 1) {
		if (expr.singleInterval !== null) return true;
		return (
			expr.outcomes.length === 1 &&
			(expr.outcomes[0]!.state === 'vacuous' ||
				expr.outcomes[0]!.state === 'invalid' ||
				expr.outcomes[0]!.state === 'host_vacuous')
		);
	}
	if (expr.tier === 2) return false;
	if (expr.kind === 'subject') {
		return (
			(expr.subject.kind === 'property' &&
				(expr.subject.propType === 'date' ||
					expr.subject.propType === 'datetime' ||
					expr.subject.unassigned)) ||
			(expr.subject.kind === 'file_field' &&
				(expr.subject.field === 'created' || expr.subject.field === 'modified'))
		);
	}
	if (expr.operator !== '+' && expr.operator !== '-') return false;
	if (expr.rhs.tier === 1 && expr.rhs.singleDurationSteps !== null) {
		return isFastTemporalCandidate(expr.lhs);
	}
	if (expr.operator === '+' && expr.lhs.tier === 1 && expr.lhs.singleDurationSteps !== null) {
		return isFastTemporalCandidate(expr.rhs);
	}
	return false;
}

export function rawScalarToTypedEntries(
	rawVal: unknown,
	propType: ObsidianPropertyType,
	timeZone: string,
	referenceTimeMs: number,
): TypedPropertyValue[] {
	if (rawVal === null || rawVal === undefined || rawVal === '') return [{ kind: 'null' }];
	if (Array.isArray(rawVal)) {
		if (rawVal.length === 0) return [{ kind: 'null' }];
		const out: TypedPropertyValue[] = [];
		for (const el of rawVal)
			out.push(...rawScalarToTypedEntries(el, propType, timeZone, referenceTimeMs));
		return out;
	}
	switch (propType) {
		case 'checkbox':
			return typeof rawVal === 'boolean'
				? [{ kind: 'checkbox', value: rawVal, raw: String(rawVal) }]
				: [{ kind: 'null' }];
		case 'number':
			return typeof rawVal === 'number' && Number.isFinite(rawVal)
				? [{ kind: 'number', value: rawVal, raw: String(rawVal) }]
				: [{ kind: 'null' }];
		case 'date':
		case 'datetime': {
			if (typeof rawVal !== 'string') return [{ kind: 'null' }];
			const parsed = parseTemporalExpr(rawVal, {
				allowYearOnly: false,
				allowRelative: false,
				timeZone,
				referenceTimeMs,
			});
			return parsed.ok
				? [{ kind: propType, interval: parsed.interval, raw: rawVal }]
				: [{ kind: 'null' }];
		}
		case 'text':
		case 'multitext':
			return typeof rawVal === 'string' ||
				typeof rawVal === 'number' ||
				typeof rawVal === 'boolean'
				? [{ kind: 'text', value: String(rawVal) }]
				: [{ kind: 'null' }];
	}
}

function entriesToOutcomes(
	entries: readonly TypedPropertyValue[],
	closedWorld: boolean,
): ScalarOutcome[] {
	const out: ScalarOutcome[] = [];
	for (let i = 0; i < entries.length; i++) {
		const e = entries[i]!;
		if (e.kind === 'null') {
			if (!closedWorld) out.push({ state: 'vacuous' });
		} else if (e.kind === 'invalid') {
			if (!closedWorld) out.push({ state: 'invalid' });
		} else {
			out.push({ state: 'value', value: entryToRuntimeOperand(e) });
		}
	}
	if (!closedWorld && out.length === 0) out.push({ state: 'vacuous' });
	return out;
}

function evalSubjectOutcomes(
	subj: CompiledSubjectPlan,
	doc: NormalizedDocument,
	ctx: DocumentEvaluationContext | undefined,
	activeItem: Record<string, unknown> | null,
): readonly ScalarOutcome[] {
	switch (subj.kind) {
		case 'property': {
			const occs = filterOccurrencesByKey(doc.propertyOccurrences, subj.key);
			if (occs.length === 0) return [{ state: 'vacuous' }];
			const entries: TypedPropertyValue[] = [];
			for (let i = 0; i < occs.length; i++) entries.push(...occs[i]!.typedValues);
			return entriesToOutcomes(entries, false);
		}
		case 'classifier': {
			const occs = filterOccurrencesBySelector(doc.propertyOccurrences, subj.selector);
			if (occs.length === 0) return [{ state: 'vacuous' }];
			const entries: TypedPropertyValue[] = [];
			for (let i = 0; i < occs.length; i++) {
				for (const tv of occs[i]!.typedValues) {
					if (
						subj.wildcardKey &&
						tv.kind === 'invalid' &&
						tv.expectedType !== subj.propType
					) {
						continue;
					}
					entries.push(tv);
				}
			}
			return entriesToOutcomes(entries, false);
		}
		case 'string_collection':
			return doc[subj.collection].map((s) => ({
				state: 'value',
				value: { kind: 'text', value: s },
			}));
		case 'object_collection':
			return [];
		case 'file_field': {
			const rawVal = doc.file[subj.field];
			const epochs =
				subj.field === 'created' || subj.field === 'modified'
					? getInternalFileEpochMs(doc.file)
					: undefined;
			if (epochs !== undefined) {
				const ms = subj.field === 'created' ? epochs.ctime : epochs.mtime;
				return [
					{
						state: 'value',
						value: {
							kind: 'temporal',
							interval: { start: ms, end: ms + 1, grain: 'ms', raw: String(rawVal) },
							raw: String(rawVal),
						},
					},
				];
			}
			return entriesToOutcomes(
				rawScalarToTypedEntries(rawVal, subj.propType, subj.timeZone, subj.referenceTimeMs),
				true,
			);
		}
		case 'collection_field': {
			const items = getObjectCollectionItems(doc, subj.collection, ctx?.backlinks);
			const out: ScalarOutcome[] = [];
			for (let i = 0; i < items.length; i++) {
				const v = items[i]![subj.field];
				if (v === null || v === undefined || v === '') continue;
				for (const tv of rawScalarToTypedEntries(
					v,
					subj.propType,
					subj.timeZone,
					subj.referenceTimeMs,
				)) {
					if (tv.kind !== 'null' && tv.kind !== 'invalid') {
						out.push({ state: 'value', value: entryToRuntimeOperand(tv) });
					}
				}
			}
			return out;
		}
		case 'item_field': {
			const itemVal = activeItem ? activeItem[subj.field] : undefined;
			return entriesToOutcomes(
				rawScalarToTypedEntries(
					itemVal,
					subj.propType,
					subj.timeZone,
					subj.referenceTimeMs,
				),
				!subj.nullable,
			);
		}
	}
}

function evalScalarExprOutcomes(
	expr: CompiledScalarExpr,
	doc: NormalizedDocument,
	ctx: DocumentEvaluationContext | undefined,
	activeItem: Record<string, unknown> | null,
	memo?: CalendarShiftMemo,
): readonly ScalarOutcome[] {
	if (expr.tier === 1) return expr.outcomes;

	if (expr.tier === 2) {
		const graphCtx = ctx?.graphContext as GraphEvaluationContext | undefined;
		if (!graphCtx) return [{ state: 'query_empty' }];
		const cached = graphCtx.queryScalarCache.get(expr) as readonly ScalarOutcome[] | undefined;
		if (cached !== undefined) return cached;

		let computed: readonly ScalarOutcome[];
		if (expr.kind === 'query_ref') {
			const scalars = resolveQueryScalarValues(
				graphCtx.priorQueryDocs?.get(expr.queryName),
				expr.segments,
				graphCtx.getBacklinksForDoc,
			);
			const coerced = coerceQueryScalarsForProperty(
				scalars,
				expr.expectedPropType ?? 'text',
				expr.timeZone,
				expr.referenceTimeMs,
				expr.expectedPropType === null,
			);
			computed =
				coerced.length === 0
					? [{ state: 'query_empty' }]
					: coerced.map((c) => ({
							state: 'value',
							value: hostTargetToRuntimeOperand(c),
						}));
		} else {
			computed = combineScalarOutcomes(
				evalScalarExprOutcomes(expr.lhs, doc, ctx, activeItem, memo),
				expr.operator,
				evalScalarExprOutcomes(expr.rhs, doc, ctx, activeItem, memo),
				expr.timeZone,
				memo,
			);
		}
		graphCtx.queryScalarCache.set(expr, computed);
		return computed;
	}

	if (expr.kind === 'subject') {
		return evalSubjectOutcomes(expr.subject, doc, ctx, activeItem);
	}
	return combineScalarOutcomes(
		evalScalarExprOutcomes(expr.lhs, doc, ctx, activeItem, memo),
		expr.operator,
		evalScalarExprOutcomes(expr.rhs, doc, ctx, activeItem, memo),
		expr.timeZone,
		memo,
	);
}

function tryEvalOrderingExtrema4VL(
	lhsOutcomes: readonly ScalarOutcome[],
	op: '<' | '<=' | '>' | '>=',
	rhsOutcomes: readonly ScalarOutcome[],
	temporalCtx: TemporalCoercionContext,
): Truth4VL | null {
	let sawNum = false;
	let sawTemp = false;
	for (let s = 0; s < 2; s++) {
		const side = s === 0 ? lhsOutcomes : rhsOutcomes;
		for (let i = 0; i < side.length; i++) {
			const o = side[i]!;
			if (o.state !== 'value') continue;
			if (o.value.kind === 'number') sawNum = true;
			else if (o.value.kind === 'temporal') sawTemp = true;
			else if (o.value.kind === 'checkbox' || o.value.kind === 'duration') return null;
		}
	}
	if (sawNum && !sawTemp) {
		let lMin = Infinity,
			lMax = -Infinity,
			lValid = false,
			lInv = false;
		for (let i = 0; i < lhsOutcomes.length; i++) {
			const o = lhsOutcomes[i]!;
			if (o.state === 'vacuous') continue;
			if (o.state !== 'value') {
				lInv = true;
				continue;
			}
			const n =
				o.value.kind === 'number'
					? o.value.value
					: o.value.kind === 'text'
						? parseFiniteJsonNumber(o.value.value)
						: null;
			if (n === null) lInv = true;
			else {
				lValid = true;
				if (n < lMin) lMin = n;
				if (n > lMax) lMax = n;
			}
		}
		let rMin = Infinity,
			rMax = -Infinity,
			rValid = false,
			rInv = false;
		for (let i = 0; i < rhsOutcomes.length; i++) {
			const o = rhsOutcomes[i]!;
			if (o.state === 'vacuous') continue;
			if (o.state !== 'value') {
				rInv = true;
				continue;
			}
			const n =
				o.value.kind === 'number'
					? o.value.value
					: o.value.kind === 'text'
						? parseFiniteJsonNumber(o.value.value)
						: null;
			if (n === null) rInv = true;
			else {
				rValid = true;
				if (n < rMin) rMin = n;
				if (n > rMax) rMax = n;
			}
		}
		if (!lValid || !rValid) return null;
		const hit =
			op === '<'
				? lMin < rMax
				: op === '<='
					? lMin <= rMax
					: op === '>'
						? lMax > rMin
						: lMax >= rMin;
		return hit ? 'TRUE' : lInv || rInv ? 'INVALID' : 'FALSE';
	}
	if (sawTemp && !sawNum) {
		const parseIntv = (
			o: ScalarOutcome,
			isRhs: boolean,
		): DateInterval | 'vacuous' | 'invalid' => {
			if (o.state === 'vacuous') return 'vacuous';
			if (o.state !== 'value') return 'invalid';
			if (o.value.kind === 'temporal') return o.value.interval;
			if (o.value.kind === 'text') {
				const p = parseTemporalExpr(o.value.value, {
					allowYearOnly: true,
					allowRelative: isRhs,
					timeZone: temporalCtx.timeZone,
					referenceTimeMs: isRhs ? temporalCtx.referenceTimeMs : undefined,
				});
				return p.ok ? p.interval : 'invalid';
			}
			return 'invalid';
		};
		let lMinEnd = Infinity,
			lMaxStart = -Infinity,
			lValid = false,
			lInv = false;
		for (let i = 0; i < lhsOutcomes.length; i++) {
			const r = parseIntv(lhsOutcomes[i]!, false);
			if (r === 'vacuous') continue;
			if (r === 'invalid') lInv = true;
			else {
				lValid = true;
				if (r.end < lMinEnd) lMinEnd = r.end;
				if (r.start > lMaxStart) lMaxStart = r.start;
			}
		}
		let rMaxStart = -Infinity,
			rMaxEnd = -Infinity,
			rMinStart = Infinity,
			rMinEnd = Infinity,
			rValid = false,
			rInv = false;
		for (let i = 0; i < rhsOutcomes.length; i++) {
			const r = parseIntv(rhsOutcomes[i]!, true);
			if (r === 'vacuous') continue;
			if (r === 'invalid') rInv = true;
			else {
				rValid = true;
				if (r.start > rMaxStart) rMaxStart = r.start;
				if (r.end > rMaxEnd) rMaxEnd = r.end;
				if (r.start < rMinStart) rMinStart = r.start;
				if (r.end < rMinEnd) rMinEnd = r.end;
			}
		}
		if (!lValid || !rValid) return null;
		const hit =
			op === '<'
				? lMinEnd <= rMaxStart
				: op === '<='
					? lMinEnd <= rMaxEnd
					: op === '>'
						? lMaxStart >= rMinEnd
						: lMaxStart >= rMinStart;
		return hit ? 'TRUE' : lInv || rInv ? 'INVALID' : 'FALSE';
	}
	return null;
}

export function evalGeneralCompare4VL(
	lhsExpr: CompiledScalarExpr,
	operator: QueryComparisonOperator,
	rhsExpr: CompiledScalarExpr,
	compiledRegex: RegExp | null,
	fastKind: 'numeric' | 'temporal' | 'duration' | 'none',
	doc: NormalizedDocument,
	ctx: DocumentEvaluationContext | undefined,
	activeItem: Record<string, unknown> | null,
	temporalCtx: TemporalCoercionContext,
	memo?: CalendarShiftMemo,
): Truth4VL {
	const baseOp: Exclude<QueryComparisonOperator, '!='> = operator === '!=' ? '==' : operator;

	if (fastKind === 'numeric' && baseOp !== 'contains' && baseOp !== 'matches') {
		evalFastNumericInto(lhsExpr, doc, NUM_REG_L, temporalCtx.timeZone, memo);
		if (NUM_REG_L.tag !== 'multi') {
			evalFastNumericInto(rhsExpr, doc, NUM_REG_R, temporalCtx.timeZone, memo);
			if (NUM_REG_R.tag !== 'multi') {
				if (NUM_REG_L.tag === 'host_vacuous' || NUM_REG_R.tag === 'host_vacuous') {
					return 'VACUOUS';
				}
				if (NUM_REG_L.tag === 'invalid' || NUM_REG_R.tag === 'invalid') return 'INVALID';
				if (NUM_REG_L.tag === 'vacuous' || NUM_REG_R.tag === 'vacuous') return 'VACUOUS';
				const res = fromBoolean2VL(compareNumbers(NUM_REG_L.num, baseOp, NUM_REG_R.num));
				return operator === '!=' ? not4VL(res) : res;
			}
		}
	} else if (fastKind === 'temporal' && baseOp !== 'contains' && baseOp !== 'matches') {
		evalFastTemporalInto(lhsExpr, doc, temporalCtx.timeZone, memo, TEMP_REG_L);
		if (TEMP_REG_L.tag !== 'multi') {
			evalFastTemporalInto(rhsExpr, doc, temporalCtx.timeZone, memo, TEMP_REG_R);
			if (TEMP_REG_R.tag !== 'multi') {
				if (TEMP_REG_L.tag === 'host_vacuous' || TEMP_REG_R.tag === 'host_vacuous') {
					return 'VACUOUS';
				}
				if (TEMP_REG_L.tag === 'invalid' || TEMP_REG_R.tag === 'invalid') return 'INVALID';
				if (TEMP_REG_L.tag === 'vacuous' || TEMP_REG_R.tag === 'vacuous') return 'VACUOUS';
				const res = fromBoolean2VL(
					compareDateIntervals(TEMP_REG_L.interval!, baseOp, TEMP_REG_R.interval!),
				);
				return operator === '!=' ? not4VL(res) : res;
			}
		}
	} else if (fastKind === 'duration' && baseOp !== 'contains' && baseOp !== 'matches') {
		evalFastDurationInto(
			lhsExpr,
			doc,
			temporalCtx.timeZone,
			memo,
			evalFastTemporalInto,
			evalFastNumericInto,
			isFastDurationCandidate,
			DUR_REG_L,
		);
		if (DUR_REG_L.tag !== 'multi') {
			evalFastDurationInto(
				rhsExpr,
				doc,
				temporalCtx.timeZone,
				memo,
				evalFastTemporalInto,
				evalFastNumericInto,
				isFastDurationCandidate,
				DUR_REG_R,
			);
			if (DUR_REG_R.tag !== 'multi') {
				if (DUR_REG_L.tag === 'host_vacuous' || DUR_REG_R.tag === 'host_vacuous') {
					return 'VACUOUS';
				}
				if (DUR_REG_L.tag === 'invalid' || DUR_REG_R.tag === 'invalid') return 'INVALID';
				if (DUR_REG_L.tag === 'vacuous' || DUR_REG_R.tag === 'vacuous') return 'VACUOUS';
				const cmp = compareFastDurRegs(DUR_REG_L, baseOp, DUR_REG_R, memo);
				if (cmp === null) return 'VACUOUS';
				const res = fromBoolean2VL(cmp);
				return operator === '!=' ? not4VL(res) : res;
			}
		}
	}

	if (baseOp === 'matches') {
		const lhsOutcomes = evalScalarExprOutcomes(lhsExpr, doc, ctx, activeItem, memo);
		if (lhsOutcomes.some((o) => o.state === 'host_vacuous')) return 'VACUOUS';
		if (lhsOutcomes.some((o) => o.state === 'query_empty')) {
			return lhsExpr.closedWorldSubject ? 'FALSE' : 'VACUOUS';
		}
		if (lhsOutcomes.length === 0) return 'FALSE';
		const truths: Truth4VL[] = [];
		for (const o of lhsOutcomes) {
			if (o.state === 'vacuous') truths.push('VACUOUS');
			else if (o.state === 'invalid' || o.state !== 'value' || o.value.kind === 'duration') {
				truths.push('INVALID');
			} else {
				const hit =
					compiledRegex !== null && compiledRegex.test(stringifyRuntimeOperand(o.value));
				if (hit) return 'TRUE';
				truths.push('FALSE');
			}
		}
		return reduceElementTruths4VL(truths);
	}

	const lhsOutcomes = evalScalarExprOutcomes(lhsExpr, doc, ctx, activeItem, memo);
	const rhsOutcomes = evalScalarExprOutcomes(rhsExpr, doc, ctx, activeItem, memo);

	if (
		lhsOutcomes.some((o) => o.state === 'host_vacuous') ||
		rhsOutcomes.some((o) => o.state === 'host_vacuous')
	) {
		return 'VACUOUS';
	}
	if (lhsOutcomes.some((o) => o.state === 'query_empty')) {
		return rhsExpr.closedWorldSubject ? 'FALSE' : 'VACUOUS';
	}
	if (rhsOutcomes.some((o) => o.state === 'query_empty')) {
		return lhsExpr.closedWorldSubject ? 'FALSE' : 'VACUOUS';
	}

	if (lhsOutcomes.length === 0 || rhsOutcomes.length === 0) {
		const nonEmpty = lhsOutcomes.length === 0 ? rhsOutcomes : lhsOutcomes;
		if (nonEmpty.length > 0 && nonEmpty.every((o) => o.state === 'vacuous')) {
			return 'VACUOUS';
		}
		if (
			nonEmpty.length > 0 &&
			nonEmpty.every((o) => o.state === 'invalid' || o.state === 'vacuous')
		) {
			return 'INVALID';
		}
		return operator === '!=' ? 'TRUE' : 'FALSE';
	}

	if (
		(baseOp === '<' || baseOp === '<=' || baseOp === '>' || baseOp === '>=') &&
		lhsOutcomes.length + rhsOutcomes.length > 4
	) {
		const fastOrd = tryEvalOrderingExtrema4VL(lhsOutcomes, baseOp, rhsOutcomes, temporalCtx);
		if (fastOrd !== null) return fastOrd;
	}

	const pairTruths: Truth4VL[] = [];
	for (let i = 0; i < lhsOutcomes.length; i++) {
		const lo = lhsOutcomes[i]!;
		for (let j = 0; j < rhsOutcomes.length; j++) {
			const ro = rhsOutcomes[j]!;
			if (lo.state === 'invalid' || ro.state === 'invalid') {
				pairTruths.push('INVALID');
			} else if (lo.state === 'vacuous' || ro.state === 'vacuous') {
				pairTruths.push('VACUOUS');
			} else if (lo.state !== 'value' || ro.state !== 'value') {
				pairTruths.push('INVALID');
			} else if (lo.value.kind === 'duration' || ro.value.kind === 'duration') {
				if (
					baseOp === 'contains' ||
					lo.value.kind !== 'duration' ||
					ro.value.kind !== 'duration'
				) {
					pairTruths.push('INVALID');
				} else {
					const cmp = compareDurationSpans(lo.value.span, baseOp, ro.value.span, memo);
					if (cmp === null) {
						pairTruths.push('VACUOUS');
					} else if (cmp) {
						return operator === '!=' ? 'FALSE' : 'TRUE';
					} else {
						pairTruths.push('FALSE');
					}
				}
			} else {
				const t = compareRuntimeOperands4VL(baseOp, lo.value, ro.value, temporalCtx);
				if (t === 'TRUE') {
					return operator === '!=' ? 'FALSE' : 'TRUE';
				}
				pairTruths.push(t);
			}
		}
	}
	const reduced = reduceElementTruths4VL(pairTruths);
	return operator === '!=' ? not4VL(reduced) : reduced;
}

export function evalGeneralNullCheck2VL(
	expr: CompiledScalarExpr,
	negated: boolean,
	doc: NormalizedDocument,
	ctx: DocumentEvaluationContext | undefined,
	activeItem: Record<string, unknown> | null,
	memo?: CalendarShiftMemo,
): 'TRUE' | 'FALSE' {
	const outcomes = evalScalarExprOutcomes(expr, doc, ctx, activeItem, memo);
	const isNull =
		outcomes.length === 0 ||
		outcomes.every(
			(o) => o.state === 'vacuous' || o.state === 'host_vacuous' || o.state === 'query_empty',
		);
	return fromBoolean2VL(negated ? !isNull : isNull);
}
