Feature: Read-only Inline Properties Sidebar live sync, row jump, and tab tracking
  Rule: Show inline properties opens idempotently, extracts live inline data properties while omitting PositionMarkers, syncs active caret rows, and jumps into properties across Live Preview and Reading view
    Scenario: Idempotent open, multi-carrier extraction, live unsaved typing, caret row sync, and click-to-jump across Live Preview and Reading view
      Given a note "Test/sidebar-main.md" with content:
        """
        Safe intro line
        Lead %%.owner:: Ada%% and %%!secret > ops:: hush #sec%% tail
        %% ◊prepend — inbox %%
        %%~highlight > (Chapter 1 | systems)::%%Resilient%%%%
        - status:: active
        - blank:: 
        Legacy [score:: 42] end
        """
      And I open "Test/sidebar-main.md" in "Live Preview" mode
      And I place the cursor at line 0 column 0
      When I run command "rhizome:show-inline-properties"
      And I run command "rhizome:show-inline-properties"
      Then the Inline Properties sidebar should have 1 open leaf
      And the Inline Properties sidebar should track note "sidebar-main"
      And the Inline Properties sidebar active row indices should be "none"
      And the Inline Properties sidebar should show rows:
        | line | key       | contexts  | value     |
        | 2    | owner     |           | Ada       |
        | 2    | secret    | ops       | hush #sec |
        | 4    | highlight | Chapter 1 | Resilient |
        | 4    | highlight | systems   | Resilient |
        | 5    | status    |           | active    |
        | 6    | blank     |           | null      |
        | 7    | score     |           | 42        |
      When I place the cursor at line 3 column 0
      Then the Inline Properties sidebar active row indices should be "2, 3"
      When I place the cursor at line 4 column 17
      And I type " now" in the active editor
      Then the Inline Properties sidebar active row indices should be "4"
      And the Inline Properties sidebar should show rows:
        | line | key       | contexts  | value      |
        | 2    | owner     |           | Ada        |
        | 2    | secret    | ops       | hush #sec  |
        | 4    | highlight | Chapter 1 | Resilient  |
        | 4    | highlight | systems   | Resilient  |
        | 5    | status    |           | active now |
        | 6    | blank     |           | null       |
        | 7    | score     |           | 42         |
      When I click row 1 in the Inline Properties sidebar
      Then the active editor should have cursor at line 1 column 29
      And the Inline Properties sidebar active row indices should be "0, 1"
      When I click row 4 in the Inline Properties sidebar
      Then the active editor should have cursor at line 4 column 10
      And the Inline Properties sidebar active row indices should be "4"
      When I click the Inline Properties sidebar header
      Then the Inline Properties sidebar should track note "sidebar-main"
      When I switch the active note to "Reading" mode
      Then the Inline Properties sidebar active row indices should be "none"
      When I click row 6 in the Inline Properties sidebar
      Then the active note view mode should be "Live Preview"
      And the active editor should have cursor at line 6 column 8
      And the Inline Properties sidebar active row indices should be "6"

    Scenario: Switching between Markdown tabs, empty-property notes, and an empty workspace tab
      Given a note "Test/sidebar-alpha.md" with content:
        """
        %%.project:: Orion%%
        """
      And a note "Test/sidebar-plain.md" with content:
        """
        Plain prose with no inline properties.
        %% ◊append — log %%
        """
      And I open "Test/sidebar-alpha.md" in "Live Preview" mode
      When I run command "rhizome:show-inline-properties"
      Then the Inline Properties sidebar should track note "sidebar-alpha"
      And the Inline Properties sidebar should show rows:
        | line | key     | contexts | value |
        | 1    | project |          | Orion |
      When I open "Test/sidebar-plain.md" in "Live Preview" mode
      Then the Inline Properties sidebar should track note "sidebar-plain"
      And the Inline Properties sidebar should show empty message "No inline properties in this note."
      When an empty workspace tab is active
      Then the Inline Properties sidebar should show empty message "Open a Markdown note to view its inline properties."
