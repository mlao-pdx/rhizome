Feature: Stage 1 inline property carriers, §8 tag excision, and Reading-mode P2 hiding

  Rule: Delimited Rhizome inline properties and PositionMarkers never leak in Obsidian Reading mode (P2)
    Scenario: Reading mode hides single, pair wrapper, and PositionMarker comments while keeping pair prose, bare items, and code intact
      Given a note "Test/inline/p2-reading.md" with content:
        """markdown
        ---
        bddSuite: inline-props
        ---

        %% ◊prepend %%
        %%. ◊prepend — newest entries first %%

        # Chapter Notes

        Opening paragraph %%.bddStage:: active%% and collapsed %%!bddSecret:: vault-key%%.

        Character %%~bddRole::%%Lead investigator%%%% and %%~bddSummary::%%Visible pair prose%%~ closer note%%.

        - bddAge>ch3:: 34 #character
        - bddColor:: \#ff0000

        Inline literal `%%.code_inline:: literal%%` stays inside code.

        ```markdown
        %%!code_fenced:: literal%%
        ```

        %%! ◊append — keep at bottom %%
        """
      When I open "Test/inline/p2-reading.md" in "Reading" mode
      Then no raw comment or inline property syntax should leak in Reading mode
      And the Reading mode prose should contain "Lead investigator"
      And the Reading mode prose should contain "Visible pair prose"
      And the Reading mode prose should contain "bddAge>ch3:: 34"
      And the Reading mode prose should contain "#ff0000"
      And the Reading mode prose should not contain "bddStage"
      And the Reading mode prose should not contain "vault-key"
      And the Reading mode prose should not contain "closer note"
      And the rendered code spans should include "%%.code_inline:: literal%%"
      And the rendered code spans should include "%%!code_fenced:: literal%%"

    Scenario: Escaped percent openers and indented code render literally without indexing properties
      Given a note "Test/inline/p2-escaped.md" with content:
        """markdown
        ---
        bddSuite: inline-props
        ---

        Escaped opener \%%.bddEscaped:: literal%% in prose.

        	%%.bddIndented:: literal%%
        """
      When I open "Test/inline/p2-escaped.md" in "Reading" mode
      Then the Reading mode prose should contain "%%.bddEscaped:: literal%%"
      And the rendered code spans should include "%%.bddIndented:: literal%%"
      When I query notes matching '.bddSuite == "inline-props" and (.bddEscaped is present or .bddIndented is present)'
      Then the query matches should be empty

  Rule: Inline properties, YAML classifiers, §8 tag containment excision, and \# unescaping are indexed and reactive
    Background:
      Given a note "Test/inline/ada.md" with content:
        """markdown
        ---
        bddSuite: inline-props
        "bddRating > book": "4.5"
        ---

        %%.bddStage:: active%%
        %%!bddPin:: #onlytag%%
        %%~bddRating > (author | prose)::%%4.5%%%%
        %%~bddRole::%% Lead #character %%%%
        - bddAge>ch3:: 34 #character
        - bddColor:: \#ff0000
        Legacy [bddLegacy:: shipped #release]
        """
      And a note "Test/inline/ben.md" with content:
        """markdown
        ---
        bddSuite: inline-props
        "bddRating>film": "3.0"
        ---

        %%.bddStage:: draft%%
        - bddAge>ch1:: 28
        """

    Scenario: Vault queries resolve classifier contexts, §8 tag excision, null normalization, and \# unescaping
      When I query notes matching '.bddSuite == "inline-props" and .(bddAge > ch3) == "34" and .bddRole == "Lead" and .bddColor == "#ff0000"'
      Then the query matches should be:
        | path               |
        | Test/inline/ada.md |
      When I query notes matching '.bddSuite == "inline-props" and .(bddRating > book) == "4.5" and .(bddRating > author) == "4.5"'
      Then the query matches should be:
        | path               |
        | Test/inline/ada.md |
      When I query notes matching '.bddSuite == "inline-props" and .bddPin is present and .bddPin is null and .bddLegacy == "shipped"'
      Then the query matches should be:
        | path               |
        | Test/inline/ada.md |

    Scenario: Reactive Rhizome codeblock renders Stage-2 property tag provenance and reacts to background inline edits
      Given a note "Test/inline/dashboard.md" with content:
        """markdown
        # Inline Property Dashboard

        ```rhizome
        {%- query cast -%}
          .bddSuite == "inline-props" and .bddStage == "active"
        {%- endquery -%}
        {%- assign (query.cast | sort: file.basename) as ordered -%}
        {% for item in ordered %}- {{ item.file.basename }}: role={{ item.properties.bddRole }} color={{ item.properties.bddColor }} tagged={{ item.locations.properties | where: (tags contains "character") | map: property | join: "+" }}
        {% endfor %}
        ```
        """
      When I open "Test/inline/dashboard.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should list:
        | item                                                    |
        | ada: role=Lead color=#ff0000 tagged=bddRole+bddAge      |
      When the note "Test/inline/ben.md" is updated in the background to:
        """markdown
        ---
        bddSuite: inline-props
        ---

        %%.bddStage:: active%%
        %%~bddRole::%% Mentor #character %%%%
        - bddColor:: \#00ff00
        """
      Then the rendered Rhizome block should list:
        | item                                                    |
        | ada: role=Lead color=#ff0000 tagged=bddRole+bddAge      |
        | ben: role=Mentor color=#00ff00 tagged=bddRole           |
