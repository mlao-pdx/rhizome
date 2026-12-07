import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	collectReferencedPropertyKeys,
	compileClassifierSelector,
	compileQuery,
	decodeQuotedString,
	deepFreezeAST,
	initEngineConfig,
	MAX_QUERY_LENGTH,
	normalizeAST,
	parseQuery,
	SearchLexer,
	VIRTUAL_FILE_KEYS_LIST,
	walkScalarExpr,
	type QueryScalarExpr,
	type QuerySubjectAST,
	type SearchAST,
	type SourceSpan,
} from '../../src/core/search';
import { assertProperty } from '../support/assertProperty';
import { printableExecutableAstArb } from '../support/search-arbitraries';
import { encodeDoubleQuoted, printAST } from '../support/search-printer';

const PINNED_REF_MS = Date.parse('2026-10-22T15:30:00.000Z');

function encodeSingleQuoted(value: string): string {
	let out = "'";
	for (const ch of value) {
		if (ch === '\\') out += '\\\\';
		else if (ch === "'") out += "\\'";
		else if (ch === '\n') out += '\\n';
		else if (ch === '\r') out += '\\r';
		else if (ch === '\t') out += '\\t';
		else out += ch;
	}
	return out + "'";
}

function assertValidSpan(span: SourceSpan, inputLength: number): void {
	expect(Number.isSafeInteger(span.startOffset)).toBe(true);
	expect(Number.isSafeInteger(span.endOffset)).toBe(true);
	expect(Number.isSafeInteger(span.startLine)).toBe(true);
	expect(Number.isSafeInteger(span.startColumn)).toBe(true);
	expect(span.startOffset).toBeGreaterThanOrEqual(0);
	expect(span.endOffset).toBeGreaterThanOrEqual(span.startOffset);
	expect(span.endOffset).toBeLessThanOrEqual(inputLength);
	expect(span.startLine).toBeGreaterThanOrEqual(1);
	expect(span.startColumn).toBeGreaterThanOrEqual(1);
}

function assertAstSpansAndFreeze(ast: SearchAST, inputLength: number, checkFrozen: boolean): void {
	if (checkFrozen) expect(Object.isFrozen(ast)).toBe(true);
	if (ast.type === 'MATCH_ALL') return;
	if (ast.span) {
		if (checkFrozen) expect(Object.isFrozen(ast.span)).toBe(true);
		assertValidSpan(ast.span, inputLength);
	}
	switch (ast.type) {
		case 'NOT':
			assertAstSpansAndFreeze(ast.child, inputLength, checkFrozen);
			return;
		case 'TAG_FILTER':
			return;
		case 'SEARCH_PROSE':
			if (checkFrozen) expect(Object.isFrozen(ast.items)).toBe(true);
			for (const it of ast.items) {
				if (checkFrozen) expect(Object.isFrozen(it)).toBe(true);
				if (it.span) assertValidSpan(it.span, inputLength);
			}
			return;
		case 'PREDICATE':
			if (checkFrozen) {
				expect(Object.isFrozen(ast.predicate)).toBe(true);
				if (ast.predicate.kind === 'bare' || ast.predicate.kind === 'epistemic') {
					expect(Object.isFrozen(ast.predicate.subject)).toBe(true);
				} else {
					expect(Object.isFrozen(ast.predicate.lhs)).toBe(true);
					expect(Object.isFrozen(ast.predicate.rhs)).toBe(true);
				}
			}
			return;
		case 'COLLECTION_BLOCK':
			assertAstSpansAndFreeze(ast.filter, inputLength, checkFrozen);
			return;
		case 'SCOPE_GRAPH_FILTER':
		case 'PROPERTY_GRAPH_FILTER':
			if (checkFrozen) {
				expect(Object.isFrozen(ast.hops)).toBe(true);
				expect(Object.isFrozen(ast.target)).toBe(true);
			}
			if (ast.target.span) {
				if (checkFrozen) expect(Object.isFrozen(ast.target.span)).toBe(true);
				assertValidSpan(ast.target.span, inputLength);
			}
			if (ast.target.kind === 'subquery') {
				assertAstSpansAndFreeze(ast.target.ast, inputLength, checkFrozen);
			}
			return;
		case 'LOGICAL':
			if (checkFrozen) expect(Object.isFrozen(ast.children)).toBe(true);
			for (const child of ast.children) {
				assertAstSpansAndFreeze(child, inputLength, checkFrozen);
			}
			return;
	}
}

function addSubjectKeys(subj: QuerySubjectAST, acc: Set<string>): void {
	if (subj.kind === 'property') {
		acc.add(subj.key.trim().toLowerCase());
	} else if (subj.kind === 'classifier') {
		const sel = compileClassifierSelector(subj.rawClassifier);
		if (sel.ok) {
			if (sel.selector.hasWildcardKey) acc.add('*');
			for (const lk of sel.selector.literalKeys) acc.add(lk.lowerKey);
		}
	}
}

function collectExpectedPropertyKeysFromTree(ast: SearchAST, acc = new Set<string>()): Set<string> {
	switch (ast.type) {
		case 'PREDICATE':
			if (ast.predicate.kind === 'bare' || ast.predicate.kind === 'epistemic') {
				addSubjectKeys(ast.predicate.subject, acc);
			} else {
				const fromExpr = (n: QueryScalarExpr): void => {
					if (n.kind === 'subject') addSubjectKeys(n.subject, acc);
				};
				walkScalarExpr(ast.predicate.lhs, fromExpr);
				walkScalarExpr(ast.predicate.rhs, fromExpr);
			}
			break;
		case 'PROPERTY_GRAPH_FILTER':
			if (ast.selector.kind === 'key') {
				acc.add(ast.selector.key.trim().toLowerCase());
			} else {
				const sel = compileClassifierSelector(ast.selector.rawClassifier);
				if (sel.ok) {
					if (sel.selector.hasWildcardKey) acc.add('*');
					for (const lk of sel.selector.literalKeys) acc.add(lk.lowerKey);
				}
			}
			if (ast.target.kind === 'subquery') {
				collectExpectedPropertyKeysFromTree(ast.target.ast, acc);
			}
			break;
		case 'SCOPE_GRAPH_FILTER':
			if (ast.target.kind === 'subquery') {
				collectExpectedPropertyKeysFromTree(ast.target.ast, acc);
			}
			break;
		case 'COLLECTION_BLOCK':
			collectExpectedPropertyKeysFromTree(ast.filter, acc);
			break;
		case 'NOT':
			collectExpectedPropertyKeysFromTree(ast.child, acc);
			break;
		case 'LOGICAL':
			for (const c of ast.children) collectExpectedPropertyKeysFromTree(c, acc);
			break;
		default:
			break;
	}
	return acc;
}

describe('Liquid-harmonized parser, AST normalizer, literal decoder & fuzz invariants', () => {
	const cfgRes = initEngineConfig({
		timeZone: 'America/New_York',
		propertyTypes: {
			score: 'number',
			priority: 'number',
			meeting: 'datetime',
			due: 'date',
			done: 'checkbox',
			status: 'text',
		},
	});
	if (!cfgRes.ok) throw new Error('Expected valid config');
	const resolvedConfig = cfgRes.config;
	const printableAstArb = printableExecutableAstArb(resolvedConfig, PINNED_REF_MS);

	it('round-trips printable executable ASTs and normalizes idempotently', async () => {
		await assertProperty(
			'search/parser__printable-ast-roundtrip-and-normalize-idempotence',
			fc.property(printableAstArb, (ast) => {
				const norm1 = normalizeAST(ast);
				const norm2 = normalizeAST(norm1);
				expect(norm2).toEqual(norm1);
				const printed = printAST(ast);
				const parsed = parseQuery(printed);
				expect(parsed.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
				expect(parsed.ast).not.toBeNull();
				expect(normalizeAST(parsed.ast!)).toEqual(norm1);
			}),
		);
	});

	it('deep-freezes all reachable AST nodes and collects exact referenced property keys', async () => {
		await assertProperty(
			'search/ast-utils__deep-freeze-and-referenced-property-keys',
			fc.property(printableAstArb, (ast) => {
				const printed = printAST(ast);
				const parsed = parseQuery(printed);
				expect(parsed.ast).not.toBeNull();
				const frozen = deepFreezeAST(parsed.ast!);
				assertAstSpansAndFreeze(frozen, printed.length, true);
				const actualKeys = collectReferencedPropertyKeys(frozen);
				expect(actualKeys).toEqual(collectExpectedPropertyKeysFromTree(frozen));
				for (const virtualKey of VIRTUAL_FILE_KEYS_LIST) {
					expect(actualKeys.has(virtualKey)).toBe(false);
				}
			}),
		);
	});

	it('round-trips quoted string escapes in both double and single quotes', async () => {
		const nonSpecialEscapeCharArb = fc
			.string({ minLength: 1, maxLength: 1 })
			.filter((ch) => !['"', "'", '\\', 'n', 'r', 't', '\r', '\n'].includes(ch));
		await assertProperty(
			'search/literals__quoted-string-escape-roundtrip',
			fc.property(
				fc.string({ maxLength: 64 }).filter((s) => !/[\r\n]/.test(s)),
				nonSpecialEscapeCharArb,
				(rawStr, unkCh) => {
					const dbl = encodeDoubleQuoted(rawStr);
					const sgl = encodeSingleQuoted(rawStr);
					const dblLex = SearchLexer.tokenize(dbl);
					expect(dblLex.errors).toEqual([]);
					expect(dblLex.tokens).toHaveLength(1);
					expect(decodeQuotedString(dblLex.tokens[0]!.image)).toBe(rawStr);
					const sglLex = SearchLexer.tokenize(sgl);
					expect(sglLex.errors).toEqual([]);
					expect(sglLex.tokens).toHaveLength(1);
					expect(decodeQuotedString(sglLex.tokens[0]!.image)).toBe(rawStr);
					expect(decodeQuotedString(`"\\${unkCh}"`)).toBe(unkCh);
				},
			),
		);
	});

	it('never throws on adversarial strings, gates ast === null on errors, and emits valid SourceSpans', async () => {
		const tokenFragmentArb = fc.constantFrom(
			'(',
			')',
			'[',
			']',
			'{',
			'}',
			':',
			'==',
			'=',
			'!=',
			'>=',
			'<=',
			'>',
			'<',
			'and',
			'or',
			'not',
			'AND',
			'OR',
			'NOT',
			'!',
			'-draft',
			'#tag/sub',
			'.status == "done"',
			'.(Frodo > (Act 1 | Act 2))',
			'.( > Bad)',
			'search("synaptic*", #neuro, near: 4, fuzzy: 1)',
			'search("*bad*")',
			'tasks { status == "open" }',
			'file.extension == "md"',
			'file.ext == "md"',
			'.status == nil',
			'.status is not valid',
			'/regex/im',
			'"unclosed',
			' ',
			'\n',
		);
		const adversarialQueryArb = fc.oneof(
			fc.string({ maxLength: 120 }),
			fc
				.array(tokenFragmentArb, { minLength: 1, maxLength: 16 })
				.map((parts) => parts.join(' ')),
			fc
				.integer({ min: 1, max: 30 })
				.map((depth) => `${'('.repeat(depth)}#a${')'.repeat(depth)}`),
			fc.integer({ min: 1, max: 30 }).map((depth) => `${'not '.repeat(depth)}#a`),
			fc.integer({ min: 4090, max: 4105 }).map((len) => 'x'.repeat(len)),
		);
		await assertProperty(
			'search/parser__fuzz-totality-error-gating-and-span-integrity',
			fc.property(adversarialQueryArb, (input) => {
				const res = parseQuery(input);
				const hasError = res.diagnostics.some((d) => d.severity === 'error');
				if (hasError) {
					expect(res.ast).toBeNull();
				} else {
					expect(res.ast).not.toBeNull();
					assertAstSpansAndFreeze(res.ast!, input.length, false);
				}
				for (const diagnostic of res.diagnostics) {
					for (const value of Object.values(diagnostic)) {
						expect(value).not.toBeUndefined();
					}
					expect(diagnostic.span).not.toBeNull();
					if (diagnostic.span) assertValidSpan(diagnostic.span, input.length);
				}
				expect(JSON.parse(JSON.stringify(res))).toEqual(res);
			}),
		);
	});

	it('preserves normalizeAST and compileQuery executability when Liquid comments are injected', async () => {
		const safeCommentBodyArb = fc
			.string({ maxLength: 32 })
			.map((s) => s.replace(/\{%|%\}|\r|\n/g, ' '));
		const validLiquidCommentArb = fc.oneof(
			safeCommentBodyArb.map((body) => `{% # ${body} %}`),
			fc
				.tuple(safeCommentBodyArb, safeCommentBodyArb)
				.map(([l1, l2]) => `{%- # ${l1}\n  # ${l2} -%}`),
			safeCommentBodyArb.map((body) => `{% comment %}${body}{% endcomment %}`),
			safeCommentBodyArb.map((body) => `{% comment-%}${body}{%-endcomment-%}`),
			fc
				.tuple(safeCommentBodyArb, safeCommentBodyArb, safeCommentBodyArb)
				.map(
					([b1, b2, b3]) =>
						`{% comment %}${b1}{% comment-%}${b2}{%-endcomment-%}${b3}{% endcomment %}`,
				),
		);

		await assertProperty(
			'search/parser__liquid-comment-injection-equivalence',
			fc.property(
				printableAstArb,
				validLiquidCommentArb,
				validLiquidCommentArb,
				(ast, prefixComment, suffixComment) => {
					const printed = printAST(ast);
					const withComments = `${prefixComment}\n${printed}\n${suffixComment}`;
					fc.pre(withComments.length <= MAX_QUERY_LENGTH);

					const baseParsed = parseQuery(printed);
					const commentedParsed = parseQuery(withComments);

					expect(baseParsed.ast).not.toBeNull();
					expect(commentedParsed.ast).not.toBeNull();
					expect(normalizeAST(commentedParsed.ast!)).toEqual(
						normalizeAST(baseParsed.ast!),
					);

					const baseCompiled = compileQuery(printed, resolvedConfig, PINNED_REF_MS);
					const commentedCompiled = compileQuery(
						withComments,
						resolvedConfig,
						PINNED_REF_MS,
					);
					expect(commentedCompiled.executable).toBe(baseCompiled.executable);
				},
			),
		);
	});
});
