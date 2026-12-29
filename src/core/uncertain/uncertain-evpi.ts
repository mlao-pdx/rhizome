export type DriversGoal = 'max' | 'min';

export const EVPPI_TARGET_BIN_COUNT = 20;

export interface ScenarioEvpiSummary {
	readonly netAdvantage: Float64Array;
	readonly meanNetAdvantage: number;
	readonly evpiScalar: number;
	readonly hasDecisionFlips: boolean;
	readonly defaultPickPrimary: boolean;
	readonly flipScenarioShare: number;
}

/**
 * Computes scenario-wise net advantage `u[i]` (`Y[i] - A[i]` under `"max"` or `A[i] - Y[i]`
 * under `"min"`) and exact finite-scenario Expected Value of Perfect Information (`EVPI >= 0`).
 */
export function computeScenarioEvpiSummary(
	y: Float64Array,
	altVector: Float64Array,
	goal: DriversGoal,
): ScenarioEvpiSummary {
	const n = y.length;
	const netAdvantage = new Float64Array(n);
	let sumU = 0;
	let compU = 0;
	let posCount = 0;
	let negCount = 0;

	for (let i = 0; i < n; i++) {
		const rawDiff = goal === 'max' ? y[i]! - altVector[i]! : altVector[i]! - y[i]!;
		const u = rawDiff === 0 ? 0 : rawDiff;
		netAdvantage[i] = u;
		if (u > 0) posCount++;
		else if (u < 0) negCount++;

		const adj = u - compU;
		const next = sumU + adj;
		compU = next - sumU - adj;
		sumU = next;
	}

	const meanRaw = n > 0 ? sumU / n : 0;
	const meanNetAdvantage = meanRaw === 0 ? 0 : meanRaw;
	const hasDecisionFlips = posCount > 0 && negCount > 0;

	const defaultPickPrimary = meanNetAdvantage >= 0;
	if (!hasDecisionFlips || n === 0) {
		return Object.freeze({
			netAdvantage,
			meanNetAdvantage,
			evpiScalar: 0,
			hasDecisionFlips: false,
			defaultPickPrimary,
			flipScenarioShare: 0,
		});
	}

	const flipScenarioShare = (defaultPickPrimary ? negCount : posCount) / n;
	let flipSum = 0;
	let flipComp = 0;
	for (let i = 0; i < n; i++) {
		const u = netAdvantage[i]!;
		const gain = defaultPickPrimary ? (u < 0 ? -u : 0) : u > 0 ? u : 0;
		if (gain > 0) {
			const adj = gain - flipComp;
			const next = flipSum + adj;
			flipComp = next - flipSum - adj;
			flipSum = next;
		}
	}

	const evpiRaw = flipSum / n;
	return Object.freeze({
		netAdvantage,
		meanNetAdvantage,
		evpiScalar: evpiRaw > 0 ? evpiRaw : 0,
		hasDecisionFlips: true,
		defaultPickPrimary,
		flipScenarioShare,
	});
}

function buildTieSafePartitionEnds(
	driverVec: Float64Array,
	sortedIndices: Int32Array,
	targetBins: number,
): readonly number[] {
	const n = sortedIndices.length;
	if (n === 0) return Object.freeze([]);

	const runBounds: number[] = [0];
	const eps = 1e-12;
	let start = 0;
	while (start < n) {
		const baseVal = driverVec[sortedIndices[start]!]!;
		let end = start + 1;
		while (end < n && Math.abs(driverVec[sortedIndices[end]!]! - baseVal) <= eps) {
			end++;
		}
		runBounds.push(end);
		start = end;
	}

	const runCount = runBounds.length - 1;
	if (runCount <= targetBins) {
		return Object.freeze(runBounds.slice(1));
	}

	const binEnds: number[] = [];
	let curStart = 0;
	let binsFormed = 0;
	let rIdx = 1;
	while (rIdx < runBounds.length) {
		const remainingBins = targetBins - binsFormed;
		if (remainingBins <= 1) {
			binEnds.push(n);
			break;
		}
		const targetEnd = Math.round(((binsFormed + 1) * n) / targetBins);
		while (rIdx < runBounds.length - 1 && runBounds[rIdx]! < targetEnd) {
			rIdx++;
		}
		let chosenEnd = runBounds[rIdx]!;
		const prevEnd = runBounds[rIdx - 1]!;
		if (prevEnd > curStart && Math.abs(prevEnd - targetEnd) < Math.abs(chosenEnd - targetEnd)) {
			chosenEnd = prevEnd;
		} else {
			rIdx++;
		}
		binEnds.push(chosenEnd);
		curStart = chosenEnd;
		binsFormed++;
		if (curStart >= n) break;
	}
	if (binEnds.length === 0 || binEnds[binEnds.length - 1] !== n) {
		binEnds.push(n);
	}
	return Object.freeze(binEnds);
}

/**
 * Single-loop Strong-Oakley partitioned Expected Value of Partial Perfect Information (`EVPPI_j`)
 * clamped to `[0, summary.evpiScalar]`, using exact 2-way conditioning for boolean drivers and
 * tie-safe 20-quantile bins (`126` scenarios/bin at `UNCERTAIN_SCENARIO_COUNT = 2,520`) for
 * continuous drivers.
 */
export function computeDriverEvppiScalar(params: {
	readonly driverVec: Float64Array;
	readonly sortedIndices: Int32Array;
	readonly isBooleanDriver: boolean;
	readonly summary: ScenarioEvpiSummary;
}): number {
	const { driverVec, sortedIndices, isBooleanDriver, summary } = params;
	if (!summary.hasDecisionFlips || summary.evpiScalar <= 0) {
		return 0;
	}

	const u = summary.netAdvantage;
	const n = u.length;
	if (n === 0) return 0;

	const defaultPickPrimary = summary.meanNetAdvantage >= 0;
	const flipGainFromBinSum = (binSum: number): number =>
		defaultPickPrimary ? (binSum < 0 ? -binSum : 0) : binSum > 0 ? binSum : 0;

	if (isBooleanDriver) {
		let sumFalse = 0;
		let compFalse = 0;
		let sumTrue = 0;
		let compTrue = 0;
		for (let i = 0; i < n; i++) {
			const val = u[i]!;
			if (driverVec[i]! > 0.5) {
				const adj = val - compTrue;
				const next = sumTrue + adj;
				compTrue = next - sumTrue - adj;
				sumTrue = next;
			} else {
				const adj = val - compFalse;
				const next = sumFalse + adj;
				compFalse = next - sumFalse - adj;
				sumFalse = next;
			}
		}
		const totalGain = flipGainFromBinSum(sumFalse) + flipGainFromBinSum(sumTrue);
		if (totalGain <= 0) return 0;
		return Math.min(summary.evpiScalar, totalGain / n);
	}

	const binEnds = buildTieSafePartitionEnds(driverVec, sortedIndices, EVPPI_TARGET_BIN_COUNT);
	let totalFlipGain = 0;
	let binStart = 0;
	for (let b = 0; b < binEnds.length; b++) {
		const binEnd = binEnds[b]!;
		let binSum = 0;
		let binComp = 0;
		for (let k = binStart; k < binEnd; k++) {
			const val = u[sortedIndices[k]!]!;
			const adj = val - binComp;
			const next = binSum + adj;
			binComp = next - binSum - adj;
			binSum = next;
		}
		totalFlipGain += flipGainFromBinSum(binSum);
		binStart = binEnd;
	}

	if (totalFlipGain <= 0) return 0;
	return Math.min(summary.evpiScalar, totalFlipGain / n);
}
