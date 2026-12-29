import type { SourceSpan } from '@core/search';
import {
	formatCanonicalTargetPath,
	isPromptFieldType,
	type PromptFieldType,
} from '@ports/interactive-input-port';
import { TypeGuards, type ValueToken } from 'liquidjs';
import { RegexLiteralValueToken } from './liquid-4vl-tokens';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	assertStaticOnlyTargetPath,
	canResolveDynamicLeafTargetSegments,
	parseArgListFromString,
	type ParsedNamedArg,
	type ParsedPositionalArg,
	resolveStaticTargetSegments,
} from './rhizome-arg-parser';
import { isArrayLiteralToken } from './rhizome-array-literal';
import { DurationLiteralToken, IsoDateLiteralToken } from './rhizome-operators';
import { encodeInputPathKey, isStrictPathPrefix } from './template-input-state';
import { installTemporalTokenizerExtensions } from './temporal-drop';
import type { TemplateDiagnostic, TemplateDiagnosticCode } from './types';

/** Validated Pass-1 field item in a `{% prompt %}` tag. */
export interface ValidatedPromptFieldItem {
	readonly arg: ParsedPositionalArg | ParsedNamedArg;
	readonly fieldType: PromptFieldType;
	readonly expr: ValueToken;
	readonly rawExpr: string;
	readonly staticSegments: readonly string[] | null;
}

/** Validated Pass-1 candidate item in a `{% suggest %}` tag. */
export interface ValidatedSuggestItem {
	readonly arg: ParsedPositionalArg;
	readonly expr: ValueToken;
	readonly rawExpr: string;
	readonly staticSegments: readonly string[] | null;
}

export type PromptArgsParseResult =
	| { readonly ok: true; readonly fields: readonly ValidatedPromptFieldItem[] }
	| { readonly ok: false; readonly diagnostic: TemplateDiagnostic };

export type SuggestArgsParseResult =
	| {
			readonly ok: true;
			readonly items: readonly ValidatedSuggestItem[];
			readonly multipleExpr: ValueToken | null;
	  }
	| { readonly ok: false; readonly diagnostic: TemplateDiagnostic };

type ArgDiagCode = Extract<
	TemplateDiagnosticCode,
	'INVALID_PROMPT_TAG_ARGS' | 'INVALID_SUGGEST_TAG_ARGS'
>;
interface SpanLoc {
	readonly span: SourceSpan;
	readonly file: string | null;
}

const ALLOWED_SUGGEST_NAMED_KEYS: ReadonlySet<string> = new Set(['multiple']);

function failArgs(
	code: ArgDiagCode,
	issue: string,
	hint: string,
	loc: SpanLoc,
): { readonly ok: false; readonly diagnostic: TemplateDiagnostic } {
	return {
		ok: false,
		diagnostic: Object.freeze({
			code,
			severity: 'error',
			issue,
			hint,
			span: loc.span,
			file: loc.file,
		}),
	};
}

function failCaughtArgError(
	code: ArgDiagCode,
	err: unknown,
	defaultHint: string,
	loc: SpanLoc,
): { readonly ok: false; readonly diagnostic: TemplateDiagnostic } {
	const msg = err instanceof Error ? err.message : String(err);
	const hint = (err as { hint?: string } | null)?.hint ?? defaultHint;
	return failArgs(code, msg, hint, loc);
}

function isStaticNonBooleanToken(tok: ValueToken): boolean {
	if (TypeGuards.isLiteralToken(tok)) {
		const raw = tok.getText();
		return raw !== 'true' && raw !== 'false';
	}
	if (
		TypeGuards.isQuotedToken(tok) ||
		TypeGuards.isNumberToken(tok) ||
		TypeGuards.isRangeToken(tok) ||
		isArrayLiteralToken(tok) ||
		tok instanceof DurationLiteralToken ||
		tok instanceof IsoDateLiteralToken ||
		tok instanceof RegexLiteralValueToken
	) {
		return true;
	}
	if (
		TypeGuards.isPropertyAccessToken(tok) &&
		tok.variable === undefined &&
		tok.props.length === 1
	) {
		const only = tok.props[0]?.getText() ?? '';
		return only === 'this' || only === 'query' || (only.startsWith('@') && only !== '@input');
	}
	return false;
}

/** Checks that `paths` contains no duplicate or strict ancestor/descendant-colliding `<TargetPath>`s. */
export function findCollidingPromptTargetPaths(
	paths: ReadonlyArray<readonly string[]>,
): string | null {
	for (let i = 0; i < paths.length; i++) {
		const a = paths[i]!;
		const keyA = encodeInputPathKey(a);
		for (let j = i + 1; j < paths.length; j++) {
			const b = paths[j]!;
			if (keyA === encodeInputPathKey(b)) {
				return `Duplicate target path '${formatCanonicalTargetPath(a)}' in the same '{% prompt %}' tag.`;
			}
			if (isStrictPathPrefix(a, b) || isStrictPathPrefix(b, a)) {
				return `Target paths '${formatCanonicalTargetPath(a)}' and '${formatCanonicalTargetPath(b)}' collide as ancestor/descendant within the same '{% prompt %}' tag.`;
			}
		}
	}
	return null;
}

/** Parses and validates `<ArgList>` arguments for `{% prompt ... %}` at Pass 1. */
export function parsePromptTagArgs(
	rawArgs: string,
	headerSpan: SourceSpan,
	file: string | null = null,
): PromptArgsParseResult {
	const loc: SpanLoc = { span: headerSpan, file };
	const trimmed = rawArgs.trim();
	if (trimmed.length === 0) {
		return failArgs(
			'INVALID_PROMPT_TAG_ARGS',
			"Missing arguments in '{% prompt %}' tag.",
			'Pass at least one field, e.g., \'{% prompt text: "Untitled" as title %}\'.',
			loc,
		);
	}
	installTemporalTokenizerExtensions();
	try {
		const parsed = parseArgListFromString(trimmed, file ?? undefined, {
			allowPositionalAfterNamed: true,
		});
		assertNoDirectionModifiers(parsed, "'{% prompt %}' tag", (m) => new Error(m));
		const ordered = [...parsed.positional, ...parsed.named].sort((a, b) => a.begin - b.begin);
		const fields: ValidatedPromptFieldItem[] = [];
		const staticPaths: Array<readonly string[]> = [];
		for (const item of ordered) {
			let fieldType: PromptFieldType = 'text';
			if (item.kind === 'named') {
				if (!isPromptFieldType(item.key)) {
					return failArgs(
						'INVALID_PROMPT_TAG_ARGS',
						`Unknown field type '${item.key}:' in '{% prompt %}' tag.`,
						"Supported prompt field types are 'text:', 'multiline:', 'number:', 'checkbox:', 'date:', and 'datetime:'.",
						loc,
					);
				}
				fieldType = item.key;
			}
			assertStaticOnlyTargetPath(item.targetPath, "'{% prompt %}'", (m) => new Error(m));
			const staticSegments = resolveStaticTargetSegments(item);
			if (staticSegments === null && !canResolveDynamicLeafTargetSegments(item.expr)) {
				const prefix = item.kind === 'named' ? `${item.key}: ` : '';
				return failArgs(
					'INVALID_PROMPT_TAG_ARGS',
					`Field expression '${item.rawExpr}' in '{% prompt %}' requires an explicit 'as <TargetPath>'.`,
					`Specify a target path in '@input', e.g., '${prefix}${item.rawExpr} as title'.`,
					loc,
				);
			}
			if (staticSegments !== null) staticPaths.push(staticSegments);
			fields.push(
				Object.freeze({
					arg: item,
					fieldType,
					expr: item.expr,
					rawExpr: item.rawExpr,
					staticSegments,
				}),
			);
		}
		const collision = findCollidingPromptTargetPaths(staticPaths);
		if (collision !== null) {
			return failArgs(
				'INVALID_PROMPT_TAG_ARGS',
				collision,
				"Give each field in a single '{% prompt %}' tag a distinct, non-overlapping '<TargetPath>'.",
				loc,
			);
		}
		return { ok: true, fields: Object.freeze(fields) };
	} catch (err) {
		return failCaughtArgError(
			'INVALID_PROMPT_TAG_ARGS',
			err,
			'Use \'{% prompt text: "Untitled" as title, number: 1 as chapter %}\' syntax.',
			loc,
		);
	}
}

/** Parses and validates `<ArgList>` arguments for `{% suggest ... %}` at Pass 1. */
export function parseSuggestTagArgs(
	rawArgs: string,
	headerSpan: SourceSpan,
	file: string | null = null,
): SuggestArgsParseResult {
	const loc: SpanLoc = { span: headerSpan, file };
	const trimmed = rawArgs.trim();
	if (trimmed.length === 0) {
		return failArgs(
			'INVALID_SUGGEST_TAG_ARGS',
			"Missing arguments in '{% suggest %}' tag.",
			"Pass at least one candidate expression, e.g., '{% suggest query.notes as chosen %}'.",
			loc,
		);
	}
	installTemporalTokenizerExtensions();
	try {
		const parsed = parseArgListFromString(trimmed, file ?? undefined);
		const mkErr = (m: string): Error => new Error(m);
		assertNoDirectionModifiers(parsed, "'{% suggest %}' tag", mkErr);
		assertAllowedNamedKeys(parsed, ALLOWED_SUGGEST_NAMED_KEYS, "'{% suggest %}' tag", mkErr);
		assertNoAsClauses(parsed, "'{% suggest %}' tag", mkErr, {
			allowPositional: true,
			allowNamed: false,
		});
		if (parsed.positional.length === 0) {
			return failArgs(
				'INVALID_SUGGEST_TAG_ARGS',
				"Missing candidate expression in '{% suggest %}' tag.",
				"Pass at least one positional candidate expression before 'multiple:'.",
				loc,
			);
		}
		const multipleArg = parsed.named.find((n) => n.key === 'multiple');
		if (multipleArg && isStaticNonBooleanToken(multipleArg.expr)) {
			return failArgs(
				'INVALID_SUGGEST_TAG_ARGS',
				`'multiple: ${multipleArg.rawExpr}' in '{% suggest %}' must evaluate to a boolean ('true' or 'false').`,
				"Pass 'multiple: true', 'multiple: false', or a boolean variable.",
				loc,
			);
		}
		const items: ValidatedSuggestItem[] = [];
		for (const pos of parsed.positional) {
			assertStaticOnlyTargetPath(pos.targetPath, "'{% suggest %}'", mkErr);
			const staticSegments = resolveStaticTargetSegments(pos);
			if (staticSegments === null && !canResolveDynamicLeafTargetSegments(pos.expr)) {
				return failArgs(
					'INVALID_SUGGEST_TAG_ARGS',
					`Candidate expression '${pos.rawExpr}' in '{% suggest %}' requires an explicit 'as <TargetPath>'.`,
					`Specify a target path in '@input', e.g., '${pos.rawExpr} as selection'.`,
					loc,
				);
			}
			items.push(
				Object.freeze({ arg: pos, expr: pos.expr, rawExpr: pos.rawExpr, staticSegments }),
			);
		}
		return {
			ok: true,
			items: Object.freeze(items),
			multipleExpr: multipleArg?.expr ?? null,
		};
	} catch (err) {
		return failCaughtArgError(
			'INVALID_SUGGEST_TAG_ARGS',
			err,
			"Use '{% suggest query.notes as chosen, multiple: true %}' syntax.",
			loc,
		);
	}
}
