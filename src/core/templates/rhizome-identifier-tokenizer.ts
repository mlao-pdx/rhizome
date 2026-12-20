import { Tokenizer } from 'liquidjs';
import { isBareRelativeTemporalAtom } from './temporal-drop';

type LiquidIdentifierToken = ReturnType<Tokenizer['readIdentifier']>;
type IdentifierTokenConstructor = new (
	input: string,
	begin: number,
	end: number,
	file?: string,
) => LiquidIdentifierToken;

class IdentifierCtorCache {
	private ctor: IdentifierTokenConstructor | null = null;
	public resolve(
		originalReadIdentifier: (this: Tokenizer) => LiquidIdentifierToken,
	): IdentifierTokenConstructor {
		this.ctor ??= originalReadIdentifier.call(new Tokenizer('a'))
			.constructor as IdentifierTokenConstructor;
		return this.ctor;
	}
}

const identCtorCache = new IdentifierCtorCache();

export function hoistIdentifierTokenConstructor(
	originalReadIdentifier: (this: Tokenizer) => LiquidIdentifierToken,
): IdentifierTokenConstructor {
	return identCtorCache.resolve(originalReadIdentifier);
}

const AT_TEMPORAL_ANCHOR_PREFIX_RE =
	/^@(?:now|today|yesterday|tomorrow|(?:last|this|next)(?:day|week|month|quarter|year))(?:-|$)/i;
const AT_IDENT_START_RE = /^[a-zA-Z_]/;
const IDENT_WORD_CHAR_RE = /^[a-zA-Z0-9_-]/;

export function readRhizomeIdentifier(
	tokenizer: Tokenizer,
	originalReadIdentifier: (this: Tokenizer) => LiquidIdentifierToken,
): LiquidIdentifierToken {
	tokenizer.skipBlank();
	const begin = tokenizer.p;
	if (tokenizer.peek() === '@' && AT_IDENT_START_RE.test(tokenizer.peek(1))) {
		const IdentCtor = hoistIdentifierTokenConstructor(originalReadIdentifier);

		tokenizer.advance(2);
		while (!tokenizer.end() && IDENT_WORD_CHAR_RE.test(tokenizer.peek())) {
			tokenizer.advance(1);
		}
		const fullIdent = tokenizer.input.slice(begin, tokenizer.p);
		if (fullIdent === '@this') {
			const err = tokenizer.error(
				"Retired '@this' syntax; host-note references now use bare 'this'",
				begin,
			) as Error & { hint?: string };
			err.hint = "Use 'this' instead of '@this'.";
			throw err;
		}
		if (fullIdent === '@query') {
			const err = tokenizer.error(
				"Retired '@query' syntax; query results now use bare 'query'",
				begin,
			) as Error & { hint?: string };
			err.hint = "Use 'query.<name>' instead of '@query.<name>'.";
			throw err;
		}
		if (
			AT_TEMPORAL_ANCHOR_PREFIX_RE.test(fullIdent) &&
			!isBareRelativeTemporalAtom(fullIdent.slice(1))
		) {
			const hyphenIdx = fullIdent.indexOf('-');
			if (hyphenIdx !== -1 && /^-\d/.test(fullIdent.slice(hyphenIdx))) {
				const base = fullIdent.slice(0, hyphenIdx);
				const tail = fullIdent.slice(hyphenIdx + 1);
				const err = tokenizer.error(
					`Binary '-' requires surrounding spaces (got '${fullIdent}').`,
					begin,
				) as Error & { hint?: string };
				err.hint = `Surround binary '-' with spaces (e.g. '${base} - ${tail}').`;
				throw err;
			}
			throw tokenizer.error(`Invalid temporal anchor '${fullIdent}'.`, begin);
		}
		return new IdentCtor(tokenizer.input, begin, tokenizer.p, tokenizer.file);
	}
	return originalReadIdentifier.call(tokenizer);
}
