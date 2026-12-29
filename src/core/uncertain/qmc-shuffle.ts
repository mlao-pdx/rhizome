import { XxHash64Accumulator } from '../hash/xxhash64';
import { fillSortedRangeQuantiles } from './beta-pert';
import { UNCERTAIN_SCENARIO_COUNT } from './uncertain-constants';
import type { UncertainSpec } from './uncertain-spec';

export type UncertainSeedTuple =
	| {
			readonly kind: 'export';
			readonly canonicalSortedExportPaths: string;
			readonly ownerName: string;
			readonly exprOrdinal: number;
			readonly hitCount: number;
	  }
	| {
			readonly kind: 'local';
			readonly ownerName: string;
			readonly exprOrdinal: number;
			readonly hitCount: number;
	  }
	| {
			readonly kind: 'inline';
			readonly spanOrdinal: number;
			readonly exprOrdinal: number;
			readonly hitCount: number;
	  }
	| {
			readonly kind: 'prop';
			readonly docPath: string;
			readonly lowerPropertyKey: string;
			readonly occurrenceIndex: number;
	  }
	| {
			readonly kind: 'task-effort';
			readonly docPath: string;
			readonly idOrOrdinal: string | number;
	  };

const seedHashAcc = new XxHash64Accumulator();

/**
 * Formats a canonical string key identifying an uncertain seed tuple (used for
 * independence checks and bounded leaf provenance deduplication).
 */
export function formatUncertainSeedKey(tuple: UncertainSeedTuple): string {
	if (tuple.kind === 'export') {
		return `export\0${tuple.canonicalSortedExportPaths}\0${tuple.ownerName}\0${String(tuple.exprOrdinal)}\0${String(tuple.hitCount)}`;
	}
	if (tuple.kind === 'local') {
		return `local\0${tuple.ownerName}\0${String(tuple.exprOrdinal)}\0${String(tuple.hitCount)}`;
	}
	if (tuple.kind === 'inline') {
		return `inline\0${String(tuple.spanOrdinal)}\0${String(tuple.exprOrdinal)}\0${String(tuple.hitCount)}`;
	}
	if (tuple.kind === 'task-effort') {
		return `task-effort\0${tuple.docPath}\0${String(tuple.idOrOrdinal)}`;
	}
	return `prop\0${tuple.docPath}\0${tuple.lowerPropertyKey}\0${String(tuple.occurrenceIndex)}`;
}

/**
 * Hashes a canonical structural seed tuple via `XxHash64Accumulator` into a 64-bit
 * `bigint` seed (never derived from distribution moments).
 */
export function hashUncertainSeedTuple(tuple: UncertainSeedTuple): bigint {
	seedHashAcc.reset();
	seedHashAcc.updateString(tuple.kind);
	if (tuple.kind === 'export') {
		seedHashAcc.updateString(tuple.canonicalSortedExportPaths);
		seedHashAcc.updateString(tuple.ownerName);
		seedHashAcc.updateNumber(tuple.exprOrdinal);
		seedHashAcc.updateNumber(tuple.hitCount);
	} else if (tuple.kind === 'local') {
		seedHashAcc.updateString(tuple.ownerName);
		seedHashAcc.updateNumber(tuple.exprOrdinal);
		seedHashAcc.updateNumber(tuple.hitCount);
	} else if (tuple.kind === 'inline') {
		seedHashAcc.updateNumber(tuple.spanOrdinal);
		seedHashAcc.updateNumber(tuple.exprOrdinal);
		seedHashAcc.updateNumber(tuple.hitCount);
	} else if (tuple.kind === 'task-effort') {
		seedHashAcc.updateString(tuple.docPath);
		if (typeof tuple.idOrOrdinal === 'string') {
			seedHashAcc.updateU32(1);
			seedHashAcc.updateString(tuple.idOrOrdinal);
		} else {
			seedHashAcc.updateU32(0);
			seedHashAcc.updateNumber(tuple.idOrOrdinal);
		}
	} else {
		seedHashAcc.updateString(tuple.docPath);
		seedHashAcc.updateString(tuple.lowerPropertyKey);
		seedHashAcc.updateNumber(tuple.occurrenceIndex);
	}
	const hi = BigInt(seedHashAcc.digestHi() >>> 0);
	const lo = BigInt(seedHashAcc.digestLo() >>> 0);
	return (hi << 32n) | lo;
}

/**
 * Hashes an arbitrary string salt + seed key for derived operator shuffles (`A / B` zero-slot
 * resampling and `lhs..rhs` triangle conditioning).
 */
export function hashDerivedSeedString(label: string): bigint {
	seedHashAcc.reset();
	seedHashAcc.updateString('derived');
	seedHashAcc.updateString(label);
	const hi = BigInt(seedHashAcc.digestHi() >>> 0);
	const lo = BigInt(seedHashAcc.digestLo() >>> 0);
	return (hi << 32n) | lo;
}

const MASK_64 = 0xffffffffffffffffn;
const GOLDEN_GAMMA = 0x9e3779b97f4a7c15n;
const MIX_C1 = 0xbf58476d1ce4e5b9n;
const MIX_C2 = 0x94d049bb133111ebn;

/**
 * Deterministic SplitMix64 PRNG producing uniform 32-bit unsigned integers and bounded
 * Fisher–Yates indices.
 */
export class SplitMix64 {
	private state: bigint;

	public constructor(seed: bigint) {
		this.state = seed & MASK_64;
	}

	public nextU64(): bigint {
		this.state = (this.state + GOLDEN_GAMMA) & MASK_64;
		let z = this.state;
		z = ((z ^ (z >> 30n)) * MIX_C1) & MASK_64;
		z = ((z ^ (z >> 27n)) * MIX_C2) & MASK_64;
		return (z ^ (z >> 31n)) & MASK_64;
	}

	public nextU32(): number {
		return Number((this.nextU64() >> 32n) & 0xffffffffn) >>> 0;
	}

	/** Unbiased Lemire-style bounded integer in `[0, bound)`. */
	public nextInt(bound: number): number {
		if (bound <= 1) return 0;
		const b = BigInt(bound >>> 0);
		let x = BigInt(this.nextU32());
		let m = x * b;
		let l = m & 0xffffffffn;
		if (l < b) {
			const t = (0x100000000n - b) % b;
			while (l < t) {
				x = BigInt(this.nextU32());
				m = x * b;
				l = m & 0xffffffffn;
			}
		}
		return Number(m >> 32n);
	}
}

/** Fisher–Yates in-place shuffle of a `Float64Array` using `SplitMix64(seed)`. */
export function shuffleFloat64InPlace(arr: Float64Array, seed: bigint): void {
	const rng = new SplitMix64(seed);
	for (let i = arr.length - 1; i > 0; i--) {
		const j = rng.nextInt(i + 1);
		const tmp = arr[i]!;
		arr[i] = arr[j]!;
		arr[j] = tmp;
	}
}

/** Fisher–Yates in-place shuffle of a `Uint8Array` using `SplitMix64(seed)`. */
export function shuffleUint8InPlace(arr: Uint8Array, seed: bigint): void {
	const rng = new SplitMix64(seed);
	for (let i = arr.length - 1; i > 0; i--) {
		const j = rng.nextInt(i + 1);
		const tmp = arr[i]!;
		arr[i] = arr[j]!;
		arr[j] = tmp;
	}
}

/** Fisher–Yates in-place shuffle of parallel `Float64Array` pairs using `SplitMix64(seed)`. */
export function shuffleParallelFloat64InPlace(
	arrA: Float64Array,
	arrB: Float64Array,
	seed: bigint,
): void {
	const rng = new SplitMix64(seed);
	for (let i = arrA.length - 1; i > 0; i--) {
		const j = rng.nextInt(i + 1);
		const ta = arrA[i]!;
		arrA[i] = arrA[j]!;
		arrA[j] = ta;
		const tb = arrB[i]!;
		arrB[i] = arrB[j]!;
		arrB[j] = tb;
	}
}

/**
 * Materializes a shuffled `Uint8Array(UNCERTAIN_SCENARIO_COUNT)` Bernoulli mask with exact count
 * `K = Math.round(p * UNCERTAIN_SCENARIO_COUNT)` ones (`p in [0, 1]`).
 */
export function materializeBernoulliMask(p: number, seed: bigint, out?: Uint8Array): Uint8Array {
	const mask = out ?? new Uint8Array(UNCERTAIN_SCENARIO_COUNT);
	const clamped = Math.min(1, Math.max(0, p));
	const k = Math.round(clamped * UNCERTAIN_SCENARIO_COUNT);
	if (k <= 0) {
		mask.fill(0);
		return mask;
	}
	if (k >= UNCERTAIN_SCENARIO_COUNT) {
		mask.fill(1);
		return mask;
	}
	mask.fill(1, 0, k);
	mask.fill(0, k);
	shuffleUint8InPlace(mask, seed);
	return mask;
}

/**
 * Materializes `UNCERTAIN_SCENARIO_COUNT` shuffled midpoint quantiles for an `UncertainSpec` into
 * `out` (or a freshly allocated `Float64Array(UNCERTAIN_SCENARIO_COUNT)`).
 */
export function materializeSpecSamples(
	spec: UncertainSpec,
	seed: bigint,
	out?: Float64Array,
): Float64Array {
	const target = out ?? new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	if (spec.domain === 'boolean') {
		const k = Math.round(Math.min(1, Math.max(0, spec.low)) * UNCERTAIN_SCENARIO_COUNT);
		target.fill(1, 0, k);
		target.fill(0, k);
		if (k > 0 && k < UNCERTAIN_SCENARIO_COUNT) {
			shuffleFloat64InPlace(target, seed);
		}
		return target;
	}
	fillSortedRangeQuantiles(spec.trueLow, spec.span, spec.v, spec.w, spec.min, spec.max, target);
	shuffleFloat64InPlace(target, seed);
	return target;
}

export const SCRATCH_ARENA_SLOTS = 8;

/**
 * Stack-disciplined `8`-slot `Float64Array(UNCERTAIN_SCENARIO_COUNT)` scratch arena (`~160 KB`
 * total) for zero-allocation `WHERE` predicate evaluation, falling back to ephemeral heap
 * allocation only if AST nesting depth exceeds `8`.
 */
export class UncertainScratchArena {
	private readonly slots: readonly Float64Array[];

	public constructor() {
		const list: Float64Array[] = [];
		for (let i = 0; i < SCRATCH_ARENA_SLOTS; i++) {
			list.push(new Float64Array(UNCERTAIN_SCENARIO_COUNT));
		}
		this.slots = Object.freeze(list);
	}

	public acquire(depth: number): Float64Array {
		if (depth >= 0 && depth < SCRATCH_ARENA_SLOTS) {
			return this.slots[depth]!;
		}
		return new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	}
}

export const uncertainScratchArena = new UncertainScratchArena();
