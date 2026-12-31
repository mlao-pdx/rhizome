---
description: List or select an open GitHub issue, triage it against Rhizome's design and language principles, implement the fix/feature on main with Selective TDD, and stop cleanly for manual commit.
---

Pick up or triage a GitHub issue (`$ARGUMENTS` may provide an issue number such as `13` or `#13`, or be empty to pick interactively) and carry an accepted issue through verification up to the manual commit handoff.

Steps:

1. **Select the target issue:**
   - Verify the repository is on branch `main` (`git rev-parse --abbrev-ref HEAD`). Check `git status --porcelain`; if unrelated uncommitted edits exist, surface them and ask via `question` before mixing changes.
   - If `$ARGUMENTS` specifies an issue number (`13` or `#13`), use that number.
   - Otherwise, run `gh issue list --state open --limit 50 --json number,title,labels,createdAt,author` and present a concise overview (highlighting `status: needs-triage` and `bug` items first), then use the `question` tool so the user can choose which issue to triage or implement.

2. **Inspect and triage against Rhizome's principles:**
   - Run `gh issue view <N> --comments` to read the full description, platform/version metadata, `rhizome-sample` snippet, attached diagnostic logs, and prior comments.
   - **For `enhancement` / feature proposals:** Evaluate explicitly against `docs/principles.md` (especially _Vault is truth_, _Embrace chaos_, and _Language over configuration_) and `docs/language-principles.md` (_Select vs. Shape_ and [The Six-Question Test](docs/language-principles.md#the-six-question-test)).
   - **For `bug` reports:** Check whether the reproduction is clear or whether four-valued missing/invalid semantics explain the behavior, and diagnose to the architectural root cause (`docs/principles.md` #8) before proposing edits.
   - Present a crisp triage assessment (`Implement now`, `Park as accepted backlog`, `Ask reporter for reproduction (status: needs-repro)`, or `Close politely as out-of-scope / duplicate / invalid`).
   - If the issue is untriaged, ambiguous, or out-of-scope, confirm the chosen action with the user via `question`:
     - **Out-of-scope / duplicate / invalid:** Draft a polite, respectful explanation grounded in Rhizome's principles (never blunt or dismissive), confirm with the user, then apply the resolution label (`out-of-scope`, `duplicate`, or `invalid`), remove `status: needs-triage`, post the message safely via `gh issue comment <N> --body-file - <<'EOF' ... EOF` (never double-quoted `--comment "..."`), and run `gh issue close <N> --reason "not planned"`. Stop here.
     - **Needs reproduction / clarification:** Draft the follow-up question (e.g., asking for a minimal `rhizome-sample` block or a redacted `<Rhizome folder>/logs/` segment), confirm with the user, post safely via `gh issue comment <N> --body-file - <<'EOF' ... EOF` (never double-quoted `--body "..."`), and run `gh issue edit <N> --add-label "status: needs-repro" --remove-label "status: needs-triage"`. Stop here.
     - **Park as accepted:** Run `gh issue edit <N> --add-label "status: accepted" --remove-label "status: needs-triage,status: needs-repro"` and stop here.

3. **Mark active and record local breadcrumb (`Implement now`):**
   - Update GitHub labels:
     `gh issue edit <N> --add-label "status: in-progress" --remove-label "status: needs-triage,status: needs-repro,status: accepted"`
   - Write `.kilo/active-issue.json` (gitignored under `.kilo/*`) with:
     ```json
     {
       "number": <N>,
       "title": "<issue title>",
       "kind": "<fix|feat|docs>",
       "url": "<issue url>",
       "startedAt": "<ISO timestamp>"
     }
     ```
     so `/issue-ship` automatically knows which issue is active after your manual commit.

4. **Implement via Selective Contract & Conformance TDD (`selective-tdd` skill):**
   - Load the `selective-tdd` skill (and `user-documentation` / `obsidian-plugin-patterns` if user docs or Obsidian UI surfaces are touched).
   - For bug fixes and `@core` / `@ports` / stateful-adapter enhancements: write the failing reproduction or conformance test first (`RED`) in the appropriate `*.test.ts` file (referencing `#<N>` in the test description where helpful), run `npx vitest run <test-file>` to verify it fails for the expected reason, then implement the root-cause solution (`GREEN`) without stacking ad-hoc flags.
   - Update end-user documentation (`docs/user/**`) if user-visible behavior, syntax, commands, or settings changed.
   - Run `npm run verify:push` (`format:check`, `typecheck`, `check:health`, `check:knip`, `lint`, `test`). When Obsidian UI, CodeMirror 6, or end-to-end workflows are affected and Obsidian is open (`node scripts/obsidian-ctl.mjs preflight`), run targeted `npm run test:obsidian -- -t "..."` scenarios as well.

5. **Stop at the manual commit boundary (never commit):**
   - Per `AGENTS.md`, do **not** run `git add` or `git commit`.
   - Present a clean handoff summary containing:
     1. Root cause / design summary and verified test results.
     2. A copy-pasteable Conventional Commit message using `Refs #<N>` (not `Fixes #<N>`, so `git push` links the commit on the issue timeline while leaving structured closure, release-expectation commentary, and `status: next-release` labeling to `/issue-ship`), for example:
        ```text
        fix(scope): concise imperative summary (#<N>)

        Optional 1-2 sentence explanation of why.

        Refs #<N>
        ```
     3. Reminder: commit interactively in VS Code / Git, then run `/issue-ship` to sync `main` with `origin` and close `#<N>` with the next-release note.
