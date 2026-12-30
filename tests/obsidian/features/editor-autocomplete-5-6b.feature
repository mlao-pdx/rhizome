Feature: Stage 5.6b CompletionRegistry, RhizomeLanguageSuggest static grammar, and follow-up affordances
  Rule: Fence-info completion stays Enter-safe on exact ```rhizome and completes rhizome-sample and fence flags
    Scenario: Typing ```rhizom offers both flavors, exact ```rhizome closes popup for Enter, and trailing space completes from ""
      Given a note "Test/FenceAutocomplete56b.md" with content:
        """
        
        """
      And I open "Test/FenceAutocomplete56b.md" in "Source" mode
      When I place the cursor at line 0 column 0
      And I type "```rhizom" in the active editor
      Then the active suggestion popup should list "rhizome"
      And the active suggestion popup should list "rhizome-sample"
      When I type "e" in the active editor
      Then the inline suggestion popup should be closed
      When I press "Enter"
      And I type "hello" in the active editor
      Then the active editor text should contain "```rhizome"
      And the active editor text should not contain "```rhizome-sample"
      And the active editor text should contain "hello"
      When I replace the editor content of the active note with:
        """
        
        """
      And I place the cursor at line 0 column 0
      And I type "```rhizome-" in the active editor
      Then the active suggestion popup should list "rhizome-sample"
      When I press "Tab"
      And I type " " in the active editor
      Then the active suggestion popup should list "from \"\""
      And the active suggestion popup should list "active"
      And the active suggestion popup should list "closed"
      When I press "Enter"
      And I type "Notes/Host.md" in the active editor
      Then the active editor text should contain "```rhizome-sample from \"Notes/Host.md\""

  Rule: Context-gated tags, pipeline follow-ups, closed-world dot-paths, and EditorSuggest priority work live in Obsidian
    Scenario: Partials gate mock vs query, for skeleton hops past in on Tab, pipeline follow-ups rank #1, and IconSuggest wins priority
      Given the Rhizome folder is set to "Test/_rhizome"
      And a partial "card-5-6b" in "Test/_rhizome" with content:
        """
        ```rhizome
        
        ```
        """
      And I open "Test/_rhizome/partials/card-5-6b.md" in "Source" mode
      When I place the cursor at line 1 column 0
      And I type "{%" in the active editor
      Then the active suggestion popup should list "mock"
      And the active suggestion popup should not list "query"
      And the active suggestion popup should not list "export"
      And the active suggestion popup should not list "unless"
      When I type "fo" in the active editor
      And I press "Tab"
      And I type "row" in the active editor
      And I press "Tab"
      And I type "rows" in the active editor
      Then the active editor text should contain "{% for row in rows %}"
      Given a note "Test/PipelineAutocomplete56b.md" with content:
        """
        ```rhizome
        {% assign "Book"  %}
        {{ hist | estimate |  }}
        {{ steps | cumulative: sum: .words as total |  }}
        ```
        Inline: `◊ this.file.`
        Sync: `◊ items | `
        Icon: `◊ "star" | icon: color: `
        """
      And I open "Test/PipelineAutocomplete56b.md" in "Source" mode
      When I place the cursor at line 1 column 17
      And I type "a" in the active editor
      Then the active suggestion popup should list "as"
      When I press "Enter"
      And I type "kind" in the active editor
      Then the active editor text should contain "{% assign \"Book\" as kind %}"
      When I place the cursor at line 2 column 21
      And I type "def" in the active editor
      Then the active suggestion popup should list "default: ~, , ~"
      When I press "Enter"
      And I type "5" in the active editor
      And I press "Tab"
      And I type "10" in the active editor
      And I press "Tab"
      And I type "20" in the active editor
      Then the active editor text should contain "{{ hist | estimate | default: ~5, 10, 20~ }}"
      When I place the cursor at line 3 column 46
      And I type "pl" in the active editor
      Then the active suggestion popup should list "plot"
      When I place the cursor at line 5 column 21
      And I type "nn" in the active editor
      Then the active suggestion popup should list "nnOrder"
      When I press "Enter"
      Then the active editor text should contain "`◊ this.file.nnOrder`"
      When I place the cursor at line 6 column 17
      And I type "con" in the active editor
      Then the active suggestion popup should list "concat"
      And the active suggestion popup should not list "content"
      When I place the cursor at line 7 column 31
      And I type "dim" in the active editor
      Then the active suggestion popup should list "muted"
      And the active suggestion popup should list "Theme text (alias: dimmed)"

  Rule: Filter and argument colons inside multi-line {% rhizome %} scripts trigger options, value hints, and bidirectional deduplication
    Scenario: Typing colon after a filter and selecting an option opens starter hints, and middle-slot completion excludes following options
      Given a note "Test/RhizomeScriptArgs56b.md" with content:
        """
        ```rhizome
        {% rhizome
          echo series
            | plot
          echo series
            | plot:
              x: .step,
              ,
              title: "Pace"
        %}
        ```
        """
      And I open "Test/RhizomeScriptArgs56b.md" in "Source" mode
      When I place the cursor at line 3 column 10
      And I type ":" in the active editor
      Then the active suggestion popup should list "x:"
      And the active suggestion popup should list "title:"
      And the active suggestion popup should list "explain:"
      When I type "ti" in the active editor
      And I press "Enter"
      Then the active suggestion popup should list "Text string"
      When I press "Enter"
      And I type "Pace" in the active editor
      Then the active editor text should contain "| plot: title: \"Pace\""
      When I place the cursor at line 7 column 6
      And I type "t" in the active editor
      Then the active suggestion popup should list "target:"
      And the active suggestion popup should not list "title:"
      And the active suggestion popup should not list "x:"
