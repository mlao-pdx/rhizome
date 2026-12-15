/**
 * Supported interactive scalar field types for `{% prompt %}`.
 */
export type PromptFieldType = 'text' | 'multiline' | 'number' | 'checkbox' | 'date' | 'datetime';

/**
 * Closed tuple of supported `{% prompt %}` field types in canonical order.
 */
export const PROMPT_FIELD_TYPES: readonly PromptFieldType[] = Object.freeze([
	'text',
	'multiline',
	'number',
	'checkbox',
	'date',
	'datetime',
]);

/**
 * Type guard checking whether `value` is a supported {@link PromptFieldType}.
 */
export function isPromptFieldType(value: unknown): value is PromptFieldType {
	return typeof value === 'string' && (PROMPT_FIELD_TYPES as readonly string[]).includes(value);
}

/**
 * Coerced scalar value stored in `@input.<TargetPath>` for a `{% prompt %}` field.
 */
export type PromptScalarValue = string | number | boolean | null;

/**
 * Descriptor for a single unskipped field presented in a `{% prompt %}` form modal.
 */
export interface PromptFieldDescriptor {
	/** Resolved `<TargetPath>` segments in `@input`. */
	readonly segments: readonly string[];
	/** Canonical Rhizome `<TargetPath>` string (quoting non-identifier segments). */
	readonly canonicalPath: string;
	/** Sentence-case UI label humanized from `segments`. */
	readonly label: string;
	/** Requested prompt control type. */
	readonly type: PromptFieldType;
	/** Initial coerced scalar default pre-filled in the modal control. */
	readonly defaultValue: PromptScalarValue;
}

/**
 * Outcome returned when a `{% prompt %}` modal resolves or is cancelled via `Escape`.
 */
export type PromptModalResult =
	| { readonly cancelled: true }
	| {
			readonly cancelled: false;
			/**
			 * Submitted values either ordered 1:1 with `fields` or keyed by `field.canonicalPath`.
			 */
			readonly values:
				readonly PromptScalarValue[] | Readonly<Record<string, PromptScalarValue>>;
	  };

/**
 * Descriptor for a single unskipped `{% suggest %}` picker request.
 */
export interface SuggestRequestDescriptor<T = unknown> {
	/** Resolved `<TargetPath>` segments in `@input`. */
	readonly segments: readonly string[];
	/** Canonical Rhizome `<TargetPath>` string (quoting non-identifier segments). */
	readonly canonicalPath: string;
	/** Sentence-case UI label humanized from `segments`. */
	readonly label: string;
	/** Candidate list (guaranteed non-empty for single-select; `0..N` for multi-select). */
	readonly candidates: readonly T[];
	/**
	 * Optional 0-based indices into `candidates` pre-highlighted (single-select) or pre-checked
	 * (multi-select) from an earlier touched value or prior `CollectTemplateInputs` snapshot.
	 */
	readonly initialSelectedIndices?: readonly number[] | undefined;
}

/**
 * Outcome returned when a single-select `{% suggest %}` modal resolves or is cancelled via `Escape`.
 */
export type SuggestSingleResult<T = unknown> =
	{ readonly cancelled: true } | { readonly cancelled: false; readonly value: T };

/**
 * Outcome returned when a multi-select (`multiple: true`) `{% suggest %}` modal resolves or is cancelled via `Escape`.
 */
export type SuggestMultipleResult<T = unknown> =
	{ readonly cancelled: true } | { readonly cancelled: false; readonly values: readonly T[] };

/**
 * Asynchronous interactive-modal port for `{% prompt %}` and `{% suggest %}` in `src/core/templates/`.
 *
 * @see docs/spec/One-time Templates.md
 * @remarks
 * (design, 2026-12-12) Keeps `@core/templates` Pass-2 interactive input orchestration, clock pausing,
 * and `@input` touched-state transitions completely free of Obsidian `Modal` / `FuzzySuggestModal` imports.
 */
export interface InteractiveInputPort {
	/**
	 * Presents all remaining unskipped `fields` from a single `{% prompt %}` tag in one form modal.
	 */
	promptFields(
		fields: readonly PromptFieldDescriptor[],
	): Promise<PromptModalResult> | PromptModalResult;

	/**
	 * Presents a single-select fuzzy picker over `request.candidates` (`length >= 1`).
	 */
	suggestSingle<T>(
		request: SuggestRequestDescriptor<T>,
	): Promise<SuggestSingleResult<T>> | SuggestSingleResult<T>;

	/**
	 * Presents a multi-select (`0..N`) fuzzy picker over `request.candidates`.
	 */
	suggestMultiple<T>(
		request: SuggestRequestDescriptor<T>,
	): Promise<SuggestMultipleResult<T>> | SuggestMultipleResult<T>;
}

const PLAIN_TARGET_SEGMENT_RE = /^[a-zA-Z_][a-zA-Z0-9_-]*$/;

/**
 * Reserved language keywords that cannot stand as unquoted root user/target identifiers
 * (shared with `@core/templates/rhizome-context-scope` so parser and canonical formatter never drift).
 */
export const RESERVED_TARGET_ROOT_KEYWORDS: ReadonlySet<string> = new Set([
	'this',
	'query',
	'true',
	'false',
	'nil',
	'null',
	'empty',
	'blank',
	'as',
	'asc',
	'desc',
]);
const ACRONYM_WORD_RE = /^(?=.*[A-Z])[A-Z0-9]{2,}$/;

/**
 * Formats `segments` into an injective canonical `<TargetPath>` string (quoting segments that
 * contain spaces, dots, or non-identifier characters).
 */
export function formatCanonicalTargetPath(segments: readonly string[]): string {
	return segments
		.map((seg, idx) => {
			const needsQuotes =
				!PLAIN_TARGET_SEGMENT_RE.test(seg) ||
				(idx === 0 && RESERVED_TARGET_ROOT_KEYWORDS.has(seg));
			return needsQuotes ? JSON.stringify(seg) : seg;
		})
		.join('.');
}

function humanizeSingleSegment(rawSegment: string): string {
	const trimmed = rawSegment.trim();
	if (trimmed.length === 0) {
		return rawSegment;
	}
	const spaced = trimmed
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
		.replace(/[_-]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (spaced.length === 0) {
		return trimmed;
	}
	const words = spaced.split(' ');
	const formatted = words.map((word, idx) => {
		if (ACRONYM_WORD_RE.test(word)) {
			return word;
		}
		const lower = word.toLowerCase();
		if (idx === 0 && lower.length > 0) {
			return lower[0]!.toUpperCase() + lower.slice(1);
		}
		return lower;
	});
	return formatted.join(' ');
}

/**
 * Humanizes `<TargetPath>` segments into a sentence-case UI label for `PromptModal` and
 * `SuggestModal` controls (joining nested path segments with `' → '`).
 */
export function humanizeTargetPathLabel(segments: readonly string[]): string {
	if (segments.length === 0) {
		return '';
	}
	return segments.map((seg) => humanizeSingleSegment(seg)).join(' → ');
}
