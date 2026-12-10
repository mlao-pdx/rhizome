import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	canonicalizeIconSize,
	evaluateInlineRhizomeExpression,
	extractInlineRhizomeExpression,
	normalizeLucideIconName,
	parseRhizomeTemplatePass1,
	renderRhizomeTemplate,
	wordsFilter,
	type IconPort,
	type TemplateRuntimeContext,
} from '../../src/core/templates';
import { assertProperty } from '../support/assertProperty';
import {
	arbChaoticSvgMarkup,
	arbInvalidOptionCase,
	arbNonEmptyIconString,
	arbOptionalValidColorInput,
	arbRawKnownIconInput,
	arbValidIconSize,
} from './arbitraries/icon-filter.arbitraries';

function makeHostWithProps(props: Readonly<Record<string, unknown>>): Record<string, unknown> {
	return {
		file: { path: 'Notes/P.md', name: 'P.md', basename: 'P', ext: 'md', folder: 'Notes' },
		properties: props,
	};
}

function makeCtx(isReactive: boolean, iconPort: IconPort): TemplateRuntimeContext {
	return {
		sourcePath: 'Notes/P.md',
		referenceTimeMs: 1_700_000_000_000,
		timeZone: 'UTC',
		isReactive,
		iconPort,
	};
}

function stripOuterBackticks(codeSpan: string): string {
	let ticks = 0;
	while (ticks < codeSpan.length && codeSpan[ticks] === '`') {
		ticks++;
	}
	return codeSpan.slice(ticks, codeSpan.length - ticks);
}

describe('icon-filter property suite', () => {
	it('icon-filter__reactive-html-single-line-pipe-free', () => {
		return assertProperty(
			'icon-filter__reactive-html-single-line-pipe-free',
			fc.property(
				arbNonEmptyIconString,
				arbChaoticSvgMarkup,
				arbValidIconSize,
				arbOptionalValidColorInput,
				(rawName, chaoticSvg, size, colorOpt) => {
					const port: IconPort = {
						resolveIconSvg: () => chaoticSvg,
					};
					const host = makeHostWithProps({
						n: rawName,
						s: size,
						c: colorOpt.raw,
					});
					const expr =
						colorOpt.raw !== null
							? 'this.properties.n | icon: size: this.properties.s, color: this.properties.c'
							: 'this.properties.n | icon: size: this.properties.s';
					const res = evaluateInlineRhizomeExpression(expr, host, makeCtx(true, port));
					expect(res.ok).toBe(true);
					if (!res.ok) return;

					expect(res.markdown).not.toMatch(/[\r\n|]/);
					expect(wordsFilter(res.markdown)).toEqual([]);
					expect(wordsFilter(`Alpha${res.markdown}Beta`)).toEqual(['Alpha', 'Beta']);
				},
			),
			{ numRuns: 200 },
		);
	});

	it('icon-filter__one-time-to-reactive-roundtrip-idempotence', () => {
		return assertProperty(
			'icon-filter__one-time-to-reactive-roundtrip-idempotence',
			fc.property(
				arbRawKnownIconInput,
				arbChaoticSvgMarkup,
				arbValidIconSize,
				arbOptionalValidColorInput,
				(nameCase, svg, size, colorOpt) => {
					const port: IconPort = {
						resolveIconSvg: (slug) =>
							slug === nameCase.expectedSlug || slug === 'circle-help' ? svg : null,
					};
					const host = makeHostWithProps({
						n: nameCase.raw,
						s: size,
						c: colorOpt.raw,
					});
					const expr =
						colorOpt.raw !== null
							? 'this.properties.n | icon: size: this.properties.s, color: this.properties.c'
							: 'this.properties.n | icon: size: this.properties.s';

					const oneTime = evaluateInlineRhizomeExpression(
						expr,
						host,
						makeCtx(false, port),
					);
					const directReactive = evaluateInlineRhizomeExpression(
						expr,
						host,
						makeCtx(true, port),
					);
					expect(oneTime.ok).toBe(true);
					expect(directReactive.ok).toBe(true);
					if (!oneTime.ok || !directReactive.ok) return;

					const rawInterior = stripOuterBackticks(oneTime.markdown);
					const extracted = extractInlineRhizomeExpression(rawInterior);
					expect(extracted).not.toBeNull();

					// Re-evaluating with null host proves emitted code span is 100% this-free!
					const secondOneTime = evaluateInlineRhizomeExpression(
						extracted!.expr,
						null,
						makeCtx(false, port),
					);
					const roundTripReactive = evaluateInlineRhizomeExpression(
						extracted!.expr,
						null,
						makeCtx(true, port),
					);
					expect(secondOneTime).toEqual(oneTime);
					expect(roundTripReactive).toEqual(directReactive);
				},
			),
			{ numRuns: 200 },
		);
	});

	it('icon-filter__size-float-canonicalization', () => {
		return assertProperty(
			'icon-filter__size-float-canonicalization',
			fc.property(arbValidIconSize, (size) => {
				const canon = canonicalizeIconSize(size);
				expect(canon).not.toBeNull();
				if (!canon) return;

				expect(canon.formatted).not.toMatch(/[eE]|^-0$/);
				expect(canon.halfFormatted).not.toMatch(/[eE]|^-0$/);
				const dotIdx = canon.formatted.indexOf('.');
				if (dotIdx !== -1) {
					const frac = canon.formatted.slice(dotIdx + 1);
					expect(frac.length).toBeGreaterThanOrEqual(1);
					expect(frac.length).toBeLessThanOrEqual(4);
					expect(frac.endsWith('0')).toBe(false);
				}

				const port: IconPort = { resolveIconSvg: () => '<svg/>' };
				const iconRes = evaluateInlineRhizomeExpression(
					'"star" | icon: size: this.properties.s',
					makeHostWithProps({ s: size }),
					makeCtx(true, port),
				);
				expect(iconRes.ok).toBe(true);
				if (!iconRes.ok) return;

				if (canon.numeric === 1) {
					expect(iconRes.markdown).not.toContain('style=');
				} else {
					expect(iconRes.markdown).toContain(`width: ${canon.formatted}em;`);
				}
			}),
			{ numRuns: 200 },
		);
	});

	it('icon-filter__pass1-vs-pass2-diagnostic-parity', () => {
		return assertProperty(
			'icon-filter__pass1-vs-pass2-diagnostic-parity',
			fc.asyncProperty(arbInvalidOptionCase, async (badCase) => {
				const staticTpl = `{{ "star" | icon: ${badCase.optionKey}: ${badCase.staticLiteral} }}`;
				const pass1 = parseRhizomeTemplatePass1(staticTpl);
				const pass1Errors = pass1.env.diagnostics.filter((d) => d.severity === 'error');
				expect(pass1Errors.length).toBeGreaterThan(0);

				const port: IconPort = { resolveIconSvg: () => '<svg class="lucide-star"/>' };
				const dynamicExpr = `"star" | icon: ${badCase.optionKey}: this.properties.bad`;
				const pass2 = evaluateInlineRhizomeExpression(
					dynamicExpr,
					makeHostWithProps({ bad: badCase.dynamicValue }),
					makeCtx(true, port),
				);
				expect(pass2.ok).toBe(true);
				if (!pass2.ok) return;
				expect(pass2.markdown).toContain('<span class="rhizome-icon"');
				expect(pass2.diagnostics?.some((d) => d.code === 'ICON_FALLBACK_WARNING')).toBe(
					true,
				);

				// Also verify full template Pass 2 records ICON_FALLBACK_WARNING without failing ok
				const fullRes = await renderRhizomeTemplate(`{{ ${dynamicExpr} }}`, {
					runQueries: async () => ({}),
					resolveHost: async () => makeHostWithProps({ bad: badCase.dynamicValue }),
					runtimeContext: makeCtx(true, port),
				});
				expect(fullRes.ok).toBe(true);
				expect(fullRes.diagnostics.some((d) => d.code === 'ICON_FALLBACK_WARNING')).toBe(
					true,
				);
			}),
			{ numRuns: 200 },
		);
	});

	it('icon-filter__name-normalization-idempotence', () => {
		return assertProperty(
			'icon-filter__name-normalization-idempotence',
			fc.property(fc.string({ maxLength: 40 }), (s) => {
				const once = normalizeLucideIconName(s);
				if (!once.startsWith('lucide-')) {
					expect(normalizeLucideIconName(once)).toBe(once);
				}
				if (s === 'lucide-') {
					expect(once).toBe('lucide-');
				}
			}),
			{ numRuns: 200 },
		);
	});
});
