Feature: Query and Template 6-level arithmetic, 9-unit temporal shifts, ISO quarters/weeks, and directional containment parity

  Rule: Query blocks and Liquid where filters evaluate arithmetic ratios, 9-unit duration shifts, and 4VL vacuity/invalidity identically
    Scenario: Live Preview codeblock matches identical notes across {% query %} and | where: for ratios and duration shifts and reacts to updates
      Given a note "Test/ep/proj-alpha.md" with content:
        """markdown
        ---
        bddSuite: ep-parity
        done: 9
        total: 10
        start: 2026-10-01
        due: 2026-10-20
        ---

        Alpha meets >= 80% and due within 3 weeks of start.
        """
      And a note "Test/ep/proj-bravo.md" with content:
        """markdown
        ---
        bddSuite: ep-parity
        done: 6
        total: 10
        start: 2026-10-01
        due: 2026-10-15
        ---

        Bravo starts below 80% completion.
        """
      And a note "Test/ep/proj-zero.md" with content:
        """markdown
        ---
        bddSuite: ep-parity
        done: 5
        total: 0
        start: 2026-10-01
        due: 2026-10-10
        ---

        Zero divisor evaluates to 4VL VACUOUS.
        """
      And a note "Test/ep/proj-tbd.md" with content:
        """markdown
        ---
        bddSuite: ep-parity
        done: "TBD"
        total: 10
        start: 2026-10-01
        due: 2026-10-10
        ---

        Mistyped operand evaluates to 4VL INVALID.
        """
      And a note "Test/ep/dashboard.md" with content:
        """markdown
        # Expression Parity Dashboard

        ```rhizome
        {%- query all_suite -%}
          .bddSuite == "ep-parity"
        {%- endquery -%}
        {%- query via_query -%}
          .bddSuite == "ep-parity" and (.done / .total) * 100 >= 80 and .due <= .start + 3w
        {%- endquery -%}
        {%- assign (query.all_suite | where: ((.done / .total) * 100 >= 80 and .due <= .start + 3w) | sort: file.basename) as via_where -%}
        {%- assign (query.via_query | sort: file.basename) as q_sorted -%}
        - query={{ q_sorted | map: file.basename | join: "," }}
        - where={{ via_where | map: file.basename | join: "," }}
        ```
        """
      When I open "Test/ep/dashboard.md" in "Live Preview" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should list:
        | item             |
        | query=proj-alpha |
        | where=proj-alpha |
      When the note "Test/ep/proj-bravo.md" is updated in the background to:
        """markdown
        ---
        bddSuite: ep-parity
        done: 8
        total: 10
        start: 2026-10-01
        due: 2026-10-15
        ---

        Bravo promoted to 80% completion.
        """
      Then the rendered Rhizome block should list:
        | item                        |
        | query=proj-alpha,proj-bravo |
        | where=proj-alpha,proj-bravo |

  Rule: Interval containment via in and unquoted ISO quarters, weeks, and datetimes work across Reading and Live Preview
    Scenario: Interval containment via in vs exact == and ISO quarter/week iteration render identically in Reading and Live Preview
      Given a note "Test/ep/win-quarter.md" with content:
        """markdown
        ---
        bddSuite: ep-temporal
        window: 2026-Q4
        ---

        Quarter window note.
        """
      And a note "Test/ep/win-exact.md" with content:
        """markdown
        ---
        bddSuite: ep-temporal
        window: 2026-10-22
        ---

        Exact day window note.
        """
      And a note "Test/ep/temporal-host.md" with content:
        """markdown
        # Temporal Parity Host

        ```rhizome
        {%- query day_in_win -%}
          .bddSuite == "ep-temporal" and 2026-10-22 in .window
        {%- endquery -%}
        {%- query win_in_day -%}
          .bddSuite == "ep-temporal" and .window == 2026-10-22
        {%- endquery -%}
        {%- assign (query.day_in_win | sort: file.basename) as a -%}
        {%- assign (query.win_in_day | sort: file.basename) as b -%}
        - fine_in_coarse={{ a | map: file.basename | join: "," }}
        - coarse_in_fine={{ b | map: file.basename | join: "," }}
        - next_q={{ 2026-Q4 + 1q }}
        - quarters={% for q in 2026-Q1..2026-Q4 %}{{ q }};{% endfor %}
        - week53={{ 2026-W53 }}
        ```
        """
      When I open "Test/ep/temporal-host.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should list:
        | item                                   |
        | fine_in_coarse=win-exact,win-quarter   |
        | coarse_in_fine=win-exact               |
        | next_q=2027-Q1                         |
        | quarters=2026-Q1;2026-Q2;2026-Q3;2026-Q4; |
        | week53=2026-W53                        |
      When I switch the active note to "Live Preview" mode
      Then the rendered Rhizome block should list:
        | item                                   |
        | fine_in_coarse=win-exact,win-quarter   |
        | coarse_in_fine=win-exact               |
        | next_q=2027-Q1                         |
        | quarters=2026-Q1;2026-Q2;2026-Q3;2026-Q4; |
        | week53=2026-W53                        |

  Rule: CodeMirror 6 lint diagnostics flag invalid dimensional mixes and unspaced binary minus and clear on recovery
    Scenario: Editor reports ERROR_INVALID_OPERATOR_FOR_TYPE on Duration * Duration and SYNTAX_ERROR on unspaced minus then recovers with Date - Date
      Given a note "Test/ep/lint-guards.md" with content:
        """markdown
        # Lint Guards

        ```rhizome
        {% query bad_dim %}
          3w * 2d == 6w
        {% endquery %}
        ```
        """
      When I open "Test/ep/lint-guards.md" in "Live Preview" mode
      Then the editor should report a Rhizome lint error with code "ERROR_INVALID_OPERATOR_FOR_TYPE"
      And the rendered Rhizome block should show an error callout
      When I replace the editor content of the active note with:
        """markdown
        # Lint Guards

        ```rhizome
        {% query bad_minus %}
          .score -5 > 0
        {% endquery %}
        ```
        """
      Then the editor should report a Rhizome lint error with code "SYNTAX_ERROR"
      And the rendered Rhizome block should show an error callout
      When I replace the editor content of the active note with:
        """markdown
        # Lint Guards

        ```rhizome
        {% query fixed %}
          .score - 5 > 0 and file.modified - file.created >= 0ms
        {% endquery %}
        - Validated count={{ query.fixed | size }}
        ```
        """
      Then the editor should have no Rhizome lint diagnostics
      And the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should list:
        | item              |
        | Validated count=0 |

  Rule: Date - Date subtraction, Duration / Duration unit cancellation, and | duration formatting match across Query, Liquid, and inline expressions
    Scenario: Story-age unit cancellation, timespan reducers, and | duration styles render and update reactively
      Given the following notes exist:
        | path                   | bddSuite | born       | started    | completed  | body   |
        | Test/ep/char-ada.md    | ep-dur   | 2000-03-01 | 2026-10-01 | 2026-10-11 | Ada    |
        | Test/ep/char-grace.md  | ep-dur   | 2005-06-15 | 2026-10-01 | 2026-10-21 | Grace  |
      And a note "Test/ep/dur-host.md" with content:
        """markdown
        ---
        storyDate: 2025-10-15
        ---
        # Duration Host

        Span inline: `◊ (this.properties.storyDate - 2000-03-01) | duration: "y/mo"`

        ```rhizome
        {%- query all_chars -%}
          .bddSuite == "ep-dur"
        {%- endquery -%}
        {%- query adults_q -%}
          .bddSuite == "ep-dur" and (this.properties.storyDate - .born) / 1y >= 25
        {%- endquery -%}
        {%- assign (query.all_chars | where: ((this.properties.storyDate - .born) / 1y >= 25) | sort: file.basename) as adults_w -%}
        - By query: {{ query.adults_q | sort: file.basename | map: file.basename | join: ", " }}
        - By where: {{ adults_w | map: file.basename | join: ", " }}
        - Ada age: {{ (this.properties.storyDate - adults_w[0].properties.born) | duration: "y, mo", style: "long" }}
        - Total span: {{ query.all_chars | sum: (.completed - .started) }}
        - Avg span: {{ query.all_chars | avg: (.completed - .started) }}
        ```
        """
      When I open "Test/ep/dur-host.md" in "Reading" mode
      Then the rendered inline expression should show "25y 7mo"
      And the rendered Rhizome block should list:
        | item                            |
        | By query: char-ada              |
        | By where: char-ada              |
        | Ada age: 25 years, 7 months     |
        | Total span: 30d                 |
        | Avg span: 15d                   |
      When I set frontmatter "born" to "1998-06-15" on "Test/ep/char-grace.md"
      Then the rendered Rhizome block should list:
        | item                                   |
        | By query: char-ada, char-grace         |
        | By where: char-ada, char-grace         |
        | Ada age: 25 years, 7 months            |
        | Total span: 30d                        |
        | Avg span: 15d                          |

  Rule: Sample workbench Explain Plan surfaces coercion warnings for mistyped arithmetic operands and clears live
    Scenario: Unassigned mistyped numeric operand inside arithmetic surfaces Vault Property Coercion warning in Explain Plan
      Given the following notes exist:
        | path                  | bddSuite | bddActual | bddBudget | body        |
        | Test/ep/wb-over.md    | ep-wb    | 130       | 100       | Over budget |
        | Test/ep/wb-invalid.md | ep-wb    | 200       | TBD       | Bad budget  |
      And a note "Test/ep/wb-host.md" with content:
        """markdown
        # Arithmetic Workbench

        ```rhizome-sample
        {%- query over_budget -%}
          .bddSuite == "ep-wb" and .bddActual > .bddBudget * 1.1
        {%- endquery -%}
        {% for n in query.over_budget %}- {{ n.file.basename }}
        {% endfor %}
        ```
        """
      When I open "Test/ep/wb-host.md" in "Reading" mode
      Then the sample workbench preview should list:
        | item    |
        | wb-over |
      And the sample workbench explain callout "Query over_budget" should contain "1 unusable property value"
      And the sample workbench explain callout "Query over_budget" should contain "Unusable Property Values:"
      When I set numeric frontmatter "bddBudget" to 150 on "Test/ep/wb-invalid.md"
      Then the sample workbench preview should list:
        | item       |
        | wb-invalid |
        | wb-over    |
      And the sample workbench explain callout "Query over_budget" should not contain "Unusable Property Values:"
