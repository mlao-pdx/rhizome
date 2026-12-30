Feature: Stage 5.6c zero-disk-I/O dynamic vault and index catalogs in RhizomeLanguageSuggest
  Rule: Zone 1 dynamic catalogs complete partials, layouts, block slots, exports, target markers, local AST symbols, subpaths, tags, callouts, and Intl values with zero disk I/O
    Scenario: Typing across Zone 1 slots serves in-memory index completions without reading vault files from disk
      Given the Rhizome folder is set to "Test/_rhizome"
      And a partial "card-56c" in "Test/_rhizome" with content:
        """
        ```rhizome
        {% mock "Card Title" as item.title %}
        **{{ item.title }}**
        ```
        """
      And a layout "shell-56c" in "Test/_rhizome" with content:
        """
        ```rhizome
        {% prompt text: "Reviewer" as review.owner %}
        {% block summary %}{% endblock %}
        {% block %}{{ content }}{% endblock %}
        ```
        """
      And a note "Test/Assumptions56c.md" with content:
        """
        ```rhizome
        {% export 120000 as budget56c.design %}
        ```
        """
      And a note "Test/Journal56c.md" with content:
        """
        # Log56c
        %% ◊prepend inbox56c %%
        Paragraph %%.rating56c > clarity56c:: 5%% %%.space key 56c:: "hi"%% #tag56c
        Anchor ^blk56c
        """
      And a note "Test/Zone1Autocomplete56c.md" with content:
        """
        ```rhizome from "Test/Journal56c.md"
        {% layout "shell-56c" %}
        {% query tasks56c %}
          
        {% endquery %}
        {% render "card-56c", 1 as  %}
        {% block  %}
        {% import  %}
        {% export "northern" as rhizome. %}
        {% target "Test/Journal56c.md", mode: "prepend", marker: "" %}
        {{ query. }}
        {{ @input. }}
        {{ this | content: "" }}
        {% callout "" %}
        {{ @now | date: "YYYY-MM-DD", tz: "" }}
        {{ "" }}
        ```
        """
      And I open "Test/Zone1Autocomplete56c.md" in "Source" mode
      When I start recording live vault disk reads
      And I place the cursor at line 3 column 2
      And I type "#tag56" in the active editor
      Then the active suggestion popup should list "tag56c"
      When I close the active suggestion popup
      And I place the cursor at line 15 column 4
      And I type "#tag56" in the active editor
      Then the active suggestion popup should list "#tag56c"
      When I close the active suggestion popup
      And I place the cursor at line 5 column 27
      And I type "it" in the active editor
      Then the active suggestion popup should list "item.title"
      And the active suggestion popup should list "mock: \"Card Title\""
      When I close the active suggestion popup
      And I place the cursor at line 6 column 9
      And I type "su" in the active editor
      Then the active suggestion popup should list "summary"
      When I close the active suggestion popup
      And I place the cursor at line 7 column 10
      And I type "budget56" in the active editor
      Then the active suggestion popup should list "budget56c.design"
      And the active suggestion popup should list "[[Assumptions56c]]"
      When I close the active suggestion popup
      And I place the cursor at line 8 column 32
      And I type "cal" in the active editor
      Then the active suggestion popup should list "rhizome.calendar.hemisphere"
      And the active suggestion popup should not list "rhizome.docx.paperSize"
      When I close the active suggestion popup
      And I place the cursor at line 9 column 58
      And I type "inb" in the active editor
      Then the active suggestion popup should list "inbox56c"
      When I close the active suggestion popup
      And I place the cursor at line 10 column 9
      And I type "ta" in the active editor
      Then the active suggestion popup should list "tasks56c"
      When I close the active suggestion popup
      And I place the cursor at line 11 column 10
      And I type "rev" in the active editor
      Then the active suggestion popup should list "review.owner"
      When I close the active suggestion popup
      And I place the cursor at line 12 column 20
      And I type "#L" in the active editor
      Then the active suggestion popup should list "#Log56c"
      When I close the active suggestion popup
      And I place the cursor at line 13 column 12
      And I type "unc" in the active editor
      Then the active suggestion popup should list "uncertain"
      When I close the active suggestion popup
      And I place the cursor at line 14 column 35
      And I type "U" in the active editor
      Then the active suggestion popup should list "UTC"
      When I close the active suggestion popup
      Then zero live vault disk reads should have occurred

  Rule: Zones 3 and 4 complete quoted properties and classifier contexts, preserve RhizomeIconSuggest priority, and never trigger on prose periods
    Scenario: Inline lozenges quote space keys, inline carriers complete keys and contexts, IconSuggest wins priority, and prose periods stay inert
      Given a note "Test/SeededProps56c.md" with content:
        """
        Paragraph %%.rating56c > clarity56c:: 5%% %%.space key 56c:: "ok"%%
        """
      And a note "Test/Zone34Autocomplete56c.md" with content:
        """
        Inline prop: `◊ `
        Icon check: `◊ "lucide-" | icon`
        Carrier: %%!rating56c > %%
        Single key: %%.%%
        Plain prose sentence
        """
      And I open "Test/Zone34Autocomplete56c.md" in "Source" mode
      When I start recording live vault disk reads
      And I place the cursor at line 0 column 16
      And I type ".space" in the active editor
      Then the active suggestion popup should list "space key 56c"
      When I press "Enter"
      Then the active editor text should contain "`◊ .\"space key 56c\"`"
      When I place the cursor at line 1 column 23
      And I type "sp" in the active editor
      Then the active suggestion popup should list "sparkles"
      When I close the active suggestion popup
      And I place the cursor at line 2 column 24
      And I type "cl" in the active editor
      Then the active suggestion popup should list "clarity56c"
      When I close the active suggestion popup
      And I place the cursor at line 3 column 15
      And I type "rating56" in the active editor
      Then the active suggestion popup should list "rating56c"
      When I close the active suggestion popup
      And I place the cursor at line 4 column 20
      And I type "." in the active editor
      Then the inline suggestion popup should be closed
      And zero live vault disk reads should have occurred
