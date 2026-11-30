import type { SourceSpan } from '@core/search';
import {
	evalToken,
	type Context,
	type Liquid,
	Tag,
	type TagToken,
	type TopLevelToken,
	toPromise,
	type ValueToken,
} from 'liquidjs';
import { offsetRangeToSourceSpan, type QueryTagBinding } from './query-tag';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	parseArgListFromString,
} from './rhizome-arg-parser';
import { normalizeAndValidateTargetPath } from './target-path';
import { applyTargetPathMutation, readTemplateTargetState } from './template-target-state';
import {
	installTemporalTokenizerExtensions,
	TemporalDrop,
	unwrapLiquidValue,
} from './temporal-drop';
import type { TemplateDiagnostic } from './types';

/**
 * Error wrapper carrying a structured `TemplateDiagnostic` from a custom Liquid tag's
 * Pass 2 `render()` method up to `extractLiquidErrorDiagnostic`.
 */
export class TaggedTemplateDiagnosticError extends Error {
	public readonly templateDiagnostic: TemplateDiagnostic;

	public constructor(diagnostic: TemplateDiagnostic) {
		super(diagnostic.issue);
		this.name = 'TaggedTemplateDiagnosticError';
		this.templateDiagnostic = diagnostic;
	}
}

const ALLOWED_TARGET_NAMED_KEYS: ReadonlySet<string> = new Set(['mode']);
const RESERVED_PHASE4_MODES: ReadonlySet<string> = new Set([
	'if_missing',
	'overwrite',
	'append',
	'prepend',
	'merge_frontmatter',
]);
const RETIRED_TRAILING_TAB_MODE_RE = /\s+(active|closed)\s*$/;

function failTargetArgs(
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

/**
 * Parses and validates `<Expr> [, mode: <Expr>]` arguments for `{% target %}`.
 */
export function parseTargetTagArgs(
	rawArgs: string,
	headerSpan: SourceSpan,
	file: string | null = null,
):
	| {
			readonly ok: true;
			readonly pathExpr: ValueToken;
			readonly modeExpr: ValueToken | null;
	  }
	| { readonly ok: false; readonly diagnostic: TemplateDiagnostic } {
	const trimmed = rawArgs.trim();
	if (trimmed.length === 0) {
		return failTargetArgs(
			"Missing path expression in '{% target %}' tag.",
			'Pass a vault-relative path expression, e.g., \'{% target "Projects/Kickoff" %}\' or \'{% target (@template.folders.default | append: "/" | append: title) %}\'.',
			headerSpan,
			file,
		);
	}

	installTemporalTokenizerExtensions();
	try {
		const parsed = parseArgListFromString(trimmed, file ?? undefined);
		assertNoDirectionModifiers(parsed, "'{% target %}' tag", (m) => new Error(m));
		assertNoAsClauses(parsed, "'{% target %}' tag", (m) => new Error(m));
		assertAllowedNamedKeys(
			parsed,
			ALLOWED_TARGET_NAMED_KEYS,
			"'{% target %}' tag",
			(m) => new Error(m),
		);

		if (parsed.positional.length === 0) {
			return failTargetArgs(
				"Missing positional path expression in '{% target %}' tag.",
				'Pass a target path before any named options, e.g., \'{% target "Projects/Kickoff", mode: "create" %}\'.',
				headerSpan,
				file,
			);
		}
		if (parsed.positional.length > 1) {
			return failTargetArgs(
				`Too many positional arguments (${String(parsed.positional.length)}) in '{% target ${trimmed} %}' tag.`,
				'Pass a single path expression (optionally followed by \', mode: "create"\'), e.g., \'{% target "Projects/Kickoff" %}\'.',
				headerSpan,
				file,
			);
		}

		const modeArg = parsed.named.find((n) => n.key === 'mode');
		return {
			ok: true,
			pathExpr: parsed.positional[0]!.expr,
			modeExpr: modeArg ? modeArg.expr : null,
		};
	} catch (err: unknown) {
		const trailingTabMatch = RETIRED_TRAILING_TAB_MODE_RE.exec(trimmed);
		if (trailingTabMatch) {
			const tabWord = trailingTabMatch[1]!;
			return failTargetArgs(
				`Trailing tab mode '${tabWord}' is not supported on '{% target %}'.`,
				`Move '${tabWord}' onto the opening codeblock fence ('\`\`\`rhizome ${tabWord}') and write '{% target ${trimmed.slice(0, trailingTabMatch.index).trim()} %}'.`,
				headerSpan,
				file,
			);
		}
		const msg = err instanceof Error ? err.message : String(err);
		return failTargetArgs(
			msg.endsWith('.') ? msg : `${msg}.`,
			"Pass a valid path expression (wrapping filter pipelines in '(...)') and optional ', mode: \"create\"'.",
			headerSpan,
			file,
		);
	}
}

/**
 * Registers the `{% target <Expr> [, mode: <Expr>] %}` tag on `liquid`.
 */
export function registerTargetTag(liquid: Liquid, getBinding: () => QueryTagBinding): void {
	class TargetTag extends Tag {
		public readonly pathExpr: ValueToken | null;
		public readonly modeExpr: ValueToken | null;
		private readonly headerSpan: SourceSpan;
		private readonly externalFile: string | null;

		public constructor(
			tagToken: TagToken,
			remainTokens: TopLevelToken[],
			liquidInstance: Liquid,
		) {
			super(tagToken, remainTokens, liquidInstance);

			const { env, originalSource } = getBinding();
			const externalFile =
				typeof tagToken.file === 'string' && tagToken.file.trim().length > 0
					? tagToken.file.trim()
					: null;
			const source =
				(externalFile !== null ? env.fileSources.get(externalFile) : originalSource) ??
				tagToken.input;
			const headerSpan = offsetRangeToSourceSpan(source, tagToken.begin, tagToken.end);

			this.headerSpan = headerSpan;
			this.externalFile = externalFile;

			const parsed = parseTargetTagArgs(tagToken.args, headerSpan, externalFile);
			if (parsed.ok) {
				this.pathExpr = parsed.pathExpr;
				this.modeExpr = parsed.modeExpr;
			} else {
				this.pathExpr = null;
				this.modeExpr = null;
				env.diagnostics.push(parsed.diagnostic);
			}
		}

		public async render(ctx: Context): Promise<void> {
			if (this.pathExpr === null) {
				return;
			}
			const evaluated = unwrapLiquidValue(await toPromise(evalToken(this.pathExpr, ctx)));
			const rawPathValue =
				evaluated instanceof TemporalDrop
					? evaluated.toString()
					: typeof evaluated === 'number' && Number.isFinite(evaluated)
						? String(evaluated)
						: typeof evaluated === 'boolean'
							? String(evaluated)
							: evaluated;

			if (this.modeExpr !== null) {
				const rawMode = unwrapLiquidValue(await toPromise(evalToken(this.modeExpr, ctx)));
				if (rawMode !== null && rawMode !== undefined) {
					const modeStr =
						typeof rawMode === 'string'
							? rawMode.trim()
							: typeof rawMode === 'number' || typeof rawMode === 'boolean'
								? String(rawMode)
								: JSON.stringify(rawMode);
					if (modeStr === 'active' || modeStr === 'closed') {
						throw new TaggedTemplateDiagnosticError(
							Object.freeze({
								code: 'INVALID_TARGET_PATH_ARGS',
								severity: 'error',
								issue: `Tab mode '${modeStr}' is not a valid 'mode:' option on '{% target %}'.`,
								hint: `Place '${modeStr}' on the opening codeblock fence ('\`\`\`rhizome ${modeStr}') instead.`,
								span: this.headerSpan,
								file: this.externalFile,
							}),
						);
					}
					if (RESERVED_PHASE4_MODES.has(modeStr)) {
						throw new TaggedTemplateDiagnosticError(
							Object.freeze({
								code: 'INVALID_TARGET_PATH_ARGS',
								severity: 'error',
								issue: `Target conflict mode '${modeStr}' is reserved for Phase-4 note mutation workflows.`,
								hint: "Omit 'mode:' or pass 'mode: \"create\"' in run-once note creation templates.",
								span: this.headerSpan,
								file: this.externalFile,
							}),
						);
					}
					if (modeStr !== 'create') {
						throw new TaggedTemplateDiagnosticError(
							Object.freeze({
								code: 'INVALID_TARGET_PATH_ARGS',
								severity: 'error',
								issue: `Unrecognized 'mode:' value '${modeStr}' in '{% target %}'.`,
								hint: "Pass 'mode: \"create\"' (or omit 'mode:' for the default creation mode).",
								span: this.headerSpan,
								file: this.externalFile,
							}),
						);
					}
				}
			}

			const state = readTemplateTargetState(ctx);
			const validated = normalizeAndValidateTargetPath(rawPathValue, {
				configDir: state?.configDir ?? null,
				rhizomeFolder: state?.rhizomeFolder ?? null,
				span: this.headerSpan,
				file: this.externalFile,
			});
			if (!validated.ok) {
				throw new TaggedTemplateDiagnosticError(validated.diagnostic);
			}

			if (state !== null) {
				applyTargetPathMutation(state, validated.path);
			}
		}

		public *arguments(): IterableIterator<ValueToken> {
			if (this.pathExpr !== null) {
				yield this.pathExpr;
			}
			if (this.modeExpr !== null) {
				yield this.modeExpr;
			}
		}
	}

	liquid.registerTag('target', TargetTag);
}
