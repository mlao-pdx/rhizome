import { matchesWhereBoundary } from '@core/search';
import {
	UNCERTAIN_SCENARIO_COUNT,
	UncertainBoolean,
	type UncertainLeafSource,
} from '@core/uncertain';
import {
	type Context,
	type Emitter,
	evalToken,
	isFalsy,
	type Liquid,
	type Parser,
	Tag,
	type TagToken,
	type Template,
	type TopLevelToken,
	type ValueToken,
} from 'liquidjs';
import { OpenWorldPropertyCarrier, Truth4VLDrop } from './liquid-4vl-tokens';
import {
	type ActiveUncertainIfBranch,
	countMaskOnes,
	getActiveUncertainMask,
	renderSplitUncertainIfBranches,
} from './rhizome-if-uncertain';
import { isIteratorLike, isPromiseLike } from './rhizome-sync-eval';

interface IfBranch {
	readonly value: ValueToken;
	readonly rawText: string;
	readonly templates: Template[];
}

function isCrispRhizomeIfTruthy(raw: unknown, ctx: Context): boolean {
	if (raw instanceof Truth4VLDrop) {
		return matchesWhereBoundary(raw.truth);
	}
	return !isFalsy(raw, ctx);
}

function* evalRawBranchCondition(
	condToken: ValueToken,
	ctx: Context,
): Generator<unknown, unknown, unknown> {
	const initial = evalToken(condToken, ctx, true);
	const raw: unknown =
		isPromiseLike(initial) || isIteratorLike(initial) ? yield initial : initial;
	if (raw instanceof OpenWorldPropertyCarrier && raw.rawValue instanceof UncertainBoolean) {
		return raw.rawValue;
	}
	return raw;
}

/**
 * Custom Rhizome `{% if %}` / `{% elsif %}` / `{% else %}` tag:
 * - Preserves 4VL and LiquidJS truthiness on crisp conditions.
 * - Partitions `UncertainBoolean` conditions across `UNCERTAIN_SCENARIO_COUNT` scenarios, skipping
 *   `0%` dead branches, fast-pathing `100%` certain branches without chrome, and muxing split
 *   branches into `[!uncertain]` callouts (or inline split pills) + muxed scope variables.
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
		this.branches.push({ value: cond, rawText: tagToken.args.trim(), templates: [] });

		let currentTemplates = this.branches[0]!.templates;
		const stream = parser
			.parseStream(remainTokens)
			.on('tag:elsif', (elsifTok: TagToken) => {
				if (currentTemplates === this.elseTemplates) {
					throw new Error("unexpected 'elsif' after 'else'");
				}
				const subCond = elsifTok.tokenizer.readFilteredValue();
				const branch: IfBranch = {
					value: subCond,
					rawText: elsifTok.args.trim(),
					templates: [],
				};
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
		const inheritedMask = getActiveUncertainMask(ctx);
		let remainingMask: Uint8Array | null = inheritedMask ? inheritedMask.slice() : null;
		const parentActiveCount = remainingMask
			? countMaskOnes(remainingMask)
			: UNCERTAIN_SCENARIO_COUNT;
		if (parentActiveCount === 0) return;

		let hasSplit = false;
		const activeBranches: ActiveUncertainIfBranch[] = [];
		const conditionSources: Array<readonly UncertainLeafSource[]> = [];

		for (const branch of this.branches) {
			if (remainingMask !== null && countMaskOnes(remainingMask) === 0) {
				break;
			}
			const rawCond: unknown = yield* evalRawBranchCondition(branch.value, ctx);

			if (rawCond instanceof UncertainBoolean) {
				if (remainingMask === null) {
					remainingMask = new Uint8Array(UNCERTAIN_SCENARIO_COUNT);
					remainingMask.fill(1);
				}
				const sliceMask = new Uint8Array(UNCERTAIN_SCENARIO_COUNT);
				let sliceCount = 0;
				for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
					const hit = remainingMask[i]! & rawCond.mask[i]!;
					sliceMask[i] = hit;
					sliceCount += hit;
					remainingMask[i] = remainingMask[i]! & (1 - rawCond.mask[i]!);
				}
				if (sliceCount === 0) {
					continue;
				}
				if (!hasSplit && sliceCount === parentActiveCount) {
					yield r.renderTemplates(branch.templates, ctx, emitter);
					return;
				}
				hasSplit = true;
				conditionSources.push(rawCond.sources);
				activeBranches.push({
					mask: sliceMask,
					count: sliceCount,
					label: branch.rawText || 'condition',
					templates: branch.templates,
				});
				continue;
			}

			if (isCrispRhizomeIfTruthy(rawCond, ctx)) {
				if (!hasSplit) {
					yield r.renderTemplates(branch.templates, ctx, emitter);
					return;
				}
				const sliceMask = remainingMask!.slice();
				const sliceCount = countMaskOnes(sliceMask);
				remainingMask!.fill(0);
				if (sliceCount > 0) {
					activeBranches.push({
						mask: sliceMask,
						count: sliceCount,
						label: branch.rawText || 'condition',
						templates: branch.templates,
					});
				}
				break;
			}
		}

		if (!hasSplit) {
			const rem = remainingMask ? countMaskOnes(remainingMask) : parentActiveCount;
			if (rem > 0 && this.elseTemplates.length > 0) {
				yield r.renderTemplates(this.elseTemplates, ctx, emitter);
			}
			return;
		}

		const finalRemMask = remainingMask ?? new Uint8Array(UNCERTAIN_SCENARIO_COUNT).fill(1);
		const finalRemCount = countMaskOnes(finalRemMask);
		let implicitElseCount = 0;
		if (finalRemCount > 0) {
			if (this.elseTemplates.length > 0) {
				activeBranches.push({
					mask: finalRemMask,
					count: finalRemCount,
					label: 'otherwise',
					templates: this.elseTemplates,
				});
			} else {
				implicitElseCount = finalRemCount;
			}
		}

		yield* renderSplitUncertainIfBranches({
			tagNode: this,
			liquid: this.liquid,
			ctx,
			emitter,
			parentMask: inheritedMask ?? finalRemMask,
			parentActiveCount,
			activeBranches,
			implicitElseMask: finalRemMask,
			implicitElseCount,
			conditionSources,
		});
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
