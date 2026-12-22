Feature: InteractiveRenderBudget vs. LongFormRenderBudget ceilings and preflight abort guarantees

  Background:
    Given the Rhizome folder is set to "Test/_rhizome"

  Rule: Reactive codeblock renders enforce InteractiveRenderBudget (3.25 MiB) while one-time NewNoteFromTemplate unlocks LongFormRenderBudget
    Scenario: Emitting ~4 MiB trips the 3.25 MiB inline callout in reactive blocks and template previews yet succeeds in NewNoteFromTemplate
      Given a note "Test/budgets/reactive-four-mib.md" with content:
        """markdown
        # Reactive Budget Host

        ```rhizome
        {%- assign "0123456789abcdef" as chunk -%}
        {%- for i in (1..12) -%}{%- assign (chunk | append: chunk) as chunk -%}{%- endfor -%}
        {%- for i in (1..64) -%}{{ chunk }}{%- endfor -%}
        ```
        """
      And a template "Four MiB Note" in "Test/_rhizome" with content:
        """markdown
        # Four MiB Template

        ```rhizome closed
        {%- target "Test/budgets/four-mib-created.md" -%}
        {%- assign "0123456789abcdef" as chunk -%}
        {%- for i in (1..12) -%}{%- assign (chunk | append: chunk) as chunk -%}{%- endfor -%}
        FOUR_MIB_START|{%- for i in (1..64) -%}{{ chunk }}{%- endfor -%}|FOUR_MIB_END
        ```
        """
      When I open "Test/budgets/reactive-four-mib.md" in "Live Preview" mode
      Then the rendered Rhizome block should show an error callout
      And the rendered Rhizome block should contain "TEMPLATE_RENDER_ERROR"
      And the rendered Rhizome block should contain "3.25 MiB"
      When I open "Test/_rhizome/templates/Four MiB Note.md" in "Live Preview" mode
      Then the rendered Rhizome block should show an error callout
      And the rendered Rhizome block should contain "TEMPLATE_RENDER_ERROR"
      And the rendered Rhizome block should contain "3.25 MiB"
      And the note "Test/budgets/four-mib-created.md" should not exist on disk
      When I run command "rhizome:create-note-from-template"
      And I choose template "Four MiB Note" in the template picker
      Then no modal should be open
      And the note "Test/budgets/four-mib-created.md" should exist on disk
      And the note "Test/budgets/four-mib-created.md" should contain "FOUR_MIB_START|"
      And the note "Test/budgets/four-mib-created.md" should contain "|FOUR_MIB_END"
      And no workspace tab should be open for "Test/budgets/four-mib-created.md"

  Rule: LongFormRenderBudget scales between mobile (8.00 MiB) and desktop (16.00 MiB) and aborts preflight with zero vault writes
    Scenario: Mobile emulation caps NewNoteFromTemplate at 8.00 MiB and aborts multi-block templates with zero vault writes
      Given mobile emulation is on
      And a template "Mobile Nine MiB" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- target "Test/budgets/mobile-sibling-never.md" -%}
        Healthy first block
        ```

        ```rhizome closed
        {%- target "Test/budgets/mobile-overflow-never.md" -%}
        {%- assign "0123456789abcdef" as chunk -%}
        {%- for i in (1..12) -%}{%- assign (chunk | append: chunk) as chunk -%}{%- endfor -%}
        {%- for i in (1..144) -%}{{ chunk }}{%- endfor -%}
        ```
        """
      When I run command "rhizome:create-note-from-template"
      And I choose template "Mobile Nine MiB" in the template picker
      Then the template error modal should show code "TEMPLATE_RENDER_ERROR"
      And the template error modal issue should contain "8.00 MiB"
      And the note "Test/budgets/mobile-sibling-never.md" should not exist on disk
      And the note "Test/budgets/mobile-overflow-never.md" should not exist on disk
      When I click the "Close" button in the active modal
      Then no modal should be open

    Scenario: Desktop mode caps NewNoteFromTemplate at 16.00 MiB and aborts multi-block templates with zero vault writes
      Given mobile emulation is off
      And a template "Desktop Seventeen MiB" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- target "Test/budgets/desktop-sibling-never.md" -%}
        Healthy first block
        ```

        ```rhizome closed
        {%- target "Test/budgets/desktop-overflow-never.md" -%}
        {%- assign "0123456789abcdef" as chunk -%}
        {%- for i in (1..12) -%}{%- assign (chunk | append: chunk) as chunk -%}{%- endfor -%}
        {%- for i in (1..272) -%}{{ chunk }}{%- endfor -%}
        ```
        """
      When I run command "rhizome:create-note-from-template"
      And I choose template "Desktop Seventeen MiB" in the template picker
      Then the template error modal should show code "TEMPLATE_RENDER_ERROR"
      And the template error modal issue should contain "16.00 MiB"
      And the note "Test/budgets/desktop-sibling-never.md" should not exist on disk
      And the note "Test/budgets/desktop-overflow-never.md" should not exist on disk
      When I click the "Close" button in the active modal
      Then no modal should be open
