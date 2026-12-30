import { isStrictExportPathPrefix } from '@core/search';
import { Expression, TypeGuards, Value, type PropertyAccessToken, type ValueToken } from 'liquidjs';
import { forEachOuterScopeFilterArgExpr } from './explain/scope-ast-collector';

export const NON_PARAM_ROOTS: ReadonlySet<string> = new Set([
	'this',
	'query',
	'block',
	'true',
	'false',
	'null',
	'nil',
	'empty',
	'blank',
]);

export interface UniquePathBag {
	readonly list: Array<readonly string[]>;
	readonly keys: Set<string>;
}

export function createUniquePathBag(): UniquePathBag {
	return { list: [], keys: new Set() };
}

export function pathSegmentsEqual(a: readonly string[], b: readonly string[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

export function isPathPrefixOrEqual(prefix: readonly string[], target: readonly string[]): boolean {
	return pathSegmentsEqual(prefix, target) || isStrictExportPathPrefix(prefix, target);
}

export function pathsOverlap(a: readonly string[], b: readonly string[]): boolean {
	return isPathPrefixOrEqual(a, b) || isPathPrefixOrEqual(b, a);
}

export function addUniquePath(bag: UniquePathBag, segs: readonly string[]): void {
	if (segs.length === 0) return;
	const key = segs.join('\0');
	if (!bag.keys.has(key)) {
		bag.keys.add(key);
		bag.list.push(Object.freeze([...segs]));
	}
}

export function isExternalParamPath(
	segs: readonly string[],
	boundLocals: ReadonlySet<string>,
): boolean {
	if (segs.length === 0) return false;
	const root = segs[0]!;
	if (root.startsWith('@') || NON_PARAM_ROOTS.has(root)) return false;
	return !boundLocals.has(root);
}

export function isGuardedByPrefixes(
	segs: readonly string[],
	guardedPrefixes: ReadonlyArray<readonly string[]>,
): boolean {
	return guardedPrefixes.some((gp) => isPathPrefixOrEqual(gp, segs));
}

function extractStaticPropertySegments(propTok: PropertyAccessToken): string[] | null {
	const segs: string[] = [];
	if (propTok.variable) {
		if (TypeGuards.isQuotedToken(propTok.variable)) {
			segs.push(propTok.variable.content);
		} else if (TypeGuards.isWordToken(propTok.variable)) {
			const vTxt = propTok.variable.getText().trim();
			if (vTxt.length === 0) return null;
			segs.push(vTxt);
		} else {
			return null;
		}
	}
	for (const p of propTok.props) {
		if (TypeGuards.isWordToken(p) || TypeGuards.isNumberToken(p)) {
			segs.push(p.getText());
		} else if (TypeGuards.isQuotedToken(p)) {
			segs.push(p.content);
		} else {
			break;
		}
	}
	return segs.length > 0 ? segs : null;
}

export function collectTokenReads(
	tok: unknown,
	boundLocals: ReadonlySet<string>,
	guardedPrefixes: ReadonlyArray<readonly string[]>,
	inGuardOnlyContext: boolean,
	usedOut: UniquePathBag,
	unguardedOut: UniquePathBag,
): void {
	if (!tok || typeof tok !== 'object') return;

	if (TypeGuards.isFilteredValueToken(tok) || tok instanceof Value) {
		const hasDefaultFilter = tok.filters.some((f) => f.name === 'default');
		collectTokenReads(
			tok.initial,
			boundLocals,
			guardedPrefixes,
			inGuardOnlyContext || hasDefaultFilter,
			usedOut,
			unguardedOut,
		);
		for (const filter of tok.filters) {
			forEachOuterScopeFilterArgExpr(filter, (argExpr) => {
				collectTokenReads(
					argExpr,
					boundLocals,
					guardedPrefixes,
					inGuardOnlyContext,
					usedOut,
					unguardedOut,
				);
			});
		}
		return;
	}

	if (tok instanceof Expression) {
		for (const sub of tok.postfix) {
			collectTokenReads(
				sub,
				boundLocals,
				guardedPrefixes,
				inGuardOnlyContext,
				usedOut,
				unguardedOut,
			);
		}
		return;
	}

	const maybeWrapped = tok as { expr?: unknown };
	if (maybeWrapped.expr instanceof Expression) {
		collectTokenReads(
			maybeWrapped.expr,
			boundLocals,
			guardedPrefixes,
			inGuardOnlyContext,
			usedOut,
			unguardedOut,
		);
		return;
	}

	if (TypeGuards.isPropertyAccessToken(tok)) {
		const segs = extractStaticPropertySegments(tok);
		if (segs !== null && isExternalParamPath(segs, boundLocals)) {
			addUniquePath(usedOut, segs);
			if (!inGuardOnlyContext && !isGuardedByPrefixes(segs, guardedPrefixes)) {
				addUniquePath(unguardedOut, segs);
			}
		} else if (
			tok.variable &&
			!TypeGuards.isWordToken(tok.variable) &&
			!TypeGuards.isQuotedToken(tok.variable)
		) {
			collectTokenReads(
				tok.variable,
				boundLocals,
				guardedPrefixes,
				inGuardOnlyContext,
				usedOut,
				unguardedOut,
			);
		}
		for (const prop of tok.props) {
			if (
				!TypeGuards.isWordToken(prop) &&
				!TypeGuards.isQuotedToken(prop) &&
				!TypeGuards.isNumberToken(prop)
			) {
				collectTokenReads(
					prop,
					boundLocals,
					guardedPrefixes,
					inGuardOnlyContext,
					usedOut,
					unguardedOut,
				);
			}
		}
		return;
	}

	if (TypeGuards.isRangeToken(tok)) {
		collectTokenReads(
			tok.lhs,
			boundLocals,
			guardedPrefixes,
			inGuardOnlyContext,
			usedOut,
			unguardedOut,
		);
		collectTokenReads(
			tok.rhs,
			boundLocals,
			guardedPrefixes,
			inGuardOnlyContext,
			usedOut,
			unguardedOut,
		);
	}
}

export interface UniqueMockHintBag {
	readonly list: Array<{ readonly path: readonly string[]; readonly rawExpr: string }>;
	readonly keys: Set<string>;
}

export function createUniqueMockHintBag(): UniqueMockHintBag {
	return { list: [], keys: new Set() };
}

export function addUniqueMockHint(
	bag: UniqueMockHintBag,
	segs: readonly string[],
	rawExpr: string,
): void {
	if (segs.length === 0) return;
	const key = segs.join('\0');
	if (!bag.keys.has(key)) {
		bag.keys.add(key);
		bag.list.push(Object.freeze({ path: Object.freeze([...segs]), rawExpr: rawExpr.trim() }));
	}
}

export function collectInteractiveInputPaths(
	tagName: string,
	rawTag: Readonly<Record<string, unknown>>,
	inputBag: UniquePathBag,
): void {
	if (tagName === 'prompt') {
		const fields =
			(rawTag['fields'] as
				ReadonlyArray<{ staticSegments: readonly string[] | null }> | undefined) ?? [];
		for (const f of fields) {
			if (f.staticSegments !== null) addUniquePath(inputBag, f.staticSegments);
		}
	} else if (tagName === 'suggest') {
		const items =
			(rawTag['items'] as
				ReadonlyArray<{ staticSegments: readonly string[] | null }> | undefined) ?? [];
		for (const item of items) {
			if (item.staticSegments !== null) addUniquePath(inputBag, item.staticSegments);
		}
	}
}

export function propagateParentLayoutContract(params: {
	readonly kind: 'partial' | 'layout';
	readonly childContract: {
		readonly usedPaths: ReadonlyArray<readonly string[]>;
		readonly unguardedPaths: ReadonlyArray<readonly string[]>;
		readonly mockedPaths: ReadonlyArray<readonly string[]>;
		readonly mockHints: ReadonlyArray<{
			readonly path: readonly string[];
			readonly rawExpr: string;
		}>;
		readonly blockSlots: readonly string[];
		readonly inputPaths: ReadonlyArray<readonly string[]>;
	};
	readonly passedStatic: ReadonlyArray<readonly string[]>;
	readonly locals: ReadonlySet<string>;
	readonly guards: ReadonlyArray<readonly string[]>;
	readonly usedBag: UniquePathBag;
	readonly unguardedBag: UniquePathBag;
	readonly mockedBag: UniquePathBag;
	readonly mockHintBag: UniqueMockHintBag;
	readonly inputBag: UniquePathBag;
	readonly addBlockSlot: (slot: string) => void;
}): void {
	const {
		kind,
		childContract,
		passedStatic,
		locals,
		guards,
		usedBag,
		unguardedBag,
		mockedBag,
		mockHintBag,
		inputBag,
		addBlockSlot,
	} = params;
	for (const u of childContract.usedPaths) {
		if (isExternalParamPath(u, locals) && !passedStatic.some((p) => pathsOverlap(p, u))) {
			addUniquePath(usedBag, u);
		}
	}
	for (const req of childContract.unguardedPaths) {
		if (
			isExternalParamPath(req, locals) &&
			!passedStatic.some((p) => pathsOverlap(p, req)) &&
			!isGuardedByPrefixes(req, guards)
		) {
			addUniquePath(unguardedBag, req);
		}
	}
	if (kind === 'layout') {
		for (const m of childContract.mockedPaths) {
			if (isExternalParamPath(m, locals)) addUniquePath(mockedBag, m);
		}
		for (const mh of childContract.mockHints) {
			if (isExternalParamPath(mh.path, locals)) {
				addUniqueMockHint(mockHintBag, mh.path, mh.rawExpr);
			}
		}
		for (const slot of childContract.blockSlots) addBlockSlot(slot);
	}
	for (const inp of childContract.inputPaths) addUniquePath(inputBag, inp);
}

export function extractDirectPassThroughPath(
	expr: ValueToken,
	boundLocals: ReadonlySet<string>,
): readonly string[] | null {
	if (TypeGuards.isFilteredValueToken(expr) && expr.filters.length === 0) {
		const init = expr.initial;
		if (init instanceof Expression && init.postfix.length === 1) {
			const single = init.postfix[0];
			if (TypeGuards.isPropertyAccessToken(single)) {
				const segs = extractStaticPropertySegments(single);
				if (segs !== null && isExternalParamPath(segs, boundLocals)) {
					return segs;
				}
			}
		}
	}
	return null;
}
