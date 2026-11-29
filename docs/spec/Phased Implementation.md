# Phased Implementation

The cleanest implementation order follows the **data and parser dependency graph**—building shared `@core` scanners and state primitives once up front so nothing has to be rewritten later, and isolating the two trickiest Obsidian UI surfaces (`NewNoteFromUnresolvedLink` interception and CodeMirror `!` atomic-caret math) at the end where they cannot block core functionality.

```
  [Phase 1: Unified Scanner + Classifier + Index Tag Excision]
                |                                   \
                v                                    v
  [Phase 2: Fence Modes, Budgets, Copy, & | body]   [Phase 6: Inline Property CM6
                |                                    Decorations, Linter & Sidebar]
                v                                    (independent after Phase 1!)
  [Phase 3: target Edit Modes, frontmatter, cursor]
                |
                v
  [Phase 4: prompt, suggest, @input & CollectTemplateInputs]
                |
                v
  [Phase 5: Triggers (NewNote -> InsertAtSelections -> Mapping -> UnresolvedLink)]
```

---

## Phase 1: Classifier Algebra, Unified Scanner, & Index Integration (`@core/scanner`, `@core/search`)

**Build first because three other features (`| body`, PositionMarkers `%%[.!]? ◊prepend ... %%` / `%%[.!]? ◊append ... %%`, and `{% frontmatter sourceNote %}`) depend on it.**

1. Implement standalone `classify()` + unit and `fast-check` property tests (`P17–P34`, model-printer oracle).
2. Implement the single-pass **Unified Scanner** (`Frontmatter`, `FencedCode`, `IndentedCode`, `BlockComment`, `InlineCode`, `InlineComment`) + standalone-line `PositionMarker` recognition (plain, `.`, and `!` sigils + optional trailing explanation) + inline property parser (`single`, `pair`, `bare`) alongside legacy Dataview `[k:: v]` / `(k:: v)` fallback.
3. Wire §8 tag containment attribution, excision, and `\#` unescaping into `metadata-normalizer.ts`, adding `contexts` and `tags` to `NormalizedPropertyLocation` (and running `classify` on YAML frontmatter keys).

- _Payoff:_ Inline properties are immediately indexed, queryable, and hidden natively by Obsidian in Reading Mode/PDF even before Phase 6's Live Preview decorations exist.

---

## Phase 2: Codeblock Foundations, Render Budgets, & `| body` (`@core/templates`, `rhizome-codeblock.ts`)

**Low-risk upgrades to the existing engine that establish boundaries for everything after.**

1. Fence `active` / `closed` `TabMode` on `template-blocks.ts` and `{% target <Expr> [, mode: <Expr>] %}` in `target-tag.ts` (completed in Unified Template Syntax overhaul).
2. Add the 2-line `[data-rhizome-block]` DOM ancestor guard and the hover **Copy Markdown** button in `rhizome-codeblock.ts`, and remove the `headingLevel: 0` override on reactive `TemplateDirectory` previews in `codeblock-lifecycle.ts`.
3. Split `render-limits.ts` into `InteractiveRenderBudget` and `LongFormRenderBudget`, and record unshadowable `isReactive` on `TemplateTargetState`.
4. Implement the async Pass 2 **`| body` filter** (`| body [: exclude: [...], language: [...], heading: [...], ...]`, reusing Phase 1's Unified Scanner for frontmatter, fences, indented code, and `%%...%%` comments, plus reactive `rhizome`-fence stripping).

---

## Phase 3: Non-Interactive One-Time Tags & PositionMarkers (`@core/templates`)

**Pure Pass 1 / Pass 2 template mechanics—100% testable in Vitest without UI modals.**

1. Expand `{% frontmatter <ArgList> %}` (`frontmatter-tag.ts`) on `VaultQueryMatch` objects to copy strictly `source === 'frontmatter'` metadata (`propertyLocations`, `tagLocations`, `aliasLocations`, `cssclasses`).
2. Upgrade `{% target <Expr> [, mode: <Expr>] %}` (`target-tag.ts` & `template-target-state.ts`) with `mode: "if_missing" | "prepend" | "append" | ["prepend", "append"]`, implementing standalone-line PositionMarker replacement (preserving each matched marker's raw sigil and explanation, skipping markers inside fences/block-comments via Phase 1's scanner, and avoiding duplicate default markers when a newly created note's rendered body already includes explicit PositionMarkers) and binding `@this` from existing notes on edit.
3. Implement `{% cursor [<Expr>] %}` recording body-relative UTF-16 anchor/head offsets on `TemplateTargetState`, and expose `@active` and `@created` in template context.

---

## Phase 4: Interactive Input Engine & `CollectTemplateInputs` (`@core/templates`, `src/ui`)

**Introduces async user interaction behind clean port callbacks before touching multi-file/editor commits.**

1. Extend `walkTemplateTreePass1` (`template-engine.ts`) to reject `{% prompt %}` and `{% suggest %}` inside direct and indirect loops, and add modal wait-time pausing to `ctx.renderLimit` (`render-limits.ts`).
2. Implement `@input` deep-path state (`untouched -> touched`, subtree overwrite clearing, type-compatibility skipping for `{% prompt %}`, and candidate-membership skipping for `{% suggest %}`) on `TemplateTargetState`.
3. Build the Obsidian `PromptModal` (`text`, `multiline`, `number`, `checkbox`, `date`, `datetime`) and `SuggestModal` UI classes using unified `<ArgList>` syntax (`{% prompt text: "Untitled" as title, multiline: "" as summary %}` and `{% suggest @query.projects as project %}`).
4. Wire the **`CollectTemplateInputs`** authoring command (`checkCallback`, `view.save()` flush, ephemeral in-memory snapshot keyed by `file.path`, prior-snapshot default seeding, and leaf-close cleanup).

---

## Phase 5: One-Time Trigger Orchestration & `TemplateMapping` (`src/adapters/template-runner.ts`, `src/settings.ts`)

**Order from simplest vault commit to trickiest Obsidian UI hook:**

1. **`NewNoteFromTemplate`:** Wire `CreateBlock` vs. concatenated `InsertBlock` execution under `LongFormRenderBudget`, `Vault.process()` commits for `prepend`/`append`, post-`processFrontMatter` `{% cursor %}` selection placement, and `TemplateMapping` in `settings.ts` (+ the explicit-picker companion command).
2. **`InsertTemplateAtSelections`:** Add `@selections` / `@selection` and lazy `@clipboard`, implement the sorted per-`Selection` loop, single-Undo CM6 `changeByRange` replacement, `ActiveNote` frontmatter merge + YAML offset adjustment, and `TemplatePicker` eligibility filtering.
3. **`NewNoteFromUnresolvedLink` (last among triggers):** Isolate link-activation interception (Live Preview, Reading View, Mobile tap, and `editor-menu` command) into its own self-contained adapter once the template runner and `TemplateMapping` underneath it are completely stable.

---

## Phase 6: Inline Property Live Preview UX, Linter, Typing Aid, & Sidebar (`src/adapters/codemirror`, `src/ui`)

**Can be built last—or in parallel anytime after Phase 1—because nothing else depends on it.**

1. CM6 `inputHandler` typing aids (`%%.` / `%%!` closer pairing and `%%~^::%%%%%%` + `Tab` jump) and `@codemirror/lint` diagnostics (unclosed block-comment line-count warnings, `"no :: found"`, `text-after-header`, and `invalid-position-marker` / `mid-line-position-marker`).
2. CM6 `StateField` Live Preview decorations for `~`, `.` (interpunct widget + hover preview tooltip for properties; marker badge + explanation tooltip for `.` PositionMarkers), `bare`, and the opt-in single-line plain-comment collapse toggle (keeping plain PositionMarkers distinct).
3. Collapsed `!` (`single` properties and `!` PositionMarkers) `atomicRanges` + single-caret-stop / bare-Backspace transaction filters and IME `compositionstart`/`compositionend` freeze.
4. Read-only Inline Properties Sidebar view (data properties only, omitting PositionMarkers) with caret-line highlight and scroll-along.
