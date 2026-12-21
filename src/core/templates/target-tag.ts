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
import {
	validatePass1TargetModeAndMarker,
	validatePass2TargetModeAndMarker,
} from './target-mode-options';
import { normalizeAndValidateTargetPath, TaggedTemplateDiagnosticError } from './target-path';
import { applyTargetPathMutation, readTemplateTargetState } from './template-target-state';
import {
	installTemporalTokenizerExtensions,
	TemporalDrop,
	unwrapLiquidValue,
} from './temporal-drop';
import type { TemplateDiagnostic } from './types';

export { TaggedTemplateDiagnosticError };

const ALLOWED_TARGET_NAMED_KEYS: ReadonlySet<string> = new Set(['mode', 'marker']);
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
 * Parses and validates `<Expr> [, mode: <Expr>, marker: <StrOrArrExpr>]` arguments for `{% target %}`.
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
			readonly markerExpr: ValueToken | null;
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
				"Pass a single path expression (optionally followed by ', mode: ...' and ', marker: ...'), e.g., '{% target \"Projects/Kickoff\" %}'.",
				headerSpan,
				file,
			);
		}

		const seenNamedKeys = new Set<string>();
		for (const nam of parsed.named) {
			if (seenNamedKeys.has(nam.key)) {
				return failTargetArgs(
					`Duplicate '${nam.key}:' option in '{% target %}' tag.`,
					`Specify '${nam.key}:' at most once (use an array literal such as '["prepend", "append"]' when combining values).`,
					headerSpan,
					file,
				);
			}
			seenNamedKeys.add(nam.key);
		}

		const modeArg = parsed.named.find((n) => n.key === 'mode');
		const markerArg = parsed.named.find((n) => n.key === 'marker');
		const modeExpr = modeArg ? modeArg.expr : null;
		const markerExpr = markerArg ? markerArg.expr : null;

		const staticValidation = validatePass1TargetModeAndMarker(
			modeExpr,
			markerExpr,
			headerSpan,
			file,
		);
		if (!staticValidation.ok) {
			return staticValidation;
		}

		return {
			ok: true,
			pathExpr: parsed.positional[0]!.expr,
			modeExpr,
			markerExpr,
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
			'Pass a valid path expression (wrapping filter pipelines in \'(...)\') and optional \', mode: "create" | "if_missing" | "prepend" | "append"\' / \', marker: "..."\'.',
			headerSpan,
			file,
		);
	}
}

/**
 * Registers the `{% target <Expr> [, mode: <Expr>, marker: <StrOrArrExpr>] %}` tag on `liquid`.
 */
export function registerTargetTag(liquid: Liquid, getBinding: () => QueryTagBinding): void {
	class TargetTag extends Tag {
		public readonly pathExpr: ValueToken | null;
		public readonly modeExpr: ValueToken | null;
		public readonly markerExpr: ValueToken | null;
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
				this.markerExpr = parsed.markerExpr;
			} else {
				this.pathExpr = null;
				this.modeExpr = null;
				this.markerExpr = null;
				env.diagnostics.push(parsed.diagnostic);
			}
		}

		public async render(ctx: Context): Promise<void> {
			if (this.pathExpr === null) {
				return;
			}
			const state = readTemplateTargetState(ctx);
			if (state && state.uncertainBranchDepth > 0) {
				throw new TaggedTemplateDiagnosticError(
					Object.freeze({
						code: 'TEMPLATE_RENDER_ERROR',
						severity: 'error',
						issue: "'{% target %}' cannot execute inside an uncertain '{% if %}' branch.",
						hint: "Collapse the condition with an explicit threshold (e.g. '>= 80%') before choosing a deterministic target note.",
						span: this.headerSpan,
						file: this.externalFile,
					}),
				);
			}
			if (state?.lockTargetPath === true) {
				state.targetReached = true;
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

			const rawMode =
				this.modeExpr !== null
					? unwrapLiquidValue(await toPromise(evalToken(this.modeExpr, ctx)))
					: undefined;
			const rawMarker =
				this.markerExpr !== null
					? unwrapLiquidValue(await toPromise(evalToken(this.markerExpr, ctx)))
					: undefined;

			const modeAndMarker = validatePass2TargetModeAndMarker(
				rawMode,
				this.markerExpr !== null,
				rawMarker,
				this.headerSpan,
				this.externalFile,
			);
			if (!modeAndMarker.ok) {
				throw new TaggedTemplateDiagnosticError(modeAndMarker.diagnostic);
			}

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
				await applyTargetPathMutation(
					state,
					validated.path,
					undefined,
					modeAndMarker.mode,
					modeAndMarker.markers,
					{ span: this.headerSpan, file: this.externalFile },
				);
			}
		}

		public *arguments(): IterableIterator<ValueToken> {
			if (this.pathExpr !== null) {
				yield this.pathExpr;
			}
			if (this.modeExpr !== null) {
				yield this.modeExpr;
			}
			if (this.markerExpr !== null) {
				yield this.markerExpr;
			}
		}
	}

	liquid.registerTag('target', TargetTag);
}
