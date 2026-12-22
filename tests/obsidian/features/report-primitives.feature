Feature: Report and authoring primitives (pivot, window, number, embed, list tasks, callout, and Intl.Segmenter)

  Rule: Pivot matrices, window neighbors, localized numbers, and Intl.Segmenter filters render and update reactively
    Scenario: Live Preview and Reading views render | pivot, | window (@prev/@next), @loop.prev/@loop.next, | number, and | words / | sentences
      Given the following notes exist:
        | path                    | bddSuite  | status | priority | hours | score | body   |
        | Test/rp/task-alpha.md   | rp-suite  | open   | p1       | 4     | 10    | Alpha  |
        | Test/rp/task-bravo.md   | rp-suite  | open   | p2       | 6     | 25    | Bravo  |
        | Test/rp/task-charlie.md | rp-suite  | done   | p1       | 2     | 20    | Charlie |
      And a note "Test/rp/dashboard.md" with content:
        """markdown
        ---
        budget: 125000
        ratio: 0.725
        summary: "First sentence here. Second sentence!\n\nSecond paragraph."
        ---
        # Report Primitives Dashboard

        Budget inline: `◊ this.properties.budget | number`

        ```rhizome
        {%- query items -%}
          .bddSuite == "rp-suite"
        {%- endquery -%}
        {%- assign (query.items | sort: file.basename asc) as ordered -%}
        - deltas={{ ordered | window | map: (.score - (@prev.properties.score | default: .score)) | join: "," }}
        - loop_neighbors={% for it in ordered %}({{ @loop.prev.file.basename | default: "START" }}->{{ it.file.basename }}->{{ @loop.next.file.basename | default: "END" }}){% endfor %}
        - pct={{ this.properties.ratio | number: 1, style: "percent" }}
        - segs=p:{{ this.properties.summary | paragraphs | size }},s:{{ this.properties.summary | sentences | size }},w:{{ this.properties.summary | words | size }}

        {{ query.items | pivot: .status as Status, .priority, sum: .hours, empty: 0 | table }}
        ```
        """
      When I open "Test/rp/dashboard.md" in "Reading" mode
      Then the rendered inline expression should show "125,000"
      And the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should contain "deltas=0,15,-5"
      And the rendered Rhizome block should contain "loop_neighbors=(START->task-alpha->task-bravo)(task-alpha->task-bravo->task-charlie)(task-bravo->task-charlie->END)"
      And the rendered Rhizome block should contain "pct=72.5%"
      And the rendered Rhizome block should contain "segs=p:2,s:3,w:7"
      And the rendered Rhizome block should contain "Status"
      When I set numeric frontmatter "hours" to 9 on "Test/rp/task-alpha.md"
      Then the rendered Rhizome block should contain "9"

  Rule: Clean | embed syntax, NormalizedTask checkbox lists, nested {% callout %} blocks, and retired wikilink embed: lint work end to end
    Scenario: Host tasks render as checkboxes in | list, nested {% callout %} blocks render cleanly, and retired wikilink embed: recovers with | embed
      Given a note "Test/rp/authoring-host.md" with content:
        """markdown
        # Authoring Host

        - [ ] Prep session notes
        - [x] Print character sheets

        ```rhizome
        {% callout "tip", "Checklist Summary", fold: "open" %}
        {{ this.tasks | list }}
        {% callout "info", "Inner Note" %}
        Reset preview:
        {{ ["Item A", "Item B"] | list: markers: "- [ ]" }}
        Embed spec: `{{ "Manual.pdf" | embed: page: 2, size: 400 }}`
        {% endcallout %}
        {% endcallout %}
        ```
        """
      When I open "Test/rp/authoring-host.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should contain "Checklist Summary"
      And the rendered Rhizome block should contain "Prep session notes"
      And the rendered Rhizome block should contain "Print character sheets"
      And the rendered Rhizome block should contain "Inner Note"
      And the rendered Rhizome block should contain "![[Manual.pdf#page=2&height=400]]"
      When I switch the active note to "Live Preview" mode
      And I replace the editor content of the active note with:
        """markdown
        # Authoring Host

        ```rhizome
        {{ "Assets/Map.png" | wikilink: embed: true }}
        ```
        """
      Then the editor should report a Rhizome lint error with code "TEMPLATE_SYNTAX_ERROR"
      And the rendered Rhizome block should show an error callout
      When I replace the editor content of the active note with:
        """markdown
        # Authoring Host

        ```rhizome
        - map_embed=`{{ "Assets/Map.png" | embed: size: 300 }}`
        ```
        """
      Then the editor should have no Rhizome lint diagnostics
      And the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should contain "![[Assets/Map.png|300]]"
