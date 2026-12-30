---
name: user-documentation
description: Authoritative 3-pillar structure (Reference, Concept explanations, Build with AI), tone, Zensical Markdown dialect, anti-jargon guardrails, and GitHub Pages vs. README rules for Rhizome end-user documentation. Load whenever creating, editing, or reviewing `README.md`, `docs/user/**`, `zensical.toml`, or user-facing release notes.
---

# User documentation guidelines

This skill is the single authoritative source of truth for Rhizome end-user documentation (`docs/user/**`, `zensical.toml`, and root `README.md`). Update it directly if documentation rules change.

## Purpose

Create documentation that helps Obsidian users and AI assistants succeed quickly, find accurate answers without reading developer specs, and understand Rhizome well enough to trust it with their vault.

Document the **current shipped plugin version only**. Do not document unreleased roadmap chunks from `docs/spec/Phased Implementation.md`, do not maintain parallel archives for older versions, and do not include pre-`0.9.0` pre-release migration boxes or "retired tags/filters" graveyards in Reference or Explanation pages (`CHANGELOG.md` records pre-Directory breaking changes; once listed in the Obsidian Community Directory at `0.9.0`, add focused migration admonitions only for breaking changes across public Community Directory releases).

## Information architecture: 3 pillars + `README.md` front porch

Organize content by the reader's immediate need, not by internal module structure. Tutorials (`tutorials/`), How-to recipes (`how-to/`), dedicated third-party migration matrices, shared sample vaults (`examples/`), and `.gif` screencasts are intentionally retired (`docs/spec/User Documentation Pipeline Specification.md` `I001–I003`).

| Location                 | Role                                                               | Reader need                                                                 | Documentation approach & sizing                                                                                                                                                                                                                                                                                                                                                                                    |
| :----------------------- | :----------------------------------------------------------------- | :-------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `README.md`              | **Front porch** (GitHub & Obsidian **Community plugins → Browse**) | "Is this plugin for me, is it safe, and can I try one thing in 60 seconds?" | Concise pitch, release summary, 60-second quickstart (typing `` `loz `` + `rhizome-sample` bounded query), docs signposts (`https://mlao-pdx.github.io/rhizome/`), installation, privacy/vault-safety disclosures, no-PR policy, and license.                                                                                                                                                                      |
| `docs/user/index.md`     | **Landing hub**                                                    | "How does Rhizome fit together, and where do I start for my goal?"          | Conceptual overview (`60–120`-line target, `<= 150`-line / `<= 8 KB` cap) of Rhizome's vault-insight + note-creation model, inline `` `◊` `` vs. codeblocks, and `Select` (`{% query %}`) vs. `Shape` (`\|` filters), followed by `4–6` curated workflow signposts (never a file sitemap).                                                                                                                         |
| `docs/user/reference/`   | **Reference**                                                      | "What does this command, setting, filter, tag, or syntax mean?"             | Domain-cohesive (`250–500`-line target, `<= 700`-line / `<= 32 KB` cap) complete catalogs backed by an alphabetical A–Z lookup directory (`reference/lookup-index.md`) and `glossary.md`, giving every shipped command, tag, filter, and code surface its own linkable `##` man-page entry (`Syntax`, `Input & output`, `Parameters & options`, `Surfaces & limits`, `Example` + **Rendered output**, `See also`). |
| `docs/user/explanation/` | **Concept explanations**                                           | "Why does this work this way?"                                              | Focused (`120–250`-line target, `<= 400`-line / `<= 20 KB` cap) prose-led single-concept mental models, design rationale, trade-offs, and vault-safety guarantees.                                                                                                                                                                                                                                                 |
| `docs/user/ai-guide.md`  | **Build with AI**                                                  | "Help my AI assistant write or convert Rhizome queries and templates."      | Compact (`150–250`-line target, `<= 350`-line / `<= 20 KB` cap) version-stamped (`<!-- ai-guide-release:start/end -->`) AI authoring guide, 3 preloaded Duck.ai links + copyable prompt, guardrails, and complete `.md` page routing directory.                                                                                                                                                                    |

Keep each page in **one** primary pillar, respect its pillar-specific line and UTF-8 byte ceiling (sized by reader reading/scanning pattern and real LLM web-fetch byte budgets rather than source-code LoC ratchets), and register every page in `zensical.toml` `nav`.

## Tone, voice, structure, and anti-jargon guardrails

Write in a calm, direct, capable voice:

- Be practical and respectful of the reader's time.
- Use plain language, short sentences, active voice, and concrete verbs.
- Address the reader as "you" when giving instructions.
- Use present tense for plugin behavior and factual statements.
- Use imperative verbs for steps: "Open," "Select," "Add," "Run."
- Ban filler, hype, and subjective qualifiers: **never** write "simply," "just," "obviously," "easily," "powerful," "seamlessly," or "leverage."

Prefer:

> Add `status: active` to the note properties.

Avoid:

> You can simply leverage the status property to easily configure active status.

### Prose-first rhythm & anti-bullet-list discipline

Prevent pages from degenerating into walls of bold-lead bullet lists or ungrouped mega-tables:

- **Every `#` and `##` section opens with prose:** Begin every `#` page and `##` section in `docs/user/**` with `1–3` sentences of plain explanatory prose stating what the concept or group does, why it matters, or how data flows through it—never jump straight from a `#` or `##` heading into a bare bullet list, numbered list, or Markdown table.
- **Match structure to content:**
  - **Prose paragraphs** explain mental models, cause-and-effect ("why"), how containers/modes interact, and how data changes shape across a pipeline.
  - **Grouped tables (`<= 15` data rows per table)** present parallel items sharing uniform columns (operators, flags, settings, or filters within one behavioral flavor). Whenever a catalog exceeds `15` rows, split it into sub-tables under domain or behavioral `###` / `##` headings—never maintain a `25–40`-row flat dictionary table. Exception: atomic schema tables of a single built-in record (such as the `20` fields on a `tasks` item) may reach `<= 22` rows when splitting mid-record would harm lookup.
  - **Short bullet lists (`3–6` concise items)** list unordered constraints, options, or checklists that do not share uniform table columns. If a bullet grows past ~2 sentences, promote it to prose or a `###` subsection rather than stacking multi-sentence `- **Bold label:** ...` pseudo-paragraphs.
- **Curated `index.md` (never mirror `zensical.toml`):** Zensical already renders the complete page tree in the left navigation sidebar, and `ai-guide.md` + `/llms.txt` hold the exhaustive `.md` file directory for AI tools. `docs/user/index.md` must explain Rhizome's conceptual model first and offer `4–6` curated workflow entry points (`<= 12` bullet items total on `index.md`), never a 25-bullet file inventory.

### Hard ban on internal symbols, "Liquid" framing, and spec jargon

End users are Obsidian writers, researchers, and PKM builders—not compilers or TypeScript developers. **Never** leak internal identifiers, underlying template-library names, or spec shorthand into `README.md` or `docs/user/**`:

- **Document Rhizome as its own language (no "Liquid" framing in human docs):** Rhizome has diverged significantly from Shopify/Jekyll Liquid (`<expr> as <var>`, `.prop` / `.(...)`, `@today` intervals, four-valued missing/invalid logic, `~...~` uncertainty). Never describe Rhizome templates, tags, or pipelines as "Liquid" in `README.md`, `docs/user/index.md`, `docs/user/reference/**`, or `docs/user/explanation/**`, never include "Retired Liquid tags/filters" boxes, and use ` ```text ` (never ` ```liquid `) for abstract `<placeholder>` syntax blocks. Mention `Liquid` **only** inside `docs/user/ai-guide.md`'s negative guardrail so LLMs do not fall back to Shopify/Jekyll training habits.
- **No TypeScript / engine identifiers:** Never mention `VaultQueryMatch`, `InlineHostResolver`, `NULL_MATCH_PROTO`, `TemporalDrop`, `DurationDrop`, `UncertainSpec`, `ExportGraph`, `ExportValueCache`, `or4VL`, `classify()`, `FileManager.processFrontMatter`, `DocumentCache`, or internal error constant names (`ERROR_TYPE_MISMATCH`, `TEMPLATE_SYNTAX_ERROR`, `DOC_INVALID_PROPERTY_VALUE`). Describe what the user sees and writes instead.
- **No CamelCase spec terms:** Write "codeblock" (not `RhizomeCodeBlock`), "position marker" (not `PositionMarkers`), "templates folder" (not `TemplateDirectory`), "folder fallback order" (not `FolderLadder`).
- **No academic or parser-internal shorthand:** Write "missing" and "invalid" values (not "Kleene/Belnap 4VL", `2VL`/`4VL`, or "epistemic truth states"), "property type priority" (not "Rung 1 / Rung 2 / Rung 3" or "widening semilattice join"), "characters" (not `UTF-16 code units`), and "control characters such as tabs or line breaks" (not `Cc control character`).
- **No formal grammar dumps in user docs:** Keep EBNF blocks and generated railroad SVG diagrams (`docs/railroad/`) strictly in developer/spec docs—never in `docs/user/**`.

## Terminology, casing, and formatting

- **Core language nouns (never conflate `query`, `tag`, `expression`, and `filter`):**
  - **Query (`{% query <name> %}...{% endquery %}` / Query syntax):** Selects matching vault notes using boolean, comparison, interval, collection `{ ... }`, link-arrow (`->`, `<-`), and `search(...)` conditions (`reference/query-syntax.md`). Avoid calling query conditions "filters" when contrasting them with `|` pipelines.
  - **Tag (`{% ... %}`):** Controls structure and execution—declaring queries, conditionals, loops, variable bindings, exports/imports, reusable partials/layouts, or one-time note actions (`{% target %}`, `{% frontmatter %}`, `{% prompt %}`).
  - **Expression (`{{ ... }}` or `` `◊ ...` ``):** Evaluates a value or pipeline and renders the result into Markdown.
  - **Filter (`| name`):** A left-to-right pipeline stage after `|` that narrows/orders items, reshapes/enriches items, groups/cross-tabulates, summarizes to one value, formats a scalar/prose value, or renders a Markdown block or chart (`reference/lookup-index.md`, `reference/filters-*.md`, `explanation/filter-pipelines.md`).
  - **Codeblock (` ```rhizome ` / ` ```rhizome-sample `):** Multi-line container that renders a read-only live view in normal vault notes, opens the interactive sample workbench with `-sample`, or generates/updates notes inside `<Rhizome folder>/templates/`, `partials/`, and `layouts/`.
- **Canonical glossary:** Use one canonical plain-English term for each Rhizome concept; never alternate between near-synonyms. Define unfamiliar terms at first meaningful use and register every Rhizome-specific term in `docs/user/reference/glossary.md`.
- **Kebab-case filenames, sentence-case headings:**
  - Every `.md` file in `docs/user/` uses **kebab-case** (`[a-z0-9-]+\.md`) so HTTP and `/llms.txt` `.md` twin URLs never contain `%20` escapes. Never create `docs/user/templates/` (excluded by Zensical defaults).
  - Use **sentence case** for all headings (`#`, `##`, `###`) and `zensical.toml` `nav` labels, preserving capitalization only for proper nouns (`Obsidian`, `Markdown`, `Dataview`, `Templater`, `QuickAdd`, `Notebook Navigator`, `Lucide`, `Vellum`, `Duck.ai`, `GitHub`, `Rhizome`, `AI`, `CMoS`).
- **UI labels:** Use exact in-app UI labels in **bold**, with arrow navigation: **Settings → Community plugins**, **Settings → Rhizome → Rebuild index**. Prefer "select" for UI interactions.
- **Code formatting:** Format literal input, commands, property names, tags, folder paths, and Rhizome syntax in inline code: `due`, `#project/active`, `Projects/`, `` `◊ @today` ``.
- **Non-shadowing example variable names:** Never name local example variables (`{% assign %}`, `{% for %}`, `{% mock %}`, `{% query <name> %}`, or `as` aliases) after Rhizome tags, filters, or built-in collections (`list`, `table`, `group`, `tree`, `sort`, `map`, `date`, `number`, `duration`, `icon`, `json`, `heading`, `callout`, `target`, `prompt`, `render`, `layout`, `tags`, `tasks`, `links`, `headings`). Use clear value or domain nouns instead (`items`, `entries`, `milestones`, `projects`, `scenes`, `obj`, `meta`, `total`, `reviewDate`).

## Markdown dialect (`docs/user/**` vs. `README.md`)

### 1. `docs/user/**` (Built by Zensical + emitted as `.md` LLM twins)

- **Links:** Use standard relative Markdown links with `.md` extensions and Python-Markdown heading slugs: `[Query syntax](query-syntax.md#comparison-operators)`, `[Position marker](../reference/glossary.md#position-marker)`. **Never** use unescaped `[[WikiLinks]]` outside inline code or fenced examples (`[[Project Atlas]]` inside a code fence or backticks is fine when showing Obsidian note content).
- **Zero `◊Rhizome` frontmatter or `%%` prose comments:** Pages in `docs/user/` are built statically in CI and never synced into an Obsidian vault. Never add `◊Rhizome: {"001": ...}` frontmatter, and never use `%%...%%` comments in prose (`%%...%%` belongs only inside inline code or fenced examples illustrating Rhizome inline properties).
- **Admonitions and callouts:**
  - For titled, multi-paragraph, collapsible, or code-containing callouts, use Python-Markdown admonitions (`!!! note`, `!!! tip`, `!!! warning`, `!!! important "Title"`) or collapsible details (`??? tip "Collapsible title"`), always leaving **one blank line** after the `!!!` / `???` header before the **4-space indented body** so Prettier preserves the 4-space indentation.
  - Simple untitled blockquote callouts may use **ALL-UPPERCASE** markers (`> [!NOTE]`, `> [!TIP]`, `> [!WARNING]`, `> [!IMPORTANT]`, `> [!CAUTION]`).
  - **Never** use lowercase `> [!note]`, inline-titled `> [!important] Title`, or foldable `> [!tip]-` outside literal fenced examples showing Obsidian's own callout output.
- **Visual assets & Stage 6 placeholders:**
  - Static element-clipped PNGs (`docs/user/assets/*.png`) are captured via `obsidian dev:screenshot` in `Chunk 6.2` only where visuals convey information text cannot (`| plot`, `| drivers` patterns, sparklines/micro-bars, Live Preview badges/Sidebar, `rhizome-sample`). Never add `.gif` screencasts.
  - Until `Chunk 6.2`, mark planned visual slots with an HTML comment (`<!-- ◊doc-screenshot: <asset-name> -->`).

### 2. Root `README.md` (GitHub & Obsidian Plugin Browser)

- **Links:** Use standard Markdown links (`[Label](https://mlao-pdx.github.io/rhizome/...)` or repo-relative links to `LICENSE` / `CHANGELOG.md` / `THIRD-PARTY-NOTICES.md` / `docs/principles.md`). Never use `[[WikiLinks]]`.
- **Release summary markers:** Always preserve `<!-- release-summary:start -->` and `<!-- release-summary:end -->` intact—`scripts/release-notes.mjs` stamps release summaries there automatically.
- **60-second quickstart ergonomics & safe query habits:**
  - Prompt the reader to **type** `` `loz `` and press **Enter** for the inline expression step so they experience Rhizome's editor autocomplete first-hand (while still showing the finished Markdown snippet below for readers browsing on GitHub or in Obsidian's plugin browser).
  - Never use an empty `{% query %}` body as a beginner quickstart (empty queries select the entire vault up to `cutoff:`). Start live query quickstarts in ` ```rhizome-sample ` with a bounded, universally matchable condition (such as `file.modified in @thisyear..@today`), point out how the sample workbench explains the matched notes and calendar window, and then switch the fence to ` ```rhizome `.
- **Required sections:** Universal top-half pitch, release summary, two-pane screenshot slot (`<!-- ◊doc-screenshot: readme-two-pane-hero -->` until `Chunk 6.2`), 60-second quickstart, documentation links (**Reference**, **Concept explanations**, **Build with AI** at `https://mlao-pdx.github.io/rhizome/`), installation & compatibility (`Obsidian 1.15.1+`, desktop & mobile), local/offline privacy & vault-safety disclosures, feedback policy (**no pull requests**; feature requests must fit `docs/principles.md` and `docs/language-principles.md`), single link to `docs/dev/architecture-and-testing.md`, `MIT` license, and credits.

## Pillar rules & self-contained examples

### Self-contained single-note and multi-note examples

Never reference `Documentation/Examples/` or external fixture files. Every example must stand on its own:

- **Single-note / inline features:** Show the authored expression or `rhizome` block alongside any needed note property context and its **Rendered output**.
- **Multi-note features** (queries, rollups, backlinks, `| content`, `export`/`import`, task dependencies): Show 2–3 minimal input notes inline as labeled blocks (`**Note: \`Projects/Atlas.md\`**`, `**Note: \`Projects/Beacon.md\`**`), followed by the ` ```rhizome ` block and its **Rendered output**.
- If a snippet intentionally demonstrates invalid syntax, mark its opening fence as ` ```rhizome title="invalid-example" ` (or wrap inline invalid syntax in plain non-`◊` prose description) so `tests/unit/user-docs.test.ts` knows an error diagnostic is expected.

### Reference (`docs/user/reference/`)

Reference documentation is factual, complete, neutral, and scannable:

- **Alphabetical A–Z lookup directory (`reference/lookup-index.md`):** Users who already know the name of a filter (`| estimate`, `| fan`), tag (`{% mock %}`, `{% target %}`), command (**Cycle inline visibility mode**), or code container (`rhizome-sample`, `` `◊ ...` ``, `%%.key:: value%%`) must never have to guess which domain or behavioral group owns it. `reference/lookup-index.md` indexes **every** shipped command, tag, filter (including aliases such as `italic`/`emphasis` and `bold`/`strong`), and code surface alphabetically (chunked into `<= 15`-row letter-range tables) and links directly to each item's canonical `##` anchor.
- **No table-only commands, tags, filters, or code surfaces ("Man-page" `##` contract):** Never bury any shipped command, tag, filter, or code surface solely inside a summary table cell or prose paragraph. Every command, tag, filter, and code surface has a dedicated, linkable `##` heading (`#slug`) on its Reference sheet:
  - **Commands:** `## **<Exact Command Palette Title>**` (resolving to slug `#<kebab-command-title>`) covering **Availability**, **Behavior & options**, **Limits & edge cases**, and **See also** (plus an inline before/after example where the command transforms note text).
  - **Tags & filters:** `## \`{% <tag> %}\``(slug`#<tag>`, or `#inline-comment`for`{% # %}`) and `## \`| <filter>\``(slug`#<filter>`, with explicit `##`alias redirects or shared pair headings where appropriate, verified by`tests/unit/user-docs.test.ts`so every registered tag and filter name has a canonical entry and link in`lookup-index.md`) covering:
    1. **Purpose** (`1–2` plain-English sentences opening the `##` section)
    2. **Syntax** (` ```text ` signature showing exact positional and named arguments, defaults, and `[as <var>]` rules)
    3. **Input, output, & parameters** (accepted input types, `null` / missing / invalid / `~...~` uncertain behavior, allowed enum values, and defaults)
    4. **Surfaces & limits** (where it is allowed—live `rhizome` / `rhizome-sample`, one-time templates, inline `` `◊ ...` ``, `{% export %}`, `partials/` & `layouts/`, nested filter closures—plus hard caps such as `0..10,000` count, `64` tree depth, `256` fan steps, `5` transclusion depth, or `5,000` default query cutoff)
    5. **Self-contained example** paired with **Rendered output**
    6. **See also** links
- **First-mention cross-linking rule:** Across `docs/user/**`, link the **first mention** of a referenced command, tag, filter, or code surface within a section (and in **See also** / **Related** footers) to its canonical `##` anchor rather than linking only to a top-level page or repeating identical links in consecutive sentences.
- **Prose framing & grouped sub-tables (`<= 15` rows per table):** Open each `#` and `##` section with `1–3` sentences of prose before any table or list, and keep auxiliary tables (settings, operator precedence, enum values, letter-range A–Z index chunks) `<= 15` data rows (`<= 22` for atomic single-record schemas).
- **Focused Reference sheets (`<= 700` lines and `<= 32 KB` max):** Split full man-page catalogs across cohesive Reference sheets (`filters-select-and-order.md`, `filters-reshape-and-content.md`, `filters-group-and-summarize.md`, `filters-dates-numbers-and-math.md`, `filters-links-and-text.md`, `filters-render-and-charts.md`, `formatting-and-typography.md`, `template-tags.md`, `one-time-template-tags.md`, `commands-and-settings.md`, etc.) so every item fits its complete specification and copyable example comfortably inside `250–650` lines (`<= 700` lines / `<= 32 KB` hard cap).

### Concept explanations (`docs/user/explanation/`)

Explanation pages answer "why" and build one accurate mental model top-to-bottom (`select-vs-shape.md`, `filter-pipelines.md`, `live-views-vs-one-time-templates.md`, `missing-and-invalid-values.md`, `why-inline-properties-use-comments.md`, `reading-sample-walkthroughs.md`, etc.), anchored in concrete inline examples and narrative prose rather than bullet checklists. Target `120–250` lines (`<= 400` lines and `<= 20 KB` max); if an explanation grows past that, split it into distinct conceptual questions.

### Build with AI (`docs/user/ai-guide.md`)

- Target `150–250` lines (`<= 350` lines and `<= 20 KB` max), since `ai-guide.md` is loaded in full at the start of AI-assisted sessions before any Reference twin is fetched.
- Always preserve `<!-- ai-guide-release:start -->` and `<!-- ai-guide-release:end -->` intact—`scripts/release-notes.mjs` (`updateAiGuideReleaseBlock`) stamps the shipped SemVer version, the 3 preloaded Duck.ai URLs (`<= 600` chars each), and the fallback copyable prompt automatically during `npm run release`.
- Instruct AI assistants to: (1) distinguish `{% query %}` selection from `|` filter pipeline shaping, (2) respect missing/invalid property exclusion on `!=` and `<`, (3) treat Rhizome as its own language—never emitting Shopify/Jekyll Liquid (`{% assign x = y %}`, `{% unless %}`, `{% case %}`, `| compact`), Dataview DQL (`FROM`/`WHERE`/`TABLE`), Templater `tp.*`, or `@this`/`@query`, and (4) emit live queries as ` ```rhizome-sample ` first so users inspect the walkthrough before switching to ` ```rhizome `.

## Migration call-out format (post-`0.9.0` public releases only)

Do **not** add migration callouts for pre-`0.9.0` pre-Directory changes (`CHANGELOG.md` covers those). Once `0.9.0` ships in the Obsidian Community Directory, if a later tagged release breaks an earlier public workflow, place a concise admonition adjacent to the affected feature:

```markdown
!!! important "Migration from v0.9.x"

     Describe the old public syntax and its exact replacement in 1–2 sentences.
```

## Quality checklist & verification ("Integrate, don't append")

Before finishing any documentation change, confirm that:

1. **Integrate, don't append, and register in the A–Z index:** Every new or updated command, tag, filter, or code surface has its own complete `##` man-page entry on its matching Reference sheet, an alphabetical entry in `docs/user/reference/lookup-index.md` linking to that exact `#anchor`, and first-mention `#anchor` cross-links where referenced (never buried as a table-only row, appended to flat `> 15`-row tables, or added as raw file-inventory bullets on `docs/user/index.md`).
2. Every `.md` file in `docs/user/` uses kebab-case, stays within its pillar line and UTF-8 byte cap (`index.md` `<= 150` lines / `8 KB`, `ai-guide.md` `<= 350` lines / `20 KB`, `explanation/*.md` `<= 400` lines / `20 KB`, `reference/*.md` `<= 700` lines / `32 KB`), belongs to one pillar, and is listed in `zensical.toml` `nav` (and `[project.plugins.llmstxt.sections]` uses `reference/*.md` / `explanation/*.md`, never `**/*.md`).
3. Every `#` and `##` heading in `docs/user/**` opens with prose before any list or table, every table stays within its row cap (`<= 15` rows; `<= 22` for single-record field schemas), and `index.md` stays a conceptual overview + curated pathway hub (`<= 12` bullets).
4. Zero TypeScript types, AST rule names, railroad SVGs, `"Liquid"` leaks (outside `ai-guide.md`), ` ```liquid ` fences, `◊Rhizome` `"001"` frontmatter, `Documentation/Examples` paths, lowercase/foldable `> [!note]` / `> [!tip]-` prose callouts, or unescaped `[[WikiLinks]]` appear in `README.md` or `docs/user/**`.
5. Every UI label is **bold** and matches `src/main.ts` / `src/settings.ts` verbatim; every syntax literal is in `` `inline code` ``.
6. Every relative Markdown link and `#heading-slug` anchor resolves cleanly, and `README.md` + `docs/user/ai-guide.md` keep their `<!-- release-summary:* -->` and `<!-- ai-guide-release:* -->` markers intact.
7. Run `npm test` (which executes `tests/unit/user-docs.test.ts` over every file, link, heading slug, structural rhythm check, `zensical.toml` entry, `ai-guide.md` stamp, and `rhizome` / `◊` example) and `npm run format:check`.
