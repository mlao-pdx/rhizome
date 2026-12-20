import {
	evalQuotedToken,
	evalToken,
	Tag,
	TypeGuards,
	type Context,
	type Emitter,
	type Liquid,
	type TagToken,
	type Template,
	type TopLevelToken,
	type ValueToken,
} from 'liquidjs';
import { parseArgListFromTokenizer, type ParsedNamedArg } from './rhizome-arg-parser';
import { assertWritableUserIdentifier } from './rhizome-context-scope';
import { pushUncertainSeedOwner } from './uncertain-liquid-tokens';

export class RhizomeRenderTag extends Tag {
	public readonly file: string | ValueToken | undefined;
	public readonly currentFile?: string;
	public readonly namedParams: readonly ParsedNamedArg[];

	public constructor(token: TagToken, remainTokens: TopLevelToken[], liquid: Liquid) {
		super(token, remainTokens, liquid);
		if (typeof token.file === 'string') {
			this.currentFile = token.file;
		}
		const tokenizer = this.tokenizer;
		tokenizer.skipBlank();
		const fileTok = tokenizer.readValue();
		if (!fileTok) {
			throw tokenizer.error("Missing partial filename in '{% render %}' tag.");
		}
		if (fileTok.getText() === 'none') {
			this.file = undefined;
		} else if (TypeGuards.isQuotedToken(fileTok)) {
			this.file = evalQuotedToken(fileTok);
		} else {
			this.file = fileTok;
		}

		const params: ParsedNamedArg[] = [];
		tokenizer.skipBlank();
		if (!tokenizer.end()) {
			const savedPos = tokenizer.p;
			const maybeKw = tokenizer.readIdentifier();
			if (
				maybeKw.content === 'with' ||
				maybeKw.content === 'for' ||
				maybeKw.content === 'as'
			) {
				tokenizer.skipBlank();
				if (tokenizer.peek() !== ':') {
					const partialLabel =
						typeof this.file === 'string'
							? `"${this.file}"`
							: fileTok.getText() || '"partial"';
					const replacementHint =
						maybeKw.content === 'for'
							? `Wrap '{% render ${partialLabel}, item: x %}' inside '{% for x in ... %}...{% endfor %}' instead of retired 'for'.`
							: `Pass explicit ', key: <Expr>' named arguments instead of retired '${maybeKw.content}'.`;
					const err = tokenizer.error(
						`Legacy '${maybeKw.content}' syntax on '{% render %}' is retired.`,
						savedPos,
					) as Error & { hint?: string };
					err.hint = replacementHint;
					throw err;
				}
			}
			tokenizer.p = savedPos;

			if (tokenizer.peek() !== ',') {
				throw tokenizer.error(
					`Expected ',' after partial filename in '{% render %}', got ${tokenizer.snapshot()}.`,
				);
			}
			tokenizer.advance(1);
			const parsed = parseArgListFromTokenizer(tokenizer, {
				stopAtFilterDelimiters: false,
				requireNonEmpty: true,
			});
			if (parsed.positional.length > 0) {
				throw tokenizer.error(
					`Positional argument '${parsed.positional[0]!.rawExpr}' is not supported in '{% render %}': pass named 'key: value' parameters.`,
				);
			}
			const seen = new Set<string>();
			for (const nam of parsed.named) {
				if (seen.has(nam.key)) {
					throw tokenizer.error(
						`Duplicate parameter '${nam.key}:' in '{% render %}' tag.`,
						nam.begin,
					);
				}
				seen.add(nam.key);

				if (nam.key === 'for') {
					const alias = nam.targetPath?.segments[0] ?? 'item';
					const partialLabel =
						typeof this.file === 'string'
							? `"${this.file}"`
							: fileTok.getText() || '"partial"';
					const err = tokenizer.error(
						`'for:' loop shorthand on '{% render %}' is retired.`,
						nam.begin,
					) as Error & { hint?: string };
					err.hint = `Wrap '{% render ${partialLabel}, ${alias}: ${alias} %}' inside '{% for ${alias} in ${nam.rawExpr} %}...{% endfor %}'.`;
					throw err;
				}

				if (nam.targetPath !== null) {
					const err = tokenizer.error(
						`Unexpected 'as ${nam.targetPath.raw}' on parameter '${nam.key}:' in '{% render %}' ('as' is retired on '{% render %}').`,
						nam.begin,
					) as Error & { hint?: string };
					err.hint = `Pass named parameters directly as '${nam.key}: ${nam.rawExpr}'.`;
					throw err;
				}
				assertWritableUserIdentifier(nam.key, "'{% render %}' argument", (m) =>
					tokenizer.error(m, nam.begin),
				);
				params.push(nam);
			}
		}
		this.namedParams = Object.freeze(params);
	}

	public *render(ctx: Context, emitter: Emitter): Generator<unknown, void, unknown> {
		if (typeof this.file !== 'string' || this.file.trim().length === 0) {
			const fileLabel =
				typeof this.file === 'string' ? this.file : (this.file?.getText() ?? '');
			throw new Error(`illegal file path "${fileLabel}"`);
		}
		const syncMode = Boolean((ctx as unknown as { sync?: boolean }).sync);
		const templates = (yield this.liquid._parsePartialFile(
			this.file,
			syncMode,
			this.currentFile,
		)) as Template[];

		const evaluatedNamed: Array<[string, unknown]> = [];
		for (const nam of this.namedParams) {
			evaluatedNamed.push([nam.key, yield evalToken(nam.expr, ctx)]);
		}

		const childCtx = ctx.spawn();
		const bottom = childCtx.bottom();
		for (const [k, v] of evaluatedNamed) {
			bottom[k] = v;
		}
		const popOwner = pushUncertainSeedOwner(childCtx, `partial:${this.file.trim()}`);
		try {
			yield this.liquid.renderer.renderTemplates(templates, childCtx, emitter);
		} finally {
			popOwner();
		}
	}

	public *children(partials: boolean, sync: boolean): Generator<unknown, Template[], unknown> {
		if (partials && typeof this.file === 'string') {
			return (yield this.liquid._parsePartialFile(
				this.file,
				sync,
				this.currentFile,
			)) as Template[];
		}
		return [];
	}

	public partialScope(): { name: string; isolated: boolean; scope: string[] } | undefined {
		if (typeof this.file === 'string') {
			return {
				name: this.file,
				isolated: true,
				scope: this.namedParams.map((n) => n.key),
			};
		}
		return undefined;
	}

	public *arguments(): IterableIterator<ValueToken> {
		if (this.file && typeof this.file !== 'string') yield this.file;
		for (const nam of this.namedParams) yield nam.expr;
	}
}
