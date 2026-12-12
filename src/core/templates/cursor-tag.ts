import { EMPTY_FROZEN_ARRAY, type SourceSpan } from '@core/search';
import {
	evalToken,
	type Context,
	type Emitter,
	type Liquid,
	Tag,
	type TagToken,
	type TopLevelToken,
	type ValueToken,
} from 'liquidjs';
import { offsetRangeToSourceSpan, type QueryTagBinding } from './query-tag';
import {
	computeDocumentBodyStartOffset,
	type PositionMarkerEditResult,
	shiftOffsetAcrossPositionMarkerEdits,
} from './position-marker-editor';
import { isCursorTrackingEmitter, stringifyChunkWithBudget } from './render-limits';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	parseArgListFromString,
} from './rhizome-arg-parser';
import { isReactiveTemplateContext, readActiveRenderBudget } from './template-target-state';
import { installTemporalTokenizerExtensions } from './temporal-drop';
import type { CursorSelectionRange, TemplateDiagnostic } from './types';

const EMPTY_NAMED_KEYS: ReadonlySet<string> = new Set();

/**
 * Maps `innerRanges` recorded against `innerBody` inside a `{% callout %}` block into UTF-16
 * offsets within `formatCalloutBlockMarkdown(...)` output (`headerLine` + prefixed lines):
 * - When `innerBody.length === 0`, clamps inner `0` offsets to `headerLine.length`.
 * - Otherwise shifts each offset on line `L` by `(headerLine.length + 1)` plus `+2` per non-empty
 *   line and `+1` per empty line across `0..L`, normalizing `\r\n` to `\n` line breaks.
 */
export function shiftCursorRangesThroughCallout(
	headerLine: string,
	innerBody: string,
	innerRanges: readonly CursorSelectionRange[],
): readonly CursorSelectionRange[] {
	if (innerRanges.length === 0) {
		return EMPTY_FROZEN_ARRAY;
	}
	if (innerBody.length === 0) {
		const clamped = Object.freeze({ anchor: headerLine.length, head: headerLine.length });
		return Object.freeze(innerRanges.map(() => clamped));
	}

	const inStarts: number[] = [];
	const inEnds: number[] = [];
	const outContentStarts: number[] = [];
	const lineBreakRe = /\r\n|\r|\n/g;
	let lineStart = 0;
	let curOutLineStart = headerLine.length + 1;
	let match: RegExpExecArray | null;
	while ((match = lineBreakRe.exec(innerBody)) !== null) {
		const lineEnd = match.index;
		const lineLen = lineEnd - lineStart;
		const prefixLen = lineLen > 0 ? 2 : 1;
		inStarts.push(lineStart);
		inEnds.push(lineEnd);
		outContentStarts.push(curOutLineStart + prefixLen);
		curOutLineStart += prefixLen + lineLen + 1;
		lineStart = lineEnd + match[0].length;
	}
	const lastLineEnd = innerBody.length;
	const lastLineLen = lastLineEnd - lineStart;
	const lastPrefixLen = lastLineLen > 0 ? 2 : 1;
	inStarts.push(lineStart);
	inEnds.push(lastLineEnd);
	outContentStarts.push(curOutLineStart + lastPrefixLen);

	const mapOffset = (rawOffset: number): number => {
		const clamped = Math.max(0, Math.min(innerBody.length, rawOffset));
		let lo = 0;
		let hi = inStarts.length - 1;
		while (lo < hi) {
			const mid = (lo + hi + 1) >> 1;
			if (inStarts[mid]! <= clamped) {
				lo = mid;
			} else {
				hi = mid - 1;
			}
		}
		const maxCol = inEnds[lo]! - inStarts[lo]!;
		const col = Math.min(clamped - inStarts[lo]!, maxCol);
		return outContentStarts[lo]! + col;
	};

	return Object.freeze(
		innerRanges.map((r) =>
			Object.freeze({
				anchor: mapOffset(r.anchor),
				head: mapOffset(r.head),
			}),
		),
	);
}

/**
 * Joins rendered `InsertBlocks` with `"\n\n"` and shifts each block's `cursorSelections`
 * by the cumulative UTF-16 prefix length.
 */
export function joinRenderedBlocksWithCursors(
	blocks: readonly {
		readonly markdown: string;
		readonly cursorSelections?: readonly CursorSelectionRange[] | undefined;
	}[],
): {
	readonly markdown: string;
	readonly cursorSelections: readonly CursorSelectionRange[];
} {
	if (blocks.length === 0) {
		return { markdown: '', cursorSelections: EMPTY_FROZEN_ARRAY };
	}
	const parts: string[] = [];
	const combined: CursorSelectionRange[] = [];
	let offset = 0;
	for (let i = 0; i < blocks.length; i++) {
		if (i > 0) {
			offset += 2;
		}
		const entry = blocks[i]!;
		if (entry.cursorSelections && entry.cursorSelections.length > 0) {
			for (const r of entry.cursorSelections) {
				combined.push(
					Object.freeze({
						anchor: offset + r.anchor,
						head: offset + r.head,
					}),
				);
			}
		}
		parts.push(entry.markdown);
		offset += entry.markdown.length;
	}
	return {
		markdown: parts.join('\n\n'),
		cursorSelections: combined.length > 0 ? Object.freeze(combined) : EMPTY_FROZEN_ARRAY,
	};
}

/**
 * Normalizes `rawCursors` for a newly created `TargetNote` into body-relative UTF-16 ranges,
 * accounting for any seeded `%% ◊prepend %%` prefix and leading YAML frontmatter.
 */
export function normalizeCreatedNoteBodyCursors(
	finalMarkdown: string,
	prefixLength: number,
	rawCursors: readonly CursorSelectionRange[],
): {
	readonly bodyCursorSelections: readonly CursorSelectionRange[];
	readonly defaultCaretBodyOffset: number;
} {
	if (rawCursors.length === 0) {
		return { bodyCursorSelections: EMPTY_FROZEN_ARRAY, defaultCaretBodyOffset: 0 };
	}
	const bodyStart = computeDocumentBodyStartOffset(finalMarkdown);
	const normalized = rawCursors.map((r) =>
		Object.freeze({
			anchor: Math.max(0, prefixLength + r.anchor - bodyStart),
			head: Math.max(0, prefixLength + r.head - bodyStart),
		}),
	);
	return { bodyCursorSelections: Object.freeze(normalized), defaultCaretBodyOffset: 0 };
}

/**
 * Shifts existing body-relative cursor ranges across `editRes.edits` and fans `blockRawCursors`
 * across every matched `PositionMarker` insertion span in `editRes.insertedBodySpans`.
 */
export function mergeEditStepBodyCursors(
	preEditMarkdown: string,
	priorBodyCursors: readonly CursorSelectionRange[],
	priorDefaultCaretBodyOffset: number | null,
	editRes: PositionMarkerEditResult,
	blockRawCursors: readonly CursorSelectionRange[],
): {
	readonly bodyCursorSelections: readonly CursorSelectionRange[];
	readonly defaultCaretBodyOffset: number;
} {
	const preBodyStart = computeDocumentBodyStartOffset(preEditMarkdown);
	const postBodyStart = computeDocumentBodyStartOffset(editRes.markdown);
	const combined: CursorSelectionRange[] = [];

	for (const r of priorBodyCursors) {
		const shiftedAnchor = shiftOffsetAcrossPositionMarkerEdits(
			preBodyStart + r.anchor,
			editRes.edits,
		);
		const shiftedHead = shiftOffsetAcrossPositionMarkerEdits(
			preBodyStart + r.head,
			editRes.edits,
		);
		combined.push(
			Object.freeze({
				anchor: Math.max(0, shiftedAnchor - postBodyStart),
				head: Math.max(0, shiftedHead - postBodyStart),
			}),
		);
	}

	if (blockRawCursors.length > 0 && editRes.insertedBodySpans.length > 0) {
		for (const span of editRes.insertedBodySpans) {
			for (const r of blockRawCursors) {
				combined.push(
					Object.freeze({
						anchor: Math.max(0, span.from + r.anchor - postBodyStart),
						head: Math.max(0, span.from + r.head - postBodyStart),
					}),
				);
			}
		}
	}

	const defaultCaretBodyOffset =
		priorDefaultCaretBodyOffset !== null
			? Math.max(
					0,
					shiftOffsetAcrossPositionMarkerEdits(
						preBodyStart + priorDefaultCaretBodyOffset,
						editRes.edits,
					) - postBodyStart,
				)
			: editRes.insertedBodySpans.length > 0
				? Math.max(0, editRes.insertedBodySpans[0]!.from - postBodyStart)
				: 0;

	return {
		bodyCursorSelections: combined.length > 0 ? Object.freeze(combined) : EMPTY_FROZEN_ARRAY,
		defaultCaretBodyOffset,
	};
}
function makeCursorDiag(
	issue: string,
	hint: string,
	span: SourceSpan,
	file: string | null,
): TemplateDiagnostic {
	return Object.freeze({
		code: 'INVALID_CURSOR_TAG_ARGS',
		severity: 'error',
		issue,
		hint,
		span,
		file,
	});
}

/**
 * Parses and validates `<ArgList>` for `{% cursor [<Expr>] %}`.
 */
function parseCursorTagArgs(
	rawArgs: string,
	headerSpan: SourceSpan,
	file: string | null = null,
):
	| {
			readonly ok: true;
			readonly valueExpr: ValueToken | null;
			readonly rawExpr: string;
	  }
	| { readonly ok: false; readonly diagnostic: TemplateDiagnostic } {
	const trimmed = rawArgs.trim();
	if (trimmed.length === 0) {
		return { ok: true, valueExpr: null, rawExpr: '' };
	}

	installTemporalTokenizerExtensions();
	try {
		const parsed = parseArgListFromString(trimmed, file ?? undefined);
		assertNoDirectionModifiers(parsed, "'{% cursor %}' tag", (m) => new Error(m));
		assertNoAsClauses(parsed, "'{% cursor %}' tag", (m) => new Error(m));
		assertAllowedNamedKeys(parsed, EMPTY_NAMED_KEYS, "'{% cursor %}' tag", (m) => new Error(m));
		if (parsed.positional.length > 1) {
			return {
				ok: false,
				diagnostic: makeCursorDiag(
					`Expected at most 1 positional argument ('[<Expr>]') in '{% cursor ${trimmed} %}' tag.`,
					`Pass zero arguments for a collapsed cursor ('{% cursor %}') or a single expression ('{% cursor <Expr> %}') to select rendered text.`,
					headerSpan,
					file,
				),
			};
		}
		const first = parsed.positional[0];
		return {
			ok: true,
			valueExpr: first?.expr ?? null,
			rawExpr: first?.rawExpr ?? '',
		};
	} catch (err: unknown) {
		const msg = err instanceof Error ? err.message : String(err);
		return {
			ok: false,
			diagnostic: makeCursorDiag(
				msg.endsWith('.') ? msg : `${msg}.`,
				`Use '{% cursor %}' or '{% cursor <Expr> %}' and wrap filter pipelines in '(...)'.`,
				headerSpan,
				file,
			),
		};
	}
}

/**
 * Registers `{% cursor [<Expr>] %}` on `liquid`.
 */
export function registerCursorTag(liquid: Liquid, getBinding: () => QueryTagBinding): void {
	class CursorTag extends Tag {
		public readonly valueExpr: ValueToken | null;
		public readonly rawExpr: string;

		public constructor(tagToken: TagToken, remainTokens: TopLevelToken[], liq: Liquid) {
			super(tagToken, remainTokens, liq);
			const { env, originalSource } = getBinding();
			const extFile =
				typeof tagToken.file === 'string' && tagToken.file.trim().length > 0
					? tagToken.file.trim()
					: null;
			const source =
				(extFile !== null ? env.fileSources.get(extFile) : originalSource) ??
				tagToken.input;
			const headerSpan = offsetRangeToSourceSpan(source, tagToken.begin, tagToken.end);
			const parsedArgs = parseCursorTagArgs(tagToken.args, headerSpan, extFile);
			if (parsedArgs.ok) {
				this.valueExpr = parsedArgs.valueExpr;
				this.rawExpr = parsedArgs.rawExpr;
			} else {
				this.valueExpr = null;
				this.rawExpr = '';
				env.diagnostics.push(parsedArgs.diagnostic);
			}
		}

		public *render(ctx: Context, emitter: Emitter): Generator<unknown, void, unknown> {
			const canTrack = !isReactiveTemplateContext(ctx) && isCursorTrackingEmitter(emitter);
			const anchor = canTrack ? emitter.buffer.length : 0;

			if (this.valueExpr !== null) {
				const rawVal: unknown = yield evalToken(this.valueExpr, ctx);
				const maxChars = readActiveRenderBudget(ctx).maxOutputChars;
				const chunk = stringifyChunkWithBudget(rawVal, maxChars, maxChars);
				if (chunk.length > 0) {
					emitter.write(chunk);
				}
			}

			if (canTrack) {
				const head = emitter.buffer.length;
				emitter.cursorRanges.push(Object.freeze({ anchor, head }));
			}
		}

		public *arguments(): IterableIterator<ValueToken> {
			if (this.valueExpr !== null) {
				yield this.valueExpr;
			}
		}
	}

	liquid.registerTag('cursor', CursorTag);
}
