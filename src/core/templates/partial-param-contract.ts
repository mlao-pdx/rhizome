import { Output, Tag, type Template, type ValueToken } from 'liquidjs';
import {
	addUniquePath,
	collectTokenReads,
	createUniquePathBag,
	extractDirectPassThroughPath,
	isExternalParamPath,
	isGuardedByPrefixes,
	isPathPrefixOrEqual,
	pathsOverlap,
	pathSegmentsEqual,
} from './partial-param-ast-reads';
import { extractConditionGuardPaths } from './partial-param-guards';
import type { ParsedVarPathBinding } from './var-path-tag-args';

export { isPathPrefixOrEqual, pathsOverlap, pathSegmentsEqual };

export interface PartialOrLayoutParamContract {
	readonly kind: 'partial' | 'layout';
	readonly resolvedFile: string;
	readonly mockedPaths: ReadonlyArray<readonly string[]>;
	readonly usedPaths: ReadonlyArray<readonly string[]>;
	readonly unguardedPaths: ReadonlyArray<readonly string[]>;
	readonly requiredPaths: ReadonlyArray<readonly string[]>;
}

export type TargetContractLookupResult =
	| { readonly status: 'found'; readonly contract: PartialOrLayoutParamContract }
	| {
			readonly status: 'missing';
			readonly expectedPath: string;
			readonly issue?: string | undefined;
			readonly hint?: string | undefined;
	  };

export type ResolveTargetContractFn = (
	kind: 'partial' | 'layout',
	rawPath: string,
) => TargetContractLookupResult;

/**
 * Statically derives `{ mockedPaths, usedPaths, unguardedPaths, requiredPaths }` from a parsed partial or layout AST.
 */
export function extractPartialOrLayoutParamContract(
	kind: 'partial' | 'layout',
	resolvedFile: string,
	templates: readonly Template[],
	resolveChild?: ResolveTargetContractFn,
	activeStack: Set<string> = new Set(),
): PartialOrLayoutParamContract {
	const stackKey = `${kind}:${resolvedFile}`;
	if (activeStack.has(stackKey)) {
		return Object.freeze({
			kind,
			resolvedFile,
			mockedPaths: Object.freeze([]),
			usedPaths: Object.freeze([]),
			unguardedPaths: Object.freeze([]),
			requiredPaths: Object.freeze([]),
		});
	}
	activeStack.add(stackKey);

	const mockedBag = createUniquePathBag();
	const usedBag = createUniquePathBag();
	const unguardedBag = createUniquePathBag();

	const walkList = (
		list: readonly Template[],
		locals: Set<string>,
		guards: ReadonlyArray<readonly string[]>,
	): void => {
		for (const tpl of list) {
			if (tpl instanceof Output) {
				collectTokenReads(tpl.value, locals, guards, false, usedBag, unguardedBag);
				continue;
			}
			if (!(tpl instanceof Tag)) continue;
			const tagName = tpl.name;
			const rawTag = tpl as unknown as Record<string, unknown>;

			if (tagName === 'mock') {
				const entries =
					(rawTag['entries'] as readonly ParsedVarPathBinding[] | undefined) ?? [];
				for (const e of entries) {
					if (e.staticSegments !== null) {
						addUniquePath(mockedBag, e.staticSegments);
					} else if (e.pos.targetPath && e.pos.targetPath.segments.length > 0) {
						addUniquePath(mockedBag, [e.pos.targetPath.segments[0]!]);
					}
					collectTokenReads(e.expr, locals, guards, true, usedBag, unguardedBag);
					if (e.pos.targetPath) {
						for (const part of e.pos.targetPath.parts) {
							if (part.kind === 'dynamic') {
								collectTokenReads(
									part.expr,
									locals,
									guards,
									true,
									usedBag,
									unguardedBag,
								);
							}
						}
					}
				}
				continue;
			}

			if (tagName === 'assign') {
				const entries =
					(rawTag['entries'] as readonly ParsedVarPathBinding[] | undefined) ?? [];
				for (const e of entries) {
					collectTokenReads(e.expr, locals, guards, false, usedBag, unguardedBag);
					if (e.pos.targetPath) {
						for (const part of e.pos.targetPath.parts) {
							if (part.kind === 'dynamic') {
								collectTokenReads(
									part.expr,
									locals,
									guards,
									false,
									usedBag,
									unguardedBag,
								);
							}
						}
					}
					const rootSeg = e.staticSegments?.[0] ?? e.pos.targetPath?.segments[0];
					if (rootSeg) locals.add(rootSeg);
				}
				continue;
			}

			if (tagName === 'import') {
				const entries =
					(rawTag['entries'] as
						ReadonlyArray<{ varSegments: readonly string[] }> | undefined) ?? [];
				for (const e of entries) {
					if (e.varSegments.length >= 1) locals.add(e.varSegments[0]!);
				}
				continue;
			}

			if (tagName === 'capture') {
				const inner = rawTag['templates'] as readonly Template[] | undefined;
				if (Array.isArray(inner)) walkList(inner, locals, guards);
				const variable = rawTag['variable'];
				if (typeof variable === 'string' && variable.length > 0) locals.add(variable);
				continue;
			}

			if (tagName === 'for') {
				collectTokenReads(
					rawTag['collection'],
					locals,
					guards,
					false,
					usedBag,
					unguardedBag,
				);
				const loopLocals = new Set(locals);
				const loopVar = rawTag['variable'];
				if (typeof loopVar === 'string' && loopVar.length > 0) loopLocals.add(loopVar);
				const body = rawTag['templates'] as readonly Template[] | undefined;
				const elseBody = rawTag['elseTemplates'] as readonly Template[] | undefined;
				if (Array.isArray(body)) walkList(body, loopLocals, guards);
				if (Array.isArray(elseBody)) walkList(elseBody, new Set(locals), guards);
				continue;
			}

			if (tagName === 'if') {
				const branches =
					(rawTag['branches'] as
						| ReadonlyArray<{ value: ValueToken; templates: readonly Template[] }>
						| undefined) ?? [];
				const negatedSoFar: Array<readonly string[]> = [];
				for (const br of branches) {
					collectTokenReads(
						br.value,
						locals,
						[...guards, ...negatedSoFar],
						true,
						usedBag,
						unguardedBag,
					);
					const condGuards = extractConditionGuardPaths(br.value);
					walkList(br.templates, new Set(locals), [
						...guards,
						...negatedSoFar,
						...condGuards.whenTrue,
					]);
					negatedSoFar.push(...condGuards.whenFalse);
				}
				const elseBody = rawTag['elseTemplates'] as readonly Template[] | undefined;
				if (Array.isArray(elseBody) && elseBody.length > 0) {
					walkList(elseBody, new Set(locals), [...guards, ...negatedSoFar]);
				}
				continue;
			}

			if (tagName === 'render' || tagName === 'layout') {
				const childKind = tagName === 'layout' ? 'layout' : 'partial';
				const rawFile = rawTag['file'];
				const bindings =
					(rawTag['bindings'] as readonly ParsedVarPathBinding[] | undefined) ?? [];
				const childLookup =
					typeof rawFile === 'string' && resolveChild
						? resolveChild(childKind, rawFile)
						: null;
				const childContract = childLookup?.status === 'found' ? childLookup.contract : null;
				const childNeeded =
					childKind === 'layout'
						? (childContract?.unguardedPaths ?? [])
						: (childContract?.requiredPaths ?? []);

				for (const b of bindings) {
					const passThrough = extractDirectPassThroughPath(b.expr, locals);
					if (
						passThrough !== null &&
						b.staticSegments !== null &&
						childContract !== null
					) {
						addUniquePath(usedBag, passThrough);
						const childNeedsIt = childNeeded.some((req) =>
							pathsOverlap(b.staticSegments!, req),
						);
						if (childNeedsIt && !isGuardedByPrefixes(passThrough, guards)) {
							for (const req of childNeeded) {
								if (isPathPrefixOrEqual(b.staticSegments, req)) {
									addUniquePath(unguardedBag, [
										...passThrough,
										...req.slice(b.staticSegments.length),
									]);
								} else if (isPathPrefixOrEqual(req, b.staticSegments)) {
									addUniquePath(unguardedBag, passThrough);
								}
							}
						}
					} else {
						const childIgnoresIt =
							childContract !== null &&
							b.staticSegments !== null &&
							!childNeeded.some((req) => pathsOverlap(b.staticSegments!, req));
						collectTokenReads(
							b.expr,
							locals,
							guards,
							childIgnoresIt,
							usedBag,
							unguardedBag,
						);
					}
				}

				if (tagName === 'layout') {
					const innerTemplates = rawTag['templates'] as readonly Template[] | undefined;
					if (Array.isArray(innerTemplates)) walkList(innerTemplates, locals, guards);
					if (childContract !== null) {
						const passedStatic = bindings
							.map((b) => b.staticSegments)
							.filter((s): s is readonly string[] => s !== null);
						for (const u of childContract.usedPaths) {
							if (
								isExternalParamPath(u, locals) &&
								!passedStatic.some((p) => pathsOverlap(p, u))
							) {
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
						}
					}
				}
				continue;
			}

			const maybeArgsFn = (tpl as unknown as { arguments?: () => Iterable<unknown> })
				.arguments;
			if (typeof maybeArgsFn === 'function') {
				for (const arg of maybeArgsFn.call(tpl)) {
					collectTokenReads(arg, locals, guards, false, usedBag, unguardedBag);
				}
			}
			const subTemplates = rawTag['templates'] as readonly Template[] | undefined;
			if (Array.isArray(subTemplates)) walkList(subTemplates, new Set(locals), guards);
			const subBranches =
				(rawTag['branches'] as
					ReadonlyArray<{ templates?: readonly Template[] }> | undefined) ?? [];
			for (const br of subBranches) {
				if (Array.isArray(br.templates)) walkList(br.templates, new Set(locals), guards);
			}
			const subElse = rawTag['elseTemplates'] as readonly Template[] | undefined;
			if (Array.isArray(subElse)) walkList(subElse, new Set(locals), guards);
		}
	};

	walkList(templates, new Set(), []);
	activeStack.delete(stackKey);

	const frozenUnguarded = Object.freeze(unguardedBag.list);
	return Object.freeze({
		kind,
		resolvedFile,
		mockedPaths: Object.freeze(mockedBag.list),
		usedPaths: Object.freeze(usedBag.list),
		unguardedPaths: frozenUnguarded,
		requiredPaths: kind === 'layout' ? Object.freeze([]) : frozenUnguarded,
	});
}

export {
	collectRenderLayoutContractDiagnostics,
	validateRenderOrLayoutCallSite,
} from './partial-param-validator';
