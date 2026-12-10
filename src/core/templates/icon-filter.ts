import type { Liquid } from 'liquidjs';
import {
	type CanonicalIconSize,
	canonicalizeIconSize,
	DEFAULT_ICON_SIZE,
	FALLBACK_CIRCLE_HELP_SVG,
	formatOneTimeIconCodeSpan,
	formatReactiveIconSpan,
	ICON_COLOR_TOKENS_HINT,
	ICON_SIZE_RANGE_HINT,
	type IconColorToken,
	normalizeIconColorToken,
	normalizeLucideIconName,
	sanitizeIconSvgMarkup,
	VALID_LUCIDE_SLUG_RE,
	validateIconFilterArgs,
} from './icon-tokens';
import { getFilterContext, type LiquidFilterThis } from './projection-evaluator';
import { offsetRangeToSourceSpan } from './query-tag';
import {
	checkFilterOutputSize,
	checkFilterRenderLimit,
	FILTER_LIMIT_CHECK_STRIDE,
} from './render-limits';
import {
	EMPTY_EVALUATED_ARG_LIST,
	type EvaluatedArgList,
	markStructuredEagerFilter,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import {
	isReactiveTemplateContext,
	readTemplateTargetState,
	recordTemplateRuntimeDiagnostic,
	type TemplateTargetState,
} from './template-target-state';
import { parseFiniteRangeNumber, unwrapLiquidValue } from './temporal-drop';

export * from './icon-tokens';

registerFilterPass1Validator('icon', validateIconFilterArgs);

function summarizeDynamicValue(val: unknown): string {
	const raw =
		typeof val === 'string'
			? val
			: typeof val === 'number' || typeof val === 'boolean'
				? String(val)
				: Array.isArray(val)
					? 'array'
					: typeof val;
	const oneLine = raw.replace(/[\r\n\t]+/g, ' ').trim();
	return oneLine.length > 40 ? `${oneLine.slice(0, 37)}...` : oneLine;
}

function emitIconFallbackWarning(
	filterThis: LiquidFilterThis | void,
	state: TemplateTargetState | null,
	issue: string,
	hint: string,
): void {
	if (!state) return;
	const tok = (
		filterThis as
			| {
					readonly token?: {
						readonly input?: unknown;
						readonly begin?: unknown;
						readonly end?: unknown;
						readonly file?: unknown;
					};
			  }
			| undefined
	)?.token;
	const file =
		tok && typeof tok.file === 'string' && tok.file.trim().length > 0 ? tok.file.trim() : null;
	const span =
		tok &&
		typeof tok.input === 'string' &&
		typeof tok.begin === 'number' &&
		typeof tok.end === 'number'
			? offsetRangeToSourceSpan(tok.input, tok.begin, Math.max(tok.begin + 1, tok.end))
			: null;
	recordTemplateRuntimeDiagnostic(state, {
		code: 'ICON_FALLBACK_WARNING',
		severity: 'warning',
		issue,
		hint,
		span,
		file,
	});
}

function mapScalarOrArray<T>(
	ctxThis: LiquidFilterThis | void,
	input: unknown,
	fn: (el: unknown) => T,
): T | T[] {
	const u = unwrapLiquidValue(input);
	if (Array.isArray(u)) {
		const out: T[] = new Array<T>(u.length);
		for (let i = 0; i < u.length; i++) {
			if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) checkFilterRenderLimit(ctxThis);
			out[i] = fn(u[i]);
		}
		return out;
	}
	checkFilterRenderLimit(ctxThis);
	return fn(u);
}

/**
 * Synchronous Pass 2 theme-aware Lucide icon filter:
 * `{{ <NameExpr> | icon [: size: <NumberExpr>, color: <ColorExpr>] }}`.
 */
export const iconFilter = markStructuredEagerFilter(function iconFilterImpl(
	this: LiquidFilterThis | void,
	value: unknown,
	args: EvaluatedArgList = EMPTY_EVALUATED_ARG_LIST,
): string | string[] {
	const ctx = getFilterContext(this);
	const state = readTemplateTargetState(ctx);
	const isReactive = isReactiveTemplateContext(ctx);
	const iconPort = state?.iconPort;

	let resolvedSize: CanonicalIconSize = DEFAULT_ICON_SIZE;
	if (args.named.has('size')) {
		const rawSize = unwrapLiquidValue(args.named.get('size'));
		if (rawSize !== null && rawSize !== undefined && rawSize !== '') {
			const num = parseFiniteRangeNumber(rawSize);
			const canonical = num !== null ? canonicalizeIconSize(num) : null;
			if (canonical !== null) {
				resolvedSize = canonical;
			} else {
				emitIconFallbackWarning(
					this,
					state,
					`Invalid dynamic 'size:' value '${summarizeDynamicValue(rawSize)}' in '| icon'; falling back to default size 1.`,
					ICON_SIZE_RANGE_HINT,
				);
			}
		}
	}

	let resolvedColor: IconColorToken | null = null;
	if (args.named.has('color')) {
		const rawColor = unwrapLiquidValue(args.named.get('color'));
		if (rawColor !== null && rawColor !== undefined && rawColor !== '') {
			const token = typeof rawColor === 'string' ? normalizeIconColorToken(rawColor) : null;
			if (token !== null) {
				resolvedColor = token;
			} else {
				emitIconFallbackWarning(
					this,
					state,
					`Unrecognized dynamic 'color:' value '${summarizeDynamicValue(rawColor)}' in '| icon'; falling back to 'currentColor'.`,
					ICON_COLOR_TOKENS_HINT,
				);
			}
		}
	}

	let totalChars = 0;
	const emitTracked = (str: string): string => {
		if (str.length > 0) {
			totalChars += str.length;
			checkFilterOutputSize(totalChars, this);
		}
		return str;
	};

	return mapScalarOrArray(this, value, (rawEl): string => {
		const u = unwrapLiquidValue(rawEl);
		if (u === null || u === undefined) return '';
		if (typeof u === 'string') {
			if (u.trim().length === 0) return '';
			const canonicalName = normalizeLucideIconName(u);
			const validSlug = VALID_LUCIDE_SLUG_RE.test(canonicalName);
			const resolvedSvg =
				validSlug && iconPort !== undefined ? iconPort.resolveIconSvg(canonicalName) : null;
			if (!validSlug || (iconPort !== undefined && resolvedSvg === null)) {
				emitIconFallbackWarning(
					this,
					state,
					`Unrecognized Lucide icon '${summarizeDynamicValue(canonicalName)}' in '| icon'; ${
						isReactive
							? 'rendering fallback icon "circle-help"'
							: 'preserving authored code span'
					}.`,
					"Check the Lucide icon name or use EditorSuggest autocomplete (type '`icon ' or '\"\" | icon').",
				);
			}
			if (!isReactive) {
				return emitTracked(
					formatOneTimeIconCodeSpan(canonicalName, resolvedSize, resolvedColor),
				);
			}
			const rawSvg =
				resolvedSvg ?? iconPort?.resolveIconSvg('circle-help') ?? FALLBACK_CIRCLE_HELP_SVG;
			const cleanSvg = sanitizeIconSvgMarkup(rawSvg) || FALLBACK_CIRCLE_HELP_SVG;
			return emitTracked(formatReactiveIconSpan(cleanSvg, resolvedSize, resolvedColor));
		}

		emitIconFallbackWarning(
			this,
			state,
			`Expected string icon name in '| icon', got '${summarizeDynamicValue(u)}'; ${
				isReactive ? 'rendering fallback icon "circle-help"' : 'omitting icon'
			}.`,
			'Pass a Lucide icon name string (e.g. \'"star" | icon\').',
		);
		if (!isReactive) return '';
		const fallbackRaw = iconPort?.resolveIconSvg('circle-help') ?? FALLBACK_CIRCLE_HELP_SVG;
		const cleanFallback = sanitizeIconSvgMarkup(fallbackRaw) || FALLBACK_CIRCLE_HELP_SVG;
		return emitTracked(formatReactiveIconSpan(cleanFallback, resolvedSize, resolvedColor));
	});
});

/**
 * Registers `icon` on `liquid`.
 */
export function registerIconLiquidFilter(liquid: Liquid): void {
	liquid.registerFilter('icon', iconFilter);
}
