Feature: Rhizome settings validation, live excluded-folder eviction, and diagnostic logging lifecycle

  Rule: RhizomeSettingTab validates folder paths, updates excludedFolders live, and rebuilds the index
    Scenario: Settings UI rejects invalid folder paths, updates excludedFolders live on queries, accepts a Test Rhizome folder, and runs Rebuild index
      Given the following notes exist:
        | path                       | bddSuite     | body               |
        | Test/settings/kept.md      | settings-ui  | Kept project note  |
        | Test/settings/muted/sub.md | settings-ui  | Muted archive note |
      When I open the Rhizome settings tab
      And I add "../outside" via the Excluded folders setting UI
      Then the Excluded folders setting should show a validation error
      When I add ".obsidian" via the Excluded folders setting UI
      Then the Excluded folders setting should show a validation error
      When I add "Test/settings/muted" via the Excluded folders setting UI
      Then the Excluded folders UI list should contain "Test/settings/muted"
      When I query notes matching '.bddSuite == "settings-ui"'
      Then the query matches should be:
        | path                  |
        | Test/settings/kept.md |
      When I remove "Test/settings/muted" via the Excluded folders setting UI
      Then the Excluded folders UI list should not contain "Test/settings/muted"
      When I query notes matching '.bddSuite == "settings-ui"'
      Then the query matches should be:
        | path                       |
        | Test/settings/kept.md      |
        | Test/settings/muted/sub.md |
      When I enter "../outside" in the Rhizome folder setting UI
      Then the Rhizome folder setting should show a validation error
      When I enter ".obsidian" in the Rhizome folder setting UI
      Then the Rhizome folder setting should show a validation error
      When I enter "Test/_rhizome" in the Rhizome folder setting UI
      Then the saved Rhizome folder should be "Test/_rhizome"
      And the vault folder "Test/_rhizome/templates" should exist
      And the vault folder "Test/_rhizome/partials" should exist
      And the vault folder "Test/_rhizome/layouts" should exist
      And the vault folder "Test/_rhizome/logs" should not exist
      When I click "Rebuild index" in Rhizome settings
      And I close the Settings modal
      When I query notes matching '.bddSuite == "settings-ui"'
      Then the query matches should be:
        | path                       |
        | Test/settings/kept.md      |
        | Test/settings/muted/sub.md |

  Rule: Trailing Diagnostics sub-page and floating diagnostic logging bar manage vault log writing safely
    Scenario: Diagnostics sub-page enables logging into the Test Rhizome folder immediately and clears log segments on demand
      Given the Rhizome folder is set to "Test/_rhizome"
      When I open the Rhizome settings tab
      And I open the Diagnostics settings sub-page
      Then diagnostic logging should be disabled
      And the diagnostic logging bar should be hidden
      When I toggle diagnostic logging in Settings
      Then diagnostic logging should be enabled
      And the diagnostic logging bar should be visible
      And diagnostic log files in the Test Rhizome folder should be present
      When I navigate back from the Settings sub-page
      And I click "Rebuild index" in Rhizome settings
      Then diagnostic log files in the Test Rhizome folder should be present
      When I open the Diagnostics settings sub-page
      And I click "Clear logs" in Rhizome settings
      Then diagnostic log files in the Test Rhizome folder should be empty
      When I close the Settings modal
      Then no modal should be open

    Scenario: Floating diagnostic logging bar persists across reload, records step markers, and turns off logging without blocking modals
      Given the Rhizome folder is set to "Test/_rhizome"
      And diagnostic logging is enabled
      When Rhizome reloads on startup
      Then no modal should be open
      And the diagnostic logging bar should be visible
      When I add the step marker "BDD_STEP_MARKER_1" in the diagnostic logging bar
      Then the latest diagnostic log file in the Test Rhizome folder should contain "| DEBUG | user.note |  |  | BDD_STEP_MARKER_1 |"
      When I click "Turn off logging" in the diagnostic logging bar
      Then the diagnostic logging bar should be hidden
      And diagnostic logging should be disabled
