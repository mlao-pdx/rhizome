import { isControlCharCode, trimSpacesAndTabs } from '@core/scanner';
import type { SourceSpan } from '@core/search';
import { evalQuotedToken, TypeGuards, type ValueToken } from 'liquidjs';
import { RegexLiteralValueToken } from './liquid-4vl-tokens';
import { isArrayLiteralToken } from './rhizome-array-literal';
import { unwrapLiquidValue } from './temporal-drop';
import type { TemplateDiagnostic } from './types';

export type TargetEditDirection = 'prepend' | 'append';

export type NormalizedTargetMode =
	| { readonly kind: 'create' }
	| { readonly kind: 'if_missing' }
	| { readonly kind: 'edit'; readonly prepend: boolean; readonly append: boolean };

export const DEFAULT_TARGET_MODE: NormalizedTargetMode = Object.freeze({ kind: 'create' });

const RESERVED_UNSUPPORTED_MODES: ReadonlySet<string> = new Set(['overwrite', 'merge_frontmatter']);
const VALID_MODE_HINT =
	'Pass \'mode: "create"\', \'"if_missing"\', \'"prepend"\', \'"append"\', or \'["prepend", "append"]\'.';

function failOpt(
	issue: string,
	hint: string,
	span: SourceSpan,
	file: string | null,
): { readonly ok: false; readonly diagnostic: TemplateDiagnostic } {
	return {
		ok: false,
		diagnostic: Object.freeze({
			code: 'INVALID_TARGET_PATH_ARGS',
			severity: 'error',
			issue,
			hint,
			span,
			file,
		}),
	};
}

/** Validates and normalizes the `mode:` argument on `{% target %}`. */
export function normalizeTargetModeValue(
	rawMode: unknown,
	span: SourceSpan,
	file: string | null = null,
):
	| { readonly ok: true; readonly mode: NormalizedTargetMode }
	| { readonly ok: false; readonly diagnostic: TemplateDiagnostic } {
	const unwrapped = unwrapLiquidValue(rawMode);
	if (unwrapped === null || unwrapped === undefined) {
		return { ok: true, mode: DEFAULT_TARGET_MODE };
	}
	if (typeof unwrapped === 'string') {
		const m = unwrapped.trim();
		if (m === 'create') return { ok: true, mode: DEFAULT_TARGET_MODE };
		if (m === 'if_missing') return { ok: true, mode: Object.freeze({ kind: 'if_missing' }) };
		if (m === 'prepend')
			return {
				ok: true,
				mode: Object.freeze({ kind: 'edit', prepend: true, append: false }),
			};
		if (m === 'append')
			return {
				ok: true,
				mode: Object.freeze({ kind: 'edit', prepend: false, append: true }),
			};
		if (m === 'active' || m === 'closed') {
			return failOpt(
				`Tab mode '${m}' is not a valid 'mode:' option on '{% target %}'.`,
				`Place '${m}' on the opening codeblock fence ('\`\`\`rhizome ${m}') instead.`,
				span,
				file,
			);
		}
		const prefix = RESERVED_UNSUPPORTED_MODES.has(m)
			? 'Target mode'
			: "Unrecognized 'mode:' value";
		return failOpt(
			`${prefix} '${m}' is not supported in '{% target %}'.`,
			VALID_MODE_HINT,
			span,
			file,
		);
	}
	if (Array.isArray(unwrapped)) {
		if (unwrapped.length === 0) {
			return failOpt(
				"Option 'mode:' array in '{% target %}' cannot be empty.",
				VALID_MODE_HINT,
				span,
				file,
			);
		}
		let prepend = false;
		let append = false;
		for (const rawItem of unwrapped as readonly unknown[]) {
			const item = unwrapLiquidValue(rawItem);
			if (typeof item !== 'string') {
				return failOpt(
					"Every element in 'mode:' array on '{% target %}' must be a string ('\"prepend\"' or '\"append\"').",
					'Pass \'mode: ["prepend", "append"]\'.',
					span,
					file,
				);
			}
			const t = item.trim();
			if (t === 'prepend') prepend = true;
			else if (t === 'append') append = true;
			else if (t === 'if_missing' || t === 'create') {
				return failOpt(
					`Target mode '${t}' cannot be combined inside a 'mode:' array in '{% target %}'.`,
					`'mode: "${t}"' is mutually exclusive with '"prepend"' and '"append"'; only '["prepend", "append"]' may be combined.`,
					span,
					file,
				);
			} else if (t === 'active' || t === 'closed') {
				return failOpt(
					`Tab mode '${t}' is not a valid 'mode:' option on '{% target %}'.`,
					`Place '${t}' on the opening codeblock fence ('\`\`\`rhizome ${t}') instead.`,
					span,
					file,
				);
			} else {
				return failOpt(
					`Unrecognized 'mode:' array element '${t}' in '{% target %}'.`,
					"Only '\"prepend\"' and '\"append\"' are valid inside a 'mode:' array.",
					span,
					file,
				);
			}
		}
		return { ok: true, mode: Object.freeze({ kind: 'edit', prepend, append }) };
	}
	return failOpt(
		"Invalid 'mode:' value in '{% target %}'; expected a mode string or '[\"prepend\", \"append\"]'.",
		VALID_MODE_HINT,
		span,
		file,
	);
}

/** Validates and normalizes `marker:` into case-insensitively deduplicated labels (`labels[0]` is `<primaryLabel>`). */
export function normalizeTargetMarkerValue(
	rawMarker: unknown,
	span: SourceSpan,
	file: string | null = null,
):
	| { readonly ok: true; readonly markers: readonly string[] }
	| { readonly ok: false; readonly diagnostic: TemplateDiagnostic } {
	const unwrapped = unwrapLiquidValue(rawMarker);
	let rawItems: readonly unknown[];
	if (typeof unwrapped === 'string') {
		rawItems = [unwrapped];
	} else if (Array.isArray(unwrapped)) {
		if (unwrapped.length === 0) {
			return failOpt(
				"Option 'marker:' array in '{% target %}' cannot be empty.",
				"Pass a non-empty marker label string or array of strings, or omit 'marker:' for unscoped matching.",
				span,
				file,
			);
		}
		rawItems = unwrapped as readonly unknown[];
	} else {
		return failOpt(
			"Invalid 'marker:' value in '{% target %}'; expected a non-empty string or array of strings.",
			'Pass e.g. \'marker: "scenes"\' or \'marker: ["scenes", "log"]\'.',
			span,
			file,
		);
	}

	const labels: string[] = [];
	const seenLower = new Set<string>();
	for (const rawEntry of rawItems) {
		const entry = unwrapLiquidValue(rawEntry);
		if (typeof entry !== 'string') {
			return failOpt(
				"Every 'marker:' label in '{% target %}' must evaluate to a string.",
				'Pass non-empty single-line string labels, e.g. \'marker: ["scenes", "log"]\'.',
				span,
				file,
			);
		}
		for (let i = 0; i < entry.length; i++) {
			const code = entry.charCodeAt(i);
			if (code === 0x0a || code === 0x0d) {
				return failOpt(
					"Marker label in '{% target %}' cannot contain line breaks ('\\r' or '\\n').",
					'Keep every PositionMarker label on a single line.',
					span,
					file,
				);
			}
			if (code !== 0x09 && isControlCharCode(code)) {
				return failOpt(
					"Marker label in '{% target %}' contains a forbidden control character.",
					'Remove control characters from the marker label.',
					span,
					file,
				);
			}
		}
		if (entry.includes('%%')) {
			return failOpt(
				"Marker label in '{% target %}' cannot contain the comment delimiter '%%'.",
				"Remove '%%' from the marker label so it remains valid inside '%% ◊append <label> %%'.",
				span,
				file,
			);
		}
		const trimmed = trimSpacesAndTabs(entry);
		if (trimmed.length === 0) {
			return failOpt(
				"Marker label in '{% target %}' cannot be empty or whitespace-only.",
				"Provide a non-empty label such as 'marker: \"scenes\"', or omit 'marker:' to match all markers.",
				span,
				file,
			);
		}
		const lower = trimmed.toLowerCase();
		if (!seenLower.has(lower)) {
			seenLower.add(lower);
			labels.push(trimmed);
		}
	}
	return { ok: true, markers: Object.freeze(labels) };
}

function extractStaticTokenValue(
	tok: ValueToken,
): { readonly isStatic: true; readonly value: unknown } | { readonly isStatic: false } {
	if (TypeGuards.isQuotedToken(tok)) return { isStatic: true, value: evalQuotedToken(tok) };
	if (TypeGuards.isNumberToken(tok)) return { isStatic: true, value: Number(tok.getText()) };
	if (TypeGuards.isLiteralToken(tok)) return { isStatic: true, value: tok.literal };
	if (TypeGuards.isRangeToken(tok) || tok instanceof RegexLiteralValueToken) {
		return { isStatic: true, value: Symbol('invalid-static-token') };
	}
	if (isArrayLiteralToken(tok)) {
		const values: unknown[] = [];
		for (const el of tok.elements) {
			const sub = extractStaticTokenValue(el);
			if (!sub.isStatic) return { isStatic: false };
			values.push(sub.value);
		}
		return { isStatic: true, value: values };
	}
	return { isStatic: false };
}

function markerForbidden(
	modeKind: 'create' | 'if_missing',
	omitted: boolean,
	span: SourceSpan,
	file: string | null,
): { readonly ok: false; readonly diagnostic: TemplateDiagnostic } {
	const detail = omitted
		? "when 'mode:' is omitted (defaults to '\"create\"')"
		: `with 'mode: "${modeKind}"'`;
	return failOpt(
		`Option 'marker:' on '{% target %}' cannot be used ${detail}.`,
		'Specify \'mode: "prepend"\', \'mode: "append"\', or \'mode: ["prepend", "append"]\' when scoping PositionMarkers via \'marker:\'.',
		span,
		file,
	);
}

/** Pass-1 static validation of `mode:` and `marker:` AST tokens on `{% target %}`. */
export function validatePass1TargetModeAndMarker(
	modeExpr: ValueToken | null,
	markerExpr: ValueToken | null,
	span: SourceSpan,
	file: string | null = null,
): { readonly ok: true } | { readonly ok: false; readonly diagnostic: TemplateDiagnostic } {
	let staticMode: NormalizedTargetMode | null = null;
	if (modeExpr === null) {
		staticMode = DEFAULT_TARGET_MODE;
	} else {
		const extracted = extractStaticTokenValue(modeExpr);
		if (extracted.isStatic) {
			if (extracted.value === null || extracted.value === undefined) {
				return failOpt(
					"Option 'mode:' in '{% target %}' cannot be null.",
					VALID_MODE_HINT,
					span,
					file,
				);
			}
			const modeRes = normalizeTargetModeValue(extracted.value, span, file);
			if (!modeRes.ok) return modeRes;
			staticMode = modeRes.mode;
		} else if (isArrayLiteralToken(modeExpr)) {
			for (const el of modeExpr.elements) {
				const sub = extractStaticTokenValue(el);
				if (sub.isStatic) {
					const subRes = normalizeTargetModeValue([sub.value], span, file);
					if (!subRes.ok) return subRes;
				}
			}
		}
	}

	if (markerExpr !== null) {
		if (staticMode && (staticMode.kind === 'create' || staticMode.kind === 'if_missing')) {
			return markerForbidden(staticMode.kind, modeExpr === null, span, file);
		}
		const extractedMarker = extractStaticTokenValue(markerExpr);
		if (extractedMarker.isStatic) {
			const markerRes = normalizeTargetMarkerValue(extractedMarker.value, span, file);
			if (!markerRes.ok) return markerRes;
		} else if (isArrayLiteralToken(markerExpr)) {
			for (const el of markerExpr.elements) {
				const sub = extractStaticTokenValue(el);
				if (sub.isStatic) {
					const subRes = normalizeTargetMarkerValue([sub.value], span, file);
					if (!subRes.ok) return subRes;
				}
			}
		}
	}
	return { ok: true };
}

/** Pass-2 runtime validation of evaluated `mode:` and `marker:` values on `{% target %}`. */
export function validatePass2TargetModeAndMarker(
	rawMode: unknown,
	hasMarkerExpr: boolean,
	rawMarker: unknown,
	span: SourceSpan,
	file: string | null = null,
):
	| {
			readonly ok: true;
			readonly mode: NormalizedTargetMode;
			readonly markers: readonly string[] | null;
	  }
	| { readonly ok: false; readonly diagnostic: TemplateDiagnostic } {
	const modeRes = normalizeTargetModeValue(rawMode, span, file);
	if (!modeRes.ok) return modeRes;
	if (!hasMarkerExpr) return { ok: true, mode: modeRes.mode, markers: null };
	if (modeRes.mode.kind === 'create' || modeRes.mode.kind === 'if_missing') {
		return markerForbidden(modeRes.mode.kind, false, span, file);
	}
	const markerRes = normalizeTargetMarkerValue(rawMarker, span, file);
	if (!markerRes.ok) return markerRes;
	return { ok: true, mode: modeRes.mode, markers: markerRes.markers };
}
