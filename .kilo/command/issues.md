---
description: Read-only radar of open GitHub issues, Dependabot/CodeQL security alerts, active local issue state, and closed issues queued on main for the next release.
---

Inspect Rhizome's GitHub issue and security-alert radar without mutating repository files, Git state, or GitHub tickets.

Steps:

1. **Gather live GitHub and local status in parallel (read-only):**
   - Open GitHub issues:
     `gh issue list --state open --limit 100 --json number,title,labels,createdAt,updatedAt,author,url`
   - Closed issues queued on `main` for the next release:
     `gh issue list --state closed --label "status: next-release" --limit 100 --json number,title,closedAt,url`
   - Open Dependabot alerts:
     `gh api --paginate /repos/mlao-pdx/rhizome/dependabot/alerts --jq '[.[] | select(.state == "open") | {number, severity: .security_advisory.severity, scope: .dependency.scope, pkg: .dependency.package.name, summary: .security_advisory.summary}]'`
   - Open CodeQL code-scanning alerts:
     `gh api --paginate /repos/mlao-pdx/rhizome/code-scanning/alerts --jq '[.[] | select(.state == "open") | {number, severity: (.rule.security_severity_level // .rule.severity), rule: .rule.id, description: .rule.description, path: .most_recent_instance.location.path, line: .most_recent_instance.location.start_line}]'`
   - Current local state: check `.kilo/active-issue.json` (if present), `manifest.json` (`version`), and `git status --short -b`.

2. **Render a concise, scannable dashboard grouped in this order:**
   - **Active locally (`.kilo/active-issue.json` & git working tree):** Show any checked-out issue breadcrumb, current branch/ahead-behind status, and current published version (`v<manifest.version>`).
   - **Needs triage (`status: needs-triage`):** Open issues awaiting initial reproduction or principle review (`#number`, type label, age, title).
   - **Waiting on reporter (`status: needs-repro`):** Open issues waiting for a minimal `rhizome-sample` snippet, version info, or diagnostic log.
   - **Security alerts (Dependabot & CodeQL):** List any open Dependabot advisories (distinguishing `runtime` vs. `development` scope) and open CodeQL findings (`#alert`, severity, rule, `path:line`). Omit detailed tables when zero alerts are open and state `0 open`.
   - **In progress (`status: in-progress`):** Open issues marked active on GitHub.
   - **Accepted & open backlog (`bug` vs. `enhancement`):** Remaining open issues (`status: accepted` or unlabeled legacy issues), grouped into **Bugs** first and **Enhancements / Docs** second.
   - **Queued on `main` for next release (`status: next-release`):** Closed issues already resolved on `main` that have not yet shipped in a tagged SemVer release—useful for deciding whether enough changes have accumulated to run `/release`.

3. **Keep strictly read-only:** Do not edit labels, post comments, write files, or ask follow-up questions. Mention in one short line at the bottom that `/issue-work <number>` picks or triages an issue and `/issue-ship` syncs and closes a committed fix.
