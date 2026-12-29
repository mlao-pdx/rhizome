import {
	EXPLAIN_CONCEPT_ORDER,
	type ExplainConceptKey,
	renderIntervalComparisonDiagram,
} from '@core/search';
import type { QuerySampleMetrics } from '../query-sampler';
import { prefixNestedCalloutLines } from './list-formatter';
import { MANUSCRIPT_TYPOGRAPHY_CONCEPT_CARD } from './formatting-filter-descriptions';
import { TREE_ORDER_CONCEPT_CARD } from './tree-order-explain';
import {
	PROSE_HIERARCHY_CONCEPT_CARD,
	UNLINKED_MENTIONS_CONCEPT_CARD,
} from './prose-mentions-explain';

const SAMPLE_SKEW_NUM_FMT = new Intl.NumberFormat('en-US');

export function buildUncertainSampleSkewBanner(
	source: string,
	bodyMarkdown: string,
	metricsByName: ReadonlyMap<string, QuerySampleMetrics>,
): string {
	const downsampled: Array<{ readonly name: string; readonly m: QuerySampleMetrics }> = [];
	for (const [name, m] of metricsByName) {
		if (m.downsampled) downsampled.push({ name, m });
	}
	if (downsampled.length === 0) return '';

	const hasRollupOrEstimator =
		/\|\s*(?:sum|avg|group|cumulative|pivot|estimate|plot|drivers)\b/.test(source);
	if (!hasRollupOrEstimator) return '';

	const hasUncertainty =
		/\|\s*(?:estimate|plot|drivers|dist|cmp|fan|spawn)\b/.test(source) ||
		bodyMarkdown.includes('rhizome-dist') ||
		bodyMarkdown.includes('rhizome-cmp') ||
		bodyMarkdown.includes('rhizome-plot') ||
		bodyMarkdown.includes('rhizome-drivers') ||
		bodyMarkdown.includes('[!uncertain|');
	if (!hasUncertainty) return '';

	const summaryParts = downsampled.map(
		({ name, m }) =>
			`\`${name}\` (\`${SAMPLE_SKEW_NUM_FMT.format(m.sampledCount)}\` of \`${SAMPLE_SKEW_NUM_FMT.format(m.matchedCount)}\` matching notes)`,
	);
	return [
		'> [!info] Sampled Forecast Preview',
		`> Forecast rollups and \`| estimate\` distributions below ran on ${summaryParts.join(', ')} rather than all matching vault notes. Switch the fence to \`rhizome\` (or run the template) to evaluate full-vault totals.`,
	].join('\n');
}

interface ConceptTopicCard {
	readonly title: string;
	readonly bodyLines: readonly string[];
}

function buildConceptTopicCard(
	key: ExplainConceptKey,
	referenceTimeMs: number,
	timeZone: string,
): ConceptTopicCard {
	switch (key) {
		case 'epistemic-4vl':
			return {
				title: 'Missing, Empty & Unusable Property Values',
				bodyLines: [
					'',
					'User properties are optional across your vault, so Rhizome distinguishes missing or unusable values from ordinary non-matches:',
					'',
					'- **Missing or empty values**: Notes without a property (or with empty values like `null`, `""`, or `[]`) are skipped by strict comparisons — attach `?` to the nullable side of an operator (such as `.due ?<= @today`) to let missing/empty values pass, or check `is missing` / `is null` explicitly.',
					'- **Unusable values**: Values that cannot be read as the expected type (for example `"TBD"` where a `number` is expected) never pass even under `?`; check `is invalid` to find notes that need cleanup.',
					'- **Explicit state checks**: `is missing`, `is present`, `is null`, `is valid`, and `is invalid` always return a plain yes-or-no answer.',
					'- **Template `where` vs `reject`**: `| where` keeps matching items (skipping missing or unusable values); `| reject` keeps items that do not match, including missing or unusable ones.',
				],
			};
		case 'classifier-selectors':
			return {
				title: 'Contextual Properties (`.(Key > Context)`)',
				bodyLines: [
					'',
					'Contextual property selectors match frontmatter and inline properties by property key first, followed by ordered `>` context qualifiers:',
					'',
					'- **Key first, contexts after `>`**: In `[Frodo > Climax:: 5]` and `.(Frodo > Climax)`, `Frodo` is the property key and `Climax` is its context.',
					'- **Ordered context matching**: `.(Frodo > Climax)` matches `[Frodo > Act 3 > Climax:: 5]` because `Climax` appears in order under `.Frodo`, without matching plain `[Frodo:: 5]`.',
					'- **Alternatives & wildcards**: Parentheses with `|` match alternative keys or contexts (such as `.(Frodo > (Setup | Climax))`), and `*` matches any single key or context slot (such as `.(* > Climax)`).',
				],
			};
		case 'prose-search':
			return {
				title: 'Whole-Word Block Search (`search(...)`)',
				bodyLines: [
					'',
					'`search(...)` finds whole words, prefix stems, and inline `#tags` that appear together inside the **same** paragraph, heading, list item, blockquote, or table row:',
					'',
					'- **Quoted phrases & stopword gaps**: `"machine learning"` matches adjacent words; common short stopwords (`of`, `the`, `in`) leave exact word-position gaps (`"state of the art"` requires a word between `state` and `art`).',
					'- **Prefix wildcards (`stem*`)**: Trailing `*` on a `2`–`32` character stem matches word prefixes (`"optim*"` matches `optimize`, `optimal`, `optimization`).',
					'- **`near: N` & `fuzzy: true`**: `near: 5` requires all items within a `5`-word window; `fuzzy: true` allows small spelling variations (`1` edit on `4`–`7` letter words, `2` edits on `8+` letter words).',
				],
			};
		case 'prose-hierarchy':
			return PROSE_HIERARCHY_CONCEPT_CARD;
		case 'unlinked-mentions':
			return UNLINKED_MENTIONS_CONCEPT_CARD;
		case 'temporal-intervals':
			return {
				title: 'Date & Time Windows',
				bodyLines: [
					'',
					'Dates, timestamps, weeks (`YYYY-Www`), quarters (`YYYY-Qq`), and relative anchors (`@today`, `@thisweek`, `@thisquarter`) represent `[start, end)` calendar windows in your active timezone:',
					'',
					"- **Containment (`in` / `contains`) vs exact bounds (`==`)**: `in` matches when a note's date/time window fits completely inside a broader window (such as `.created in @today` or `.due in 2026-Q4`), `overlaps` matches any shared span, and `==` checks exact start-and-end bound equality.",
					"- **Before & after (`<`, `<=`, `>=`, `>`)**: `<` and `<=` check where the note's window ends; `>=` and `>` check where it starts.",
					'- **Calendar shifts & spans**: `+ 3w` or `- 30min` shifts a window along the calendar, and subtracting two dates (`.end - .start`) measures the duration span between them.',
					'',
					...renderIntervalComparisonDiagram(referenceTimeMs, timeZone).split('\n'),
				],
			};
		case 'uncertain-ranges':
			return {
				title: '90% Uncertain Ranges (`~low, high~` & `~low, peak, high~`)',
				bodyLines: [
					'',
					'Single-tilde `~...~` values express a smooth 90% range rather than a hard min/max cutoff:',
					'',
					'- **9 times out of 10**: `~10, 30~` centers cases smoothly around the `20` midpoint and lands between `10` and `30` about `9` times out of `10` (`5%` lower than `10`, `5%` higher than `30`).',
					'- **3-point peak & hard walls**: Add a middle peak (`~8, 12, 20~`) when cases cluster off-center near `12` with a longer tail toward `20`, and add `|` walls (`~0|8, 12, 20|30~`) when values physically cannot pass a floor or ceiling.',
					'- **Range summaries**: Read `.mean`, `.p5` (`.low`), `.p10`, `.p25`, `.p50` (`50/50` mark), `.p75`, `.p80` (`4-in-5` safe mark), `.p90`, `.p95` (`.high`), `.spread` (`p95 - p5` width), `.min`, or `.max` on any uncertain number, duration, or date.',
					'- **Independent draws (`| spawn`) vs concrete picks (`| draw`)**: Repeat `| spawn` (or `| spawn: N`) when separate items vary independently (and `1..6 | spawn` for a flat discrete uniform range); use `| draw` (or `| draw: N, replace: false`) when you want a concrete random pick.',
				],
			};
		case 'uncertain-thresholds':
			return {
				title: 'Matching Odds & Confidence Cutoffs (`>= 90%`)',
				bodyLines: [
					'',
					'Comparing an uncertain range measures the share of cases that meet the condition:',
					'',
					'- **Default `50/50` rule (`>= 50%`)**: A bare uncertain filter such as `.effort <= 15` keeps notes that meet the condition at least half the time (`>= 50%`), and `not` flips that cleanly.',
					'- **Explicit confidence cutoffs**: Wrap a condition in parentheses — `(.finish <= 2027-03-15) >= 90%` — to require `90%` odds, or read `.match`, `.early`, `.late`, and `.both` in templates.',
				],
			};
		case 'uncertain-estimate':
			return {
				title: 'Estimating from Past Notes & Branching (`| estimate` & `| choose:`)',
				bodyLines: [
					'',
					'Template filters build uncertain forecasts from past notes or yes/no branches:',
					'',
					'- **`| estimate`**: Builds a single-item uncertain range from `3+` past numbers or durations, returning `null` when fewer than `3` items exist so `| default: ~8d, 12d, 20d~` supplies a starting range on Day 1.',
					'- **`| choose: whenTrue, whenFalse`**: Picks `whenTrue` or `whenFalse` case-by-case across an uncertain condition (and when a `50/50` condition splits outcomes into `2` separate clusters, `| plot` and `| drivers` highlight the split).',
				],
			};
		case 'uncertain-drivers':
			return {
				title: 'What Sways an Outcome Most (`| drivers`)',
				bodyLines: [
					'',
					'`| drivers` ranks which uncertain inputs sway your result the most, centered on the `50/50` mark:',
					'',
					'- **One dominant bar (`> 50%` share)**: Narrowing that single bottleneck note or assumption tightens the whole forecast far more than polishing smaller inputs.',
					'- **Many small equal bars**: Separate independent ranges partially cancel each other out across a list (fast items offset slow items) unless one shared factor pushes all of them together.',
					'- **Flipped bar shades**: Brighter segments show when an input runs high (or true); softer segments show when it runs low (or false). When a higher input pulls the result down or earlier (like faster daily pace finishing sooner), the brighter segment flips to the left of the `50/50` center line.',
					'- **Head-to-head choices (`versus:`)**: Adding `versus: <alternative>` ranks factors by how much knowing each one ahead of time is worth (`0` when an input cannot change which option wins on its own).',
					'- **Plain-language coaching (`explain: true`)**: Add `explain: true` to `| plot` or `| drivers` for a collapsible plain-English walkthrough of the chart or top factors.',
				],
			};
		case 'graph-traversal':
			return {
				title: 'Following Note & Property Links (`->` and `<-`)',
				bodyLines: [
					'',
					'Link filters walk outgoing (`->`) or incoming (`<-`) connections across your vault:',
					'',
					'- **Note links vs property links**: `links -> ...`, `embeds -> ...`, and `backlinks <- ...` follow note-wide links, while `.author -> ...` or `.(Lead > Scene) -> ...` follow wikilinks stored inside a specific property.',
					'- **Step bounds**: `->` follows `1` step, `->1..3` follows `1` to `3` steps, and `->0..` includes the starting note itself (`0` steps) before walking cycle-free links.',
				],
			};
		case 'cross-query-waves':
			return {
				title: 'Chaining Queries (`query.<name>`)',
				bodyLines: [
					'',
					'Queries can build on earlier `{% query %}` blocks in the same template without repeating filters:',
					'',
					'- **Automatic ordering**: When Query B references `query.A` (for example `links -> query.A` or `.owner == query.A.file.basename`), Rhizome runs Query A first and feeds its matched notes into Query B.',
					'- **Error & cycle safety**: Circular references between queries are blocked with a clear diagnostic so templates never hang.',
				],
			};
		case 'property-coercion':
			return {
				title: 'Property Types & Value Assessment',
				bodyLines: [
					'',
					'Rhizome reads each property using a 3-step type priority without modifying your vault files:',
					'',
					'- **1. Obsidian property type**: Uses the type configured for that property name in Obsidian (`types.json`) when present.',
					'- **2. Shared frontmatter type**: Otherwise reuses a consistent type established in frontmatter across your vault.',
					'- **3. Per-value assessment**: Unassigned inline or contextual properties are assessed value-by-value against the comparison target (values that cannot be read as that type are skipped and listed under **Things to Check**).',
				],
			};
		case 'template-graph-joins':
			return {
				title: 'Joining Linked Notes in Templates (`targets`, `lookup`, `tree`)',
				bodyLines: [
					'',
					'Template filters turn link fields on matched notes into rich connected records or hierarchies:',
					'',
					'- **`| targets`**: Extracts deduplicated resolved note paths from `links`, `backlinks`, or wikilink properties.',
					'- **`| lookup`**: Joins link paths or keys against another `query.<name>` collection while preserving order.',
					'- **`| tree`**: Builds a cycle-safe `{ item, children, depth }` hierarchy from parent or child link fields.',
				],
			};
		case 'relative-headings':
			return {
				title: 'Relative Headings (`{% heading %}` and `| heading`)',
				bodyLines: [
					'',
					'Relative headings let one template or partial adapt cleanly to whatever heading depth surrounds it:',
					'',
					'- **Heading container (`{% heading %}`)**: `{% heading +1 %}` or `{% heading 2 %}` shifts the active heading depth for everything rendered inside the block and restores it at `{% endheading %}`.',
					'- **Heading filter (`| heading`)**: Renders text at the active `H1`–`H6` depth, automatically falling back to indented list items past `H6` so Markdown headings never overflow.',
				],
			};
		case 'partials-and-layouts':
			return {
				title: 'Reusable Partials & Layouts (`{% render %}` and `{% layout %}`)',
				bodyLines: [
					'',
					'Partials and layouts split templates into reusable building blocks under `partials/` and `layouts/`:',
					'',
					'- **Isolated partials (`{% render "card", item: row %}`)**: Run in an isolated variable scope — pass local variables explicitly as named arguments (`this`, `query`, and `@*` globals stay readable).',
					'- **Shared-scope layouts (`{% layout "frame" %}`)**: Wrap child `{% block name %}...{% endblock %}` overrides inside an outer frame while sharing variables; content outside named `{% block %}` tags is discarded unless the layout defines an anonymous `{% block %}{% endblock %}` slot.',
				],
			};
		case 'template-modes-virtual-this':
			return {
				title: 'Preview Modes, `from` Pinning & Staged `this`',
				bodyLines: [
					'',
					'`rhizome-sample` previews both live codeblocks and new-note templates safely in memory without touching disk:',
					'',
					'- **Live codeblock mode**: Outside `templates/`, `this` reads the current note (or the note pinned via ```` ```rhizome-sample from "Folder/Note" ````); one-time context (`@active`, `@created`, `@selection`, `@selections`, `@clipboard`, and `{% cursor %}` placement) stays inactive so live views remain deterministic.',
					'- **Simulated new-note mode**: Inside `templates/` (when no `from` note is pinned), `{% target %}` and `{% frontmatter %}` update a staged in-memory `this` note, queries that read `this.*` wait until that step before running, and `{% cursor %}` previews emitted text without moving your editor caret.',
				],
			};
		case 'cross-codeblock-exports':
			return {
				title: 'Sharing Values Across Codeblocks & Notes (`{% export %}`, `{% import %}`, `@import.*`)',
				bodyLines: [
					'',
					'Codeblocks can publish live, derived values in memory for other codeblocks, inline `◊` spans, and queries without modifying vault files:',
					'',
					'- **Top-level `{% export %}`**: `{% export expr as project.finish %}` (or `{% export finish %}`) silently publishes a value from a `rhizome` codeblock (`rhizome-sample` previews exports locally without registering them vault-wide).',
					'- **Reading via `{% import %}` & `@import.*`**: Bring an exported value or namespace subtree into scope with `{% import project.finish as deadline %}`, or read `@import.project.finish` directly inside expressions, inline `` `◊ @import.*` `` spans, and `{% query %}` filters.',
					'- **Single-owner & cycle safety**: Each exported path has a single owner across the vault — duplicate owners, scalar/namespace prefix collisions, or import cycles become unusable (`is invalid`, never `null`) and surface clickable warnings naming the conflicting notes.',
					'- **Correlated uncertainty**: Exported `~...~` ranges share aligned scenarios across every downstream consumer and trace cross-note root causes in `| drivers` (`[[Note|path]]`).',
				],
			};
		case 'tree-order':
			return TREE_ORDER_CONCEPT_CARD;
		case 'manuscript-typography':
			return MANUSCRIPT_TYPOGRAPHY_CONCEPT_CARD;
	}
}

const UNCERTAIN_CONCEPT_KEYS: ReadonlySet<ExplainConceptKey> = new Set<ExplainConceptKey>([
	'uncertain-ranges',
	'uncertain-thresholds',
	'uncertain-estimate',
	'uncertain-drivers',
]);

const UNCERTAIN_NAPKIN_SCOPE_NOTE =
	'**Scope note**: Uncertain ranges in Rhizome are designed for rough, back-of-the-napkin planning and personal decision sketching — not audited risk analysis, engineering tolerances, or financial, legal, tax, or medical advice. Treat every forecast as a structured thought experiment rather than a substitute for qualified professional judgment.';

/**
 * Renders the outer collapsed `[!abstract]- Concepts Reference (N topics)` callout containing
 * individually collapsible `> > [!info]-` topic callouts separated by single outer `>` lines.
 * Returns `""` when `triggeredConcepts` is empty.
 */
export function buildConceptsReferenceCallout(
	triggeredConcepts: ReadonlySet<ExplainConceptKey>,
	referenceTimeMs: number,
	timeZone: string,
): string {
	const ordered = EXPLAIN_CONCEPT_ORDER.filter((k) => triggeredConcepts.has(k));
	if (ordered.length === 0) {
		return '';
	}

	const firstUncertainKey = ordered.find((k) => UNCERTAIN_CONCEPT_KEYS.has(k)) ?? null;
	const header = `> [!abstract]- Concepts Reference (${ordered.length} ${ordered.length === 1 ? 'topic' : 'topics'})`;
	const out: string[] = [header, '>'];

	ordered.forEach((key, idx) => {
		if (idx > 0) {
			out.push('>');
		}
		const card = buildConceptTopicCard(key, referenceTimeMs, timeZone);
		const bodyLines =
			key === firstUncertainKey
				? [...card.bodyLines, '', UNCERTAIN_NAPKIN_SCOPE_NOTE]
				: card.bodyLines;
		out.push(...prefixNestedCalloutLines(`[!info]- ${card.title}`, bodyLines));
	});

	return out.join('\n');
}
