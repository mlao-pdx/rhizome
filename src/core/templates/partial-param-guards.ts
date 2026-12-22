import type { ValueToken } from 'liquidjs';
import { addUniquePath, createUniquePathBag, NON_PARAM_ROOTS } from './partial-param-ast-reads';

function stripBalancedOuterParens(input: string): string {
	let s = input.trim();
	while (s.length >= 2 && s.startsWith('(') && s.endsWith(')')) {
		let depth = 0;
		let quote: string | null = null;
		let balancedAll = true;
		for (let i = 0; i < s.length; i++) {
			const ch = s[i]!;
			if (quote !== null) {
				if (ch === '\\') i++;
				else if (ch === quote) quote = null;
				continue;
			}
			if (ch === '"' || ch === "'") quote = ch;
			else if (ch === '(') depth++;
			else if (ch === ')') {
				depth--;
				if (depth === 0 && i < s.length - 1) {
					balancedAll = false;
					break;
				}
			}
		}
		if (!balancedAll || depth !== 0) break;
		s = s.slice(1, -1).trim();
	}
	return s;
}

/** Linear O(N) top-level logical splitter (`and` / `or`) with zero regex backtracking. */
function splitTopLevelLogicalClauses(input: string): {
	readonly hasTopLevelOr: boolean;
	readonly andClauses: readonly string[];
} {
	let quote: string | null = null;
	let inTilde = false;
	let parenDepth = 0;
	let bracketDepth = 0;
	const clauses: string[] = [];
	let start = 0;
	const isWs = (ch: string | undefined): boolean =>
		ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';

	for (let i = 0; i < input.length; i++) {
		const ch = input[i]!;
		if (quote !== null) {
			if (ch === '\\') i++;
			else if (ch === quote) quote = null;
			continue;
		}
		if (inTilde) {
			if (ch === '~') inTilde = false;
			continue;
		}
		if (ch === '"' || ch === "'") quote = ch;
		else if (ch === '~') inTilde = true;
		else if (ch === '(') parenDepth++;
		else if (ch === ')' && parenDepth > 0) parenDepth--;
		else if (ch === '[') bracketDepth++;
		else if (ch === ']' && bracketDepth > 0) bracketDepth--;
		else if (parenDepth === 0 && bracketDepth === 0 && i > 0 && isWs(input[i - 1])) {
			const tail3 = input.slice(i, i + 3).toLowerCase();
			if (tail3 === 'and' && (isWs(input[i + 3]) || input[i + 3] === '(')) {
				clauses.push(input.slice(start, i).trim());
				i += 2;
				start = i + 1;
				continue;
			}
			const tail2 = input.slice(i, i + 2).toLowerCase();
			if (tail2 === 'or' && (isWs(input[i + 2]) || input[i + 2] === '(')) {
				return { hasTopLevelOr: true, andClauses: [input] };
			}
		}
	}
	clauses.push(input.slice(start).trim());
	return { hasTopLevelOr: false, andClauses: clauses.filter((c) => c.length > 0) };
}

const DOTTED_GUARD_PATH_RE = /^[a-zA-Z_][a-zA-Z0-9_-]*(?:\.[a-zA-Z_][a-zA-Z0-9_-]*)*$/;
const POSITIVE_PRESENCE_RE =
	/^([a-zA-Z_][a-zA-Z0-9_.-]*)\s*(?:!=\s*(?:null|nil|blank|empty)|is\s+not\s+(?:null|missing|empty)|is\s+present)$/i;
const NEGATIVE_PRESENCE_RE =
	/^([a-zA-Z_][a-zA-Z0-9_.-]*)\s*(?:==\s*(?:null|nil|blank|empty)|is\s+(?:null|missing|empty))$/i;

function extractConditionGuardPathsFromText(rawInput: string): {
	readonly whenTrue: ReadonlyArray<readonly string[]>;
	readonly whenFalse: ReadonlyArray<readonly string[]>;
} {
	const raw = stripBalancedOuterParens(rawInput);
	if (raw.length === 0) return { whenTrue: [], whenFalse: [] };

	const split = splitTopLevelLogicalClauses(raw);
	if (split.hasTopLevelOr) return { whenTrue: [], whenFalse: [] };

	if (split.andClauses.length > 1) {
		const bag = createUniquePathBag();
		for (const clause of split.andClauses) {
			const sub = extractConditionGuardPathsFromText(clause);
			for (const p of sub.whenTrue) addUniquePath(bag, p);
		}
		return { whenTrue: bag.list, whenFalse: [] };
	}

	const single = stripBalancedOuterParens(split.andClauses[0] ?? '');
	if (/^not(?:\s+|\()/i.test(single)) {
		const inner = extractConditionGuardPathsFromText(single.slice(3));
		return { whenTrue: inner.whenFalse, whenFalse: inner.whenTrue };
	}

	const posMatch = POSITIVE_PRESENCE_RE.exec(single);
	if (posMatch?.[1]) {
		const segs = posMatch[1].split('.');
		if (!NON_PARAM_ROOTS.has(segs[0]!)) {
			return { whenTrue: [Object.freeze(segs)], whenFalse: [] };
		}
	}

	const negMatch = NEGATIVE_PRESENCE_RE.exec(single);
	if (negMatch?.[1]) {
		const segs = negMatch[1].split('.');
		if (!NON_PARAM_ROOTS.has(segs[0]!)) {
			return { whenTrue: [], whenFalse: [Object.freeze(segs)] };
		}
	}

	if (DOTTED_GUARD_PATH_RE.test(single)) {
		const segs = single.split('.');
		if (!NON_PARAM_ROOTS.has(segs[0]!)) {
			return { whenTrue: [Object.freeze(segs)], whenFalse: [] };
		}
	}

	return { whenTrue: [], whenFalse: [] };
}

export function extractConditionGuardPaths(condTok: ValueToken): {
	readonly whenTrue: ReadonlyArray<readonly string[]>;
	readonly whenFalse: ReadonlyArray<readonly string[]>;
} {
	return extractConditionGuardPathsFromText(condTok.getText());
}
