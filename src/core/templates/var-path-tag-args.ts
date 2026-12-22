import {
	FORBIDDEN_KEYS,
	formatCanonicalExportPath,
	getMatchDocument,
	isStrictExportPathPrefix,
	type SourceSpan,
} from '@core/search';
import { isAnyUncertainDrop, stampAssignedVariableProvenance } from '@core/uncertain';
import { evalToken, Tokenizer, type Context, type ValueToken } from 'liquidjs';
import { buildSourceLineStarts, offsetRangeFromLineStarts } from './partial-layout-block';
import { overwriteDeepTargetValue } from './projection-evaluator';
import {
	assertNoDirectionModifiers,
	canResolveDynamicLeafTargetSegments,
	parseArgListFromTokenizer,
	type ParsedPositionalArg,
	resolveDynamicLeafTargetSegmentsSync,
	resolveStaticTargetSegments,
} from './rhizome-arg-parser';
import { assertWritableUserIdentifier } from './rhizome-context-scope';
import { NULL_MATCH_PROTO } from './types';
import { pushUncertainSeedOwner } from './uncertain-liquid-tokens';

export type VarPathTagKind = 'assign' | 'mock' | 'render' | 'layout';
export type LocalIdentToken = ReturnType<Tokenizer['readIdentifier']>;

export interface ParsedVarPathBinding {
	readonly pos: ParsedPositionalArg;
	readonly expr: ValueToken;
	readonly rawExpr: string;
	readonly staticSegments: readonly string[] | null;
	readonly canonicalVarPath: string | null;
	readonly beginOffset: number;
	readonly endOffset: number;
	readonly span: SourceSpan;
}

const RESERVED_VAR_ROOTS: ReadonlySet<string> = new Set([
	'this',
	'query',
	'true',
	'false',
	'null',
	'nil',
	'empty',
	'blank',
]);

export function buildLocalScopeIdentToken(name: string): LocalIdentToken {
	return new Tokenizer(name).readIdentifier();
}

function segmentsEqual(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((seg, idx) => seg === b[idx]);
}

function containsSpacedBinaryArithOp(s: string): boolean {
	const isWs = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
	for (let i = 1; i < s.length - 1; i++) {
		const ch = s[i]!;
		if (
			(ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '%') &&
			isWs(s[i - 1]) &&
			isWs(s[i + 1])
		) {
			return true;
		}
	}
	return false;
}

function findTopLevelSingleEquals(
	slice: string,
): { readonly lhs: string; readonly rhs: string } | null {
	let quote: string | null = null;
	let inTilde = false;
	let parenDepth = 0;
	let bracketDepth = 0;
	for (let i = 0; i < slice.length; i++) {
		const ch = slice[i]!;
		if (quote !== null) {
			if (ch === '\\') i++;
			else if (ch === quote) quote = null;
			continue;
		}
		if (inTilde) {
			if (ch === '~') inTilde = false;
			continue;
		}
		if (ch === '"' || ch === "'") quote = ch;
		else if (ch === '~') inTilde = true;
		else if (ch === '(') parenDepth++;
		else if (ch === ')' && parenDepth > 0) parenDepth--;
		else if (ch === '[') bracketDepth++;
		else if (ch === ']' && bracketDepth > 0) bracketDepth--;
		else if (ch === '=' && parenDepth === 0 && bracketDepth === 0) {
			const prev = i > 0 ? slice[i - 1] : '';
			const next = i + 1 < slice.length ? slice[i + 1] : '';
			if (next === '=' || prev === '=' || prev === '!' || prev === '<' || prev === '>') {
				continue;
			}
			return { lhs: slice.slice(0, i).trim(), rhs: slice.slice(i + 1).trim() };
		}
	}
	return null;
}

function validateStaticVarPathSegments(
	segments: readonly string[],
	tagName: VarPathTagKind,
	makeError: (msg: string) => Error,
): void {
	if (segments.length === 0) {
		throw makeError(`Expected target '<VarPath>' in '{% ${tagName} %}'.`);
	}
	const root = segments[0]!;
	if (root.startsWith('@') || RESERVED_VAR_ROOTS.has(root) || /^\d+$/.test(root)) {
		throw makeError(
			`Cannot bind invalid or reserved root '${root}' in '{% ${tagName} %}'; choose a user variable name.`,
		);
	}
	for (const seg of segments) {
		if (seg.length === 0) throw makeError(`Empty '<VarPath>' segment in '{% ${tagName} %}'.`);
		if (FORBIDDEN_KEYS.has(seg)) {
			throw makeError(`Forbidden prototype key '${seg}' in '{% ${tagName} %}' target path.`);
		}
	}
	if (/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(root)) {
		assertWritableUserIdentifier(root, `'{% ${tagName} %}' target`, makeError);
	}
}

export function parseVarPathBindingsFromTokenizer(
	tokenizer: Tokenizer,
	source: string,
	tagName: VarPathTagKind,
	options: { readonly minBindings: number },
): readonly ParsedVarPathBinding[] {
	const makeErr = (msg: string) => tokenizer.error(msg);
	const remainingSlice = tokenizer.remaining();
	if (remainingSlice.trim().length === 0) {
		if (options.minBindings > 0) {
			throw makeErr(
				`'{% ${tagName} %}' requires at least ${String(options.minBindings)} '<Expr> [as <VarPath>]' binding.`,
			);
		}
		return Object.freeze([]);
	}

	const legacyEq = findTopLevelSingleEquals(remainingSlice);
	if (legacyEq !== null) {
		const lhs = legacyEq.lhs || 'target';
		const rawRhs = legacyEq.rhs || 'value';
		const wrappedRhs =
			rawRhs.includes('|') || containsSpacedBinaryArithOp(rawRhs) ? `(${rawRhs})` : rawRhs;
		throw makeErr(
			`Legacy '=' syntax in '{% ${tagName} %}' is not supported; write '${wrappedRhs} as ${lhs}' instead.`,
		);
	}

	const parsed = parseArgListFromTokenizer(tokenizer);
	assertNoDirectionModifiers(parsed, `'{% ${tagName} %}' tag`, makeErr);
	if (parsed.named.length > 0) {
		const nam = parsed.named[0]!;
		const suggestion =
			nam.rawExpr === nam.key ? `'${nam.key}'` : `'${nam.rawExpr} as ${nam.key}'`;
		throw makeErr(
			`Named '${nam.key}: ${nam.rawExpr}' syntax is retired in '{% ${tagName} %}'; pass positional '<Expr> [as <VarPath>]' instead (e.g. ${suggestion}).`,
		);
	}
	if (parsed.positional.length < options.minBindings) {
		throw makeErr(
			`'{% ${tagName} %}' requires at least ${String(options.minBindings)} '<Expr> [as <VarPath>]' binding.`,
		);
	}

	const lineStarts = buildSourceLineStarts(source);
	const seenStatic: Array<{ readonly segments: readonly string[]; readonly canonical: string }> =
		[];
	return Object.freeze(
		parsed.positional.map((pos) =>
			buildSingleVarPathBinding(pos, source.length, lineStarts, tagName, seenStatic, makeErr),
		),
	);
}

function buildSingleVarPathBinding(
	pos: ParsedPositionalArg,
	sourceLength: number,
	lineStarts: readonly number[],
	tagName: VarPathTagKind,
	seenStatic: Array<{ readonly segments: readonly string[]; readonly canonical: string }>,
	makeErr: (msg: string) => Error,
): ParsedVarPathBinding {
	let staticSegments: readonly string[] | null;
	if (pos.targetPath !== null) {
		staticSegments = pos.targetPath.segments;
		validateStaticVarPathSegments(staticSegments, tagName, makeErr);
	} else {
		const inferred = resolveStaticTargetSegments(pos);
		if (inferred !== null && !(inferred.length === 1 && /^\d+$/.test(inferred[0]!))) {
			staticSegments = inferred;
			validateStaticVarPathSegments(staticSegments, tagName, makeErr);
		} else if (
			canResolveDynamicLeafTargetSegments(pos.expr) &&
			!/\[\s*[^[\]]*\.\.[^[\]]*\]\s*$/.test(pos.rawExpr)
		) {
			staticSegments = null;
		} else {
			throw makeErr(
				`Expression '${pos.rawExpr}' in '{% ${tagName} %}' requires an explicit 'as <VarPath>' target (e.g. '${pos.rawExpr} as value').`,
			);
		}
	}

	const canonicalVarPath =
		staticSegments !== null ? formatCanonicalExportPath(staticSegments) : null;
	if (staticSegments !== null && canonicalVarPath !== null) {
		for (const prev of seenStatic) {
			if (segmentsEqual(prev.segments, staticSegments)) {
				throw makeErr(
					`Duplicate target '<VarPath>' '${canonicalVarPath}' in '{% ${tagName} %}' tag.`,
				);
			}
			if (
				isStrictExportPathPrefix(prev.segments, staticSegments) ||
				isStrictExportPathPrefix(staticSegments, prev.segments)
			) {
				throw makeErr(
					`Conflicting target paths '${prev.canonical}' and '${canonicalVarPath}' in '{% ${tagName} %}': cannot bind both a container path and its nested property in the same tag.`,
				);
			}
		}
		seenStatic.push({ segments: staticSegments, canonical: canonicalVarPath });
	}

	const endOff = Math.max(pos.begin + 1, pos.end);
	return Object.freeze({
		pos,
		expr: pos.expr,
		rawExpr: pos.rawExpr,
		staticSegments,
		canonicalVarPath,
		beginOffset: pos.begin,
		endOffset: pos.end,
		span: offsetRangeFromLineStarts(sourceLength, lineStarts, pos.begin, endOff),
	});
}

export function isCloneablePlainScopeRecord(value: unknown): value is Record<string, unknown> {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
	const proto: unknown = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) return false;
	return proto !== NULL_MATCH_PROTO && getMatchDocument(value) === undefined;
}

function* resolveBindingRuntimeSegmentsAndValue(
	binding: ParsedVarPathBinding,
	evalCtx: Context,
	applyAssignSeedOwner: boolean,
	hostPath: string | null,
): Generator<unknown, { segments: readonly string[]; value: unknown } | null, unknown> {
	const segments =
		binding.staticSegments ?? resolveDynamicLeafTargetSegmentsSync(binding.pos, evalCtx);
	if (
		segments === null ||
		segments.length === 0 ||
		segments[0]!.startsWith('@') ||
		RESERVED_VAR_ROOTS.has(segments[0]!) ||
		/^\d+$/.test(segments[0]!) ||
		segments.some((s) => s.length === 0 || FORBIDDEN_KEYS.has(s))
	) {
		return null;
	}
	const validSegments: readonly string[] = segments;
	const canonical = binding.canonicalVarPath ?? formatCanonicalExportPath(validSegments);
	if (!applyAssignSeedOwner) {
		return { segments: validSegments, value: yield evalToken(binding.expr, evalCtx) };
	}
	const popOwner = pushUncertainSeedOwner(evalCtx, `assign:${canonical}`);
	let val: unknown;
	try {
		val = yield evalToken(binding.expr, evalCtx);
	} finally {
		popOwner();
	}
	return {
		segments: validSegments,
		value: isAnyUncertainDrop(val)
			? stampAssignedVariableProvenance(val, canonical, hostPath)
			: val,
	};
}

export function* evaluateAndWriteToBottomScope(
	bindings: readonly ParsedVarPathBinding[],
	ctx: Context,
	hostPath: string | null,
): Generator<unknown, void, unknown> {
	const bottom = ctx.bottom() as Record<string, unknown>;
	const cloned = new Set<Record<string, unknown>>([bottom]);
	for (const binding of bindings) {
		const res = yield* resolveBindingRuntimeSegmentsAndValue(binding, ctx, true, hostPath);
		if (res !== null) overwriteDeepTargetValue(bottom, cloned, res.segments, res.value);
	}
}

export function* evaluateBindingsIntoDetachedScope(
	bindings: readonly ParsedVarPathBinding[],
	callerCtx: Context,
	options: { readonly seedOuterPlainContainers: boolean },
): Generator<unknown, Record<string, unknown>, unknown> {
	const out = Object.create(null) as Record<string, unknown>;
	const cloned = new Set<Record<string, unknown>>([out]);
	for (const binding of bindings) {
		const res = yield* resolveBindingRuntimeSegmentsAndValue(binding, callerCtx, false, null);
		if (res === null) continue;
		const root = res.segments[0]!;
		if (
			options.seedOuterPlainContainers &&
			res.segments.length > 1 &&
			!Object.prototype.hasOwnProperty.call(out, root)
		) {
			const outerVal: unknown = callerCtx.getSync([root]);
			if (isCloneablePlainScopeRecord(outerVal)) {
				const copy = Object.assign(
					Object.create(null) as Record<string, unknown>,
					outerVal,
				);
				out[root] = copy;
				cloned.add(copy);
			}
		}
		overwriteDeepTargetValue(out, cloned, res.segments, res.value);
	}
	return out;
}
