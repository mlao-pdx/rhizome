import {
	formatCanonicalExportPath,
	parseExportPathString,
	UNSAFE_EXPORT_PATH_SEGMENTS,
} from '@core/search';
import { isAnyUncertainDrop } from '@core/uncertain';
import { Drop } from 'liquidjs';
import { isDurationDropInstance } from './duration-drop';
import { NumericIntervalDrop } from './numeric-interval-drop';
import { TemporalDrop } from './temporal-drop';
import type { TemplateDiagnostic } from './types';

export interface ImportPathConflictInfo {
	readonly kind: 'clash' | 'cycle';
	readonly canonicalPath: string;
	readonly segments: readonly string[];
	readonly issue: string;
	readonly hint: string;
}

export interface TemplateImportSnapshot {
	/** Healthy leaf values keyed by `formatCanonicalExportPath(segments)`. */
	readonly leaves: ReadonlyMap<
		string,
		{ readonly segments: readonly string[]; readonly value: unknown }
	>;
	/** Conflicted (exact-clash, prefix-clash, or cyclic) paths keyed by `formatCanonicalExportPath(segments)`. */
	readonly conflicts: ReadonlyMap<string, ImportPathConflictInfo>;
	/** Optional predicate checking whether a path has at least one owner or conflict in the vault. */
	readonly hasAnyOwnerForPrefix?: ((segments: readonly string[]) => boolean) | undefined;
}

export const EMPTY_TEMPLATE_IMPORT_SNAPSHOT: TemplateImportSnapshot = Object.freeze({
	leaves: new Map(),
	conflicts: new Map(),
});

/**
 * Runtime conflict/cycle sentinel (`Exports and Imports.md` §3.1 item 3 & §3.2):
 * - Evaluates to `'INVALID'` in 4VL comparisons/predicates (`is invalid` -\> `true`, `is null` -\> `false`).
 * - Evaluates to `null` (`""`) when rendered as a scalar output value, recording a deduplicated
 *   Pass-2 warning `TemplateDiagnostic`.
 * - Propagates conflict state across nested `.subkey` reads on scalar/namespace prefix clashes.
 */
export class ExportInvalidSentinelDrop extends Drop {
	public readonly conflict: ImportPathConflictInfo;
	private readonly onScalarRead: ((conflict: ImportPathConflictInfo) => void) | undefined;

	public constructor(
		conflict: ImportPathConflictInfo,
		onScalarRead?: (conflict: ImportPathConflictInfo) => void,
	) {
		super();
		this.conflict = conflict;
		this.onScalarRead = onScalarRead;
	}

	public override valueOf(): null {
		this.onScalarRead?.(this.conflict);
		return null;
	}

	public override liquidMethodMissing(key: string | number): ExportInvalidSentinelDrop {
		const childSegs = [...this.conflict.segments, String(key)];
		const childInfo: ImportPathConflictInfo = Object.freeze({
			kind: this.conflict.kind,
			canonicalPath: formatCanonicalExportPath(childSegs),
			segments: Object.freeze(childSegs),
			issue: this.conflict.issue,
			hint: this.conflict.hint,
		});
		return new ExportInvalidSentinelDrop(childInfo, this.onScalarRead);
	}
}

export function isExportInvalidSentinel(val: unknown): val is ExportInvalidSentinelDrop {
	return val instanceof ExportInvalidSentinelDrop;
}

/**
 * Deeply freezes plain arrays and plain/null-prototype objects before storing in `ExportValueCache`
 * while preserving Liquid `Drop` instances (`TemporalDrop`, `DurationDrop`, `NumericIntervalDrop`,
 * `AnyUncertainDrop`, etc.) untouched.
 */
export function freezeExportedValue<T>(value: T, seen = new WeakSet<object>()): T {
	if (value === null || typeof value !== 'object') {
		return value;
	}
	if (
		value instanceof Drop ||
		value instanceof TemporalDrop ||
		value instanceof NumericIntervalDrop ||
		isDurationDropInstance(value) ||
		isAnyUncertainDrop(value) ||
		value instanceof RegExp
	) {
		return value;
	}
	if (seen.has(value)) {
		return value;
	}
	seen.add(value);
	if (Array.isArray(value)) {
		const cloned = value.map((item: unknown) => freezeExportedValue(item, seen));
		return Object.freeze(cloned) as unknown as T;
	}
	const proto = Object.getPrototypeOf(value) as object | null;
	if (proto === null || proto === Object.prototype) {
		const record = Object.create(null) as Record<string, unknown>;
		for (const key of Object.keys(value)) {
			if (UNSAFE_EXPORT_PATH_SEGMENTS.has(key)) continue;
			record[key] = freezeExportedValue((value as Record<string, unknown>)[key], seen);
		}
		return Object.freeze(record) as unknown as T;
	}
	return value;
}

function deepFreezeNamespaceNode(node: Record<string, unknown>): Readonly<Record<string, unknown>> {
	for (const key of Object.keys(node)) {
		const child = node[key];
		if (
			child !== null &&
			typeof child === 'object' &&
			!Array.isArray(child) &&
			Object.getPrototypeOf(child) === null &&
			!Object.isFrozen(child)
		) {
			deepFreezeNamespaceNode(child as Record<string, unknown>);
		}
	}
	return Object.freeze(node);
}

/**
 * Builds the deeply frozen `Object.create(null)` `@import` root namespace tree from `snapshot`.
 * Healthy sibling keys remain intact alongside `ExportInvalidSentinelDrop` entries when a sibling
 * leaf clashes or cycles.
 */
export function buildImportNamespaceTree(
	snapshot: TemplateImportSnapshot | undefined,
	onConflictScalarRead?: (conflict: ImportPathConflictInfo) => void,
): Readonly<Record<string, unknown>> {
	const root = Object.create(null) as Record<string, unknown>;
	if (!snapshot) {
		return Object.freeze(root);
	}

	const insertAt = (
		segments: readonly string[],
		leafVal: unknown,
		overwriteSentinel: boolean,
	): void => {
		if (segments.length === 0) return;
		let cursor = root;
		for (let i = 0; i < segments.length - 1; i++) {
			const seg = segments[i]!;
			if (UNSAFE_EXPORT_PATH_SEGMENTS.has(seg)) return;
			const cur = cursor[seg];
			if (isExportInvalidSentinel(cur)) {
				// Ancestor prefix itself is already a scalar/namespace conflict sentinel
				return;
			}
			if (cur !== null && typeof cur === 'object' && Object.getPrototypeOf(cur) === null) {
				cursor = cur as Record<string, unknown>;
			} else {
				const next = Object.create(null) as Record<string, unknown>;
				cursor[seg] = next;
				cursor = next;
			}
		}
		const leaf = segments[segments.length - 1]!;
		if (UNSAFE_EXPORT_PATH_SEGMENTS.has(leaf)) return;
		if (!overwriteSentinel && isExportInvalidSentinel(cursor[leaf])) {
			return;
		}
		cursor[leaf] = leafVal;
	};

	// Insert conflicts sorted shortest-first so prefix clashes mask descendant subtrees cleanly
	const sortedConflicts = Array.from(snapshot.conflicts.values()).sort(
		(a, b) => a.segments.length - b.segments.length,
	);
	for (const conflict of sortedConflicts) {
		const segs =
			conflict.segments.length > 0
				? conflict.segments
				: (parseExportPathString(conflict.canonicalPath) ?? []);
		insertAt(segs, new ExportInvalidSentinelDrop(conflict, onConflictScalarRead), true);
	}

	// Insert healthy leaves (never overwriting a conflict sentinel)
	for (const entry of snapshot.leaves.values()) {
		insertAt(entry.segments, entry.value, false);
	}

	return deepFreezeNamespaceNode(root);
}

/**
 * Resolves `segments` against a built `@import` namespace tree for `{% import <ExportPath> %}`:
 * - Returns leaf value, deeply frozen `Object.create(null)` subtree, or `ExportInvalidSentinelDrop`.
 * - Returns `null` (and invokes `onUnresolved`) when zero owners exist in the vault.
 */
export function resolveImportPathFromTree(
	importRoot: Readonly<Record<string, unknown>>,
	segments: readonly string[],
	onUnresolved?: (canonicalPath: string) => void,
): unknown {
	let cursor: unknown = importRoot;
	for (let i = 0; i < segments.length; i++) {
		const seg = segments[i]!;
		if (UNSAFE_EXPORT_PATH_SEGMENTS.has(seg)) return null;
		if (isExportInvalidSentinel(cursor)) {
			return cursor.liquidMethodMissing(seg);
		}
		if (
			cursor === null ||
			typeof cursor !== 'object' ||
			!Object.prototype.hasOwnProperty.call(cursor, seg)
		) {
			onUnresolved?.(formatCanonicalExportPath(segments));
			return null;
		}
		cursor = (cursor as Record<string, unknown>)[seg];
	}
	if (cursor === undefined) {
		onUnresolved?.(formatCanonicalExportPath(segments));
		return null;
	}
	return cursor;
}

export function makeExportConflictWarningDiagnostic(
	conflict: ImportPathConflictInfo,
): TemplateDiagnostic {
	return Object.freeze({
		code: 'EXPORT_CONFLICT_WARNING',
		severity: 'warning',
		issue: conflict.issue,
		hint: conflict.hint,
		span: null,
		file: null,
	});
}
