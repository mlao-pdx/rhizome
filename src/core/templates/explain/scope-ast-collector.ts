import { Tag, TypeGuards, type Template, type ValueToken } from 'liquidjs';
import type { ParsedArgList } from '../rhizome-arg-parser';
import { RHIZOME_PARSED_ARGS_SYMBOL } from '../rhizome-arg-parser';

/**
 * Lazy collection filters whose positional item-expression slots resolve against the pushed
 * collection item at Pass 2 (rather than outer caller scope).
 */
export const LAZY_ITEM_FILTER_NAMES: ReadonlySet<string> = new Set([
	'pick',
	'sort',
	'group',
	'pivot',
	'where',
	'reject',
	'has',
	'map',
	'unique',
	'sum',
	'avg',
	'min',
	'max',
	'cumulative',
	'lookup',
	'tree',
	'table',
	'list',
	'heading',
	'wikilink',
	'embed',
	'content',
]);

function collectRootIdentifiersInValueToken(tok: ValueToken, out: Set<string>): void {
	if (TypeGuards.isPropertyAccessToken(tok)) {
		if (tok.variable) {
			collectRootIdentifiersInValueToken(tok.variable, out);
		} else if (tok.props.length > 0) {
			const txt = tok.props[0]!.getText().trim();
			if (txt.length > 0 && !txt.startsWith('"') && !txt.startsWith("'")) out.add(txt);
		}
		for (const p of tok.props) {
			if (TypeGuards.isValueToken(p)) collectRootIdentifiersInValueToken(p, out);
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
			if (TypeGuards.isValueToken(postTok)) collectRootIdentifiersInValueToken(postTok, out);
		}
		for (const fTok of tok.filters) collectOuterFilterArgRoots(fTok, out);
	}
}

function collectOuterFilterArgRoots(
	fTok: { readonly name: string; [RHIZOME_PARSED_ARGS_SYMBOL]?: ParsedArgList },
	out: Set<string>,
): void {
	forEachOuterScopeFilterArgExpr(fTok, (expr) => collectRootIdentifiersInValueToken(expr, out));
}

/**
 * Invokes `visit` on every filter argument `ValueToken` evaluated in the enclosing template scope
 * (skipping per-item lazy expressions on `LAZY_ITEM_FILTER_NAMES`). Accepts either a `FilterToken`
 * or a `Filter` wrapper (`{ token?: FilterToken }`).
 */
export function forEachOuterScopeFilterArgExpr(
	rawFilter: unknown,
	visit: (expr: ValueToken) => void,
): void {
	if (!rawFilter || typeof rawFilter !== 'object') return;
	const wrapped = rawFilter as {
		readonly name?: string;
		readonly args?: readonly unknown[];
		readonly token?: {
			readonly name: string;
			readonly [RHIZOME_PARSED_ARGS_SYMBOL]?: ParsedArgList;
		};
		readonly [RHIZOME_PARSED_ARGS_SYMBOL]?: ParsedArgList;
	};
	const fTok = wrapped.token ?? wrapped;
	const name = fTok.name ?? wrapped.name ?? '';
	const parsed = fTok[RHIZOME_PARSED_ARGS_SYMBOL];
	if (!parsed) {
		if (!LAZY_ITEM_FILTER_NAMES.has(name) && wrapped.args !== undefined) {
			for (const a of wrapped.args) {
				const cand: unknown = Array.isArray(a) ? (a as readonly unknown[])[1] : a;
				if (TypeGuards.isValueToken(cand)) visit(cand);
			}
		}
		return;
	}

	if (!LAZY_ITEM_FILTER_NAMES.has(name)) {
		for (const p of parsed.positional) {
			visit(p.expr);
			if (p.targetPath) {
				for (const part of p.targetPath.parts) {
					if (part.kind === 'dynamic') visit(part.expr);
				}
			}
		}
		for (const n of parsed.named) {
			visit(n.expr);
			if (n.targetPath) {
				for (const part of n.targetPath.parts) {
					if (part.kind === 'dynamic') visit(part.expr);
				}
			}
		}
		return;
	}

	if (name === 'lookup' && parsed.positional.length >= 1) {
		visit(parsed.positional[0]!.expr);
	}

	for (const n of parsed.named) {
		if (
			name === 'group' ||
			name === 'cumulative' ||
			(name === 'pivot' && n.key !== 'empty') ||
			name === 'embed' ||
			(name === 'lookup' && n.key === 'by') ||
			(name === 'tree' && n.key === 'id') ||
			(name === 'wikilink' && n.key === 'subpath')
		) {
			continue;
		}
		visit(n.expr);
	}
}

/**
 * Collects root identifiers read in `templates` from outer scope (excluding item-scoped filter slots
 * and any local variable names in `localNames`).
 */
export function collectNonItemGlobalsFromTemplates(
	templates: readonly Template[],
	localNames: ReadonlySet<string>,
): Set<string> {
	const out = new Set<string>();
	const inspectValue = (valLike: unknown): void => {
		if (!valLike || typeof valLike !== 'object') return;
		const v = valLike as {
			readonly initial?: { readonly postfix?: readonly unknown[] };
			readonly filters?: readonly {
				readonly token?: {
					readonly name: string;
					readonly [RHIZOME_PARSED_ARGS_SYMBOL]?: ParsedArgList;
				};
			}[];
		};
		if (v.initial?.postfix) {
			for (const pt of v.initial.postfix) {
				if (TypeGuards.isValueToken(pt)) collectRootIdentifiersInValueToken(pt, out);
			}
		} else if (TypeGuards.isValueToken(valLike)) {
			collectRootIdentifiersInValueToken(valLike, out);
		}
		if (v.filters) {
			for (const f of v.filters) {
				if (f.token) collectOuterFilterArgRoots(f.token, out);
			}
		}
	};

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
				branches?: readonly {
					readonly value?: unknown;
					readonly values?: readonly unknown[];
					readonly templates?: readonly Template[];
				}[];
			};
			if (tagAny.value) inspectValue(tagAny.value);
			if (typeof tagAny.arguments === 'function') {
				for (const argTok of tagAny.arguments())
					collectRootIdentifiersInValueToken(argTok, out);
			}
			if (tagAny.templates) walk(tagAny.templates);
			if (tagAny.elseTemplates) walk(tagAny.elseTemplates);
			if (tagAny.branches) {
				for (const b of tagAny.branches) {
					if (b.value) inspectValue(b.value);
					if (b.values) {
						for (const bv of b.values) inspectValue(bv);
					}
					if (b.templates) walk(b.templates);
				}
			}
		}
	};

	walk(templates);
	for (const loc of localNames) out.delete(loc);
	return out;
}
