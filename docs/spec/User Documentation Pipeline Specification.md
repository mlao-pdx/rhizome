# User Documentation Pipeline: Specification

## Terminology

Obsidian terms such as note, frontmatter, callout, and vault are assumed to be understood. Syntax elements used in Rhizome are written as `inline code`. Defined domain terms from `docs/spec/One-time Templates.md` and `docs/spec/Live Obsidian Testing and Soak Specification.md` (such as RhizomeCodeBlock, TemplateDirectory, PositionMarkers, and `excludedFolders`) carry the same meanings inside this specification—while end-user prose in `docs/user/` and `README.md` strictly follows the plain-language, anti-jargon, and sentence-case heading rules in `.kilo/skill/user-documentation/SKILL.md`.

---

## 1. Repository Source of Truth, 3-Pillar Architecture, & `README.md` Front Porch

### 1.1 `docs/user/` Source Tree & Explicit Scope Cuts

All published end-user documentation is authored in `docs/user/` inside the repository and built statically by **Zensical** (`zensical==0.1.6`) to **GitHub Pages** (`https://mlao-pdx.github.io/rhizome/`). Filenames in `docs/user/` use **kebab-case** (`[a-z0-9-]+\.md`) for clean, unencoded HTTP and `/llms.txt` URLs; page titles and headings (`#`, `##`, `###`) use **sentence case** (preserving proper nouns). Never create a subfolder named `docs/user/templates/` (Zensical's default `exclude_docs` ignores top-level `templates/` directories).

| Repository Path          | Pillar / Role            | Rhizome Content Coverage & Sizing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| :----------------------- | :----------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/user/index.md`     | Landing hub              | Conceptual overview (`60–120`-line target, `<= 150`-line / `<= 8 KB` cap) of Rhizome's vault-insight + note-creation model, inline `` `◊` `` vs. codeblocks, and `Select` (`{% query %}`) vs. `Shape` (`\|` filter pipelines), followed by `4–6` curated workflow signposts (`<= 12` bullets total; never a raw mirror of `zensical.toml` `nav`).                                                                                                                                                                                                                                                                                                   |
| `docs/user/ai-guide.md`  | **Build with AI**        | Compact (`150–250`-line target, `<= 350`-line / `<= 20 KB` cap) version-stamped AI authoring and conversion guide (`<!-- ai-guide-release:start/end -->`), preloaded Duck.ai links + vendor-agnostic copyable prompt, `Select vs. Shape` & missing/invalid evaluation rules, hard negative constraints (including explicit non-Shopify/Jekyll Liquid guardrails), `rhizome-sample`-first rule, and complete `.md` routing map.                                                                                                                                                                                                                      |
| `docs/user/reference/`   | **Reference**            | Domain-cohesive (`250–650`-line target, `<= 700`-line / `<= 32 KB` hard test cap) complete catalogs backed by an alphabetical A–Z lookup directory (`lookup-index.md`) and `glossary.md`: every shipped command, tag, filter, and code surface receives its own linkable `##` man-page entry (`Syntax`, `Input & output`, `Parameters & options`, `Surfaces & limits`, self-contained example + **Rendered output**, `See also`), auxiliary tables stay `<= 15` data rows (`<= 22` for atomic single-record field schemas), and prose contains zero internal TypeScript/AST symbols, `"Liquid"` framing, pre-`0.9.0` migration boxes, or EBNF/SVGs. |
| `docs/user/explanation/` | **Concept explanations** | Focused (`120–250`-line target, `<= 400`-line / `<= 20 KB` hard test cap) prose-led mental-model pages covering `Select vs. Shape` (`select-vs-shape.md`), filter pipeline flavors (`filter-pipelines.md`), live views vs. one-time templates (`live-views-vs-one-time-templates.md`), missing/invalid properties & `?`-operators, intervals & containment, comment-carried inline properties, `rhizome-sample` walkthroughs, Hubbard 90% range calibration, `\| plot` & `\| drivers` visual patterns, `export`/`import`, and language over configuration.                                                                                          |
| `docs/user/assets/`      | Static visual media      | Deterministic element-clipped PNGs (`obsidian dev:screenshot`) of rendered outputs where visuals communicate information text cannot (`README.md` hero, `\| plot` curves, `\| drivers` Tornado / Decision-Flip cards, inline sparklines/micro-bars, Live Preview badges/Sidebar, and `rhizome-sample`).                                                                                                                                                                                                                                                                                                                                             |

**Retired and explicitly out of scope (see Decision Records `I001`–`I003`):**

- Guided Tutorials (`docs/user/tutorials/`), How-to recipes (`docs/user/how-to/`), and dedicated third-party plugin migration guides (AI-assisted conversion via `ai-guide.md` + `rhizome-sample` replaces static migration matrices).
- Shared vault sample datasets (`docs/user/examples/`), downloadable sample vaults, and `scripts/sync-user-docs.mjs` synchronization into `obsidian-narradin/Documentation/`.
- Interactive Gifox `.gif` screencasts.

### 1.2 Root `README.md`, Developer Docs, & Issue Guardrails

- **Root `README.md` (GitHub & Obsidian Community Plugin Browser):** Acts as the end-user front porch rather than developer documentation:
  1. Plain-language pitch keeping the top half strictly universal across Obsidian workflows (comment-carried inline properties, metadata templates, missing/invalid-aware queries, and calibrated range-based uncertainty; any TTRPG or niche community callout sits concisely below the universal top half) + `<!-- release-summary:start -->` ... `<!-- release-summary:end -->` release summary slot (maintained by `scripts/release-notes.mjs`).
  2. Two-pane hero screenshot (`<!-- ◊doc-screenshot: readme-two-pane-hero -->` placeholder until Stage 6 capture) + **60-second quickstart** prompting the reader to type `` `loz `` for `` `◊ @today` `` and `` `◊ this.file.modified | date: "YYYY-MM-DD"` ``, followed by a bounded ` ```rhizome-sample ` query block (`file.modified in @thisyear..@today`) explaining the sample workbench before switching to ` ```rhizome `.
  3. Documentation signpost links pointing to `https://mlao-pdx.github.io/rhizome/` (**Reference**, **Concept explanations**, and **Build with AI**; standard CommonMark links only, never `[[WikiLinks]]`).
  4. Installation and compatibility (`Obsidian 1.15.1+`, desktop and mobile).
  5. Local/offline privacy and vault-safety disclosures (100% offline, zero telemetry, read-only indexing/rendering, explicit opt-in template writes, comment-carried inline properties, explicit disclosure that Duck.ai links open in the system browser only on click with zero background network calls from Obsidian, and explicit disclosure that `{% export %}`, `{% import %}`, and `@import` **never modify vault files** while `ExportGraph` indexes static declarations in local IndexedDB and importing evaluates upstream notes read-only in memory).
  6. Feedback policy: bug reports welcome; **pull requests are not accepted**; feature requests are evaluated strictly against `docs/principles.md` (including **Principle 9: Language over configuration**) and `docs/language-principles.md`; single contributor/developer link to `docs/dev/architecture-and-testing.md` (plus `docs/dev/public-api.md` / `docs/api/rhizome.d.ts` once Track `A` lands for `1.0.0`).
  7. `MIT` license (`LICENSE`, `THIRD-PARTY-NOTICES.md`) and credits.
- **Root `CONTRIBUTING.md` + automated `.github/workflows/close-pull-requests.yml`:** `CONTRIBUTING.md` states plainly that pull requests are not accepted while pointing curious readers to `docs/principles.md`, `docs/language-principles.md`, and `docs/dev/architecture-and-testing.md` (where architecture, Vitest unit vs. local `fast-check` property tiers, `.fast-check-findings` promotion, and ESLint boundary rules live). To keep solo-maintainer triage frictionless once listed in the Community Directory (`Chunk 6.2`), `.github/workflows/close-pull-requests.yml` automatically posts a polite comment pointing external PR authors to `CONTRIBUTING.md` / `README.md` and GitHub Issues and closes external pull requests immediately.
- **Structured GitHub Issue Forms (`.github/ISSUE_TEMPLATE/`):** `bug_report.yml`, `feature_request.yml` (requiring requesters to confirm alignment with `docs/principles.md` and `docs/language-principles.md` and warning that PRs are not accepted), and `config.yml`.

---

## 2. Markdown Dialect, Admonitions, & Self-Contained Copyable Examples

### 2.1 Zensical-Compatible CommonMark Dialect

Because `docs/user/` renders directly through Zensical (Python-Markdown + PyMdown Extensions) and is also emitted verbatim as clean `.md` twins for LLM consumption:

1. **Standard relative Markdown links:** Cross-page links in `docs/user/` use relative `.md` paths and Python-Markdown heading slugs, e.g. `[Query syntax](query-syntax.md#comparison-operators)` or `[Glossary](../reference/glossary.md#position-marker)`. Unescaped Obsidian `[[WikiLinks]]` outside inline code or fenced examples are forbidden.
2. **Zero vault-isolation frontmatter, Obsidian comments, or `"Liquid"` framing in human docs:** Pages in `docs/user/` never include `RhizomeDoNotIndex` or legacy `◊Rhizome: {"001": ...}` YAML frontmatter and never use `%%...%%` Obsidian comments in explanatory prose (`%%...%%` appears only inside inline code or fenced Markdown examples demonstrating Rhizome's comment-carried inline properties). Human-facing pages (`README.md`, `index.md`, `reference/*.md`, `explanation/*.md`) document Rhizome as its own language—never describing templates or pipelines as `"Liquid"`, never including `"Retired Liquid"` or pre-`0.9.0` migration boxes, and using ` ```text ` (never ` ```liquid `) for abstract `<placeholder>` syntax templates (`Liquid` appears only in `ai-guide.md`'s negative guardrail). Uncaptured Stage 6 visual slots use HTML comments (`<!-- ◊doc-screenshot: <asset-name> -->`).
3. **Prose-first rhythm & grouped-table discipline:** Every `#` and `##` heading in `docs/user/**` opens with explanatory prose before any bullet/numbered list or Markdown table, `index.md` stays a conceptual overview + curated workflow hub (`<= 12` bullet items rather than a raw sitemap of `zensical.toml`), and catalog tables are grouped by behavioral flavor or domain (`<= 15` data rows per table; `<= 22` for atomic single-record field schemas).
4. **Admonitions and callouts:**
   - Use Python-Markdown admonitions (`!!! note "Optional custom title"`, `!!! tip`, `!!! warning`, `!!! important "Migration from earlier versions"`) or collapsible details blocks (`??? tip "Collapsible title"`) with **4-space indented bodies** whenever custom titles, collapsible sections, or nested fenced codeblocks are needed (backed by `admonition`, `pymdownx.details`, and `pymdownx.superfences`).
   - Simple untitled blockquote callouts may use **ALL-UPPERCASE** markers (`> [!NOTE]`, `> [!TIP]`, `> [!WARNING]`, `> [!IMPORTANT]`, `> [!CAUTION]`) backed by `[project.plugins.callouts]`.
   - Lowercase `> [!note]`, inline-titled `> [!important] Title`, and Obsidian foldable `> [!tip]-` / `> [!tip]+` syntax are forbidden in prose (only allowed inside literal fenced output illustrating Obsidian's own callout rendering, such as `rhizome-sample` output).

### 2.2 Self-Contained Single-Note and Multi-Note Copyable Examples

Every Reference entry and Explanation walkthrough is self-contained—never depending on `Documentation/Examples/` or an external vault:

- **Single-note / inline examples:** Pair the exact input snippet (` ```rhizome `, ` ```rhizome-sample `, or `` `◊ ...` ``) with any required frontmatter/inline property context and its **Rendered output** block.
- **Multi-note examples** (queries, rollups, backlinks, `| content`, `{% export %}` / `{% import %}`, task dependencies): Show 2–3 minimal, realistic notes inline as labeled Markdown blocks (`**Note: \`Projects/Atlas.md\`**`, `**Note: \`Projects/Beacon.md\`**`), followed by the authored ` ```rhizome ` block and its **Rendered output** block so readers and LLMs see the exact inputs and output on one screen and can paste them directly into a scratch folder.

---

## 3. Tailored AI Guidance, `/llms.txt`, & Preloaded Duck.ai Links

### 3.1 Zensical `llmstxt` Output Contract & Page Modularity

`zensical.toml` enables `[project.plugins.llmstxt]` alongside `"content.action.copy"` and `"content.code.copy"`:

- **Generated artifacts:** Under Zensical's default `use_directory_urls = true`, every `zensical build --clean --strict` emits `/llms.txt` (curated Markdown index), `/llms-full.txt` (single-file concatenation for large-context tools), `/index.md`, and clean `.md` twin files alongside each page's directory URL (`https://mlao-pdx.github.io/rhizome/ai-guide/index.md`, `.../reference/<slug>/index.md`, `.../explanation/<slug>/index.md`), rewriting relative page links inside those `.md` twins automatically.
- **Python `fnmatch` glob rule:** `[project.plugins.llmstxt.sections]` **must** use single-star `reference/*.md` and `explanation/*.md` patterns (or explicit `{ "file.md" = "summary" }` entries)—never `reference/**/*.md`, because Python's `fnmatch` requires a literal `/` match and silently skips direct children.
- **Pillar-specific sizing budgets (lines + UTF-8 bytes):** Pages are sized to match human reading/scanning patterns and real LLM web-fetch byte windows rather than source-code LoC ratchets (see Decision Record `I002` Rev 2.1):
  - `docs/user/index.md`: `40–100` lines target (`<= 150` lines and `<= 8 KB` enforced).
  - `docs/user/ai-guide.md`: `150–250` lines target (`<= 350` lines and `<= 20 KB` enforced), keeping initial AI session prompt context lean before Reference `.md` twins are fetched.
  - `docs/user/explanation/*.md`: `120–250` lines target (`<= 400` lines and `<= 20 KB` enforced), scoped to one top-to-bottom conceptual mental model per page.
  - `docs/user/reference/*.md`: `250–500` lines target (`<= 700` lines and `<= 32 KB` enforced), accommodating vertical multi-note fenced examples without squeezing multi-option items into dense tables or forcing arbitrary mid-domain page splits while remaining well inside single-fetch LLM windows.

### 3.2 `docs/user/ai-guide.md` Authoring & Version-Stamping Contract

`docs/user/ai-guide.md` serves both human readers clicking **Build with AI** and AI assistants fetching `https://mlao-pdx.github.io/rhizome/ai-guide/index.md`:

1. **Release-stamped header & Duck.ai launcher block (`<!-- ai-guide-release:start -->` ... `<!-- ai-guide-release:end -->`):**
   - Automatically updated by `updateAiGuideReleaseBlock(markdown, version, siteUrl)` in `scripts/release-notes.mjs` during `npm run release` (`applyStagedReleaseNotes`) and validated for idempotence in `tests/unit/user-docs.test.ts` and `tests/unit/release-notes.test.ts`.
   - Stamps the exact shipped SemVer release (`Rhizome v<version>`), **3 preloaded Duck.ai links** (`Write a live query or inline expression`, `Write a one-time note template`, `Convert or troubleshoot a snippet`), and a **vendor-agnostic copyable prompt block** beneath them for Claude, ChatGPT, local Ollama, or offline assistants.
2. **Preloaded Duck.ai URL mechanics:**
   - Format: `https://duckduckgo.com/?q=<encodeURIComponent(prompt)>&ia=chat&bang=true` (pre-fills Duck.ai's composer in the user's browser without auto-submitting; zero telemetry or network requests from the Obsidian plugin).
   - Length bound: Every encoded Duck.ai URL **must** be `<= 600` characters total to prevent browser or redirect truncation. Prompts stay compact by instructing the assistant to fetch `https://mlao-pdx.github.io/rhizome/ai-guide/index.md` (for `Rhizome v<version>`), answer using ` ```rhizome-sample ` first for live queries, and wait for the user's vault property/tag description.
3. **Authoritative AI rules inside `ai-guide.md`:**
   - **`Select vs. Shape` architecture:** `{% query <name> %}...{% endquery %}` selects notes using Rhizome's query syntax; filter pipelines (`| where:`, `| sort:`, `| group:`, `| pick:`) and loops shape results into Markdown.
   - **Missing and invalid property semantics:** Explain four-state behavior (`true`, `false`, `missing`, `invalid`) in concrete authoring terms—why `.status != "done"` excludes notes without `status`, and when to use `.status is null`, `not (.status == "done")`, or nullable `?` comparison operators.
   - **Hard negative guardrails:** Explicitly state that Rhizome is **not** standard Shopify/Jekyll Liquid, Dataview, or Templater—never invent Dataview DQL (`TABLE`, `LIST`, `FROM`, `WHERE`, `FLATTEN`), Templater `tp.*` JS calls, `@this` / `@query` sigils (use bare `this` and `query.<name>`), or Shopify/Jekyll Liquid forms (`{% assign x = y %}`, `{% unless %}`, `{% case %}`, `| compact`).
   - **`rhizome-sample`-first rule:** Always emit new or converted live queries inside ` ```rhizome-sample ` first and instruct the user to verify the sample walkthrough and missing/invalid diagnostics in Obsidian before removing `-sample`.
   - **Topic routing directory:** Annotated links to the exact `.md#anchor` Reference and Explanation twins so web-capable assistants load only the 1–2 pages relevant to the user's prompt.

---

## 4. Visual Assets, Modular Catalogs, & Phased Rollout

### 4.1 Selective Clipped Static PNGs (`Chunk 6.2`)

Visual assets are captured in Stage 6 (`Chunk 6.2`) strictly as deterministic element-clipped PNGs via `obsidian dev:screenshot` (`docs/user/assets/*.png`) after `await plugin.devFlushAndSettle()`—never Gifox `.gif` screencasts and never for text-only tables/lists where copyable Markdown output is clearer and lighter:

1. `README.md` two-pane hero (`Source mode` on left showing `◊` inline expression, `%%` inline property, and `rhizome` block; rendered Reading view on right).
2. `| plot` probability density curves and shaded credible intervals.
3. The 5 `| drivers` Tornado and Decision-Flip visual cards.
4. Inline sparklines and micro-bars (`| sparkline`, `| bar`).
5. Live Preview inline-property badges (`.`, `!`, `~`), linter diagnostic tooltips, and the Inline Properties Sidebar.
6. `rhizome-sample` workbench layout (collapsible walkthrough & **Things to check** callouts).

Until `Chunk 6.2`, planned visual slots use `<!-- ◊doc-screenshot: <asset-name> -->` HTML comments.

### 4.2 Target Modular Catalogs & Per-Item Man-Page Contract Across Phases (`Chunks 5.4–6.2`, `P.1`, `T.4`, `D.2`)

Pages grow incrementally with each shipped stage while respecting the pillar-specific line and byte budgets (`250–650` target / `<= 700` lines & `<= 32 KB` for Reference; `120–250` target / `<= 400` lines & `<= 20 KB` for Explanation), splitting Reference catalogs strictly along natural user-domain boundaries and enforcing a uniform **per-item `##` man-page contract** backed by an alphabetical **A–Z lookup directory** (`lookup-index.md`; see Decision Record `I004`):

- **Man-page `##` contract & first-mention linking:** Every shipped command, tag, filter, and code surface gets its own linkable `##` heading (`#slug`) covering **Purpose**, **Syntax**, **Input, output, & parameters** (including `null` / missing / invalid / `~...~` uncertain behavior, defaults, and closed enums), **Surfaces & limits** (live vs. one-time vs. inline `` `◊` `` vs. `{% export %}` vs. `partials/` & `layouts/`, plus hard caps), a **Self-contained example** + **Rendered output**, and **See also** links. Never bury a command, tag, filter, or code surface solely in a summary table row. Across `docs/user/**`, link the first mention per section to that item's canonical `#anchor`.
- **Reference (`docs/user/reference/`):**
  - Core & shipped Reference catalogs: `lookup-index.md` (alphabetical A–Z index of every shipped command, tag, filter, and code surface, split into `<= 15`-row letter-range tables), `hints-and-tips.md`, `glossary.md`, `inline-properties.md`, `inline-property-editing-and-sidebar.md`, `classifier-syntax.md`, `property-types-and-coercion.md`, `note-and-collection-fields.md` (including `file.nnOrder`, `prose.*` word/sentence/paragraph hierarchy, and unlinked `mentions`), `query-syntax.md` (renamed from `filter-syntax.md`), `sets-and-intervals.md`, `nullable-operators.md`, `uncertain-values-and-forecasting.md`, `uncertain-visualizations-and-drivers.md`, `codeblocks-and-inline-expressions.md`, `variables-and-system-values.md`, `exports-and-imports.md`, `template-tags.md`, `one-time-template-tags.md`, the 6 complete filter Reference sheets (`filters-select-and-order.md`, `filters-reshape-and-content.md`, `filters-group-and-summarize.md`, `filters-dates-numbers-and-math.md`, `filters-links-and-text.md`, `filters-render-and-charts.md`, superseding the single summary-table `template-filters.md`), `formatting-and-typography.md` (per-filter `##` entries for `| highlight`, `| emphasis` / `| italic`, `| strong` / `| bold`, `| strike`, `| smallcaps`, `| nowrap`, `| banner`, and CMoS `| typography` + `rhizome.typography.*`), and `commands-and-settings.md` (per-command `##` entries for every registered Command Palette command plus **Settings → Rhizome** options, extended in Stage `5.6c` for typing-aids/autocomplete and `5.6d` for `RhizomeCommand` / `RhizomeDoNotIndex`).
  - Track `P` / Track `T` / Track `D`: visualization filter reference (`| visualize`), `task-syntax-and-fields.md` (including `| dependencies` & `| tasks`), and `manuscript-and-vellum-docx-export.md` (paired with `lookup-index.md` entries and concise `#anchor` cross-links in `one-time-template-tags.md`, `formatting-and-typography.md`, `exports-and-imports.md`, and `ai-guide.md`; see [`Docx Export.md`](./Docx%20Export.md) §5.3 for the mandatory **Markdown-to-DOCX authoring recipes** covering `"manuscript"` Novel vs. Short-Story Shunn layouts, `{% frontmatter %}` title-page/core/custom properties, `* * *` $\to$ `#`, `==...==` / `| highlight` Word highlights, and `rhizome.docx.{paperSize, endMark}` alongside `"vellum"` `Heading 1` naming conventions—`Part 1: Title`, `Chapter 1: Title`, `Chapter :: Story Title`, `Prologue`/`Epilogue`/`Acknowledgments`—`Heading 2`–`5` subheads, `* * *` ornamental breaks vs. `<br>` textless scene breaks, `> quote`, `> [!verse]`, `> [!letter]` / `> [!written-note]`, custom callout titles, footnotes, vault PNG/JPEG/SVG images + `*Caption*`, `| icon`, `.theme-light` Pele ` ```mermaid ` / `| visualize` diagrams with dual SVG + `@3x` PNG fallback, `` `code` `` $\to$ `Vellum Monospace`, `| smallcaps` / `| lower | smallcaps` $\to$ `Vellum Small Caps`, and Vellum's "What not to do" checklist).
- **Concept explanations (`docs/user/explanation/`):**
  - Core & shipped Explanation pages: `select-vs-shape.md`, `filter-pipelines.md`, `live-views-vs-one-time-templates.md`, `missing-and-invalid-values.md`, `intervals-and-containment.md`, `why-inline-properties-use-comments.md`, `reading-sample-walkthroughs.md`, `estimating-with-ranges.md`, `reading-forecast-charts-and-drivers.md` (preserving all 5 Hubbard pedagogical pillars from `docs/spec/Uncertainty.md` §6), `sharing-values-across-notes.md`.
  - Stage `6.2` capstone additions: `language-over-configuration.md`, `property-types-and-vault-safety.md`.

---

## 5. Two-Tier Verification & Release-Locked GitHub Pages Pipeline

### 5.1 Tier 1 — Pure-Node Local Verification (`tests/unit/user-docs.test.ts`)

Local development requires **zero Python installation** and **zero extra npm dependencies**. `npm test` (via `verify:push`) and the `version` hook during `npm run release` (immediately after stamping `README.md`, `CHANGELOG.md`, and `docs/user/ai-guide.md`) run `tests/unit/user-docs.test.ts` directly in Vitest against `@core` parsers:

1. **Inventory, `zensical.toml` `nav` parity, & pillar sizing budgets:** Every `.md` file under `docs/user/` uses kebab-case (`[a-z0-9-]+\.md`), lives in one canonical pillar (`index.md`, `ai-guide.md`, `explanation/*.md`, or `reference/*.md`), appears in `zensical.toml`'s `nav` (and vice versa), and stays within its pillar line and UTF-8 byte cap (`index.md` `<= 150` lines / `8 KB`, `ai-guide.md` `<= 350` lines / `20 KB`, `explanation/*.md` `<= 400` lines / `20 KB`, `reference/*.md` `<= 700` lines / `32 KB`).
2. **Dialect, prose-first rhythm, grouped-table caps, & anti-jargon hygiene:** Zero unescaped `[[WikiLinks]]` outside code spans/fences, zero `◊Rhizome` `"001"` frontmatter, zero `Documentation/Examples` references, zero unescaped `%%...%%` comments in prose, zero lowercase/foldable `> [!note]` / `> [!tip]-` callouts in prose, zero `"Liquid"` leaks outside `ai-guide.md`, zero ` ```liquid ` code fences, zero pre-`0.9.0` `"Migration from earlier versions"` / `"Retired Liquid"` boxes, prose-first openings after `#` and `##` headings across `docs/user/**`, `<= 15` data rows per Markdown table (`<= 22` for atomic single-record field schemas), `index.md` conceptual-overview vs. anti-sitemap budget (`<= 12` bullet items), and zero banned internal TypeScript/AST/spec symbols from `.kilo/skill/user-documentation/SKILL.md`.
3. **Link, anchor, & asset resolution:** Every relative Markdown link (`[label](target.md#slug)`) and image embed resolves to an existing file in `docs/user/` and a matching Python-Markdown heading slug.
4. **Live parser conformance on every example:** Every authored ` ```rhizome `, ` ```rhizome-sample `, and inline `` `◊ ...` `` example across `docs/user/**` and `README.md` (unless explicitly marked as an intentional error illustration) passes Rhizome's Chevrotain query validator and Pass-1 template/inline analyzer with zero syntax diagnostics.
5. **`ai-guide.md` release parity:** Asserts `updateAiGuideReleaseBlock` idempotence against `package.json`'s `version` and verifies every preloaded Duck.ai URL is valid and `<= 600` characters.
6. **1:1 Reference `##` anchor & A–Z `lookup-index.md` completeness:** Asserts that every shipped template tag, registered filter, user-facing Command Palette command, and core code surface has a dedicated `##` heading (`#slug`) in `docs/user/reference/` and a direct link in `docs/user/reference/lookup-index.md`.

### 5.2 Tier 2 — GitHub Actions CI (`lint.yml`) & Release-Locked Deployment (`docs.yml`)

1. **Continuous strict build verification (`.github/workflows/lint.yml` + `.github/actions/build-docs/action.yml`):**
   - Runs a `docs` job on every push to `main` and pull request via the shared `.github/actions/build-docs` composite action (`actions/setup-python@v6` with `python-version: '3.14'`, `pip install -r docs/requirements.txt` for `zensical==0.1.6`, and `zensical build --clean --strict` without caching `.cache/` across CI runs), asserting that `site/index.html`, `site/index.md`, `site/llms.txt`, `site/llms-full.txt`, `site/ai-guide/index.md`, and representative `.md` twins exist.
2. **Release-locked GitHub Pages deployment (`.github/workflows/docs.yml`):**
   - Triggers on `release: types: [published]` (firing at the exact moment the maintainer publishes the draft GitHub Release created by `.github/workflows/release.yml`) and `workflow_dispatch` (with an optional `git_ref` input for initial bootstrap or emergency re-deploy).
   - Resolves checkout `ref` to `refs/tags/${{ github.event.release.tag_name }}` on `release` events (never raw `main` HEAD, preventing unreleased roadmap docs on `main` from leaking to the public site before a plugin release is published).
   - Runs `.github/actions/build-docs` (`zensical build --clean --strict` + `/llms.txt` and `.md` twin verification) and deploys `site/` via `actions/configure-pages@v5`, `actions/upload-pages-artifact@v4`, and `actions/deploy-pages@v4` under `environment: github-pages` (`permissions: contents: read, pages: write, id-token: write`, `concurrency: { group: pages, cancel-in-progress: false }`).
   - **One-time repository prerequisites:** GitHub repository **Settings → Pages → Build and deployment → Source** must be set to **GitHub Actions** (`build_type: "workflow"`), and **Settings → Environments → github-pages → Deployment branches and tags** must include a **Tag** deployment policy matching SemVer release tags (`*.*.*`) alongside branch `main` (GitHub seeds `github-pages` with branch `main` only by default, which otherwise rejects `refs/tags/<version>` deployments).
3. **CI supply-chain & Community Directory release hygiene (`Chunk 6.2`):**
   - All third-party GitHub Actions across `.github/workflows/*.yml` and `.github/actions/*/action.yml` pin full `40`-character commit SHAs (`uses: actions/checkout@<sha> # v6`).
   - `.github/workflows/release.yml` publishes `0.9.x`+ tags as standard (non-`--prerelease`) GitHub Releases (`prerelease=false` for strict `x.y.z` SemVer tags without `-beta` suffixes) because Obsidian's Community Plugin browser (`obsidian-releases`) ignores GitHub releases flagged `prerelease: true`. Pre-`1.0` language-stabilization expectations are communicated explicitly in `README.md` and `CHANGELOG.md`.

---

## 6. Decision Records

### `I001` — Documentation Hosting, Build Toolchain, & Release Synchronization

```mermaid
flowchart TD
  I001{{"(Rev 2.0)<br/>Issue: How should Rhizome build, verify, and publish<br/>version-accurate end-user documentation?"}}

  I001 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Obsidian Publish + scripts/sync-user-docs.mjs<br/>retyping into obsidian-narradin/Documentation/"])
  I001 ip002@==> P002(["REJECTED<br/>(Rev 2.0)<br/>GitHub Wiki (*.wiki.git) synced via<br/>submodule or release workflow"])
  I001 ip003@==> P003(["ACCEPTED<br/>(Rev 2.0)<br/>CI-only Zensical (zensical==0.1.6) deployed to<br/>GitHub Pages on release: [published] tag"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Native Obsidian callout and<br/>WikiLink chrome out of the box"]
  P001 con001@-. "-" .-> P005["(Rev 2.0 - cost)<br/>Paid manual UI publishing step drifts<br/>from SemVer plugin releases"]
  P001 con002@-. "-" .-> P006["(Rev 2.0 - cost)<br/>Requires sync-user-docs.mjs probes, ◊Rhizome 001<br/>frontmatter, and live desktop Obsidian to check"]
  P001 con003@-. "-" .-> P007["(Rev 2.0 - cost)<br/>Cannot emit /llms.txt, /llms-full.txt,<br/>or clean .md twins for AI tools"]

  P002 pro002@-- "+" --> P008["(Rev 2.0 - benefit)<br/>Zero-cost GitHub hosting with<br/>no static site generator"]
  P002 con004@-. "-" .-> P009["(Rev 2.0 - cost)<br/>Flat namespace, weak search/admonitions,<br/>and no /llms.txt or anchor validation"]

  P003 pro003@-- "+" --> P010["(Rev 2.0 - benefit)<br/>Free automated deploy locked to<br/>published release tags via docs.yml"]
  P003 pro004@-- "+" --> P011["(Rev 2.0 - benefit)<br/>Built-in search, admonitions, copy-page,<br/>and llmstxt .md twins"]
  P003 pro005@-- "+" --> P012["(Rev 2.0 - benefit)<br/>CI-only Python keeps local dev pure Node/Vitest<br/>with zero npm bloat"]
  P003 con005@-. "-" .-> P013["(Rev 2.0 - cost)<br/>Requires one-time GitHub Pages Actions setting<br/>and CommonMark links instead of WikiLinks"]

  P010 thus001@---> C001("(Rev 2.0)<br/>docs.yml checks out refs/tags/release.tag_name on release: [published]")
  P012 thus002@---> C002("(Rev 2.0)<br/>sync-user-docs.mjs retired; tests/unit/user-docs.test.ts gates local npm test")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I001 issue
  class P001,P002 rejected
  class P003 accepted
  class P004,P005,P006,P007,P008,P009,P010,P011,P012,P013 argument
  class C001,C002 consequence
  class pro001,pro002,pro003,pro004,pro005 linkPro
  class con001,con002,con003,con004,con005 linkCon

  ip003@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  pro005@{ animate: true }
  con005@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
```

### `I002` — Documentation Scope, Self-Contained Examples, & Visual Media

```mermaid
flowchart TD
  I002{{"(Rev 2.0)<br/>Issue: What documentation quadrants, example fixtures, and<br/>visual media can a single maintainer sustain accurately?"}}

  I002 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>4-quadrant Diátaxis site + docs/user/examples/<br/>vault fixtures + Gifox .gif screencasts"])
  I002 ip002@==> P002(["REJECTED<br/>(Rev 2.0)<br/>Separate downloadable sample vault<br/>paired with prose guides"])
  I002 ip003@==> P003(["REJECTED<br/>(Rev 2.0)<br/>3-pillar Reference, Explanation, & AI Guide with<br/>uniform <300-line / <=350-line cap across all pages"])
  I002 ip004@==> P013(["ACCEPTED<br/>(Rev 2.1)<br/>3-pillar Reference, Explanation, & AI Guide with<br/>pillar-specific line + UTF-8 byte budgets"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002
  P013 win003@-- "wins over" --> P003

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Hand-held tutorials and recipes<br/>for every common workflow"]
  P001 con001@-. "-" .-> P005["(Rev 2.0 - cost)<br/>High single-maintainer rot across tutorials,<br/>migration matrices, and .gif recordings"]
  P001 con002@-. "-" .-> P006["(Rev 2.0 - cost)<br/>Cross-file Documentation/Examples queries force<br/>readers and LLMs to jump between files"]

  P002 pro002@-- "+" --> P007["(Rev 2.0 - benefit)<br/>Decouples sample notes from<br/>obsidian-narradin dev vault"]
  P002 con003@-. "-" .-> P008["(Rev 2.0 - cost)<br/>Requires zip packaging, version sync,<br/>and manual vault switching by readers"]

  P003 pro003@-- "+" --> P009["(Rev 2.0 - benefit)<br/>Inline single- and multi-note blocks show inputs<br/>and output together on one copyable page"]
  P003 pro004@-- "+" --> P010["(Rev 2.0 - benefit)<br/>Compact pages prevent LLM context<br/>truncation when following links"]
  P003 pro005@-- "+" --> P011["(Rev 2.0 - benefit)<br/>Automated dev:screenshot PNGs cover visual<br/>charts and badges without manual video edits"]
  P003 con004@-. "-" .-> P012["(Rev 2.0 - cost)<br/>Drops step-by-step beginner tutorials<br/>and dedicated plugin migration pages"]
  P003 con005@-. "-" .-> P014["(Rev 2.1 - cost)<br/>Uniform 350-line code ratchet starves vertical<br/>multi-note Reference examples and forces dense tables"]

  P013 pro006@-- "+" --> P009
  P013 pro007@-- "+" --> P011
  P013 pro008@-- "+" --> P015["(Rev 2.1 - benefit)<br/>Pillar line + byte caps (Reference <=700L/32KB, Explanation<br/><=400L/20KB, AI Guide <=350L/20KB, Index <=150L/8KB)<br/>fit multi-note examples inside single LLM fetches"]
  P013 con006@-. "-" .-> P012

  P009 thus001@---> C001("(Rev 2.0)<br/>docs/user/examples/, tutorials/, how-to/, and Gifox .gif captures retired")
  P015 thus003@---> C003("(Rev 2.1)<br/>tests/unit/user-docs.test.ts enforces pillar-specific line and UTF-8 byte caps")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I002 issue
  class P001,P002,P003 rejected
  class P013 accepted
  class P004,P005,P006,P007,P008,P009,P010,P011,P012,P014,P015 argument
  class C001,C003 consequence
  class pro001,pro002,pro003,pro004,pro005,pro006,pro007,pro008 linkPro
  class con001,con002,con003,con004,con005,con006 linkCon

  ip004@{ animate: true }
  pro006@{ animate: true }
  pro007@{ animate: true }
  pro008@{ animate: true }
  con006@{ animate: true }
  thus001@{ animate: true }
  thus003@{ animate: true }
```

### `I003` — AI Authoring Guidance & Zero-Setup Assistant Entry Points

```mermaid
flowchart TD
  I003{{"(Rev 2.0)<br/>Issue: How should Rhizome equip AI assistants and users<br/>who author or convert queries and templates with AI?"}}

  I003 ip001@==> P001(["REJECTED<br/>(Rev 2.0)<br/>Separate per-topic AGENTS.md prompt packs<br/>duplicated alongside Reference prose"])
  I003 ip002@==> P002(["ACCEPTED<br/>(Rev 2.0)<br/>Single version-stamped ai-guide.md + Zensical llmstxt<br/>.md twins + 3 preloaded <=600-char Duck.ai links"])

  P002 win001@-- "wins over" --> P001

  P001 pro001@-- "+" --> P003["(Rev 2.0 - benefit)<br/>Self-contained prompt files need no<br/>follow-up link fetching"]
  P001 con001@-. "-" .-> P004["(Rev 2.0 - cost)<br/>Duplicates syntax tables across two trees<br/>that inevitably drift across releases"]

  P002 pro002@-- "+" --> P005["(Rev 2.0 - benefit)<br/>Single source of truth: AI reads exact<br/>.md Reference and Explanation twins"]
  P002 pro003@-- "+" --> P006["(Rev 2.0 - benefit)<br/>npm run release stamps shipped vX.Y.Z into<br/>ai-guide.md, Duck.ai links, and fallback prompt"]
  P002 pro004@-- "+" --> P007["(Rev 2.0 - benefit)<br/>Mandating rhizome-sample first lets Obsidian<br/>self-verify AI-generated queries safely"]
  P002 con002@-. "-" .-> P008["(Rev 2.0 - cost)<br/>Offline/non-browsing models must paste<br/>llms-full.txt or target .md pages manually"]

  P006 thus001@---> C001("(Rev 2.0)<br/>scripts/release-notes.mjs stamps <!-- ai-guide-release:start/end --> atomically")
  P007 thus002@---> C002("(Rev 2.0)<br/>Duck.ai links stay <= 600 chars and default live queries to rhizome-sample")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I003 issue
  class P001 rejected
  class P002 accepted
  class P003,P004,P005,P006,P007,P008 argument
  class C001,C002 consequence
  class pro001,pro002,pro003,pro004 linkPro
  class con001,con002 linkCon

  ip002@{ animate: true }
  pro002@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  con002@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
```

### `I004` — Reference Granularity, Per-Item Man-Page Entries, & Alphabetical Lookup

```mermaid
flowchart TD
  I004{{"(Rev 2.2)<br/>Issue: How should Reference pages organize commands, tags,<br/>filters, and code surfaces for instant lookup and deep-linking?"}}

  I004 ip001@==> P001(["REJECTED<br/>(Rev 2.0)<br/>Domain pages with 1-line summary tables<br/>(template-filters.md + scattered domain pages)"])
  I004 ip002@==> P002(["REJECTED<br/>(Rev 2.2)<br/>115+ separate micro-files<br/>(one .md file per filter, tag, and command)"])
  I004 ip003@==> P003(["ACCEPTED<br/>(Rev 2.2)<br/>Alphabetical A-Z lookup-index.md + dedicated ## man-page<br/>entries across cohesive <=700L/32KB Reference sheets"])

  P003 win001@-- "wins over" --> P001

  P001 pro001@-- "+" --> P004["(Rev 2.0 - benefit)<br/>Compact file count in zensical.toml nav"]
  P001 con001@-. "-" .-> P005["(Rev 2.2 - cost)<br/>Forces users to know domain buckets up front<br/>(e.g. | estimate hidden under Uncertain)"]
  P001 con002@-. "-" .-> P006["(Rev 2.2 - cost)<br/>Table cells omit full parameter schemas,<br/>limits, surface rules, and #anchor targets"]

  P002 pro002@-- "+" --> P007["(Rev 2.2 - benefit)<br/>Every item has an isolated URL and<br/>mandatory per-item template"]
  P002 con003@-. "-" .-> P008["(Rev 2.2 - cost)<br/>Overwhelms sidebar nav and splits sibling<br/>comparisons across 115+ tiny tabs"]
  P002 con004@-. "-" .-> P009["(Rev 2.2 - cost)<br/>Starves LLM web fetches into 6-10 hops per<br/>pipeline and breaks single-star llmstxt globs"]

  P003 pro003@-- "+" --> P010["(Rev 2.2 - benefit)<br/>A-Z lookup-index.md resolves any command, tag,<br/>filter, or code surface with zero category guessing"]
  P003 pro004@-- "+" --> P011["(Rev 2.2 - benefit)<br/>Every item gets a full ## man-page spec<br/>(Syntax, Params, Limits, Example) + unique #slug"]
  P003 pro005@-- "+" --> P012["(Rev 2.2 - benefit)<br/>Keeps sibling items scannable together and<br/>fits 1-2 LLM .md twin fetches within <=32KB"]
  P003 con005@-. "-" .-> P013["(Rev 2.2 - cost)<br/>Expands filter catalog from 1 summary file<br/>into 6 cohesive Reference sheets + lookup-index.md"]

  P010 thus001@---> C001("(Rev 2.2)<br/>docs/user/reference/lookup-index.md links every item alphabetically")
  P011 thus002@---> C002("(Rev 2.2)<br/>tests/unit/user-docs.test.ts enforces 1:1 ## anchor parity against shipped tags, filters, and commands")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I004 issue
  class P001,P002 rejected
  class P003 accepted
  class P004,P005,P006,P007,P008,P009,P010,P011,P012,P013 argument
  class C001,C002 consequence
  class pro001,pro002,pro003,pro004,pro005 linkPro
  class con001,con002,con003,con004,con005 linkCon

  ip003@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  pro005@{ animate: true }
  con005@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
```
