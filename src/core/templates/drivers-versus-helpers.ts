import { MS_PER_DAY, parseSingleTemporalAtom, toMeanDurationMs } from '@core/search';
import {
	type AnyUncertainDrop,
	attachUncertainSubjectMeta,
	computeSortedQuantile,
	type DriversGoal,
	type DriversVersusConfig,
	extractOutcomeVector,
	readUncertainSubjectMeta,
	UNCERTAIN_SCENARIO_COUNT,
	UncertainBoolean,
	UncertainDuration,
	UncertainNumber,
	UncertainNumericInterval,
	UncertainTemporalInterval,
} from '@core/uncertain';
import { coerceToDurationSpan, isDurationDropInstance } from './duration-drop';
import type { EvaluatedArgList } from './rhizome-arg-parser';
import {
	normalizeRelativeTemporalString,
	parseFiniteRangeNumber,
	TemporalDrop,
	unwrapLiquidValue,
} from './temporal-drop';

function describeArgValue(val: unknown): string {
	if (val === null || val === undefined) return 'null';
	if (typeof val === 'number' || typeof val === 'boolean') return String(val);
	if (typeof val === 'string') {
		const collapsed = val.replace(/[\r\n\t]+/g, ' ');
		const clipped = collapsed.length > 60 ? `${collapsed.slice(0, 57)}...` : collapsed;
		return clipped.replace(/[\\`*_[\]()!<>|]/g, '\\$&');
	}
	return typeof val;
}

function buildTemporalVersusConfig(params: {
	readonly target: UncertainTemporalInterval;
	readonly altStartMs: Float64Array | number;
	readonly altEndMs: Float64Array | number;
	readonly altStartBaselineMs: number;
	readonly altSources: DriversVersusConfig['altSources'];
	readonly goal: DriversGoal;
}): DriversVersusConfig {
	const { target, altStartMs, altEndMs, altStartBaselineMs, altSources, goal } = params;
	const n = UNCERTAIN_SCENARIO_COUNT;
	if (goal === 'max') {
		const altVector =
			typeof altStartMs === 'number' ? new Float64Array(n).fill(altStartMs) : altStartMs;
		return {
			altVector,
			altBaselineScalar: altStartBaselineMs,
			altSources,
			goal,
		};
	}

	// Under `goal: "min"`, Rhizome temporal deadlines compare interval ends (`target.end <= alt.end`):
	// shifting `altEnd` by `(target.endMs - target.startMs)` preserves `altVector[i] - target.startMs[i] === altEnd[i] - target.endMs[i]`
	// while keeping `altBaselineScalar` aligned with the `startMs` Tornado axis via the exact median of `altVector`.
	const altVector = new Float64Array(n);
	for (let i = 0; i < n; i++) {
		const endI = typeof altEndMs === 'number' ? altEndMs : altEndMs[i]!;
		const targetWidth = target.endMs[i]! - target.startMs[i]!;
		altVector[i] = endI - targetWidth;
	}
	const sortedAlt = new Float64Array(altVector).sort();
	return {
		altVector,
		altBaselineScalar: computeSortedQuantile(sortedAlt, 0.5),
		altSources,
		goal,
	};
}

function promoteDayDurationDropToMs(
	target: UncertainDuration,
	displayGrain: UncertainDuration['displayGrain'],
): UncertainDuration {
	const scaled = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		scaled[i] = target.samples[i]! * MS_PER_DAY;
	}
	const promoted = new UncertainDuration(scaled, 'ms', {
		displayGrain,
		language: target.language,
		sources: target.sources,
	});
	const meta = readUncertainSubjectMeta(target);
	return meta ? attachUncertainSubjectMeta(promoted, meta) : promoted;
}

export interface ResolvedDriversVersus {
	readonly effectiveTarget: AnyUncertainDrop;
	readonly versusConfig: DriversVersusConfig;
	readonly versusLabel: string;
}

export function validateDriversGoalString(
	raw: unknown,
	createError: (message: string) => Error,
): DriversGoal {
	if (typeof raw === 'string') {
		const trimmed = raw.trim();
		if (trimmed === 'max' || trimmed === 'min') {
			return trimmed;
		}
	}
	const err = createError(
		`Invalid 'goal:' value '${describeArgValue(raw)}' in '| drivers'. Use 'goal: "max"' or 'goal: "min"'.`,
	) as Error & { hint?: string };
	err.hint = 'Use \'goal: "max"\' or \'goal: "min"\'.';
	throw err;
}

export function resolveDriversVersusInput(params: {
	readonly target: AnyUncertainDrop;
	readonly args: EvaluatedArgList;
	readonly timeZone: string;
	readonly referenceTimeMs: number;
}): ResolvedDriversVersus | null {
	const { target, args, timeZone, referenceTimeMs } = params;
	const hasVersus = args.named.has('versus');
	const hasGoal = args.named.has('goal');

	if (hasGoal && !hasVersus) {
		const err = new Error(
			"'| drivers' option 'goal:' requires 'versus: <AltExpr>'.",
		) as Error & { hint?: string };
		err.hint =
			"Pass 'versus: <alternative>' alongside 'goal:' (for example, '| drivers: versus: 2027-03-20, goal: \"min\"').";
		throw err;
	}
	if (!hasVersus) {
		return null;
	}

	const goal: DriversGoal = hasGoal
		? validateDriversGoalString(
				unwrapLiquidValue(args.named.get('goal')),
				(msg) => new Error(msg),
			)
		: 'max';

	if (target instanceof UncertainBoolean) {
		const err = new Error(
			"'| drivers' option 'versus:' requires a numeric, duration, or date/time distribution rather than a boolean comparison.",
		) as Error & { hint?: string };
		err.hint =
			"Boolean comparisons such as '(finish <= 2027-03-20) | drivers' already analyze 50% decision flips; pass 'versus:' directly on the outcome (for example, 'finish | drivers: versus: 2027-03-20, goal: \"min\"').";
		throw err;
	}

	const rawAlt = unwrapLiquidValue(args.named.get('versus'));
	if (rawAlt === null || rawAlt === undefined || rawAlt === '' || typeof rawAlt === 'symbol') {
		throw new Error(
			`'| drivers' option 'versus:' requires a non-empty alternative value matching the target domain, got '${describeArgValue(rawAlt)}'.`,
		);
	}

	if (target instanceof UncertainNumber || target instanceof UncertainNumericInterval) {
		if (rawAlt instanceof UncertainNumber) {
			return {
				effectiveTarget: target,
				versusConfig: {
					altVector: rawAlt.samples,
					altBaselineScalar: rawAlt.p50,
					altSources: rawAlt.sources,
					goal,
				},
				versusLabel: target.formatScalarValue(rawAlt.p50),
			};
		}
		if (rawAlt instanceof UncertainNumericInterval) {
			const { y: mid, baselineScalar: med } = extractOutcomeVector(rawAlt);
			return {
				effectiveTarget: target,
				versusConfig: {
					altVector: mid,
					altBaselineScalar: med,
					altSources: rawAlt.sources,
					goal,
				},
				versusLabel: target.formatScalarValue(med),
			};
		}
		const n = parseFiniteRangeNumber(rawAlt);
		if (n !== null) {
			return {
				effectiveTarget: target,
				versusConfig: {
					altVector: new Float64Array(UNCERTAIN_SCENARIO_COUNT).fill(n),
					altBaselineScalar: n,
					altSources: Object.freeze([]),
					goal,
				},
				versusLabel: target.formatScalarValue(n),
			};
		}
		throw new Error(
			`'| drivers' option 'versus:' on a numeric distribution expected a finite number or uncertain number, got '${describeArgValue(rawAlt)}'.`,
		);
	}

	if (target instanceof UncertainDuration) {
		if (rawAlt instanceof UncertainDuration) {
			let effTarget: UncertainDuration = target;
			let altVec = rawAlt.samples;
			let altBase = rawAlt.p50Scalar;
			if (target.grain === 'day' && rawAlt.grain === 'ms') {
				effTarget = promoteDayDurationDropToMs(target, rawAlt.displayGrain);
			} else if (target.grain === 'ms' && rawAlt.grain === 'day') {
				const scaledAlt = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
				for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
					scaledAlt[i] = rawAlt.samples[i]! * MS_PER_DAY;
				}
				altVec = scaledAlt;
				altBase = rawAlt.p50Scalar * MS_PER_DAY;
			}
			return {
				effectiveTarget: effTarget,
				versusConfig: {
					altVector: altVec,
					altBaselineScalar: altBase,
					altSources: rawAlt.sources,
					goal,
				},
				versusLabel: rawAlt.p50.toString(),
			};
		}
		if (isDurationDropInstance(rawAlt)) {
			const sp = coerceToDurationSpan(rawAlt);
			if (sp) {
				const hasSubDay = sp.ms !== 0 || sp.grain !== 'day';
				const effTarget =
					target.grain === 'day' && hasSubDay
						? promoteDayDurationDropToMs(target, sp.grain)
						: target;
				const ms = toMeanDurationMs(sp);
				const scalar = effTarget.grain === 'day' ? ms / MS_PER_DAY : ms;
				return {
					effectiveTarget: effTarget,
					versusConfig: {
						altVector: new Float64Array(UNCERTAIN_SCENARIO_COUNT).fill(scalar),
						altBaselineScalar: scalar,
						altSources: Object.freeze([]),
						goal,
					},
					versusLabel: rawAlt.toString(),
				};
			}
		}
		throw new Error(
			`'| drivers' option 'versus:' on a duration distribution expected a duration (e.g. '14d'), got '${describeArgValue(rawAlt)}'.`,
		);
	}

	if (rawAlt instanceof UncertainTemporalInterval) {
		return {
			effectiveTarget: target,
			versusConfig: buildTemporalVersusConfig({
				target,
				altStartMs: rawAlt.startMs,
				altEndMs: rawAlt.endMs,
				altStartBaselineMs: rawAlt.p50StartMs,
				altSources: rawAlt.sources,
				goal,
			}),
			versusLabel: rawAlt.p50.toString(),
		};
	}
	if (rawAlt instanceof TemporalDrop) {
		const it = rawAlt.toDateInterval();
		const iso = rawAlt.toString();
		return {
			effectiveTarget: target,
			versusConfig: buildTemporalVersusConfig({
				target,
				altStartMs: it.start,
				altEndMs: it.end,
				altStartBaselineMs: it.start,
				altSources: Object.freeze([]),
				goal,
			}),
			versusLabel: iso,
		};
	}
	if (typeof rawAlt === 'string') {
		const parsed = parseSingleTemporalAtom(normalizeRelativeTemporalString(rawAlt.trim()), {
			allowYearOnly: true,
			allowRelative: true,
			timeZone,
			referenceTimeMs,
		});
		if (parsed.ok) {
			return {
				effectiveTarget: target,
				versusConfig: buildTemporalVersusConfig({
					target,
					altStartMs: parsed.interval.start,
					altEndMs: parsed.interval.end,
					altStartBaselineMs: parsed.interval.start,
					altSources: Object.freeze([]),
					goal,
				}),
				versusLabel: parsed.interval.raw,
			};
		}
	}
	throw new Error(
		`'| drivers' option 'versus:' on a date/time distribution expected an ISO date/time or uncertain date range, got '${describeArgValue(rawAlt)}'.`,
	);
}
