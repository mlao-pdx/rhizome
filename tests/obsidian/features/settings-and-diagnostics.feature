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
      When I click "Rebuild index" in Rhizome settings
      And I close the Settings modal
      When I query notes matching '.bddSuite == "settings-ui"'
      Then the query matches should be:
        | path                       |
        | Test/settings/kept.md      |
        | Test/settings/muted/sub.md |

  Rule: Trailing Diagnostics sub-page and startup DiagnosticsLoggingModal manage vault log writing safely
    Scenario: Diagnostics sub-page enables debug logging into the Test Rhizome folder and clears log segments on demand
      Given the Rhizome folder is set to "Test/_rhizome"
      When I open the Rhizome settings tab
      And I open the Diagnostics settings sub-page
      Then diagnostic logging should be disabled
      And the diagnostic log level control should be disabled
      When I toggle diagnostic logging in Settings
      Then diagnostic logging should be enabled
      And the diagnostic log level control should be enabled
      When I select diagnostic log level "debug" in Settings
      Then the saved diagnostic log level should be "debug"
      When I navigate back from the Settings sub-page
      And I click "Rebuild index" in Rhizome settings
      Then diagnostic log files in the Test Rhizome folder should be present
      When I open the Diagnostics settings sub-page
      And I click "Clear logs" in Rhizome settings
      Then diagnostic log files in the Test Rhizome folder should be empty
      When I close the Settings modal
      Then no modal should be open

    Scenario: Reloading Rhizome with diagnostic logging enabled opens DiagnosticsLoggingModal for Continue logging and Turn off logging
      Given the Rhizome folder is set to "Test/_rhizome"
      And diagnostic logging is enabled
      When Rhizome reloads on startup
      Then the diagnostics logging modal should be open
      When I select "debug" in the active modal dropdown
      And I click the "Continue logging" button in the active modal
      Then no modal should be open
      And diagnostic logging should be enabled
      And the saved diagnostic log level should be "debug"
      When Rhizome reloads on startup
      Then the diagnostics logging modal should be open
      When I click the "Turn off logging" button in the active modal
      Then no modal should be open
      And diagnostic logging should be disabled
