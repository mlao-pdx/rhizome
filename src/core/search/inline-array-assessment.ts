import { decodeQuotedString } from './literals';
import {
	isSingleTildeFramedCandidate,
	parseStaticUncertainLiteral,
} from '../uncertain/static-uncertain-parser';
import {
	assessIsoTemporalString,
	parseFiniteJsonNumber,
	resolveFrontmatterClassifierEntry,
} from './property-assessment';
import { EMPTY_FROZEN_ARRAY } from './types';

export { resolveFrontmatterClassifierEntry };

function isInlineWsCode(code: number): boolean {
	return code === 0x20 /* ' ' */ || code === 0x09; /* '\t' */
}

/**
 * Parses a flat comma-separated scalar `[...]` `ArrayLiteral` from a trimmed Rhizome inline
 * property value per `Inline Property, Scanner, and Index Specification.md` (§8.2).
 *
 * Returns `null` when `hasInlineCodeOverlap` is `true`, when `trimmed` is not enclosed in
 * matching outer `[...]` brackets, or when any element is non-scalar / unquoted prose
 * (`[[WikiLink]]`, `[label](url)`, `[a] and [b]`, `[Smith 2024]`, nested `[...]`, `{...}`),
 * allowing callers to fall back cleanly to scalar `'text'` assessment without data loss.
 */
export function parseFlatInlineArrayLiteral(
	trimmed: string,
	hasInlineCodeOverlap = false,
	timeZone = 'UTC',
): readonly unknown[] | null {
	if (
		hasInlineCodeOverlap ||
		trimmed.length < 2 ||
		trimmed.charCodeAt(0) !== 0x5b /* [ */ ||
		trimmed.charCodeAt(trimmed.length - 1) !== 0x5d /* ] */
	) {
		return null;
	}

	const end = trimmed.length - 1;
	let pos = 1;
	const skipWs = (): void => {
		while (pos < end && isInlineWsCode(trimmed.charCodeAt(pos))) {
			pos++;
		}
	};

	skipWs();
	if (pos === end) {
		return EMPTY_FROZEN_ARRAY;
	}

	const elements: unknown[] = [];

	while (pos < end) {
		skipWs();
		if (pos >= end || trimmed.charCodeAt(pos) === 0x2c /* , */) {
			return null;
		}

		const firstCode = trimmed.charCodeAt(pos);
		if (firstCode === 0x22 /* " */ || firstCode === 0x27 /* ' */) {
			let q = pos + 1;
			let closedAt = -1;
			while (q < end) {
				const c = trimmed.charCodeAt(q);
				if (c === 0x5c /* \\ */) {
					if (q + 1 >= end) {
						return null;
					}
					q += 2;
					continue;
				}
				if (c === firstCode) {
					closedAt = q;
					break;
				}
				q++;
			}
			if (closedAt === -1) {
				return null;
			}
			elements.push(decodeQuotedString(trimmed.slice(pos, closedAt + 1)));
			pos = closedAt + 1;
		} else if (firstCode === 0x7e /* ~ */) {
			let q = pos + 1;
			let closedAt = -1;
			while (q < end) {
				const c = trimmed.charCodeAt(q);
				if (c === 0x7e /* ~ */) {
					closedAt = q;
					break;
				}
				if (c === 0x0a || c === 0x0d) {
					return null;
				}
				q++;
			}
			if (closedAt === -1) {
				return null;
			}
			const rawTilde = trimmed.slice(pos, closedAt + 1);
			if (
				!isSingleTildeFramedCandidate(rawTilde) ||
				!parseStaticUncertainLiteral(rawTilde, { timeZone }).ok
			) {
				return null;
			}
			elements.push(rawTilde);
			pos = closedAt + 1;
		} else {
			let q = pos;
			while (q < end && trimmed.charCodeAt(q) !== 0x2c /* , */) {
				const c = trimmed.charCodeAt(q);
				if (
					c === 0x5b /* [ */ ||
					c === 0x5d /* ] */ ||
					c === 0x7b /* { */ ||
					c === 0x7d /* } */ ||
					c === 0x60 /* ` */ ||
					c === 0x22 /* " */ ||
					c === 0x27 /* ' */
				) {
					return null;
				}
				q++;
			}
			const rawToken = trimmed.slice(pos, q).trim();
			if (rawToken.length === 0) {
				return null;
			}
			pos = q;

			if (rawToken === 'null' || rawToken === 'Null' || rawToken === 'NULL') {
				elements.push(null);
			} else {
				const lower = rawToken.toLowerCase();
				if (lower === 'true') {
					elements.push(true);
				} else if (lower === 'false') {
					elements.push(false);
				} else {
					const num = parseFiniteJsonNumber(rawToken);
					if (num !== null) {
						elements.push(num);
					} else if (assessIsoTemporalString(rawToken, timeZone) !== null) {
						elements.push(rawToken);
					} else {
						return null;
					}
				}
			}
		}

		skipWs();
		if (pos === end) {
			break;
		}
		if (trimmed.charCodeAt(pos) !== 0x2c /* , */) {
			return null;
		}
		pos++;
		skipWs();
		if (pos === end) {
			return null;
		}
	}

	return Object.freeze(elements);
}
