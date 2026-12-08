Feature: Chunk 2.2c opening-fence from host pinning across codeblocks, sample workbench, and template insertion

  Background:
    Given the Rhizome folder is set to "Test/_rhizome"

  Rule: Opening-fence from "<path>" isolates sibling blocks in one note and reacts live to modify, rename, create, and trash
    Scenario: Two identical-body blocks with distinct from fences render independent hosts and track pinned-note lifecycle transitions
      Given a note "Test/from/alpha.md" with content:
        """markdown
        ---
        bddSuite: from-live
        owner: Ada
        tags:
          - focus-alpha
        ---

        Alpha project body.
        """
      And a note "Test/from/bravo.md" with content:
        """markdown
        ---
        bddSuite: from-live
        owner: Grace
        tags:
          - focus-bravo
        ---

        Bravo project body.
        """
      And a note "Test/from/task-a.md" with content:
        """markdown
        ---
        bddSuite: from-live
        kind: task
        tags:
          - focus-alpha
        ---

        Alpha task.
        """
      And a note "Test/from/dashboard.md" with content:
        """markdown
        ---
        owner: DashboardHost
        ---

        # Multi-Pin Dashboard

        ```rhizome from "Test/from/alpha"
        {%- query tasks -%}.bddSuite == "from-live" and .kind == "task" and tags == this.tags{%- endquery -%}
        - host={{ this.file.basename | default: "MISSING" }}
        - owner={{ this.properties.owner | default: "NONE" }}
        - tasks={{ query.tasks | map: file.basename | join: "," }}
        ```

        ```rhizome from 'Test/from/bravo.md'
        {%- query tasks -%}.bddSuite == "from-live" and .kind == "task" and tags == this.tags{%- endquery -%}
        - host={{ this.file.basename | default: "MISSING" }}
        - owner={{ this.properties.owner | default: "NONE" }}
        - tasks={{ query.tasks | map: file.basename | join: "," }}
        ```
        """
      When I open "Test/from/dashboard.md" in "Live Preview" mode
      Then the editor should have no Rhizome lint diagnostics
      And the rendered Rhizome block at index 0 should list:
        | item         |
        | host=alpha   |
        | owner=Ada    |
        | tasks=task-a |
      And the rendered Rhizome block at index 1 should list:
        | item        |
        | host=bravo  |
        | owner=Grace |
        | tasks=      |
      When I set frontmatter "owner" to "Linus" on "Test/from/alpha.md"
      Then the rendered Rhizome block at index 0 should list:
        | item         |
        | host=alpha   |
        | owner=Linus  |
        | tasks=task-a |
      When I rename "Test/from/alpha.md" to "Test/from/alpha-archived.md"
      Then the rendered Rhizome block at index 0 should list:
        | item         |
        | host=MISSING |
        | owner=NONE   |
        | tasks=       |
      When I rename "Test/from/alpha-archived.md" to "Test/from/alpha.md"
      Then the rendered Rhizome block at index 0 should list:
        | item         |
        | host=alpha   |
        | owner=Linus  |
        | tasks=task-a |
      When I move "Test/from/bravo.md" to trash
      Then the rendered Rhizome block at index 1 should list:
        | item         |
        | host=MISSING |
        | owner=NONE   |
        | tasks=       |

  Rule: Sample workbench displays From pill, overrides simulated newNote preview in templatesFolder, and warns when pinned host is missing
    Scenario: Workbench in templatesFolder with from "<path>" shows From pill instead of Target pill and clears Missing Pinned Host warning when created
      Given a template "Pinned Preview" in "Test/_rhizome" with content:
        """markdown
        # Pinned Template Preview

        ```rhizome-sample from "Test/from/seed-note"
        - file={{ this.file.path | default: "NULL_FILE" }}
        - stage={{ this.properties.stage | default: "EMPTY" }}
        ```
        """
      When I open "Test/_rhizome/templates/Pinned Preview.md" in "Reading" mode
      Then the sample workbench from pill should be "From: Test/from/seed-note.md"
      And the sample workbench should have no target pill
      And the sample workbench preview should list:
        | item           |
        | file=NULL_FILE |
        | stage=EMPTY    |
      And the sample workbench explain callout "Template Explain Plan" should contain "Missing Pinned Host"
      When a note "Test/from/seed-note.md" is created in the background with content:
        """markdown
        ---
        stage: hydrated
        ---

        Hydrated seed note.
        """
      Then the sample workbench preview should list:
        | item                           |
        | file=Test/from/seed-note.md    |
        | stage=hydrated                 |
      And the sample workbench explain callout "Template Explain Plan" should not contain "Missing Pinned Host"

  Rule: Insert-from-template honors per-block from "<path>" while invalid fence paths and from + {% target %} fail Pass 1
    Scenario: Insert from template pins individual block host while keeping sibling block on active note, and lint rejects invalid from or target combos
      Given a note "Test/from/pinned-source.md" with content:
        """markdown
        ---
        lead: Turing
        ---

        Pinned source note.
        """
      And a template "Mixed Host Snippet" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        ActiveHost={{ this.file.basename }} ({{ this.properties.lead }})
        ```

        ```rhizome from "Test/from/pinned-source"
        PinnedHost={{ this.file.basename }} ({{ this.properties.lead }})
        ```
        """
      And a note "Test/from/active-note.md" with content:
        """markdown
        ---
        lead: Lovelace
        ---

        # Active Insert Target

        
        """
      When I open "Test/from/active-note.md" in "Live Preview" mode
      And I place the cursor at line 7 column 0
      And I run command "rhizome:insert-from-template"
      And I choose template "Mixed Host Snippet" in the template picker
      Then no modal should be open
      And the active editor text should contain "ActiveHost=active-note (Lovelace)"
      And the active editor text should contain "PinnedHost=pinned-source (Turing)"
      When I replace the editor content of the active note with:
        """markdown
        # Fence Guard Check

        ```rhizome from "../escape"
        Bad traversal
        ```
        """
      Then the editor should report a Rhizome lint error with code "TEMPLATE_SYNTAX_ERROR"
      And the rendered Rhizome block should show an error callout
      When I replace the editor content of the active note with:
        """markdown
        # Fence Guard Check

        ```rhizome from "Test/from/pinned-source"
        {% target "Test/from/illegal-combo.md" %}
        Body
        ```
        """
      Then the editor should report a Rhizome lint error with code "TEMPLATE_SYNTAX_ERROR"
      And the rendered Rhizome block should show an error callout
