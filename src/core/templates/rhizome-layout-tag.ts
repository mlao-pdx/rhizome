import type { SourceSpan } from '@core/search';
import {
	Tag,
	type Context,
	type Emitter,
	type Liquid,
	type Parser,
	type TagToken,
	type Template,
	type TopLevelToken,
	type ValueToken,
} from 'liquidjs';
import { offsetRangeToSourceSpan, type QueryTagBinding } from './query-tag';
import { installTemporalTokenizerExtensions } from './temporal-drop';
import { pushUncertainSeedOwner } from './uncertain-liquid-tokens';
import {
	evaluateBindingsIntoDetachedScope,
	type ParsedVarPathBinding,
	parseVarPathBindingsFromTokenizer,
} from './var-path-tag-args';

const BLOCK_MODE_OUTPUT = 0;
const BLOCK_MODE_STORE = 1;

/**
 * Registers Rhizome's `{% layout "<path>" [, <Expr> [as <VarPath>], ...] %}` and `{% layout none %}` tag.
 */
export function registerRhizomeLayoutTag(liquid: Liquid, getBinding: () => QueryTagBinding): void {
	class RhizomeLayoutTag extends Tag {
		public readonly file: string | undefined;
		public readonly fileSpan: SourceSpan | null;
		public readonly currentFile: string | undefined;
		public readonly bindings: readonly ParsedVarPathBinding[];
		public readonly templates: Template[];

		public constructor(
			token: TagToken,
			remainTokens: TopLevelToken[],
			liq: Liquid,
			parser: Parser,
		) {
			super(token, remainTokens, liq);
			installTemporalTokenizerExtensions();
			this.currentFile = token.file;
			const binding = getBinding();
			const externalFile =
				typeof token.file === 'string' && token.file.trim().length > 0
					? token.file.trim()
					: null;
			const source =
				(externalFile !== null
					? binding.env.fileSources.get(externalFile)
					: binding.originalSource) ?? token.input;

			this.tokenizer.skipBlank();
			if (this.tokenizer.end()) {
				throw this.tokenizer.error(
					`Expected static quoted layout filename or 'none' in '{% layout %}' (e.g. '{% layout "base" %}' or '{% layout none %}').`,
				);
			}

			const rem = this.tokenizer.remaining().trim();
			if (/^none(?:\s|$|,)/i.test(rem)) {
				const ident = this.tokenizer.readIdentifier();
				this.tokenizer.skipBlank();
				if (!this.tokenizer.end()) {
					throw this.tokenizer.error(
						`'{% layout ${ident.content} %}' does not accept extra arguments.`,
					);
				}
				this.file = undefined;
				this.fileSpan = null;
				this.bindings = Object.freeze([]);
				this.templates = parser.parseTokens(remainTokens);
				return;
			}

			const quoted = this.tokenizer.readQuoted();
			if (!quoted) {
				const badTok = rem.split(/[\s,]+/)[0] ?? rem;
				throw this.tokenizer.error(
					`Dynamic unquoted filename '${badTok}' is not supported in '{% layout %}'; pass a static quoted path such as '{% layout "${badTok}" %}' or '{% layout none %}'.`,
				);
			}
			if (quoted.content.trim().length === 0) {
				throw this.tokenizer.error(`Layout filename in '{% layout "" %}' cannot be empty.`);
			}

			this.file = quoted.content;
			this.fileSpan = offsetRangeToSourceSpan(source, quoted.begin, quoted.end);

			this.tokenizer.skipBlank();
			if (this.tokenizer.end()) {
				this.bindings = Object.freeze([]);
			} else {
				const afterQuote = this.tokenizer.remaining().trimStart();
				if (/^(?:with|for)\b/i.test(afterQuote)) {
					throw this.tokenizer.error(
						`'{% layout %}' does not support 'with' or 'for'; pass positional '<Expr> [as <VarPath>]' bindings after a comma.`,
					);
				}
				if (this.tokenizer.peek() !== ',') {
					throw this.tokenizer.error(
						`Expected ',' after layout filename "${this.file}" in '{% layout %}'.`,
					);
				}
				this.tokenizer.advance();
				this.tokenizer.skipBlank();
				if (this.tokenizer.end()) {
					throw this.tokenizer.error(
						`Expected '<Expr> [as <VarPath>]' after ',' in '{% layout "${this.file}", ... %}'.`,
					);
				}
				this.bindings = parseVarPathBindingsFromTokenizer(
					this.tokenizer,
					source,
					'layout',
					{
						minBindings: 1,
					},
				);
			}

			this.templates = parser.parseTokens(remainTokens);
		}

		public *render(ctx: Context, emitter: Emitter): Generator<unknown, void, unknown> {
			const { renderer } = this.liquid;
			if (this.file === undefined) {
				ctx.setRegister('blockMode', BLOCK_MODE_OUTPUT);
				yield renderer.renderTemplates(this.templates, ctx, emitter);
				return;
			}

			const layoutTemplates = (yield this.liquid._parseLayoutFile(
				this.file,
				ctx.sync,
				this.currentFile,
			)) as Template[];
			const layoutScope = yield* evaluateBindingsIntoDetachedScope(this.bindings, ctx, {
				seedOuterPlainContainers: true,
			});

			ctx.setRegister('blockMode', BLOCK_MODE_STORE);
			const html: unknown = yield renderer.renderTemplates(this.templates, ctx);
			const blocks = ctx.getRegister('blocks', {}) as Record<
				string,
				(parent: unknown, out: Emitter) => void
			>;
			if (blocks[''] === undefined) {
				blocks[''] = (_parent, out) => out.write(html);
			}
			ctx.setRegister('blockMode', BLOCK_MODE_OUTPUT);

			const firstTokFile = layoutTemplates[0]?.token?.file;
			const seedOwner =
				typeof firstTokFile === 'string' && firstTokFile.trim().length > 0
					? `partial:${firstTokFile.trim()}`
					: null;

			ctx.push(layoutScope);
			const popOwner = seedOwner !== null ? pushUncertainSeedOwner(ctx, seedOwner) : null;
			try {
				yield renderer.renderTemplates(layoutTemplates, ctx, emitter);
			} finally {
				popOwner?.();
				ctx.pop();
			}
		}

		public *children(
			partials: boolean,
			sync: boolean,
		): Generator<unknown, Template[], unknown> {
			const out = this.templates.slice();
			if (partials && typeof this.file === 'string') {
				const parsed = (yield this.liquid._parseLayoutFile(
					this.file,
					sync,
					this.currentFile,
				)) as Template[];
				out.push(...parsed);
			}
			return out;
		}

		public *arguments(): IterableIterator<ValueToken> {
			for (const b of this.bindings) {
				yield b.expr;
			}
		}

		public partialScope():
			| {
					name: string;
					isolated: boolean;
					scope: Array<string | [string, ValueToken]>;
			  }
			| undefined {
			if (typeof this.file !== 'string') return undefined;
			const scope: Array<string | [string, ValueToken]> = [];
			for (const b of this.bindings) {
				const root = b.staticSegments?.[0];
				if (root) scope.push([root, b.expr]);
			}
			return { name: this.file, isolated: false, scope };
		}
	}

	liquid.registerTag('layout', RhizomeLayoutTag);
}
