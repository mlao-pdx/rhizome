---
description: Reload the plugin in a running Obsidian instance and check for errors/warnings after a code change.
---

Codifies the manual "Develop/test cycle" from the `obsidian-cli` skill as a
single repeatable sequence routed through `node scripts/obsidian-ctl.mjs`
(which pins `vault=obsidian-narradin` via `child_process.execFile`). Requires
a running Obsidian desktop instance with `obsidian-narradin` open and this
plugin installed in `.obsidian/plugins/rhizome`. This is a local-only
verification step — it complements (does not replace)
`tests/smoke/plugin-lifecycle.test.ts`, which runs against the headless mock
in `tests/support/mock-obsidian-app.ts`.

Optional argument: `$ARGUMENTS` — a description of what surface to inspect
after reload (e.g. a CSS selector for `dev:dom selector="..." text`, a probe
under `tests/obsidian/probes/`, or a note to capture a workspace screenshot).
If no argument is given, default to a general workspace screenshot.

Steps:

1. Reload the plugin in `obsidian-narradin` and check `dev:errors` (reads
   `id` from `manifest.json` automatically; pass `--build-dev` if `npm run dev`
   is not already watching so `main.js` includes `__DEV__` quiescence hooks):
   ```bash
   node scripts/obsidian-ctl.mjs reload
   ```
   - If `reload` exits non-zero or `node scripts/obsidian-ctl.mjs dev:errors`
     reports any errors, **stop** — this is a fix-and-repeat loop, not a gate
     to continue past. Report the error(s), fix the underlying code, rebuild,
     and go back to step 1.
2. Drain pending vault readiness, reactive debounce timers, IndexedDB writes,
   and active codeblock/inline renders before inspecting UI or cache state:
   ```bash
   node scripts/obsidian-ctl.mjs settle
   ```
   - Note: `devFlushAndSettle()` is `__DEV__`-only and tree-shaken out of
     production `npm run build` bundles. If intentionally verifying a
     production `main.js` build where `settle` returns `DEV_BUILD_REQUIRED`,
     inspect `node scripts/obsidian-ctl.mjs probe plugin-status --input '{"settle":false}'`
     instead (or run `node scripts/obsidian-ctl.mjs reload --build-dev` when a
     dev bundle is intended).
3. Enable debug mode and check the console for warnings/errors (console output
   requires `debug:on` first):
   ```bash
   node scripts/obsidian-ctl.mjs debug:on
   node scripts/obsidian-ctl.mjs dev:console level=error
   ```
   - If this reports unexpected warnings or errors, investigate before
     continuing.
4. Targeted verification based on `$ARGUMENTS`:
   - If `$ARGUMENTS` names a CSS selector or UI surface, inspect it via:
     ```bash
     node scripts/obsidian-ctl.mjs dev:dom selector="..." text
     node scripts/obsidian-ctl.mjs dev:css selector="..." prop=...
     ```
   - If `$ARGUMENTS` requires seeding temporary test notes, mutate strictly
     inside `Test/` through a typed probe (`tests/obsidian/probes/*.ts`)
     following the Idiomatic Mutation Ladder — never `obsidian create content=...`
     or direct host `node:fs` writes — and trash temporary `Test/` fixtures via
     `app.fileManager.trashFile(...)` before finishing.
   - If no argument was given, take a general screenshot instead:
     ```bash
     node scripts/obsidian-ctl.mjs dev:screenshot path=screenshot.png
     ```
5. Report back what was verified (settle status, errors found and fixed,
   console output, probe/screenshot/DOM findings) rather than silently
   declaring success.
