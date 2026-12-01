import { formatInlineCode } from '@core/search';
import { analyzeSync, Tag, TypeGuards, type Template, type ValueToken } from 'liquidjs';
import type { ParsedArgList, ParsedNamedArg } from '../rhizome-arg-parser';
import { RHIZOME_PARSED_ARGS_SYMBOL } from '../rhizome-arg-parser';
import type { RenderForLoopSpec } from '../rhizome-core-tags';

const BUILTIN_LITERAL_ROOTS: ReadonlySet<string> = new Set([
	'block',
	'empty',
	'blank',
	'nil',
	'null',
	'true',
	'false',
]);

/**
 * Lazy collection filters whose positional item-expression slots resolve against the pushed
 * collection item at Pass 2 (rather than outer caller scope).
 */
const LAZY_ITEM_FILTER_NAMES: ReadonlySet<string> = new Set([
	'pick',
	'prune',
	'agg',
	'sort',
	'group',
	'where',
	'reject',
	'find',
	'has',
	'map',
	'unique',
	'compact',
	'sum',
	'lookup',
	'tree',
	'table',
	'list',
	'heading',
	'wikilink',
]);

/**
 * Call-site parameter binding passed into `{% render %}` or `{% layout %}`.
 */
export interface CallSiteBindingInfo {
	readonly name: string;
	readonly sourceExpr: string;
	readonly kind: 'named' | 'for';
}

/**
 * Caller lexical context passed into `analyzeRenderPartialScope`.
 */
export interface PartialCallerScopeContext {
	readonly callerLocals: ReadonlySet<string>;
	readonly knownQueryNames: ReadonlySet<string>;
	readonly isDynamicNullTemplate: boolean;
}

/**
 * Static scope and shared-global mutation summary for a `{% render %}` partial call site.
 */
export interface PartialScopeSummary {
	readonly bindings: readonly CallSiteBindingInfo[];
	readonly unboundVariables: readonly string[];
	readonly shadowedNames: readonly string[];
	readonly readsNullTemplate: boolean;
	readonly mutatesFrontmatter: boolean;
	readonly mutatesTargetPath: boolean;
	readonly mutatesHeadingLevel: boolean;
}

interface InspectableRenderTag {
	readonly file?: unknown;
	readonly namedParams?: readonly ParsedNamedArg[];
	readonly forLoopSpec?: RenderForLoopSpec | null;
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

function derivePartialDefaultVarName(partialPath: string): string {
	const clean = partialPath.replace(/\\/g, '/').split('/').pop() ?? 'item';
	const withoutExt = clean.replace(/\.md$/i, '');
	const sanitized = withoutExt.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/^[^a-zA-Z_]+/, '');
	return sanitized.length > 0 ? sanitized : 'item';
}

function collectRootIdentifiersInValueToken(tok: ValueToken, out: Set<string>): void {
	if (TypeGuards.isPropertyAccessToken(tok)) {
		if (tok.variable) {
			collectRootIdentifiersInValueToken(tok.variable, out);
		} else if (tok.props.length > 0) {
			const first = tok.props[0]!;
			const txt = first.getText().trim();
			if (txt.length > 0 && !txt.startsWith('"') && !txt.startsWith("'")) {
				out.add(txt);
			}
		}
		for (const p of tok.props) {
			if (TypeGuards.isValueToken(p)) {
				collectRootIdentifiersInValueToken(p, out);
			}
		}
		return;
	}
	if (TypeGuards.isRangeToken(tok)) {
		collectRootIdentifiersInValueToken(tok.lhs, out);
		collectRootIdentifiersInValueToken(tok.rhs, out);
		return;
	}
	if (TypeGuards.isFilteredValueToken(tok)) {
		for (const postTok of tok.initial.postfix) {
			if (TypeGuards.isValueToken(postTok)) {
				collectRootIdentifiersInValueToken(postTok, out);
			}
		}
		for (const fTok of tok.filters) {
			collectOuterFilterArgRoots(fTok, out);
		}
	}
}

function collectOuterFilterArgRoots(
	fTok: { readonly name: string; [RHIZOME_PARSED_ARGS_SYMBOL]?: ParsedArgList },
	out: Set<string>,
): void {
	const parsed = fTok[RHIZOME_PARSED_ARGS_SYMBOL];
	if (!parsed) return;
	const name = fTok.name;

	if (!LAZY_ITEM_FILTER_NAMES.has(name)) {
		for (const p of parsed.positional) collectRootIdentifiersInValueToken(p.expr, out);
		for (const n of parsed.named) collectRootIdentifiersInValueToken(n.expr, out);
		return;
	}

	// Only outer-evaluated argument slots can reference caller variables:
	if (name === 'lookup' && parsed.positional.length >= 1) {
		collectRootIdentifiersInValueToken(parsed.positional[0]!.expr, out);
	} else if (
		(name === 'where' || name === 'reject' || name === 'find' || name === 'has') &&
		parsed.positional.length >= 2
	) {
		collectRootIdentifiersInValueToken(parsed.positional[1]!.expr, out);
	}

	for (const n of parsed.named) {
		if (
			(name === 'lookup' && n.key === 'by') ||
			(name === 'tree' && n.key === 'id') ||
			(name === 'wikilink' && n.key === 'subpath')
		) {
			continue;
		}
		collectRootIdentifiersInValueToken(n.expr, out);
	}
}

function collectNonItemGlobalsFromTemplates(
	templates: readonly Template[],
	localNames: ReadonlySet<string>,
): Set<string> {
	const out = new Set<string>();
	const inspectValue = (valLike: unknown): void => {
		if (!valLike || typeof valLike !== 'object') return;
		interface InspectableFilterSlot {
			readonly token?: {
				readonly name: string;
				readonly [RHIZOME_PARSED_ARGS_SYMBOL]?: ParsedArgList;
			};
		}
		const v = valLike as {
			readonly initial?: { readonly postfix?: readonly unknown[] };
			readonly filters?: readonly InspectableFilterSlot[];
		};
		if (Array.isArray(v.initial?.postfix)) {
			const postList: readonly unknown[] = v.initial.postfix;
			for (const pt of postList) {
				if (TypeGuards.isValueToken(pt)) {
					collectRootIdentifiersInValueToken(pt, out);
				}
			}
		} else if (TypeGuards.isValueToken(valLike)) {
			collectRootIdentifiersInValueToken(valLike, out);
		}
		if (Array.isArray(v.filters)) {
			const filterList: readonly InspectableFilterSlot[] = v.filters;
			for (const f of filterList) {
				if (f.token) {
					collectOuterFilterArgRoots(f.token, out);
				}
			}
		}
	};

	interface InspectableBranch {
		readonly value?: unknown;
		readonly values?: readonly unknown[];
		readonly templates?: readonly Template[];
	}

	const walk = (nodes: readonly Template[]): void => {
		for (const tpl of nodes) {
			if (!(tpl instanceof Tag)) {
				const outNode = tpl as unknown as { value?: unknown };
				if (outNode.value) inspectValue(outNode.value);
				continue;
			}
			const tagAny = tpl as unknown as {
				value?: unknown;
				arguments?: () => IterableIterator<ValueToken>;
				templates?: readonly Template[];
				elseTemplates?: readonly Template[];
				branches?: readonly InspectableBranch[];
			};
			if (tagAny.value) inspectValue(tagAny.value);
			if (typeof tagAny.arguments === 'function') {
				for (const argTok of tagAny.arguments()) {
					collectRootIdentifiersInValueToken(argTok, out);
				}
			}
			if (Array.isArray(tagAny.templates)) walk(tagAny.templates);
			if (Array.isArray(tagAny.elseTemplates)) walk(tagAny.elseTemplates);
			if (Array.isArray(tagAny.branches)) {
				const branchList: readonly InspectableBranch[] = tagAny.branches;
				for (const b of branchList) {
					if (b.value) inspectValue(b.value);
					if (Array.isArray(b.values)) {
						const valList: readonly unknown[] = b.values;
						for (const bv of valList) inspectValue(bv);
					}
					if (Array.isArray(b.templates)) walk(b.templates);
				}
			}
		}
	};

	walk(templates);
	for (const loc of localNames) {
		out.delete(loc);
	}
	return out;
}

/**
 * Classifies a partial AST as **Complex** when it contains conditionals (`if`/`unless`/`case`),
 * loops (`for`), or nested `render` tags; otherwise **Simple**.
 */
export function isComplexPartialAst(templates: readonly Template[]): boolean {
	for (const tpl of templates) {
		if (!(tpl instanceof Tag)) continue;
		const name = (tpl as { readonly name?: string }).name ?? '';
		if (
			name === 'if' ||
			name === 'unless' ||
			name === 'case' ||
			name === 'for' ||
			name === 'render'
		) {
			return true;
		}
		const withChildren = tpl as unknown as {
			readonly templates?: Template[];
		};
		if (Array.isArray(withChildren.templates) && isComplexPartialAst(withChildren.templates)) {
			return true;
		}
	}
	return false;
}

function scanCustomGlobalEffects(templates: readonly Template[]): {
	mutatesFrontmatter: boolean;
	mutatesTargetPath: boolean;
	mutatesHeadingLevel: boolean;
} {
	let mutatesFrontmatter = false;
	let mutatesTargetPath = false;
	let mutatesHeadingLevel = false;

	const walk = (nodes: readonly Template[]): void => {
		for (const tpl of nodes) {
			if (!(tpl instanceof Tag)) continue;
			const tagName = (tpl as { readonly name?: string }).name ?? '';
			if (tagName === 'frontmatter') {
				mutatesFrontmatter = true;
			} else if (tagName === 'target') {
				mutatesTargetPath = true;
			} else if (tagName === 'heading') {
				mutatesHeadingLevel = true;
			}
			const withChildren = tpl as unknown as {
				readonly templates?: Template[];
				readonly elseTemplates?: Template[];
				readonly branches?: readonly { readonly templates?: Template[] }[];
			};
			if (Array.isArray(withChildren.templates)) {
				walk(withChildren.templates);
			}
			if (Array.isArray(withChildren.elseTemplates)) {
				walk(withChildren.elseTemplates);
			}
			if (Array.isArray(withChildren.branches)) {
				const branchList = withChildren.branches as readonly {
					readonly templates?: Template[];
				}[];
				for (const b of branchList) {
					if (Array.isArray(b.templates)) {
						walk(b.templates);
					}
				}
			}
		}
	};

	walk(templates);
	return { mutatesFrontmatter, mutatesTargetPath, mutatesHeadingLevel };
}

/**
 * Extracts call-site parameter bindings and analyzes isolated variable scope, shadowing, null
 * `@template.*` reads, and shared `ctx.globals` side effects for a `{% render %}` tag.
 */
export function analyzeRenderPartialScope(
	renderTag: Tag,
	partialTemplates: readonly Template[] | null,
	callerContext?: PartialCallerScopeContext,
): PartialScopeSummary {
	const inspect = renderTag as unknown as InspectableRenderTag;
	const rawFile = typeof inspect.file === 'string' ? inspect.file.trim() : null;
	const bindings: CallSiteBindingInfo[] = [];
	const passedNames = new Set<string>();

	if (inspect.forLoopSpec) {
		const alias = inspect.forLoopSpec.alias ?? derivePartialDefaultVarName(rawFile ?? 'item');
		bindings.push({
			name: alias,
			sourceExpr: inspect.forLoopSpec.collectionExpr.getText().trim(),
			kind: 'for',
		});
		passedNames.add(alias);
		passedNames.add('@loop');
	}

	if (Array.isArray(inspect.namedParams)) {
		const namedList: readonly ParsedNamedArg[] = inspect.namedParams;
		for (const nam of namedList) {
			bindings.push({
				name: nam.key,
				sourceExpr: nam.rawExpr || nam.key,
				kind: 'named',
			});
			passedNames.add(nam.key);
		}
	} else {
		const hashObj = inspect.hash?.hash;
		if (hashObj && typeof hashObj === 'object') {
			for (const [k, v] of Object.entries(hashObj)) {
				bindings.push({ name: k, sourceExpr: getValText(v) || k, kind: 'named' });
				passedNames.add(k);
			}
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
	for (const pName of passedNames) {
		checkShadow(pName);
	}

	const unboundVariables: string[] = [];
	let readsNullTemplate = false;
	let mutatesFrontmatter = false;
	let mutatesTargetPath = false;
	let mutatesHeadingLevel = false;

	if (partialTemplates && partialTemplates.length > 0) {
		try {
			const staticRes = analyzeSync([...partialTemplates], { partials: false });
			const allLocalNames = new Set<string>([
				...Object.keys(staticRes.locals),
				...passedNames,
			]);
			for (const localName of Object.keys(staticRes.locals)) {
				checkShadow(localName);
			}
			if (
				callerContext?.isDynamicNullTemplate &&
				Object.prototype.hasOwnProperty.call(staticRes.variables, '@template')
			) {
				readsNullTemplate = true;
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
	}

	unboundVariables.sort();
	const shadowedNames = [...shadowedSet].sort();
	return Object.freeze({
		bindings: Object.freeze(bindings),
		unboundVariables: Object.freeze(unboundVariables),
		shadowedNames: Object.freeze(shadowedNames),
		readsNullTemplate,
		mutatesFrontmatter,
		mutatesTargetPath,
		mutatesHeadingLevel,
	});
}

/**
 * Extracts named key-value arguments passed to a `{% layout %}` tag.
 */
export function extractLayoutArgsSummary(layoutTag: Tag): {
	readonly rawFile: string | null;
	readonly bindings: readonly CallSiteBindingInfo[];
} {
	const inspect = layoutTag as unknown as InspectableLayoutTag;
	const rawFile = typeof inspect.file === 'string' ? inspect.file.trim() : null;
	const bindings: CallSiteBindingInfo[] = [];
	const hashObj = inspect.args?.hash;
	if (hashObj && typeof hashObj === 'object') {
		for (const [k, v] of Object.entries(hashObj)) {
			bindings.push({ name: k, sourceExpr: getValText(v) || k, kind: 'named' });
		}
	}
	return { rawFile, bindings: Object.freeze(bindings) };
}

/**
 * Formats passed bindings (`key: expr`, `for: expr as alias`) as inline Markdown.
 */
export function formatCallSiteBindingsInline(bindings: readonly CallSiteBindingInfo[]): string {
	if (bindings.length === 0) {
		return 'no explicit arguments';
	}
	return bindings
		.map((b) => {
			if (b.kind === 'for') {
				return `each ${formatInlineCode(b.name)} in ${formatInlineCode(b.sourceExpr)}`;
			}
			return `${formatInlineCode(b.name)} ← ${formatInlineCode(b.sourceExpr)}`;
		})
		.join(', ');
}
