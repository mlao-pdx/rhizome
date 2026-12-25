Feature: Uncertain visuals — inline sparklines & micro-bars, interactive | plot crosshair, | drivers sensitivity cards, scenario-muxed {% if %}, and one-time sketch freezing

  Background:
    Given the Rhizome folder is set to "Test/_rhizome"
    And a note "Test/unc55b/auth-work.md" with content:
      """markdown
      ---
      bddSuite: unc55b
      days: "~6d, 12d, 28d~"
      ---
      # Auth Work
      """
    And a note "Test/unc55b/copy-work.md" with content:
      """markdown
      ---
      bddSuite: unc55b
      days: "~1d, 2d, 4d~"
      ---
      # Copy Work
      """

  Rule: Reactive views render .rhizome-dist sparklines, .rhizome-cmp micro-bars, interactive | plot charts, | drivers cards, and [!uncertain] callouts
    Scenario Outline: Reactive uncertain visuals, plot scrub, and scenario-muxed branches render cleanly in <mode> mode
      Given a note "Test/unc55b/visual-dashboard.md" with content:
        """markdown
        ---
        myRange: "~10, 18, 35~"
        ---

        # Uncertain Visuals

        Inline range: `◊ this.properties.myRange` and check: `◊ (this.properties.myRange <= 25)`

        | Metric | Hydration |
        | --- | --- |
        | Saved | `◊ 80% \| cmp` |

        ```rhizome
        {%- query work -%}
          .bddSuite == "unc55b"
        {%- endquery -%}
        {%- assign (query.work | sum: .days) as totalDays -%}
        {{ query.work | sort: file.basename asc | pick: file.basename as Task, .days as Effort, (.days <= 10d) as Fast | table }}

        {{ totalDays | plot: target: 22d, title: "Total Work Forecast" }}

        {{ (totalDays <= 22d) | drivers: top: 5 }}

        {%- assign (totalDays | drivers | where: (share >= 10%)) as pipeRows -%}
        - topDriverCount={{ pipeRows | size }}

        | Row | Split |
        | --- | --- |
        | Gate | {% if ~75%~ %}Ship{% else %}Hold{% endif %} |

        {% if ~80%~ %}
        {%- assign 10 as muxed -%}
        Primary launch track active.
        {% else %}
        {%- assign 40 as muxed -%}
        Fallback buffer track.
        {% endif %}

        - muxedMedian={{ muxed.p50 }}
        ```
        """
      When I open "Test/unc55b/visual-dashboard.md" in "<mode>" mode
      Then the rendered Rhizome block should have no error callouts
      And no raw inline expression syntax should leak in the view
      And the view should render at least 3 uncertain sparklines and 4 uncertain comparison bars
      And the view should render 1 uncertain plot chart
      And the view should render 1 uncertain drivers card
      And the view should render 1 inline uncertain split pill
      And the view should render an expanded true uncertain callout and a collapsed false uncertain callout
      And the rendered Rhizome block should contain "topDriverCount=1"
      And the rendered Rhizome block should contain "muxedMedian=10"
      When I scrub the rendered uncertain plot at ratio 0.65 and expect readout containing "chance of"
      Then the rendered Rhizome block should have no error callouts

      Examples:
        | mode         |
        | Reading      |
        | Live Preview |

  Rule: Clicking a | drivers link navigates directly to the upstream source note
    Scenario: Selecting an internal driver link opens the upstream note in the workspace
      Given a note "Test/unc55b/driver-nav.md" with content:
        """markdown
        # Driver Nav

        ```rhizome
        {%- query work -%}
          .bddSuite == "unc55b"
        {%- endquery -%}
        {%- assign (query.work | sum: .days) as totalDays -%}
        {{ totalDays | drivers }}
        ```
        """
      When I open "Test/unc55b/driver-nav.md" in "Reading" mode
      Then the view should render 1 uncertain drivers card
      When I click the uncertain driver link for "Test/unc55b/auth-work"
      Then the active workspace note should be "Test/unc55b/auth-work.md"

  Rule: One-time templates freeze | dist, | cmp, | plot 3-line blocks, and | drivers Markdown tables onto disk
    Scenario: Creating a note from a template writes self-contained sketches and renders live SVGs when opened
      Given a note "Test/unc55b/tpl-host.md" with content:
        """markdown
        # Template Host
        """
      And a template "Freeze Forecast" in "Test/_rhizome" with content:
        """markdown
        ```rhizome active
        {%- target "Test/unc55b/frozen-forecast.md" -%}
        {%- query work -%}
          .bddSuite == "unc55b"
        {%- endquery -%}
        {%- assign (query.work | sum: .days) as totalDays -%}
        Summary range: {{ totalDays }}
        Hits 22d: {{ totalDays <= 22d }}

        {{ totalDays | plot: target: 22d, title: "Frozen Plot" }}

        {{ totalDays | drivers }}
        ```
        """
      When I open "Test/unc55b/tpl-host.md" in "Live Preview" mode
      And I run command "rhizome:create-note-from-template"
      And I choose template "Freeze Forecast" in the template picker
      Then the note "Test/unc55b/frozen-forecast.md" should exist on disk
      And the note "Test/unc55b/frozen-forecast.md" should contain "| dist: \"duration\", unit: \"d\"`"
      And the note "Test/unc55b/frozen-forecast.md" should contain "| cmp"
      And the note "Test/unc55b/frozen-forecast.md" should contain "| plot: target: 22d, title: \"Frozen Plot\" }}"
      And the note "Test/unc55b/frozen-forecast.md" should contain "[[Test/unc55b/auth-work\|days]]"
      When I open "Test/unc55b/frozen-forecast.md" in "Reading" mode
      Then no raw inline expression syntax should leak in the view
      And the view should render at least 1 uncertain sparklines and 1 uncertain comparison bars
      And the view should render 1 uncertain plot chart

  Rule: rhizome-sample surfaces the downsampled forecast notice and Reading Sensitivity Drivers concept card
    Scenario: Workbench displays Sampled Forecast Preview on > 100 matching notes and explains | drivers patterns
      Given 110 notes matching pattern "Test/unc55b/many/item-{n}.md" with content:
        """markdown
        ---
        bddSuite: unc55b_many
        days: 4d
        ---
        """
      And a note "Test/unc55b/sample-skew.md" with content:
        """markdown
        # Sample Skew Workbench

        ```rhizome-sample
        {%- query history -%}
          .bddSuite == "unc55b_many"
        {%- endquery -%}
        {%- assign (query.history | estimate: .days | default: ~2d, 5d, 9d~) as est -%}
        {{ est | drivers }}
        ```
        """
      When I open "Test/unc55b/sample-skew.md" in "Reading" mode
      Then the sample workbench preview callout "Sampled Forecast Preview" should contain "100 of 110 matching notes"
      And the sample workbench explain callout "Concepts Reference" should contain "What Sways an Outcome Most"
