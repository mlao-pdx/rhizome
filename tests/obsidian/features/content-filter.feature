Feature: Asynchronous note content extraction, enrichment, transclusion, and manuscript compilation

  Background:
    Given the Rhizome folder is set to "Test/_rhizome"

  Rule: Reactive | content extracts cleaned sections, enriches records, and updates live when transcluded notes change
    Scenario: Reactive codeblock renders cleaned prose, word-count enrichment, and updates when a transcluded note changes
      Given a note "Test/content/snippet.md" with content:
        """markdown
        ---
        snippetSecret: HIDDEN_SNIPPET_YAML
        ---

        Transcluded beat from `◊ this.file.basename`.
        """
      And a note "Test/content/scene-01.md" with content:
        """markdown
        ---
        bddSuite: content
        povIcon: lucide-Star
        sceneSecret: HIDDEN_SCENE_YAML
        ---

        # Opening Scene Title

        ## Prose

        The storm gathered over [[Test/places/Harbor|Old Harbor]] `◊ this.properties.povIcon | icon: color: "accent"` %%~tone::%%with rising tension%%~%% [wordGoal:: 500] [TODO: polish].

        ![[snippet]]

        ```rhizome
        {{ "should-be-stripped-in-reactive" }}
        ```

        ## Scratchpad

        Private outline notes.
        """
      And a note "Test/content/dashboard.md" with content:
        """markdown
        # Content Dashboard

        ```rhizome
        {%- query scenes -%}
          .bddSuite == "content"
        {%- endquery -%}
        {%- assign (query.scenes | content: "Prose" as bodyText, exclude: ["title", "#Scratchpad", "comments", "properties", "links", /\[TODO:[^\]]*\]/i]) as enriched -%}
        {{ enriched | pick: file.basename as Scene, (bodyText | words | size) as Words | table }}

        {% heading 3 %}
        {{ "Test/content/scene-01.md" | content: "Prose", exclude: ["comments", "properties", "links", /\[TODO:[^\]]*\]/i] }}
        {% endheading %}
        ```
        """
      When I open "Test/content/dashboard.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should contain "scene-01"
      And the rendered Rhizome block should contain "Old Harbor"
      And the rendered Rhizome block should contain "with rising tension"
      And the rendered Rhizome block should contain "Transcluded beat from snippet."
      And the rendered Rhizome block should not contain "HIDDEN_SCENE_YAML"
      And the rendered Rhizome block should not contain "HIDDEN_SNIPPET_YAML"
      And the rendered Rhizome block should not contain "Private outline notes"
      And the rendered Rhizome block should not contain "should-be-stripped-in-reactive"
      And the rendered Rhizome block should not contain "wordGoal"
      And the view should render 1 Rhizome icon with SVG
      When the note "Test/content/snippet.md" is updated in the background to:
        """markdown
        Updated live beat from `◊ this.file.basename`.
        """
      Then the rendered Rhizome block should contain "Updated live beat from snippet."

  Rule: One-time templates compile clean manuscripts and rewrite unpinned embedded rhizome fences with from "<sourcePath>"
    Scenario: Creating a manuscript note from a template inlines scenes and pins embedded rhizome fences to their source note
      Given a note "Test/content/ch-01.md" with content:
        """markdown
        ---
        chapterSuite: compile
        badge: lucide-Sparkles
        ---

        # Chapter One Header

        Chapter host `◊ this.file.basename` badge `◊ this.properties.badge | icon: color: "dimmed"` %%draft comment%%.

        ```rhizome active
        {{ this.file.basename }}
        ```
        """
      And a template "Compile Manuscript" in "Test/_rhizome" with content:
        """markdown
        ```rhizome active
        {%- target "Test/content/compiled-manuscript.md" -%}
        {%- query chapters -%}
          .chapterSuite == "compile"
        {%- endquery -%}
        # Manuscript

        {% for ch in query.chapters -%}
        {{ ch | content: exclude: ["title", "comments"] }}
        {% endfor -%}
        ```
        """
      When I open "Test/content/ch-01.md" in "Live Preview" mode
      And I run command "rhizome:create-note-from-template"
      And I choose template "Compile Manuscript" in the template picker
      Then the note "Test/content/compiled-manuscript.md" should exist on disk
      And the note "Test/content/compiled-manuscript.md" should contain "Chapter host ch-01 badge `◊ \"sparkles\" | icon: color: \"muted\"`"
      And the note "Test/content/compiled-manuscript.md" should contain "```rhizome from \"Test/content/ch-01.md\" active"
      And the note "Test/content/compiled-manuscript.md" should not contain "Chapter One Header"
      And the note "Test/content/compiled-manuscript.md" should not contain "draft comment"

  Rule: Circular transclusions and broken inline expressions surface non-blocking warnings while sync boundaries report lint errors
    Scenario: Sample workbench surfaces transclusion and inline warnings and editor lints sync | content misuse
      Given a note "Test/content/cycle-a.md" with content:
        """markdown
        Alpha prose `◊ 1 +`

        ![[cycle-b]]
        """
      And a note "Test/content/cycle-b.md" with content:
        """markdown
        Beta prose

        ![[cycle-a]]
        """
      And a note "Test/content/workbench-check.md" with content:
        """markdown
        ```rhizome-sample
        {{ "Test/content/cycle-a.md" | content }}
        ```
        """
      When I open "Test/content/workbench-check.md" in "Reading" mode
      Then the sample workbench explain callout "Template Walkthrough" should contain "CONTENT_TRANSCLUSION_WARNING"
      And the sample workbench explain callout "Template Walkthrough" should contain "CONTENT_INLINE_WARNING"
      Given a note "Test/content/sync-lint.md" with content:
        """markdown
        Inline sync error: `◊ this | content`
        """
      When I open "Test/content/sync-lint.md" in "Live Preview" mode
      Then the editor should report a Rhizome lint error with code "TEMPLATE_SYNTAX_ERROR"
