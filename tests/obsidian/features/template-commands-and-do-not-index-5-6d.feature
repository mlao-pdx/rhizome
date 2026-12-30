Feature: Chunk 5.6d RhizomeCommand palette commands, RhizomeDoNotIndex opt-out, frontmatter lints, and frontmatter-free logs

  Background:
    Given the Rhizome folder is set to "Test/_rhizome"

  Rule: RhizomeCommand registers rename-stable Command Palette commands that bypass the template picker and honor RhizomeDoNotIndex
    Scenario: RhizomeCommand registers create and insert commands, preserves exact command IDs across renames, executes directly, and unregisters on RhizomeDoNotIndex or trash
      Given a note "Test/_rhizome/templates/Quick/Daily.md" with content:
        """markdown
        ---
        RhizomeCommand:
          - create
          - insert
        ---
        ```rhizome closed
        {%- target "Test/c56d/created-daily.md" -%}
        CreatedViaCommand
        ```

        ```rhizome
        InsertedViaCommand
        ```
        """
      And a note "Test/c56d/host.md" with content:
        """markdown
        Host start
        """
      Then the template command "Create new note from template: Quick/Daily" should be registered
      And the template command "Insert from template: Quick/Daily" should be registered
      When I record the command ID for template command "Create new note from template: Quick/Daily" as "dailyCreate"
      And I record the command ID for template command "Insert from template: Quick/Daily" as "dailyInsert"
      When I rename "Test/_rhizome/templates/Quick/Daily.md" to "Test/_rhizome/templates/Journal/Morning.md"
      Then the template command "Create new note from template: Quick/Daily" should not be registered
      And the template command "Create new note from template: Journal/Morning" should be registered
      And the template command "Insert from template: Journal/Morning" should be registered
      And the template command "Create new note from template: Journal/Morning" should have the same command ID as "dailyCreate"
      And the template command "Insert from template: Journal/Morning" should have the same command ID as "dailyInsert"
      When I run registered template command "Create new note from template: Journal/Morning"
      Then no modal should be open
      And the note "Test/c56d/created-daily.md" should contain "CreatedViaCommand"
      When I open "Test/c56d/host.md" in "Live Preview" mode
      And I place the cursor at line 1 column 10
      And I run registered template command "Insert from template: Journal/Morning"
      Then no modal should be open
      And the active editor text should contain "InsertedViaCommand"
      When I open "Test/_rhizome/templates/Journal/Morning.md" in "Source" mode
      Then the view should render capability badge "command" with color "success"
      When I replace the editor content of the active note with:
        """markdown
        ---
        RhizomeDoNotIndex: true
        RhizomeCommand: create
        ---
        ```rhizome
        Hidden
        ```
        """
      Then the view should render no capability badges
      When I move "Test/_rhizome/templates/Journal/Morning.md" to trash
      Then the template command "Create new note from template: Journal/Morning" should not be registered
      And the template command "Insert from template: Journal/Morning" should not be registered

  Rule: CM6 frontmatter lints warn on RhizomeCommand typos with 1-click quick-fixes and warn when placed outside templates
    Scenario: Single-edit-distance RhizomeCommand typo offers 1-click quick-fix and updates the command capability badge from warning to success
      Given a note "Test/_rhizome/templates/LintTpl.md" with content:
        """markdown
        ---
        RhizomeCommand: insret
        ---
        ```rhizome
        Body snippet
        ```
        """
      And a note "Test/c56d/outside-cmd.md" with content:
        """markdown
        ---
        RhizomeCommand: create
        ---
        Regular note
        """
      When I open "Test/c56d/outside-cmd.md" in "Source" mode
      Then the editor should report a Rhizome lint warning with code "RHIZOME_COMMAND_WARNING"
      When I open "Test/_rhizome/templates/LintTpl.md" in "Source" mode
      Then the editor should report a Rhizome lint warning with code "RHIZOME_COMMAND_WARNING"
      And the editor should report a Rhizome lint quick-fix "Change to 'insert'"
      And the view should render capability badge "command" with color "warning"
      When I hover the active lint underline
      And I click the lint quick-fix "Change to 'insert'"
      Then the active editor text should contain "RhizomeCommand: insert"
      And the editor should have no Rhizome lint diagnostics
      And the view should render capability badge "command" with color "success"

  Rule: Diagnostic log segments write frontmatter-free Markdown tables and | content blocks reading <rhizomeFolder>/logs/**
    Scenario: Enabling diagnostic logging writes clean Markdown table segments without YAML frontmatter and | content excludes logs by path
      Given diagnostic logging is enabled
      And a note "Test/_rhizome/logs/9999999999999.md" with content:
        """markdown
        | Timestamp | Level | Source | Duration | Count | Description | ‼️Description‼️ |
        | :--- | :--- | :--- | ---: | ---: | :--- | :--- |
        | 2026-12-30T00:00:00Z | DEBUG | plugin | | | SECRET_LOG_ROW | SECRET_LOG_ROW |
        """
      And a note "Test/c56d/read-log.md" with content:
        """markdown
        ```rhizome
        {{ "Test/_rhizome/logs/9999999999999.md" | content | default: "BLOCKED_LOG" }}
        ```
        """
      When I open the Rhizome settings tab
      And I click "Rebuild index" in Rhizome settings
      And I close the Settings modal
      Then diagnostic log files in the Test Rhizome folder should be present
      And the latest diagnostic log file in the Test Rhizome folder should have no YAML frontmatter
      When I open "Test/c56d/read-log.md" in "Reading" mode
      Then the rendered Rhizome block should contain "BLOCKED_LOG"
      And the rendered Rhizome block should not contain "SECRET_LOG_ROW"
