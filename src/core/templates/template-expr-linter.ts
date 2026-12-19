import { parseComparisonOperator, type ResolvedEngineConfig } from '@core/search';
import { Tag, TypeGuards, type Template, type Token, type ValueToken } from 'liquidjs';
import { offsetRangeToSourceSpan } from './query-tag';
import { RHIZOME_PARSED_ARGS_SYMBOL, type ParsedArgList } from './rhizome-arg-parser';
import type { OperatorTokenShape } from './rhizome-operator-tokens';
import type { CodeBlockDiagnosticSpan } from './template-analyzer';
import {
	classifyOperandStaticInfo,
	emitSingleComparisonStaticLints,
	EMPTY_CHECK_LITERALS,
	getExprPostfix,
	type CompareOccurrence,
	type PostfixCarrier,
} from './template-expr-operand-info';

interface EpistemicOccurrence {
	readonly lhsTok: Token;
	readonly state: string;
	readonly negated: boolean;
}

type RpnNode =
	| { readonly kind: 'leaf'; readonly tok: Token }
	| { readonly kind: 'cmp'; readonly tok: Token; readonly cmp: CompareOccurrence }
	| { readonly kind: 'ep'; readonly tok: Token; readonly ep: EpistemicOccurrence }
	| { readonly kind: 'and'; readonly tok: Token; readonly children: readonly RpnNode[] }
	| { readonly kind: 'other'; readonly tok: Token; readonly children: readonly RpnNode[] };

function emitConjunctionContradictions(
	children: readonly RpnNode[],
	source: string,
	config: ResolvedEngineConfig,
	out: CodeBlockDiagnosticSpan[],
): void {
	const nonNullSubjects = new Set<string>();
	for (const ch of children) {
		if (ch.kind === 'ep') {
			const { ep } = ch;
			if (
				(!ep.negated && (ep.state === 'present' || ep.state === 'valid')) ||
				(ep.negated && (ep.state === 'null' || ep.state === 'missing'))
			) {
				nonNullSubjects.add(ep.lhsTok.getText().trim());
			}
		} else if (ch.kind === 'cmp') {
			const p = parseComparisonOperator(ch.cmp.opStr);
			if (!p) continue;
			const rText = ch.cmp.rhsTok.getText().trim();
			const lText = ch.cmp.lhsTok.getText().trim();
			if (EMPTY_CHECK_LITERALS.has(rText)) {
				if (p.baseOp === '!=') nonNullSubjects.add(lText);
				continue;
			}
			if (EMPTY_CHECK_LITERALS.has(lText)) {
				if (p.baseOp === '!=') nonNullSubjects.add(rText);
				continue;
			}
			if (!p.lhsNullable) nonNullSubjects.add(lText);
			if (!p.rhsNullable) nonNullSubjects.add(rText);
		}
	}
	if (nonNullSubjects.size === 0) return;

	for (const ch of children) {
		if (ch.kind !== 'cmp') continue;
		const parsed = parseComparisonOperator(ch.cmp.opStr);
		if (!parsed) continue;
		const L = classifyOperandStaticInfo(ch.cmp.lhsTok, config);
		const R = classifyOperandStaticInfo(ch.cmp.rhsTok, config);
		const opSpan = offsetRangeToSourceSpan(
			source,
			ch.cmp.opTok.begin,
			Math.max(ch.cmp.opTok.begin + 1, ch.cmp.opTok.end),
		);
		for (const [isNullable, info, stripped] of [
			[
				parsed.lhsNullable,
				L,
				parsed.rhsNullable ? `${parsed.baseOp}?` : parsed.baseOp,
			] as const,
			[
				parsed.rhsNullable,
				R,
				parsed.lhsNullable ? `?${parsed.baseOp}` : parsed.baseOp,
			] as const,
		]) {
			if (isNullable && nonNullSubjects.has(info.raw)) {
				out.push(
					Object.freeze({
						startOffset: opSpan.startOffset,
						endOffset: opSpan.endOffset,
						code: 'WARN_CONTRADICTORY_NULL_CHECK',
						severity: 'warning',
						issue: `Nullable '${ch.cmp.opStr}' on '${info.raw}' has no effect because another 'and' clause already requires '${info.raw}' to be present/non-null.`,
						hint: `Use strict '${stripped}' or remove the redundant null guard.`,
						span: opSpan,
					}),
				);
			}
		}
	}
}

function walkAndConjunctions(
	node: RpnNode,
	source: string,
	config: ResolvedEngineConfig,
	out: CodeBlockDiagnosticSpan[],
): void {
	if (node.kind === 'and') {
		emitConjunctionContradictions(node.children, source, config, out);
		for (const ch of node.children) {
			if (ch.kind === 'other') walkAndConjunctions(ch, source, config, out);
		}
	} else if (node.kind === 'other') {
		for (const ch of node.children) walkAndConjunctions(ch, source, config, out);
	}
}

interface FilterTokenLike {
	readonly args?: readonly unknown[];
	readonly [RHIZOME_PARSED_ARGS_SYMBOL]?: ParsedArgList;
}

function inspectFilterCarrierFilters(
	filters: readonly unknown[] | undefined,
	source: string,
	config: ResolvedEngineConfig,
	out: CodeBlockDiagnosticSpan[],
): void {
	if (!Array.isArray(filters)) return;
	for (const rawF of filters) {
		if (!rawF || typeof rawF !== 'object') continue;
		const maybeWrapped = rawF as { readonly token?: FilterTokenLike };
		const fTok: FilterTokenLike =
			maybeWrapped.token && typeof maybeWrapped.token === 'object'
				? maybeWrapped.token
				: (rawF as FilterTokenLike);
		const parsedArgs = fTok[RHIZOME_PARSED_ARGS_SYMBOL];
		if (parsedArgs) {
			for (const pos of parsedArgs.positional)
				inspectValueLike(pos.expr, source, config, out);
			for (const nam of parsedArgs.named) inspectValueLike(nam.expr, source, config, out);
		} else if (Array.isArray(fTok.args)) {
			for (const arg of fTok.args) {
				const valArg: unknown = Array.isArray(arg) ? arg[1] : arg;
				if (valArg) inspectValueLike(valArg, source, config, out);
			}
		}
	}
}

function inspectRpnExpression(
	postfix: readonly Token[],
	source: string,
	config: ResolvedEngineConfig,
	out: CodeBlockDiagnosticSpan[],
): void {
	if (postfix.length === 0) return;
	const stack: RpnNode[] = [];
	const comparisons: CompareOccurrence[] = [];

	for (const tok of postfix) {
		if (TypeGuards.isOperatorToken(tok)) {
			const opStr = (tok as unknown as OperatorTokenShape).operator;
			if (opStr === 'not' || opStr === 'u+' || opStr === 'u-') {
				const top = stack.pop();
				if (top) stack.push({ kind: 'other', tok, children: [top] });
				continue;
			}
			const r = stack.pop();
			const l = stack.pop();
			if (!l || !r) continue;
			if (opStr === 'is') {
				const spec = (r.tok as unknown as { spec?: { state: string; negated: boolean } })
					.spec;
				if (spec) {
					stack.push({
						kind: 'ep',
						tok,
						ep: { lhsTok: l.tok, state: spec.state, negated: spec.negated },
					});
					continue;
				}
			} else if (opStr === 'and') {
				const flat = [
					...(l.kind === 'and' ? l.children : [l]),
					...(r.kind === 'and' ? r.children : [r]),
				];
				stack.push({ kind: 'and', tok, children: flat });
				continue;
			} else if (parseComparisonOperator(opStr)) {
				const cmp: CompareOccurrence = { opTok: tok, opStr, lhsTok: l.tok, rhsTok: r.tok };
				comparisons.push(cmp);
				stack.push({ kind: 'cmp', tok, cmp });
				continue;
			}
			stack.push({ kind: 'other', tok, children: [l, r] });
		} else {
			if (TypeGuards.isFilteredValueToken(tok)) {
				const nested = getExprPostfix(tok);
				if (nested.length > 0 && nested !== postfix) {
					inspectRpnExpression(nested, source, config, out);
				}
				inspectFilterCarrierFilters(tok.filters, source, config, out);
			}
			stack.push({ kind: 'leaf', tok });
		}
	}

	for (const root of stack) walkAndConjunctions(root, source, config, out);
	for (const cmp of comparisons) emitSingleComparisonStaticLints(cmp, source, config, out);
}

function inspectValueLike(
	valLike: unknown,
	source: string,
	config: ResolvedEngineConfig,
	out: CodeBlockDiagnosticSpan[],
): void {
	if (!valLike || typeof valLike !== 'object') return;
	const directPostfix = (valLike as PostfixCarrier).postfix;
	if (directPostfix) {
		inspectRpnExpression(directPostfix, source, config, out);
		return;
	}
	const postfix = getExprPostfix(valLike);
	if (postfix.length > 0) inspectRpnExpression(postfix, source, config, out);
	inspectFilterCarrierFilters(
		(valLike as { filters?: readonly unknown[] }).filters,
		source,
		config,
		out,
	);
}

export function collectOuterTemplateExpressionLints(
	templates: readonly Template[] | null,
	source: string,
	config: ResolvedEngineConfig,
	out: CodeBlockDiagnosticSpan[],
): void {
	if (!templates) return;
	const walk = (tpls: readonly Template[]): void => {
		for (const tpl of tpls) {
			const maybeVal = (tpl as { value?: ValueToken }).value;
			if (maybeVal && typeof maybeVal === 'object') {
				inspectValueLike(maybeVal, source, config, out);
			}
			if (tpl instanceof Tag) {
				const tagAny = tpl as unknown as {
					arguments?: () => Iterable<unknown>;
					collection?: unknown;
					templates?: Template[];
					branches?: Array<{ templates?: Template[] }>;
					elseTemplates?: Template[];
				};
				if (tagAny.collection && typeof tagAny.collection === 'object') {
					inspectValueLike(tagAny.collection, source, config, out);
				}
				if (typeof tagAny.arguments === 'function') {
					try {
						for (const arg of tagAny.arguments()) {
							inspectValueLike(arg, source, config, out);
						}
					} catch {
						// Ignore tags with custom generator arguments
					}
				}
				if (Array.isArray(tagAny.templates)) walk(tagAny.templates);
				if (Array.isArray(tagAny.branches)) {
					for (const b of tagAny.branches) {
						if (Array.isArray(b.templates)) walk(b.templates);
					}
				}
				if (Array.isArray(tagAny.elseTemplates)) walk(tagAny.elseTemplates);
			}
		}
	};
	walk(templates);
}
