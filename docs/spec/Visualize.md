# Rhizome Visualization (`| visualize`): Specification

## Terminology

Obsidian terms such as note, frontmatter, tag, and vault are assumed to be understood. Syntax elements used in Rhizome are written as `inline code`. Defined domain terms are written in plain text using CamelCase.

- **Rhizome** is the Obsidian plugin (`minAppVersion: "1.15.1"` for Obsidian's built-in Pele Mermaid 12.1 renderer, container-width reflow, native pan/zoom, and live `--mermaid-*` CSS variable theming).
- **VizFlavor** is one of the supported visual projection kinds rendered via Obsidian's built-in Pele Mermaid engine: `graph`, `sankey`, `gantt`, `timeline`, `mindmap`, `bars`, `line`, `quadrant`, or `pie`.
- **FocusPath** is a positional `deep.path` selector argument passed to `| visualize` indicating an attribute the user wants prioritized in visual encoding, ordered from highest priority to lowest priority.
- **VizSlot** is a single invocation of `| visualize` within a RhizomeCodeBlock, identified at runtime by its `0`-based `vizIndex` during Pass 2 rendering and mounted in its own isolated child `MarkdownRenderChild` container in ReactiveInsertBlocks.
- **VizLockStore** is a bounded LRU map persisted in Rhizome's `data.json` (`lockedVisualizations[notePath][callKey] = VizFlavor`, where `callKey` hashes the code block source and `vizIndex`) that stores user-locked VizFlavor choices across reloads and Obsidian Sync without mutating vault Markdown.

## 1. Core Design Rules

1. **Data-first, Pele-Mermaid-as-backend:** Users express _what structure and attributes to project_; Rhizome generates synthetic collision-free node IDs (`N0`, `N1`, …), escapes reserved Mermaid 12.1 / Pele delimiters (`()`, `[]`, `"`, `;`, `#`, and keywords such as `end`), formats labels strictly for Pele's SVG `<text>` renderer (plain text, `\n` line breaks, Markdown bold/italic, and `$$...$$` math—never arbitrary inline HTML, with native Unicode/non-Latin/emoji support in `sankey` fields), attaches clickable Obsidian internal links strictly via `class N0,N1,... internal-link` on note nodes where supported (using `file.basename`—or vault-relative path without `.md` when disambiguating duplicate basenames—as the node text so Pele emits native `<a class="internal-link" data-href="...">` WikiLink navigation and Page Preview, never emitting `obsidian://` URIs or `click` directives alongside `internal-link`), and emits a standard fenced ` ```mermaid ` Markdown block.
2. **Theme push-down harmony:** Rhizome never emits hardcoded hex `style` or `classDef` color overrides (nor `%%{init}%%` `theme` or `look` directives, which Pele ignores), relying on Obsidian 1.15's live `--mermaid-*` / `--pele-*` CSS variable cascade (`--mermaid-surface`, `--mermaid-border-color`, `--mermaid-accent`, and categorical series `--mermaid-color-1`..`8`) so Light/Dark mode and community theme switches apply instantaneously without re-rendering. Special nodes (such as `focus:` or rollup sinks) are distinguished via Mermaid node geometry (`[["Focus"]]`, `(["Rollup"])`, `(("Hub"))`), line styles (`-->`, `<-->`, `-.->`), and optional scoped CSS rules targeting `.rhizome-viz-slot .pele-node[data-id]` with theme CSS variables.
3. **Strict opt-in encoding (no "spare slot" guessing):** `| visualize` encodes only (a) structure already present in the piped input (`GroupByBucket` nesting, `TreeNode` hierarchy, `NormalizedTask` status/dates, `file.basename` labels) and (b) the explicit FocusPaths and named options passed to `| visualize` (including named rollup fields attached directly onto `GroupByBucket` nodes via `| group: ..., sum: .words` for `| visualize: words`). Unmentioned note properties are never pulled in automatically; when a numeric weight is omitted, item count (`1` per item) is used.
4. **Synchronous Pass 2 purity:** `| visualize` operates purely on in-memory piped values and `ResolvedEngineConfig.propertyTypes`, checking `ctx.renderLimit` every `1,024` steps.

## 2. Accepted Input Shapes & Text-Segmentation Helpers

`| visualize` accepts any of the following piped inputs:

- **`VaultQueryMatch[]`:** Normalized note arrays from `query.*` or collection pipelines.
- **`GroupByBucket[]`:** Single-level or recursive multi-level symbol-tagged `{ name, items, size, groups?, ...rollups }` hierarchies produced by `| group` (where named rollups such as `| group: .act, .chapter, sum: prose.words as words` or `| content: "Scene Prose" as section | group: .act, sum: (section | words | size) as words` attach focus weights directly onto every bucket level for `| visualize: words`, `Duration / Duration` ratios such as `((.completed - .started) / 1d)` produce numeric weights, and Stage `5.5` `UncertainNumber` / `UncertainDuration` weights or `UncertainTemporalInterval` windows unwrap automatically via `.mean`—plus `[.p5, .p95]` bounds in `gantt` when applicable; see `docs/spec/Uncertainty.md` and `docs/spec/Prose Hierarchy and Mentions.md`).
- **`TreeNode[]`:** `{ item, children, depth, size }` hierarchies produced by `| tree` and Track `T` `| dependencies: mode: "tree"`—including weighted book/binder hierarchies (`| sort: file.nnOrder | tree: ...` projecting `prose.words` or explicit numeric `<FocusPath>` weights from book $\to$ act $\to$ chapter $\to$ scene directly into `sankey` and `mindmap`).
- **`NormalizedTask[]`:** Task arrays with `text`, `status`, `symbol`, `done`, `cancelled`, `priority`, `planned`, `started`, `due`, `ended`, `duration`, `effort`, `recurrence`, `created`, `modified`, `id`, `dependsOn`, `blocked`, `tags`, and `origin` (see `docs/spec/Task Management.md` §2.3), projecting half-open `planned` / `started..ended` windows, `id` / `dependsOn` `after <depId>` edges, `done` / `active` (`in_progress`) / `crit` (`blocked` or `highest` priority) task states, and Hubbard `[.p5, .p95]` bounds into `gantt` and `timeline`.
- **Plain records (`Record<string, unknown>[]`), `PivotTable` cross-tabulations (`| pivot`), and scalar sequences (`(number | string)[]`):** Including whole-note sentence-length sequences (`{{ this.prose.sentenceWords | visualize: chart: "bars" }}`), per-paragraph pacing rows (`this.prose.paragraphSentences`), 2D row $\times$ column cross-tabulations produced by `| pivot` (projecting multi-series `bars` / `line` `xychart` series and 2-axis `quadrant` matrices while unwrapping `UncertainNumber` / `UncertainDuration` cells via `.mean`), and stringified numbers produced by Liquid `{% capture %}` + `| split:` inside partials, coerced via `parseFiniteRangeNumber`.

To support prose-analytics partials (such as sentence-cadence bar charts with `0` bars between paragraphs) without third-party dependencies, Rhizome also provides three synchronous locale-aware filters backed by JavaScript's built-in `Intl.Segmenter` (using the context's `@language` global):

- `| paragraphs`: Splits cleaned Markdown text on paragraph boundaries into `string[]`.
- `| sentences`: Splits text (or maps `string[]`) into trimmed sentence strings via `Intl.Segmenter(..., { granularity: 'sentence' })`.
- `| words`: Splits text into word-like tokens via `Intl.Segmenter(..., { granularity: 'word' })` (filtering `isWordLike === true`, after stripping `.rhizome-icon`, `.rhizome-dist`, `.rhizome-cmp`, and `.rhizome-uncertain-inline` spans so rendered icons and uncertain badges contribute `0` words).

## 3. Signature, Parameters, and Auto-Selection

```liquid
{{ input | visualize [: <FocusPath1>, <FocusPath2>, ...] [, chart: "<VizFlavor>", ...] }}
```

### 3.1 Named Options

- `chart: "<VizFlavor>"` — Pins a specific VizFlavor in code (`"graph"`, `"sankey"`, `"gantt"`, `"timeline"`, `"mindmap"`, `"bars"`, `"line"`, `"quadrant"`, `"pie"`). When `chart:` is present, interactive dropdown/lock chrome is suppressed.
- `depth: <int>` — Maximum hierarchy or path-segment depth to expand on `sankey`, `mindmap`, and nested `graph` subgraphs.
- `leaves: <int>` and `share: <0..1>` — Leaf-pruning controls on hierarchical flows (`sankey`): expands individual leaf items inside a bucket/folder when leaf count `<= leaves`, or individually expands only leaves whose weight is `>= share` of their parent's total weight, rolling remaining leaves into a single `"(N smaller items)"` sink node so total flow is conserved.
- `links: true | ["<prop1>", "<prop2>", ...]` — On `graph`, draws directed cross-note edges from `item.links` between nodes present in the diagram. When property names are given, filters strictly to links with matching `NormalizedLink.property` and labels each edge with `link.property` (collapsing reciprocal `A -> B` and `B -> A` edges with the same label into `<-->`).
- `labels: "property" | "alias" | "none"` — Controls edge naming on `links:` (`"property"` uses `link.property`; `"alias"` uses `link.displayText` when distinct from target name; `"none"` omits labels).
- `chain: "within" | "across" | <FocusPath>` — Connects leaf items sequentially (`N_i --> N_{i+1}`) in sort order either `"within"` each lowest-level `GroupByBucket` or `"across"` the entire diagram.
- `focus: <note_or_path>` — Highlights the focal node (for example, `focus: this` on an `N`-hop `this or ->..N this or <-..N this` ego query) using double-bordered `[["..."]]` geometry.
- `direction: "TD" | "LR" | "BT" | "RL"` — Orientation for `graph` (defaults to `"TD"` to match Obsidian's vertical scroll axis under _Readable line length_; Pele preserves explicit subgraph directions across cross-subgraph edges and automatically reflows wide `LR` diagrams to vertical below `640px` container width, while nested `subgraph` blocks omit redundant `direction` declarations unless overridden).

### 3.2 Deterministic Flavor Scoring (When `chart:` Is Omitted)

1. Resolve the domain of each FocusPath (`categorical`, `path`, `numeric`, `temporal`) using Obsidian's `types.json` Property Type Registry first (so empty query results do not flip chart types), falling back to non-null value inspection.
2. Rank compatible VizFlavors:
   - `links:`, `chain:`, or `focus:` specified -> **`graph`** (`flowchart TD`), plus `mindmap` / `sankey` when grouped.
   - Path (`file.path`) or `GroupByBucket[]` + `numeric` weight -> **`sankey`** (`sankey`), **`bars`**, **`mindmap`**, **`pie`**.
   - `NormalizedTask[]` or `temporal` intervals -> **`gantt`**, **`timeline`**, **`bars`**.
   - `temporal` or `categorical` buckets + `numeric` / scalar numeric sequence -> **`bars`** (`xychart`, using numeric range `x-axis 1 --> N` on unlabeled sequences to prevent tick-label collisions), **`line`**, **`pie`**.
   - Two `numeric` FocusPaths -> **`quadrant`** (`quadrantChart`), **`bars`**.
   - `TreeNode[]` or `GroupByBucket[]` without weights or links -> **`mindmap`**, **`graph`**.

## 4. Pre-Calculation, Interactive Switcher, and Persistence

### 4.1 Pass 2 Pre-Calculation & One-Time Triggers

- When `chart:` is specified, or during any one-time TemplateTrigger (`NewNoteFromTemplate`, `InsertTemplateAtSelections`, `NewNoteFromUnresolvedLink`), `| visualize` formats and emits **only** the single target/top-ranked ` ```mermaid ` block.
- In a **ReactiveInsertBlock** when `chart:` is **omitted**:
  1. `| visualize` pre-calculates the ` ```mermaid ` Markdown string and `{ nodes, edges }` complexity metrics for all compatible VizFlavors (`2`–`5` plain strings, retaining zero `VaultQueryMatch` references in `CodeBlockRenderCache`).
  2. Resolves the initial active VizFlavor via precedence: **ephemeral session selection -> `VizLockStore` (`data.json`) -> #1 ranked VizFlavor**.
  3. Emits **only** the active VizFlavor's ` ```mermaid ` string to `BoundedEmitter`, while recording `{ vizIndex, flavors, metricsByFlavor, defaultFlavor, startOffset, endOffset }` on `TemplateRenderResult.visualizations`.

### 4.2 Child `MarkdownRenderChild` Switching, Locking, & Copy Splicing

1. **Isolated DOM slot:** After the outer ReactiveInsertBlock renders, `rhizome-codeblock.ts` wraps each unpinned VizSlot in `<div class="rhizome-viz-slot">` managed by a child `MarkdownRenderChild` (`activeRenderChild.addChild(vizChild)`), mounting a hover toolbar with a **VizFlavor dropdown** and a **Lock checkbox (`🔒`)**.
2. **Zero-flicker local swap:** Selecting a different VizFlavor in the dropdown updates the ephemeral session map and re-renders **only** that VizSlot's child `MarkdownRenderChild`—leaving surrounding tables, prose, scroll position, and sibling charts' pan/zoom state untouched.
3. **Sync-safe locking:** Changing the dropdown while unlocked performs **zero** `data.json` writes. Checking **Lock** runs the render-sentinel check first; once `MarkdownRenderer.render()` resolves cleanly on the selected flavor, Rhizome writes `lockedVisualizations[notePath][callKey] = flavor` to `data.json` (re-keyed on `vault.on('rename')` and pruned on `metadataCache.on('deleted')`). Unchecking **Lock** deletes the entry from `data.json`.
4. **Copy Markdown accuracy:** Clicking the outer ReactiveInsertBlock's **Copy Markdown** button splices each VizSlot's `[startOffset, endOffset)` span with `flavors[currentActiveFlavor]` so the clipboard always receives the exact Mermaid diagram currently displayed on screen.

## 5. Render-Time, Pele Limits, & Crash-Sentinel Guardrails

Although Obsidian 1.15's built-in Pele engine renders typical diagrams synchronously in sub-millisecond time without upstream `mermaid.js` or Dagre overhead, dense generated graphs can still tax layout/DOM work or trip Pele's built-in security limits (`limit: 50,000` source characters and `maxEdges: 5,000` flowchart edges, which otherwise fail at mount time with `PeleError` `code: 'limit'`):

1. **Standby & Crash Sentinel integration:** In ReactiveInsertBlocks, any VizFlavor whose `nodes + edges` crosses `400` engages Rhizome's standby callout and write-ahead `RenderSentinelStore` probation/quarantine guard prior to calling `MarkdownRenderer.render()` (both on initial mount and on dropdown flavor switches).
2. **Pele source & edge ceilings:** `| visualize` enforces a `50,000`-character emitted Mermaid source cap across all VizFlavors, and `graph` enforces a protective edge cap (`2,500` edges under InteractiveRenderBudget; `5,000` edges under LongFormRenderBudget, matching Pele's `maxEdges` limit), failing fast in Pass 2 with an actionable `TemplateDiagnostic` rather than hanging the UI thread or surfacing a raw Pele limit error.
3. **Differential parser/renderer verification:** Rhizome's property-test suite (`pele` in `devDependencies`, `0` runtime bytes in `main.js`) validates generated blocks against `pele.parse()` and `pele.render()` across arbitrary Unicode titles, punctuation, reserved keywords, and bucket hierarchies to guarantee zero `syntax`, `semantic`, or `limit` `PeleError`s and intact `internal: true` entries on `RenderResult.links`.
