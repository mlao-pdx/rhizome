import { BoundedLruMap } from '@core/cache/bounded-lru-map';
import { Tag, type Template } from 'liquidjs';
import type { ExtractLocalSymbolsOptions, LocalCodeBlockSymbols } from './completion-catalog-types';
import { maskActiveConstructAndCloseOpenBlocks } from './completion-local-symbol-mask';
import {
	addUniquePath,
	collectInteractiveInputPaths,
	createUniquePathBag,
} from './partial-param-ast-reads';
import { parseRhizomeTemplatePass1ForAnalysis } from './template-pass1';
import type { ParsedVarPathBinding } from './var-path-tag-args';

interface CachedBlockAstEntry {
	readonly queryNames: readonly string[];
	readonly templates: readonly Template[] | null;
}

const LOCAL_SYMBOL_AST_CACHE = new BoundedLruMap<string, CachedBlockAstEntry>(32);

function getSourcePathForRole(folderRole: ExtractLocalSymbolsOptions['folderRole']): string {
	if (folderRole === 'partials') return 'Rhizome/partials/__active__.md';
	if (folderRole === 'layouts') return 'Rhizome/layouts/__active__.md';
	if (folderRole === 'templates') return 'Rhizome/templates/__active__.md';
	return 'Notes/__active__.md';
}

function parseMaskedBlock(
	maskedSource: string,
	folderRole: ExtractLocalSymbolsOptions['folderRole'],
): CachedBlockAstEntry {
	const cacheKey = `${folderRole}\0${maskedSource}`;
	const hit = LOCAL_SYMBOL_AST_CACHE.get(cacheKey);
	if (hit) return hit;

	const parsed = parseRhizomeTemplatePass1ForAnalysis(maskedSource, {
		sourcePath: getSourcePathForRole(folderRole),
		folderConfig: { rhizomeFolder: 'Rhizome', configDir: '' },
	});
	const entry: CachedBlockAstEntry = Object.freeze({
		queryNames: Object.freeze(parsed.env.queries.map((q) => q.name)),
		templates: parsed.templates,
	});
	LOCAL_SYMBOL_AST_CACHE.set(cacheKey, entry);
	return entry;
}

/**
 * Extracts local `query.<name>`, `@input.<deep.path>`, `{% layout %}` / `{% block %}`, and
 * cursor-scoped local variable bindings from a codeblock's Pass-1 AST / token stream.
 */
export function extractLocalCodeBlockSymbols(
	blockSource: string,
	cursorRelOffset: number,
	options: ExtractLocalSymbolsOptions,
): LocalCodeBlockSymbols {
	if (blockSource.trim().length === 0) {
		return Object.freeze({
			queryNames: Object.freeze([]),
			inputPaths: Object.freeze([]),
			localVars: Object.freeze([]),
			activeLayoutPath: null,
			definedBlockNames: Object.freeze([]),
		});
	}

	const { masked, effectiveCursor } = maskActiveConstructAndCloseOpenBlocks(
		blockSource,
		cursorRelOffset,
	);
	const parsed = parseMaskedBlock(masked, options.folderRole);

	const allowQueries = options.folderRole !== 'partials' && options.folderRole !== 'layouts';
	const querySet = new Set<string>();
	if (allowQueries) {
		for (const qName of parsed.queryNames) {
			if (qName.length > 0 && qName !== options.enclosingQueryName) querySet.add(qName);
		}
		const queryRe = /(?:^\s*|\{%-?\s*)query\s+([A-Za-z_][A-Za-z0-9_]*)\b/gm;
		let m: RegExpExecArray | null;
		while ((m = queryRe.exec(blockSource)) !== null) {
			const qn = m[1]!;
			if (qn !== options.enclosingQueryName) querySet.add(qn);
		}
	}

	const inputBag = createUniquePathBag();
	const localVars: Array<{
		readonly segments: readonly string[];
		readonly sourceKind: 'assign' | 'mock' | 'capture' | 'for' | 'import';
		readonly detail?: string | undefined;
	}> = [];
	const localKeys = new Set<string>();
	const addLocalVar = (
		segs: readonly string[],
		sourceKind: 'assign' | 'mock' | 'capture' | 'for' | 'import',
		detail?: string,
	): void => {
		if (segs.length === 0) return;
		const key = segs.join('\0');
		if (!localKeys.has(key)) {
			localKeys.add(key);
			localVars.push(
				Object.freeze({
					segments: Object.freeze([...segs]),
					sourceKind,
					...(detail !== undefined ? { detail } : {}),
				}),
			);
		}
	};

	let activeLayoutPath: string | null = null;
	const definedBlockSet = new Set<string>();

	const walkTemplates = (list: readonly Template[], parentEndOffset: number): void => {
		for (let i = 0; i < list.length; i++) {
			const tpl = list[i]!;
			if (!(tpl instanceof Tag)) continue;
			const tagName = tpl.name;
			const rawTag = tpl as unknown as Record<string, unknown>;
			const tokEnd = tpl.token.end;
			const nextSibling = list[i + 1];
			const nodeEndOffset =
				nextSibling !== undefined ? nextSibling.token.begin : parentEndOffset;

			if (tagName === 'layout') {
				if (typeof rawTag['file'] === 'string' && activeLayoutPath === null) {
					activeLayoutPath = rawTag['file'];
				}
				const inner = rawTag['templates'] as readonly Template[] | undefined;
				if (Array.isArray(inner)) walkTemplates(inner, nodeEndOffset);
				continue;
			}

			if (tagName === 'block') {
				const bName = typeof rawTag['block'] === 'string' ? rawTag['block'] : '';
				if (bName.length > 0) definedBlockSet.add(bName);
				const inner = rawTag['templates'] as readonly Template[] | undefined;
				if (Array.isArray(inner)) walkTemplates(inner, nodeEndOffset);
				continue;
			}

			if (tagName === 'prompt' || tagName === 'suggest') {
				collectInteractiveInputPaths(tagName, rawTag, inputBag);
				continue;
			}

			if (tagName === 'assign' && tokEnd <= effectiveCursor) {
				const entries =
					(rawTag['entries'] as readonly ParsedVarPathBinding[] | undefined) ?? [];
				for (const e of entries) {
					const segs =
						e.staticSegments ??
						(e.pos.targetPath && e.pos.targetPath.segments.length > 0
							? [e.pos.targetPath.segments[0]!]
							: null);
					if (segs) addLocalVar(segs, 'assign');
				}
				continue;
			}

			if (
				tagName === 'mock' &&
				(options.folderRole === 'partials' || options.folderRole === 'layouts') &&
				tokEnd <= effectiveCursor
			) {
				const entries =
					(rawTag['entries'] as readonly ParsedVarPathBinding[] | undefined) ?? [];
				for (const e of entries) {
					if (e.staticSegments) {
						addLocalVar(e.staticSegments, 'mock', `mock: ${e.rawExpr.trim()}`);
					}
				}
				continue;
			}

			if (tagName === 'import' && tokEnd <= effectiveCursor) {
				const entries =
					(rawTag['entries'] as
						ReadonlyArray<{ varSegments: readonly string[] }> | undefined) ?? [];
				for (const e of entries) {
					if (e.varSegments.length > 0) addLocalVar(e.varSegments, 'import');
				}
				continue;
			}

			if (tagName === 'capture') {
				const inner = rawTag['templates'] as readonly Template[] | undefined;
				if (Array.isArray(inner)) walkTemplates(inner, nodeEndOffset);
				if (
					nodeEndOffset <= effectiveCursor &&
					typeof rawTag['variable'] === 'string' &&
					rawTag['variable'].length > 0
				) {
					addLocalVar([rawTag['variable']], 'capture');
				}
				continue;
			}

			if (tagName === 'for') {
				const body = rawTag['templates'] as readonly Template[] | undefined;
				const elseBody = rawTag['elseTemplates'] as readonly Template[] | undefined;
				if (
					tokEnd <= effectiveCursor &&
					effectiveCursor <= nodeEndOffset &&
					typeof rawTag['variable'] === 'string' &&
					rawTag['variable'].length > 0
				) {
					addLocalVar([rawTag['variable']], 'for');
				}
				if (Array.isArray(body)) walkTemplates(body, nodeEndOffset);
				if (Array.isArray(elseBody)) walkTemplates(elseBody, nodeEndOffset);
				continue;
			}

			const subTemplates = rawTag['templates'] as readonly Template[] | undefined;
			if (Array.isArray(subTemplates)) walkTemplates(subTemplates, nodeEndOffset);
			const subBranches =
				(rawTag['branches'] as
					ReadonlyArray<{ templates?: readonly Template[] }> | undefined) ?? [];
			for (const br of subBranches) {
				if (Array.isArray(br.templates)) walkTemplates(br.templates, nodeEndOffset);
			}
			const subElse = rawTag['elseTemplates'] as readonly Template[] | undefined;
			if (Array.isArray(subElse)) walkTemplates(subElse, nodeEndOffset);
		}
	};

	if (parsed.templates !== null) {
		walkTemplates(parsed.templates, masked.length);
	} else {
		const layoutMatch = /(?:^\s*|\{%-?\s*)layout\s+["']([^"']+)["']/m.exec(blockSource);
		if (layoutMatch) activeLayoutPath = layoutMatch[1]!;
	}

	if (activeLayoutPath !== null && options.resolveTargetContract) {
		const layoutLookup = options.resolveTargetContract('layout', activeLayoutPath);
		if (layoutLookup.status === 'ok') {
			for (const inp of layoutLookup.contract.inputPaths) {
				addUniquePath(inputBag, inp);
			}
		}
	}

	const sortedInputs = [...inputBag.list].sort((a, b) => a.join('.').localeCompare(b.join('.')));

	return Object.freeze({
		queryNames: Object.freeze([...querySet].sort((a, b) => a.localeCompare(b))),
		inputPaths: Object.freeze(sortedInputs),
		localVars: Object.freeze(localVars),
		activeLayoutPath,
		definedBlockNames: Object.freeze([...definedBlockSet]),
	});
}
