import { EMPTY_FROZEN_ARRAY } from '../search/types';
import { MAX_CLASSIFIER_OUTCOMES, type ClassifierExpr } from './classifier';
import type { SelectorLiteralKey, SelectorSegment } from './classifier-selector';

const MAX_SEGMENT_VARIANTS_PER_BOUNDARY = 256;

interface RawSeg {
	readonly text: string;
	readonly wildcard: boolean;
}

interface NfaState {
	readonly eps: number[];
	piece: { readonly seg: RawSeg; readonly to: number } | null;
	gtTo: number | null;
}

interface DagEdge {
	readonly seg: SelectorSegment | null;
	readonly to: number;
}

interface KeyTransition {
	readonly seg: SelectorSegment;
	readonly to: number;
}

export interface BuiltClassifierDag {
	readonly hasWildcardKey: boolean;
	readonly literalKeys: readonly SelectorLiteralKey[];
	matches(occ: {
		readonly key: string;
		readonly rawKey?: string | undefined;
		readonly contexts: readonly string[];
	}): boolean;
}

function concatRawSeg(a: RawSeg, b: RawSeg): RawSeg {
	if (a.text === '' && !a.wildcard) return b;
	if (b.text === '' && !b.wildcard) return a;
	return { text: a.text + b.text, wildcard: false };
}

function toSelectorSegment(raw: RawSeg): SelectorSegment | null {
	if (raw.wildcard) {
		return { wildcard: true, text: '*' };
	}
	if (raw.text === '') {
		return null;
	}
	return {
		wildcard: false,
		text: raw.text,
		keyLower: raw.text.trim().toLowerCase(),
		contextLower: raw.text.toLowerCase(),
	};
}

/**
 * Compiles a validated {@link ClassifierExpr} into a topologically ordered Segment-DAG
 * matcher without expanding the Cartesian product across `>` layers.
 */
export function buildClassifierDag(ast: ClassifierExpr):
	| { readonly ok: true; readonly dag: BuiltClassifierDag }
	| {
			readonly ok: false;
			readonly reason: 'too-many-outcomes' | 'empty-entries';
			readonly message: string;
	  } {
	const states: NfaState[] = [];
	const newState = (): number => {
		const idx = states.length;
		states.push({ eps: [], piece: null, gtTo: null });
		return idx;
	};

	const boundaryStates: number[] = [0];
	const boundaryIndexByNfaState = new Map<number, number>();

	const build = (expr: ClassifierExpr): { readonly s: number; readonly t: number } => {
		switch (expr.type) {
			case 'word': {
				const s = newState();
				const t = newState();
				if (expr.text === '' && !expr.isWildcard) {
					states[s]!.eps.push(t);
				} else {
					states[s]!.piece = {
						seg: { text: expr.text, wildcard: expr.isWildcard },
						to: t,
					};
				}
				return { s, t };
			}
			case 'concat': {
				const first = build(expr.parts[0]!);
				let curEnd = first.t;
				for (let i = 1; i < expr.parts.length; i++) {
					const next = build(expr.parts[i]!);
					states[curEnd]!.eps.push(next.s);
					curEnd = next.t;
				}
				return { s: first.s, t: curEnd };
			}
			case 'context': {
				const first = build(expr.parts[0]!);
				let curEnd = first.t;
				for (let i = 1; i < expr.parts.length; i++) {
					const next = build(expr.parts[i]!);
					states[curEnd]!.gtTo = next.s;
					const bIdx = boundaryStates.length;
					boundaryStates.push(next.s);
					boundaryIndexByNfaState.set(next.s, bIdx);
					curEnd = next.t;
				}
				return { s: first.s, t: curEnd };
			}
			case 'alt': {
				const s = newState();
				const t = newState();
				for (let i = 0; i < expr.parts.length; i++) {
					const sub = build(expr.parts[i]!);
					states[s]!.eps.push(sub.s);
					states[sub.t]!.eps.push(t);
				}
				return { s, t };
			}
		}
	};

	const rootNfa = build(ast);
	boundaryStates[0] = rootNfa.s;
	boundaryIndexByNfaState.set(rootNfa.s, 0);

	const boundaryCount = boundaryStates.length;
	const acceptBoundary = boundaryCount;
	const dagEdges: DagEdge[][] = Array.from({ length: boundaryCount }, () => []);

	let overflowedSegmentCap = false;
	for (let b = 0; b < boundaryCount; b++) {
		const emitted = new Map<string, DagEdge>();
		let variantVisits = 0;
		const walkPieces = (nfaIdx: number, accSeg: RawSeg): void => {
			if (overflowedSegmentCap) return;
			if (++variantVisits > MAX_SEGMENT_VARIANTS_PER_BOUNDARY * 8) {
				overflowedSegmentCap = true;
				return;
			}
			const st = states[nfaIdx]!;
			if (nfaIdx === rootNfa.t) {
				const selSeg = toSelectorSegment(accSeg);
				const key = `${selSeg === null ? 'E' : selSeg.wildcard ? 'W' : `L:${selSeg.text}`}@${acceptBoundary}`;
				if (!emitted.has(key)) emitted.set(key, { seg: selSeg, to: acceptBoundary });
			}
			if (st.gtTo !== null) {
				const targetB = boundaryIndexByNfaState.get(st.gtTo)!;
				const selSeg = toSelectorSegment(accSeg);
				const key = `${selSeg === null ? 'E' : selSeg.wildcard ? 'W' : `L:${selSeg.text}`}@${targetB}`;
				if (!emitted.has(key)) emitted.set(key, { seg: selSeg, to: targetB });
			}
			if (st.piece !== null) {
				walkPieces(st.piece.to, concatRawSeg(accSeg, st.piece.seg));
			}
			for (let i = 0; i < st.eps.length; i++) {
				walkPieces(st.eps[i]!, accSeg);
			}
			if (emitted.size > MAX_SEGMENT_VARIANTS_PER_BOUNDARY) {
				overflowedSegmentCap = true;
			}
		};

		walkPieces(boundaryStates[b]!, { text: '', wildcard: false });
		if (overflowedSegmentCap) {
			return {
				ok: false,
				reason: 'too-many-outcomes',
				message: `Single classifier segment expands to more than ${MAX_CLASSIFIER_OUTCOMES} concatenated variants.`,
			};
		}
		dagEdges[b] = Array.from(emitted.values());
	}

	const inDegree = new Int32Array(boundaryCount);
	for (let b = 0; b < boundaryCount; b++) {
		for (const e of dagEdges[b]!) {
			if (e.to < boundaryCount) inDegree[e.to]!++;
		}
	}
	const topoOrder: number[] = [];
	for (let b = 0; b < boundaryCount; b++) {
		if (inDegree[b] === 0) topoOrder.push(b);
	}
	for (let q = 0; q < topoOrder.length; q++) {
		for (const e of dagEdges[topoOrder[q]!]!) {
			if (e.to < boundaryCount && --inDegree[e.to]! === 0) topoOrder.push(e.to);
		}
	}

	const canReachAny = new Uint8Array(boundaryCount + 1);
	const canReachNonEmpty = new Uint8Array(boundaryCount + 1);
	const canReachViaEps = new Uint8Array(boundaryCount + 1);
	canReachAny[acceptBoundary] = 1;
	canReachViaEps[acceptBoundary] = 1;

	for (let idx = topoOrder.length - 1; idx >= 0; idx--) {
		const b = topoOrder[idx]!;
		for (const e of dagEdges[b]!) {
			if (e.seg === null) {
				if (canReachAny[e.to]) canReachAny[b] = 1;
				if (canReachNonEmpty[e.to]) canReachNonEmpty[b] = 1;
				if (canReachViaEps[e.to]) canReachViaEps[b] = 1;
			} else if (canReachAny[e.to]) {
				canReachAny[b] = 1;
				canReachNonEmpty[b] = 1;
			}
		}
	}

	if (!canReachNonEmpty[0]) {
		return {
			ok: false,
			reason: 'empty-entries',
			message: 'Classifier selector produced zero non-empty entries.',
		};
	}

	const initialEpsStates = new Set<number>([0]);
	const epsQueue = [0];
	for (let q = 0; q < epsQueue.length; q++) {
		for (const e of dagEdges[epsQueue[q]!]!) {
			if (e.seg === null && e.to < boundaryCount && !initialEpsStates.has(e.to)) {
				initialEpsStates.add(e.to);
				epsQueue.push(e.to);
			}
		}
	}

	const keyTransitions: KeyTransition[] = [];
	let hasWildcardKey = false;
	const literalKeysBuf: SelectorLiteralKey[] = [];
	const seenLiteralLower = new Set<string>();

	for (const u of initialEpsStates) {
		for (const e of dagEdges[u]!) {
			if (e.seg !== null && canReachAny[e.to]) {
				keyTransitions.push({ seg: e.seg, to: e.to });
				if (e.seg.wildcard) {
					hasWildcardKey = true;
				} else if (!seenLiteralLower.has(e.seg.keyLower)) {
					seenLiteralLower.add(e.seg.keyLower);
					literalKeysBuf.push({ rawKey: e.seg.text, lowerKey: e.seg.keyLower });
				}
			}
		}
	}

	const literalBoundariesByText = new Map<string, Set<number>>();
	let hasRepeatedContextLiteral = false;
	for (let b = 1; b < boundaryCount; b++) {
		for (const e of dagEdges[b]!) {
			if (e.seg !== null && !e.seg.wildcard) {
				let set = literalBoundariesByText.get(e.seg.text);
				if (set === undefined) {
					set = new Set<number>([b]);
					literalBoundariesByText.set(e.seg.text, set);
				} else if (!set.has(b)) {
					set.add(b);
					hasRepeatedContextLiteral = true;
				}
			}
		}
	}

	const matchesDedupDfs = (
		b: number,
		pos: number,
		lowerContexts: readonly string[],
		seenTexts: ReadonlySet<string>,
	): boolean => {
		if (b === acceptBoundary || canReachViaEps[b]) return true;
		for (const e of dagEdges[b]!) {
			if (!canReachAny[e.to]) continue;
			if (e.seg === null) {
				if (matchesDedupDfs(e.to, pos, lowerContexts, seenTexts)) return true;
			} else if (e.seg.wildcard) {
				if (
					pos < lowerContexts.length &&
					matchesDedupDfs(e.to, pos + 1, lowerContexts, seenTexts)
				) {
					return true;
				}
			} else if (seenTexts.has(e.seg.text)) {
				if (matchesDedupDfs(e.to, pos, lowerContexts, seenTexts)) return true;
			} else {
				for (let idx = pos; idx < lowerContexts.length; idx++) {
					if (lowerContexts[idx] === e.seg.contextLower) {
						const nextSeen = new Set(seenTexts);
						nextSeen.add(e.seg.text);
						if (matchesDedupDfs(e.to, idx + 1, lowerContexts, nextSeen)) return true;
						break;
					}
				}
			}
		}
		return false;
	};

	const inf = 0x3fffffff;
	return {
		ok: true,
		dag: {
			hasWildcardKey,
			literalKeys:
				literalKeysBuf.length === 0 ? EMPTY_FROZEN_ARRAY : Object.freeze(literalKeysBuf),
			matches(occ): boolean {
				const matchedTargets: number[] = [];
				for (const kt of keyTransitions) {
					const seg = kt.seg;
					const ok = seg.wildcard
						? true
						: seg.keyLower !== ''
							? occ.key === seg.keyLower
							: (occ.rawKey ?? occ.key).toLowerCase() === seg.contextLower;
					if (!ok) continue;
					if (canReachViaEps[kt.to]) return true;
					matchedTargets.push(kt.to);
				}
				if (matchedTargets.length === 0 || occ.contexts.length === 0) return false;

				const ctxLen = occ.contexts.length;
				const lowerContexts = occ.contexts.map((c) => c.toLowerCase());
				if (hasRepeatedContextLiteral) {
					const emptySeen = new Set<string>();
					return matchedTargets.some((t) =>
						matchesDedupDfs(t, 0, lowerContexts, emptySeen),
					);
				}

				const bestPos = new Int32Array(boundaryCount + 1).fill(inf);
				for (const t of matchedTargets) bestPos[t] = 0;
				for (const b of topoOrder) {
					const cur = bestPos[b]!;
					if (cur > ctxLen) continue;
					for (const e of dagEdges[b]!) {
						if (!canReachAny[e.to]) continue;
						if (e.seg === null) {
							if (cur < bestPos[e.to]!) bestPos[e.to] = cur;
						} else if (e.seg.wildcard) {
							if (cur < ctxLen && cur + 1 < bestPos[e.to]!) bestPos[e.to] = cur + 1;
						} else {
							for (let idx = cur; idx < ctxLen; idx++) {
								if (lowerContexts[idx] === e.seg.contextLower) {
									if (idx + 1 < bestPos[e.to]!) bestPos[e.to] = idx + 1;
									break;
								}
							}
						}
					}
					if (bestPos[acceptBoundary]! <= ctxLen) return true;
				}
				return bestPos[acceptBoundary]! <= ctxLen;
			},
		},
	};
}
