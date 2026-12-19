import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	compileQuery,
	initEngineConfig,
	levenshteinDistance,
	MAX_SAFE_EPOCH_MS,
	normalizeAST,
	type ResolvedEngineConfig,
	type SearchAST,
} from '../../src/core/search';
import { assertProperty } from '../support/assertProperty';
import { printableExecutableAstArb } from '../support/search-arbitraries';
import { printAST } from '../support/search-printer';

const PINNED_REF_MS = Date.parse('2026-10-22T15:30:00.000Z');

function createTestResolvedConfig(): ResolvedEngineConfig {
	const res = initEngineConfig({
		timeZone: 'America/New_York',
		propertyTypes: {
			score: 'number',
			priority: 'number',
			meeting: 'datetime',
			due: 'date',
			modified: 'date',
			sprint: 'date',
			status: 'text',
			done: 'checkbox',
		},
	});
	if (!res.ok) throw new Error('Expected valid test config');
	return res.config;
}

function assertAstDeepFrozen(ast: SearchAST): void {
	expect(Object.isFrozen(ast)).toBe(true);
	expect(() => {
		(ast as { type: string }).type = 'MUTATED';
	}).toThrow(TypeError);
	if ('span' in ast && ast.span) expect(Object.isFrozen(ast.span)).toBe(true);
	switch (ast.type) {
		case 'MATCH_ALL':
		case 'TAG_FILTER':
			return;
		case 'SEARCH_PROSE':
			expect(Object.isFrozen(ast.items)).toBe(true);
			return;
		case 'NOT':
			assertAstDeepFrozen(ast.child);
			return;
		case 'PREDICATE':
			expect(Object.isFrozen(ast.predicate)).toBe(true);
			if (ast.predicate.kind === 'bare' || ast.predicate.kind === 'epistemic') {
				expect(Object.isFrozen(ast.predicate.subject)).toBe(true);
			} else {
				expect(Object.isFrozen(ast.predicate.lhs)).toBe(true);
				expect(Object.isFrozen(ast.predicate.rhs)).toBe(true);
			}
			return;
		case 'COLLECTION_BLOCK':
			assertAstDeepFrozen(ast.filter);
			return;
		case 'SCOPE_GRAPH_FILTER':
		case 'PROPERTY_GRAPH_FILTER':
			expect(Object.isFrozen(ast.hops)).toBe(true);
			expect(Object.isFrozen(ast.target)).toBe(true);
			if (ast.target.kind === 'subquery') assertAstDeepFrozen(ast.target.ast);
			return;
		case 'LOGICAL':
			expect(Object.isFrozen(ast.children)).toBe(true);
			for (const child of ast.children) assertAstDeepFrozen(child);
			return;
	}
}

describe('Printable Executable AST Round-Trip & Deep Freeze via compileQuery', () => {
	const resolvedConfig = createTestResolvedConfig();
	const executableAstArb = printableExecutableAstArb(resolvedConfig, PINNED_REF_MS);

	it('compiles every printed executable AST with executable === true, deeply frozen PreparedQuery/AST, and identical normalizeAST', async () => {
		await assertProperty(
			'search/compiler__printable-executable-ast-roundtrip-and-deep-freeze',
			fc.property(executableAstArb, (ast) => {
				const printed = printAST(ast);
				const compiled = compileQuery(printed, resolvedConfig, PINNED_REF_MS);
				expect(compiled.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
				expect(compiled.executable).toBe(true);
				expect(compiled.ast).not.toBeNull();
				expect(compiled.prepared).not.toBeNull();
				expect(Object.isFrozen(compiled.prepared)).toBe(true);
				assertAstDeepFrozen(compiled.ast!);
				expect(normalizeAST(compiled.ast!)).toEqual(normalizeAST(ast));
				expect(JSON.parse(JSON.stringify(compiled.diagnostics))).toEqual(
					compiled.diagnostics,
				);
			}),
		);
	});
});

describe('Total Never-Throw Fuzzing, Compile Gate & POJO Diagnostic Invariants', () => {
	const resolvedConfig = createTestResolvedConfig();
	const tokenFragmentArb = fc.constantFrom(
		'and',
		'or',
		'not',
		'AND',
		'OR',
		'NOT',
		'!',
		'[score: 5]',
		'tag:work',
		'file.extension == "md"',
		'file.ext == "md"',
		'.score >= -10.5',
		'.score == ""',
		'.status == ""',
		'.status == null',
		'.status == nil',
		'.(score | due) > 5',
		'.(score | priority) >= 2',
		'.(* > primary) contains "ring"',
		'tasks { status == "open" and priority is not null }',
		'search("synaptic*", #work, near: 5, fuzzy: true)',
		'search("neuro*", fuzzy: false)',
		'search("neuro*", fuzzy: true)',
		'search("neuro**")',
		'.title matches /^abc$/i',
		'.score matches /^10$/',
	);
	const queryFuzzArb = fc.oneof(
		fc.string({ maxLength: 240 }),
		fc.array(tokenFragmentArb, { minLength: 1, maxLength: 12 }).map((parts) => parts.join(' ')),
	);
	const refTimeFuzzArb = fc.oneof(
		fc.constant(PINNED_REF_MS),
		fc.integer({ min: -MAX_SAFE_EPOCH_MS, max: MAX_SAFE_EPOCH_MS }),
		fc.constantFrom(
			Number.NaN,
			Number.POSITIVE_INFINITY,
			Number.NEGATIVE_INFINITY,
			123.45,
			MAX_SAFE_EPOCH_MS + 1,
			-MAX_SAFE_EPOCH_MS - 1,
		),
	);

	it('never throws on arbitrary query strings and referenceTimeMs values and enforces global compile gate', async () => {
		await assertProperty(
			'search/compiler__fuzz-compile-gate-and-pojo-diagnostics',
			fc.property(queryFuzzArb, refTimeFuzzArb, (input, refMs) => {
				const res = compileQuery(input, resolvedConfig, refMs);
				const hasError = res.diagnostics.some((d) => d.severity === 'error');
				if (hasError) {
					expect(res.executable).toBe(false);
					expect(res.ast).toBeNull();
					expect(res.prepared).toBeNull();
				} else {
					expect(res.executable).toBe(true);
					expect(res.ast).not.toBeNull();
					expect(res.prepared).not.toBeNull();
					expect(Object.isFrozen(res.prepared)).toBe(true);
					assertAstDeepFrozen(res.ast!);
				}
				expect(JSON.parse(JSON.stringify(res.diagnostics))).toEqual(res.diagnostics);
			}),
		);
	});

	it('enforces regex validation and type-operator checks uniformly under negation', async () => {
		const nonTextPropArb = fc.constantFrom(
			'.score',
			'.priority',
			'.meeting',
			'.due',
			'.done',
			'file.modified',
			'file.size',
		);
		await assertProperty(
			'search/compiler__regex-and-operator-type-gate',
			fc.property(nonTextPropArb, fc.boolean(), (subj, negate) => {
				const wrap = (q: string) => (negate ? `not (${q})` : q);
				const badRegex = compileQuery(
					wrap(`${subj} matches /unclosed(/`),
					resolvedConfig,
					PINNED_REF_MS,
				);
				expect(badRegex.executable).toBe(false);
				expect(badRegex.diagnostics.map((d) => d.code)).toEqual(['SYNTAX_ERROR']);

				const badType = compileQuery(
					wrap(`${subj} matches /^abc$/i`),
					resolvedConfig,
					PINNED_REF_MS,
				);
				expect(badType.executable).toBe(false);
				expect(badType.diagnostics.map((d) => d.code)).toEqual([
					'ERROR_INVALID_OPERATOR_FOR_TYPE',
				]);
			}),
		);
	});

	it('satisfies Levenshtein metric axioms', async () => {
		const shortAsciiArb = fc.stringMatching(/^[a-z]{0,8}$/);
		await assertProperty(
			'search/compiler__levenshtein-metric-axioms',
			fc.property(shortAsciiArb, shortAsciiArb, shortAsciiArb, (a, b, c) => {
				expect(levenshteinDistance(a, a)).toBe(0);
				expect(levenshteinDistance(a, b) === 0).toBe(a === b);
				expect(levenshteinDistance(a, b)).toBe(levenshteinDistance(b, a));
				expect(levenshteinDistance(a, c)).toBeLessThanOrEqual(
					levenshteinDistance(a, b) + levenshteinDistance(b, c),
				);
			}),
		);
	});
});
