import type { SourceSpan } from '@core/search';
import {
	formatCanonicalTargetPath,
	humanizeTargetPathLabel,
	type InteractiveInputPort,
	type PromptFieldDescriptor,
	type PromptScalarValue,
	type SuggestRequestDescriptor,
} from '@ports/interactive-input-port';
import {
	type Context,
	evalToken,
	type Liquid,
	LiquidError,
	Tag,
	type TagToken,
	toPromise,
	type TopLevelToken,
	type ValueToken,
} from 'liquidjs';
import {
	findCollidingPromptTargetPaths,
	parsePromptTagArgs,
	parseSuggestTagArgs,
	type ValidatedPromptFieldItem,
	type ValidatedSuggestItem,
} from './interactive-tag-args';
import { offsetRangeToSourceSpan, type QueryTagBinding } from './query-tag';
import { withPausedRenderLimit } from './render-limits';
import {
	type ParsedNamedArg,
	type ParsedPositionalArg,
	resolveDynamicLeafTargetSegmentsSync,
} from './rhizome-arg-parser';
import { TaggedTemplateDiagnosticError } from './target-tag';
import { normalizeSuggestCandidates } from './template-input-state';
import { readTemplateTargetState, type TemplateTargetState } from './template-target-state';
import { unwrapLiquidValue } from './temporal-drop';
import type { TemplateDiagnosticCode } from './types';

export * from './interactive-tag-args';

interface TagLocation {
	readonly span: SourceSpan;
	readonly file: string | null;
}

/** Sentinel error thrown when the user dismisses an interactive modal via `Escape`. */
export class TemplateInteractiveCancelledError extends Error {
	public constructor() {
		super('Interactive template input was cancelled by user.');
		this.name = 'TemplateInteractiveCancelledError';
	}
}

/** Returns `true` when `err` (or any nested LiquidJS `originalError`) is a {@link TemplateInteractiveCancelledError}. */
export function isTemplateInteractiveCancelledError(err: unknown): boolean {
	let cur: unknown = err;
	for (let depth = 0; depth < 8 && cur !== null && cur !== undefined; depth++) {
		if (cur instanceof TemplateInteractiveCancelledError) return true;
		if (LiquidError.is(cur) && 'originalError' in cur) {
			cur = cur.originalError;
			continue;
		}
		break;
	}
	return false;
}

function throwTagDiagnostic(
	code: TemplateDiagnosticCode,
	issue: string,
	hint: string,
	loc: TagLocation,
): never {
	throw new TaggedTemplateDiagnosticError(
		Object.freeze({ code, severity: 'error', issue, hint, span: loc.span, file: loc.file }),
	);
}

function requireInteractivePort(
	state: TemplateTargetState,
	tagKind: 'prompt' | 'suggest',
	loc: TagLocation,
): InteractiveInputPort {
	if (state.inputPort !== undefined) return state.inputPort;
	throwTagDiagnostic(
		'TEMPLATE_RENDER_ERROR',
		`Interactive '{% ${tagKind} %}' only runs when creating or inserting from a template, or via Collect template inputs.`,
		`Run this template with 'Create new note from template', 'Insert from template', or 'Collect template inputs', or wrap '{% ${tagKind} %}' in a condition when rendering without prompts.`,
		loc,
	);
}

function resolveRuntimeSegments(
	arg: ParsedPositionalArg | ParsedNamedArg,
	staticSegments: readonly string[] | null,
	ctx: Context,
	tagKind: 'prompt' | 'suggest',
	loc: TagLocation,
): readonly string[] {
	const resolved = staticSegments ?? resolveDynamicLeafTargetSegmentsSync(arg, ctx);
	if (resolved !== null) return resolved;
	throwTagDiagnostic(
		'TEMPLATE_RENDER_ERROR',
		`Dynamic target key in '{% ${tagKind} %}' expression '${arg.rawExpr}' resolved to an empty or invalid path segment.`,
		"Pass a non-empty string/number bracket key or provide an explicit 'as <TargetPath>'.",
		loc,
	);
}

async function executePromptTagPass2(
	fields: readonly ValidatedPromptFieldItem[],
	ctx: Context,
	state: TemplateTargetState,
	loc: TagLocation,
): Promise<void> {
	const inputPort = requireInteractivePort(state, 'prompt', loc);
	const resolvedList = fields.map((f) => ({
		field: f,
		segments: resolveRuntimeSegments(f.arg, f.staticSegments, ctx, 'prompt', loc),
	}));
	const collision = findCollidingPromptTargetPaths(resolvedList.map((r) => r.segments));
	if (collision !== null) {
		throwTagDiagnostic(
			'INVALID_PROMPT_TAG_ARGS',
			collision,
			"Give each field in a single '{% prompt %}' tag a distinct, non-overlapping '<TargetPath>'.",
			loc,
		);
	}

	const descriptors: PromptFieldDescriptor[] = [];
	for (const { field, segments } of resolvedList) {
		if (state.inputState.shouldSkipPromptField(segments, field.fieldType)) continue;
		const rawDefault = await toPromise(evalToken(field.expr, ctx));
		const defaultValue = state.inputState.resolvePromptFieldDefault(
			segments,
			field.fieldType,
			rawDefault,
			state.timeZone,
		);
		descriptors.push(
			Object.freeze({
				segments: Object.freeze([...segments]),
				canonicalPath: formatCanonicalTargetPath(segments),
				label: humanizeTargetPathLabel(segments),
				type: field.fieldType,
				defaultValue,
			}),
		);
	}
	if (descriptors.length === 0) return;

	const frozenDescriptors = Object.freeze(descriptors);
	const result = await withPausedRenderLimit(ctx, () =>
		inputPort.promptFields(frozenDescriptors),
	);
	if (result.cancelled) throw new TemplateInteractiveCancelledError();

	for (let i = 0; i < frozenDescriptors.length; i++) {
		const desc = frozenDescriptors[i]!;
		const rawSubmitted: PromptScalarValue | undefined = Array.isArray(result.values)
			? (result.values as readonly PromptScalarValue[])[i]
			: (result.values as Readonly<Record<string, PromptScalarValue>>)[desc.canonicalPath];
		state.inputState.writeTouchedPath(
			desc.segments,
			rawSubmitted,
			{ kind: 'prompt', fieldType: desc.type },
			state.timeZone,
		);
	}
}

async function executeSuggestTagPass2(
	items: readonly ValidatedSuggestItem[],
	multipleExpr: ValueToken | null,
	ctx: Context,
	state: TemplateTargetState,
	loc: TagLocation,
): Promise<void> {
	const inputPort = requireInteractivePort(state, 'suggest', loc);
	let multiple = false;
	if (multipleExpr !== null) {
		const rawMultiple = unwrapLiquidValue(await toPromise(evalToken(multipleExpr, ctx)));
		if (typeof rawMultiple !== 'boolean') {
			throwTagDiagnostic(
				'TEMPLATE_RENDER_ERROR',
				`'multiple:' in '{% suggest %}' evaluated to ${rawMultiple === null ? 'null' : typeof rawMultiple}; expected a boolean ('true' or 'false').`,
				"Ensure 'multiple:' evaluates to 'true' or 'false'.",
				loc,
			);
		}
		multiple = rawMultiple;
	}

	for (const item of items) {
		const segments = resolveRuntimeSegments(item.arg, item.staticSegments, ctx, 'suggest', loc);
		const candidates = normalizeSuggestCandidates(await toPromise(evalToken(item.expr, ctx)));
		if (state.inputState.shouldSkipSuggestField(segments, candidates, multiple)) continue;
		if (candidates.length === 0 && !multiple) {
			throwTagDiagnostic(
				'TEMPLATE_RENDER_ERROR',
				`Single-select '{% suggest %}' for '${formatCanonicalTargetPath(segments)}' resolved to 0 candidates.`,
				"Ensure the candidate expression returns at least one item, guard '{% suggest %}' with '{% if ... %}', or pass 'multiple: true'.",
				loc,
			);
		}
		const initialSelectedIndices = state.inputState.resolveSuggestInitialSelection(
			segments,
			candidates,
			multiple,
		);
		const request: SuggestRequestDescriptor = Object.freeze({
			segments: Object.freeze([...segments]),
			canonicalPath: formatCanonicalTargetPath(segments),
			label: humanizeTargetPathLabel(segments),
			candidates,
			initialSelectedIndices,
		});
		const source = { kind: 'suggest' as const, multiple };
		if (multiple) {
			const res = await withPausedRenderLimit(ctx, () => inputPort.suggestMultiple(request));
			if (res.cancelled) throw new TemplateInteractiveCancelledError();
			state.inputState.writeTouchedPath(segments, res.values, source, state.timeZone);
		} else {
			const res = await withPausedRenderLimit(ctx, () => inputPort.suggestSingle(request));
			if (res.cancelled) throw new TemplateInteractiveCancelledError();
			state.inputState.writeTouchedPath(segments, res.value, source, state.timeZone);
		}
	}
}

/** Registers `{% prompt %}` and `{% suggest %}` tags on `liquid`. */
export function registerInteractiveTags(liquid: Liquid, getBinding: () => QueryTagBinding): void {
	abstract class InteractiveBaseTag extends Tag {
		protected readonly loc: TagLocation;

		public constructor(tok: TagToken, rem: TopLevelToken[], liq: Liquid) {
			super(tok, rem, liq);
			const { env, originalSource } = getBinding();
			const file =
				typeof tok.file === 'string' && tok.file.trim().length > 0 ? tok.file.trim() : null;
			const source =
				(file !== null ? env.fileSources.get(file) : originalSource) ?? tok.input;
			this.loc = { span: offsetRangeToSourceSpan(source, tok.begin, tok.end), file };
		}
	}

	class PromptTag extends InteractiveBaseTag {
		private readonly fields: readonly ValidatedPromptFieldItem[];

		public constructor(tok: TagToken, rem: TopLevelToken[], liq: Liquid) {
			super(tok, rem, liq);
			const res = parsePromptTagArgs(tok.args, this.loc.span, this.loc.file);
			this.fields = res.ok ? res.fields : Object.freeze([]);
			if (!res.ok) getBinding().env.diagnostics.push(res.diagnostic);
		}

		public render(ctx: Context): Promise<void> | void {
			const state = readTemplateTargetState(ctx);
			if (state && state.uncertainBranchDepth > 0) {
				throw new TaggedTemplateDiagnosticError(
					Object.freeze({
						code: 'TEMPLATE_RENDER_ERROR',
						severity: 'error',
						issue: "'{% prompt %}' cannot execute inside an uncertain '{% if %}' branch.",
						hint: "Move '{% prompt %}' outside the uncertain '{% if %}' block or collapse the condition with an explicit threshold (e.g. '>= 80%').",
						span: this.loc.span,
						file: this.loc.file,
					}),
				);
			}
			if (this.fields.length === 0 || state === null || state.isReactive) return;
			return executePromptTagPass2(this.fields, ctx, state, this.loc);
		}

		public *arguments(): IterableIterator<ValueToken> {
			for (const field of this.fields) yield field.expr;
		}
	}

	class SuggestTag extends InteractiveBaseTag {
		private readonly items: readonly ValidatedSuggestItem[];
		private readonly multipleExpr: ValueToken | null;

		public constructor(tok: TagToken, rem: TopLevelToken[], liq: Liquid) {
			super(tok, rem, liq);
			const res = parseSuggestTagArgs(tok.args, this.loc.span, this.loc.file);
			this.items = res.ok ? res.items : Object.freeze([]);
			this.multipleExpr = res.ok ? res.multipleExpr : null;
			if (!res.ok) getBinding().env.diagnostics.push(res.diagnostic);
		}

		public render(ctx: Context): Promise<void> | void {
			const state = readTemplateTargetState(ctx);
			if (state && state.uncertainBranchDepth > 0) {
				throw new TaggedTemplateDiagnosticError(
					Object.freeze({
						code: 'TEMPLATE_RENDER_ERROR',
						severity: 'error',
						issue: "'{% suggest %}' cannot execute inside an uncertain '{% if %}' branch.",
						hint: "Move '{% suggest %}' outside the uncertain '{% if %}' block or collapse the condition with an explicit threshold (e.g. '>= 80%').",
						span: this.loc.span,
						file: this.loc.file,
					}),
				);
			}
			if (this.items.length === 0 || state === null || state.isReactive) return;
			return executeSuggestTagPass2(this.items, this.multipleExpr, ctx, state, this.loc);
		}

		public *arguments(): IterableIterator<ValueToken> {
			for (const item of this.items) yield item.expr;
			if (this.multipleExpr !== null) yield this.multipleExpr;
		}
	}

	liquid.registerTag('prompt', PromptTag);
	liquid.registerTag('suggest', SuggestTag);
}
