Feature: Shipped baseline one-time template note creation and single-cursor insertion

  Background:
    Given the Rhizome folder is set to "Test/_rhizome"

  Rule: Create new note from template picker, tab modes, frontmatter staging, and atomic preflight abort
    Scenario: Template picker filters executable templates and cancels cleanly on Escape without creating notes
      Given a template "Alpha Brief" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        {%- target "Test/tpl/alpha-out.md" -%}
        Alpha content
        ```
        """
      And a template "Beta Summary" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        {%- target "Test/tpl/beta-out.md" -%}
        Beta content
        ```
        """
      When I run command "rhizome:create-note-from-template"
      Then the template picker modal should be open
      And the template picker should list:
        | title        |
        | Alpha Brief  |
        | Beta Summary |
      When I filter the template picker by "Beta"
      Then the template picker should list:
        | title        |
        | Beta Summary |
      When I press "Escape"
      Then no modal should be open
      And the note "Test/tpl/alpha-out.md" should not exist on disk
      And the note "Test/tpl/beta-out.md" should not exist on disk

    Scenario: Selecting templates with explicit targets writes body and frontmatter and honors active, background, and closed tab modes
      Given a note "Test/tpl/anchor-host.md" with content:
        """markdown
        # Anchor Host
        """
      And a template "Create Active" in "Test/_rhizome" with content:
        """markdown
        ```rhizome active
        {%- target "Test/tpl/created-active.md" -%}
        {%- frontmatter "active" as status, "one" as stage -%}
        Created active body
        ```
        """
      And a template "Create BackgroundAndClosed" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        {%- target "Test/tpl/created-bg.md" -%}
        {%- frontmatter "queued" as status -%}
        Created background body
        ```

        ```rhizome closed
        {%- target "Test/tpl/created-closed.md" -%}
        {%- frontmatter "archived" as status -%}
        Created closed body
        ```
        """
      When I open "Test/tpl/anchor-host.md" in "Live Preview" mode
      And I run command "rhizome:create-note-from-template"
      And I choose template "Create Active" in the template picker
      Then the note "Test/tpl/created-active.md" should exist on disk
      And the note "Test/tpl/created-active.md" should contain "Created active body"
      And the note "Test/tpl/created-active.md" should have frontmatter "status" equal to "active"
      And the active workspace note should be "Test/tpl/created-active.md"
      When I open "Test/tpl/anchor-host.md" in "Live Preview" mode
      And I run command "rhizome:create-note-from-template"
      And I choose template "Create BackgroundAndClosed" in the template picker
      Then the note "Test/tpl/created-bg.md" should exist on disk
      And the note "Test/tpl/created-bg.md" should have frontmatter "status" equal to "queued"
      And a workspace tab should be open for "Test/tpl/created-bg.md"
      And the note "Test/tpl/created-closed.md" should exist on disk
      And the note "Test/tpl/created-closed.md" should have frontmatter "status" equal to "archived"
      And no workspace tab should be open for "Test/tpl/created-closed.md"
      And the active workspace note should be "Test/tpl/anchor-host.md"

    Scenario: Multi-block template failing preflight in a later block aborts with zero vault writes and opens TemplateErrorModal
      Given a template "Broken Multi" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        {%- target "Test/tpl/never-written.md" -%}
        Valid first block
        ```

        ```rhizome
        {%- target "Test/tpl/broken-second.md" -%}
        {% if unclosed %}
        ```
        """
      When I run command "rhizome:create-note-from-template"
      And I choose template "Broken Multi" in the template picker
      Then the template error modal should show code "TEMPLATE_SYNTAX_ERROR"
      And the note "Test/tpl/never-written.md" should not exist on disk
      And the note "Test/tpl/broken-second.md" should not exist on disk
      When I click the "Close" button in the active modal
      Then no modal should be open

  Rule: Insert from template renders against the active host note, shifts relative headings, aborts preflight on errors, and reverts with one Undo
    Scenario: Insert from template resolves this metadata, shifts relative headings under H2, and reverts multi-block output in a single Undo
      Given a template "Section Snippet" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        {%- heading "demote" -%}{{ "Summary for " | append: this.properties.project | heading }}{%- endheading -%}
        Owner: {{ this.properties.owner }}
        ```

        ```rhizome
        Follow-up checklist ready.
        ```
        """
      And a note "Test/tpl/insert-host.md" with content:
        """markdown
        ---
        project: Helios
        owner: Ada
        ---

        ## Sprint Review

        
        """
      When I open "Test/tpl/insert-host.md" in "Live Preview" mode
      And I place the cursor at line 7 column 0
      And I run command "rhizome:insert-from-template"
      And I choose template "Section Snippet" in the template picker
      Then no modal should be open
      And the active editor text should contain "### Summary for Helios"
      And the active editor text should contain "Owner: Ada"
      And the active editor text should contain "Follow-up checklist ready."
      When I press "Mod+z"
      Then the active editor text should not contain "### Summary for Helios"
      And the active editor text should not contain "Follow-up checklist ready."

    Scenario: Insert from template aborts preflight with zero editor mutations and opens TemplateErrorModal when a block has an error
      Given a template "Broken Insert" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        {% if unclosed %}
        ```
        """
      And a note "Test/tpl/insert-error-host.md" with content:
        """markdown
        # Insert Error Host

        
        """
      When I open "Test/tpl/insert-error-host.md" in "Live Preview" mode
      And I place the cursor at line 2 column 0
      And I run command "rhizome:insert-from-template"
      And I choose template "Broken Insert" in the template picker
      Then the template error modal should show code "TEMPLATE_SYNTAX_ERROR"
      When I click the "Close" button in the active modal
      Then no modal should be open
      And the active editor text should not contain "> [!danger]"
      And the active editor text should not contain "TEMPLATE_SYNTAX_ERROR"
