import type { DirectedAdjacency, VaultGraphSnapshot } from './graph-evaluator';
import type { HopBounds } from './types';

const MAX_RESIDUAL_DFS_STEPS = 65_536;

/**
 * Computes the set of vault paths `u` that have a cycle-free simple path of length
 * `k` (`hops.minHops <= k <= hops.maxHops`) to at least one target in `targetIndices`.
 *
 * Uses a 2-origin multi-source reverse BFS (`O(V + E)`) that is exact for `minHops <= 1`
 * and serves as a shortest-distance prefilter + branch bound for `minHops >= 2`.
 */
export function computeReachablePaths(
	graph: VaultGraphSnapshot,
	adjacency: DirectedAdjacency,
	hops: HopBounds,
	targetIndices: readonly number[],
): ReadonlySet<string> {
	const vCount = graph.docsByIndex.length;
	if (vCount === 0 || targetIndices.length === 0) {
		return new Set<string>();
	}

	const isTarget = new Uint8Array(vCount);
	const targets: number[] = [];
	for (let i = 0; i < targetIndices.length; i++) {
		const idx = targetIndices[i]!;
		if (idx >= 0 && idx < vCount && isTarget[idx] === 0) {
			isTarget[idx] = 1;
			targets.push(idx);
		}
	}
	if (targets.length === 0) {
		return new Set<string>();
	}

	const origin1 = new Int32Array(vCount).fill(-1);
	const dist1 = new Int32Array(vCount).fill(-1);
	const origin2 = new Int32Array(vCount).fill(-1);
	const dist2 = new Int32Array(vCount).fill(-1);

	const cap = Math.max(2, vCount * 2);
	const qNode = new Int32Array(cap);
	const qOrig = new Int32Array(cap);
	const qDist = new Int32Array(cap);
	let head = 0;
	let tail = 0;

	for (let i = 0; i < targets.length; i++) {
		const t = targets[i]!;
		origin1[t] = t;
		dist1[t] = 0;
		qNode[tail] = t;
		qOrig[tail] = t;
		qDist[tail] = 0;
		tail++;
	}

	const reverseAdj = adjacency.reverse;
	while (head < tail) {
		const curr = qNode[head]!;
		const orig = qOrig[head]!;
		const dist = qDist[head]!;
		head++;

		if (dist >= hops.maxHops) continue;
		const nextDist = dist + 1;
		const preds = reverseAdj[curr]!;
		for (let i = 0; i < preds.length; i++) {
			const prev = preds[i]!;
			if (prev === orig) continue;
			if (origin1[prev] === -1) {
				origin1[prev] = orig;
				dist1[prev] = nextDist;
				qNode[tail] = prev;
				qOrig[tail] = orig;
				qDist[tail] = nextDist;
				tail++;
			} else if (origin1[prev] !== orig && origin2[prev] === -1) {
				origin2[prev] = orig;
				dist2[prev] = nextDist;
				qNode[tail] = prev;
				qOrig[tail] = orig;
				qDist[tail] = nextDist;
				tail++;
			}
		}
	}

	const matchedPaths = new Set<string>();

	if (hops.minHops <= 1) {
		for (let u = 0; u < vCount; u++) {
			const hit =
				isTarget[u] === 1 ? hops.minHops === 0 || origin2[u] !== -1 : origin1[u] !== -1;
			if (hit) matchedPaths.add(graph.docsByIndex[u]!.file.path);
		}
		return matchedPaths;
	}

	const forwardAdj = adjacency.forward;
	const onPath = new Uint8Array(vCount);

	const hasResidualSimplePath = (start: number): boolean => {
		let steps = 0;
		const dfs = (curr: number, depth: number): boolean => {
			if (++steps > MAX_RESIDUAL_DFS_STEPS) return false;
			const rem = hops.maxHops - depth;
			const o1 = origin1[curr]!;
			if (o1 === -1) return false;
			if (o1 !== start) {
				if (dist1[curr]! > rem) return false;
			} else {
				const o2 = origin2[curr]!;
				if (o2 === -1 || dist2[curr]! > rem) return false;
			}

			const nexts = forwardAdj[curr]!;
			const nextDepth = depth + 1;
			for (let i = 0; i < nexts.length; i++) {
				const next = nexts[i]!;
				if (onPath[next] === 1) continue;
				if (nextDepth >= hops.minHops && isTarget[next] === 1) return true;
				if (nextDepth < hops.maxHops) {
					onPath[next] = 1;
					const found = dfs(next, nextDepth);
					onPath[next] = 0;
					if (found) return true;
				}
			}
			return false;
		};

		onPath[start] = 1;
		const ok = dfs(start, 0);
		onPath[start] = 0;
		return ok;
	};

	for (let u = 0; u < vCount; u++) {
		const shortestNonSelf = isTarget[u] === 1 ? dist2[u]! : dist1[u]!;
		if (shortestNonSelf === -1) continue;
		if (shortestNonSelf >= hops.minHops || hasResidualSimplePath(u)) {
			matchedPaths.add(graph.docsByIndex[u]!.file.path);
		}
	}

	return matchedPaths;
}
