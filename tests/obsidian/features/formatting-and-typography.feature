Feature: Inline text-mark filters, mode-aware | smallcaps, centered | banner, and CMoS | typography with rhizome.typography.* house style

  Background:
    Given the Rhizome folder is set to "Test/_rhizome"
    And the following notes exist:
      | path                          | bddSuite | label        | alertColor |
      | Test/fmt55g/alpha-item.md     | fmt55g   | Critical Fix | red        |
      | Test/fmt55g/beta-item.md      | fmt55g   | Ready        | green      |

  Rule: 6-emoji | highlight, | italic, | bold, | strike, | smallcaps, | nowrap, and stacked | banner render cleanly in Reading and Live Preview
    Scenario Outline: Inline formatting filters, all-small-caps spans, and centered | banner render in <mode> mode
      Given a note "Test/fmt55g/formatting-view.md" with content:
        """markdown
        ---
        era: BCE
        ---

        # Formatting View

        Inline era: `◊ this.properties.era | lower | smallcaps` and speed `◊ "100 km/h" | nowrap`

        ```rhizome
        {%- query rows -%}
          .bddSuite == "fmt55g"
        {%- endquery -%}
        {{ [("sparkles" | icon: size: 3, color: "muted"), "**The Northern Reach**", null, ("Book One" | italic)] | banner }}

        {{ query.rows
           | sort: file.basename asc
           | pick:
               (.label | highlight: color: .alertColor) as Status,
               (file.basename | bold) as Note,
               ("old" | strike) as Legacy
           | table }}
        ```
        """
      When I open "Test/fmt55g/formatting-view.md" in "<mode>" mode
      Then the rendered Rhizome block should have no error callouts
      And no raw inline expression syntax should leak in the view
      And a rendered smallcaps span should show "bce" with all-small-caps styling
      And a rendered Rhizome banner should contain "The Northern Reach" with centered alignment
      And the view should render 1 Rhizome icon with SVG
      And a rendered highlight mark should show "Critical Fix" with color "red"
      And a rendered highlight mark should show "Ready" with color "green"

      Examples:
        | mode         |
        | Reading      |
        | Live Preview |

  Rule: One-time templates emit canonical `◊ "<text>" | smallcaps` spans, escape `\|` in GFM tables, and emit <center> banners
    Scenario: Creating a note from a template writes clean Markdown and renders small caps when opened
      Given a note "Test/fmt55g/template-host.md" with content:
        """markdown
        # Host
        """
      And a template "Create Formatted Chapter" in "Test/_rhizome" with content:
        """markdown
        ```rhizome active
        {%- target "Test/fmt55g/generated-chapter.md" -%}
        {{ ["**Chapter I**", null, ("The Crossing" | italic)] | banner }}

        | Era | Event |
        | --- | --- |
        | {{ "BCE" | lower | smallcaps }} | {{ "Urgent" | highlight: color: "purple" }} |
        ```
        """
      When I open "Test/fmt55g/template-host.md" in "Live Preview" mode
      And I run command "rhizome:create-note-from-template"
      And I choose template "Create Formatted Chapter" in the template picker
      Then the note "Test/fmt55g/generated-chapter.md" should exist on disk
      And the note "Test/fmt55g/generated-chapter.md" should contain "<center>"
      And the note "Test/fmt55g/generated-chapter.md" should contain "**Chapter I**<br>*The Crossing*"
      And the note "Test/fmt55g/generated-chapter.md" should contain "| `◊ \"bce\" \| smallcaps` | ==🟣Urgent== |"
      When I open "Test/fmt55g/generated-chapter.md" in "Reading" mode
      Then no raw inline expression syntax should leak in the view
      And a rendered smallcaps span should show "bce" with all-small-caps styling

  Rule: | typography compiles clean manuscripts, inherits live rhizome.typography.* house style, and explains warnings in rhizome-sample
    Scenario Outline: Manuscript | content | typography updates live when Style Sheet.md changes in <mode> mode
      Given a note "Test/fmt55g/style-sheet.md" with content:
        """markdown
        # Style Sheet

        ```rhizome
        {%- export [true, "Ser ", " II"] as rhizome.typography.nbsp -%}
        ```
        """
      And a note "Test/fmt55g/scene-01.md" with content:
        """markdown
        ---
        sceneGroup: fmt55g-ms
        ---
        # Scene One

        "Wait"--Ser Duncan II stood 6'2" tall--"is ==🔴draft mark== ready..."

        ---
        """
      And a note "Test/fmt55g/manuscript.md" with content:
        """markdown
        ---
        rawLine: "\"Bonjour\"--now"
        ---
        # Manuscript

        Inline sample: `◊ this.properties.rawLine | typography`

        ```rhizome
        {%- query scenes -%}
          .sceneGroup == "fmt55g-ms"
        {%- endquery -%}
        {{ query.scenes | content: exclude: ["title", "comments", "properties", "highlights"] | typography }}
        ```
        """
      When I open "Test/fmt55g/manuscript.md" in "<mode>" mode
      Then the rendered Rhizome block should have no error callouts
      And no raw inline expression syntax should leak in the view
      And the rendered inline expression should show "“Bonjour”—now"
      And the rendered Rhizome block raw text should contain "“Wait”—Ser Duncan II stood 6′2″ tall—“is draft mark ready . . .”"
      And the view should render 0 highlight marks
      When the note "Test/fmt55g/style-sheet.md" is updated in the background to:
        """markdown
        # Style Sheet

        ```rhizome
        {%- export "guillemets" as rhizome.typography.quotes -%}
        {%- export [true, "Ser ", " II"] as rhizome.typography.nbsp -%}
        ```
        """
      Then the rendered inline expression should show "« Bonjour »—now"
      And the rendered Rhizome block raw text should contain "« Wait »—Ser Duncan II stood 6′2″ tall—« is draft mark ready . . . »"

      Examples:
        | mode         |
        | Reading      |
        | Live Preview |

    Scenario: rhizome-sample surfaces UNCLOSED_DIALOGUE_QUOTE_WARNING and the CMoS Typography & Formatting concept card
      Given a note "Test/fmt55g/typography-workbench.md" with content:
        """markdown
        # Typography Workbench

        ```rhizome-sample
        {{ "\"Unclosed dialogue at end of scene." | typography }}
        ```
        """
      When I open "Test/fmt55g/typography-workbench.md" in "Reading" mode
      Then the sample workbench explain callout "Template Walkthrough" should contain "UNCLOSED_DIALOGUE_QUOTE_WARNING"
      And the sample workbench explain callout "Concepts Reference" should contain "CMoS Typography & Formatting"
