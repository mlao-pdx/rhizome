import { BoundedLruMap } from '@core/cache/bounded-lru-map';
import {
	evaluateInlineRhizomeExpression,
	type InlineEvaluationResult,
	type TemplateImportSnapshot,
	type TemplateRuntimeContext,
	type VaultQueryMatch,
} from '@core/templates';
import {
	isAnyUncertainDrop,
	UncertainBoolean,
	UncertainDuration,
	UncertainNumber,
	UncertainNumericInterval,
	UncertainTemporalInterval,
} from '@core/uncertain';

const INLINE_LIVE_PREVIEW_MEMO_CAPACITY = 256;
const FNV_OFFSET_64 = 0xcbf29ce484222325n;
const FNV_PRIME_64 = 0x100000001b3n;
const MASK_64 = 0xffff_ffff_ffff_ffffn;

const memoStampBySnapshot = new WeakMap<TemplateImportSnapshot, string>();

function fnvMixString(hash: bigint, str: string): bigint {
	let h = hash;
	for (let i = 0; i < str.length; i++) {
		h = ((h ^ BigInt(str.charCodeAt(i))) * FNV_PRIME_64) & MASK_64;
	}
	return h;
}

function summarizeImportedValue(val: unknown, depth = 0): string {
	if (val === null) return 'n';
	if (val === undefined) return 'u';
	if (typeof val === 'number') return `num:${String(val)}`;
	if (typeof val === 'boolean') return `bool:${String(val)}`;
	if (typeof val === 'string') return `s:${val}`;
	if (isAnyUncertainDrop(val)) {
		if (val instanceof UncertainNumber) {
			return `un:${String(val.p5)},${String(val.p50)},${String(val.p95)},${String(val.samples[0] ?? 0)}`;
		}
		if (val instanceof UncertainDuration) {
			return `ud:${val.grain},${String(val.p5Scalar)},${String(val.p50Scalar)},${String(val.p95Scalar)}`;
		}
		if (val instanceof UncertainTemporalInterval) {
			return `ut:${val.grain},${String(val.p5StartMs)},${String(val.p95StartMs)},${String(val.endMs[0] ?? 0)}`;
		}
		if (val instanceof UncertainNumericInterval) {
			return `ui:${String(val.start.p5)},${String(val.end.p95)}`;
		}
		if (val instanceof UncertainBoolean) {
			return `ub:${String(val.matchCount)},${String(val.earlyCount)},${String(val.lateCount)}`;
		}
	}
	if (depth > 2) return 'o';
	if (Array.isArray(val)) {
		return `[${val.map((el) => summarizeImportedValue(el, depth + 1)).join(',')}]`;
	}
	if (typeof val === 'object') {
		if (
			Object.getPrototypeOf(val) !== Object.prototype &&
			Object.getPrototypeOf(val) !== null
		) {
			const customToString = (val as { toString?: () => string }).toString;
			if (
				typeof customToString === 'function' &&
				customToString !== Object.prototype.toString
			) {
				return `d:${customToString.call(val)}`;
			}
		}
		const rec = val as Record<string, unknown>;
		const keys = Object.keys(val).sort();
		return `{${keys.map((k) => `${k}:${summarizeImportedValue(rec[k], depth + 1)}`).join(',')}}`;
	}
	return '?';
}

export function computeImportSnapshotMemoStamp(
	snapshot: TemplateImportSnapshot | undefined,
): string {
	if (!snapshot) return '';
	const cached = memoStampBySnapshot.get(snapshot);
	if (cached !== undefined) return cached;

	let h = FNV_OFFSET_64;
	const leafKeys = [...snapshot.leaves.keys()].sort();
	for (let i = 0; i < leafKeys.length; i++) {
		const k = leafKeys[i]!;
		const entry = snapshot.leaves.get(k)!;
		h = fnvMixString(h, `L:${k}=${summarizeImportedValue(entry.value)}\0`);
	}
	const confKeys = [...snapshot.conflicts.keys()].sort();
	for (let i = 0; i < confKeys.length; i++) {
		const k = confKeys[i]!;
		const c = snapshot.conflicts.get(k)!;
		h = fnvMixString(h, `C:${k}=${c.kind}:${c.issue}\0`);
	}
	const hex = h.toString(16).padStart(16, '0');
	memoStampBySnapshot.set(snapshot, hex);
	return hex;
}

export class InlineLivePreviewEvalMemo {
	private readonly cache = new BoundedLruMap<string, InlineEvaluationResult>(
		INLINE_LIVE_PREVIEW_MEMO_CAPACITY,
	);
	private importEpoch = 0;

	public bumpImportEpoch(): void {
		this.importEpoch += 1;
	}

	public clear(): void {
		this.cache.clear();
	}

	public evaluateOrReuse(params: {
		readonly sourcePath: string;
		readonly headingLevel: number;
		readonly inlineSpanOrdinal: number;
		readonly expr: string;
		readonly hostRevisionHash: string;
		readonly importStamp: string;
		readonly hostMatch: VaultQueryMatch | null;
		readonly runtimeCtx: TemplateRuntimeContext;
	}): InlineEvaluationResult {
		const key = `${params.sourcePath}\0${String(params.headingLevel)}\0${String(params.inlineSpanOrdinal)}\0${params.expr}\0${params.hostRevisionHash}\0${params.importStamp}\0${String(this.importEpoch)}`;
		const cached = this.cache.get(key);
		if (cached !== undefined) return cached;
		const evaluated = evaluateInlineRhizomeExpression(
			params.expr,
			params.hostMatch,
			params.runtimeCtx,
		);
		this.cache.set(key, evaluated);
		return evaluated;
	}
}
