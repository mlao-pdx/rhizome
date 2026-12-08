# User Documentation Pipeline: Specification

## Terminology

Obsidian terms such as note, frontmatter, wiki-link, Obsidian Publish, and vault are assumed to be understood. Syntax elements used in Rhizome are written as `inline code`. Defined domain terms from `docs/spec/One-time Templates.md` and `docs/spec/Live Obsidian Testing and Soak Specification.md` (such as RhizomeCodeBlock, TemplateDirectory, PositionMarkers, `excludedFolders`, and Idiomatic Mutation Ladder) carry the same meanings here.

---

## 1. Repository Source of Truth & Diátaxis Structure

All user-facing documentation is authored and version-controlled exclusively in `docs/user/` inside the repository, organized along the four Diátaxis quadrants plus shared sample fixtures and static assets:

| Repository Path          | Diátaxis Role          | Rhizome Content Coverage                                                                                                                                                                                                                                               |
| :----------------------- | :--------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/user/index.md`     | Landing hub            | Overview of Rhizome's index + template model, quick navigation across Tutorials, How-To Guides, Reference, and Explanation.                                                                                                                                            |
| `docs/user/tutorials/`   | Learning-oriented      | Guided end-to-end lessons (e.g., querying notes with `query.<name>`, adding inline properties without Reading-mode clutter, creating multi-note templates with `{% target %}` and `{% prompt %}`).                                                                     |
| `docs/user/how-to/`      | Task-oriented          | Focused recipes for concrete goals (e.g., maintaining running logs with `◊prepend`/`◊append` PositionMarkers, cloning/compiling notes with `{% frontmatter %}` + `\| content`, mapping folders with `TemplateMapping`, troubleshooting queries with `rhizome-sample`). |
| `docs/user/reference/`   | Information-oriented   | Complete syntax and behavior catalogs: Filter Syntax (embedding generated `docs/railroad/assets/*.svg` diagrams), Template Tags & Filters, Inline Property & Classifier Algebra (`~`, `.`, `!`, `bare`, `>` / `\|`), Commands, and Settings.                           |
| `docs/user/explanation/` | Understanding-oriented | Conceptual background: Kleene/Belnap Four-Valued Logic (4VL) in messy vaults, Reading-mode zero-leak comment carriers (**P2**), reactive vs. one-time execution passes, and render-budget safety.                                                                      |
| `docs/user/examples/`    | Live sample dataset    | Small, self-contained domain notes (projects, books, characters, logs) queried by live examples across the documentation pages.                                                                                                                                        |
| `docs/user/assets/`      | Media & diagrams       | Clipped `dev:screenshot` PNGs of rendered outputs and Gifox `.gif` screencasts of interactive editor/modal workflows (plus synced railroad SVGs from `docs/railroad/assets/`).                                                                                         |

---

## 2. Vault Layout, Index Isolation, & Obsidian Publish Boundary

### 2.1 Target Vault Tree (`Documentation/`)

`scripts/sync-user-docs.mjs` projects `docs/user/` into the `Documentation/` subtree of the `obsidian-narradin` vault:

```text
Documentation/
  Index.md
  Tutorials/
  How-To/
  Reference/
  Explanation/
  Examples/
  assets/
```

### 2.2 Index Isolation Between Prose Pages and `Documentation/Examples/`

When rendering documentation inside `obsidian-narradin` (for authoring review, screenshot capture, or Obsidian Publish staging):

1. **Test sandbox exclusion:** `RhizomeSettings.excludedFolders` is set to `["Test"]` (plus any quarantined `"Test/branch-k"` paths) so test fixtures never appear in documentation queries. (Conversely, during `npm run test:obsidian` and `npm run test:soak`, `excludedFolders` includes `"Documentation"` per `docs/spec/Live Obsidian Testing and Soak Specification.md` §2.3.)
2. **Preventing documentation prose from polluting `Documentation/Examples/` queries:**
   - Pure prose documentation pages under `Index.md`, `Tutorials/`, `How-To/`, `Reference/`, and `Explanation/` carry `◊Rhizome: {"001": "Do not index or query."}` in YAML frontmatter so their explanatory tags, example properties, and links never pollute `query` results targeting `Documentation/Examples/`.
   - **Host-note inline-expression exception:** Because `InlineHostResolver` skips notes flagged with `◊Rhizome` code `"001"`, any documentation page that specifically demonstrates live host-note `` `◊ ...` `` inline expressions omits `"001"` on that note and scopes example vault queries explicitly (e.g., `file.folder = "Documentation/Examples"` or dedicated example tags) so query counts remain deterministic.

### 2.3 Structural Obsidian Publish Boundary

Obsidian Publish selection is restricted structurally to the `Documentation/` folder (and never vault root):

- `Rhizome/` (including `Rhizome/logs/` diagnostic tables and `‼️Description‼️` columns) and `Test/` (including quarantined soak branches) sit outside `Documentation/` at the vault root and can never be selected or leaked during publishing.

---

## 3. Idiomatic CLI "Retype" Sync & Drift Guardrails (`scripts/sync-user-docs.mjs`)

### 3.1 CLI Chokepoint & No Backdoor `fs` Writes

`node scripts/sync-user-docs.mjs` routes every vault read and mutation exclusively through `scripts/obsidian-ctl.mjs` (`vault=obsidian-narradin`), obeying the Idiomatic Mutation Ladder (`docs/spec/Live Obsidian Testing and Soak Specification.md` §3.2). Direct host `node:fs` copies into `obsidian-narradin/Documentation/` are forbidden so Obsidian's `Vault`, `MetadataCache`, `.obsidian/types.json` property registry, and internal-link graph observe every change natively.

### 3.2 Per-File Idiomatic Sync Mechanics

For each source file in `docs/user/` (and generated railroad SVG in `docs/railroad/assets/*.svg`):

1. **Frontmatter / body split:** Markdown files are split into YAML frontmatter and Markdown body in Node before transmission.
2. **Body write without backslash mangling:** New notes are initialized as empty `.md` files and populated via `MarkdownView.editor` / `app.vault.process()` inside a typed `obsidian-ctl.mjs` probe—never via `obsidian create content=...`, whose CLI `\n` / `\t` escape parser mangles literal Rhizome sequences such as `\#`, `\::`, and `\|`.
3. **Idiomatic frontmatter application:** YAML frontmatter keys (including `◊Rhizome` flags and example properties in `Documentation/Examples/`) are applied via `app.fileManager.processFrontMatter()`, preserving Obsidian's formatting and `.obsidian/types.json` type registrations.
4. **Provenance stamp & `--check` drift detection:**
   - Every synced Markdown body carries a hidden provenance comment stamp (`%% GENERATED FROM docs/user/<relative-path> — edit in repository %%`).
   - Running `node scripts/sync-user-docs.mjs --check` performs a canonicalized comparison between vault `Documentation/` notes and `docs/user/`—comparing parsed YAML frontmatter data semantically (accounting for `FileManager.processFrontMatter()` formatting normalization) and comparing normalized Markdown bodies after stripping the `%% GENERATED FROM ... %%` provenance stamp—exiting non-zero if out-of-band edits were made directly inside the vault without false positives immediately after sync.
5. **Renames and deletions:** Path moves map to `app.fileManager.renameFile()` and removals map to `app.fileManager.trashFile()`.
6. **Binary assets (`.svg`, `.png`, `.gif`):** Railroad SVGs from `docs/railroad/assets/*.svg`, clipped PNG screenshots, and Gifox `.gif` recordings sync to `Documentation/assets/` via `app.vault.createBinary()` / `app.vault.modifyBinary()` (Rung 3 binary exception).

---

## 4. Visual Assets & Phased Authoring Cadence

### 4.1 Static Visual Pairing for Obsidian Publish

Because Obsidian Publish serves static HTML/Markdown and does not execute community plugin JavaScript in readers' browsers:

- Live `rhizome`, `rhizome-sample`, and Live Preview inline-property examples in `docs/user/` pair the authored source fence/syntax with its rendered appearance:
  - **Rendered block & Live Preview states:** Captured deterministically as element-clipped PNGs via `obsidian dev:screenshot` after `await plugin.devFlushAndSettle()` confirms all queries and post-processors have settled.
  - **Interactive editor & modal workflows:** Recorded as compact `.gif` screencasts using **Gifox** (covering typing aids such as `%%~` + `Tab`, `!` atomic caret stepping, `PromptModal` / `SuggestModal` flows, and `InsertTemplateAtSelections`).

### 4.2 Sustainable Phased Authoring Split

To avoid re-shooting screenshots while UI chrome is still evolving:

- **Stages 2–5 (Incremental `reference/` & `explanation/`):** As each language or template capability lands and freezes, update the prose and syntax tables in `docs/user/reference/` and `docs/user/explanation/` alongside the code chunk (including generated railroad SVGs).
- **Stage 6 (Final Visual Pass for `tutorials/`, `how-to/`, Screenshots, & Gifox):** Hold UI-coupled `docs/user/tutorials/`, `docs/user/how-to/` walkthroughs, automated clipped PNG captures, and Gifox recordings until Stage 6 (Chunk 6.2), once Stage 4 modals/triggers and Stage 5 CM6 Live Preview decorations, linter tooltips, and the Inline Properties Sidebar are complete.

---

## 5. Open Parameters (To Finalize in Stages 2 & 6)

- **Markdown pairing directive for auto-captured screenshots:** Exact comment/callout convention in `docs/user/*.md` (e.g., an Obsidian `%% ◊doc-screenshot: <asset-name> %%` marker or paired callout block) used by the capture script to locate live blocks, clip their rendered DOM bounding boxes, and embed `![[assets/<name>.png]]` for Obsidian Publish.
- **Keystroke HUD overlay during Gifox captures:** Whether Stage 6 Gifox recordings of keyboard-driven flows (`Tab` jump, Left/Right atomic caret traversal, `Escape` modal cancel) use a tiny vault-local dev helper plugin or OS overlay to display pressed keys inside the viewport.
