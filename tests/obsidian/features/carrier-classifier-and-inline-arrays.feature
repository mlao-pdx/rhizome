Feature: Chunk 5.0 carrier-scoped classifiers, inline scalar arrays, and ordered concatenation

  Rule: Parentheses and pipes stay literal on YAML, single, and bare carriers while pair (~) and .(...) evaluate full classify()
    Scenario: Cost (USD), A | B, bare > contexts, legacy Dataview - (k:: v) coexistence, and ~ alternation
      Given a note "Test/c50/carriers.md" with content:
        """markdown
        ---
        bddSuite: c50-carriers
        "bddCost (USD)": 50
        "bddChoice | Mode": alpha
        ---

        %%.bddDot (USD) > Q1:: 25%%
        %%!bddBang | Flag:: ready%%
        %%~(bddPairA | bddPairB) > review::%%4.8%%%%
        - bddBare (USD) > Q2:: 75
        - (bddDvFallback:: legacy-ok)
        """
      And a note "Test/c50/carriers-view.md" with content:
        """markdown
        ```rhizome
        {%- query notes -%}
          .bddSuite == "c50-carriers"
        {%- endquery -%}
        {%- assign query.notes[0] as n -%}
        - fmCost={{ n.properties["bddCost (USD)"] }}|fmPipe={{ n.properties["bddChoice | Mode"] }}
        - dot={{ n.(bddDot \(USD\) > Q1) }}|bang={{ n.properties["bddBang | Flag"] }}|bare={{ n.(bddBare \(USD\) > Q2) }}
        - pair={{ n.((bddPairA | bddPairB) > review) | join: "," }}|dv={{ n.properties.bddDvFallback }}
        ```
        """
      When I query notes matching '.bddSuite == "c50-carriers" and .(bddCost \(USD\)) == 50 and .(bddBare \(USD\) > Q2) == 75 and .(bddPairA > review) == 4.8 and .bddDvFallback == "legacy-ok"'
      Then the query matches should be:
        | path                 |
        | Test/c50/carriers.md |
      When I open "Test/c50/carriers-view.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should list:
        | item                                     |
        | fmCost=50\|fmPipe=alpha                  |
        | dot=25\|bang=ready\|bare=75              |
        | pair=4.8,4.8\|dv=legacy-ok               |

  Rule: Explicit .obsidian/types.json keys containing > stay verbatim on YAML frontmatter without splitting contexts
    Scenario: Registered types.json key preserves raw > key with empty contexts while unregistered > splits linearly
      Given test property "bddPipe > Key" has vault type "number"
      And a note "Test/c50/verbatim.md" with content:
        """markdown
        ---
        bddSuite: c50-verbatim
        "bddPipe > Key": 99
        "bddLinear > Sub": 88
        ---

        ```rhizome
        - verbatimVal={{ this.properties["bddPipe > Key"] }}
        - verbatimCtxCount={{ this.locations.properties | where: (property == "bddPipe > Key") | map: contexts | flatten | size }}
        - linearVal={{ this.(bddLinear > Sub) }}
        - linearCtx={{ this.locations.properties | where: (property == "bddLinear") | map: contexts | flatten | join: "," }}
        ```
        """
      When I open "Test/c50/verbatim.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should list:
        | item               |
        | verbatimVal=99     |
        | verbatimCtxCount=0 |
        | linearVal=88       |
        | linearCtx=Sub      |

  Rule: Inline [...] scalar arrays, link attribution, bracketed prose fallback, and Rung-1/Rung-2 multitext behavior
    Scenario: Heterogeneous [...] arrays, quoted WikiLink attribution, prose fallback, and Rung-1 vs Rung-2 multitext
      Given test property "bddExplicitList" has vault type "multitext"
      And a note "Test/c50/Ada.md" with content:
        """markdown
        ---
        bddSuite: c50-arrays-target
        ---

        Target note for inline array link attribution.
        """
      And a note "Test/c50/fm-multitext.md" with content:
        """markdown
        ---
        bddSuite: c50-arrays
        bddRung2Mix:
          - alpha
          - beta
        ---

        Frontmatter list source widening bddRung2Mix to multitext under Rung 2.
        """
      And a note "Test/c50/arrays-host.md" with content:
        """markdown
        ---
        bddSuite: c50-arrays
        bddExplicitList:
        ---

        %%.bddItems:: [42, "007", 2026-03-01, true]%%
        %%.bddRefs:: ["[[Test/c50/Ada|Ada]]"]%%
        %%.bddSoloLink:: [[Test/c50/Ada]]%%
        %%.bddCodeSpan:: `[1, 2]`%%
        - bddBareCode:: [`1`, 2]
        %%.bddExplicitList:: Ada Lovelace%%
        %%.bddRung2Mix:: 42%%

        ```rhizome
        - items={{ this.properties.bddItems | join: "|" }}|count={{ this.properties.bddItems | size }}
        - soloLink={{ this.properties.bddSoloLink }}:{{ this.properties.bddSoloLink | size }}|code={{ this.properties.bddCodeSpan }}:{{ this.properties.bddCodeSpan | size }}|bareCode={{ this.properties.bddBareCode }}:{{ this.properties.bddBareCode | size }}
        - explicitIsArr={{ this.properties.bddExplicitList | size }}:{{ this.properties.bddExplicitList | join: "," }}
        - refLinks={{ this.links | where: (property == "bddRefs") | map: target | join: "," }}
        ```
        """
      When I query notes matching '.bddSuite == "c50-arrays" and .bddItems > 40 and .bddItems == "007" and .bddRung2Mix > 40 and .bddRefs -> { file.path == "Test/c50/Ada.md" }'
      Then the query matches should be:
        | path                     |
        | Test/c50/arrays-host.md  |
      When I open "Test/c50/arrays-host.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should list:
        | item                                                                   |
        | items=42\|007\|2026-03-01\|true\|count=4                               |
        | soloLink=Test/c50/Ada:16\|code=[1, 2]:8\|bareCode=[1, 2]:8             |
        | explicitIsArr=1:Ada Lovelace                                           |
        | refLinks=Test/c50/Ada.md                                               |

  Rule: Case-insensitive key folding onto first-seen casing and document-order concatenation
    Scenario: Frontmatter and inline Cite/cite occurrences fold onto first-seen casing and concatenate in order
      Given a note "Test/c50/concat-inline-first.md" with content:
        """markdown
        ---
        bddSuite: c50-concat
        ---

        %%.bddCite:: [Smith 2024]%%
        %%.bddcite::%%
        %%.BDDCITE:: [Beppie 2026]%%
        """
      And a note "Test/c50/concat-fm-first.md" with content:
        """markdown
        ---
        bddSuite: c50-concat
        bddcite: "[Origin 2020]"
        ---

        %%.bddCite:: ["[Followup 2022]", "[Synthesis 2025]"]%%
        """
      And a note "Test/c50/concat-view.md" with content:
        """markdown
        ```rhizome
        {%- query docs -%}
          .bddSuite == "c50-concat"
        {%- endquery -%}
        {%- assign (query.docs | sort: file.basename) as ordered -%}
        {% for d in ordered %}- {{ d.file.basename }}: keys={% for pair in d.properties %}{% if pair[0] != "bddSuite" %}{{ pair[0] }}{% endif %}{% endfor %} vals={{ d.properties.bddcite | join: " -> " }}
        {% endfor %}
        ```
        """
      When I open "Test/c50/concat-view.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should list:
        | item                                                                                          |
        | concat-fm-first: keys=bddcite vals=[Origin 2020] -> [Followup 2022] -> [Synthesis 2025]       |
        | concat-inline-first: keys=bddCite vals=[Smith 2024] -> [Beppie 2026]                          |
