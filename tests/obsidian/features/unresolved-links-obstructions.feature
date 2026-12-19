Feature: Unresolved link folder mappings, path obstructions, cancellation safety, and mobile parity

  Background:
    Given the Rhizome folder is set to "Test/_rhizome"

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
