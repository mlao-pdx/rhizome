---
name: user-documentation
description: Authoritative 3-pillar structure (Reference, Concept explanations, Build with AI), tone, Zensical Markdown dialect, anti-jargon guardrails, and GitHub Pages vs. README rules for Rhizome end-user documentation. Load whenever creating, editing, or reviewing `README.md`, `docs/user/**`, `zensical.toml`, or user-facing release notes.
---

# User documentation guidelines

This skill is the single authoritative source of truth for Rhizome end-user documentation (`docs/user/**`, `zensical.toml`, and root `README.md`). Update it directly if documentation rules change.

## Purpose

Create documentation that helps Obsidian users and AI assistants succeed quickly, find accurate answers without reading developer specs, and understand Rhizome well enough to trust it with their vault.

Document the **current shipped plugin version only**. Do not document unreleased roadmap chunks from `docs/spec/Phased Implementation.md`, and do not maintain parallel archives for older versions. When a breaking change alters workflow from an earlier **tagged SemVer release**, add a focused migration admonition.

## Information architecture: 3 pillars + `README.md` front porch

Organize content by the reader's immediate need, not by internal module structure. Tutorials (`tutorials/`), How-to recipes (`how-to/`), dedicated third-party migration matrices, shared sample vaults (`examples/`), and `.gif` screencasts are intentionally retired (`docs/spec/User Documentation Pipeline Specification.md` `I001–I003`).

| Location                 | Role                                                               | Reader need                                                                 | Documentation approach & sizing                                                                                                                                                                                                     |
| :----------------------- | :----------------------------------------------------------------- | :-------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `README.md`              | **Front porch** (GitHub & Obsidian **Community plugins → Browse**) | "Is this plugin for me, is it safe, and can I try one thing in 60 seconds?" | Concise pitch, release summary, 60-second quickstart, docs signposts (`https://mlao-pdx.github.io/rhizome/`), installation, privacy/vault-safety disclosures, no-PR policy, and license.                                            |
| `docs/user/index.md`     | **Landing hub**                                                    | "Where do I look up syntax, understand behavior, or generate snippets?"     | Short (`40–100`-line target, `<= 150`-line / `<= 8 KB` cap) overview of Rhizome's index and template model with direct entry points into **Reference**, **Concept explanations**, and **Build with AI**.                            |
| `docs/user/reference/`   | **Reference**                                                      | "What does this command, setting, filter, tag, or syntax mean?"             | Domain-cohesive (`250–500`-line target, `<= 700`-line / `<= 32 KB` cap) complete catalogs and `glossary.md`, pairing every feature with a self-contained copyable example and rendered output without arbitrary mid-catalog splits. |
| `docs/user/explanation/` | **Concept explanations**                                           | "Why does this work this way?"                                              | Focused (`120–250`-line target, `<= 400`-line / `<= 20 KB` cap) single-concept mental models, design rationale, trade-offs, and vault-safety guarantees.                                                                            |
| `docs/user/ai-guide.md`  | **Build with AI**                                                  | "Help my AI assistant write or convert Rhizome queries and templates."      | Compact (`150–250`-line target, `<= 350`-line / `<= 20 KB` cap) version-stamped (`<!-- ai-guide-release:start/end -->`) AI authoring guide, 3 preloaded Duck.ai links + copyable prompt, guardrails, and `.md#anchor` link index.   |

Keep each page in **one** primary pillar, respect its pillar-specific line and UTF-8 byte ceiling (sized by reader reading/scanning pattern and real LLM web-fetch byte budgets rather than source-code LoC ratchets), and register every page in `zensical.toml` `nav`.

## Tone, voice, and anti-jargon guardrails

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

### Hard ban on internal symbols and spec jargon

End users are Obsidian writers, researchers, and PKM builders—not compilers or TypeScript developers. **Never** leak internal identifiers or spec shorthand into `README.md` or `docs/user/**`:

- **No TypeScript / engine identifiers:** Never mention `VaultQueryMatch`, `InlineHostResolver`, `NULL_MATCH_PROTO`, `TemporalDrop`, `DurationDrop`, `UncertainSpec`, `ExportGraph`, `ExportValueCache`, `or4VL`, `classify()`, `FileManager.processFrontMatter`, `DocumentCache`, or internal error constant names (`ERROR_TYPE_MISMATCH`, `TEMPLATE_SYNTAX_ERROR`, `DOC_INVALID_PROPERTY_VALUE`). Describe what the user sees and writes instead.
- **No CamelCase spec terms:** Write "codeblock" (not `RhizomeCodeBlock`), "position marker" (not `PositionMarkers`), "templates folder" (not `TemplateDirectory`), "folder fallback order" (not `FolderLadder`).
- **No academic or parser-internal shorthand:** Write "missing" and "invalid" values (not "Kleene/Belnap 4VL", `2VL`/`4VL`, or "epistemic truth states"), "property type priority" (not "Rung 1 / Rung 2 / Rung 3" or "widening semilattice join"), "characters" (not `UTF-16 code units`), and "control characters such as tabs or line breaks" (not `Cc control character`).
- **No formal grammar dumps in user docs:** Keep EBNF blocks and generated railroad SVG diagrams (`docs/railroad/`) strictly in developer/spec docs—never in `docs/user/**`.

## Terminology, casing, and formatting

- **Canonical glossary:** Use one canonical plain-English term for each Rhizome concept; never alternate between near-synonyms. Define unfamiliar terms at first meaningful use and register every Rhizome-specific term in `docs/user/reference/glossary.md`.
- **Kebab-case filenames, sentence-case headings:**
  - Every `.md` file in `docs/user/` uses **kebab-case** (`[a-z0-9-]+\.md`) so HTTP and `/llms.txt` `.md` twin URLs never contain `%20` escapes. Never create `docs/user/templates/` (excluded by Zensical defaults).
  - Use **sentence case** for all headings (`#`, `##`, `###`) and `zensical.toml` `nav` labels, preserving capitalization only for proper nouns (`Obsidian`, `Liquid`, `Markdown`, `Dataview`, `Templater`, `QuickAdd`, `Duck.ai`, `GitHub`, `Rhizome`, `AI`).
- **UI labels:** Use exact in-app UI labels in **bold**, with arrow navigation: **Settings → Community plugins**, **Settings → Rhizome → Rebuild index**. Prefer "select" for UI interactions.
- **Code formatting:** Format literal input, commands, property names, tags, folder paths, and Rhizome syntax in inline code: `due`, `#project/active`, `Projects/`, `` `◊ @today` ``.

## Markdown dialect (`docs/user/**` vs. `README.md`)

### 1. `docs/user/**` (Built by Zensical + emitted as `.md` LLM twins)

- **Links:** Use standard relative Markdown links with `.md` extensions and Python-Markdown heading slugs: `[Filter syntax](filter-syntax.md#comparison-operators)`, `[Position marker](../reference/glossary.md#position-marker)`. **Never** use unescaped `[[WikiLinks]]` outside inline code or fenced examples (`[[Project Atlas]]` inside a code fence or backticks is fine when showing Obsidian note content).
- **Zero `◊Rhizome` frontmatter or `%%` prose comments:** Pages in `docs/user/` are built statically in CI and never synced into an Obsidian vault. Never add `◊Rhizome: {"001": ...}` frontmatter, and never use `%%...%%` comments in prose (`%%...%%` belongs only inside inline code or fenced examples illustrating Rhizome inline properties).
- **Admonitions and callouts:**
  - For titled, multi-paragraph, collapsible, or code-containing callouts, use Python-Markdown admonitions (`!!! note`, `!!! tip`, `!!! warning`, `!!! important "Migration from earlier versions"`) or collapsible details (`??? tip "Collapsible title"`), always leaving **one blank line** after the `!!!` / `???` header before the **4-space indented body** so Prettier preserves the 4-space indentation.
  - Simple untitled blockquote callouts may use **ALL-UPPERCASE** markers (`> [!NOTE]`, `> [!TIP]`, `> [!WARNING]`, `> [!IMPORTANT]`, `> [!CAUTION]`).
  - **Never** use lowercase `> [!note]`, inline-titled `> [!important] Title`, or foldable `> [!tip]-` outside literal fenced examples showing Obsidian's own callout output.
- **Visual assets & Stage 6 placeholders:**
  - Static element-clipped PNGs (`docs/user/assets/*.png`) are captured via `obsidian dev:screenshot` in `Chunk 6.2` only where visuals convey information text cannot (`| plot`, `| drivers` patterns, sparklines/micro-bars, Live Preview badges/Sidebar, `rhizome-sample`). Never add `.gif` screencasts.
  - Until `Chunk 6.2`, mark planned visual slots with an HTML comment (`<!-- ◊doc-screenshot: <asset-name> -->`).

### 2. Root `README.md` (GitHub & Obsidian Plugin Browser)

- **Links:** Use standard Markdown links (`[Label](https://mlao-pdx.github.io/rhizome/...)` or repo-relative links to `LICENSE` / `CHANGELOG.md` / `THIRD-PARTY-NOTICES.md` / `docs/principles.md`). Never use `[[WikiLinks]]`.
- **Release summary markers:** Always preserve `<!-- release-summary:start -->` and `<!-- release-summary:end -->` intact—`scripts/release-notes.mjs` stamps release summaries there automatically.
- **Required sections:** Universal top-half pitch, release summary, two-pane screenshot slot (`<!-- ◊doc-screenshot: readme-two-pane-hero -->` until `Chunk 6.2`), 60-second quickstart, documentation links (**Reference**, **Concept explanations**, **Build with AI** at `https://mlao-pdx.github.io/rhizome/`), installation & compatibility (`Obsidian 1.15.1+`, desktop & mobile), local/offline privacy & vault-safety disclosures, feedback policy (**no pull requests**; feature requests must fit `docs/principles.md` and `docs/language-principles.md`), single link to `docs/dev/architecture-and-testing.md`, `MIT` license, and credits.

## Pillar rules & self-contained examples

### Self-contained single-note and multi-note examples

Never reference `Documentation/Examples/` or external fixture files. Every example must stand on its own:

- **Single-note / inline features:** Show the authored expression or `rhizome` block alongside any needed note property context and its **Rendered output**.
- **Multi-note features** (queries, rollups, backlinks, `| content`, `export`/`import`, task dependencies): Show 2–3 minimal input notes inline as labeled blocks (`**Note: \`Projects/Atlas.md\`**`, `**Note: \`Projects/Beacon.md\`**`), followed by the ` ```rhizome ` block and its **Rendered output**.
- If a snippet intentionally demonstrates invalid syntax, mark its opening fence as ` ```rhizome title="invalid-example" ` (or wrap inline invalid syntax in plain non-`◊` prose description) so `tests/unit/user-docs.test.ts` knows an error diagnostic is expected.

### Reference (`docs/user/reference/`)

Reference documentation is factual, complete, neutral, and scannable:

- **Complex items (commands, tags, clauses, multi-option filters):** Cover **Purpose**, **Syntax**, **Options / parameters**, **Default behavior**, **Constraints**, **Example** (with rendered output), and **Related**.
- **Simple items (settings rows, operators, single-argument filters, runtime `@` values):** Use clean Markdown tables paired with a minimal copyable example and rendered output.
- Target `250–500` lines per page (`<= 700` lines and `<= 32 KB` max) so multi-note fenced examples fit comfortably without cramming multi-option items into dense table cells; split growing catalogs strictly along natural user-domain boundaries (never arbitrarily mid-catalog).

### Concept explanations (`docs/user/explanation/`)

Explanation pages answer "why" and build one accurate mental model top-to-bottom (`missing-and-invalid-values.md`, `why-inline-properties-use-comments.md`, `reading-sample-walkthroughs.md`, etc.), anchored in concrete inline examples. Target `120–250` lines (`<= 400` lines and `<= 20 KB` max); if an explanation grows past that, split it into distinct conceptual questions.

### Build with AI (`docs/user/ai-guide.md`)

- Target `150–250` lines (`<= 350` lines and `<= 20 KB` max), since `ai-guide.md` is loaded in full at the start of AI-assisted sessions before any Reference twin is fetched.
- Always preserve `<!-- ai-guide-release:start -->` and `<!-- ai-guide-release:end -->` intact—`scripts/release-notes.mjs` (`updateAiGuideReleaseBlock`) stamps the shipped SemVer version, the 3 preloaded Duck.ai URLs (`<= 600` chars each), and the fallback copyable prompt automatically during `npm run release`.
- Instruct AI assistants to: (1) distinguish `{% query %}` selection from Liquid filter shaping, (2) respect missing/invalid property exclusion on `!=` and `<`, (3) never emit Dataview DQL (`FROM`/`WHERE`/`TABLE`), Templater `tp.*`, retired `@this`/`@query`, or removed Liquid tags/filters, and (4) emit live queries as ` ```rhizome-sample ` first so users inspect the walkthrough before switching to ` ```rhizome `.

## Migration call-out format

When a tagged release breaks or materially changes an earlier released workflow, place an admonition adjacent to the affected feature:

```markdown
!!! important "Migration from earlier versions"

    In v0.3.0, `@this` and `@query` were replaced by bare `this` and `query`.
    Replace `{{ @this.file.basename }}` with `{{ this.file.basename }}`.
```

## Quality checklist & verification

Before finishing any documentation change, confirm that:

1. Every `.md` file in `docs/user/` uses kebab-case, stays within its pillar line and UTF-8 byte cap (`index.md` `<= 150` lines / `8 KB`, `ai-guide.md` `<= 350` lines / `20 KB`, `explanation/*.md` `<= 400` lines / `20 KB`, `reference/*.md` `<= 700` lines / `32 KB`), belongs to one pillar, and is listed in `zensical.toml` `nav` (and `[project.plugins.llmstxt.sections]` uses `reference/*.md` / `explanation/*.md`, never `**/*.md`).
2. Zero TypeScript types, AST rule names, railroad SVGs, `◊Rhizome` `"001"` frontmatter, `Documentation/Examples` paths, lowercase/foldable `> [!note]` / `> [!tip]-` prose callouts, or unescaped `[[WikiLinks]]` appear in `README.md` or `docs/user/**`.
3. Every UI label is **bold** and matches `src/main.ts` / `src/settings.ts` verbatim; every syntax literal is in `` `inline code` ``.
4. Every relative Markdown link and `#heading-slug` anchor resolves cleanly, and `README.md` + `docs/user/ai-guide.md` keep their `<!-- release-summary:* -->` and `<!-- ai-guide-release:* -->` markers intact.
5. Run `npm test` (which executes `tests/unit/user-docs.test.ts` over every file, link, heading slug, `zensical.toml` entry, `ai-guide.md` stamp, and `rhizome` / `◊` example) and `npm run format:check`.
