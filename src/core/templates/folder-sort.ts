const NATURAL_SEGMENT_COLLATOR = new Intl.Collator('en', {
	usage: 'sort',
	sensitivity: 'base',
	numeric: true,
});

/**
 * Deterministic segment-wise natural folder comparator (`Sprint 2` before `Sprint 10`,
 * shorter ancestor prefix before children, case-insensitive primary pass with deterministic
 * UTF-16 code-unit tie-breaker when all segments tie on `sensitivity: 'base'`).
 */
export function compareFolderPathsNaturally(a: string, b: string): number {
	if (a === b) return 0;
	const segsA = a.split('/');
	const segsB = b.split('/');
	const minLen = Math.min(segsA.length, segsB.length);
	for (let i = 0; i < minLen; i++) {
		const cmp = NATURAL_SEGMENT_COLLATOR.compare(segsA[i]!, segsB[i]!);
		if (cmp !== 0) return cmp;
	}
	if (segsA.length !== segsB.length) {
		return segsA.length - segsB.length;
	}
	for (let i = 0; i < minLen; i++) {
		const segA = segsA[i]!;
		const segB = segsB[i]!;
		if (segA !== segB) return segA < segB ? -1 : 1;
	}
	return 0;
}
