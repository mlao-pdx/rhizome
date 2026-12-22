Feature: Chunk 2.2c bare this and query keywords, retired tag cleanup, and interactive layout warnings

  Background:
    Given the Rhizome folder is set to "Test/_rhizome"

  Rule: Bare this and query keywords resolve unshadowably while preserving .this/.query property access and @this* temporal anchors
    Scenario: Codeblocks, layouts, rhizome scripts, and inline expressions evaluate bare this and query alongside .this/.query frontmatter properties
      Given a layout "report-shell" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        {%- # Layout header comment -%}
        - shell={{ this.file.basename }}
        {% block content %}{% endblock %}
        ```
        """
      And a partial "item-line" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        {{ row.basename }}:{{ row.propThis }}:{{ row.propQuery }}
        ```
        """
      And a note "Test/c22c/peer-one.md" with content:
        """markdown
        ---
        bddSuite: c22c-scope
        this: custom-this-a
        query: custom-query-a
        due: 2026-12-08
        ---

        Links [[Test/c22c/host-main]].
        """
      And a note "Test/c22c/host-main.md" with content:
        """markdown
        ---
        bddSuite: c22c-scope
        this: host-this-val
        query: host-query-val
        ---

        # Bare Scope Host

        Inline host: `◊ this.file.basename | append: ":" | append: this.properties.this`

        ```rhizome
        {% layout 'report-shell' %}
        {% block content %}
        {%- rhizome
          # Script comment inside rhizome tag
          query linked
            .bddSuite == "c22c-scope" and links -> this and .this == "custom-this-a" and .due <= @thisyear + 1y
          endquery
          assign (query.linked | pick: file.basename, .this as propThis, properties.query as propQuery, .this as "this") as shaped
        -%}
        - hostProps={{ this.properties.this }}/{{ this.properties.query }}
        {% for item in shaped %}- {% render 'item-line', item as row %} (quoted={{ item["this"] }}/{{ this.file.basename }})
        {% endfor %}
        {%- rhizome
          echo "- echoed=" | append: (query.linked | size)
        -%}
        {% endblock %}
        ```
        """
      When I open "Test/c22c/host-main.md" in "Reading" mode
      Then the rendered inline expressions should be:
        | value                    |
        | host-main:host-this-val  |
      And the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should list:
        | item                                                                |
        | shell=host-main                                                     |
        | hostProps=host-this-val/host-query-val                              |
        | peer-one:custom-this-a:custom-query-a (quoted=custom-this-a/host-main) |
        | echoed=1                                                            |
      When I switch the active note to "Live Preview" mode
      Then the editor should have no Rhizome lint diagnostics
      And the rendered Rhizome block should list:
        | item                                                                |
        | shell=host-main                                                     |
        | hostProps=host-this-val/host-query-val                              |
        | peer-one:custom-this-a:custom-query-a (quoted=custom-this-a/host-main) |
        | echoed=1                                                            |

  Rule: Retired @this/@query sigils, {% unless %}, {% comment %}, and {% render ..., for: %} report Pass-1 lint errors and recover cleanly
    Scenario: Editor reports Pass-1 diagnostics for retired @this/@query, unless, block comment, and render for-loop then recovers
      Given a partial "mini-row" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        - {{ item }}
        ```
        """
      And a note "Test/c22c/retirements.md" with content:
        """markdown
        # Retirements Check

        ```rhizome
        {{ @this.file.basename }}
        ```
        """
      When I open "Test/c22c/retirements.md" in "Live Preview" mode
      Then the editor should report a Rhizome lint error with code "TEMPLATE_SYNTAX_ERROR"
      And the rendered Rhizome block should show an error callout
      When I replace the editor content of the active note with:
        """markdown
        # Retirements Check

        ```rhizome
        {% query bad_sigil %}
          links -> @this
        {% endquery %}
        ```
        """
      Then the editor should report a Rhizome lint error with code "SYNTAX_ERROR"
      And the rendered Rhizome block should show an error callout
      When I replace the editor content of the active note with:
        """markdown
        # Retirements Check

        ```rhizome
        {% unless false %}- legacy{% endunless %}
        ```
        """
      Then the editor should report a Rhizome lint error with code "TEMPLATE_SYNTAX_ERROR"
      When I replace the editor content of the active note with:
        """markdown
        # Retirements Check

        ```rhizome
        {% comment %}retired block comment{% endcomment %}
        - text
        ```
        """
      Then the editor should report a Rhizome lint error with code "TEMPLATE_SYNTAX_ERROR"
      When I replace the editor content of the active note with:
        """markdown
        # Retirements Check

        ```rhizome
        {% render 'mini-row', for: (1..2) as item %}
        ```
        """
      Then the editor should report a Rhizome lint error with code "TEMPLATE_SYNTAX_ERROR"
      When I replace the editor content of the active note with:
        """markdown
        # Retirements Check

        ```rhizome
        {%- # Clean replacement using inline comment, if not, and explicit for -%}
        {% if not false %}{% for n in (1..2) %}{% render 'mini-row', n as item %}
        {% endfor %}{% endif %}
        ```
        """
      Then the editor should have no Rhizome lint diagnostics
      And the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should list:
        | item |
        | 1    |
        | 2    |

  Rule: Interactive layouts with prompt/suggest emit non-fatal LAYOUT_INPUT_OUTSIDE_BLOCK_WARNING when @input is read outside {% block %}
    Scenario: Child reading @input outside {% block %} warns in Explain Plan without blocking preview, and clears inside {% block %}
      Given a layout "prompted-frame" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        {% prompt text: "Default" as headingTitle %}
        - layoutTitle={{ @input.headingTitle | default: "UnsetInPreview" }}
        {% block body %}{% endblock %}
        ```
        """
      And a note "Test/c22c/layout-warn.md" with content:
        """markdown
        # Interactive Layout Check

        ```rhizome-sample
        {% layout 'prompted-frame' %}
        {% assign @input.headingTitle as premature %}
        {% block body %}
        - bodyTitle={{ @input.headingTitle | default: "SafeInsideBlock" }}
        {% endblock %}
        ```
        """
      When I open "Test/c22c/layout-warn.md" in "Live Preview" mode
      Then the sample workbench preview should list:
        | item                       |
        | layoutTitle=UnsetInPreview |
        | bodyTitle=SafeInsideBlock  |
      And the sample workbench explain callout "Template Walkthrough" should contain "LAYOUT_INPUT_OUTSIDE_BLOCK_WARNING"
      When I replace the editor content of the active note with:
        """markdown
        # Interactive Layout Check

        ```rhizome-sample
        {% layout 'prompted-frame' %}
        {% block body %}
        - bodyTitle={{ @input.headingTitle | default: "SafeInsideBlock" }}
        {% endblock %}
        ```
        """
      Then the editor should have no Rhizome lint diagnostics
      And the sample workbench explain callout "Template Walkthrough" should not contain "LAYOUT_INPUT_OUTSIDE_BLOCK_WARNING"
