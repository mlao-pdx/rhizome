import { MS_PER_DAY } from '../search/duration-algebra';
import {
	durationAmountToDaysOrMs,
	type ParsedStaticEndpoint,
	parseStaticSingleEndpoint,
	STATIC_PERCENT_RE,
} from './static-endpoint-parser';
import {
	UncertainSpec,
	type UncertainDomain,
	type UncertainDurationUnit,
	type UncertainTemporalGrain,
} from './uncertain-spec';
import {
	isSingleTildeFramedCandidate,
	splitUncertainInterior,
	type SplitUncertainStructure,
	type UncertainParseFailure,
	type UncertainParseFailureCode,
	validateUncertainOrdering,
} from './uncertain-syntax';

export {
	durationAmountToDaysOrMs,
	isSingleTildeFramedCandidate,
	splitUncertainInterior,
	type SplitUncertainStructure,
	type UncertainParseFailure,
	type UncertainParseFailureCode,
	validateUncertainOrdering,
};

export type StaticUncertainParseResult =
	{ readonly ok: true; readonly spec: UncertainSpec } | UncertainParseFailure;

function failParse(
	code: UncertainParseFailureCode,
	message: string,
	hint: string | null,
): UncertainParseFailure {
	return { ok: false, code, message, hint };
}

/**
 * Parses a static `~...~` property string (`allowRelative: false`) into an immutable `48`-byte
 * `UncertainSpec` or a structured Pass-1/index diagnostic result.
 */
export function parseStaticUncertainLiteral(
	rawInput: string,
	options?: { readonly timeZone?: string },
): StaticUncertainParseResult {
	const raw = rawInput.trim();
	const timeZone = options?.timeZone ?? 'UTC';
	if (!raw.startsWith('~')) return failParse('INVALID_SYNTAX', 'Not an uncertain literal.', null);
	if (raw.startsWith('~~')) {
		return failParse(
			'CONSECUTIVE_TILDES',
			`Consecutive tildes in '${raw}' are not a valid uncertain literal.`,
			"Use single outer tildes '~low, high~' for uncertain ranges.",
		);
	}
	if (raw.length < 2 || !raw.endsWith('~') || raw.includes('\n') || raw.includes('\r')) {
		return failParse(
			'UNCLOSED_TILDE',
			`Unclosed uncertain literal '${raw}'.`,
			"Close the uncertain range with a single trailing '~', such as '~10, 20~'.",
		);
	}
	if (raw.endsWith('~~')) {
		return failParse(
			'CONSECUTIVE_TILDES',
			`Consecutive closing tildes in '${raw}' are not valid.`,
			"Use single outer tildes '~low, high~' for uncertain ranges.",
		);
	}
	const interior = raw.slice(1, -1);
	if (interior.includes('~')) {
		return failParse(
			'INNER_TILDE',
			`Nested or inner '~' is not allowed inside '${raw}'.`,
			"Use single outer tildes '~low, high~' with comma-separated endpoints.",
		);
	}
	if (interior.includes('}}') || interior.includes('%}')) {
		return failParse(
			'UNCLOSED_TILDE',
			`Unclosed uncertain literal '${raw}'.`,
			"Close the uncertain range with '~' before closing the template tag.",
		);
	}

	const split = splitUncertainInterior(interior);
	if (!split.ok) return split;
	const { structure } = split;

	if (structure.arity === 1) {
		const pct = STATIC_PERCENT_RE.exec(structure.lowRaw);
		if (!pct) {
			return failParse(
				'BARE_NON_PERCENT_SINGLE',
				`Single-value uncertain literal '${raw}' requires a percentage ('~42%~') or a range ('~low, high~').`,
				"Write '~42%~' for a percentage probability, or '~low, high~' / '~low, likely, high~' for a 90% calibrated range.",
			);
		}
		const pctVal = Number(pct[1]);
		if (!Number.isFinite(pctVal) || pctVal < 0 || pctVal > 100) {
			return failParse(
				'PERCENT_OUT_OF_RANGE',
				`Probability '${structure.lowRaw}' in '${raw}' must be between 0% and 100%.`,
				"Write a percentage between '~0%~' and '~100%~'.",
			);
		}
		return {
			ok: true,
			spec: new UncertainSpec({
				domain: 'boolean',
				arity: 1,
				min: 0,
				low: pctVal / 100,
				likely: null,
				high: pctVal / 100,
				max: 1,
				isPercent: true,
			}),
		};
	}

	const rawList = [
		structure.minRaw,
		structure.lowRaw,
		structure.likelyRaw,
		structure.highRaw,
		structure.maxRaw,
	];
	const parsedEndpoints: (ParsedStaticEndpoint | null)[] = [];
	for (const r of rawList) {
		if (r === null) {
			parsedEndpoints.push(null);
			continue;
		}
		const ep = parseStaticSingleEndpoint(r, timeZone);
		if (ep === 'RELATIVE') {
			return failParse(
				'RELATIVE_TEMPORAL_NOT_ALLOWED',
				`Relative date '${r}' is not allowed in stored property '${raw}'.`,
				'Use fixed ISO dates (YYYY-MM-DD) in note properties, or move @today offsets into queries/templates.',
			);
		}
		if (ep === null) {
			return failParse(
				'INVALID_SYNTAX',
				`Invalid endpoint '${r}' in uncertain range '${raw}'.`,
				'Endpoints must be finite numbers, percentages, durations, or ISO dates (YYYY-MM-DD).',
			);
		}
		parsedEndpoints.push(ep);
	}

	const nonNull = parsedEndpoints.filter((x): x is ParsedStaticEndpoint => x !== null);
	const hasPct = nonNull.some((x) => x.domain === 'percent');
	const hasNum = nonNull.some((x) => x.domain === 'number');
	if (hasPct && hasNum) {
		return failParse(
			'MIXED_PERCENT_NUMBER',
			`Cannot mix percentage and plain number endpoints in '${raw}'.`,
			'Write all endpoints as percentages (e.g., ~2%, 4%, 8%~) or all as plain numbers.',
		);
	}

	const allTemporal = nonNull.every((x) => x.domain === 'date' || x.domain === 'datetime');
	const allDuration = nonNull.every((x) => x.domain === 'duration');
	const allNumberOrPct = nonNull.every((x) => x.domain === 'number' || x.domain === 'percent');
	if (!allTemporal && !allDuration && !allNumberOrPct) {
		return failParse(
			'MIXED_DOMAINS',
			`Endpoints in '${raw}' mix incompatible types.`,
			'All endpoints in an uncertain range must share the same domain (all numbers, all durations, or all ISO dates).',
		);
	}

	let domain: UncertainDomain;
	let durationGrain: 'day' | 'ms' | undefined;
	let durationUnit: UncertainDurationUnit | undefined;
	let temporalGrain: UncertainTemporalGrain | undefined;

	if (allDuration) {
		domain = 'duration';
		const anyMs = nonNull.some((x) => x.durationGrain === 'ms');
		durationGrain = anyMs ? 'ms' : 'day';
		durationUnit = parsedEndpoints[1]!.durationUnit ?? 'd';
		if (anyMs) {
			for (let i = 0; i < parsedEndpoints.length; i++) {
				const ep = parsedEndpoints[i];
				if (ep && ep.durationGrain === 'day') {
					parsedEndpoints[i] = {
						...ep,
						numericValue: ep.numericValue * MS_PER_DAY,
						durationGrain: 'ms',
					};
				}
			}
		}
	} else if (allTemporal) {
		const anyClock = nonNull.some((x) => x.domain === 'datetime');
		domain = anyClock ? 'datetime' : 'date';
		const rank: Record<UncertainTemporalGrain, number> = {
			day: 0,
			minute: 1,
			second: 2,
			ms: 3,
		};
		temporalGrain = anyClock
			? nonNull.reduce<UncertainTemporalGrain>(
					(acc, ep) =>
						rank[ep.temporalGrain ?? 'day'] > rank[acc]
							? (ep.temporalGrain ?? 'day')
							: acc,
					'minute',
				)
			: 'day';
	} else {
		domain = 'number';
	}

	const [minVal, lowVal, likelyVal, highVal, maxVal] = [
		parsedEndpoints[0]?.numericValue ?? null,
		parsedEndpoints[1]!.numericValue,
		parsedEndpoints[2]?.numericValue ?? null,
		parsedEndpoints[3]!.numericValue,
		parsedEndpoints[4]?.numericValue ?? null,
	];
	const orderingErr = validateUncertainOrdering(minVal, lowVal, likelyVal, highVal, maxVal, raw);
	if (orderingErr !== null) return orderingErr;

	return {
		ok: true,
		spec: new UncertainSpec({
			domain,
			arity: structure.arity,
			min: minVal,
			low: lowVal,
			likely: likelyVal,
			high: highVal,
			max: maxVal,
			isPercent: hasPct,
			...(temporalGrain !== undefined ? { temporalGrain } : {}),
			...(durationUnit !== undefined ? { durationUnit } : {}),
			...(durationGrain !== undefined ? { durationGrain } : {}),
		}),
	};
}
