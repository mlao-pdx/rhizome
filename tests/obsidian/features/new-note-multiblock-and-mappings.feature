Feature: Multi-block NewNoteFromTemplate commits, empty-body edit guard, and Folder templates settings

  Background:
    Given the Rhizome folder is set to "Test/_rhizome"
    And the default new-note folder source is "fallback"
    And the fallback new-note folder is set to "Test/Out"

  Rule: Folder templates and Excluded folders sort naturally, filter template suggestions, and validate inline
    Scenario: Folder templates Settings UI add, update in place, remove, natural sorting, suggest filtering, and validation
      Given a template "Sprint 10" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        Ten
        ```
        """
      And a template "Sprint 2" in "Test/_rhizome" with content:
        """markdown
        ```rhizome-sample closed
        Two
        ```
        """
      And a note "Test/_rhizome/templates/Excluded001.md" with content:
        """markdown
        ---
        ◊Rhizome:
          "001": "Do not index or query."
        ---
        ```rhizome closed
        Hidden
        ```
        """
      And a note "Test/_rhizome/templates/NoBlocks.md" with content:
        """markdown
        # Prose without codeblocks
        """
      When I open the Rhizome settings tab
      And I focus the Folder templates template input with query ""
      Then the active suggestion popup should list "Sprint 2"
      And the active suggestion popup should list "Sprint 10"
      And the active suggestion popup should not list "Excluded001"
      When I close the active suggestion popup
      And I add folder "/" with template "Sprint 2" via the Folder templates setting UI
      Then the Folder templates setting should show a validation error
      When I add folder ".obsidian" with template "Sprint 2" via the Folder templates setting UI
      Then the Folder templates setting should show a validation error
      When I add folder "Test/_rhizome/templates" with template "Sprint 2" via the Folder templates setting UI
      Then the Folder templates setting should show a validation error
      When I add folder "Test/Projects" with template "MissingTpl" via the Folder templates setting UI
      Then the Folder templates setting should show a validation error
      When I add folder "Test/Projects" with template "NoBlocks" via the Folder templates setting UI
      Then the Folder templates setting should show a validation error
      When I add folder "Test/Projects" with template "Excluded001" via the Folder templates setting UI
      Then the Folder templates setting should show a validation error
      And the Folder templates UI list should be empty
      When I add folder "Test/Projects/Sprint 10" with template "Sprint 10" via the Folder templates setting UI
      And I add folder "Test/Projects/Sprint 2" with template "Sprint 2" via the Folder templates setting UI
      And I add folder "Test/Projects" with template "Sprint 2" via the Folder templates setting UI
      Then the Folder templates UI list should be:
        | Test/Projects           | Sprint 2  |
        | Test/Projects/Sprint 2  | Sprint 2  |
        | Test/Projects/Sprint 10 | Sprint 10 |
      When I add folder "Test/projects" with template "Test/_rhizome/templates/Sprint 10.md" via the Folder templates setting UI
      And I remove "Test/Projects/Sprint 2" via the Folder templates setting UI
      Then the Folder templates UI list should be:
        | Test/projects           | Sprint 10 |
        | Test/Projects/Sprint 10 | Sprint 10 |
      And the saved folder templates should be:
        | Test/projects           | Sprint 10 |
        | Test/Projects/Sprint 10 | Sprint 10 |
      When I add "Test/Sprint 10" via the Excluded folders setting UI
      And I add "Test/Sprint 2" via the Excluded folders setting UI
      Then the Excluded folders UI list under Test should be:
        | Test/Sprint 2  |
        | Test/Sprint 10 |
      When I close the Settings modal

  Rule: Create new note from template auto-selects longest-prefix Folder templates while Create new note from chosen template always opens the picker
    Scenario: Longest-prefix subfolder override, fallback-folder matching, explicit-picker command, and missing-template Notice fallback
      Given a note "Test/Projects/2026/Q4/Kickoff.md" with content:
        """markdown
        # Kickoff
        """
      And a template "ProjectDefault" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        Parent={{ this.file.path }}
        ```
        """
      And a template "AnnualProject" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        Deep={{ this.file.path }}
        ```
        """
      And a template "ManualChoice" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        Manual={{ this.file.path }}
        ```
        """
      And the default new-note folder source is "activeNote"
      And folder template "Test/Projects" is mapped to "ProjectDefault"
      And folder template "Test/Projects/2026" is mapped to "AnnualProject"
      And I open "Test/Projects/2026/Q4/Kickoff.md" in "Live Preview" mode
      When I run command "rhizome:create-note-from-template"
      Then no modal should be open
      And the note "Test/Projects/2026/Q4/untitled.md" should exist on disk
      And the note "Test/Projects/2026/Q4/untitled.md" should contain "Deep=Test/Projects/2026/Q4/untitled.md"
      When I run command "rhizome:create-note-from-chosen-template"
      Then the template picker modal should be open
      When I choose template "ManualChoice" in the template picker
      Then no modal should be open
      And the note "Test/Projects/2026/Q4/untitled 1.md" should exist on disk
      And the note "Test/Projects/2026/Q4/untitled 1.md" should contain "Manual=Test/Projects/2026/Q4/untitled 1.md"
      Given the default new-note folder source is "fallback"
      And the fallback new-note folder is set to "Test/Inbox"
      And folder template "Test/Inbox" is mapped to "ProjectDefault"
      And an empty workspace tab is active
      When I run command "rhizome:create-note-from-template"
      Then no modal should be open
      And the note "Test/Inbox/untitled.md" should exist on disk
      And the note "Test/Inbox/untitled.md" should contain "Parent=Test/Inbox/untitled.md"
      When I move "Test/_rhizome/templates/ProjectDefault.md" to trash
      And I run command "rhizome:create-note-from-template"
      Then the template picker modal should be open
      And an Obsidian notice containing "ProjectDefault" should be visible
      When I dismiss the active modal
      Then the saved folder templates should be:
        | Test/Inbox         | ProjectDefault |
        | Test/Projects      | ProjectDefault |
        | Test/Projects/2026 | AnnualProject  |

  Rule: Empty-body prepend and append blocks update YAML frontmatter with zero added body newlines or fallback markers
    Scenario: Frontmatter-only append and prepend edits preserve exact body bytes and place post-frontmatter cursor
      Given a note "Test/Notes/ExistingLog.md" with content:
        """markdown
        ---
        status: open
        ---
        First line
        Last line
        """
      And a template "FmOnlyAppend" in "Test/_rhizome" with content:
        """markdown
        ```rhizome active
        {%- target "Test/Notes/ExistingLog", mode: "append", marker: "log" -%}
        {%- frontmatter "done" as status, 3 as count -%}
        ```
        """
      When I run command "rhizome:create-note-from-template"
      And I choose template "FmOnlyAppend" in the template picker
      Then no modal should be open
      And the active workspace note should be "Test/Notes/ExistingLog.md"
      And the note "Test/Notes/ExistingLog.md" should have frontmatter "status" equal to "done"
      And the note "Test/Notes/ExistingLog.md" should have frontmatter "count" equal to "3"
      And the note "Test/Notes/ExistingLog.md" should not contain "◊append"
      And the note "Test/Notes/ExistingLog.md" body should exactly equal:
        """markdown
        First line
        Last line
        """
      And the active editor should have cursor at line 4 column 0

  Rule: Multi-block templates concatenate InsertBlocks into one note and ignore InsertBlocks when any CreateBlock is present
    Scenario: Concatenated InsertBlocks share input, staged frontmatter, heading depth, TabMode, and shifted cursors while mixed CreateBlock templates ignore InsertBlocks
      Given a template "Multi Insert" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- prompt "" as topic -%}
        {%- frontmatter @input.topic as topic, "Draft" as stage -%}
        Lead {% cursor "alpha" %} ({{ this.file.basename }})
        ```

        ```rhizome closed
        {%- frontmatter "Ready" as stage -%}
        Mid={{ @input.topic }}|Prev={{ @frontmatter.stage }}
        ```

        ```rhizome active
        Final={{ this.properties.topic }}/{{ this.properties.stage }}|{% cursor "omega" %}
        ```
        """
      And a template "Mixed Create And Insert" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- target "Test/Out/NamedCreate" -%}
        Created={{ @target }}
        ```

        ```rhizome active
        Ignored={{ @target }}
        ```
        """
      When I run command "rhizome:create-note-from-template"
      Then the template picker modal should be open
      And the template picker item "Multi Insert" should show badge "3 blocks"
      When I choose template "Multi Insert" in the template picker
      Then the prompt modal should be open
      When I set prompt field "topic" to "Architecture"
      And I click the "Submit" button in the active modal
      Then no modal should be open
      And the active workspace note should be "Test/Out/untitled.md"
      And the note "Test/Out/untitled.md" should have frontmatter "topic" equal to "Architecture"
      And the note "Test/Out/untitled.md" should have frontmatter "stage" equal to "Ready"
      And the note "Test/Out/untitled.md" body should exactly equal:
        """markdown
        Lead alpha (untitled)

        Mid=Architecture|Prev=Ready

        Final=Architecture/Ready|omega
        """
      And the active editor should have selected texts:
        | alpha |
        | omega |
      When I run command "rhizome:create-note-from-template"
      And I choose template "Mixed Create And Insert" in the template picker
      Then no modal should be open
      And the note "Test/Out/NamedCreate.md" should exist on disk
      And the note "Test/Out/NamedCreate.md" should contain "Created=Test/Out/NamedCreate.md"
      And the note "Test/Out/untitled 1.md" should not exist on disk
