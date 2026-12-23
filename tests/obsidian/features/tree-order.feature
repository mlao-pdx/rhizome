Feature: Custom note order (file.nnOrder) — real Notebook Navigator v3.5.x folder/note traversal, Folder Notes, manuscript | content assembly, @export/@import propagation, and inactive walkthrough notices

  Background:
    Given the Rhizome folder is set to "Test/_rhizome"

  Rule: file.nnOrder reflects real Notebook Navigator custom folder order, Folder Note hoisting, and manual sort_index overrides
    Scenario: Manuscript compilation honors folderChildOrder, Folder Notes, and sort_index and updates live when Notebook Navigator reorders folders
      Given a note "Test/tree55e/Book/Act 2/Act 2.md" with content:
        """markdown
        ---
        bddSuite: tree55e_book
        ---
        ACT2_FOLDER_NOTE
        """
      And a note "Test/tree55e/Book/Act 2/Storm.md" with content:
        """markdown
        ---
        bddSuite: tree55e_book
        ---
        ACT2_STORM_SCENE
        """
      And a note "Test/tree55e/Book/Act 1/Setup.md" with content:
        """markdown
        ---
        bddSuite: tree55e_book
        sort_index: 2
        ---
        ACT1_SETUP_SCENE
        """
      And a note "Test/tree55e/Book/Act 1/Opening.md" with content:
        """markdown
        ---
        bddSuite: tree55e_book
        sort_index: 1
        ---
        ACT1_OPENING_SCENE
        """
      And a note "Test/tree55e/Book/Act 1/Notes.md" with content:
        """markdown
        ---
        bddSuite: tree55e_book
        ---
        ACT1_UNRANKED_CODA
        """
      And Notebook Navigator is configured with JSON:
        """json
        {
          "enableFolderNotes": true,
          "folderNoteNamePattern": "{{folder}}",
          "manualSortPropertyKey": "sort_index",
          "folderChildOrder": {
            "Test/tree55e/Book": ["Act 2", "Act 1"]
          },
          "folderSortOverrides": {
            "Test/tree55e/Book/Act 2": "filename-asc",
            "Test/tree55e/Book/Act 1": {
              "option": "property-asc",
              "propertyKey": "sort_index"
            }
          }
        }
        """
      And a note "Test/tree55e/manuscript.md" with content:
        """markdown
        # Compiled Manuscript

        ```rhizome
        {%- query scenes -%}
          .bddSuite == "tree55e_book"
        {%- endquery -%}
        {{ query.scenes | sort: file.nnOrder | content: exclude: ["properties"] }}
        ```
        """
      When I open "Test/tree55e/manuscript.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And in the rendered Rhizome block text "ACT2_FOLDER_NOTE" should appear before "ACT2_STORM_SCENE"
      And in the rendered Rhizome block text "ACT2_STORM_SCENE" should appear before "ACT1_OPENING_SCENE"
      And in the rendered Rhizome block text "ACT1_OPENING_SCENE" should appear before "ACT1_SETUP_SCENE"
      And in the rendered Rhizome block text "ACT1_SETUP_SCENE" should appear before "ACT1_UNRANKED_CODA"
      When Notebook Navigator settings are updated with JSON:
        """json
        {
          "folderChildOrder": {
            "Test/tree55e/Book": ["Act 1", "Act 2"]
          }
        }
        """
      Then the rendered Rhizome block should have no error callouts
      And in the rendered Rhizome block text "ACT1_OPENING_SCENE" should appear before "ACT1_SETUP_SCENE"
      And in the rendered Rhizome block text "ACT1_UNRANKED_CODA" should appear before "ACT2_FOLDER_NOTE"
      And in the rendered Rhizome block text "ACT2_FOLDER_NOTE" should appear before "ACT2_STORM_SCENE"

  Rule: this.file.nnOrder, inline ◊ spans, and @export/@import chains update live when note tree order shifts
    Scenario: Background sort_index edit updates exported tree leader, inline rank offset, and predecessor query live
      Given a note "Test/tree55e/Ch/SceneA.md" with content:
        """markdown
        ---
        bddSuite: tree55e_ch
        sort_index: 1
        ---
        Scene A
        """
      And a note "Test/tree55e/Ch/SceneB.md" with content:
        """markdown
        ---
        bddSuite: tree55e_ch
        sort_index: 2
        ---
        Offset: `◊ this.file.nnOrder - @import.tree55e.firstRank`

        ```rhizome
        {%- query earlier -%}
          .bddSuite == "tree55e_ch" and file.nnOrder < this.file.nnOrder
        {%- endquery -%}
        - leader={{ @import.tree55e.leader }}
        - earlier={{ query.earlier | map: file.basename | join: "," }}
        ```
        """
      And a note "Test/tree55e/exporter.md" with content:
        """markdown
        # Tree Exporter

        ```rhizome
        {%- query scenes -%}
          .bddSuite == "tree55e_ch"
        {%- endquery -%}
        {%- assign (query.scenes | sort: file.nnOrder | first) as firstScene -%}
        {%- export firstScene.file.basename as tree55e.leader -%}
        {%- export firstScene.file.nnOrder as tree55e.firstRank -%}
        ```
        """
      And Notebook Navigator is configured with JSON:
        """json
        {
          "manualSortPropertyKey": "sort_index",
          "folderSortOverrides": {
            "Test/tree55e/Ch": {
              "option": "property-asc",
              "propertyKey": "sort_index"
            }
          }
        }
        """
      When I open "Test/tree55e/Ch/SceneB.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And no raw inline expression syntax should leak in the view
      And the rendered inline expression should show "1"
      And the rendered Rhizome block should contain "leader=SceneA"
      And the rendered Rhizome block should contain "earlier=SceneA"
      When the note "Test/tree55e/Ch/SceneA.md" is updated in the background to:
        """markdown
        ---
        bddSuite: tree55e_ch
        sort_index: 10
        ---
        Scene A
        """
      Then the rendered inline expression should show "0"
      And the rendered Rhizome block should contain "leader=SceneB"
      And the rendered Rhizome block should contain "earlier="
      And the rendered Rhizome block should not contain "earlier=SceneA"

  Rule: Disabling Notebook Navigator evaluates file.nnOrder to null and surfaces the Custom Note Order Inactive notice in rhizome-sample
    Scenario: Disabling and re-enabling Notebook Navigator updates rhizome-sample preview, Things to Check, and Concepts Reference live
      Given a note "Test/tree55e/Sample/Beta.md" with content:
        """markdown
        ---
        bddSuite: tree55e_sample
        sort_index: 2
        ---
        Beta
        """
      And a note "Test/tree55e/Sample/Alpha.md" with content:
        """markdown
        ---
        bddSuite: tree55e_sample
        sort_index: 1
        ---
        Alpha
        """
      And Notebook Navigator is configured with JSON:
        """json
        {
          "manualSortPropertyKey": "sort_index",
          "folderSortOverrides": {
            "Test/tree55e/Sample": {
              "option": "property-asc",
              "propertyKey": "sort_index"
            }
          }
        }
        """
      And a note "Test/tree55e/workbench.md" with content:
        """markdown
        # Tree Order Sample

        ```rhizome-sample
        {%- query ranked -%}
          .bddSuite == "tree55e_sample" and file.nnOrder is present
        {%- endquery -%}
        {{ query.ranked | sort: file.nnOrder | list: file.basename }}
        ```
        """
      When I open "Test/tree55e/workbench.md" in "Reading" mode
      Then the sample workbench preview should list:
        | item  |
        | Alpha |
        | Beta  |
      And the sample workbench explain callout "Query ranked" should not contain "Custom Note Order Inactive"
      And the nested callout "Custom Note Order" inside explain callout "Concepts Reference" should be collapsed
      When Notebook Navigator is disabled
      Then the sample workbench summary should contain "0"
      And the sample workbench explain callout "Query ranked" should contain "Custom Note Order Inactive"
      And the sample workbench explain callout "Template Walkthrough" should contain "Custom Note Order Inactive"
      When Notebook Navigator is enabled
      Then the sample workbench preview should list:
        | item  |
        | Alpha |
        | Beta  |
      And the sample workbench explain callout "Query ranked" should not contain "Custom Note Order Inactive"
