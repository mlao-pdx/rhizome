Feature: Nested Rhizome block guard, hover Copy Markdown button, and TemplateDirectory preview heading shifts

  Background:
    Given the Rhizome folder is set to "Test/_rhizome"

  Rule: Nested rhizome and rhizome-sample codeblocks inside rendered output remain inert literal code blocks
    Scenario: Outer rhizome and rhizome-sample blocks render nested fenced blocks as inert code in Reading and Live Preview
      Given a note "Test/cb22/nested-guard.md" with content:
        """markdown
        # Nested Guard Host

        ```rhizome
        {%- assign fence = "```" -%}
        Outer executed value: {{ 20 + 2 }}

        {{ fence }}rhizome
        {% raw %}{% query forbidden %}.never == 1{% endquery %}
        {{ 40 + 2 }}{% endraw %}
        {{ fence }}
        ```

        ```rhizome-sample
        {%- assign fence = "```" -%}
        Sample outer ok

        {{ fence }}rhizome-sample
        {% raw %}{{ 99 + 1 }}{% endraw %}
        {{ fence }}
        ```
        """
      When I open "Test/cb22/nested-guard.md" in "Reading" mode
      Then the rendered Rhizome block should contain "Outer executed value: 22"
      And the rendered Rhizome block should not contain "42"
      And the view should render 1 inert nested "rhizome" codeblock containing "{{ 40 + 2 }}"
      And the view should render 1 inert nested "rhizome-sample" codeblock containing "{{ 99 + 1 }}"
      When I switch the active note to "Live Preview" mode
      Then the rendered Rhizome block should contain "Outer executed value: 22"
      And the rendered Rhizome block should not contain "42"
      And the view should render 1 inert nested "rhizome" codeblock containing "{{ 40 + 2 }}"
      And the view should render 1 inert nested "rhizome-sample" codeblock containing "{{ 99 + 1 }}"

  Rule: Healthy rhizome blocks reveal a collision-free Copy Markdown button on hover and hide it across non-copyable states
    Scenario: Hovering reveals Copy Markdown aligned left of top-right icons and copies committed Markdown in Reading and Live Preview
      Given a note "Test/cb22/item-alpha.md" with content:
        """markdown
        ---
        bddSuite: cb22-copy
        ---

        Alpha body.
        """
      And a note "Test/cb22/item-beta.md" with content:
        """markdown
        ---
        bddSuite: cb22-pending
        ---

        Pending body.
        """
      And a note "Test/cb22/copy-host.md" with content:
        """markdown
        # Copy Host

        ```rhizome
        {%- query items -%}.bddSuite == "cb22-copy"{%- endquery -%}
        {%- assign ordered = @query.items | sort: file.basename -%}
        {{ "**Items**: " }}{{ ordered | map: file.basename | join: ", " }}
        ```
        """
      When I open "Test/cb22/copy-host.md" in "Reading" mode
      And I move the pointer away from the Rhizome block
      Then the Copy Markdown button should be hidden on the Rhizome block
      When I hover the Rhizome block
      Then the Copy Markdown button should be visible and aligned without overlapping top-right icons
      When I click the Copy Markdown button on the Rhizome block
      Then the copied Markdown clipboard should equal:
        """
        **Items**: item-alpha
        """
      When I move the pointer away from the Rhizome block
      Then the Copy Markdown button should be hidden on the Rhizome block
      When I switch the active note to "Live Preview" mode
      And I move the pointer away from the Rhizome block
      Then the Copy Markdown button should be hidden on the Rhizome block
      When a top-right plugin icon is present on the Rhizome block
      And I hover the Rhizome block
      Then the Copy Markdown button should be visible and aligned without overlapping top-right icons
      When the note "Test/cb22/item-beta.md" is updated in the background to:
        """markdown
        ---
        bddSuite: cb22-copy
        ---

        Beta body.
        """
      And I move the pointer away from the Rhizome block
      And I hover the Rhizome block
      And I click the Copy Markdown button on the Rhizome block
      Then Live Preview should keep the Rhizome block mounted
      And the copied Markdown clipboard should equal:
        """
        **Items**: item-alpha, item-beta
        """

    Scenario: Copy Markdown button stays absent during standby, blank, syntax error, runtime error, and quarantine states until recovered
      Given standby rendering is held for inspection
      And a note "Test/cb22/standby-host.md" with content:
        """markdown
        # Standby Host

        ```rhizome
        {%- capture nl %}
        {% endcapture -%}
        {%- assign ten = nl | append: nl | append: nl | append: nl | append: nl | append: nl | append: nl | append: nl | append: nl | append: nl -%}
        {%- assign hundred = ten | append: ten | append: ten | append: ten | append: ten | append: ten | append: ten | append: ten | append: ten | append: ten -%}
        Ready{%- for i in (1..50) -%}{{ hundred }}{%- endfor -%}
        ```
        """
      When I open "Test/cb22/standby-host.md" in "Live Preview" mode
      Then the rendered Rhizome block should show a standby callout
      When I hover the Rhizome block
      Then the Copy Markdown button should be absent on the Rhizome block
      When I release standby rendering
      And I move the pointer away from the Rhizome block
      And I hover the Rhizome block
      Then the Copy Markdown button should be visible and aligned without overlapping top-right icons
      When I replace the editor content of the active note with:
        """markdown
        # Blank State

        ```rhizome
        {%- assign empty_out = "   " -%}{{ empty_out }}
        ```
        """
      Then the Copy Markdown button should be absent on the Rhizome block
      When I replace the editor content of the active note with:
        """markdown
        # Syntax Error State

        ```rhizome
        {% if unclosed %}
        ```
        """
      Then the rendered Rhizome block should show an error callout
      And the Copy Markdown button should be absent on the Rhizome block
      When I replace the editor content of the active note with:
        """markdown
        # Runtime Error State

        ```rhizome
        {{ "Bad Level" | heading: level: 99 }}
        ```
        """
      Then the rendered Rhizome block should show an error callout
      And the Copy Markdown button should be absent on the Rhizome block
      When I replace the editor content of the active note with:
        """markdown
        # Recovered State

        ```rhizome
        Recovered clean output
        ```
        """
      And a crash quarantine sentinel is seeded for the active note
      Then the rendered Rhizome block should show a crash quarantine callout
      And the Copy Markdown button should be absent on the Rhizome block
      When I click the quarantine Retry button
      And I move the pointer away from the Rhizome block
      And I hover the Rhizome block
      Then the Copy Markdown button should be visible and aligned without overlapping top-right icons

  Rule: Reactive previews inside TemplateDirectory inherit surrounding note heading depth while NewNoteFromTemplate starts at H1
    Scenario: Editing headings above rhizome and rhizome-sample blocks in a Template note shifts preview headings while created notes start at H1
      Given a template "Heading Shift Note" in "Test/_rhizome" with content:
        """markdown
        ## Template Authoring Section

        ```rhizome closed
        {%- target "Test/cb22/created-standalone.md" -%}
        {%- heading "demote" -%}
        {{ "Section Heading" | heading }}
        {%- heading "demote" -%}
        {{ "Sub Heading" | heading }}
        {%- endheading -%}
        {%- endheading -%}
        ```

        ```rhizome-sample
        {%- target "Test/cb22/sample-standalone.md" -%}
        {%- heading "demote" -%}
        {{ "Sample Heading" | heading }}
        {%- endheading -%}
        ```
        """
      When I open "Test/_rhizome/templates/Heading Shift Note.md" in "Reading" mode
      Then the rendered Rhizome block should have heading level 3 "Section Heading"
      And the rendered Rhizome block should have heading level 4 "Sub Heading"
      And the sample workbench preview should have heading level 3 "Sample Heading"
      And the sample workbench explain callout "Template" should contain "Initial heading level: H2 (inherited from enclosing note heading)"
      When I switch the active note to "Live Preview" mode
      Then the rendered Rhizome block should have heading level 3 "Section Heading"
      And the sample workbench preview should have heading level 3 "Sample Heading"
      When I replace the editor content of the active note with:
        """markdown
        ### Deeper Authoring Section

        ```rhizome closed
        {%- target "Test/cb22/created-standalone.md" -%}
        {%- heading "demote" -%}
        {{ "Section Heading" | heading }}
        {%- heading "demote" -%}
        {{ "Sub Heading" | heading }}
        {%- endheading -%}
        {%- endheading -%}
        ```

        ```rhizome-sample
        {%- target "Test/cb22/sample-standalone.md" -%}
        {%- heading "demote" -%}
        {{ "Sample Heading" | heading }}
        {%- endheading -%}
        ```
        """
      Then the rendered Rhizome block should have heading level 4 "Section Heading"
      And the rendered Rhizome block should have heading level 5 "Sub Heading"
      And the sample workbench preview should have heading level 4 "Sample Heading"
      And the sample workbench explain callout "Template" should contain "Initial heading level: H3 (inherited from enclosing note heading)"
      When I run command "rhizome:create-note-from-template"
      And I choose template "Heading Shift Note" in the template picker
      Then the note "Test/cb22/created-standalone.md" should exist on disk
      And the note "Test/cb22/created-standalone.md" should contain "# Section Heading"
      And the note "Test/cb22/created-standalone.md" should contain "## Sub Heading"
