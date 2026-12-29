import { FORBIDDEN_KEYS } from '@core/search';
import { VAULT_QUERY_MATCH_RESERVED_ROOT_KEYS } from './reducer-utils';
import {
	getFilterContext,
	isPlainRecord,
	type LiquidFilterThis,
	readDeepPath,
	shallowClonePlainRecord,
} from './projection-evaluator';
import { checkFilterRenderLimit, FILTER_LIMIT_CHECK_STRIDE } from './render-limits';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	assertNotQuotedPropertyKey,
	assertStaticOnlyTargetPath,
	EMPTY_EVALUATED_ARG_LIST,
	EMPTY_PARSED_ARG_LIST,
	type EvaluatedArgList,
	markLazyFilter,
	markStructuredEagerFilter,
	type ParsedArgList,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import { evalExprOuterSync, evalExprWithItemSync } from './rhizome-context-scope';
import { canonicalRhizomeValueKey, isVacuousSortOrGroupValue } from './sort-group-filters';
import { readContextTemporalMeta, unwrapLiquidValue } from './temporal-drop';

function extractLinksFromCandidate(candidate: unknown, out: Record<string, unknown>[]): void {
	const u = unwrapLiquidValue(candidate);
	if (!isPlainRecord(u)) {
		return;
	}
	if (Array.isArray(u.links)) {
		for (let i = 0; i < u.links.length; i++) {
			const linkEl = unwrapLiquidValue(u.links[i]);
			if (isPlainRecord(linkEl)) {
				out.push(linkEl);
			}
		}
		return;
	}
	if ('path' in u && ('target' in u || typeof u.path === 'string')) {
		out.push(u);
	}
}

registerFilterPass1Validator('targets', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| targets'", err);
	assertNoAsClauses(args, "'| targets'", err);
	assertAllowedNamedKeys(args, new Set(), "'| targets'", err);
	if (args.positional.length > 1) {
		throw err(
			"'| targets' accepts at most 1 property name expression (e.g. '| targets: \"up\"').",
		);
	}
});

/**
 * Liquid `targets` filter: `note | targets` or `note | targets: "up"`.
 * Extracts deduplicated non-null `resolvedPath` strings in first-seen order from a note match,
 * an array of `NormalizedLink` records, or an array of note matches, optionally filtered
 * case-insensitively by `link.property`.
 */
export const targetsFilter = markStructuredEagerFilter(function targetsFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: EvaluatedArgList = EMPTY_EVALUATED_ARG_LIST,
): string[] {
	const unwrapped = unwrapLiquidValue(input);
	if (unwrapped === null || unwrapped === undefined) {
		return [];
	}

	let targetPropLower: string | null = null;
	if (args.positional.length >= 1) {
		const propertyArg = args.positional[0];
		if (propertyArg !== undefined && propertyArg !== null) {
			const uProp = unwrapLiquidValue(propertyArg);
			if (typeof uProp !== 'string') {
				return [];
			}
			const cleaned = uProp.trim().toLowerCase();
			if (cleaned.length === 0) {
				return [];
			}
			targetPropLower = cleaned;
		}
	}

	const linkRecords: Record<string, unknown>[] = [];
	if (Array.isArray(unwrapped)) {
		for (let i = 0; i < unwrapped.length; i++) {
			if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
				checkFilterRenderLimit(this);
			}
			extractLinksFromCandidate(unwrapped[i], linkRecords);
		}
	} else {
		extractLinksFromCandidate(unwrapped, linkRecords);
	}

	if (linkRecords.length === 0) {
		return [];
	}

	const seen = new Set<string>();
	const paths: string[] = [];
	for (let i = 0; i < linkRecords.length; i++) {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(this);
		}
		const rec = linkRecords[i]!;
		const resolvedPath = unwrapLiquidValue(rec.path);
		if (typeof resolvedPath !== 'string' || resolvedPath.length === 0) {
			continue;
		}
		if (targetPropLower !== null) {
			const linkProp = unwrapLiquidValue(rec.property);
			if (typeof linkProp !== 'string' || linkProp.trim().toLowerCase() !== targetPropLower) {
				continue;
			}
		}
		if (!seen.has(resolvedPath)) {
			seen.add(resolvedPath);
			paths.push(resolvedPath);
		}
	}

	return paths;
});

function assignAtSegments(
	rootObj: Record<string, unknown>,
	segments: readonly string[],
	value: unknown,
): Record<string, unknown> {
	const clone = shallowClonePlainRecord(rootObj);
	let cursor = clone;
	for (let i = 0; i < segments.length - 1; i++) {
		const seg = segments[i]!;
		if (FORBIDDEN_KEYS.has(seg)) {
			return clone;
		}
		const existing = unwrapLiquidValue(cursor[seg]);
		const nextObj = isPlainRecord(existing) ? shallowClonePlainRecord(existing) : {};
		cursor[seg] = nextObj;
		cursor = nextObj;
	}
	const leaf = segments[segments.length - 1]!;
	if (!FORBIDDEN_KEYS.has(leaf)) {
		cursor[leaf] = value;
	}
	return clone;
}

registerFilterPass1Validator('lookup', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| lookup'", err);
	assertAllowedNamedKeys(args, new Set(['by']), "'| lookup'", err);
	assertNoAsClauses(args, "'| lookup'", err, { allowPositional: true, allowNamed: false });
	if (args.positional.length !== 2) {
		throw err(
			"'| lookup' requires 2 positional arguments: '<TargetCollection>, <ForeignKeyExpr> [as <TargetPath>] [, by: <TargetKeyExpr>]'.",
		);
	}
	if (args.positional[0]!.targetPath !== null) {
		throw err(
			`Place 'as ${args.positional[0]!.targetPath.raw}' on the second argument of '| lookup', not on the target collection.`,
		);
	}
	if (args.positional[1]!.targetPath !== null) {
		assertStaticOnlyTargetPath(args.positional[1]!.targetPath, "'| lookup'", err);
		const rootSeg = args.positional[1]!.targetPath.segments[0];
		if (rootSeg !== undefined && VAULT_QUERY_MATCH_RESERVED_ROOT_KEYS.has(rootSeg)) {
			throw err(
				`Cannot overwrite built-in note field '${rootSeg}' in '| lookup' ('as ${args.positional[1]!.targetPath.raw}'). Choose a custom field name.`,
			);
		}
	}
	assertNotQuotedPropertyKey(args.positional[1]!.expr, '| lookup', err);
	const byNamed = args.named.find((n) => n.key === 'by');
	if (byNamed) {
		assertNotQuotedPropertyKey(byNamed.expr, '| lookup (by:)', err);
	}
});

/**
 * Liquid `lookup` filter:
 * `items | lookup: <OtherCollection>, <LocalKeyExpr> [as <TargetPath>] [, by: <ForeignKeyExpr>]`
 * (defaulting `by:` to `file.path`).
 */
export const lookupFilter = markLazyFilter(function lookupFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): unknown {
	const unwrappedInput = unwrapLiquidValue(input);
	const isSingleRecordInput = !Array.isArray(unwrappedInput) && isPlainRecord(unwrappedInput);
	if (!Array.isArray(unwrappedInput) && !isSingleRecordInput) {
		return [];
	}
	if (args.positional.length < 2) {
		return isSingleRecordInput ? null : [];
	}

	const ctx = getFilterContext(this);
	const { timeZone, referenceTimeMs } = readContextTemporalMeta(ctx);

	const otherRaw = evalExprOuterSync(args.positional[0]!.expr, ctx);
	const uOther = unwrapLiquidValue(otherRaw);
	const otherItems: readonly unknown[] = Array.isArray(uOther)
		? uOther
		: isPlainRecord(uOther)
			? [uOther]
			: [];

	const localArg = args.positional[1]!;
	const targetSegments = localArg.targetPath ? localArg.targetPath.segments : null;
	const byNamed = args.named.find((n) => n.key === 'by');

	const foreignIndex = new Map<string, unknown[]>();
	for (let i = 0; i < otherItems.length; i++) {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(this);
		}
		const foreignItem = unwrapLiquidValue(otherItems[i]);
		if (foreignItem === null || foreignItem === undefined) {
			continue;
		}
		const fVal = byNamed
			? evalExprWithItemSync(byNamed.expr, ctx, foreignItem)
			: readDeepPath(foreignItem, ['file', 'path']);
		if (isVacuousSortOrGroupValue(fVal)) {
			continue;
		}
		if (Array.isArray(fVal)) {
			const fList: readonly unknown[] = fVal;
			for (let j = 0; j < fList.length; j++) {
				const sub = fList[j];
				if (isVacuousSortOrGroupValue(sub)) continue;
				const k = canonicalRhizomeValueKey(sub, timeZone, referenceTimeMs);
				let bucket = foreignIndex.get(k);
				if (!bucket) {
					bucket = [];
					foreignIndex.set(k, bucket);
				}
				bucket.push(foreignItem);
			}
		} else {
			const k = canonicalRhizomeValueKey(fVal, timeZone, referenceTimeMs);
			let bucket = foreignIndex.get(k);
			if (!bucket) {
				bucket = [];
				foreignIndex.set(k, bucket);
			}
			bucket.push(foreignItem);
		}
	}

	const resolveForItem = (rawItem: unknown): unknown => {
		const item = unwrapLiquidValue(rawItem);
		const lVal = evalExprWithItemSync(localArg.expr, ctx, item);
		let resolved: unknown;
		if (Array.isArray(lVal)) {
			const lList: readonly unknown[] = lVal;
			const matched: unknown[] = [];
			const seen = new Set<unknown>();
			for (let j = 0; j < lList.length; j++) {
				const sub = lList[j];
				if (isVacuousSortOrGroupValue(sub)) continue;
				const k = canonicalRhizomeValueKey(sub, timeZone, referenceTimeMs);
				const bucket = foreignIndex.get(k);
				if (!bucket) continue;
				for (let b = 0; b < bucket.length; b++) {
					const cand = bucket[b]!;
					if (!seen.has(cand)) {
						seen.add(cand);
						matched.push(cand);
					}
				}
			}
			resolved = matched;
		} else if (isVacuousSortOrGroupValue(lVal)) {
			resolved = null;
		} else {
			const k = canonicalRhizomeValueKey(lVal, timeZone, referenceTimeMs);
			const bucket = foreignIndex.get(k);
			resolved = bucket && bucket.length > 0 ? bucket[0]! : null;
		}

		if (targetSegments !== null) {
			if (isPlainRecord(item)) {
				return assignAtSegments(item, targetSegments, resolved);
			}
			return item;
		}
		return resolved;
	};

	if (isSingleRecordInput) {
		return resolveForItem(unwrappedInput);
	}

	const items = unwrappedInput as readonly unknown[];
	const out: unknown[] = new Array(items.length);
	for (let i = 0; i < items.length; i++) {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(this);
		}
		out[i] = resolveForItem(items[i]);
	}
	return out;
});
