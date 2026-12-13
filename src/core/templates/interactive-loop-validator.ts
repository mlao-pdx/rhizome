import type { SourceSpan } from '@core/search';
import { Tag, type Template } from 'liquidjs';
import {
	offsetRangeToSourceSpan,
	type QueryTagEnvironment,
	type VisitedTemplateFileEntry,
} from './query-tag';

interface LoopInspectableTag {
	readonly name?: string;
	readonly block?: string;
	readonly file?: unknown;
	readonly token?: {
		readonly begin?: unknown;
		readonly end?: unknown;
		readonly input?: unknown;
	};
	readonly templates?: readonly Template[];
	readonly elseTemplates?: readonly Template[];
	readonly branches?: readonly { readonly templates?: readonly Template[] }[];
}

function getDirectChildTemplates(tag: LoopInspectableTag): Template[] {
	const out: Template[] = [];
	if (tag.templates !== undefined) {
		out.push(...tag.templates);
	}
	if (tag.branches !== undefined) {
		for (const branch of tag.branches) {
			if (branch.templates !== undefined) {
				out.push(...branch.templates);
			}
		}
	}
	if (tag.elseTemplates !== undefined) {
		out.push(...tag.elseTemplates);
	}
	return out;
}

function resolveInteractiveTagSpan(
	rootSource: string,
	env: QueryTagEnvironment,
	currentFile: string | null,
	token:
		{ readonly begin?: unknown; readonly end?: unknown; readonly input?: unknown } | undefined,
): SourceSpan | null {
	if (!token || typeof token.begin !== 'number' || typeof token.end !== 'number') {
		return null;
	}
	const source =
		currentFile !== null
			? (env.fileSources.get(currentFile) ??
				(typeof token.input === 'string' ? token.input : null))
			: rootSource;
	if (typeof source !== 'string') {
		return null;
	}
	return offsetRangeToSourceSpan(source, token.begin, Math.max(token.begin + 1, token.end));
}

function recordInteractiveLoopDiagnostic(
	rootSource: string,
	env: QueryTagEnvironment,
	tagName: 'prompt' | 'suggest',
	currentFile: string | null,
	token:
		{ readonly begin?: unknown; readonly end?: unknown; readonly input?: unknown } | undefined,
): void {
	const span = resolveInteractiveTagSpan(rootSource, env, currentFile, token);
	const already = env.diagnostics.some(
		(d) =>
			d.code === 'INTERACTIVE_TAG_IN_LOOP_ERROR' &&
			d.file === currentFile &&
			d.span?.startOffset === span?.startOffset,
	);
	if (already) {
		return;
	}
	const inFileSuffix = currentFile !== null ? ` (in '${currentFile}')` : '';
	env.diagnostics.push(
		Object.freeze({
			code: 'INTERACTIVE_TAG_IN_LOOP_ERROR',
			severity: 'error',
			issue: `Interactive '{% ${tagName} %}' tags are not permitted inside '{% for %}' loops${inFileSuffix}.`,
			hint: `Hoist '{% ${tagName} %}' above '{% for %}' (for example, use '{% suggest ..., multiple: true %}' before the loop and iterate over '@input.<name>').`,
			span,
			file: currentFile,
		}),
	);
}

function walkLayoutChildTemplates(
	children: readonly Template[],
	loopBlocks: ReadonlySet<string>,
	inLoop: boolean,
	visit: (subNodes: readonly Template[], subInLoop: boolean) => void,
): void {
	const hasExplicitAnon = children.some(
		(c) =>
			c instanceof Tag &&
			((c as unknown as LoopInspectableTag).name ?? '') === 'block' &&
			((c as unknown as LoopInspectableTag).block ?? '') === '',
	);
	for (const cNode of children) {
		if (
			cNode instanceof Tag &&
			((cNode as unknown as LoopInspectableTag).name ?? '') === 'block'
		) {
			const cTag = cNode as unknown as LoopInspectableTag;
			visit(cTag.templates ?? [], inLoop || loopBlocks.has(cTag.block ?? ''));
		} else {
			visit([cNode], inLoop || (!hasExplicitAnon && loopBlocks.has('')));
		}
	}
}

/**
 * Collects the names of `{% block <name> %}` slots in `layoutTemplates` (and any chained parent
 * layouts) that execute inside a direct or indirect `{% for %}` loop.
 */
export function collectLoopNestedLayoutBlockNames(
	layoutTemplates: readonly Template[],
	visitedFiles: ReadonlyMap<string, VisitedTemplateFileEntry>,
	normalizeKey: (kind: 'layout' | 'render', rawFile: string) => string,
	outerInLoop = false,
	seenLayoutKeys: Set<string> = new Set(),
	memo: Map<string, ReadonlySet<string>> = new Map(),
): ReadonlySet<string> {
	const loopBlocks = new Set<string>();

	const walk = (nodes: readonly Template[], inLoop: boolean): void => {
		for (const tpl of nodes) {
			if (!(tpl instanceof Tag)) continue;
			const tag = tpl as unknown as LoopInspectableTag;
			const name = tag.name ?? '';

			if (name === 'block') {
				if (inLoop) loopBlocks.add(tag.block ?? '');
				if (Array.isArray(tag.templates)) walk(tag.templates, inLoop);
				continue;
			}

			if (name === 'layout' && typeof tag.file === 'string') {
				const parentKey = normalizeKey('layout', tag.file);
				const memoKey = `${parentKey}|${inLoop ? '1' : '0'}`;
				let parentLoopBlocks: ReadonlySet<string> = memo.get(memoKey) ?? new Set();
				if (!memo.has(memoKey) && !seenLayoutKeys.has(parentKey)) {
					seenLayoutKeys.add(parentKey);
					const parentEntry = visitedFiles.get(parentKey);
					if (parentEntry) {
						parentLoopBlocks = collectLoopNestedLayoutBlockNames(
							parentEntry.templates,
							visitedFiles,
							normalizeKey,
							inLoop,
							seenLayoutKeys,
							memo,
						);
						if (seenLayoutKeys.size === 1) {
							memo.set(memoKey, parentLoopBlocks);
						}
					}
					seenLayoutKeys.delete(parentKey);
				}
				walkLayoutChildTemplates(tag.templates ?? [], parentLoopBlocks, inLoop, walk);
				continue;
			}

			walk(getDirectChildTemplates(tag), inLoop || name === 'for');
		}
	};

	walk(layoutTemplates, outerInLoop);
	return loopBlocks;
}

/**
 * Validates that neither `{% prompt %}` nor `{% suggest %}` appears inside a direct `{% for %}`
 * loop in `templates` (used synchronously in root Pass 1 and CM6 static analysis).
 */
export function validateDirectInteractiveTagsNotInLoop(
	rootSource: string,
	env: QueryTagEnvironment,
	templates: readonly Template[],
	currentFile: string | null,
	inLoop = false,
): void {
	for (const tpl of templates) {
		if (!(tpl instanceof Tag)) continue;
		const tag = tpl as unknown as LoopInspectableTag;
		const name = tag.name ?? '';
		if ((name === 'prompt' || name === 'suggest') && inLoop) {
			recordInteractiveLoopDiagnostic(rootSource, env, name, currentFile, tag.token);
		}
		const nextInLoop = inLoop || name === 'for';
		validateDirectInteractiveTagsNotInLoop(
			rootSource,
			env,
			getDirectChildTemplates(tag),
			currentFile,
			nextInLoop,
		);
	}
}

/**
 * Validates that neither `{% prompt %}` nor `{% suggest %}` appears inside any direct loop,
 * indirect `{% render %}` / `{% layout %}` loop (including diamond partial reuse), or loop-nested
 * layout `{% block %}` override across the resolved Pass-1 template graph.
 */
export function validateInteractiveTagsAcrossTreePass1(
	rootSource: string,
	env: QueryTagEnvironment,
	rootTemplates: readonly Template[],
	visitedFiles: ReadonlyMap<string, VisitedTemplateFileEntry>,
	normalizeKey: (kind: 'layout' | 'render', rawFile: string) => string,
): void {
	const seenFileStates = new Set<string>();
	const activeChain = new Set<string>();
	const layoutBlocksMemo = new Map<string, ReadonlySet<string>>();

	const walkNodes = (
		nodes: readonly Template[],
		currentFile: string | null,
		inLoop: boolean,
	): void => {
		for (const tpl of nodes) {
			if (!(tpl instanceof Tag)) continue;
			const tag = tpl as unknown as LoopInspectableTag;
			const name = tag.name ?? '';

			if ((name === 'prompt' || name === 'suggest') && inLoop) {
				recordInteractiveLoopDiagnostic(rootSource, env, name, currentFile, tag.token);
				continue;
			}

			if (name === 'render' && typeof tag.file === 'string') {
				const key = normalizeKey('render', tag.file);
				const entry = visitedFiles.get(key);
				const stateKey = `${key}|${inLoop ? '1' : '0'}`;
				if (entry && !activeChain.has(key) && !seenFileStates.has(stateKey)) {
					seenFileStates.add(stateKey);
					activeChain.add(key);
					walkNodes(entry.templates, entry.resolvedFile, inLoop);
					activeChain.delete(key);
				}
				continue;
			}

			if (name === 'layout' && typeof tag.file === 'string') {
				const key = normalizeKey('layout', tag.file);
				const entry = visitedFiles.get(key);
				const stateKey = `${key}|${inLoop ? '1' : '0'}`;
				let loopBlocks: ReadonlySet<string> = layoutBlocksMemo.get(stateKey) ?? new Set();
				if (entry && !activeChain.has(key)) {
					if (!layoutBlocksMemo.has(stateKey)) {
						loopBlocks = collectLoopNestedLayoutBlockNames(
							entry.templates,
							visitedFiles,
							normalizeKey,
							inLoop,
							new Set([key]),
							layoutBlocksMemo,
						);
						layoutBlocksMemo.set(stateKey, loopBlocks);
					}
					if (!seenFileStates.has(stateKey)) {
						seenFileStates.add(stateKey);
						activeChain.add(key);
						walkNodes(entry.templates, entry.resolvedFile, inLoop);
						activeChain.delete(key);
					}
				}
				walkLayoutChildTemplates(tag.templates ?? [], loopBlocks, inLoop, (sub, subLoop) =>
					walkNodes(sub, currentFile, subLoop),
				);
				continue;
			}

			const nextInLoop = inLoop || name === 'for';
			walkNodes(getDirectChildTemplates(tag), currentFile, nextInLoop);
		}
	};

	walkNodes(rootTemplates, null, false);
}
