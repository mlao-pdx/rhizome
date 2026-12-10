import type { NormalizedTask, TaskStatus } from '@core/search';
import { isPlainRecord } from './projection-evaluator';
import { unwrapLiquidValue } from './temporal-drop';

/**
 * Supported per-level Markdown list marker tokens (`'-'`, `'1.'`, `'- [ ]'`, `'- [x]'`).
 */
export type ListStyleMarker = '-' | '1.' | '- [ ]' | '- [x]';

export const DEFAULT_LIST_STYLES: readonly ListStyleMarker[] = Object.freeze([
	'-',
	'-',
	'-',
	'-',
	'-',
	'-',
]);

const VALID_TASK_STATUSES: ReadonlySet<string> = new Set<TaskStatus>([
	'todo',
	'in_progress',
	'on_hold',
	'done',
	'cancelled',
	'non_task',
]);

/**
 * Resolves the `markers:` option value (`string` or `string[]` of `'-'`, `'1.'`, `'- [ ]'`, `'- [x]'`, `'...'`)
 * into per-level {@link ListStyleMarker}s.
 */
export function resolveListMarkers(rawMarkers: unknown): readonly ListStyleMarker[] {
	if (rawMarkers === undefined || rawMarkers === null) {
		return DEFAULT_LIST_STYLES;
	}
	const u = unwrapLiquidValue(rawMarkers);
	const items: readonly unknown[] = Array.isArray(u) ? u : [u];
	const explicitStyles: ListStyleMarker[] = [];
	let hasEllipsis = false;

	for (const rawItem of items) {
		const el = unwrapLiquidValue(rawItem);
		if (typeof el !== 'string') {
			throw new Error(
				"Option 'markers:' must be a marker string ('-', '1.', '- [ ]', '- [x]', '...') or an array of marker strings.",
			);
		}
		const trimmed = el.trim();
		if (trimmed.length === 0) continue;
		if (trimmed === '-' || trimmed === '1.' || trimmed === '- [ ]' || trimmed === '- [x]') {
			if (!hasEllipsis) {
				explicitStyles.push(trimmed);
			}
			continue;
		}
		if (trimmed === '...') {
			hasEllipsis = true;
			continue;
		}
		throw new Error(
			`Invalid list marker '${trimmed}' in 'markers:': supported markers are '-', '1.', '- [ ]', '- [x]', and '...'.`,
		);
	}

	if (explicitStyles.length === 0 && !hasEllipsis) {
		return DEFAULT_LIST_STYLES;
	}
	if (hasEllipsis) {
		const fillMarker: ListStyleMarker =
			explicitStyles.length > 0 ? explicitStyles[explicitStyles.length - 1]! : '-';
		const targetLen = Math.max(6, explicitStyles.length);
		while (explicitStyles.length < targetLen) {
			explicitStyles.push(fillMarker);
		}
		return Object.freeze(explicitStyles);
	}
	return Object.freeze(explicitStyles);
}

/**
 * Formats the leading list marker prefix for a non-task item at 1-based `depth`.
 */
export function formatListMarker(
	styles: readonly ListStyleMarker[],
	depth: number,
	itemIndex: number,
): string {
	const style = styles[depth - 1] ?? '-';
	if (style === '1.') return `${String(itemIndex + 1)}. `;
	if (style === '- [ ]') return '- [ ] ';
	if (style === '- [x]') return '- [x] ';
	return '- ';
}

/**
 * Formats the leading list marker prefix for a `NormalizedTask` item at 1-based `depth`,
 * preserving `[<task.symbol>]` under `'-'` / `'1.'` and overriding when `'- [ ]'` or `'- [x]'` is active.
 */
export function formatTaskListMarker(
	styles: readonly ListStyleMarker[],
	depth: number,
	itemIndex: number,
	symbol: string,
): string {
	const style = styles[depth - 1] ?? '-';
	const cleanSym = symbol.length === 1 && symbol !== '\n' && symbol !== '\r' ? symbol : ' ';
	if (style === '- [ ]') return '- [ ] ';
	if (style === '- [x]') return '- [x] ';
	if (style === '1.') return `${String(itemIndex + 1)}. [${cleanSym}] `;
	return `- [${cleanSym}] `;
}

/**
 * Recognizes `NormalizedTask` records structurally (surviving `shallowClonePlainRecord`).
 */
export function isNormalizedTaskRecord(val: unknown): val is NormalizedTask {
	const u = unwrapLiquidValue(val);
	if (!isPlainRecord(u)) return false;
	return (
		typeof u.text === 'string' &&
		typeof u.symbol === 'string' &&
		u.symbol.length === 1 &&
		typeof u.done === 'boolean' &&
		typeof u.status === 'string' &&
		VALID_TASK_STATUSES.has(u.status) &&
		typeof u.origin === 'string'
	);
}

/**
 * Formats a `NormalizedTask` as a single-line horizon atom (`[<symbol>] <text>`).
 */
export function formatTaskHorizonAtom(task: NormalizedTask): string {
	const cleanText = task.text.replace(/\r\n|\r|\n/g, ' ').trim();
	const sym = task.symbol.length === 1 ? task.symbol : ' ';
	return cleanText.length > 0 ? `[${sym}] ${cleanText}` : `[${sym}]`;
}
