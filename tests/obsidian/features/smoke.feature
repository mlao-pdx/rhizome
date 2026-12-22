@smoke
Feature: Baseline live-Obsidian rendering and reactive updates
  Background:
    Given the following notes exist:
      | path                        | bddSuite | status | priority | body                       |
      | Test/projects/alpha.md      | smoke    | active | 1        | Alpha roadmap summary      |
      | Test/projects/beta.md       | smoke    | active | 2        | Beta delivery milestone    |
      | Test/archive/legacy-plan.md | smoke    | active | 3        | Legacy archived initiative |

  Rule: Reactive rhizome codeblocks render vault queries and react to live changes
    Background:
      Given a note "Test/dashboard.md" with content:
        """markdown
        ---
        title: Smoke Dashboard
        ---

        # Active Smoke Notes

        ```rhizome
        {%- query active -%}
          .bddSuite == "smoke" and .status == "active"
        {%- endquery -%}
        {%- assign (query.active | sort: file.basename) as ordered -%}
        {% for item in ordered %}- {{ item.file.basename }} ({{ item.properties.priority }})
        {% endfor %}
        ```
        """

    Scenario: Codeblock renders matched notes and reacts to frontmatter and folder exclusion changes
      When I open "Test/dashboard.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should list:
        | item            |
        | alpha (1)       |
        | beta (2)        |
        | legacy-plan (3) |
      When I set frontmatter "status" to "completed" on "Test/projects/beta.md"
      Then the rendered Rhizome block should list:
        | item            |
        | alpha (1)       |
        | legacy-plan (3) |
      When excluded folders include "Test/archive"
      Then the rendered Rhizome block should list:
        | item      |
        | alpha (1) |

    Scenario: Codeblock renders isolated partials from a Test Rhizome folder without touching author templates
      Given the Rhizome folder is set to "Test/_rhizome"
      And a partial "project-row" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        [{{ note.properties.status | upper }}] {{ note.file.basename }}
        ```
        """
      And a note "Test/partial-host.md" with content:
        """markdown
        # Partial Host

        ```rhizome
        {%- query items -%}
          .bddSuite == "smoke" and file.parent == "Test/projects"
        {%- endquery -%}
        {%- assign (query.items | sort: file.basename) as ordered -%}
        {% for item in ordered %}- {% render 'project-row', item as note %}
        {% endfor %}
        ```
        """
      When I open "Test/partial-host.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should list:
        | item           |
        | [ACTIVE] alpha |
        | [ACTIVE] beta  |

  Rule: Host-resolved inline expressions render in Reading mode and Live Preview
    Scenario Outline: Inline expressions evaluate host frontmatter and react to updates in <mode> mode
      Given a note "Test/inline-host.md" with content:
        """markdown
        ---
        phase: <initial_phase>
        owner: Ada
        ---

        # Inline Host

        Current phase: `◊ this.properties.phase | upper`

        Lead: `◊ this.properties.owner`
        """
      When I open "Test/inline-host.md" in "<mode>" mode
      Then no raw inline expression syntax should leak in the view
      And the rendered inline expressions should be:
        | value              |
        | <expected_initial> |
        | Ada                |
      When I set frontmatter "phase" to "<updated_phase>" on "Test/inline-host.md"
      Then no raw inline expression syntax should leak in the view
      And the rendered inline expressions should be:
        | value              |
        | <expected_updated> |
        | Ada                |

      Examples:
        | mode         | initial_phase | expected_initial | updated_phase | expected_updated |
        | Reading      | draft         | DRAFT            | shipped       | SHIPPED          |
        | Live Preview | staging       | STAGING          | verified      | VERIFIED         |

  Rule: Rung 1 focus-free CDP input, Live Preview CM6 inspection, and sample workbench interactions
    Scenario: Focus-free CDP typing triggers and dismisses RhizomeInlineSuggest while cursor transitions toggle Live Preview widgets
      Given a note "Test/rung1-inline.md" with content:
        """markdown
        ---
        phase: live
        ---

        # Rung 1 Inline

        Status: `◊ this.properties.phase | upper`

        Draft line: 
        """
      When I open "Test/rung1-inline.md" in "Live Preview" mode
      Then Live Preview should mount 1 inline expression widget
      And the rendered inline expression should show "LIVE"
      When I place the cursor at line 6 column 12
      Then Live Preview should mount 0 inline expression widgets
      And Live Preview should reveal raw inline expression "◊ this.properties.phase | upper"
      When I place the cursor at line 8 column 12
      Then Live Preview should mount 1 inline expression widget
      When I type "`lo" in the active editor
      Then the inline suggestion popup should be open
      When I press "Escape"
      Then the inline suggestion popup should be closed

    Scenario: CM6 lint diagnostics report invalid syntax and Rung 1 click toggles sample workbench explain callouts in Live Preview
      Given a note "Test/rung1-workbench.md" with content:
        """markdown
        # Rung 1 Workbench

        ```rhizome-sample
        {%- query items -%}
          .bddSuite == "smoke" and file.parent == "Test/projects"
        {%- endquery -%}
        {% for item in query.items %}- {{ item.file.basename }}
        {% endfor %}
        ```

        Broken inline: `◊ |`
        """
      When I open "Test/rung1-workbench.md" in "Live Preview" mode
      Then the editor should report a Rhizome lint error with code "TEMPLATE_SYNTAX_ERROR"
      And the sample workbench summary should contain "1 query"
      And the sample workbench explain callout "Template Walkthrough" should be collapsed
      When I hover explain callout "Template Walkthrough" in the sample workbench
      And I click explain callout "Template Walkthrough" in the sample workbench
      Then the sample workbench explain callout "Template Walkthrough" should be expanded
