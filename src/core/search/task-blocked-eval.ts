import type { TaskBlockIndexPort } from '@ports/task-block-index-port';
import { isUncertainSpec } from '../uncertain/uncertain-spec';
import { durationSpanFromStep, type DurationSpanValue } from './duration-algebra';
import type { ScalarOutcome } from './scalar-expr-plan';
import type { DocumentEvaluationContext, NormalizedDocument, NormalizedTask } from './types';

/**
 * Evaluates 1-hop date-free `.blocked` status for a `NormalizedTask` (or task-like record)
 * against `TaskBlockIndexPort` in O(dependsOn.length) time:
 * - Returns `false` immediately when `status` is `'done'`, `'cancelled'`, or `'non_task'`,
 *   or when `dependsOn` is empty.
 * - Otherwise inspects every non-empty predecessor `id` in `dependsOn`, invoking
 *   `onTaskIdConsulted(id)` on each so reactive query/template/inline/export dependencies
 *   capture both resolved and `'missing'`/`'conflicted'` sentinels, and returns `true` iff
 *   at least one unambiguous predecessor in `TaskBlockIndexPort` has
 *   `status === 'todo' || status === 'in_progress'`.
 */
export function evaluateTaskBlocked1Hop(
	task: { readonly status?: unknown; readonly dependsOn?: unknown },
	taskBlockIndex?: TaskBlockIndexPort,
	onTaskIdConsulted?: (id: string) => void,
): boolean {
	const status = task.status;
	if (status === 'done' || status === 'cancelled' || status === 'non_task') {
		return false;
	}
	const dependsOn: readonly unknown[] = Array.isArray(task.dependsOn) ? task.dependsOn : [];
	if (dependsOn.length === 0) {
		return false;
	}
	let blocked = false;
	for (let i = 0; i < dependsOn.length; i++) {
		const rawId = dependsOn[i];
		if (typeof rawId !== 'string' || rawId.length === 0) continue;
		onTaskIdConsulted?.(rawId);
		const entry = taskBlockIndex?.get(rawId);
		if (entry !== undefined && (entry.status === 'todo' || entry.status === 'in_progress')) {
			blocked = true;
		}
	}
	return blocked;
}

function isDurationSpanRecord(val: unknown): val is DurationSpanValue {
	return (
		typeof val === 'object' &&
		val !== null &&
		'months' in val &&
		'days' in val &&
		'ms' in val &&
		typeof (val as DurationSpanValue).days === 'number'
	);
}

export function evalTaskSpecialOutcome(
	exprDomain: 'duration' | 'effort' | 'taskBlocked',
	item: Record<string, unknown>,
	itemIndex: number,
	docPath: string,
	ctx: DocumentEvaluationContext | undefined,
): ScalarOutcome {
	if (exprDomain === 'taskBlocked') {
		const b = evaluateTaskBlocked1Hop(item, ctx?.taskBlockIndex, ctx?.onTaskIdConsulted);
		return { state: 'value', value: { kind: 'checkbox', value: b } };
	}
	if (exprDomain === 'duration') {
		const raw = item.duration;
		if (raw === null || raw === undefined) return { state: 'vacuous' };
		if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) {
			const span = durationSpanFromStep(raw, 'd');
			return span
				? { state: 'value', value: { kind: 'duration', span, raw: `${String(raw)}d` } }
				: { state: 'vacuous' };
		}
		return { state: 'invalid' };
	}
	const raw = item.effort;
	if (raw === null || raw === undefined) return { state: 'vacuous' };
	if (typeof raw === 'number' && Number.isFinite(raw)) {
		return { state: 'value', value: { kind: 'number', value: raw } };
	}
	if (isUncertainSpec(raw)) {
		const idOrOrdinal = typeof item.id === 'string' && item.id.length > 0 ? item.id : itemIndex;
		return {
			state: 'value',
			value: {
				kind: 'uncertain',
				spec: raw,
				seedTuple: { kind: 'task-effort', docPath, idOrOrdinal },
				drop: null,
				raw: '~...~',
			},
		};
	}
	if (isDurationSpanRecord(raw)) {
		return { state: 'value', value: { kind: 'duration', span: raw, raw: 'effort' } };
	}
	return { state: 'invalid' };
}

export function evalTaskCollectionFieldOutcomes(
	exprDomain: 'duration' | 'effort' | 'taskBlocked',
	items: readonly Record<string, unknown>[],
	docPath: string,
	ctx: DocumentEvaluationContext | undefined,
): readonly ScalarOutcome[] {
	const out: ScalarOutcome[] = [];
	for (let i = 0; i < items.length; i++) {
		const o = evalTaskSpecialOutcome(exprDomain, items[i]!, i, docPath, ctx);
		if (o.state === 'value' || o.state === 'invalid') out.push(o);
	}
	return out;
}

export function evalTaskItemFieldOutcomes(
	exprDomain: 'duration' | 'effort' | 'taskBlocked',
	doc: NormalizedDocument,
	activeItem: Record<string, unknown> | null,
	ctx: DocumentEvaluationContext | undefined,
): readonly ScalarOutcome[] {
	if (!activeItem) return [{ state: 'vacuous' }];
	const idx = doc.tasks.indexOf(activeItem as unknown as NormalizedTask);
	return [evalTaskSpecialOutcome(exprDomain, activeItem, idx >= 0 ? idx : 0, doc.file.path, ctx)];
}
