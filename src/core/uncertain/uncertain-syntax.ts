export type UncertainParseFailureCode =
	| 'CONSECUTIVE_TILDES'
	| 'UNCLOSED_TILDE'
	| 'INNER_TILDE'
	| 'INVALID_SYNTAX'
	| 'BARE_NON_PERCENT_SINGLE'
	| 'PERCENT_OUT_OF_RANGE'
	| 'MIXED_PERCENT_NUMBER'
	| 'MIXED_DOMAINS'
	| 'RELATIVE_TEMPORAL_NOT_ALLOWED'
	| 'ORDERING_VIOLATION';

export interface UncertainParseFailure {
	readonly ok: false;
	readonly code: UncertainParseFailureCode;
	readonly message: string;
	readonly hint: string | null;
}

export interface SplitUncertainStructure {
	readonly minRaw: string | null;
	readonly lowRaw: string;
	readonly likelyRaw: string | null;
	readonly highRaw: string;
	readonly maxRaw: string | null;
	readonly arity: 1 | 2 | 3;
}

/**
 * Quick outer delimiter check for static single-tilde `~...~` strings:
 * - Single line, length `>= 4`
 * - Starts and ends with `~`, never starting or ending with `~~`
 * - Zero inner `~`, `\r`, `\n`, `}}`, or `%}`
 */
export function isSingleTildeFramedCandidate(raw: string): boolean {
	if (raw.length < 4 || raw.charCodeAt(0) !== 126 || raw.charCodeAt(raw.length - 1) !== 126) {
		return false;
	}
	if (raw.charCodeAt(1) === 126 || raw.charCodeAt(raw.length - 2) === 126) {
		return false;
	}
	for (let i = 1; i < raw.length - 1; i++) {
		const ch = raw.charCodeAt(i);
		if (ch === 126 || ch === 10 || ch === 13) return false;
		if (ch === 125 && i > 1) {
			const prev = raw.charCodeAt(i - 1);
			if (prev === 125 || prev === 37) return false;
		}
	}
	return true;
}

function splitTopLevelChar(input: string, sep: ',' | '|'): string[] {
	const out: string[] = [];
	let depthParen = 0;
	let depthBracket = 0;
	let inQuote: '"' | "'" | null = null;
	let segStart = 0;

	for (let i = 0; i < input.length; i++) {
		const c = input[i]!;
		if (inQuote) {
			if (c === '\\') {
				i++;
				continue;
			}
			if (c === inQuote) inQuote = null;
			continue;
		}
		if (c === '"' || c === "'") {
			inQuote = c;
			continue;
		}
		if (c === '(') depthParen++;
		else if (c === ')') depthParen = Math.max(0, depthParen - 1);
		else if (c === '[') depthBracket++;
		else if (c === ']') depthBracket = Math.max(0, depthBracket - 1);
		else if (c === sep && depthParen === 0 && depthBracket === 0) {
			out.push(input.slice(segStart, i));
			segStart = i + 1;
		}
	}
	out.push(input.slice(segStart));
	return out;
}

/**
 * Splits the interior of `~...~` (respecting `(...)` and `[...]` nesting for expression contexts)
 * into `{ minRaw, lowRaw, likelyRaw, highRaw, maxRaw, arity }`.
 */
export function splitUncertainInterior(
	interior: string,
): { readonly ok: true; readonly structure: SplitUncertainStructure } | UncertainParseFailure {
	if (interior.trim().length === 0) {
		return {
			ok: false,
			code: 'INVALID_SYNTAX',
			message: "Empty uncertain literal '~~' is not valid.",
			hint: "Use single outer tildes '~low, high~' for uncertain ranges.",
		};
	}

	const commaParts = splitTopLevelChar(interior, ',');
	if (commaParts.length === 1) {
		const single = commaParts[0]!.trim();
		if (splitTopLevelChar(single, '|').length > 1) {
			return {
				ok: false,
				code: 'INVALID_SYNTAX',
				message: `Uncertain range '~${interior}~' is missing a comma between low and high bounds.`,
				hint: "Write '~min|low, high|max~' with a comma separating low and high.",
			};
		}
		return {
			ok: true,
			structure: {
				minRaw: null,
				lowRaw: single,
				likelyRaw: null,
				highRaw: single,
				maxRaw: null,
				arity: 1,
			},
		};
	}

	if (commaParts.length > 3) {
		return {
			ok: false,
			code: 'INVALID_SYNTAX',
			message: `Uncertain range '~${interior}~' has ${String(commaParts.length)} comma-separated items; expected 2 ('~low, high~') or 3 ('~low, likely, high~').`,
			hint: "Write '~low, high~' or '~low, likely, high~'.",
		};
	}

	const firstPipes = splitTopLevelChar(commaParts[0]!, '|');
	const lastPipes = splitTopLevelChar(commaParts[commaParts.length - 1]!, '|');
	if (firstPipes.length > 2 || lastPipes.length > 2) {
		return {
			ok: false,
			code: 'INVALID_SYNTAX',
			message: `Too many '|' wall separators in '~${interior}~'.`,
			hint: "At most one lower wall 'min|' and one upper wall '|max' may be specified.",
		};
	}
	if (commaParts.length === 3 && splitTopLevelChar(commaParts[1]!, '|').length > 1) {
		return {
			ok: false,
			code: 'INVALID_SYNTAX',
			message: `Wall separator '|' is not allowed on the middle likely value in '~${interior}~'.`,
			hint: "Place walls only on the outer bounds: '~min|low, likely, high|max~'.",
		};
	}

	const minRaw = firstPipes.length === 2 ? firstPipes[0]!.trim() : null;
	const lowRaw = (firstPipes.length === 2 ? firstPipes[1]! : firstPipes[0]!).trim();
	const likelyRaw = commaParts.length === 3 ? commaParts[1]!.trim() : null;
	const highRaw = lastPipes[0]!.trim();
	const maxRaw = lastPipes.length === 2 ? lastPipes[1]!.trim() : null;

	if (
		!lowRaw ||
		!highRaw ||
		(minRaw !== null && !minRaw) ||
		(maxRaw !== null && !maxRaw) ||
		(likelyRaw !== null && !likelyRaw)
	) {
		return {
			ok: false,
			code: 'INVALID_SYNTAX',
			message: `Missing endpoint value in '~${interior}~'.`,
			hint: "Provide values for every bound in '~low, high~' or '~low, likely, high~'.",
		};
	}

	return {
		ok: true,
		structure: {
			minRaw,
			lowRaw,
			likelyRaw,
			highRaw,
			maxRaw,
			arity: commaParts.length === 3 ? 3 : 2,
		},
	};
}

export function validateUncertainOrdering(
	minVal: number | null,
	lowVal: number,
	likelyVal: number | null,
	highVal: number,
	maxVal: number | null,
	rawLabel: string,
): UncertainParseFailure | null {
	if (!(lowVal < highVal)) {
		return {
			ok: false,
			code: 'ORDERING_VIOLATION',
			message: `Low bound must be strictly less than high bound in '${rawLabel}'.`,
			hint:
				lowVal > highVal
					? 'Order uncertain bounds from smallest to largest (low < high).'
					: 'Low and high bounds cannot be equal; write a deterministic value if there is no spread.',
		};
	}
	if (likelyVal !== null && (likelyVal < lowVal || likelyVal > highVal)) {
		return {
			ok: false,
			code: 'ORDERING_VIOLATION',
			message: `Likely mode in '${rawLabel}' must lie between low and high ('low <= likely <= high').`,
			hint: 'Place the most likely value between the 5th-percentile low and 95th-percentile high.',
		};
	}
	if (minVal !== null && minVal > lowVal) {
		return {
			ok: false,
			code: 'ORDERING_VIOLATION',
			message: `Minimum wall in '${rawLabel}' cannot exceed the low bound ('min <= low').`,
			hint: "Ensure 'min|' is less than or equal to 'low'.",
		};
	}
	if (maxVal !== null && maxVal < highVal) {
		return {
			ok: false,
			code: 'ORDERING_VIOLATION',
			message: `Maximum wall in '${rawLabel}' cannot be less than the high bound ('high <= max').`,
			hint: "Ensure '|max' is greater than or equal to 'high'.",
		};
	}
	return null;
}
