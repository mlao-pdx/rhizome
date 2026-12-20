import {
	isSingleTildeFramedCandidate,
	parseStaticUncertainLiteral,
	type StaticUncertainParseResult,
} from '../uncertain/static-uncertain-parser';
import { isUncertainSpec, type UncertainSpec } from '../uncertain/uncertain-spec';
import type { ObsidianPropertyType, TypedPropertyValue } from './types';

export { isSingleTildeFramedCandidate, isUncertainSpec, parseStaticUncertainLiteral };

/**
 * Assesses the Rung-2/Rung-3 `ObsidianPropertyType` family contributed by a valid static
 * single-tilde `~...~` string:
 * - `UncertainNumber` (`~8, 12, 20~`, `~2%, 5%~`) yields `'number'`
 * - `UncertainBoolean` (`~75%~`) yields `'checkbox'`
 * - `date`-grain `UncertainTemporal` yields `'date'`
 * - `datetime`-grain `UncertainTemporal` yields `'datetime'`
 * - `duration` `~...~` yields `'text'` (coerced on demand in duration/temporal expressions)
 * - Non-uncertain or malformed string yields `null`
 */
export function assessStaticUncertainPropertyType(
	raw: string,
	timeZone = 'UTC',
): ObsidianPropertyType | null {
	const trimmed = raw.trim();
	if (!isSingleTildeFramedCandidate(trimmed)) {
		return null;
	}
	const parsed = parseStaticUncertainLiteral(trimmed, { timeZone });
	if (!parsed.ok) {
		return null;
	}
	switch (parsed.spec.domain) {
		case 'number':
			return 'number';
		case 'boolean':
			return 'checkbox';
		case 'date':
			return 'date';
		case 'datetime':
			return 'datetime';
		case 'duration':
			return 'text';
	}
}

function invalidUncertainForType(
	raw: string,
	expectedType: ObsidianPropertyType,
	parsed: Extract<StaticUncertainParseResult, { ok: false }>,
): TypedPropertyValue {
	const reason =
		parsed.code === 'RELATIVE_TEMPORAL_NOT_ALLOWED'
			? 'RELATIVE_IN_STORED_PROPERTY'
			: (expectedType === 'date' || expectedType === 'datetime') &&
				  parsed.code === 'ORDERING_VIOLATION'
				? 'REVERSED_DATE_RANGE'
				: 'INVALID_VALUE';
	return {
		kind: 'invalid',
		raw,
		expectedType,
		reason,
		hint: parsed.hint,
	};
}

function checkSpecDomainForPropertyType(
	spec: UncertainSpec,
	raw: string,
	propType: ObsidianPropertyType,
	explicitTextType: boolean,
): TypedPropertyValue {
	switch (propType) {
		case 'number':
			return spec.domain === 'number'
				? { kind: 'uncertain', spec, raw }
				: {
						kind: 'invalid',
						raw,
						expectedType: 'number',
						reason: 'INVALID_VALUE',
						hint: 'Use numeric bounds (e.g., ~8, 12, 20~) for a number property.',
					};
		case 'checkbox':
			return spec.domain === 'boolean'
				? { kind: 'uncertain', spec, raw }
				: {
						kind: 'invalid',
						raw,
						expectedType: 'checkbox',
						reason: 'INVALID_VALUE',
						hint: "Use a single percentage event '~75%~' or true/false for a checkbox property.",
					};
		case 'date':
		case 'datetime':
			return spec.domain === 'date' || spec.domain === 'datetime'
				? { kind: 'uncertain', spec, raw }
				: {
						kind: 'invalid',
						raw,
						expectedType: propType,
						reason: 'INVALID_VALUE',
						hint: 'Use ISO date bounds (e.g., ~2027-03-01, 2027-03-15~) for a date property.',
					};
		case 'text':
		case 'multitext':
			return explicitTextType
				? { kind: 'text', value: raw }
				: { kind: 'uncertain', spec, raw };
	}
}

/**
 * Attempts to coerce a static `~...~` candidate string (or pre-parsed `UncertainSpec`) under
 * `propType`. Returns `null` when `val` is not a tilde-framed candidate so standard scalar
 * coercion runs unchanged.
 */
export function tryCoerceUncertainPropertyValue(
	val: unknown,
	propType: ObsidianPropertyType,
	timeZone: string,
	options?: {
		readonly allowUncertain?: boolean;
		readonly explicitTextType?: boolean;
	},
): TypedPropertyValue | null {
	if (options?.allowUncertain === false) {
		if (isUncertainSpec(val)) {
			return { kind: 'text', value: '' };
		}
		return null;
	}

	if (isUncertainSpec(val)) {
		return checkSpecDomainForPropertyType(
			val,
			'',
			propType,
			options?.explicitTextType === true,
		);
	}

	if (typeof val !== 'string') {
		return null;
	}
	const trimmed = val.trim();
	if (!trimmed.startsWith('~')) {
		return null;
	}

	if (isSingleTildeFramedCandidate(trimmed)) {
		const parsed = parseStaticUncertainLiteral(trimmed, { timeZone });
		if (parsed.ok) {
			return checkSpecDomainForPropertyType(
				parsed.spec,
				val,
				propType,
				options?.explicitTextType === true,
			);
		}
		if (propType === 'text' || propType === 'multitext') {
			return { kind: 'text', value: val };
		}
		return invalidUncertainForType(val, propType, parsed);
	}

	// Non-candidate starting with '~' (e.g., `~~strike~~` or `~approx`):
	// stays plain text on text/multitext, and flags invalid on typed keys via normal or tilde hint.
	if (propType === 'text' || propType === 'multitext') {
		return null;
	}
	if (trimmed.length >= 2 && trimmed.endsWith('~')) {
		const parsed = parseStaticUncertainLiteral(trimmed, { timeZone });
		if (!parsed.ok) {
			return invalidUncertainForType(val, propType, parsed);
		}
	}
	return null;
}
