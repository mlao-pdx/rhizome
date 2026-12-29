export type RandomValuesProvider = (buf: Uint32Array) => void;

export interface BoundedCsprng {
	nextBoundedInt(bound: number): number;
	pickIndex(length: number): number;
	shuffleInPlace<T>(items: T[]): T[];
	sampleWithoutReplacement<T>(items: readonly T[], count: number): T[];
	sampleWithReplacement<T>(items: readonly T[], count: number): T[];
}

const CSPRNG_BUFFER_WORDS = 16;
const TWO_POW_32 = 0x1_0000_0000n;

function defaultWebCryptoFill(buf: Uint32Array): void {
	crypto.getRandomValues(buf);
}

/**
 * Creates a mobile- and desktop-safe bounded CSPRNG backed by `globalThis.crypto.getRandomValues`
 * (or an optional `randomValues` hook for deterministic unit/property/soak replay) using Lemire's
 * modulo-bias-free 64-bit multiplication rejection (`0` `Math.random()`, `0` `node:crypto`).
 */
export function createBoundedCsprng(randomValues?: RandomValuesProvider): BoundedCsprng {
	const fill = randomValues ?? defaultWebCryptoFill;
	const buffer = new Uint32Array(CSPRNG_BUFFER_WORDS);
	let cursor = CSPRNG_BUFFER_WORDS;

	const nextUint32 = (): number => {
		if (cursor >= CSPRNG_BUFFER_WORDS) {
			fill(buffer);
			cursor = 0;
		}
		const val = buffer[cursor]!;
		cursor++;
		return val >>> 0;
	};

	const nextBoundedInt = (bound: number): number => {
		if (!Number.isSafeInteger(bound) || bound <= 1) return 0;
		if (bound > 0xffff_ffff) {
			throw new RangeError(`CSPRNG bound must be <= 2^32 - 1 (got ${String(bound)})`);
		}
		const s = BigInt(bound >>> 0);
		let x = BigInt(nextUint32());
		let m = x * s;
		let l = m & 0xffff_ffffn;
		if (l < s) {
			const threshold = (TWO_POW_32 - s) % s;
			while (l < threshold) {
				x = BigInt(nextUint32());
				m = x * s;
				l = m & 0xffff_ffffn;
			}
		}
		return Number(m >> 32n);
	};

	const shuffleInPlace = <T>(items: T[]): T[] => {
		for (let i = items.length - 1; i > 0; i--) {
			const j = nextBoundedInt(i + 1);
			if (j !== i) {
				const tmp = items[i]!;
				items[i] = items[j]!;
				items[j] = tmp;
			}
		}
		return items;
	};

	const pickIndex = (length: number): number => {
		if (!Number.isSafeInteger(length) || length <= 0) {
			throw new RangeError(`CSPRNG pool length must be >= 1 (got ${String(length)})`);
		}
		return nextBoundedInt(length);
	};

	const sampleWithoutReplacement = <T>(items: readonly T[], count: number): T[] => {
		const n = items.length;
		if (n === 0 || count <= 0) return [];
		const take = Math.min(count, n);
		const pool = items.slice();
		for (let i = 0; i < take; i++) {
			const j = i + nextBoundedInt(n - i);
			if (j !== i) {
				const tmp = pool[i]!;
				pool[i] = pool[j]!;
				pool[j] = tmp;
			}
		}
		return pool.slice(0, take);
	};

	const sampleWithReplacement = <T>(items: readonly T[], count: number): T[] => {
		const n = items.length;
		if (n === 0 || count <= 0) return [];
		const out: T[] = new Array<T>(count);
		for (let i = 0; i < count; i++) {
			out[i] = items[nextBoundedInt(n)]!;
		}
		return out;
	};

	return {
		nextBoundedInt,
		pickIndex,
		shuffleInPlace,
		sampleWithoutReplacement,
		sampleWithReplacement,
	};
}
