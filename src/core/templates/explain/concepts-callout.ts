import {
	EXPLAIN_CONCEPT_ORDER,
	type ExplainConceptKey,
	formatInlineCode,
	renderIntervalComparisonDiagram,
} from '@core/search';
import { MAX_REFERENTIAL_TOP_UP, MAX_SAMPLE_SIZE } from '../query-sampler';
import { prefixCalloutBodyLines } from './query-explain-callout';

function renderConceptCardLines(
	key: ExplainConceptKey,
	referenceTimeMs: number,
	timeZone: string,
): string[] {
	switch (key) {
		case 'epistemic-4vl':
			return [
				'- **Epistemic 4-Valued Logic (`TRUE` / `FALSE` / `VACUOUS` / `INVALID`)**: Open-World user properties (`.prop`, `properties.prop`, `.(Classifier)`) evaluate to `VACUOUS` when missing/empty and `INVALID` when `types.json` coercion fails; `not` and `!=` preserve `VACUOUS` and `INVALID` (`{% query %}` and `| where:` retain only `TRUE`, while `| reject:` retains `FALSE`, `VACUOUS`, and `INVALID`). Closed-World document fields (`file.*`, `tags`, `tasks`, `headings`, `links`, `embeds`, `blocks`, `backlinks`, `search(...)`) evaluate in crisp 2-valued logic (`TRUE` / `FALSE`). Use 2-valued `is [not] null | present | missing | valid | invalid` to test epistemic states explicitly.',
			];
		case 'classifier-selectors':
			return [
				'- **Classifier Selectors (`.(<Classifier>)`)**: Matches frontmatter and inline property occurrences by `(key, case-insensitive ordered context subsequence)`, supporting alternates (`|`), context chains (`>`), standalone `*` wildcards (`.(* > Inciting Incident)`), and DAG evaluation without an outcome cap.',
			];
		case 'prose-search':
			return [
				'- **Positional Block-Aligned Prose Search (`search(...)`)**: Tokenizes unmasked note prose with stopword-gap preservation. All items inside a single `search(...)` call must co-occur within the **same logical block** (`near: N` bounds the token span `maxEnd - minStart <= N`; `"stem*"` matches exact prefixes; `fuzzy: 1 | 2` applies bounded Levenshtein matching to unstarred words; `#tag` items require an inline tag in that same block).',
			];
		case 'temporal-intervals':
			return [
				'- **Half-Open Temporal Intervals & Timezone Resolution (`[start, end)`)**: Every date (`YYYY-MM-DD`), month/year/week grain, relative anchor (`@today`, `@thisweek`, `@now`), and range expands into a half-open interval `[start, end)` anchored to local midnight in the active IANA timezone (' +
					formatInlineCode(timeZone) +
					') before converting to UTC epoch milliseconds (`==` checks containment `D ⊆ Q`).',
				...renderIntervalComparisonDiagram(referenceTimeMs, timeZone)
					.split('\n')
					.map((l) => `  ${l}`),
			];
		case 'graph-traversal':
			return [
				'- **Graph Traversal & Hop Bounds (`-->`, `<--`, `{m,n}`)**: Graph filters follow resolved note links (`links`, `embeds`, `backlinks`, or frontmatter/inline property links) along cycle-free simple paths within the specified hop bounds (`0` hops includes reflexive self-matches).',
			];
		case 'cross-query-waves':
			return [
				'- **Cross-Query `query.<name>` Dependency Waves**: Static queries referencing `query.<name>` execute in topological Pass-1.5 waves. In `rhizome-sample`, downstream `query.<name>` filters receive the full unsampled upstream match set so graph reachability stays exact even when `query.<name>` is sampled for template rendering.',
			];
		case 'property-coercion':
			return [
				'- **Property Type Resolution & Coercion (`types.json`)**: Property keys resolve against the vault `types.json` registry (`text`, `multitext`, `number`, `checkbox`, `date`, `datetime`), built-in virtual `file.*` types, or default `text`. Note values that cannot coerce to the configured type are skipped during matching and surfaced above as coercion warnings.',
			];
		case 'template-graph-joins':
			return [
				`- **Template Graph Joins (\`targets\`, \`lookup\`, \`tree\`)**: \`targets\` extracts deduplicated resolved target paths from a note or array; \`lookup\` joins keys against a query collection while preserving order; \`tree\` assembles cycle-safe parent/child hierarchies. \`rhizome-sample\` augments each query sample with up to \`${String(MAX_REFERENTIAL_TOP_UP)}\` referentially linked records (\`<= ${String(MAX_SAMPLE_SIZE)}\` total) so cross-query joins stay connected.`,
			];
		case 'relative-headings':
			return [
				'- **Relative Headings (`{% heading %}` & `| heading`)**: The active heading level initializes from the enclosing Markdown heading above the codeblock (`H0` at document root), adjusts across `{% heading <Expr> %}` blocks (`1..6`, `"promote"`, `"demote"`), clamps Markdown headings to `H1..H6`, and falls back to indented list items past `H6`.',
			];
		case 'partials-and-layouts':
			return [
				'- **Partials (`{% render %}`) vs. Layouts (`{% layout %}`)**: `{% render %}` executes partials in an **isolated variable scope** (outer `assign`/`capture` variables are invisible unless passed explicitly, while read-only globals `query`, `this`, `@now`, `@today`, `@frontmatter`, `@target`, `@input`, and heading state remain shared). `{% layout %}` shares the outer variable scope and renders named `{% block %}` overrides into the layout frame.',
			];
		case 'template-modes-virtual-this':
			return [
				'- **Template Execution Modes & Virtual `this`**: Notes inside `templatesFolder` (without a pinned `from "<path>"` fence) preview in simulated `"newNote"` mode (`@trigger == "newNote"`), staging `{% target %}` and `{% frontmatter %}` in memory without writing files and re-normalizing virtual `this` before Pass-2 lazy `this` queries execute. Notes inside `templatesFolder`, `partialsFolder`, and `layoutsFolder` are excluded from vault search results.',
			];
	}
}

/**
 * Renders the single deduplicated, collapsed `> [!abstract]- Concepts Reference (<N> topics)`
 * callout at the bottom of the `rhizome-sample` Explain Stack, or `""` when `0` concepts fired.
 */
export function buildConceptsReferenceCallout(
	triggeredConcepts: ReadonlySet<ExplainConceptKey>,
	referenceTimeMs: number,
	timeZone: string,
): string {
	const ordered = EXPLAIN_CONCEPT_ORDER.filter((key) => triggeredConcepts.has(key));
	if (ordered.length === 0) {
		return '';
	}

	const noun = ordered.length === 1 ? 'topic' : 'topics';
	const header = `> [!abstract]- Concepts Reference (${String(ordered.length)} ${noun})`;
	const bodyLines: string[] = [];

	ordered.forEach((key, idx) => {
		if (idx > 0) {
			bodyLines.push('');
		}
		bodyLines.push(...renderConceptCardLines(key, referenceTimeMs, timeZone));
	});

	return [header, ...prefixCalloutBodyLines(bodyLines)].join('\n');
}
