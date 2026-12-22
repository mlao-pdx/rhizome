import {
	durationSpanFromStep,
	type DurationSpanValue,
	evaluateTaskBlocked1Hop,
	getMatchDocument,
	isTaskPriority,
	type NormalizedDocument,
	parseTemporalExpr,
	TASK_PRIORITY_RANK,
	type TaskPriority,
	type Truth4VL,
	type UncertainSpec,
} from '@core/search';
import { type AnyUncertainDrop, inflateUncertainSpec, isUncertainSpec } from '@core/uncertain';
import type { TaskBlockIndexPort } from '@ports/task-block-index-port';
import { type Context, Drop } from 'liquidjs';
import { DurationDrop } from './duration-drop';
import {
	ClosedWorldValueCarrier,
	Computed4VLCarrier,
	OpenWorldPropertyCarrier,
	unwrapPredicateCarrier,
} from './liquid-4vl-tokens';
import { readContextTemporalMeta, TemporalDrop, unwrapLiquidValue } from './temporal-drop';
import type { TemplateRuntimeContext } from './types';
import {
	inflateStandaloneLocationValue,
	resolveOwnerDocPath,
} from './uncertain-property-inflation';

export const TASK_RUNTIME_STATE_SYMBOL = Symbol.for('rhizome.taskRuntimeState');

export interface TaskRuntimeState {
	readonly taskBlockIndex: TaskBlockIndexPort | undefined;
	readonly onTaskIdConsulted: ((id: string) => void) | undefined;
	readonly consultedTaskIds: Set<string>;
}

export function attachTaskRuntimeState(
	root: Record<string, unknown>,
	runtimeContext?: TemplateRuntimeContext,
): TaskRuntimeState {
	const state: TaskRuntimeState = {
		taskBlockIndex: runtimeContext?.taskBlockIndex,
		onTaskIdConsulted: runtimeContext?.onTaskIdConsulted,
		consultedTaskIds: new Set<string>(),
	};
	Object.defineProperty(root, TASK_RUNTIME_STATE_SYMBOL, {
		value: state,
		enumerable: false,
		configurable: false,
		writable: false,
	});
	return state;
}

export function readTaskRuntimeState(
	ctxOrRoot: Context | Record<PropertyKey, unknown> | undefined,
): TaskRuntimeState | null {
	if (!ctxOrRoot || typeof ctxOrRoot !== 'object') return null;
	const direct = (ctxOrRoot as Record<PropertyKey, unknown>)[TASK_RUNTIME_STATE_SYMBOL];
	if (direct && typeof direct === 'object') return direct as TaskRuntimeState;
	const ctxInternal = ctxOrRoot as {
		globals?: Record<PropertyKey, unknown>;
		environments?: Record<PropertyKey, unknown>;
	};
	const fromGlobals = ctxInternal.globals?.[TASK_RUNTIME_STATE_SYMBOL];
	if (fromGlobals && typeof fromGlobals === 'object') return fromGlobals as TaskRuntimeState;
	const fromEnvs = ctxInternal.environments?.[TASK_RUNTIME_STATE_SYMBOL];
	if (fromEnvs && typeof fromEnvs === 'object') return fromEnvs as TaskRuntimeState;
	return null;
}

/** Semantic Liquid Drop for `NormalizedTask.priority` preserving `TASK_PRIORITY_RANK`. */
export class TaskPriorityDrop extends Drop {
	readonly priority: TaskPriority;
	readonly rank: number;
	constructor(priority: TaskPriority) {
		super();
		this.priority = priority;
		this.rank = TASK_PRIORITY_RANK[priority];
	}
	override valueOf(): string {
		return this.priority;
	}
	override toString(): string {
		return this.priority;
	}
	toJSON(): string {
		return this.priority;
	}
	override liquidMethodMissing(): undefined {
		return undefined;
	}
}

const TASK_DATE_KEYS: ReadonlySet<string> = new Set(
	'planned,started,due,ended,created,modified'.split(','),
);

function isNormalizedTaskLike(val: unknown): val is Record<string, unknown> {
	if (!val || typeof val !== 'object' || Array.isArray(val) || val instanceof Drop) return false;
	const r = val as Record<string, unknown>;
	return (
		typeof r.text === 'string' &&
		typeof r.status === 'string' &&
		typeof r.symbol === 'string' &&
		typeof r.done === 'boolean' &&
		typeof r.cancelled === 'boolean' &&
		Array.isArray(r.dependsOn) &&
		typeof r.origin === 'string'
	);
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

const taskEffortMemoByContext = new WeakMap<Context, WeakMap<UncertainSpec, AnyUncertainDrop>>();

function inflateTaskEffortSpec(
	ctx: Context,
	spec: UncertainSpec,
	taskObj: Record<string, unknown>,
	language: string,
	timeZone: string,
	referenceTimeMs: number,
): AnyUncertainDrop {
	let memo = taskEffortMemoByContext.get(ctx);
	if (!memo) {
		memo = new WeakMap();
		taskEffortMemoByContext.set(ctx, memo);
	}
	const cached = memo.get(spec);
	if (cached) return cached;

	const docPath = resolveOwnerDocPath(taskObj);
	const rawId = typeof taskObj.id === 'string' && taskObj.id.length > 0 ? taskObj.id : null;
	let ordinal = 0;
	if (rawId === null && docPath) {
		const matchDoc: NormalizedDocument | undefined = getMatchDocument(taskObj);
		if (matchDoc) {
			const idx = matchDoc.tasks.indexOf(taskObj as never);
			if (idx >= 0) ordinal = idx;
		}
	}
	const idOrOrdinal = rawId ?? ordinal;
	const text =
		typeof taskObj.text === 'string' && taskObj.text.length > 0 ? taskObj.text : 'task';
	const label =
		docPath.length > 0
			? rawId !== null
				? `[[${docPath}#^${rawId}|${text}]]`
				: `[[${docPath}|${text}]]`
			: text;

	const drop = inflateUncertainSpec(
		spec,
		{ kind: 'task-effort', docPath, idOrOrdinal },
		{
			timeZone,
			referenceTimeMs,
			language,
			label,
			docPath: docPath || null,
			propOrVar: 'effort',
		},
	);
	memo.set(spec, drop);
	return drop;
}

export function inflateTaskPropertyOrLocationValue(
	ctx: Context,
	ownerObj: object,
	key: string,
	rawValue: unknown,
): unknown {
	const candidateTask = isNormalizedTaskLike(ownerObj)
		? ownerObj
		: '@item' in ownerObj &&
			  isNormalizedTaskLike((ownerObj as Record<string, unknown>)['@item'])
			? ((ownerObj as Record<string, unknown>)['@item'] as Record<string, unknown>)
			: null;

	if (candidateTask === null) {
		return inflateStandaloneLocationValue(ctx, ownerObj, rawValue);
	}

	if (key === 'blocked') {
		const state = readTaskRuntimeState(ctx);
		return evaluateTaskBlocked1Hop(
			candidateTask,
			state?.taskBlockIndex,
			state
				? (id: string) => {
						state.consultedTaskIds.add(id);
						state.onTaskIdConsulted?.(id);
					}
				: undefined,
		);
	}

	if (key === 'priority') {
		return isTaskPriority(rawValue) ? new TaskPriorityDrop(rawValue) : rawValue;
	}

	if (TASK_DATE_KEYS.has(key)) {
		if (typeof rawValue !== 'string' || rawValue.length === 0) return rawValue;
		const meta = readContextTemporalMeta(ctx);
		const parsed = parseTemporalExpr(rawValue, {
			allowYearOnly: true,
			allowRelative: false,
			timeZone: meta.timeZone,
			referenceTimeMs: meta.referenceTimeMs,
		});
		return parsed.ok
			? TemporalDrop.fromDateInterval(parsed.interval, meta.timeZone, meta.referenceTimeMs)
			: rawValue;
	}

	if (key === 'duration') {
		if (typeof rawValue === 'number' && Number.isSafeInteger(rawValue) && rawValue > 0) {
			const span = durationSpanFromStep(rawValue, 'd');
			const meta = readContextTemporalMeta(ctx);
			return span ? new DurationDrop(span, meta.language ?? 'en') : null;
		}
		return rawValue;
	}

	if (key === 'effort') {
		if (rawValue === null || rawValue === undefined) return null;
		if (typeof rawValue === 'number') return rawValue;
		const meta = readContextTemporalMeta(ctx);
		const lang = meta.language ?? 'en';
		if (isDurationSpanRecord(rawValue)) {
			return new DurationDrop(rawValue, lang);
		}
		if (isUncertainSpec(rawValue)) {
			return inflateTaskEffortSpec(
				ctx,
				rawValue,
				candidateTask,
				lang,
				meta.timeZone,
				meta.referenceTimeMs,
			);
		}
		return rawValue;
	}

	return rawValue;
}

function containsTaskPriorityDrop(val: unknown): boolean {
	if (val instanceof TaskPriorityDrop) return true;
	const inner = unwrapPredicateCarrier(val);
	if (inner instanceof TaskPriorityDrop) return true;
	if (Array.isArray(inner)) {
		return inner.some((el) => el instanceof TaskPriorityDrop);
	}
	return false;
}

function extractPriorityRanks(val: unknown): {
	readonly ranks: readonly number[];
	readonly hasInvalid: boolean;
	readonly closedWorld: boolean;
} {
	const closedWorld =
		val instanceof ClosedWorldValueCarrier
			? val.isCollection || val.keyPresent
			: !(val instanceof OpenWorldPropertyCarrier || val instanceof Computed4VLCarrier);
	const raw = unwrapPredicateCarrier(val);
	const items = Array.isArray(raw)
		? raw
		: raw === null || raw === undefined || raw === ''
			? []
			: [raw];
	const ranks: number[] = [];
	let hasInvalid = false;
	for (const el of items) {
		if (el instanceof TaskPriorityDrop) {
			ranks.push(el.rank);
			continue;
		}
		const u = unwrapLiquidValue(el);
		if (u === null || u === undefined || u === '') continue;
		if (typeof u === 'string' && isTaskPriority(u)) {
			ranks.push(TASK_PRIORITY_RANK[u]);
		} else {
			hasInvalid = true;
		}
	}
	return { ranks, hasInvalid, closedWorld };
}

export function tryEvalLiquidPriorityOrdering(
	baseOp: string,
	lhsNullable: boolean,
	rhsNullable: boolean,
	lhs: unknown,
	rhs: unknown,
): Truth4VL | null {
	if (baseOp !== '<' && baseOp !== '<=' && baseOp !== '>' && baseOp !== '>=') {
		return null;
	}
	if (!containsTaskPriorityDrop(lhs) && !containsTaskPriorityDrop(rhs)) {
		return null;
	}
	const L = extractPriorityRanks(lhs);
	const R = extractPriorityRanks(rhs);
	if (L.hasInvalid || R.hasInvalid) return 'INVALID';
	if (L.ranks.length === 0) {
		return L.closedWorld ? 'FALSE' : lhsNullable ? 'TRUE' : 'VACUOUS';
	}
	if (R.ranks.length === 0) {
		return R.closedWorld ? 'FALSE' : rhsNullable ? 'TRUE' : 'VACUOUS';
	}
	for (const lr of L.ranks) {
		for (const rr of R.ranks) {
			const hit =
				baseOp === '<'
					? lr < rr
					: baseOp === '<='
						? lr <= rr
						: baseOp === '>'
							? lr > rr
							: lr >= rr;
			if (hit) return 'TRUE';
		}
	}
	return 'FALSE';
}
