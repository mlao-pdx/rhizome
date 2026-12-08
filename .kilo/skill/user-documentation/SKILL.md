---
name: user-documentation
description: Authoritative Diátaxis structure, tone, formatting, terminology, anti-jargon guardrails, and Obsidian Publish vs. README rules for Rhizome end-user documentation. Load whenever creating, editing, or reviewing `README.md`, `docs/user/**`, or user-facing release notes.
---

# User documentation guidelines

This skill is the single authoritative source of truth for Rhizome end-user documentation (`docs/user/**` and root `README.md`). Update it directly if documentation rules change.

## Purpose

Create documentation that helps Obsidian users succeed quickly, find accurate answers without reading developer specs, and understand Rhizome well enough to trust it with their vault.

Document the **current shipped plugin version only**. Do not document unreleased roadmap chunks from `docs/spec/Phased Implementation.md`, and do not maintain parallel archives for older versions. When a breaking change alters workflow from an earlier **tagged SemVer release**, add a focused migration call-out.

## Information architecture: Diátaxis + `README.md` front porch

Organize content by the reader's immediate need, not by internal module structure:

| Location                 | Role                                                               | Reader need                                                                 | Documentation approach                                                                                                                                                                  |
| :----------------------- | :----------------------------------------------------------------- | :-------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `README.md`              | **Front porch** (GitHub & Obsidian **Community plugins → Browse**) | "Is this plugin for me, is it safe, and can I try one thing in 60 seconds?" | Concise pitch, release summary, 60-second quickstart, Diátaxis links, installation, privacy/vault-safety disclosures, no-PR / opinionated feature-request policy, license, and credits. |
| `docs/user/tutorials/`   | **Tutorials**                                                      | "Teach me how to get started."                                              | Guided, end-to-end learning lessons that produce a visible, useful result.                                                                                                              |
| `docs/user/how-to/`      | **How-to guides**                                                  | "Help me achieve this specific outcome."                                    | Short, goal-oriented recipes for users who know the basics (plus a dedicated _Coming from other plugins_ subsection for Dataview, Templater, and QuickAdd).                             |
| `docs/user/reference/`   | **Reference**                                                      | "What does this command, setting, filter, tag, or syntax mean?"             | Complete, factual, consistently structured descriptions and `Glossary.md`.                                                                                                              |
| `docs/user/explanation/` | **Explanation**                                                    | "Why does this work this way?"                                              | Mental models, design rationale, trade-offs, and vault-safety guarantees.                                                                                                               |

Do not make readers extract a procedure from Reference material or syntax rules from a Tutorial. Keep each page in **one** primary quadrant and link to specific headings in related pages.

## Tone, voice, and anti-jargon guardrails

Write in a calm, direct, capable voice:

- Be practical and respectful of the reader's time.
- Use plain language, short sentences, active voice, and concrete verbs.
- Address the reader as "you" when giving instructions.
- Use present tense for plugin behavior and factual statements.
- Use imperative verbs for numbered steps: "Open," "Select," "Add," "Run."
- Keep one action per numbered step where possible.
- State prerequisites before a procedure begins, and show what successful completion looks like.
- Ban filler, hype, and subjective qualifiers: **never** write "simply," "just," "obviously," "easily," "powerful," "seamlessly," or "leverage."

Prefer:

> Add `status: active` to the note properties.

Avoid:

> You can simply leverage the status property to easily configure active status.

### Hard ban on internal symbols and spec jargon

End users are Obsidian writers, researchers, and PKM builders—not compilers or TypeScript developers. **Never** leak internal identifiers or spec shorthand into `README.md` or `docs/user/**`:

- **No TypeScript / engine identifiers:** Never mention `VaultQueryMatch`, `InlineHostResolver`, `NULL_MATCH_PROTO`, `TemporalDrop`, `DurationDrop`, `or4VL`, `classify()`, `FileManager.processFrontMatter`, `DocumentCache`, or internal error constant names (`ERROR_TYPE_MISMATCH`, `TEMPLATE_SYNTAX_ERROR`, `DOC_INVALID_PROPERTY_VALUE`). Describe what the user sees and writes instead.
- **No CamelCase spec terms:** Write "codeblock" (not `RhizomeCodeBlock`), "position marker" (not `PositionMarkers`), "templates folder" (not `TemplateDirectory`), "folder fallback order" (not `FolderLadder`).
- **No academic or parser-internal shorthand:** Write "missing" and "invalid" values (not "Kleene/Belnap 4VL", `2VL`/`4VL`, or "epistemic truth states"), "property type priority" (not "Rung 1 / Rung 2 / Rung 3" or "widening semilattice join"), "characters" (not `UTF-16 code units`), and "control characters such as tabs or line breaks" (not `Cc control character`).
- **No formal grammar dumps in user docs:** Keep EBNF blocks and generated railroad SVG diagrams (`docs/railroad/`) strictly in developer/spec docs—never in `docs/user/**`.

## Terminology, casing, and formatting

- **Canonical glossary:** Use one canonical plain-English term for each Rhizome concept; never alternate between near-synonyms. Define unfamiliar terms at first meaningful use and register every Rhizome-specific term in `docs/user/reference/Glossary.md`.
- **Sentence case everywhere:** Use sentence case for all headings (`#`, `##`, `###`), prose `.md` filenames in `docs/user/`, and `Documentation/` subfolder names (`Tutorials/`, `How-to/`, `Reference/`, `Explanation/`, `Examples/`, `assets/`). Preserve capitalization only for proper nouns (`Obsidian`, `Liquid`, `Markdown`, `Dataview`, `Templater`, `QuickAdd`, and proper-noun sample note titles in `Examples/` such as `Project Atlas.md`).
- **User-centered page titles:** Name Explanation and How-to pages after the reader's question or goal (for example, `How missing and invalid properties behave.md` instead of `Four-Valued Logic.md`, and `Why inline properties use comments.md` instead of `Reading-Mode Zero-Leak Carriers.md`).
- **UI labels:** Use exact in-app UI labels in **bold**, with arrow navigation: **Settings → Community plugins**, **Settings → Rhizome → Rebuild index**. Prefer "select" for UI interactions.
- **Code formatting:** Format literal input, commands, property names, tags, folder paths, and Rhizome syntax in inline code: `due`, `#project/active`, `Projects/`, `` `◊ @today` ``.

## Markdown dialect split (`docs/user/**` vs. `README.md`)

### 1. `docs/user/**` (Synced to `Documentation/` for Obsidian Publish)

- **Links:** Use Obsidian WikiLinks relative to `Documentation/` with clean display text when helpful: `[[Reference/Filter syntax|Filter syntax]]`, `[[Reference/Glossary#Position marker|position marker]]`, `[[Examples/Project Atlas|Project Atlas]]`.
- **Call-outs:** Use native Obsidian callout syntax—never plain bold blockquotes:
  - `> [!note]` — Context that prevents minor confusion.
  - `> [!tip]` — Optional shortcut or practical alternative.
  - `> [!warning]` — Genuine risk of unexpected vault edits, data loss, or hard-to-reverse behavior.
  - `> [!important] Migration from earlier versions` — Actionable upgrade instructions when a released version changed existing syntax or behavior.
    Every call-out must state an action or clear consequence; never repeat surrounding prose.
- **Index isolation frontmatter (`◊Rhizome` `"001"`):**
  - Every pure prose page under `index.md`, `tutorials/`, `how-to/`, `reference/`, and `explanation/` must start with:
    ```yaml
    ---
    ◊Rhizome:
      "001": "Do not index or query."
    ---
    ```
  - **Live inline-expression exception:** Any page that intentionally demonstrates live un-fenced `` `◊ ...` `` inline expressions against the page itself must omit `"001"` and explicitly scope any queries on that page (for example, `file.parent == "Documentation/Examples"`).
  - Sample notes in `docs/user/examples/` must **never** carry `"001"`.
- **Visual assets & Stage 6 placeholders:**
  - Add screenshots or compact `.gif` recordings when introducing a modal/screen or when Live Preview vs. Reading view appearance matters.
  - Until Stage 6 (`Chunk 6.2`) captures final UI screenshots via `obsidian dev:screenshot` and Gifox, mark planned visual slots with an Obsidian comment placeholder (`%% ◊doc-screenshot: <asset-name> %%`) rather than inventing broken `![[assets/...]]` embeds.

### 2. Root `README.md` (GitHub & Obsidian Plugin Browser)

- **Links:** Use standard Markdown links (`[Label](https://...)` or repo-relative links to `LICENSE` / `CHANGELOG.md` / `THIRD-PARTY-NOTICES.md` / `docs/principles.md`). Never use `[[WikiLinks]]` in `README.md`.
- **Documentation URLs:** Point user-documentation links to `https://publish.obsidian.md/rhizome` (placeholder base URL until Stage 6 Publish launch).
- **Release summary markers:** Always preserve `<!-- release-summary:start -->` and `<!-- release-summary:end -->` intact—`scripts/release-notes.mjs` stamps release summaries there automatically.
- **Required sections:** Pitch, release summary, two-pane screenshot slot (`<!-- ◊doc-screenshot: readme-two-pane-hero -->` until Stage 6), 60-second quickstart, Diátaxis links, installation & compatibility (`Obsidian 1.15.1+`, desktop & mobile), local/offline privacy & vault-safety disclosures, feedback policy (**no pull requests**; feature requests must fit `docs/principles.md` and `docs/language-principles.md`), single link to `docs/dev/architecture-and-testing.md`, `MIT` license, and credits.

## Quadrant rules

### Tutorials (`docs/user/tutorials/`)

Tutorials teach through a complete, low-risk path. Follow the progressive ramp (`◊` inline expressions $\rightarrow$ `rhizome` query block $\rightarrow$ `rhizome-sample` workbench $\rightarrow$ inline properties $\rightarrow$ one-time templates), ensuring each tutorial still works standalone if a reader starts mid-series (using `Documentation/Examples/` or a short copyable starter snippet).

Each tutorial must:

1. State the outcome the reader will achieve.
2. List prerequisites.
3. Begin from a working starting point.
4. Use sequential numbered steps (one action per step).
5. Explain only what is needed at that stage—do not document every option.
6. Show the visible expected result.
7. Link to relevant how-to guides, reference pages, and explanations at the end.

### How-to guides (`docs/user/how-to/`)

How-to guides help users complete a specific real-world goal. Keep native Rhizome recipes free of third-party plugin syntax, and place side-by-side Dataview, Templater, and QuickAdd migration guides in a clearly labeled _Coming from other plugins_ subsection.

Each guide must:

- Start with a task-focused title in sentence case, such as "Append quick notes to a running log."
- State prerequisites or constraints briefly.
- Use concise, ordered steps with only the context required for the task.
- Provide a complete, copyable example and show its expected result.
- Link to Reference pages for full option lists and syntax details.

### Reference (`docs/user/reference/`)

Reference documentation is factual, complete, neutral, and scannable:

> `due` stores a task's due date.

- **Complex items (commands, tags, clauses, multi-option filters):** Use a predictable structure covering **Purpose**, **Syntax**, **Options / parameters**, **Default behavior**, **Constraints**, **Example** (with output), and **Related**.
- **Simple items (settings rows, operators, single-argument filters, runtime `@` values):** Use clean, consistently columned Markdown tables paired with a minimal copyable example so pages do not drown in repetitive "Parameters: None" headings.
- Do not include sales language, design essays, or multi-step tutorials in Reference pages.

### Explanation (`docs/user/explanation/`)

Explanation content helps readers build an accurate mental model:

- Why missing and invalid properties behave the way they do in messy vaults.
- Why inline properties use `%%...%%` Obsidian comments.
- How live queries differ from one-time templates.
- Design trade-offs (such as expressing behavior in the Rhizome language rather than settings toggles) and known constraints.

Keep Explanation evidence-based, concrete, and anchored in real vault examples from `Documentation/Examples/`.

## Migration call-out format

When a tagged release breaks or materially changes an earlier released workflow, place a call-out adjacent to the affected feature:

```markdown
> [!important] Migration from earlier versions
> In v0.3.0, `@this` and `@query` were replaced by bare `this` and `query`.
> Replace `{{ @this.file.basename }}` with `{{ this.file.basename }}`.
```

Use concise version badges (`Available in vX.Y+`, `Changed in vX.Y`, `Removed in vX.Y`) only where version differences affect upgraders.

## Examples

Every example must be:

- Tested and valid in the current plugin version.
- Minimal enough to grasp at a glance, yet complete enough to copy and paste directly.
- Paired with its rendered Markdown output or visible result whenever practical.

## Quality checklist & verification

Before finishing any documentation change, confirm that:

1. Each page belongs to **one** Diátaxis quadrant and uses sentence case for its filename and headings.
2. Zero TypeScript types, AST rule names, railroad SVGs, or internal spec codes appear in `README.md` or `docs/user/**`.
3. Every UI label is **bold** and matches `src/main.ts` / `src/settings.ts` verbatim; every syntax literal is in `` `inline code` ``.
4. All pure prose pages in `docs/user/` carry quoted `"001"` under `◊Rhizome` and parse with zero inline-scanner diagnostics (`npm test` runs `tests/unit/sync-user-docs.test.ts` over every file in `docs/user/`).
5. Every `[[WikiLink]]` in `docs/user/` resolves to an actual target in `Documentation/`, and `README.md` uses only standard Markdown links with intact `<!-- release-summary:* -->` markers.
6. When Obsidian desktop is open with `obsidian-narradin`, run `npm run docs:sync && npm run docs:check` to verify clean vault sync and zero `obsidian dev:errors`.
