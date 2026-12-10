import {
	AssignTag,
	CaptureTag,
	Drop,
	evalQuotedToken,
	evalToken,
	Tag,
	TypeGuards,
	type Context,
	type Emitter,
	type Liquid,
	type Parser,
	type TagToken,
	type Template,
	type TopLevelToken,
	type ValueToken,
} from 'liquidjs';
import { parseArgListFromTokenizer, type ParsedNamedArg } from './rhizome-arg-parser';
import { assertWritableUserIdentifier } from './rhizome-context-scope';

/**
 * Read-only loop metadata Drop bound to `@loop` inside `{% for %}` blocks.
 */
export class RhizomeLoopDrop extends Drop {
	private idx = 0;
	readonly #items: readonly unknown[];
	public readonly length: number;
	public readonly name: string;
	public readonly parentloop: RhizomeLoopDrop | undefined;

	public constructor(
		length: number,
		collectionName: string,
		variableName: string,
		parentloop?: RhizomeLoopDrop,
		items: readonly unknown[] = [],
	) {
		super();
		this.length = length;
		this.name = `${variableName}-${collectionName}`;
		this.parentloop = parentloop;
		this.#items = items;
	}

	public advanceLoopIndex(): void {
		this.idx++;
	}

	public prev(): unknown {
		if (this.idx <= 0 || this.idx - 1 >= this.#items.length) {
			return null;
		}
		const val = this.#items[this.idx - 1];
		return val === undefined ? null : val;
	}

	public next(): unknown {
		if (this.idx + 1 >= this.#items.length) {
			return null;
		}
		const val = this.#items[this.idx + 1];
		return val === undefined ? null : val;
	}

	public index0(): number {
		return this.idx;
	}

	public index(): number {
		return this.idx + 1;
	}

	public first(): boolean {
		return this.idx === 0;
	}

	public last(): boolean {
		return this.idx === this.length - 1;
	}

	public rindex(): number {
		return this.length - this.idx;
	}

	public rindex0(): number {
		return this.length - this.idx - 1;
	}

	public override valueOf(): string {
		return JSON.stringify(this);
	}
}

function toLoopArray(val: unknown): unknown[] {
	if (Array.isArray(val)) return val;
	if (val === null || val === undefined || val === false || val === '') return [];
	if (typeof val === 'object') {
		if (
			Symbol.iterator in val &&
			typeof (val as Iterable<unknown>)[Symbol.iterator] === 'function'
		) {
			return [...(val as Iterable<unknown>)];
		}
		if (!(val instanceof Drop)) {
			return Object.entries(val as Record<string, unknown>);
		}
	}
	return [];
}

interface InternalLoopContext {
	continueCalled?: boolean;
	breakCalled?: boolean;
}

class RhizomeAssignTag extends AssignTag {
	public constructor(token: TagToken, remainTokens: TopLevelToken[], liquid: Liquid) {
		super(token, remainTokens, liquid);
		const key = (this as unknown as { key: string }).key;
		assertWritableUserIdentifier(key, "'{% assign %}' tag", (msg) =>
			this.tokenizer.error(msg, token.begin),
		);
	}
}

class RhizomeCaptureTag extends CaptureTag {
	public constructor(
		tagToken: TagToken,
		remainTokens: TopLevelToken[],
		liquid: Liquid,
		parser: Parser,
	) {
		super(tagToken, remainTokens, liquid, parser);
		const variable = (this as unknown as { variable: string }).variable;
		assertWritableUserIdentifier(variable, "'{% capture %}' tag", (msg) =>
			this.tokenizer.error(msg, tagToken.begin),
		);
		this.tokenizer.skipBlank();
		if (!this.tokenizer.end()) {
			throw this.tokenizer.error(
				`Unexpected extra token ${this.tokenizer.snapshot()} in '{% capture %}' tag.`,
			);
		}
	}
}

class RhizomeForTag extends Tag {
	public readonly variable: string;
	public readonly collection: ValueToken;
	public readonly templates: Template[] = [];
	public readonly elseTemplates: Template[] = [];

	public constructor(
		token: TagToken,
		remainTokens: TopLevelToken[],
		liquid: Liquid,
		parser: Parser,
	) {
		super(token, remainTokens, liquid);
		const variableTok = this.tokenizer.readIdentifier();
		const inTok = this.tokenizer.readIdentifier();
		if (!variableTok.size() || inTok.content !== 'in') {
			throw this.tokenizer.error(
				`Invalid '{% for %}' syntax in '${token.getText()}': expected '{% for <item> in <Expr> %}'.`,
			);
		}
		assertWritableUserIdentifier(variableTok.content, "'{% for %}' tag", (msg) =>
			this.tokenizer.error(msg, variableTok.begin),
		);
		this.variable = variableTok.content;

		const collection = this.tokenizer.readValue();
		if (!collection) {
			throw this.tokenizer.error(
				`Missing collection expression after 'in' in '${token.getText()}'.`,
			);
		}
		this.collection = collection;

		this.tokenizer.skipBlank();
		if (!this.tokenizer.end()) {
			const rem = this.tokenizer.remaining().trim();
			if (/\breversed\b/i.test(rem)) {
				throw this.tokenizer.error(
					`'reversed' is retired on '{% for %}': pipe the collection through '| reverse' instead (e.g. '{% for ${this.variable} in (${collection.getText()} | reverse) %}').`,
				);
			}
			if (/\b(?:limit|offset)\b/i.test(rem)) {
				throw this.tokenizer.error(
					`'limit' and 'offset' modifiers are retired on '{% for %}': pipe the collection through '| slice: start, length' instead (e.g. '{% for ${this.variable} in (${collection.getText()} | slice: 0, 5) %}').`,
				);
			}
			throw this.tokenizer.error(
				`Unexpected trailing syntax '${rem}' in '{% for %}': wrap filter pipelines in '(...)', e.g., '{% for ${this.variable} in (${collection.getText()} | ...) %}'.`,
			);
		}

		let targetList: Template[] = this.templates;
		const stream = parser
			.parseStream(remainTokens)
			.on('tag:else', (elseTok: TagToken) => {
				if (elseTok.args.trim().length > 0) {
					throw new Error(`Unexpected arguments in '{% else %}' tag.`);
				}
				targetList = this.elseTemplates;
			})
			.on('tag:endfor', (endTok: TagToken) => {
				if (endTok.args.trim().length > 0) {
					throw new Error(`Unexpected arguments in '{% endfor %}' tag.`);
				}
				stream.stop();
			})
			.on('template', (tpl: Template) => {
				targetList.push(tpl);
			})
			.on('end', () => {
				throw new Error(`tag ${token.getText()} not closed`);
			});
		stream.start();
	}

	public *render(ctx: Context, emitter: Emitter): Generator<unknown, void, unknown> {
		const renderer = this.liquid.renderer;
		const rawCollection: unknown = yield evalToken(this.collection, ctx);
		const items = toLoopArray(rawCollection);

		if (items.length === 0) {
			yield renderer.renderTemplates(this.elseTemplates, ctx, emitter);
			return;
		}

		const existingParent = ctx.getSync(['@loop']);
		const parentLoop = existingParent instanceof RhizomeLoopDrop ? existingParent : undefined;
		const loopDrop = new RhizomeLoopDrop(
			items.length,
			this.collection.getText(),
			this.variable,
			parentLoop,
			items,
		);
		const scope = Object.create(null) as Record<string, unknown>;
		scope['@loop'] = loopDrop;

		const loopCtx = ctx as unknown as InternalLoopContext;
		ctx.push(scope);
		try {
			for (let i = 0; i < items.length; i++) {
				scope[this.variable] = items[i];
				loopCtx.continueCalled = false;
				loopCtx.breakCalled = false;
				yield renderer.renderTemplates(this.templates, ctx, emitter);
				if (loopCtx.breakCalled) {
					break;
				}
				loopDrop.advanceLoopIndex();
			}
		} finally {
			loopCtx.continueCalled = false;
			loopCtx.breakCalled = false;
			ctx.pop();
		}
	}

	// eslint-disable-next-line require-yield -- LiquidJS Tag.children generator signature
	public *children(): Generator<unknown, Template[], unknown> {
		return [...this.templates, ...this.elseTemplates];
	}

	public *arguments(): IterableIterator<ValueToken> {
		yield this.collection;
	}

	public blockScope(): string[] {
		return [this.variable, '@loop'];
	}
}

class RhizomeRenderTag extends Tag {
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
			tokenizer.advance(1); // consume ','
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
		yield this.liquid.renderer.renderTemplates(templates, childCtx, emitter);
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
		if (this.file && typeof this.file !== 'string') {
			yield this.file;
		}
		for (const nam of this.namedParams) {
			yield nam.expr;
		}
	}
}

const RETIRED_LIQUID_TAG_NAMES: readonly string[] = Object.freeze([
	'liquid',
	'include',
	'unless',
	'endunless',
	'comment',
	'endcomment',
	'tablerow',
	'cycle',
	'increment',
	'decrement',
]);

/**
 * Registers Rhizome's `@`-guarded `assign`, `capture`, `@loop`-enabled `for`, and
 * comma-strict `render` tags on `liquid`, and purges retired built-in LiquidJS tags
 * (`liquid`, `include`, `tablerow`, `cycle`, `increment`, `decrement`).
 */
export function registerRhizomeCoreTagsAndPurge(liquid: Liquid): void {
	liquid.registerTag('assign', RhizomeAssignTag);
	liquid.registerTag('capture', RhizomeCaptureTag);
	liquid.registerTag('for', RhizomeForTag);
	liquid.registerTag('render', RhizomeRenderTag);

	const tagMap = liquid.tags as Record<string, unknown>;
	for (const retiredName of RETIRED_LIQUID_TAG_NAMES) {
		delete tagMap[retiredName];
	}
}
