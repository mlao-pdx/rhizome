import { Temporal } from '@js-temporal/polyfill';
import type { EpistemicStateKeyword } from './epistemic-4vl';
import { extractAstSlice, formatGraphTargetDisplay } from './explain-ast-slice';
import { encodeDoubleQuoted, formatRhsOperandDisplay } from './linter';
import { resolveQueryPropertyType } from './property-coercion';
import {
	isVirtualFileKey,
	type DateGrain,
	type DateInterval,
	type HopBounds,
	type ObsidianPropertyType,
	type PropertyOperator,
	type PropertyTypeRegistry,
	type SourceSpan,
} from './types';

export { encodeDoubleQuoted, extractAstSlice, formatGraphTargetDisplay, formatRhsOperandDisplay };

export type PropertyTypeOrigin = 'virtual' | 'configured' | 'frontmatter' | 'default';

export interface ResolvedPropertyTypeInfo {
	readonly type: ObsidianPropertyType;
	readonly origin: PropertyTypeOrigin;
	readonly originLabel: string;
}

export interface FormattedIntervalWindow {
	readonly grain: DateGrain;
	readonly utcWindow: string;
	readonly localWindow: string;
	readonly inequality: string;
	readonly description: string;
	readonly plainEnglish: string;
}

/**
 * Resolves a lowercased property key to its `ObsidianPropertyType` and origin classification,
 * distinguishing Obsidian `types.json` (`'configured'`) from frontmatter-shared types (`'frontmatter'`)
 * and automatic per-value assessment (`'default'`).
 */
export function resolvePropertyTypeWithOrigin(
	lowerKey: string,
	registry: Readonly<PropertyTypeRegistry>,
	frontmatterTypes?: Readonly<PropertyTypeRegistry>,
): ResolvedPropertyTypeInfo {
	if (isVirtualFileKey(lowerKey)) {
		return {
			type: resolveQueryPropertyType(lowerKey, registry),
			origin: 'virtual',
			originLabel: 'built-in (file.*)',
		};
	}
	if (Object.prototype.hasOwnProperty.call(registry, lowerKey)) {
		const configured = registry[lowerKey];
		if (configured !== undefined) {
			return {
				type: configured,
				origin: 'configured',
				originLabel: 'configured in Obsidian',
			};
		}
	}
	if (frontmatterTypes && Object.prototype.hasOwnProperty.call(frontmatterTypes, lowerKey)) {
		const fmType = frontmatterTypes[lowerKey];
		if (fmType !== undefined) {
			return { type: fmType, origin: 'frontmatter', originLabel: 'shared from frontmatter' };
		}
	}
	return { type: 'text', origin: 'default', originLabel: 'assessed automatically per value' };
}

/**
 * Formats a UTC epoch timestamp as a condensed `YYYY-MM-DD HH:mm:ss` reference in `timeZone`.
 */
export function formatLocalTimestampReference(epochMs: number, timeZone: string): string {
	try {
		const zdt = Temporal.Instant.fromEpochMilliseconds(epochMs).toZonedDateTimeISO(timeZone);
		const y = String(zdt.year).padStart(4, '0');
		const m = String(zdt.month).padStart(2, '0');
		const d = String(zdt.day).padStart(2, '0');
		const hh = String(zdt.hour).padStart(2, '0');
		const mm = String(zdt.minute).padStart(2, '0');
		const ss = String(zdt.second).padStart(2, '0');
		return `\`${y}-${m}-${d} ${hh}:${mm}:${ss}\` in ${formatInlineCode(timeZone)}`;
	} catch {
		return `${formatInlineCode(formatEpochTimestamp(epochMs, timeZone).utcIso)} in ${formatInlineCode(timeZone)}`;
	}
}

/**
 * Formats a UTC epoch millisecond timestamp as both UTC ISO-8601 and local wall-clock in `timeZone`.
 */
export function formatEpochTimestamp(
	epochMs: number,
	timeZone: string,
): { utcIso: string; localFormatted: string } {
	let utcIso: string;
	try {
		utcIso = Temporal.Instant.fromEpochMilliseconds(epochMs).toString();
	} catch {
		const d = new Date(epochMs);
		utcIso = Number.isNaN(d.getTime()) ? `${String(epochMs)}ms` : d.toISOString();
	}
	try {
		const zdt = Temporal.Instant.fromEpochMilliseconds(epochMs).toZonedDateTimeISO(timeZone);
		return {
			utcIso,
			localFormatted: `${zdt.toString({ timeZoneName: 'never' })} (${timeZone})`,
		};
	} catch {
		return { utcIso, localFormatted: `${utcIso} (unresolvable timezone "${timeZone}")` };
	}
}

function formatReadableLocalMoment(epochMs: number, timeZone: string): string {
	try {
		const zdt = Temporal.Instant.fromEpochMilliseconds(epochMs).toZonedDateTimeISO(timeZone);
		const y = String(zdt.year).padStart(4, '0');
		const m = String(zdt.month).padStart(2, '0');
		const d = String(zdt.day).padStart(2, '0');
		const hh = String(zdt.hour).padStart(2, '0');
		const mm = String(zdt.minute).padStart(2, '0');
		const ss = String(zdt.second).padStart(2, '0');
		if (zdt.millisecond !== 0) {
			return `\`${y}-${m}-${d} ${hh}:${mm}:${ss}.${String(zdt.millisecond).padStart(3, '0')}\` (\`${timeZone}\`)`;
		}
		if (zdt.second !== 0) return `\`${y}-${m}-${d} ${hh}:${mm}:${ss}\` (\`${timeZone}\`)`;
		return `\`${y}-${m}-${d} ${hh}:${mm}\` (\`${timeZone}\`)`;
	} catch {
		return `\`${formatEpochTimestamp(epochMs, timeZone).utcIso}\``;
	}
}

/**
 * Formats a half-open `[start, end)` `DateInterval` along with interval inequalities and plain-English descriptions.
 */
export function formatDateIntervalWindow(
	interval: DateInterval,
	operator: PropertyOperator,
	timeZone: string,
): FormattedIntervalWindow {
	const startFormatted = formatEpochTimestamp(interval.start, timeZone);
	const endFormatted = formatEpochTimestamp(interval.end, timeZone);
	const utcWindow = `[${startFormatted.utcIso}, ${endFormatted.utcIso})`;
	const tzSuffix = ` (${timeZone})`;
	let startLocal = startFormatted.localFormatted;
	let endLocal = endFormatted.localFormatted;
	if (startLocal.endsWith(tzSuffix) && endLocal.endsWith(tzSuffix)) {
		startLocal = startLocal.slice(0, -tzSuffix.length);
		endLocal = endLocal.slice(0, -tzSuffix.length);
	}
	const localWindow = `[${startLocal}, ${endLocal}) in ${timeZone}`;
	const startReadable = formatReadableLocalMoment(interval.start, timeZone);
	const endReadable = formatReadableLocalMoment(interval.end, timeZone);
	const rawCode = formatInlineCode(interval.raw);

	switch (operator) {
		case '=':
		case '==':
			return {
				grain: interval.grain,
				utcWindow,
				localWindow,
				inequality: 'D.start === Q.start && D.end === Q.end',
				description: 'note interval D has identical start and end bounds to query window Q',
				plainEnglish:
					interval.grain === 'ms'
						? `is exactly ${startReadable}`
						: `matches the exact ${interval.grain} window ${startReadable} to ${endReadable} (${rawCode})`,
			};
		case '!=':
			return {
				grain: interval.grain,
				utcWindow,
				localWindow,
				inequality: 'D.start !== Q.start || D.end !== Q.end',
				description: 'note interval D does not have identical bounds to query window Q',
				plainEnglish: `does not match the exact ${interval.grain} window ${startReadable} to ${endReadable} (${rawCode})`,
			};
		case ':':
		case 'in':
			return {
				grain: interval.grain,
				utcWindow,
				localWindow,
				inequality: 'D.start >= Q.start && D.end <= Q.end',
				description: 'note interval D is contained within query window Q',
				plainEnglish:
					interval.grain === 'ms'
						? `is exactly ${startReadable}`
						: `falls within ${startReadable} to ${endReadable} (${interval.grain} window for ${rawCode})`,
			};
		case 'contains':
			return {
				grain: interval.grain,
				utcWindow,
				localWindow,
				inequality: 'Q.start >= D.start && Q.end <= D.end',
				description: 'note interval D contains query window Q',
				plainEnglish: `covers ${startReadable} to ${endReadable} (${interval.grain} window for ${rawCode})`,
			};
		case 'overlaps':
			return {
				grain: interval.grain,
				utcWindow,
				localWindow,
				inequality: 'D.start < Q.end && Q.start < D.end',
				description: 'note interval D overlaps query window Q',
				plainEnglish: `overlaps ${startReadable} to ${endReadable} (${interval.grain} window for ${rawCode})`,
			};
		case '<':
			return {
				grain: interval.grain,
				utcWindow,
				localWindow,
				inequality: 'D.end <= Q.start',
				description: 'note interval D ends at or before query window start Q.start',
				plainEnglish: `ends before ${startReadable} (start of ${rawCode})`,
			};
		case '<=':
			return {
				grain: interval.grain,
				utcWindow,
				localWindow,
				inequality: 'D.end <= Q.end',
				description: 'note interval D ends at or before query window end Q.end',
				plainEnglish: `ends at or before ${endReadable} (end of ${rawCode})`,
			};
		case '>':
			return {
				grain: interval.grain,
				utcWindow,
				localWindow,
				inequality: 'D.start >= Q.end',
				description: 'note interval D starts at or after query window end Q.end',
				plainEnglish: `starts on or after ${endReadable} (end of ${rawCode})`,
			};
		case '>=':
			return {
				grain: interval.grain,
				utcWindow,
				localWindow,
				inequality: 'D.start >= Q.start',
				description: 'note interval D starts at or after query window start Q.start',
				plainEnglish: `starts on or after ${startReadable} (start of ${rawCode})`,
			};
		default:
			return {
				grain: interval.grain,
				utcWindow,
				localWindow,
				inequality: 'D overlaps Q',
				description: 'interval comparison',
				plainEnglish: `matches ${rawCode}`,
			};
	}
}

export function buildRegex101Url(pattern: string, flags: string): string {
	return `https://regex101.com/?flavor=javascript&regex=${encodeURIComponent(pattern)}&flags=${encodeURIComponent(flags)}`;
}

export function describeHopBounds(hops: HopBounds): string {
	if (hops.unbounded) {
		if (hops.minHops === 0) {
			return `in \`0\` or more steps (including the note itself, along cycle-free links up to \`${hops.maxHops}\` steps)`;
		}
		return `in \`${hops.minHops}\` or more steps (along cycle-free links up to \`${hops.maxHops}\` steps)`;
	}
	if (hops.minHops === 1 && hops.maxHops === 1) return 'in `1` step';
	if (hops.minHops === 0 && hops.maxHops === 0) return 'in `0` steps (the note itself)';
	if (hops.minHops === 0) {
		return `in \`0\` to \`${hops.maxHops}\` steps (including the note itself, along cycle-free links)`;
	}
	if (hops.minHops === hops.maxHops)
		return `in \`${hops.minHops}\` steps (along cycle-free links)`;
	return `in \`${hops.minHops}\` to \`${hops.maxHops}\` steps (along cycle-free links)`;
}

/**
 * Safely wraps `text` in a single-line Markdown code span, choosing a backtick fence that cannot collide.
 */
export function formatInlineCode(text: string): string {
	const singleLine = text.replace(/\r/g, '\\r').replace(/\n/g, '\\n');
	let maxBackticks = 0;
	let current = 0;
	for (const ch of singleLine) {
		if (ch === '`') {
			current++;
			if (current > maxBackticks) maxBackticks = current;
		} else {
			current = 0;
		}
	}
	const fence = '`'.repeat(maxBackticks + 1);
	const needsSpace =
		singleLine.length === 0 ||
		singleLine.startsWith('`') ||
		singleLine.endsWith('`') ||
		singleLine.startsWith(' ') ||
		singleLine.endsWith(' ');
	return needsSpace ? `${fence} ${singleLine} ${fence}` : `${fence}${singleLine}${fence}`;
}

/**
 * Formats a 1-based line snippet for a `SourceSpan` in `input` by enclosing the pertinent span
 * inline with `‼️...‼️` markers.
 */
export function formatSourceCaretSnippet(input: string, span: SourceSpan): string {
	const lines = input.split(/\r\n|\r|\n/);
	const lineIdx = Math.max(0, Math.min(lines.length - 1, span.startLine - 1));
	const displayLine = (lines[lineIdx] ?? '').replace(/\t/g, ' ');
	const colZeroBased = Math.max(0, Math.min(displayLine.length, span.startColumn - 1));
	const highlightLen = Math.min(
		Math.max(0, span.endOffset - span.startOffset),
		Math.max(0, displayLine.length - colZeroBased),
	);
	return `${span.startLine} | ${displayLine.slice(0, colZeroBased)}‼️${displayLine.slice(colZeroBased, colZeroBased + highlightLen)}‼️${displayLine.slice(colZeroBased + highlightLen)}`;
}

export function describeEpistemicState(state: EpistemicStateKeyword, negated: boolean): string {
	const table: Record<EpistemicStateKeyword, readonly [string, string]> = {
		missing: [
			'has no value or only empty values (`null`, `""`, or `[]`)',
			'has at least one non-empty value',
		],
		present: [
			'has at least one non-empty value',
			'has no value or only empty values (`null`, `""`, or `[]`)',
		],
		null: [
			'is explicitly set to an empty value (`null`, `""`, or `[]`)',
			'is absent or has a non-empty value',
		],
		valid: [
			'has a value that can be read cleanly as its expected type',
			'is missing, empty, or could not be read as its expected type',
		],
		invalid: [
			'has a value that could not be read as its expected type',
			'is missing, empty, or can be read cleanly as its expected type',
		],
	};
	return table[state][negated ? 1 : 0];
}
