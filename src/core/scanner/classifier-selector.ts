import { parseClassifierAst, type ClassifierErrorReason, type ClassifierExpr } from './classifier';
import { buildClassifierDag } from './classifier-dag';

/** Failure reasons returned by {@link compileClassifierSelector}. */
export type ClassifierSelectorErrorReason = ClassifierErrorReason | 'leading-empty-key';

/** Single normalized segment inside a compiled selector (`*` wildcard or literal name). */
export type SelectorSegment =
	| { readonly wildcard: true; readonly text: '*' }
	| {
			readonly wildcard: false;
			readonly text: string;
			readonly keyLower: string;
			readonly contextLower: string;
	  };

/** Literal candidate property key referenced in the first slot of a selector. */
export interface SelectorLiteralKey {
	readonly rawKey: string;
	readonly lowerKey: string;
}

/** Compiled, immutable classifier selector supporting unbounded `>` / `|` DAG matching. */
export interface CompiledClassifierSelector {
	readonly rawSource: string;
	readonly normalizedSource: string;
	readonly hasWildcardKey: boolean;
	readonly literalKeys: readonly SelectorLiteralKey[];
	matches(occ: {
		readonly key: string;
		readonly rawKey?: string | undefined;
		readonly contexts: readonly string[];
	}): boolean;
}

/** Result of compiling a query or template `.(<Classifier>)` selector. */
export type ClassifierSelectorResult =
	| { readonly ok: true; readonly selector: CompiledClassifierSelector }
	| {
			readonly ok: false;
			readonly reason: ClassifierSelectorErrorReason;
			readonly message: string;
	  };

/**
 * Normalizes unescaped `\r`, `\n`, and `\t` runs inside a query/template `.(...)` selector
 * to single `' '` spaces while preserving backslash escape pairs verbatim.
 */
export function normalizeQueryWhitespace(raw: string): string {
	if (!/[\r\n\t]/.test(raw)) {
		return raw;
	}
	let out = '';
	let i = 0;
	while (i < raw.length) {
		const ch = raw[i]!;
		if (ch === '\\') {
			if (i + 1 < raw.length) {
				out += ch + raw[i + 1]!;
				i += 2;
			} else {
				out += ch;
				i++;
			}
			continue;
		}
		if (ch === '\r' || ch === '\n' || ch === '\t') {
			out += ' ';
			i++;
			while (i < raw.length && (raw[i] === '\r' || raw[i] === '\n' || raw[i] === '\t')) {
				i++;
			}
			continue;
		}
		out += ch;
		i++;
	}
	return out;
}

/**
 * Checks whether `occContexts` contains `pattern` as a case-insensitive ordered subsequence
 * where `{ wildcard: true }` slots match any single context entry.
 */
export function isOrderedContextSubsequence(
	occContexts: readonly string[],
	pattern: readonly SelectorSegment[],
): boolean {
	if (pattern.length === 0) return true;
	if (occContexts.length < pattern.length) return false;

	let pos = 0;
	for (let j = 0; j < pattern.length; j++) {
		const slot = pattern[j]!;
		if (pos >= occContexts.length) return false;
		if (slot.wildcard) {
			pos++;
			continue;
		}
		let matched = false;
		while (pos < occContexts.length) {
			if (occContexts[pos]!.toLowerCase() === slot.contextLower) {
				pos++;
				matched = true;
				break;
			}
			pos++;
		}
		if (!matched) return false;
	}
	return true;
}

function inspectLeadingEmpty(expr: ClassifierExpr): {
	readonly canBeSingleEmpty: boolean;
	readonly hasLeadingEmptyBeforeGt: boolean;
} {
	switch (expr.type) {
		case 'word':
			return {
				canBeSingleEmpty: expr.text === '' && !expr.isWildcard,
				hasLeadingEmptyBeforeGt: false,
			};
		case 'alt': {
			let canBeSingleEmpty = false;
			let hasLeadingEmptyBeforeGt = false;
			for (let i = 0; i < expr.parts.length; i++) {
				const sub = inspectLeadingEmpty(expr.parts[i]!);
				if (sub.canBeSingleEmpty) canBeSingleEmpty = true;
				if (sub.hasLeadingEmptyBeforeGt) hasLeadingEmptyBeforeGt = true;
			}
			return { canBeSingleEmpty, hasLeadingEmptyBeforeGt };
		}
		case 'context': {
			const first = inspectLeadingEmpty(expr.parts[0]!);
			return {
				canBeSingleEmpty: false,
				hasLeadingEmptyBeforeGt: first.canBeSingleEmpty || first.hasLeadingEmptyBeforeGt,
			};
		}
		case 'concat': {
			let acc = inspectLeadingEmpty(expr.parts[0]!);
			for (let i = 1; i < expr.parts.length; i++) {
				const rhs = inspectLeadingEmpty(expr.parts[i]!);
				acc = {
					canBeSingleEmpty: acc.canBeSingleEmpty && rhs.canBeSingleEmpty,
					hasLeadingEmptyBeforeGt:
						acc.hasLeadingEmptyBeforeGt ||
						(acc.canBeSingleEmpty && rhs.hasLeadingEmptyBeforeGt),
				};
			}
			return acc;
		}
	}
}

/**
 * Compiles a query or template `.(<Classifier>)` body into a {@link CompiledClassifierSelector}.
 */
export function compileClassifierSelector(rawInput: string): ClassifierSelectorResult {
	const normalizedSource = normalizeQueryWhitespace(rawInput);
	const parsed = parseClassifierAst(normalizedSource, { allowWildcard: true });
	if (!parsed.ok) {
		return parsed;
	}

	const leadingCheck = inspectLeadingEmpty(parsed.ast);
	if (leadingCheck.hasLeadingEmptyBeforeGt) {
		return {
			ok: false,
			reason: 'leading-empty-key',
			message:
				'Leading ">" has no property key; use "* > ..." to match any property key in that context.',
		};
	}

	const built = buildClassifierDag(parsed.ast);
	if (!built.ok) {
		return built;
	}

	const selector: CompiledClassifierSelector = Object.freeze<CompiledClassifierSelector>({
		rawSource: rawInput,
		normalizedSource,
		hasWildcardKey: built.dag.hasWildcardKey,
		literalKeys: built.dag.literalKeys,
		matches: (occ) => built.dag.matches(occ),
	});

	return { ok: true, selector };
}
