Feature: Frontmatter-only note cloning with {% frontmatter %} on VaultQueryMatch objects

  Background:
    Given the Rhizome folder is set to "Test/_rhizome"
    And a note "Test/fm-clone/child-beat.md" with content:
      """markdown
      ---
      childSecret: HIDDEN_CHILD_YAML
      tags:
        - child-fm-tag
      ---

      Child beat prose %%.childInline:: childVal%% #child-prose-tag.
      """
    And a note "Test/fm-clone/source-scene.md" with content:
      """markdown
      ---
      cloneSuite: source-scene
      owner: Alice
      priority: 3
      Frodo > Shire: 3
      tags:
        - seed-tag
      aliases:
        - Seed Alias
      cssclasses:
        - wide-layout
      RhizomeDoNotIndex: false
      RhizomeCommand: create
      ---

      Opening scene prose %%.owner:: BobInline%% %%.inlineOnly:: secret%% %%~tone::%%tense%%~%% #prose-tag.
      - bareKey:: bareVal
      Dataview [dvKey:: dvVal].

      ![[child-beat]]
      """

  Rule: Passing a VaultQueryMatch note object to {% frontmatter %} clones strictly frontmatter-sourced YAML metadata without duplicating inline properties or prose tags
    Scenario: Cloning a note with transclude: false copies frontmatter-only YAML, preserves raw embeds and inline metadata once, and omits ◊Rhizome
      Given a template "Clone Raw Scene" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- target "Test/fm-clone/cloned-raw.md" -%}
        {%- query scenes -%}
          file.path == "Test/fm-clone/source-scene.md"
        {%- endquery -%}
        {%- frontmatter query.scenes[0] -%}
        {{ query.scenes[0] | content: transclude: false }}
        ```
        """
      When I run command "rhizome:create-note-from-template"
      And I choose template "Clone Raw Scene" in the template picker
      Then the note "Test/fm-clone/cloned-raw.md" should exist on disk
      And the note "Test/fm-clone/cloned-raw.md" should have frontmatter "owner" json equal to '"Alice"'
      And the note "Test/fm-clone/cloned-raw.md" should have frontmatter "priority" json equal to "3"
      And the note "Test/fm-clone/cloned-raw.md" should have frontmatter "Frodo > Shire" json equal to "3"
      And the note "Test/fm-clone/cloned-raw.md" should have frontmatter "tags" json equal to '["seed-tag"]'
      And the note "Test/fm-clone/cloned-raw.md" should have frontmatter "aliases" json equal to '["Seed Alias"]'
      And the note "Test/fm-clone/cloned-raw.md" should have frontmatter "cssclasses" json equal to '["wide-layout"]'
      And the note "Test/fm-clone/cloned-raw.md" should not have frontmatter "inlineOnly"
      And the note "Test/fm-clone/cloned-raw.md" should not have frontmatter "tone"
      And the note "Test/fm-clone/cloned-raw.md" should not have frontmatter "bareKey"
      And the note "Test/fm-clone/cloned-raw.md" should not have frontmatter "dvKey"
      And the note "Test/fm-clone/cloned-raw.md" should not have frontmatter "RhizomeDoNotIndex"
      And the note "Test/fm-clone/cloned-raw.md" should not have frontmatter "RhizomeCommand"
      And the note "Test/fm-clone/cloned-raw.md" should contain "![[child-beat]]"
      And the note "Test/fm-clone/cloned-raw.md" should contain "%%.inlineOnly:: secret%%"
      When I query notes matching 'file.path == "Test/fm-clone/cloned-raw.md" and .(Frodo > Shire) == 3 and .inlineOnly == "secret" and .tone == "tense" and .bareKey == "bareVal" and .dvKey == "dvVal" and #seed-tag and #prose-tag'
      Then the query matches should be:
        | path                       |
        | Test/fm-clone/cloned-raw.md |
      Given a note "Test/fm-clone/verify-occurrences.md" with content:
        """markdown
        ```rhizome
        {%- query cloned -%}
          file.path == "Test/fm-clone/cloned-raw.md"
        {%- endquery -%}
        occCount={{ query.cloned[0].locations.properties | size }}|ownerVal={{ query.cloned[0].properties.owner | json }}
        ```
        """
      When I open "Test/fm-clone/verify-occurrences.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should contain 'occCount=9|ownerVal=["Alice","BobInline"]'

    Scenario: Cloning a note with default recursive transclusion inlines transcluded bodies while keeping strictly source frontmatter YAML
      Given a template "Clone Transcluded Scene" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- target "Test/fm-clone/cloned-transcluded.md" -%}
        {%- query scenes -%}
          file.path == "Test/fm-clone/source-scene.md"
        {%- endquery -%}
        {%- frontmatter query.scenes[0] -%}
        {{ query.scenes[0] | content }}
        ```
        """
      When I run command "rhizome:create-note-from-template"
      And I choose template "Clone Transcluded Scene" in the template picker
      Then the note "Test/fm-clone/cloned-transcluded.md" should exist on disk
      And the note "Test/fm-clone/cloned-transcluded.md" should have frontmatter "owner" json equal to '"Alice"'
      And the note "Test/fm-clone/cloned-transcluded.md" should have frontmatter "Frodo > Shire" json equal to "3"
      And the note "Test/fm-clone/cloned-transcluded.md" should have frontmatter "tags" json equal to '["seed-tag"]'
      And the note "Test/fm-clone/cloned-transcluded.md" should have frontmatter "aliases" json equal to '["Seed Alias"]'
      And the note "Test/fm-clone/cloned-transcluded.md" should have frontmatter "cssclasses" json equal to '["wide-layout"]'
      And the note "Test/fm-clone/cloned-transcluded.md" should not have frontmatter "inlineOnly"
      And the note "Test/fm-clone/cloned-transcluded.md" should not have frontmatter "childSecret"
      And the note "Test/fm-clone/cloned-transcluded.md" should not have frontmatter "childInline"
      And the note "Test/fm-clone/cloned-transcluded.md" should not have frontmatter "RhizomeDoNotIndex"
      And the note "Test/fm-clone/cloned-transcluded.md" should not have frontmatter "RhizomeCommand"
      And the note "Test/fm-clone/cloned-transcluded.md" should contain "Child beat prose"
      And the note "Test/fm-clone/cloned-transcluded.md" should not contain "HIDDEN_CHILD_YAML"
      And the note "Test/fm-clone/cloned-transcluded.md" should not contain "![[child-beat]]"

    Scenario: Passing .properties explicitly copies the merged frontmatter and inline property map while omitting system scopes and ◊Rhizome
      Given a template "Clone Merged Properties" in "Test/_rhizome" with content:
        """markdown
        ```rhizome closed
        {%- target "Test/fm-clone/cloned-merged-props.md" -%}
        {%- query scenes -%}
          file.path == "Test/fm-clone/source-scene.md"
        {%- endquery -%}
        {%- frontmatter query.scenes[0].properties -%}
        Merged property summary.
        ```
        """
      When I run command "rhizome:create-note-from-template"
      And I choose template "Clone Merged Properties" in the template picker
      Then the note "Test/fm-clone/cloned-merged-props.md" should exist on disk
      And the note "Test/fm-clone/cloned-merged-props.md" should have frontmatter "owner" json equal to '["Alice","BobInline"]'
      And the note "Test/fm-clone/cloned-merged-props.md" should have frontmatter "inlineOnly" json equal to '"secret"'
      And the note "Test/fm-clone/cloned-merged-props.md" should have frontmatter "tone" json equal to '"tense"'
      And the note "Test/fm-clone/cloned-merged-props.md" should have frontmatter "bareKey" json equal to '"bareVal"'
      And the note "Test/fm-clone/cloned-merged-props.md" should have frontmatter "dvKey" json equal to '"dvVal"'
      And the note "Test/fm-clone/cloned-merged-props.md" should not have frontmatter "tags"
      And the note "Test/fm-clone/cloned-merged-props.md" should not have frontmatter "aliases"
      And the note "Test/fm-clone/cloned-merged-props.md" should not have frontmatter "cssclasses"
      And the note "Test/fm-clone/cloned-merged-props.md" should not have frontmatter "RhizomeDoNotIndex"
      And the note "Test/fm-clone/cloned-merged-props.md" should not have frontmatter "RhizomeCommand"
