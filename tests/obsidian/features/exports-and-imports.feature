Feature: Cross-codeblock and cross-note exports & imports — {% export %}, {% import %}, @import.*, single-owner clashes, cycles, CRN diamond | drivers, and rhizome.* quick-fixes

  Background:
    Given the Rhizome folder is set to "Test/_rhizome"
    And test property "bddDue" has vault type "date"
    And test property "bddPoints" has vault type "number"
    And a note "Test/exp55c/milestone-alpha.md" with content:
      """markdown
      ---
      bddSuite: exp55c
      bddDue: 2027-02-20
      bddPoints: 8
      ---
      # Milestone Alpha
      """
    And a note "Test/exp55c/milestone-beta.md" with content:
      """markdown
      ---
      bddSuite: exp55c
      bddDue: 2027-05-10
      bddPoints: 20
      ---
      # Milestone Beta
      """

  Rule: Unopened background producers hydrate headless exports across codeblocks, inline spans, queries, and diamond CRN | drivers
    Scenario Outline: Unopened background exports, diamond uncertain ranges, and live edits propagate cleanly in <mode> mode
      Given a note "Test/exp55c/assumptions.md" with content:
        """markdown
        # Assumptions

        ```rhizome
        {%- export 2027-03-15 as project.cutoff -%}
        {%- export ~10d, 20d, 40d~ as shared.pace -%}
        ```
        """
      And a note "Test/exp55c/backend.md" with content:
        """markdown
        # Backend

        ```rhizome
        {%- export (@import.shared.pace + ~1d, 3d~) as backend.effort -%}
        ```
        """
      And a note "Test/exp55c/frontend.md" with content:
        """markdown
        # Frontend

        ```rhizome
        {%- export (@import.shared.pace + ~2d, 4d~) as frontend.effort -%}
        ```
        """
      And a note "Test/exp55c/dashboard.md" with content:
        """markdown
        # Release Dashboard

        Cutoff inline: `◊ @import.project.cutoff | date: "YYYY-MM-DD"`

        ```rhizome
        {%- import project.cutoff as deadline -%}
        {%- query due_items -%}
          .bddSuite == "exp55c" and .bddDue <= @import.project.cutoff
        {%- endquery -%}
        - deadline={{ deadline | date: "YYYY-MM-DD" }}
        - matched={{ query.due_items | size }}

        {{ (@import.backend.effort + @import.frontend.effort) | drivers: top: 3 }}
        ```
        """
      When I open "Test/exp55c/dashboard.md" in "<mode>" mode
      Then the rendered Rhizome block should have no error callouts
      And no raw inline expression syntax should leak in the view
      And the rendered inline expression should show "2027-03-15"
      And the rendered Rhizome block should contain "deadline=2027-03-15"
      And the rendered Rhizome block should contain "matched=1"
      And the view should render 1 uncertain drivers card
      And the rendered Rhizome block should contain "shared.pace"
      When the note "Test/exp55c/assumptions.md" is updated in the background to:
        """markdown
        # Assumptions

        ```rhizome
        {%- export 2027-06-01 as project.cutoff -%}
        {%- export ~10d, 20d, 40d~ as shared.pace -%}
        ```
        """
      Then the rendered inline expression should show "2027-06-01"
      And the rendered Rhizome block should contain "deadline=2027-06-01"
      And the rendered Rhizome block should contain "matched=2"
      When I rename "Test/exp55c/assumptions.md" to "Test/exp55c/core-assumptions.md"
      And I click the uncertain driver link for "Test/exp55c/core-assumptions"
      Then the active workspace note should be "Test/exp55c/core-assumptions.md"

      Examples:
        | mode         |
        | Reading      |
        | Live Preview |

  Rule: Cross-note clashes and import cycles evaluate to INVALID (never null) and recover when resolved
    Scenario: Multi-owner export clash marks @import.* invalid in consumers, warns in CM6 lint, and recovers on trash
      Given a note "Test/exp55c/owner-one.md" with content:
        """markdown
        # Owner One

        ```rhizome
        {%- export 15 as budget.cap -%}
        {%- export 5 as budget.healthy -%}
        ```
        """
      And a note "Test/exp55c/owner-two.md" with content:
        """markdown
        # Owner Two

        ```rhizome
        {%- export 99 as budget.cap -%}
        ```
        """
      And a note "Test/exp55c/clash-consumer.md" with content:
        """markdown
        # Clash Consumer

        ```rhizome
        {%- import budget -%}
        {%- query under_cap -%}
          .bddSuite == "exp55c" and .bddPoints <=? @import.budget.cap
        {%- endquery -%}
        - healthy={{ budget.healthy }}
        - capInvalid={{ budget.cap is invalid }}
        - capNull={{ budget.cap is null }}
        - underCapCount={{ query.under_cap | size }}
        ```
        """
      When I open "Test/exp55c/owner-two.md" in "Live Preview" mode
      Then the editor should report a Rhizome lint warning with code "EXPORT_CONFLICT_WARNING"
      When I open "Test/exp55c/clash-consumer.md" in "Reading" mode
      Then the rendered Rhizome block should contain "healthy=5"
      And the rendered Rhizome block should contain "capInvalid=true"
      And the rendered Rhizome block should contain "capNull=false"
      And the rendered Rhizome block should contain "underCapCount=0"
      When I move "Test/exp55c/owner-two.md" to trash
      Then the rendered Rhizome block should contain "capInvalid=false"
      And the rendered Rhizome block should contain "underCapCount=1"

  Rule: Reserved rhizome.* typos offer 1-click CM6 quick-fixes and rhizome-sample previews exports locally
    Scenario: Applying a 1-click Change to quick-fix repairs a mistyped rhizome.* system export path
      Given a note "Test/exp55c/typo-note.md" with content:
        """markdown
        # System Typo

        ```rhizome
        {% export ["Mon", "Tue", "Wed", "Thu", "Fri"] as rhizome.calender.workdays %}
        ```
        """
      When I open "Test/exp55c/typo-note.md" in "Source" mode
      Then the editor should report a Rhizome lint error with code "TEMPLATE_SYNTAX_ERROR"
      And the editor should report a Rhizome lint quick-fix "Change to 'rhizome.calendar.workdays'"
      When I hover the active lint underline
      And I click the lint quick-fix "Change to 'rhizome.calendar.workdays'"
      Then the active editor text should contain "as rhizome.calendar.workdays %}"
      And the editor should have no Rhizome lint diagnostics

    Scenario: rhizome-sample previews local exports, flags unresolved imports, and displays Sharing Values Across Codeblocks & Notes
      Given a note "Test/exp55c/sample-export.md" with content:
        """markdown
        # Sample Export Workbench

        ```rhizome-sample
        {%- export 42 as sample.localOnly -%}
        {%- import missing.upstream as goal -%}
        Goal: {{ goal | default: "pending" }}
        ```
        """
      When I open "Test/exp55c/sample-export.md" in "Reading" mode
      Then the sample workbench explain callout "Template Walkthrough" should contain "sample.localOnly"
      And the sample workbench explain callout "Template Walkthrough" should contain "missing.upstream"
      And the sample workbench explain callout "Concepts Reference" should contain "Sharing Values Across Codeblocks & Notes"
