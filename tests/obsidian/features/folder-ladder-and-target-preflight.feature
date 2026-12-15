Feature: Configurable fallback folder ladder rung, case-canonical folder creation, and target preflight

  Background:
    Given the Rhizome folder is set to "Test/_rhizome"

  Rule: Fallback new-note folder setting validates inline, filters suggestions, updates live previews, and serves as the terminal ladder rung
    Scenario: Fallback folder setting UI, suggest filtering, validation, reactive preview invalidation, and open-less deferral
      Given a folder "Test/inbox-existing" exists
      And a template "Ladder Preview" in "Test/_rhizome" with content:
        """markdown
        # Ladder Preview

        ```rhizome
        {{ @template.folders.fallback }} | {{ @template.folders.default }} | {{ @target }}
        ```
        """
      And a template "Openless Fallback Create" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- target (@template.folders.obsidianFiles | append: "/FromLadder") -%}
        Folder={{ @template.folders.obsidianFiles }}
        ```
        """
      When I open "Test/_rhizome/templates/Ladder Preview.md" in "Live Preview" mode
      And I open the Rhizome settings tab
      And I focus the Fallback new-note folder setting UI with query ""
      Then the active suggestion popup should list "Test/inbox-existing"
      And the active suggestion popup should not list "Test/_rhizome"
      When I close the active suggestion popup
      And I enter ".obsidian" in the Fallback new-note folder setting UI
      Then the Fallback new-note folder setting should show a validation error
      And the saved fallback new-note folder should be ""
      When I enter "Test/_rhizome/templates" in the Fallback new-note folder setting UI
      Then the Fallback new-note folder setting should show a validation error
      And the saved fallback new-note folder should be ""
      When I enter "Test/inbox/uncreated" in the Fallback new-note folder setting UI
      And I select "fallback" in the Default new-note folder setting UI
      Then the saved fallback new-note folder should be "Test/inbox/uncreated"
      When I close the Settings modal
      Then the rendered Rhizome block should contain "Test/inbox/uncreated | Test/inbox/uncreated | Test/inbox/uncreated/untitled.md"
      Given the default new-note folder source is "obsidianFiles"
      And an empty workspace tab is active
      When I run command "rhizome:create-note-from-template"
      And I choose template "Openless Fallback Create" in the template picker
      Then the note "Test/inbox/uncreated/FromLadder.md" should exist on disk
      And the note "Test/inbox/uncreated/FromLadder.md" should contain "Folder=Test/inbox/uncreated"

  Rule: Target folder ancestors canonicalize case-insensitively on disk and across blocks without EEXIST crashes
    Scenario: Case-insensitive existing folder reuse without EEXIST and missing nested subfolder creation
      Given a folder "Test/Projects" exists
      And a template "Case Canonical Create" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- target "test/projects/2026/sprint-1/Kickoff" -%}
        Kickoff={{ this.file.path }}|{{ @target }}
        ```

        ```rhizome closed
        {%- target "TEST/PROJECTS/2026/SPRINT-1/Followup" -%}
        Followup={{ this.file.path }}|{{ @target }}
        ```
        """
      When I run command "rhizome:create-note-from-template"
      And I choose template "Case Canonical Create" in the template picker
      Then no modal should be open
      And the note "Test/Projects/2026/sprint-1/Kickoff.md" should exist on disk
      And the note "Test/Projects/2026/sprint-1/Kickoff.md" should contain "Kickoff=Test/Projects/2026/sprint-1/Kickoff.md|Test/Projects/2026/sprint-1/Kickoff.md"
      And the note "Test/Projects/2026/sprint-1/Followup.md" should exist on disk
      And the note "Test/Projects/2026/sprint-1/Followup.md" should contain "Followup=Test/Projects/2026/sprint-1/Followup.md|Test/Projects/2026/sprint-1/Followup.md"

  Rule: Pass 2 rejects file-obstructed parent folders and exact-mode leaf folder obstructions while renaming create-mode leaf folder collisions
    Scenario: File-obstructed parent folders, intra-pass file/folder conflicts, and leaf folder obstruction
      Given a note "Test/Blocker.md" with content:
        """markdown
        # Blocker
        """
      And a folder "Test/Projects/LeafDir.md" exists
      And a template "Obstructed By File" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- target "Test/Projects/NeverWritten" -%}
        Sibling
        ```

        ```rhizome closed
        {%- target "Test/Blocker.md/Child" -%}
        Blocked
        ```
        """
      And a template "Intra Pass Conflict" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- target "Test/Projects/Shared.md" -%}
        Block zero note
        ```

        ```rhizome closed
        {%- target "Test/Projects/Shared.md/Inside" -%}
        Block one child
        ```
        """
      And a template "Leaf Folder Create" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- target "Test/Projects/LeafDir.md" -%}
        Renamed around folder
        ```
        """
      And a template "Leaf Folder IfMissing" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- target "Test/Projects/LeafDir.md", mode: "if_missing" -%}
        Must fail
        ```
        """
      And a template "Leaf Folder Append" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- target "Test/Projects/LeafDir.md", mode: "append" -%}
        Must fail
        ```
        """
      When I run command "rhizome:create-note-from-template"
      And I choose template "Obstructed By File" in the template picker
      Then the template error modal should show code "INVALID_TARGET_PATH"
      And the template error modal issue should contain "Test/Blocker.md"
      And the note "Test/Projects/NeverWritten.md" should not exist on disk
      When I click the "Close" button in the active modal
      Then no modal should be open
      When I run command "rhizome:create-note-from-template"
      And I choose template "Intra Pass Conflict" in the template picker
      Then the template error modal should show code "INVALID_TARGET_PATH"
      And the note "Test/Projects/Shared.md" should not exist on disk
      When I click the "Close" button in the active modal
      Then no modal should be open
      When I run command "rhizome:create-note-from-template"
      And I choose template "Leaf Folder Create" in the template picker
      Then no modal should be open
      And the note "Test/Projects/LeafDir 1.md" should exist on disk
      When I run command "rhizome:create-note-from-template"
      And I choose template "Leaf Folder IfMissing" in the template picker
      Then the template error modal should show code "INVALID_TARGET_PATH"
      When I click the "Close" button in the active modal
      When I run command "rhizome:create-note-from-template"
      And I choose template "Leaf Folder Append" in the template picker
      Then the template error modal should show code "INVALID_TARGET_PATH"
      When I click the "Close" button in the active modal
      Then no modal should be open
