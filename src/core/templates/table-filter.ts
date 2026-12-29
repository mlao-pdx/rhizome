import { BoundedLruMap } from '@core/cache/bounded-lru-map';
import { FORBIDDEN_KEYS } from '@core/search';
import { isAnyUncertainDrop } from '@core/uncertain';
import { isDurationDropInstance } from './duration-drop';
import { isGroupByBucket } from './group-filter';
import {
	getFilterContext,
	isPlainRecord,
	type LiquidFilterThis,
	projectRecordFromPositionalArgs,
	validateProjectionPositionalArgs,
} from './projection-evaluator';
import {
	checkFilterOutputSize,
	checkFilterRenderLimit,
	FILTER_LIMIT_CHECK_STRIDE,
} from './render-limits';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	EMPTY_PARSED_ARG_LIST,
	markLazyFilter,
	type ParsedArgList,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import { evalExprOuterSync } from './rhizome-context-scope';
import { isVacuousSortOrGroupValue, readContextLanguage } from './sort-group-filters';
import { isReactiveTemplateContext } from './template-target-state';
import { TemporalDrop, unwrapLiquidValue } from './temporal-drop';
import { renderUncertainDropForOutput } from './uncertain-inline-render';

/**
 * Column alignment mode for the Liquid `table` filter.
 */
export type TableColumnAlignment = 'left' | 'center' | 'right';

const ALIGNMENT_DIVIDERS: Readonly<Record<TableColumnAlignment, string>> = Object.freeze({
	left: ':---',
	center: ':---:',
	right: '---:',
});

const ALLOWED_TABLE_NAMED_KEYS: ReadonlySet<string> = new Set(['left', 'center', 'right']);

const listFormatCache = new BoundedLruMap<string, Intl.ListFormat>(64);

/**
 * Returns a cached `Intl.ListFormat` configured with `{ style: 'long', type: 'conjunction' }`
 * for `language`, falling back to `'en'` if `language` is invalid or unsupported.
 */
export function getConjunctionListFormatter(language: string): Intl.ListFormat {
	const cleanLang = language.trim() || 'en';
	let formatter = listFormatCache.get(cleanLang);
	if (formatter) return formatter;

	try {
		formatter = new Intl.ListFormat(cleanLang, {
			style: 'long',
			type: 'conjunction',
		});
	} catch {
		formatter = new Intl.ListFormat('en', {
			style: 'long',
			type: 'conjunction',
		});
	}
	listFormatCache.set(cleanLang, formatter);
	return formatter;
}

/**
 * Collects `left:`, `center:`, and `right:` column alignment options (each accepting a single
 * column name string or an array of column name strings).
 */
export function resolveTableAlignments(options: {
	readonly left?: unknown;
	readonly center?: unknown;
	readonly right?: unknown;
}): ReadonlyMap<string, TableColumnAlignment> {
	const alignments = new Map<string, TableColumnAlignment>();
	const applySide = (val: unknown, side: TableColumnAlignment): void => {
		const u = unwrapLiquidValue(val);
		if (typeof u === 'string') {
			const trimmed = u.trim();
			if (trimmed.length > 0 && !FORBIDDEN_KEYS.has(trimmed)) {
				alignments.set(trimmed, side);
			}
			return;
		}
		if (Array.isArray(u)) {
			for (const el of u) {
				applySide(el, side);
			}
		}
	};

	if (options.left !== undefined) applySide(options.left, 'left');
	if (options.center !== undefined) applySide(options.center, 'center');
	if (options.right !== undefined) applySide(options.right, 'right');
	return alignments;
}

/**
 * Formats a scalar value (`string`, finite `number`, `boolean`, or `TemporalDrop`) for table/list
 * rendering without coercing strings, or returns `null` when the value is vacuous or non-scalar.
 */
export function formatTableScalar(val: unknown, isReactive?: boolean): string | null {
	const u = unwrapLiquidValue(val);
	if (typeof u === 'string') {
		return u.length > 0 ? u : null;
	}
	if (typeof u === 'number') {
		if (!Number.isFinite(u)) return null;
		return String(u === 0 ? 0 : u);
	}
	if (typeof u === 'boolean') {
		return u ? 'true' : 'false';
	}
	if (isAnyUncertainDrop(u)) {
		const rendered =
			typeof isReactive === 'boolean'
				? renderUncertainDropForOutput(u, isReactive)
				: u.toString();
		return rendered.length > 0 ? rendered : null;
	}
	if (u instanceof TemporalDrop || isDurationDropInstance(u)) {
		const rendered = u.toString();
		return rendered.length > 0 ? rendered : null;
	}
	return null;
}

/**
 * Formats a plain object as a single-line ellipsized summary (`{...}`, `{k: v, ...}`,
 * or `{first: v1, ..., last: vn}`) based on its non-vacuous scalar properties.
 */
export function formatEllipsizedObject(obj: Record<string, unknown>): string {
	const scalarPairs: string[] = [];
	for (const key of Object.keys(obj)) {
		if (FORBIDDEN_KEYS.has(key)) continue;
		const formattedScalar = formatTableScalar(obj[key]);
		if (formattedScalar !== null) {
			scalarPairs.push(`${key}: ${formattedScalar}`);
		}
	}

	if (scalarPairs.length === 0) {
		return '{...}';
	}
	if (scalarPairs.length === 1) {
		return `{${scalarPairs[0]!}, ...}`;
	}
	const first = scalarPairs[0]!;
	const last = scalarPairs[scalarPairs.length - 1]!;
	return `{${first}, ..., ${last}}`;
}

/**
 * Formats a single raw cell value for a Markdown table according to its runtime shape.
 */
export function formatTableCellValue(val: unknown, language = 'en', isReactive = true): string {
	if (isVacuousSortOrGroupValue(val)) {
		return '';
	}
	const u = unwrapLiquidValue(val);

	const scalar = formatTableScalar(u, isReactive);
	if (scalar !== null) {
		return scalar;
	}

	if (isPlainRecord(u)) {
		return formatEllipsizedObject(u);
	}

	if (Array.isArray(u)) {
		const renderedItems: string[] = [];
		for (const rawEl of u as readonly unknown[]) {
			if (isVacuousSortOrGroupValue(rawEl)) continue;
			const el = unwrapLiquidValue(rawEl);
			const elScalar = formatTableScalar(el, isReactive);
			if (elScalar !== null) {
				renderedItems.push(elScalar);
			} else if (isPlainRecord(el)) {
				renderedItems.push(formatEllipsizedObject(el));
			} else if (Array.isArray(el)) {
				renderedItems.push('{...}');
			}
		}
		if (renderedItems.length === 0) {
			return '';
		}
		return getConjunctionListFormatter(language).format(renderedItems);
	}

	return '';
}

/**
 * Escapes a formatted header or cell string for safe inclusion inside a single GFM / Obsidian
 * table cell by normalizing line breaks to `<br>` and escaping unescaped `|` as `\|`.
 */
import { getWindowNeighborsFromCollection } from './window-neighbors';

export function escapeTableCell(raw: string): string {
	if (raw.length === 0) return '';
	return raw
		.replace(/\r\n|\r|\n/g, '<br>')
		.replace(/(\\*)\|/g, (_, slashes: string) =>
			slashes.length % 2 === 0 ? `${slashes}\\|` : `${slashes}|`,
		);
}

registerFilterPass1Validator('table', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| table'", err);
	assertAllowedNamedKeys(args, ALLOWED_TABLE_NAMED_KEYS, "'| table'", err);
	assertNoAsClauses(args, "'| table'", err, { allowPositional: true, allowNamed: false });
	validateProjectionPositionalArgs(args.positional, '| table', err);
});

/**
 * Liquid `table` filter:
 * `items | table [: <Expr> [as <TargetPath>], ...] [, left: <Expr>, center: <Expr>, right: <Expr>]`.
 */
export const tableFilter = markLazyFilter(function tableFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): string {
	const unwrapped = unwrapLiquidValue(input);
	const ctx = getFilterContext(this);
	const hasProjections = args.positional.length > 0;
	let rows: Record<string, unknown>[];

	if (Array.isArray(unwrapped)) {
		rows = [];
		for (let i = 0; i < unwrapped.length; i++) {
			if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
				checkFilterRenderLimit(this);
			}
			const uItem = unwrapLiquidValue(unwrapped[i]);
			if (hasProjections) {
				if (uItem !== null && uItem !== undefined) {
					const neighbors = getWindowNeighborsFromCollection(unwrapped, i);
					rows.push(
						projectRecordFromPositionalArgs(uItem, args.positional, ctx, { neighbors }),
					);
				}
			} else if (isPlainRecord(uItem)) {
				rows.push(uItem);
			}
		}
	} else if (isPlainRecord(unwrapped)) {
		rows = [
			hasProjections
				? projectRecordFromPositionalArgs(unwrapped, args.positional, ctx)
				: unwrapped,
		];
	} else {
		return '';
	}

	if (rows.length === 0) {
		return '';
	}

	const columns: string[] = [];
	const seenColumns = new Set<string>();
	for (let i = 0; i < rows.length; i++) {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(this);
		}
		const row = rows[i]!;
		const omitBucketArrays = !hasProjections && isGroupByBucket(row);
		for (const key of Object.keys(row)) {
			if (FORBIDDEN_KEYS.has(key) || seenColumns.has(key)) continue;
			if (omitBucketArrays && (key === 'items' || key === 'groups')) continue;
			seenColumns.add(key);
			columns.push(key);
		}
	}

	if (columns.length === 0) {
		return '';
	}

	const alignOpts: { left?: unknown; center?: unknown; right?: unknown } = {};
	for (const nam of args.named) {
		if (nam.key === 'left' || nam.key === 'center' || nam.key === 'right') {
			alignOpts[nam.key] = evalExprOuterSync(nam.expr, ctx);
		}
	}
	const alignments = resolveTableAlignments(alignOpts);
	const language = readContextLanguage(ctx);
	const isReactive = isReactiveTemplateContext(ctx);

	const headerCells = columns.map((col) => escapeTableCell(col));
	const dividerCells = columns.map((col) => {
		const align = alignments.get(col) ?? 'left';
		return ALIGNMENT_DIVIDERS[align];
	});

	const headerLine = `| ${headerCells.join(' | ')} |`;
	const dividerLine = `| ${dividerCells.join(' | ')} |`;
	const lines: string[] = [headerLine, dividerLine];
	let totalChars = 1 + headerLine.length + 1 + dividerLine.length + 1;
	checkFilterOutputSize(totalChars, this);

	for (let i = 0; i < rows.length; i++) {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(this);
		}
		const row = rows[i]!;
		const rowCells = columns.map((col) => {
			if (!Object.prototype.hasOwnProperty.call(row, col)) {
				return '';
			}
			const formatted = formatTableCellValue(row[col], language, isReactive);
			return escapeTableCell(formatted);
		});
		const rowLine = `| ${rowCells.join(' | ')} |`;
		totalChars += rowLine.length + 1;
		checkFilterOutputSize(totalChars, this);
		lines.push(rowLine);
	}

	const rendered = `\n${lines.join('\n')}\n`;
	checkFilterOutputSize(rendered.length, this);
	return rendered;
});
