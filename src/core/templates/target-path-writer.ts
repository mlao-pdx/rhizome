import { FORBIDDEN_KEYS } from '@core/search';
import type { Context } from 'liquidjs';
import { isPlainRecord, safeMergeKeyValue, shallowClonePlainRecord } from './projection-evaluator';
import { notifyTargetPathSkip, type ResolvedTargetStep } from './target-path-dynamic';
import { unwrapLiquidValue } from './temporal-drop';

type MutableContainer = Record<string, unknown> | unknown[];

function resolveValidArrayTargetIndexOrSkip(
	arr: readonly unknown[],
	step: ResolvedTargetStep,
	ctx?: Context,
): number | null {
	if (step.intIndex === null) {
		notifyTargetPathSkip(
			ctx,
			step.rawPath,
			`Key \`${step.key}\` is not an integer array index for an array of length \`${String(arr.length)}\`; write skipped.`,
			`Pass an integer index in \`0..${String(Math.max(0, arr.length - 1))}\`, or use \`| concat: [value]\` to append elements.`,
		);
		return null;
	}
	if (step.intIndex < 0 || step.intIndex >= arr.length) {
		notifyTargetPathSkip(
			ctx,
			step.rawPath,
			`Array index \`${String(step.intIndex)}\` is outside \`0..${String(Math.max(0, arr.length - 1))}\` (length \`${String(arr.length)}\`); write skipped.`,
			arr.length === 0
				? 'Cannot index into an empty array; use `| concat: [value]` to add elements.'
				: `Pass an existing index in \`0..${String(arr.length - 1)}\`, or use \`| concat: [value]\` to append new elements.`,
		);
		return null;
	}
	return step.intIndex;
}

function canResolveStepsWithoutArraySkip(
	rootContainer: MutableContainer,
	steps: readonly ResolvedTargetStep[],
	ctx?: Context,
): boolean {
	let cur: unknown = rootContainer;
	for (let i = 0; i < steps.length; i++) {
		const step = steps[i]!;
		if (Array.isArray(cur)) {
			const idx = resolveValidArrayTargetIndexOrSkip(cur, step, ctx);
			if (idx === null) return false;
			cur = i + 1 < steps.length ? unwrapLiquidValue(cur[idx]) : undefined;
		} else if (isPlainRecord(cur)) {
			if (FORBIDDEN_KEYS.has(step.key)) return false;
			cur =
				i + 1 < steps.length && Object.prototype.hasOwnProperty.call(cur, step.key)
					? unwrapLiquidValue(cur[step.key])
					: undefined;
		} else {
			if (FORBIDDEN_KEYS.has(step.key)) return false;
			cur = undefined;
		}
	}
	return true;
}

function stepIntoChildContainer(
	parent: MutableContainer,
	step: ResolvedTargetStep,
	clonedContainers: Set<object>,
): MutableContainer {
	if (Array.isArray(parent)) {
		const idx = step.intIndex!;
		const existing = unwrapLiquidValue(parent[idx]);
		if (Array.isArray(existing)) {
			if (clonedContainers.has(existing)) return existing as unknown[];
			const clonedArr = (existing as readonly unknown[]).slice();
			parent[idx] = clonedArr;
			clonedContainers.add(clonedArr);
			return clonedArr;
		}
		if (isPlainRecord(existing)) {
			if (clonedContainers.has(existing)) return existing;
			const clonedObj = shallowClonePlainRecord(existing);
			parent[idx] = clonedObj;
			clonedContainers.add(clonedObj);
			return clonedObj;
		}
		const fresh: Record<string, unknown> = {};
		parent[idx] = fresh;
		clonedContainers.add(fresh);
		return fresh;
	}

	const seg = step.key;
	const existing = Object.prototype.hasOwnProperty.call(parent, seg)
		? unwrapLiquidValue(parent[seg])
		: undefined;
	if (Array.isArray(existing)) {
		if (clonedContainers.has(existing)) return existing as unknown[];
		const clonedArr = (existing as readonly unknown[]).slice();
		parent[seg] = clonedArr;
		clonedContainers.add(clonedArr);
		return clonedArr;
	}
	if (isPlainRecord(existing)) {
		if (clonedContainers.has(existing)) return existing;
		const clonedObj = shallowClonePlainRecord(existing);
		parent[seg] = clonedObj;
		clonedContainers.add(clonedObj);
		return clonedObj;
	}
	const fresh: Record<string, unknown> = {};
	parent[seg] = fresh;
	clonedContainers.add(fresh);
	return fresh;
}

export function writeResolvedTargetSteps(
	rootContainer: MutableContainer,
	promotedByContainer: Map<Record<string, unknown>, Set<string>> | null,
	clonedContainers: Set<object>,
	steps: readonly ResolvedTargetStep[],
	val: unknown,
	mode: 'merge' | 'overwrite',
	ctx?: Context,
): void {
	if (steps.length === 0) return;
	if (!canResolveStepsWithoutArraySkip(rootContainer, steps, ctx)) return;

	let current: MutableContainer = rootContainer;
	for (let i = 0; i < steps.length - 1; i++) {
		current = stepIntoChildContainer(current, steps[i]!, clonedContainers);
	}

	const leaf = steps[steps.length - 1]!;
	if (Array.isArray(current)) {
		current[leaf.intIndex!] = val === undefined ? null : val;
		return;
	}

	if (FORBIDDEN_KEYS.has(leaf.key)) return;
	if (mode === 'merge' && promotedByContainer !== null) {
		let promotedSet = promotedByContainer.get(current);
		if (!promotedSet) {
			promotedSet = new Set<string>();
			promotedByContainer.set(current, promotedSet);
		}
		safeMergeKeyValue(current, promotedSet, leaf.key, val);
	} else {
		current[leaf.key] = val === undefined ? null : val;
	}
}

export function assignResolvedStepsIntoScope(
	targetScope: Record<string, unknown>,
	evalCtx: Context,
	seedOuterContainers: boolean,
	steps: readonly ResolvedTargetStep[],
	value: unknown,
): void {
	if (steps.length === 0) return;
	const rootKey = steps[0]!.key;
	if (FORBIDDEN_KEYS.has(rootKey)) return;
	const normalizedValue = value === undefined ? null : value;
	if (steps.length === 1) {
		targetScope[rootKey] = normalizedValue;
		return;
	}

	const rawLocal = Object.prototype.hasOwnProperty.call(targetScope, rootKey)
		? unwrapLiquidValue(targetScope[rootKey])
		: undefined;
	const rawExisting =
		rawLocal !== undefined
			? rawLocal
			: seedOuterContainers
				? unwrapLiquidValue(evalCtx.getSync([rootKey]))
				: undefined;

	const tailSteps = steps.slice(1);
	if (Array.isArray(rawExisting)) {
		if (!canResolveStepsWithoutArraySkip(rawExisting, tailSteps, evalCtx)) return;
		const copy = (rawExisting as readonly unknown[]).slice();
		targetScope[rootKey] = copy;
		writeResolvedTargetSteps(
			copy,
			null,
			new Set<object>([copy]),
			tailSteps,
			normalizedValue,
			'overwrite',
			evalCtx,
		);
		return;
	}
	if (isPlainRecord(rawExisting)) {
		if (!canResolveStepsWithoutArraySkip(rawExisting, tailSteps, evalCtx)) return;
		const copy = shallowClonePlainRecord(rawExisting);
		targetScope[rootKey] = copy;
		writeResolvedTargetSteps(
			copy,
			null,
			new Set<object>([copy]),
			tailSteps,
			normalizedValue,
			'overwrite',
			evalCtx,
		);
		return;
	}
	const fresh: Record<string, unknown> = {};
	targetScope[rootKey] = fresh;
	writeResolvedTargetSteps(
		fresh,
		null,
		new Set<object>([fresh]),
		tailSteps,
		normalizedValue,
		'overwrite',
		evalCtx,
	);
}
