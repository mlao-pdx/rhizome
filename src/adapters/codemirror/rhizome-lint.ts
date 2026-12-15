import { type Diagnostic, linter } from '@codemirror/lint';
import type { Extension, StateEffectType, Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import {
	analyzeInlineRhizomeSpan,
	type CodeBlockAnalysis,
	type CodeBlockDiagnosticSpan,
	extractSinglePartialOrLayoutBlock,
	hasDoNotIndexFrontmatterText,
	resolvePartialOrLayoutKind,
	type TemplateFolderConfig,
} from '@core/templates';
import { findRhizomeCodeBlocks } from './rhizome-code-blocks';
import { findRhizomeInlineSpans } from './rhizome-inline-spans';

export interface RhizomeLintHostOptions {
	readonly hostPath?: string | null | undefined;
	readonly folderConfig?: TemplateFolderConfig | undefined;
}

function renderDiagnosticItemDom(diag: CodeBlockDiagnosticSpan): HTMLElement {
	const item = createDiv({
		cls: `cm-rhizome-tooltip-item cm-rhizome-tooltip-${diag.severity}`,
	});

	const header = item.createDiv({ cls: 'cm-rhizome-tooltip-header' });
	header.createSpan({
		cls: `cm-rhizome-tooltip-badge cm-rhizome-tooltip-badge-${diag.severity}`,
		text: diag.severity.toUpperCase(),
	});
	header.createEl('code', { cls: 'cm-rhizome-tooltip-code', text: diag.code });

	item.createDiv({ cls: 'cm-rhizome-tooltip-issue', text: diag.issue });

	if (diag.hint) {
		item.createDiv({ cls: 'cm-rhizome-tooltip-hint', text: `Fix: ${diag.hint}` });
	}

	return item;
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
	if (hostPath !== null && !(blocks.length === 1 && blocks[0]!.bodyTo < doc.length)) {
		const effectiveFolderConfig: TemplateFolderConfig = {
			...hostOptions?.folderConfig,
			...(hostOptions?.folderConfig?.configDir === undefined && typeof configDir === 'string'
				? { configDir }
				: {}),
		};
		const kind = resolvePartialOrLayoutKind(hostPath, effectiveFolderConfig);
		if (kind !== null) {
			const rawDoc = doc.toString();
			if (!hasDoNotIndexFrontmatterText(rawDoc)) {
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
			diagnostics.push({
				from,
				to,
				severity: diag.severity,
				source: 'rhizome',
				message: diag.issue,
				renderMessage: () => renderDiagnosticItemDom(diag),
			});
		}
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
			diagnostics.push({
				from,
				to,
				severity: diag.severity,
				source: 'rhizome',
				message: diag.issue,
				renderMessage: () => renderDiagnosticItemDom(diag),
			});
		}
	}

	diagnostics.sort((a, b) => a.from - b.from || a.to - b.to);
	return diagnostics;
}

/**
 * Creates the lint extension that underlines and explains diagnostics inside fenced `rhizome`
 * codeblocks.
 *
 * @remarks
 * `needsRefresh` watches `configRefreshEffect` so diagnostics re-run when property types finish
 * loading after startup; lint already re-runs on every document change.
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
				resolveHostOptions?.(view),
			),
		{
			needsRefresh: (update) =>
				update.transactions.some((tr) =>
					tr.effects.some(
						(effect) =>
							effect.is(configRefreshEffect) ||
							extraRefreshEffects.some((extra) => effect.is(extra)),
					),
				),
		},
	);
}
