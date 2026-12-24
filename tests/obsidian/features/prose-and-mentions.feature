Feature: Hierarchical prose counts (prose.*) and unlinked mentions (mentions) — pacing analytics, masking, task checklist mentions, live link subtraction, and sample walkthrough notices

  Background:
    Given the Rhizome folder is set to "Test/_rhizome"

  Rule: prose.* counts visible prose across headings, paragraphs, piped WikiLinks, and inline math while skipping hidden metadata, tags, embeds, and tasks
    Scenario: Multi-scene pacing dashboard and inline ◊ readout reflect exact prose hierarchy and update live on prose edits
      Given a note "Test/pm55f/Scenes/Harbor.md" with content:
        """markdown
        ---
        bddSuite: pm55f_scenes
        words: 10
        ---
        # Harbor Dawn

        Fog rolled past [[Test/pm55f/Places/NorthPier|the pier]]. Lights flickered once, then went dark. %%.draft:: 2%% #scene/opening ![[chart.png|400]]

        Formula $x + 1$ held steady.

        - [ ] Revise tide chart

        `◊ this.prose.words`
        """
      And a note "Test/pm55f/Scenes/Stub.md" with content:
        """markdown
        ---
        bddSuite: pm55f_scenes
        words: 10
        ---
        Short stub.
        """
      And a note "Test/pm55f/Dashboard.md" with content:
        """markdown
        # Pacing Dashboard

        ```rhizome
        {%- query ready -%}
          .bddSuite == "pm55f_scenes" and prose.words >= .words
        {%- endquery -%}
        {%- for s in query.ready -%}
        {{ s.file.basename }}:w={{ s.prose.words }},s={{ s.prose.sentences }},p={{ s.prose.paragraphs }},max={{ s.prose.sentenceWords | max }},p2w={{ s.prose.paragraphSentences[1].words }}
        {%- endfor -%}
        ```
        """
      When I open "Test/pm55f/Scenes/Harbor.md" in "Reading" mode
      Then no raw inline expression syntax should leak in the view
      And the rendered inline expression should show "17"
      When I open "Test/pm55f/Dashboard.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should contain "Harbor:w=17,s=4,p=3,max=6,p2w=11"
      And the rendered Rhizome block should not contain "Stub:"
      When the note "Test/pm55f/Scenes/Stub.md" is updated in the background to:
        """markdown
        ---
        bddSuite: pm55f_scenes
        words: 10
        ---
        Twelve crisp morning words now carry this expanded harbor scene past threshold.
        """
      Then the rendered Rhizome block should contain "Stub:w=12,s=1,p=1,max=12"

  Rule: mentions resolves whole-word basename, alias, possessive, and task mentions while subtracting resolved links and surfacing unindexable host notices
    Scenario: Incoming and outgoing unlinked mentions update live when WikiLinks, aliases, or renames occur
      Given a note "Test/pm55f/World/Aragorn.md" with content:
        """markdown
        ---
        aliases: [Strider]
        ---
        Ranger of the North.

        ```rhizome
        {%- query incoming -%}
          mentions <- this
        {%- endquery -%}
        Incoming={{ query.incoming | sort: file.basename | map: file.basename | join: "," }}
        ```
        """
      And a note "Test/pm55f/World/Gondor.md" with content:
        """markdown
        Southern realm.
        """
      And a note "Test/pm55f/Chapters/Ch1.md" with content:
        """markdown
        Strider watched from the shadow while Aragorn's cloak dried near Gondor.

        ```rhizome
        {%- query outgoing -%}
          mentions -> this
        {%- endquery -%}
        Outgoing={{ query.outgoing | sort: file.basename | map: file.basename | join: "," }}
        ```
        """
      And a note "Test/pm55f/Chapters/Checklist.md" with content:
        """markdown
        Planning notes.

        - [ ] Crown Aragorn in the capital
        """
      When I open "Test/pm55f/World/Aragorn.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should contain "Incoming=Ch1,Checklist"
      When I open "Test/pm55f/Chapters/Ch1.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should contain "Outgoing=Aragorn,Gondor"
      When the note "Test/pm55f/Chapters/Ch1.md" is updated in the background to:
        """markdown
        [[Test/pm55f/World/Aragorn|Strider]] watched from the shadow near Gondor.

        ```rhizome
        {%- query outgoing -%}
          mentions -> this
        {%- endquery -%}
        Outgoing={{ query.outgoing | sort: file.basename | map: file.basename | join: "," }}
        ```
        """
      Then the rendered Rhizome block should contain "Outgoing=Gondor"
      And the rendered Rhizome block should not contain "Aragorn"
      When I open "Test/pm55f/World/Aragorn.md" in "Reading" mode
      Then the rendered Rhizome block should contain "Incoming=Checklist"

    Scenario: rhizome-sample renders prose-hierarchy and unlinked-mentions Concept cards and warns on unindexable numeric host titles
      Given a note "Test/pm55f/Sample/1984.md" with content:
        """markdown
        # Numeric Title Sample

        ```rhizome-sample
        {%- query unlinked -%}
          mentions <- this and prose.words > 5
        {%- endquery -%}
        {{ query.unlinked | list: file.basename }}
        ```
        """
      When I open "Test/pm55f/Sample/1984.md" in "Reading" mode
      Then the sample workbench explain callout "Query unlinked" should contain "Host Title Skipped by Unlinked Mentions"
      And the nested callout "Note Word, Sentence & Paragraph Counts" inside explain callout "Concepts Reference" should be collapsed
      And the nested callout "Unlinked Note Mentions" inside explain callout "Concepts Reference" should be collapsed
