Feature: Chunk 1.5 automatic property type assessment, frontmatter propagation, and harmonized 4VL coercion

  Rule: Unassigned properties coerce and compare across frontmatter and inline carriers while preserving Rung-1 strictness
    Background:
      Given a note "Test/coerce/book-high.md" with content:
        """markdown
        ---
        bddSuite: coerce-1-5
        bddRating: 4.8
        bddRead: true
        bddDue: 2026-05-12
        bddCode: "007"
        ---

        High-rated note.
        """
      And a note "Test/coerce/book-quoted.md" with content:
        """markdown
        ---
        bddSuite: coerce-1-5
        bddRating: "4.6"
        bddRead: "false"
        bddDue: 2026-05-20
        bddCode: 7
        ---

        Quoted numeric rating and numeric code.
        """
      And a note "Test/coerce/book-inline.md" with content:
        """markdown
        ---
        bddSuite: coerce-1-5
        ---

        %%.bddRating:: 4.9%%
        %%.bddRead:: true%%
        - bddDue:: 2026-05-15
        - bddSoloCode:: 007
        """
      And a note "Test/coerce/book-low.md" with content:
        """markdown
        ---
        bddSuite: coerce-1-5
        bddRating: 3.9
        ---

        Low-rated note.
        """
      And a note "Test/coerce/book-outlier.md" with content:
        """markdown
        ---
        bddSuite: coerce-1-5
        bddRating: "TBD"
        ---

        Outliercheck: `◊ this.properties.bddRating != 4.3`
        """
      And a note "Test/coerce/book-absent.md" with content:
        """markdown
        ---
        bddSuite: coerce-1-5
        ---

        No rating defined.
        """

    Scenario: Unassigned numeric, boolean, temporal, leading-zero, and 4VL INVALID/VACUOUS comparisons match identically across Query, Rhizome blocks, and inline expressions
      When I query notes matching '.bddSuite == "coerce-1-5" and .bddRating > 4.3'
      Then the query matches should be:
        | path                        |
        | Test/coerce/book-high.md    |
        | Test/coerce/book-inline.md  |
        | Test/coerce/book-quoted.md  |
      When I query notes matching '.bddSuite == "coerce-1-5" and .bddRating != 4.3'
      Then the query matches should be:
        | path                        |
        | Test/coerce/book-high.md    |
        | Test/coerce/book-inline.md  |
        | Test/coerce/book-low.md     |
        | Test/coerce/book-quoted.md  |
      When I query notes matching '.bddSuite == "coerce-1-5" and .bddCode == 7'
      Then the query matches should be:
        | path                        |
        | Test/coerce/book-quoted.md  |
      When I query notes matching '.bddSuite == "coerce-1-5" and .bddCode == "007"'
      Then the query matches should be:
        | path                      |
        | Test/coerce/book-high.md  |
      When I query notes matching '.bddSuite == "coerce-1-5" and .bddSoloCode == 7'
      Then the query matches should be empty
      When I query notes matching '.bddSuite == "coerce-1-5" and .bddSoloCode == "007"'
      Then the query matches should be:
        | path                        |
        | Test/coerce/book-inline.md  |
      When I query notes matching '.bddSuite == "coerce-1-5" and .bddRead == true and .bddDue in 2026'
      Then the query matches should be:
        | path                        |
        | Test/coerce/book-high.md    |
        | Test/coerce/book-inline.md  |
      When I open "Test/coerce/book-outlier.md" in "Reading" mode
      Then the rendered inline expressions should be:
        | value |
        | false |
      Given a note "Test/coerce/dashboard.md" with content:
        """markdown
        # Coercion Dashboard

        ```rhizome
        {%- query pool -%}
          .bddSuite == "coerce-1-5"
        {%- endquery -%}
        - whereGt: {{ query.pool | where: (.bddRating > 4.3) | sort: file.basename | map: file.basename | join: "," }}
        - whereNeq: {{ query.pool | where: (.bddRating != 4.3) | sort: file.basename | map: file.basename | join: "," }}
        - rejectNeq: {{ query.pool | reject: (.bddRating != 4.3) | sort: file.basename | map: file.basename | join: "," }}
        ```
        """
      When I open "Test/coerce/dashboard.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should list:
        | item                                                                 |
        | whereGt: book-high,book-inline,book-quoted                           |
        | whereNeq: book-high,book-inline,book-low,book-quoted                 |
        | rejectNeq: book-absent,book-outlier                                  |

  Rule: Frontmatter propagates one-way to inline occurrences while Explain Plan callouts surface and clear unassigned target-coercion warnings live
    Scenario: Cross-note frontmatter-to-inline propagation, reverse non-propagation, Rung-1 strictness, and live workbench Explain Plan refresh
      Given test property "bddStrictNum" has vault type "number"
      And a note "Test/coerce-wb/fm-source.md" with content:
        """markdown
        ---
        bddSuite: coerce-wb
        bddPropNum: 42
        bddOnlyInline: "4.8"
        bddScore: 4.8
        ---

        Frontmatter source note.
        """
      And a note "Test/coerce-wb/inline-peer.md" with content:
        """markdown
        ---
        bddSuite: coerce-wb
        ---

        %%.bddPropNum:: 007%%
        %%.bddOnlyInline:: 4.8%%
        """
      And a note "Test/coerce-wb/outlier-score.md" with content:
        """markdown
        ---
        bddSuite: coerce-wb
        bddScore: "TBD"
        ---

        Outlier score note.
        """
      And a note "Test/coerce-wb/workbench.md" with content:
        """markdown
        # Coercion Workbench

        ```rhizome-sample
        {%- query strictErr -%}
          .bddStrictNum == "4.3"
        {%- endquery -%}
        {%- query highScores -%}
          .bddSuite == "coerce-wb" and .bddScore > 4.3
        {%- endquery -%}
        {%- query peers -%}
          .bddSuite == "coerce-wb"
        {%- endquery -%}
        {% for item in query.highScores %}- {{ item.file.basename }} ({{ item.properties.bddScore }})
        {% endfor %}
        {%- assign (query.peers | sort: file.basename) as sortedPeers -%}
        {% for p in sortedPeers %}{% if p.file.basename == "fm-source" %}- fmQuoted={{ p.properties.bddOnlyInline | json }}{% endif %}{% if p.file.basename == "inline-peer" %}- peerNum={{ p.properties.bddPropNum | json }}{% endif %}
        {% endfor %}
        ```
        """
      When I open "Test/coerce-wb/workbench.md" in "Reading" mode
      Then the sample workbench explain callout "Query strictErr" should contain "ERROR_TYPE_MISMATCH"
      And the sample workbench explain callout "Query highScores" should contain "1 unusable property value"
      And the sample workbench explain callout "Query highScores" should contain "Unusable Property Values:"
      And the sample workbench preview should list:
        | item                 |
        | fm-source (4.8)      |
        | fmQuoted="4.8"       |
        | peerNum=7            |
      When the note "Test/coerce-wb/outlier-score.md" is updated in the background to:
        """markdown
        ---
        bddSuite: coerce-wb
        bddScore: 3.9
        ---

        Outlier fixed to non-matching valid number.
        """
      Then the sample workbench preview should list:
        | item                 |
        | fm-source (4.8)      |
        | fmQuoted="4.8"       |
        | peerNum=7            |
      And the sample workbench explain callout "Query highScores" should not contain "Unusable Property Values:"

  Rule: Live .obsidian/types.json changes refresh CM6 lint diagnostics, inline expressions, and rendered codeblocks without reloading the note
    Scenario: Switching a seeded property type from text to number clears CM6 lint errors and updates inline and transcluded codeblock renders live
      Given test property "bddLiveMetric" has vault type "text"
      And a note "Test/coercion/live-source.md" with content:
        """markdown
        ---
        bddLiveMetric: "007"
        ---
        Embedded=`◊ this.properties.bddLiveMetric`
        """
      And a note "Test/coercion/live-dashboard.md" with content:
        """markdown
        ---
        bddLiveMetric: "007"
        ---
        Host=`◊ this.properties.bddLiveMetric`

        ```rhizome
        {% query matches %}
          file.path == "Test/coercion/live-source.md" and .bddLiveMetric == 7
        {% endquery %}
        {{ query.matches[0] | content }}
        ```
        """
      When I open "Test/coercion/live-dashboard.md" in "Live Preview" mode
      Then the rendered inline expression should show "007"
      And the editor should report a Rhizome lint error with code "ERROR_TYPE_MISMATCH"
      And the rendered Rhizome block should show an error callout
      When test property "bddLiveMetric" has vault type "number"
      Then the editor should have no Rhizome lint diagnostics
      And the rendered inline expression should show "7"
      And the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should contain "Embedded=7"

