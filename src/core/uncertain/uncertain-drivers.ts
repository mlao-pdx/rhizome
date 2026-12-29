import { UNCERTAIN_SCENARIO_COUNT } from './uncertain-constants';
import {
	astSiteGroupKey,
	attachUncertainSubjectMeta,
	cloneUncertainDropWithSources,
	computeAverageRanks,
	extractOutcomeVector,
	formatDriverWikiLink,
	formatObsidianNoteLinkTarget,
	readUncertainSubjectMeta,
	rematerializeLeafVector,
	stampAssignedVariableProvenance,
	UNCERTAIN_SUBJECT_SYMBOL,
	type UncertainSubjectMeta,
} from './uncertain-driver-helpers';
import type { AnyUncertainDrop } from './uncertain-drops';
import {
	computeDriverEvppiScalar,
	computeScenarioEvpiSummary,
	type DriversGoal,
} from './uncertain-evpi';
import { mergeUncertainLeafSources, type UncertainLeafSource } from './uncertain-provenance';

export {
	attachUncertainSubjectMeta,
	cloneUncertainDropWithSources,
	extractOutcomeVector,
	formatDriverWikiLink,
	formatObsidianNoteLinkTarget,
	readUncertainSubjectMeta,
	stampAssignedVariableProvenance,
	UNCERTAIN_SUBJECT_SYMBOL,
	type UncertainSubjectMeta,
};

export interface DriversVersusConfig {
	readonly altVector: Float64Array;
	readonly altBaselineScalar: number;
	readonly altSources: readonly UncertainLeafSource[];
	readonly goal: DriversGoal;
}

export interface ComputedDriverEntry {
	readonly driver: string;
	readonly baseDriverName: string;
	readonly link: string;
	readonly docPath: string | null;
	readonly isBooleanDriver: boolean;
	readonly share: number;
	readonly rho: number;
	readonly lowScalar: number;
	readonly highScalar: number;
	readonly driverLowScalar: number;
	readonly driverHighScalar: number;
	readonly swingScalar: number;
	readonly polarity: 'positive' | 'negative';
	readonly items: number;
	readonly evppiScalar: number | null;
	readonly leafSource: UncertainLeafSource;
}

export interface ComputedDriversAnalysis {
	readonly isBooleanTarget: boolean;
	readonly baselineScalar: number;
	readonly minAxisScalar: number;
	readonly maxAxisScalar: number;
	readonly evpiScalar: number | null;
	readonly versusBaselineScalar: number | null;
	readonly defaultPickPrimary: boolean | null;
	readonly flipScenarioShare: number | null;
	readonly entries: readonly ComputedDriverEntry[];
}

/**
 * Single-pass Spearman rank correlation (`rho`, normalized `rho^2` share), conditional decile /
 * boolean swing, and optional Strong-Oakley Expected Value of Partial Perfect Information (`EVPPI`).
 */
export function computeUncertainDrivers(
	target: AnyUncertainDrop,
	topLimit = 10,
	fallbackHostDocPath: string | null = null,
	versusConfig: DriversVersusConfig | null = null,
): ComputedDriversAnalysis {
	const { y, baselineScalar, isBooleanTarget } = extractOutcomeVector(target);
	const evpiSummary = versusConfig
		? computeScenarioEvpiSummary(y, versusConfig.altVector, versusConfig.goal)
		: null;
	const evpiScalar = evpiSummary ? evpiSummary.evpiScalar : null;
	const versusBaselineScalar = versusConfig ? versusConfig.altBaselineScalar : null;

	const allSources = versusConfig
		? mergeUncertainLeafSources(target.sources, versusConfig.altSources)
		: target.sources;
	const emptyResult = (): ComputedDriversAnalysis =>
		Object.freeze({
			isBooleanTarget,
			baselineScalar,
			minAxisScalar: baselineScalar,
			maxAxisScalar: baselineScalar,
			evpiScalar,
			versusBaselineScalar,
			defaultPickPrimary: evpiSummary ? evpiSummary.defaultPickPrimary : null,
			flipScenarioShare: evpiSummary ? evpiSummary.flipScenarioShare : null,
			entries: Object.freeze([]),
		});

	if (allSources.length === 0) {
		return emptyResult();
	}

	const n = UNCERTAIN_SCENARIO_COUNT;
	let outcomeVec = y;
	if (versusConfig !== null && versusConfig.altSources.length > 0) {
		const shifted = new Float64Array(n);
		const altBase = versusConfig.altBaselineScalar;
		for (let i = 0; i < n; i++) {
			shifted[i] = y[i]! - versusConfig.altVector[i]! + altBase;
		}
		outcomeVec = shifted;
	}

	const rankedY = computeAverageRanks(outcomeVec);
	if (rankedY.std <= 0) {
		return emptyResult();
	}

	const grouped = new Map<string, UncertainLeafSource[]>();
	for (const src of allSources) {
		const gk = astSiteGroupKey(src);
		let list = grouped.get(gk);
		if (!list) {
			list = [];
			grouped.set(gk, list);
		}
		list.push(src);
	}

	interface RawComputed {
		readonly driver: string;
		readonly baseDriverName: string;
		readonly link: string;
		readonly docPath: string | null;
		readonly isBooleanDriver: boolean;
		readonly rho: number;
		readonly r2: number;
		readonly lowScalar: number;
		readonly highScalar: number;
		readonly driverLowScalar: number;
		readonly driverHighScalar: number;
		readonly swingScalar: number;
		readonly polarity: 'positive' | 'negative';
		readonly items: number;
		readonly evppiScalar: number | null;
		readonly leafSource: UncertainLeafSource;
	}

	const rawList: RawComputed[] = [];
	const decileCount = Math.max(1, Math.floor(n * 0.1));

	for (const group of grouped.values()) {
		const sumVec = new Float64Array(n);
		let firstLeafVec: Float64Array | null = null;
		let rematCount = 0;
		let allBoolean = true;
		for (const leaf of group) {
			const remat = rematerializeLeafVector(leaf);
			if (!remat) continue;
			if (!firstLeafVec) firstLeafVec = remat.vec;
			rematCount++;
			if (!remat.isBoolean) allBoolean = false;
			for (let i = 0; i < n; i++) {
				sumVec[i] = sumVec[i]! + remat.vec[i]!;
			}
		}
		if (rematCount === 0 || !firstLeafVec) continue;

		const rankedX = computeAverageRanks(sumVec);
		if (rankedX.std <= 0) continue;

		let cov = 0;
		for (let i = 0; i < n; i++) {
			cov += (rankedX.ranks[i]! - rankedX.mean) * (rankedY.ranks[i]! - rankedY.mean);
		}
		const rawRho = cov / (n * rankedX.std * rankedY.std);
		const rho = Math.max(-1, Math.min(1, Number.isFinite(rawRho) ? rawRho : 0));
		const normRho = rho === 0 ? 0 : rho;
		const r2 = normRho * normRho;

		const isBooleanDriver = allBoolean && rematCount === 1;
		let lowScalar = baselineScalar;
		let highScalar = baselineScalar;
		let driverLowScalar = 0;
		let driverHighScalar = 1;

		if (isBooleanDriver) {
			let sumFalse = 0;
			let cntFalse = 0;
			let sumTrue = 0;
			let cntTrue = 0;
			for (let i = 0; i < n; i++) {
				if (sumVec[i]! > 0.5) {
					sumTrue += outcomeVec[i]!;
					cntTrue++;
				} else {
					sumFalse += outcomeVec[i]!;
					cntFalse++;
				}
			}
			if (cntFalse > 0) lowScalar = sumFalse / cntFalse;
			if (cntTrue > 0) highScalar = sumTrue / cntTrue;
		} else {
			let sumLo = 0;
			let sumHi = 0;
			for (let k = 0; k < decileCount; k++) {
				sumLo += outcomeVec[rankedX.sortedIndices[k]!]!;
				sumHi += outcomeVec[rankedX.sortedIndices[n - 1 - k]!]!;
			}
			lowScalar = sumLo / decileCount;
			highScalar = sumHi / decileCount;
			const firstRanked = rematCount === 1 ? rankedX : computeAverageRanks(firstLeafVec);
			let dLo = 0;
			let dHi = 0;
			for (let k = 0; k < decileCount; k++) {
				dLo += firstLeafVec[firstRanked.sortedIndices[k]!]!;
				dHi += firstLeafVec[firstRanked.sortedIndices[n - 1 - k]!]!;
			}
			driverLowScalar = dLo / decileCount;
			driverHighScalar = dHi / decileCount;
		}

		const evppiScalar = evpiSummary
			? computeDriverEvppiScalar({
					driverVec: sumVec,
					sortedIndices: rankedX.sortedIndices,
					isBooleanDriver,
					summary: evpiSummary,
				})
			: null;

		const first = group[0]!;
		const baseLabel = (first.propOrVar ?? first.label).trim() || '~...~';
		const items = rematCount > 1 ? rematCount : 1;
		const driver = items > 1 ? `${baseLabel} (${String(items)} independent items)` : baseLabel;
		const docPath = first.docPath ?? fallbackHostDocPath;
		const link = formatDriverWikiLink(docPath, driver);
		const swingScalar = Math.abs(highScalar - lowScalar);
		const polarity: 'positive' | 'negative' = normRho < 0 ? 'negative' : 'positive';

		rawList.push({
			driver,
			baseDriverName: baseLabel,
			link,
			docPath,
			isBooleanDriver,
			rho: normRho,
			r2,
			lowScalar,
			highScalar,
			driverLowScalar,
			driverHighScalar,
			swingScalar,
			polarity,
			items,
			evppiScalar,
			leafSource: first,
		});
	}

	if (rawList.length === 0) {
		return emptyResult();
	}

	let sumR2 = 0;
	let sumSwing2 = 0;
	for (const r of rawList) {
		sumR2 += r.r2;
		sumSwing2 += r.swingScalar * r.swingScalar;
	}

	const withShares: ComputedDriverEntry[] = rawList.map((r) => {
		const share =
			sumR2 > 0
				? r.r2 / sumR2
				: sumSwing2 > 0
					? (r.swingScalar * r.swingScalar) / sumSwing2
					: 0;
		return Object.freeze({
			driver: r.driver,
			baseDriverName: r.baseDriverName,
			link: r.link,
			docPath: r.docPath,
			isBooleanDriver: r.isBooleanDriver,
			share,
			rho: r.rho,
			lowScalar: r.lowScalar,
			highScalar: r.highScalar,
			driverLowScalar: r.driverLowScalar,
			driverHighScalar: r.driverHighScalar,
			swingScalar: r.swingScalar,
			polarity: r.polarity,
			items: r.items,
			evppiScalar: r.evppiScalar,
			leafSource: r.leafSource,
		});
	});

	withShares.sort((a, b) => {
		if (versusConfig !== null) {
			const evDiff = (b.evppiScalar ?? 0) - (a.evppiScalar ?? 0);
			if (evDiff !== 0) return evDiff;
		}
		return (
			b.share - a.share ||
			b.swingScalar - a.swingScalar ||
			(a.driver < b.driver ? -1 : a.driver > b.driver ? 1 : 0)
		);
	});

	const clampedTop = Math.max(1, Math.min(64, Math.floor(topLimit)));
	const sliced = withShares.slice(0, clampedTop);

	let minAxis = isBooleanTarget ? 0 : baselineScalar;
	let maxAxis = isBooleanTarget ? 1 : baselineScalar;
	if (!isBooleanTarget) {
		for (const e of sliced) {
			if (e.lowScalar < minAxis) minAxis = e.lowScalar;
			if (e.highScalar < minAxis) minAxis = e.highScalar;
			if (e.lowScalar > maxAxis) maxAxis = e.lowScalar;
			if (e.highScalar > maxAxis) maxAxis = e.highScalar;
		}
	}

	return Object.freeze({
		isBooleanTarget,
		baselineScalar,
		minAxisScalar: minAxis,
		maxAxisScalar: maxAxis,
		evpiScalar,
		versusBaselineScalar,
		defaultPickPrimary: evpiSummary ? evpiSummary.defaultPickPrimary : null,
		flipScenarioShare: evpiSummary ? evpiSummary.flipScenarioShare : null,
		entries: Object.freeze(sliced),
	});
}
