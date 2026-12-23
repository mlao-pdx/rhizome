import { parseStaticUncertainLiteral, splitUncertainInterior } from '@core/uncertain';
import { LiquidError, Tokenizer, TypeGuards, type ValueToken } from 'liquidjs';
import {
	PERCENT_TOKEN_SYMBOL,
	UncertainLiteralExpression,
	UncertainLiteralToken,
} from './uncertain-liquid-tokens';

function throwSpanError(
	tokenizer: Tokenizer,
	begin: number,
	end: number,
	message: string,
	hint: string | null,
): never {
	const err = tokenizer.error(message, begin) as Error & {
		hint?: string;
		token?: { begin?: number; end?: number };
	};
	if (err.token) {
		err.token.begin = begin;
		err.token.end = Math.max(begin + 1, end);
	}
	if (hint) err.hint = hint;
	throw err;
}

function tokenIsPercentLiteral(tok: ValueToken): boolean {
	if ((tok as unknown as Record<PropertyKey, unknown>)[PERCENT_TOKEN_SYMBOL] === true) {
		return true;
	}
	const txt = tok.getText().trim();
	return /^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?%$/.test(txt);
}

function parseSubEndpointToken(
	rawSub: string,
	subBegin: number,
	parentTokenizer: Tokenizer,
): ValueToken {
	const subTok = new Tokenizer(rawSub, {}, parentTokenizer.file);
	let val: ValueToken;
	try {
		val = subTok.readFilteredValue();
		subTok.skipBlank();
		if (!subTok.end()) {
			throwSpanError(
				parentTokenizer,
				subBegin + subTok.p,
				subBegin + rawSub.length,
				`Unexpected syntax '${rawSub.slice(subTok.p).trim()}' in uncertain endpoint '${rawSub}'.`,
				'Wrap arithmetic endpoint expressions in parentheses, such as ~(@today + 7d), (@today + 14d)~.',
			);
		}
	} catch (err: unknown) {
		if (LiquidError.is(err)) {
			const t = err.token as { begin?: number; end?: number } | undefined;
			const b = subBegin + (typeof t?.begin === 'number' ? t.begin : 0);
			const e = subBegin + (typeof t?.end === 'number' ? t.end : rawSub.length);
			const msg =
				err.originalError instanceof Error ? err.originalError.message : err.message;
			const hint =
				(err as { hint?: string }).hint ??
				(err.originalError as { hint?: string } | undefined)?.hint ??
				null;
			throwSpanError(parentTokenizer, b, e, msg, hint);
		}
		throw err;
	}
	if (val.filters.length > 0) {
		throwSpanError(
			parentTokenizer,
			subBegin,
			subBegin + rawSub.length,
			`Filter pipe '|' is not allowed directly inside uncertain literal endpoint '${rawSub}'.`,
			'Wrap filtered expressions in parentheses: ~(.x | round), (.y | round)~.',
		);
	}
	return val;
}

/**
 * Tokenizes a `~...~` uncertain literal starting at `tokenizer.p` (`tokenizer.peek() === '~'`),
 * enforcing exact span diagnostics (`U01`–`U04`) and Pass-1 constant validation.
 */
export function readUncertainLiteralToken(tokenizer: Tokenizer): UncertainLiteralToken | undefined {
	tokenizer.skipBlank();
	if (tokenizer.peek() !== '~') return undefined;

	const begin = tokenizer.p;
	const input = tokenizer.input;
	if (tokenizer.peek(1) === '~') {
		throwSpanError(
			tokenizer,
			begin,
			begin + 2,
			'Consecutive "~~" tildes are not valid in uncertain ranges.',
			"Use single outer tildes '~low, high~' for uncertain ranges.",
		);
	}

	let scanEnd = input.length;
	for (let i = begin + 1; i < input.length; i++) {
		const ch = input[i]!;
		if (ch === '\n' || ch === '\r') {
			scanEnd = i;
			break;
		}
		if (ch === '}' && (input[i - 1] === '}' || input[i - 1] === '%')) {
			scanEnd = i - 1;
			break;
		}
	}

	let closeIdx = -1;
	for (let i = begin + 1; i < scanEnd; i++) {
		if (input[i] === '~') {
			closeIdx = i;
			break;
		}
	}
	if (closeIdx === -1) {
		throwSpanError(
			tokenizer,
			begin,
			scanEnd,
			`Unclosed uncertain literal '${input.slice(begin, scanEnd)}'.`,
			"Close the uncertain range with a single trailing '~', such as '~10, 20~'.",
		);
	}
	if (closeIdx + 1 < scanEnd && input[closeIdx + 1] === '~') {
		throwSpanError(
			tokenizer,
			closeIdx,
			closeIdx + 2,
			'Consecutive "~~" closing tildes are not valid in uncertain ranges.',
			"Use single outer tildes '~low, high~' for uncertain ranges.",
		);
	}

	const raw = input.slice(begin, closeIdx + 1);
	const interior = input.slice(begin + 1, closeIdx);
	const split = splitUncertainInterior(interior);
	if (!split.ok) {
		throwSpanError(tokenizer, begin, closeIdx + 1, split.message, split.hint);
	}

	const { structure } = split;

	if (structure.arity === 1) {
		const subIdx = interior.indexOf(structure.lowRaw);
		const subOff = begin + 1 + Math.max(0, subIdx);
		const lowTok = parseSubEndpointToken(structure.lowRaw, subOff, tokenizer);
		const isPct = tokenIsPercentLiteral(lowTok);
		if (!isPct) {
			throwSpanError(
				tokenizer,
				begin,
				closeIdx + 1,
				`Single-value uncertain literal '${raw}' requires a percentage ('~42%~') or a range ('~low, high~').`,
				"Write '~42%~' for a percentage probability, or '~low, high~' / '~low, likely, high~' for a 90% calibrated range.",
			);
		}
		const pctMatch = /^([+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)%$/.exec(
			structure.lowRaw,
		);
		if (pctMatch) {
			const v = Number(pctMatch[1]);
			if (!Number.isFinite(v) || v < 0 || v > 100) {
				throwSpanError(
					tokenizer,
					subOff,
					subOff + structure.lowRaw.length,
					`Probability '${structure.lowRaw}' in '${raw}' must be between 0% and 100%.`,
					"Write a percentage between '~0%~' and '~100%~'.",
				);
			}
		}
		tokenizer.p = closeIdx + 1;
		const expr = new UncertainLiteralExpression({
			arity: 1,
			isPercentEvent: true,
			minTok: null,
			lowTok,
			likelyTok: null,
			highTok: lowTok,
			maxTok: null,
			pctFlags: [false, true, false, true, false],
			raw,
		});
		return new UncertainLiteralToken(
			expr,
			[lowTok],
			input,
			begin,
			closeIdx + 1,
			tokenizer.file,
		);
	}

	let cursor = 0;
	const parsePart = (rawPart: string | null): ValueToken | null => {
		if (rawPart === null) return null;
		const idx = interior.indexOf(rawPart, cursor);
		if (idx >= 0) cursor = idx + rawPart.length;
		return parseSubEndpointToken(rawPart, begin + 1 + Math.max(0, idx), tokenizer);
	};

	const minTok = parsePart(structure.minRaw);
	const lowTok = parsePart(structure.lowRaw)!;
	const likelyTok = parsePart(structure.likelyRaw);
	const highTok = parsePart(structure.highRaw)!;
	const maxTok = parsePart(structure.maxRaw);

	const allToks = [minTok, lowTok, likelyTok, highTok, maxTok];
	const innerTokens = allToks.filter((t): t is ValueToken => t !== null);
	const pctFlags = allToks.map((t) => (t ? tokenIsPercentLiteral(t) : false));

	// Reject static string/boolean/null literals at Pass 1
	for (const t of innerTokens) {
		if (TypeGuards.isQuotedToken(t) || TypeGuards.isLiteralToken(t)) {
			throwSpanError(
				tokenizer,
				begin,
				closeIdx + 1,
				`Endpoint '${t.getText().trim()}' in '${raw}' has unsupported type.`,
				'Endpoints in ~...~ must be numbers, percentages, durations, or dates.',
			);
		}
	}

	// If all raw endpoints are static constants (no identifiers/parens/anchors), validate ordering/domains eagerly at Pass 1
	const allStatic = [
		structure.minRaw,
		structure.lowRaw,
		structure.likelyRaw,
		structure.highRaw,
		structure.maxRaw,
	].every(
		(s) =>
			s === null ||
			(s.length > 0 &&
				!s.includes('(') &&
				!s.startsWith('.') &&
				!s.startsWith('@') &&
				!/^[a-zA-Z_]/.test(s)),
	);
	if (allStatic) {
		const staticCheck = parseStaticUncertainLiteral(raw, { timeZone: 'UTC' });
		if (!staticCheck.ok) {
			throwSpanError(tokenizer, begin, closeIdx + 1, staticCheck.message, staticCheck.hint);
		}
	}

	tokenizer.p = closeIdx + 1;
	const expr = new UncertainLiteralExpression({
		arity: structure.arity,
		isPercentEvent: false,
		minTok,
		lowTok,
		likelyTok,
		highTok,
		maxTok,
		pctFlags,
		raw,
	});
	const isPctDist =
		innerTokens.length > 0 && allToks.every((t, idx) => t === null || pctFlags[idx] === true);
	return new UncertainLiteralToken(
		expr,
		innerTokens,
		input,
		begin,
		closeIdx + 1,
		tokenizer.file,
		isPctDist,
	);
}
