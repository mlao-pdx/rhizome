Feature: Prose inline typing aids, authoring commands, and lint quick-fixes
  Rule: Rung 1 CDP typing aids pair sigiled comments, jump slots via :: and Tab, guard 50% %%, eat closers, and clean empty pairs on Backspace
    Scenario: Typing %%., %%!, and %%~ pairs closers, Backspace cleans empty pairs, :: and Tab hop ~ slots, and 50% %% guards closer runs
      Given a note "Test/prose-typing-aids.md" with content:
        """
        Lead 
        ```md
        Fence 
        ```
        Inline `◊ this.file.basename` end
        """
      And I open "Test/prose-typing-aids.md" in "Source" mode
      When I place the cursor at line 0 column 5
      And I type "%%." in the active editor
      Then the active editor text should contain "Lead %%.%%"
      When I press "Backspace"
      Then the active editor text should not contain "%%"
      When I type "%%!" in the active editor
      Then the active editor text should contain "Lead %%!%%"
      When I press "Backspace"
      And I type "%%~" in the active editor
      Then the active editor text should contain "Lead %%~::%%%%%%"
      When I type "ns:role::" in the active editor
      And I type "Scout" in the active editor
      And I press "Tab"
      And I type ". " in the active editor
      Then the active editor text should contain "Lead %%~ns:role::%%Scout%%%%. "
      When I type "%%.pct:: 50%" in the active editor
      Then the active editor text should contain "%%.pct:: 50% %%"
      When I type "%%" in the active editor
      Then the active editor text should contain "%%.pct:: 50% %%"
      And the active editor text should not contain "50%%%"
      And the active editor text should not contain "50% %%%"
      When I place the cursor at line 2 column 6
      And I type "%%." in the active editor
      Then the active editor text should contain "Fence %%."
      And the active editor text should not contain "Fence %%.%%"
      When I place the cursor at line 4 column 28
      And I press "Tab"
      Then the active editor should have cursor at line 4 column 29

  Rule: Prose inline authoring commands wrap selections, cycle visibility losslessly in one Undo step, and gate excluded ranges
    Scenario: Wrap selection as inline property and Cycle inline visibility mode convert carriers and PositionMarkers losslessly
      Given a note "Test/prose-inline-commands.md" with content:
        """
        Lead Ursula K. Le Guin tail
        Budget %%.Cost (USD):: 250 #finance%%
        - Author:: Frank Herbert
        Status %%.bddBang | Flag:: ready%%
          %% ◊prepend — top entries %%
        ```ts
        const blocked = 1;
        ```
        """
      And I open "Test/prose-inline-commands.md" in "Source" mode
      When I place the cursor at line 0 column 2
      Then the command "rhizome:cycle-inline-visibility-mode" should be unavailable
      When I select from line 0 column 5 to line 0 column 22
      Then the command "rhizome:wrap-selection-inline-property" should be available
      When I run command "rhizome:wrap-selection-inline-property"
      Then the active editor text should contain "Lead %%~::%%Ursula K. Le Guin%%%% tail"
      When I press "Mod+Z"
      Then the active editor text should contain "Lead Ursula K. Le Guin tail"
      When I select from line 0 column 0 to line 1 column 6
      Then the command "rhizome:wrap-selection-inline-property" should be unavailable
      When I place the cursor at line 6 column 4
      Then the command "rhizome:wrap-selection-inline-property" should be unavailable
      When I place the cursor at line 1 column 12
      Then the command "rhizome:cycle-inline-visibility-mode" should be available
      When I run command "rhizome:cycle-inline-visibility-mode"
      Then the active editor text should contain "Budget %%!Cost (USD):: 250 #finance%%"
      When I run command "rhizome:cycle-inline-visibility-mode"
      Then the active editor text should contain "Budget %%~Cost \(USD\)::%%250 #finance%%%%"
      When I run command "rhizome:cycle-inline-visibility-mode"
      Then the active editor text should contain "Budget %%.Cost (USD):: 250 #finance%%"
      When I place the cursor at line 2 column 4
      And I run command "rhizome:cycle-inline-visibility-mode"
      Then the active editor text should contain "- %%~Author::%%Frank Herbert%%%%"
      When I place the cursor at line 3 column 12
      And I run command "rhizome:cycle-inline-visibility-mode"
      Then the active editor text should contain "Status %%!bddBang | Flag:: ready%%"
      When I run command "rhizome:cycle-inline-visibility-mode"
      Then the active editor text should contain "Status %%.bddBang | Flag:: ready%%"
      When I place the cursor at line 4 column 6
      And I run command "rhizome:cycle-inline-visibility-mode"
      Then the active editor text should contain "  %%. ◊prepend — top entries %%"
      When I run command "rhizome:cycle-inline-visibility-mode"
      Then the active editor text should contain "  %%! ◊prepend — top entries %%"
      When I run command "rhizome:cycle-inline-visibility-mode"
      Then the active editor text should contain "  %% ◊prepend — top entries %%"

  Rule: Prose inline @codemirror/lint diagnostics suppress on caret touch, honor carrier-scoped classifiers, and apply 1-click quick-fixes
    Scenario: Caret-touch suppression hides touched diagnostics and Rung 1 clicks apply 1-click Diagnostic.actions quick-fixes
      Given a note "Test/prose-inline-lint.md" with content:
        """
        Safe line
        - Cost (USD):: 50
        %%.Cost (USD):: 50%%
        """
      And I open "Test/prose-inline-lint.md" in "Live Preview" mode
      When I place the cursor at line 0 column 0
      Then the editor should have no Rhizome lint diagnostics
      When I replace the editor content of the active note with:
        """
        Safe line
        %%.status: draft%%
        """
      And I place the cursor at line 1 column 5
      Then the editor should have no Rhizome lint diagnostics
      When I place the cursor at line 0 column 0
      Then the editor should report a Rhizome lint info with code "INLINE_PROPERTY_SYNTAX"
      And the editor should report a Rhizome lint quick-fix "Change ':' to '::'"
      When I hover the active lint underline
      And I click the lint quick-fix "Change ':' to '::'"
      Then the active editor text should contain "%%.status:: draft%%"
      And the editor should have no Rhizome lint diagnostics
      When I replace the editor content of the active note with:
        """
        Safe line
        %%~role:: Detective%%
        """
      And I place the cursor at line 0 column 0
      And I hover the active lint underline
      And I click the lint quick-fix "Move value into '~' content"
      Then the active editor text should contain "%%~role::%%Detective%%%%"
      And the editor should have no Rhizome lint diagnostics
      When I replace the editor content of the active note with:
        """
        Safe line
        %%.progress:: 50%%%
        """
      And I place the cursor at line 0 column 0
      And I hover the active lint underline
      And I click the lint quick-fix "Insert space before '%%'"
      Then the active editor text should contain "%%.progress:: 50% %%"
      And the editor should have no Rhizome lint diagnostics
      When I replace the editor content of the active note with:
        """
        Safe line
        %% ◊preprend — top %%
        """
      And I place the cursor at line 0 column 0
      And I hover the active lint underline
      And I click the lint quick-fix "Change to '◊prepend'"
      Then the active editor text should contain "%% ◊prepend — top %%"
      And the editor should have no Rhizome lint diagnostics
      When I replace the editor content of the active note with:
        """
        Safe line
        %%
        Hidden prose to EOF
        """
      And I place the cursor at line 0 column 0
      Then the editor should report a Rhizome lint warning with code "INLINE_COMMENT_UNCLOSED"
