# User Documentation Pipeline: Specification

## Terminology

Obsidian terms such as note, frontmatter, wiki-link, Obsidian Publish, and vault are assumed to be understood. Syntax elements used in Rhizome are written as `inline code`. Defined domain terms from `docs/spec/One-time Templates.md` and `docs/spec/Live Obsidian Testing and Soak Specification.md` (such as RhizomeCodeBlock, TemplateDirectory, PositionMarkers, `excludedFolders`, and Idiomatic Mutation Ladder) carry the same meanings inside this specification—while end-user prose in `docs/user/` and `README.md` strictly follows the plain-language, anti-jargon, and sentence-case rules in `.kilo/skill/user-documentation/SKILL.md`.

---

## 1. Repository Source of Truth, Diátaxis Structure, & `README.md` Front Porch

### 1.1 `docs/user/` Diátaxis Tree

All Obsidian Publish user documentation is authored and version-controlled exclusively in `docs/user/` inside the repository, organized along the four Diátaxis quadrants plus shared sample fixtures and static visual assets. Prose filenames and `Documentation/` subfolder names use **sentence case** (preserving proper nouns):

| Repository Path          | Diátaxis Role          | Rhizome Content Coverage                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| :----------------------- | :--------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/user/index.md`     | Landing hub            | Plain-language overview of Rhizome's index and template model, quick navigation across Tutorials, How-to guides, Reference, Explanation, and the live sample dataset.                                                                                                                                                                                                                                                                                                         |
| `docs/user/tutorials/`   | Learning-oriented      | Guided progressive lessons (`Tutorials 1–5`, runnable standalone via `Documentation/Examples/` or short starter snippets; see §4.3).                                                                                                                                                                                                                                                                                                                                          |
| `docs/user/how-to/`      | Task-oriented          | Goal-focused recipes for concrete vault tasks plus a dedicated _Coming from other plugins_ subsection covering Dataview, Templater, and QuickAdd migrations (see §4.4).                                                                                                                                                                                                                                                                                                       |
| `docs/user/reference/`   | Information-oriented   | Complete user-facing catalogs without internal TypeScript/AST symbols or railroad grammar SVGs: `Glossary.md`, `Filter syntax.md`, `Template syntax.md` (using `<VarPath>` / `<ExportPath>` slot names where helpful without exposing parser internals), `Property types and coercion.md`, `Classifier syntax.md`, `Inline properties.md`, Commands, and Settings.                                                                                                            |
| `docs/user/explanation/` | Understanding-oriented | User-question-titled conceptual pages: `How missing and invalid properties behave.md`, `Why inline properties use comments.md`, `How uncertain ranges and forecasts behave.md` (Hubbard 90% range calibration, the Domino Check for independent vs. shared-driver variables, and reading the 5 `\| drivers` visual patterns), live queries vs. one-time templates, cross-note `export` / `import` read-only evaluation, and Rhizome's language-over-configuration philosophy. |
| `docs/user/examples/`    | Live sample dataset    | Self-contained domain notes (projects, chapter writing-pace logs, books, research logs; proper-noun titles preserved) queried by live examples across the documentation pages.                                                                                                                                                                                                                                                                                                |
| `docs/user/assets/`      | Media & screenshots    | Clipped `dev:screenshot` PNGs of rendered outputs (including light/dark sparklines, `\| plot` density curves, and `\| drivers` Tornado / Decision-Flip cards) and Gifox `.gif` screencasts of interactive editor/modal workflows (`docs/railroad/assets/*.svg` stays developer/spec-only and is never synced into `docs/user/` or `Documentation/`).                                                                                                                          |

### 1.2 Root `README.md`, Developer Docs, & Issue Guardrails

- **Root `README.md` (GitHub & Obsidian Community Plugin Browser):** Acts as the end-user front porch rather than developer documentation:
  1. Plain-language pitch keeping the top half strictly universal across Obsidian workflows (comment-carried inline properties, metadata templates, missing/invalid-aware queries, and calibrated range-based uncertainty; any TTRPG or niche community callout sits concisely below the universal top half) + `<!-- release-summary:start -->` ... `<!-- release-summary:end -->` release summary slot (maintained by `scripts/release-notes.mjs`).
  2. Two-pane hero screenshot (`<!-- ◊doc-screenshot: readme-two-pane-hero -->` placeholder until Stage 6 capture) + **60-second quickstart** showing `` `◊ @today` ``, `` `◊ this.file.modified | date: "YYYY-MM-DD"` ``, and a minimal ` ```rhizome ` query block with expected output.
  3. Diátaxis signpost links pointing to the Obsidian Publish site (`https://publish.obsidian.md/rhizome` placeholder base URL until Stage 6 Publish launch; standard CommonMark links only, never `[[WikiLinks]]`).
  4. Installation and compatibility (`Obsidian 1.15.1+`, desktop and mobile).
  5. Local/offline privacy and vault-safety disclosures (100% offline, zero telemetry, read-only indexing/rendering, explicit opt-in template writes, comment-carried inline properties, and explicit disclosure that `{% export %}`, `{% import %}`, and `@import` **never modify vault files** while `ExportGraph` indexes static declarations in local IndexedDB and importing evaluates upstream notes read-only in memory).
  6. Feedback policy: bug reports welcome; **pull requests are not accepted**; feature requests are evaluated strictly against `docs/principles.md` (including **Principle 9: Language over configuration**) and `docs/language-principles.md`; single contributor/developer link to `docs/dev/architecture-and-testing.md`.
  7. `MIT` license (`LICENSE`, `THIRD-PARTY-NOTICES.md`) and credits.
- **No root `CONTRIBUTING.md`:** Architecture, Vitest unit vs. local `fast-check` property tiers, `.fast-check-findings` promotion, and ESLint boundary rules live in `docs/dev/architecture-and-testing.md` so GitHub does not display pull-request contribution prompts.
- **Structured GitHub Issue Forms (`.github/ISSUE_TEMPLATE/`):** `bug_report.yml`, `feature_request.yml` (requiring requesters to confirm alignment with `docs/principles.md` and `docs/language-principles.md` and warning that PRs are not accepted), and `config.yml`.

---

## 2. Vault Layout, Index Isolation, & Obsidian Publish Boundary

### 2.1 Target Vault Tree (`Documentation/`)

`scripts/sync-user-docs.mjs` projects `docs/user/` into the `Documentation/` subtree of the `obsidian-narradin` vault using sentence-case folder names:

```text
Documentation/
  Index.md
  Tutorials/
  How-to/
  Reference/
  Explanation/
  Examples/
  assets/
```

### 2.2 Index Isolation Between Prose Pages and `Documentation/Examples/`

When rendering documentation inside `obsidian-narradin` (for authoring review, screenshot capture, or Obsidian Publish staging):

1. **Test sandbox exclusion:** `RhizomeSettings.excludedFolders` is set to `["Test"]` (plus any quarantined `"Test/branch-k"` paths) so test fixtures never appear in documentation queries. (Conversely, during `npm run test:obsidian` and `npm run test:soak`, `excludedFolders` includes `"Documentation"` per `docs/spec/Live Obsidian Testing and Soak Specification.md` §2.3.)
2. **Preventing documentation prose from polluting `Documentation/Examples/` queries:**
   - Pure prose documentation pages under `Index.md`, `Tutorials/`, `How-to/`, `Reference/`, and `Explanation/` carry `◊Rhizome: {"001": "Do not index or query."}` in YAML frontmatter so their explanatory tags, example properties, and links never pollute `query` results targeting `Documentation/Examples/`.
   - **Host-note inline-expression exception:** Because `InlineHostResolver` skips notes flagged with `◊Rhizome` code `"001"`, any documentation page that specifically demonstrates live host-note `` `◊ ...` `` inline expressions omits `"001"` on that note and scopes example vault queries explicitly (e.g., `file.parent == "Documentation/Examples"` or dedicated example tags) so query counts remain deterministic.

### 2.3 Structural Obsidian Publish Boundary

Obsidian Publish selection is restricted structurally to the `Documentation/` folder (and never vault root):

- `Rhizome/` (including `Rhizome/logs/` diagnostic tables and `‼️Description‼️` columns) and `Test/` (including quarantined soak branches) sit outside `Documentation/` at the vault root and can never be selected or leaked during publishing.

---

## 3. Idiomatic CLI "Retype" Sync & Drift Guardrails (`scripts/sync-user-docs.mjs`)

### 3.1 CLI Chokepoint & No Backdoor `fs` Writes

`node scripts/sync-user-docs.mjs` routes every vault read and mutation exclusively through `scripts/obsidian-ctl.mjs` (`vault=obsidian-narradin`), obeying the Idiomatic Mutation Ladder (`docs/spec/Live Obsidian Testing and Soak Specification.md` §3.2). Direct host `node:fs` copies into `obsidian-narradin/Documentation/` are forbidden so Obsidian's `Vault`, `MetadataCache`, `.obsidian/types.json` property registry, and internal-link graph observe every change natively.

### 3.2 Per-File Idiomatic Sync Mechanics

For each source file in `docs/user/`:

1. **Frontmatter / body split:** Markdown files are split into YAML frontmatter and Markdown body in Node before transmission.
2. **Body write without backslash mangling:** New notes are initialized as empty `.md` files and populated via `app.vault.process()` inside a typed `obsidian-ctl.mjs` probe—never via `obsidian create content=...`, whose CLI `\n` / `\t` escape parser mangles literal Rhizome sequences such as `\#`, `\::`, and `\|`.
3. **Idiomatic frontmatter application:** YAML frontmatter keys (including `◊Rhizome` flags and example properties in `Documentation/Examples/`) are applied via `app.fileManager.processFrontMatter()`, preserving Obsidian's formatting and `.obsidian/types.json` type registrations.
4. **Provenance stamp & `--check` drift detection:**
   - Every synced Markdown body carries a hidden provenance comment stamp (`%% GENERATED FROM docs/user/<relative-path> — edit in repository %%`).
   - Running `node scripts/sync-user-docs.mjs --check` performs a canonicalized comparison between vault `Documentation/` notes/folders and `docs/user/`—checking exact case-sensitive vault paths, comparing parsed YAML frontmatter data semantically (accounting for `FileManager.processFrontMatter()` formatting normalization), and comparing normalized Markdown bodies after stripping the `%% GENERATED FROM ... %%` provenance stamp—exiting non-zero if out-of-band edits, orphan files, or folder-casing mismatches exist inside `Documentation/`.
5. **Renames, case-only transitions, and deletions:** Path moves map to `app.fileManager.renameFile()` (using a two-step temporary intermediate name inside `Documentation/` whenever a folder or file rename differs only in letter case, so case-insensitive filesystems such as macOS APFS never collide) and removals map to `app.fileManager.trashFile()`.
6. **Binary assets (`.png`, `.gif`, `.webp`, `.svg` inside `docs/user/assets/`):** Visual assets under `docs/user/assets/` sync to `Documentation/assets/` via `app.vault.createBinary()` / `app.vault.modifyBinary()` (Rung 3 binary exception).

---

## 4. Visual Assets, Phased Cadence, & Stage 6 Syllabi

### 4.1 Static Visual Pairing for Obsidian Publish

Because Obsidian Publish serves static HTML/Markdown and does not execute community plugin JavaScript in readers' browsers:

- Live `rhizome`, `rhizome-sample`, and Live Preview inline-property examples in `docs/user/` pair the authored source fence/syntax with its rendered appearance:
  - **Rendered block & Live Preview states:** Captured deterministically as element-clipped PNGs via `obsidian dev:screenshot` after `await plugin.devFlushAndSettle()` confirms all queries and post-processors have settled.
  - **Interactive editor & modal workflows:** Recorded as compact `.gif` screencasts using **Gifox** (covering typing aids such as `%%~` + `Tab`, `!` atomic caret stepping, `PromptModal` / `SuggestModal` flows, and `InsertTemplateAtSelections`).
  - **Two-pane `README.md` hero screenshot:** Side-by-side split pane (~12–15 lines at comfortable UI zoom for legibility inside Obsidian's **Community plugins → Browse** pane) showing **Source mode** on the left (inline `` `◊` `` expression, `%%` inline property, and `rhizome` block) and rendered output on the right.

### 4.2 Sustainable Phased Authoring Split

To avoid re-shooting screenshots while UI chrome is still evolving:

- **Stages 2–5.5 (Incremental `reference/` & `explanation/`):** Maintain `README.md`, `docs/user/index.md`, `docs/user/reference/`, and `docs/user/explanation/` in end-user voice alongside each code chunk as language and UI capabilities land and freeze (including Stage `5.5`'s Hubbard `~...~` range reference, `| estimate` / `| plot` / `| drivers` reference, `{% export %}` / `{% import %}` / `@import` reference and read-only IndexedDB disclosure, `file.nnOrder` folder-and-note binder order reference, and `How uncertain ranges and forecasts behave.md`), using `%% ◊doc-screenshot: <asset-name> %%` (and `<!-- ◊doc-screenshot: ... -->` in `README.md`) placeholders for uncaptured visuals.
- **Stage 6 (`Chunk 6.2` — Final Pass for `tutorials/`, `how-to/`, Screenshots, & Gifox):** Author `docs/user/tutorials/` and `docs/user/how-to/` (following the pedagogical rules in `docs/spec/Uncertainty.md` §6), capture clipped PNG screenshots and Gifox `.gif` screencasts, replace visual placeholders and the Obsidian Publish base URL in `README.md`, and verify Obsidian Publish readiness once Stage 4 modals/triggers, Stage 5 CM6 Live Preview decorations, linter tooltips, and the Inline Properties Sidebar, and Stage 5.5 uncertainty visualizations and cross-codeblock exports are complete.

### 4.3 Stage 6 Progressive Tutorial Syllabus (`docs/user/tutorials/`)

Tutorials build conceptually in a five-step ramp—changing one container or capability per lesson while reusing the same expression grammar—yet remain independently runnable (against `Documentation/Examples/` or a short copyable starter note) if a reader enters mid-series:

1. **Instant inline values (`◊`):** Evaluate `` `◊ @today` `` and `` `◊ this.file.modified | date: "YYYY-MM-DD"` `` directly inside prose to learn `@` temporal anchors, `this`, and `|` filter pipelines with zero block boilerplate.
2. **Query and shape vault notes (`rhizome`):** Move from `this` to `{% query %}` inside a ` ```rhizome ` block, sorting and formatting matched notes into a clean Markdown list or table.
3. **Inspect queries with the sample workbench (`rhizome-sample`):** Append `-sample` to the opening fence in a side-by-side view to inspect sample previews, plain-language walkthroughs, and missing/invalid property diagnostics.
4. **Annotate prose without cluttering Reading view:** Add quiet (`.`), badge (`!`), and highlighted-prose (`~`) comment properties plus `- key:: value` list properties, verifying clean Reading view output and querying them with `.(...)`.
5. **Create and update notes from templates:** Build a reusable template combining `{% prompt %}` / `{% suggest %}`, `{% frontmatter %}`, `{% target %}`, and `◊prepend` / `◊append` position markers.

### 4.4 Stage 6 How-To Guide Syllabus (`docs/user/how-to/`)

1. **Native task-oriented guides** (pure Rhizome, zero third-party plugin syntax):
   - Append or prepend quick captures to a running log with `◊append` / `◊prepend` markers.
   - Roll up open tasks due this week across project notes.
   - Automatically apply a template to new notes in a folder (`TemplateMapping`).
   - Group notes with rollups and running totals (`| group` and `| cumulative`).
   - Compile chapter or scene notes into a single clean manuscript (`| content`, showcasing `| sort: file.nnOrder | content` across both Notebook Navigator drag-and-drop chapter/scene order and natural folder/filename fallback).
   - Forecast project or manuscript deadlines with uncertain ranges (`~...~`, `| estimate`, `| default:`, `| plot`, and `| drivers`—teaching the 4-step positive `| estimate` routine _before_ the 3 troubleshooting gotchas via the writing-pace-to-deadline walkthrough; see `docs/spec/Uncertainty.md` §6).
   - Share planning assumptions and rollups across notes (`{% export %}`, `{% import %}`, and `@import`).
   - Troubleshoot unexpected query results with `rhizome-sample`.
2. **Coming from other plugins** (dedicated migration subsection):
   - _Migrate from Dataview_ (`TABLE` / `LIST` / `FROM` / `WHERE` / `SORT` / `GROUP BY` $\rightarrow$ `{% query %}` + shaping pipelines; reading existing `[key:: value]` fields while adopting zero-leak `%%` properties; why `!=` skips unrelated notes).
   - _Migrate from Templater_ (`tp.date`, `tp.file`, `tp.system.prompt`, `tp.system.suggester`, `tp.file.cursor`, and folder templates $\rightarrow$ `@today`, `this.file.*`, `{% prompt %}`, `{% suggest %}`, `{% cursor %}`, `{% target %}`, and `TemplateMapping` without arbitrary JS).
   - _Migrate from QuickAdd_ (Capture and Macro workflows $\rightarrow$ single-pass Rhizome templates with `{% prompt %}`, `{% target ..., mode: "append", marker: "..." %}`, and position markers).

---

## 5. Open Parameters (To Finalize in Stage 6)

- **Exact Obsidian Publish domain:** Replace the `https://publish.obsidian.md/rhizome` placeholder base URL in `README.md` once the live Obsidian Publish site slug is finalized in Chunk `6.2`.
- **Auto-capture script mechanics for `%% ◊doc-screenshot: <asset-name> %%`:** Bounding-box clipping padding and light/dark theme pairing for `obsidian dev:screenshot` embeds (`![[assets/<name>.png]]`).
- **Keystroke HUD overlay during Gifox captures:** Whether Stage 6 Gifox recordings of keyboard-driven flows (`Tab` jump, Left/Right atomic caret traversal, `Escape` modal cancel) use a tiny vault-local dev helper or OS overlay to display pressed keys inside the viewport.
