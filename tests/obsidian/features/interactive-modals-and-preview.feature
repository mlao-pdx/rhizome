Feature: Chunk 4.2 interactive prompt and suggest modals and template preview input collection

  Background:
    Given the Rhizome folder is set to "Test/_rhizome"

  Rule: Interactive PromptModal and single/multi-select SuggestModal collect @input, skip already-touched fields, enforce validation, and cancel cleanly on Escape
    Scenario: Multi-field PromptModal, single/multi SuggestModal, Rung 1 CDP multiline and Space filtering, candidate-order preservation, and touched-field skipping across partials
      Given a note "Test/c42/cast/Ada Lovelace.md" with content:
        """markdown
        ---
        role: protagonist
        tags:
          - cast
        ---
        # Ada Lovelace
        """
      And a note "Test/c42/cast/Bob Babbage.md" with content:
        """markdown
        ---
        role: engineer
        tags:
          - cast
        ---
        # Bob Babbage
        """
      And a note "Test/c42/cast/Cy Turing.md" with content:
        """markdown
        ---
        role: analyst
        tags:
          - cast
        ---
        # Cy Turing
        """
      And a partial "scene-header" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        {%- prompt "Fallback Title" as scene.title -%}
        - HeaderTitle={{ @input.scene.title }}
        ```
        """
      And a template "Interactive Scene" in "Test/_rhizome" with content:
        """markdown
        ```rhizome active
        {%- query cast -%}
          file.parent == "Test/c42/cast" and #cast
        {%- endquery -%}
        {%- assign (query.cast | sort: file.basename) as sortedCast -%}
        {%- prompt "Opening Act" as scene.title, multiline: "First beat" as summary, number: 3 as act, checkbox: false as finalCut, date: "2026-12-15" as shootDate, datetime: "2026-12-15T09:30:15" as callTime -%}
        {%- suggest sortedCast as lead -%}
        {%- suggest sortedCast as ensemble, multiple: true -%}
        {%- target ("Test/c42/out/" | append: @input.scene.title) -%}
        {%- frontmatter @input.act as act, @input.finalCut as finalCut, @input.shootDate as shootDate, @input.callTime as callTime -%}
        {% render 'scene-header' %}
        - Lead={{ @input.lead.file.basename }} ({{ @input.lead.properties.role }})
        - Ensemble={{ @input.ensemble | map: file.basename | join: " > " }}
        - Summary={{ @input.summary }}
        ```
        """
      When I run command "rhizome:create-note-from-template"
      And I choose template "Interactive Scene" in the template picker
      Then the prompt modal should be open
      And the prompt modal field "Scene → Title" should have value "Opening Act"
      And the prompt modal field "Act" should have value "3"
      And the prompt modal field "Final cut" should have value "false"
      And the prompt modal field "Shoot date" should have value "2026-12-15"
      And the prompt modal field "Call time" should have value "2026-12-15T09:30:15"
      When I set prompt field "scene.title" to "Finale Scene"
      And I set prompt field "act" to ""
      And I type "1e" in modal selector "input[type='number']"
      And I click the "Submit" button in the active modal
      Then the prompt modal should be open
      And the prompt modal field "act" should show an error containing "valid number"
      When I set prompt field "act" to "5"
      And I set prompt field "finalCut" to "true"
      And I set prompt field "summary" to ""
      And I type "Line One" in modal selector "textarea"
      And I press "Enter"
      And I type "Line Two" in modal selector "textarea"
      Then the prompt modal should be open
      When I click the "Submit" button in the active modal
      Then the single-select suggest modal should be open
      And the suggest modal item "Ada Lovelace" should have folder "Test/c42/cast"
      When I choose "Bob Babbage" in the single-select suggest modal
      Then the multi-select suggest modal should be open
      When I toggle "Cy Turing" in the multi-select suggest modal
      And I type "Ada Lovelace" in modal selector ".rhizome-suggest-multi-filter"
      Then the suggest modal should list:
        | title        |
        | Ada Lovelace |
      And the suggest modal item "Ada Lovelace" should be unchecked
      When I press "Tab"
      Then the suggest modal item "Ada Lovelace" should be checked
      When I click the "Submit" button in the active modal
      Then no modal should be open
      And the note "Test/c42/out/Finale Scene.md" should exist on disk
      And the note "Test/c42/out/Finale Scene.md" should have frontmatter "act" json equal to "5"
      And the note "Test/c42/out/Finale Scene.md" should have frontmatter "finalCut" json equal to "true"
      And the note "Test/c42/out/Finale Scene.md" should have frontmatter "shootDate" equal to "2026-12-15"
      And the note "Test/c42/out/Finale Scene.md" should have frontmatter "callTime" equal to "2026-12-15T09:30:15"
      And the note "Test/c42/out/Finale Scene.md" should contain "- HeaderTitle=Finale Scene"
      And the note "Test/c42/out/Finale Scene.md" should contain "- Lead=Bob Babbage (engineer)"
      And the note "Test/c42/out/Finale Scene.md" should contain "- Ensemble=Ada Lovelace > Cy Turing"
      And the note "Test/c42/out/Finale Scene.md" should contain "Line One"
      And the note "Test/c42/out/Finale Scene.md" should contain "Line Two"

    Scenario: Pass-1 loop rejection opens TemplateErrorModal with zero writes and Escape cancels Create and Insert triggers cleanly
      Given a note "Test/c42/host-note.md" with content:
        """markdown
        Original host text
        """
      And a template "Loop Prompt Error" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        {%- target "Test/c42/never-loop.md" -%}
        {% for item in ["a", "b"] %}
        {% prompt "Bad" as val %}
        {% endfor %}
        ```
        """
      And a template "Cancellable Flow" in "Test/_rhizome" with content:
        """markdown
        ```rhizome
        {%- prompt "Draft" as docTitle -%}
        {%- suggest ["Alpha", "Beta"] as tag -%}
        {%- target ("Test/c42/" | append: @input.docTitle) -%}
        Created {{ @input.docTitle }} ({{ @input.tag }})
        ```

        ```rhizome
        Inserted {{ @input.docTitle }} ({{ @input.tag }})
        ```
        """
      When I open "Test/c42/host-note.md" in "Live Preview" mode
      And I run command "rhizome:create-note-from-template"
      And I choose template "Loop Prompt Error" in the template picker
      Then the template error modal should show code "INTERACTIVE_TAG_IN_LOOP_ERROR"
      And the note "Test/c42/never-loop.md" should not exist on disk
      When I dismiss the active modal
      Then no modal should be open
      When I run command "rhizome:create-note-from-template"
      And I choose template "Cancellable Flow" in the template picker
      Then the prompt modal should be open
      When I click the "Submit" button in the active modal
      Then the single-select suggest modal should be open
      When I press "Escape"
      Then no modal should be open
      And the note "Test/c42/Draft.md" should not exist on disk
      When I place the cursor at line 0 column 18
      And I run command "rhizome:insert-from-template"
      And I choose template "Cancellable Flow" in the template picker
      Then the prompt modal should be open
      When I press "Escape"
      Then no modal should be open
      And the note "Test/c42/host-note.md" should not contain "Inserted"

  Rule: Collect template inputs and Reset template preview inputs populate and clear @input and simulated @created across templates, partials, and layouts with zero disk writes
    Scenario: Collect template inputs flushes unsaved edits, populates multi-block @input and simulated @created previews, seeds prior defaults on re-run, and resets cleanly
      Given a note "Test/c42/regular.md" with content:
        """markdown
        # Ordinary Note
        """
      And a template "Preview Hub" in "Test/_rhizome" with content:
        """markdown
        ```rhizome-sample
        {%- prompt "Placeholder" as sprint -%}
        {%- target ("Test/c42/sim/" | append: @input.sprint) -%}
        - Sprint={{ @input.sprint }}
        ```
        """
      When I open "Test/c42/regular.md" in "Live Preview" mode
      Then the command "rhizome:collect-template-inputs" should be unavailable
      And the command "rhizome:reset-template-preview-inputs" should be unavailable
      When I open "Test/_rhizome/templates/Preview Hub.md" in "Live Preview" mode
      Then the command "rhizome:collect-template-inputs" should be available
      And the command "rhizome:reset-template-preview-inputs" should be unavailable
      When I replace the editor content of the active note with:
        """markdown
        ```rhizome-sample
        {%- prompt "Sprint 1" as sprint -%}
        {%- target ("Test/c42/sim/" | append: @input.sprint) -%}
        - Sprint={{ @input.sprint | default: "UNSET" }}
        ```

        ```rhizome
        - Staged={{ @created | map: file.basename | join: ", " }}/Input={{ @input.sprint | default: "UNSET" }}
        ```
        """
      And I place the cursor at line 5 column 0
      And I run command "rhizome:collect-template-inputs"
      Then the prompt modal should be open
      And the prompt modal field "Sprint" should have value "Sprint 1"
      When I set prompt field "sprint" to "Sprint 9"
      And I click the "Submit" button in the active modal
      Then no modal should be open
      And the active note view mode should be "Live Preview"
      And the command "rhizome:reset-template-preview-inputs" should be available
      And the note "Test/c42/sim/Sprint 9.md" should not exist on disk
      And the sample workbench target pill should be "Target: Test/c42/sim/Sprint 9.md"
      And the sample workbench preview should list:
        | item            |
        | Sprint=Sprint 9 |
      When I switch the active note to "Reading" mode
      Then the rendered Rhizome block should list:
        | item                            |
        | Staged=Sprint 9/Input=Sprint 9  |
      When I run command "rhizome:collect-template-inputs"
      Then the prompt modal should be open
      And the prompt modal field "Sprint" should have value "Sprint 9"
      When I press "Escape"
      Then no modal should be open
      And the active note view mode should be "Reading"
      And the rendered Rhizome block should list:
        | item                            |
        | Staged=Sprint 9/Input=Sprint 9  |
      When I run command "rhizome:reset-template-preview-inputs"
      Then the active note view mode should be "Reading"
      And the command "rhizome:reset-template-preview-inputs" should be unavailable
      And the rendered Rhizome block should list:
        | item                 |
        | Staged=/Input=UNSET  |

    Scenario: Standalone interactive partial and layout authoring previews collect and reset @input in place
      Given a partial "interactive-card" in "Test/_rhizome" with content:
        """markdown
        # Card Partial Docs

        ```rhizome-sample
        {%- prompt "Default Badge" as badge -%}
        - PartialBadge={{ @input.badge | default: "EMPTY" }}
        ```
        """
      And a layout "interactive-frame" in "Test/_rhizome" with content:
        """markdown
        # Frame Layout Docs

        ```rhizome
        {%- suggest ["Warm", "Cool"] as palette -%}
        - LayoutPalette={{ @input.palette | default: "EMPTY" }}
        {% block content %}{% endblock %}
        ```
        """
      When I open "Test/_rhizome/partials/interactive-card.md" in "Reading" mode
      Then the command "rhizome:collect-template-inputs" should be available
      And the sample workbench preview should list:
        | item               |
        | PartialBadge=EMPTY |
      When I run command "rhizome:collect-template-inputs"
      Then the prompt modal should be open
      When I set prompt field "badge" to "Gold Star"
      And I click the "Submit" button in the active modal
      Then no modal should be open
      And the sample workbench preview should list:
        | item                   |
        | PartialBadge=Gold Star |
      When I run command "rhizome:reset-template-preview-inputs"
      Then the sample workbench preview should list:
        | item               |
        | PartialBadge=EMPTY |
      When I open "Test/_rhizome/layouts/interactive-frame.md" in "Reading" mode
      Then the rendered Rhizome block should list:
        | item                |
        | LayoutPalette=EMPTY |
      When I run command "rhizome:collect-template-inputs"
      Then the single-select suggest modal should be open
      When I choose "Cool" in the single-select suggest modal
      Then no modal should be open
      And the rendered Rhizome block should list:
        | item               |
        | LayoutPalette=Cool |
      When I run command "rhizome:reset-template-preview-inputs"
      Then the rendered Rhizome block should list:
        | item                |
        | LayoutPalette=EMPTY |
