import { HIGHLIGHT_CIRCLE_EMOJIS } from '@core/scanner';
import { RHIZOME_TYPOGRAPHY_KEYS } from '@core/search';
import { evalQuotedToken, type Token, TokenKind, TypeGuards, type ValueToken } from 'liquidjs';
import {
	assertAllowedNamedKeys,
	registerFilterPass1Validator,
	type ParsedArgList,
} from './rhizome-arg-parser';
import { ArrayLiteralToken } from './rhizome-array-literal';
import { DurationLiteralToken, IsoDateLiteralToken } from './rhizome-operators';
import { getRangeEvaluationCarrier } from './temporal-range-tokenizer';
import { TYPOGRAPHY_SYSTEM_SCHEMA } from './typography-config';

export const HIGHLIGHT_COLOR_TOKENS = Object.freeze([
	'red',
	'orange',
	'yellow',
	'green',
	'blue',
	'purple',
] as const);

export type HighlightColorToken = (typeof HIGHLIGHT_COLOR_TOKENS)[number];

export const HIGHLIGHT_COLOR_EMOJIS: Readonly<Record<HighlightColorToken, string>> = Object.freeze({
	red: HIGHLIGHT_CIRCLE_EMOJIS[0],
	orange: HIGHLIGHT_CIRCLE_EMOJIS[1],
	yellow: HIGHLIGHT_CIRCLE_EMOJIS[2],
	green: HIGHLIGHT_CIRCLE_EMOJIS[3],
	blue: HIGHLIGHT_CIRCLE_EMOJIS[4],
	purple: HIGHLIGHT_CIRCLE_EMOJIS[5],
});

export const HIGHLIGHT_COLOR_HINT =
	'Use one of the 6 highlight colors: "red" (\u{1F534}), "orange" (\u{1F7E0}), "yellow" (\u{1F7E1}), "green" (\u{1F7E2}), "blue" (\u{1F535}), or "purple" (\u{1F7E3}). Theme tokens such as "--text-accent" apply to \'| icon\', not \'| highlight\'.';

const PARENTHESES_AS_HINT =
	'Wrap the filter pipeline in parentheses to name a projected field, e.g. \'(.status | highlight: color: "green") as Status\'.';
const ALLOWED_HIGHLIGHT_KEYS: ReadonlySet<string> = new Set(['color']);
const ALLOWED_TYPOGRAPHY_KEYS: ReadonlySet<string> = new Set(RHIZOME_TYPOGRAPHY_KEYS);
const STATIC_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

export function normalizeHighlightColorToken(raw: string): HighlightColorToken | null {
	const key = raw.trim().toLowerCase() as HighlightColorToken;
	return Object.prototype.hasOwnProperty.call(HIGHLIGHT_COLOR_EMOJIS, key) ? key : null;
}

function throwWithHint(createErr: (m: string) => Error, message: string, hint: string): never {
	const err = createErr(message) as Error & { hint?: string };
	err.hint = hint;
	throw err;
}

function unwrapGroupedValueToken(tok: ValueToken): Token {
	let cur: Token = tok;
	while (
		cur.kind === TokenKind.FilteredValue &&
		!(cur instanceof ArrayLiteralToken) &&
		getRangeEvaluationCarrier(cur) === undefined &&
		'initial' in cur &&
		'filters' in cur
	) {
		const fv = cur as unknown as {
			readonly filters: readonly unknown[];
			readonly initial: { readonly postfix?: readonly Token[] };
		};
		if (fv.filters.length !== 0 || fv.initial.postfix?.length !== 1) break;
		const inner = fv.initial.postfix[0]!;
		if (inner === cur) break;
		cur = inner;
	}
	return cur;
}

function isStaticLiteralToken(tok: Token): boolean {
	return (
		TypeGuards.isQuotedToken(tok) ||
		TypeGuards.isLiteralToken(tok) ||
		TypeGuards.isRangeToken(tok) ||
		getRangeEvaluationCarrier(tok) !== undefined ||
		tok instanceof ArrayLiteralToken ||
		tok instanceof DurationLiteralToken ||
		tok instanceof IsoDateLiteralToken
	);
}

function assertNoFilterDirectionOrAs(
	args: ParsedArgList,
	filterLabel: string,
	err: (m: string) => Error,
): void {
	for (const pos of args.positional) {
		if (pos.direction !== null) {
			throwWithHint(
				err,
				`Sort direction '${pos.direction}' is not supported in ${filterLabel} (only '| sort' accepts 'asc' / 'desc').`,
				PARENTHESES_AS_HINT,
			);
		}
		if (pos.targetPath !== null) {
			throwWithHint(
				err,
				`Unexpected 'as ${pos.targetPath.raw}' in ${filterLabel}.`,
				PARENTHESES_AS_HINT,
			);
		}
	}
	for (const nam of args.named) {
		if (nam.targetPath !== null) {
			throwWithHint(
				err,
				`Unexpected 'as ${nam.targetPath.raw}' on option '${nam.key}:' in ${filterLabel}.`,
				PARENTHESES_AS_HINT,
			);
		}
	}
}

function validateZeroArgFormattingFilter(
	args: ParsedArgList,
	name: string,
	err: (message: string) => Error,
): void {
	const label = `'| ${name}'`;
	assertNoFilterDirectionOrAs(args, label, err);
	if (args.positional.length > 0 || args.named.length > 0) {
		throwWithHint(err, `${label} takes no arguments.`, `Remove arguments after ${label}.`);
	}
}

function validateHighlightFilterArgs(
	args: ParsedArgList,
	_name: string,
	err: (message: string) => Error,
): void {
	assertNoFilterDirectionOrAs(args, "'| highlight'", err);
	if (args.positional.length > 0) {
		throwWithHint(
			err,
			"'| highlight' takes no positional arguments; pass named option 'color:' (e.g. '\"urgent\" | highlight: color: \"red\"').",
			HIGHLIGHT_COLOR_HINT,
		);
	}
	assertAllowedNamedKeys(args, ALLOWED_HIGHLIGHT_KEYS, "'| highlight'", err);
	const colorArg = args.named.find((n) => n.key === 'color');
	if (!colorArg) return;
	const inner = unwrapGroupedValueToken(colorArg.expr);
	const rawClean = inner.getText().trim();
	if (TypeGuards.isQuotedToken(inner)) {
		const strVal = evalQuotedToken(inner);
		if (strVal.trim().length > 0 && normalizeHighlightColorToken(strVal) === null) {
			throwWithHint(
				err,
				`Invalid 'color:' token '${strVal}' in '| highlight'.`,
				HIGHLIGHT_COLOR_HINT,
			);
		}
	} else if (
		TypeGuards.isNumberToken(inner) ||
		STATIC_NUMBER_RE.test(rawClean) ||
		(isStaticLiteralToken(inner) && rawClean !== 'null')
	) {
		throwWithHint(
			err,
			`Option 'color:' in '| highlight' must be one of the 6 quoted highlight colors, got '${colorArg.rawExpr}'.`,
			HIGHLIGHT_COLOR_HINT,
		);
	}
}

function extractStaticLiteralValue(
	tok: ValueToken,
): { readonly isStatic: true; readonly value: unknown } | { readonly isStatic: false } {
	const inner = unwrapGroupedValueToken(tok);
	if (TypeGuards.isQuotedToken(inner)) return { isStatic: true, value: evalQuotedToken(inner) };
	if (TypeGuards.isNumberToken(inner)) {
		return { isStatic: true, value: Number(inner.getText().trim()) };
	}
	if (TypeGuards.isLiteralToken(inner)) {
		const t = inner.getText().trim();
		if (t === 'true') return { isStatic: true, value: true };
		if (t === 'false') return { isStatic: true, value: false };
		if (t === 'null') return { isStatic: true, value: null };
	}
	if (inner instanceof ArrayLiteralToken) {
		const items: unknown[] = [];
		for (const elTok of inner.elements) {
			const sub = extractStaticLiteralValue(elTok);
			if (!sub.isStatic) return { isStatic: false };
			items.push(sub.value);
		}
		return { isStatic: true, value: items };
	}
	return { isStatic: false };
}

export function validateStaticTypographyKeyLiteral(
	key: string,
	exprTok: ValueToken,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
	const extracted = extractStaticLiteralValue(exprTok);
	if (!extracted.isStatic) return { ok: true };
	const spec = Object.prototype.hasOwnProperty.call(TYPOGRAPHY_SYSTEM_SCHEMA, key)
		? (
				TYPOGRAPHY_SYSTEM_SCHEMA as Record<
					string,
					{ validate: (v: unknown) => { ok: boolean; reason?: string } }
				>
			)[key]
		: undefined;
	if (!spec) return { ok: true };
	const res = spec.validate(extracted.value);
	return res.ok ? { ok: true } : { ok: false, reason: res.reason ?? 'Invalid value.' };
}

function validateTypographyFilterArgs(
	args: ParsedArgList,
	_name: string,
	err: (message: string) => Error,
): void {
	assertNoFilterDirectionOrAs(args, "'| typography'", err);
	if (args.positional.length > 0) {
		throwWithHint(
			err,
			"'| typography' takes no positional arguments; pass named options ('quotes:', 'ellipsis:', 'dashes:', 'nbsp:', 'hairspace:', 'markdown:').",
			'Pass named options after "| typography:", e.g. \'| typography: quotes: "guillemets"\'.',
		);
	}
	assertAllowedNamedKeys(args, ALLOWED_TYPOGRAPHY_KEYS, "'| typography'", err);
	for (const nam of args.named) {
		const check = validateStaticTypographyKeyLiteral(nam.key, nam.expr);
		if (!check.ok) {
			throwWithHint(
				err,
				`Invalid '${nam.key}:' option in '| typography': ${check.reason}`,
				check.reason,
			);
		}
	}
}

export function ensureFormattingAndTypographyPass1Validators(): void {
	registerFilterPass1Validator('highlight', validateHighlightFilterArgs);
	for (const zeroName of [
		'emphasis',
		'italic',
		'strong',
		'bold',
		'strike',
		'smallcaps',
		'nowrap',
		'banner',
	]) {
		registerFilterPass1Validator(zeroName, validateZeroArgFormattingFilter);
	}
	registerFilterPass1Validator('typography', validateTypographyFilterArgs);
}

export function formatOneTimeSmallcapsCodeSpan(text: string): string {
	const interior = `\u25CA ${JSON.stringify(text)} | smallcaps`;
	let maxTickRun = 0;
	let curRun = 0;
	for (let i = 0; i < interior.length; i++) {
		curRun = interior.charCodeAt(i) === 96 ? curRun + 1 : 0;
		if (curRun > maxTickRun) maxTickRun = curRun;
	}
	const fence = '`'.repeat(maxTickRun + 1);
	return `${fence}${interior}${fence}`;
}

export function escapeUnescapedTokenRuns(
	text: string,
	ch: '*' | '~' | '=',
	minRun: number,
): string {
	if (!text.includes(ch)) return text;
	let out = '';
	let i = 0;
	while (i < text.length) {
		if (text[i] === '\\') {
			let bsEnd = i;
			while (bsEnd < text.length && text[bsEnd] === '\\') bsEnd++;
			const bsCount = bsEnd - i;
			out += text.slice(i, bsEnd);
			i = bsEnd;
			if (bsCount % 2 === 1 && i < text.length) {
				out += text[i]!;
				i++;
			}
			continue;
		}
		if (text[i] === ch) {
			if (ch === '=') {
				if (text[i + 1] === '=') {
					out += '\\==';
					i += 2;
					continue;
				}
				out += '=';
				i++;
				continue;
			}
			let runEnd = i;
			while (runEnd < text.length && text[runEnd] === ch) runEnd++;
			const runLen = runEnd - i;
			out += runLen >= minRun ? `\\${ch}`.repeat(runLen) : text.slice(i, runEnd);
			i = runEnd;
			continue;
		}
		out += text[i]!;
		i++;
	}
	return out;
}

export function hasUnescapedSubstring(text: string, target: string): boolean {
	let idx = text.indexOf(target);
	while (idx !== -1) {
		let bs = 0;
		for (let k = idx - 1; k >= 0 && text[k] === '\\'; k--) bs++;
		if (bs % 2 === 0) return true;
		idx = text.indexOf(target, idx + 1);
	}
	return false;
}

ensureFormattingAndTypographyPass1Validators();
