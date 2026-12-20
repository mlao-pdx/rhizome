import { compileClassifierSelector } from '@core/scanner';
import { scanBalancedParenSegment } from '@core/search';
import type { Tokenizer, ValueToken } from 'liquidjs';
import {
	LEADING_DOT_ITEM_SENTINEL,
	LEADING_DOT_PROPS_SENTINEL,
	registerCompiledTemplateSelector,
	SentinelPropertySubToken,
} from './liquid-4vl-tokens';

type LiquidIdentifierToken = ReturnType<Tokenizer['readIdentifier']>;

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

	return props;
}
