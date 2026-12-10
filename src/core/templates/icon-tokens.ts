import { evalQuotedToken, type Token, TokenKind, TypeGuards, type ValueToken } from 'liquidjs';
import { assertAllowedNamedKeys, type ParsedArgList } from './rhizome-arg-parser';
import { ArrayLiteralToken } from './rhizome-array-literal';
import { DurationLiteralToken, IsoDateLiteralToken } from './rhizome-operators';
import { getRangeEvaluationCarrier } from './temporal-range-tokenizer';

/**
 * The `7` canonical `--text-*` theme color tokens accepted by `| icon: color: ...`.
 */
export const ICON_THEME_TEXT_TOKENS = Object.freeze([
	'normal',
	'muted',
	'faint',
	'accent',
	'error',
	'warning',
	'success',
] as const);

/**
 * The `8` canonical `--color-*` semantic palette tokens accepted by `| icon: color: ...`.
 */
export const ICON_THEME_COLOR_TOKENS = Object.freeze([
	'red',
	'orange',
	'yellow',
	'green',
	'cyan',
	'blue',
	'purple',
	'pink',
] as const);

/**
 * Complete `15`-token canonical vocabulary (`7` `Theme text` followed by `8` `Theme color`).
 */
export const ICON_ALL_COLOR_TOKENS = Object.freeze([
	...ICON_THEME_TEXT_TOKENS,
	...ICON_THEME_COLOR_TOKENS,
] as const);

export type IconThemeTextToken = (typeof ICON_THEME_TEXT_TOKENS)[number];
export type IconThemeColorToken = (typeof ICON_THEME_COLOR_TOKENS)[number];
export type IconColorToken = IconThemeTextToken | IconThemeColorToken;

/**
 * Single-line, pipe-free Lucide `circle-help` fallback `<svg>` used when an icon name is
 * unrecognized or when `IconPort` is unconfigured in headless unit tests.
 */
export const FALLBACK_CIRCLE_HELP_SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="svg-icon lucide-circle-help"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></svg>';

export const VALID_LUCIDE_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const ICON_AS_PARENTHESES_HINT =
	'Wrap the icon pipeline in parentheses to name a projected field, e.g. \'("star" | icon) as Status\'.';
export const ICON_SIZE_RANGE_HINT =
	"Pass a finite number greater than 0 and at most 10 (e.g. 'size: 1.5').";
export const ICON_COLOR_TOKENS_HINT =
	'Use a Theme text token ("normal", "muted" / alias "dimmed", "faint", "accent", "error", "warning", "success") or Theme color token ("red", "orange", "yellow", "green", "cyan", "blue", "purple", "pink").';

const COLOR_TOKEN_LOOKUP: ReadonlyMap<string, IconColorToken> = new Map<string, IconColorToken>([
	...ICON_ALL_COLOR_TOKENS.map((t): [string, IconColorToken] => [t, t]),
	['dimmed', 'muted'],
]);

export interface CanonicalIconSize {
	readonly numeric: number;
	readonly formatted: string;
	readonly halfFormatted: string;
	readonly isDefault: boolean;
}

export const DEFAULT_ICON_SIZE: CanonicalIconSize = Object.freeze({
	numeric: 1,
	formatted: '1',
	halfFormatted: '0.5',
	isDefault: true,
});

function formatCleanFixed4(n: number): string {
	const safe = n === 0 ? 0 : n;
	return safe.toFixed(4).replace(/\.?0+$/, '');
}

/**
 * Canonicalizes a candidate icon `size` in `(0, 10]` to at most `4` decimal places with
 * trailing fractional zeros stripped, or returns `null` when out of bounds or non-finite.
 */
export function canonicalizeIconSize(raw: number): CanonicalIconSize | null {
	if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0 || raw > 10) {
		return null;
	}
	const roundedRaw = Math.round(raw * 10_000) / 10_000;
	const numeric = roundedRaw <= 0 ? 0.0001 : roundedRaw;
	if (numeric === 1) {
		return DEFAULT_ICON_SIZE;
	}
	const halfRaw = Math.round((numeric / 2) * 10_000) / 10_000;
	return Object.freeze({
		numeric,
		formatted: formatCleanFixed4(numeric),
		halfFormatted: formatCleanFixed4(halfRaw === 0 ? 0 : halfRaw),
		isDefault: false,
	});
}

/**
 * Normalizes a non-empty Lucide icon name: trims whitespace, lowercases ASCII `A-Z`, and strips
 * at most one leading `"lucide-"` prefix when followed by at least one character.
 */
export function normalizeLucideIconName(raw: string): string {
	const trimmed = raw.trim();
	if (trimmed.length === 0) {
		return '';
	}
	const lower = trimmed.replace(/[A-Z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 32));
	return lower.startsWith('lucide-') && lower.length > 7 ? lower.slice(7) : lower;
}

/**
 * Resolves a string to one of the `15` canonical `IconColorToken` values (mapping `"dimmed"`
 * case-insensitively to `"muted"`), or returns `null` when unrecognized.
 */
export function normalizeIconColorToken(raw: string): IconColorToken | null {
	return COLOR_TOKEN_LOOKUP.get(raw.trim().toLowerCase()) ?? null;
}

/**
 * Normalizes `<svg>` markup onto a single pipe-free line without stray `<span>` tags.
 */
export function sanitizeIconSvgMarkup(rawSvg: string): string {
	return rawSvg
		.replace(/[\r\n\t ]+/g, ' ')
		.replace(/\|/g, '')
		.replace(/<\/?span\b[^>]*>/gi, '')
		.trim();
}

/**
 * Formats reactive `<span class="rhizome-icon ..."><svg ...>...</svg></span>` HTML.
 */
export function formatReactiveIconSpan(
	svgMarkup: string,
	size: CanonicalIconSize,
	color: IconColorToken | null,
): string {
	const cls = color !== null ? `rhizome-icon rhizome-icon-${color}` : 'rhizome-icon';
	const styleAttr = size.isDefault
		? ''
		: ` style="width: ${size.formatted}em; height: ${size.formatted}em; vertical-align: calc(0.5cap - ${size.halfFormatted}em);"`;
	return `<span class="${cls}" aria-hidden="true"${styleAttr}>${svgMarkup}</span>`;
}

/**
 * Formats the minimal canonical `this`-free inline code span emitted by `| icon` when `isReactive === false`.
 */
export function formatOneTimeIconCodeSpan(
	canonicalName: string,
	size: CanonicalIconSize,
	color: IconColorToken | null,
): string {
	const serializedName = JSON.stringify(canonicalName);
	const optParts: string[] = [];
	if (!size.isDefault) {
		optParts.push(`size: ${size.formatted}`);
	}
	if (color !== null) {
		optParts.push(`color: "${color}"`);
	}
	const suffix = optParts.length > 0 ? `: ${optParts.join(', ')}` : '';
	const interior = `\u25CA ${serializedName} | icon${suffix}`;

	let maxTickRun = 0;
	let curRun = 0;
	for (let i = 0; i < interior.length; i++) {
		if (interior.charCodeAt(i) === 96 /* ` */) {
			curRun++;
			if (curRun > maxTickRun) maxTickRun = curRun;
		} else {
			curRun = 0;
		}
	}
	if (maxTickRun === 0) {
		return `\`${interior}\``;
	}
	const fence = '`'.repeat(maxTickRun + 1);
	return `${fence} ${interior} ${fence}`;
}

const ALLOWED_ICON_NAMED_KEYS: ReadonlySet<string> = new Set(['size', 'color']);
const STATIC_NUMBER_TEXT_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

function unwrapSingleGroupedToken(tok: ValueToken): Token {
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

function isStaticNonDynamicLiteral(tok: Token): boolean {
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

function throwWithHint(createErr: (m: string) => Error, message: string, hint: string): never {
	const err = createErr(message) as Error & { hint?: string };
	err.hint = hint;
	throw err;
}

/**
 * Pass-1 static argument validator for `| icon`.
 */
export function validateIconFilterArgs(
	args: ParsedArgList,
	_name: string,
	err: (message: string) => Error,
): void {
	for (const pos of args.positional) {
		if (pos.direction !== null) {
			throwWithHint(
				err,
				`Sort direction '${pos.direction}' is not supported in '| icon' (only '| sort' accepts 'asc' / 'desc').`,
				ICON_AS_PARENTHESES_HINT,
			);
		}
		if (pos.targetPath !== null) {
			throwWithHint(
				err,
				`Unexpected 'as ${pos.targetPath.raw}' in '| icon'.`,
				ICON_AS_PARENTHESES_HINT,
			);
		}
	}
	for (const nam of args.named) {
		if (nam.targetPath !== null) {
			throwWithHint(
				err,
				`Unexpected 'as ${nam.targetPath.raw}' on option '${nam.key}:' in '| icon'.`,
				ICON_AS_PARENTHESES_HINT,
			);
		}
	}
	if (args.positional.length > 0) {
		throwWithHint(
			err,
			"'| icon' takes no positional arguments; pass named options 'size:' and/or 'color:' (e.g. '\"star\" | icon: size: 1.5, color: \"accent\"').",
			"Pass named options 'size:' and/or 'color:' after '| icon:'.",
		);
	}
	assertAllowedNamedKeys(args, ALLOWED_ICON_NAMED_KEYS, "'| icon'", err);

	const sizeArg = args.named.find((n) => n.key === 'size');
	if (sizeArg) {
		const inner = unwrapSingleGroupedToken(sizeArg.expr);
		const rawClean = inner.getText().trim();
		if (TypeGuards.isNumberToken(inner) || STATIC_NUMBER_TEXT_RE.test(rawClean)) {
			if (canonicalizeIconSize(Number(rawClean)) === null) {
				throwWithHint(
					err,
					`Option 'size:' in '| icon' must be a finite number in (0, 10], got '${sizeArg.rawExpr}'.`,
					ICON_SIZE_RANGE_HINT,
				);
			}
		} else if (isStaticNonDynamicLiteral(inner)) {
			throwWithHint(
				err,
				`Option 'size:' in '| icon' must be a finite number in (0, 10], got '${sizeArg.rawExpr}'.`,
				ICON_SIZE_RANGE_HINT,
			);
		}
	}

	const colorArg = args.named.find((n) => n.key === 'color');
	if (colorArg) {
		const inner = unwrapSingleGroupedToken(colorArg.expr);
		const rawClean = inner.getText().trim();
		if (TypeGuards.isQuotedToken(inner)) {
			const strVal = evalQuotedToken(inner);
			if (normalizeIconColorToken(strVal) === null) {
				throwWithHint(
					err,
					`Invalid 'color:' token '${strVal}' in '| icon'.`,
					ICON_COLOR_TOKENS_HINT,
				);
			}
		} else if (
			TypeGuards.isNumberToken(inner) ||
			STATIC_NUMBER_TEXT_RE.test(rawClean) ||
			isStaticNonDynamicLiteral(inner)
		) {
			throwWithHint(
				err,
				`Option 'color:' in '| icon' must be a quoted theme color token, got '${colorArg.rawExpr}'.`,
				ICON_COLOR_TOKENS_HINT,
			);
		}
	}
}
