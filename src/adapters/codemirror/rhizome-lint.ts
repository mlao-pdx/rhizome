import { type Diagnostic, linter } from '@codemirror/lint';
import type { Extension, SelectionRange, StateEffectType, Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import {
	analyzeInlineRhizomeSpan,
	type CodeBlockAnalysis,
	type CodeBlockDiagnosticSpan,
	extractSinglePartialOrLayoutBlock,
	hasDoNotIndexFrontmatterText,
	resolvePartialOrLayoutKind,
	resolvePass1QuickFixSpecs,
	type TemplateFolderConfig,
} from '@core/templates';
import type { ExportGraph } from '../export-graph';
import { findRhizomeCodeBlocks } from './rhizome-code-blocks';
import { collectLiveExportGraphLintDiagnostics } from './rhizome-export-lint';
import { buildRhizomeCommandFrontmatterDiagnostics } from './rhizome-frontmatter-lint';
import {
	collectActiveProseInlineLintDiagnostics,
	didProseLintSuppressionChange,
	renderRhizomeLintTooltipDom,
} from './rhizome-inline-property-lint';
import { findRhizomeInlineSpans } from './rhizome-inline-spans';

export interface RhizomeLintHostOptions {
	readonly hostPath?: string | null | undefined;
	readonly folderConfig?: TemplateFolderConfig | undefined;
	readonly selectionRanges?: readonly SelectionRange[] | undefined;
	readonly exportGraph?: ExportGraph | undefined;
	readonly isIgnoredHost?: boolean | undefined;
	readonly readPartialOrLayoutSync?: ((vaultRelativePath: string) => string | null) | undefined;
}

function escapeUnescapedTablePipes(text: string): string {
	let out = '';
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		if (ch === '|' && (i === 0 || text[i - 1] !== '\\')) {
			out += '\\|';
		} else {
			out += ch;
		}
	}
	return out;
}

function buildPass1QuickFixActions(
	diag: CodeBlockDiagnosticSpan,
	containerSource: string,
	containerDocOffset: number,
	diagDocFrom: number,
	unescapeTablePipes = false,
): Diagnostic['actions'] | undefined {
	const specs = resolvePass1QuickFixSpecs(diag, containerSource, containerDocOffset);
	if (specs.length === 0) return undefined;
	return specs.map((spec) => {
		const relStart = spec.from - diagDocFrom;
		const relEnd = spec.to - diagDocFrom;
		const insert = unescapeTablePipes ? escapeUnescapedTablePipes(spec.insert) : spec.insert;
		return {
			name: spec.name,
			apply: (view: EditorView, mappedFrom: number) => {
				const rawFrom = mappedFrom + relStart;
				const rawTo = mappedFrom + relEnd;
				const docLen = view.state?.doc.length;
				const from =
					docLen !== undefined
						? Math.max(0, Math.min(docLen, rawFrom))
						: Math.max(0, rawFrom);
				const to =
					docLen !== undefined
						? Math.max(from, Math.min(docLen, rawTo))
						: Math.max(from, rawTo);
				view.dispatch({ changes: { from, to, insert } });
			},
		};
	});
}

function renderDiagnosticItemDom(diag: CodeBlockDiagnosticSpan): HTMLElement {
	return renderRhizomeLintTooltipDom(diag);
}

/**
 * Converts every codeblock diagnostic in `doc` into a `@codemirror/lint` diagnostic positioned in
 * document coordinates.
 */
export function buildRhizomeLintDiagnostics(
	doc: Text,
	getAnalysis: (source: string, fromPath?: string | null) => CodeBlockAnalysis,
	configDir?: string | null,
	hostOptions?: RhizomeLintHostOptions,
): Diagnostic[] {
	const diagnostics: Diagnostic[] = [];
	const effectiveConfigDir = hostOptions?.folderConfig?.configDir ?? configDir;
	const blocks = findRhizomeCodeBlocks(doc, 0, doc.length, effectiveConfigDir);
	const hostPath =
		typeof hostOptions?.hostPath === 'string' && hostOptions.hostPath.trim().length > 0
			? hostOptions.hostPath.trim()
			: null;
	if (hostPath !== null) {
		const effectiveFolderConfig: TemplateFolderConfig = {
			...hostOptions?.folderConfig,
			...(hostOptions?.folderConfig?.configDir === undefined && typeof configDir === 'string'
				? { configDir }
				: {}),
		};
		const rawDoc = doc.toString();
		diagnostics.push(
			...buildRhizomeCommandFrontmatterDiagnostics({
				rawDoc,
				blocks,
				hostPath,
				folderConfig: effectiveFolderConfig,
				readPartialOrLayoutSync: hostOptions?.readPartialOrLayoutSync,
			}),
		);
		if (!(blocks.length === 1 && blocks[0]!.bodyTo < doc.length)) {
			const kind = resolvePartialOrLayoutKind(hostPath, effectiveFolderConfig);
			if (kind !== null && !hasDoNotIndexFrontmatterText(rawDoc)) {
				const extracted = extractSinglePartialOrLayoutBlock(rawDoc, {
					filepath: hostPath,
					kind,
					folderConfig: effectiveFolderConfig,
				});
				if (!extracted.ok && extracted.reason !== 'fence-info-error') {
					const diag = extracted.diagnostic;
					const from =
						doc.length === 0 || diag.span === null
							? 0
							: Math.max(0, Math.min(doc.length, diag.span.startOffset));
					const to =
						doc.length === 0
							? 0
							: diag.span !== null
								? Math.min(doc.length, Math.max(from + 1, diag.span.endOffset))
								: Math.min(doc.length, 1);
					if (doc.length === 0 || to > from) {
						const synthSpan: CodeBlockDiagnosticSpan = {
							startOffset: from,
							endOffset: to,
							code: 'TEMPLATE_SYNTAX_ERROR',
							severity: 'error',
							issue: diag.issue,
							hint: diag.hint,
							span: diag.span ?? {
								startOffset: 0,
								endOffset: 0,
								startLine: 1,
								startColumn: 1,
							},
						};
						diagnostics.push({
							from,
							to,
							severity: 'error',
							source: 'rhizome',
							message: synthSpan.issue,
							renderMessage: () => renderDiagnosticItemDom(synthSpan),
						});
					}
				}
			}
		}
	}

	for (const block of blocks) {
		if (block.fenceInfoError !== null) {
			const fenceErr = block.fenceInfoError;
			const from = Math.max(0, Math.min(doc.length, fenceErr.from));
			const to = Math.min(doc.length, Math.max(from + 1, fenceErr.to));
			if (to > from) {
				const synthSpan: CodeBlockDiagnosticSpan = {
					startOffset: from,
					endOffset: to,
					code: 'TEMPLATE_SYNTAX_ERROR',
					severity: 'error',
					issue: fenceErr.issue,
					hint: fenceErr.hint,
					span: {
						startOffset: from,
						endOffset: to,
						startLine: 1,
						startColumn: fenceErr.startColumn,
					},
				};
				diagnostics.push({
					from,
					to,
					severity: 'error',
					source: 'rhizome',
					message: synthSpan.issue,
					renderMessage: () => renderDiagnosticItemDom(synthSpan),
				});
			}
		}
		const analysis = getAnalysis(block.source, block.fromPath);
		for (const diag of analysis.diagnostics) {
			const from = block.bodyFrom + diag.startOffset;
			const to = Math.min(doc.length, Math.max(from + 1, block.bodyFrom + diag.endOffset));
			if (to <= from) {
				continue;
			}
			const actions = buildPass1QuickFixActions(diag, block.source, block.bodyFrom, from);
			diagnostics.push({
				from,
				to,
				severity: diag.severity,
				source: 'rhizome',
				message: diag.issue,
				renderMessage: () => renderDiagnosticItemDom(diag),
				...(actions ? { actions } : {}),
			});
		}
	}

	for (const exportWarn of collectLiveExportGraphLintDiagnostics(
		doc,
		blocks,
		hostPath,
		hostOptions?.exportGraph,
		{
			folderConfig: hostOptions?.folderConfig,
			isIgnoredHost: hostOptions?.isIgnoredHost,
		},
	)) {
		diagnostics.push(exportWarn);
	}

	for (const span of findRhizomeInlineSpans(doc)) {
		const inlineAnalysis = analyzeInlineRhizomeSpan(span.rawInterior, {
			unescapeTablePipes: span.unescapeTablePipes,
		});
		for (const diag of inlineAnalysis.diagnostics) {
			const from = span.interiorFrom + diag.startOffset;
			const to = Math.min(doc.length, Math.max(from + 1, span.interiorFrom + diag.endOffset));
			if (to <= from) {
				continue;
			}
			const actions = buildPass1QuickFixActions(
				diag,
				span.rawInterior,
				span.interiorFrom,
				from,
				span.unescapeTablePipes,
			);
			diagnostics.push({
				from,
				to,
				severity: diag.severity,
				source: 'rhizome',
				message: diag.issue,
				renderMessage: () => renderDiagnosticItemDom(diag),
				...(actions ? { actions } : {}),
			});
		}
	}

	for (const diag of collectActiveProseInlineLintDiagnostics(doc, hostOptions?.selectionRanges)) {
		diagnostics.push(diag);
	}

	diagnostics.sort((a, b) => a.from - b.from || a.to - b.to);
	return diagnostics;
}

/**
 * Creates the lint extension that underlines and explains diagnostics inside fenced `rhizome`
 * codeblocks, inline `◊` expressions, and prose inline properties / comments / PositionMarkers.
 *
 * @remarks
 * `needsRefresh` watches `configRefreshEffect` so diagnostics re-run when property types finish
 * loading after startup, plus selection changes that enter or leave suppressed prose inline ranges.
 */
export function createRhizomeLintExtension(
	getAnalysis: (source: string, view: EditorView, fromPath?: string | null) => CodeBlockAnalysis,
	configRefreshEffect: StateEffectType<void>,
	configDir?: string | null,
	resolveHostOptions?: (view: EditorView) => RhizomeLintHostOptions,
	extraRefreshEffects: ReadonlyArray<StateEffectType<void>> = [],
): Extension {
	return linter(
		(view) =>
			buildRhizomeLintDiagnostics(
				view.state.doc,
				(source, fromPath) => getAnalysis(source, view, fromPath),
				configDir,
				{
					...resolveHostOptions?.(view),
					selectionRanges: view.state.selection.ranges,
				},
			),
		{
			needsRefresh: (update) => {
				if (
					update.transactions.some((tr) =>
						tr.effects.some(
							(effect) =>
								effect.is(configRefreshEffect) ||
								extraRefreshEffects.some((extra) => effect.is(extra)),
						),
					)
				) {
					return true;
				}
				if (update.selectionSet && !update.docChanged) {
					return didProseLintSuppressionChange(
						update.state.doc,
						update.startState.selection.ranges,
						update.state.selection.ranges,
					);
				}
				return false;
			},
		},
	);
}
