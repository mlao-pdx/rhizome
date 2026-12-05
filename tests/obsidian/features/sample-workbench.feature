Feature: Sample workbench preview regions, Extended Explain Plan, and Live Preview callout fold guard

  Rule: Two-region rhizome-sample workbench renders previews, empty/error notices, and simulated new-note pills
    Scenario: Workbench renders Sample preview items in Reading and Live Preview plus empty and syntax-error notices
      Given the following notes exist:
        | path                   | bddSuite  | body          |
        | Test/wb/item-alpha.md  | workbench | Alpha body    |
        | Test/wb/item-bravo.md  | workbench | Bravo body    |
      And a note "Test/wb/preview-modes.md" with content:
        """markdown
        # Workbench Modes

        ```rhizome-sample
        {%- query items -%}
          .bddSuite == "workbench"
        {%- endquery -%}
        {%- assign ordered = @query.items | sort: file.basename -%}
        {% for item in ordered %}- {{ item.file.basename }}
        {% endfor %}
        ```
        """
      When I open "Test/wb/preview-modes.md" in "Reading" mode
      Then the sample workbench summary should contain "1 query"
      And the sample workbench preview should list:
        | item       |
        | item-alpha |
        | item-bravo |
      When I switch the active note to "Live Preview" mode
      Then the sample workbench summary should contain "all 2 records"
      And the sample workbench preview should list:
        | item       |
        | item-alpha |
        | item-bravo |
      When I replace the editor content of the active note with:
        """markdown
        # Workbench Modes

        ```rhizome-sample
        {%- assign hidden = "quiet" -%}
        ```
        """
      Then the sample workbench empty notice should contain "0 characters"
      When I replace the editor content of the active note with:
        """markdown
        # Workbench Modes

        ```rhizome-sample
        {% if broken %}
        ```
        """
      Then the sample workbench summary should contain "template syntax error"
      And the sample workbench empty notice should contain "Preview skipped due to a template syntax error"

    Scenario: Workbench inside the templates folder previews simulated Target and Tab pills and staged YAML without writing files
      Given the Rhizome folder is set to "Test/_rhizome"
      And a template "Project Kickoff" in "Test/_rhizome" with content:
        """markdown
        # Kickoff Template

        ```rhizome-sample active
        {%- target "Test/wb/generated-kickoff.md" -%}
        {%- frontmatter "planned" as status, "Ada" as owner -%}
        - Simulated body item
        ```
        """
      When I open "Test/_rhizome/templates/Project Kickoff.md" in "Reading" mode
      Then the sample workbench summary should contain "simulated new note"
      And the sample workbench target pill should be "Target: Test/wb/generated-kickoff.md"
      And the sample workbench tab pill should be "Tab: active"
      And the sample workbench preview should list:
        | item                |
        | Simulated body item |
      And the note "Test/wb/generated-kickoff.md" should not exist on disk

  Rule: Extended Explain Plan callouts report query waves, live property coercion warnings, and concepts
    Scenario: Multi-wave query DAG and vault property coercion diagnostics update live inside Explain Plan callouts
      Given test property "bddEstimate" has vault type "number"
      And the following notes exist:
        | path                  | bddSuite   | kind | bddEstimate  | body                            |
        | Test/wb/epic-one.md   | wb-explain | epic | 8            | Epic anchor                     |
        | Test/wb/story-good.md | wb-explain | task | 5            | Links [[Test/wb/epic-one]]      |
        | Test/wb/story-bad.md  | wb-explain | task | not-a-number | Links [[Test/wb/epic-one]]      |
      And a note "Test/wb/explain-host.md" with content:
        """markdown
        # Explain Host

        ```rhizome-sample
        {%- query epics -%}
          .bddSuite == "wb-explain" and .kind == "epic"
        {%- endquery -%}
        {%- query stories -%}
          .bddSuite == "wb-explain" and .kind == "task" and links -> @query.epics and .bddEstimate >= 1
        {%- endquery -%}
        {% for s in @query.stories %}- {{ s.file.basename }} ({{ s.properties.bddEstimate }})
        {% endfor %}
        ```
        """
      When I open "Test/wb/explain-host.md" in "Reading" mode
      Then the sample workbench preview should list:
        | item           |
        | story-good (5) |
      And the sample workbench explain callout "Query epics" should contain "Wave 1"
      And the sample workbench explain callout "Query stories" should contain "Wave 2"
      And the sample workbench explain callout "Query stories" should contain "1 property coercion warning"
      And the sample workbench explain callout "Query stories" should contain "Vault Property Coercion"
      And the sample workbench explain callout "Template Explain Plan" should be collapsed
      And the sample workbench explain callout "Concepts Reference" should contain "Cross-Query"
      And the sample workbench explain callout "Concepts Reference" should contain "Property Type Resolution & Coercion"
      When I set numeric frontmatter "bddEstimate" to 3 on "Test/wb/story-bad.md"
      Then the sample workbench preview should list:
        | item           |
        | story-bad (3)  |
        | story-good (5) |
      And the sample workbench explain callout "Query stories" should not contain "Vault Property Coercion"

  Rule: Clicking explain callout headers in Live Preview toggles callouts without collapsing the workbench block
    Scenario: Clicking an explain callout fold toggle expands and re-collapses it while keeping the Live Preview workbench mounted
      Given a note "Test/wb/fold-guard.md" with content:
        """markdown
        # Fold Guard

        ```rhizome-sample
        {%- query items -%}
          file.parent == "Test/wb"
        {%- endquery -%}
        - Count: {{ @query.items | size }}
        ```
        """
      When I open "Test/wb/fold-guard.md" in "Live Preview" mode
      Then Live Preview should keep the sample workbench mounted
      And the sample workbench explain callout "Template Explain Plan" should be collapsed
      When I hover explain callout "Template Explain Plan" in the sample workbench
      And I click explain callout "Template Explain Plan" in the sample workbench
      Then Live Preview should keep the sample workbench mounted
      And the sample workbench explain callout "Template Explain Plan" should be expanded
      When I click explain callout "Template Explain Plan" in the sample workbench
      Then Live Preview should keep the sample workbench mounted
      And the sample workbench explain callout "Template Explain Plan" should be collapsed
