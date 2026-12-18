Feature: Collapsed ! Live Preview atomic caret stops, Backspace/Delete filters, and IME composition freeze
  Rule: Collapsed ! inline properties and ! PositionMarkers form single-caret-stop atomic clusters in Live Preview while preserving line breaks
    Scenario: Single-stop ArrowRight/ArrowLeft traversal across single and adjacent ! properties and standalone ! PositionMarkers, plus arrival-side typing and bare-caret Backspace/Delete
      Given a note "Test/bang-atomic-caret.md" with content:
        """
        ab%%!k1:: 1%%%%!k2:: 2%%cd
        %%! ◊append — hidden slot %%
        tail
        """
      And I open "Test/bang-atomic-caret.md" in "Source" mode
      Then Live Preview should have no inline property decorations
      When I switch the active note to "Live Preview" mode
      And I place the cursor at line 0 column 0
      Then Live Preview should have inline decorations:
        | kind        | text                         |
        | bang-prop   | %%!k1:: 1%%                  |
        | bang-prop   | %%!k2:: 2%%                  |
        | bang-marker | %%! ◊append — hidden slot %% |
      When I press "ArrowRight"
      And I press "ArrowRight"
      Then the active editor should have cursor at line 0 column 2
      When I press "ArrowRight"
      Then the active editor should have cursor at line 0 column 25
      And Live Preview should have inline decorations:
        | kind        | text                         |
        | bang-prop   | %%!k1:: 1%%                  |
        | bang-prop   | %%!k2:: 2%%                  |
        | bang-marker | %%! ◊append — hidden slot %% |
      When I press "ArrowLeft"
      Then the active editor should have cursor at line 0 column 24
      When I type "R" in the active editor
      Then the active editor text should contain "ab%%!k1:: 1%%%%!k2:: 2%%Rcd"
      When I place the cursor at line 0 column 1
      And I press "ArrowRight"
      Then the active editor should have cursor at line 0 column 2
      When I type "L" in the active editor
      Then the active editor text should contain "abL%%!k1:: 1%%%%!k2:: 2%%Rcd"
      When I press "Delete"
      Then the active editor text should contain "abL%%!k1:: 1%%%%!k2:: 2%%cd"
      When I place the cursor at line 0 column 26
      And I press "ArrowLeft"
      Then the active editor should have cursor at line 0 column 25
      When I press "Backspace"
      Then the active editor text should contain "ab%%!k1:: 1%%%%!k2:: 2%%cd"
      When I place the cursor at line 0 column 26
      And I press "ArrowRight"
      Then the active editor should have cursor at line 1 column 0
      When I press "ArrowRight"
      Then the active editor should have cursor at line 2 column 0
      When I press "ArrowLeft"
      Then the active editor should have cursor at line 1 column 28
      When I press "ArrowLeft"
      Then the active editor should have cursor at line 0 column 26

  Rule: Range selections, programmatic jumps, live creation, and IME composition freeze govern ! reveal and re-collapse safely
    Scenario: Shift+ArrowRight reveals collapsed !, live %%! authoring stays open until untouched, and active IME composition freezes ! visibility
      Given a note "Test/bang-reveal-and-ime.md" with content:
        """
        Lead %%!secret:: 42%% end
        Fresh 
        """
      And I open "Test/bang-reveal-and-ime.md" in "Live Preview" mode
      And I place the cursor at line 0 column 5
      Then Live Preview should have inline decorations:
        | kind      | text             |
        | bang-prop | %%!secret:: 42%% |
      When I press "Shift+ArrowRight"
      Then the active editor should have selected texts:
        | %%!secret:: 42%% |
      And Live Preview should have no inline property decorations
      When I place the cursor at line 0 column 0
      Then Live Preview should have inline decorations:
        | kind      | text             |
        | bang-prop | %%!secret:: 42%% |
      When I place the cursor at line 0 column 8
      Then Live Preview should have no inline property decorations
      When I place the cursor at line 1 column 6
      Then Live Preview should have inline decorations:
        | kind      | text             |
        | bang-prop | %%!secret:: 42%% |
      When I type "%%!note:: ok" in the active editor
      Then the active editor text should contain "Fresh %%!note:: ok%%"
      And Live Preview should have inline decorations:
        | kind      | text             |
        | bang-prop | %%!secret:: 42%% |
      When I press "Tab"
      And I type " done" in the active editor
      Then Live Preview should have inline decorations:
        | kind      | text             |
        | bang-prop | %%!secret:: 42%% |
        | bang-prop | %%!note:: ok%%   |
      When I place the cursor at line 0 column 5
      And I start IME composition "にほん" in the active editor
      Then Live Preview IME composition freeze should be active
      And Live Preview should have inline decorations:
        | kind      | text             |
        | bang-prop | %%!secret:: 42%% |
        | bang-prop | %%!note:: ok%%   |
      When I commit IME composition "日本" in the active editor
      Then Live Preview IME composition freeze should be inactive
      And the active editor text should contain "Lead 日本%%!secret:: 42%% end"
      And Live Preview should have inline decorations:
        | kind      | text             |
        | bang-prop | %%!secret:: 42%% |
        | bang-prop | %%!note:: ok%%   |
