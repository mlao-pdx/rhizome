Feature: Target edit modes (if_missing, prepend, append), marker-scoped PositionMarkers, and existing-note this binding

  Background:
    Given the Rhizome folder is set to "Test/_rhizome"

  Rule: Create-if-missing creates once on first run and skips cleanly on repeat runs without suffixing or overwriting
    Scenario: mode if_missing creates a missing note once and leaves existing content untouched on a second run
      Given a template "Init Campaign Once" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- target "Test/edit/campaign-index.md", mode: "if_missing" -%}
        {%- frontmatter "initial" as phase -%}
        # Campaign Index
        Original seeded body
        ```
        """
      When I run command "rhizome:create-note-from-template"
      And I choose template "Init Campaign Once" in the template picker
      Then no modal should be open
      And the note "Test/edit/campaign-index.md" should exist on disk
      And the note "Test/edit/campaign-index.md" should contain "Original seeded body"
      And the note "Test/edit/campaign-index.md" should have frontmatter "phase" equal to "initial"
      Given a note "Test/edit/campaign-index.md" with content:
        """markdown
        ---
        phase: customized
        ---
        # Campaign Index
        Hand-edited vault content
        """
      When I run command "rhizome:create-note-from-template"
      And I choose template "Init Campaign Once" in the template picker
      Then no modal should be open
      And the note "Test/edit/campaign-index 1.md" should not exist on disk
      And the note "Test/edit/campaign-index.md" should contain "Hand-edited vault content"
      And the note "Test/edit/campaign-index.md" should not contain "Original seeded body"
      And the note "Test/edit/campaign-index.md" should have frontmatter "phase" equal to "customized"

  Rule: Multi-slot marker-scoped append and prepend stack entries cleanly, preserve sigils, and hide markers in Reading mode
    Scenario: Repeated marker-scoped append and prepend runs isolate slots, preserve . and ! sigils, ignore fenced/mid-line decoys, and stay P2-invisible in Reading mode
      Given a template "Log Scene" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- target "Test/edit/session-hub.md", mode: "append", marker: "scenes" -%}
        - Scene entry for {{ this.file.basename }}
        ```
        """
      And a template "Prepend Combat" in "Test/_rhizome" with content:
        """markdown
        ```rhizome active
        {%- target "Test/edit/session-hub.md", mode: "prepend", marker: "combat" -%}
        - Round ({{ this.properties.location }})
        ```
        """
      And a note "Test/edit/session-hub.md" with content:
        """markdown
        ---
        title: Session Hub
        ---
        %%.location:: Foundry%%

        ## Decoys
        Heading %% ◊append scenes %%
        ```markdown
        %% ◊append scenes %%
        %% ◊prepend combat %%
        ```

        ## Combat Feed
          %%. ◊prepend combat %%
        - Round (Baseline)

        ## Scene Chronicle
        - Scene Opening
         %%! ◊append scenes %%
        """
      When I run command "rhizome:create-note-from-template"
      And I choose template "Log Scene" in the template picker
      Then no modal should be open
      And in note "Test/edit/session-hub.md" text "- Scene Opening" should appear before "- Scene entry for session-hub"
      And in note "Test/edit/session-hub.md" text "- Scene entry for session-hub" should appear before " %%! ◊append scenes %%"
      And the note "Test/edit/session-hub.md" should contain "Heading %% ◊append scenes %%"
      When I run command "rhizome:create-note-from-template"
      And I choose template "Prepend Combat" in the template picker
      Then no modal should be open
      And the active workspace note should be "Test/edit/session-hub.md"
      And in note "Test/edit/session-hub.md" text "  %%. ◊prepend combat %%" should appear before "- Round (Foundry)"
      And in note "Test/edit/session-hub.md" text "- Round (Foundry)" should appear before "- Round (Baseline)"
      When I open "Test/edit/session-hub.md" in "Reading" mode
      Then no raw comment or inline property syntax should leak in Reading mode
      And the Reading mode prose should contain "Round (Foundry)"
      And the Reading mode prose should contain "Scene entry for session-hub"
      And the Reading mode prose should not contain "◊prepend"
      And the Reading mode prose should not contain "◊append"

  Rule: Creating a missing note via prepend/append seeds edge markers and implicit fallbacks respect YAML frontmatter
    Scenario: First append run creates note with seeded primaryLabel marker and implicit prepend fallback inserts after YAML frontmatter
      Given a template "Append Milestone" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- target "Test/edit/milestones.md", mode: "append", marker: "milestones" -%}
        - Milestone Alpha
        ```
        """
      And a template "Prepend Summary Fallback" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- target "Test/edit/milestones.md", mode: "prepend", marker: "summary" -%}
        {%- frontmatter "active" as status -%}
        Summary header ({{ this.properties.status }})
        ```
        """
      When I run command "rhizome:create-note-from-template"
      And I choose template "Append Milestone" in the template picker
      Then no modal should be open
      And the note "Test/edit/milestones.md" should exist on disk
      And in note "Test/edit/milestones.md" text "- Milestone Alpha" should appear before "%% ◊append milestones %%"
      When I run command "rhizome:create-note-from-template"
      And I choose template "Prepend Summary Fallback" in the template picker
      Then no modal should be open
      And the note "Test/edit/milestones.md" should have frontmatter "status" equal to "active"
      And in note "Test/edit/milestones.md" text "status: active" should appear before "%% ◊prepend summary %%"
      And in note "Test/edit/milestones.md" text "%% ◊prepend summary %%" should appear before "Summary header (active)"
      And in note "Test/edit/milestones.md" text "Summary header (active)" should appear before "- Milestone Alpha"

  Rule: Editing the focused active editor updates the live buffer and merges frontmatter without losing existing keys
    Scenario: Appending to the open active note updates the live editor buffer and overlays frontmatter cleanly
      Given a note "Test/edit/live-open.md" with content:
        """markdown
        ---
        owner: Ada
        status: draft
        ---
        %%.mood:: sharp%%

        # Live Open Note
        - Existing item
        %% ◊append %%
        """
      And a template "Update Open Note" in "Test/_rhizome" with content:
        """markdown
        ```rhizome active
        {%- target "Test/edit/live-open.md", mode: "append" -%}
        Before={{ this.properties.status }}|Mood={{ this.properties.mood }}
        {%- frontmatter "reviewed" as status -%}
        After={{ this.properties.status }}|Owner={{ this.properties.owner }}
        ```
        """
      When I open "Test/edit/live-open.md" in "Live Preview" mode
      And I run command "rhizome:create-note-from-template"
      And I choose template "Update Open Note" in the template picker
      Then no modal should be open
      And the active editor text should contain "Before=draft|Mood=sharp"
      And the active editor text should contain "After=reviewed|Owner=Ada"
      And the note "Test/edit/live-open.md" should have frontmatter "owner" equal to "Ada"
      And the note "Test/edit/live-open.md" should have frontmatter "status" equal to "reviewed"

  Rule: Invalid mode: and marker: combinations abort preflight with zero vault writes and open TemplateErrorModal
    Scenario: Multi-block template with invalid marker on create mode aborts all-or-nothing without creating earlier sibling notes
      Given a template "Invalid Marker Combo" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- target "Test/edit/never-created.md" -%}
        Healthy first block
        ```

        ```rhizome closed
        {%- target "Test/edit/bad-marker.md", mode: "create", marker: "scenes" -%}
        Invalid second block
        ```
        """
      When I run command "rhizome:create-note-from-template"
      And I choose template "Invalid Marker Combo" in the template picker
      Then the template error modal should show code "INVALID_TARGET_PATH_ARGS"
      And the note "Test/edit/never-created.md" should not exist on disk
      And the note "Test/edit/bad-marker.md" should not exist on disk
      When I click the "Close" button in the active modal
      Then no modal should be open
