---
description: Cut a SemVer release — inspect commit history since the last tag, synthesize user-facing release notes for CHANGELOG.md, README.md, and docs/user/ai-guide.md, and run npm run release to create the local release commit and annotated tag without pushing.
---

Cut a local SemVer release (or preview one when `$ARGUMENTS` or the user asks for `--dry-run`; pass `-- --promote-1.0.0` when graduating `0.y.z` to `1.0.0`).

Steps:

1. **Pre-flight and commit-range inspection:**
   - Verify the repository is on branch `main` (`git rev-parse --abbrev-ref HEAD`) and `git status --porcelain` is clean (unless the user asked only for a dry-run preview). If uncommitted changes exist, stop and ask the user how to proceed before cutting a release.
   - For non-dry-run releases, verify Obsidian desktop is open with the `obsidian-narradin` vault loaded (`node scripts/obsidian-ctl.mjs preflight`) and run `npm run test:obsidian` cleanly before proceeding (`package.json`'s `preversion` script intentionally keeps headless `npm test` so automated/CI workflows do not require a live GUI session). Do **not** run `npm run build` before or in parallel with `npm run test:obsidian`: `npm run test:obsidian` automatically builds a `__DEV__` `main.js` bundle (`devFlushAndSettle()` enabled) and reloads + settles `obsidian-narradin` in `beforeAll`, whereas `npm run build` overwrites `main.js` with a production (`__DEV__: false`) bundle and is already executed inside Step 3's `preversion` gate. If Obsidian is closed or any live BDD scenario fails, stop and resolve before cutting the release.
   - Run `npm run release:dry-run` (or `npm run release:dry-run -- --promote-1.0.0` when promoting to `1.0.0`) to inspect the current version, resolved `Base tag`, computed `Next version`, and raw Conventional-Commit breakdown.
   - Inspect the full commit subjects and bodies across the release range (`git log <base-tag>..HEAD` when a prior SemVer tag exists, or `git log HEAD` for the initial release) so multi-commit arcs and `BREAKING CHANGE:` footers are understood in context.
   - Check closed GitHub issues queued for this release (`gh issue list --state closed --label "status: next-release" --limit 100 --json number,title`) so every user-reported fix or enhancement on `main` is accounted for in `.release-notes.md` (citing `(#<number>)` at the end of the corresponding bullet when helpful).
   - Run `npm run check:health` (once `Chunk 4.1r1` lands), `npm run check:knip` (once `Chunk 5.6r` lands), and review `<base-tag>..HEAD` against the 8-point rubric in `.kilo/command/audit-architecture.md` (`docs/spec/Architecture and Code Health Specification.md` §5). If any **Must-Fix Blocker** (hexagonal boundary, lifecycle/unload leak, Pass-1 AST mutability, unbounded hot-path cache, multi-step Undo break, dead exports/unlisted deps, CSS theme violation, or user-facing internal jargon) is present, stop and resolve it before cutting a `0.y.z` Community Directory stabilization release or `1.0.0` release.

2. **Author `.release-notes.md` at the repository root:**
   - Write `.release-notes.md` (gitignored staging file) following the strict grammar enforced by `scripts/release-notes.mjs`:
     - **Opening summary paragraph (required):** Exactly one concise paragraph of plain Markdown prose (no `#` headings, no bullet/numbered lists, no `>` blockquotes, and no blank-line paragraph splits) summarizing the release's headline capabilities or improvements for Obsidian users. Keep it crisp (1–3 sentences): this exact paragraph is stamped both at the top of `CHANGELOG.md`'s `## [<nextVersion>] - YYYY-MM-DD` entry and inside `README.md`'s `<!-- release-summary:start -->` / `<!-- release-summary:end -->` callout.
     - **Categorized sections (0–4 optional `###` headings, in canonical order, omitting empty sections):**
       1. `### Breaking changes`
       2. `### Features`
       3. `### Fixes`
       4. `### Performance improvements`
   - Apply these editorial rules when synthesizing bullets:
     - **Write for Obsidian plugin users, not internal module boundaries:** Describe vault, note, property, query, template, and settings behavior clearly without internal file/port jargon unless directly user-facing. Follow the UX copy rules in the `obsidian-plugin-patterns` skill (sentence case, **bold** for literal UI labels, **Settings → ...** arrow notation).
     - **Coalesce arcs and drop in-window churn:** Merge multi-commit feature/fix arcs into a single clear bullet. Do **not** list an item under `### Breaking changes` if the underlying syntax, setting, or capability was introduced _after_ `Base tag` and never shipped in a prior release.
     - **Filter internal-only commits:** Omit `test:`, `ci:`, `docs(spec):`, refactorings, and dev-tooling chores unless they have user-visible impact (such as production dependency security fixes or minimum Obsidian version changes).
   - Run `npm run release:dry-run` (with `-- --promote-1.0.0` if applicable) to verify `.release-notes.md`, `README.md`'s `<!-- release-summary:* -->` markers, and `docs/user/ai-guide.md`'s `<!-- ai-guide-release:* -->` markers pass validation and inspect the rendered `README.md` callout, `CHANGELOG.md` entry, and `ai-guide.md` version/Duck.ai link preview.
   - If the user requested a dry-run only, show the preview, ask whether to keep or remove `.release-notes.md`, and stop here.

3. **Execute the local release (`npm run release`):**
   - Confirm Step 1's live `npm run test:obsidian` suite already passed, then explain briefly to the user that `npm run release` will run the headless `preversion` verification suite (`build`, `lint`, `check:health`, `check:knip` once `5.6r` lands, `check:licenses`, `test` including `tests/unit/user-docs.test.ts`, `audit:bundle`), update `package.json`, `manifest.json`, `versions.json`, `CHANGELOG.md`, `README.md`, and `docs/user/ai-guide.md`, create the local `chore(release): <nextVersion>` commit and `<nextVersion>` annotated git tag, and in `postversion` remove `.release-notes.md` while restoring the local `__DEV__` `main.js` bundle (and reloading `obsidian-narradin` when open).
   - Run `npm run release` (or `npm run release -- --promote-1.0.0`).
   - If `preversion` fails on any quality gate, `.release-notes.md` remains intact on disk — fix or report the failing check without discarding the authored notes.

4. **Handoff (never push automatically):**
   - Do **not** run `git push` unless the user explicitly instructs you to push.
   - Summarize the completed local release: the bumped `<nextVersion>`, the updated `README.md` release-summary callout, the stamped `docs/user/ai-guide.md` release block, and the new `CHANGELOG.md` entry.
   - Remind the user to:
     1. Ensure the one-time GitHub repository settings **Settings → Pages → Build and deployment → Source: GitHub Actions** and **Settings → Environments → github-pages → Deployment branches and tags → Add deployment branch or tag rule (Ref type: Tag, Name pattern: `*.*.*`)** are enabled (needed once before the first tag-triggered Pages deploy).
     2. Click **Sync Changes** in VS Code (which pushes the tag automatically via `.vscode/settings.json`'s `git.followTagsWhenSync: true`) or run `git push origin main --follow-tags`.
     3. Review and publish the `--draft` GitHub Release once `.github/workflows/release.yml` finishes building and attesting `main.js`, `manifest.json`, and `styles.css` — publishing the release automatically triggers `.github/workflows/docs.yml` to build Zensical from `refs/tags/<nextVersion>` and deploy `https://mlao-pdx.github.io/rhizome/`.
     4. If any closed issues carried the `status: next-release` label in Step 1, clear that label once the GitHub Release is published (`gh issue edit <N> --remove-label "status: next-release"`, optionally commenting `Shipped in v<nextVersion>.`).
