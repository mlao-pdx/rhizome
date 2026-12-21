---
description: Run a read-only architectural and code-smell re-assessment against docs/spec/Architecture and Code Health Specification.md (§4–§5) across recent commits or a stage range, reporting Must-Fix Blockers vs. Ratchet / Seam Follow-Ups with file:line citations.
---

Perform a read-only architectural and code-smell re-assessment governed by
`docs/spec/Architecture and Code Health Specification.md` (§1–§5) and
`AGENTS.md`. Do **not** modify repository files during this command unless the
user (or an active `r`-chunk / stage-boundary gate workflow) explicitly instructs you
to remediate the reported findings afterward. When instructed to remediate any
runtime or behavioral **Must-Fix Blockers**, load the `selective-tdd` skill
(`.kilo/skill/selective-tdd/SKILL.md`) and reproduce each blocker with a failing
`*.test.ts` regression test (`RED`) _before_ editing `src/**`.

Optional argument: `$ARGUMENTS` — a git revision range (e.g. `v0.2.0..HEAD`,
`HEAD~8..HEAD`), directory path, or roadmap stage label (e.g. `Stage 4–5`,
`Stage 5.5–5.6`, `Track P`, `Track T`). When `$ARGUMENTS` is omitted, resolve
the base commit to the most recent completed `r`-chunk commit (`4.1r*`, `5.4r`,
`5.6r`) or latest SemVer git tag (`git describe --tags --abbrev=0`), falling
back to `HEAD~10..HEAD`, and include any uncommitted working-tree changes
(`git status --porcelain`).

Steps:

1. **Resolve audit scope and changed modules:**
   - Reject any `$ARGUMENTS` revision or path token that begins with `-` (option-like refs are not supported). Pass `<range>` as a single shell-quoted argument after `--end-of-options`, and inspect `git status --short`, `git log --oneline --end-of-options "<range>"`, and `git diff --stat --end-of-options "<range>" -- src/ tests/ scripts/ eslint.config.mts package.json manifest.json versions.json`.
   - Read `docs/spec/Architecture and Code Health Specification.md` (§1–§5) so
     every check is evaluated against the current normative contracts.

2. **Run mechanical health, dead-code, type, lint, and bundle gates:**
   - If `scripts/check-code-health.mjs` is present (`Chunk 4.1r1`+), run:
     ```sh
     npm run check:health
     ```
   - If `knip.json` / `check:knip` is present (`Chunk 5.6r`+), run (and load the `knip` skill if triaging findings):
     ```sh
     npm run check:knip
     ```
   - Run static and bundle verification:
     ```sh
     npm run typecheck
     npm run lint
     npm run build && npm run audit:bundle
     ```
   - Record any non-zero exit codes or warnings verbatim before continuing to
     the manual smell inspection (do not stop early unless build/syntax errors
     prevent reading the affected modules).

3. **Inspect touched and neighboring `src/**` modules against the §5 8-Point Rubric:**
   Use targeted `Grep` and `Read` passes across all added/modified `src/**/*.ts`
   files (and their callers) to evaluate each rubric dimension:
   1. **Hexagonal & Fake Hygiene (§1.1, §1.2):**
      - Confirm zero runtime or type-leaking imports of `obsidian`,
        `@codemirror/*`, DOM globals, `fake-indexeddb`, or `src/adapters/**` /
        `src/ui/**` inside `src/core/**` and `src/ports/**`, and zero
        `eslint-disable` suppressions of `no-restricted-imports`.
      - Confirm zero test oracles (`*oracle*`) inside `src/**` and zero
        mock-accommodating casts (`mockPath`, optional-method casts on standard
        `App` / `Vault` / `Workspace` / `HTMLElement` APIs, or unguarded
        `*ForTesting` hooks) in `src/adapters/**` and `src/ui/**`.
   2. **Lifecycle, Sync, & Unload Symmetry (§2.1–§2.3, §2.6):**
      - Confirm `RhizomePlugin.onload()` stays non-blocking (never awaiting
        vault-wide reconciliation or IndexedDB scans; async boot work tracked
        via `trackDevPromise` under `if (__DEV__)`), `onExternalSettingsChange()`
        reconciles synced `data.json` edits without clobbering corrupt payloads,
        and zero cross-vault `window.localStorage` calls exist in `src/**`.
      - Check every added/modified `addEventListener`, `registerDomEvent`,
        `registerEvent`, `MutationObserver`, `ResizeObserver`, `HoverPopover`,
        `setTimeout` / `setInterval`, `AbortController`, `MarkdownRenderChild`,
        Public API `AckOnNudgeLease`, and IndexedDB store (`IdbConnection` +
        `dispose()` / `close()`) for idempotent cleanup across both child
        unloads and `Plugin.onunload()`.
   3. **Single Source of Truth & Cache Coherence (§2.4, §2.5):**
      - Confirm `${configDir}/types.json` is read solely by
        `VaultPropertyTypeStore` (`Vault.adapter.stat` `mtime` + `size`, zero
        undocumented `metadataTypeManager` calls) and injected into every
        `createObsidianContentPort` call site.
      - Confirm cursor/fence/comment classification routes through the Unified
        Scanner or `resolveEditorZone` rather than ad-hoc regexes, and index
        exclusion/eviction + subscriber wakeups behave symmetrically across
        `changed`, `delete`, `rename` (`oldPath` + `file.path`), and `resolve`.
   4. **Concurrency & AST Immutability (§3.1):**
      - Confirm Pass-1 artifacts (`ParsedRhizomeTemplate`, compiled query plans,
        `CompletionRegistry`) hold zero per-render mutable state (all Pass-2
        query/target state lives on per-render `TemplateTargetState`, with zero
        `WeakMap` render locks).
      - Confirm async continuations check `signal.aborted` / generation tokens
        after every `await` before mutating DOM, caches, or editor state.
   5. **Memory & Hot-Path Bounds (§3.4):**
      - Scan for module-global or long-lived instance `new Map` / `new Set`
        keyed by user expressions, locales, formatting options, or paths; verify
        dynamic caches use `BoundedLruMap` or vault-file-bounded eviction on
        `delete`/`rename`.
      - Confirm zero `Vault.read` / `Vault.cachedRead` / `adapter.read` disk I/O
        occurs on CM6 transactions, lint passes, or `EditorSuggest` keystrokes.
   6. **Editor Undo & Vault Safety (§3.2):**
      - Confirm multi-range / multi-marker edits to an open Markdown `Editor`
        dispatch a single atomic `editor.transaction({ changes })` /
        `changeByRange` (never looped `editor.replaceRange(...)` calls).
      - Confirm closed-file mutations use `Vault.process()` /
        `FileManager.processFrontMatter()`, and zero file access escapes the
        active vault.
   7. **Anti-Jargon & CSS Theme Compliance (§3.4, §4.1):**
      - Inspect user-visible strings in `src/ui/**`, `src/settings.ts`,
        `src/adapters/**`, and `src/core/templates/**` diagnostics/callouts to
        verify sentence case and zero leaked internal identifiers (`*Port`,
        `TemplateRuntimeContext`, `TemplateTargetState`, `*Drop`, symbol names,
        or AST node names), and verify `styles.css` contains zero hardcoded
        `#hex`/`rgb()`/`hsl()` colors, `!important`, or `:has()` selectors.
   8. **Module Cohesion & Dead-Code Hygiene (§3.3, §4.1, §4.2):**
      - Check line counts of touched `src/**/*.ts` files (`<= 350` lines for new
        files, `200–300` target; downward ratchet respected on legacy files),
        confirm zero Knip dead files/exports/unlisted dependencies (`5.6r`+),
        and flag any duplicated orchestration closures or mixed-concern growth.

4. **Emit the structured Audit Report:**
   Present a concise, actionable Markdown report containing:
   - **Scope & Mechanical Gate Summary:** Audited commit range/files and pass/fail
     status of `check:health`, `typecheck`, `lint`, and `build` + `audit:bundle`.
   - **8-Point Rubric Matrix:** One row per §5 dimension (`PASS`, `WARN`, or
     `FAIL`) with a 1-line evidence summary.
   - **Must-Fix Blockers (`FAIL`):** Correctness, lifecycle leak, Obsidian
     policy/compliance, hexagonal boundary, AST mutability, single-Undo, or
     anti-jargon violations that **must** be fixed before passing the gate, each
     with exact `path/to/file.ts:line` citations and architectural root-cause
     remedy.
   - **Ratchet / Seam Follow-Ups (`WARN`):** Non-blocking cohesion, ceiling
     slack, or upcoming stage-seam observations worth tracking.
