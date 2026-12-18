Feature: Live Preview inline property decorations, hover tooltips, touch-to-reveal, and plain-comment collapse
  Rule: Live Preview decorates ~, ., bare, and . PositionMarkers while Source mode shows full raw syntax
    Scenario: Collapsed Live Preview decorations, hover tooltips on . property and . PositionMarker badges, independent ~ touch-to-reveal, and click-to-reveal
      Given a note "Test/inline-property-live-preview.md" with content:
        """
        Safe line
        Lead %%~role::%%Scout%%%% and %%.status > review:: draft%% end
        - Author:: Ursula K. Le Guin
        - Empty::   
        %%. ◊prepend — top entries %%
        """
      And I open "Test/inline-property-live-preview.md" in "Source" mode
      Then Live Preview should have no inline property decorations
      When I switch the active note to "Live Preview" mode
      And I place the cursor at line 0 column 0
      Then Live Preview should have inline decorations:
        | kind               | text                          |
        | pair-hidden-delim  | %%~role::%%                   |
        | pair-content       | Scout                         |
        | pair-hidden-delim  | %%%%                          |
        | dot-prop           | %%.status > review:: draft%%  |
        | bare-content       | Ursula K. Le Guin             |
        | bare-empty         | ::                            |
        | position-marker    | %%. ◊prepend — top entries %% |
      When I hover the "dot property" badge at index 0
      Then an active tooltip should contain "status > review: draft"
      And the active editor should have cursor at line 0 column 0
      When I hover the "position marker" badge at index 0
      Then an active tooltip should contain "◊prepend — top entries"
      And the active editor should have cursor at line 0 column 0
      When I place the cursor at line 1 column 9
      Then Live Preview should have inline decorations:
        | kind               | text                          |
        | pair-content       | Scout                         |
        | pair-hidden-delim  | %%%%                          |
        | dot-prop           | %%.status > review:: draft%%  |
        | bare-content       | Ursula K. Le Guin             |
        | bare-empty         | ::                            |
        | position-marker    | %%. ◊prepend — top entries %% |
      When I place the cursor at line 1 column 21
      Then Live Preview should have inline decorations:
        | kind               | text                          |
        | pair-hidden-delim  | %%~role::%%                   |
        | pair-content       | Scout                         |
        | dot-prop           | %%.status > review:: draft%%  |
        | bare-content       | Ursula K. Le Guin             |
        | bare-empty         | ::                            |
        | position-marker    | %%. ◊prepend — top entries %% |
      When I place the cursor at line 0 column 0
      And I click the "dot property" badge at index 0
      Then the active editor should have cursor at line 1 column 50
      And Live Preview should have inline decorations:
        | kind               | text                          |
        | pair-hidden-delim  | %%~role::%%                   |
        | pair-content       | Scout                         |
        | pair-hidden-delim  | %%%%                          |
        | bare-content       | Ursula K. Le Guin             |
        | bare-empty         | ::                            |
        | position-marker    | %%. ◊prepend — top entries %% |

  Rule: Opt-in plain single-line comment collapsing toggles via Settings and command while keeping PositionMarkers distinct and preserving block comments and lint diagnostics
    Scenario: Toggling Collapse plain comments in Live Preview via Settings and command collapses single-line plain comments and plain PositionMarkers only
      Given a note "Test/plain-comment-collapse.md" with content:
        """
        Safe line
        Prose %% editorial note %% tail
        %% ◊append — bottom slot %%
        %%.status: draft%%
        %%.progress:: 50%%%
        %%
        Multi-line block comment
        %%
        """
      And I open "Test/plain-comment-collapse.md" in "Live Preview" mode
      And I place the cursor at line 0 column 0
      Then plain comment collapsing should be disabled
      And Live Preview should have no inline property decorations
      And the editor should report a Rhizome lint info with code "INLINE_PROPERTY_SYNTAX"
      And the editor should report a Rhizome lint info with code "INLINE_CLOSER_HAZARD"
      When I open the Rhizome settings tab
      Then the Collapse plain comments setting UI should be unchecked
      When I toggle plain comment collapsing in Settings
      Then the Collapse plain comments setting UI should be checked
      And plain comment collapsing should be enabled
      When I close the Settings modal
      Then Live Preview should have inline decorations:
        | kind            | text                        |
        | plain-comment   | %% editorial note %%        |
        | position-marker | %% ◊append — bottom slot %% |
      And the editor should report a Rhizome lint info with code "INLINE_PROPERTY_SYNTAX"
      And the editor should report a Rhizome lint info with code "INLINE_CLOSER_HAZARD"
      When I hover the "plain comment" badge at index 0
      Then an active tooltip should contain "editorial note"
      When I hover the "position marker" badge at index 0
      Then an active tooltip should contain "◊append — bottom slot"
      When I run command "rhizome:toggle-plain-comment-collapse"
      Then plain comment collapsing should be disabled
      And Live Preview should have no inline property decorations
      When I run command "rhizome:toggle-plain-comment-collapse"
      Then plain comment collapsing should be enabled
      And Live Preview should have inline decorations:
        | kind            | text                        |
        | plain-comment   | %% editorial note %%        |
        | position-marker | %% ◊append — bottom slot %% |
