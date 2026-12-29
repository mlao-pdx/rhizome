Feature: Chunk 5.5h — Integer a..b collection parity, dynamic TargetPath brackets, | spawn & | draw, sequence fan | plot + | fan hydration, and explain: true coaching
  Background:
    Given the Rhizome folder is set to "Test/_rhizome"

  Rule: Reactive views render integer a..b pipelines, dynamic bracket TargetPaths, | spawn portfolios, | draw picks, interactive fan | plot funnels, and explain: true callouts
    Scenario Outline: Fan funnel plot scrub, | spawn portfolio drivers, dynamic TargetPath, and explain: true callouts render cleanly in <mode> mode
      Given a note "Test/unc55h/funnel-dashboard.md" with content:
        """markdown
        ---
        dicePool: 6
        ---

        # Funnel Dashboard

        Inline d6 mean: `◊ (1..this.properties.dicePool | spawn).mean` and shuffled draw size: `◊ 1..4 | draw: 4, replace: false | size`

        ```rhizome
        {%- assign [10, 20, 30] as baseArr -%}
        {%- assign baseArr as editedArr -%}
        {%- assign 99 as editedArr[1] -%}
        {%- assign (~800, 1200, 2000~ | number: 0, currency: "USD") as monthlySave -%}

        - rangeSum={{ 1..5 | map: (@item + @index) | sum }}
        - cowCheck={{ baseArr | json }}|{{ editedArr | json }}
        - drawSorted={{ ["Alpha", "Beta", "Gamma"] | draw: 3, replace: false | sort | join: "," }}

        {{ 1..8
           | pick: (["M", @item] | join: "") as month, (monthlySave | spawn) as saved
           | cumulative: sum: saved as balance
           | plot: x: month, y: balance, target: 8000, title: "8-Month Funnel", explain: true }}

        {%- assign ((monthlySave | spawn: 8 | sum) | number: 0, currency: "USD") as eightMonthTotal -%}
        {{ eightMonthTotal | drivers: versus: 8000, explain: true }}
        ```
        """
      When I open "Test/unc55h/funnel-dashboard.md" in "<mode>" mode
      Then the rendered Rhizome block should have no error callouts
      And no raw inline expression syntax should leak in the view
      And the rendered inline expressions should be:
        | 3.5 |
        | 4   |
      And the rendered Rhizome block should contain "rangeSum=25"
      And the rendered Rhizome block should contain "cowCheck=[10,20,30]|[10,99,30]"
      And the rendered Rhizome block should contain "drawSorted=Alpha,Beta,Gamma"
      And the rendered Rhizome block should contain "How to read this chart"
      And the rendered Rhizome block should contain "How to read these drivers"
      And the rendered Rhizome block should contain "monthlySave (8 independent items)"
      And the view should render 1 uncertain plot chart
      And the view should render 1 uncertain drivers card
      When I scrub the rendered uncertain plot at ratio 0.55 and expect readout containing "90% range"
      Then the rendered Rhizome block should have no error callouts

      Examples:
        | mode         |
        | Reading      |
        | Live Preview |

  Rule: One-time templates freeze sequence fan charts into 3-line | fan blocks and hydrate cleanly when opened
    Scenario: Creating a note from a template freezes | fan with number formatting and renders live fan SVG on open
      Given a note "Test/unc55h/tpl-host.md" with content:
        """markdown
        # Host
        """
      And a template "Freeze Funnel" in "Test/_rhizome" with content:
        """markdown
        ```rhizome active
        {%- target "Test/unc55h/frozen-funnel.md" -%}
        {%- assign (~500, 900, 1500~ | number: 0, currency: "USD") as pace -%}
        {{ 1..6
           | pick: (["W", @item] | join: "") as wk, (pace | spawn) as amt
           | cumulative: sum: amt as total
           | plot: x: wk, y: total, target: 4000, title: "Frozen Funnel", explain: true }}
        ```
        """
      When I open "Test/unc55h/tpl-host.md" in "Live Preview" mode
      And I run command "rhizome:create-note-from-template"
      And I choose template "Freeze Funnel" in the template picker
      Then the note "Test/unc55h/frozen-funnel.md" should exist on disk
      And the note "Test/unc55h/frozen-funnel.md" should contain "| fan: \"number\" | number: 0, currency: \"USD\" | plot:"
      And the note "Test/unc55h/frozen-funnel.md" should contain "explain: true"
      When I open "Test/unc55h/frozen-funnel.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And the view should render 1 uncertain plot chart
      And the rendered Rhizome block should contain "How to read this chart"
      When I scrub the rendered uncertain plot at ratio 0.75 and expect readout containing "90% range"
      Then the rendered Rhizome block should have no error callouts
