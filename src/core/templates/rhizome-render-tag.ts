import type { SourceSpan } from '@core/search';
import {
	Tag,
	type Context,
	type Emitter,
	type Liquid,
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

/**
 * Registers Rhizome's `{% render "<path>" [, <Expr> [as <VarPath>], ...] %}` tag:
 * - Requires a static quoted partial filename `"<path>"` (rejecting unquoted dynamic filenames).
 * - Evaluates `0+` positional `<Expr> [as <VarPath>]` bindings in the caller scope and binds
 *   them into the isolated partial scope (`ctx.spawn(partialScope)`).
 * - Rejects legacy `with`, `for`, `key: val`, and `key=val` syntax with migration hints.
 */
export function registerRhizomeRenderTag(liquid: Liquid, getBinding: () => QueryTagBinding): void {
	class RhizomeRenderTag extends Tag {
		public readonly file: string;
		public readonly fileSpan: SourceSpan;
		public readonly currentFile: string | undefined;
		public readonly bindings: readonly ParsedVarPathBinding[];

		public constructor(token: TagToken, remainTokens: TopLevelToken[], liq: Liquid) {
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
					`Expected static quoted partial filename in '{% render %}' (e.g. '{% render "card" %}').`,
				);
			}

			const quoted = this.tokenizer.readQuoted();
			if (!quoted) {
				const rem = this.tokenizer.remaining().trim();
				const badTok = rem.split(/[\s,]+/)[0] ?? rem;
				throw this.tokenizer.error(
					`Dynamic unquoted filename '${badTok}' is not supported in '{% render %}'; pass a static quoted path such as '{% render "${badTok}" %}'.`,
				);
			}
			if (quoted.content.trim().length === 0) {
				throw this.tokenizer.error(
					`Partial filename in '{% render "" %}' cannot be empty.`,
				);
			}

			this.file = quoted.content;
			this.fileSpan = offsetRangeToSourceSpan(source, quoted.begin, quoted.end);

			this.tokenizer.skipBlank();
			if (this.tokenizer.end()) {
				this.bindings = Object.freeze([]);
				return;
			}

			const afterQuote = this.tokenizer.remaining().trimStart();
			if (/^with\b/i.test(afterQuote)) {
				throw this.tokenizer.error(
					`'{% render %}' does not support 'with'; pass positional '<Expr> [as <VarPath>]' after a comma (e.g. '{% render "${this.file}", item %}').`,
				);
			}
			if (/^for\b/i.test(afterQuote)) {
				throw this.tokenizer.error(
					`'{% render %}' does not support 'for ... as ...'; wrap '{% render "${this.file}", item %}' inside an explicit '{% for item in items %}' loop.`,
				);
			}
			if (this.tokenizer.peek() !== ',') {
				throw this.tokenizer.error(
					`Expected ',' after partial filename "${this.file}" in '{% render %}'.`,
				);
			}
			this.tokenizer.advance();
			this.tokenizer.skipBlank();
			if (this.tokenizer.end()) {
				throw this.tokenizer.error(
					`Expected '<Expr> [as <VarPath>]' after ',' in '{% render "${this.file}", ... %}'.`,
				);
			}

			this.bindings = parseVarPathBindingsFromTokenizer(this.tokenizer, source, 'render', {
				minBindings: 1,
			});
		}

		public *render(ctx: Context, emitter: Emitter): Generator<unknown, void, unknown> {
			const templates = (yield this.liquid._parsePartialFile(
				this.file,
				ctx.sync,
				this.currentFile,
			)) as Template[];

			const partialScope = yield* evaluateBindingsIntoDetachedScope(this.bindings, ctx, {
				seedOuterPlainContainers: false,
			});
			const childCtx = ctx.spawn(partialScope);
			childCtx.setRegister('blockMode', BLOCK_MODE_OUTPUT);

			const firstTokFile = templates[0]?.token?.file;
			const seedOwner =
				typeof firstTokFile === 'string' && firstTokFile.trim().length > 0
					? `partial:${firstTokFile.trim()}`
					: null;

			const popOwner =
				seedOwner !== null ? pushUncertainSeedOwner(childCtx, seedOwner) : null;
			try {
				yield this.liquid.renderer.renderTemplates(templates, childCtx, emitter);
			} finally {
				popOwner?.();
			}
		}

		public *children(
			partials: boolean,
			sync: boolean,
		): Generator<unknown, Template[], unknown> {
			if (!partials) return [];
			return (yield this.liquid._parsePartialFile(
				this.file,
				sync,
				this.currentFile,
			)) as Template[];
		}

		public *arguments(): IterableIterator<ValueToken> {
			for (const b of this.bindings) {
				yield b.expr;
			}
		}

		public partialScope(): {
			name: string;
			isolated: boolean;
			scope: Array<string | [string, ValueToken]>;
		} {
			const scope: Array<string | [string, ValueToken]> = [];
			for (const b of this.bindings) {
				const root = b.staticSegments?.[0];
				if (root) scope.push([root, b.expr]);
			}
			return { name: this.file, isolated: true, scope };
		}
	}

	liquid.registerTag('render', RhizomeRenderTag);
}
