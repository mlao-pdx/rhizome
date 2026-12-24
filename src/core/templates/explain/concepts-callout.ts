import {
	EXPLAIN_CONCEPT_ORDER,
	type ExplainConceptKey,
	renderIntervalComparisonDiagram,
} from '@core/search';
import type { QuerySampleMetrics } from '../query-sampler';
import { prefixNestedCalloutLines } from './list-formatter';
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
		/\|\s*(?:estimate|plot|drivers|dist|cmp)\b/.test(source) ||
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
				title: 'Calibrated 90% Uncertain Ranges (`~low, high~` & `~low, likely, high~`)',
				bodyLines: [
					'',
					'Single-tilde `~...~` values represent calibrated 90% confidence ranges rather than hard cutoffs:',
					'',
					'- **90% bounds (`P5` to `P95`)**: `~10, 30~` places `10` at the 5th percentile and `30` at the 95th percentile (`10%` of plausible outcomes naturally fall outside `[10, 30]`).',
					'- **3-point most-likely mode & hard walls**: `~8, 12, 20~` peaks at `12`, while optional `|` walls (`~0|8, 12, 20|30~`) clamp physical minimums or maximums.',
					'- **Range summaries**: Read `.mean`, `.p5`, `.p50` (median), `.p80`, `.p95`, `.min`, or `.max` on any uncertain number, duration, or date range.',
				],
			};
		case 'uncertain-thresholds':
			return {
				title: 'Matching Odds & Confidence Thresholds (`>= 90%`)',
				bodyLines: [
					'',
					'Comparing an uncertain range evaluates the share of scenarios that satisfy the condition:',
					'',
					'- **Default `>= 50%` rule**: A bare uncertain filter such as `.effort <= 15` keeps notes that match in at least half (`>= 50%`) of scenarios, and `not` flips that cleanly.',
					'- **Explicit confidence thresholds**: Wrap a condition in parentheses — `(.finish <= 2027-03-15) >= 90%` — to require `90%` confidence, or inspect `.match`, `.early`, `.late`, and `.both` in templates.',
				],
			};
		case 'uncertain-estimate':
			return {
				title: 'Historical Estimation & Scenario Branching (`| estimate` & `| choose:`)',
				bodyLines: [
					'',
					'Template filters build uncertain forecasts from vault history or conditional branches:',
					'',
					'- **`| estimate`**: Fits a single-item uncertain forecast from `3+` historical numbers or durations, returning `null` when `n < 3` so `| default: ~low, likely, high~` supplies an initial range on Day 1.',
					'- **`| choose: whenTrue, whenFalse`**: Selects `whenTrue` or `whenFalse` per scenario across an uncertain condition (or picks the winning branch directly when the condition is crisp).',
				],
			};
		case 'uncertain-drivers':
			return {
				title: 'Reading Sensitivity Drivers (`| drivers`)',
				bodyLines: [
					'',
					'`| drivers` ranks upstream uncertain inputs by Spearman rank-correlation share (`rho^2`), conditional swing (`↓` low / `✕︎` false vs `↑` high / `✓︎` true), or decision information value (`versus:`):',
					'',
					'- **One dominant bar (`> 50%` share)**: Narrowing that single bottleneck note or assumption tightens the forecast far more than refining smaller inputs.',
					'- **Many equal small bars**: Independent ranges diversify across items (`sqrt(N)` shrinkage), though systematic bias shared across every note does not cancel out.',
					'- **Opposite-sign bar (`polarity == "negative"`)**: Higher values of that input pull the outcome down or earlier (for example, faster daily pace shortening completion time), flipping the brighter `↑` segment and readout to the left and the softer `↓` segment to the right.',
					'- **Decision-Flip (`<= deadline`) & Information Value (`versus:`)**: On a comparison, bars crossing `50%` can flip the call; with `versus: <alternative>`, rows rank by expected decision value (`evppi`, showing `0` when an uncertain input never flips which option wins).',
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
	}
}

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

	const header = `> [!abstract]- Concepts Reference (${ordered.length} ${ordered.length === 1 ? 'topic' : 'topics'})`;
	const out: string[] = [header, '>'];

	ordered.forEach((key, idx) => {
		if (idx > 0) {
			out.push('>');
		}
		const card = buildConceptTopicCard(key, referenceTimeMs, timeZone);
		out.push(...prefixNestedCalloutLines(`[!info]- ${card.title}`, card.bodyLines));
	});

	return out.join('\n');
}
