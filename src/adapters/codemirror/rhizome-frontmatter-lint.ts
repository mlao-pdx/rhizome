import type { Action, Diagnostic } from '@codemirror/lint';
import type { EditorView } from '@codemirror/view';
import {
	blockTransitivelyHasTargetTagSync,
	hasDoNotIndexFrontmatterText,
	isPathInTemplatesFolder,
	resolveTemplateFolders,
	scanFrontmatterRhizomeCommandText,
	type TemplateFolderConfig,
} from '@core/templates';
import type { FencedRhizomeBlock } from './rhizome-code-blocks';
import { renderRhizomeLintTooltipDom } from './rhizome-inline-lint-actions';

const FRONTMATTER_COMMAND_CODE = 'RHIZOME_COMMAND_WARNING';

/**
 * Builds non-blocking `@codemirror/lint` frontmatter diagnostics and 1-click single-edit-distance
 * quick-fixes for `RhizomeCommand` (`docs/spec/Editor Ergonomics and Autocomplete.md` §4.2 #5).
 */
export function buildRhizomeCommandFrontmatterDiagnostics(params: {
	readonly rawDoc: string;
	readonly blocks: readonly FencedRhizomeBlock[];
	readonly hostPath: string;
	readonly folderConfig: TemplateFolderConfig;
	readonly readPartialOrLayoutSync?: ((vaultRelativePath: string) => string | null) | undefined;
}): readonly Diagnostic[] {
	const { rawDoc, blocks, hostPath, folderConfig, readPartialOrLayoutSync } = params;
	if (!hostPath || hasDoNotIndexFrontmatterText(rawDoc)) {
		return [];
	}
	const scanned = scanFrontmatterRhizomeCommandText(rawDoc);
	if (scanned === null) {
		return [];
	}

	const folders = resolveTemplateFolders(folderConfig);
	const propFrom = scanned.propertyFrom;
	const propTo = Math.max(propFrom + 1, Math.min(rawDoc.length, scanned.propertyTo));

	if (!isPathInTemplatesFolder(hostPath, folderConfig)) {
		const issue = `RhizomeCommand only registers Command Palette commands for templates in "${folders.templatesFolder}".`;
		const hint = `Move this note into "${folders.templatesFolder}" or remove 'RhizomeCommand' from frontmatter.`;
		return [
			{
				from: propFrom,
				to: propTo,
				severity: 'warning',
				message: issue,
				source: 'rhizome',
				renderMessage: () =>
					renderRhizomeLintTooltipDom({
						severity: 'warning',
						code: FRONTMATTER_COMMAND_CODE,
						issue,
						hint,
					}),
			},
		];
	}

	const diagnostics: Diagnostic[] = [];
	if (scanned.hasInvalidValue) {
		const invalidTokens = scanned.tokens.filter((t) => t.validMode === null);
		if (invalidTokens.length > 0) {
			for (const tok of invalidTokens) {
				const from = tok.from;
				const to = Math.max(from + 1, Math.min(rawDoc.length, tok.to));
				let actions: Action[] | undefined;
				if (tok.suggestedMode !== null) {
					const suggested = tok.suggestedMode;
					const replacement =
						tok.quoteChar !== null
							? `${tok.quoteChar}${suggested}${tok.quoteChar}`
							: suggested;
					actions = [
						{
							name: `Change to '${suggested}'`,
							apply(view: EditorView, actionFrom: number, actionTo: number) {
								view.dispatch({
									changes: {
										from: actionFrom,
										to: actionTo,
										insert: replacement,
									},
								});
							},
						},
					];
				}
				const issue = `Unrecognized RhizomeCommand mode "${tok.unquotedValue}". Supported modes are "create" and "insert".`;
				const hint =
					tok.suggestedMode !== null
						? `Use '${tok.suggestedMode}' instead.`
						: 'Set RhizomeCommand to "create", "insert", or ["create", "insert"].';
				diagnostics.push({
					from,
					to,
					severity: 'warning',
					message: issue,
					source: 'rhizome',
					renderMessage: () =>
						renderRhizomeLintTooltipDom({
							severity: 'warning',
							code: FRONTMATTER_COMMAND_CODE,
							issue,
							hint,
						}),
					...(actions !== undefined ? { actions } : {}),
				});
			}
		} else {
			const issue = 'RhizomeCommand must be "create", "insert", or ["create", "insert"].';
			diagnostics.push({
				from: propFrom,
				to: propTo,
				severity: 'warning',
				message: issue,
				source: 'rhizome',
				renderMessage: () =>
					renderRhizomeLintTooltipDom({
						severity: 'warning',
						code: FRONTMATTER_COMMAND_CODE,
						issue,
						hint: 'Provide "create", "insert", or both as a YAML list.',
					}),
			});
		}
	}

	if (blocks.length === 0) {
		const issue =
			'This template has no rhizome or rhizome-sample codeblock yet; its RhizomeCommand palette command cannot run until a codeblock is added.';
		diagnostics.push({
			from: propFrom,
			to: propTo,
			severity: 'warning',
			message: issue,
			source: 'rhizome',
			renderMessage: () =>
				renderRhizomeLintTooltipDom({
					severity: 'warning',
					code: FRONTMATTER_COMMAND_CODE,
					issue,
					hint: 'Add a fenced rhizome or rhizome-sample codeblock to this template.',
				}),
		});
	} else if (scanned.modes.includes('insert')) {
		const hasInsertBlock = blocks.some(
			(b) =>
				!blockTransitivelyHasTargetTagSync(b.source, folderConfig, readPartialOrLayoutSync),
		);
		if (!hasInsertBlock) {
			const insertTok = scanned.tokens.find((t) => t.validMode === 'insert');
			const from = insertTok ? insertTok.from : propFrom;
			const to = Math.max(
				from + 1,
				Math.min(rawDoc.length, insertTok ? insertTok.to : propTo),
			);
			const issue =
				'RhizomeCommand includes "insert", but every codeblock in this template uses {% target %}.';
			diagnostics.push({
				from,
				to,
				severity: 'warning',
				message: issue,
				source: 'rhizome',
				renderMessage: () =>
					renderRhizomeLintTooltipDom({
						severity: 'warning',
						code: FRONTMATTER_COMMAND_CODE,
						issue,
						hint: 'Add a codeblock without {% target %} or remove "insert" so Insert from template can run.',
					}),
			});
		}
	}

	return diagnostics;
}
