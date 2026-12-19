import type { CstNode } from 'chevrotain';
import { parseSearchQueryPhrase } from '../scanner/prose-stopwords';
import type { ObjectCollectionName } from './collection-schema';
import { decodeQuotedString } from './literals';
import { asCstNodes, asCstTokens, mergeSpans, tokenToSpan } from './subject-lowering';
import type { SearchAST, SearchDiagnostic, SearchProseItemAST } from './types';

export function lowerSearchClauseCst(
	node: CstNode,
	activeCollection: ObjectCollectionName | null,
	diagnostics: SearchDiagnostic[],
): SearchAST {
	const searchTok = asCstTokens(node.children.SearchKw)[0]!;
	const rparenTok = asCstTokens(node.children.RParen)[0]!;
	const span = mergeSpans(tokenToSpan(searchTok), tokenToSpan(rparenTok));
	if (activeCollection !== null) {
		diagnostics.push({
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: `"search(...)" cannot be used inside "${activeCollection} { ... }".`,
			hint: 'Place "search(...)" at the note level outside the collection block.',
			span,
		});
	}

	const argNodes = [...asCstNodes(node.children.firstArg), ...asCstNodes(node.children.restArgs)];
	const items: SearchProseItemAST[] = [];
	let near: number | null = null;
	let fuzzy = false;
	let sawNear = false;
	let sawFuzzy = false;
	let sawKwarg = false;
	let phraseCount = 0;
	let totalParsedTokens = 0;
	let allTokensPrefix = true;

	for (const arg of argNodes) {
		const ach = arg.children;
		const kwNameTok = asCstTokens(ach.kwName)[0];
		if (kwNameTok) {
			const colonTok = asCstTokens(ach.Colon)[0];
			const kw = kwNameTok.image;
			if (!colonTok) {
				const bareSpan = tokenToSpan(kwNameTok);
				if (kw === 'fuzzy') {
					sawKwarg = true;
					diagnostics.push({
						code: 'SYNTAX_ERROR',
						severity: 'error',
						issue: 'Bare "fuzzy" flag is not supported in "search(...)".',
						hint: 'Write "fuzzy: true" to enable typo tolerance.',
						span: bareSpan,
					});
				} else if (kw === 'near') {
					sawKwarg = true;
					diagnostics.push({
						code: 'SYNTAX_ERROR',
						severity: 'error',
						issue: 'Option "near:" in "search(...)" requires a positive word distance.',
						hint: 'Use a positive word distance such as "near: 8".',
						span: bareSpan,
					});
				} else {
					diagnostics.push({
						code: 'SYNTAX_ERROR',
						severity: 'error',
						issue: `Unquoted word "${kw}" in "search(...)" must be quoted.`,
						hint: `Wrap search terms in quotes (e.g. 'search("${kw}")'), or use options "near: <PositiveInt>" and "fuzzy: true".`,
						span: bareSpan,
					});
				}
				continue;
			}

			sawKwarg = true;
			const kwBoolTok = asCstTokens(ach.kwBool)[0];
			const kwMinusTok = asCstTokens(ach.kwMinus)[0];
			const kwNumTok = asCstTokens(ach.kwNumber)[0];
			const kwValTok = kwBoolTok ?? kwNumTok ?? asCstTokens(ach.kwInvalidVal)[0]!;
			const kwSpan = mergeSpans(tokenToSpan(kwNameTok), tokenToSpan(kwValTok));
			const rawValStr = kwNumTok
				? `${kwMinusTok ? '-' : ''}${kwNumTok.image}`
				: kwValTok.image;
			const numVal = kwNumTok ? Number(rawValStr) : NaN;

			if (kw === 'near') {
				if (sawNear) {
					diagnostics.push({
						code: 'SYNTAX_ERROR',
						severity: 'error',
						issue: 'Duplicate "near:" option in "search(...)".',
						hint: null,
						span: kwSpan,
					});
				}
				sawNear = true;
				if (!Number.isSafeInteger(numVal) || numVal < 1 || numVal > 65535) {
					diagnostics.push({
						code: 'SYNTAX_ERROR',
						severity: 'error',
						issue: `"near:" expects an integer >= 1 (got "${rawValStr}").`,
						hint: 'Use a positive word distance such as "near: 8".',
						span: kwSpan,
					});
				} else {
					near = numVal;
				}
			} else if (kw === 'fuzzy') {
				if (sawFuzzy) {
					diagnostics.push({
						code: 'SYNTAX_ERROR',
						severity: 'error',
						issue: 'Duplicate "fuzzy:" option in "search(...)".',
						hint: null,
						span: kwSpan,
					});
				}
				sawFuzzy = true;
				if (!kwBoolTok) {
					diagnostics.push({
						code: 'SYNTAX_ERROR',
						severity: 'error',
						issue: `"fuzzy:" expects true or false (got "${rawValStr}").`,
						hint: 'Use "fuzzy: true" for length-scaled typo tolerance, or omit "fuzzy:" for exact whole-word matching.',
						span: kwSpan,
					});
				} else {
					fuzzy = kwBoolTok.image === 'true';
				}
			} else {
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: `Unknown option "${kw}:" in "search(...)".`,
					hint: 'Supported options are "near: <PositiveInt>" and "fuzzy: <true | false>".',
					span: kwSpan,
				});
			}
			continue;
		}

		if (sawKwarg) {
			const posTok = (asCstTokens(ach.phrase)[0] ?? asCstTokens(ach.tag)[0])!;
			diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: 'Positional search items must appear before keyword options ("near:", "fuzzy:").',
				hint: null,
				span: tokenToSpan(posTok),
			});
		}

		const phraseTok = asCstTokens(ach.phrase)[0];
		if (phraseTok) {
			phraseCount++;
			const pSpan = tokenToSpan(phraseTok);
			const decoded = decodeQuotedString(phraseTok.image);
			const parsedPhrase = parseSearchQueryPhrase(decoded);
			for (const d of parsedPhrase.diagnostics) {
				if (d.kind === 'REDUNDANT_PREFIX_WILDCARD') {
					diagnostics.push({
						code: 'HINT_REDUNDANT_PREFIX_WILDCARD',
						severity: 'hint',
						issue: `Redundant "*" in "${d.rawFragment}" collapsed to "${d.collapsedStem}".`,
						hint: 'A single trailing "*" matches any prefix; also check for pasted Markdown "**bold**".',
						span: pSpan,
					});
				} else if (d.kind === 'LEADING_WILDCARD') {
					diagnostics.push({
						code: 'SYNTAX_ERROR',
						severity: 'error',
						issue: `Leading "*" wildcard in "${d.rawFragment}" is not supported.`,
						hint: 'Only trailing prefix wildcards (e.g. "stem*") are supported; if pasting Markdown "*italics*" or "**bold**", remove the asterisks.',
						span: pSpan,
					});
				} else if (d.kind === 'INTERIOR_WILDCARD') {
					diagnostics.push({
						code: 'SYNTAX_ERROR',
						severity: 'error',
						issue: `Interior "*" wildcard in "${d.rawFragment}" is not supported.`,
						hint: 'Move "*" to the end of a stem of 2+ characters (e.g. "consolidat*").',
						span: pSpan,
					});
				} else if (d.kind === 'SHORT_PREFIX_STEM') {
					diagnostics.push({
						code: 'SYNTAX_ERROR',
						severity: 'error',
						issue: `Prefix wildcard "${d.rawFragment}" requires at least 2 word characters before "*".`,
						hint: 'Provide at least 2 characters before "*" (e.g. "co*").',
						span: pSpan,
					});
				} else if (d.kind === 'LONG_PREFIX_STEM') {
					diagnostics.push({
						code: 'SYNTAX_ERROR',
						severity: 'error',
						issue: `Prefix stem "${d.rawFragment}" exceeds the 32-character token limit.`,
						hint: 'Shorten the prefix stem to 32 characters or fewer.',
						span: pSpan,
					});
				} else if (d.kind === 'EMPTY_PHRASE') {
					diagnostics.push({
						code: 'SYNTAX_ERROR',
						severity: 'error',
						issue: 'Search string in "search(...)" cannot be empty.',
						hint: 'Provide at least one search word inside quotes.',
						span: pSpan,
					});
				}
			}
			for (const tok of parsedPhrase.tokens) {
				totalParsedTokens++;
				if (!tok.prefix) allTokensPrefix = false;
			}
			items.push({ kind: 'phrase', value: decoded, raw: phraseTok.image, span: pSpan });
			continue;
		}

		const tagTok = asCstTokens(ach.tag)[0]!;
		const tSpan = tokenToSpan(tagTok);
		items.push({
			kind: 'tag',
			tag: tagTok.image.slice(1).toLowerCase(),
			raw: tagTok.image,
			span: tSpan,
		});
	}

	if (phraseCount === 0) {
		diagnostics.push({
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: '"search(...)" requires at least one quoted search string.',
			hint: 'Add a quoted word or phrase, e.g. \'search("synaptic plasticity")\'.',
			span,
		});
	} else if (fuzzy && totalParsedTokens > 0 && allTokensPrefix) {
		diagnostics.push({
			code: 'WARN_FUZZY_ON_PREFIX_ONLY',
			severity: 'warning',
			issue: '"fuzzy: true" has no effect because all prose search terms use trailing "*" prefix wildcards.',
			hint: 'Remove "fuzzy: true" or remove trailing "*" to enable typo matching on whole words.',
			span,
		});
	}
	return { type: 'SEARCH_PROSE', items, near, fuzzy, span };
}
