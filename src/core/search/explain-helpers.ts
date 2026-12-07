import { Temporal } from '@js-temporal/polyfill';
import { encodeDoubleQuoted, formatRhsOperandDisplay } from './linter';
import { resolveQueryPropertyType } from './property-coercion';
import {
	isVirtualFileKey,
	type DateGrain,
	type DateInterval,
	type GraphTargetAST,
	type HopBounds,
	type ObsidianPropertyType,
	type PropertyOperator,
	type PropertyTypeRegistry,
	type SearchAST,
	type SourceSpan,
} from './types';
import { formatSubjectDisplay } from './validator';

export { encodeDoubleQuoted, formatRhsOperandDisplay };

export type PropertyTypeOrigin = 'virtual' | 'configured' | 'default';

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
 * Resolves a lowercased property key to its `ObsidianPropertyType` and origin classification.
 */
export function resolvePropertyTypeWithOrigin(
	lowerKey: string,
	registry: Readonly<PropertyTypeRegistry>,
): ResolvedPropertyTypeInfo {
	if (isVirtualFileKey(lowerKey)) {
		return {
			type: resolveQueryPropertyType(lowerKey, registry),
			origin: 'virtual',
			originLabel: 'virtual (file.*)',
		};
	}
	if (Object.prototype.hasOwnProperty.call(registry, lowerKey)) {
		const configured = registry[lowerKey];
		if (configured !== undefined) {
			return {
				type: configured,
				origin: 'configured',
				originLabel: 'configured',
			};
		}
	}
	return {
		type: 'text',
		origin: 'default',
		originLabel: "default fallback ('text')",
	};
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
		const localIso = zdt.toString({ timeZoneName: 'never' });
		return { utcIso, localFormatted: `${localIso} (${timeZone})` };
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
			const ms = String(zdt.millisecond).padStart(3, '0');
			return `\`${y}-${m}-${d} ${hh}:${mm}:${ss}.${ms}\` (\`${timeZone}\`)`;
		}
		if (zdt.second !== 0) {
			return `\`${y}-${m}-${d} ${hh}:${mm}:${ss}\` (\`${timeZone}\`)`;
		}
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
	let startLocal = startFormatted.localFormatted;
	let endLocal = endFormatted.localFormatted;
	const tzSuffix = ` (${timeZone})`;
	if (startLocal.endsWith(tzSuffix) && endLocal.endsWith(tzSuffix)) {
		startLocal = startLocal.slice(0, -tzSuffix.length);
		endLocal = endLocal.slice(0, -tzSuffix.length);
	}
	const localWindow = `[${startLocal}, ${endLocal}) in ${timeZone}`;

	const startReadable = formatReadableLocalMoment(interval.start, timeZone);
	const endReadable = formatReadableLocalMoment(interval.end, timeZone);
	const rawCode = formatInlineCode(interval.raw);

	let inequality: string;
	let description: string;
	let plainEnglish: string;
	switch (operator) {
		case ':':
		case '=':
		case '==':
			inequality = 'D.start >= Q.start && D.end <= Q.end';
			description = 'note interval D is contained within query window Q';
			plainEnglish =
				interval.grain === 'ms'
					? `is exactly ${startReadable}`
					: `falls within ${startReadable} to ${endReadable} (${interval.grain} window for ${rawCode})`;
			break;
		case '!=':
			inequality = 'D.start < Q.start || D.end > Q.end';
			description = 'note interval D is not contained within query window Q';
			plainEnglish = `is outside ${startReadable} to ${endReadable} (${interval.grain} window for ${rawCode})`;
			break;
		case '<':
			inequality = 'D.end <= Q.start';
			description = 'note interval D ends at or before query window start Q.start';
			plainEnglish = `is before ${startReadable} (start of ${rawCode})`;
			break;
		case '<=':
			inequality = 'D.end <= Q.end';
			description = 'note interval D ends at or before query window end Q.end';
			plainEnglish = `ends at or before ${endReadable} (end of ${rawCode})`;
			break;
		case '>':
			inequality = 'D.start >= Q.end';
			description = 'note interval D starts at or after query window end Q.end';
			plainEnglish = `is on or after ${endReadable} (end of ${rawCode})`;
			break;
		case '>=':
			inequality = 'D.start >= Q.start';
			description = 'note interval D starts at or after query window start Q.start';
			plainEnglish = `is on or after ${startReadable} (start of ${rawCode})`;
			break;
		default:
			inequality = 'D overlaps Q';
			description = 'interval comparison';
			plainEnglish = `matches ${rawCode}`;
			break;
	}

	return {
		grain: interval.grain,
		utcWindow,
		localWindow,
		inequality,
		description,
		plainEnglish,
	};
}

/**
 * Constructs a zero-network `regex101.com` deep link for an ECMAScript regular expression.
 */
export function buildRegex101Url(pattern: string, flags: string): string {
	return `https://regex101.com/?flavor=javascript&regex=${encodeURIComponent(pattern)}&flags=${encodeURIComponent(flags)}`;
}

export function formatGraphTargetDisplay(target: GraphTargetAST): string {
	switch (target.kind) {
		case 'this_ref':
		case 'query_ref':
			return target.raw;
		case 'subquery': {
			const inner = extractAstSlice('', target.ast);
			return inner.length > 0 ? `{ ${inner} }` : '{}';
		}
	}
}

/**
 * Formats a human-readable hop-bound phrase for query explain callouts.
 */
export function describeHopBounds(hops: HopBounds): string {
	if (hops.unbounded) {
		if (hops.minHops === 0) {
			return `in 0 or more hops (reflexive self-match or cycle-free simple path, up to ${hops.maxHops} hops)`;
		}
		if (hops.minHops === 1) {
			return `in 1 or more hops (cycle-free simple path, up to ${hops.maxHops} hops)`;
		}
		return `in ${hops.minHops} or more hops (cycle-free simple path, up to ${hops.maxHops} hops)`;
	}
	if (hops.minHops === 1 && hops.maxHops === 1) {
		return 'in 1 hop';
	}
	if (hops.minHops === 0) {
		return `in 0 to ${hops.maxHops} hops (reflexive self-match or cycle-free simple path)`;
	}
	if (hops.minHops === hops.maxHops) {
		return `in ${hops.minHops} hops (cycle-free simple path)`;
	}
	return `in ${hops.minHops} to ${hops.maxHops} hops (cycle-free simple path)`;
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
 * Extracts the exact authored substring of `input` covered by `node.span`,
 * falling back to reconstructed syntax when `span` is absent or out of bounds.
 */
export function extractAstSlice(input: string, node: SearchAST): string {
	if (node.type === 'MATCH_ALL') {
		return input.trim();
	}
	if (
		node.span &&
		node.span.startOffset >= 0 &&
		node.span.endOffset >= node.span.startOffset &&
		node.span.endOffset <= input.length
	) {
		return input.slice(node.span.startOffset, node.span.endOffset);
	}
	switch (node.type) {
		case 'TAG_FILTER':
			return node.rawTag;
		case 'SEARCH_PROSE': {
			const args = node.items.map((it) => it.raw);
			if (node.near !== null) args.push(`near: ${node.near}`);
			if (node.fuzzy > 0) args.push(`fuzzy: ${node.fuzzy}`);
			return `search(${args.join(', ')})`;
		}
		case 'PREDICATE': {
			if (node.predicate.kind === 'bare') {
				return formatSubjectDisplay(node.predicate.subject);
			}
			if (node.predicate.kind === 'epistemic') {
				const s = formatSubjectDisplay(node.predicate.subject);
				return `${s} is ${node.predicate.negated ? 'not ' : ''}${node.predicate.state}`;
			}
			return `${formatRhsOperandDisplay(node.predicate.lhs)} ${node.predicate.operator} ${formatRhsOperandDisplay(node.predicate.rhs)}`;
		}
		case 'COLLECTION_BLOCK': {
			const inner = extractAstSlice('', node.filter);
			return inner ? `${node.collection} { ${inner} }` : `${node.collection} {}`;
		}
		case 'SCOPE_GRAPH_FILTER':
			return `${node.scope} ${node.hops.raw} ${formatGraphTargetDisplay(node.target)}`;
		case 'PROPERTY_GRAPH_FILTER': {
			const sel =
				node.selector.kind === 'key'
					? `.${node.selector.rawKey}`
					: `.(${node.selector.rawClassifier})`;
			return `${sel} ${node.hops.raw} ${formatGraphTargetDisplay(node.target)}`;
		}
		case 'NOT':
			return `not ${extractAstSlice(input, node.child)}`;
		case 'LOGICAL': {
			const joiner = node.operator === 'OR' ? ' or ' : node.implicit ? ' ' : ' and ';
			const inner = node.children.map((c) => extractAstSlice(input, c)).join(joiner);
			return node.parenthesized ? `(${inner})` : inner;
		}
	}
}

/**
 * Formats a 1-based line snippet for a `SourceSpan` in `input` by enclosing the pertinent span
 * inline with `‼️...‼️` markers.
 */
export function formatSourceCaretSnippet(input: string, span: SourceSpan): string {
	const lines = input.split(/\r\n|\r|\n/);
	const lineIdx = Math.max(0, Math.min(lines.length - 1, span.startLine - 1));
	const rawLine = lines[lineIdx] ?? '';
	const displayLine = rawLine.replace(/\t/g, ' ');
	const linePrefix = `${span.startLine} | `;
	const colZeroBased = Math.max(0, Math.min(displayLine.length, span.startColumn - 1));
	const rawSpanLen = Math.max(0, span.endOffset - span.startOffset);
	const highlightLen = Math.min(rawSpanLen, Math.max(0, displayLine.length - colZeroBased));
	const before = displayLine.slice(0, colZeroBased);
	const highlighted = displayLine.slice(colZeroBased, colZeroBased + highlightLen);
	const after = displayLine.slice(colZeroBased + highlightLen);
	return `${linePrefix}${before}‼️${highlighted}‼️${after}`;
}
