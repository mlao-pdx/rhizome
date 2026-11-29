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
 * Read-only loop metadata Drop bound to `@loop` inside `{% for %}` blocks and
 * `{% render "...", for: <Expr> as <ident> %}` partial loops.
 */
export class RhizomeLoopDrop extends Drop {
	private idx = 0;
	public readonly length: number;
	public readonly name: string;
	public readonly parentloop: RhizomeLoopDrop | undefined;

	public constructor(
		length: number,
		collectionName: string,
		variableName: string,
		parentloop?: RhizomeLoopDrop,
	) {
		super();
		this.length = length;
		this.name = `${variableName}-${collectionName}`;
		this.parentloop = parentloop;
	}

	public next(): void {
		this.idx++;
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

function derivePartialDefaultVarName(partialPath: string): string {
	const clean = partialPath.replace(/\\/g, '/').split('/').pop() ?? 'item';
	const withoutExt = clean.replace(/\.md$/i, '');
	const sanitized = withoutExt.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/^[^a-zA-Z_]+/, '');
	return sanitized.length > 0 ? sanitized : 'item';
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
				loopDrop.next();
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

export interface RenderForLoopSpec {
	readonly collectionExpr: ValueToken;
	readonly alias: string | null;
}

class RhizomeRenderTag extends Tag {
	public readonly file: string | ValueToken | undefined;
	public readonly currentFile?: string;
	public readonly forLoopSpec: RenderForLoopSpec | null;
	public readonly forBinding: RenderForLoopSpec | undefined;
	public readonly hasForAttribute: boolean;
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

		let forSpec: RenderForLoopSpec | null = null;
		const params: ParsedNamedArg[] = [];
		tokenizer.skipBlank();
		if (!tokenizer.end()) {
			const savedPos = tokenizer.p;
			const maybeKw = tokenizer.readIdentifier();
			if (maybeKw.content === 'with' || maybeKw.content === 'for') {
				tokenizer.skipBlank();
				if (tokenizer.peek() !== ':') {
					const replacementHint =
						maybeKw.content === 'for'
							? "Use ', for: <collection> as <item>' with a comma and colon."
							: "Pass explicit ', key: <Expr>' named arguments instead of retired 'with'.";
					throw tokenizer.error(
						`Legacy '${maybeKw.content}' syntax on '{% render %}' is retired. ${replacementHint}`,
						savedPos,
					);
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
					let alias: string | null = null;
					if (nam.targetPath !== null) {
						if (nam.targetPath.segments.length !== 1) {
							throw tokenizer.error(
								`'for: ... as ${nam.targetPath.raw}' in '{% render %}' requires a single variable name, not a dotted path.`,
								nam.begin,
							);
						}
						alias = nam.targetPath.segments[0]!;
						assertWritableUserIdentifier(alias, "'{% render ..., for: %}' alias", (m) =>
							tokenizer.error(m, nam.begin),
						);
					}
					forSpec = { collectionExpr: nam.expr, alias };
					continue;
				}

				if (nam.targetPath !== null) {
					throw tokenizer.error(
						`Unexpected 'as ${nam.targetPath.raw}' on parameter '${nam.key}:' in '{% render %}' (only 'for: <Expr> as <item>' accepts 'as').`,
						nam.begin,
					);
				}
				assertWritableUserIdentifier(nam.key, "'{% render %}' argument", (m) =>
					tokenizer.error(m, nam.begin),
				);
				params.push(nam);
			}
		}
		this.forLoopSpec = forSpec;
		this.forBinding = forSpec ?? undefined;
		this.hasForAttribute = forSpec !== null;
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

		if (this.forLoopSpec !== null) {
			const rawColl: unknown = yield evalToken(this.forLoopSpec.collectionExpr, ctx);
			const items = toLoopArray(rawColl);
			if (items.length === 0) {
				return;
			}
			const itemVar = this.forLoopSpec.alias ?? derivePartialDefaultVarName(this.file);
			const existingParent = ctx.getSync(['@loop']);
			const parentLoop =
				existingParent instanceof RhizomeLoopDrop ? existingParent : undefined;
			const loopDrop = new RhizomeLoopDrop(
				items.length,
				this.forLoopSpec.collectionExpr.getText(),
				itemVar,
				parentLoop,
			);
			const childCtx = ctx.spawn();
			const bottom = childCtx.bottom();
			for (const [k, v] of evaluatedNamed) {
				bottom[k] = v;
			}
			bottom['@loop'] = loopDrop;
			for (let i = 0; i < items.length; i++) {
				bottom[itemVar] = items[i];
				yield this.liquid.renderer.renderTemplates(templates, childCtx, emitter);
				loopDrop.next();
			}
			return;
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
			const scopeNames = this.namedParams.map((n) => n.key);
			if (this.forLoopSpec !== null) {
				const itemVar = this.forLoopSpec.alias ?? derivePartialDefaultVarName(this.file);
				scopeNames.push(itemVar, '@loop');
			}
			return {
				name: this.file,
				isolated: true,
				scope: scopeNames,
			};
		}
		return undefined;
	}

	public *arguments(): IterableIterator<ValueToken> {
		if (this.file && typeof this.file !== 'string') {
			yield this.file;
		}
		if (this.forLoopSpec !== null) {
			yield this.forLoopSpec.collectionExpr;
		}
		for (const nam of this.namedParams) {
			yield nam.expr;
		}
	}
}

const RETIRED_LIQUID_TAG_NAMES: readonly string[] = Object.freeze([
	'liquid',
	'include',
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
