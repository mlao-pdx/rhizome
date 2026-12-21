# Rhizome Manuscript & Vellum DOCX Export: Specification

## Terminology

Obsidian terms such as note, frontmatter, callout, heading, table, embed, and vault are assumed to be understood. Syntax elements used in Rhizome are written as `inline code`. Defined domain terms are written in plain text using CamelCase.

- **DocxTarget** is a `CreateBlock` in ActiveTemplate whose resolved `{% target %}` path ends case-insensitively in `.docx` (`isDocxTarget === true`), compiled from rendered Markdown + staged `{% frontmatter %}` into an OpenXML WordprocessingML (`.docx`) archive written via `Vault.createBinary` during `NewNoteFromTemplate`.
- **DocxFormat** (`"manuscript"` | `"vellum"`) is the closed two-format target layout mode accepted by `{% target <PathExpr>, format: ... %}` strictly on `.docx` targets (`"manuscript"` default when omitted).
- **DocxPaperSize** (`"letter"` | `"a4"` | `"legal"` | `"a5"`) is one of the four closed page-geometry presets configurable vault-wide via `rhizome.docx.paperSize` (`"letter"` default).
- **DocxConfig** is the resolved per-vault `.docx` configuration hydrated on demand from reserved `rhizome.docx.*` system exports (`B.2`) via `ExportGraph` and `ExportValueCache`, falling back per key to hardcoded `B.1` defaults (`paperSize: "letter"`, `endMark: "END"`).
- **DocxIrDocument**, **DocxBlock**, and **DocxRun** form the pure `@core` Markdown-to-WordprocessingML intermediate representation constructed from the rendered Markdown body, staged `{% frontmatter %}` record, `DocxConfig`, and `BinaryAssetPort` media resolutions prior to XML serialization and `STORE` ZIP packaging.
- **BinaryAssetPort** (`src/ports/binary-asset-port.ts`) is the hexagonal port interface supplying read-only vault image loading and `.theme-light` SVG/Mermaid/icon rasterization (`resolveImageAsset`, `renderSvgWithPngFallback`, and `renderMermaidWithPngFallback`), backed in `src/adapters/` by `MetadataCache.getFirstLinkpathDest`, `Vault.readBinary`, Obsidian 1.15's built-in **Pele** Mermaid renderer (`MarkdownRenderer.render`), and offscreen `.theme-light` `<canvas>` `@3x` PNG rasterization—keeping `src/core/docx/**` 100% free of `obsidian`, DOM `Image`/`Canvas`, or Node `Buffer` dependencies.

---

## 1. Invocation Seam, `{% target %}` Options, & `mode: "replace"`

### 1.1 Language-First Invocation Seam (`0` New Commands, `0` Modals, `0` Settings)

1. **Ordinary `CreateBlock` authoring (`Principle #9: Language over configuration`):**
   - DOCX export introduces **zero** new commands, **zero** bespoke export modals, and **zero** `RhizomeSettings` toggles.
   - Authors declare a `.docx` output inside any template in `<rhizomeFolder>/templates/` as a standard `CreateBlock`:
     ```liquid
     {% frontmatter
        "The Left Hand of Darkness" as title,
        "Ursula K. Le Guin" as author,
        "Le Guin" as surname,
        "LEFT HAND" as headerTitle,
        ["Ursula K. Le Guin", "123 NW Flanders St.", "Portland, OR 97209", "ursula@example.com"] as contact %}
     {% target ("Exports/" | append: .title | append: ".docx"), format: "manuscript", mode: "replace" %}
     {{ query.chapters | sort: file.nnOrder | content: exclude: ["comments", "properties"] | typography }}
     ```
   - Triggered via existing `NewNoteFromTemplate` (**Create new note from template**, **Create new note from chosen template**, or folder `TemplateMapping`) under `LongFormRenderBudget` (`16 MiB` / `30,000 ms` desktop; `8 MiB` / `15,000 ms` mobile), and previewed/diagnosed live inside `rhizome-sample` and `CollectTemplateInputs`.
   - Multi-output templates work out of the box: a single ActiveTemplate can emit `"Submissions/Novel - Shunn.docx"` (`format: "manuscript"`), `"Submissions/Novel - Vellum.docx"` (`format: "vellum"`), and `"Submissions/Packet.md"` in one `NewNoteFromTemplate` pass.
2. **Trigger & extension boundaries:**
   - **Extension canonicalization (`src/core/templates/target-path.ts`):** Vault-relative target paths ending case-insensitively in `.docx` canonicalize their extension to lowercase `.docx` (`isDocxTarget === true`, `file.extension === "docx"`). Known unsupported document/attachment extensions (`.pdf`, `.epub`, `.odt`, `.rtf`, `.doc`, `.txt`, `.html`, `.htm`, `.json`, `.csv`, `.yaml`, `.yml`, `.xml`, `.canvas`, `.base`, `.png`, `.jpg`, `.jpeg`, `.gif`, `.svg`, `.webp`, `.mp3`, `.mp4`, `.zip`) fail validation with `INVALID_TARGET_PATH` and plain-language guidance stating that `{% target %}` writes `.md` notes or `.docx` Word documents (for PDF output, compile a `.md` note and run Obsidian's **Export to PDF…**), while paths ending in `.md` or carrying no file extension (including dotted prose note titles such as `"Notes/Dr. Jekyll"` or `"Releases/v1.0"`) continue canonicalizing to `.md` (`0` regressions to existing Markdown templates).
   - **`InsertTemplateAtSelections` & `NewNoteFromUnresolvedLink` rejection:** Both interactive selection insertion (`atCursor`) and unresolved `.md` link creation reject any reached `DocxTarget` in Pass 2 with `INVALID_TARGET_PATH` and plain-language guidance directing the user to run **Create new note from template** (or **Create new note from chosen template**).

### 1.2 Pass-1 & Pass-2 Validation Matrix (`.md` vs. `.docx`)

`ALLOWED_TARGET_NAMED_KEYS` in `src/core/templates/target-tag.ts` expands to `{'mode', 'marker', 'format'}`. Validation enforces strict `.md` vs. `.docx` separation in Pass 1 whenever target path / option literals are static, and in Pass 2 before any vault writes when expressions are dynamic:

| Construct / Option                           | `.md` `TargetNote` (`isDocxTarget === false`)                                          | `.docx` `DocxTarget` (`isDocxTarget === true`)                                                                                         |
| :------------------------------------------- | :------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------- |
| **Omitted `mode:` / `mode: "create"`**       | Allowed (default; collision-renames `" 1.md"`, `" 2.md"`, …, including on folders).    | Allowed (default; collision-renames `" 1.docx"`, `" 2.docx"`, …, including when obstructed at the leaf by an existing folder).         |
| **`mode: "if_missing"`**                     | Allowed (skips silently if exact `.md` exists; fails if leaf is a folder).             | Allowed (skips silently if exact `.docx` exists on disk or in current pass; fails `INVALID_TARGET_PATH` if leaf is a folder).          |
| **`mode: "replace"`**                        | **Rejected** (`INVALID_TARGET_PATH_ARGS` — `.md` edits use `prepend` / `append`).      | **Allowed** (recoverable overwrite via `FileManager.trashFile` + `Vault.createBinary`; fails if leaf is an obstructing folder).        |
| **`mode: "prepend"` / `"append"` / `[...]`** | Allowed (create-or-edit via `PositionMarkers` + `FileManager.processFrontMatter`).     | **Rejected** (`INVALID_TARGET_PATH_ARGS` — Word `.docx` files cannot be spliced via Markdown position markers; use `mode: "replace"`). |
| **`marker: <StrOrArrExpr>`**                 | Allowed only with `"prepend"` / `"append"`.                                            | **Rejected** (`INVALID_TARGET_PATH_ARGS`).                                                                                             |
| **`format:` omitted**                        | Allowed (`format` does not apply).                                                     | Allowed — defaults to `"manuscript"`.                                                                                                  |
| **`format: "manuscript" \| "vellum"`**       | **Rejected** (`INVALID_TARGET_PATH_ARGS` — `format:` applies only to `.docx` targets). | Allowed (case-insensitive, trimmed; other values fail `INVALID_TARGET_PATH_ARGS` with `"manuscript"` / `"vellum"` hint).               |
| **`{% frontmatter <ArgList> %}`**            | Allowed — writes YAML frontmatter via `FileManager.processFrontMatter`.                | Allowed — populates `docProps/core.xml`, `docProps/custom.xml`, and (`"manuscript"` only) the generated Title Page & Running Header.   |
| **`{% cursor [<Expr>] %}`**                  | Allowed — places CM6 editor selection(s) when `TabMode` is `active`.                   | Runtime no-op (emits rendered `<Expr>` text if given, records `0` editor ranges, and adds `DOCX_CURSOR_NOOP_WARNING` in sample).       |
| **`{{ @created }}` entry shape**             | Virtual/existing `VaultQueryMatch` (`file.extension: "md"`, `nnOrder: 1..N \| null`).  | Virtual `VaultQueryMatch` (`file.path`, `file.basename`, `file.name`, `file.extension: "docx"`, `file.nnOrder: null`).                 |
| **Fence `TabMode` (`omitted` / `closed`)**   | `omitted` opens unfocused background `.md` tab; `closed` opens no tab.                 | Leaves open workspace Markdown tabs untouched (`0` binary tabs opened) and shows a confirmation `Notice`.                              |
| **Fence `TabMode` (`active`)**               | Opens/focuses `.md` tab and applies `{% cursor %}` selections.                         | Shows confirmation `Notice` and invokes `app.openWithDefaultApp(committedFile.path)` on the **last** staged `active` `.docx` target.   |

### 1.3 Recoverable `mode: "replace"` Commit Protocol & Workspace Behavior

During `commitStagedTargetNotes` (`src/adapters/template-create-committer.ts`), every non-skipped `DocxTarget` executes after all Pass-2 preflight renders and binary OOXML builds across ActiveTemplate have succeeded in memory:

1. **Ancestor folder creation & obstruction check:** Ensures parent directories exist via shared case-insensitive `ensureVaultParentFolders`. If `app.vault.getAbstractFileByPath(finalPath)` (or case-insensitive sibling lookup in the parent `TFolder`) resolves to an existing `TFolder` on `"if_missing"` or `"replace"`, Pass 2 has already aborted with `INVALID_TARGET_PATH` and zero vault writes; commit re-verifies `!(existing instanceof TFolder)` defensively.
2. **Binary write by `mode`:**
   - **`"create"`:** Writes `Uint8Array.buffer` (`ArrayBuffer`) via `await app.vault.createBinary(finalPath, docxBytes)` and displays `new Notice('Created "' + finalPath + '".')`.
   - **`"if_missing"`:** If an existing `TFile` already occupies `finalPath` (case-insensitively), skips silently; otherwise writes via `app.vault.createBinary(finalPath, docxBytes)` and displays `new Notice('Created "' + finalPath + '".')`.
   - **`"replace"` (_Principle #6: Never leave the vault worse than a manual edit would_):**
     - If an existing `TFile` occupies `finalPath` (including case-mismatched casing on case-insensitive filesystems), moves the previous `.docx` to the user's configured Obsidian/system trash via `await app.fileManager.trashFile(existingFile)` so accidental overwrites remain recoverable from `.trash/` or OS Trash, then writes the fresh archive at `finalPath` via `await app.vault.createBinary(finalPath, docxBytes)` (falling back to `await app.vault.modifyBinary(existingFile, docxBytes)` with a `LoggerPort` warning only if `trashFile` throws on a restricted mobile/adapter filesystem) and displays `new Notice('Updated "' + finalPath + '".')`.
     - If no file exists at `finalPath` yet, creates it via `await app.vault.createBinary(finalPath, docxBytes)` and displays `new Notice('Created "' + finalPath + '".')`.
3. **Zero `processFrontMatter` or Markdown leaf disruption:**
   - `FileManager.processFrontMatter` and `Vault.process` are **never** called on `.docx` files.
   - Open workspace Markdown leaves are untouched when `TabMode` is omitted or `closed`. When one or more staged targets carry `TabMode: 'active'`, only the **last** `active` target in commit order triggers focus/launch: opening/focusing the `.md` leaf (with `{% cursor %}`) if that final `active` target is `.md`, or calling `app.openWithDefaultApp(committedFile.path)` if that final `active` target is `.docx`.

---

## 2. Reserved `rhizome.docx.*` System Exports & `{% frontmatter %}` Property Mapping

### 2.1 Closed 2-Key `rhizome.docx.*` System Schema (`B.2 ▷ B.1`)

Vault-wide `.docx` house defaults live in any pure top-level `{% export %}` codeblock (such as `Style Sheet.md`) under the reserved `rhizome.docx.*` namespace (`docs/spec/Exports and Imports.md` §1.3):

1. **Resolution & reactive subscription (`B.2 ▷ B.1`, zero `B.3` local shadowing):**
   - Whenever a `DocxTarget` compiles (in `NewNoteFromTemplate` or simulated `rhizome-sample` / `CollectTemplateInputs` template-folder preview), Rhizome resolves `DocxConfig` from `ExportGraph` / `ExportValueCache`, recording `'rhizome.docx'` in reverse consumer subscriptions so editing `Style Sheet.md` reactively updates open `rhizome-sample` DOCX walkthroughs.
   - **Strict 2-key surface:** Beneath `rhizome.docx`, **only** `paperSize` and `endMark` are valid. Exporting to `as rhizome.docx` directly or to any other key (such as `rhizome.docx.font` or `rhizome.docx.language`) fails Pass 1 (`TEMPLATE_SYNTAX_ERROR`) and `@codemirror/lint`, with 1-click Levenshtein `Diagnostic.actions` quick-fixes on single-edit-distance typos (`rhizome.docx.papersize` $\to$ `rhizome.docx.paperSize`, `rhizome.docx.endmark` $\to$ `rhizome.docx.endMark`).
   - **Per-key `B.1` fallback ("Judge, don't sentence"):** If a dynamically evaluated `rhizome.docx.<key>` holds an unrecognized value, wrong type, or `'INVALID'` clash/cycle sentinel, Rhizome logs a warning via `LoggerPort` (`source: 'template.docx'`), surfaces a `DOCX_CONFIG_FALLBACK_WARNING` in `rhizome-sample`, and falls back to the `B.1` default for that key alone.
   - Neither `paperSize` nor `endMark` is read from `{% frontmatter %}` or `{% target %}` options—keeping `{% frontmatter %}` strictly for per-document metadata.

2. **Schema & Twip Page Geometry (`1 in = 1440 twips`, `1 pt = 20 twips`):**

   | `<ExportPath>`           | `B.1` Default | Accepted Values & OOXML Geometry                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
   | :----------------------- | :-----------: | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `rhizome.docx.paperSize` |  `"letter"`   | Case-insensitive string:<br/>- `"letter"`: `8.5 × 11 in` (`w:w="12240" w:h="15840"` twips; printable text width `9360` twips / `5,943,600` EMUs at `1 in` margins)<br/>- `"a4"`: `210 × 297 mm` (`w:w="11906" w:h="16838"` twips; printable text width `9026` twips / `5,731,510` EMUs)<br/>- `"legal"`: `8.5 × 14 in` (`w:w="12240" w:h="20160"` twips; printable text width `9360` twips / `5,943,600` EMUs)<br/>- `"a5"`: `148 × 210 mm` (`w:w="8391" w:h="11906"` twips; printable text width `5511` twips / `3,499,485` EMUs) |
   | `rhizome.docx.endMark`   |    `"END"`    | `string \| false \| null` — centered trailing end mark paragraph emitted at the end of `format: "manuscript"` documents (`"END"`, `"###"`, `"# # #"`, etc.). Setting `false`, `null`, or `""` (after trim) omits the trailing end mark. Ignored in `format: "vellum"` (Vellum forbids trailing end marks).                                                                                                                                                                                                                         |

### 2.2 `{% frontmatter %}` $\to$ OOXML Document Properties & `"manuscript"` Title Page

Staged `{% frontmatter %}` entries on a `DocxTarget` never emit YAML text into the `.docx` body; instead, they map deterministically to OOXML package metadata and (`format: "manuscript"` only) the generated Shunn submission title page and running header:

| `{% frontmatter %}` Key | `docProps/core.xml` / `custom.xml` (Both Formats)                                                                                                                                                                                                       | `format: "manuscript"` Title Page & Running Header                                            | `format: "vellum"` Behavior                                               |
| :---------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :-------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------ |
| `title`                 | `<dc:title>` (defaults to target filename stem without `.docx` when omitted/blank).                                                                                                                                                                     | Centered manuscript title on Title Page; uppercase fallback for `<headerTitle>`.              | Read directly by Vellum from `<dc:title>` to pre-populate **Book Title**. |
| `author`                | `<dc:creator>` (`string` or `string[]` joined with `", "`; omitted when absent/blank).                                                                                                                                                                  | Fallback for `byline` (`"by <author>"`) and `surname` (`surnameOf(author)`).                  | Read directly by Vellum from `<dc:creator>` to pre-populate **Author**.   |
| `subject`               | `<dc:subject>` (`string`, coerced via scalar text; omitted when absent).                                                                                                                                                                                | Metadata only.                                                                                | Metadata only.                                                            |
| `description`           | `<dc:description>` (`string`; omitted when absent).                                                                                                                                                                                                     | Metadata only.                                                                                | Metadata only.                                                            |
| `keywords` / `tags`     | `<cp:keywords>` (`keywords` takes precedence; else `tags` with leading `#` stripped, joined with `", "`).                                                                                                                                               | Metadata only.                                                                                | Metadata only.                                                            |
| `surname`               | Omitted from `custom.xml` (reserved manuscript header key).                                                                                                                                                                                             | Left segment of running header (`<surname> / <headerTitle> / {PAGE}`).                        | Ignored (Vellum forbids running headers).                                 |
| `byline`                | Omitted from `custom.xml` (reserved manuscript title-page key).                                                                                                                                                                                         | Centered line immediately below `title` on Title Page (overrides `"by <author>"`).            | Ignored (Vellum builds its own Title Page from Book Info).                |
| `headerTitle`           | Omitted from `custom.xml` (reserved manuscript header key).                                                                                                                                                                                             | Middle segment of running header (defaults to `title.toUpperCase()`).                         | Ignored (Vellum forbids running headers).                                 |
| `contact`               | Omitted from `custom.xml` (reserved manuscript title-page key).                                                                                                                                                                                         | Single-spaced top-left contact lines on Title Page (`string` split on `\r?\n` or `string[]`). | Ignored (submission contact blocks must never appear in Vellum imports).  |
| `aliases`, `cssclasses` | Omitted (Obsidian-only frontmatter keys).                                                                                                                                                                                                               | Ignored.                                                                                      | Ignored.                                                                  |
| **Any other key `k`**   | Serialized into `docProps/custom.xml` (`fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}"`, `pid="2..N"`) as `<vt:lpwstr>`, `<vt:i4>` / `<vt:r8>`, `<vt:bool>`, ISO date `<vt:lpwstr>`, or `", "`-joined scalar `<vt:lpwstr>` (null/empty values skipped). | Stored in `docProps/custom.xml` only.                                                         | Stored in `docProps/custom.xml` only.                                     |

1. **`surnameOf(author)` derivation (`format: "manuscript"`):**
   - When `surname` is omitted or blank and `author` is non-empty, takes the first author name (if `author` is an array, `author[0]`; if `"A and B"` or `"A & B"`, the segment before `" and "` / `" & "`), splits on whitespace, strips trailing generational/academic suffixes case-insensitively (`Jr`, `Jr.`, `Sr`, `Sr.`, `II`, `III`, `IV`, `V`, `PhD`, `Ph.D.`, `MD`, `M.D.`, `Esq`, `Esq.`), and returns the final remaining token (so `"Ursula K. Le Guin"` $\to$ `"Guin"` with explicit `surname: "Le Guin"` recommended for multi-word surnames; `"Martin Luther King Jr."` $\to$ `"King"`).
2. **Shunn rounded prose word count (`aboutCount`, `format: "manuscript"`):**
   - Counts visible prose words across all body blocks (headings, paragraphs, blockquotes/callouts, list items, table cells, and footnotes—excluding the generated Title Page, running headers, and trailing `endMark`) using `Intl.Segmenter(locale, { granularity: 'word' })` (`isWordLike === true`, matching `prose.words` and `| words`).
   - Rounds `rawWords` via standard Shunn submission rules:
     - `rawWords === 0` $\to$ `0` (`"about 0 words"`).
     - `1 <= rawWords < 10_000` $\to$ `Math.max(100, Math.round(rawWords / 100) * 100)` (nearest `100`, minimum `100`).
     - `rawWords >= 10_000` $\to$ `Math.round(rawWords / 500) * 500` (nearest `500`, e.g., `84,230` $\to$ `"about 84,000 words"` formatted with `en-US` thousands commas on the English `"about <N> words"` header line).
3. **Byte-for-byte determinism:**
   - `docProps/core.xml` omits `<dcterms:created>` and `<dcterms:modified>` timestamps, and `zip-store.ts` stamps every archive entry with the fixed MS-DOS epoch (`1980-01-01 00:00:00`, date `0x0021`, time `0x0000`) so rendering the same vault state twice produces byte-identical `.docx` `Uint8Array` outputs.

---

## 3. Pure `@core` Markdown-to-DOCX Intermediate Representation & OOXML Writer

### 3.1 `<= 350`-LOC Module Decomposition (`src/core/docx/` & `src/ports/`)

To honor `HexagonalBoundary` and `scripts/check-code-health.mjs` (`<= 350` lines per `.ts` file, `0` runtime npm dependencies, `0` `obsidian` / DOM / `node:*` imports in `src/core/**`), the `.docx` subsystem is partitioned into focused modules:

1. `src/ports/binary-asset-port.ts` (`~70` LOC) — `BinaryAssetPort` interface for resolving vault `PNG`/`JPEG`/`SVG` assets and rendering `.theme-light` self-contained SVG + `@3x` PNG fallback pairs for `| icon`, `![[*.svg]]`, ` ```mermaid ` / `| visualize` (via Obsidian 1.15's Pele engine), and `| plot`.
2. `src/core/docx/zip-store.ts` (`~190` LOC) — Zero-dependency `STORE` (`method = 0`) ZIP builder with precomputed 256-entry IEEE `CRC-32` table, UTF-8 bit `11` (`0x0800`) on local and central headers, deterministic DOS epoch timestamps, and strict entry ordering guaranteeing `[Content_Types].xml` is always entry `#0`.
3. `src/core/docx/image-dimensions.ts` (`~210` LOC) — Pure `Uint8Array` & `<svg>` header parser extracting `{ widthPx, heightPx, dpiX, dpiY }` from PNG (`IHDR` + `pHYs` pixels-per-meter $\to$ DPI), JPEG (`SOF0` `0xFFC0` / `SOF1` `0xFFC1` / `SOF2` `0xFFC2` + `JFIF` `APP0` density units, skipping `0xFF` fill bytes and variable segment lengths), and `<svg width="..." height="..." viewBox="...">` attributes, and computing proportional EMU (`1 in = 914,400 EMUs`, default `96 DPI` when metadata is absent) dimensions clamped to fit within the page's printable width and height.
4. `src/core/docx/docx-config.ts` (`~180` LOC) — `DocxFormat`, `DocxPaperSize`, twip geometry tables, `DocxConfig` (`rhizome.docx.{paperSize, endMark}`) validation + `B.1` fallback, `surnameOf`, `aboutCount`, and `{% frontmatter %}` $\to$ `core.xml` / `custom.xml` / Title Page metadata extraction.
5. `src/core/docx/docx-inline-runs.ts` (`~280` LOC) — Scanner-aware inline Markdown & HTML wrapper parser producing `DocxRun[]` (handling `**strong**`, `*emphasis*` / `_emphasis_`, `~~strike~~`, `<u>underline</u>`, `==highlight==` & 6-color `| highlight` (`==🔴text==`..`==🟣text==`), `` `◊ "..." | smallcaps` `` & `<span class="rhizome-smallcaps">...</span>`, inline `` `◊ "<name>" | icon...` `` & `<span class="rhizome-icon">...</span>`, inline `` `code` ``, `[[WikiLink|alias]]` & `[label](url)`, inline `^[...]` & `[^id]` footnote references, and `<br>` soft line breaks).
6. `src/core/docx/docx-ir.ts` (`~310` LOC) — Block-level Markdown-to-`DocxIrDocument` compiler backed by `scanUnifiedMarkdown`: ATX/Setext headings, paragraphs, `* * *` thematic breaks + BOF/heading/EOF orphan stripping, explicit empty-paragraph scene spacers, plain blockquotes vs. `[!verse]` / `[!letter]` / `[!written-note]` / generic Obsidian callouts (preserving explicit custom callout titles), bullet/ordered lists, GFM pipe tables, fenced `mermaid` diagrams (including one-time `| visualize` output) + `| plot` charts vs. standard code blocks, footnote definitions, standalone `PNG`/`JPEG`/`SVG` embeds + optional `*Caption*` detection, and structured `TemplateDiagnostic` warnings.
7. `src/core/docx/docx-styles-xml.ts` (`~250` LOC) — Generates `word/styles.xml`, `word/settings.xml` (`compatibilityMode = 15`), `word/numbering.xml`, `[Content_Types].xml` (`image/png`, `image/jpeg`, `image/svg+xml`), `_rels/.rels`, `word/_rels/document.xml.rels`, `docProps/core.xml`, and `docProps/custom.xml`.
8. `src/core/docx/docx-document-xml.ts` (`~310` LOC) — Serializes `word/document.xml` (including dual `<a:blip>` PNG + `<asvg:svgBlip>` SVG drawings), `word/header1.xml`, and `word/footnotes.xml` (including required `w:id="-1"` `separator` and `w:id="0"` `continuationSeparator` entries) while strictly enforcing OOXML `CT_PPrBase` and `CT_RPr` child element ordering.
9. `src/core/docx/docx-writer.ts` (`~180` LOC) — High-level async orchestrator (`compileMarkdownToDocx`) resolving referenced `BinaryAssetPort` raster/SVG/Mermaid/icon assets once, building `DocxIrDocument`, assembling XML + media parts, and returning `{ readonly bytes: Uint8Array; readonly diagnostics: readonly TemplateDiagnostic[]; readonly summary: DocxBuildSummary }`.

### 3.2 OOXML Schema & Element-Ordering Invariants

Microsoft Word (`2013+`, macOS & Windows), Apple Pages, and macOS Vellum enforce strict OOXML schema conventions:

1. **`<w:pPr>` (`CT_PPrBase`) child sequence:** Whenever a paragraph emits multiple `<w:pPr>` properties, child elements **must** appear in exact schema sequence:
   `<w:pStyle/>` $\to$ `<w:keepNext/>` $\to$ `<w:keepLines/>` $\to$ `<w:pageBreakBefore/>` $\to$ `<w:pBdr/>` $\to$ `<w:shd/>` $\to$ `<w:tabs/>` $\to$ `<w:suppressAutoHyphens/>` $\to$ `<w:spacing/>` $\to$ `<w:ind/>` $\to$ `<w:jc/>` $\to$ `<w:outlineLvl/>` $\to$ `<w:sectPr/>`.
2. **`<w:rPr>` child sequence:** `<w:rStyle/>` $\to$ `<w:rFonts/>` $\to$ `<w:b/>` $\to$ `<w:i/>` $\to$ `<w:caps/>` $\to$ `<w:smallCaps/>` $\to$ `<w:strike/>` $\to$ `<w:color/>` $\to$ `<w:sz/>` $\to$ `<w:szCs/>` $\to$ `<w:highlight/>` $\to$ `<w:u/>` $\to$ `<w:vertAlign/>` $\to$ `<w:lang/>`.
3. **Whitespace & XML escaping:** Every `<w:t>` whose text begins or ends with `' '` or contains `'\t'` (converted to `<w:tab/>` runs) sets `xml:space="preserve"`. XML text and attribute values escape `&`, `<`, `>`, `"`, and `'`, and strip illegal XML 1.0 `Cc` control characters (`U+0000..U+0008`, `U+000B`, `U+000C`, `U+000E..U+001F`).
4. **Word 2013+ modern compatibility mode:** `word/settings.xml` always includes `<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat>` and `<w:hyphenationZone>` / `<w:autoHyphenation w:val="0"/>` (no automatic hyphenation in submission manuscripts).
5. **Baseline typography & locale:** Document defaults (`<w:docDefaults>`) set `Times New Roman` (`w:ascii`, `w:hAnsi`, `w:cs`), `12 pt` (`w:sz w:val="24"`, `w:szCs w:val="24"`), double line spacing (`w:spacing w:before="0" w:after="0" w:line="480" w:lineRule="auto"`), `1 in` (`1440` twip) top/right/bottom/left margins (`w:header="720" w:footer="720"`), and `<w:lang w:val="<bcp47>"/>` normalized from `@language` (mapping bare `'en'` $\to$ `'en-US'`, `'de'` $\to$ `'de-DE'`, `'fr'` $\to$ `'fr-FR'`, `'es'` $\to$ `'es-ES'`, etc., defaulting to `'en-US'`).

### 3.3 Inline, Block, Image, SVG/Mermaid, & Diagnostic Rules (Shared Across Formats)

1. **Inline constructs (`docx-inline-runs.ts`):**
   - `*italic*` / `_italic_` $\to$ `<w:i/>`; `**bold**` / `__bold__` $\to$ `<w:b/>`; `***bold italic***` $\to$ `<w:b/><w:i/>`; `~~strikethrough~~` $\to$ `<w:strike/>`; `<u>underline</u>` $\to$ `<w:u w:val="single"/>`.
   - **`| smallcaps` seamless bridge:** Both one-time `` `◊ "<text>" | smallcaps` `` code spans (including uniform `| lower | smallcaps` output) and `<span class="rhizome-smallcaps"><text></span>` unwrap to `<text>` styled with `<w:rStyle w:val="VellumSmallCaps"/><w:smallCaps/>` (`<w:name w:val="Vellum Small Caps"/>` in `styles.xml`), rendering native small caps in Word/Pages **and** importing into Vellum as `Small Caps` automatically.
   - **Highlights (`==text==` & 6-color `| highlight: color: ...`):**
     - Strips any leading 6-color circle emoji (`🔴` `red`, `🟠` `orange`, `🟡` `yellow`, `🟢` `green`, `🔵` `blue`, `🟣` `purple` emitted by `| highlight: color: ...`) so the emoji prefix never appears as literal text.
     - In `format: "manuscript"`, emits native Word `<w:highlight w:val="..."/>` (`==text==` and `🟡` $\to$ `yellow`, `🟢` $\to$ `green`, `🔵` $\to$ `cyan`, `🟣` $\to$ `magenta`, `🔴` $\to$ `red`, `🟠` $\to$ `darkYellow`) so editorial/beta-reader highlights survive in Word (while clean submission manuscripts strip highlights via `| content: exclude: ["highlights"]`).
     - In `format: "vellum"`, unwraps `==...==` cleanly to plain unhighlighted `<text>` (since Vellum does not import Word `<w:highlight>`).
   - **Inline `| icon` (`formatOneTimeIconCodeSpan` `` `◊ "<name>" | icon...` `` & `<span class="rhizome-icon">...</span>`):**
     - Resolves the Lucide SVG via `IconPort.resolveIconSvg(canonicalName)` (`"circle-help"` fallback with `ICON_FALLBACK_WARNING` when unknown), resolves its color against the **light version of the active Obsidian theme** (`.theme-light` `--text-*` / `--color-*` token, defaulting to `--text-normal` / `#1f1f1f` when `color:` is omitted), scales `<wp:extent>` to `12 pt × size` (`round(152400 * size)` EMUs square), and emits a deduplicated dual `<a:blip r:embed="rIdPng">` (`@3x` `300 DPI` PNG) + `<asvg:svgBlip r:embed="rIdSvg">` inline `<wp:inline>` drawing in `"manuscript"` and standalone block paragraphs (in `"vellum"`, mid-sentence inline icons are omitted with `DOCX_VELLUM_INLINE_ICON_WARNING` because Vellum imports only standalone block-level images).
   - **Other inline `◊` spans:** Evaluated static one-time `` `◊ ... | dist...` `` and `` `◊ ... | cmp` `` spans unwrap to their plain-text summary (e.g., `~14d (10d..19d)` or `84%`).
   - **Links & WikiLinks:** `[[Target|Alias]]` unwraps to `Alias` (`[[Target#Heading]]` $\to$ `Target`, stripping `#subpath` / `^block` when unaliased), and `[Label](https://...)` emits an external OOXML `<w:hyperlink r:id="rIdH...">` relationship in `"vellum"` (and plain unwrapped `Label` text in `"manuscript"`, where submission manuscripts do not blue-underline prose hyperlinks).
   - **Footnotes (`[^id]` + `[^id]: ...` and inline `^[...]`):** Assigned sequential `1..K` IDs in first-reference document order, emitting `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r>` inline and corresponding `<w:footnote w:id="k">` paragraphs in `word/footnotes.xml` (following mandatory `w:id="-1"` `separator` and `w:id="0"` `continuationSeparator` entries). Unresolved `[^missing]` markers render literal `[^missing]` and emit `DOCX_UNRESOLVED_FOOTNOTE_WARNING`.
2. **Tables, lists, callouts, & code blocks (`docx-ir.ts`):**
   - **GFM pipe tables:** Compile to `<w:tbl>` (`w:tblW w:w="5000" w:type="pct"` full text width, subtle single-line cell borders, `<w:tblHeader/>` on row `0`, and per-column `<w:jc w:val="left|center|right"/>` from the delimiter row).
   - **Lists:** Unordered (`-`, `*`, `+`) and ordered (`1.`) lists map to `word/numbering.xml` abstract numbering definitions (`<w:numPr><w:ilvl/><w:numId/></w:numPr>`, clamped to depth `0..8`); task checkboxes `- [ ] ` / `- [x] ` / `- [-] ` prefix `[ ] ` / `[x] ` / `[-] ` (with `<w:strike/>` on `[-]` runs) before item runs.
   - **Callouts (`> [!type] [Title]` & `{% callout %}`):**
     - The `[!type]` marker line is always parsed as a structured callout header rather than literal `[!type]` text.
     - If the author supplied an explicit custom callout title (e.g. `> [!letter] From the desk of Lord Vetinari` or `> [!warning] Continuity Note`), that custom title emits as an opening bold (or bold-italic on `[!letter]` / `[!written-note]`) paragraph inside the callout block before its body paragraphs; default untitled `> [!note]` / `> [!verse]` / `> [!letter]` callouts emit zero synthetic `"Note"` or `"Letter"` header lines.
   - **Fenced code blocks (`mermaid` / `| visualize` vs. literal code listings):**
     - Fenced ` ```mermaid ` blocks (including one-time `{{ ... | visualize }}` output, which emits ` ```mermaid `) and one-time `| plot` blocks compile to embedded vector + `@3x` PNG drawings via item 3 below.
     - All other non-Rhizome fenced code blocks emit single-spaced `Courier New` (`10 pt`) paragraphs preserving indentation via `\u00A0` / `<w:tab/>` (`<w:keepLines/>`).
3. **Vault raster images (`PNG` / `JPEG`) & `.theme-light` Vector Graphics (`SVG`, `Mermaid` / `Pele`, `| icon`, `| plot`):**
   - **Always Light Theme (`.theme-light`) regardless of active screen mode:**
     - Because `.docx` manuscripts and ebooks are typeset on light pages, the `BinaryAssetPort` adapter always mounts its offscreen style-resolution and rasterization container (`position: fixed; left: -99999px; top: 0; width: 800px; pointer-events: none`) with **`class="theme-light"`** (never `.theme-dark`), even when the user's Obsidian workspace is currently in Dark Mode.
     - Inside that `.theme-light` container, CSS variable inheritance resolves the **light version of the user's active Obsidian theme**—including `--text-*` and `--color-*` for `| icon` / `| plot` and Obsidian 1.15's **Pele** Mermaid CSS variables (`--pele-bg`, `--pele-fg`, `--pele-fg-on-light`, `--pele-fg-on-dark`, `--pele-muted`, `--pele-line`, `--pele-surface`, `--pele-surface-alt`, `--pele-border`, `--pele-accent`, `--pele-critical`, `--pele-font`, `--pele-font-mono`, and categorical `--pele-series-1` through `--pele-series-8`; falling back to Pele's built-in light palette `#ffffff` / `#1f1f1f` / `#f3f3f3` / `#4c78a8`..`#9d755d` in headless unit tests).
   - **Self-contained SVG style inlining & `@3x` (`300 DPI`) PNG companion:**
     - For ` ```mermaid ` blocks, the adapter renders the diagram synchronously via Obsidian's built-in Pele engine (`zoom: false`, `responsive: false`, `autoDirection: false`, reading natural `{ width, height }` from `RenderResult`).
     - Because Word's `<asvg:svgBlip>` and standalone `<img src="data:image/svg+xml...">` rasterizers do not load Obsidian's external `app.css` or `--pele-*` variables, the adapter walks the rendered `<svg>` subtree with `getComputedStyle(el)` and inlines resolved `fill`, `stroke`, `stroke-width`, `stroke-dasharray`, `font-family`, `font-size`, `font-weight`, `text-anchor`, `dominant-baseline`, and `opacity` presentation attributes directly onto the `<svg>` nodes (plus explicit numeric `width`, `height`, and `viewBox`), then rasterizes a `@3x` (`300 DPI`) PNG `Uint8Array` via a detached `<canvas>`.
     - **Mobile WebView `<canvas>` pixel-area clamp & per-diagram timeout guard:** Because iOS/iPadOS WKWebView silently returns empty buffers or terminates the renderer above `16,777,216` total canvas pixels (`4,096 × 4,096`), `BinaryAssetPort` proportionally clamps the rasterization scale factor $s \le 3$ so `ceil(width * s) * ceil(height * s) <= 16_777_216` (preserving full crispness via `<asvg:svgBlip>` in Word 2019/365), enforces a per-asset `2,500 ms` rasterization timeout (`HTMLImageElement.decode()` / `toBlob()`), zeroes `canvas.width = 0; canvas.height = 0` immediately in `finally` to release GPU backing memory, and degrades cleanly on timeout or corrupt SVG rasterization to `DOCX_MERMAID_RENDER_WARNING` / `DOCX_SKIPPED_ASSET_WARNING` without crashing mobile Obsidian.
     - Every vector graphic emits an OOXML `<w:drawing><wp:inline>` carrying **both** `<a:blip r:embed="rIdPngN">` (`word/media/imageN.png`, required by OOXML and read by macOS Vellum, Apple Pages, and older Word releases) **and** `<a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/svg/main" r:embed="rIdSvgN"/></a:ext></a:extLst>` (`word/media/imageN.svg`, `ContentType="image/svg+xml"`, used by Word 2019/365 for crisp vector zoom).
     - If a ` ```mermaid ` block contains invalid syntax (producing a `PeleError` instead of an `<svg>`), Rhizome records a non-blocking `DOCX_MERMAID_RENDER_WARNING` in `Things to Check` and falls back to rendering the Mermaid source as a `Courier New` code block so the author's diagram text is never lost.
   - **Raster `PNG` / `JPEG` & standalone `SVG` sizing:**
     - Standalone `![[image.png]]`, `![[image.jpg|300]]`, `![[diagram.svg|400]]`, and `![alt](path/to/image.jpeg)` embeds resolve through `BinaryAssetPort`.
     - Pixel dimensions (`widthPx`, `heightPx`) and DPI (`dpiX`, `dpiY`, defaulting to `96`) are parsed directly from `Uint8Array` PNG/JPEG headers or `<svg width/height/viewBox>` in `image-dimensions.ts` (applying proportional `|<widthPx>` pipe scaling when present).
     - Physical EMUs (`cx = round((wPx / dpiX) * 914400)`, `cy = round((hPx / dpiY) * 914400)`) scale down proportionally whenever `cx > maxPrintableWidthEmu` or `cy > maxPrintableHeightEmu` (never upscaling small ornaments beyond `100%`).
     - In `format: "vellum"`, if the block immediately following a standalone image or diagram paragraph is a single-sentence italic paragraph (`*Caption text*`), that paragraph receives Word's `Caption` paragraph style (`<w:pStyle w:val="Caption"/>`).
     - Missing embeds or non-image/non-SVG formats (`.webp`, `.gif`, `.pdf`, `.canvas`, audio/video, external `https://` image URLs—since Rhizome makes zero network calls) omit broken binary relationships and emit a non-blocking `DOCX_SKIPPED_ASSET_WARNING` naming the skipped target.
4. **Comment stripping & non-blocking diagnostics (`Principle #2: Judge, don't sentence`):**
   - Closed `%%...%%` and `<!--...-->` comments (outside code) are stripped before block parsing (unwrapping `%%~key::%%prose%%%%` to `prose`). An unclosed `%%` or `<!--` strips safely to EOF and emits `DOCX_UNCLOSED_COMMENT_WARNING`.
   - `<center>...</center>` (emitted by one-time `| banner`) maps to centered paragraphs (`<w:jc w:val="center"/>`, `w:firstLine="0"`).

| Diagnostic Code                     | Severity  | Condition & Plain-Language `Things to Check` Guidance                                                                                    |
| :---------------------------------- | :-------: | :--------------------------------------------------------------------------------------------------------------------------------------- |
| `DOCX_CURSOR_NOOP_WARNING`          | `warning` | `{% cursor %}` used inside a `.docx` `CreateBlock` — explains that Word exports do not position an Obsidian text cursor.                 |
| `DOCX_CONFIG_FALLBACK_WARNING`      | `warning` | `rhizome.docx.paperSize` or `rhizome.docx.endMark` has an unusable value or clash — reports fallback to `"letter"` or `"END"`.           |
| `DOCX_VELLUM_HEADING_CLAMP_WARNING` | `warning` | `######` (`H6`) heading used with `format: "vellum"` — clamped to `Heading 5` because Vellum supports `Heading 1` through `Heading 5`.   |
| `DOCX_VELLUM_INLINE_ICON_WARNING`   | `warning` | Mid-sentence `\| icon` used with `format: "vellum"` — omitted because Vellum imports only standalone block-level images.                 |
| `DOCX_MERMAID_RENDER_WARNING`       | `warning` | ` ```mermaid ` diagram could not be rendered by Pele — fell back to a monospace code block and points to the syntax/limit error.         |
| `DOCX_SKIPPED_ASSET_WARNING`        | `warning` | Unresolved embed or unsupported asset (`.webp`, `.gif`, `.pdf`, external URL) — omitted from `.docx` with hint to use PNG, JPEG, or SVG. |
| `DOCX_UNCLOSED_COMMENT_WARNING`     | `warning` | Unclosed `%%` or `<!--` comment truncated trailing prose — points to the unclosed comment marker.                                        |
| `DOCX_UNRESOLVED_FOOTNOTE_WARNING`  | `warning` | Inline `[^id]` footnote reference had no matching `[^id]: ...` definition — preserved literally so nothing disappears silently.          |

---

## 4. Format-Specific Rules (`"manuscript"` vs. `"vellum"`)

### 4.1 `format: "manuscript"` — Standard Shunn / Escrita / NEO Submission Layout

Designed for literary agents, editors, magazine submissions, and critique packets—automatically adapting between **Novel (multi-chapter)** and **Short Story (chapterless)** manuscript conventions based on whether the rendered Markdown contains at least one `#` (`H1`) heading:

1. **Running Header (`word/header1.xml`):**
   - Right-aligned (`<w:jc w:val="right"/>`, `Times New Roman` `12 pt`, single-spaced) reading `<surname> / <headerTitle> / <PAGE>` via OOXML `<w:fldSimple w:instr="PAGE"/>` (omitting empty `<surname> / ` if neither `surname` nor `author` was provided).
2. **Novel / Multi-Chapter Layout (`>= 1` `#` `H1` heading in rendered body):**
   - **Section 1 (Title Page, no running header):**
     - Top-left single-spaced contact block (`contact` lines; line `1` carries a right-aligned tab stop at printable right margin `w:pos="<printableTwips>"` with `"about <N> words"`). If `contact` is empty, line `1` still right-aligns `"about <N> words"`.
     - Vertically centered ~40% down the page (`spacing before`): centered `title` (`w:firstLine="0"`), followed by a blank double-spaced line and centered `byline` (`"by <author>"` when `byline` is omitted and `author` is present).
     - Ends with a `<w:sectPr>` `nextPage` section break (`header1.xml` omitted on Section 1).
   - **Section 2 (Story Body, `<w:pgNumType w:start="1"/>` + `header1.xml` on every page):**
     - Every `#` (`H1`) chapter/part heading starts on a fresh page (`<w:pageBreakBefore/>` on the 2nd+ `H1`; the 1st `H1` already sits at the top of Section 2 page `1`), dropped ~1/3 down the page (`w:before="2880"` twips = `2 in`), centered, `12 pt` regular/bold per `ManuscriptChapter` style (`<w:keepNext/>`, `<w:outlineLvl w:val="0"/>`), with `2` double-spaced lines (`w:after="960"`) before opening prose.
     - First paragraph after any heading or scene break may retain `0.5 in` (`720` twip) first-line indent per classic Shunn convention; all subsequent body paragraphs carry `w:ind w:firstLine="720"`.
     - Subheadings `##`–`######` render centered with `<w:keepNext/>` and `1` blank line before (`w:before="480"`), without forcing a page break.
3. **Short Story Layout (`0` `#` `H1` headings in rendered body):**
   - **Single section with `<w:titlePg/>`:** Suppresses `header1.xml` on page `1` via `<w:titlePg/>` while numbering continuously from page `1` (`header1.xml` appears from page `2` onward as `<surname> / <headerTitle> / 2`).
   - Top of page `1`: single-spaced `contact` lines on the left with right-aligned `"about <N> words"` on line `1`; ~1/3–1/2 down page `1` (`w:before="2400"`): centered `title`, centered `byline`, `w:after="960"`, and **story prose begins directly on page `1`**.
4. **Scene breaks, callouts, highlights, monospace, & trailing `endMark` (`"manuscript"`):**
   - Thematic breaks (`* * *`, `***`, `---`, after stripping BOF/heading/EOF orphans) and explicit empty-paragraph spacers emit a centered `#` paragraph (`<w:jc w:val="center"/>`, `w:firstLine="0"`).
   - Plain `> ...` blockquotes, `[!letter]` / `[!written-note]`, and generic Obsidian callouts (`> [!note]`, `> [!warning]`, etc.) emit left-indented (`w:left="720"`, `w:firstLine="0"`) `Quote` paragraphs (with any explicit custom callout title emitted as a bold opening line inside the block); `[!verse]` callouts emit left-indented stanza paragraphs preserving line breaks.
   - `==text==` and 6-color `| highlight` (`==🔴text==`..`==🟣text==`) emit Word `<w:highlight w:val="yellow|green|cyan|magenta|red|darkYellow"/>` (while `| content: exclude: ["highlights"]` strips them cleanly for final submission packets).
   - Inline `` `code` `` emits `12 pt` `Courier New`.
   - When resolved `rhizome.docx.endMark` is a non-empty string (default `"END"`), appends a final centered paragraph (`w:before="480"`, `<w:jc w:val="center"/>`, `w:firstLine="0"`) containing `endMark` at the end of the story.

### 4.2 `format: "vellum"` — Native Vellum Import & Supplemental Word Styles

Engineered strictly against Vellum's official Word-import specification (`help.vellum.pub/importing/preparing/`, `heading-styles/`, and `supplemental-word-styles/`):

1. **Strict Vellum "What Not to Do" compliance (automatic by construction):**
   - **Zero generated Title Page** in `word/document.xml` (`title` and `author` live exclusively in `docProps/core.xml` `<dc:title>` and `<dc:creator>`, which Vellum reads automatically to populate Book Info without creating a duplicate untitled front-matter element).
   - **Zero Table of Contents**, **zero running headers/footers** (`word/header1.xml` omitted), **zero `<w:pageBreakBefore/>` page breaks**, **zero section breaks**, **zero blank empty paragraphs between ordinary prose paragraphs**, and **zero trailing `endMark`** (`rhizome.docx.endMark` is ignored).
2. **Heading hierarchy (`Heading 1`–`Heading 5`):**
   - `#` (`H1`) $\to$ Word built-in `Heading 1` (`w:styleId="Heading1"`, `<w:name w:val="heading 1"/>`, `<w:outlineLvl w:val="0"/>`), triggering element splits and automatic element-type detection in Vellum (`Chapter 1: Title`, `Part 1: Title`, `Chapter :: Unnumbered Story Title` for anthologies/collections, `Prologue`, `Epilogue: Subtitle`, `Introduction`, `Foreword`, `Afterword`, `Acknowledgments`, `About the Author`, `Also By`).
   - `##`–`#####` (`H2`–`H5`) $\to$ Word built-in `Heading 2`–`Heading 5` (imported by Vellum as chapter Subheads).
   - `######` (`H6`) $\to$ Clamped to `Heading 5` and records `DOCX_VELLUM_HEADING_CLAMP_WARNING` in `rhizome-sample`.
3. **Scene breaks vs. Ornamental breaks:**
   - Standard Markdown thematic breaks (`* * *`, `***`, `---`, with BOF/heading/EOF orphans stripped) emit a centered `***` paragraph (`<w:jc w:val="center"/>`, `w:firstLine="0"`), which Vellum converts into an **Ornamental Break**.
   - An explicit standalone `<br>` line (or empty HTML `&nbsp;` spacer paragraph) between prose paragraphs emits a single empty Normal paragraph (`<w:p/>`), which Vellum converts into a **Textless Scene Break** (suppressing first-line indent / applying Vellum's post-break first-phrase treatment on the following paragraph), while ordinary `\n\n` Markdown paragraph breaks emit consecutive `<w:p>` blocks with **zero** spacer paragraphs between them.
4. **Blockquotes & Vellum Supplemental Styles (matched strictly by `<w:name w:val="..."/>` in `word/styles.xml`):**

   | Authored Markdown / Rhizome Syntax                                            | `word/styles.xml` `<w:style>` Definition                                                                  | Vellum Import Result |
   | :---------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------- | :------------------- |
   | `> Plain blockquote...` or generic `> [!note]` callout                        | `type="paragraph"`, `styleId="Quote"`, `<w:name w:val="Quote"/>`                                          | **Block Quotation**  |
   | `> [!verse]` callout (stanzas separated by blank `>` lines)                   | `type="paragraph"`, `styleId="VellumVerse"`, `<w:name w:val="Vellum Verse"/>` (`<w:br/>` intra-stanza)    | **Verse**            |
   | `> [!letter]` or `> [!written-note]` callout                                  | `type="paragraph"`, `styleId="VellumWrittenNote"`, `<w:name w:val="Vellum Written Note"/>`                | **Written Note**     |
   | Standalone `*Italic caption*` immediately after `![[img.png\|svg]]` / diagram | `type="paragraph"`, `styleId="Caption"`, `<w:name w:val="Caption"/>`                                      | **Image + Caption**  |
   | Inline `` `monospace` `` (non-`◊` code span)                                  | `type="character"`, `styleId="VellumMonospace"`, `<w:name w:val="Vellum Monospace"/>` + `Courier New`     | **Monospace**        |
   | `` `◊ "..." \| smallcaps` `` or `<span class="rhizome-smallcaps">`            | `type="character"`, `styleId="VellumSmallCaps"`, `<w:name w:val="Vellum Small Caps"/>` + `<w:smallCaps/>` | **Small Caps**       |
   - **Callout header handling in `"vellum"`:** Across all callouts (`> [!verse]`, `> [!letter]`, `> [!written-note]`, and generic `> [!note]`), the `[!type]` marker is consumed silently; if the author wrote an explicit custom callout title (e.g., `> [!letter] From the desk of Lord Vetinari` or `> [!note] Archivist's Footnote`), that title renders as an opening bold/italic line inside the styled block before the body paragraphs, whereas default untitled callouts emit zero synthetic `"Verse"`, `"Letter"`, or `"Note"` heading lines.

---

## 5. `rhizome-sample` Preview, Autocomplete, & User Documentation Requirements

### 5.1 `rhizome-sample` Workbench Integration (`docs/spec/Extended Explain Plan.md`)

When previewing a `CreateBlock` targeting `.docx` inside `templatesFolder` (or `partialsFolder` / `layoutsFolder` without `from "<path>"`):

1. **Header pills (`.rhizome-sample-target-bar`):** Displays `Target: <canonicalPath.docx>`, **`Format: manuscript | vellum`**, `Mode: create | if_missing | replace`, and `Tab: closed | background | active` (`active -> opens in default app`).
2. **`Sample preview` region:**
   - Prepends `> [!info]- Simulated Document Properties & Title Page` (replacing `Simulated Frontmatter (YAML)` on `.docx` targets) showing `<dc:title>`, `<dc:creator>`, `<dc:subject>`, `<dc:description>`, `<cp:keywords>`, any `docProps/custom.xml` keys, resolved `rhizome.docx.paperSize` (`letter` / `a4` / `legal` / `a5`), and—when `format == "manuscript"`—the detected layout (`Novel · <C> chapters` vs. `Short story · single section`), running header preview (`Le Guin / LEFT HAND / 1`), Shunn rounded word count (`about 84,000 words`), and `endMark` (`"END"` or omitted).
   - Renders the compiled Markdown body cleanly inside `.rhizome-sample-preview-body` with **zero** `.docx` files written to disk during preview.
3. **`Template Walkthrough`, `Things to Check`, & `Concepts Reference`:**
   - `**Summary**` and the `{% target %}` step narrate `.docx` compilation, active `format:` (`"manuscript"` vs. `"vellum"`), `mode:` (`"replace"` trashing previous `.docx` safely on run), paper size, and embedded raster/vector media count (`PNG`, `JPEG`, and `.theme-light` `SVG` / `Mermaid` / `| icon` drawings).
   - `**Things to Check**` surfaces all `DOCX_*` warnings from §3.3 with actionable `**Fix**: ...` guidance.
   - Triggers the `21`st `Concepts Reference` card **`docx-export` → `Manuscript & Vellum DOCX Export ({% target "...docx" %})`** explaining `"manuscript"` (Novel vs. Short Story auto-detection, `{% frontmatter %}` title page, `rhizome.docx.*`) vs. `"vellum"` (`Heading 1` chapter naming, `***` ornamental breaks, `[!verse]` / `[!letter]` / `[!written-note]`, `| smallcaps`, and Vellum's no-title-page/no-TOC rules).

### 5.2 Editor Autocomplete & Quick-Fixes (`docs/spec/Editor Ergonomics and Autocomplete.md`)

1. **`CompletionRegistry` & `RhizomeLanguageSuggest`:**
   - Adds `format:` to `{% target %}`'s `<ArgList>` named option schema, completing `"manuscript"` and `"vellum"` in `format: ^` when the target path ends in `.docx` (or is dynamic).
   - Contextually filters `mode: ^` inside `{% target %}`: offering `"create"`, `"if_missing"`, and `"replace"` when the static path ends in `.docx`, and `"create"`, `"if_missing"`, `"prepend"`, and `"append"` on `.md` paths.
   - Completes `.docx` vault file paths (for `mode: "replace"` / `"if_missing"`) alongside `.md` files and `/` folder prefixes inside `{% target "^" %}`.
   - Extends Category 3 reserved `rhizome.*` completions in `{% export <Expr> as rhizome.^ %}` and `@import.rhizome.^` with `rhizome.docx.paperSize` (offering `"letter"`, `"a4"`, `"legal"`, `"a5"` in value position) and `rhizome.docx.endMark`.
   - Adds `verse`, `letter`, and `written-note` to `{% callout "^" %}` callout-type completions (`feather` / `mail` / `sticky-note` Lucide icons).
2. **`@codemirror/lint` quick-fixes:**
   - Single-edit-distance typos under `rhizome.docx.*` (`rhizome.docx.papersize`, `rhizome.docx.endmark`, `rhizome.doc.paperSize`) offer 1-click **`Change to '<canonicalPath>'`**.
   - Using `mode: "overwrite"` on a `.docx` `{% target %}` offers 1-click **`Change to '"replace"'`**.

### 5.3 End-User Documentation Contract (`docs/user/reference/manuscript-and-vellum-docx-export.md`)

When **Chunk `D.2`** lands (never ahead of implementation, per `.kilo/skill/user-documentation/SKILL.md`), end-user documentation adds a dedicated domain-cohesive Reference page `docs/user/reference/manuscript-and-vellum-docx-export.md` (`350–500` lines target, `<= 700` lines & `<= 32 KB` enforced, registered in `zensical.toml` `nav` and cross-linked from `one-time-template-tags.md`, `formatting-and-typography.md`, `exports-and-imports.md`, and `ai-guide.md`) containing complete, self-contained **Markdown-to-DOCX Authoring Recipes**:

1. **Creating `.docx` files from templates:** `{% target "...docx", format: "manuscript" | "vellum", mode: "create" | "if_missing" | "replace" %}`, recoverable trash-first replacement, opening automatically with fence `active`, and multi-target templates compiling both submission and Vellum `.docx` files in one run.
2. **Standard submission manuscripts (`format: "manuscript"`):**
   - `{% frontmatter %}` mapping table (`title`, `author`, `surname`, `byline`, `headerTitle`, `contact`, `subject`, `description`, `keywords`, plus custom properties).
   - Automatic **Novel** (`# Chapter 1` $\to$ separate Title Page + page-1 story restart + 1/3-page chapter drops) vs. **Short story** (no `#` headings $\to$ contact/word-count + title/byline + opening prose on page 1, header starting on page 2) layout.
   - Pairing `| content: exclude: ["comments", "properties"] | typography` with `rhizome.docx.paperSize` (`"letter"`, `"a4"`, `"legal"`, `"a5"`) and `rhizome.docx.endMark` (`"END"`, `"###"`, or `false`), plus how `==...==` / `| highlight` emit Word highlights in `"manuscript"` (and how `| content: exclude: ["highlights"]` strips them for final submission).
3. **Preparing manuscripts for Vellum (`format: "vellum"`):**
   - **Heading conventions recognized by Vellum:** `# Chapter 1: Title`, `# Part 1: Title`, unnumbered anthology stories `# Chapter :: Story Title`, and front/back matter `# Prologue`, `# Epilogue: Subtitle`, `# Introduction`, `# Foreword`, `# Afterword`, `# Acknowledgments`, `# About the Author`, `# Also By`; subheads `##` through `#####`.
   - **Scene breaks vs. Ornamental breaks:** `* * *` $\to$ Vellum Ornamental Break (`***`); explicit `<br>` spacer $\to$ Vellum Textless Scene Break; normal `\n\n` paragraph breaks without extra blank lines.
   - **Blockquotes, Verse, & Written Notes:** `> ...` $\to$ Block Quotation; `> [!verse]` (with blank `>` lines between stanzas) $\to$ `Vellum Verse`; `> [!letter]` or `> [!written-note]` $\to$ `Vellum Written Note`; preserving custom callout titles as opening lines.
   - **Character formatting, Footnotes, Images, Icons, & Mermaid Diagrams:** `*italic*`, `**bold**`, `` `code` `` $\to$ `Vellum Monospace`, `` `◊ "Lord Commander" | smallcaps` `` and `` `◊ "BCE" | lower | smallcaps` `` $\to$ `Vellum Small Caps`, `[^1]` / `^[...]` footnotes, vault `![[map.png]]` / `![[crest.svg]]` + immediately following `*Map of Earthsea*` $\to$ Vellum Image + Caption, `| icon`, and ` ```mermaid ` / `| visualize` diagrams rendered in the **light version of the active Obsidian theme** (even when Obsidian is in Dark Mode) with dual vector SVG + `@3x` PNG fallback.
   - **Vellum "What Not to Do" checklist:** Why Rhizome automatically omits title pages, tables of contents, running headers, manual page breaks, and trailing `END` markers when `format: "vellum"` is selected, and why `<dc:title>` / `<dc:creator>` populate Vellum's Book Info cleanly.

---

## 6. Decision Records

### `I001` — Invocation Surface & Supported Binary Target Extensions

```mermaid
flowchart TD
  I001{{"(Rev 1.0)<br/>Issue: How should users invoke manuscript and Vellum .docx export,<br/>and which binary target extensions should {% target %} support?"}}

  I001 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Dedicated 'Export to DOCX...' command + GUI modal<br/>+ RhizomeSettings paper/margin/header toggles"])
  I001 ip002@==> P002(["REJECTED<br/>(Rev 1.0)<br/>Language-driven {% target %} supporting both<br/>.docx and headless .pdf binary targets"])
  I001 ip003@==> P003(["ACCEPTED<br/>(Rev 1.0)<br/>Language-driven {% target '...docx', format: 'manuscript' | 'vellum',<br/>mode: 'create' | 'if_missing' | 'replace' %} via NewNoteFromTemplate"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Familiar single-note GUI dialog<br/>for one-off manual exports"]
  P001 con001@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Cannot assemble multi-note binder queries, | content<br/>exclusions, or | typography pipelines reproducibly"]
  P001 con002@-. "-" .-> P006["(Rev 1.0 - cost)<br/>Hides manuscript configuration inside data.json<br/>settings toggles (violating Principles #3 & #9)"]

  P002 pro002@-- "+" --> P007["(Rev 1.0 - benefit)<br/>Unifies .md, .docx, and .pdf output<br/>behind one {% target %} tag"]
  P002 con003@-. "-" .-> P008["(Rev 1.0 - cost)<br/>Obsidian exposes no public headless PDF writer;<br/>workspace:export-pdf opens an OS save dialog on desktop only"]
  P002 con004@-. "-" .-> P009["(Rev 1.0 - cost)<br/>Bundling a JS PDF typesetting engine bloats main.js<br/>and breaks mobile supply-chain minimalism"]

  P003 pro003@-- "+" --> P010["(Rev 1.0 - benefit)<br/>Zero new commands, modals, or settings; composes<br/>directly with query, file.nnOrder, | content, and | typography"]
  P003 pro004@-- "+" --> P011["(Rev 1.0 - benefit)<br/>One template can emit Shunn .docx, Vellum .docx,<br/>and .md packet files in a single atomic run"]
  P003 pro005@-- "+" --> P012["(Rev 1.0 - benefit)<br/>Trash-first mode: 'replace' safely updates compiled<br/>.docx artifacts without stranding 'Book 17.docx' copies"]
  P003 con005@-. "-" .-> P013["(Rev 1.0 - cost)<br/>Requires .md vs. .docx option validation and a<br/>Vault.createBinary branch in commitStagedTargetNotes"]

  P010 thus001@---> C001("(Rev 1.0)<br/>InsertTemplateAtSelections, NewNoteFromUnresolvedLink, and non-.md/.docx extensions (such as .pdf) fail with INVALID_TARGET_PATH")
  P012 thus002@---> C002("(Rev 1.0)<br/>mode: 'replace' is allowed strictly on .docx targets and trashes the prior file via FileManager.trashFile before Vault.createBinary")
  P013 thus003@---> C003("(Rev 1.0)<br/>commitStagedTargetNotes branches on isDocxTarget; fence active calls app.openWithDefaultApp on the final active .docx target")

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
  class C001,C002,C003 consequence
  class pro001,pro002,pro003,pro004,pro005 linkPro
  class con001,con002,con003,con004,con005 linkCon

  ip003@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  pro005@{ animate: true }
  con005@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus003@{ animate: true }
```

### `I002` — `rhizome.docx.*` Boundary, Vellum Style Encoding, & Zero-Dependency OOXML Packaging

```mermaid
flowchart TD
  I002{{"(Rev 1.0)<br/>Issue: How should per-book metadata, vault-wide page defaults,<br/>Vellum semantic styles, and OOXML .docx packaging be structured<br/>across desktop and mobile?"}}

  I002 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Add docx + jszip npm packages, put paper/endMark in<br/>{% frontmatter %}, and invent custom {% verse %} tags"])
  I002 ip002@==> P002(["ACCEPTED<br/>(Rev 1.0)<br/>Zero-dep STORE ZIP OOXML + .theme-light SVG/Pele/@3x-PNG<br/>adapter, 2-key rhizome.docx.{paperSize, endMark}, {% frontmatter %}<br/>metadata, and [!verse]/[!letter]/[!written-note] callouts"])

  P002 win001@-- "wins over" --> P001

  P001 pro001@-- "+" --> P003["(Rev 1.0 - benefit)<br/>Offloads OOXML XML tags and ZIP<br/>framing to third-party libraries"]
  P001 con001@-. "-" .-> P004["(Rev 1.0 - cost)<br/>Adds large transitive runtime dependencies to main.js<br/>(violating AGENTS.md 'Less is safer' supply-chain policy)"]
  P001 con002@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Mixes vault-wide stationery settings into book metadata<br/>and breaks standard Obsidian callout previews in notes"]

  P002 pro002@-- "+" --> P006["(Rev 1.0 - benefit)<br/>In-house STORE ZIP + BinaryAssetPort .theme-light SVG/Pele<br/>style inliner & @3x PNG fallback runs on desktop & mobile with 0 deps"]
  P002 pro003@-- "+" --> P007["(Rev 1.0 - benefit)<br/>2-key rhizome.docx.{paperSize, endMark} keeps house stationery<br/>in Style Sheet.md while {% frontmatter %} owns book metadata"]
  P002 pro004@-- "+" --> P008["(Rev 1.0 - benefit)<br/>[!verse], [!letter], [!written-note], and | smallcaps render<br/>natively in Obsidian and map 1:1 to Vellum Word style names"]
  P002 con003@-. "-" .-> P009["(Rev 1.0 - cost)<br/>Must enforce CT_PPrBase element order, separator footnotes,<br/>and <= 350-LOC module splits across src/core/docx/"]

  P006 thus001@---> C001("(Rev 1.0)<br/>src/core/docx/ has 0 npm/DOM/node:* deps; BinaryAssetPort renders SVG, | icon, and Pele Mermaid in .theme-light with dual PNG+SVG blips")
  P007 thus002@---> C002("(Rev 1.0)<br/>rhizome.docx.* permits strictly paperSize and endMark; w:lang derives from @language and font stays 12pt Times New Roman")
  P008 thus003@---> C003("(Rev 1.0)<br/>styles.xml emits exact w:name values 'Vellum Verse', 'Vellum Written Note', 'Vellum Monospace', and 'Vellum Small Caps'")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I002 issue
  class P001 rejected
  class P002 accepted
  class P003,P004,P005,P006,P007,P008,P009 argument
  class C001,C002,C003 consequence
  class pro001,pro002,pro003,pro004 linkPro
  class con001,con002,con003 linkCon

  ip002@{ animate: true }
  pro002@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  con003@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus003@{ animate: true }
```
