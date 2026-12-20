import {
	buildConditionedNumericInterval,
	buildConditionedTemporalInterval,
	type AnyUncertainDrop,
	isAnyUncertainDrop,
	UncertainNumber,
	UncertainTemporalInterval,
} from '@core/uncertain';
import { parseFiniteRangeNumber, type TemporalDrop } from './temporal-drop';

export function evaluateUncertainDotDotRange(params: {
	readonly lhsUnwrapped: unknown;
	readonly rhsUnwrapped: unknown;
	readonly lhsRaw: string;
	readonly rhsRaw: string;
	readonly timeZone: string;
	readonly referenceTimeMs: number;
	readonly language?: string;
	readonly coerceTemporal: (val: unknown, tz: string, refMs: number) => TemporalDrop | null;
}): AnyUncertainDrop {
	const {
		lhsUnwrapped,
		rhsUnwrapped,
		lhsRaw,
		rhsRaw,
		timeZone,
		referenceTimeMs,
		language,
		coerceTemporal,
	} = params;

	const lTempUnc =
		lhsUnwrapped instanceof UncertainTemporalInterval
			? lhsUnwrapped
			: !isAnyUncertainDrop(lhsUnwrapped)
				? (coerceTemporal(lhsUnwrapped, timeZone, referenceTimeMs)?.toDateInterval() ??
					null)
				: null;
	const rTempUnc =
		rhsUnwrapped instanceof UncertainTemporalInterval
			? rhsUnwrapped
			: !isAnyUncertainDrop(rhsUnwrapped)
				? (coerceTemporal(rhsUnwrapped, timeZone, referenceTimeMs)?.toDateInterval() ??
					null)
				: null;

	if (
		(lhsUnwrapped instanceof UncertainTemporalInterval ||
			rhsUnwrapped instanceof UncertainTemporalInterval) &&
		lTempUnc &&
		rTempUnc
	) {
		const cond = buildConditionedTemporalInterval(lTempUnc, rTempUnc, {
			timeZone,
			referenceTimeMs,
			...(language ? { language } : {}),
			seedSalt: `${lhsRaw}..${rhsRaw}`,
		});
		if (!cond) {
			throw new Error(
				`Impossible temporal range '${lhsRaw}..${rhsRaw}': no scenario has start strictly before end.`,
			);
		}
		return cond;
	}

	const lNumUnc =
		lhsUnwrapped instanceof UncertainNumber
			? lhsUnwrapped
			: parseFiniteRangeNumber(lhsUnwrapped);
	const rNumUnc =
		rhsUnwrapped instanceof UncertainNumber
			? rhsUnwrapped
			: parseFiniteRangeNumber(rhsUnwrapped);
	if (lNumUnc !== null && rNumUnc !== null) {
		const cond = buildConditionedNumericInterval(lNumUnc, rNumUnc, `${lhsRaw}..${rhsRaw}`);
		if (!cond) {
			throw new Error(
				`Impossible numeric range '${lhsRaw}..${rhsRaw}': no scenario has low <= high.`,
			);
		}
		return cond;
	}
	throw new Error(`Invalid uncertain range endpoints '${lhsRaw}..${rhsRaw}'.`);
}
