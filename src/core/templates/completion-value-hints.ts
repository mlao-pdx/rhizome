import type { ArgListConstructSpec } from './completion-arglist-slots';
import type { LanguageCompletionCandidate, LanguageCompletionResult } from './completion-engine';

export interface CompletionValueHint {
	readonly label: string;
	readonly insertValue: string;
	readonly cursorOffsetInValue?: number | undefined;
	readonly detail: string;
	readonly icon: string;
}

const STRING_HINT: CompletionValueHint = Object.freeze({
	label: '""',
	insertValue: '""',
	cursorOffsetInValue: 1,
	detail: 'Text string',
	icon: 'quote',
});

const EXPR_PATH_HINT: CompletionValueHint = Object.freeze({
	label: '.',
	insertValue: '.',
	detail: 'Property or expression (e.g. .words)',
	icon: 'box',
});

function intHint(val: string, detail = 'Integer'): CompletionValueHint {
	return Object.freeze({ label: val, insertValue: val, detail, icon: 'hash' });
}

function numHint(val: string, detail = 'Number'): CompletionValueHint {
	return Object.freeze({ label: val, insertValue: val, detail, icon: 'hash' });
}

const DATE_HINTS: readonly CompletionValueHint[] = Object.freeze([
	Object.freeze({
		label: '@today',
		insertValue: '@today',
		detail: 'Date expression (e.g. @today or 2026-12-30)',
		icon: 'calendar',
	}),
	Object.freeze({
		label: '@now',
		insertValue: '@now',
		detail: 'Current timestamp',
		icon: 'clock',
	}),
]);

const DATETIME_HINTS: readonly CompletionValueHint[] = Object.freeze([
	Object.freeze({
		label: '@now',
		insertValue: '@now',
		detail: 'Datetime expression (e.g. @now or 2026-12-30T09:00)',
		icon: 'clock',
	}),
	Object.freeze({
		label: '@today',
		insertValue: '@today',
		detail: 'Start of current day',
		icon: 'calendar',
	}),
]);

const TZ_HINTS: readonly CompletionValueHint[] = Object.freeze([
	Object.freeze({
		label: '@tz',
		insertValue: '@tz',
		detail: 'IANA time zone (e.g. @tz or "America/New_York")',
		icon: 'globe',
	}),
	Object.freeze({
		label: '"UTC"',
		insertValue: '"UTC"',
		detail: 'UTC time zone string',
		icon: 'globe',
	}),
]);

const NAMED_OPTION_HINTS: Readonly<Record<string, readonly CompletionValueHint[]>> = Object.freeze(
	Object.assign(Object.create(null) as Record<string, readonly CompletionValueHint[]>, {
		// Text / string options
		title: Object.freeze([STRING_HINT]),
		currency: Object.freeze([
			Object.freeze({
				label: '"USD"',
				insertValue: '"USD"',
				cursorOffsetInValue: 4,
				detail: 'ISO 4217 currency code text',
				icon: 'quote',
			}),
			STRING_HINT,
		]),
		ellipsis: Object.freeze([STRING_HINT]),
		subpath: Object.freeze([STRING_HINT]),
		alt: Object.freeze([STRING_HINT]),
		marker: Object.freeze([STRING_HINT]),
		text: Object.freeze([STRING_HINT]),
		multiline: Object.freeze([STRING_HINT]),
		nbsp: Object.freeze([
			Object.freeze({
				label: 'true',
				insertValue: 'true',
				detail: 'Boolean or nbsp rule array',
				icon: 'check',
			}),
			Object.freeze({
				label: 'false',
				insertValue: 'false',
				detail: 'Disable non-breaking space rules',
				icon: 'check',
			}),
		]),
		// Integer & number options
		top: Object.freeze([intHint('5', 'Integer count of top drivers')]),
		size: Object.freeze([numHint('16', 'Number size in px (or "widthxheight" on embed)')]),
		min: Object.freeze([numHint('0', 'Minimum bound (number, date, or duration)')]),
		max: Object.freeze([numHint('100', 'Maximum bound (number, date, or duration)')]),
		page: Object.freeze([intHint('1', 'Integer PDF page number')]),
		level: Object.freeze([intHint('2', 'Integer heading level (1-6)')]),
		number: Object.freeze([numHint('0', 'Numeric default value')]),
		early: Object.freeze([numHint('50%', 'Percentage share')]),
		late: Object.freeze([numHint('50%', 'Percentage share')]),
		both: Object.freeze([numHint('0%', 'Percentage share')]),
		// Boolean prompt option
		checkbox: Object.freeze([
			Object.freeze({
				label: 'false',
				insertValue: 'false',
				detail: 'Boolean default',
				icon: 'check',
			}),
			Object.freeze({
				label: 'true',
				insertValue: 'true',
				detail: 'Boolean default',
				icon: 'check',
			}),
		]),
		// Temporal & timezone options
		cutoff: DATE_HINTS,
		date: DATE_HINTS,
		datetime: DATETIME_HINTS,
		tz: TZ_HINTS,
		// Field / expression options
		x: Object.freeze([EXPR_PATH_HINT]),
		y: Object.freeze([EXPR_PATH_HINT]),
		target: Object.freeze([EXPR_PATH_HINT, numHint('0', 'Numeric or date target threshold')]),
		versus: Object.freeze([EXPR_PATH_HINT]),
		by: Object.freeze([EXPR_PATH_HINT]),
		roots: Object.freeze([EXPR_PATH_HINT]),
		id: Object.freeze([EXPR_PATH_HINT]),
		value: Object.freeze([EXPR_PATH_HINT]),
		empty: Object.freeze([
			Object.freeze({
				label: '"—"',
				insertValue: '"—"',
				detail: 'Fallback cell value',
				icon: 'quote',
			}),
			numHint('0', 'Numeric fallback cell value'),
		]),
		sum: Object.freeze([EXPR_PATH_HINT]),
		avg: Object.freeze([EXPR_PATH_HINT]),
		count: Object.freeze([EXPR_PATH_HINT]),
		left: Object.freeze([EXPR_PATH_HINT]),
		center: Object.freeze([EXPR_PATH_HINT]),
		right: Object.freeze([EXPR_PATH_HINT]),
	}),
);

const POSITIONAL_FILTER_SLOT0_HINTS: Readonly<Record<string, readonly CompletionValueHint[]>> =
	Object.freeze(
		Object.assign(Object.create(null) as Record<string, readonly CompletionValueHint[]>, {
			round: Object.freeze([intHint('1', 'Integer decimal places')]),
			slice: Object.freeze([intHint('0', 'Integer start index')]),
			flatten: Object.freeze([intHint('1', 'Integer flatten depth')]),
			spawn: Object.freeze([intHint('10', 'Integer independent sample count')]),
			draw: Object.freeze([intHint('1', 'Integer draw count')]),
			number: Object.freeze([intHint('2', 'Integer decimal places')]),
			truncate: Object.freeze([intHint('100', 'Integer max length')]),
			append: Object.freeze([STRING_HINT]),
			prepend: Object.freeze([STRING_HINT]),
			split: Object.freeze([STRING_HINT]),
			join: Object.freeze([
				Object.freeze({
					label: '", "',
					insertValue: '", "',
					detail: 'Text separator',
					icon: 'quote',
				}),
			]),
			replace: Object.freeze([STRING_HINT]),
			remove: Object.freeze([STRING_HINT]),
			sentence: Object.freeze([STRING_HINT]),
			duration: Object.freeze([STRING_HINT]),
			wikilink: Object.freeze([STRING_HINT]),
			targets: Object.freeze([STRING_HINT]),
			where: Object.freeze([EXPR_PATH_HINT]),
			reject: Object.freeze([EXPR_PATH_HINT]),
			has: Object.freeze([EXPR_PATH_HINT]),
			map: Object.freeze([EXPR_PATH_HINT]),
			pick: Object.freeze([EXPR_PATH_HINT]),
			group: Object.freeze([EXPR_PATH_HINT]),
			pivot: Object.freeze([EXPR_PATH_HINT]),
			sort: Object.freeze([EXPR_PATH_HINT]),
			unique: Object.freeze([EXPR_PATH_HINT]),
			sum: Object.freeze([EXPR_PATH_HINT]),
			avg: Object.freeze([EXPR_PATH_HINT]),
			min: Object.freeze([EXPR_PATH_HINT]),
			max: Object.freeze([EXPR_PATH_HINT]),
			estimate: Object.freeze([EXPR_PATH_HINT]),
			choose: Object.freeze([EXPR_PATH_HINT]),
			concat: Object.freeze([EXPR_PATH_HINT]),
			lookup: Object.freeze([EXPR_PATH_HINT]),
			tree: Object.freeze([EXPR_PATH_HINT]),
			inside: Object.freeze([EXPR_PATH_HINT]),
			encloses: Object.freeze([EXPR_PATH_HINT]),
			default: Object.freeze([STRING_HINT, numHint('0', 'Fallback number')]),
		}),
	);

/**
 * Builds starter-value / type-reminder candidates right after an open-ended `:` when the value slot is empty.
 */
export function buildOpenEndedValueHintResult(
	namedKey: string | null,
	positionalIndex: number,
	valSlice: string,
	spec: ArgListConstructSpec,
): LanguageCompletionResult | null {
	if (valSlice.trim().length > 0) return null;
	const hints =
		namedKey !== null
			? NAMED_OPTION_HINTS[namedKey]
			: spec.kind === 'filter' && positionalIndex === 0
				? POSITIONAL_FILTER_SLOT0_HINTS[spec.meta.name]
				: undefined;
	if (!hints || hints.length === 0) return null;

	const needsSpace = valSlice.length === 0;
	const lead = needsSpace ? ' ' : '';
	const candidates: LanguageCompletionCandidate[] = hints.map((h, idx) => {
		const insertText = `${lead}${h.insertValue}`;
		const cursorOffsetInInsert =
			h.cursorOffsetInValue !== undefined
				? h.cursorOffsetInValue + lead.length
				: insertText.length;
		return {
			label: h.label,
			detail: h.detail,
			categoryBadge: 'Type hint',
			icon: h.icon,
			insertText,
			cursorOffsetInInsert,
			sortOrder: idx,
		};
	});

	return {
		slotKind: 'arg-enum-value',
		triggerFrom: spec.cursorDocOffset,
		triggerTo: spec.cursorDocOffset,
		replaceFrom: spec.cursorDocOffset,
		replaceTo: spec.cursorDocOffset,
		query: '',
		candidates,
	};
}
