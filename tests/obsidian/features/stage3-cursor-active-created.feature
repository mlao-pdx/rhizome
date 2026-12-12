Feature: Stage 3 cursor placement ({% cursor %}), @active snapshot, and @created batch tracking

  Background:
    Given the Rhizome folder is set to "Test/_rhizome"

  Rule: Insert from template places multi-cursor selections across blocks and callouts in a single undoable transaction
    Scenario: atCursor places multiple selections across concatenated blocks and callouts and reverts cleanly on Mod+Z
      Given a note "Test/cursor/host-insert.md" with content:
        """markdown
        # Meeting Notes

        """
      And a template "Multi Block Callout Cursors" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        Topic: {% cursor "Draft Title" %}
        ```

        ```rhizome
        {% callout "tip", "Follow-up" -%}
        Next step: {% cursor "Action Item" %}!
        {%- endcallout %}
        ```
        """
      When I open "Test/cursor/host-insert.md" in "Live Preview" mode
      And I place the cursor at line 2 column 0
      And I run command "rhizome:insert-from-template"
      And I choose template "Multi Block Callout Cursors" in the template picker
      Then no modal should be open
      And the active editor text should contain "Topic: Draft Title"
      And the active editor text should contain "> Next step: Action Item!"
      And the active editor should have selected texts:
        | value       |
        | Draft Title |
        | Action Item |
      When I press "Mod+Z"
      Then the active editor text should not contain "Draft Title"
      And the active editor text should not contain "Action Item"

  Rule: Create note from template computes post-frontmatter CM6 selection ranges in the opened active tab
    Scenario: newNote active tab places multi-selection ranges accurately after FileManager.processFrontMatter writes YAML
      Given a template "Active Frontmatter Cursors" in "Test/_rhizome" with content:
        """markdown
        ```rhizome active
        {%- target "Test/cursor/created-active.md" -%}
        {%- frontmatter "in-progress" as status -%}
        {%- frontmatter ["sprint", "q4"] as tags -%}
        # {% cursor "Editable Heading" %}

        {% callout "note", "Assignment" -%}
        Owner: {% cursor "Owner Name" %}
        {%- endcallout %}
        ```
        """
      When I run command "rhizome:create-note-from-template"
      And I choose template "Active Frontmatter Cursors" in the template picker
      Then no modal should be open
      And the active workspace note should be "Test/cursor/created-active.md"
      And the note "Test/cursor/created-active.md" should have frontmatter "status" equal to "in-progress"
      And the active editor should have selected texts:
        | value            |
        | Editable Heading |
        | Owner Name       |

  Rule: @active captures the trigger-time focused note independently of this while respecting empty tabs, excluded folders, and 001 opt-out
    Scenario: @active resolves focused indexed and excluded notes, stays distinct from staged this, and evaluates to null on empty tabs or 001 notes
      Given excluded folders include "Test/cursor/excluded"
      And a note "Test/cursor/focused-source.md" with content:
        """markdown
        ---
        priority: high
        ---
        %%.Role > Lead:: Alice%%
        Focused source body
        """
      And a note "Test/cursor/excluded/secret-host.md" with content:
        """markdown
        ---
        priority: secret
        ---
        %%.Role > Lead:: Bob%%
        Excluded note body
        """
      And a note "Test/cursor/opt-out.md" with content:
        """markdown
        ---
        "◊Rhizome":
          "001": true
        priority: ignored
        ---
        Opted-out note
        """
      And a template "Create Child From Active" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- target "Test/cursor/child-from-active.md" -%}
        Active={{ @active.file.basename | default: "none" }}|Priority={{ @active.properties.priority | default: "none" }}|Lead={{ @active.(Role > Lead) | default: "none" }}|Self={{ this.file.basename }}
        ```
        """
      When I open "Test/cursor/focused-source.md" in "Live Preview" mode
      And I run command "rhizome:create-note-from-template"
      And I choose template "Create Child From Active" in the template picker
      Then no modal should be open
      And the note "Test/cursor/child-from-active.md" should contain "Active=focused-source|Priority=high|Lead=Alice|Self=child-from-active"
      Given an empty workspace tab is active
      When I run command "rhizome:create-note-from-template"
      And I choose template "Create Child From Active" in the template picker
      Then no modal should be open
      And the note "Test/cursor/child-from-active 1.md" should contain "Active=none|Priority=none|Lead=none|Self=child-from-active 1"
      When I open "Test/cursor/excluded/secret-host.md" in "Live Preview" mode
      And I run command "rhizome:create-note-from-template"
      And I choose template "Create Child From Active" in the template picker
      Then no modal should be open
      And the note "Test/cursor/child-from-active 2.md" should contain "Active=secret-host|Priority=secret|Lead=Bob|Self=child-from-active 2"
      When I open "Test/cursor/opt-out.md" in "Live Preview" mode
      And I run command "rhizome:create-note-from-template"
      And I choose template "Create Child From Active" in the template picker
      Then no modal should be open
      And the note "Test/cursor/child-from-active 3.md" should contain "Active=none|Priority=none|Lead=none|Self=child-from-active 3"

  Rule: @created tracks previously staged notes in execution order, reflects collision renames, omits skipped blocks, and refreshes in place on edits
    Scenario: Multi-block batch populates @created with collision-renamed paths, skips if_missing hits, and deduplicates hub append updates
      Given a note "Test/cursor/item.md" with content:
        """markdown
        Pre-existing item
        """
      And a note "Test/cursor/skip-once.md" with content:
        """markdown
        Already initialized
        """
      And a template "Multi Note Created Batch" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- target "Test/cursor/batch-hub.md", mode: "append", marker: "index" -%}
        {%- frontmatter "hub" as kind -%}
        # Batch Hub
        ```

        ```rhizome closed
        {%- target "Test/cursor/item.md" -%}
        Spawned item body
        ```

        ```rhizome closed
        {%- target "Test/cursor/skip-once.md", mode: "if_missing" -%}
        Skipped body
        ```

        ```rhizome active
        {%- target "Test/cursor/batch-hub.md", mode: "append", marker: "index" -%}
        {%- frontmatter "complete" as status -%}
        Count={{ @created | size }}|Links={{ @created | map: (@item | wikilink) | join: ", " }}|{% cursor "Inspect Batch" %}
        ```
        """
      When I run command "rhizome:create-note-from-template"
      And I choose template "Multi Note Created Batch" in the template picker
      Then no modal should be open
      And the active workspace note should be "Test/cursor/batch-hub.md"
      And the note "Test/cursor/batch-hub.md" should have frontmatter "kind" equal to "hub"
      And the note "Test/cursor/batch-hub.md" should have frontmatter "status" equal to "complete"
      And the note "Test/cursor/batch-hub.md" should contain "Count=2|Links=[[Test/cursor/batch-hub.md|batch-hub]], [[Test/cursor/item 1.md|item 1]]|Inspect Batch"
      And the active editor should have selected texts:
        | value         |
        | Inspect Batch |

  Rule: Live reactive codeblocks emit {% cursor %} expressions without moving carets, while rhizome-sample warns only outside templatesFolder
    Scenario: Reactive codeblock renders <Expr> with null @active and empty @created, and Template Walkthrough scopes mode warnings to outside templates/
      Given a note "Test/cursor/live-reactive.md" with content:
        """markdown
        ```rhizome
        Banner={% cursor "Rendered Inline" %}|Active={{ @active.file.basename | default: "null" }}|Created={{ @created | size }}
        ```
        """
      And a note "Test/cursor/live-sample.md" with content:
        """markdown
        ```rhizome-sample
        {% cursor "Preview Text" %} ({{ @active.file.basename | default: "null" }} / {{ @created | size }})
        ```
        """
      And a template "Sample Inside Templates" in "Test/_rhizome" with content:
        """markdown
        ```rhizome-sample
        {%- target "Test/cursor/preview-only.md" -%}
        {% cursor "Preview Text" %} ({{ @active.file.basename | default: "null" }} / {{ @created | size }})
        ```
        """
      When I open "Test/cursor/live-reactive.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should contain "Banner=Rendered Inline|Active=null|Created=0"
      When I open "Test/cursor/live-sample.md" in "Reading" mode
      Then the sample workbench explain callout "Template Walkthrough" should contain "Mode Mismatch"
      And the sample workbench explain callout "Template Walkthrough" should contain "Null @active Read"
      And the sample workbench explain callout "Template Walkthrough" should contain "Empty @created Read"
      When I open "Test/_rhizome/templates/Sample Inside Templates.md" in "Reading" mode
      Then the sample workbench explain callout "Template Walkthrough" should not contain "Mode Mismatch"
      And the sample workbench explain callout "Template Walkthrough" should not contain "Null @active Read"
      And the sample workbench explain callout "Template Walkthrough" should not contain "Empty @created Read"
      And the note "Test/cursor/preview-only.md" should not exist on disk
