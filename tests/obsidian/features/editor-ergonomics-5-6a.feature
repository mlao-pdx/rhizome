Feature: Stage 5.6a language-wide typing ergonomics, block commands, and Pass-1 lint quick-fixes
  Rule: Paired openers, 8-tag Enter auto-close, {% rhizome %} expansion, stateless Tab hops, and GFM table pipe escaping work in the editor
    Scenario: Paired Liquid openers, sub-expression pairers, innermost-first Tab hops, and empty-pair Backspace
      Given a note "Test/BlockTyping.md" with content:
        """
        ```rhizome

        ```
        """
      And I open "Test/BlockTyping.md" in "Source" mode
      When I place the cursor at line 1 column 0
      And I type "{{" in the active editor
      Then the active editor text should contain "{{  }}"
      When I type "~10, 20" in the active editor
      Then the active editor text should contain "{{ ~10, 20~ }}"
      When I press "Tab"
      And I type " + 5" in the active editor
      And I press "Tab"
      And I type "!" in the active editor
      Then the active editor text should contain "{{ ~10, 20~ + 5 }}!"
      When I press "Enter"
      And I type "{%#" in the active editor
      Then the active editor text should contain "{% #  %}"
      When I press "Backspace"
      Then the active editor text should not contain "{% #"

    Scenario: Enter auto-closes paired block tags, expands single-tag {% rhizome %} to multi-line, and suppresses {% query %} in partials
      Given the Rhizome folder is set to "Test/_rhizome"
      And a note "Test/BlockEnter.md" with content:
        """
        ```rhizome
        {%- if this.file.name -%}
        {% rhizome %}
        ```
        """
      And I open "Test/BlockEnter.md" in "Source" mode
      When I place the cursor at line 1 column 25
      And I press "Enter"
      And I type "ok" in the active editor
      Then the active editor text should contain "{%- if this.file.name -%}"
      And the active editor text should contain "{%- endif -%}"
      When I place the cursor at line 4 column 10
      And I press "Enter"
      And I type "echo 1" in the active editor
      Then the active editor text should contain "echo 1"
      And the active editor text should not contain "endrhizome"
      Given a partial "test-enter-guard" in "Test/_rhizome" with content:
        """
        ```rhizome
        {% query disallowed %}
        ```
        """
      And I open "Test/_rhizome/partials/test-enter-guard.md" in "Source" mode
      When I place the cursor at line 1 column 22
      And I press "Enter"
      Then the active editor text should not contain "endquery"

    Scenario: Interactive typing inside a GFM table inline lozenge auto-escapes unquoted pipes as \|
      Given a note "Test/TablePipeEscape.md" with content:
        """
        | Label | Value |
        | --- | --- |
        | Host | `◊ this.file.basename ` |
        """
      And I open "Test/TablePipeEscape.md" in "Source" mode
      When I place the cursor at line 2 column 31
      And I type "| upper" in the active editor
      Then the active editor text should contain "| `◊ this.file.basename \| upper` |"

  Rule: Zero-default-hotkey block authoring commands gate on Zone 1 and revert in one Undo step
    Scenario: Toggle template whitespace trimming, Toggle sample workbench, and Toggle block comment
      Given a note "Test/BlockCommands.md" with content:
        """
        Outside prose

        ```rhizome from "Test/BlockCommands.md" active
        Hello {{ this.file.basename }}
        {% rhizome
          assign 1 as x
        %}
        ```
        """
      And I open "Test/BlockCommands.md" in "Source" mode
      When I place the cursor at line 0 column 3
      Then the command "rhizome:toggle-whitespace-trimming" should be unavailable
      And the command "rhizome:toggle-sample-workbench" should be unavailable
      And the command "rhizome:toggle-block-comment" should be unavailable
      When I place the cursor at line 3 column 14
      Then the command "rhizome:toggle-whitespace-trimming" should be available
      And the command "rhizome:toggle-sample-workbench" should be available
      And the command "rhizome:toggle-block-comment" should be available
      When I run command "rhizome:toggle-whitespace-trimming"
      Then the active editor text should contain "Hello {{- this.file.basename -}}"
      When I press "Mod+Z"
      Then the active editor text should contain "Hello {{ this.file.basename }}"
      When I run command "rhizome:toggle-sample-workbench"
      Then the active editor text should contain "```rhizome-sample from \"Test/BlockCommands.md\" active"
      When I run command "rhizome:toggle-block-comment"
      Then the active editor text should contain "{% # Hello {{ this.file.basename }} %}"
      When I place the cursor at line 5 column 4
      And I run command "rhizome:toggle-block-comment"
      Then the active editor text should contain "  # assign 1 as x"

    Scenario: Format Rhizome codeblock command and scope-exit auto-formatting format pipelines while respecting Undo
      Given codeblock auto-formatting is disabled
      And a note "Test/FormatBlock.md" with content:
        """
        Prose untouched

        ```rhizome
        {{ [10,20,30]|where:(@item>=15)|reverse|join:", " }}
        ```
        """
      And I open "Test/FormatBlock.md" in "Source" mode
      When I place the cursor at line 0 column 2
      Then the command "rhizome:format-rhizome-codeblock" should be unavailable
      When I place the cursor at line 3 column 8
      Then the command "rhizome:format-rhizome-codeblock" should be available
      When I run command "rhizome:format-rhizome-codeblock"
      Then the active editor text should contain "  | where: (@item >= 15)"
      And the active editor text should contain "Prose untouched"
      When I press "Mod+Z"
      Then the active editor text should contain "{{ [10,20,30]|where:(@item>=15)|reverse|join:\", \" }}"
      Given codeblock auto-formatting is enabled
      When I place the cursor at line 3 column 50
      And I type " " in the active editor
      And I press "Tab"
      Then the active editor text should contain "  | where: (@item >= 15)"
      When I press "Mod+Z"
      Then the active editor text should contain "{{ [10,20,30]|where:(@item>=15)|reverse|join:\", \"  }}"

  Rule: Pass-1 Query, Template, and inline lozenge diagnostics offer 1-click quick-fixes
    Scenario: Clicking Pass-1 quick-fixes rewrites @this, quoted filter paths, legacy assign, and retired unless
      Given a note "Test/Pass1QuickFixes.md" with content:
        """
        Safe line
        ```rhizome
        {% query items %}
        .owner == @this.file.basename
        {% endquery %}
        ```
        """
      And I open "Test/Pass1QuickFixes.md" in "Source" mode
      When I place the cursor at line 0 column 0
      Then the editor should report a Rhizome lint quick-fix "Replace with 'this'"
      When I hover the active lint underline
      And I click the lint quick-fix "Replace with 'this'"
      Then the active editor text should contain ".owner == this.file.basename"
      And the editor should have no Rhizome lint diagnostics
      When I replace the editor content of the active note with:
        """
        Safe line
        ```rhizome
        {% assign total = this.tags | sort: "due" | size %}
        ```
        """
      And I place the cursor at line 0 column 0
      Then the editor should report a Rhizome lint quick-fix "Convert to '{% assign ... as total %}'"
      When I hover the active lint underline
      And I click the lint quick-fix "Convert to '{% assign ... as total %}'"
      Then the active editor text should contain "{% assign (this.tags | sort: \"due\" | size) as total %}"
      And the editor should report a Rhizome lint quick-fix "Remove quotes"
      When I hover the active lint underline
      And I click the lint quick-fix "Remove quotes"
      Then the active editor text should contain "{% assign (this.tags | sort: .due | size) as total %}"
      And the editor should have no Rhizome lint diagnostics
      When I replace the editor content of the active note with:
        """
        Safe line
        ```rhizome
        {% unless this.file.name %}Empty{% endunless %}
        ```
        """
      And I place the cursor at line 0 column 0
      Then the editor should report a Rhizome lint quick-fix "Convert to 'if not'"
      When I hover the active lint underline
      And I click the lint quick-fix "Convert to 'if not'"
      Then the active editor text should contain "{% if not (this.file.name) %}Empty{% endif %}"
      And the editor should have no Rhizome lint diagnostics
