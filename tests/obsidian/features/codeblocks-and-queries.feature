Feature: Reactive Rhizome codeblocks, multi-wave queries, spatial filters, and error recovery

  Rule: Live Preview codeblocks evaluate multi-wave query DAGs, prose search, link graphs, and spatial filters
    Scenario: Live Preview codeblock evaluates cross-query waves, search(), and backlinks and reacts to live prose and link updates
      Given a note "Test/cb/goal-north.md" with content:
        """markdown
        ---
        bddSuite: cb-dag
        kind: goal
        ---

        # North Star Goal
        """
      And a note "Test/cb/task-one.md" with content:
        """markdown
        ---
        bddSuite: cb-dag
        kind: task
        ---

        Supports [[Test/cb/goal-north|North Star]] with beacon milestone prose.
        """
      And a note "Test/cb/task-two.md" with content:
        """markdown
        ---
        bddSuite: cb-dag
        kind: task
        ---

        Unlinked draft without keyword.
        """
      And a note "Test/cb/bystander.md" with content:
        """markdown
        ---
        bddSuite: cb-unrelated
        ---

        Unrelated bystander note.
        """
      And a note "Test/cb/live-dag.md" with content:
        """markdown
        # DAG Dashboard

        ```rhizome
        {%- query goals -%}
          .bddSuite == "cb-dag" and .kind == "goal"
        {%- endquery -%}
        {%- query matched -%}
          .bddSuite == "cb-dag" and .kind == "task" and links -> query.goals and search("beacon")
        {%- endquery -%}
        {%- assign query.goals[0] as goal -%}
        {%- assign (query.matched | sort: file.basename) as ordered -%}
        {% for item in ordered %}- {{ item.file.basename }} (goal_backlinks={{ goal.backlinks | size }})
        {% endfor %}
        ```

        Host footer prose.
        """
      When I open "Test/cb/live-dag.md" in "Live Preview" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should list:
        | item                          |
        | task-one (goal_backlinks=1)   |
      When the note "Test/cb/bystander.md" is updated in the background to:
        """markdown
        ---
        bddSuite: cb-unrelated
        ---

        Edited bystander note that still does not match any query.
        """
      And I set frontmatter "unrelatedHostKey" to "noop" on "Test/cb/live-dag.md"
      And I append " More unrelated host prose." in the active editor
      Then the rendered Rhizome block should list:
        | item                          |
        | task-one (goal_backlinks=1)   |
      When the note "Test/cb/task-two.md" is updated in the background to:
        """markdown
        ---
        bddSuite: cb-dag
        kind: task
        ---

        Linked to [[Test/cb/goal-north]] with beacon launch notes.
        """
      Then the rendered Rhizome block should list:
        | item                          |
        | task-one (goal_backlinks=2)   |
        | task-two (goal_backlinks=2)   |

    Scenario: Codeblock partitions tasks and inline properties across headings using inside and direct encloses spatial filters
      Given a note "Test/cb/roadmap.md" with content:
        """markdown
        ---
        bddSuite: cb-spatial
        ---

        # Architecture

        ## Parser

        - [ ] Design parser %%.bddEffort:: 3%%
          - [ ] Subtask detail %%.bddEffort:: 1%%

        # Delivery

        - [ ] Ship bundle %%.bddEffort:: 5%%
        """
      And a note "Test/cb/spatial-view.md" with content:
        """markdown
        # Spatial View

        ```rhizome
        {%- query docs -%}
          .bddSuite == "cb-spatial"
        {%- endquery -%}
        {%- assign query.docs[0] as doc -%}
        {%- assign (doc.headings | encloses: doc.tasks as directTasks, direct: true) as by_sec -%}
        {%- assign (doc.locations.properties | inside: doc.headings | inside: doc.headings as sec) as prop_sec -%}
        {% for h in by_sec %}- {{ h.text }}: direct={{ h.directTasks | size }}
        {% endfor %}
        {% for p in prop_sec %}- prop {{ p.property }}={{ p.value }} in {{ p.sec.text }}
        {% endfor %}
        ```
        """
      When I open "Test/cb/spatial-view.md" in "Live Preview" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should list:
        | item                         |
        | Architecture: direct=0       |
        | Parser: direct=2             |
        | Delivery: direct=1           |
        | prop bddEffort=3 in Parser   |
        | prop bddEffort=1 in Parser   |
        | prop bddEffort=5 in Delivery |
      When the note "Test/cb/roadmap.md" is updated in the background to:
        """markdown
        ---
        bddSuite: cb-spatial
        ---

        # Architecture

        - [ ] Top-level arch task

        ## Parser

        - [ ] Design parser %%.bddEffort:: 3%%

        # Delivery

        - [ ] Ship bundle %%.bddEffort:: 8%%
        """
      Then the rendered Rhizome block should list:
        | item                         |
        | Architecture: direct=1       |
        | Parser: direct=1             |
        | Delivery: direct=1           |
        | prop bddEffort=3 in Parser   |
        | prop bddEffort=8 in Delivery |

  Rule: Mounted Live Preview codeblocks react to FileManager note renames and trash operations
    Scenario: Renaming and trashing matched notes updates mounted Live Preview query output and wiki-link resolution
      Given a note "Test/cb/target-orig.md" with content:
        """markdown
        ---
        bddSuite: cb-files
        role: target
        ---

        Target body.
        """
      And a note "Test/cb/source-note.md" with content:
        """markdown
        ---
        bddSuite: cb-files
        role: member
        ---

        Points to [[Test/cb/target-orig]].
        """
      And a note "Test/cb/extra-note.md" with content:
        """markdown
        ---
        bddSuite: cb-files
        role: member
        ---

        Points to [[Test/cb/target-orig]].
        """
      And a note "Test/cb/rename-trash-host.md" with content:
        """markdown
        # File Lifecycle Host

        ```rhizome
        {%- query targets -%}
          .bddSuite == "cb-files" and .role == "target"
        {%- endquery -%}
        {%- query members -%}
          .bddSuite == "cb-files" and .role == "member" and links -> query.targets
        {%- endquery -%}
        {%- assign query.targets[0] as t -%}
        {%- assign (query.members | sort: file.basename) as ordered -%}
        {% for m in ordered %}- {{ m.file.basename }} -> {{ t.file.basename }}
        {% endfor %}
        ```
        """
      When I open "Test/cb/rename-trash-host.md" in "Live Preview" mode
      Then the rendered Rhizome block should list:
        | item                       |
        | extra-note -> target-orig  |
        | source-note -> target-orig |
      When I rename "Test/cb/target-orig.md" to "Test/cb/target-renamed.md"
      Then the rendered Rhizome block should list:
        | item                          |
        | extra-note -> target-renamed  |
        | source-note -> target-renamed |
      When I move "Test/cb/extra-note.md" to trash
      Then the rendered Rhizome block should list:
        | item                          |
        | source-note -> target-renamed |

  Rule: Codeblocks surface syntax, fence, and crash-quarantine diagnostics and recover cleanly
    Scenario: Invalid opening fence and template syntax errors show lint diagnostics and error callouts then recover when fixed
      Given a note "Test/cb/error-recovery.md" with content:
        """markdown
        # Error Recovery

        ```rhizome invalid
        Hello world
        ```
        """
      When I open "Test/cb/error-recovery.md" in "Live Preview" mode
      Then the editor should report a Rhizome lint error with code "TEMPLATE_SYNTAX_ERROR"
      And the rendered Rhizome block should show an error callout
      When I replace the editor content of the active note with:
        """markdown
        # Error Recovery

        ```rhizome
        {% if unclosed %}
        ```
        """
      Then the editor should report a Rhizome lint error with code "TEMPLATE_SYNTAX_ERROR"
      And the rendered Rhizome block should show an error callout
      When I replace the editor content of the active note with:
        """markdown
        # Error Recovery

        ```rhizome
        - Recovered output
        ```
        """
      Then the editor should have no Rhizome lint diagnostics
      And the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should list:
        | item             |
        | Recovered output |

    Scenario: Quarantined codeblock renders crash sentinel callout and recovers on Retry click
      Given a note "Test/cb/quarantine-host.md" with content:
        """markdown
        # Quarantine Host

        ```rhizome
        - Safe after retry
        ```
        """
      When I open "Test/cb/quarantine-host.md" in "Live Preview" mode
      And a crash quarantine sentinel is seeded for the active note
      Then the rendered Rhizome block should show a crash quarantine callout
      When I click the quarantine Retry button
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should list:
        | item             |
        | Safe after retry |

  Rule: Codeblocks render group rollups, cumulative metrics, flatten, scalar reducers, and retirement diagnostics
    Scenario: Group rollups omit items/groups in tables, cumulative preserves note .locations, and retired filters surface hints
      Given a note "Test/cb/rollup-a.md" with content:
        """markdown
        ---
        bddSuite: cb-rollups
        team: Core
        hours: 4
        done: true
        ---

        Body #sprint #alpha
        """
      And a note "Test/cb/rollup-b.md" with content:
        """markdown
        ---
        bddSuite: cb-rollups
        team: Core
        hours: 6
        done: false
        ---

        Body #sprint #beta
        """
      And a note "Test/cb/rollup-c.md" with content:
        """markdown
        ---
        bddSuite: cb-rollups
        team: Docs
        hours: 2
        done: true
        ---

        Body #docs
        """
      And a note "Test/cb/rollup-dashboard.md" with content:
        """markdown
        # Rollup Dashboard

        ```rhizome
        {%- query items -%}
          .bddSuite == "cb-rollups"
        {%- endquery -%}
        {%- assign (query.items | sort: file.basename) as ordered -%}
        {%- assign (ordered | group: .team, sum: .hours, count: .done as completed) as by_team -%}
        {{ by_team | table }}
        {%- assign (ordered | cumulative: sum: .hours as runHours) as stepped -%}
        - stats: sum={{ ordered | sum: .hours }} avg={{ ordered | avg: .hours }} min={{ ordered | min: .hours }} max={{ ordered | max: .hours }}
        - tags: {{ ordered.locations.tags | flatten | map: tag | unique | join: "+" }}
        - step3: {{ stepped[2].file.basename }} run={{ stepped[2].runHours }} locs={{ stepped[2].locations.tags | size }}
        ```
        """
      When I open "Test/cb/rollup-dashboard.md" in "Reading" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should contain "Core"
      And the rendered Rhizome block should contain "10"
      And the rendered Rhizome block should not contain "items"
      And the rendered Rhizome block should list:
        | item                                    |
        | stats: sum=12 avg=4 min=2 max=6         |
        | tags: sprint+alpha+beta+docs            |
        | step3: rollup-c run=12 locs=1           |
      When I open "Test/cb/rollup-dashboard.md" in "Live Preview" mode
      And I replace the editor content of the active note with:
        """markdown
        # Rollup Dashboard

        ```rhizome
        {{ [] | agg: .hours }}
        ```
        """
      Then the editor should report a Rhizome lint error with code "TEMPLATE_SYNTAX_ERROR"
      And the rendered Rhizome block should show an error callout
      And the rendered Rhizome block should contain "cumulative"
