import * as fc from 'fast-check';
import { ICON_ALL_COLOR_TOKENS, type IconColorToken } from '../../../src/core/templates';

const SAMPLE_LUCIDE_SLUGS: readonly string[] = Object.freeze([
	'alert-triangle',
	'arrow-up-right',
	'book-open',
	'calendar-days',
	'check-circle-2',
	'circle-help',
	'flame',
	'folder-git-2',
	'heart',
	'sparkles',
	'star',
	'zap',
]);

/** Generates canonical kebab-case Lucide icon slugs (`[a-z0-9]+(-[a-z0-9]+)*`). */
export const arbValidLucideSlug: fc.Arbitrary<string> = fc.oneof(
	fc.constantFrom(...SAMPLE_LUCIDE_SLUGS),
	fc
		.array(fc.stringMatching(/^[a-z0-9]{1,8}$/), { minLength: 1, maxLength: 3 })
		.map((parts) => parts.join('-')),
);

function arbStrFrom<T extends string>(
	chars: readonly [T, ...T[]],
	opts: { readonly minLength?: number; readonly maxLength?: number } = {},
): fc.Arbitrary<string> {
	return fc.array(fc.constantFrom(...chars), opts).map((a) => a.join(''));
}

/** Generates casing, whitespace, and optional `"lucide-"` prefix variants for a known slug. */
export const arbRawKnownIconInput: fc.Arbitrary<{
	readonly raw: string;
	readonly expectedSlug: string;
}> = fc
	.tuple(
		arbValidLucideSlug,
		fc.boolean(),
		arbStrFrom([' ', '\t'], { maxLength: 3 }),
		arbStrFrom([' ', '\t'], { maxLength: 3 }),
		fc.boolean(),
	)
	.map(([slug, addPrefix, leadWs, trailWs, mixCase]) => {
		const cased = mixCase
			? slug
					.split('')
					.map((ch, idx) => (idx % 2 === 0 ? ch.toUpperCase() : ch))
					.join('')
			: slug;
		const prefix = addPrefix ? (mixCase ? 'Lucide-' : 'lucide-') : '';
		return {
			raw: `${leadWs}${prefix}${cased}${trailWs}`,
			expectedSlug: slug,
		};
	});

/** Generates chaotic SVG strings (newlines, tabs, pipes, nested `<title>` words, stray `<span>` tags). */
export const arbChaoticSvgMarkup: fc.Arbitrary<string> = fc
	.tuple(
		arbStrFrom(['a', 'Z', '0', ' ', '\n', '\r\n', '\t', '|', '-', '/', '.'], {
			maxLength: 24,
		}),
		fc.boolean(),
		fc.boolean(),
	)
	.map(([noise, includeTitle, includeStraySpan]) => {
		const safeAttr = noise.replace(/["<>]/g, '');
		const title = includeTitle ? '<title>Hidden Icon Word</title>' : '';
		const stray = includeStraySpan ? '<span>inner</span>' : '';
		return `<svg xmlns="http://www.w3.org/2000/svg"\n data-n="${safeAttr}">${title}${stray}<path d="M0 0h24v24H0z"/></svg>`;
	});

/** Generates valid `(0, 10]` sizes including boundaries, tiny positives, near-1, and \>4-decimal floats. */
export const arbValidIconSize: fc.Arbitrary<number> = fc.oneof(
	fc.constantFrom(0.00001, 0.0001, 0.25, 0.5, 1, 1.00001, 0.99999, 1.25, 1.333333, 1.5, 2, 10),
	fc.double({ min: 1e-6, max: 10, noNaN: true, noDefaultInfinity: true }),
);

/** Generates optional color arguments across all 15 canonical tokens plus `"dimmed"` with casing/whitespace. */
export const arbOptionalValidColorInput: fc.Arbitrary<{
	readonly raw: string | null;
	readonly expectedToken: IconColorToken | null;
}> = fc.oneof(
	fc.constant({ raw: null, expectedToken: null }),
	fc
		.tuple(
			fc.constantFrom(...ICON_ALL_COLOR_TOKENS, 'dimmed' as const),
			fc.boolean(),
			arbStrFrom([' ', '\t'], { maxLength: 2 }),
		)
		.map(
			([tok, upper, ws]): {
				readonly raw: string;
				readonly expectedToken: IconColorToken;
			} => ({
				raw: `${ws}${upper ? tok.toUpperCase() : tok}${ws}`,
				expectedToken: tok === 'dimmed' ? 'muted' : tok,
			}),
		),
);

/** Generates non-empty arbitrary strings (including backticks, quotes, pipes, backslashes) for one-time round-trips. */
export const arbNonEmptyIconString: fc.Arbitrary<string> = fc.oneof(
	arbRawKnownIconInput.map((x) => x.raw),
	arbStrFrom(['a', 'b', '-', '`', '``', '"', "'", '\\', '|', ' ', 'L'], {
		minLength: 1,
		maxLength: 20,
	}).filter((s) => s.trim().length > 0),
);

export interface InvalidStaticAndDynamicCase {
	readonly optionKey: 'size' | 'color';
	readonly staticLiteral: string;
	readonly dynamicValue: unknown;
}

/** Generates invalid non-vacuous `size:` and `color:` literals that fail Pass 1 statically and warn in Pass 2 dynamically. */
export const arbInvalidOptionCase: fc.Arbitrary<InvalidStaticAndDynamicCase> = fc.oneof(
	fc.constantFrom(0, -0.0001, -1, -50, 10.0001, 11, 999).map((n) => ({
		optionKey: 'size' as const,
		staticLiteral: n < 0 ? `(${n})` : String(n),
		dynamicValue: n,
	})),
	fc.constantFrom('2px', 'large', 'NaN', '   ').map((s) => ({
		optionKey: 'size' as const,
		staticLiteral: JSON.stringify(s),
		dynamicValue: s,
	})),
	fc.boolean().map((b) => ({
		optionKey: 'size' as const,
		staticLiteral: String(b),
		dynamicValue: b,
	})),
	fc.constant({
		optionKey: 'size' as const,
		staticLiteral: '[1, 2]',
		dynamicValue: [1, 2],
	}),
	fc.constantFrom('#ff0000', '#000', 'rgb(255, 0, 0)', 'crimson', 'primary', '   ').map((s) => ({
		optionKey: 'color' as const,
		staticLiteral: JSON.stringify(s),
		dynamicValue: s,
	})),
	fc.constantFrom(0, 1, -5, 42).map((n) => ({
		optionKey: 'color' as const,
		staticLiteral: n < 0 ? `(${n})` : String(n),
		dynamicValue: n,
	})),
	fc.boolean().map((b) => ({
		optionKey: 'color' as const,
		staticLiteral: String(b),
		dynamicValue: b,
	})),
);
