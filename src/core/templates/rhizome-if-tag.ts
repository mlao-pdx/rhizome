import { matchesWhereBoundary } from '@core/search';
import { UncertainBoolean } from '@core/uncertain';
import {
	evalToken,
	isFalsy,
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
import { OpenWorldPropertyCarrier, Truth4VLDrop } from './liquid-4vl-tokens';
import { isIteratorLike, isPromiseLike } from './rhizome-sync-eval';

interface IfBranch {
	readonly value: ValueToken;
	readonly templates: Template[];
}

function isRhizomeIfTruthy(raw: unknown, ctx: Context): boolean {
	if (raw instanceof UncertainBoolean) {
		return matchesWhereBoundary(raw.collapseTo4VL());
	}
	if (raw instanceof Truth4VLDrop) {
		return matchesWhereBoundary(raw.truth);
	}
	if (raw instanceof OpenWorldPropertyCarrier && raw.rawValue instanceof UncertainBoolean) {
		return matchesWhereBoundary(raw.rawValue.collapseTo4VL());
	}
	return !isFalsy(raw, ctx);
}

function* evalIfCondition(
	condToken: ValueToken,
	ctx: Context,
): Generator<unknown, boolean, unknown> {
	const initial = evalToken(condToken, ctx, true);
	const raw: unknown =
		isPromiseLike(initial) || isIteratorLike(initial) ? yield initial : initial;
	return isRhizomeIfTruthy(raw, ctx);
}

/**
 * Custom Rhizome `{% if %}` / `{% elsif %}` / `{% else %}` tag preserving standard LiquidJS
 * truthiness for plain strings/arrays/booleans while collapsing `UncertainBoolean` via `>= 50%`
 * (`tieBreakStrict`-aware) so `{% if %}` and `{% if not %}` form an exact complement.
 */
export class RhizomeIfTag extends Tag {
	public readonly branches: IfBranch[] = [];
	public readonly elseTemplates: Template[] = [];

	public constructor(
		tagToken: TagToken,
		remainTokens: TopLevelToken[],
		liquid: Liquid,
		parser: Parser,
	) {
		super(tagToken, remainTokens, liquid);
		const cond = this.tokenizer.readFilteredValue();
		this.branches.push({ value: cond, templates: [] });

		let currentTemplates = this.branches[0]!.templates;
		const stream = parser
			.parseStream(remainTokens)
			.on('tag:elsif', (elsifTok: TagToken) => {
				if (currentTemplates === this.elseTemplates) {
					throw new Error("unexpected 'elsif' after 'else'");
				}
				const subCond = elsifTok.tokenizer.readFilteredValue();
				const branch: IfBranch = { value: subCond, templates: [] };
				this.branches.push(branch);
				currentTemplates = branch.templates;
			})
			.on('tag:else', (elseTok: TagToken) => {
				if (currentTemplates === this.elseTemplates) {
					throw new Error("unexpected second 'else' in 'if'");
				}
				if (elseTok.args.trim().length > 0) {
					throw new Error("Unexpected arguments in '{% else %}' tag.");
				}
				currentTemplates = this.elseTemplates;
			})
			.on('tag:endif', (endTok: TagToken) => {
				if (endTok.args.trim().length > 0) {
					throw new Error("Unexpected arguments in '{% endif %}' tag.");
				}
				stream.stop();
			})
			.on('template', (tpl: Template) => {
				currentTemplates.push(tpl);
			})
			.on('end', () => {
				throw new Error(`tag ${tagToken.getText()} not closed`);
			});
		stream.start();
	}

	public *render(ctx: Context, emitter: Emitter): Generator<unknown, void, unknown> {
		const r = this.liquid.renderer;
		for (const branch of this.branches) {
			const matched: boolean = yield* evalIfCondition(branch.value, ctx);
			if (matched) {
				yield r.renderTemplates(branch.templates, ctx, emitter);
				return;
			}
		}
		yield r.renderTemplates(this.elseTemplates, ctx, emitter);
	}

	// eslint-disable-next-line require-yield -- LiquidJS Tag.children generator signature
	public *children(): Generator<unknown, Template[], unknown> {
		const out: Template[] = [];
		for (const b of this.branches) out.push(...b.templates);
		out.push(...this.elseTemplates);
		return out;
	}

	public *arguments(): IterableIterator<ValueToken> {
		for (const b of this.branches) {
			yield b.value;
		}
	}
}
