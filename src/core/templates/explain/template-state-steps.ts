import { formatInlineCode } from '@core/search';
import type { Tag, Template } from 'liquidjs';
import { clampHeadingLevel, type HeadingLevelSpec, resolveHeadingLevel } from '../heading-filter';
import { explainLiquidPipelineStages } from './expression-explainer';
import type { ExplainListItem } from './list-formatter';
import { formatNodeSizeBadge, resolveQueryScaleFactor } from './size-badge';
import type { WalkTemplatesFn } from './template-composition-steps';
import {
	extractDrivingQueryName,
	formatQueryNotesHint,
	recordAttributedQueryChars,
} from './template-control-flow-steps';
import {
	addCheckNoticeUnique,
	checkLiveCodeblockOneTimeGlobalReads,
	type OutlineWalkContext,
	type ScopedWalkState,
} from './template-steps-walker';

function formatHeadingTransitionPhrase(
	currentLevel: number,
	spec: HeadingLevelSpec | null,
): { readonly nextLevel: number; readonly label: string } {
	const nextLevel = resolveHeadingLevel(currentLevel, spec);
	if (nextLevel > 6) {
		return {
			nextLevel,
			label: `level \`${nextLevel}\` (past \`H6\`, so \`| heading\` falls back to indented list items)`,
		};
	}
	const clamped = clampHeadingLevel(nextLevel <= 0 ? 1 : nextLevel);
	return { nextLevel, label: `\`H${clamped}\` (\`${'#'.repeat(clamped)}\`)` };
}

export type HandledStateOrBindingTag =
	| 'query'
	| 'target'
	| 'frontmatter'
	| 'heading'
	| 'callout'
	| 'cursor'
	| 'assign'
	| 'mock'
	| 'capture'
	| 'echo';

/**
 * Builds plain-language {@link ExplainListItem} steps for Rhizome state, container, and binding tags.
 */
export function buildRhizomeStateTagStep(
	tpl: Tag,
	tagName: HandledStateOrBindingTag,
	tagArgs: string,
	headerCode: string,
	nodeChars: number,
	defaultBadge: string,
	headingLevel: number,
	ctx: OutlineWalkContext,
	scopeState: ScopedWalkState,
	walkTemplates: WalkTemplatesFn,
	childBlockOverrides?: ReadonlyMap<string, readonly Template[]>,
): ExplainListItem | null {
	switch (tagName) {
		case 'query': {
			const qName = (tpl as unknown as { readonly queryName?: string | null }).queryName;
			if (!qName) return null;
			const qCode = formatInlineCode(qName);
			if (ctx.lazyQueryNames.has(qName)) {
				return {
					lead: `**Run inline query ${qCode}**: Runs at this step against the staged \`this\` target and frontmatter, storing matching notes in ${formatInlineCode(`query.${qName}`)} (stays \`[]\` if this branch is skipped) — see **Query ${qCode}** below.`,
				};
			}
			if (scopeState.insideConditionalOrPartial) {
				addCheckNoticeUnique(ctx, {
					key: `static-query-placement:${qName}`,
					lead: `**Unconditional Query Placement**: Static query ${qCode} is written inside a conditional branch or partial, but static queries without \`this\` run once unconditionally before template rendering.`,
					fix: `Move \`{% query ${qName} %}\` to the top of the codeblock so its execution timing is obvious.`,
				});
			}
			return {
				lead: `**Run query ${qCode}**: Runs before the template renders and stores matching notes in ${formatInlineCode(`query.${qName}`)} — see **Query ${qCode}** below.`,
			};
		}
		case 'target': {
			ctx.concepts.add('template-modes-virtual-this');
			const rawPathToken = (
				tpl as unknown as { readonly pathExpr?: { getText?: () => string } }
			).pathExpr;
			const pathRaw =
				typeof rawPathToken?.getText === 'function' ? rawPathToken.getText() : tagArgs;
			const pipe = explainLiquidPipelineStages(rawPathToken, pathRaw, ctx.concepts);
			if (!ctx.isNewNoteMode) {
				addCheckNoticeUnique(ctx, {
					key: 'mode-mismatch:target',
					lead: '**Mode Mismatch (`{% target %}`)**: `{% target %}` updates in-memory `{{ @target }}` only outside `"newNote"` mode — no file is created or renamed.',
					fix: 'Move this template inside `templatesFolder` to create notes, or remove `{% target %}` in live codeblocks.',
				});
			}
			const modeDetail = ctx.isNewNoteMode
				? 'updates `@target` and staged `this`'
				: 'updates in-memory `@target` only outside `"newNote"` mode';
			return {
				lead: `**Stage target note path**: ${headerCode} (${pipe.summary}; ${modeDetail}).`,
			};
		}
		case 'frontmatter': {
			ctx.concepts.add('template-modes-virtual-this');
			if (!ctx.isNewNoteMode) {
				addCheckNoticeUnique(ctx, {
					key: 'mode-mismatch:frontmatter',
					lead: '**Mode Mismatch (`{% frontmatter %}`)**: `{% frontmatter %}` updates in-memory `{{ @frontmatter }}` only outside `"newNote"` mode — host note YAML is never modified.',
					fix: 'Move this template inside `templatesFolder` to stage new-note YAML, or remove `{% frontmatter %}` in live codeblocks.',
				});
			}
			const modeDetail = ctx.isNewNoteMode
				? 'stages YAML `@frontmatter` and updates staged `this`'
				: 'stages `@frontmatter` in memory only outside `"newNote"` mode';
			return { lead: `**Stage frontmatter**: ${headerCode} (${modeDetail}).` };
		}
		case 'heading': {
			ctx.concepts.add('relative-headings');
			const hTag = tpl as unknown as {
				readonly staticSpec?: HeadingLevelSpec | null;
				readonly templates?: Template[];
			};
			const trans =
				hTag.staticSpec !== undefined && hTag.staticSpec !== null
					? formatHeadingTransitionPhrase(headingLevel, hTag.staticSpec)
					: { nextLevel: headingLevel, label: 'the evaluated level' };
			const inner = walkTemplates(
				hTag.templates ?? [],
				trans.nextLevel,
				ctx,
				scopeState,
				childBlockOverrides,
			);
			return {
				lead: `**Shift heading depth**: Opens ${headerCode}, moving the active heading level from \`H${headingLevel}\` to ${trans.label} for steps inside this block${defaultBadge}:`,
				...(inner.length > 0 ? { blocks: [{ kind: 'ordered-list', items: inner }] } : {}),
			};
		}
		case 'callout': {
			checkLiveCodeblockOneTimeGlobalReads(tagArgs, ctx);
			const inner = walkTemplates(
				(tpl as unknown as { readonly templates?: Template[] }).templates ?? [],
				headingLevel,
				ctx,
				scopeState,
				childBlockOverrides,
			);
			return {
				lead: `**Emit callout block**: Opens ${headerCode} and wraps inner steps in an Obsidian callout${defaultBadge}:`,
				...(inner.length > 0 ? { blocks: [{ kind: 'ordered-list', items: inner }] } : {}),
			};
		}
		case 'cursor': {
			ctx.concepts.add('template-modes-virtual-this');
			if (!ctx.isNewNoteMode) {
				addCheckNoticeUnique(ctx, {
					key: 'mode-mismatch:cursor',
					lead: '**Mode Mismatch (`{% cursor %}`)**: `{% cursor %}` never moves the editor cursor in live codeblocks outside `templatesFolder` (any `<Expr>` text still renders in place).',
					fix: 'Move this template inside `templatesFolder` to place editor cursors or selections during one-time runs, or remove `{% cursor %}` in live codeblocks.',
				});
			}
			const cTag = tpl as unknown as {
				readonly valueExpr?: unknown;
				readonly rawExpr?: string;
			};
			const rawExpr = (cTag.rawExpr ?? tagArgs).trim();
			if (!cTag.valueExpr && rawExpr.length === 0) {
				const modeDetail = ctx.isNewNoteMode
					? 'places a collapsed editor cursor here during one-time template runs'
					: 'cursor placement is skipped in live codeblocks';
				return { lead: `**Place editor cursor**: ${headerCode} (${modeDetail}).` };
			}
			checkLiveCodeblockOneTimeGlobalReads(rawExpr, ctx);
			const drivingQuery = extractDrivingQueryName(rawExpr, scopeState.localQueryVarMap);
			const exprScale =
				drivingQuery !== null
					? resolveQueryScaleFactor(drivingQuery, ctx.metricsByName)
					: scopeState.activeLoopScaleFactor;
			recordAttributedQueryChars(
				ctx,
				drivingQuery,
				nodeChars,
				scopeState.insideAttributedLoop,
			);
			const cursorBadge = formatNodeSizeBadge(nodeChars, ctx.totalSampleChars, exprScale);
			const pipe = explainLiquidPipelineStages(cTag.valueExpr, rawExpr, ctx.concepts);
			const modeDetail = ctx.isNewNoteMode
				? 'selects the emitted text in the editor during one-time template runs'
				: 'emits text in place; selection placement runs only in one-time template runs';
			return {
				lead: `**Select output in editor**: ${headerCode} (${pipe.summary}; ${modeDetail})${cursorBadge}.`,
			};
		}
		case 'assign':
		case 'mock': {
			const bTag = tpl as unknown as {
				readonly entries?: ReadonlyArray<{
					readonly expr: unknown;
					readonly rawExpr: string;
					readonly canonicalVarPath: string | null;
					readonly staticSegments: readonly string[] | null;
				}>;
			};
			const entries = bTag.entries ?? [];
			const isMock = tagName === 'mock';
			for (const entry of entries) {
				checkLiveCodeblockOneTimeGlobalReads(entry.rawExpr, ctx);
				const root = entry.staticSegments?.[0];
				if (!isMock && root) {
					scopeState.callerLocals.add(root);
					const derivedQ = extractDrivingQueryName(
						entry.rawExpr,
						scopeState.localQueryVarMap,
					);
					if (derivedQ !== null && entry.staticSegments?.length === 1) {
						scopeState.localQueryVarMap.set(root, derivedQ);
					} else if (entry.staticSegments?.length === 1) {
						scopeState.localQueryVarMap.delete(root);
					}
				}
			}
			if (entries.length === 1) {
				const single = entries[0]!;
				const varKey = single.canonicalVarPath ?? single.rawExpr;
				const derivedQuery = extractDrivingQueryName(
					single.rawExpr,
					scopeState.localQueryVarMap,
				);
				const pipe = explainLiquidPipelineStages(single.expr, single.rawExpr, ctx.concepts);
				const verbLead = isMock
					? `**Mock preview input ${formatInlineCode(varKey)}**`
					: `**Save into ${formatInlineCode(varKey)}**`;
				const mockTail = isMock
					? '; active only when previewing this partial or layout standalone (skipped during caller renders)'
					: '';
				if (pipe.shouldEmitCodeChunk('assign')) {
					return {
						lead: `${verbLead}${mockTail}:`,
						blocks: [
							{
								kind: 'code',
								snippet: `{% ${tagName} ${tagArgs} %}`,
								language: 'liquid',
							},
							{
								kind: 'ordered-list',
								items: pipe.buildStageItems(
									true,
									formatQueryNotesHint(derivedQuery, ctx.metricsByName),
								),
							},
						],
					};
				}
				return {
					lead: `${verbLead}: Sets ${formatInlineCode(varKey)} (${pipe.summary}${mockTail}).`,
				};
			}
			const names = entries
				.map((e) => formatInlineCode(e.canonicalVarPath ?? e.rawExpr))
				.join(', ');
			const multiLead = isMock
				? `**Mock preview inputs (${names || headerCode})** (standalone preview only; skipped during caller renders):`
				: `**Save into ${names || headerCode}**:`;
			return {
				lead: multiLead,
				blocks: [
					{ kind: 'code', snippet: `{% ${tagName} ${tagArgs} %}`, language: 'liquid' },
					{
						kind: 'ordered-list',
						items: entries.map((e) => {
							const p = explainLiquidPipelineStages(e.expr, e.rawExpr, ctx.concepts);
							const k = formatInlineCode(e.canonicalVarPath ?? e.rawExpr);
							return { lead: `Sets ${k} (${p.summary}).` };
						}),
					},
				],
			};
		}
		case 'capture': {
			const cTag = tpl as unknown as {
				readonly variable?: string;
				readonly templates?: Template[];
			};
			const capVar = cTag.variable ?? tagArgs;
			if (capVar.length > 0) scopeState.callerLocals.add(capVar);
			const inner = walkTemplates(
				cTag.templates ?? [],
				headingLevel,
				ctx,
				scopeState,
				childBlockOverrides,
			);
			return {
				lead: `**Capture into ${formatInlineCode(capVar)}**: Renders ${headerCode} into string variable ${formatInlineCode(capVar)}:`,
				...(inner.length > 0 ? { blocks: [{ kind: 'ordered-list', items: inner }] } : {}),
			};
		}
		case 'echo': {
			checkLiveCodeblockOneTimeGlobalReads(tagArgs, ctx);
			const drivingQuery = extractDrivingQueryName(tagArgs, scopeState.localQueryVarMap);
			const exprScale =
				drivingQuery !== null
					? resolveQueryScaleFactor(drivingQuery, ctx.metricsByName)
					: scopeState.activeLoopScaleFactor;
			recordAttributedQueryChars(
				ctx,
				drivingQuery,
				nodeChars,
				scopeState.insideAttributedLoop,
			);
			const echoBadge = formatNodeSizeBadge(nodeChars, ctx.totalSampleChars, exprScale);
			const pipe = explainLiquidPipelineStages(
				(tpl as unknown as { readonly value?: unknown }).value,
				tagArgs,
				ctx.concepts,
			);
			if (pipe.shouldEmitCodeChunk('output')) {
				return {
					lead: `**Echo output pipeline**${echoBadge}:`,
					blocks: [
						{ kind: 'code', snippet: `{% echo ${tagArgs} %}`, language: 'liquid' },
						{
							kind: 'ordered-list',
							items: pipe.buildStageItems(
								pipe.filters.length >= 2,
								formatQueryNotesHint(drivingQuery, ctx.metricsByName),
							),
						},
					],
				};
			}
			return { lead: `**Echo value**: Outputs ${headerCode} (${pipe.summary})${echoBadge}.` };
		}
	}
}
