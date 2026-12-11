## Language Development Principles

These principles guide the design of Rhizome's two languages: the query
language and the template language. Like `docs/principles.md`, they are not
absolute, but any deviation should be well-reasoned.

The two baseline guidelines are:

- **Query:** a Liquid-harmonized, four-valued filter language over indexed note
  metadata (`.property`, `.(Classifier)`, `file.*`, `#tags`, tasks, headings,
  links/backlinks, graph hops `->` / `<-`, and block-scoped `search(...)`),
  separating Closed-World structural collections from Open-World user
  properties so missing or mistyped values never produce false positives under
  `not` or `!=`.
- **Template:** close parity with LiquidJS, unified under a single expression
  and `<ArgList>` grammar across tags, filters, conditionals, and `` `◊ ...` ``
  inline expressions—with first-class temporal values and durations, declarative
  pipeline shaping (`where`, `sort`, `group`, `cumulative`, `pivot`, `pick`,
  `table`, `list`, `heading`), and safe one-time note creation/editing.

The guidelines below are organized into four layers: the boundary between the
two languages, Query, Template, and cross-cutting user experience.

---

### 1. Select vs. Shape

The biggest risk in a dual-language system is feature bleed—either turning the
query language into a clunky SQL/aggregates engine or forcing users to write
`{% for %}` + `{% if %}` loops in Liquid to filter notes.

- **Select vs. Shape:** Query narrows the candidate set; Template shapes the
  result.
  - If an operation decides _which vault entities_ are in play based on
    indexed metadata, it belongs in **Query**.
  - If an operation sorts, groups, aggregates, pivots, formats, or projects
    those matched records into Markdown, it belongs in **Template**.

### 2. One Seam, One Contract

- **One seam, one contract:** one canonical data contract across the seam.
  - The output of a `{% query %}` block should always be a predictable,
    inspectable structure (matched documents, normalized properties, plus
    query/property diagnostics and explain plans).
  - A user who isn't sure what a query returned should be able to pipe any
    query result or sub-property into a debug/inspection filter (e.g.,
    `| json`) and immediately see the exact shape they are working with.

### 3. Same Word, Same Meaning

- **Same word, same meaning:** shared semantics for shared concepts.
  - Temporal literals/anchors (`@today`, `2026-01..2026-03`, half-open
    intervals `[start, end)`), property coercion rules, reserved host/query
    keywords (`this`, `query.<name>`), and comment syntax (`{% # ... %}`) must
    behave identically whether written inside `{% query %}` or in surrounding
    Liquid expressions. A date or property should never mean one thing during
    filtering and another thing during rendering.

---

## Query Language

### 4. Harmonized Expression Grammar

- **One expression grammar across Query and Template:**
  - Property selectors (`.prop`, `."Space Key"`, `.(Classifier)`), boolean
    keywords (`and`, `or`, `not`), comparison operators (`==`, `!=`, `<`, `<=`,
    `>`, `>=`, `contains`, `matches`), `is [not] ...` state checks, arithmetic
    (`+`, `-`, `*`, `/`, `%`), and `#tag` hierarchical prefix shorthands work
    with the exact same syntax and 6-level operator precedence in `{% query %}`,
    `| where:`, `{% if %}`, and `` `◊ ...` `` inline expressions.

### 5. Explicit Targets Only

- **Explicit targets only (no accidental full-text fallbacks):**
  - Bare words or standalone arithmetic without a predicate fail fast at compile
    time with an actionable hint (suggesting `.property`, `#tag`, `file.*`, or
    `search("...")`) rather than silently matching nothing or guessing a field.

### 6. Vault Types Rule

- **Three-tier property typing honoring Obsidian's Property Type Registry:**
  - Comparisons (`<`, `<=`, `>`, `>=`, `==`, `!=`) honor `.obsidian/types.json`
    (`number`, `date`, `datetime`, `checkbox`, `text`, `multitext`) first,
    propagate consistent YAML frontmatter types one-way to unassigned inline
    occurrences second, and assess standalone numbers, booleans, and ISO dates
    per occurrence third—without ever mutating `.obsidian/types.json`.
  - Obsidian's system metadata (`tags`, `aliases`, `cssclasses`, including
    forgiving normalization of legacy singular `tag`, `alias`, `cssclass`) is
    promoted directly to first-class Closed-World collections.

### 7. Judge the Query, Not the Vault

- **Forgiving on vault chaos, strict on query syntax ("Judge, don't
  sentence"):**
  - _Query syntax errors_ (typos in operators, incompatible explicit property
    types, legacy `@this` / `AND` / single `=` constructs) are caught in Pass 1
    with source spans and fix-it hints.
  - _Vault data errors_ (a note where `priority: TBD` fails numeric coercion)
    must **never** crash the query or abort rendering. Instead, Open-World user
    properties evaluate across four states (`TRUE`, `FALSE`, `VACUOUS`,
    `INVALID`) so missing and malformed values neither match nor flip to `TRUE`
    under `not` / `!=`, while remaining inspectable via `is missing` /
    `is invalid` and `rhizome-sample` diagnostics.

### 8. Pin the Clock

- **Pinned reference time per execution (event-driven, never timer-polled):**
  - All relative temporal anchors (`@now`, `@today`, `@thisweek`, `@today+7d`,
    etc., in both queries and templates) resolve against a single
    pinned timestamp for the entire query/template render pass so results are
    deterministic and cacheable.
  - Rendered `rhizome` codeblocks do **not** run background wall-clock timers
    or polling intervals to auto-refresh as time passes; re-evaluation happens
    only in response to vault/metadata/template changes or an explicit
    user-initiated refresh.

### 9. Structural Items and Block-Scoped Prose

- **Discrete structural items plus explicit block-aligned `search(...)`:**
  - Queries operate over indexed structural collections (`tasks`, `headings`,
    `links`, `embeds`, `blocks`, `backlinks`) via correlated `{ ... }`
    subqueries and graph arrows (`->`, `<-`), while prose phrase, stem-prefix
    (`"consolidat*"`), proximity (`near:`), and co-located `#tag` matching is
    isolated inside explicit `search(...)` clauses backed by an incremental
    cache—never scanning raw files from disk during query evaluation.

---

## Template Language

### 10. Works Everywhere It's Allowed

- **Orthogonality ("If an expression works in `{{ ... }}`, it works
  everywhere"):**
  - Standard Liquid frustrates users because filter chains or deep paths work
    in `{{ output }}` but fail inside `{% if %}`, `{% for %}`, or filter
    arguments. Supporting deep `.path` lookups and inline filter/selector
    expressions uniformly across tags, conditionals, loops, and filter
    parameters eliminates the #1 source of Liquid boilerplate
    (`{% assign temp = ... %}`).

### 11. Pipeline Over Loops

- **Pipeline-first data shaping over imperative loop gymnastics:**
  - In standard Liquid, grouping, multi-key sorting, aggregating, or reshaping
    nested arrays requires deeply nested `{% for %}` loops and
    string-splitting hacks.
  - Rhizome's template filters (`group` with named rollups, `cumulative`,
    `sort`, `pick`, `where`, `map`, `flatten`, `unique`, `lookup`, `tree`)
    should let users express _data transformations_ declaratively in a pipeline
    (`query.items | where: ... | group: .act, sum: .words | sort: ...` or
    `query.scenes | sort: .chapter | cumulative: sum: .words`), reserving
    `{% for %}` loops strictly for final layout emission.

### 12. Dates Are Values

- **First-class temporal values, not stringified dates:**
  - Dates and intervals flowing from frontmatter or queries should remain rich
    temporal objects (`TemporalDrop` / intervals) all the way through
    comparison, range checks (`in`), sorting, bucketing, and arithmetic—
    converting to formatted text only at final output.

### 13. Render for the Medium

- **Markdown-native and Obsidian-native output primitives:**
  - Because the target medium is always Obsidian Markdown (tables, callouts,
    wikilinks, task lists, frontmatter properties, embeds), built-in filters
    should handle the finicky parts of Markdown generation automatically:
    - Escaping pipe characters and newlines inside Markdown table cells.
    - Formatting `[[wikilinks|aliases]]` and `#tags` cleanly from file objects
      or paths.
    - Turning shaped JSON/hierarchical groups (such as multi-level `group`
      buckets, `tree` hierarchies, or explain plans) into Markdown tables, nested lists, or callouts
      without repetitive boilerplate.

### 14. Chaos-Tolerant Paths

- **Null-safe and chaos-tolerant navigation:**
  - Vault notes have missing keys, scalar-vs-single-element-list
    inconsistencies in YAML, and mixed types. Deep path traversal and
    collection filters should treat missing properties and `null` gracefully
    without throwing runtime exceptions, and normalize singletons vs. arrays
    predictably when filtering or grouping.

---

## Cross-Cutting Ergonomics and Guardrails

### 15. Explain Yourself

- **Self-diagnosing by default (` ```rhizome-sample ` workbench and inline diagnostics):**
  - When a user asks _"Why didn't my note show up?"_, _"Why is the output blank?"_,
    or _"Why did this sort strangely?"_, the language itself should answer the
    question in plain English without compiler jargon—by switching a codeblock
    fence to ` ```rhizome-sample ` to inspect a bounded, referentially intact
    `Sample preview` (including explicit `[!danger]+` callouts for empty,
    whitespace-only, or failed previews) above a teaching-first stack of
    `Template Walkthrough`, per-query `Query <name>` walkthroughs, and nested
    `Concepts Reference` topic cards, rather than forcing the user into the
    developer console.

### 16. Render Never Writes

- **Pure, side-effect-free evaluation:**
  - Rendering a template or running a query must be strictly read-only and
    deterministic for a given vault snapshot and reference timestamp.
    Templates never mutate vault files or frontmatter as a side effect of
    rendering.

### 17. Cache-Sized

- **Mobile-safe, bounded resource footprint:**
  - Because Obsidian runs on mobile devices (`isDesktopOnly: false`), queries
    and synchronous expressions operate strictly against in-memory caches
    without reading raw note bodies from disk (reserving on-demand disk reads
    for explicit asynchronous Pass 2 `| content` pipelines under bounded render
    limits).

### 18. Language Over Settings

- **Express behavior in the language, never in global plugin toggles:**
  - Whenever users need control over formatting, sorting, grouping, empty/null
    fallbacks, target paths, tab focus (`active` / `closed`), or host pinning
    (`from "..."`), design a composable clause, tag option, or filter argument
    rather than adding a setting to `RhizomeSettingTab`.

---

## The Six-Question Test

Whenever a new operator, tag, or filter is proposed, evaluate it against these
six questions:

1. **Select or Shape?** Does this belong in Query (candidate selection) or
   Template (shaping and rendering)?
2. **Would they guess it?** Would a user familiar with Obsidian properties and
   Liquid guess this syntax on their first try?
3. **Is it orthogonal?** Does it work orthogonally to the rest of the language
   (deep paths, temporal intervals, filter chains, and `` `◊ ...` `` inline
   expressions)?
4. **What breaks?** What happens when it encounters a note with missing,
   mistyped, or chaotic frontmatter?
5. **Does it save boilerplate?** Does it save the user from writing imperative
   `{% assign %}` / `{% for %}` boilerplate to produce Obsidian Markdown?
6. **Language, not toggle?** Does it keep behavior explicit in the vault rather
   than introducing a global plugin setting?
