import type { SourceSpan } from '@core/search';
import {
	evalQuotedToken,
	evalToken,
	type Context,
	type Emitter,
	type Liquid,
	type Parser,
	Tag,
	type TagToken,
	type Template,
	type TopLevelToken,
	toPromise,
	TypeGuards,
	type ValueToken,
} from 'liquidjs';
import {
	type HeadingLevelSpec,
	parseHeadingLevelSpec,
	resolveHeadingLevel,
} from './heading-filter';
import { offsetRangeToSourceSpan, type QueryTagBinding } from './query-tag';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	parseArgListFromString,
} from './rhizome-arg-parser';
import { TaggedTemplateDiagnosticError } from './target-tag';
import {
	getOrCreateContextHeadingState,
	installTemporalTokenizerExtensions,
	unwrapLiquidValue,
} from './temporal-drop';
import type { TemplateDiagnostic } from './types';

function failHeadingArgs(
	issue: string,
	hint: string,
	span: SourceSpan,
	file: string | null,
): { readonly ok: false; readonly diagnostic: TemplateDiagnostic } {
	return {
		ok: false,
		diagnostic: Object.freeze({
			code: 'INVALID_HEADING_TAG_ARGS',
			severity: 'error',
			issue,
			hint,
			span,
			file,
		}),
	};
}

/**
 * Parses and validates `<Expr>` for a `{% heading <Expr> %}` opening tag.
 * Supports static integers `1`..`6`, static quoted `"promote"` / `"demote"`, and dynamic
 * expressions such as `(base + 1)` or `levelVar`.
 */
export function parseHeadingTagArgs(
	rawArgs: string,
	headerSpan: SourceSpan,
	file: string | null = null,
):
	| {
			readonly ok: true;
			readonly expr: ValueToken;
			readonly staticSpec: HeadingLevelSpec | null;
	  }
	| { readonly ok: false; readonly diagnostic: TemplateDiagnostic } {
	const trimmed = rawArgs.trim();
	if (trimmed.length === 0) {
		return failHeadingArgs(
			"Missing heading level expression in '{% heading %}' tag.",
			"Pass an integer 1..6, '\"promote\"', '\"demote\"', or a parenthesized expression, e.g., '{% heading 2 %}', '{% heading \"demote\" %}', or '{% heading (base + 1) %}'.",
			headerSpan,
			file,
		);
	}

	installTemporalTokenizerExtensions();
	try {
		const parsed = parseArgListFromString(trimmed, file ?? undefined);
		assertNoDirectionModifiers(parsed, "'{% heading %}' tag", (m) => new Error(m));
		assertNoAsClauses(parsed, "'{% heading %}' tag", (m) => new Error(m));
		assertAllowedNamedKeys(parsed, new Set(), "'{% heading %}' tag", (m) => new Error(m));

		if (parsed.positional.length !== 1) {
			return failHeadingArgs(
				`Expected a single heading level expression in '{% heading ${trimmed} %}' tag.`,
				"Pass a single expression ('1'..'6', '\"promote\"', '\"demote\"', or '(base + 1)').",
				headerSpan,
				file,
			);
		}

		const expr = parsed.positional[0]!.expr;
		if (TypeGuards.isNumberToken(expr) || TypeGuards.isLiteralToken(expr)) {
			const spec = parseHeadingLevelSpec(expr.getText());
			if (spec === null) {
				return failHeadingArgs(
					`Invalid heading level '${expr.getText()}' in '{% heading %}' tag.`,
					'Heading level must be an integer from 1 to 6, \'"promote"\', or \'"demote"\'.',
					headerSpan,
					file,
				);
			}
			return { ok: true, expr, staticSpec: spec };
		}

		if (TypeGuards.isQuotedToken(expr)) {
			const strVal = evalQuotedToken(expr);
			const spec = parseHeadingLevelSpec(strVal);
			if (spec === null) {
				return failHeadingArgs(
					`Invalid heading level '${expr.getText()}' in '{% heading %}' tag.`,
					'Quoted heading step must be \'"promote"\' or \'"demote"\' (or use an unquoted integer 1..6).',
					headerSpan,
					file,
				);
			}
			return { ok: true, expr, staticSpec: spec };
		}

		return { ok: true, expr, staticSpec: null };
	} catch (err: unknown) {
		const msg = err instanceof Error ? err.message : String(err);
		return failHeadingArgs(
			msg.endsWith('.') ? msg : `${msg}.`,
			"Pass an integer 1..6, '\"promote\"', '\"demote\"', or wrap arithmetic in '(...)', e.g., '{% heading (base + 1) %}'.",
			headerSpan,
			file,
		);
	}
}

/**
 * Registers the `{% heading <Expr> %} ... {% endheading %}` block tag on `liquid`.
 */
export function registerHeadingTag(liquid: Liquid, getBinding: () => QueryTagBinding): void {
	class HeadingBlockTag extends Tag {
		public readonly templates: Template[] = [];
		public readonly expr: ValueToken | null;
		public readonly staticSpec: HeadingLevelSpec | null;
		private readonly headerSpan: SourceSpan;
		private readonly externalFile: string | null;

		public constructor(
			tagToken: TagToken,
			remainTokens: TopLevelToken[],
			liquidInstance: Liquid,
			parser: Parser,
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

			const parsedArgs = parseHeadingTagArgs(tagToken.args, headerSpan, externalFile);
			if (parsedArgs.ok) {
				this.expr = parsedArgs.expr;
				this.staticSpec = parsedArgs.staticSpec;
			} else {
				this.expr = null;
				this.staticSpec = null;
				env.diagnostics.push(parsedArgs.diagnostic);
			}

			let endTagToken: TagToken | null = null;
			const stream = parser
				.parseStream(remainTokens)
				.on('tag:endheading', (tok: TagToken) => {
					endTagToken = tok;
					stream.stop();
				})
				.on('template', (tpl: Template) => {
					this.templates.push(tpl);
				});
			stream.start();

			if (!endTagToken) {
				env.diagnostics.push(
					Object.freeze({
						code: 'TEMPLATE_SYNTAX_ERROR',
						severity: 'error',
						issue: `Unclosed '${tagToken.getText()}' block; missing '{% endheading %}'.`,
						hint: "Close the heading block with '{% endheading %}'.",
						span: headerSpan,
						file: externalFile,
					}),
				);
				return;
			}

			const closingTok: TagToken = endTagToken;
			if (closingTok.args.trim().length > 0) {
				const endSpan = offsetRangeToSourceSpan(source, closingTok.begin, closingTok.end);
				env.diagnostics.push(
					Object.freeze({
						code: 'TEMPLATE_SYNTAX_ERROR',
						severity: 'error',
						issue: `Unexpected arguments '${closingTok.args.trim()}' in '{% endheading %}' tag.`,
						hint: "Use '{% endheading %}' with no arguments.",
						span: endSpan,
						file: externalFile,
					}),
				);
			}
		}

		public async render(ctx: Context, emitter: Emitter): Promise<void> {
			if (this.expr === null) {
				return;
			}
			let resolvedSpec: HeadingLevelSpec | null = this.staticSpec;
			if (resolvedSpec === null) {
				const evaluated = unwrapLiquidValue(await toPromise(evalToken(this.expr, ctx)));
				resolvedSpec = parseHeadingLevelSpec(evaluated);
				if (resolvedSpec === null) {
					const rawText = this.expr.getText().trim();
					const unquotedKeywordHint =
						rawText === 'promote' || rawText === 'demote'
							? `Quote '${rawText}' as a string literal ('{% heading "${rawText}" %}') or define variable '${rawText}'.`
							: 'Heading level must evaluate to an integer from 1 to 6, \'"promote"\', or \'"demote"\'.';
					const displayEval =
						typeof evaluated === 'string' ||
						typeof evaluated === 'number' ||
						typeof evaluated === 'boolean'
							? String(evaluated)
							: JSON.stringify(evaluated ?? null);
					throw new TaggedTemplateDiagnosticError(
						Object.freeze({
							code: 'INVALID_HEADING_TAG_ARGS',
							severity: 'error',
							issue: `Invalid heading level '${displayEval}' evaluated from '${rawText}' in '{% heading %}' tag.`,
							hint: unquotedKeywordHint,
							span: this.headerSpan,
							file: this.externalFile,
						}),
					);
				}
			}

			const state = getOrCreateContextHeadingState(ctx);
			const previousLevel = state.level;
			state.level = resolveHeadingLevel(previousLevel, resolvedSpec);
			try {
				await toPromise(this.liquid.renderer.renderTemplates(this.templates, ctx, emitter));
			} finally {
				state.level = previousLevel;
			}
		}

		public *arguments(): IterableIterator<ValueToken> {
			if (this.expr !== null) {
				yield this.expr;
			}
		}

		// eslint-disable-next-line require-yield -- LiquidJS Tag.children generator signature
		public *children(): Generator<unknown, Template[], unknown> {
			return this.templates;
		}
	}

	liquid.registerTag('heading', HeadingBlockTag);
}
