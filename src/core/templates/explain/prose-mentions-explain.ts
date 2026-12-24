import { tokenizeMentionSurface } from '@core/scanner/prose-stopwords';
import {
	formatInlineCode,
	getOrBuildFrozenProperties,
	type NormalizedDocument,
	type SearchAST,
} from '@core/search';
import type { ExplainListItem } from './list-formatter';

export function formatStagedThisLines(doc: NormalizedDocument): string[] {
	const parentDisplay = doc.file.parent.length > 0 ? formatInlineCode(doc.file.parent) : '`""`';
	const out: string[] = [
		`- **Staged \`this\` Note**: \`this.file.path\` = ${formatInlineCode(doc.file.path)} (\`basename\`: ${formatInlineCode(doc.file.basename)}, \`parent\`: ${parentDisplay})`,
	];
	const props = getOrBuildFrozenProperties(doc);
	const propKeys = Object.keys(props).sort();
	if (propKeys.length > 0) {
		const stringifyScalar = (v: unknown): string =>
			v === null || v === undefined
				? 'null'
				: typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
					? String(v)
					: JSON.stringify(v);
		const summaries = propKeys.map((k) => {
			const val = props[k];
			const str = Array.isArray(val)
				? val.map(stringifyScalar).join(', ')
				: stringifyScalar(val);
			return `${formatInlineCode(k)}: ${formatInlineCode(str)}`;
		});
		out.push(`  - **Staged \`this.properties\`**: ${summaries.join(', ')}`);
	}
	if (doc.tags.length > 0) {
		out.push(
			`  - **Staged \`this.tags\`**: ${doc.tags.map((t) => formatInlineCode(`#${t}`)).join(', ')}`,
		);
	}
	if (doc.aliases.length > 0) {
		out.push(
			`  - **Staged \`this.aliases\`**: ${doc.aliases.map((a) => formatInlineCode(a)).join(', ')}`,
		);
	}
	if (doc.cssclasses.length > 0) {
		out.push(
			`  - **Staged \`this.cssclasses\`**: ${doc.cssclasses.map((c) => formatInlineCode(c)).join(', ')}`,
		);
	}
	if (doc.links.length > 0) {
		out.push(
			`  - **Staged frontmatter \`this.links\`**: ${doc.links.map((l) => formatInlineCode(l.target)).join(', ')}`,
		);
	}
	return out;
}

export const PROSE_HIERARCHY_CONCEPT_CARD = Object.freeze({
	title: 'Note Word, Sentence & Paragraph Counts (`prose.*`)',
	bodyLines: Object.freeze([
		'',
		'`prose.*` counts visible prose inside each note without slowing down property or task edits:',
		'',
		'- **Body prose only**: Counts words, sentences, and paragraphs in visible note prose — automatically skipping YAML frontmatter, fenced and indented code blocks, `rhizome` blocks, comments (including hidden inline properties), `#tags`, task checklists, display math, link URLs, media embeds, and rendered icons or sparklines (inline `$...$` math counts as `1` word).',
		'- **Three-level hierarchy (`note → paragraphs → sentences → words`)**: `prose.words`, `prose.sentences`, and `prose.paragraphs` give whole-note totals; `prose.sentenceWords` lists the word count of each sentence in order (for `| max` or `prose.sentenceWords > 35` long-sentence checks); and `prose.paragraphSentences` gives `{ words, sentences, sentenceWords }` per paragraph, heading, list item, or table row for pacing analysis.',
		'- **Locale-aware words & sentences**: Uses `@language` word and sentence boundaries (treating contractions like `"don\'t"` as `1` word), matching Rhizome\'s `| words` and `| sentences` filters.',
	]),
});

export const UNLINKED_MENTIONS_CONCEPT_CARD = Object.freeze({
	title: 'Unlinked Note Mentions (`mentions`)',
	bodyLines: Object.freeze([
		'',
		"`mentions` finds searchable vault notes whose prose names another note's `file.basename` or frontmatter `aliases` without linking to it yet:",
		'',
		'- **Notes that might need a link**: Matches whole-word occurrences (case-insensitive, including possessives like `"Aragorn\'s"`, within a single paragraph, heading, list item, task, or table row) and **excludes** notes that already link to or embed that target note (as well as the note itself).',
		'- **Direction (`<-` vs. `->`)**: `mentions <- this` (and `this.mentions`) finds other notes that mention the current note without linking to it; `mentions -> this` finds vault notes mentioned inside the current note that the current note has not linked to yet.',
		'- **Noise filtering & no line locations**: Pure numbers, single-letter names, and standalone common filler words (`"it"`, `"us"`, `"the"`) are ignored so everyday prose does not flood mentions; results list candidate `{ path }` notes without line offsets.',
	]),
});

function astHasIncomingMentionsFromThis(ast: SearchAST): boolean {
	switch (ast.type) {
		case 'MATCH_ALL':
		case 'TAG_FILTER':
		case 'SEARCH_PROSE':
		case 'PREDICATE':
			return false;
		case 'NOT':
			return astHasIncomingMentionsFromThis(ast.child);
		case 'LOGICAL':
			return ast.children.some(astHasIncomingMentionsFromThis);
		case 'THRESHOLD_COMPARE':
			return astHasIncomingMentionsFromThis(ast.condition);
		case 'COLLECTION_BLOCK':
			return astHasIncomingMentionsFromThis(ast.filter);
		case 'SCOPE_GRAPH_FILTER':
			if (
				ast.scope === 'mentions' &&
				ast.direction === 'incoming' &&
				ast.target.kind === 'this_ref'
			) {
				return true;
			}
			return ast.target.kind === 'subquery'
				? astHasIncomingMentionsFromThis(ast.target.ast)
				: false;
		case 'PROPERTY_GRAPH_FILTER':
			return ast.target.kind === 'subquery'
				? astHasIncomingMentionsFromThis(ast.target.ast)
				: false;
	}
}

export function hostHasZeroIndexableMentionSurfaces(
	hostDoc: NormalizedDocument | null | undefined,
): boolean {
	if (!hostDoc) return false;
	if (tokenizeMentionSurface(hostDoc.file.basename) !== null) return false;
	for (let i = 0; i < hostDoc.aliases.length; i++) {
		if (tokenizeMentionSurface(hostDoc.aliases[i]!) !== null) return false;
	}
	return true;
}

export const UNINDEXABLE_MENTIONS_HEADER_WARNING = 'host title skipped by unlinked mentions';

export function buildUnindexableHostMentionsCheckItem(
	ast: SearchAST | null,
	hostDoc: NormalizedDocument | null | undefined,
): ExplainListItem | null {
	if (!ast || !hostDoc || !astHasIncomingMentionsFromThis(ast)) return null;
	if (!hostHasZeroIndexableMentionSurfaces(hostDoc)) return null;
	const nameCode = formatInlineCode(hostDoc.file.basename);
	return {
		lead: `**Host Title Skipped by Unlinked Mentions (\`mentions <- this\`)**: ${nameCode} (and any \`aliases\` on \`this\`) contains only numbers, single letters, or common short filler words, which unlinked mention matching skips to prevent vault-wide false matches.`,
		blocks: [
			{
				kind: 'paragraph',
				text: '**Tip**: Add a descriptive multi-word entry to frontmatter `aliases` on this note if you want unlinked mentions to match it across your vault.',
			},
		],
	};
}
