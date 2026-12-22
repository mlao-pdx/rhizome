Feature: Sample workbench preview regions, Template Walkthrough, plain-language Query callouts, and nested Concepts Reference

  Rule: Two-region rhizome-sample workbench renders previews, [!danger]+ failure callouts, and simulated new-note pills
    Scenario: Workbench renders Sample preview items in Reading and Live Preview plus Pass-1 syntax and Pass-2 runtime failure callouts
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
        {%- assign (query.items | sort: file.basename) as ordered -%}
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
      And the sample workbench explain callouts should be ordered:
        | title                |
        | Template Walkthrough |
        | Query items          |
        | Concepts Reference   |
      When I switch the active note to "Live Preview" mode
      Then the sample workbench summary should contain "all 2 notes"
      And the sample workbench preview should list:
        | item       |
        | item-alpha |
        | item-bravo |
      When I replace the editor content of the active note with:
        """markdown
        # Workbench Modes

        ```rhizome-sample
        {%- assign "quiet" as hidden -%}
        ```
        """
      Then the sample workbench preview callout "Empty sample output" should be expanded
      And the sample workbench preview callout "Empty sample output" should contain "0 characters"
      And the sample workbench explain callout "Template Walkthrough" should contain "Save into hidden"
      When I replace the editor content of the active note with:
        """markdown
        # Workbench Modes

        ```rhizome-sample
        {% assign "quiet" as hidden %}
          
        ```
        """
      Then the sample workbench preview callout "Blank sample output (whitespace only)" should be expanded
      And the sample workbench preview callout "Blank sample output (whitespace only)" should contain "only spaces, tabs, or line breaks"
      When I replace the editor content of the active note with:
        """markdown
        # Workbench Modes

        ```rhizome-sample
        {% if broken %}
        ```
        """
      Then the sample workbench summary should contain "1 template syntax error"
      And the sample workbench preview callout "Sample preview unavailable" should be expanded
      And the sample workbench preview callout "Sample preview unavailable" should contain "TEMPLATE_SYNTAX_ERROR"
      And the sample workbench explain callout "Template Walkthrough" should be expanded
      When I replace the editor content of the active note with:
        """markdown
        # Workbench Modes

        ```rhizome-sample
        {%- query items -%}
          .bddSuite == "workbench"
        {%- endquery -%}
        {{ @today..@yesterday }}
        ```
        """
      Then the sample workbench summary should contain "1 template runtime error"
      And the sample workbench preview callout "Sample preview unavailable" should be expanded
      And the sample workbench preview callout "Sample preview unavailable" should contain "TEMPLATE_RENDER_ERROR"
      And the sample workbench explain callouts should be ordered:
        | title                |
        | Template Walkthrough |
        | Query items          |
        | Concepts Reference   |
      And the sample workbench explain callout "Template Walkthrough" should be expanded
      And the sample workbench explain callout "Query items" should be collapsed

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

  Rule: Plain-language Query callouts report execution order, live unusable property values, and nested Concepts Reference cards
    Scenario: Chained queries and vault unusable-property-value diagnostics update live inside Explain callouts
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
          .bddSuite == "wb-explain" and .kind == "task" and links -> query.epics and .bddEstimate >= 1
        {%- endquery -%}
        {% for s in query.stories %}- {{ s.file.basename }} ({{ s.properties.bddEstimate }})
        {% endfor %}
        ```
        """
      When I open "Test/wb/explain-host.md" in "Reading" mode
      Then the sample workbench preview should list:
        | item           |
        | story-good (5) |
      And the sample workbench explain callout "Template Walkthrough" should be collapsed
      And the sample workbench explain callout "Query epics" should contain "Runs before the template"
      And the sample workbench explain callout "Query stories" should contain "after query.epics"
      And the sample workbench explain callout "Query stories" should contain "1 unusable property value"
      And the sample workbench explain callout "Query stories" should contain "Unusable Property Values:"
      And the sample workbench explain callout "Concepts Reference" should contain "Chaining Queries"
      And the sample workbench explain callout "Concepts Reference" should contain "Property Types & Value Assessment"
      When I set numeric frontmatter "bddEstimate" to 3 on "Test/wb/story-bad.md"
      Then the sample workbench preview should list:
        | item           |
        | story-bad (3)  |
        | story-good (5) |
      And the sample workbench explain callout "Query stories" should not contain "Unusable Property Values:"

  Rule: Clicking top-level and nested explain callout headers in Live Preview toggles callouts without collapsing the workbench block
    Scenario: Clicking Template Walkthrough and nested Concepts Reference topic cards toggles them independently in Live Preview
      Given a note "Test/wb/fold-guard.md" with content:
        """markdown
        # Fold Guard

        ```rhizome-sample
        {%- query items -%}
          .stage == "active" and file.parent == "Test/wb"
        {%- endquery -%}
        - Count: {{ query.items | size }}
        ```
        """
      When I open "Test/wb/fold-guard.md" in "Live Preview" mode
      Then Live Preview should keep the sample workbench mounted
      And the sample workbench explain callout "Template Walkthrough" should be collapsed
      When I hover explain callout "Template Walkthrough" in the sample workbench
      And I click explain callout "Template Walkthrough" in the sample workbench
      Then Live Preview should keep the sample workbench mounted
      And the sample workbench explain callout "Template Walkthrough" should be expanded
      When I click explain callout "Template Walkthrough" in the sample workbench
      Then Live Preview should keep the sample workbench mounted
      And the sample workbench explain callout "Template Walkthrough" should be collapsed
      And the sample workbench explain callout "Concepts Reference" should be collapsed
      When I click explain callout "Concepts Reference" in the sample workbench
      Then Live Preview should keep the sample workbench mounted
      And the sample workbench explain callout "Concepts Reference" should be expanded
      And the nested callout "Missing, Empty & Unusable Property Values" inside explain callout "Concepts Reference" should be collapsed
      When I click nested callout "Missing, Empty & Unusable Property Values" inside explain callout "Concepts Reference" in the sample workbench
      Then Live Preview should keep the sample workbench mounted
      And the sample workbench explain callout "Concepts Reference" should be expanded
      And the nested callout "Missing, Empty & Unusable Property Values" inside explain callout "Concepts Reference" should be expanded
      When I click nested callout "Missing, Empty & Unusable Property Values" inside explain callout "Concepts Reference" in the sample workbench
      Then Live Preview should keep the sample workbench mounted
      And the sample workbench explain callout "Concepts Reference" should be expanded
      And the nested callout "Missing, Empty & Unusable Property Values" inside explain callout "Concepts Reference" should be collapsed
