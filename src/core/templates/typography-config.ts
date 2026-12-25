import { markSensitive } from '@ports/logger-port';
import { readSystemDomainConfig, type SystemDomainSchemaMap } from './export-path-schema';
import type { EvaluatedArgList } from './rhizome-arg-parser';
import { recordTemplateRuntimeDiagnostic, type TemplateTargetState } from './template-target-state';
import { unwrapLiquidValue } from './temporal-drop';
import {
	DEFAULT_NBSP_SPEC,
	parseNbspOption,
	type TypographyNbspRule,
	type TypographyNbspSpec,
} from './typography-nbsp';

export { DEFAULT_NBSP_SPEC, parseNbspOption, type TypographyNbspRule, type TypographyNbspSpec };

export interface TypographyQuotesSpec {
	readonly mode: 'curly' | 'straight' | 'none';
	readonly presetName: string;
	readonly outerOpen: string;
	readonly outerClose: string;
	readonly innerOpen: string;
	readonly innerClose: string;
	readonly outerInnerPad: string;
}

export type TypographyEllipsisMode = 'cmos' | 'unicode' | 'ascii' | 'none';
export type TypographyDashesMode = 'cmos' | 'spaced-em' | 'endash' | 'none';

export interface ResolvedTypographyConfig {
	readonly quotes: TypographyQuotesSpec;
	readonly ellipsis: TypographyEllipsisMode;
	readonly dashes: TypographyDashesMode;
	readonly nbsp: TypographyNbspSpec;
	readonly hairspace: boolean;
	readonly markdown: boolean;
}

function qp(
	presetName: string,
	mode: 'curly' | 'straight' | 'none',
	outerOpen: string,
	outerClose: string,
	innerOpen: string,
	innerClose: string,
	outerInnerPad = '',
): TypographyQuotesSpec {
	return Object.freeze({
		mode,
		presetName,
		outerOpen,
		outerClose,
		innerOpen,
		innerClose,
		outerInnerPad,
	});
}

export const QUOTES_PRESETS: Readonly<Record<string, TypographyQuotesSpec>> = Object.freeze({
	double: qp('double', 'curly', '\u201C', '\u201D', '\u2018', '\u2019'),
	single: qp('single', 'curly', '\u2018', '\u2019', '\u201C', '\u201D'),
	guillemets: qp('guillemets', 'curly', '\u00AB', '\u00BB', '\u201C', '\u201D', '\u202F'),
	german: qp('german', 'curly', '\u201E', '\u201C', '\u201A', '\u2018'),
	straight: qp('straight', 'straight', '"', '"', "'", "'"),
	none: qp('none', 'none', '"', '"', "'", "'"),
});

const DEFAULT_TYPOGRAPHY_CONFIG: ResolvedTypographyConfig = Object.freeze({
	quotes: QUOTES_PRESETS['double']!,
	ellipsis: 'cmos',
	dashes: 'cmos',
	nbsp: DEFAULT_NBSP_SPEC,
	hairspace: false,
	markdown: true,
});

function parseQuotesOption(
	raw: unknown,
):
	| { readonly ok: true; readonly value: TypographyQuotesSpec }
	| { readonly ok: false; readonly reason: string } {
	const u = unwrapLiquidValue(raw);
	if (u === false) return { ok: true, value: QUOTES_PRESETS['straight']! };
	if (typeof u === 'string') {
		const norm = u.trim().toLowerCase();
		const key = norm === 'curly' ? 'double' : norm;
		const hit = Object.prototype.hasOwnProperty.call(QUOTES_PRESETS, key)
			? QUOTES_PRESETS[key]
			: undefined;
		if (hit) return { ok: true, value: hit };
		return {
			ok: false,
			reason: `Expected "double" ("curly"), "single", "guillemets", "german", "straight", "none", false, or a 4-string array, got "${u}".`,
		};
	}
	if (
		Array.isArray(u) &&
		u.length === 4 &&
		u.every((x) => typeof x === 'string' && x.length > 0)
	) {
		const [o1, c1, o2, c2] = u as [string, string, string, string];
		return {
			ok: true,
			value: Object.freeze({
				mode: 'curly',
				presetName: 'custom',
				outerOpen: o1,
				outerClose: c1,
				innerOpen: o2,
				innerClose: c2,
				outerInnerPad: '',
			}),
		};
	}
	return {
		ok: false,
		reason: 'Expected "double", "single", "guillemets", "german", "straight", "none", false, or a 4-string array.',
	};
}

function parseEllipsisOption(
	raw: unknown,
):
	| { readonly ok: true; readonly value: TypographyEllipsisMode }
	| { readonly ok: false; readonly reason: string } {
	const u = unwrapLiquidValue(raw);
	if (u === false) return { ok: true, value: 'none' };
	if (typeof u === 'string') {
		const norm = u.trim().toLowerCase();
		if (norm === 'cmos' || norm === 'unicode' || norm === 'ascii' || norm === 'none') {
			return { ok: true, value: norm };
		}
		if (norm === 'compact') return { ok: true, value: 'unicode' };
	}
	return {
		ok: false,
		reason: 'Expected "cmos", "unicode" ("compact"), "ascii", "none", or false.',
	};
}

function parseDashesOption(
	raw: unknown,
):
	| { readonly ok: true; readonly value: TypographyDashesMode }
	| { readonly ok: false; readonly reason: string } {
	const u = unwrapLiquidValue(raw);
	if (u === false) return { ok: true, value: 'none' };
	if (typeof u === 'string') {
		const norm = u.trim().toLowerCase();
		if (norm === 'cmos' || norm === 'spaced-em' || norm === 'endash' || norm === 'none') {
			return { ok: true, value: norm };
		}
		if (norm === 'spaced') return { ok: true, value: 'spaced-em' };
	}
	return {
		ok: false,
		reason: 'Expected "cmos", "spaced-em" ("spaced"), "endash", "none", or false.',
	};
}

function parseBoolOption(
	defaultVal: boolean,
): (
	raw: unknown,
) =>
	| { readonly ok: true; readonly value: boolean }
	| { readonly ok: false; readonly reason: string } {
	return (raw: unknown) => {
		const u = unwrapLiquidValue(raw);
		if (typeof u === 'boolean') return { ok: true, value: u };
		return {
			ok: false,
			reason: `Expected boolean true or false (default ${String(defaultVal)}).`,
		};
	};
}

export const TYPOGRAPHY_SYSTEM_SCHEMA: SystemDomainSchemaMap<{
	quotes: TypographyQuotesSpec;
	ellipsis: TypographyEllipsisMode;
	dashes: TypographyDashesMode;
	nbsp: TypographyNbspSpec;
	hairspace: boolean;
	markdown: boolean;
}> = {
	quotes: { defaultValue: DEFAULT_TYPOGRAPHY_CONFIG.quotes, validate: parseQuotesOption },
	ellipsis: { defaultValue: DEFAULT_TYPOGRAPHY_CONFIG.ellipsis, validate: parseEllipsisOption },
	dashes: { defaultValue: DEFAULT_TYPOGRAPHY_CONFIG.dashes, validate: parseDashesOption },
	nbsp: { defaultValue: DEFAULT_TYPOGRAPHY_CONFIG.nbsp, validate: parseNbspOption },
	hairspace: { defaultValue: false, validate: parseBoolOption(false) },
	markdown: { defaultValue: true, validate: parseBoolOption(true) },
};

const loggedTypographyFallbacks = new WeakMap<TemplateTargetState, Set<string>>();

function logTypographyFallbackOnce(
	state: TemplateTargetState | null,
	keyLabel: string,
	reason: string,
): void {
	if (!state) return;
	let seen = loggedTypographyFallbacks.get(state);
	if (!seen) {
		seen = new Set<string>();
		loggedTypographyFallbacks.set(state, seen);
	}
	const dedupe = `${keyLabel}\u0000${reason}`;
	if (seen.has(dedupe)) return;
	seen.add(dedupe);
	state.logger?.log(
		'warn',
		`Invalid typography setting ${markSensitive(keyLabel)} (${markSensitive(reason)}); falling back to CMoS default.`,
		{
			source: 'template.typography',
			...(state.sourcePath.length > 0 ? { notePath: markSensitive(state.sourcePath) } : {}),
		},
	);
}

export function resolveTypographyConfig(
	state: TemplateTargetState | null,
	args: EvaluatedArgList,
): ResolvedTypographyConfig {
	const atImport = state?.rootRecord['@import'] as Readonly<Record<string, unknown>> | undefined;
	const rhizomeTree =
		atImport && typeof atImport === 'object'
			? (atImport['rhizome'] as Readonly<Record<string, unknown>> | undefined)
			: undefined;
	const typoTree =
		rhizomeTree && typeof rhizomeTree === 'object'
			? (rhizomeTree['typography'] as Readonly<Record<string, unknown>> | undefined)
			: undefined;

	const base = readSystemDomainConfig('typography', typoTree, TYPOGRAPHY_SYSTEM_SCHEMA, (w) => {
		logTypographyFallbackOnce(state, w.canonicalPath, w.reason);
	});

	let { quotes, ellipsis, dashes, nbsp, hairspace, markdown } = base;
	if (args.named.has('quotes')) {
		const r = parseQuotesOption(args.named.get('quotes'));
		if (r.ok) quotes = r.value;
		else logTypographyFallbackOnce(state, 'quotes:', r.reason);
	}
	if (args.named.has('ellipsis')) {
		const r = parseEllipsisOption(args.named.get('ellipsis'));
		if (r.ok) ellipsis = r.value;
		else logTypographyFallbackOnce(state, 'ellipsis:', r.reason);
	}
	if (args.named.has('dashes')) {
		const r = parseDashesOption(args.named.get('dashes'));
		if (r.ok) dashes = r.value;
		else logTypographyFallbackOnce(state, 'dashes:', r.reason);
	}
	if (args.named.has('nbsp')) {
		const r = parseNbspOption(args.named.get('nbsp'));
		if (r.ok) nbsp = r.value;
		else logTypographyFallbackOnce(state, 'nbsp:', r.reason);
	}
	if (args.named.has('hairspace')) {
		const r = parseBoolOption(false)(args.named.get('hairspace'));
		if (r.ok) hairspace = r.value;
		else logTypographyFallbackOnce(state, 'hairspace:', r.reason);
	}
	if (args.named.has('markdown')) {
		const r = parseBoolOption(true)(args.named.get('markdown'));
		if (r.ok) markdown = r.value;
		else logTypographyFallbackOnce(state, 'markdown:', r.reason);
	}

	for (const rule of nbsp.customRules) {
		if (rule.spaceFreeRaw !== undefined) {
			recordTemplateRuntimeDiagnostic(state, {
				code: 'TYPOGRAPHY_NBSP_HINT',
				severity: 'warning',
				issue: `Custom nbsp token "${rule.spaceFreeRaw}" has no leading or trailing space; treated as prefix "${rule.token} ".`,
				hint: 'Write a trailing space for prefixes ("Ser "), a leading space for suffixes (" II"), or spaces on both sides (" of ").',
				span: null,
			});
		}
	}

	return Object.freeze({ quotes, ellipsis, dashes, nbsp, hairspace, markdown });
}
