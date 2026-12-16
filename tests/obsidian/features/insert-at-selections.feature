Feature: Insert template at selections with @selection, @selections, @clipboard, CreateBlocks, frontmatter, and single-Undo

  Background:
    Given the Rhizome folder is set to "Test/_rhizome"

  Rule: Insert from template requires an active Markdown editor and omits pure-CreateBlock templates from TemplatePicker
    Scenario: Command availability gates on an active Markdown editor and picker filters out pure target templates
      Given a partial "target-only-partial" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        {%- target "Test/ins/via-partial.md" -%}
        Partial target
        ```
        """
      And a template "Pure Target Note" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        {%- target "Test/ins/pure-target.md" -%}
        Created only
        ```
        """
      And a template "Partial Target Note" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        {% render "target-only-partial" %}
        ```
        """
      And a template "Inline Callout" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        Quote: {{ @selection }}
        ```
        """
      And a template "Mixed Companion" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- target "Test/ins/companion.md" -%}
        Companion
        ```

        ```rhizome
        See {{ @created[0] | wikilink }}
        ```
        """
      And a note "Test/ins/picker-host.md" with content:
        """markdown
        # Picker Host
        """
      Given an empty workspace tab is active
      Then the command "rhizome:insert-from-template" should be unavailable
      When I open "Test/ins/picker-host.md" in "Reading" mode
      Then the command "rhizome:insert-from-template" should be unavailable
      When I switch the active note to "Live Preview" mode
      Then the command "rhizome:insert-from-template" should be available
      When I run command "rhizome:insert-from-template"
      Then the template picker modal should be open
      And the template picker should list:
        | title           |
        | Inline Callout  |
        | Mixed Companion |
      When I press "Escape"
      Then no modal should be open

  Rule: Multi-selection insertion evaluates per-Selection CreateBlocks, @input, headings, @clipboard, frontmatter, cursors, and single-step Undo
    Scenario: Multi-selection spawns linked companion notes, stages ActiveNote frontmatter with shifted cursors, and reverts body edits in one Mod+Z
      Given the virtual clipboard contains "sprint-44"
      And a template "Selection Task Spawner" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- prompt owner -%}
        {%- target ("Test/ins/tasks/" | append: @selection) -%}
        Task={{ @selection }}|Owner={{ @input.owner }}|Clip={{ @clipboard }}|Batch={{ @selections | join: "+" }}
        ```

        ```rhizome
        {%- frontmatter @clipboard as sprint, @selection as last_task -%}
        {%- heading "demote" -%}{{ @selection | heading }}{%- endheading -%}
        Assigned={{ @input.owner }}|Ref={{ @created[0] | wikilink }}|Edit={% cursor @selection %}
        ```
        """
      And a note "Test/ins/multi-host.md" with content:
        """markdown
        ## Backend
        alpha

        ### API
        beta
        """
      When I open "Test/ins/multi-host.md" in "Live Preview" mode
      And I set editor selections to:
        | anchorLine | anchorCh | headLine | headCh |
        | 4          | 0        | 4        | 4      |
        | 1          | 0        | 1        | 5      |
      And I run command "rhizome:insert-from-template"
      And I choose template "Selection Task Spawner" in the template picker
      Then the prompt modal should be open
      When I set prompt field "owner" to "Ada"
      And I click the "Submit" button in the active modal
      Then the prompt modal should be open
      And the prompt modal field "owner" should have value ""
      When I set prompt field "owner" to "Grace"
      And I click the "Submit" button in the active modal
      Then no modal should be open
      And the active workspace note should be "Test/ins/multi-host.md"
      And the note "Test/ins/tasks/alpha.md" should exist on disk
      And the note "Test/ins/tasks/alpha.md" should contain "Task=alpha|Owner=Ada|Clip=sprint-44|Batch=alpha+beta"
      And the note "Test/ins/tasks/beta.md" should exist on disk
      And the note "Test/ins/tasks/beta.md" should contain "Task=beta|Owner=Grace|Clip=sprint-44|Batch=alpha+beta"
      And the note "Test/ins/multi-host.md" should have frontmatter "sprint" equal to "sprint-44"
      And the note "Test/ins/multi-host.md" should have frontmatter "last_task" equal to "beta"
      And the active editor text should contain "### alpha"
      And the active editor text should contain "#### beta"
      And the active editor text should contain "Assigned=Ada|Ref=[[Test/ins/tasks/alpha.md|alpha]]|Edit=alpha"
      And the active editor text should contain "Assigned=Grace|Ref=[[Test/ins/tasks/beta.md|beta]]|Edit=beta"
      And the active editor should have selected texts:
        | value |
        | alpha |
        | beta  |
      When I press "Mod+z"
      Then the active editor text should not contain "Assigned=Ada"
      And the active editor text should not contain "Assigned=Grace"

  Rule: Preflight errors or Escape abort all-or-nothing, while active TabMode on CreateBlocks focuses the created note
    Scenario: Escape on second selection leaves vault and editor untouched, and active CreateBlock focuses the spawned note
      Given a template "Active Child Insert" in "Test/_rhizome" with content:
        """markdown
        ```rhizome active
        {%- prompt note_title -%}
        {%- target ("Test/ins/active/" | append: @selection) -%}
        # {% cursor @input.note_title %}
        ```

        ```rhizome
        Linked: {{ @created[0] | wikilink }}
        ```
        """
      And a note "Test/ins/focus-host.md" with content:
        """markdown
        first
        second
        """
      When I open "Test/ins/focus-host.md" in "Live Preview" mode
      And I set editor selections to:
        | anchorLine | anchorCh | headLine | headCh |
        | 0          | 0        | 0        | 5      |
        | 1          | 0        | 1        | 6      |
      And I run command "rhizome:insert-from-template"
      And I choose template "Active Child Insert" in the template picker
      Then the prompt modal should be open
      When I set prompt field "note_title" to "First Heading"
      And I click the "Submit" button in the active modal
      Then the prompt modal should be open
      When I press "Escape"
      Then no modal should be open
      And the note "Test/ins/active/first.md" should not exist on disk
      And the note "Test/ins/active/second.md" should not exist on disk
      And the active editor text should not contain "Linked:"
      When I run command "rhizome:insert-from-template"
      And I choose template "Active Child Insert" in the template picker
      And I set prompt field "note_title" to "First Heading"
      And I click the "Submit" button in the active modal
      And I set prompt field "note_title" to "Second Heading"
      And I click the "Submit" button in the active modal
      Then no modal should be open
      And the active workspace note should be "Test/ins/active/second.md"
      And the active editor should have selected texts:
        | value          |
        | Second Heading |
      And the editor for "Test/ins/focus-host.md" should have selected texts:
        | value |
        |       |
        |       |

  Rule: Live reactive codeblocks keep @selection, @selections, and @clipboard empty and scope walkthrough warnings to outside templates/
    Scenario: Reactive codeblock ignores virtual clipboard and sample workbench warns only outside templates/
      Given the virtual clipboard contains "secret-clipboard"
      And a note "Test/ins/live-reactive.md" with content:
        """markdown
        ```rhizome
        Sel={{ @selection | default: "empty" }}|Count={{ @selections | size }}|Clip={{ @clipboard | default: "empty" }}
        ```
        """
      And a note "Test/ins/live-sample.md" with content:
        """markdown
        ```rhizome-sample
        {{ @selection }}|{{ @selections | size }}|{{ @clipboard }}
        ```
        """
      And a template "Sample Selection Preview" in "Test/_rhizome" with content:
        """markdown
        ```rhizome-sample
        {{ @selection }}|{{ @selections | size }}|{{ @clipboard }}
        ```
        """
      When I open "Test/ins/live-reactive.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should contain "Sel=empty|Count=0|Clip=empty"
      When I open "Test/ins/live-sample.md" in "Reading" mode
      Then the sample workbench explain callout "Template Walkthrough" should contain "Empty @selection Read"
      And the sample workbench explain callout "Template Walkthrough" should contain "Empty @selections Read"
      And the sample workbench explain callout "Template Walkthrough" should contain "Empty @clipboard Read"
      When I open "Test/_rhizome/templates/Sample Selection Preview.md" in "Reading" mode
      Then the sample workbench explain callout "Template Walkthrough" should not contain "Empty @selection Read"
      And the sample workbench explain callout "Template Walkthrough" should not contain "Empty @selections Read"
      And the sample workbench explain callout "Template Walkthrough" should not contain "Empty @clipboard Read"
