import { formatInlineCode } from '@core/search';
import { analyzeSync, Tag, type Template } from 'liquidjs';
import type { ParsedNamedArg } from '../rhizome-arg-parser';
import { collectNonItemGlobalsFromTemplates } from './scope-ast-collector';

const BUILTIN_LITERAL_ROOTS: ReadonlySet<string> = new Set([
	'this',
	'query',
	'block',
	'empty',
	'blank',
	'null',
	'true',
	'false',
]);

export interface CallSiteBindingInfo {
	readonly name: string;
	readonly sourceExpr: string;
	readonly kind: 'named';
}

export interface PartialCallerScopeContext {
	readonly callerLocals: ReadonlySet<string>;
	readonly knownQueryNames: ReadonlySet<string>;
	readonly isDynamicNullTemplate: boolean;
}

export interface PartialScopeSummary {
	readonly bindings: readonly CallSiteBindingInfo[];
	readonly unboundVariables: readonly string[];
	readonly shadowedNames: readonly string[];
	readonly readsNullTemplate: boolean;
	readonly readsNullActive: boolean;
	readonly readsEmptyCreated: boolean;
	readonly readsEmptySelection: boolean;
	readonly readsEmptySelections: boolean;
	readonly readsEmptyClipboard: boolean;
	readonly mutatesFrontmatter: boolean;
	readonly mutatesTargetPath: boolean;
	readonly mutatesHeadingLevel: boolean;
	readonly placesCursor: boolean;
}

interface InspectableRenderTag {
	readonly file?: unknown;
	readonly namedParams?: readonly ParsedNamedArg[];
	readonly hash?: { readonly hash?: Record<string, { getText?: () => string } | undefined> };
}

interface InspectableLayoutTag {
	readonly file?: unknown;
	readonly args?: { readonly hash?: Record<string, { getText?: () => string } | undefined> };
	readonly templates?: Template[];
}

function getValText(tok: { getText?: () => string } | undefined): string {
	return tok && typeof tok.getText === 'function' ? tok.getText().trim() : '';
}

/**
 * Classifies a partial AST as **Complex** when it contains conditionals (`if`/`case`),
 * loops (`for`), or nested `render` tags; otherwise **Simple**.
 */
export function isComplexPartialAst(templates: readonly Template[]): boolean {
	for (const tpl of templates) {
		if (!(tpl instanceof Tag)) continue;
		const name = (tpl as { readonly name?: string }).name ?? '';
		if (name === 'if' || name === 'case' || name === 'for' || name === 'render') return true;
		const children = (tpl as unknown as { readonly templates?: Template[] }).templates;
		if (Array.isArray(children) && isComplexPartialAst(children)) return true;
	}
	return false;
}

function scanCustomGlobalEffects(templates: readonly Template[]): {
	mutatesFrontmatter: boolean;
	mutatesTargetPath: boolean;
	mutatesHeadingLevel: boolean;
	placesCursor: boolean;
} {
	let mutatesFrontmatter = false;
	let mutatesTargetPath = false;
	let mutatesHeadingLevel = false;
	let placesCursor = false;
	const walk = (nodes: readonly Template[]): void => {
		for (const tpl of nodes) {
			if (!(tpl instanceof Tag)) continue;
			const tagName = (tpl as { readonly name?: string }).name ?? '';
			if (tagName === 'frontmatter') mutatesFrontmatter = true;
			else if (tagName === 'target') mutatesTargetPath = true;
			else if (tagName === 'heading') mutatesHeadingLevel = true;
			else if (tagName === 'cursor') placesCursor = true;
			const anyTag = tpl as unknown as {
				readonly templates?: readonly Template[];
				readonly elseTemplates?: readonly Template[];
				readonly branches?: readonly { readonly templates?: readonly Template[] }[];
			};
			if (anyTag.templates) walk(anyTag.templates);
			if (anyTag.elseTemplates) walk(anyTag.elseTemplates);
			if (anyTag.branches) {
				for (const b of anyTag.branches) {
					if (b.templates) walk(b.templates);
				}
			}
		}
	};
	walk(templates);
	return { mutatesFrontmatter, mutatesTargetPath, mutatesHeadingLevel, placesCursor };
}

/**
 * Analyzes isolated variable scope, shadowing, null `@template.*` reads, and shared state updates for `{% render %}`.
 */
export function analyzeRenderPartialScope(
	renderTag: Tag,
	partialTemplates: readonly Template[] | null,
	callerContext?: PartialCallerScopeContext,
): PartialScopeSummary {
	const inspect = renderTag as unknown as InspectableRenderTag;
	const bindings: CallSiteBindingInfo[] = [];
	const passedNames = new Set<string>();

	const namedParams = inspect.namedParams;
	if (namedParams) {
		for (const nam of namedParams) {
			bindings.push({ name: nam.key, sourceExpr: nam.rawExpr || nam.key, kind: 'named' });
			passedNames.add(nam.key);
		}
	} else if (inspect.hash?.hash && typeof inspect.hash.hash === 'object') {
		for (const [k, v] of Object.entries(inspect.hash.hash)) {
			bindings.push({ name: k, sourceExpr: getValText(v) || k, kind: 'named' });
			passedNames.add(k);
		}
	}

	const callerLocals = callerContext?.callerLocals;
	const knownQueries = callerContext?.knownQueryNames;
	const shadowedSet = new Set<string>();
	const checkShadow = (candidateName: string): void => {
		if (!candidateName || candidateName.startsWith('@')) return;
		if (callerLocals?.has(candidateName) || knownQueries?.has(candidateName)) {
			shadowedSet.add(candidateName);
		}
	};
	for (const pName of passedNames) checkShadow(pName);

	const unboundVariables: string[] = [];
	let readsNullTemplate = false;
	let readsNullActive = false;
	let readsEmptyCreated = false;
	let readsEmptySelection = false;
	let readsEmptySelections = false;
	let readsEmptyClipboard = false;
	let mutatesFrontmatter = false;
	let mutatesTargetPath = false;
	let mutatesHeadingLevel = false;
	let placesCursor = false;

	if (partialTemplates && partialTemplates.length > 0) {
		try {
			const staticRes = analyzeSync([...partialTemplates], { partials: false });
			const allLocalNames = new Set<string>([
				...Object.keys(staticRes.locals),
				...passedNames,
			]);
			for (const localName of Object.keys(staticRes.locals)) checkShadow(localName);
			if (callerContext?.isDynamicNullTemplate) {
				if (Object.prototype.hasOwnProperty.call(staticRes.variables, '@template')) {
					readsNullTemplate = true;
				}
				if (Object.prototype.hasOwnProperty.call(staticRes.variables, '@active')) {
					readsNullActive = true;
				}
				if (Object.prototype.hasOwnProperty.call(staticRes.variables, '@created')) {
					readsEmptyCreated = true;
				}
				if (Object.prototype.hasOwnProperty.call(staticRes.variables, '@selection')) {
					readsEmptySelection = true;
				}
				if (Object.prototype.hasOwnProperty.call(staticRes.variables, '@selections')) {
					readsEmptySelections = true;
				}
				if (Object.prototype.hasOwnProperty.call(staticRes.variables, '@clipboard')) {
					readsEmptyClipboard = true;
				}
			}
			const nonItemOuterRefs = collectNonItemGlobalsFromTemplates(
				partialTemplates,
				allLocalNames,
			);
			for (const rootName of Object.keys(staticRes.globals)) {
				if (
					rootName.length > 0 &&
					!rootName.startsWith('@') &&
					!BUILTIN_LITERAL_ROOTS.has(rootName) &&
					!passedNames.has(rootName) &&
					nonItemOuterRefs.has(rootName) &&
					(callerLocals === undefined || callerLocals.has(rootName))
				) {
					unboundVariables.push(rootName);
				}
			}
		} catch {
			// Best-effort static analysis
		}
		const effects = scanCustomGlobalEffects(partialTemplates);
		mutatesFrontmatter = effects.mutatesFrontmatter;
		mutatesTargetPath = effects.mutatesTargetPath;
		mutatesHeadingLevel = effects.mutatesHeadingLevel;
		placesCursor = effects.placesCursor;
	}

	unboundVariables.sort();
	return Object.freeze({
		bindings: Object.freeze(bindings),
		unboundVariables: Object.freeze(unboundVariables),
		shadowedNames: Object.freeze([...shadowedSet].sort()),
		readsNullTemplate,
		readsNullActive,
		readsEmptyCreated,
		readsEmptySelection,
		readsEmptySelections,
		readsEmptyClipboard,
		mutatesFrontmatter,
		mutatesTargetPath,
		mutatesHeadingLevel,
		placesCursor,
	});
}

export function extractLayoutArgsSummary(layoutTag: Tag): {
	readonly rawFile: string | null;
	readonly bindings: readonly CallSiteBindingInfo[];
} {
	const inspect = layoutTag as unknown as InspectableLayoutTag;
	const rawFile = typeof inspect.file === 'string' ? inspect.file.trim() : null;
	const bindings: CallSiteBindingInfo[] = [];
	if (inspect.args?.hash && typeof inspect.args.hash === 'object') {
		for (const [k, v] of Object.entries(inspect.args.hash)) {
			bindings.push({ name: k, sourceExpr: getValText(v) || k, kind: 'named' });
		}
	}
	return { rawFile, bindings: Object.freeze(bindings) };
}

export function formatCallSiteBindingsInline(bindings: readonly CallSiteBindingInfo[]): string {
	if (bindings.length === 0) return 'no explicit inputs';
	return bindings
		.map((b) => `${formatInlineCode(b.name)} ← ${formatInlineCode(b.sourceExpr)}`)
		.join(', ');
}
