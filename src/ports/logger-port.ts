/**
 * `LoggerPort` — developer-diagnostics logging, gated by user opt-in
 * (Settings → Diagnostics tab), never telemetry.
 *
 * `LoggerPort` ships in the production bundle and is silent by default; it
 * only writes anything once the user turns logging on.
 *
 * Core code depends on this interface, never on `obsidian`'s `Vault`/
 * `DataAdapter` directly. The adapter implementation (outside
 * `src/core`/`src/ports`) owns the enabled/level checks, formatting,
 * segmentation, and the actual vault file write.
 *
 * **Sensitivity marking is the caller's responsibility.** Any `message`/`meta`
 * content built from vault content (note titles, paths, aliases, property
 * keys/values, query expressions, body excerpts) must be wrapped in
 * double-exclamation markers (`‼️...‼️`) by the calling code before it
 * reaches `log()`. Structural/internal-only information (timings, counts,
 * diagnostic codes, code paths, port/adapter names) is never wrapped.
 *
 * Shape, not contract: no implementation lives here.
 *
 * @remarks
 * (design, 2026-12-31) Dropped the unredacted 7th `‼️Description‼️` column so
 * `<rhizomeFolder>/logs/<epoch>.md` segments contain only shape-redacted
 * 6-column Markdown rows (`| Timestamp | Level | Source | Duration | Count | Description |`)
 * and can be attached directly to GitHub bug reports without manual column
 * deletion, paired with user-entered step markers (`source: 'user.note'`).
 *
 * (design, 2026-12-26) `<rhizomeFolder>/logs/<epoch>.md` segments drop YAML
 * frontmatter in `Chunk 5.6d` (`docs/spec/One-time Templates.md` `I005`),
 * relying strictly on `<rhizomeFolder>/` folder-path exclusion across indexing,
 * queries, and `| content`.
 *
 * SUPERSEDED (design, 2026-11-29): Switched from plain-text `.log` files with
 * guillemet (`«...»`) markers to size-segmented 7-column Markdown tables
 * (`<rhizomeFolder>/logs/<epoch>.md`) with both redacted `Description` and
 * unredacted `‼️Description‼️` columns.
 *
 * SUPERSEDED (design, 2026-08-01): Originally wrote plain-text `.log` files
 * and used guillemets (`«...»`) so the plugin's markdown-file processing
 * would ignore log files by extension alone.
 */
export type LogLevel = 'debug' | 'warn' | 'error';

/** High-visibility marker wrapping sensitive vault-derived spans. */
export const SENSITIVE_MARKER = '‼️';

/**
 * Wraps a dynamic vault-derived string in `‼️...‼️` sensitivity markers while
 * replacing any embedded `‼️` occurrences with `!!` so an inner marker can
 * never prematurely close the outer `‼️...‼️` span.
 */
export function markSensitive(value: unknown): string {
	const raw = String(value).replaceAll(SENSITIVE_MARKER, '!!');
	return `${SENSITIVE_MARKER}${raw}${SENSITIVE_MARKER}`;
}

/**
 * Structured metadata accompanying a diagnostic log entry.
 *
 * Every rendered Markdown table row has 6 columns:
 * `| Timestamp | Level | Source | Duration | Count | Description |`
 *
 * - **Mandatory for every call:** `level`, `message`, and `meta.source`
 *   (`Timestamp` and `Description` are derived automatically).
 * - **Optional (routine-dependent):** `meta.durationMs` (populates `Duration`)
 *   and `meta.count` (populates `Count`).
 * - **Additional context:** Any other keys on `meta` are serialized as JSON
 *   into `Description` with all `‼️...‼️` spans shape-redacted. A string under
 *   `meta.query` wrapped in `‼️...‼️` receives syntax-aware query redaction in
 *   `Description`.
 */
export interface LogEntryMeta {
	/**
	 * Mandatory dotted `<domain>.<routine>` identifier (or top-level subsystem
	 * such as `'lifecycle'`, `'datastore'`, or `'user.note'`), e.g.
	 * `'query.compile'`, `'query.run'`, `'query.explain'`, `'db.bootstrap'`.
	 */
	readonly source: string;
	/**
	 * Optional elapsed wall-clock time in milliseconds (`>= 0`), rendered as
	 * `<n> ms` in the `Duration` column. Provide on timed or bounded
	 * operations (vault scans, query runs, explanations, batch indexing);
	 * omit on instantaneous state transitions.
	 */
	readonly durationMs?: number | undefined;
	/**
	 * Optional primary quantity processed or emitted (e.g. notes scanned,
	 * diagnostics emitted, property types loaded), rendered in the `Count`
	 * column. Omit when no meaningful cardinality applies.
	 */
	readonly count?: number | string | undefined;
	/**
	 * Additional structured key-value context appended as redacted JSON to
	 * `Description`.
	 */
	readonly [key: string]: unknown;
}

export interface LoggerPort {
	/**
	 * Record a diagnostic entry at `level`. No-ops when diagnostic logging
	 * is disabled.
	 *
	 * @remarks
	 * Callers do not need to guard calls themselves — the check happens
	 * before any file I/O. Reserved `meta` keys (`source`, `durationMs`,
	 * `count`) populate dedicated Markdown table columns; remaining keys
	 * are redacted and formatted into `Description`.
	 */
	log(level: LogLevel, message: string, meta: LogEntryMeta): void;
}
