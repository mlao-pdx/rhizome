Feature: Chunk 4.1r4 self-documenting single-codeblock partials and layouts

  Background:
    Given the Rhizome folder is set to "Test/_rhizome"

  Rule: Partials and layouts extract only their single fenced Rhizome codeblock, strip fence options on caller loads, and preview standalone as newNote without appearing in TemplatePicker
    Scenario: Documented partials and layouts ignore surrounding prose and strip fence options while standalone previews use simulated newNote context
      Given a layout "doc-shell" in "Test/_rhizome" with content:
        """markdown
        ---
        title: Documented Shell Layout
        ---

        # Layout Documentation
        Surrounding documentation prose that must never appear in callers.

        ```liquid
        {% layout 'doc-shell' %}
        ```

        ```rhizome-sample from "Test/ignored-layout-host.md" closed
        - shellHost={{ this.file.basename }}/layoutTrigger={{ @trigger }}
        {% block body %}{% endblock %}
        ```

        Layout footer prose.
        """
      And a partial "doc-card" in "Test/_rhizome" with content:
        """markdown
        ---
        description: Renders a card line
        ---

        ## Card Partial Usage
        Example prose outside the single codeblock.

        ```rhizome from "Test/ignored-partial-host.md" active
        - card={{ label }}@{{ this.file.basename }}
        ```
        """
      And a partial "standalone-preview" in "Test/_rhizome" with content:
        """markdown
        # Standalone Partial Preview

        ```rhizome-sample
        {% target "Test/c41r4/SimulatedCardHost" %}
        - previewHost={{ this.file.basename }}/tpl={{ @template.file.basename }}/trigger={{ @trigger }}
        ```
        """
      And a template "real-template" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        {% layout 'doc-shell' %}
        {% target "Test/c41r4/CreatedReport" %}
        {% block body %}
        {% render 'doc-card', 'Alpha' as label %}
        {% endblock %}
        ```
        """
      And a note "Test/c41r4/caller.md" with content:
        """markdown
        # Caller Host

        ```rhizome
        {% layout 'doc-shell' %}
        {% block body %}
        {% render 'doc-card', 'LiveItem' as label %}
        {% endblock %}
        ```
        """
      When I open "Test/c41r4/caller.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should not contain "Layout Documentation"
      And the rendered Rhizome block should not contain "Card Partial Usage"
      And the rendered Rhizome block should list:
        | item                                          |
        | shellHost=caller/layoutTrigger=dynamicCodeblock |
        | card=LiveItem@caller                          |
      When I open "Test/_rhizome/partials/standalone-preview.md" in "Live Preview" mode
      Then the editor should have no Rhizome lint diagnostics
      And the sample workbench target pill should be "Target: Test/c41r4/SimulatedCardHost.md"
      And the sample workbench preview should list:
        | item                                                             |
        | previewHost=SimulatedCardHost/tpl=standalone-preview/trigger=newNote |
      When I run command "rhizome:create-note-from-template"
      Then the template picker modal should be open
      And the template picker should list:
        | title         |
        | real-template |
      When I dismiss the active modal
      Then no modal should be open

  Rule: CM6 lints partial and layout files on 0 blocks, 2+ blocks, and unclosed fences, respects 001 opt-out, and refreshes on folder or rename changes without keystrokes
    Scenario: Live Preview lints empty, prose-only, multi-block, and unclosed partials, honors 001 opt-out, and updates across rename and rhizomeFolder changes
      Given a partial "lint-check" in "Test/_rhizome" with content:
        """markdown
        """
      When I open "Test/_rhizome/partials/lint-check.md" in "Live Preview" mode
      Then the editor should report a Rhizome lint error with code "TEMPLATE_SYNTAX_ERROR"
      When I replace the editor content of the active note with:
        """markdown
        ---
        title: Missing Fence
        ---

        Just documentation prose with zero Rhizome fences.
        """
      Then the editor should report a Rhizome lint error with code "TEMPLATE_SYNTAX_ERROR"
      When I replace the editor content of the active note with:
        """markdown
        # Valid Single Block

        ```rhizome
        Hello {{ "world" }}
        ```
        """
      Then the editor should have no Rhizome lint diagnostics
      When I replace the editor content of the active note with:
        """markdown
        ```rhizome
        First
        ```

        ```rhizome-sample
        Second
        ```
        """
      Then the editor should report a Rhizome lint error with code "TEMPLATE_SYNTAX_ERROR"
      When I replace the editor content of the active note with:
        """markdown
        # Unclosed Fence

        ```rhizome
        Still open
        """
      Then the editor should report a Rhizome lint error with code "TEMPLATE_SYNTAX_ERROR"
      When I replace the editor content of the active note with:
        """markdown
        ---
        ◊Rhizome:
          "001": Do not index or query.
        ---

        Archived unfenced partial note.
        """
      Then the editor should have no Rhizome lint diagnostics
      When I replace the editor content of the active note with:
        """markdown
        Unfenced prose that violates partial contract.
        """
      Then the editor should report a Rhizome lint error with code "TEMPLATE_SYNTAX_ERROR"
      When I rename "Test/_rhizome/partials/lint-check.md" to "Test/c41r4/moved-regular-note.md"
      Then the editor should have no Rhizome lint diagnostics
      When I rename "Test/c41r4/moved-regular-note.md" to "Test/_alt_rhizome/layouts/moved-layout.md"
      Then the editor should have no Rhizome lint diagnostics
      Given the Rhizome folder is set to "Test/_alt_rhizome"
      Then the editor should report a Rhizome lint error with code "TEMPLATE_SYNTAX_ERROR"

  Rule: Errors and query provenance inside documented partials report true 1-based vault .md line numbers across Sample preview, Template Walkthrough, Query Explain, and TemplateErrorModal
    Scenario: Runtime and syntax diagnostics inside a documented partial report identical 1-based .md line numbers across workbench and Create new note error modal
      Given a partial "offset-partial" in "Test/_rhizome" with content:
        """markdown
        ---
        title: Offset Partial
        ---

        # Offset Partial Docs
        Six lines precede the opening fence.
        ```rhizome
        {% mock "Seed" as label %}
        {{ @today..@yesterday }}
        ```
        """
      And a template "broken-caller" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        {% target "Test/c41r4/ShouldNotExist" %}
        {% render 'offset-partial' %}
        ```
        """
      And a note "Test/c41r4/workbench-caller.md" with content:
        """markdown
        # Workbench Caller

        ```rhizome-sample
        {% query items %}#c41r4{% endquery %}
        {% render 'offset-partial' %}
        ```
        """
      When I open "Test/c41r4/workbench-caller.md" in "Live Preview" mode
      Then the sample workbench preview callout "Sample preview unavailable" should be expanded
      And the sample workbench preview callout "Sample preview unavailable" should contain "(line 9, column 4)"
      And the sample workbench explain callout "Template Walkthrough" should contain "(line 9, column 4)"
      And the sample workbench explain callout "Query items" should contain "Line 1 of this codeblock"
      When I run command "rhizome:create-note-from-template"
      And I choose template "broken-caller" in the template picker
      Then the template error modal should show code "TEMPLATE_RENDER_ERROR"
      And the template error modal location should contain "in Test/_rhizome/partials/offset-partial.md (line 9)"
      And the note "Test/c41r4/ShouldNotExist.md" should not exist on disk
      When I dismiss the active modal
      Then no modal should be open

  Rule: {% mock %} powers standalone partial and layout previews while staying a 0-op for callers, and CM6 enforces root-only {% query %} and call-site parameter contracts
    Scenario: Standalone {% mock %} preview, caller 0-op isolation, root-only {% query %}, and live CM6 call-site lints
      Given a note "Test/c55d1/host-project.md" with content:
        """markdown
        ---
        owner: Ada
        ---
        # Host Project
        """
      And a partial "mock-card" in "Test/_rhizome" with content:
        """markdown
        # Mocked Card Partial

        ```rhizome from "Test/c55d1/host-project.md"
        {%- mock "Mocked Heading" as item.title, "PreviewBadge" as badge, true as unusedFlag -%}
        - {{ item.title }}|{{ badge | default: "NO_BADGE" }}|{{ this.properties.owner | default: "NO_OWNER" }}
        ```
        """
      And a note "Test/c55d1/mock-caller.md" with content:
        """markdown
        # Caller Note

        ```rhizome
        {%- assign "Live Heading" as real.title -%}
        {% render 'mock-card', real as item %}
        ```
        """
      When I open "Test/_rhizome/partials/mock-card.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should list:
        | item                             |
        | Mocked Heading\|PreviewBadge\|Ada |
      When I open "Test/c55d1/mock-caller.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should not contain "Mocked Heading"
      And the rendered Rhizome block should not contain "PreviewBadge"
      And the rendered Rhizome block should list:
        | item                            |
        | Live Heading\|NO_BADGE\|NO_OWNER |
      When I open "Test/c55d1/mock-caller.md" in "Live Preview" mode
      Then the editor should have no Rhizome lint diagnostics
      When I replace the editor content of the active note with:
        """markdown
        ```rhizome
        {% render 'mock-card' %}
        ```
        """
      Then the editor should report a Rhizome lint error with code "TEMPLATE_SYNTAX_ERROR"
      When I replace the editor content of the active note with:
        """markdown
        ```rhizome
        {% assign "Live Heading" as real.title %}
        {% render 'mock-card', real as item, 123 as typoParam %}
        ```
        """
      Then the editor should report a Rhizome lint warning with code "UNEXPECTED_RENDER_PARAM_WARNING"
      When I replace the editor content of the active note with:
        """markdown
        ```rhizome
        {% mock "Illegal" as x %}
        ```
        """
      Then the editor should report a Rhizome lint error with code "TEMPLATE_SYNTAX_ERROR"
      When I open "Test/_rhizome/partials/mock-card.md" in "Live Preview" mode
      And I replace the editor content of the active note with:
        """markdown
        ```rhizome
        {% query forbidden %}#c55d1{% endquery %}
        ```
        """
      Then the editor should report a Rhizome lint error with code "TEMPLATE_SYNTAX_ERROR"
