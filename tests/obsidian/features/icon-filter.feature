Feature: Theme-aware Lucide icon filter, one-time emission, and EditorSuggest autocomplete

  Background:
    Given the Rhizome folder is set to "Test/_rhizome"
    And the following notes exist:
      | path                        | bddSuite | badge          | tone    |
      | Test/icons/alpha-item.md    | icons    | star           | accent  |
      | Test/icons/beta-item.md     | icons    | alert-triangle | warning |

  Rule: Reactive | icon renders theme-colored SVGs across prose, headings, callouts, and GFM tables
    Scenario Outline: Reactive | icon renders inline and codeblock SVGs in <mode> mode
      Given a note "Test/icons/reactive-view.md" with content:
        """markdown
        ---
        statusIcon: lucide-Star
        ---

        # Heading Badge `◊ this.properties.statusIcon | icon: size: 1.5, color: "dimmed"`

        Prose check: `◊ "check" | icon: color: "success"`

        > [!warning] Alert Callout
        > Callout icon: `◊ "alert-triangle" | icon: color: "warning"`

        ```rhizome
        {%- query rows -%}
          .bddSuite == "icons"
        {%- endquery -%}
        {{ query.rows | sort: file.basename asc | pick: (.badge | icon: color: .tone) as Icon, file.basename as Note | table }}
        ```
        """
      When I open "Test/icons/reactive-view.md" in "<mode>" mode
      Then the rendered Rhizome block should have no error callouts
      And no raw inline expression syntax should leak in the view
      And the view should render 5 Rhizome icons with SVG
      And a rendered Rhizome icon should have class "rhizome-icon-muted"
      And a rendered Rhizome icon should have class "rhizome-icon-success"
      And a rendered Rhizome icon should have class "rhizome-icon-warning"
      And a rendered Rhizome icon should have class "rhizome-icon-accent"
      And a rendered Rhizome icon should have style containing "width: 1.5em; height: 1.5em; vertical-align: calc(0.5cap - 0.75em);"

      Examples:
        | mode         |
        | Reading      |
        | Live Preview |

  Rule: One-time templates emit canonical this-free inline icon spans that render reactively in created notes
    Scenario: Creating a note from a template writes canonical `◊ "<name>" | icon` spans and renders SVGs when opened
      Given a note "Test/icons/template-host.md" with content:
        """markdown
        ---
        heroIcon: lucide-Sparkles
        ---

        # Template Host
        """
      And a template "Create Icon Note" in "Test/_rhizome" with content:
        """markdown
        ```rhizome active
        {%- target "Test/icons/generated-icon-note.md" -%}
        {%- query rows -%}
          .bddSuite == "icons"
        {%- endquery -%}
        Hero: {{ "lucide-Sparkles" | icon: size: 1.25, color: "dimmed" }}

        {{ query.rows | sort: file.basename asc | pick: (.badge | icon: color: .tone) as Badge, file.basename as Name | table }}
        ```
        """
      When I open "Test/icons/template-host.md" in "Live Preview" mode
      And I run command "rhizome:create-note-from-template"
      And I choose template "Create Icon Note" in the template picker
      Then the note "Test/icons/generated-icon-note.md" should exist on disk
      And the note "Test/icons/generated-icon-note.md" should contain "`◊ \"sparkles\" | icon: size: 1.25, color: \"muted\"`"
      And the note "Test/icons/generated-icon-note.md" should contain "`◊ \"star\" \| icon: color: \"accent\"`"
      And the active workspace note should be "Test/icons/generated-icon-note.md"
      When I open "Test/icons/generated-icon-note.md" in "Reading" mode
      Then no raw inline expression syntax should leak in the view
      And the view should render 3 Rhizome icons with SVG

  Rule: RhizomeIconSuggest completes Lucide icons and theme color tokens via Rung 1 CDP typing
    Scenario: Typing prose `icon and | icon: color: triggers EditorSuggest and inserts canonical expressions
      Given a note "Test/icons/suggest-note.md" with content:
        """markdown
        # Icon Suggest

        Prose slot: 

        Color slot: `◊ "star" | icon: color: `
        """
      When I open "Test/icons/suggest-note.md" in "Live Preview" mode
      And I place the cursor at line 2 column 12
      And I type "`icon alert-triangle" in the active editor
      Then the active suggestion popup should list "alert-triangle"
      When I press "Enter"
      Then the active editor text should contain "`◊ \"alert-triangle\" | icon`"
      When I place the cursor at line 4 column 37
      And I type "dim" in the active editor
      Then the active suggestion popup should list "muted"
      And the active suggestion popup should list "Theme text (alias: dimmed)"
      When I press "Enter"
      Then the active editor text should contain "`◊ \"star\" | icon: color: \"muted\"`"

  Rule: Unknown dynamic icon names degrade to circle-help and surface ICON_FALLBACK_WARNING in rhizome-sample
    Scenario: Unknown dynamic icon renders fallback SVG and lists ICON_FALLBACK_WARNING in Template Explain Plan
      Given a note "Test/icons/fallback-workbench.md" with content:
        """markdown
        # Fallback Workbench

        ```rhizome-sample
        {% assign missingName = "definitely-not-a-lucide-icon" %}
        Badge: {{ missingName | icon }}
        ```
        """
      When I open "Test/icons/fallback-workbench.md" in "Reading" mode
      Then the view should render 1 Rhizome icon with SVG
      And the sample workbench explain callout "Template Explain Plan" should contain "ICON_FALLBACK_WARNING"
      And the sample workbench explain callout "Template Explain Plan" should contain "renders theme-aware Lucide icon"
