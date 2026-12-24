import { evalQuotedToken, TypeGuards, type ValueToken } from 'liquidjs';
import { RegexLiteralValueToken } from './liquid-4vl-tokens';
import { VAULT_QUERY_MATCH_RESERVED_ROOT_KEYS } from './reducer-utils';
import { isArrayLiteralToken } from './rhizome-array-literal';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	type ParsedArgList,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import { unwrapLiquidValue } from './temporal-drop';

/**
 * Parsed positive section or block selector for `| content`.
 */
export type ParsedSectionSelector =
	| { readonly kind: 'whole' }
	| { readonly kind: 'heading'; readonly path: readonly string[] }
	| { readonly kind: 'block'; readonly id: string };

/**
 * Normalized, immutable 17-rule exclusion set evaluated for a `| content` invocation.
 */
export interface ParsedExcludeSet {
	readonly title: boolean;
	readonly headings: readonly (readonly string[])[];
	readonly blocks: ReadonlySet<string>;
	readonly blockids: boolean;
	readonly comments: boolean;
	readonly properties: boolean;
	readonly codeblocks: boolean;
	readonly codeLanguages: ReadonlySet<string>;
	readonly callouts: boolean;
	readonly calloutTypes: ReadonlySet<string>;
	readonly embeds: boolean;
	readonly links: boolean;
	readonly tags: boolean;
	readonly tasks: boolean;
	readonly footnotes: boolean;
	readonly tables: boolean;
	readonly regexes: readonly RegExp[];
}

export const EMPTY_EXCLUDE_SET: ParsedExcludeSet = Object.freeze({
	title: false,
	headings: Object.freeze([]),
	blocks: new Set<string>(),
	blockids: false,
	comments: false,
	properties: false,
	codeblocks: false,
	codeLanguages: new Set<string>(),
	callouts: false,
	calloutTypes: new Set<string>(),
	embeds: false,
	links: false,
	tags: false,
	tasks: false,
	footnotes: false,
	tables: false,
	regexes: Object.freeze([]),
});

const BLOCK_ID_TOKEN_RE = /^[A-Za-z0-9-]+$/;
const CONTENT_ALLOWED_NAMED_KEYS: ReadonlySet<string> = new Set(['exclude', 'transclude']);

function attachHint(err: Error, hint: string): Error {
	(err as Error & { hint?: string }).hint = hint;
	return err;
}

function pathsCollideOrPrefixOverlap(a: readonly string[], b: readonly string[]): boolean {
	const minLen = Math.min(a.length, b.length);
	for (let i = 0; i < minLen; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

/**
 * Parses a positive `<SectionExpr>` string (`"*"`, `"Heading"`, `"#Heading"`, `"#Parent#Child"`,
 * `"^block-id"`, or `"#^block-id"`), rejecting `"##+"` prefixes with a fix-it hint.
 */
export function parseSectionSelector(
	raw: string,
	createError: (message: string) => Error,
): ParsedSectionSelector {
	const trimmed = raw.trim();
	if (trimmed === '*') {
		return Object.freeze({ kind: 'whole' });
	}
	if (trimmed.length === 0) {
		throw attachHint(
			createError("Empty section selector '\"\"' in '| content'."),
			'Pass "*" for the whole body, "#<Heading>" (or "<Heading>") for a section, or "^<block-id>" for a block.',
		);
	}
	if (trimmed.startsWith('^') || trimmed.startsWith('#^')) {
		const id = (trimmed.startsWith('#^') ? trimmed.slice(2) : trimmed.slice(1)).trim();
		if (id.length === 0 || !BLOCK_ID_TOKEN_RE.test(id)) {
			throw attachHint(
				createError(`Invalid block selector '${raw}' in '| content'.`),
				"Specify a valid Obsidian block ID after '^' (letters, digits, and hyphens, e.g. '^summary-1').",
			);
		}
		return Object.freeze({ kind: 'block', id });
	}
	if (/^#{2,}/.test(trimmed) || trimmed.includes('##')) {
		const cleaned = trimmed.replace(/^#+/, '#').replace(/#{2,}/g, '#');
		throw attachHint(
			createError(
				`Invalid multi-'#' heading selector '${raw}' in '| content': heading matching is level-agnostic across H1–H6.`,
			),
			`Use a single '#' (or omit '#'), e.g. '${cleaned}'.`,
		);
	}
	const strippedLead = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
	const parts = strippedLead.split('#').map((s) => s.trim());
	if (parts.some((p) => p.length === 0)) {
		throw attachHint(
			createError(`Invalid heading selector '${raw}' in '| content'.`),
			'Provide a non-empty heading title (e.g. \'"Scene Prose"\' or \'"#Act 1#Scene 2"\').',
		);
	}
	return Object.freeze({ kind: 'heading', path: Object.freeze(parts) });
}

type BooleanExcludeFlag =
	| 'title'
	| 'blockids'
	| 'comments'
	| 'properties'
	| 'codeblocks'
	| 'callouts'
	| 'embeds'
	| 'links'
	| 'tags'
	| 'tasks'
	| 'footnotes'
	| 'tables';

const BOOLEAN_EXCLUDE_KEYWORDS: ReadonlySet<string> = new Set<BooleanExcludeFlag>([
	'title',
	'blockids',
	'comments',
	'properties',
	'codeblocks',
	'callouts',
	'embeds',
	'links',
	'tags',
	'tasks',
	'footnotes',
	'tables',
]);

interface MutableExcludeAcc extends Record<BooleanExcludeFlag, boolean> {
	headings: (readonly string[])[];
	blocks: Set<string>;
	codeLanguages: Set<string>;
	calloutTypes: Set<string>;
	regexes: RegExp[];
}

function applySingleExcludeRule(
	rawRule: unknown,
	acc: MutableExcludeAcc,
	createError: (message: string) => Error,
): void {
	const u = unwrapLiquidValue(rawRule);
	if (u instanceof RegExp) {
		const flags = u.flags.includes('g') ? u.flags : `${u.flags}g`;
		acc.regexes.push(new RegExp(u.source, flags));
		return;
	}
	if (typeof u !== 'string') {
		throw attachHint(
			createError(
				`Invalid 'exclude:' rule in '| content': expected a rule string or /regex/ literal.`,
			),
			'Pass a string rule (e.g. "title", "comments", "#Notes", "^id", "```js", "[!todo]") or /pattern/i.',
		);
	}
	const s = u.trim();
	if (BOOLEAN_EXCLUDE_KEYWORDS.has(s)) {
		acc[s as BooleanExcludeFlag] = true;
		return;
	}
	if (s.startsWith('#')) {
		if (/^#{2,}/.test(s) || s.includes('##')) {
			const cleaned = s.replace(/^#+/, '#').replace(/#{2,}/g, '#');
			throw attachHint(
				createError(
					`Invalid multi-'#' heading exclusion '${u}' in '| content': heading exclusions match H1–H6 level-agnostically.`,
				),
				`Use a single '#' prefix, e.g. '${cleaned}'.`,
			);
		}
		if (s.startsWith('#^')) {
			const id = s.slice(2).trim();
			if (id.length === 0 || !BLOCK_ID_TOKEN_RE.test(id)) {
				throw createError(`Invalid block exclusion '${u}' in '| content'.`);
			}
			acc.blocks.add(id.toLowerCase());
			return;
		}
		const parts = s
			.slice(1)
			.split('#')
			.map((p) => p.trim());
		if (parts.some((p) => p.length === 0)) {
			throw createError(
				`Empty heading name in 'exclude:' rule '${u}' in '| content' (use '#<Heading>').`,
			);
		}
		acc.headings.push(Object.freeze(parts));
		return;
	}
	if (s.startsWith('^')) {
		const id = s.slice(1).trim();
		if (id.length === 0 || !BLOCK_ID_TOKEN_RE.test(id)) {
			throw createError(
				`Invalid block exclusion '${u}' in '| content' (expected '^<block-id>').`,
			);
		}
		acc.blocks.add(id.toLowerCase());
		return;
	}
	if (s.startsWith('```')) {
		const lang = s.slice(3).trim().toLowerCase();
		if (lang.length === 0 || /\s/.test(lang)) {
			throw attachHint(
				createError(`Invalid code-language exclusion '${u}' in '| content'.`),
				'Use "codeblocks" for all code blocks or "```<lang>" (e.g. "```dataview") for one language.',
			);
		}
		acc.codeLanguages.add(lang);
		return;
	}
	if (s.startsWith('[!') && s.endsWith(']')) {
		const cType = s.slice(2, -1).trim().toLowerCase();
		if (cType.length === 0 || !/^[a-z0-9_-]+$/.test(cType)) {
			throw createError(
				`Invalid callout-type exclusion '${u}' in '| content' (expected '[!<type>]').`,
			);
		}
		acc.calloutTypes.add(cType);
		return;
	}
	throw attachHint(
		createError(`Unknown 'exclude:' rule '${u}' in '| content'.`),
		'Valid rules: "title", "#<Heading>", "^<block-id>", "blockids", "comments", "properties", "codeblocks", "```<lang>", "callouts", "[!<type>]", "embeds", "links", "tags", "tasks", "footnotes", "tables", or /regex/.',
	);
}

/**
 * Normalizes a runtime or static `exclude:` argument value (`null`, single rule, or array of rules).
 */
export function parseExcludeRulesValue(
	rawExclude: unknown,
	createError: (message: string) => Error,
): ParsedExcludeSet {
	const u = unwrapLiquidValue(rawExclude);
	if (u === null || u === undefined) {
		return EMPTY_EXCLUDE_SET;
	}
	const acc = {
		title: false,
		headings: [] as (readonly string[])[],
		blocks: new Set<string>(),
		blockids: false,
		comments: false,
		properties: false,
		codeblocks: false,
		codeLanguages: new Set<string>(),
		callouts: false,
		calloutTypes: new Set<string>(),
		embeds: false,
		links: false,
		tags: false,
		tasks: false,
		footnotes: false,
		tables: false,
		regexes: [] as RegExp[],
	};
	const items = Array.isArray(u) ? (u as readonly unknown[]) : [u];
	for (const item of items) {
		applySingleExcludeRule(item, acc, createError);
	}
	return Object.freeze({
		...acc,
		headings: Object.freeze(acc.headings),
		regexes: Object.freeze(acc.regexes),
	});
}

function validateStaticExcludeToken(
	tok: ValueToken,
	createError: (message: string) => Error,
): void {
	if (TypeGuards.isQuotedToken(tok)) {
		parseExcludeRulesValue(evalQuotedToken(tok), createError);
		return;
	}
	if (tok instanceof RegexLiteralValueToken) {
		return;
	}
	if (isArrayLiteralToken(tok)) {
		for (const el of tok.elements) {
			if (TypeGuards.isQuotedToken(el)) {
				parseExcludeRulesValue(evalQuotedToken(el), createError);
			} else if (
				TypeGuards.isNumberToken(el) ||
				TypeGuards.isLiteralToken(el) ||
				TypeGuards.isRangeToken(el)
			) {
				throw createError(
					`Invalid 'exclude:' element '${el.getText()}' in '| content': expected a rule string or /regex/ literal.`,
				);
			}
		}
		return;
	}
	if (TypeGuards.isNumberToken(tok) || TypeGuards.isRangeToken(tok)) {
		throw createError(
			`Invalid 'exclude:' value '${tok.getText()}' in '| content': expected a rule string, /regex/, or [...] array.`,
		);
	}
}

/**
 * Pass-1 validator for `| content [: <SectionExpr> [as <TargetPath>], ...] [, exclude: ..., transclude: ...]`.
 */
export function validateContentFilterArgs(
	args: ParsedArgList,
	_name: string,
	createError: (message: string) => Error,
): void {
	assertNoDirectionModifiers(args, "'| content'", createError);
	assertNoAsClauses(args, "'| content'", createError, {
		allowPositional: true,
		allowNamed: false,
	});
	for (const nam of args.named) {
		if (nam.key === 'heading') {
			throw attachHint(
				createError("Option 'heading:' is retired in '| content'."),
				'Pass section names positionally (e.g. \'| content: "Section"\') or exclude sections via \'exclude: ["#Section"]\'.',
			);
		}
		if (nam.key === 'language') {
			throw attachHint(
				createError("Option 'language:' is retired in '| content'."),
				'Exclude language-specific code blocks via \'exclude: ["```<lang>"]\' (or all code blocks via \'exclude: ["codeblocks"]\').',
			);
		}
	}
	assertAllowedNamedKeys(args, CONTENT_ALLOWED_NAMED_KEYS, "'| content'", createError);

	const withAsCount = args.positional.filter((p) => p.targetPath !== null).length;
	if (withAsCount > 0 && withAsCount !== args.positional.length) {
		throw attachHint(
			createError(
				"Cannot mix 'as <TargetPath>' and unnamed section arguments in '| content'.",
			),
			'Add \'as <TargetPath>\' to every positional section expression when enriching records (e.g. \'| content: "Scene" as prose, "Notes" as notes\').',
		);
	}

	const seenPaths: (readonly string[])[] = [];
	for (const pos of args.positional) {
		if (TypeGuards.isQuotedToken(pos.expr)) {
			parseSectionSelector(evalQuotedToken(pos.expr), createError);
		}
		if (pos.targetPath !== null) {
			const segs = pos.targetPath.segments;
			const rootKey = segs[0]!;
			if (VAULT_QUERY_MATCH_RESERVED_ROOT_KEYS.has(rootKey)) {
				throw attachHint(
					createError(
						`Cannot write '| content' enrichment to reserved note field '${rootKey}'.`,
					),
					`Choose a custom field name (e.g. 'as bodyText' or 'as excerpt') outside reserved note keys.`,
				);
			}
			for (const prev of seenPaths) {
				if (pathsCollideOrPrefixOverlap(prev, segs)) {
					throw createError(
						`Conflicting target path '${segs.join('.')}' in '| content'; give each section a distinct 'as <TargetPath>'.`,
					);
				}
			}
			seenPaths.push(segs);
		}
	}

	for (const nam of args.named) {
		if (nam.key === 'exclude') {
			validateStaticExcludeToken(nam.expr, createError);
		} else if (nam.key === 'transclude') {
			if (
				TypeGuards.isQuotedToken(nam.expr) ||
				TypeGuards.isNumberToken(nam.expr) ||
				TypeGuards.isRangeToken(nam.expr) ||
				nam.expr instanceof RegexLiteralValueToken ||
				isArrayLiteralToken(nam.expr)
			) {
				throw createError(
					`Option 'transclude:' in '| content' expects a boolean (true or false), got '${nam.rawExpr}'.`,
				);
			}
		}
	}
}

registerFilterPass1Validator('content', validateContentFilterArgs);
