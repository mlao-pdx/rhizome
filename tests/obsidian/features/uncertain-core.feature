Feature: Hubbard calibrated uncertainty — 90% ~...~ ranges across YAML and inline carriers, confidence thresholds, streaming reducers, | estimate / | choose:, and borderline sample notices

  Rule: Calibrated 90% uncertain ranges index across YAML and Rhizome inline carriers and evaluate identically in Live Preview and Reading
    Scenario: Live Preview and Reading evaluate ~...~ properties, lifted sum/sort, | estimate, | choose:, and (>= 90%) confidence thresholds
      Given a note "Test/unc55a/fast-task.md" with content:
        """markdown
        ---
        bddSuite: unc55a
        effort: "~2, 5~"
        ---
        %%.buffer:: ~1, 3~%%
        """
      And a note "Test/unc55a/coinflip-task.md" with content:
        """markdown
        ---
        bddSuite: unc55a
        effort: "~10, 20~"
        ---
        %%.buffer:: ~2, 4~%%
        """
      And a note "Test/unc55a/slow-task.md" with content:
        """markdown
        ---
        bddSuite: unc55a
        effort: "~25, 40~"
        ---
        %%.buffer:: ~5, 10~%%
        """
      And a note "Test/unc55a/dashboard.md" with content:
        """markdown
        # Uncertainty 5.5a Dashboard

        ```rhizome
        {%- query all_tasks -%}
          .bddSuite == "unc55a"
        {%- endquery -%}
        {%- query bare_under_15 -%}
          .bddSuite == "unc55a" and .effort <= 15
        {%- endquery -%}
        {%- query high_conf -%}
          .bddSuite == "unc55a" and (.effort <= 15) >= 90%
        {%- endquery -%}
        {%- assign (query.all_tasks | sort: .effort) as ordered -%}
        {%- assign (query.all_tasks | sum: (.effort + .buffer)) as total -%}
        {%- assign ([4, 6, 8] | estimate) as ref_class -%}
        {%- assign ([4, 6] | estimate | default: ~10, 12, 16~) as cold_fb -%}
        {%- assign ((~75%~) | choose: ~2, 4~, ~20, 30~) as branched -%}
        - bare={{ query.bare_under_15 | sort: file.basename | map: file.basename | join: "," }}
        - strict={{ query.high_conf | map: file.basename | join: "," }}
        - order={{ ordered | map: file.basename | join: "," }}
        - total_ok={{ total.p50 > 45 and total.p95 > total.p5 }}
        - est_ok={{ ref_class.p50 >= 5 and ref_class.p50 <= 7 and cold_fb.p50 >= 11 }}
        - choose_ok={{ branched.p50 < 10 and branched.p95 >= 20 }}
        ```
        """
      When I open "Test/unc55a/dashboard.md" in "Live Preview" mode
      Then the rendered Rhizome block should have no error callouts
      And the rendered Rhizome block should list:
        | item                                     |
        | bare=coinflip-task,fast-task             |
        | strict=fast-task                         |
        | order=fast-task,coinflip-task,slow-task  |
        | total_ok=true                            |
        | est_ok=true                              |
        | choose_ok=true                           |
      When I switch the active note to "Reading" mode
      Then the rendered Rhizome block should list:
        | item                                     |
        | bare=coinflip-task,fast-task             |
        | strict=fast-task                         |
        | order=fast-task,coinflip-task,slow-task  |
        | total_ok=true                            |
        | est_ok=true                              |
        | choose_ok=true                           |

  Rule: rhizome-sample surfaces borderline uncertain match notices on bare queries and Concept Reference cards with zero internal jargon
    Scenario: Workbench warns on 40%-60% bare uncertain matches and omits the notice when an explicit threshold is supplied
      Given a note "Test/unc55a/wb-coin.md" with content:
        """markdown
        ---
        bddSuite: unc55a_wb
        effort: "~10, 20~"
        ---
        """
      And a note "Test/unc55a/wb-sample.md" with content:
        """markdown
        # Uncertain Workbench

        ```rhizome-sample
        {%- query items -%}
          .bddSuite == "unc55a_wb" and .effort <= 15
        {%- endquery -%}
        {%- assign ([3d, 5d, 8d] | estimate) as est -%}
        - matched={{ query.items | map: file.basename | join: "," }} ({{ est.p50 }})
        ```
        """
      When I open "Test/unc55a/wb-sample.md" in "Reading" mode
      Then the sample workbench preview should list:
        | item                   |
        | matched=wb-coin (5d)   |
      And the sample workbench explain callout "Query items" should contain "Borderline Uncertain Matches"
      And the sample workbench explain callout "Concepts Reference" should contain "Calibrated 90% Uncertain Ranges"
      And the sample workbench explain callout "Concepts Reference" should contain "Matching Odds & Confidence Thresholds"
      And the sample workbench explain callout "Concepts Reference" should contain "Historical Estimation & Scenario Branching"
