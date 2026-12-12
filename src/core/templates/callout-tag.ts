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
	TypeGuards,
	type ValueToken,
} from 'liquidjs';
import { isDurationDropInstance } from './duration-drop';
import { shiftCursorRangesThroughCallout } from './cursor-tag';
import { offsetRangeToSourceSpan, type QueryTagBinding } from './query-tag';
import {
	checkFilterOutputSize,
	createTemplateOutputLimitError,
	CURSOR_TRACKING_EMITTER_SYMBOL,
	type CursorTrackingEmitter,
	forwardChunkCursorsToEmitter,
	isCursorTrackingEmitter,
	MAX_TEMPLATE_OUTPUT_CHARS,
	stringifyChunkWithBudget,
} from './render-limits';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	parseArgListFromString,
} from './rhizome-arg-parser';
import { TaggedTemplateDiagnosticError } from './target-tag';
import { readActiveRenderBudget } from './template-target-state';
import {
	installTemporalTokenizerExtensions,
	TemporalDrop,
	unwrapLiquidValue,
} from './temporal-drop';
import type { CursorSelectionRange, TemplateDiagnostic } from './types';

export type CalloutFoldMode = 'open' | 'closed';

const ALLOWED_CALLOUT_NAMED_KEYS: ReadonlySet<string> = new Set(['fold']);

function makeCalloutDiag(
	issue: string,
	hint: string,
	span: SourceSpan,
	file: string | null,
): TemplateDiagnostic {
	return Object.freeze({
		code: 'INVALID_CALLOUT_TAG_ARGS',
		severity: 'error',
		issue,
		hint,
		span,
		file,
	});
}

function parseCalloutFoldLiteral(raw: string): CalloutFoldMode | null {
	const cleaned = raw.trim().toLowerCase();
	return cleaned === 'open' || cleaned === 'closed' ? cleaned : null;
}

/**
 * Parses and validates `<ArgList>` for `{% callout [<TypeExpr> [, <TitleExpr>]] [, fold: "open" | "closed"] %}`.
 */
export function parseCalloutTagArgs(
	rawArgs: string,
	headerSpan: SourceSpan,
	file: string | null = null,
):
	| {
			readonly ok: true;
			readonly typeExpr: ValueToken | null;
			readonly titleExpr: ValueToken | null;
			readonly foldExpr: ValueToken | null;
			readonly staticFold: CalloutFoldMode | null;
	  }
	| { readonly ok: false; readonly diagnostic: TemplateDiagnostic } {
	const trimmed = rawArgs.trim();
	if (trimmed.length === 0) {
		return { ok: true, typeExpr: null, titleExpr: null, foldExpr: null, staticFold: null };
	}

	installTemporalTokenizerExtensions();
	try {
		const parsed = parseArgListFromString(trimmed, file ?? undefined);
		assertNoDirectionModifiers(parsed, "'{% callout %}' tag", (m) => new Error(m));
		assertNoAsClauses(parsed, "'{% callout %}' tag", (m) => new Error(m));
		assertAllowedNamedKeys(
			parsed,
			ALLOWED_CALLOUT_NAMED_KEYS,
			"'{% callout %}' tag",
			(m) => new Error(m),
		);

		if (parsed.positional.length > 2) {
			return {
				ok: false,
				diagnostic: makeCalloutDiag(
					`Expected at most 2 positional arguments ('[<TypeExpr> [, <TitleExpr>]]') in '{% callout ${trimmed} %}' tag.`,
					`Pass at most '<TypeExpr>' and '<TitleExpr>' plus optional 'fold: "open" | "closed"' (e.g. '{% callout "warning", "Heads up", fold: "open" %}').`,
					headerSpan,
					file,
				),
			};
		}

		const foldNamed = parsed.named.find((n) => n.key === 'fold');
		let staticFold: CalloutFoldMode | null = null;
		if (foldNamed !== undefined) {
			const foldTok = foldNamed.expr;
			if (TypeGuards.isQuotedToken(foldTok)) {
				const strVal = evalQuotedToken(foldTok);
				staticFold = parseCalloutFoldLiteral(strVal);
				if (staticFold === null) {
					const hint =
						strVal.trim() === '+' || strVal.trim() === '-'
							? `Use 'fold: "open"' (for '+') or 'fold: "closed"' (for '-') instead of '${foldTok.getText()}'.`
							: `Option 'fold:' must be '"open"' or '"closed"'.`;
					return {
						ok: false,
						diagnostic: makeCalloutDiag(
							`Invalid 'fold:' value ${foldTok.getText()} in '{% callout %}' tag.`,
							hint,
							headerSpan,
							file,
						),
					};
				}
			} else if (
				TypeGuards.isNumberToken(foldTok) ||
				TypeGuards.isRangeToken(foldTok) ||
				(TypeGuards.isLiteralToken(foldTok) && foldTok.getText() !== 'null')
			) {
				return {
					ok: false,
					diagnostic: makeCalloutDiag(
						`Invalid 'fold:' value '${foldTok.getText()}' in '{% callout %}' tag.`,
						`Option 'fold:' must evaluate to '"open"' or '"closed"'.`,
						headerSpan,
						file,
					),
				};
			}
		}

		return {
			ok: true,
			typeExpr: parsed.positional[0]?.expr ?? null,
			titleExpr: parsed.positional[1]?.expr ?? null,
			foldExpr: foldNamed?.expr ?? null,
			staticFold,
		};
	} catch (err: unknown) {
		const msg = err instanceof Error ? err.message : String(err);
		return {
			ok: false,
			diagnostic: makeCalloutDiag(
				msg.endsWith('.') ? msg : `${msg}.`,
				`Use '{% callout [<TypeExpr> [, <TitleExpr>]] [, fold: "open" | "closed"] %}' and wrap complex expressions in '(...)'.`,
				headerSpan,
				file,
			),
		};
	}
}

function coerceHeaderScalar(raw: unknown): string {
	const u = unwrapLiquidValue(raw);
	if (u === null || u === undefined) return '';
	if (typeof u === 'string') return u;
	if (u instanceof TemporalDrop || isDurationDropInstance(u)) return u.toString();
	if (typeof u === 'number' || typeof u === 'boolean') return String(u);
	return '';
}

class CalloutLocalEmitter implements CursorTrackingEmitter {
	public readonly [CURSOR_TRACKING_EMITTER_SYMBOL] = true as const;
	public readonly cursorRanges: CursorSelectionRange[] = [];
	public buffer = '';
	private readonly maxOutputChars: number;

	public constructor(maxOutputChars: number = MAX_TEMPLATE_OUTPUT_CHARS) {
		this.maxOutputChars = maxOutputChars;
	}

	public write(html: unknown): void {
		const maxAllowed = this.maxOutputChars - this.buffer.length;
		if (maxAllowed < 0) {
			throw createTemplateOutputLimitError(this.maxOutputChars);
		}
		const chunk = stringifyChunkWithBudget(html, maxAllowed, this.maxOutputChars);
		forwardChunkCursorsToEmitter(this, html);
		if (chunk.length > 0) this.buffer += chunk;
	}
}

/**
 * Formats the opening `> [!type]± Title` line of an Obsidian callout block.
 */
export function formatCalloutHeaderLine(
	rawType: string,
	rawTitle: string,
	fold: CalloutFoldMode | null,
): string {
	const cleanType = rawType
		.replace(/\r\n|\r|\n/g, ' ')
		.replace(/[[\]]+/g, '')
		.trim();
	const effectiveType = cleanType.length > 0 ? cleanType : 'note';
	const foldSuffix = fold === 'open' ? '+' : fold === 'closed' ? '-' : '';
	const cleanTitle = rawTitle.replace(/\r\n|\r|\n/g, ' ').trim();
	return cleanTitle.length > 0
		? `> [!${effectiveType}]${foldSuffix} ${cleanTitle}`
		: `> [!${effectiveType}]${foldSuffix}`;
}

/**
 * Formats a rendered callout header + verbatim inner body into an Obsidian callout block.
 */
export function formatCalloutBlockMarkdown(
	rawType: string,
	rawTitle: string,
	fold: CalloutFoldMode | null,
	innerBody: string,
	maxOutputChars: number = MAX_TEMPLATE_OUTPUT_CHARS,
): string {
	const headerLine = formatCalloutHeaderLine(rawType, rawTitle, fold);
	if (innerBody.length === 0) return headerLine;

	const rawLines = innerBody.split(/\r\n|\r|\n/);
	const outLines: string[] = new Array<string>(rawLines.length + 1);
	outLines[0] = headerLine;
	let totalChars = headerLine.length;
	for (let i = 0; i < rawLines.length; i++) {
		const ln = rawLines[i]!;
		const prefixed = ln.length > 0 ? `> ${ln}` : '>';
		totalChars += 1 + prefixed.length;
		checkFilterOutputSize(totalChars, maxOutputChars);
		outLines[i + 1] = prefixed;
	}
	return outLines.join('\n');
}

/**
 * Registers `{% callout [<TypeExpr> [, <TitleExpr>]] [, fold: "open" | "closed"] %} ... {% endcallout %}`.
 */
export function registerCalloutTag(liquid: Liquid, getBinding: () => QueryTagBinding): void {
	class CalloutBlockTag extends Tag {
		public readonly templates: Template[] = [];
		public readonly typeExpr: ValueToken | null;
		public readonly titleExpr: ValueToken | null;
		public readonly foldExpr: ValueToken | null;
		private readonly staticFold: CalloutFoldMode | null;
		private readonly headerSpan: SourceSpan;
		private readonly externalFile: string | null;

		public constructor(
			tagToken: TagToken,
			remainTokens: TopLevelToken[],
			liq: Liquid,
			parser: Parser,
		) {
			super(tagToken, remainTokens, liq);
			const { env, originalSource } = getBinding();
			const extFile =
				typeof tagToken.file === 'string' && tagToken.file.trim().length > 0
					? tagToken.file.trim()
					: null;
			const source =
				(extFile !== null ? env.fileSources.get(extFile) : originalSource) ??
				tagToken.input;
			this.headerSpan = offsetRangeToSourceSpan(source, tagToken.begin, tagToken.end);
			this.externalFile = extFile;

			const parsedArgs = parseCalloutTagArgs(tagToken.args, this.headerSpan, extFile);
			if (parsedArgs.ok) {
				this.typeExpr = parsedArgs.typeExpr;
				this.titleExpr = parsedArgs.titleExpr;
				this.foldExpr = parsedArgs.foldExpr;
				this.staticFold = parsedArgs.staticFold;
			} else {
				this.typeExpr = null;
				this.titleExpr = null;
				this.foldExpr = null;
				this.staticFold = null;
				env.diagnostics.push(parsedArgs.diagnostic);
			}

			let endTok: TagToken | null = null;
			const stream = parser
				.parseStream(remainTokens)
				.on('tag:endcallout', (tok: TagToken) => {
					endTok = tok;
					stream.stop();
				})
				.on('template', (tpl: Template) => {
					this.templates.push(tpl);
				});
			stream.start();

			if (!endTok) {
				env.diagnostics.push(
					Object.freeze({
						code: 'TEMPLATE_SYNTAX_ERROR',
						severity: 'error',
						issue: `Unclosed '${tagToken.getText()}' block; missing '{% endcallout %}'.`,
						hint: "Close the callout block with '{% endcallout %}'.",
						span: this.headerSpan,
						file: extFile,
					}),
				);
				return;
			}
			const closingTok: TagToken = endTok;
			if (closingTok.args.trim().length > 0) {
				env.diagnostics.push(
					Object.freeze({
						code: 'TEMPLATE_SYNTAX_ERROR',
						severity: 'error',
						issue: `Unexpected arguments '${closingTok.args.trim()}' in '{% endcallout %}' tag.`,
						hint: "Use '{% endcallout %}' with no arguments.",
						span: offsetRangeToSourceSpan(source, closingTok.begin, closingTok.end),
						file: extFile,
					}),
				);
			}
		}

		public *render(ctx: Context, emitter: Emitter): Generator<unknown, void, unknown> {
			const rawType =
				this.typeExpr !== null
					? coerceHeaderScalar(yield evalToken(this.typeExpr, ctx))
					: 'note';
			const rawTitle =
				this.titleExpr !== null
					? coerceHeaderScalar(yield evalToken(this.titleExpr, ctx))
					: '';
			let resolvedFold: CalloutFoldMode | null = this.staticFold;
			if (resolvedFold === null && this.foldExpr !== null) {
				const unwrappedFold = unwrapLiquidValue(yield evalToken(this.foldExpr, ctx));
				const foldText = this.foldExpr.getText().trim();
				if (
					(unwrappedFold === null || unwrappedFold === undefined) &&
					(foldText === 'open' || foldText === 'closed')
				) {
					throw new TaggedTemplateDiagnosticError(
						makeCalloutDiag(
							`Unquoted '${foldText}' evaluated to null in '{% callout %}' ('fold:').`,
							`Quote '${foldText}' as a string literal ('fold: "${foldText}"') or define variable '${foldText}'.`,
							this.headerSpan,
							this.externalFile,
						),
					);
				}
				if (unwrappedFold !== null && unwrappedFold !== undefined && unwrappedFold !== '') {
					resolvedFold =
						typeof unwrappedFold === 'string'
							? parseCalloutFoldLiteral(unwrappedFold)
							: null;
					if (resolvedFold === null) {
						const foldLabel =
							typeof unwrappedFold === 'string' ||
							typeof unwrappedFold === 'number' ||
							typeof unwrappedFold === 'boolean'
								? String(unwrappedFold)
								: typeof unwrappedFold;
						throw new TaggedTemplateDiagnosticError(
							makeCalloutDiag(
								`Invalid 'fold:' value '${foldLabel}' in '{% callout %}' tag.`,
								`Option 'fold:' must evaluate to '"open"' or '"closed"'.`,
								this.headerSpan,
								this.externalFile,
							),
						);
					}
				}
			}

			const maxOutputChars = readActiveRenderBudget(ctx).maxOutputChars;
			const localEmitter = new CalloutLocalEmitter(maxOutputChars);
			yield this.liquid.renderer.renderTemplates(this.templates, ctx, localEmitter);
			const formatted = formatCalloutBlockMarkdown(
				rawType,
				rawTitle,
				resolvedFold,
				localEmitter.buffer,
				maxOutputChars,
			);
			if (localEmitter.cursorRanges.length > 0 && isCursorTrackingEmitter(emitter)) {
				const headerLine = formatCalloutHeaderLine(rawType, rawTitle, resolvedFold);
				const shifted = shiftCursorRangesThroughCallout(
					headerLine,
					localEmitter.buffer,
					localEmitter.cursorRanges,
				);
				const baseOffset = emitter.buffer.length;
				for (const r of shifted) {
					emitter.cursorRanges.push(
						Object.freeze({
							anchor: baseOffset + r.anchor,
							head: baseOffset + r.head,
						}),
					);
				}
			}
			emitter.write(formatted);
		}

		public *arguments(): IterableIterator<ValueToken> {
			if (this.typeExpr !== null) yield this.typeExpr;
			if (this.titleExpr !== null) yield this.titleExpr;
			if (this.foldExpr !== null) yield this.foldExpr;
		}

		// eslint-disable-next-line require-yield -- LiquidJS Tag.children generator signature
		public *children(): Generator<unknown, Template[], unknown> {
			return this.templates;
		}
	}

	liquid.registerTag('callout', CalloutBlockTag);
}
