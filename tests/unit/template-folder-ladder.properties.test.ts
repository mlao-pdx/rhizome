import type { App } from 'obsidian';
import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import { resolveTemplateFolderLadder } from '../../src/adapters/template-folder-ladder';
import {
	isPathInRhizomeFolder,
	NEW_NOTE_DEFAULT_FOLDER_RUNGS,
	type TemplateFolderConfig,
} from '../../src/core/templates';
import { assertProperty } from '../support/assertProperty';

const FOLDER_CFG: TemplateFolderConfig = {
	rhizomeFolder: '◊Rhizome',
	configDir: 'mock-config',
};

const cleanFolderArb = fc.constantFrom(
	'Inbox',
	'Projects/2026',
	'Areas/Health',
	'System/Notes',
	'Test/inbox/uncreated',
);

const adversarialFolderArb = fc.oneof(
	fc.constant(null),
	fc.constant(undefined),
	fc.constant(''),
	fc.constant('/'),
	cleanFolderArb,
	fc.constantFrom(
		'.',
		'..',
		'../outside',
		'.hidden/sub',
		'mock-config',
		'mock-config/plugins',
		'◊Rhizome',
		'◊Rhizome/templates',
		'◊Rhizome/partials',
		'◊Rhizome/layouts',
		'◊Rhizome/logs',
		'bad:folder',
	),
);

describe('template-folder-ladder property invariants (I001)', () => {
	it('enforces monotonic degradation, obsidianFiles root/unset/open-less deferral, root ActiveNote non-fallthrough, and zero system/dot leakage across all 5 rungs', async () => {
		const scenarioArb = fc.record({
			nnEnabled: fc.boolean(),
			nnFolder: adversarialFolderArb,
			newFileLocation: fc.constantFrom<'root' | 'current' | 'folder' | undefined>(
				'root',
				'current',
				'folder',
				undefined,
			),
			newFileFolderPath: adversarialFolderArb,
			activeNoteState: fc.constantFrom<'none' | 'rootNote' | 'subNote' | 'rhizomeNote'>(
				'none',
				'rootNote',
				'subNote',
				'rhizomeNote',
			),
			activeSubFolder: cleanFolderArb,
			fallbackCandidate: adversarialFolderArb,
			startingRung: fc.constantFrom(...NEW_NOTE_DEFAULT_FOLDER_RUNGS),
		});

		await assertProperty(
			'templates/folder-ladder__degradation-deferral-and-safety',
			fc.property(scenarioArb, (s) => {
				const activeFilePath =
					s.activeNoteState === 'none'
						? null
						: s.activeNoteState === 'rootNote'
							? 'Home.md'
							: s.activeNoteState === 'rhizomeNote'
								? '◊Rhizome/templates/Daily.md'
								: `${s.activeSubFolder}/Note.md`;

				const enabledPlugins = new Set<string>();
				if (s.nnEnabled) enabledPlugins.add('notebook-navigator');

				const app = {
					vault: {
						configDir: 'mock-config',
						getConfig: (key: string) => {
							if (key === 'newFileLocation') return s.newFileLocation;
							if (key === 'newFileFolderPath') return s.newFileFolderPath;
							return undefined;
						},
					},
					workspace: {
						getActiveFile: () =>
							activeFilePath === null
								? null
								: {
										path: activeFilePath,
										parent: {
											path: activeFilePath.includes('/')
												? activeFilePath.slice(
														0,
														activeFilePath.lastIndexOf('/'),
													)
												: '/',
										},
									},
					},
					plugins: {
						enabledPlugins,
						plugins: {
							'notebook-navigator': {
								api: { selection: { getSelectedFolder: () => s.nnFolder } },
							},
						},
					},
				} as unknown as App;

				const ladder = resolveTemplateFolderLadder(
					app,
					FOLDER_CFG,
					s.startingRung,
					undefined,
					typeof s.fallbackCandidate === 'string' ? s.fallbackCandidate : '',
				);

				expect(Object.isFrozen(ladder)).toBe(true);
				expect(ladder.default).toBe(ladder[s.startingRung]);

				// Safety invariant across all 5 keys: never inside rhizomeFolder, configDir, or dot-segments
				for (const val of [
					ladder.notebookNavigator,
					ladder.obsidianFiles,
					ladder.activeNote,
					ladder.fallback,
					ladder.default,
				]) {
					expect(typeof val).toBe('string');
					expect(val.startsWith('/')).toBe(false);
					expect(val.endsWith('/')).toBe(false);
					if (val.length > 0) {
						expect(isPathInRhizomeFolder(val, FOLDER_CFG)).toBe(false);
						expect(val.toLowerCase() === 'mock-config').toBe(false);
						expect(val.toLowerCase().startsWith('mock-config/')).toBe(false);
						for (const seg of val.split('/')) {
							expect(seg.length).toBeGreaterThan(0);
							expect(seg.startsWith('.')).toBe(false);
							expect(seg.endsWith('.')).toBe(false);
						}
					}
				}

				// Root ActiveNote ("Home.md") resolves activeNote to "" without falling through to non-empty fallback
				if (s.activeNoteState === 'rootNote') {
					expect(ladder.activeNote).toBe('');
				}

				// Open-less or rhizomeFolder ActiveNote falls through to fallback
				if (s.activeNoteState === 'none' || s.activeNoteState === 'rhizomeNote') {
					expect(ladder.activeNote).toBe(ladder.fallback);
				}

				// obsidianFiles deferral on 'root', undefined, or open-less 'current'
				if (
					s.newFileLocation === 'root' ||
					s.newFileLocation === undefined ||
					s.newFileLocation === 'current'
				) {
					expect(ladder.obsidianFiles).toBe(ladder.activeNote);
				}

				// Disabled Notebook Navigator always degrades to obsidianFiles
				if (!s.nnEnabled) {
					expect(ladder.notebookNavigator).toBe(ladder.obsidianFiles);
				}
			}),
			{ numRuns: 300 },
		);
	});
});
