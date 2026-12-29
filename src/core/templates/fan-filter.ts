import {
	ALLOWED_DIST_DURATION_UNITS,
	decodeFanSketchBase64,
	FanSeriesDrop,
	type UncertainDurationUnit,
} from '@core/uncertain';
import { evalQuotedToken, type Liquid, TypeGuards } from 'liquidjs';
import { getFilterContext, type LiquidFilterThis } from './projection-evaluator';
import { checkFilterRenderLimit } from './render-limits';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	EMPTY_EVALUATED_ARG_LIST,
	type EvaluatedArgList,
	markStructuredEagerFilter,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import { readTemplateTargetState, recordTemplateRuntimeDiagnostic } from './template-target-state';
import { readContextTemporalMeta, unwrapLiquidValue } from './temporal-drop';

const ALLOWED_FAN_DOMAINS: ReadonlySet<string> = new Set([
	'number',
	'percent',
	'duration',
	'date',
	'datetime',
]);

const ALLOWED_FAN_NAMED_KEYS: ReadonlySet<string> = new Set(['unit']);

registerFilterPass1Validator('fan', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| fan'", err);
	assertNoAsClauses(args, "'| fan'", err);
	assertAllowedNamedKeys(args, ALLOWED_FAN_NAMED_KEYS, "'| fan'", err);
	if (args.positional.length !== 1) {
		throw err(
			"'| fan' requires exactly 1 domain argument: '\"number\"', '\"percent\"', '\"duration\"', '\"date\"', or '\"datetime\"'.",
		);
	}
	const domArg = args.positional[0]!;
	if (TypeGuards.isQuotedToken(domArg.expr)) {
		const dom = evalQuotedToken(domArg.expr).trim().toLowerCase();
		if (!ALLOWED_FAN_DOMAINS.has(dom)) {
			throw err(
				`Unknown domain '${dom}' in '| fan'. Supported domains: "number", "percent", "duration", "date", "datetime".`,
			);
		}
	}
	const unitArg = args.named.find((n) => n.key === 'unit');
	if (unitArg && TypeGuards.isQuotedToken(unitArg.expr)) {
		const u = evalQuotedToken(unitArg.expr).trim().toLowerCase();
		if (!ALLOWED_DIST_DURATION_UNITS.has(u)) {
			throw err(
				`Unknown duration unit '${u}' in '| fan'. Supported units: y, q, mo, w, d, h, min, s, ms.`,
			);
		}
	}
});

function emitFanWarning(filterThis: LiquidFilterThis | void, issue: string, hint: string): null {
	if (filterThis) {
		const ctx = getFilterContext(filterThis);
		const state = readTemplateTargetState(ctx);
		recordTemplateRuntimeDiagnostic(state, {
			code: 'FAN_HYDRATION_WARNING',
			severity: 'warning',
			issue,
			hint,
			span: null,
			file: null,
		});
	}
	return null;
}

export const fanFilter = markStructuredEagerFilter(function fanFilterImpl(
	this: LiquidFilterThis | void,
	value: unknown,
	args: EvaluatedArgList = EMPTY_EVALUATED_ARG_LIST,
): FanSeriesDrop | null {
	checkFilterRenderLimit(this);
	const raw = unwrapLiquidValue(value);
	if (raw === null || raw === undefined || raw === '') return null;
	if (typeof raw !== 'string') {
		return emitFanWarning(
			this,
			`'| fan' expected a Base64 fan-sketch string, got ${typeof raw}.`,
			"Pass a frozen Base64 trajectory sketch produced by one-time '| plot' into '| fan'.",
		);
	}
	const domVal = unwrapLiquidValue(args.positional[0]);
	const dom = typeof domVal === 'string' ? domVal.trim().toLowerCase() : '';
	if (!ALLOWED_FAN_DOMAINS.has(dom)) {
		return emitFanWarning(
			this,
			`Unknown domain '${dom}' in '| fan'.`,
			'Use "number", "percent", "duration", "date", or "datetime".',
		);
	}

	let explicitUnit: UncertainDurationUnit | null = null;
	if (args.named.has('unit')) {
		const uRaw = unwrapLiquidValue(args.named.get('unit'));
		const uStr = typeof uRaw === 'string' ? uRaw.trim().toLowerCase() : '';
		if (!ALLOWED_DIST_DURATION_UNITS.has(uStr)) {
			return emitFanWarning(
				this,
				`Unknown duration unit '${uStr}' in '| fan'.`,
				'Supported duration units: y, q, mo, w, d, h, min, s, ms.',
			);
		}
		if (dom !== 'duration') {
			return emitFanWarning(
				this,
				`Option 'unit:' in '| fan' applies only to domain "duration", got "${dom}".`,
				'Omit unit: for non-duration fan charts.',
			);
		}
		explicitUnit = uStr as UncertainDurationUnit;
	}

	const decoded = decodeFanSketchBase64(raw.trim());
	if (!decoded) {
		return emitFanWarning(
			this,
			"'| fan' received a malformed or corrupted Base64 trajectory sketch and returned null.",
			"Re-run the template to regenerate the frozen '| fan' block.",
		);
	}

	const expectedSketchDomain = dom === 'date' || dom === 'datetime' ? 'temporal' : dom;
	if (decoded.domain !== expectedSketchDomain) {
		return emitFanWarning(
			this,
			`'| fan' domain "${dom}" does not match encoded sketch domain "${decoded.domain}".`,
			`Match '| fan: "${decoded.domain === 'temporal' ? (decoded.temporalGrain === 'day' ? 'date' : 'datetime') : decoded.domain}"' to the encoded sketch.`,
		);
	}

	const ctx = this ? getFilterContext(this) : undefined;
	const meta = ctx
		? readContextTemporalMeta(ctx)
		: { timeZone: 'UTC', referenceTimeMs: 0, language: 'en' };
	const { timeZone, referenceTimeMs } = meta;
	const language = meta.language?.trim() || 'en';

	return new FanSeriesDrop({
		sketch: decoded,
		base64: raw.trim(),
		...(explicitUnit !== null ? { durationUnit: explicitUnit } : {}),
		language,
		timeZone,
		referenceTimeMs,
	});
});

export function registerFanLiquidFilter(liquid: Liquid): void {
	liquid.registerFilter('fan', fanFilter);
}
