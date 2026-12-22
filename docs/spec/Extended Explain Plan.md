# `rhizome-sample` Codeblock & Unified Explain Workbench — Design Specification

## 1. Motivation & Goals

As Rhizome's query language (graph traversal arrows `->` / `<-`, hop quantifiers, `{ ... }` subqueries, `query.<name>` wave dependencies) and template language (`| lookup`, `| targets`, `| group`, `| cumulative`, `| tree`, `| table`, `{% layout %}`, `{% render %}`, `{% target %}`, `{% frontmatter %}`) grow more expressive, an inline `{% query <name> explain %}` modifier is no longer the right diagnostic primitive:

1. **Inline `explain` mutates template output:** Emitting an explain plan directly into the template stream at the `{% query %}` declaration site breaks surrounding layouts, tables, and partials.
2. **Markdown footnote collisions & callout fragility:** Multiple `explain` outputs emit colliding `[^1]` definitions, and Markdown footnotes do not render reliably across Obsidian blockquote callout boundaries.
3. **Blindness at the Query–Template seam:** Users most frequently get lost _between_ queries (`query.<name>` waves), across **virtual `this` mutations & lazy Pass-2 `this` queries** when authoring templates inside `templatesFolder` (or pinned `from "<path>"` hosts), and _inside_ Liquid pipelines (`| lookup`, `| where`, `| group`, `| cumulative`, `{% frontmatter %}` selectors, `{% render %}` scope isolation)—places a single-query static explain cannot see.
4. **Heavy-render fear while authoring:** Iterating on a codeblock in a large vault risks triggering massive Liquid renders, Chromium table layout stalls, or 200 KB PrismJS syntax-highlighting hangs.

### Solution Overview

Replace the per-query `explain` tag option with a dedicated second fenced codeblock flavor: **`rhizome-sample`**.

Across Rhizome's three execution surfaces (`@trigger: 'dynamicCodeblock' | 'newNote' | 'atCursor'`):

- **` ```rhizome ` (`dynamicCodeblock` & template-folder live preview)** — Production rendering mode. Executes full queries (subject to `cutoff:`), renders the template output directly (using non-mutating `newNote` simulation when mounted without `from "<path>"` inside `templatesFolder`, `partialsFolder`, or `layoutsFolder`), and surfaces compact `[!danger]` callouts only on compile/render errors (plus `[!warning]-` on runtime `cutoff` truncation).
- **` ```rhizome-sample ` (Live authoring & diagnostic workbench)** — Evaluates the full query DAG in memory (including static pre-template queries and inline `this` queries when authoring inside `templatesFolder`, `partialsFolder`, or `layoutsFolder`), renders the template against a deterministic, referentially-aware sample (`100` evenly spaced base notes, up to `500` with linked-note top-up), and presents a two-region workbench:
  1. **Top `Sample preview` region** — Displays a compact header bar (`Sample preview` badge + query/note count summary), host/target/tab-mode pills (`From: <fromPath>` when fence `from "<path>"` is set; `Target: <targetPath>`, optional `.docx` `Format: manuscript | vellum` + `Mode: create | if_missing | replace`, and `Tab: <tabMode>` when previewing inside template folders without `from "<path>"`) and a collapsed `Simulated Frontmatter (YAML)` callout (or `Simulated Document Properties & Title Page` on `.docx` targets; see [`Docx Export.md`](./Docx%20Export.md) §5.1) when previewing inside template folders without `from "<path>"`, and an isolated preview body rendering the unwrapped Markdown output—or an expanded `[!danger]+` callout distinguishing `0`-character empty output (`Empty sample output`), non-empty whitespace-only output (`Blank sample output (whitespace only)` with exact character and line counts), and syntax/runtime failures (`Sample preview unavailable`), checked independently of staged frontmatter.
  2. **Bottom Explain Stack** — Floats any failed `[!danger]+` callouts to the top (expanded), and otherwise presents collapsed (`-`), plain-language callouts in **teaching-first order**:
     - **`Template Walkthrough`** — Starts with a deterministic whole-template **`**Summary**`** paragraph, followed by **`**Steps**`** pairing clean fenced `liquid` code chunks with `1.`-numbered sub-steps, inside-out `{% layout %}` slot assembly, `<li>`-indented `[!abstract]-` isolated-scope boxes for `{% render %}` partials, and `[~1.2 KB]` extrapolated size badges.
     - **`Query <name>`** (one per query in execution order) — Summarizes provenance, execution timing, matched/sampled note counts, and a condensed `Date & Time Reference`, followed by a single line-numbered `rhizome-query` **`**Query Code**`** block, a plain-language `1.`-numbered **`**How Notes Match**`** condition tree, and `1.`-numbered **`**Things to Check**`** diagnostics.
     - **`Concepts Reference`** — A single `> [!abstract]- Concepts Reference (<N> topics)` container wrapping each triggered Rhizome concept in its own collapsed nested `> > [!info]- <Topic>` callout.
- **Run-once template commands (`newNote` via _Create note from template_ & `atCursor` via _Insert from template_)** — Discover and execute both ` ```rhizome ` and ` ```rhizome-sample ` top-level blocks inside `templatesFolder` identically as full, unsampled production renders with zero workbench chrome, so template authors can leave template notes in `rhizome-sample` mode permanently while running them directly.

---

## 2. Retirements, Pass-2 `{% query %}` Role & Mode-Specific Error Handling

Because Rhizome is pre-release with no legacy installed base:

1. **Remove `explain` from `{% query %}` while Preserving Pass-2 Lazy Evaluation:**
   - Remove the `explain` keyword option from `parseQueryTagArgs` and `ExtractedQueryBlock`, and remove inline `env.explainQuery(...)` emission from `QueryBlockTag.render()`.
   - `{% query <name> [cutoff: <int>] %} ... {% endquery %}` emits **zero characters to `emitter`** during Pass 2, while **preserving** `QueryBlockTag.render(ctx)`'s Pass-2 lazy query execution hook (`env.lazyQueryNames` / `env.runLazyQuery` updating `env.payload` and `state.rootRecord['query']` against `TemplateTargetState.virtualDoc` in `newNote` mode).
   - If a user writes `{% query tasks explain %}`, `parseQueryTagArgs` rejects `explain` (`INVALID_QUERY_TAG_ARGS`) with an actionable hint directing them to switch the codeblock fence to ` ```rhizome-sample `.
   - Update `docs/language-principles.md` §15 ("Explain Yourself") during implementation to reference ` ```rhizome-sample ` instead of `{% query name explain %}`.
2. **Unified Query & Template Error Contract across All Four Modes:**
   - Previously, `maskQueryBlockBodies` blanked query interiors during Pass 1 and `QueryBlockTag.render()` fell back to writing `env.explainQuery(...)` inline when `!hasPayloadKey` while `renderParsedRhizomeTemplate` returned `ok: true`.
   - Instead, in production modes, any query compilation failure (Pass-1.5 static or Pass-2 lazy) short-circuits rendering with `TemplateRenderResult.ok = false` (no partial Pass-2 body output), structured `TemplateDiagnostic` items mapped to `ExtractedQueryBlock.bodySpan` and `file`, and concise `[!danger] Query Error` callouts in `res.markdown` (matching `formatTemplateDiagnosticsMarkdown` with 1-based line/column, source file provenance, `‼️...‼️` caret snippets, and fix hints—where `VaultLiquidFs` keeps `fileSources` bound to extracted `block.source` so `computeCodeBlockSentinelHash` stays invariant to surrounding prose/frontmatter edits, and pairs it with `fileLineOffsets` set to `block.bodyStartLine - 1`—or `0` with `rawContent` on pre-extraction fence/cardinality failures—passing `'\n'.repeat(lineOffset) + blockSource` and `startLine + lineOffset` into `formatSourceCaretSnippet` so external partial/layout diagnostics report true 1-based `.md` vault line numbers):
     - **`dynamicCodeblock` (` ```rhizome `):** Renders `res.markdown` (`[!danger]` template or query error callouts).
     - **`newNote` (`executeCreateNoteFromTemplate`):** All-or-nothing preflight—any `!res.ok` (template syntax/render error or query compile error) aborts with **zero** vault file or folder writes and opens `TemplateErrorModal` with a 1-click **Open template** jump.
     - **`atCursor` (`executeInsertFromTemplate`):** Removes `TemplateErrorModal` (`src/adapters/template-runner.ts`); always collects `res.markdown` across blocks (including `[!danger]` template or query error callouts, matching `dynamicCodeblock` display) and inserts the `\n\n`-joined Markdown via a single idiomatic `editor.replaceSelection(joinedMarkdown)` call so one Undo (`Cmd+Z` / `Ctrl+Z`) reverts the entire insertion.
     - **`rhizome-sample` workbench:** Does **not** short-circuit Pass 2 on query compile errors; binds failed queries to `[]` so healthy queries and the template body still render in Sample Preview while surfacing `[!danger]+ Query '<name>' — <N> error(s) (Not executable)` in the Explain Callout Stack.
3. **Remove Markdown Footnotes (`[^N]`) from Explain Output:**
   - Retire `FootnoteRegistry` inline `[^N]` markers and definitions from explain plans.
   - Surface type/interval/timezone metadata inline where concise, and collect non-trivial concept explanations into the single deduplicated **Concepts Reference** callout at the bottom of `rhizome-sample`.
4. **Reshape `explainQuery` for Internal Workbench Use:**
   - Refactor `explainQuery` / `explainVaultQuery` as needed to return structured sections + referenced concept keys (or callout-ready Markdown) without external console-testing constraints.

---

## 3. Shared Fence Scanner, Runner Parity, Caching & Crash Quarantine

### 3.1 Shared Top-Level Fence Scanner, Editor & Runner Parity

- Update `RHIZOME_INFO_RE` in `src/core/templates/template-blocks.ts` from `/^rhizome(?:\s|$)/i` to `/^rhizome(?:-sample)?(?:\s|$)/i`, and expose `flavor: 'rhizome' | 'rhizome-sample'` and optional `fromPath: string | null` (`rhizome[-sample] [from "<vault-path>"] [active|closed]`) on `FenceScanState`, `TopLevelRhizomeBlock`, and `FencedRhizomeBlock` (`src/adapters/codemirror/rhizome-code-blocks.ts`).
- `findRhizomeCodeBlocks` (CodeMirror 6), `discoverExecutableTemplates` (`TemplatePickerModal`), and `prepareTemplateSession` (`template-runner.ts`) all recognize both `rhizome` and `rhizome-sample` fences:
  - In the editor, `rhizome-sample` receives 100% verbatim CM6 syntax highlighting, `@codemirror/lint` squiggles, and hover diagnostic tooltips (including Pass-1 `from "<path>"` validation and mutual exclusion with `{% target %}`).
  - During run-once `newNote` (`executeCreateNoteFromTemplate`) and `atCursor` (`executeInsertFromTemplate`) execution, `rhizome-sample` blocks inside `templatesFolder` execute as full, unsampled production `rhizome` blocks without workbench UI.

### 3.2 Flavor-Scoped Caching, `isTemplatePreview` & Crash Quarantine (`RenderSentinelStore`)

- Register `rhizome-sample` via `this.registerMarkdownCodeBlockProcessor('rhizome-sample', ...)`.
- **Simulated `newNote` Preview inside Template Folders (`isTemplatePreview`):**
  - When a `rhizome-sample` (or `rhizome`) codeblock without an explicit `from "<path>"` is mounted in a note inside `templatesFolder`, `partialsFolder`, or `layoutsFolder` (`isTemplatePreview = isPathInTemplateFolders(sourcePath, folderConfig) && fromPath === null`; see `docs/spec/One-time Templates.md` `I003`, whereas `TemplatePicker` and `TemplateMapping` remain strictly `isPathInTemplatesFolder`), it constructs the non-mutating `newNote` preview runtime context (`buildNewNotePreviewRuntimeContext`: `trigger: 'newNote'`, `template` metadata snapshot with `template.folders.*`, and a fresh per-block `TargetPathClaimRegistry` seeded against on-disk vault files).
  - **Multi-block isolation boundary:** Each mounted `rhizome-sample` codeblock runs an independent `MarkdownPostProcessor` lifecycle with its own `TargetPathClaimRegistry` against existing vault files (cross-block unsaved claims only pair up during `executeCreateNoteFromTemplate`). Never introduce shared mutable global claim state across independent DOM mounts.
- **Caching & Crash Quarantine:**
  1. **`computeCodeBlockSentinelHash`** (`RenderSentinelStore`):
     - Include `flavor` (`'rhizome'` vs `'rhizome-sample'`) and resolved `fromPath` in the sentinel hash (hashing extracted `block.source` entries in `fileSources` for referenced partials/layouts so prose/frontmatter edits outside a partial's or layout's single `rhizome[-sample]` fence never churn sentinel hashes). `rhizome-sample` **neither bypasses nor relaxes** crash quarantine, `TEMPLATE_RENDER_LIMIT_MS` (`5,000 ms`), `TEMPLATE_MEMORY_LIMIT` (`32 MB`), or `MAX_TEMPLATE_OUTPUT_CHARS` (`3.25 MiB`). A pathological template loop such as `{% for i in (1..99999999) %}` is still caught and quarantined.
     - Because `flavor` is part of the hash, if a heavy ` ```rhizome ` block is quarantined due to 12,000 records stalling DOM layout, changing the fence to ` ```rhizome-sample ` hashes to a fresh identity—giving the block a safe new life on ~100 sampled records so the author can diagnose and fix it.
  2. **`CodeBlockRenderCache`**:
     - Outside template folders (or when `from "<path>"` is set; `!isTemplatePreview`), key Pass-2 render cache entries by `flavor` and resolved `fromPath` so switching between `rhizome` and `rhizome-sample` (or mounting blocks with distinct `from` paths in the same note) never cross-pollutes cached renders. (Pass-1 AST cache remains shared since template/query parsing is identical.)
     - Inside template folders when `from "<path>"` is omitted (`isTemplatePreview`), **bypass `CodeBlockRenderCache`** (matching `rhizome`) because live `template.folders.*` rung resolution and on-disk collision checks depend on live workspace/vault directory state.

---

## 4. Deterministic Referentially-Aware Sampling (`100` Base, `500` Ceiling)

### 4.1 Unsampled In-Memory Evaluation & Hybrid Static + Lazy Partitioning

1. **Standard Single-Stage Flow (`trigger: 'dynamicCodeblock'`):**
   - Execute `runVaultQuery` **unsampled** across all topological DAG waves in Pass 1.5 against `NormalizedDocumentCache` and `VaultGraphSnapshot` (using the hosting note—or pinned `from "<path>"` note, falling back to an empty `NULL_MATCH_PROTO` snapshot when missing on disk—as `this`), recording full matched document paths in `uncutQueryPaths`, exact match counts (`YYYY` in `sampled XXX of YYYY`), and complete vault property coercion diagnostics before applying two-phase RI sampling (§4.3).
2. **Hybrid Static + Lazy Pass-2 Flow (`trigger: 'newNote'` in `isTemplatePreview`):**
   - `partitionNewNoteQueries` splits extracted queries into Pass-1.5 `staticQueries` (no direct `this` or transitive `query.<lazy>` dependency) and Pass-2 `lazyQueryNames` (depends on `this` or transitively on another lazy query), pre-seeding `query.<lazyName> = Object.freeze([])` before Pass 2.
   - **Stage A — Pass-1.5 `staticQueries`:** Execute `staticQueries` unsampled; store full pre-cutoff matched paths in `uncutQueryPaths` (`extractMatchedDocumentPaths`, preserving exact `query.<name>` wave inputs for downstream lazy queries); run Phase-1 stride (`<= 100`) and Phase-2 RI top-up (`<= 500`) across `staticQueries`, retaining `LinkedPaths` seeded from their `Base_i` sets.
   - **Stage B — Pass-2 `lazyQueryNames` (`QueryBlockTag.render`):** As Liquid control flow reaches each lazy `this` query (after preceding `{% target %}` / `{% frontmatter %}` mutations have updated `state.virtualDoc`), execute it unsampled against current `state.virtualDoc` and `uncutQueryPaths` (`priorQueryPaths`); record its full matched paths in `uncutQueryPaths`, capture its full match count `M`, coercion diagnostics, and active virtual `this` snapshot; then apply `effectiveCutoff` vs. Phase-1 stride (`<= 100`) + Phase-2 RI top-up (`<= 500` against `LinkedPaths`, contributing `Base_lazy`'s links to `LinkedPaths` for any subsequent lazy queries) before binding `state.rootRecord['query'][name]`.

### 4.2 Effective Limit Precedence (`cutoff` vs. Sample)

- For each static or lazy query `Q` with full match count `M` and configured `cutoff` (`DEFAULT_QUERY_CUTOFF = 5_000`, or explicit `cutoff: C`, where `0` means unlimited):
  - Let `effectiveCutoff = cutoff > 0 ? cutoff : Infinity`.
  - **Smallest limit wins** (identical precedence for Pass-1.5 `calloutsMarkdown` and Pass-2 `env.lazyCutoffCallouts`):
    - If `effectiveCutoff <= sampleTarget` (e.g., user explicitly wrote `cutoff: 25` or `cutoff: 80` and `M > effectiveCutoff`), truncate at `effectiveCutoff` in vault order and **emit the standard runtime cutoff `[!warning]-` callout** inside the Sample Preview (since `cutoff:` is the active binding constraint).
    - Otherwise, sampling governs (`rhizome-sample` mode): **suppress** the runtime `cutoff` banner inside `Sample preview` (including `env.lazyCutoffCallouts`), **but** flag in both **`Template Walkthrough`** and **`Query <name>`** when `M > effectiveCutoff` so the user knows `rhizome` / `newNote` / `atCursor` will hit the cutoff in production.

### 4.3 Two-Phase Data-Driven Referential Integrity (RI) Sampling

Sampling focuses strictly on **vault data relationships** (links, embeds, backlinks), never on query AST topology or Liquid template predicates:

- **Constants:**
  - `BASE_SAMPLE_SIZE = 100`
  - `MAX_SAMPLE_SIZE = 500` (allowing up to `400` RI top-up records per query)

- **Phase 1 — Deterministic Base Stride Sample (`<= 100`):**
  - For every query `Q_i` with full matched list `Full_i` (already in deterministic vault / `file.path` order):
    - If `Full_i.length <= effectiveSampleCap` (where `effectiveSampleCap = min(BASE_SAMPLE_SIZE, effectiveCutoff)`):
      `Base_i = Full_i` (exact; not downsampled).
    - Else: pick `N = effectiveSampleCap` evenly spaced indices across `Full_i`:
      `idx(k) = Math.floor(((k + 0.5) * Full_i.length) / N)` for `k = 0 .. N - 1`.
  - Properties: 100% deterministic (stable across `ActiveQueryRoster` nudges; zero `Math.random()` jitter), O(N), spans folders across the entire vault (~1% stride), and naturally preserves base-rate proportions (e.g., if 50% of matched tasks have links and 50% are orphans, ~50 of the 100 sampled tasks have links and ~50 are orphans).

- **Phase 2 — Static Link Pool & RI Top-Up (`<= 500`):**
  1. Collect `LinkedPaths: Set<string>` from the `Base_i` sets (single static snapshot across all Pass-1.5 `staticQueries` without cascading from augmented sets, keeping static waves order-independent; in `isTemplatePreview`, each reached Pass-2 lazy query checks `LinkedPaths` and contributes `Base_lazy`'s links for later lazy queries):
     - Every non-empty `link.resolvedPath` in `doc.links`
     - Every non-empty `embed.resolvedPath` in `doc.embeds`
     - Every `backlink.file.path` in `doc.backlinks`
  2. For each downsampled query `Q_i` (`Full_i.length > Base_i.length`) whose `effectiveCutoff > Base_i.length`:
     - Let `remainingCapacity = min(MAX_SAMPLE_SIZE, effectiveCutoff) - Base_i.length` (up to `400`).
     - Scan `Full_i` in vault order to build `RI_i`: all records `doc` in `Full_i` where `doc.file.path` is in `LinkedPaths` **and** `doc` is not already in `Base_i`.
     - If `RI_i.length <= remainingCapacity`, add all of `RI_i` to `Sample_i`.
     - Else, deterministic-stride sample `remainingCapacity` records from `RI_i` and add them to `Sample_i`.
     - **Re-sort `Sample_i` back into original `Full_i` vault order** so downstream Liquid rendering sees an unadulterated vault-ordered array.

- **Non-Goal (No Template-Predicate Cherry-Picking):**
  - Do **not** inspect Liquid `{% if %}` / `| where` expressions to cherry-pick matching records into the sample. Doing so would mask _Select vs. Shape_ anti-patterns (filtering 10,000 records in Liquid instead of `{% query %}`).

---

## 5. Workbench DOM Architecture, Empty/Blank Preview Callouts, Ordering & Formatting Invariants

To prevent user template output (unclosed code fences, broken HTML tables, headings, blockquotes) from corrupting the explain UI—and to keep both regions responsive in Reading View and CodeMirror 6 Live Preview—`rhizome-sample` mounts a two-region DOM hierarchy inside `el`:

```text
el
└── <div class="rhizome-sample-workbench">
      ├── 1. <div class="rhizome-sample-header">
      │        ├── <span class="rhizome-sample-badge">Sample preview</span>
      │        └── <span class="rhizome-sample-summary">
      │              ([simulated new note · ]<Q> query/queries · <sampled S of M notes | all M notes>
      │               or syntax/runtime status)
      │            </span>
      │      </div>
      │
      ├── 2. <div class="rhizome-sample-preview">
      │        ├── <div class="rhizome-sample-target-bar">   [when (isTemplatePreview || fromPath !== null) && effectiveResult.ok]
      │        │     ├── <span class="rhizome-sample-pill">From: <fromPath></span>            [when fromPath !== null]
      │        │     ├── <span class="rhizome-sample-pill">Target: <targetPath></span>        [when isTemplatePreview]
      │        │     ├── <span class="rhizome-sample-pill">Format: <docxFormat></span>        [when isTemplatePreview && isDocxTarget]
      │        │     ├── <span class="rhizome-sample-pill">Mode: <docxMode></span>            [when isTemplatePreview && isDocxTarget]
      │        │     └── <span class="rhizome-sample-pill rhizome-sample-pill-muted">Tab: <tabMode></span>   [when isTemplatePreview]
      │        │   </div>
│        └── <div class="rhizome-sample-preview-body">
│              (Isolated MarkdownRenderer.render() with its own MarkdownRenderChild:
│               • When isTemplatePreview && effectiveResult.ok && hasFrontmatterMutations:
│                 prepends `> [!info]- Simulated Frontmatter (YAML)` with fenced `yaml`
│                 after verifying combined YAML + body fits within the active output budget.
│               • When effectiveResult.ok && template evaluates `| estimate`, `| drivers`, or
│                 query-fed Uncertain reducers/expressions alongside any downsampled query
│                 (`sampledCount < fullCount`): prepends collapsed
│                 `> [!warning]- Uncertain values in Sample preview are skewed by query sampling`
│                 listing each truncated query's sampled vs. full counts and affected `[[Note|var]]`
│                 items (never injecting unsolicited driver rankings when `| drivers` was not requested).
│               • Independently renders unwrapped `effectiveResult.markdown` when
│                 `effectiveResult.ok && effectiveResult.markdown.trim().length > 0`,
│                 OR renders one of the three expanded `[!danger]+` preview callout states below.)
│            </div>
      │      </div>
      │
      ├── 3. <div class="rhizome-sample-divider"></div>
      │
      └── 4. <div class="rhizome-sample-explain-stack">
               (Isolated MarkdownRenderer.render() with its own MarkdownRenderChild +
                `attachExplainStackEventGuard` stopping bubble-phase `mousedown`, `pointerdown`,
                and non-link `click` propagation so clicking outer or nested `> > [!info]-` /
                `> > [!abstract]-` callout headers in Live Preview toggles fold state without
                moving the CM6 caret into the fenced block or collapsing the workbench into raw
                source, while preserving internal `[[wikilink]]` and external `[label](url)` clicks:)
               ├── Expanded `[!danger]+` failure callouts (floated to top when any template or query failed)
               ├── `Template Walkthrough` callout (collapsed `[!check]-` or `[!warning]-`)
               ├── `Query <name>` callouts in execution order (collapsed `[!check]-`, `[!warning]-`, or `[!info]-`)
               └── `Concepts Reference` callout (`> [!abstract]-`, wrapping nested `> > [!info]-` topic callouts)
```

### Empty, Whitespace-Only & Error `[!danger]+` Callouts in `Sample preview`

Muted `.rhizome-sample-empty` placeholder text is retired. Whenever `Sample preview` cannot show visible non-whitespace Markdown body content, `.rhizome-sample-preview-body` renders an expanded **`[!danger]+`** callout distinguishing three states:

1. **`0`-character output** (`effectiveResult.ok && effectiveResult.markdown.length === 0`):
   - Header: `> [!danger]+ Empty sample output`
   - Body: Explains in plain language that the template emitted `0` characters for the sampled notes, and points to **Template Walkthrough** and **Query** callouts below to check whether `0` notes matched, a filter removed every item, or a conditional branch was skipped.
2. **Non-empty whitespace-only output** (`effectiveResult.ok && effectiveResult.markdown.length > 0 && effectiveResult.markdown.trim().length === 0`):
   - Header: `> [!danger]+ Blank sample output (whitespace only)`
   - Body: Reports the exact character count and line count emitted (e.g., emitted `14` characters across `5` lines containing only spaces, tabs, or line breaks) and notes that blank output typically comes from unstripped newlines around `{% assign %}`, `{% if %}`, or `{% for %}` tags without `{%- ... -%}` whitespace trim markers.
3. **Syntax or runtime error** (`!effectiveResult.ok`, covering Pass-1 syntax/fence errors and Pass-2 runtime/render-budget errors):
   - Header: `> [!danger]+ Sample preview unavailable`
   - Body: States whether a template syntax error or runtime error prevented rendering and directs the author to the expanded `[!danger]+` callout at the top of the Explain Stack directly below.

- **Independent body-emptiness check in template-folder previews (`isTemplatePreview`):** When `isTemplatePreview && effectiveResult.ok && effectiveResult.hasFrontmatterMutations` is true, `> [!info]- Simulated Frontmatter (YAML)` remains visible at the top of `.rhizome-sample-preview-body`, **and** `effectiveResult.markdown.trim().length === 0` is checked strictly on `effectiveResult.markdown` alone (never on the combined frontmatter callout + body string). If `effectiveResult.markdown` is `0` characters or whitespace-only, `Empty sample output` or `Blank sample output (whitespace only)` renders directly beneath `Simulated Frontmatter (YAML)` so an empty or blank note body is never silently masked by staged YAML frontmatter.

### 5.1 Callout Severity, Ordering & Default Fold State

1. **Failure float rule (`[!danger]+`):** Only `[!danger]+` callouts start expanded (`+`). Any failed callout floats to the top of `.rhizome-sample-explain-stack` (`Template Walkthrough` first when `!effectiveResult.ok`, followed by failed `` Query `<name>` `` callouts in declaration order) so actionable errors sit immediately below `Sample preview`.
2. **Teaching-first default stack order (collapsed `-`):** All healthy (`[!check]-`), warning (`[!warning]-`), skipped-branch (`[!info]-`), and reference (`[!abstract]-` / nested `[!info]-`) callouts start collapsed in top-down reading order:
   1. **`Template Walkthrough`** — whole-template summary and step-by-step Liquid walkthrough first,
   2. **`` Query `<name>` ``** — one callout per query in execution order (pre-template static queries in dependency order, followed by inline `this` queries in Pass-2 declaration order),
   3. **`Concepts Reference`** — single `> [!abstract]- Concepts Reference (<N> topics)` container at the bottom wrapping collapsed nested `> > [!info]- <Topic>` cards in `EXPLAIN_CONCEPT_ORDER` (omitted when `0` topics were triggered).

| Region & Section           | Condition                                                                                                                          | Callout Header & Fold State                                                                            |
| :------------------------- | :--------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------- |
| **`Sample preview` YAML**  | `isTemplatePreview && effectiveResult.ok && (hasFrontmatterMutations \|\| isDocxTarget)`                                           | `> [!info]- Simulated Frontmatter (YAML)` (or `Simulated Document Properties & Title Page` on `.docx`) |
| **`Sample preview` Skew**  | `effectiveResult.ok && hasTruncatedUncertainQuery` (`sampledCount < fullCount` feeding `Uncertain` / `\| estimate` / `\| drivers`) | `> [!warning]- Uncertain values in Sample preview are skewed by query sampling`                        |
| **`Sample preview` Body**  | `effectiveResult.ok && effectiveResult.markdown.length === 0`                                                                      | `> [!danger]+ Empty sample output`                                                                     |
| **`Sample preview` Body**  | `effectiveResult.ok && effectiveResult.markdown.length > 0 && effectiveResult.markdown.trim().length === 0`                        | `> [!danger]+ Blank sample output (whitespace only)`                                                   |
| **`Sample preview` Body**  | `!effectiveResult.ok` (Pass-1 syntax/fence error or Pass-2 runtime/budget error)                                                   | `> [!danger]+ Sample preview unavailable`                                                              |
| **`Template Walkthrough`** | Pass-1 syntax/fence error or Pass-2 runtime/budget error (floated to top of Explain Stack)                                         | ``> [!danger]+ Template Walkthrough — `<CODE>` (Failed)``                                              |
| **`Template Walkthrough`** | Sample or extrapolated full output approaches/exceeds render budget, query exceeds cutoff, or warnings exist                       | `> [!warning]- Template Walkthrough — <sample size> sample · <warning summary>`                        |
| **`Template Walkthrough`** | Healthy & within active render budget with `0` warnings                                                                            | `> [!check]- Template Walkthrough — <sample size>[ · ~<est> full scale]`                               |
| **`Query <name>`**         | Compile, DAG cycle, or upstream `query` blocker error (floated to top of Explain Stack)                                            | ``> [!danger]+ Query `<name>` — <N> error(s) (Not executable)``                                        |
| **`Query <name>`**         | Inline `this` query inside an untaken `{% if %}` / `{% case %}` branch in `newNote` preview                                        | ``> [!info]- Query `<name>` — Skipped (branch not entered in sample)``                                 |
| **`Query <name>`**         | Executed query with `0` matched notes                                                                                              | ``> [!warning]- Query `<name>` — 0 notes matched[ · <warning summary>]``                               |
| **`Query <name>`**         | Exceeds `cutoff`, has query lint warnings, targets excluded template folder, or has unusable property values                       | ``> [!warning]- Query `<name>` — <all M \| sampled S of M> notes · <warning summary>``                 |
| **`Query <name>`**         | Healthy (`> 0` matched notes, within cutoff, `0` warnings)                                                                         | ``> [!check]- Query `<name>` — <all M \| sampled S of M> notes``                                       |
| **`Concepts Reference`**   | `>= 1` Rhizome concepts triggered across queries or template                                                                       | `> [!abstract]- Concepts Reference (<N> topics)` wrapping nested `> > [!info]- <Topic>` callouts       |

### 5.2 Typography, Plain-Language Vocabulary & CommonMark Indentation Rules

#### 1. Jargon-to-Plain-Language Vocabulary

Explain output teaches Obsidian authors how their notes, properties, queries, and templates behave without compiler or formal-logic jargon:

| Retired Internal Jargon                         | Required Plain-Language Replacement                                                                                                                          |
| :---------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Epistemic 4-Valued Logic`, `4VL`, `Open-World` | Plain note/property prose (_"notes where `.rating` is missing or unusable do not match — even with `not` or `!=` (unless marked with `?`, such as `?!=`)"_). |
| `Closed-World 2VL`, `Crisp 2VL`                 | Plain built-in field prose (_"built-in note fields like `file.*`, `tags`, `tasks`, and `links` always answer yes or no"_).                                   |
| `VACUOUS`                                       | _"missing or empty"_ (quote literal `` `is missing` `` / `` `is null` `` only when explaining an explicit `is ...` check written by user).                   |
| `INVALID`                                       | _"missing or unusable value"_ / _"could not be read as `<type>`"_ (quote literal `` `is invalid` `` only when user wrote `is invalid`).                      |
| `FALSE dominates; INVALID beats VACUOUS`        | **``All of these must match (`and`)``**                                                                                                                      |
| `TRUE dominates; INVALID beats VACUOUS`         | **``At least one of these must match (`or`)``**                                                                                                              |
| `records` (for query results)                   | **`notes`** (`sampled 120 of 850 notes`, `all 14 notes`, `0 notes matched`); use **`items`** for arbitrary array elements in Liquid filters.                 |
| `Pass 1.5 · Wave <W>`                           | **`Runs before the template`** (or **``Runs before the template (after `query.<dep>`)``** when chaining queries).                                            |
| `Pass 2 Lazy — depends on virtual this`         | **``Runs inline during rendering (uses staged `this` target and frontmatter)``**                                                                             |
| `<B> stride + <R> referential top-up`           | **`<B> evenly spaced notes + <R> linked notes`**                                                                                                             |
| `(@+N)` token offsets in `search(...)`          | Plain whole-word & ignored-word slot descriptions (_"`art` followed 2 words later by `deal` (with 1 ignored filler-word slot between them)"_).               |
| `nil`                                           | `null` (matching Rhizome's language-wide retirement of `nil`).                                                                                               |

#### 2. Standalone Bold Pseudo-Headings vs. Inline Bold Leaders

- **Standalone bold section headings** (`**Summary**`, `**Steps**`, `**Query Code**`, `**How Notes Match**`, `**Things to Check**`) are **never** ATX `#` headings (preventing document-outline pollution and heading-size clashes) and **must always** be preceded by an empty `>` callout line and followed by an empty `>` callout line:
  ```markdown
  >
  > **How Notes Match**
  >
  > 1. ...
  ```
- **Inline leaders** on metadata bullets, numbered steps, concept bullets, and diagnostic fix lines **always** use **`**Leader**: elaborating text`** — bold label, plain **unbolded** colon immediately outside `**`, single space, and elaborating prose (for example, `- **Timing**: Runs before the template.`, `- **Date & Time Reference**: ...`, `**Fix**: Wrap the path in quotes.`). Never put the colon inside `**...:**` and never use italic `*Fix*:` leaders.

#### 3. `1.` Numbering Resets & Dynamic CommonMark Marker-Width Indentation (`ExplainListItem`)

- **Numeric `1.` lists at every depth:** Every ordered list restarts at `1.` after any standalone bold heading and at every nested sub-list level. Do **not** override nested `<ol>` list styles with `lower-alpha` or `lower-roman` in `styles.css`.
- **Dynamic CommonMark marker-width child indentation:** Under CommonMark and Obsidian's Markdown parser, continuation lines, fenced code blocks, nested lists, and nested callouts stay inside a list item **if and only if** they are indented to the exact column where the list item's text begins:
  $$\text{childIndent} = \text{indent} + \text{' '}.\text{repeat}(\text{marker.length})$$
  - Ordered items `1. ` through `9. ` (`marker.length === 3`): **`3` spaces** (`indent + "   "`)
  - Ordered items `10. ` through `99. ` (`marker.length === 4`): **`4` spaces** (`indent + "    "`)
  - Ordered items `100. ` through `999. ` (`marker.length === 5`): **`5` spaces** (`indent + "     "`)
  - Unordered items `- ` (`marker.length === 2`): **`2` spaces** (`indent + "  "`)
- **Single shared list-tree formatter (`src/core/templates/explain/list-formatter.ts`):** All `Template Walkthrough` steps, `Query <name>` condition trees, and `Things to Check` diagnostics **must** be built as structured `ExplainListItem` trees:
  ```ts
  export interface ExplainListItem {
  	readonly lead: string;
  	readonly blocks?: readonly ExplainChildBlock[] | undefined;
  }
  ```
  where `ExplainChildBlock` covers continuation paragraphs/lines (such as `**Fix**: ...`), fenced code blocks (`wrapCodeFenceLines`), nested ordered (`1.`) or unordered (`-`) sub-lists, and nested callouts (such as `[!abstract]-` isolated-scope partial boxes). Hand-concatenating hardcoded `'  '` 2-space indents under ordered list items is forbidden because a 2-space indent under `1. ` (`3` chars) or `10. ` (`4` chars) prematurely terminates `<ol>` in CommonMark and resets subsequent item numbers.

#### 4. Classifier Selector Direction (`docs/spec/Classifier Algebra.md` §5.2)

Per [`Classifier Algebra.md`](./Classifier%20Algebra.md) §5 (item 2: _"The first remaining name is the `key`; all subsequent names form `contexts` in order"_), the segment before the first `>` is the property key and subsequent `>` segments narrow its ordered context chain:

- `.(Frodo > Climax)` / `note.(Frodo > Climax)` **must** be phrased as reading **the `.Frodo` property under context `Climax`** (never inverted as "property `Climax` under `Frodo`").
- Multi-step chains such as `.(Frodo > Act 3 > Climax)` are phrased as reading **the `.Frodo` property under contexts `Act 3` → `Climax` (in order)**.
- Wildcard keys such as `.(* > Climax)` are phrased as reading **any property recorded under context `Climax`**.

---

## 6. `Query <name>` Walkthrough Contents

Rendered as one callout per `{% query %}`—failed `[!danger]+` queries floated to the top of the Explain Stack (after any failed `Template Walkthrough`), and all other queries placed beneath `Template Walkthrough` in execution order (pre-template static queries in dependency order, then inline `this` queries in Pass-2 declaration order):

1. **Plain-Language Header Metadata Bullets (`- **Leader**: text`):**
   - `- **Defined**: Line <L> of this codeblock` (`{% query %}` is permitted strictly inside root codeblocks outside `partialsFolder` and `layoutsFolder`; see `docs/spec/One-time Templates.md` `I004`).
   - `- **Timing**: Runs before the template` (appending ``(after `query.<dep>`)`` when referencing upstream static queries), ``Runs inline during rendering (uses staged `this` target and frontmatter)`` for lazy `this` queries in `newNote` mode, or `Blocked — fix the error below before this query can run`.
   - **``Staged `this` Note`` (executed inline `this` queries in `newNote` mode):** Captures the active virtual `this` state at `QueryBlockTag.render(ctx)` time (`this.file.path`, `basename`, `parent`) with `2`-space indented `- **Leader**: ...` sub-bullets for non-empty staged `this.properties`, `this.tags`, `this.aliases`, `this.cssclasses`, and frontmatter `this.links`.
   - **Untaken conditional inline queries:** If an inline `this` query inside `{% if %}` / `{% case %}` was never entered during the sample render (`query.<name>` remains `[]`), render ``> [!info]- Query `<name>` — Skipped (branch not entered in sample)`` with its static `**Query Code**` and `**How Notes Match**` walkthrough rather than `[!warning]- 0 notes matched`.
   - `- **Results**:`
     - Unsampled: ``Matched `<M>` notes (all shown in sample; limit: `5,000` default)`` (or explicit `cutoff: <C>` / ``unlimited (`cutoff: 0`)``).
     - Downsampled: ``Matched `<M>` notes · Sampled `<S>` notes (`<B>` evenly spaced notes + `<R>` linked notes)``. If `M > effectiveCutoff`, append an explicit warning that full renders (`rhizome`, `newNote`, `atCursor`) will cap results at `<C>` notes.
     - Cutoff-bound (`effectiveCutoff <= sampleTarget`): `` Matched `<M>` notes · Capped at `<S>` notes by `cutoff: <C>` ``.
   - `` - **Date & Time Reference**: `YYYY-MM-DD HH:mm:ss` in `<TimeZone>` `` (condensed local timestamp and IANA timezone; replaces verbose ISO-offset + half-open bracket dumps in the header).
2. **`**Query Code**`** _(preceded and followed by an empty `>` line)_:
   - Emits the full query body **once** inside a fenced `rhizome-query` block with 1-based line numbers (`1 | ...`, right-aligned to the width of the last line number when `>= 10` lines), eliminating repeated raw-code "confetti" on individual condition steps while giving exact line numbers for diagnostics.
3. **`**How Notes Match**`** _(preceded and followed by an empty `>` line)_:
   - A `1.`-numbered `ExplainListItem` tree translating the query AST into plain Obsidian prose (with zero `4VL`, `Open-World`, `Closed-World`, `VACUOUS`, or `INVALID` jargon):
     - **Logical combinators:** ``**All of these must match (`and`)**:``, ``**At least one of these must match (`or`)**:``, and ``**Must not match (`not`)**:`` (explaining in plain language when negating a user property that notes where the property is missing or unusable still do not match).
     - **Tags & built-in fields:** Plain descriptions of `#tag` hierarchy matching (`#scene` or any nested `#scene/...`, case-insensitive), `file.*` fields, `prose.*` body word/sentence/paragraph hierarchy checks (`prose.words`, `prose.sentences`, `prose.paragraphs`, `(prose.words / prose.sentences)`, and `prose.sentenceWords > N`; see [`Prose Hierarchy and Mentions.md`](./Prose%20Hierarchy%20and%20Mentions.md) §5.1), and `tasks { ... }` / `links { ... }` / `mentions { ... }` collection blocks (with nested `1.` sub-steps for inner checks).
     - **Properties, contextual classifiers, arithmetic & same-note comparisons:** Plain-language descriptions covering:
       - Property/classifier reads (e.g., _"The `.Frodo` property under context `Climax` ..."_ per §5.2, noting property type origin such as ``configured as `number` in Obsidian``, ``type `date` from frontmatter``, or `assessed automatically per value`).
       - Scalar arithmetic (`*`, `/`, `%`, `+`, `-`) and 9-unit duration-shifted comparisons (e.g., `.actual > .budget * 1.1`, `.due <= .start + 3w`, `@now - 30min`), displaying pre-folded local numeric values or `[start, end)` date/time windows inline whenever a constant, `@<anchor>`, or `this.*` sub-expression folds ahead of scanning, and noting in plain language that division/modulo by `0` or missing/unusable operands skip matching.
       - Same-note (`Subject <op> Subject`, e.g., `.due <= .start + 3w`, `.actual > .budget`) and same-item (`tasks { ended > due }`) field-to-field comparisons, symmetric `==` equality, unified `in` / `contains` / `overlaps` interval and set checks (`@today in .window` explained as checking that `@today` falls inside `.window`, `.score in 1..10` as checking `1` through `10`, `.role in ["lead", "reviewer"]` as checking list membership, and `.window overlaps @thisweek` as checking overlapping windows), and side-placed `?` null-allowing comparisons (`.status ?!= "done"` explained in plain language as matching notes where `.status` is missing/empty **or** is not `"done"`, while still skipping unusable values).
       - Unquoted ISO calendar windows including quarters (`2026-Q4`), ISO-8601 weeks (`2026-W49`), full ISO datetimes (`2026-12-06T14:30:00-08:00`), and spaced 9-unit anchor/date shifts (`@today - 3w`, `@thisquarter + 1q`, `2026-12-06 - 14d`, parenthesized on range endpoints as `(@today - 7d)..@today`).
       - Uncertain range (`~...~`), `@import.<ExportPath>`, and confidence-threshold comparisons: plain-language explanations distinguishing bare `"more likely than not"` checks (`>= 50%` chance, e.g., `.finish <= 2027-03-15`) from explicit author confidence thresholds (`(.finish <= 2027-03-15) >= 90%`, including nullable `(.finish ?<= 2027-03-15) >= 90%`).
     - **Link & mention arrows (`->`, `<-`):** Plain-language outgoing/incoming note link and unlinked-mention (`mentions <-` / `mentions ->`, explaining whole-word `file.basename` / `aliases` matching minus resolved backlinks and self) descriptions with hop counts (`1` step, `1` to `3` steps, `0` or more steps including the note itself) and nested `1.` sub-steps for `{ ... }` target subqueries.
     - **Term-based note search (`search(...)`):** Explains each `search(...)` clause as a **whole-word block search** (all items in the same paragraph or list item—not a `Ctrl+F` substring match):
       - Unstarred words match exact whole words without automatic plural stemming (`"deal"` does **not** match `"deals"` unless written as prefix `"deal*"` or with `fuzzy: true`).
       - Ignored common filler words (such as `"the"`, `"of"`, `"in"`, `"through"`, `"a"`), single-letter words, and pure numbers are not indexed by word text, **but keep their exact word-slot positions** inside multi-word phrases—described in plain word-gap prose rather than `(@+N)` offsets (for example, `search("the art of the deal")` looks for `1` ignored initial word slot, followed by whole word `"art"`, followed `3` words later—after `2` ignored word slots—by whole word `"deal"`).
       - Includes `near: N` word-span limits and `fuzzy: true` length-scaled typo and adjacent-letter swap tolerance on unstarred whole words when specified.
4. **`**Things to Check**`** _(preceded and followed by an empty `>` line; omitted when empty)_:
   - A `1.`-numbered `ExplainListItem` list (using dynamic `childIndent` of `3` spaces for `1.`–`9.` and `4` spaces for `10.`+) covering:
     - **Query syntax, validation & lint diagnostics:** ``**Error (`CODE`)**: ...``, ``**Warning (`CODE`)**: ...``, or ``**Hint (`CODE`)**: ...`` with 1-based line/column, `childIndent`-indented `‼️...‼️` caret fence, and `**Fix**: ...` guidance—including actionable rewrite guidance when combining incompatible arithmetic/temporal operands (`ERROR_INVALID_OPERATOR_FOR_TYPE`, such as `Temporal + Temporal` or `Duration + Number`), omitting spaces around binary `+` / `-` or writing retired compact offsets (`.score -5 > 0`, `@today-7d` → `**Fix**: Surround \`+\` / \`-\` with spaces, such as \`.score - 5 > 0\` or \`@today - 7d\`.`), combining `?`with`null` (`.a ?== null`→`**Fix**: Write \`.a is null\` or \`.a is not null\`.`), comparing mismatched grains or ranges with `==` (`WARN_GRAIN_MISMATCH_EQ`: `file.created == @today`→`file.created in @today`, `.score == 1..10`→`.score in 1..10`), or writing contradictory/redundant null combinations (`WARN_CONTRADICTORY_NULL_CHECK`on`== v and is null`/`!= v and is null`; `WARN_REDUNDANT_NULL_CHECK`on`== v or is not null`/`!= v or is not null`).
     - **`**Template Folder Excluded**: ...`:** Emitted whenever a `file.path` or `file.parent` filter targets `templatesFolder`, `partialsFolder`, or `layoutsFolder` (`isPathInTemplateFolders`), explaining that notes inside Rhizome's template folders are excluded from vault search results.
     - **`**Unusable Property Values**: ...`:** Surfaces vault notes where a queried property (including operands inside arithmetic or duration shifts such as `.budget * 1.1` or `.start + 3w`) could not be read as the expected `number` / `date` / `datetime` / `checkbox` type (e.g., ``2 notes have a `.rating` value that could not be read as a `number` (such as `"TBD"` in [[Scene 4]], [[Scene 9]]); unusable values are skipped during matching.``), capped at `5` sample note links + `(+ N more)`.
     - **`**Borderline Uncertain Matches (40%–60%)**: ...` (`docs/spec/Uncertainty.md` §3.5):** Emitted **only** on **bare** uncertain filters (without an explicit `%` or numeric threshold comparison) when one or more candidate notes evaluated to `40%–60%` probability (e.g., ``3 notes sit near a coin flip (`40%–60%`) on `.finish <= 2027-03-15` ([[Chapter 04]] at `52%`, [[Chapter 07]] at `47%`). Bare uncertain filters match at `>= 50%`; write `(.finish <= 2027-03-15) >= 90%` if you want high-confidence matches only.``). Explicit author thresholds (`>= 90%`, `>= 50%`, `< 25%`) **never** trigger this notice.
     - **``**Custom Order Inactive (`sort_index` Ignored)**: ...`` (`docs/spec/Tree Order.md` §5.1):** Emitted when a query references `file.nnOrder` while Notebook Navigator is inactive/disabled and `'sort_index'` exists in vault frontmatter, explaining in plain language that `file.nnOrder` used natural folder and file name order (`1` to `<N>`) instead of `sort_index` (`**Fix**: Enable **Notebook Navigator** in **Settings → Community plugins** if you want \`file.nnOrder\` to follow your custom folder order, folder notes, and \`sort_index\` values.`).
     - **`**Host Name Skipped in Unlinked Mentions**: ...` (`docs/spec/Prose Hierarchy and Mentions.md` §5.1):** Emitted when a query runs `mentions <- this` on a host note whose `file.basename` and `aliases` all reduce to `0` searchable content words (e.g. a pure number `"1984"`, single character, or common filler word `"It"`), explaining that unlinked mentions skip pure numbers, single letters, and standalone filler words to prevent vault-wide false matches and suggesting a descriptive multi-word alias if needed.

---

## 7. `Template Walkthrough` Design

### 7.1 Whole-Template `**Summary**` + Fenced Code Chunks & `1.`-Numbered `**Steps**`

`Template Walkthrough` walks the **Pass-1 LiquidJS AST** across the root codeblock, layouts, and partials to give a clear mental model before showing details, **without unrolling runtime loop iterations** and **without scattering inline code confetti across prose**:

1. **Failed Templates (`!renderResult.ok`):**
   - Renders ``> [!danger]+ Template Walkthrough — `<CODE>` (Failed)`` at the top of `.rhizome-sample-explain-stack`, starting with `**Things to Check**` (`1.`-numbered error items with file provenance, true `.md` 1-based line/column via `fileLineOffsets`, `childIndent`-indented `‼️...‼️` caret fence, and `**Fix**: ...` guidance), followed by `**Summary**` and `**Steps**` whenever a Pass-1 AST is available (Pass-2 runtime failures).
2. **`**Summary**`** _(preceded and followed by an empty `>` line)_:
   - A deterministic 2–3 sentence plain-language overview synthesized from the Pass-1 AST and Pass-2 telemetry:
     - **Sentence 1 — Execution mode & target/heading context:** States whether the block runs as a live codeblock inside the current note (`@trigger == "dynamicCodeblock"`, noting any pinned `from "<path>"` host note for `this` and the inherited enclosing heading level `H1`–`H6` or `H0` document root) or as a simulated new-note preview inside a template folder (`@trigger == "newNote"` under `isPathInTemplateFolders` when `from` is omitted, naming the resolved target path, `tabMode`, and staged YAML frontmatter keys while confirming zero files are written during preview).
     - **Sentence 2 — Queries, exports/imports, composition & output shapes:** Summarizes how many queries run and how many notes they matched/sampled (noting any inline `this` queries or production `cutoff` truncations), any cross-codeblock `{% export %}` / `{% import %}` / `@import` bindings, whether output wraps in a `{% layout %}` or calls `{% render %}` partials, and the primary Markdown/visual structures emitted (headings, callouts, `[!uncertain]` scenario branches, tables, lists/checklists, embeds, theme-aware Lucide icons via `| icon`, uncertain sparklines, `| plot` density charts, `| drivers` sensitivity cards, extracted note content via `| content`, static prose, or frontmatter-only staging).
     - **Sentence 3 — Output size vs. active render budget & issue count:** Reports measured sample output size (including staged YAML frontmatter when active) and extrapolated full-scale size against the active render budget (`InteractiveRenderBudget` at `3.25 MiB` for live reactive codeblocks, `CollectTemplateInputs`, `InsertTemplateAtSelections`, and `NewNoteFromUnresolvedLink` vs. `LongFormRenderBudget` for `NewNoteFromTemplate` at `16.00 MiB` on desktop and `8.00 MiB` on mobile), plus total warnings/hints (or confirmation that `0` warnings were found).
3. **`**Steps**`** _(preceded and followed by an empty `>` line)_:
   - Built via `ExplainListItem` (`1.`-numbered at every nesting level, with `3`-space `childIndent` under `1.`–`9.` and `4`-space `childIndent` under `10.`+):
     - **Multi-stage pipelines & multi-arg state tags (`liquid` chunk + `1.` sub-steps):** When a `{{ ... | ... }}` output, `{% echo ... %}`, `{% assign ... %}`, `{% mock ... %}`, `{% export ... %}`, `{% import ... %}`, `{% frontmatter ... %}`, or `{% target ... %}` step has multiple filter stages or arguments, emit a concise plain-language lead (plus `[~1.2 KB]` size badge when applicable), render the clean `liquid` snippet **once** inside a `childIndent`-indented ` ```liquid ` code fence, and follow it with `1.`-numbered sub-steps explaining each stage in order—including data-shape changes, `.(Key > Context)` direction, and behavior when values or collections are missing, empty, or unusable. Simple single-access steps (`{{ scene.file.basename }}`, static Markdown headings/prose) stay a clean single numbered sentence without redundant fences.
     - **Container tags show header tag only:** Block-bodied tags (`{% for ... %}`, `{% if ... %}` / `{% elsif ... %}`, `{% case ... %}`, `{% heading ... %}`, `{% callout ... %}`, `{% capture ... %}`) render **only their opening header tag** (never dumping the entire inner template body into a code fence), followed by `1.`-numbered child steps walking the inner body and any `else` / empty-collection fallback (explicitly stating what happens when `0` notes or items match, and reporting exact scenario split shares—such as `"82% true -> first branch, 18% false -> else; merges assigned variable(s) <vars>"`—when `RhizomeIfTag` branches on an uncertain condition).
     - **Query step pointers & placement warnings:**
       - Root-only & loop guards (`QUERY_IN_LOOP_ERROR` / `TEMPLATE_SYNTAX_ERROR`): Pass 1 rejects `{% query %}` inside `partialsFolder` and `layoutsFolder` (both standalone and when loaded via `{% render %}` / `{% layout %}`; `docs/spec/One-time Templates.md` `I004`) and rejects `{% query %}` inside `{% for %}` loops with a `[!danger]+` error.
       - Pre-template static queries render as a concise step (``Runs query `<name>` before the template renders and stores matching notes in `query.<name>` — see **Query `<name>`** below.``), adding a warning sub-item if placed inside a conditional (since static queries run once unconditionally before rendering).
       - Inline `this` queries (`newNote` mode) explain that `query.<name>` runs at that exact step against the `this` target path and frontmatter staged so far (and stays `[]` if its conditional branch is skipped).
     - **State tags, exports/imports, uncertainty, `| content`, & Stage 1–5.5 filter/expression phrasing:**
       - `{% assign <Expr> [as <VarPath>], ... %}` & `{% mock <Expr> [as <VarPath>], ... %}`: Explain binding local `<VarPath>` variables (`0` characters emitted, including Universal `as` Omission leaf shorthand and deep `<VarPath>` writes). For `{% mock %}` inside `partialsFolder` or `layoutsFolder`, explain that preview-only mock bindings populate `<VarPath>`s strictly while viewing that partial or layout note standalone (both with and without fence `from "<path>"`) and are ignored as a `0`-cost no-op whenever called via `{% render %}` or `{% layout %}`.
       - `{% export <ArgList> %}`, `{% import <ArgList> %}`, & `@import.<ExportPath>`: Explain publishing read-only values under `<ExportPath>` (`0` characters emitted, pure top-level codeblock only) and reading values or namespace subtrees from upstream `[[Producer Note]]` codeblocks in memory (`null` when absent; skipped as unusable on unresolved clashes or cycles).
       - `{% target <Expr> [, mode: <Expr>, marker: <StrOrArrExpr>, format: <Expr>] %}` & `{% frontmatter <ArgList> %}`: Explain path resolution, collision-safe naming, `marker:` PositionMarker slot scoping on `"prepend"`/`"append"`, `.docx` binary compilation (`format: "manuscript" | "vellum"`, `mode: "create" | "if_missing" | "replace"`, `rhizome.docx.*` paper size & end mark, core/custom document properties, Shunn Novel vs. Short-Story layout & word count, and embedded PNG/JPEG + `.theme-light` SVG/Mermaid/icon counts; see [`Docx Export.md`](./Docx%20Export.md) §5.1), last-executed-wins frontmatter staging (and frontmatter-only copying on note objects once Chunk `3.1` lands), virtual `this` updates in `newNote` mode, and explicit mode-mismatch warnings when used in a live codeblock outside template folders (or when `from "<path>"` pins a host note).
       - `| where:` / `| reject:` / `| has:` & conditional expressions: Explain matching in plain language (_"`where` keeps items that match; `reject` keeps items that do not match, including items where the property is missing or unusable"_), covering scalar arithmetic (`*`, `/`, `%`, `+`, `-`), `Date - Date` grain-resolving duration spans (`day` DST floor for calendar pairs; finer clock grain in `@tz` otherwise), `Duration / Duration` unit cancellation, spaced 9-unit duration shifts (`.due <= .start + 3w`, `@now - 30min`, displaying pre-folded local windows when constant/`this`-anchored), same-note / same-task field-to-field comparisons, symmetric `==` equality plus `in` / `contains` / `overlaps` interval and set checks (temporal windows, numeric `1..10` ranges, and `[...]` sets), side-placed `?` null-allowing comparisons (`.status ?!= "done"`), unquoted ISO quarters (`2026-Q4`), ISO weeks (`2026-W49`), full ISO datetimes, and bare `>= 50%` vs. explicit `>= 90%` uncertain checks.
       - `| flatten`, scalar & uncertain reducers (`sum` / `avg` / `min` / `max`), `| estimate`, `| choose`, `| group` rollups, `| pivot`, `| cumulative`, `| window` (`@prev` / `@next`), `| number`, `| duration`, `| embed`, `| icon`, `| plot`, `| drivers`, & `| list` tasks: Explain `| flatten`, scalar/duration/temporal/uncertain reductions, `| estimate` single-item predictive ranges from `3+` historical observations (`null` when fewer than `3` valid items exist so `| default: ~...~` supplies an initial estimate), `| choose` scenario-by-scenario selection, bottom-up `| group` bucket rollups, 2D `| pivot` cross-tabulation into `Record[]` matrix rows, item-enriching `| cumulative` running step fields, output-invisible `| window` neighbor pinning (`@prev` / `@next`), locale-aware `| number` and `| duration` formatting, clean `| embed` transclusion links, theme-aware Lucide `| icon` rendering, `| plot` distribution charts (live SVG density curve vs. 3-line frozen ` ```rhizome ` snapshot in one-time templates), `| drivers` sensitivity rankings (`[[Note Path|name]]` links, loop item grouping, and reactive Tornado/Decision-Flip card vs. one-time Markdown table), and native `NormalizedTask` / `"- [ ]"` rendering on `| list`.
       - `| content` (Stage 2 Chunk `2.4`): Explain reading whole note bodies or level-agnostic `#Heading` / `^block` sections without YAML frontmatter (or enriching `VaultQueryMatch[]` via `as <TargetPath>`), recursively inlining `.md` transclusions up to depth `5` while inheriting `exclude:` rules only, applying `exclude:` rules (`"title"`, `"#<Heading>"`, `"^<block-id>"`, `"blockids"`, `"comments"`, `"properties"`, `"codeblocks"`, `"```<lang>"`, `"callouts"`, `"[!<type>]"`, `"embeds"`, `"links"`, `"tags"`, `"tasks"`, `"footnotes"`, `"tables"`, and ordered-last `/regex/`), evaluating embedded `` `◊ ...` `` inline spans against each source note as `this`, stripping `rhizome` / `rhizome-sample` fences in live reactive previews (or rewriting `from`-less fences with `from "<source.file.path>"` in one-time template runs), and collapsing runs of 3+ blank lines.
       - `file.nnOrder` & file shorthand aliases (`file.ext`, `file.ctime`, `file.mtime`): Explain `file.nnOrder` in plain binder terms as whole-vault folder and note order (`1` to `N`, noting whether Notebook Navigator custom order or natural folder/file order is active; see [`Tree Order.md`](./Tree%20Order.md) §5), and explain `file.ext`, `file.ctime`, and `file.mtime` as shorthand for `file.extension`, `file.created`, and `file.modified` (omitted from `| table` and `| json`, which include only the `9` standard `file.*` fields).
4. **`**Things to Check**`** _(when `renderResult.ok` has static/mode/cutoff/budget warnings)_:
   - Lists any non-fatal template warnings (cross-codeblock `ExportGraph` ownership clashes with clickable `[[Other Note]] (line N)` links, cross-codeblock import cycles showing the full `[[Note A]] (line L1) -> [[Note B]] (line L2) -> [[Note A]] (line L1)` chain, unresolved `{% import %}` / `@import.*` paths, `file.nnOrder` custom-order inactive notices when Notebook Navigator is disabled while `'sort_index'` exists in vault frontmatter, static grain-mismatch `==` warnings suggesting `in` and contradictory/redundant null-check warnings inside `| where:` / `| reject:` / `| has:` / `{% if %}`, `| estimate` calls with `1` or `2` valid items returning `null` without a `| default:` fallback, missing `from "<path>"` host notes on disk resolving `this` to an empty note snapshot, Pass-2 `| icon` fallback warnings when an unrecognized dynamic icon name falls back to `circle-help` or when an out-of-range/unrecognized dynamic `size:` or `color:` value falls back to its default `1` / `currentColor`, `| content` `.md` transclusion cycles or depth-5 cap truncations, `.docx` conversion warnings (`DOCX_CURSOR_NOOP_WARNING`, `DOCX_CONFIG_FALLBACK_WARNING`, `DOCX_VELLUM_HEADING_CLAMP_WARNING`, `DOCX_VELLUM_INLINE_ICON_WARNING`, `DOCX_MERMAID_RENDER_WARNING`, `DOCX_SKIPPED_ASSET_WARNING`, `DOCX_UNCLOSED_COMMENT_WARNING`, and `DOCX_UNRESOLVED_FOOTNOTE_WARNING`; see [`Docx Export.md`](./Docx%20Export.md) §3.3), intra-partial/layout warnings when a top-level local `{% assign %}` or `{% for %}` collides with or overwrites a declared `{% mock %}` `<VarPath>` root, caller `{% render %}` / `{% layout %}` `MOCK_PARAM_MISMATCH_WARNING` warnings when a passed `<Expr> [as <VarPath>]` argument does not match a declared `{% mock %}` `<VarPath>` (or namespace prefix) in the target partial/layout and `MISSING_PARTIAL_MOCK_HINT` hints when `>= 1` arguments are passed to a partial/layout with zero `{% mock %}` tags (`docs/spec/Editor Ergonomics and Autocomplete.md` §4.2), child templates reading `@input.*` outside `{% block %}` while wrapping a `{% layout %}` with `{% prompt %}` / `{% suggest %}` inputs, mode mismatches on `{% target %}` / `{% frontmatter %}`, null `@template.*` reads outside template folders, unbound outer variables in partials, orphaned content outside `{% block %}`, production `cutoff` notices, or render-budget proximity warnings) as `1.`-numbered items with `**Fix**: ...` guidance.

### 7.2 Inside-Out `{% layout %}` Resolution

Layouts invert control flow relative to how source is written. To show how the final document is actually assembled:

- Resolve `{% layout "<path>" [, <Expr> [as <VarPath>], ...] %}` chains from the **outermost layout inward** as numbered steps in `**Steps**`, listing any positional `<Expr> [as <VarPath>]` bindings passed to the layout (including omitted-`as` leaf shorthand), noting that any `{% mock %}` tags inside the layout are skipped as a no-op during caller renders, and surfacing `MOCK_PARAM_MISMATCH_WARNING` / `MISSING_PARTIAL_MOCK_HINT` notices under `**Things to Check**` when applicable.
- Inline each child `{% block <name> %}` override directly into the corresponding slot step of the parent layout (marking whether each slot uses the child override or the layout's default content).
- Flag any orphaned child content outside `{% block %}` tags that LiquidJS discards when the layout has no anonymous `{% block %}`, and warn when a child template reads `@input.*` outside `{% block %}` while the layout collects interactive inputs via `{% prompt %}` or `{% suggest %}`.
- Layouts are never deduplicated (a render chain has a single active layout spine).

### 7.3 `{% render %}` Isolated Scope Boxes Indented Inside `<li>`

Because Pass 1 enforces static filenames and an acyclic partial graph (DAG), partial calls are statically bounded:

1. **Numbered Step + `childIndent`-Indented `[!abstract]-` Scope Callout:**
   - Every `{% render "<path>" [, <Expr> [as <VarPath>], ...] %}` call is a numbered step in `**Steps**`.
   - When expanded, its isolated-scope callout (`> [!abstract]- Partial [[Partials/row.md]] (isolated scope)`) is emitted as a child block of that `ExplainListItem` indented by `childIndent` (`3` spaces under `1.`–`9.`, `4` spaces under `10.`+) so Obsidian nests the callout cleanly **inside** the `<ol><li>` element without breaking numbering for subsequent steps.
   - Inside the nested `[!abstract]-` box, plain-language bullets list passed `<Expr> [as <VarPath>]` bindings (``- **Inputs**: `scene` ← `item`, ...``, including omitted-`as` leaf shorthand such as `scene` ← `scene`), note that any `{% mock %}` preview defaults inside the partial are skipped during caller renders, note that `this`, `query`, `@import`, and `@*` runtime globals (`@trigger`, `@template`, `@target`, `@frontmatter`, `@vault`, `@tz`, `@language`, `@platform`, and `@today`/`@now`) remain accessible while caller `{% assign %}` and `{% for %}` variables are isolated, note any shared `@target` / `@frontmatter` / heading-level updates, and walk the partial's own `1.`-numbered steps.
2. **Static Variable & Mode Diagnostics:**
   - **Root Keywords & `@*` Globals:** `this`, `query`, `@import`, and `@*` runtime bindings never trigger false unbound-variable warnings, and lazy collection-filter item expressions (`file.basename`, `.status`) are distinguished from outer-evaluated argument slots.
   - **`{% mock %}` Input & Collision Checks:** Because `RhizomeMockTag` omits `ownScope()` and exposes static `entries`, mocked `<VarPath>`s remain visible as expected external inputs rather than hidden locals: inside the partial itself, top-level local `{% assign %}` or `{% for %}` bindings that collide with or overwrite a `{% mock %}` `<VarPath>` root emit a collision warning; at caller `{% render %}` (and `{% layout %}`) sites, passed `<VarPath>`s not matching the target's `{% mock %}` `<VarPath>`s/prefixes emit `MOCK_PARAM_MISMATCH_WARNING` (and passing `>= 1` arguments to a mockless partial/layout emits `MISSING_PARTIAL_MOCK_HINT`).
   - **Shadowing:** Note when a passed binding or local `{% assign %}` / loop variable shadows an outer caller variable or query name.
   - **Null `@template` Warning:** Flag `@template.*` reads when rendered in `dynamicCodeblock` outside template folders (where `@template` is `null`).
   - **Unbound Outer Variable Trap:** Detect free variables read inside the partial that exist in the caller's scope but were not passed via `{% render %}`, warning that they evaluate to `null` inside the isolated partial.
3. **Complexity-Gated Fan-Out & Runtime Error Pinpointing:**
   - Classify a partial as **Simple** if its AST has no conditionals (`if`/`case`), no loops (`for`), and no nested `render` tags; otherwise **Complex**.
   - **1st static occurrence:** Always include the collapsible `[!abstract]-` scope callout.
   - **2nd+ static occurrences:** Include the `[!abstract]-` box for **Complex** partials (up to `16` total complex expansions); emit a compact single-step summary for **Simple** partials listing `[[Partials/name.md]]`, all call-site inputs, any shared state updates or scope warnings, and its `[~...]` size badge.
   - **Runtime Error Override:** If a Pass-2 runtime error occurs inside a partial at a specific 2nd+ call site, force-expand (`[!danger]+` / `[!abstract]+`) that call site's inset box so the error snippet and offending inputs appear together in place.

### 7.4 Zero-Mutation Size Extrapolation Badges (`[~1.2 KB]`) via `BoundedEmitter`

Instead of injecting and stripping `%%◊ id %%` comments in the Markdown string (which would corrupt `{% capture %}` string lengths and filter inputs):

1. **AST-Keyed `Emitter` Delta Measurement:**
   - The `renderTemplates` hook in `src/core/templates/render-limits.ts` (enabled during `rhizome-sample` Pass 2) records `emitter.buffer.length` deltas (`after - before`) on `'root'` and `'layout'` emitters per AST `Template` node `(file, begin, end)`.
   - Zero string mutation, immune to skipped conditional branches, safe with `{% capture %}`, and naturally hierarchical across nested loops, partials, and output pipelines.
   - Zero-output state tags (`{% query %}`, `{% assign %}`, `{% mock %}`, `{% export %}`, `{% import %}`, `{% target %}`, `{% frontmatter %}`) write `0` characters to `'root'` / `'layout'` emitters and never display `[~0 B]` badges, while combined `stringifyYaml(result.frontmatter)` + `result.markdown` length is still enforced against the active output-character budget.
2. **Extrapolation & Compact Formatting:**
   - For root/block-level loops and collection-emitting expressions (`{{ ... | table }}`, `| list`, `| tree`, `| json`, `| content`), scale measured sample chars by the driving query's full-to-sample ratio `min(matched, effectiveCutoff) / sampled` (or `1` when unsampled) and append a terse inline size badge: **`[~1.2 KB]`**.
   - **Number format rule:** At most 3 digits before the decimal point and at most 1 digit after (`B` → `KB` → `MB` using `1024` steps matching `codeblock-callouts.ts`); step up to the next unit whenever the value reaches **`>= 500`** (e.g., `499 B`, `0.5 KB`, `12.4 KB`, `499.9 KB`, `0.5 MB`).

---

## 8. Context-Filtered `Concepts Reference` Nested Callouts

Placed at the bottom of `.rhizome-sample-explain-stack` as **`> [!abstract]- Concepts Reference (<N> topics)`** (collapsed by default, and omitted entirely when `0` topics were triggered):

- **Nested callout structure:** Each triggered `ExplainConceptKey` (ordered by `EXPLAIN_CONCEPT_ORDER`) renders inside its own collapsed nested callout **`> > [!info]- <Topic Title>`**, so authors can scan the list of triggered topics at a glance and expand only the topic they want to read:
  - Separate sibling `> > [!info]-` callouts with a single outer **`>`** blank line (never `> >`, so CommonMark closes the previous inner blockquote and opens a distinct sibling callout inside the outer `[!abstract]-` container).
  - Inside each `> > [!info]-` callout, prefix every line with `> > ` (using `> >` for blank lines between intro prose, `- **Leader**: explanation` bullets, and diagrams).
  - `attachExplainStackEventGuard` on `.rhizome-sample-explain-stack` intercepts bubble-phase pointer/click events for both outer and nested callouts so toggling any `> > [!info]-` card in Live Preview never collapses the `rhizome-sample` block into raw source.
- **Plain-Language Candidate Concept Cards (`EXPLAIN_CONCEPT_ORDER`):**
  1. **`epistemic-4vl` → `Missing, Empty & Unusable Property Values`**: Explains in plain language how user properties behave when a note has no value (`null`, `""`, `[]`) or an unusable value (such as `"TBD"` when comparing numbers): unmarked comparisons skip missing and unusable values—even under `not` or `!=`—so `{% query %}` and `| where:` keep only notes with a matching value, while `| reject:` keeps non-matching, missing, and unusable items; explains how side-placed `?` (`?==`, `?!=`, `?<=`, `<=?`, `?<=?`, `?in`, `?matches`) lets a missing/empty value on the `?` side match while still skipping unusable values; contrasts this with built-in fields (`file.*`, `tags`, `tasks`, `links`) that always answer yes or no; and lists `is missing`, `is present`, `is null`, `is valid`, and `is invalid` via `- **Leader**: text` bullets.
  2. **`classifier-selectors` → `Contextual Properties (.(Key > Context))`**: Explains reading a property qualified by ordered context tags across YAML frontmatter and inline properties—showing that `.(Frodo > Climax)` reads property `.Frodo` under context `Climax` (`docs/spec/Classifier Algebra.md` §5.2), how `>` context paths work everywhere while full `|` / `()` alternates apply on `%%~...::%%` prose pairs and `.(...)` read selectors, and how wildcards (`.(* > Inciting Incident)`) match.
  3. **`prose-search` → `Term-Based Note Search (search(...))`**: Explicitly contrasts `search(...)` with a `Ctrl+F` character substring search:
     - **Whole words in the same block**: Searches indexed whole words (and inline `#tags`) inside a single paragraph or list item, skipping frontmatter, code blocks, comments, math, and link URLs.
     - **No automatic plural stemming**: Unstarred words match exact whole words only (`"deal"` does **not** match `"deals"` unless written with a prefix wildcard `"deal*"` or typo tolerance `fuzzy: true`).
     - **Word-slot gaps for ignored filler words**: Common short filler words (such as `"the"`, `"of"`, `"in"`, `"through"`, `"a"`), single-letter words, and pure numbers are not indexed by word text, **but keep their exact word-slot positions** inside quoted phrases. For example, `search("the art of the deal")` requires `1` ignored word slot, then `"art"`, then `2` ignored word slots, then `"deal"`—so it **matches** `"the art of the deal"`, `"of art in through deal"`, and `"a art a a deal"`, while **skipping** `"the art of deal"` (only `1` filler word between `"art"` and `"deal"` instead of `2`) and **skipping** `"the art of the deals"` (`"deals"` is plural without `"deal*"` or `fuzzy: true`).
     - **Proximity & typo options**: Summarizes `"stem*"` prefix matching, `near: N` maximum word-span windows, and `fuzzy: true` length-scaled typo and adjacent-letter swap tolerance on unstarred words.
  4. **`temporal-intervals` → `Dates, Times & Timezone Windows`**: Explains how calendar dates (`2026-12-05`), ISO weeks (`2026-W49`), quarters (`2026-Q4`), months/years, relative anchors (`@today`, `@thisweek`, `@now`), and spaced 9-unit duration shifts (`+ 3w`, `- 30min`, parenthesized in ranges like `(@today - 7d)..@today`) expand into start-inclusive, end-exclusive `[start, end)` windows in the active timezone, how symmetric `==` checks exact window match while `in` (`.due in @thismonth`, `@today in .window`), `contains` (`.window contains @today`), and `overlaps` (`.window overlaps @thisweek`) compare windows of different sizes, and renders the nested Mermaid `gantt` interval diagram (emitted at most once per workbench, prefixed with `> > `).
  5. **`graph-traversal` → `Following Note Links (-> and <-)`**: Explains outgoing (`->`), incoming (`<-`), property-scoped (`.author ->`), and multi-step (`->1..3`, `->*`, `0`-hop self-inclusion) link filters along cycle-free note paths.
  6. **`cross-query-waves` → `Chaining Queries (query.<name>)`**: Explains how queries referencing `query.<name>` run automatically after the upstream query finishes, and why `rhizome-sample` feeds the **complete unsampled** upstream match set into downstream queries so link and property joins never miss matches during sampling.
  7. **`property-coercion` → `Automatic Property Types & Unusable Values`**: Explains Rhizome's three-step property type rules (explicit Obsidian `.obsidian/types.json` settings, one-way frontmatter-to-inline type sharing, and automatic per-value number/checkbox/date assessment) and why unparseable values are skipped and flagged under **Things to Check**.
  8. **`template-graph-joins` → `Joining Linked Notes in Templates (targets, lookup, tree)`**: Explains how `targets`, `lookup`, and `tree` connect notes across queries, and how `rhizome-sample` tops up its `100` evenly spaced sample notes with up to `400` linked notes (`<= 500` total) so cross-note joins stay connected.
  9. **`relative-headings` → `Automatic Heading Levels ({% heading %} & | heading)`**: Explains how headings inherit the enclosing host-note heading depth (`H0`–`H6`), adjust via `"promote"`, `"demote"`, or `1..6`, and fall back to indented list items past `H6`.
  10. **`partials-and-layouts` → `Reusable Partials ({% render %}) & Layouts ({% layout %})`**: Contrasts isolated variable scope in `{% render "<path>" [, <Expr> [as <VarPath>], ...] %}` (caller `assign`/`for` variables hidden unless passed via `<Expr> [as <VarPath>]`; `this`, `query`, `@import`, `@*` globals, and `@target`/`@frontmatter` shared) against shared variable scope and `{% block %}` slot overrides in `{% layout "<path>" [, <Expr> [as <VarPath>], ...] %}`, and explains standalone-only `{% mock %}` preview defaults inside `partialsFolder` and `layoutsFolder`.
  11. **`template-modes-virtual-this` → `Template Previews, this & Excluded Template Folders`**: Explains simulated new-note previews across `templatesFolder`, `partialsFolder`, and `layoutsFolder` (when fence `from "<path>"` is omitted), pinned `from "<path>"` host overrides, `newNote`-only file/frontmatter writes vs. `atCursor` / `dynamicCodeblock` in-memory behavior, inline `this` query timing, and why notes inside `templatesFolder`, `partialsFolder`, and `layoutsFolder` are excluded from search results.
  12. **`uncertain-ranges` → `Uncertain Ranges & Event Odds (~...~)`**: Explains Hubbard 90% ranges (`~low, high~` and `~low, likely, high~` where the true value falls between `low` and `high` 9 times out of 10), optional physical `min|` and `|max` walls (`~0|100, 300, 2000~`), and single-event odds (`~75%~`), noting where single-tilde `~...~` is recognized (expressions, frontmatter, Rhizome `.`, `!`, `~`, and `bare` inline properties, and `[...]` scalar array elements).
  13. **`uncertain-thresholds` → `Uncertain Comparisons & Confidence Thresholds (>= 90%)`**: Contrasts bare uncertain filters—which match whenever a condition is more likely than not (`>= 50%`, keeping `not` and `| reject:` symmetric and flagging `40%–60%` coin-flip notes under **Things to Check**)—with explicit author confidence thresholds such as `(.finish <= 2027-03-15) >= 90%` (and nullable `(.finish ?<= 2027-03-15) >= 90%`).
  14. **`uncertain-estimate` → `Forecasting from History (| estimate & | default)`**: Explains how `| estimate` predicts the range of **one** future item from `3` or more finished notes of the same size, why fewer than `3` items returns `null` so `| default: ~low, likely, high~` provides a starting range on Day 1, and why `rhizome-sample` warns when downsampled queries (`> 100` notes) feed an estimate.
  15. **`uncertain-drivers` → `What Drives Uncertainty (| drivers & Shared Dominoes)`**: Explains how `| drivers` ranks uncertain `[[Note|name]]` inputs by how much they swing the outcome (`when low` / `when high` and `when false` / `when true`, flipping green/orange bar sides when higher inputs accelerate or reduce the result), and contrasts independent per-note `~...~` ranges that partially cancel out against a shared `{% assign %}` or `@import` factor that moves every item together (the Domino Check).
  16. **`cross-codeblock-exports` → `Sharing Values Across Notes ({% export %}, {% import %} & @import)`**: Explains publishing named values from a top-level `{% export %}` codeblock, reading leaves or namespace groups via `{% import %}` and `@import.<path>`, resolving ownership clashes and cycles via clickable `[[Note]] (line N)` links, and explicitly discloses that `export` and `import` **never modify vault files**—Rhizome indexes export/import declarations in local IndexedDB and evaluates upstream notes read-only in memory.
  17. **`tree-order` → `Custom Folder & Note Order (file.nnOrder)`**: Explains how `file.nnOrder` numbers every searchable Markdown note in the vault from `1` to `N` in folder-first binder order (so `| sort: file.nnOrder | content` compiles scenes or chapters cleanly and `| sort: file.nnOrder | window` wires `@prev` / `@next` neighbors), how Notebook Navigator's Folder Notes (`#1`), YAML frontmatter `sort_index` values (retained even when browsing folders by modified date), custom `folderChildOrder`, and frontmatter display names take precedence when Notebook Navigator is enabled, why Rhizome falls back to natural folder/filename order and ignores `sort_index` when Notebook Navigator is inactive, and why unsaved template previews and excluded folders have `file.nnOrder: null`.
  18. **`prose-hierarchy` → `Note Word, Sentence & Paragraph Counts (prose.*)`**: Explains how `prose.words`, `prose.sentences`, `prose.paragraphs`, `prose.sentenceWords`, and `prose.paragraphSentences` count visible Markdown body prose (skipping frontmatter, code blocks, comments, math, embeds, hidden `[[target|` paths, and decorative icons/sparklines) using `@language` word and sentence boundaries matching `| words` and `| sentences`, enabling average sentence length `(prose.words / prose.sentences)`, long-sentence detection (`prose.sentenceWords > 35`), and paragraph pacing tables.
  19. **`unlinked-mentions` → `Unlinked Note Mentions (mentions)`**: Explains how `mentions` finds candidate `{ path }` vault notes whose body prose matches a note's `file.basename` or `aliases` case-insensitively as whole words inside a single block while excluding self-mentions and notes that already resolve a backlink/embed to that note, contrasting `mentions <- this` (`this.mentions`, other notes mentioning the current note) with `mentions -> this` (vault notes mentioned unlinked inside the current note), and noting why pure numbers, single letters, and standalone filler words are skipped without storing line offsets.
  20. **`manuscript-typography` → `CMoS Typography & Formatting (| typography, | highlight, | smallcaps, | banner)`**: Explains scanner-masked CMoS manuscript normalization (`.\u00A0.\u00A0.` NBSP ellipses, closed `—` + 2-em `⸺` + 3-em `⸻` + numeric `–` dashes, paragraph-parity `'90s` / `'tis` / `'Alia` apostrophes + multi-paragraph and `--` action-beat dialogue quotes + `6′2″` primes, space-sided `[true, "Ser ", " II", " of "]` worldbuilding `nbsp` glue, canonical `* * *` scene breaks, and `rhizome.typography.*` house-style exports), alongside 6-emoji `| highlight: color: ...`, mode-aware `| smallcaps` (`| lower | smallcaps` for uniform small caps), `| nowrap`, and centered `| banner` headers.
  21. **`docx-export` → `Manuscript & Vellum DOCX Export ({% target "...docx" %})`**: Explains compiling Word `.docx` archives via `{% target "<path>.docx", format: "manuscript" | "vellum", mode: "create" | "if_missing" | "replace" %}` in `NewNoteFromTemplate` (`mode: "replace"` moving any prior `.docx` to trash before saving), contrasting `"manuscript"` (automatic Novel vs. Short-Story layout, Shunn title page & running header from `{% frontmatter %}`, `#` scene breaks, and `rhizome.docx.{paperSize, endMark}`) with `"vellum"` (zero generated title page/TOC/headers/page-breaks, `<dc:title>` & `<dc:creator>` Book Info, `Heading 1`–`5` chapter/subhead detection, `***` ornamental breaks, `> [!verse]` $\to$ `Vellum Verse`, `> [!letter]` / `> [!written-note]` $\to$ `Vellum Written Note`, `` `code` `` $\to$ `Vellum Monospace`, and `| smallcaps` $\to$ `Vellum Small Caps`; see [`Docx Export.md`](./Docx%20Export.md)).

---

## 9. End-to-End Reference Example ("Matching Scenes")

Given a `rhizome-sample` block placed under an `## Act III Outline` (`H2`) heading in a regular vault note:

`````markdown
````rhizome-sample
{% query scenes %}
#scene and .(Frodo > Climax) >= 4
and search("the art of the deal", near: 8)
{% endquery %}
{% heading "demote" %}
{{ "Matching Scenes" | heading }}
{% assign (query.scenes | sort: .(Frodo > Climax) desc, file.basename asc) as ranked %}
{% if ranked.size > 0 %}
{{ ranked | pick: file.basename as Scene, .(Frodo > Climax) as Tension | table }}
{% for scene in (ranked | slice: 0, 3) %}
{% render "scene-card", scene, @loop.index as rank %}
{% endfor %}
{% else %}
_No matching scenes yet._
{% endif %}
{% endheading %}
````
`````

The `.rhizome-sample-explain-stack` renders the following callout Markdown—demonstrating teaching-first ordering (`Template Walkthrough` → `` Query `scenes` `` → `Concepts Reference`), `>` blank-line padding around standalone bold headings, `**Leader**: text` colons, dynamic CommonMark `childIndent` (`3` spaces under `1.`–`9.`, `4` spaces under `10.`), `.(Frodo > Climax)` phrasing, condensed `Date & Time Reference`, and sibling nested `> > [!info]-` concept cards:

````markdown
> [!check]- Template Walkthrough — 0.6 KB · ~3.4 KB full scale
>
> **Summary**
>
> Runs as a live codeblock inside the current note starting under an `H2` heading. Runs `1` query (`scenes`, sampling `100` of `540` matching notes), shifts headings to `H3`, renders a summary table, and delegates up to `3` top scenes to the isolated partial [[Rhizome/partials/scene-card.md]]. Emitted `0.6 KB` in this sample (`~3.4 KB` estimated at full scale, well within the interactive render budget) with `0` warnings.
>
> **Steps**
>
> 1. **Run query `scenes`**: Runs before the template renders and stores matching notes in `query.scenes` — see **Query `scenes`** below.
> 2. **Shift heading depth**: Opens a `{% heading "demote" %}` block, moving the active heading level from `H2` to `H3` (`###`) for steps inside this block.
>    1. **Emit section heading**: Outputs `{{ "Matching Scenes" | heading }}` as `### Matching Scenes`.
>    2. **Sort matching notes into `ranked`**:
>       ```liquid
>       {% assign (query.scenes | sort: .(Frodo > Climax) desc, file.basename asc) as ranked %}
>       ```
>       1. **Read input**: Starts from `query.scenes` (`100` sampled notes of `540` matches).
>       2. **Sort notes**: Orders notes highest-to-lowest by the `.Frodo` property under context `Climax`, breaking ties A–Z by `file.basename` (notes missing that property sort last).
>    3. **Branch on `{% if ranked.size > 0 %}`** `[~3.4 KB]`:
>       1. **When at least 1 note matched**:
>          1. **Render summary table** `[~3.1 KB]`:
>             ```liquid
>             {{ ranked | pick: file.basename as Scene, .(Frodo > Climax) as Tension | table }}
>             ```
>             1. **Select columns (`pick`)**: Builds `{ Scene, Tension }` rows from `file.basename` and the `.Frodo` property under context `Climax` (blank when missing).
>             2. **Format Markdown table (`table`)**: Emits a Markdown table with `Scene` and `Tension` headers.
>          2. **Loop `{% for scene in (ranked | slice: 0, 3) %}`** `[~310 B]`: Keeps the first `3` notes from `ranked` and runs for each `scene`:
>             1. **Render partial [[Rhizome/partials/scene-card.md]]** `[~310 B]`:
>                > [!abstract]- Partial [[Rhizome/partials/scene-card.md]] (isolated scope)
>                >
>                > - **Inputs**: `scene` ← `scene`, `rank` ← `@loop.index` (`this`, `query`, and `@*` globals remain readable; outer variables like `ranked` are isolated).
>                >
>                > **Steps**
>                >
>                > 1. **Emit numbered scene link**: Outputs `rank` and an Obsidian wikilink to `scene.file.path`.
>                > 2. **Extract cleaned note content**:
>                >    ```liquid
>                >    {{ scene | content: exclude: ["title", "comments"] }}
>                >    ```
>                >    1. **Read note content (`content`)**: Reads `scene`'s Markdown body without YAML frontmatter (inlining `.md` transclusions up to depth `5` with the same exclusions), removes any opening title heading and `%%...%%` / `<!--...-->` comments, evaluates embedded `` `◊ ...` `` inline spans against each source note, automatically strips `rhizome` / `rhizome-sample` codeblocks in this live preview, and collapses 3+ blank lines.
>       2. **Otherwise (`{% else %}` — when `0` notes match)**: Emits `_No matching scenes yet._`.

> [!warning]- Query `scenes` — sampled 100 of 540 notes · 1 unusable property value
>
> - **Defined**: Line 1 of this codeblock
> - **Timing**: Runs before the template
> - **Results**: Matched `540` notes · Sampled `100` notes (`100` evenly spaced notes + `0` linked notes; limit: `5,000` default)
> - **Date & Time Reference**: `2026-12-05 12:30:00` in `America/Los_Angeles`
>
> **Query Code**
>
> ```rhizome-query
> 1 | #scene and .(Frodo > Climax) >= 4
> 2 | and search("the art of the deal", near: 8)
> ```
>
> **How Notes Match**
>
> 1. **All of these must match (`and`)**:
>    1. **Tag `#scene`**: Note has `#scene` or any nested subtag `#scene/...` (case-insensitive).
>    2. **Contextual property `.(Frodo > Climax) >= 4`**: Reads the `.Frodo` property under context `Climax` (assessed automatically per value as `number`) and matches when at least one value is `>= 4`. Notes where this property is missing or unusable do not match.
>    3. **Whole-word block search `search("the art of the deal", near: 8)`**: Within a single paragraph or list item (within an `8`-word span):
>       1. **Phrase `"the art of the deal"`**: Matches `1` ignored filler-word slot (`"the"`), followed by whole word `"art"`, followed `3` words later (after `2` ignored filler-word slots for `"of the"`) by whole word `"deal"` — unstarred words match exact whole words only, not plurals like `"deals"`.
>
> **Things to Check**
>
> 1. **Unusable Property Values**: `1` note has a `.frodo` value that could not be read as a `number` (`"TBD"` in [[Drafts/Mount Doom]]); unusable values are skipped during matching.
>    **Fix**: Replace `"TBD"` with a number or check `.frodo is invalid` to list notes that need cleanup.

> [!abstract]- Concepts Reference (6 topics)
>
> > [!info]- Missing, Empty & Unusable Property Values
> >
> > User properties (like `.Frodo`) are optional across your vault, so Rhizome distinguishes missing or unusable values from ordinary non-matches:
> >
> > - **Missing or empty values**: Notes without the property (or set to `null`, `""`, or `[]`) do not match unmarked comparisons — even under `not` or `!=`.
> > - **Null-allowing `?` comparisons**: Place `?` next to an operator on the side that may be missing (such as `.status ?!= "done"` or `.Frodo ?<= 5`) to let missing or empty values match while still skipping unusable values.
> > - **Unusable values**: Values that cannot be read as the expected type (such as `"TBD"` in a `>= 4` check) are skipped and listed under **Things to Check**.
> > - **`where` vs. `reject` in templates**: `| where:` keeps only items that match; `| reject:` keeps items that do not match, including items with missing or unusable values.
> > - **Explicit state checks**: Write `is missing`, `is present`, `is null`, `is valid`, or `is invalid` to filter directly on property presence or validity.
>
> > [!info]- Contextual Properties (`.(Key > Context)`)
> >
> > Contextual property selectors match frontmatter and inline properties by property key first, followed by ordered `>` context qualifiers:
> >
> > - **Key before context**: `.(Frodo > Climax)` reads the `.Frodo` property recorded under context `Climax` (matching entries like `%%.Frodo > Act 3 > Climax:: 5%%` or frontmatter `"Frodo > Climax": 5`).
> > - **Alternates & wildcards**: Use `|` for alternates (`.(Frodo | Sam > Climax)`) and `*` to match any key or single context slot (`.(* > Climax)`).
>
> > [!info]- Term-Based Note Search (`search(...)`)
> >
> > `search(...)` uses Rhizome's whole-word prose index inside each paragraph or list item — it is **not** a `Ctrl+F` character substring search:
> >
> > - **Whole words without plural stemming**: Unstarred words match whole words only (`"deal"` does **not** match `"deals"` unless you write `"deal*"` for prefix matching or add `fuzzy: true`).
> > - **Ignored filler words keep their word slots**: Common filler words (`"the"`, `"of"`, `"in"`, `"through"`, `"a"`), single-letter words, and pure numbers are not indexed by word text, **but preserve their exact word-slot spacing** inside quoted phrases. Thus `search("the art of the deal")` matches `"the art of the deal"`, `"of art in through deal"`, and `"a art a a deal"`, while skipping `"the art of deal"` (missing one filler-word slot) and skipping `"the art of the deals"` (`"deals"` is plural without `"deal*"` or `fuzzy: true`).
> > - **Proximity & typos**: `near: N` bounds the total word span across items in the same block; `fuzzy: true` allows length-scaled typo and adjacent-letter swap variations on unstarred whole words.
>
> > [!info]- Automatic Property Types & Unusable Values
> >
> > Rhizome determines property types in three steps without modifying `.obsidian/types.json`:
> >
> > - **Obsidian property settings**: Explicit types in `.obsidian/types.json` apply everywhere and catch incompatible comparisons immediately.
> > - **Frontmatter-to-inline sharing**: Unassigned keys take their shared type from YAML frontmatter across the vault; inline properties never override frontmatter types.
> > - **Automatic per-value assessment**: Remaining values are read automatically as numbers, `true`/`false` checkboxes, or ISO dates/datetimes, flagging unparseable outliers under **Things to Check**.
>
> > [!info]- Automatic Heading Levels (`{% heading %}` & `| heading`)
> >
> > Relative headings adapt automatically to the note where a template or codeblock is placed:
> >
> > - **Inherited baseline**: Starts from the enclosing Markdown heading above the block (`H0` at the top of a note, `H2` under `##`, up to `H6`).
> > - **Scoped adjustments**: `{% heading "demote" %}`, `{% heading "promote" %}`, or `{% heading 1..6 %}` shifts `| heading` output for that block and restores the previous level at `{% endheading %}` (falling back to indented list items past `H6`).
>
> > [!info]- Reusable Partials (`{% render %}`) & Layouts (`{% layout %}`)
> >
> > Partials and layouts organize shared template fragments with predictable variable scoping:
> >
> > - **Isolated partials (`{% render %}`)**: Outer `{% assign %}` and `{% for %}` variables are hidden unless passed explicitly as named inputs, while `this`, `query`, `@*` globals (`@today`, `@target`, `@frontmatter`), and heading depth stay shared.
> > - **Shared-scope layouts (`{% layout %}`)**: Wrap output from the outermost layout inward, sharing outer variables and filling `{% block <name> %}` slots with child overrides.
````

And when a numbered list reaches two digits (`10.`+), `ExplainListItem` widens `childIndent` automatically from `3` spaces (`1. `) to `4` spaces (`10. `) so CommonMark keeps child blocks attached to item `10`:

````markdown
> 9. **Emit ninth section**: ...
>    ```liquid
>    {{ item9 | content }}
>    ```
> 10. **Emit tenth section**: ...
>     ```liquid
>     {{ item10 | content }}
>     ```
>     1. **Read note content (`content`)**: Indented by `4` spaces (`"10. ".length === 4`) so `<ol>` never splits at `10.`.
````
