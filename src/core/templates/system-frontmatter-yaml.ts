import {
	findSingleDistanceCandidate,
	isRhizomeCommandKey,
	isRhizomeDoNotIndexKey,
	type RhizomeCommandMode,
} from '@core/search';
import {
	extractTopLevelFrontmatterProperties,
	maskYamlInlineCommentsPreservingLength,
	stripYamlInlineComment,
	type TopLevelYamlProperty,
	unquoteYamlScalar,
} from './yaml-frontmatter-lines';

interface ScannedFrontmatterCommandToken {
	readonly rawToken: string;
	readonly unquotedValue: string;
	readonly quoteChar: '"' | "'" | null;
	readonly from: number;
	readonly to: number;
	readonly validMode: RhizomeCommandMode | null;
	readonly suggestedMode: RhizomeCommandMode | null;
}

interface ScannedFrontmatterRhizomeCommand {
	readonly propertyFrom: number;
	readonly propertyTo: number;
	readonly modes: readonly RhizomeCommandMode[];
	readonly tokens: readonly ScannedFrontmatterCommandToken[];
	readonly hasInvalidValue: boolean;
}

const DO_NOT_INDEX_FAST_RE = /rhizome-?do-?not-?index/i;
const COMMAND_FAST_RE = /rhizome-?command/i;
const COMMAND_MODES: readonly RhizomeCommandMode[] = ['create', 'insert'];
const NON_STRING_UNQUOTED_YAML_SCALAR_RE =
	/^(?:null|~|true|false|[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)$/i;

function buildScannedToken(
	rawSlice: string,
	from: number,
	to: number,
): ScannedFrontmatterCommandToken {
	const { value, quoteChar } = unquoteYamlScalar(rawSlice);
	const trimmed = value.trim();
	const isNonStringUnquoted =
		quoteChar === null &&
		(trimmed.length === 0 || NON_STRING_UNQUOTED_YAML_SCALAR_RE.test(trimmed));
	const lower = trimmed.toLowerCase();
	const validMode: RhizomeCommandMode | null =
		!isNonStringUnquoted && (lower === 'create' || lower === 'insert') ? lower : null;
	const suggestedMode: RhizomeCommandMode | null =
		validMode === null && !isNonStringUnquoted && lower.length > 0
			? (findSingleDistanceCandidate(lower, COMMAND_MODES) as RhizomeCommandMode | null)
			: null;
	return Object.freeze({
		rawToken: rawSlice,
		unquotedValue: value,
		quoteChar,
		from,
		to,
		validMode,
		suggestedMode,
	});
}

function parseFlowSequenceTokens(
	raw: string,
	seqFrom: number,
	seqTo: number,
): { readonly tokens: ScannedFrontmatterCommandToken[]; readonly malformed: boolean } {
	const maskedSlice = maskYamlInlineCommentsPreservingLength(raw.slice(seqFrom, seqTo));
	const openIdx = maskedSlice.indexOf('[');
	const closeIdx = maskedSlice.lastIndexOf(']');
	if (openIdx === -1 || closeIdx <= openIdx) return { tokens: [], malformed: true };
	const innerFrom = seqFrom + openIdx + 1;
	const innerMasked = maskedSlice.slice(openIdx + 1, closeIdx);
	if (innerMasked.trim().length === 0) return { tokens: [], malformed: true };

	const tokens: ScannedFrontmatterCommandToken[] = [];
	let malformed = false;
	let segStart = 0;
	let quote: '"' | "'" | null = null;
	const flushSegment = (segEnd: number, isFinal: boolean): void => {
		const segMasked = innerMasked.slice(segStart, segEnd);
		const leadWs = segMasked.length - segMasked.trimStart().length;
		const trimmedLen = segMasked.trim().length;
		if (trimmedLen === 0) {
			if (!isFinal || tokens.length === 0) {
				malformed = true;
			}
			return;
		}
		const tokFrom = innerFrom + segStart + leadWs;
		const tokTo = tokFrom + trimmedLen;
		tokens.push(buildScannedToken(raw.slice(tokFrom, tokTo), tokFrom, tokTo));
	};

	for (let i = 0; i < innerMasked.length; i++) {
		const ch = innerMasked[i]!;
		if (quote !== null) {
			if (quote === '"' && ch === '\\') i++;
			else if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") quote = ch;
		else if (ch === ',') {
			flushSegment(i, false);
			segStart = i + 1;
		}
	}
	if (quote !== null) malformed = true;
	flushSegment(innerMasked.length, true);
	return { tokens, malformed };
}

/**
 * Returns `true` when raw Markdown `raw` declares YAML frontmatter setting `RhizomeDoNotIndex`
 * (or `rhizome-do-not-index`, case-insensitively) to boolean `true` or case-insensitive `"true"`.
 */
export function hasDoNotIndexFrontmatterText(raw: string): boolean {
	if (!DO_NOT_INDEX_FAST_RE.test(raw)) return false;
	let matched = false;
	for (const prop of extractTopLevelFrontmatterProperties(raw)) {
		if (!isRhizomeDoNotIndexKey(prop.unquotedKey)) continue;
		const inlineTrimmed = prop.restClean.trim();
		const candidate =
			inlineTrimmed.length > 0
				? inlineTrimmed
				: prop.continuationLines.length === 1
					? stripYamlInlineComment(prop.continuationLines[0]!.text).trim()
					: '';
		if (candidate.startsWith('-') || candidate.startsWith('[') || candidate.startsWith('{')) {
			matched = false;
			continue;
		}
		const { value } = unquoteYamlScalar(candidate);
		matched = value.trim().toLowerCase() === 'true';
	}
	return matched;
}

/**
 * Scans raw Markdown YAML frontmatter for `RhizomeCommand` (or `rhizome-command`), returning exact
 * UTF-16 spans, deduplicated canonical modes (`create` then `insert`), and single-edit-distance typo
 * suggestions for `@codemirror/lint` quick-fixes and live codeblock capability pills.
 */
export function scanFrontmatterRhizomeCommandText(
	raw: string,
): ScannedFrontmatterRhizomeCommand | null {
	if (!COMMAND_FAST_RE.test(raw)) return null;
	let target: TopLevelYamlProperty | null = null;
	for (const prop of extractTopLevelFrontmatterProperties(raw)) {
		if (isRhizomeCommandKey(prop.unquotedKey)) target = prop;
	}
	if (target === null) return null;

	const tokens: ScannedFrontmatterCommandToken[] = [];
	let hasInvalidValue = false;
	const inlineTrimmed = target.restClean.trim();

	if (inlineTrimmed.startsWith('[')) {
		const { tokens: flowTokens, malformed } = parseFlowSequenceTokens(
			raw,
			target.restFrom,
			target.propertyTo,
		);
		tokens.push(...flowTokens);
		if (malformed || flowTokens.length === 0) hasInvalidValue = true;
	} else if (inlineTrimmed.startsWith('{')) {
		hasInvalidValue = true;
	} else if (inlineTrimmed.length > 0) {
		const leadWs = target.restClean.length - target.restClean.trimStart().length;
		const from = target.restFrom + leadWs;
		tokens.push(buildScannedToken(inlineTrimmed, from, from + inlineTrimmed.length));
	} else if (target.continuationLines.length === 0) {
		hasInvalidValue = true;
	} else {
		const firstCont = target.continuationLines[0]!;
		const firstClean = stripYamlInlineComment(firstCont.text);
		const firstTrimmed = firstClean.trim();
		if (firstTrimmed.startsWith('[')) {
			const { tokens: flowTokens, malformed } = parseFlowSequenceTokens(
				raw,
				firstCont.from,
				target.propertyTo,
			);
			tokens.push(...flowTokens);
			if (malformed || flowTokens.length === 0) hasInvalidValue = true;
		} else if (
			target.continuationLines.length === 1 &&
			!firstTrimmed.startsWith('-') &&
			!firstTrimmed.startsWith('{') &&
			!firstTrimmed.includes(':')
		) {
			const leadWs = firstClean.length - firstClean.trimStart().length;
			const from = firstCont.from + leadWs;
			tokens.push(buildScannedToken(firstTrimmed, from, from + firstTrimmed.length));
		} else {
			for (const cont of target.continuationLines) {
				const clean = stripYamlInlineComment(cont.text);
				const m = /^([ \t]*-\s*)(.*)$/.exec(clean);
				if (!m) {
					hasInvalidValue = true;
					continue;
				}
				const itemTrimmed = m[2]!.trim();
				if (itemTrimmed.length === 0) {
					hasInvalidValue = true;
					continue;
				}
				const itemFrom =
					cont.from + m[1]!.length + (m[2]!.length - m[2]!.trimStart().length);
				tokens.push(
					buildScannedToken(itemTrimmed, itemFrom, itemFrom + itemTrimmed.length),
				);
			}
		}
	}

	let hasCreate = false;
	let hasInsert = false;
	for (const tok of tokens) {
		if (tok.validMode === 'create') hasCreate = true;
		else if (tok.validMode === 'insert') hasInsert = true;
		else hasInvalidValue = true;
	}
	const modes: RhizomeCommandMode[] = [];
	if (hasCreate) modes.push('create');
	if (hasInsert) modes.push('insert');
	if (modes.length === 0) hasInvalidValue = true;

	return Object.freeze({
		propertyFrom: target.propertyFrom,
		propertyTo: target.propertyTo,
		modes: Object.freeze(modes),
		tokens: Object.freeze(tokens),
		hasInvalidValue,
	});
}
