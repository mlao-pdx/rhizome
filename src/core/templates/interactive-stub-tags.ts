import type { SourceSpan } from '@core/search';
import {
	type Context,
	type Liquid,
	Tag,
	type TagToken,
	type Template,
	type TopLevelToken,
	TypeGuards,
	type ValueToken,
} from 'liquidjs';
import {
	offsetRangeToSourceSpan,
	type QueryTagBinding,
	type QueryTagEnvironment,
	type VisitedTemplateFileEntry,
} from './query-tag';
import {
	assertNoDirectionModifiers,
	parseArgListFromString,
	type ParsedArgList,
} from './rhizome-arg-parser';
import { TaggedTemplateDiagnosticError } from './target-tag';
import { readTemplateTargetState } from './template-target-state';
import { installTemporalTokenizerExtensions } from './temporal-drop';

const QUOTED_LITERAL_RE = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g;
const AT_INPUT_REF_RE = /(?:^|[^a-zA-Z0-9_.-])@input(?![a-zA-Z0-9_-])/;

interface InspectableBranchNode {
	readonly value?: { getText?: () => string };
	readonly values?: readonly { getText?: () => string }[];
	readonly templates?: readonly Template[];
}

interface InspectableAstNode {
	readonly name?: string;
	readonly token?: {
		readonly begin?: unknown;
		readonly end?: unknown;
		readonly input?: unknown;
		readonly args?: string;
	};
	readonly file?: unknown;
	readonly args?: { readonly hash?: Record<string, { getText?: () => string } | undefined> };
	readonly templates?: readonly Template[];
	readonly elseTemplates?: readonly Template[];
	readonly branches?: readonly InspectableBranchNode[];
}

function exprTextReferencesAtInput(raw: string): boolean {
	if (!raw.includes('@input')) {
		return false;
	}
	const unquoted = raw.replace(QUOTED_LITERAL_RE, ' ');
	return AT_INPUT_REF_RE.test(unquoted);
}

function resolveNodeSpan(
	rootSource: string,
	env: QueryTagEnvironment,
	currentFile: string | null,
	token:
		{ readonly begin?: unknown; readonly end?: unknown; readonly input?: unknown } | undefined,
): SourceSpan | null {
	if (!token || typeof token.begin !== 'number' || typeof token.end !== 'number') {
		return null;
	}
	const targetSource =
		currentFile !== null
			? (env.fileSources.get(currentFile) ??
				(typeof token.input === 'string' ? token.input : null))
			: rootSource;
	if (typeof targetSource !== 'string') {
		return null;
	}
	return offsetRangeToSourceSpan(targetSource, token.begin, Math.max(token.begin + 1, token.end));
}

/**
 * Returns `true` when `templates` (or any transitively referenced partial/layout in `visitedFiles`)
 * declares at least one `{% prompt %}` or `{% suggest %}` tag.
 */
export function templatesDeclareInteractiveInputs(
	templates: readonly Template[],
	visitedFiles: ReadonlyMap<string, VisitedTemplateFileEntry>,
	normalizeKey: (kind: 'layout' | 'render', rawFile: string) => string,
	seenKeys: Set<string> = new Set(),
): boolean {
	for (const tpl of templates) {
		if (!(tpl instanceof Tag)) {
			continue;
		}
		const node = tpl as unknown as InspectableAstNode;
		const tagName = node.name ?? '';
		if (tagName === 'prompt' || tagName === 'suggest') {
			return true;
		}
		if ((tagName === 'render' || tagName === 'layout') && typeof node.file === 'string') {
			const key = normalizeKey(tagName, node.file);
			if (!seenKeys.has(key)) {
				seenKeys.add(key);
				const entry = visitedFiles.get(key);
				if (
					entry &&
					templatesDeclareInteractiveInputs(
						entry.templates,
						visitedFiles,
						normalizeKey,
						seenKeys,
					)
				) {
					return true;
				}
			}
		}
		if (
			node.templates !== undefined &&
			templatesDeclareInteractiveInputs(node.templates, visitedFiles, normalizeKey, seenKeys)
		) {
			return true;
		}
		if (
			node.elseTemplates !== undefined &&
			templatesDeclareInteractiveInputs(
				node.elseTemplates,
				visitedFiles,
				normalizeKey,
				seenKeys,
			)
		) {
			return true;
		}
		if (node.branches !== undefined) {
			for (const b of node.branches) {
				if (
					b.templates !== undefined &&
					templatesDeclareInteractiveInputs(
						b.templates,
						visitedFiles,
						normalizeKey,
						seenKeys,
					)
				) {
					return true;
				}
			}
		}
	}
	return false;
}

function findFirstAtInputNode(
	nodes: readonly Template[],
	visitedFiles: ReadonlyMap<string, VisitedTemplateFileEntry>,
	normalizeKey: (kind: 'layout' | 'render', rawFile: string) => string,
	seenPartials: Set<string> = new Set(),
): InspectableAstNode | null {
	for (const tpl of nodes) {
		const node = tpl as unknown as InspectableAstNode;
		if (!(tpl instanceof Tag)) {
			// Skip static Markdown `HTML` nodes; only inspect `{{ ... }}` `Output` tokens.
			if (!node.token || !TypeGuards.isOutputToken(node.token)) {
				continue;
			}
			const rawContent = node.token.content;
			if (rawContent.length > 0 && exprTextReferencesAtInput(rawContent)) {
				return node;
			}
			continue;
		}

		const tagName = node.name ?? '';
		if (tagName === 'raw' || tagName === 'query' || tagName === '#') {
			continue;
		}
		if (tagName !== 'rhizome') {
			const rawArgs = node.token?.args ?? '';
			if (exprTextReferencesAtInput(rawArgs)) {
				return node;
			}
		}
		if (tagName === 'render' && typeof node.file === 'string') {
			const key = normalizeKey('render', node.file);
			if (!seenPartials.has(key)) {
				seenPartials.add(key);
				const entry = visitedFiles.get(key);
				if (
					entry &&
					findFirstAtInputNode(
						entry.templates,
						visitedFiles,
						normalizeKey,
						seenPartials,
					) !== null
				) {
					return node;
				}
			}
		}
		if (node.branches !== undefined) {
			for (const b of node.branches) {
				if (b.value?.getText && exprTextReferencesAtInput(b.value.getText())) {
					return node;
				}
				if (b.values !== undefined) {
					for (const v of b.values) {
						if (v.getText && exprTextReferencesAtInput(v.getText())) {
							return node;
						}
					}
				}
				if (b.templates !== undefined) {
					const hit = findFirstAtInputNode(
						b.templates,
						visitedFiles,
						normalizeKey,
						seenPartials,
					);
					if (hit !== null) return hit;
				}
			}
		}
		if (node.templates !== undefined) {
			const hit = findFirstAtInputNode(
				node.templates,
				visitedFiles,
				normalizeKey,
				seenPartials,
			);
			if (hit !== null) return hit;
		}
		if (node.elseTemplates !== undefined) {
			const hit = findFirstAtInputNode(
				node.elseTemplates,
				visitedFiles,
				normalizeKey,
				seenPartials,
			);
			if (hit !== null) return hit;
		}
	}
	return null;
}

/**
 * Emits `LAYOUT_INPUT_OUTSIDE_BLOCK_WARNING` (`severity: 'warning'`) when a child template
 * reads `@input` outside `{% block %}` while wrapping a `{% layout %}` that declares
 * `{% prompt %}` or `{% suggest %}`.
 */
export function collectLayoutInputOutsideBlockWarnings(
	rootSource: string,
	env: QueryTagEnvironment,
	templates: readonly Template[],
	currentFile: string | null,
	normalizeKey: (kind: 'layout' | 'render', rawFile: string) => string,
): void {
	for (let i = 0; i < templates.length; i++) {
		const tpl = templates[i]!;
		if (!(tpl instanceof Tag)) {
			continue;
		}
		const node = tpl as unknown as InspectableAstNode;
		if (node.name !== 'layout' || typeof node.file !== 'string') {
			continue;
		}
		const rawFile = node.file;
		const layoutKey = normalizeKey('layout', rawFile);
		const layoutEntry = env.visitedFiles.get(layoutKey);
		if (
			!layoutEntry ||
			!templatesDeclareInteractiveInputs(
				layoutEntry.templates,
				env.visitedFiles,
				normalizeKey,
			)
		) {
			continue;
		}

		const beforeLayout = templates.slice(0, i);
		let offending: InspectableAstNode | null = findFirstAtInputNode(
			beforeLayout,
			env.visitedFiles,
			normalizeKey,
		);

		if (offending === null && node.args?.hash) {
			for (const val of Object.values(node.args.hash)) {
				const txt = val?.getText?.() ?? '';
				if (exprTextReferencesAtInput(txt)) {
					offending = node;
					break;
				}
			}
		}

		if (offending === null && node.templates !== undefined) {
			const nonBlockNodes = node.templates.filter(
				(c) => !(c instanceof Tag && (c as { readonly name?: string }).name === 'block'),
			);
			offending = findFirstAtInputNode(nonBlockNodes, env.visitedFiles, normalizeKey);
		}

		if (offending !== null) {
			const span =
				resolveNodeSpan(rootSource, env, currentFile, offending.token) ??
				resolveNodeSpan(rootSource, env, currentFile, node.token);
			const inFileSuffix = currentFile !== null ? ` (in '${currentFile}')` : '';
			const already = env.diagnostics.some(
				(d) =>
					d.code === 'LAYOUT_INPUT_OUTSIDE_BLOCK_WARNING' &&
					d.file === currentFile &&
					d.span?.startOffset === span?.startOffset,
			);
			if (!already) {
				env.diagnostics.push(
					Object.freeze({
						code: 'LAYOUT_INPUT_OUTSIDE_BLOCK_WARNING',
						severity: 'warning',
						issue: `Reading '@input' outside '{% block %}' evaluates before layout '${rawFile}' runs its '{% prompt %}' / '{% suggest %}' tags${inFileSuffix}.`,
						hint: "Move '@input' expressions inside a named '{% block <name> %}...{% endblock %}' tag so the layout collects inputs first.",
						span,
						file: currentFile,
					}),
				);
			}
		}
	}
}

/**
 * Registers Pass-1-parseable `{% prompt %}` and `{% suggest %}` tags on `liquid`.
 * Per `docs/spec/One-time Templates.md`, these are no-ops in reactive `dynamicCodeblock` renders
 * and fail deterministically if reached in one-time triggers ahead of Stage 4 (Chunks 4.1–4.2).
 */
export function registerInteractiveStubTags(
	liquid: Liquid,
	getBinding: () => QueryTagBinding,
): void {
	function createInteractiveStubTag(tagKind: 'prompt' | 'suggest') {
		return class InteractiveStubTag extends Tag {
			public readonly parsedArgs: ParsedArgList | null;
			private readonly headerSpan: SourceSpan;
			private readonly externalFile: string | null;

			public constructor(
				tagToken: TagToken,
				remainTokens: TopLevelToken[],
				liquidInstance: Liquid,
			) {
				super(tagToken, remainTokens, liquidInstance);
				const { env, originalSource } = getBinding();
				const externalFile =
					typeof tagToken.file === 'string' && tagToken.file.trim().length > 0
						? tagToken.file.trim()
						: null;
				const source =
					(externalFile !== null ? env.fileSources.get(externalFile) : originalSource) ??
					tagToken.input;
				const headerSpan = offsetRangeToSourceSpan(source, tagToken.begin, tagToken.end);
				this.headerSpan = headerSpan;
				this.externalFile = externalFile;

				const trimmed = tagToken.args.trim();
				if (trimmed.length === 0) {
					this.parsedArgs = null;
					env.diagnostics.push(
						Object.freeze({
							code: 'TEMPLATE_SYNTAX_ERROR',
							severity: 'error',
							issue: `Missing arguments in '{% ${tagKind} %}' tag.`,
							hint:
								tagKind === 'prompt'
									? 'Pass at least one field, e.g., \'{% prompt text: "" as title %}\'.'
									: "Pass a candidate expression, e.g., '{% suggest query.notes as chosen %}'.",
							span: headerSpan,
							file: externalFile,
						}),
					);
					return;
				}

				installTemporalTokenizerExtensions();
				try {
					const parsed = parseArgListFromString(trimmed, externalFile ?? undefined);
					assertNoDirectionModifiers(
						parsed,
						`'{% ${tagKind} %}' tag`,
						(m) => new Error(m),
					);
					this.parsedArgs = parsed;
				} catch (err: unknown) {
					this.parsedArgs = null;
					const msg = err instanceof Error ? err.message : String(err);
					env.diagnostics.push(
						Object.freeze({
							code: 'TEMPLATE_SYNTAX_ERROR',
							severity: 'error',
							issue: msg.endsWith('.') ? msg : `${msg}.`,
							hint: `Check the argument syntax inside '{% ${tagKind} ... %}'.`,
							span: headerSpan,
							file: externalFile,
						}),
					);
				}
			}

			public render(ctx: Context): void {
				const state = readTemplateTargetState(ctx);
				if (state === null || state.trigger === 'dynamicCodeblock') {
					return;
				}
				throw new TaggedTemplateDiagnosticError(
					Object.freeze({
						code: 'TEMPLATE_RENDER_ERROR',
						severity: 'error',
						issue: `Interactive '{% ${tagKind} %}' modals are not yet enabled in '${state.trigger}' template runs.`,
						hint: "Interactive '{% prompt %}' and '{% suggest %}' execution lands in Stage 4 (Chunks 4.1–4.2).",
						span: this.headerSpan,
						file: this.externalFile,
					}),
				);
			}

			public *arguments(): IterableIterator<ValueToken> {
				if (this.parsedArgs !== null) {
					for (const p of this.parsedArgs.positional) {
						yield p.expr;
					}
					for (const n of this.parsedArgs.named) {
						yield n.expr;
					}
				}
			}
		};
	}

	liquid.registerTag('prompt', createInteractiveStubTag('prompt'));
	liquid.registerTag('suggest', createInteractiveStubTag('suggest'));
}
