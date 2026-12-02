import { EMPTY_FROZEN_ARRAY } from '../search/types';

/** Maximum raw outcome count allowed during classifier ingestion before normalization. */
export const MAX_CLASSIFIER_OUTCOMES = 32;

/** Single normalized `(key, contexts[])` entry emitted by {@link classify}. */
export interface ClassifiedEntry {
	readonly key: string;
	readonly contexts: readonly string[];
}

/** Structured failure codes defined by `docs/spec/Classifier Algebra.md`. */
export type ClassifierErrorReason =
	| 'control-character'
	| 'trailing-escape'
	| 'unmatched-paren'
	| 'too-many-outcomes'
	| 'empty-entries';

/** Result of standalone {@link classify} evaluation. */
export type ClassifyResult =
	| { readonly ok: true; readonly entries: readonly ClassifiedEntry[] }
	| { readonly ok: false; readonly reason: ClassifierErrorReason; readonly message: string };

/** Parsed classifier syntax tree shared with query/template selector compilation. */
export type ClassifierExpr =
	| { readonly type: 'word'; readonly text: string; readonly isWildcard: boolean }
	| { readonly type: 'concat'; readonly parts: readonly ClassifierExpr[] }
	| { readonly type: 'context'; readonly parts: readonly ClassifierExpr[] }
	| { readonly type: 'alt'; readonly parts: readonly ClassifierExpr[] };

/** Result of lexing and parsing a classifier string prior to outcome expansion. */
export type ClassifierParseResult =
	| { readonly ok: true; readonly ast: ClassifierExpr }
	| {
			readonly ok: false;
			readonly reason: 'control-character' | 'trailing-escape' | 'unmatched-paren';
			readonly message: string;
	  };

type LexToken =
	| { readonly kind: 'lparen' }
	| { readonly kind: 'rparen' }
	| { readonly kind: 'gt' }
	| { readonly kind: 'alt' }
	| { readonly kind: 'word'; readonly text: string; readonly isWildcard: boolean };

function containsControlChar(input: string): boolean {
	for (let i = 0; i < input.length; i++) {
		const code = input.charCodeAt(i);
		if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
			return true;
		}
	}
	return false;
}

function tokenizeClassifier(
	input: string,
	allowWildcard: boolean,
):
	| { readonly ok: true; readonly tokens: readonly LexToken[] }
	| { readonly ok: false; readonly reason: 'trailing-escape'; readonly message: string } {
	const tokens: LexToken[] = [];
	const len = input.length;
	let i = 0;

	while (i < len) {
		const ch = input[i]!;
		if (ch === '(') {
			tokens.push({ kind: 'lparen' });
			i++;
			continue;
		}
		if (ch === ')') {
			tokens.push({ kind: 'rparen' });
			i++;
			continue;
		}
		if (ch === '>') {
			tokens.push({ kind: 'gt' });
			i++;
			continue;
		}
		if (ch === '|') {
			tokens.push({ kind: 'alt' });
			i++;
			continue;
		}
		if (ch === '\\' && i + 1 < len && input[i + 1] === '|') {
			tokens.push({ kind: 'alt' });
			i += 2;
			continue;
		}

		const chars: string[] = [];
		const escaped: boolean[] = [];
		while (i < len) {
			const c = input[i]!;
			if (c === '(' || c === ')' || c === '>' || c === '|') {
				break;
			}
			if (c === '\\') {
				if (i + 1 >= len) {
					return {
						ok: false,
						reason: 'trailing-escape',
						message: 'Classifier cannot end with a trailing backslash.',
					};
				}
				if (input[i + 1] === '|') {
					break;
				}
				chars.push(input[i + 1]!);
				escaped.push(true);
				i += 2;
				continue;
			}
			chars.push(c);
			escaped.push(false);
			i++;
		}

		let start = 0;
		while (start < chars.length && chars[start] === ' ' && !escaped[start]) {
			start++;
		}
		let end = chars.length;
		while (end > start && chars[end - 1] === ' ' && !escaped[end - 1]) {
			end--;
		}

		const isWildcard =
			allowWildcard && end - start === 1 && chars[start] === '*' && !escaped[start];
		const text =
			start === 0 && end === chars.length ? chars.join('') : chars.slice(start, end).join('');
		tokens.push({ kind: 'word', text, isWildcard });
	}

	return { ok: true, tokens };
}

/**
 * Lexes and parses `input` into a {@link ClassifierExpr} AST according to
 * `docs/spec/Classifier Algebra.md` (§2–§3).
 */
export function parseClassifierAst(
	input: string,
	options?: { readonly allowWildcard?: boolean | undefined },
): ClassifierParseResult {
	if (containsControlChar(input)) {
		return {
			ok: false,
			reason: 'control-character',
			message: 'Classifier cannot contain Unicode control characters.',
		};
	}

	const lexed = tokenizeClassifier(input, options?.allowWildcard === true);
	if (!lexed.ok) {
		return lexed;
	}

	const tokens = lexed.tokens;
	let pos = 0;

	const parseAlt = (insideGroup: boolean): ClassifierParseResult => {
		const first = parseContext();
		if (!first.ok) return first;
		const parts: ClassifierExpr[] = [first.ast];

		while (pos < tokens.length && tokens[pos]!.kind === 'alt') {
			pos++;
			const next = parseContext();
			if (!next.ok) return next;
			parts.push(next.ast);
		}

		if (insideGroup) {
			if (pos >= tokens.length || tokens[pos]!.kind !== 'rparen') {
				return {
					ok: false,
					reason: 'unmatched-paren',
					message: 'Unmatched "(" in classifier.',
				};
			}
			pos++;
		} else if (pos < tokens.length) {
			return {
				ok: false,
				reason: 'unmatched-paren',
				message: 'Unmatched ")" in classifier.',
			};
		}

		return {
			ok: true,
			ast: parts.length === 1 ? parts[0]! : { type: 'alt', parts },
		};
	};

	const parseContext = (): ClassifierParseResult => {
		const first = parseConcat();
		if (!first.ok) return first;
		const parts: ClassifierExpr[] = [first.ast];

		while (pos < tokens.length && tokens[pos]!.kind === 'gt') {
			pos++;
			const next = parseConcat();
			if (!next.ok) return next;
			parts.push(next.ast);
		}

		return {
			ok: true,
			ast: parts.length === 1 ? parts[0]! : { type: 'context', parts },
		};
	};

	const parseConcat = (): ClassifierParseResult => {
		const parts: ClassifierExpr[] = [];
		while (pos < tokens.length) {
			const tok = tokens[pos]!;
			if (tok.kind === 'word') {
				pos++;
				parts.push({ type: 'word', text: tok.text, isWildcard: tok.isWildcard });
				continue;
			}
			if (tok.kind === 'lparen') {
				pos++;
				const group = parseAlt(true);
				if (!group.ok) return group;
				parts.push(group.ast);
				continue;
			}
			break;
		}
		if (parts.length === 0) {
			return { ok: true, ast: { type: 'word', text: '', isWildcard: false } };
		}
		return {
			ok: true,
			ast: parts.length === 1 ? parts[0]! : { type: 'concat', parts },
		};
	};

	return parseAlt(false);
}

function expandClassifierOutcomes(
	expr: ClassifierExpr,
	cap: number,
): readonly (readonly string[])[] | null {
	switch (expr.type) {
		case 'word':
			return [[expr.text]];
		case 'alt': {
			const out: (readonly string[])[] = [];
			for (let i = 0; i < expr.parts.length; i++) {
				const sub = expandClassifierOutcomes(expr.parts[i]!, cap);
				if (sub === null || out.length + sub.length > cap) {
					return null;
				}
				for (let j = 0; j < sub.length; j++) {
					out.push(sub[j]!);
				}
			}
			return out;
		}
		case 'context': {
			let acc = expandClassifierOutcomes(expr.parts[0]!, cap);
			if (acc === null) return null;
			for (let i = 1; i < expr.parts.length; i++) {
				const rhs = expandClassifierOutcomes(expr.parts[i]!, cap);
				if (rhs === null || acc.length * rhs.length > cap) {
					return null;
				}
				const next: (readonly string[])[] = [];
				for (let l = 0; l < acc.length; l++) {
					const leftNames = acc[l]!;
					for (let r = 0; r < rhs.length; r++) {
						next.push([...leftNames, ...rhs[r]!]);
					}
				}
				acc = next;
			}
			return acc;
		}
		case 'concat': {
			let acc = expandClassifierOutcomes(expr.parts[0]!, cap);
			if (acc === null) return null;
			for (let i = 1; i < expr.parts.length; i++) {
				const rhs = expandClassifierOutcomes(expr.parts[i]!, cap);
				if (rhs === null || acc.length * rhs.length > cap) {
					return null;
				}
				const next: (readonly string[])[] = [];
				for (let l = 0; l < acc.length; l++) {
					const leftNames = acc[l]!;
					const leftPrefix = leftNames.slice(0, -1);
					const leftLast = leftNames[leftNames.length - 1]!;
					for (let r = 0; r < rhs.length; r++) {
						const rightNames = rhs[r]!;
						const joined = leftLast + rightNames[0]!;
						next.push([...leftPrefix, joined, ...rightNames.slice(1)]);
					}
				}
				acc = next;
			}
			return acc;
		}
	}
}

/**
 * Evaluates a standalone classifier expression into an ordered, deduplicated list of
 * `(key, contexts[])` entries per `docs/spec/Classifier Algebra.md`.
 */
export function classify(input: string): ClassifyResult {
	const parsed = parseClassifierAst(input);
	if (!parsed.ok) {
		return parsed;
	}

	const rawOutcomes = expandClassifierOutcomes(parsed.ast, MAX_CLASSIFIER_OUTCOMES);
	if (rawOutcomes === null) {
		return {
			ok: false,
			reason: 'too-many-outcomes',
			message: `Classifier expands to more than ${MAX_CLASSIFIER_OUTCOMES} raw outcomes.`,
		};
	}

	const entries: ClassifiedEntry[] = [];
	const seenEntries = new Set<string>();

	for (let i = 0; i < rawOutcomes.length; i++) {
		const raw = rawOutcomes[i]!;
		let key: string | null = null;
		let seenContexts: Set<string> | null = null;
		let contextsBuf: string[] | null = null;

		for (let j = 0; j < raw.length; j++) {
			const name = raw[j]!;
			if (name === '') continue;
			if (key === null) {
				key = name;
			} else {
				if (seenContexts === null) {
					seenContexts = new Set<string>([name]);
					contextsBuf = [name];
				} else if (!seenContexts.has(name)) {
					seenContexts.add(name);
					contextsBuf!.push(name);
				}
			}
		}

		if (key === null) continue;

		// '\0' cannot occur in any name because `Cc` control characters were rejected upfront.
		const signature = contextsBuf === null ? key : `${key}\0${contextsBuf.join('\0')}`;
		if (seenEntries.has(signature)) continue;
		seenEntries.add(signature);

		entries.push({
			key,
			contexts: contextsBuf === null ? EMPTY_FROZEN_ARRAY : Object.freeze(contextsBuf),
		});
	}

	if (entries.length === 0) {
		return {
			ok: false,
			reason: 'empty-entries',
			message: 'Classifier produced zero non-empty entries.',
		};
	}

	return { ok: true, entries: Object.freeze(entries) };
}
