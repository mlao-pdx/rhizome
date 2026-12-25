import { unwrapLiquidValue } from './temporal-drop';

export interface TypographyNbspRule {
	readonly kind: 'prefix' | 'suffix' | 'infix';
	readonly token: string;
	readonly compiledRe: RegExp;
	readonly replacement: string;
	readonly spaceFreeRaw?: string | undefined;
}

export interface TypographyNbspSpec {
	readonly includeDefaults: boolean;
	readonly customRules: readonly TypographyNbspRule[];
}

export const DEFAULT_NBSP_SPEC: TypographyNbspSpec = Object.freeze({
	includeDefaults: true,
	customRules: Object.freeze([]),
});

function escapeRegExp(literal: string): string {
	return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildCompiledNbspRule(
	kind: 'prefix' | 'suffix' | 'infix',
	trimmed: string,
	spaceFreeRaw?: string,
): TypographyNbspRule | null {
	if (kind === 'prefix') {
		return Object.freeze({
			kind,
			token: trimmed,
			compiledRe: new RegExp(
				`(^|[^\\p{L}\\p{N}_])(${escapeRegExp(trimmed)})[ \\t]+(?=[\\p{L}\\p{N}\\u201C\\u2018\\u00AB\\u201E])`,
				'gu',
			),
			replacement: '$1$2\u00A0',
			...(spaceFreeRaw !== undefined ? { spaceFreeRaw } : {}),
		});
	}
	if (kind === 'suffix') {
		return Object.freeze({
			kind,
			token: trimmed,
			compiledRe: new RegExp(
				`([\\p{L}\\p{N}.\\u201D\\u2019\\u00BB\\u201C])[ \\t]+(${escapeRegExp(trimmed)})(?![\\p{L}\\p{N}_])`,
				'gu',
			),
			replacement: '$1\u00A0$2',
		});
	}
	const words = trimmed.split(/\s+/).filter((w) => w.length > 0);
	if (words.length === 0) return null;
	const flexPattern = words.map(escapeRegExp).join('[ \\t\\u00A0]+');
	const glued = words.join('\u00A0');
	return Object.freeze({
		kind,
		token: trimmed,
		compiledRe: new RegExp(
			`([\\p{L}\\p{N}.\\u201D\\u2019\\u00BB\\u201C])[ \\t\\u00A0]+(?:${flexPattern})[ \\t\\u00A0]+(?=[\\p{L}\\p{N}\\u201C\\u2018\\u00AB\\u201E])`,
			'gu',
		),
		replacement: `$1\u00A0${glued}\u00A0`,
	});
}

export function parseNbspOption(
	raw: unknown,
):
	| { readonly ok: true; readonly value: TypographyNbspSpec }
	| { readonly ok: false; readonly reason: string } {
	const u = unwrapLiquidValue(raw);
	if (typeof u === 'boolean') {
		return {
			ok: true,
			value: u
				? DEFAULT_NBSP_SPEC
				: Object.freeze({ includeDefaults: false, customRules: Object.freeze([]) }),
		};
	}
	if (Array.isArray(u)) {
		let includeDefaults = false;
		const rules: TypographyNbspRule[] = [];
		for (const item of u) {
			const el = unwrapLiquidValue(item);
			if (el === true) includeDefaults = true;
			else if (el === false) continue;
			else if (typeof el === 'string') {
				const trimmed = el.trim();
				if (trimmed.length === 0) continue;
				const lead = /^[ \t]/.test(el);
				const trail = /[ \t]$/.test(el);
				const kind = lead && trail ? 'infix' : lead ? 'suffix' : 'prefix';
				const built = buildCompiledNbspRule(
					kind,
					trimmed,
					!lead && !trail ? el : undefined,
				);
				if (built) rules.push(built);
			} else {
				return {
					ok: false,
					reason: 'Expected true, false, or an array of strings (with optional leading true).',
				};
			}
		}
		return {
			ok: true,
			value: Object.freeze({ includeDefaults, customRules: Object.freeze(rules) }),
		};
	}
	return {
		ok: false,
		reason: 'Expected true, false, or an array of strings such as [true, "Ser ", " II", " of "].',
	};
}

const BUILTIN_TITLES_RE =
	/\b(Mr|Mrs|Ms|Mx|Dr|Prof|Rev|Fr|St|Sr|Jr|Hon|Gov|Sen|Rep|Gen|Col|Maj|Capt|Lt|Sgt|Cpl|Pvt)\.[ \t]+(?=\p{Lu})/gu;
const BUILTIN_INITIALS_RE = /\b([A-Z]\.)[ \t]+(?=[A-Z]\.|\p{Lu}\p{L})/gu;
const BUILTIN_DESIGNATORS_RE =
	/\b(Chapter|Ch\.|Part|Book|Act|Scene|Vol\.|No\.|Fig\.|Table|Sec\.|pp?\.)[ \t]+(?=\d|\b[IVXLCDM]+\b)/gu;
const BUILTIN_SECTION_SIGN_RE = /\u00A7[ \t]+(?=\d)/g;
const BUILTIN_UNITS_RE =
	/(^|[^\w-])(\d+(?:[.,]\d+)?)[ \t]+(a\.m\.|p\.m\.|A\.D\.|B\.C\.|in\.|(?:AM|PM|BCE|CE|BC|km|cm|mm|mi|ft|yd|kg|mg|lb|oz|mL|hr|min|sec|m|g|L)\b|%)/gu;

function applyNbspToLine(line: string, nbsp: TypographyNbspSpec): string {
	if (/^[ \t]{0,3}#{1,6}[ \t]/.test(line)) return line;
	let s = line;
	if (nbsp.includeDefaults) {
		s = s.replace(BUILTIN_INITIALS_RE, '$1\u00A0');
		s = s.replace(BUILTIN_TITLES_RE, '$1.\u00A0');
		s = s.replace(BUILTIN_DESIGNATORS_RE, '$1\u00A0');
		s = s.replace(BUILTIN_SECTION_SIGN_RE, '\u00A7\u00A0');
		s = s.replace(BUILTIN_UNITS_RE, '$1$2\u00A0$3');
	}
	for (const rule of nbsp.customRules) {
		s = s.replace(rule.compiledRe, rule.replacement);
	}
	return s;
}

export function applyNbspGlue(text: string, nbsp: TypographyNbspSpec): string {
	return text
		.split('\n')
		.map((line) => applyNbspToLine(line, nbsp))
		.join('\n');
}
