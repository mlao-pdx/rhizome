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
        {%- assign ordered = @query.active | sort: file.basename -%}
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
        [{{ note.properties.status | upper }}] {{ note.file.basename }}
        """
      And a note "Test/partial-host.md" with content:
        """markdown
        # Partial Host

        ```rhizome
        {%- query items -%}
          .bddSuite == "smoke" and file.parent == "Test/projects"
        {%- endquery -%}
        {%- assign ordered = @query.items | sort: file.basename -%}
        {% for item in ordered %}- {% render 'project-row', note: item %}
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

        Current phase: `◊ @this.properties.phase | upper`

        Lead: `◊ @this.properties.owner`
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
