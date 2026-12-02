import type { CompiledClassifierSelector } from '../scanner/classifier-selector';
import { decodeWikiLinkValue, validateRegexLiteral } from './literals';
import { FORBIDDEN_KEYS, mergeKeyValue, OMITTED_PROPERTY_VIEW_KEYS } from './property-coercion';
import type {
	NormalizedLink,
	ObsidianPropertyType,
	PropertyOccurrence,
	TypedPropertyValue,
} from './types';

/**
 * Four-valued epistemic truth state shared by `{% query %}` and Template collection filters:
 * - `'TRUE'`: At least one valid coerced value satisfies the predicate.
 * - `'FALSE'`: Valid coerced value(s) exist (or a Closed-World set is empty) and none satisfy.
 * - `'VACUOUS'`: Open-World property/field is missing or all occurrences are empty (`null`, `""`, `[]`).
 * - `'INVALID'`: Open-World property failed `.obsidian/types.json` coercion (and no valid sibling matched `'TRUE'`).
 */
export type Truth4VL = 'TRUE' | 'FALSE' | 'VACUOUS' | 'INVALID';

/** Supported 2-valued epistemic postfix test keywords (`x is [not] <keyword>`). */
export type EpistemicStateKeyword = 'null' | 'present' | 'missing' | 'valid' | 'invalid';

export const EPISTEMIC_STATE_KEYWORDS: ReadonlySet<EpistemicStateKeyword> = new Set([
	'null',
	'present',
	'missing',
	'valid',
	'invalid',
]);

export function isEpistemicStateKeyword(val: string): val is EpistemicStateKeyword {
	return (EPISTEMIC_STATE_KEYWORDS as ReadonlySet<string>).has(val);
}

/** Lifts a crisp 2-valued boolean into `'TRUE'` or `'FALSE'`. */
export function fromBoolean2VL(value: boolean): 'TRUE' | 'FALSE' {
	return value ? 'TRUE' : 'FALSE';
}

/**
 * 4VL logical negation (`not` and `!=` where `a != b` is strictly `not (a == b)`):
 * swaps `'TRUE'` and `'FALSE'` while preserving `'VACUOUS'` and `'INVALID'`.
 */
export function not4VL(value: Truth4VL): Truth4VL {
	if (value === 'TRUE') return 'FALSE';
	if (value === 'FALSE') return 'TRUE';
	return value;
}

/**
 * Strong Kleene + Error priority conjunction (`and`):
 * `'FALSE'` dominates; `'TRUE'` + `'TRUE'` is `'TRUE'`; otherwise `'INVALID'` takes priority over `'VACUOUS'`.
 */
export function and4VL(left: Truth4VL, right: Truth4VL): Truth4VL {
	if (left === 'FALSE' || right === 'FALSE') return 'FALSE';
	if (left === 'TRUE' && right === 'TRUE') return 'TRUE';
	if (left === 'INVALID' || right === 'INVALID') return 'INVALID';
	return 'VACUOUS';
}

/**
 * Strong Kleene + Error priority disjunction (`or`):
 * `'TRUE'` dominates; `'FALSE'` + `'FALSE'` is `'FALSE'`; otherwise `'INVALID'` takes priority over `'VACUOUS'`.
 */
export function or4VL(left: Truth4VL, right: Truth4VL): Truth4VL {
	if (left === 'TRUE' || right === 'TRUE') return 'TRUE';
	if (left === 'FALSE' && right === 'FALSE') return 'FALSE';
	if (left === 'INVALID' || right === 'INVALID') return 'INVALID';
	return 'VACUOUS';
}

/** Filter retention boundary for `{% query %}`, `| where:`, `| find:`, and `| has:`. */
export function matchesWhereBoundary(value: Truth4VL): boolean {
	return value === 'TRUE';
}

/**
 * Filter retention boundary for `| reject:` (`{FALSE, VACUOUS, INVALID}`),
 * guaranteeing exact partition completeness with {@link matchesWhereBoundary}.
 */
export function matchesRejectBoundary(value: Truth4VL): boolean {
	return value !== 'TRUE';
}

export type ValidTypedPropertyEntry = Exclude<
	TypedPropertyValue,
	{ readonly kind: 'null' } | { readonly kind: 'invalid' }
>;

/**
 * Existentially evaluates `entries` on an Open-World property:
 * `{ kind: 'null' }` entries act as identity elements when at least one non-null entry exists,
 * and remaining non-null entries combine via {@link or4VL}.
 */
export function reduceOpenWorldEntries4VL(
	entries: readonly TypedPropertyValue[],
	evalValidEntry: (entry: ValidTypedPropertyEntry) => boolean,
): Truth4VL {
	let sawNonNull = false;
	let sawInvalid = false;

	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i]!;
		if (entry.kind === 'null') {
			continue;
		}
		sawNonNull = true;
		if (entry.kind === 'invalid') {
			sawInvalid = true;
			continue;
		}
		if (evalValidEntry(entry)) {
			return 'TRUE';
		}
	}

	if (!sawNonNull) {
		return 'VACUOUS';
	}
	return sawInvalid ? 'INVALID' : 'FALSE';
}

/**
 * Reduces an arbitrary list of per-element `Truth4VL` outcomes on an Open-World multi-value
 * operand (`'VACUOUS'` acts as identity when at least one non-vacuous element exists).
 */
export function reduceElementTruths4VL(outcomes: readonly Truth4VL[]): Truth4VL {
	let sawNonVacuous = false;
	let acc: Truth4VL = 'FALSE';

	for (let i = 0; i < outcomes.length; i++) {
		const v = outcomes[i]!;
		if (v === 'VACUOUS') continue;
		if (!sawNonVacuous) {
			sawNonVacuous = true;
			acc = v;
		} else {
			acc = or4VL(acc, v);
		}
		if (acc === 'TRUE') return 'TRUE';
	}

	return sawNonVacuous ? acc : 'VACUOUS';
}

/**
 * Evaluates a 2-valued epistemic check (`is [not] null | present | missing | valid | invalid`)
 * on an Open-World property occurrence slice. Always returns `'TRUE'` or `'FALSE'`.
 */
export function evalOpenWorldEpistemic(
	hasOccurrence: boolean,
	entries: readonly TypedPropertyValue[],
	keyword: EpistemicStateKeyword,
	negated: boolean,
): 'TRUE' | 'FALSE' {
	let result: boolean;
	switch (keyword) {
		case 'missing':
			result = !hasOccurrence;
			break;
		case 'present':
			result = hasOccurrence;
			break;
		case 'null':
			result = !hasOccurrence || entries.every((e) => e.kind === 'null');
			break;
		case 'valid':
			result =
				hasOccurrence && entries.some((e) => e.kind !== 'null' && e.kind !== 'invalid');
			break;
		case 'invalid':
			result = hasOccurrence && entries.some((e) => e.kind === 'invalid');
			break;
	}
	return fromBoolean2VL(negated ? !result : result);
}

/**
 * Evaluates a 2-valued epistemic check (`is [not] ...`) on a Closed-World structural collection:
 * `length === 0` maps to `is null` / `is missing`, `length > 0` maps to `is present` / `is valid`,
 * and `is invalid` is always `FALSE`.
 */
export function evalClosedWorldCollectionEpistemic(
	length: number,
	keyword: EpistemicStateKeyword,
	negated: boolean,
): 'TRUE' | 'FALSE' {
	let result: boolean;
	switch (keyword) {
		case 'null':
		case 'missing':
			result = length === 0;
			break;
		case 'present':
		case 'valid':
			result = length > 0;
			break;
		case 'invalid':
			result = false;
			break;
	}
	return fromBoolean2VL(negated ? !result : result);
}

/**
 * Evaluates a 2-valued epistemic check (`is [not] ...`) on a runtime scalar/array value
 * when no `PropertyOccurrence` schema metadata is attached.
 */
export function evalRuntimeValueEpistemic(
	value: unknown,
	keyPresent: boolean,
	keyword: EpistemicStateKeyword,
	negated: boolean,
): 'TRUE' | 'FALSE' {
	const isVacuous =
		value === null ||
		value === undefined ||
		value === '' ||
		(Array.isArray(value) && value.length === 0);

	let result: boolean;
	switch (keyword) {
		case 'missing':
			result = !keyPresent;
			break;
		case 'present':
			result = keyPresent;
			break;
		case 'null':
			result = !keyPresent || isVacuous;
			break;
		case 'valid':
			result = keyPresent && !isVacuous;
			break;
		case 'invalid':
			result = false;
			break;
	}
	return fromBoolean2VL(negated ? !result : result);
}

/** Classification of `== null`, `!= null`, `== ""`, and `!= ""` lowering rules. */
export type EmptyComparisonLowering =
	| { readonly kind: 'none' }
	| { readonly kind: 'epistemic_null'; readonly negated: boolean }
	| { readonly kind: 'type_mismatch'; readonly propertyType: ObsidianPropertyType };

/**
 * Resolves SQL anti-footgun `== null` / `!= null` and empty-string `== ""` / `!= ""` lowering:
 * - `== null` / `!= null` always lower to `is null` / `is not null`.
 * - `== ""` / `!= ""` collapse to `is null` / `is not null` on `'text'` / `'multitext'` fields,
 *   and report `'type_mismatch'` on `'number' | 'date' | 'datetime' | 'checkbox'`.
 */
export function classifyEmptyComparisonLowering(
	operator: '==' | '!=',
	rhsLiteral: { readonly kind: 'null' } | { readonly kind: 'string'; readonly value: string },
	propertyType: ObsidianPropertyType,
): EmptyComparisonLowering {
	const negated = operator === '!=';
	if (rhsLiteral.kind === 'null') {
		return { kind: 'epistemic_null', negated };
	}
	if (rhsLiteral.value !== '') {
		return { kind: 'none' };
	}
	if (propertyType === 'text' || propertyType === 'multitext') {
		return { kind: 'epistemic_null', negated };
	}
	return { kind: 'type_mismatch', propertyType };
}

/**
 * Compiles and evaluates `matches /pattern/flags` (`imsu` flags only) against `candidate`.
 * Returns `null` if `pattern` or `flags` is invalid.
 */
export function evalRegexMatch(candidate: string, pattern: string, flags: string): boolean | null {
	const rx = validateRegexLiteral(pattern, flags);
	if (rx === null) return null;
	return rx.test(candidate);
}

/** Filters `occurrences` by normalized lowercase property key. */
export function filterOccurrencesByKey(
	occurrences: readonly PropertyOccurrence[],
	lowerKey: string,
): PropertyOccurrence[] {
	const out: PropertyOccurrence[] = [];
	for (let i = 0; i < occurrences.length; i++) {
		const occ = occurrences[i]!;
		if (occ.key === lowerKey) {
			out.push(occ);
		}
	}
	return out;
}

/** Filters `occurrences` against a compiled `.(<Classifier>)` selector. */
export function filterOccurrencesBySelector(
	occurrences: readonly PropertyOccurrence[],
	selector: CompiledClassifierSelector,
): PropertyOccurrence[] {
	const out: PropertyOccurrence[] = [];
	for (let i = 0; i < occurrences.length; i++) {
		const occ = occurrences[i]!;
		if (OMITTED_PROPERTY_VIEW_KEYS.has(occ.key) || FORBIDDEN_KEYS.has(occ.key)) {
			continue;
		}
		if (selector.matches(occ)) {
			out.push(occ);
		}
	}
	return out;
}

/**
 * Merges the `rawValue` payloads of matched `PropertyOccurrence` records using Rhizome's
 * Collision Resolution Rule (`null` / `""` act as identity elements; multiple non-vacuous
 * occurrences promote to a flat array; zero occurrences yield `null`).
 */
export function mergeOccurrencesCollisionValue(
	occurrences: readonly PropertyOccurrence[],
): unknown {
	if (occurrences.length === 0) {
		return null;
	}
	const holder = Object.create(null) as Record<string, unknown>;
	const promoted = new Set<string>();
	for (let i = 0; i < occurrences.length; i++) {
		mergeKeyValue(holder, promoted, 'v', occurrences[i]!.rawValue);
	}
	return 'v' in holder ? holder['v'] : null;
}

const WIKILINK_TOKEN_RE = /\[\[[^\]\r\n]+\]\]/g;

/**
 * Resolves the distinct vault target paths linked from `occurrences` matching `selector`
 * against `docLinks`, avoiding duplicate regex/link-suffix logic and per-link allocations.
 */
export function resolveClassifierLinkedPaths(
	occurrences: readonly PropertyOccurrence[],
	selector: CompiledClassifierSelector,
	docLinks: readonly NormalizedLink[],
	selfPath: string,
): readonly string[] {
	const matchedOccs = filterOccurrencesBySelector(occurrences, selector);
	if (matchedOccs.length === 0 || docLinks.length === 0) {
		return [];
	}

	const targetSet = new Set<string>();
	const collectRawTargets = (val: unknown): void => {
		if (typeof val === 'string') {
			WIKILINK_TOKEN_RE.lastIndex = 0;
			let m: RegExpExecArray | null;
			while ((m = WIKILINK_TOKEN_RE.exec(val)) !== null) {
				const t = decodeWikiLinkValue(m[0]);
				if (t.length > 0) targetSet.add(t);
			}
		} else if (Array.isArray(val)) {
			for (const item of val) collectRawTargets(item);
		}
	};
	for (let i = 0; i < matchedOccs.length; i++) {
		collectRawTargets(matchedOccs[i]!.rawValue);
	}
	if (targetSet.size === 0) {
		return [];
	}

	const targetList = Array.from(targetSet);
	const resolvedPaths: string[] = [];
	const seenPaths = new Set<string>();

	for (let i = 0; i < docLinks.length; i++) {
		const link = docLinks[i]!;
		const p = link.path;
		if (p === null || p === selfPath || seenPaths.has(p)) continue;

		let matched = targetSet.has(link.target) || targetSet.has(p);
		if (!matched) {
			for (let k = 0; k < targetList.length; k++) {
				const t = targetList[k]!;
				if (p === `${t}.md` || p.endsWith(`/${t}`) || p.endsWith(`/${t}.md`)) {
					matched = true;
					break;
				}
			}
		}
		if (matched) {
			seenPaths.add(p);
			resolvedPaths.push(p);
		}
	}

	return resolvedPaths;
}
