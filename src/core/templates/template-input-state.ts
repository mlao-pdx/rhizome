import { deepFreeze } from '@core/cache/deep-freeze';
import { getMatchDocument } from '@core/search';
import type { PromptFieldType, PromptScalarValue } from '@ports/interactive-input-port';
import { isDurationDropInstance } from './duration-drop';
import { UNSAFE_PROTOTYPE_KEYS } from './rhizome-context-scope';
import {
	areSuggestItemsEqual,
	buildSuggestCandidateMatcher,
	coercePromptDefaultExpr,
	isPromptTypeCompatible,
	normalizeSingleSuggestItem,
	normalizeSubmittedPromptScalar,
	tryCoerceToPromptField,
} from './template-input-coercion';
import { TemporalDrop } from './temporal-drop';
import { isRawNormalizedDocument, NULL_MATCH_PROTO } from './types';

export * from './template-input-coercion';

/** Provenance metadata recorded when a `<TargetPath>` in `{{ @input }}` transitions to `touched`. */
export type TouchedInputSource =
	| { readonly kind: 'prompt'; readonly fieldType: PromptFieldType }
	| { readonly kind: 'suggest'; readonly multiple: boolean };

/** Frozen touched-path ledger entry stored in {@link TemplateInputState}. */
export interface TouchedInputEntry {
	readonly segments: readonly string[];
	readonly source: TouchedInputSource;
}

/** Construction options for {@link TemplateInputState}. */
export interface TemplateInputStateOptions {
	/** Prior `CollectTemplateInputs` `@input` snapshot seeding untouched modal defaults. */
	readonly priorValues?: Readonly<Record<string, unknown>> | null | undefined;
	/** Pre-populated `@input` record exposed immediately on `{{ @input }}` (all paths untouched). */
	readonly initialValues?: Readonly<Record<string, unknown>> | null | undefined;
}

const EMPTY_FROZEN_INPUT: Readonly<Record<string, unknown>> = Object.freeze(
	Object.create(null) as Record<string, unknown>,
);
const EMPTY_FROZEN_INDICES: readonly number[] = Object.freeze([]);

/** Encodes `<TargetPath>` `segments` into an injective length-prefixed key. */
export function encodeInputPathKey(segments: readonly string[]): string {
	return segments.map((s) => `${String(s.length)}:${s}`).join('|');
}

/** Returns `true` iff `prefix` is a strict ancestor of `full` (`prefix.length < full.length`). */
export function isStrictPathPrefix(prefix: readonly string[], full: readonly string[]): boolean {
	if (prefix.length >= full.length) return false;
	return prefix.every((seg, i) => seg === full[i]);
}

function isInputTreeBranch(val: unknown): val is Record<string, unknown> {
	return typeof val === 'object' && val !== null && Reflect.getPrototypeOf(val) === null;
}

function isTraversableInputContainer(val: unknown): val is Readonly<Record<string, unknown>> {
	if (
		typeof val !== 'object' ||
		val === null ||
		Array.isArray(val) ||
		val instanceof TemporalDrop ||
		isDurationDropInstance(val) ||
		val instanceof Date ||
		Reflect.getPrototypeOf(val) === NULL_MATCH_PROTO ||
		getMatchDocument(val) !== undefined ||
		isRawNormalizedDocument(val)
	) {
		return false;
	}
	const proto = Reflect.getPrototypeOf(val);
	return proto === null || proto === Object.prototype;
}

function cloneInitialValuesIntoTree(
	source: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
	const branch = Object.create(null) as Record<string, unknown>;
	for (const key of Object.keys(source)) {
		if (UNSAFE_PROTOTYPE_KEYS.has(key)) continue;
		const val = source[key];
		if (isTraversableInputContainer(val)) branch[key] = cloneInitialValuesIntoTree(val);
		else if (Array.isArray(val)) {
			branch[key] = deepFreeze(
				(val as readonly unknown[]).map((el) => normalizeSingleSuggestItem(el)),
			);
		} else branch[key] = deepFreeze(normalizeSingleSuggestItem(val));
	}
	return branch;
}

function buildFrozenInputSnapshot(
	branch: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
	const keys = Object.keys(branch);
	if (keys.length === 0) return EMPTY_FROZEN_INPUT;
	const out = Object.create(null) as Record<string, unknown>;
	for (const key of keys) {
		const val = branch[key];
		out[key] = isInputTreeBranch(val) ? buildFrozenInputSnapshot(val) : deepFreeze(val);
	}
	return Object.freeze(out);
}

function readNestedInputValue(
	root: Readonly<Record<string, unknown>> | null,
	segments: readonly string[],
): unknown {
	if (root === null || segments.length === 0) return undefined;
	let cursor: unknown = root;
	for (let i = 0; i < segments.length; i++) {
		const seg = segments[i]!;
		if (UNSAFE_PROTOTYPE_KEYS.has(seg) || !isTraversableInputContainer(cursor)) {
			return undefined;
		}
		if (!Object.prototype.hasOwnProperty.call(cursor, seg)) return undefined;
		cursor = cursor[seg];
	}
	return cursor;
}

/**
 * Unshadowable deep-path state machine backing `{{ @input }}` across a single ActiveTemplate pass.
 *
 * @see docs/spec/One-time Templates.md
 * @remarks
 * (design, 2026-12-12) Separates touched-path provenance from the `null`-prototype value tree so
 * `null`, `""`, `false`, `0`, and `[]` remain `touched` once written while invalidating strict
 * ancestor and descendant touched markers whenever a subtree or scalar overwrites them.
 */
export class TemplateInputState {
	readonly #tree: Record<string, unknown>;
	readonly #touched = new Map<string, TouchedInputEntry>();
	readonly #priorValues: Readonly<Record<string, unknown>> | null;
	readonly #subscribedRoots = new Set<Record<string, unknown>>();
	#snapshot: Readonly<Record<string, unknown>>;

	public constructor(options?: TemplateInputStateOptions) {
		this.#priorValues = options?.priorValues ?? null;
		if (options?.initialValues) {
			this.#tree = cloneInitialValuesIntoTree(options.initialValues);
			this.#snapshot = buildFrozenInputSnapshot(this.#tree);
		} else {
			this.#tree = Object.create(null) as Record<string, unknown>;
			this.#snapshot = EMPTY_FROZEN_INPUT;
		}
	}

	/** Creates a fresh untouched state seeding modal defaults from `priorValues`. */
	public static withPriorDefaults(
		priorValues: Readonly<Record<string, unknown>> | null | undefined,
	): TemplateInputState {
		return new TemplateInputState({ priorValues });
	}

	/** Creates a read-only preview state pre-populated with `snapshot` (all paths untouched). */
	public static fromSnapshot(
		snapshot: Readonly<Record<string, unknown>> | null | undefined,
	): TemplateInputState {
		return new TemplateInputState({ initialValues: snapshot });
	}

	/** Current deeply frozen `null`-prototype `{{ @input }}` snapshot. */
	public get snapshot(): Readonly<Record<string, unknown>> {
		return this.#snapshot;
	}

	/** Subscribes `rootRecord` so `rootRecord['@input']` stays synchronized on every mutation. */
	public subscribeRootRecord(rootRecord: Record<string, unknown>): void {
		this.#subscribedRoots.add(rootRecord);
		rootRecord['@input'] = this.#snapshot;
	}

	public isTouched(segments: readonly string[]): boolean {
		return this.#touched.has(encodeInputPathKey(segments));
	}

	public getTouchedEntry(segments: readonly string[]): TouchedInputEntry | undefined {
		return this.#touched.get(encodeInputPathKey(segments));
	}

	public getTouchedEntries(): readonly TouchedInputEntry[] {
		return Object.freeze([...this.#touched.values()]);
	}

	public readPath(segments: readonly string[]): unknown {
		return readNestedInputValue(this.#snapshot, segments);
	}

	public readPriorValue(segments: readonly string[]): unknown {
		return readNestedInputValue(this.#priorValues, segments);
	}

	/** Returns `true` iff `segments` was touched by an earlier compatible `{% prompt %}` field. */
	public shouldSkipPromptField(
		segments: readonly string[],
		requestedType: PromptFieldType,
	): boolean {
		const entry = this.getTouchedEntry(segments);
		return entry?.source.kind === 'prompt'
			? isPromptTypeCompatible(entry.source.fieldType, requestedType)
			: false;
	}

	/** Resolves pre-filled default for an unskipped `{% prompt %}` field from touched/prior or fallback. */
	public resolvePromptFieldDefault(
		segments: readonly string[],
		requestedType: PromptFieldType,
		fallbackDefaultRaw: unknown,
		timeZone = 'UTC',
	): PromptScalarValue {
		const seedCandidate = this.isTouched(segments)
			? this.readPath(segments)
			: this.readPriorValue(segments);
		if (seedCandidate !== null && seedCandidate !== undefined) {
			const coerced = tryCoerceToPromptField(seedCandidate, requestedType, timeZone);
			if (coerced.ok) return coerced.value;
		}
		return coercePromptDefaultExpr(fallbackDefaultRaw, requestedType, timeZone);
	}

	/** Returns `true` iff `segments` is `touched` and its stored value satisfies `candidates` membership. */
	public shouldSkipSuggestField(
		segments: readonly string[],
		candidates: readonly unknown[],
		multiple: boolean,
	): boolean {
		if (!this.isTouched(segments)) return false;
		const current = this.readPath(segments);
		if (multiple) {
			if (!Array.isArray(current)) return false;
			if (current.length === 0) return true;
			const isMember = buildSuggestCandidateMatcher(candidates);
			return (current as readonly unknown[]).every((item) => isMember(item));
		}
		if (Array.isArray(current)) return false;
		return buildSuggestCandidateMatcher(candidates)(current);
	}

	/**
	 * Resolves 0-based `candidates` indices matching an existing touched or prior `@input` value
	 * (in `candidates` order) so `SuggestModal` can pre-highlight or pre-check prior selections.
	 */
	public resolveSuggestInitialSelection(
		segments: readonly string[],
		candidates: readonly unknown[],
		multiple: boolean,
	): readonly number[] {
		if (candidates.length === 0) return EMPTY_FROZEN_INDICES;
		const seed = this.isTouched(segments)
			? this.readPath(segments)
			: this.readPriorValue(segments);
		if (seed === undefined) return EMPTY_FROZEN_INDICES;
		if (multiple) {
			if (!Array.isArray(seed) || seed.length === 0) return EMPTY_FROZEN_INDICES;
			const isSeedMember = buildSuggestCandidateMatcher(seed as readonly unknown[]);
			const matched: number[] = [];
			for (let i = 0; i < candidates.length; i++) {
				if (isSeedMember(candidates[i])) matched.push(i);
			}
			return matched.length > 0 ? Object.freeze(matched) : EMPTY_FROZEN_INDICES;
		}
		if (Array.isArray(seed)) return EMPTY_FROZEN_INDICES;
		const idx = candidates.findIndex((cand) => areSuggestItemsEqual(seed, cand));
		return idx >= 0 ? Object.freeze([idx]) : EMPTY_FROZEN_INDICES;
	}

	/** Writes `rawValue` at `segments`, invalidating ancestor/descendant touched paths and updating snapshots. */
	public writeTouchedPath(
		segments: readonly string[],
		rawValue: unknown,
		source: TouchedInputSource,
		timeZone = 'UTC',
	): void {
		if (segments.length === 0) throw new Error('Cannot write empty target path into @input.');
		for (const seg of segments) {
			if (seg.length === 0 || UNSAFE_PROTOTYPE_KEYS.has(seg)) {
				throw new Error(`Unsafe target path segment '${seg}' in @input.`);
			}
		}

		for (const [key, entry] of this.#touched) {
			if (
				isStrictPathPrefix(entry.segments, segments) ||
				isStrictPathPrefix(segments, entry.segments)
			) {
				this.#touched.delete(key);
			}
		}

		let cursor: Record<string, unknown> = this.#tree;
		for (let i = 0; i < segments.length - 1; i++) {
			const seg = segments[i]!;
			const next = cursor[seg];
			cursor = isInputTreeBranch(next)
				? next
				: (cursor[seg] = Object.create(null) as Record<string, unknown>);
		}

		const leaf = segments[segments.length - 1]!;
		if (source.kind === 'prompt') {
			cursor[leaf] = normalizeSubmittedPromptScalar(rawValue, source.fieldType, timeZone);
		} else if (source.multiple) {
			cursor[leaf] = deepFreeze(
				Array.isArray(rawValue)
					? (rawValue as readonly unknown[]).map((el) => normalizeSingleSuggestItem(el))
					: [],
			);
		} else {
			cursor[leaf] = deepFreeze(normalizeSingleSuggestItem(rawValue));
		}

		const frozenSegments = Object.freeze([...segments]);
		this.#touched.set(
			encodeInputPathKey(frozenSegments),
			Object.freeze({ segments: frozenSegments, source: Object.freeze({ ...source }) }),
		);
		this.#snapshot = buildFrozenInputSnapshot(this.#tree);
		for (const rootRecord of this.#subscribedRoots) rootRecord['@input'] = this.#snapshot;
	}
}
