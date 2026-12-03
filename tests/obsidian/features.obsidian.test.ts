import path from 'node:path';
import { runLiveObsidianFeatures } from './bdd-harness';

import './steps/vault.steps';
import './steps/editor.steps';
import './steps/settings.steps';
import './steps/assertions.steps';

runLiveObsidianFeatures(path.resolve(import.meta.dirname, 'features'));
