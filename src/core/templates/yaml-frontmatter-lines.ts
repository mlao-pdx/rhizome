interface RawYamlLine {
	readonly text: string;
	readonly from: number;
}

export interface TopLevelYamlProperty {
	readonly unquotedKey: string;
	readonly restFrom: number;
	readonly restClean: string;
	readonly propertyFrom: number;
	readonly propertyTo: number;
	readonly continuationLines: readonly RawYamlLine[];
}

const YAML_OPEN_FENCE_RE = /^\uFEFF?---[ \t]*$/;
const YAML_CLOSE_FENCE_RE = /^(?:---|\.\.\.)[ \t]*$/;

/**
 * Extracts only the interior lines of a leading YAML frontmatter block (`---` ... `---`/`...`)
 * without scanning or allocating lines from the rest of the Markdown document.
 */
function extractFrontmatterInteriorLines(raw: string): readonly RawYamlLine[] {
	const readNextLine = (
		from: number,
	): { readonly text: string; readonly from: number; readonly nextStart: number | null } => {
		for (let i = from; i < raw.length; i++) {
			const ch = raw[i];
			if (ch === '\n') {
				return { text: raw.slice(from, i), from, nextStart: i + 1 };
			}
			if (ch === '\r') {
				const nextStart = raw[i + 1] === '\n' ? i + 2 : i + 1;
				return { text: raw.slice(from, i), from, nextStart };
			}
		}
		return { text: raw.slice(from), from, nextStart: null };
	};

	const first = readNextLine(0);
	if (first.nextStart === null || !YAML_OPEN_FENCE_RE.test(first.text)) {
		return [];
	}

	const interior: RawYamlLine[] = [];
	let cursor: number | null = first.nextStart;
	while (cursor !== null && cursor <= raw.length) {
		const line = readNextLine(cursor);
		if (YAML_CLOSE_FENCE_RE.test(line.text)) {
			return interior;
		}
		interior.push({ text: line.text, from: line.from });
		cursor = line.nextStart;
	}
	return [];
}

export function stripYamlInlineComment(text: string): string {
	let quote: '"' | "'" | null = null;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		if (quote !== null) {
			if (quote === '"' && ch === '\\') {
				i++;
				continue;
			}
			if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (ch === '#' && (i === 0 || text[i - 1] === ' ' || text[i - 1] === '\t')) {
			return text.slice(0, i);
		}
	}
	return text;
}

export function maskYamlInlineCommentsPreservingLength(text: string): string {
	const lines = text.split(/(\r\n|\r|\n)/);
	let out = '';
	for (const seg of lines) {
		if (seg === '\r\n' || seg === '\r' || seg === '\n') {
			out += seg;
			continue;
		}
		const clean = stripYamlInlineComment(seg);
		out += clean.length === seg.length ? seg : clean + ' '.repeat(seg.length - clean.length);
	}
	return out;
}

function updateFlowBracketDepth(text: string, initialDepth: number): number {
	let depth = initialDepth;
	let quote: '"' | "'" | null = null;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		if (quote !== null) {
			if (quote === '"' && ch === '\\') i++;
			else if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") quote = ch;
		else if (ch === '[') depth++;
		else if (ch === ']' && depth > 0) depth--;
	}
	return depth;
}

export function unquoteYamlScalar(raw: string): {
	readonly value: string;
	readonly quoteChar: '"' | "'" | null;
} {
	if (
		raw.length >= 2 &&
		((raw[0] === '"' && raw.endsWith('"')) || (raw[0] === "'" && raw.endsWith("'")))
	) {
		const quoteChar = raw[0];
		const inner = raw.slice(1, -1);
		return {
			value: quoteChar === '"' ? inner.replace(/\\(.)/g, '$1') : inner.replace(/''/g, "'"),
			quoteChar,
		};
	}
	return { value: raw, quoteChar: null };
}

export function parseTopLevelYamlKeyLine(line: RawYamlLine): {
	readonly unquotedKey: string;
	readonly keyFrom: number;
	readonly afterColonOffset: number;
} | null {
	const text = line.text;
	if (
		text.length === 0 ||
		text[0] === ' ' ||
		text[0] === '\t' ||
		text[0] === '#' ||
		(text[0] === '-' && (text.length === 1 || text[1] === ' ' || text[1] === '\t'))
	) {
		return null;
	}
	if (text[0] === '"' || text[0] === "'") {
		const q = text[0];
		let i = 1;
		while (i < text.length) {
			if (q === '"' && text[i] === '\\') {
				i += 2;
				continue;
			}
			if (text[i] === q) break;
			i++;
		}
		if (i >= text.length) return null;
		const keyEnd = i + 1;
		let colonIdx = keyEnd;
		while (colonIdx < text.length && (text[colonIdx] === ' ' || text[colonIdx] === '\t')) {
			colonIdx++;
		}
		if (text[colonIdx] !== ':') return null;
		return {
			unquotedKey: unquoteYamlScalar(text.slice(0, keyEnd)).value,
			keyFrom: line.from,
			afterColonOffset: colonIdx + 1,
		};
	}
	const colonIdx = text.indexOf(':');
	if (colonIdx <= 0) return null;
	const rawKey = text.slice(0, colonIdx).trimEnd();
	if (rawKey.length === 0) return null;
	return {
		unquotedKey: rawKey,
		keyFrom: line.from,
		afterColonOffset: colonIdx + 1,
	};
}

export function extractTopLevelFrontmatterProperties(raw: string): readonly TopLevelYamlProperty[] {
	const lines = extractFrontmatterInteriorLines(raw);
	if (lines.length === 0) return [];

	const props: TopLevelYamlProperty[] = [];
	let idx = 0;
	while (idx < lines.length) {
		const line = lines[idx]!;
		const parsedKey = parseTopLevelYamlKeyLine(line);
		if (!parsedKey) {
			idx++;
			continue;
		}
		const restRaw = line.text.slice(parsedKey.afterColonOffset);
		const restClean = stripYamlInlineComment(restRaw);
		const inlineIsEmpty = restClean.trim().length === 0;
		let flowDepth = updateFlowBracketDepth(restClean, 0);
		const continuations: RawYamlLine[] = [];
		let propEnd =
			restClean.trimEnd().length > 0
				? line.from + parsedKey.afterColonOffset + restClean.trimEnd().length
				: line.from + parsedKey.afterColonOffset;
		let nextIdx = idx + 1;
		while (nextIdx < lines.length) {
			const cont = lines[nextIdx]!;
			const trimmed = cont.text.trim();
			if (trimmed.length === 0 || trimmed.startsWith('#')) {
				nextIdx++;
				continue;
			}
			const isIndented = cont.text[0] === ' ' || cont.text[0] === '\t';
			const isIndentlessListItem =
				inlineIsEmpty &&
				cont.text[0] === '-' &&
				(cont.text.length === 1 || cont.text[1] === ' ' || cont.text[1] === '\t');
			if (flowDepth === 0 && !isIndented && !isIndentlessListItem) {
				break;
			}
			continuations.push(cont);
			const cleanCont = stripYamlInlineComment(cont.text);
			flowDepth = updateFlowBracketDepth(cleanCont, flowDepth);
			const cleanTrimEnd = cleanCont.trimEnd();
			if (cleanTrimEnd.length > 0) propEnd = cont.from + cleanTrimEnd.length;
			nextIdx++;
		}
		props.push({
			unquotedKey: parsedKey.unquotedKey,
			restFrom: line.from + parsedKey.afterColonOffset,
			restClean,
			propertyFrom: parsedKey.keyFrom,
			propertyTo: propEnd,
			continuationLines: continuations,
		});
		idx = nextIdx;
	}
	return props;
}
