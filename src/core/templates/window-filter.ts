import { DurationDrop, DurationOffsetDrop } from './duration-drop';
import {
	isPlainRecord,
	type LiquidFilterThis,
	shallowClonePlainRecord,
} from './projection-evaluator';
import { checkFilterRenderLimit, FILTER_LIMIT_CHECK_STRIDE } from './render-limits';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	EMPTY_PARSED_ARG_LIST,
	markLazyFilter,
	type ParsedArgList,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import { unwrapCollectionInput } from './numeric-interval-drop';
import { TemporalDrop, unwrapLiquidValue } from './temporal-drop';
import {
	setArrayWindowNeighbors,
	setObjectWindowNeighbors,
	type WindowNeighbors,
} from './window-neighbors';

export {
	forwardFilteredArrayWindowNeighbors,
	forwardWindowNeighbors,
	getWindowNeighbors,
	getWindowNeighborsFromCollection,
	NULL_WINDOW_NEIGHBORS,
	type WindowNeighbors,
} from './window-neighbors';

function cloneWindowElement(rawEl: unknown): unknown {
	const el = unwrapLiquidValue(rawEl);
	if (el === undefined) return null;
	if (isPlainRecord(el)) {
		return shallowClonePlainRecord(el);
	}
	if (el instanceof TemporalDrop) {
		return new TemporalDrop({
			start: el.start,
			end: el.end,
			grain: el.grain,
			isRange: el.isRange,
			timeZone: el.timeZone,
			referenceTimeMs: el.referenceTimeMs,
			raw: el.raw,
		});
	}
	if (el instanceof DurationDrop) {
		return new DurationDrop(el.span, el.language);
	}
	if (el instanceof DurationOffsetDrop) {
		return new DurationOffsetDrop(el.amount, el.unit, el.raw, el.steps);
	}
	if (Array.isArray(el)) {
		return [...(el as readonly unknown[])];
	}
	return el;
}

registerFilterPass1Validator('window', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| window'", err);
	assertNoAsClauses(args, "'| window'", err);
	assertAllowedNamedKeys(args, new Set(), "'| window'", err);
	if (args.positional.length > 0) {
		throw err("'| window' takes no arguments.");
	}
});

/**
 * Zero-argument sequence neighbor pinner (`items | window`): clones items and records
 * `{ prev, next }` in internal `WeakMap`s with zero own enumerable properties added to items.
 */
export const windowFilter = markLazyFilter(function windowFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	_args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): unknown[] {
	const unwrapped = unwrapCollectionInput(input, '| window');
	if (!Array.isArray(unwrapped)) return [];
	const len = unwrapped.length;
	if (len === 0) return [];

	const cloned: unknown[] = new Array<unknown>(len);
	for (let i = 0; i < len; i++) {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(this);
		}
		cloned[i] = cloneWindowElement(unwrapped[i]);
	}

	const neighborsList: WindowNeighbors[] = new Array<WindowNeighbors>(len);
	for (let i = 0; i < len; i++) {
		const neighbors: WindowNeighbors = Object.freeze({
			prev: i > 0 ? cloned[i - 1] : null,
			next: i + 1 < len ? cloned[i + 1] : null,
		});
		neighborsList[i] = neighbors;
		const el = cloned[i];
		if (el !== null && typeof el === 'object') {
			setObjectWindowNeighbors(el, neighbors);
		}
	}
	setArrayWindowNeighbors(cloned, Object.freeze(neighborsList));
	return cloned;
});
