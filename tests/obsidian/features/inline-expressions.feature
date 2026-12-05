Feature: Baseline inline expression UX, insertion command, and suggest popup

  Rule: Live Preview widget lifecycle, empty and error states, and lint diagnostics
    Scenario: Cursor movement toggles raw inline source in Live Preview while empty expressions show a badge only in Live Preview
      Given a note "Test/inline-ux/lifecycle.md" with content:
        """markdown
        ---
        phase: active
        blank: ""
        ---

        # Inline Lifecycle

        Phase: `◊ @this.properties.phase | upper`

        Empty: `◊ @this.properties.blank`
        """
      When I open "Test/inline-ux/lifecycle.md" in "Live Preview" mode
      Then Live Preview should mount 2 inline expression widgets
      And the rendered inline expression should show "ACTIVE"
      And an empty inline expression badge should be shown
      When I place the cursor at line 7 column 12
      Then Live Preview should mount 1 inline expression widget
      And Live Preview should reveal raw inline expression "◊ @this.properties.phase | upper"
      When I place the cursor at line 5 column 0
      Then Live Preview should mount 2 inline expression widgets
      When I switch the active note to "Reading" mode
      Then no raw inline expression syntax should leak in the view
      And no empty inline expression badge should be shown
      And the Reading mode prose should contain "Phase: ACTIVE"

    Scenario: Invalid inline expression reports lint diagnostics and error state then recovers cleanly after editing
      Given a note "Test/inline-ux/errors.md" with content:
        """markdown
        ---
        owner: Grace
        ---

        # Inline Error Recovery

        Broken: `◊ |`
        """
      When I open "Test/inline-ux/errors.md" in "Live Preview" mode
      Then an inline expression error indicator should be shown
      And the editor should report a Rhizome lint error with code "TEMPLATE_SYNTAX_ERROR"
      When I replace the editor content of the active note with:
        """markdown
        ---
        owner: Grace
        ---

        # Inline Error Recovery

        Fixed: `◊ @this.properties.owner | upper`
        """
      Then the editor should have no Rhizome lint diagnostics
      And no raw inline expression syntax should leak in the view
      And the rendered inline expression should show "GRACE"

  Rule: Insert inline expression command handles empty cursors and non-empty selections
    Scenario: Command consumes auto-paired backticks at an empty cursor and wraps selected text into an evaluated inline expression
      Given a note "Test/inline-ux/command.md" with content:
        """markdown
        ---
        team: Core
        ---

        # Command Insertion

        paired: ``

        wrap: @this.properties.team | upper
        """
      When I open "Test/inline-ux/command.md" in "Live Preview" mode
      And I place the cursor at line 6 column 9
      And I run command "rhizome:insert-inline-expression"
      Then the active editor text should contain "paired: `◊ `"
      And the active editor text should not contain "paired: ``◊ ``"
      When I select from line 8 column 6 to line 8 column 35
      And I run command "rhizome:insert-inline-expression"
      Then the active editor text should contain "wrap: `◊ @this.properties.team | upper`"
      When I place the cursor at line 4 column 0
      Then the rendered inline expression should show "CORE"

  Rule: Inline suggestion popup triggers in prose and stays suppressed in non-prose contexts
    Scenario: Typing backtick triggers opens the inline suggestion popup for keyboard accept and Escape dismissal
      Given a note "Test/inline-ux/suggest-prose.md" with content:
        """markdown
        # Suggest Prose

        First: 

        Second: 
        """
      When I open "Test/inline-ux/suggest-prose.md" in "Live Preview" mode
      And I place the cursor at line 2 column 7
      And I type "`lo" in the active editor
      Then the inline suggestion popup should be open
      When I press "Enter"
      Then the inline suggestion popup should be closed
      And the active editor text should contain "First: `◊ `"
      When I place the cursor at line 4 column 8
      And I type "`loz" in the active editor
      Then the inline suggestion popup should be open
      When I press "Escape"
      Then the inline suggestion popup should be closed

    Scenario: Typing backtick triggers inside frontmatter, fenced code blocks, or Obsidian comments keeps the suggestion popup suppressed
      Given a note "Test/inline-ux/suggest-suppressed.md" with content:
        """markdown
        ---
        note: 
        ---

        # Context Suppression

        ```text
        
        ```

        %% comment  %%
        """
      When I open "Test/inline-ux/suggest-suppressed.md" in "Source" mode
      And I place the cursor at line 1 column 6
      And I type "`lo" in the active editor
      Then the inline suggestion popup should be closed
      When I switch the active note to "Live Preview" mode
      And I place the cursor at line 7 column 0
      And I type "`lo" in the active editor
      Then the inline suggestion popup should be closed
      When I place the cursor at line 10 column 11
      And I type "`lo" in the active editor
      Then the inline suggestion popup should be closed

  Rule: Inline expressions react to referenced property and backlink changes while remaining stable across unrelated edits
    Scenario: Inline expressions remain unchanged across unrelated intra-note and external edits and update on referenced property and backlink changes
      Given a note "Test/inline-ux/outsider.md" with content:
        """markdown
        # External Bystander

        Unrelated external note without links.
        """
      And a note "Test/inline-ux/reactive-host.md" with content:
        """markdown
        ---
        stage: alpha
        unrelatedFm: initial
        ---

        # Reactive Inline Host

        Stage: `◊ @this.properties.stage | upper`

        Channel: `◊ (@this.properties.bddChannel | default: "none") | append: ":" | append: (@this.backlinks | size)`

        %%.bddChannel:: canary%%

        Scratchpad: initial notes
        """
      When I open "Test/inline-ux/reactive-host.md" in "Live Preview" mode
      Then Live Preview should mount 2 inline expression widgets
      And the rendered inline expressions should be:
        | value    |
        | ALPHA    |
        | canary:0 |
      When the note "Test/inline-ux/outsider.md" is updated in the background to:
        """markdown
        # External Bystander

        Updated external prose still without links.
        """
      Then Live Preview should mount 2 inline expression widgets
      And the rendered inline expressions should be:
        | value    |
        | ALPHA    |
        | canary:0 |
      When I set frontmatter "unrelatedFm" to "touched" on "Test/inline-ux/reactive-host.md"
      Then Live Preview should mount 2 inline expression widgets
      And the rendered inline expressions should be:
        | value    |
        | ALPHA    |
        | canary:0 |
      When I place the cursor at line 13 column 25
      And I type "!" in the active editor
      And I append " and extra footer" in the active editor
      And I place the cursor at line 5 column 0
      Then Live Preview should mount 2 inline expression widgets
      And the rendered inline expressions should be:
        | value    |
        | ALPHA    |
        | canary:0 |
      When I replace the editor content of the active note with:
        """markdown
        ---
        stage: alpha
        unrelatedFm: touched
        ---

        # Reactive Inline Host

        Stage: `◊ @this.properties.stage | upper`

        Channel: `◊ (@this.properties.bddChannel | default: "none") | append: ":" | append: (@this.backlinks | size)`

        %%.bddChannel:: stable%%

        Scratchpad: updated notes
        """
      Then Live Preview should mount 2 inline expression widgets
      And the rendered inline expressions should be:
        | value    |
        | ALPHA    |
        | stable:0 |
      When the note "Test/inline-ux/outsider.md" is updated in the background to:
        """markdown
        # External Bystander

        Now references [[Test/inline-ux/reactive-host]].
        """
      Then Live Preview should mount 2 inline expression widgets
      And the rendered inline expressions should be:
        | value    |
        | ALPHA    |
        | stable:1 |
      When I switch the active note to "Reading" mode
      Then the rendered inline expressions should be:
        | value    |
        | ALPHA    |
        | stable:1 |
      When the note "Test/inline-ux/outsider.md" is updated in the background to:
        """markdown
        # External Bystander

        Edited prose keeping [[Test/inline-ux/reactive-host]] intact.
        """
      And I set frontmatter "unrelatedFm" to "reading-edit" on "Test/inline-ux/reactive-host.md"
      Then the rendered inline expressions should be:
        | value    |
        | ALPHA    |
        | stable:1 |
      When I set frontmatter "stage" to "shipped" on "Test/inline-ux/reactive-host.md"
      Then the rendered inline expressions should be:
        | value    |
        | SHIPPED  |
        | stable:1 |
