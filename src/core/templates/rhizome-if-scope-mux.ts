import { FORBIDDEN_KEYS, formatCanonicalExportPath } from '@core/search';
import {
	cloneUncertainDropWithSources,
	isAnyUncertainDrop,
	mergeUncertainLeafSources,
	stampAssignedVariableProvenance,
	UNCERTAIN_SCENARIO_COUNT,
	UncertainBoolean,
	type UncertainLeafSource,
} from '@core/uncertain';
import { muxUncertainChooseBranches } from './choose-materialize';
import { unwrapLiquidValue } from './temporal-drop';
import type { CursorSelectionRange } from './types';
import { isCloneablePlainScopeRecord } from './var-path-tag-args';

export interface DisjointScenarioValueSlice {
	readonly mask: Uint8Array;
	readonly count: number;
	readonly value: unknown;
}

/**
 * Muxes a variable assigned across disjoint scenario slices of an uncertain `{% if %}` /
 * `{% elsif %}` / `{% else %}` block into a unified Uncertain Drop carrying flat union provenance
 * across all branch conditions and assigned branch expressions.
 */
export function muxScopeVariableAcrossBranches(params: {
	readonly varName: string;
	readonly slices: readonly DisjointScenarioValueSlice[];
	readonly conditionSources: ReadonlyArray<readonly UncertainLeafSource[]>;
	readonly timeZone: string;
	readonly referenceTimeMs: number;
	readonly language: string;
	readonly hostDocPath: string | null;
}): unknown {
	const { varName, slices, conditionSources, timeZone, referenceTimeMs, language, hostDocPath } =
		params;

	const active = slices.filter((s) => s.count > 0);
	if (active.length === 0) return null;

	let allCondSources: readonly UncertainLeafSource[] = Object.freeze([]);
	for (const list of conditionSources) {
		allCondSources = mergeUncertainLeafSources(allCondSources, list);
	}
	if (active.length === 1) {
		const single = unwrapLiquidValue(active[0]!.value);
		if (isAnyUncertainDrop(single)) {
			const merged = mergeUncertainLeafSources(allCondSources, single.sources);
			const withCondSources = cloneUncertainDropWithSources(single, merged);
			return stampAssignedVariableProvenance(withCondSources, varName, hostDocPath);
		}
		return single;
	}

	const unwrappedActive = active.map((s) => unwrapLiquidValue(s.value));
	const hasPlainRecord = unwrappedActive.some((v) => isCloneablePlainScopeRecord(v));
	if (
		hasPlainRecord &&
		unwrappedActive.every(
			(v) => v === null || v === undefined || isCloneablePlainScopeRecord(v),
		)
	) {
		const firstObj = unwrappedActive[0];
		if (unwrappedActive.every((v) => Object.is(v, firstObj))) {
			return firstObj;
		}
		const keys = new Set<string>();
		for (const v of unwrappedActive) {
			if (isCloneablePlainScopeRecord(v)) {
				for (const k of Object.keys(v)) {
					if (!FORBIDDEN_KEYS.has(k)) keys.add(k);
				}
			}
		}
		const out: Record<string, unknown> = {};
		for (const k of keys) {
			const childSlices: DisjointScenarioValueSlice[] = active.map((s, idx) => {
				const rec = unwrappedActive[idx];
				return {
					mask: s.mask,
					count: s.count,
					value:
						isCloneablePlainScopeRecord(rec) &&
						Object.prototype.hasOwnProperty.call(rec, k)
							? rec[k]
							: null,
				};
			});
			const firstChildVal = childSlices[0]!.value;
			if (childSlices.every((cs) => Object.is(cs.value, firstChildVal))) {
				out[k] = firstChildVal;
			} else {
				const suffix = /^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(k)
					? `.${k}`
					: formatCanonicalExportPath(['_', k]).slice(1);
				out[k] = muxScopeVariableAcrossBranches({
					varName: `${varName}${suffix}`,
					slices: childSlices,
					conditionSources,
					timeZone,
					referenceTimeMs,
					language,
					hostDocPath,
				});
			}
		}
		return out;
	}

	let acc: unknown = unwrapLiquidValue(active[active.length - 1]!.value);
	const covered = active[active.length - 1]!.mask.slice();
	let coveredCount = active[active.length - 1]!.count;

	for (let k = active.length - 2; k >= 0; k--) {
		const cur = active[k]!;
		const curVal = unwrapLiquidValue(cur.value);
		const relMask = new Uint8Array(UNCERTAIN_SCENARIO_COUNT);
		const totalPair = cur.count + coveredCount;
		const relShare = totalPair > 0 ? cur.count / totalPair : 0.5;
		let uncovSeen = 0;

		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			if (cur.mask[i] === 1) {
				relMask[i] = 1;
				covered[i] = 1;
			} else if (covered[i] === 1) {
				relMask[i] = 0;
			} else {
				uncovSeen++;
				relMask[i] =
					Math.floor(uncovSeen * relShare) > Math.floor((uncovSeen - 1) * relShare)
						? 1
						: 0;
			}
		}
		coveredCount += cur.count;

		const relCond = new UncertainBoolean({
			mask: relMask,
			sources: allCondSources,
		});
		acc = muxUncertainChooseBranches(relCond, curVal, acc, {
			timeZone,
			referenceTimeMs,
			language,
		});
	}

	if (isAnyUncertainDrop(acc)) {
		return stampAssignedVariableProvenance(acc, varName, hostDocPath);
	}
	return acc;
}

export function trimBlankOuterLinesWithCursors(
	rawBody: string,
	rawCursors: readonly CursorSelectionRange[],
): { readonly body: string; readonly cursors: readonly CursorSelectionRange[] } {
	const leadMatch = /^(?:[ \t]*\r?\n)+/.exec(rawBody);
	const leadLen = leadMatch ? leadMatch[0].length : 0;
	const afterLead = rawBody.slice(leadLen);
	const trailMatch = /(?:\r?\n[ \t]*)+$/.exec(afterLead);
	const body = trailMatch
		? afterLead.slice(0, afterLead.length - trailMatch[0].length)
		: afterLead;
	if (rawCursors.length === 0) {
		return { body, cursors: rawCursors };
	}
	const cursors = rawCursors.map((c) => ({
		anchor: Math.max(0, Math.min(body.length, c.anchor - leadLen)),
		head: Math.max(0, Math.min(body.length, c.head - leadLen)),
	}));
	return { body, cursors };
}

export function escapePipesOutsideHtmlTags(html: string): string {
	let out = '';
	let inTag = false;
	for (let i = 0; i < html.length; i++) {
		const ch = html[i]!;
		if (ch === '<') inTag = true;
		else if (ch === '>') inTag = false;
		else if (!inTag && ch === '|') {
			out += '&#124;';
			continue;
		}
		out += ch;
	}
	return out;
}

function maxBacktickRun(text: string): number {
	let max = 0;
	let cur = 0;
	for (let i = 0; i < text.length; i++) {
		if (text[i] === '`') {
			cur++;
			if (cur > max) max = cur;
		} else {
			cur = 0;
		}
	}
	return max;
}

export function formatOneTimeInlineChooseSpan(
	nonEmpty: ReadonlyArray<{ readonly share: number; readonly body: string }>,
): string {
	const cleanText = (s: string) => JSON.stringify(s.replace(/\s*\r?\n\s*/g, ' ').trim());
	const sumShare = nonEmpty.reduce((acc, b) => acc + b.share, 0);
	const arms: Array<{ readonly share: number; readonly body: string }> =
		1 - sumShare > 1e-6 ? [...nonEmpty, { share: 1 - sumShare, body: '' }] : [...nonEmpty];

	let expr = cleanText(arms[arms.length - 1]!.body);
	let remProb = arms[arms.length - 1]!.share;
	for (let i = arms.length - 2; i >= 0; i--) {
		const b = arms[i]!;
		const relProb = remProb + b.share > 0 ? b.share / (remProb + b.share) : 0.5;
		const pct = Number((relProb * 100).toFixed(2));
		const stage = `${String(pct)}% | cmp | choose: ${cleanText(b.body)}, ${expr}`;
		expr = i === 0 ? stage : `(${stage})`;
		remProb += b.share;
	}
	const run = maxBacktickRun(expr);
	if (run === 0) return `\`\u25CA ${expr}\``;
	const fence = '`'.repeat(run + 1);
	return `${fence} \u25CA ${expr} ${fence}`;
}
