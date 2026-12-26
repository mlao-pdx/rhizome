import { readUndelimitedLiquidTagName, scanLiquidRawBlockEnd } from './liquid-raw-scanner';

export function findEnclosingTagBounds(
	source: string,
	start: number,
	end: number,
): { readonly tagStart: number; readonly tagEnd: number; readonly tagSlice: string } | null {
	const tagStart =
		source.slice(start, start + 2) === '{%' ? start : source.lastIndexOf('{%', start);
	if (tagStart === -1) return null;
	let quote: '"' | "'" | null = null;
	let closeIdx = -1;
	for (let i = tagStart + 2; i < source.length - 1; i++) {
		const ch = source[i]!;
		if (quote !== null) {
			if (ch === '\\') i++;
			else if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") quote = ch;
		else if (ch === '%' && source[i + 1] === '}') {
			closeIdx = i;
			break;
		}
	}
	if (closeIdx === -1) return null;
	const tagEnd = closeIdx + 2;
	if (tagEnd < end) return null;
	return { tagStart, tagEnd, tagSlice: source.slice(tagStart, tagEnd) };
}

function findTagClosingPercentBrace(source: string, open: number): number {
	let i = open + 2;
	if (source[i] === '-') i++;
	while (
		i < source.length &&
		(source[i] === ' ' || source[i] === '\t' || source[i] === '\n' || source[i] === '\r')
	) {
		i++;
	}
	if (source[i] === '#') {
		return source.indexOf('%}', open + 2);
	}
	let quote: '"' | "'" | null = null;
	for (let k = open + 2; k < source.length - 1; k++) {
		const ch = source[k]!;
		if (quote !== null) {
			if (ch === '\\') k++;
			else if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") quote = ch;
		else if (ch === '%' && source[k + 1] === '}') return k;
	}
	return -1;
}

export function findMatchingEndBlockTag(
	source: string,
	afterOffset: number,
	openTag: string,
	endTag: string,
): {
	readonly start: number;
	readonly end: number;
	readonly leftTrim: boolean;
	readonly rightTrim: boolean;
} | null {
	if (openTag === 'comment') {
		let pos = afterOffset;
		let depth = 1;
		while (pos < source.length) {
			const open = source.indexOf('{%', pos);
			if (open === -1) return null;
			const closeIdx = source.indexOf('%}', open + 2);
			if (closeIdx === -1) return null;
			const name = readUndelimitedLiquidTagName(source, open + 2, closeIdx);
			if (name === 'comment') depth++;
			else if (name === 'endcomment') {
				depth--;
				if (depth === 0) {
					return {
						start: open,
						end: closeIdx + 2,
						leftTrim: source[open + 2] === '-',
						rightTrim: closeIdx > open + 2 && source[closeIdx - 1] === '-',
					};
				}
			}
			pos = closeIdx + 2;
		}
		return null;
	}

	let pos = afterOffset;
	let depth = 1;
	while (pos < source.length) {
		const nextTag = source.indexOf('{%', pos);
		const nextOut = source.indexOf('{{', pos);
		const open = nextTag !== -1 && (nextOut === -1 || nextTag < nextOut) ? nextTag : nextOut;
		if (open === -1) return null;
		if (open === nextOut) {
			let quote: '"' | "'" | null = null;
			let endOut = source.length;
			for (let k = open + 2; k < source.length - 1; k++) {
				const ch = source[k]!;
				if (quote !== null) {
					if (ch === '\\') k++;
					else if (ch === quote) quote = null;
					continue;
				}
				if (ch === '"' || ch === "'") quote = ch;
				else if (ch === '}' && source[k + 1] === '}') {
					endOut = k + 2;
					break;
				}
			}
			pos = endOut;
			continue;
		}

		const closeIdx = findTagClosingPercentBrace(source, open);
		if (closeIdx === -1) return null;
		const name = readUndelimitedLiquidTagName(source, open + 2, closeIdx);
		if (name === 'raw') {
			const rawEnd = scanLiquidRawBlockEnd(source, open);
			if (rawEnd === null) return null;
			pos = rawEnd;
			continue;
		}
		if (name === openTag) {
			depth++;
		} else if (name === endTag) {
			depth--;
			if (depth === 0) {
				return {
					start: open,
					end: closeIdx + 2,
					leftTrim: source[open + 2] === '-',
					rightTrim: closeIdx > open + 2 && source[closeIdx - 1] === '-',
				};
			}
		}
		pos = closeIdx + 2;
	}
	return null;
}
