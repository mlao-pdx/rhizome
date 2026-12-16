Feature: Unresolved link creation via click, Mod+Click, context menu, and command

  Background:
    Given the Rhizome folder is set to "Test/_rhizome"

  Rule: Reading view clicks filter TemplatePicker to single-note templates and honor locked targets, @active, and TabMode
    Scenario: Clicking unresolved wiki-links and Markdown links in Reading view creates target notes without multi-note templates
      Given a template "Single InsertBg" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        {%- frontmatter @active.file.basename as linked_from -%}
        # {{ this.file.basename }}
        ```

        ```rhizome
        Path={{ this.file.path }}|Source={{ @active.file.path }}
        ```
        """
      And a template "Single CreateClosed" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- target "Test/ul/IgnoredOverride" -%}
        Locked={{ @target }}
        ```
        """
      And a template "Multi CreatePack" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        {%- target "Test/ul/pack-a" -%}
        A
        ```

        ```rhizome
        {%- target "Test/ul/pack-b" -%}
        B
        ```
        """
      And a template "Mixed Companion" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- target "Test/ul/companion" -%}
        Companion
        ```

        ```rhizome
        Inline part
        ```
        """
      And a note "Test/ul/hub.md" with content:
        """markdown
        See [[Test/ul/sub/Wiki Target|Custom Alias]] and [Markdown Spec](Test/ul/docs/Spec%20Note.md).
        """
      When I open "Test/ul/hub.md" in "Reading" mode
      And I click the Reading view link "Custom Alias"
      Then the template picker modal should be open
      And the template picker should list:
        | title               |
        | Single CreateClosed |
        | Single InsertBg     |
      When I choose template "Single InsertBg" in the template picker
      Then no modal should be open
      And the note "Test/ul/sub/Wiki Target.md" should exist on disk
      And the note "Test/ul/sub/Wiki Target.md" should have frontmatter "linked_from" equal to "hub"
      And the note "Test/ul/sub/Wiki Target.md" body should exactly equal:
        """
        # Wiki Target

        Path=Test/ul/sub/Wiki Target.md|Source=Test/ul/hub.md
        """
      And a workspace tab should be open for "Test/ul/sub/Wiki Target.md"
      And the active workspace note should be "Test/ul/hub.md"
      When I click the Reading view link "Markdown Spec"
      Then the template picker modal should be open
      When I choose template "Single CreateClosed" in the template picker
      Then the note "Test/ul/docs/Spec Note.md" should exist on disk
      And the note "Test/ul/docs/Spec Note.md" should contain "Locked=Test/ul/docs/Spec Note.md"
      And the note "Test/ul/IgnoredOverride.md" should not exist on disk
      And no workspace tab should be open for "Test/ul/docs/Spec Note.md"

  Rule: Live Preview collapsed clicks and Source or expanded Mod+Clicks create notes while plain clicks inside expanded links only move the caret
    Scenario: Collapsed Live Preview clicks, expanded Mod+Click, and Source mode Mod+Click activate unresolved links
      Given a template "Active Opener" in "Test/_rhizome" with content:
        """markdown
        ```rhizome active
        Created {{ this.file.basename }} {% cursor "READY" %}
        ```
        """
      And a note "Test/ul/editor-host.md" with content:
        """markdown
        # Editor Host

        Links: [[Test/ul/LP Wiki]] and [LP Doc](Test/ul/LP%20Doc.md) and [[Test/ul/Expanded Note]] and [[Test/ul/Source Note]]
        """
      When I open "Test/ul/editor-host.md" in "Live Preview" mode
      And I place the cursor at line 0 column 0
      And I click the Live Preview link "Test/ul/LP Wiki"
      Then the template picker modal should be open
      When I choose template "Active Opener" in the template picker
      Then the note "Test/ul/LP Wiki.md" should exist on disk
      And the active workspace note should be "Test/ul/LP Wiki.md"
      And the active editor should have selected texts:
        | value |
        | READY |
      When I open "Test/ul/editor-host.md" in "Live Preview" mode
      And I place the cursor at line 0 column 0
      And I click the Live Preview link "LP Doc"
      And I choose template "Active Opener" in the template picker
      Then the note "Test/ul/LP Doc.md" should exist on disk
      When I open "Test/ul/editor-host.md" in "Live Preview" mode
      And I place the cursor at line 2 column 74
      And I click the Live Preview link "Test/ul/Expanded Note"
      Then no modal should be open
      And the note "Test/ul/Expanded Note.md" should not exist on disk
      When I Mod-click the editor link "Test/ul/Expanded Note"
      Then the template picker modal should be open
      When I choose template "Active Opener" in the template picker
      Then the note "Test/ul/Expanded Note.md" should exist on disk
      When I open "Test/ul/editor-host.md" in "Source" mode
      And I Mod-click the editor link "Test/ul/Source Note"
      Then the template picker modal should be open
      When I choose template "Active Opener" in the template picker
      Then the note "Test/ul/Source Note.md" should exist on disk

  Rule: Editor context menu and command palette gate strictly on unresolved non-embed Markdown links
    Scenario: Command availability and editor context menu distinguish unresolved Markdown links and mapped folders
      Given a template "Quick Stub" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        Stub={{ this.file.path }}
        ```
        """
      And a template "Alt Stub" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        Alt={{ this.file.path }}
        ```
        """
      And a note "Test/ul/AlreadyHere.md" with content:
        """markdown
        Existing target
        """
      And folder template "Test/ul" is mapped to "Quick Stub"
      And a note "Test/ul/menu-host.md" with content:
        """markdown
        Plain prose
        [[Test/ul/AlreadyHere]]
        ![[Test/ul/EmbedTarget]]
        [Website](https://obsidian.md)
        [[Test/ul/Board.canvas]]
        [[Test/ul/Paper.pdf]]
        [[MappedLocal]]
        [[Test/unmapped/FreshTarget]]
        """
      When I open "Test/ul/menu-host.md" in "Source" mode
      And I place the cursor at line 0 column 3
      Then the command "rhizome:create-note-from-unresolved-link" should be unavailable
      When I place the cursor at line 1 column 6
      Then the command "rhizome:create-note-from-unresolved-link" should be unavailable
      When I place the cursor at line 2 column 6
      Then the command "rhizome:create-note-from-unresolved-link" should be unavailable
      When I place the cursor at line 3 column 4
      Then the command "rhizome:create-note-from-unresolved-link" should be unavailable
      When I place the cursor at line 4 column 6
      Then the command "rhizome:create-note-from-unresolved-link" should be unavailable
      When I place the cursor at line 5 column 6
      Then the command "rhizome:create-note-from-unresolved-link" should be unavailable
      When I place the cursor at line 7 column 6
      Then the command "rhizome:create-note-from-unresolved-link" should be available
      When I open the editor context menu
      Then the editor context menu should list "Create new note from unresolved link"
      And the editor context menu should not list "Create new note from unresolved link with chosen template"
      When I dismiss the editor context menu
      And I place the cursor at line 6 column 5
      Then the command "rhizome:create-note-from-unresolved-link" should be available
      When I open the editor context menu
      Then the editor context menu should list "Create new note from unresolved link"
      And the editor context menu should list "Create new note from unresolved link with chosen template"
      When I choose "Create new note from unresolved link with chosen template" in the editor context menu
      Then the template picker modal should be open
      When I choose template "Alt Stub" in the template picker
      Then the note "Test/ul/MappedLocal.md" should exist on disk
      And the note "Test/ul/MappedLocal.md" should contain "Alt=Test/ul/MappedLocal.md"

  Rule: Zero eligible templates delegate clicks transparently to Obsidian while explicit command invocation informs the user
    Scenario: Clicking an unresolved link with no single-note templates delegates cleanly to Obsidian while the command shows a notice
      Given a template "Two Notes Only" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        {%- target "Test/ul/a" -%}
        A
        ```

        ```rhizome
        {%- target "Test/ul/b" -%}
        B
        ```
        """
      And a note "Test/ul/zero-host.md" with content:
        """markdown
        Click [[Test/ul/NativeFallback]] or command [[Test/ul/CmdNotice]]
        """
      When I open "Test/ul/zero-host.md" in "Reading" mode
      And I click the Reading view link "Test/ul/NativeFallback"
      Then no modal should be open
      And no Obsidian notice containing "No single-note templates" should be visible
      And the note "Test/ul/NativeFallback.md" should exist on disk
      When I open "Test/ul/zero-host.md" in "Source" mode
      And I place the cursor at line 0 column 50
      And I run command "rhizome:create-note-from-unresolved-link"
      Then an Obsidian notice containing "No single-note templates found" should be visible
      And the note "Test/ul/CmdNotice.md" should not exist on disk

  Rule: Folder mappings, path obstructions, prompt cancellation, and preflight errors preserve zero-partial-write guarantees
    Scenario: Mapped auto-run, ineligible mapping fallback, obstructions without " 1" suffixes, and cancelled or broken templates
      Given a template "Mapped Direct" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        Auto={{ this.file.path }}
        ```
        """
      And a template "Prompted Single" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- prompt topic -%}
        Topic={{ @input.topic }}
        ```
        """
      And a template "Broken Single" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {% if unclosed %}
        ```
        """
      And a template "Multi Ineligible" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        {%- target "Test/ul/x" -%}
        X
        ```

        ```rhizome
        {%- target "Test/ul/y" -%}
        Y
        ```
        """
      And a note "Test/ul/FileBlocker.md" with content:
        """markdown
        Blocking file
        """
      And a folder "Test/ul/FolderBlocker.md" exists
      And folder template "Test/ul/auto" is mapped to "Mapped Direct"
      And folder template "Test/ul/badmap" is mapped to "Multi Ineligible"
      And a note "Test/ul/safety-host.md" with content:
        """markdown
        - [[Test/ul/auto/DirectHit]]
        - [[Test/ul/badmap/NeedsPicker]]
        - [[Test/ul/FileBlocker.md/Child]]
        - [[Test/ul/FolderBlocker]]
        """
      When I open "Test/ul/safety-host.md" in "Reading" mode
      And I click the Reading view link "Test/ul/auto/DirectHit"
      Then no modal should be open
      And the note "Test/ul/auto/DirectHit.md" should exist on disk
      And the note "Test/ul/auto/DirectHit.md" should contain "Auto=Test/ul/auto/DirectHit.md"
      When I click the Reading view link "Test/ul/badmap/NeedsPicker"
      Then an Obsidian notice containing "creates multiple notes" should be visible
      And the template picker modal should be open
      When I choose template "Prompted Single" in the template picker
      Then the prompt modal should be open
      When I dismiss the active modal
      Then no modal should be open
      And the note "Test/ul/badmap/NeedsPicker.md" should not exist on disk
      When I click the Reading view link "Test/ul/badmap/NeedsPicker"
      And I choose template "Broken Single" in the template picker
      Then the template error modal should show code "TEMPLATE_SYNTAX_ERROR"
      When I dismiss the active modal
      Then the note "Test/ul/badmap/NeedsPicker.md" should not exist on disk
      And the saved folder templates should be:
        | Test/ul/auto   | Mapped Direct    |
        | Test/ul/badmap | Multi Ineligible |
      When I click the Reading view link "Test/ul/FileBlocker.md/Child"
      Then an Obsidian notice containing "already a file" should be visible
      And the note "Test/ul/FileBlocker.md/Child.md" should not exist on disk
      When I click the Reading view link "Test/ul/FolderBlocker"
      Then an Obsidian notice containing "folder already exists" should be visible
      And the note "Test/ul/FolderBlocker 1.md" should not exist on disk

  Rule: Mobile tap parity activates unresolved links across Reading view and Live Preview
    Scenario: Tapping unresolved links under mobile emulation runs Rhizome template creation cleanly
      Given mobile emulation is on
      And a template "Mobile Note" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        Mobile={{ this.file.basename }}|IsMobile={{ @platform.isMobile }}
        ```
        """
      And a note "Test/ul/mobile-host.md" with content:
        """markdown
        # Mobile Host

        Tap [[Test/ul/Mobile Reading]] or [[Test/ul/Mobile Live]]
        """
      When I open "Test/ul/mobile-host.md" in "Reading" mode
      And I click the Reading view link "Test/ul/Mobile Reading"
      Then the template picker modal should be open
      When I choose template "Mobile Note" in the template picker
      Then the note "Test/ul/Mobile Reading.md" should exist on disk
      And the note "Test/ul/Mobile Reading.md" should contain "Mobile=Mobile Reading|IsMobile=true"
      When I open "Test/ul/mobile-host.md" in "Live Preview" mode
      And I place the cursor at line 0 column 0
      And I click the Live Preview link "Test/ul/Mobile Live"
      Then the template picker modal should be open
      When I choose template "Mobile Note" in the template picker
      Then the note "Test/ul/Mobile Live.md" should exist on disk
      And the note "Test/ul/Mobile Live.md" should contain "Mobile=Mobile Live|IsMobile=true"
