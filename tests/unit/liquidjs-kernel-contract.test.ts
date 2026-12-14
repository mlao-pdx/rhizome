import fs from 'node:fs';
import path from 'node:path';
import {
	Context,
	createTrie,
	Expression,
	Filter,
	Liquid,
	TokenKind,
	Tokenizer,
	TypeGuards,
} from 'liquidjs';
import { describe, expect, it } from 'vitest';
import {
	buildRhizomeTemplateContext,
	checkFilterRenderLimit,
	createInlineLiquidInstance,
	createRhizomeLiquidOperators,
	DurationLiteralToken,
	DurationOffsetDrop,
	type EvaluatedArgList,
	installBoundedTemplateRenderer,
	installRhizomeKernelPatches,
	isIteratorLike,
	IsoDateLiteralToken,
	isPromiseLike,
	markLazyFilter,
	markStructuredEagerFilter,
	type MutableRenderTimeLimiter,
	type ParsedArgList,
	pauseRenderLimit,
	TemporalDrop,
} from '../../src/core/templates';
import {
	EpistemicSpecToken,
	LEADING_DOT_PROPS_SENTINEL,
	RegexLiteralValueToken,
	SentinelPropertySubToken,
} from '../../src/core/templates/liquid-4vl-tokens';

type FluidHandler = ConstructorParameters<typeof Filter>[1];

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

describe('liquidjs@10.31.0 kernel-patch contract suite (M6)', () => {
	installRhizomeKernelPatches();

	it('pins exact runtime version "10.31.0" in package.json dependencies', () => {
		const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
			dependencies?: Record<string, string>;
		};
		expect(pkg.dependencies?.liquidjs).toBe('10.31.0');
	});

	it('preserves Tokenizer.prototype fields, methods, matchTrie, and token shapes', () => {
		const tok = new Tokenizer('a == b', createRhizomeLiquidOperators(), 'test.md');
		const internalTok = tok as Tokenizer & {
			readonly N: number;
			matchTrie(trie: unknown): number;
		};

		expect(internalTok.input).toBe('a == b');
		expect(internalTok.file).toBe('test.md');
		expect(internalTok.p).toBe(0);
		expect(internalTok.N).toBe(6);
		expect(typeof internalTok.matchTrie).toBe('function');
		expect(internalTok.matchTrie.length).toBeGreaterThanOrEqual(1);

		const sampleTrie = createTrie({ '==': true, contains: true });
		const trieTok = new Tokenizer('== x');
		expect(
			(trieTok as unknown as { matchTrie(t: unknown): number }).matchTrie(sampleTrie),
		).toBe(2);

		// OperatorToken & patched precedence table
		const expr = new Tokenizer('1 + 2 * 3 == 7 and not false or true').readExpression();
		const ops = expr.postfix.filter(TypeGuards.isOperatorToken) as unknown as Array<{
			operator: string;
			getPrecedence: () => number;
		}>;
		expect(ops.length).toBeGreaterThan(0);
		const precByOp = new Map(ops.map((o) => [o.operator, o.getPrecedence()]));
		expect(precByOp.get('*')).toBe(5);
		expect(precByOp.get('+')).toBe(4);
		expect(precByOp.get('==')).toBe(3);
		expect(precByOp.get('not')).toBe(2);
		expect(precByOp.get('and')).toBe(1);
		expect(precByOp.get('or')).toBe(0);

		// PropertyAccessToken & literalPath fast path (including SentinelPropertySubToken)
		const propVal = new Tokenizer('note.title').readValue();
		expect(propVal && TypeGuards.isPropertyAccessToken(propVal)).toBe(true);
		if (propVal && TypeGuards.isPropertyAccessToken(propVal)) {
			expect(propVal.variable).toBeUndefined();
			expect(Array.isArray(propVal.props)).toBe(true);
			expect(propVal.literalPath).toEqual(['note', 'title']);
		}

		const dotPropVal = new Tokenizer('.status').readValue();
		expect(dotPropVal && TypeGuards.isPropertyAccessToken(dotPropVal)).toBe(true);
		if (dotPropVal && TypeGuards.isPropertyAccessToken(dotPropVal)) {
			expect(dotPropVal.props[0]).toBeInstanceOf(SentinelPropertySubToken);
			expect(dotPropVal.literalPath).toEqual([LEADING_DOT_PROPS_SENTINEL, 'status']);
		}

		// FilteredValueToken & FilterToken shape
		const fv = new Tokenizer('x | slice: 0, 2').readFilteredValue();
		expect(TypeGuards.isFilteredValueToken(fv)).toBe(true);
		expect(fv.initial).toBeInstanceOf(Expression);
		expect(Array.isArray(fv.filters)).toBe(true);
		expect(fv.filters[0]?.name).toBe('slice');
		expect(Array.isArray(fv.filters[0]?.args)).toBe(true);
	});

	it('preserves Expression.prototype.evaluate and step synchronous non-iterator contracts', () => {
		const exprProto = Expression.prototype as unknown as {
			evaluate: (...args: unknown[]) => unknown;
			step: (...args: unknown[]) => unknown;
		};
		expect(typeof exprProto.evaluate).toBe('function');
		expect(exprProto.evaluate.length).toBeGreaterThanOrEqual(1);
		expect(typeof exprProto.step).toBe('function');
		expect(exprProto.step.length).toBeGreaterThanOrEqual(3);

		const scope = buildRhizomeTemplateContext(
			{ x: 10 },
			{ timeZone: 'UTC', referenceTimeMs: Date.UTC(2026, 9, 22, 12, 0, 0) },
		);
		const ctx = new Context(scope);

		for (const raw of [
			'x + 5 * 2',
			'[1, 2, 3]',
			'2026-10-22',
			'7d',
			'"alpha" matches /^a/i',
			'x is present',
		]) {
			const parsedExpr = new Tokenizer(raw, createRhizomeLiquidOperators()).readExpression();
			const res: unknown = parsedExpr.evaluate(ctx, false);
			expect(isIteratorLike(res), `Expected non-iterator for ${raw}`).toBe(false);
			expect(isPromiseLike(res), `Expected non-Promise for ${raw}`).toBe(false);
		}
	});

	it('preserves Filter.prototype.render across lazy, structured-eager (sync + async), and built-in filters', async () => {
		expect(typeof Filter.prototype.render).toBe('function');
		expect(Filter.prototype.render.length).toBe(2);

		const liquid = createInlineLiquidInstance();
		const lazyHandler = markLazyFilter(function (_val: unknown, parsedArgs: ParsedArgList) {
			return `lazy:${parsedArgs.positional.length}:${parsedArgs.named.length}`;
		});
		const eagerHandler = markStructuredEagerFilter(function (
			val: unknown,
			evaled: EvaluatedArgList,
		) {
			return `${String(val)}:${String(evaled.positional[0])}:${String(evaled.named.get('tag'))}`;
		});
		liquid.registerFilter('contract_lazy', lazyHandler as never);
		liquid.registerFilter('contract_eager', eagerHandler as never);

		const ctx = new Context({ prefix: 'P', tagVal: 'T' }, liquid.options);

		// 1. Lazy filter returns synchronously without iterator/Promise wrapper
		const lazyFv = new Tokenizer('1 | contract_lazy: a, k: 2').readFilteredValue();
		const lazyTok = lazyFv.filters[0];
		expect(lazyTok).toBeDefined();
		const lazyFilter = new Filter(lazyTok!, lazyHandler as FluidHandler, liquid);
		expect((lazyFilter as unknown as { token: unknown }).token).toBe(lazyTok);
		expect(lazyFilter.name).toBe('contract_lazy');
		const lazyRes: unknown = lazyFilter.render('in', ctx);
		expect(isIteratorLike(lazyRes)).toBe(false);
		expect(isPromiseLike(lazyRes)).toBe(false);
		expect(lazyRes).toBe('lazy:1:1');

		// 2. Structured-eager filter with sync args returns synchronously
		const eagerFv = new Tokenizer(
			'"base" | contract_eager: prefix, tag: tagVal',
		).readFilteredValue();
		const eagerFilter = new Filter(eagerFv.filters[0]!, eagerHandler as never, liquid);
		const eagerSyncRes: unknown = eagerFilter.render('base', ctx);
		expect(isIteratorLike(eagerSyncRes)).toBe(false);
		expect(isPromiseLike(eagerSyncRes)).toBe(false);
		expect(eagerSyncRes).toBe('base:P:T');

		// 3. Structured-eager filter with async Promise arg resumes cleanly via liquid.parseAndRender
		const asyncLiquid = new Liquid({
			operators: createRhizomeLiquidOperators(),
			ownPropertyOnly: true,
			groupedExpressions: true,
		});
		asyncLiquid.registerFilter('contract_eager', eagerHandler as never);
		const asyncOut: unknown = await asyncLiquid.parseAndRender(
			'{{ "base" | contract_eager: asyncPos, tag: asyncNamed }}',
			{
				asyncPos: Promise.resolve('AP'),
				asyncNamed: Promise.resolve('AN'),
			},
		);
		expect(asyncOut).toBe('base:AP:AN');

		// 4. Built-in delegation (`capitalize`) returns synchronously
		const builtinFv = new Tokenizer('"hello" | capitalize').readFilteredValue();
		const capitalizeEntry = (liquid.filters as Record<string, unknown>).capitalize;
		expect(capitalizeEntry).toBeDefined();
		const builtinFilter = new Filter(builtinFv.filters[0]!, capitalizeEntry as never, liquid);
		const builtinRes: unknown = builtinFilter.render('hello', ctx);
		expect(isIteratorLike(builtinRes)).toBe(false);
		expect(isPromiseLike(builtinRes)).toBe(false);
		expect(builtinRes).toBe('Hello');
	});

	it('preserves Context.prototype.findScope, readProperty, and internal Context state fields', () => {
		const proto = Context.prototype as unknown as {
			findScope?: (...args: unknown[]) => unknown;
			readProperty?: (...args: unknown[]) => unknown;
		};
		expect(typeof proto.findScope).toBe('function');
		expect(typeof proto.readProperty).toBe('function');

		const liquid = createInlineLiquidInstance();
		let capturedCtx: Record<string, unknown> | null = null;
		liquid.registerFilter('capture_ctx', function (this: { context: unknown }, v: unknown) {
			capturedCtx = this.context as Record<string, unknown>;
			return v;
		});

		const rootScope = buildRhizomeTemplateContext(
			{ '◊host': [{ file: { basename: 'Host' } }], notes: [{ file: { basename: 'N1' } }] },
			{ timeZone: 'UTC', referenceTimeMs: Date.UTC(2026, 9, 22, 12, 0, 0) },
		);
		const out: unknown = liquid.parseAndRenderSync(
			'{{ this.file.basename | capture_ctx }}',
			rootScope,
			{
				globals: rootScope,
				renderLimit: 5_000,
				memoryLimit: 32_000_000,
			},
		);
		expect(out).toBe('Host');
		expect(capturedCtx).not.toBeNull();

		const c = capturedCtx!;
		expect(Array.isArray(c.scopes)).toBe(true);
		expect(typeof c.environments).toBe('object');
		expect(typeof c.globals).toBe('object');
		expect(c.ownPropertyOnly).toBe(true);
		expect(typeof c.opts).toBe('object');
		expect(c.renderLimit && typeof c.renderLimit === 'object').toBe(true);
		expect(
			c.memoryLimit && typeof (c.memoryLimit as { use?: unknown }).use === 'function',
		).toBe(true);

		// Prototype-pollution guard and unshadowable @today lookup remain synchronous
		const readProp = proto.readProperty!.bind(c);
		for (const unsafe of ['__proto__', 'constructor', 'prototype']) {
			expect(readProp({ a: 1 }, unsafe)).toBeUndefined();
		}
		const scopeObj = proto.findScope!.call(c, '@today') as Record<string, unknown>;
		expect(isIteratorLike(scopeObj)).toBe(false);
		expect(scopeObj['@today']).toBeInstanceOf(TemporalDrop);
	});

	it('preserves custom TokenKind.FilteredValue .content fast paths and omits .content on IsoDateLiteralToken', () => {
		const scope = buildRhizomeTemplateContext(
			{},
			{ timeZone: 'America/New_York', referenceTimeMs: Date.UTC(2026, 9, 22, 12, 0, 0) },
		);
		const ctx = new Context(scope);

		const sentinel = new SentinelPropertySubToken('\0dot:props', false, '.x', 0, 1);
		expect(sentinel.kind).toBe(TokenKind.FilteredValue);
		expect(sentinel.content).toBe('\0dot:props');
		expect(sentinel.initial.evaluate(ctx, false)).toBe('\0dot:props');

		const epistemic = new EpistemicSpecToken('present', false, 'present', 0, 7);
		expect(epistemic.kind).toBe(TokenKind.FilteredValue);
		expect(epistemic.content).toEqual({ state: 'present', negated: false });
		expect(epistemic.initial.evaluate(ctx, false)).toBe(epistemic.content);

		const rx = /^abc/i;
		const regexTok = new RegexLiteralValueToken(rx, '/^abc/i', 0, 7);
		expect(regexTok.kind).toBe(TokenKind.FilteredValue);
		expect(regexTok.content).toBe(rx);
		expect(regexTok.initial.evaluate(ctx, false)).toBe(rx);

		const durDrop = new DurationOffsetDrop(7, 'd', '7d');
		const durTok = new DurationLiteralToken(durDrop, '7d', 0, 2);
		expect(durTok.kind).toBe(TokenKind.FilteredValue);
		expect(durTok.content).toBe(durDrop);
		expect(durTok.initial.evaluate(ctx, false)).toBe(durDrop);

		// IsoDateLiteralToken MUST NOT define `.content` so timezone-dependent evaluation runs per Context!
		const isoTok = new IsoDateLiteralToken('2026-10-22', '2026-10-22', 0, 10);
		expect(isoTok.kind).toBe(TokenKind.FilteredValue);
		expect('content' in isoTok).toBe(false);
		const nyDrop = isoTok.initial.evaluate(ctx, false);
		expect(nyDrop).toBeInstanceOf(TemporalDrop);

		const utcScope = buildRhizomeTemplateContext(
			{},
			{ timeZone: 'UTC', referenceTimeMs: Date.UTC(2026, 9, 22, 12, 0, 0) },
		);
		const utcDrop = isoTok.initial.evaluate(new Context(utcScope), false);
		expect(utcDrop).toBeInstanceOf(TemporalDrop);
		expect((nyDrop as TemporalDrop).start).not.toBe((utcDrop as TemporalDrop).start);
	});

	it('preserves TimeLimiter.check(now?) and renderer.renderTemplates compatibility', () => {
		const liquid = new Liquid({
			renderLimit: 5_000,
			memoryLimit: 32_000_000,
		});
		expect(typeof (liquid.renderer as { renderTemplates?: unknown }).renderTemplates).toBe(
			'function',
		);
		installBoundedTemplateRenderer(liquid);

		let capturedLimiter: (MutableRenderTimeLimiter & object) | null = null;
		liquid.registerFilter('inspect_limiter', function (this: { context: Context }, v: unknown) {
			const rl = (
				this.context as unknown as { renderLimit?: MutableRenderTimeLimiter & object }
			).renderLimit;
			capturedLimiter = rl ?? null;
			checkFilterRenderLimit(this);
			return v;
		});

		const rendered: unknown = liquid.parseAndRenderSync(
			'{{ "ok" | inspect_limiter }}',
			{},
			{
				renderLimit: 5_000,
			},
		);
		expect(rendered).toBe('ok');
		expect(capturedLimiter).not.toBeNull();
		const activeLimiter = capturedLimiter as unknown as MutableRenderTimeLimiter & object;
		expect(typeof activeLimiter.limit).toBe('number');
		expect(typeof activeLimiter.check).toBe('function');

		const beforeLimit = activeLimiter.limit;
		expect(typeof beforeLimit).toBe('number');
		const resume = pauseRenderLimit(activeLimiter);
		resume();
		expect(activeLimiter.limit!).toBeGreaterThanOrEqual(beforeLimit!);
		expect(() => activeLimiter.check?.(beforeLimit! + 100_000)).toThrow(/render limit/i);
	});
});
