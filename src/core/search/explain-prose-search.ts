import { parseSearchQueryPhrase } from '../scanner/prose-stopwords';
import type { ExplainListItem } from '../templates/explain/list-formatter';
import { encodeDoubleQuoted, extractAstSlice, formatInlineCode } from './explain-helpers';
import type { SearchProseNode } from './types';

const RAW_SEGMENT_RE = /[\p{L}\p{N}*]+/gu;

function extractRawQuerySegments(text: string): string[] {
	const out: string[] = [];
	RAW_SEGMENT_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = RAW_SEGMENT_RE.exec(text)) !== null) {
		out.push(m[0]);
	}
	return out;
}

function formatTokenDescribe(term: string, prefix: boolean): string {
	const quoted = encodeDoubleQuoted(prefix ? `${term}*` : term);
	return prefix ? `prefix ${formatInlineCode(quoted)}` : `whole word ${formatInlineCode(quoted)}`;
}

function indefiniteArticleForInt(n: number): 'a' | 'an' {
	const abs = Math.abs(Math.trunc(n));
	if (abs === 8 || abs === 11 || abs === 18) return 'an';
	const s = String(abs);
	if (s.startsWith('8')) return 'an';
	return 'a';
}

function explainPhraseItem(phraseValue: string, fuzzy: 0 | 1 | 2): ExplainListItem {
	const quotedPhrase = formatInlineCode(encodeDoubleQuoted(phraseValue));
	const parsed = parseSearchQueryPhrase(phraseValue);
	const segments = extractRawQuerySegments(phraseValue);

	if (parsed.tokens.length === 0) {
		const rawSummary =
			segments.length > 0
				? `(${formatInlineCode(encodeDoubleQuoted(segments.join(' ')))})`
				: '(empty)';
		return {
			lead: `**Phrase ${quotedPhrase}**: Contains only ignored filler words, single-letter tokens, or numbers ${rawSummary}, leaving no indexed whole-word search terms.`,
		};
	}

	const parts: string[] = [];
	const first = parsed.tokens[0]!;
	const leadingCount = first.relOffset;
	if (leadingCount > 0) {
		const leadingRaw = segments.slice(0, leadingCount).join(' ');
		const quotedLeading = formatInlineCode(encodeDoubleQuoted(leadingRaw));
		parts.push(
			`Matches \`${leadingCount}\` ignored filler-word ${leadingCount === 1 ? 'slot' : 'slots'} (${quotedLeading}), followed by ${formatTokenDescribe(first.term, first.prefix)}`,
		);
	} else {
		parts.push(`Matches ${formatTokenDescribe(first.term, first.prefix)}`);
	}

	for (let i = 1; i < parsed.tokens.length; i++) {
		const prev = parsed.tokens[i - 1]!;
		const curr = parsed.tokens[i]!;
		const wordDelta = curr.relOffset - prev.relOffset;
		const ignoredBetween = Math.max(0, wordDelta - 1);
		const currDesc = formatTokenDescribe(curr.term, curr.prefix);

		if (ignoredBetween === 0) {
			parts.push(`followed immediately by ${currDesc}`);
		} else {
			const ignoredRaw = segments.slice(prev.relOffset + 1, curr.relOffset).join(' ');
			const quotedIgnored = formatInlineCode(encodeDoubleQuoted(ignoredRaw));
			parts.push(
				`followed \`${wordDelta}\` words later (after \`${ignoredBetween}\` ignored filler-word ${ignoredBetween === 1 ? 'slot' : 'slots'} for ${quotedIgnored}) by ${currDesc}`,
			);
		}
	}

	const last = parsed.tokens[parsed.tokens.length - 1]!;
	const trailingCount = Math.max(0, parsed.rawWordCount - 1 - last.relOffset);
	if (trailingCount > 0) {
		const trailingRaw = segments.slice(last.relOffset + 1, parsed.rawWordCount).join(' ');
		const quotedTrailing = formatInlineCode(encodeDoubleQuoted(trailingRaw));
		parts.push(
			`followed by \`${trailingCount}\` trailing ignored filler-word ${trailingCount === 1 ? 'slot' : 'slots'} (${quotedTrailing})`,
		);
	}

	const unstarredTokens = parsed.tokens.filter((t) => !t.prefix);
	let tailNote = '';
	if (unstarredTokens.length > 0) {
		if (fuzzy > 0) {
			tailNote = ` — allows up to \`${fuzzy}\` character ${fuzzy === 1 ? 'edit' : 'edits'} (typo tolerance) on unstarred whole words`;
		} else {
			const sampleWord = unstarredTokens[unstarredTokens.length - 1]!.term;
			const pluralEx = sampleWord.endsWith('s')
				? ''
				: ` like ${formatInlineCode(encodeDoubleQuoted(`${sampleWord}s`))}`;
			tailNote = ` — unstarred words match exact whole words only, not plurals${pluralEx}`;
		}
	} else if (fuzzy > 0) {
		tailNote =
			' — prefix wildcards match any whole word starting with that stem (`fuzzy:` applies only to unstarred words)';
	} else {
		tailNote = ' — prefix wildcards match any whole word starting with that stem';
	}

	return {
		lead: `**Phrase ${quotedPhrase}**: ${parts.join(', ')}${tailNote}.`,
	};
}

/**
 * Translates a `SEARCH_PROSE` AST node into a plain-language {@link ExplainListItem} describing
 * whole-word block matching, ignored filler-word slot spacing, `near:`, and `fuzzy:`.
 */
export function buildProseSearchExplainItem(
	input: string,
	node: SearchProseNode,
	diagBadge: string,
): ExplainListItem {
	const sliceCode = formatInlineCode(extractAstSlice(input, node));
	const opts: string[] = [];
	if (node.near !== null) {
		const art = indefiniteArticleForInt(node.near);
		opts.push(`within ${art} \`${node.near}\`-word span`);
	}
	if (node.fuzzy > 0) {
		opts.push(`\`fuzzy: ${node.fuzzy}\` typo tolerance on unstarred words`);
	}
	const optsParen = opts.length > 0 ? ` (${opts.join('; ')})` : '';

	const subItems: ExplainListItem[] = node.items.map((it) => {
		if (it.kind === 'phrase') {
			return explainPhraseItem(it.value, node.fuzzy);
		}
		const tagCode = formatInlineCode(`#${it.tag}`);
		const nestedTagCode = formatInlineCode(`#${it.tag}/...`);
		return {
			lead: `**Inline tag ${formatInlineCode(it.raw)}**: That same paragraph or list item also contains ${tagCode} or a nested ${nestedTagCode} subtag.`,
		};
	});

	if (subItems.length === 0) {
		return {
			lead: `**Whole-word block search ${sliceCode}**: Requires search terms inside a single paragraph or list item${optsParen}.${diagBadge}`,
		};
	}

	return {
		lead: `**Whole-word block search ${sliceCode}**: Within a single paragraph or list item${optsParen}:${diagBadge}`,
		blocks: [{ kind: 'ordered-list', items: subItems }],
	};
}
