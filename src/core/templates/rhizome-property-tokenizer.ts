import { compileClassifierSelector } from '@core/scanner';
import { lookupFileToProseFieldHint, scanBalancedParenSegment } from '@core/search';
import type { Tokenizer, ValueToken } from 'liquidjs';
import {
	LEADING_DOT_ITEM_SENTINEL,
	LEADING_DOT_PROPS_SENTINEL,
	registerCompiledTemplateSelector,
	SentinelPropertySubToken,
} from './liquid-4vl-tokens';

type LiquidIdentifierToken = ReturnType<Tokenizer['readIdentifier']>;

function extractPropertyTokenSegmentName(tok: ValueToken | LiquidIdentifierToken): string {
	if (tok instanceof SentinelPropertySubToken) return tok.sentinelKey;
	const raw = tok.getText().trim();
	if (
		raw.length >= 2 &&
		((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'")))
	) {
		return raw.slice(1, -1);
	}
	return raw;
}

function assertNoRetiredFileOrderSegment(
	tokenizer: Tokenizer,
	props: ReadonlyArray<ValueToken | LiquidIdentifierToken>,
): void {
	if (props.length < 2) return;
	const segs = props.map(extractPropertyTokenSegmentName);
	const root = segs[0]!;
	if (
		root === '@import' ||
		root === '@export' ||
		root === LEADING_DOT_PROPS_SENTINEL ||
		root === LEADING_DOT_ITEM_SENTINEL
	) {
		return;
	}
	for (let i = 0; i < segs.length - 1; i++) {
		if (segs[i]!.toLowerCase() === 'properties') return;
		if (segs[i]!.toLowerCase() === 'file') {
			const nextLower = segs[i + 1]!.toLowerCase();
			if (nextLower === 'order') {
				const err = tokenizer.error(
					"Unknown file metadata field 'file.order'",
					props[i]!.begin,
				) as Error & { hint?: string };
				err.hint = "Use 'file.nnOrder' instead of 'file.order'.";
				throw err;
			}
			const proseRedirect = lookupFileToProseFieldHint(nextLower);
			if (proseRedirect) {
				const err = tokenizer.error(
					`Unknown file metadata field 'file.${segs[i + 1]!}'`,
					props[i]!.begin,
				) as Error & { hint?: string };
				err.hint = `Use 'prose.${proseRedirect}' instead of 'file.${segs[i + 1]!}'.`;
				throw err;
			}
		}
	}
}

function readClassifierSegmentSubToken(
	tokenizer: Tokenizer,
	dotPos: number,
): SentinelPropertySubToken {
	const group = scanBalancedParenSegment(tokenizer.input, tokenizer.p);
	if (!group) {
		throw tokenizer.error('Unclosed ".(" classifier selector: add a matching ")".', dotPos);
	}
	const compiled = compileClassifierSelector(group.inner);
	if (!compiled.ok) {
		throw tokenizer.error(compiled.message, dotPos);
	}
	const segBegin = tokenizer.p;
	tokenizer.p = group.nextPos;
	const sentinelKey = registerCompiledTemplateSelector(group.inner, compiled.selector);
	return new SentinelPropertySubToken(
		sentinelKey,
		true,
		tokenizer.input,
		segBegin,
		tokenizer.p,
		tokenizer.file,
	);
}

export function readRhizomeProperties(
	tokenizer: Tokenizer,
	isBegin = true,
): Array<ValueToken | LiquidIdentifierToken> {
	const props: Array<ValueToken | LiquidIdentifierToken> = [];

	if (isBegin) {
		if (tokenizer.peek() === '.' && tokenizer.peek(1) !== '.') {
			const dotPos = tokenizer.p;
			tokenizer.advance(1);
			const next = tokenizer.peek();
			if (next === '(') {
				props.push(
					new SentinelPropertySubToken(
						LEADING_DOT_ITEM_SENTINEL,
						false,
						tokenizer.input,
						dotPos,
						dotPos + 1,
						tokenizer.file,
					),
				);
				props.push(readClassifierSegmentSubToken(tokenizer, dotPos));
			} else if (next === '"' || next === "'") {
				const q = tokenizer.readQuoted();
				if (!q) {
					throw tokenizer.error('Unclosed quoted property key after ".".', dotPos);
				}
				props.push(
					new SentinelPropertySubToken(
						LEADING_DOT_PROPS_SENTINEL,
						false,
						tokenizer.input,
						dotPos,
						dotPos + 1,
						tokenizer.file,
					),
				);
				props.push(q);
			} else {
				const idTok = tokenizer.readIdentifier();
				if (!idTok.size()) {
					return props;
				}
				props.push(
					new SentinelPropertySubToken(
						LEADING_DOT_PROPS_SENTINEL,
						false,
						tokenizer.input,
						dotPos,
						dotPos + 1,
						tokenizer.file,
					),
				);
				props.push(idTok);
			}
		} else {
			const firstId = tokenizer.readIdentifier();
			if (!firstId.size()) {
				return props;
			}
			props.push(firstId);
		}
	}

	while (!tokenizer.end()) {
		if (tokenizer.peek() === '[') {
			tokenizer.advance(1);
			const bracketVal = tokenizer.readValue();
			if (!bracketVal) {
				throw tokenizer.error(`expected value inside "[]", got ${tokenizer.snapshot()}`);
			}
			if (tokenizer.read() !== ']') {
				throw tokenizer.error('unclosed "[" in property access');
			}
			props.push(bracketVal);
		} else if (tokenizer.peek() === '.' && tokenizer.peek(1) !== '.') {
			const dotPos = tokenizer.p;
			tokenizer.advance(1);
			const ch = tokenizer.peek();
			if (ch === '(') {
				props.push(readClassifierSegmentSubToken(tokenizer, dotPos));
			} else if (ch === '"' || ch === "'") {
				const q = tokenizer.readQuoted();
				if (!q) {
					throw tokenizer.error('Unclosed quoted property key after ".".', dotPos);
				}
				props.push(q);
			} else {
				const idTok = tokenizer.readIdentifier();
				if (!idTok.size()) {
					throw tokenizer.error(
						`expected property name after ".", got ${tokenizer.snapshot()}`,
						dotPos,
					);
				}
				props.push(idTok);
			}
		} else {
			break;
		}
	}

	assertNoRetiredFileOrderSegment(tokenizer, props);
	return props;
}
