import type { ExportPathValidationResult } from '@core/search';
import type { TagToken, ValueToken } from 'liquidjs';

const TAG_HEADER_PREFIX_RE = /^(?:\{%-?\s*)?(?:export|import)[ \t]*/i;

export interface ParsedExportEntry {
	readonly exprToken: ValueToken;
	readonly rawExpr: string;
	readonly segments: readonly string[];
	readonly canonicalPath: string;
	readonly pathStartOffset: number;
	readonly pathEndOffset: number;
	readonly pathValidation: ExportPathValidationResult;
}

export interface ParsedImportEntry {
	readonly segments: readonly string[];
	readonly canonicalPath: string;
	readonly varSegments: readonly string[];
	readonly pathStartOffset: number;
	readonly pathEndOffset: number;
	readonly pathValidation: ExportPathValidationResult;
}

export function computeArgsBeginOffset(tagToken: TagToken): number {
	const rawSlice = tagToken.input.slice(tagToken.begin, tagToken.end);
	const m = TAG_HEADER_PREFIX_RE.exec(rawSlice);
	return m ? tagToken.begin + m[0].length : tagToken.begin;
}

/**
 * Splits `rawArgs` on top-level commas outside quotes, `(...)`, `[...]`, and `~...~` literals.
 */
export function splitTopLevelTagItems(
	rawArgs: string,
): ReadonlyArray<{ readonly slice: string; readonly relOffset: number }> {
	const items: Array<{ readonly slice: string; readonly relOffset: number }> = [];
	let quote: '"' | "'" | null = null;
	let escaped = false;
	let parenDepth = 0;
	let bracketDepth = 0;
	let inTilde = false;
	let itemStart = 0;

	for (let i = 0; i < rawArgs.length; i++) {
		const ch = rawArgs[i]!;
		if (quote !== null) {
			if (escaped) escaped = false;
			else if (ch === '\\') escaped = true;
			else if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === '~' && rawArgs[i + 1] !== '~' && (i === 0 || rawArgs[i - 1] !== '~')) {
			inTilde = !inTilde;
			continue;
		}
		if (inTilde) continue;
		if (ch === '(') parenDepth++;
		else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
		else if (ch === '[') bracketDepth++;
		else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
		else if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
			items.push({ slice: rawArgs.slice(itemStart, i), relOffset: itemStart });
			itemStart = i + 1;
		}
	}
	items.push({ slice: rawArgs.slice(itemStart), relOffset: itemStart });
	return items;
}

export function findTopLevelTrailingAsIndex(rawItem: string): number {
	let quote: '"' | "'" | null = null;
	let escaped = false;
	let parenDepth = 0;
	let bracketDepth = 0;
	let inTilde = false;
	let lastAsIdx = -1;

	for (let i = 0; i < rawItem.length; i++) {
		const ch = rawItem[i]!;
		if (quote !== null) {
			if (escaped) escaped = false;
			else if (ch === '\\') escaped = true;
			else if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === '~' && rawItem[i + 1] !== '~' && (i === 0 || rawItem[i - 1] !== '~')) {
			inTilde = !inTilde;
			continue;
		}
		if (inTilde) continue;
		if (ch === '(') parenDepth++;
		else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
		else if (ch === '[') bracketDepth++;
		else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
		else if (
			parenDepth === 0 &&
			bracketDepth === 0 &&
			ch === 'a' &&
			rawItem[i + 1] === 's' &&
			(i === 0 || /\s/.test(rawItem[i - 1]!)) &&
			i + 2 < rawItem.length &&
			/\s/.test(rawItem[i + 2]!)
		) {
			lastAsIdx = i;
		}
	}
	return lastAsIdx;
}

export function assignNestedVarPath(
	bottom: Record<string, unknown>,
	varSegments: readonly string[],
	value: unknown,
): void {
	if (varSegments.length === 1) {
		bottom[varSegments[0]!] = value;
		return;
	}
	let cursor: Record<string, unknown> = bottom;
	for (let i = 0; i < varSegments.length - 1; i++) {
		const seg = varSegments[i]!;
		const cur = cursor[seg];
		const next = Object.create(null) as Record<string, unknown>;
		if (cur !== null && typeof cur === 'object' && !Array.isArray(cur)) {
			Object.assign(next, cur as Record<string, unknown>);
		}
		cursor[seg] = next;
		cursor = next;
	}
	cursor[varSegments[varSegments.length - 1]!] = value;
}
