import {
	AssignTag,
	CaptureTag,
	Drop,
	evalToken,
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
import {
	isNonReactiveTargetContext,
	RAW_PROTECT_END,
	RAW_PROTECT_START,
	stripRawProtectionSentinels,
} from './one-time-table-pipe-finalizer';
import { assertWritableUserIdentifier } from './rhizome-context-scope';
import { RhizomeRenderTag } from './rhizome-render-tag';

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
		const val = this.idx > 0 ? this.#items[this.idx - 1] : undefined;
		return val === undefined ? null : val;
	}

	public next(): unknown {
		const val = this.idx + 1 < this.#items.length ? this.#items[this.idx + 1] : undefined;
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

	public override *render(ctx: Context): Generator<unknown, void, string> {
		yield* super.render(ctx);
		const varName = (this as unknown as { variable: string }).variable;
		const bottom = ctx.bottom() as Record<string, unknown>;
		const cur = bottom[varName];
		if (typeof cur === 'string' && cur.includes(RAW_PROTECT_START)) {
			bottom[varName] = stripRawProtectionSentinels(cur, []).markdown;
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
				if (elseTok.args.trim().length > 0)
					throw new Error("Unexpected arguments in '{% else %}' tag.");
				targetList = this.elseTemplates;
			})
			.on('tag:endfor', (endTok: TagToken) => {
				if (endTok.args.trim().length > 0)
					throw new Error("Unexpected arguments in '{% endfor %}' tag.");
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

/** Registers Rhizome's core tags on `liquid` and purges retired built-in LiquidJS tags. */
export function registerRhizomeCoreTagsAndPurge(liquid: Liquid): void {
	liquid.registerTag('assign', RhizomeAssignTag);
	liquid.registerTag('capture', RhizomeCaptureTag);
	liquid.registerTag('for', RhizomeForTag);
	liquid.registerTag('render', RhizomeRenderTag);
	const tagMap = liquid.tags as unknown as Record<string, unknown>;
	const BuiltinRawTag = tagMap['raw'] as
		| (new (
				t: TagToken,
				r: TopLevelToken[],
				l: Liquid,
		  ) => Tag & { tokens?: Array<{ getText(): string }> })
		| undefined;
	if (BuiltinRawTag) {
		class RhizomeRawTag extends BuiltinRawTag {
			public override render(ctx: Context, emitter: Emitter): void {
				const text = Array.isArray(this.tokens)
					? this.tokens.map((t) => t.getText()).join('')
					: '';
				if (text.length > 0 && isNonReactiveTargetContext(ctx)) {
					emitter.write(`${RAW_PROTECT_START}${text}${RAW_PROTECT_END}`);
				} else {
					emitter.write(text);
				}
			}
		}
		liquid.registerTag('raw', RhizomeRawTag);
	}
	for (const retiredName of RETIRED_LIQUID_TAG_NAMES) delete tagMap[retiredName];
}
