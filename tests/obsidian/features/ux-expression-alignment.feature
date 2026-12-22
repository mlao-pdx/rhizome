Feature: UX polish & expression alignment — pure-ASCII Rhizome default folder, set/interval operators, nullable ? guards, and one-time table pipe escaping

  Rule: The Rhizome folder setting advertises pure-ASCII "Rhizome" as its default while honoring custom Test folders
    Scenario: Rhizome folder setting shows pure-ASCII "Rhizome" placeholder, validates blank "/", and saves "Test/_rhizome"
      When I open the Rhizome settings tab
      Then the Rhizome folder setting placeholder should be "Rhizome"
      When I enter " / " in the Rhizome folder setting UI
      Then the Rhizome folder setting should show a validation error
      When I enter "Test/_rhizome" in the Rhizome folder setting UI
      Then the saved Rhizome folder should be "Test/_rhizome"
      And I close the Settings modal

  Rule: Unified {==, in, contains, overlaps}, [...] sets, a..b ranges, and nullable ? operators evaluate identically across Query and Liquid
    Scenario: Live Preview and Reading render identical set, range, overlap, and nullable ? query vs where results and react to vault edits
      Given a note "Test/ux54a/alpha.md" with content:
        """markdown
        ---
        bddSuite: ux54a
        tags: [project, q4]
        status: active
        priority: 2
        window: 2026-10-15..2026-10-25
        ---
        """
      And a note "Test/ux54a/zephyr.md" with content:
        """markdown
        ---
        bddSuite: ux54a
        tags: [project, q4]
        ---
        """
      And a note "Test/ux54a/invalid-prio.md" with content:
        """markdown
        ---
        bddSuite: ux54a
        tags: [project, q4]
        status: active
        priority: TBD
        ---
        """
      And a note "Test/ux54a/archived.md" with content:
        """markdown
        ---
        bddSuite: ux54a
        tags: [project]
        status: archived
        priority: 5
        ---
        """
      And a note "Test/ux54a/dashboard.md" with content:
        """markdown
        # UX 5.4a Dashboard

        ```rhizome
        {%- query all_suite -%}
          .bddSuite == "ux54a"
        {%- endquery -%}
        {%- query picked -%}
          .bddSuite == "ux54a"
          and tags contains ["project", "q4"]
          and .status ?in ["active", "review"]
          and .priority ?in 1..3
        {%- endquery -%}
        {%- assign (query.all_suite | where: (tags contains ["project", "q4"] and .status ?in ["active", "review"] and .priority ?in 1..3) | sort: file.basename) as w_picked -%}
        {%- assign (query.picked | sort: file.basename) as q_picked -%}
        - q={{ q_picked | map: file.basename | join: "," }}
        - w={{ w_picked | map: file.basename | join: "," }}
        - range_for={% for n in 1..3 %}{{ n }}{% endfor %}
        ```
        """
      When I open "Test/ux54a/dashboard.md" in "Live Preview" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should list:
        | item         |
        | q=alpha,zephyr |
        | w=alpha,zephyr |
        | range_for=123 |
      When I switch the active note to "Reading" mode
      Then the rendered Rhizome block should list:
        | item         |
        | q=alpha,zephyr |
        | w=alpha,zephyr |
        | range_for=123 |
      When I set numeric frontmatter "priority" to 2 on "Test/ux54a/invalid-prio.md"
      Then the rendered Rhizome block should list:
        | item                      |
        | q=alpha,invalid-prio,zephyr |
        | w=alpha,invalid-prio,zephyr |
        | range_for=123             |

  Rule: CM6 editor lints flag unspaced + / -, grain-mismatch ==, and redundant / contradictory ? guards
    Scenario: Editor reports SYNTAX_ERROR on @today+7d and WARN_GRAIN_MISMATCH_EQ / WARN_CONTRADICTORY_NULL_CHECK before clearing cleanly
      Given a note "Test/ux54a/lints.md" with content:
        """markdown
        # UX 5.4a Lints

        ```rhizome
        {% query q %}
          .due <= @today+7d
        {% endquery %}
        ```
        """
      When I open "Test/ux54a/lints.md" in "Live Preview" mode
      Then the editor should report a Rhizome lint error with code "SYNTAX_ERROR"
      When I replace the editor content of the active note with:
        """markdown
        # UX 5.4a Lints

        ```rhizome
        {% query q %}
          file.created == @today and .due is not null and .due ?<= (@today + 7d)
        {% endquery %}
        ```
        """
      Then the editor should report a Rhizome lint warning with code "WARN_GRAIN_MISMATCH_EQ"
      And the editor should report a Rhizome lint warning with code "WARN_CONTRADICTORY_NULL_CHECK"
      When I replace the editor content of the active note with:
        """markdown
        # UX 5.4a Lints

        ```rhizome
        {% query q %}
          file.created in @today and .due ?<= (@today + 7d)
        {% endquery %}
        - ok={{ (query.q | size) >= 0 }}
        ```
        """
      Then the editor should have no Rhizome lint diagnostics
      And the rendered Rhizome block should list:
        | item    |
        | ok=true |

  Rule: One-time template insertion automatically escapes unescaped | inside single-line `◊ ...` spans on GFM table rows and shifts {% cursor %} offsets
    Scenario: Insert from template escapes `◊ ... | ...` inside table cells, leaves `a | b` and {% raw %} untouched, and keeps {% cursor %} aligned
      Given the Rhizome folder is set to "Test/_rhizome"
      And a template "Table Pipe Escape" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        | Live | Code | Raw | Edit |
        | --- | --- | --- | --- |
        | `◊ @vault | upper` | `a | b` | {% raw %}`◊ x | upper`{% endraw %} | {% cursor "ready" %} |
        ```
        """
      And a note "Test/ux54a/table-target.md" with content:
        """markdown
        # Table Target

        """
      When I open "Test/ux54a/table-target.md" in "Live Preview" mode
      And I place the cursor at line 1 column 0
      And I run command "rhizome:insert-from-template"
      And I choose template "Table Pipe Escape" in the template picker
      Then no modal should be open
      And the active editor text should contain "`◊ @vault \| upper`"
      And the active editor text should contain "| `a | b` | `◊ x | upper` |"
      And the active editor should have selected texts:
        | value |
        | ready |
