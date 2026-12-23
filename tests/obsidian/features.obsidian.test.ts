import path from 'node:path';
import { runLiveObsidianFeatures } from './bdd-harness';

import './steps/vault.steps';
import './steps/editor.steps';
import './steps/settings.steps';
import './steps/assertions.steps';
import './steps/note-order.steps';
import './steps/workbench.steps';
import './steps/codeblock-controls.steps';
import './steps/template-mappings.steps';
import './steps/unresolved-links.steps';
import './steps/inline-properties-sidebar.steps';
import './steps/uncertain-visuals.steps';
import './steps/tree-order.steps';

runLiveObsidianFeatures(path.resolve(import.meta.dirname, 'features'));
