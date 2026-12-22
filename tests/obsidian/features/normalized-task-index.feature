Feature: 20-field NormalizedTask schema, semantic priority ordering, half-open duration, and cross-note TaskBlockIndex .blocked reactivity

  Background:
    Given the Rhizome folder is set to "Test/_rhizome"

  Rule: Cross-note TaskBlockIndex .blocked, priority ordering, half-open duration, and missing ^block-id sentinels update live in Reading and Live Preview
    Scenario Outline: Cross-note blocker completion, newly created ^block-id sentinels, and Oracle-3 rebuildIndex digest hold in <mode> mode
      Given a note "Test/task55d/upstream.md" with content:
        """markdown
        ---
        bddSuite: task55d
        ---
        # Upstream

        - [ ] Ship API schema ⏫ 🛫 2026-11-01 ⏳ 2026-11-05 📅 2026-11-05 ^api-55d
        """
      And a note "Test/task55d/downstream.md" with content:
        """markdown
        ---
        bddSuite: task55d
        ---
        # Downstream

        First blocked: `◊ this.tasks.first.blocked`

        - [ ] Wire client 🔼 ⛔ api-55d, late-blocker-55d
        - [-] Cancelled spike ❌ 2026-11-02 ⛔ api-55d
        - [!] Urgent hotfix

        ```rhizome
        {%- query blocked_notes -%}
          .bddSuite == "task55d" and tasks { blocked }
        {%- endquery -%}
        {%- query upstream_notes -%}
          file.path == "Test/task55d/upstream.md"
        {%- endquery -%}
        - blocked={{ query.blocked_notes | size }}
        - order={{ this.tasks | sort: .priority desc | map: .text | join: ">" }}
        - cancelled={{ this.tasks | where: .cancelled | size }}
        - done={{ this.tasks | where: .done | size }}
        - span={{ query.upstream_notes.first.tasks.first.duration }}
        ```
        """
      When I open "Test/task55d/downstream.md" in "<mode>" mode
      Then the rendered Rhizome block should have no error callouts
      And no raw inline expression syntax should leak in the view
      And the rendered inline expression should show "true"
      And the rendered Rhizome block should contain "blocked=1"
      And the rendered Rhizome block should contain "order=Urgent hotfix>Wire client>Cancelled spike"
      And the rendered Rhizome block should contain "cancelled=1"
      And the rendered Rhizome block should contain "done=0"
      And the rendered Rhizome block should contain "span=5d"
      When the note "Test/task55d/upstream.md" is updated in the background to:
        """markdown
        ---
        bddSuite: task55d
        ---
        # Upstream

        - [x] Ship API schema ⏫ 🛫 2026-11-01 ⏳ 2026-11-05 📅 2026-11-05 ✅ 2026-11-04 ^api-55d
        """
      Then the rendered inline expression should show "false"
      And the rendered Rhizome block should contain "blocked=0"
      When a note "Test/task55d/late-blocker.md" is created in the background with content:
        """markdown
        ---
        bddSuite: task55d
        ---
        - [ ] Security signoff ^late-blocker-55d
        """
      Then the rendered inline expression should show "true"
      And the rendered Rhizome block should contain "blocked=1"
      And rebuilding the Rhizome index should preserve the task block index digest

      Examples:
        | mode         |
        | Reading      |
        | Live Preview |

  Rule: Duplicate cross-note ^block-id collisions evaluate .blocked to false and heal automatically across codeblocks and exports
    Scenario: Colliding task IDs omit predecessor resolution and recover across @import.* and inline spans when resolved
      Given a note "Test/task55d/dup-one.md" with content:
        """markdown
        - [ ] First claimer ^shared-dup-55d
        """
      And a note "Test/task55d/dup-two.md" with content:
        """markdown
        - [ ] Second claimer ^shared-dup-55d
        """
      And a note "Test/task55d/dup-exporter.md" with content:
        """markdown
        - [ ] Exported dependent ⛔ shared-dup-55d

        ```rhizome
        {%- export this.tasks.first.blocked as task55d.isBlocked -%}
        ```
        """
      And a note "Test/task55d/dup-consumer.md" with content:
        """markdown
        # Clash Consumer

        Local: `◊ this.tasks.first.blocked`

        - [ ] Local dependent ⛔ shared-dup-55d

        ```rhizome
        - imported={{ @import.task55d.isBlocked }}
        - local={{ this.tasks.first.blocked }}
        ```
        """
      When I open "Test/task55d/dup-consumer.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered inline expression should show "false"
      And the rendered Rhizome block should contain "imported=false"
      And the rendered Rhizome block should contain "local=false"
      When I move "Test/task55d/dup-two.md" to trash
      Then the rendered inline expression should show "true"
      And the rendered Rhizome block should contain "imported=true"
      And the rendered Rhizome block should contain "local=true"
      And rebuilding the Rhizome index should preserve the task block index digest
