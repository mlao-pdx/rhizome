import { EditorState, Text } from '@codemirror/state';
import type { DecorationSet, EditorView } from '@codemirror/view';
import {
	type App,
	type Command,
	type Editor,
	editorInfoField,
	type MarkdownView,
	type TFile,
} from 'obsidian';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import { BacklinkIndex } from '../../src/adapters/backlink-index';
import { AuthoringCapabilityStore } from '../../src/adapters/codeblock-capability-store';
import { createRhizomeEditorExtension } from '../../src/adapters/codemirror/rhizome-editor-extension';
import { buildRhizomeLintDiagnostics } from '../../src/adapters/codemirror/rhizome-lint';
import { NormalizedDocumentCache } from '../../src/adapters/normalized-document-cache';
import { LOG_FILE_HEADER } from '../../src/adapters/logger-format';
import {
	computeContentReadPathsHash,
	createObsidianContentPort,
} from '../../src/adapters/obsidian-content-adapter';
import { mergeSettings } from '../../src/adapters/plugin-data-store';
import { TemplateCommandRegistrar } from '../../src/adapters/template-command-registrar';
import * as searchExports from '../../src/core/search';
import {
	hasRhizomeDoNotIndexFlag,
	initEngineConfig,
	isReservedRhizomeFrontmatterKey,
	isRhizomeCommandKey,
	isRhizomeDoNotIndexKey,
	normalizeObsidianMetadata,
	OMITTED_PROPERTY_VIEW_KEYS,
	parseRhizomeCommandFrontmatter,
	RHIZOME_COMMAND_KEY,
	RHIZOME_DO_NOT_INDEX_KEY,
} from '../../src/core/search';
import {
	analyzeRhizomeCodeBlock,
	buildTemplateCommandId,
	buildTemplateCommandName,
	classifyDocumentCodeBlockCapabilities,
	hasDoNotIndexFrontmatterText,
	isPathInLogsFolder,
	isValidTemplateCommandStableId,
	mergeFrontmatterOnlyFromDocument,
	mergeFrontmatterOnlyFromStructuralNote,
	mergeRecordIntoFrontmatter,
	migrateTemplateCommandIdsOnRename,
	mintTemplateCommandStableId,
	normalizeTemplateCommandIds,
	planTemplateCommandReconciliation,
	projectVaultQueryMatch,
	resolveDocumentCodeBlockCapabilities,
	scanFrontmatterRhizomeCommandText,
} from '../../src/core/templates';
import type RhizomePlugin from '../../src/main';
import { DEFAULT_SETTINGS } from '../../src/settings';
import { createFakeTFile } from '../helpers/obsidian-fakes';
import { createMockApp, createMockManifest, noticeMessages } from '../support/mock-obsidian-app';

const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
if (!cfgRes.ok) throw new Error('Expected valid engine config');
const ENGINE_CFG = cfgRes.config;

describe('Chunk 5.6d — Pure-ASCII RhizomeDoNotIndex & RhizomeCommand frontmatter parsing', () => {
	it('retires INTERNAL_RHIZOME_PROPERTY_KEY (◊Rhizome) and exposes pure-ASCII RhizomeDoNotIndex & RhizomeCommand constants', () => {
		expect(RHIZOME_DO_NOT_INDEX_KEY).toBe('RhizomeDoNotIndex');
		expect(RHIZOME_COMMAND_KEY).toBe('RhizomeCommand');
		expect('INTERNAL_RHIZOME_PROPERTY_KEY' in searchExports).toBe(false);
		expect('INTERNAL_RHIZOME_CODES' in searchExports).toBe(false);
		expect('hasInternalRhizomeFlag' in searchExports).toBe(false);
	});

	it('matches RhizomeDoNotIndex and RhizomeCommand keys case-insensitively and tolerates hyphenation', () => {
		expect(isRhizomeDoNotIndexKey('RhizomeDoNotIndex')).toBe(true);
		expect(isRhizomeDoNotIndexKey('rhizomedonotindex')).toBe(true);
		expect(isRhizomeDoNotIndexKey('RHIZOME-DO-NOT-INDEX')).toBe(true);
		expect(isRhizomeDoNotIndexKey('  rhizome-do-not-index  ')).toBe(true);
		expect(isRhizomeDoNotIndexKey('◊Rhizome')).toBe(false);
		expect(isRhizomeDoNotIndexKey('doNotIndex')).toBe(false);

		expect(isRhizomeCommandKey('RhizomeCommand')).toBe(true);
		expect(isRhizomeCommandKey('rhizomecommand')).toBe(true);
		expect(isRhizomeCommandKey('rhizome-command')).toBe(true);
		expect(isRhizomeCommandKey('RHIZOME-COMMAND')).toBe(true);
		expect(isRhizomeCommandKey('command')).toBe(false);

		expect(isReservedRhizomeFrontmatterKey('RhizomeDoNotIndex')).toBe(true);
		expect(isReservedRhizomeFrontmatterKey('rhizome-command')).toBe(true);
		expect(isReservedRhizomeFrontmatterKey('status')).toBe(false);
	});

	it('evaluates hasRhizomeDoNotIndexFlag forgivingly for boolean true and case-insensitive "true" while rejecting legacy ◊Rhizome', () => {
		expect(hasRhizomeDoNotIndexFlag({ RhizomeDoNotIndex: true })).toBe(true);
		expect(hasRhizomeDoNotIndexFlag({ rhizomedonotindex: 'TRUE' })).toBe(true);
		expect(hasRhizomeDoNotIndexFlag({ 'rhizome-do-not-index': ' true ' })).toBe(true);
		expect(hasRhizomeDoNotIndexFlag({ RhizomeDoNotIndex: false })).toBe(false);
		expect(hasRhizomeDoNotIndexFlag({ RhizomeDoNotIndex: 'false' })).toBe(false);
		expect(hasRhizomeDoNotIndexFlag({ RhizomeDoNotIndex: 1 })).toBe(false);
		expect(hasRhizomeDoNotIndexFlag({ RhizomeDoNotIndex: null })).toBe(false);
		expect(hasRhizomeDoNotIndexFlag({ '◊Rhizome': { '001': 'Do not index' } })).toBe(false);
		expect(hasRhizomeDoNotIndexFlag(null)).toBe(false);
		expect(hasRhizomeDoNotIndexFlag(undefined)).toBe(false);
	});

	it('scans raw YAML frontmatter text for RhizomeDoNotIndex without matching body prose or legacy ◊Rhizome', () => {
		expect(hasDoNotIndexFrontmatterText('---\nRhizomeDoNotIndex: true\n---\nBody')).toBe(true);
		expect(
			hasDoNotIndexFrontmatterText(
				'\uFEFF---  \n"rhizome-do-not-index": "True" # comment\n...  \nBody',
			),
		).toBe(true);
		expect(hasDoNotIndexFrontmatterText("---\r'RHIZOMEDONOTINDEX': 'true'\r---\rBody")).toBe(
			true,
		);
		expect(hasDoNotIndexFrontmatterText('---\nRhizomeDoNotIndex: false\n---\nBody')).toBe(
			false,
		);
		expect(
			hasDoNotIndexFrontmatterText('---\ntitle: Safe\n---\nRhizomeDoNotIndex: true\n'),
		).toBe(false);
		expect(hasDoNotIndexFrontmatterText('---\n◊Rhizome:\n  "001": true\n---\nBody')).toBe(
			false,
		);
	});

	it('parses RhizomeCommand frontmatter values forgivingly and deduplicates in canonical create -> insert order', () => {
		expect(parseRhizomeCommandFrontmatter({ status: 'active' })).toEqual({
			present: false,
			modes: [],
			invalidEntries: [],
		});
		expect(parseRhizomeCommandFrontmatter({ RhizomeCommand: 'create' })).toEqual({
			present: true,
			modes: ['create'],
			invalidEntries: [],
		});
		expect(parseRhizomeCommandFrontmatter({ 'rhizome-command': 'INSERT' })).toEqual({
			present: true,
			modes: ['insert'],
			invalidEntries: [],
		});
		expect(
			parseRhizomeCommandFrontmatter({
				rhizomecommand: ['Insert', 'CREATE', 'insert'],
			}),
		).toEqual({
			present: true,
			modes: ['create', 'insert'],
			invalidEntries: [],
		});
		expect(
			parseRhizomeCommandFrontmatter({
				RhizomeCommand: ['insret', 'create', 42],
			}),
		).toEqual({
			present: true,
			modes: ['create'],
			invalidEntries: ['insret', '42'],
		});
		expect(parseRhizomeCommandFrontmatter({ RhizomeCommand: null })).toEqual({
			present: true,
			modes: [],
			invalidEntries: ['null'],
		});
	});
});

describe('Chunk 5.6d — System frontmatter stripping in frontmatter-cloner & property views', () => {
	it('omits RhizomeDoNotIndex and RhizomeCommand variants from OMITTED_PROPERTY_VIEW_KEYS, NormalizedDocument, VaultQueryMatch, and plain records', () => {
		expect(OMITTED_PROPERTY_VIEW_KEYS.has('rhizomedonotindex')).toBe(true);
		expect(OMITTED_PROPERTY_VIEW_KEYS.has('rhizome-do-not-index')).toBe(true);
		expect(OMITTED_PROPERTY_VIEW_KEYS.has('rhizomecommand')).toBe(true);
		expect(OMITTED_PROPERTY_VIEW_KEYS.has('rhizome-command')).toBe(true);
		expect(OMITTED_PROPERTY_VIEW_KEYS.has('◊rhizome')).toBe(false);

		const doc = normalizeObsidianMetadata(
			createFakeTFile('Templates/Source.md'),
			{
				frontmatter: {
					title: 'Weekly',
					RhizomeDoNotIndex: false,
					'rhizome-do-not-index': false,
					RhizomeCommand: ['create', 'insert'],
					'rhizome-command': 'create',
				},
			},
			ENGINE_CFG,
		);
		expect(doc.propertyOccurrences.map((o) => o.key)).toEqual(['title']);

		const fromDoc: Record<string, unknown> = {};
		mergeFrontmatterOnlyFromDocument(fromDoc, new Set(), doc);
		expect(fromDoc).toEqual({ title: 'Weekly' });

		const match = projectVaultQueryMatch(doc);
		expect(match.properties).toEqual({ title: 'Weekly' });
		const fromMatch: Record<string, unknown> = {};
		mergeFrontmatterOnlyFromStructuralNote(
			fromMatch,
			new Set(),
			match as unknown as Readonly<Record<string, unknown>>,
		);
		expect(fromMatch).toEqual({ title: 'Weekly' });

		const fromRecord: Record<string, unknown> = {};
		mergeRecordIntoFrontmatter(fromRecord, new Set(), {
			role: 'author',
			RhizomeDoNotIndex: true,
			'rhizome-do-not-index': true,
			RhizomeCommand: 'create',
			'RHIZOME-COMMAND': ['insert'],
		});
		expect(fromRecord).toEqual({ role: 'author' });
	});
});

describe('Chunk 5.6d — Frontmatter-free LOG_FILE_HEADER & ContentPort <rhizomeFolder>/logs/** guard', () => {
	it('emits a clean Markdown table header with zero YAML frontmatter in LOG_FILE_HEADER', () => {
		expect(LOG_FILE_HEADER.startsWith('| Timestamp |')).toBe(true);
		expect(LOG_FILE_HEADER).not.toMatch(/^---$/m);
		expect(LOG_FILE_HEADER).not.toContain('◊Rhizome');
		expect(LOG_FILE_HEADER).not.toContain('RhizomeDoNotIndex');
	});

	it('blocks <rhizomeFolder>/logs/** by path in isPathInLogsFolder and createObsidianContentPort', async () => {
		expect(isPathInLogsFolder('Rhizome/logs/1700000000.md')).toBe(true);
		expect(isPathInLogsFolder('rhizome/LOGS/nested/seg.md')).toBe(true);
		expect(
			isPathInLogsFolder('CustomRoot/logs/seg.md', {
				rhizomeFolder: 'CustomRoot',
				configDir: '.obsidian',
			}),
		).toBe(true);
		expect(isPathInLogsFolder('Rhizome/templates/Daily.md')).toBe(false);
		expect(isPathInLogsFolder('Logs/ProjectLog.md')).toBe(false);

		const files = new Map<
			string,
			{ file: TFile; content: string; fm?: Record<string, unknown> }
		>();
		const addFile = (path: string, content: string, fm?: Record<string, unknown>) => {
			const file = createFakeTFile(path, { mtime: 1000, size: content.length });
			files.set(path, { file, content, ...(fm ? { fm } : {}) });
		};
		addFile('Notes/Visible.md', 'Visible body');
		addFile('Notes/OptedOut.md', 'Hidden body', { RhizomeDoNotIndex: true });
		addFile('Rhizome/logs/1700000000000.md', `${LOG_FILE_HEADER}| row |`);
		addFile('Rhizome/templates/Starter.md', 'Starter template text');

		const app = {
			vault: {
				configDir: '.obsidian',
				getFileByPath: (p: string) => files.get(p)?.file ?? null,
				getAbstractFileByPath: (p: string) => files.get(p)?.file ?? null,
				getMarkdownFiles: () => [...files.values()].map((e) => e.file),
				cachedRead: async (f: TFile) => files.get(f.path)?.content ?? '',
			},
			metadataCache: {
				getFileCache: (f: TFile) => {
					const fm = files.get(f.path)?.fm;
					return fm ? { frontmatter: fm } : {};
				},
				getFirstLinkpathDest: (link: string) => {
					for (const e of files.values()) {
						if (e.file.path === link || e.file.basename === link) return e.file;
					}
					return null;
				},
			},
		} as unknown as App;

		const plugin = {
			app,
			settings: { ...DEFAULT_SETTINGS, rhizomeFolder: 'Rhizome' },
			getTemplateFolderConfig: () => ({ rhizomeFolder: 'Rhizome', configDir: '.obsidian' }),
		} as unknown as RhizomePlugin;

		const port = createObsidianContentPort(plugin);
		expect(await port.readNoteContent('Notes/Visible.md')).toBe('Visible body');
		expect(await port.readNoteContent('Notes/OptedOut.md')).toBeNull();
		expect(await port.readNoteContent('Rhizome/logs/1700000000000.md')).toBeNull();
		expect(
			port.resolveMarkdownLink('Rhizome/logs/1700000000000.md', 'Notes/Visible.md'),
		).toBeNull();
		expect(port.resolveMarkdownLink('1700000000000', 'Notes/Visible.md')).toBeNull();
		expect(port.resolveNoteHostMatch?.('Rhizome/logs/1700000000000.md')).toBeNull();

		const hashWithMissing = computeContentReadPathsHash(
			app,
			['Rhizome/logs/missing.md'],
			plugin.getTemplateFolderConfig(),
		);
		const hashWithPresentLog = computeContentReadPathsHash(
			app,
			['Rhizome/logs/missing.md'],
			plugin.getTemplateFolderConfig(),
		);
		expect(hashWithPresentLog).toBe(hashWithMissing);
	});
});

describe('Chunk 5.6d — Pure template-command-config & TemplateCommandRegistrar lifecycle', () => {
	it('mints collision-free 8-char [a-z0-9] stableIds, normalizes settings.templateCommandIds, and migrates IDs on rename', () => {
		expect(isValidTemplateCommandStableId('a1b2c3d4')).toBe(true);
		expect(isValidTemplateCommandStableId('A1B2C3D4')).toBe(false);
		expect(isValidTemplateCommandStableId('short')).toBe(false);

		const existing = new Set<string>(['00000000']);
		const minted = mintTemplateCommandStableId(existing);
		expect(minted).toMatch(/^[a-z0-9]{8}$/);
		expect(minted).not.toBe('00000000');

		expect(
			normalizeTemplateCommandIds(
				{
					'Rhizome/templates/Meetings/Weekly.md': 'ab12cd34',
					InvalidId: 'NOT_8_LOWER',
					'../Escape': 'ef56gh78',
				},
				{},
				{ rhizomeFolder: 'Rhizome', configDir: '.obsidian' },
			),
		).toEqual({ 'Meetings/Weekly': 'ab12cd34' });

		const merged = mergeSettings(
			DEFAULT_SETTINGS,
			{
				rhizomeFolder: 'Rhizome',
				templateCommandIds: {
					'Rhizome/templates/Meetings/Weekly.md': 'ab12cd34',
					InvalidId: 'NOT_8_LOWER',
					'../Escape': 'ef56gh78',
				},
			},
			'.obsidian',
		);
		expect(merged.templateCommandIds).toEqual({
			'Meetings/Weekly': 'ab12cd34',
		});

		expect(buildTemplateCommandId('create', 'ab12cd34')).toBe('template:create:ab12cd34');
		expect(buildTemplateCommandId('insert', 'ab12cd34')).toBe('template:insert:ab12cd34');
		expect(buildTemplateCommandName('create', 'Meetings/Weekly')).toBe(
			'Create new note from template: Meetings/Weekly',
		);
		expect(buildTemplateCommandName('insert', 'Meetings/Weekly')).toBe(
			'Insert from template: Meetings/Weekly',
		);

		// Single-file rename and folder rename within templates/
		const renamedSingle = migrateTemplateCommandIdsOnRename(
			{ 'Meetings/Weekly': 'ab12cd34', Daily: '11223344' },
			'Rhizome/templates/Meetings/Weekly.md',
			'Rhizome/templates/Reviews/Retro.md',
			{ rhizomeFolder: 'Rhizome', configDir: '.obsidian' },
		);
		expect(renamedSingle).toEqual({
			changed: true,
			nextCommandIds: {
				'Reviews/Retro': 'ab12cd34',
				Daily: '11223344',
			},
		});

		// Moving outside templates/ prunes the stableId
		const movedOut = migrateTemplateCommandIdsOnRename(
			renamedSingle.nextCommandIds,
			'Rhizome/templates/Reviews/Retro.md',
			'Archive/Retro.md',
			{ rhizomeFolder: 'Rhizome', configDir: '.obsidian' },
		);
		expect(movedOut).toEqual({
			changed: true,
			nextCommandIds: {
				Daily: '11223344',
			},
		});

		// Reconcile plan preserves IDs when frontmatter removes RhizomeCommand while file still exists,
		// and prunes offline-deleted entries when pruneMissingFiles: true
		const plan = planTemplateCommandReconciliation({
			files: [
				{
					filePath: 'Rhizome/templates/Daily.md',
					frontmatter: {},
				},
				{
					filePath: 'Rhizome/templates/Quick.md',
					frontmatter: { RhizomeCommand: ['insert', 'create'] },
				},
			],
			currentCommandIds: {
				Daily: '11223344',
				DeletedOffline: '99887766',
			},
			activeRegisteredById: new Map([
				[
					'template:create:11223344',
					{
						name: 'Create new note from template: Daily',
						filePath: 'Rhizome/templates/Daily.md',
						mode: 'create',
					},
				],
			]),
			folderConfig: { rhizomeFolder: 'Rhizome', configDir: '.obsidian' },
			pruneMissingFiles: true,
		});
		expect(plan.nextCommandIds.Daily).toBe('11223344');
		expect(plan.nextCommandIds.DeletedOffline).toBeUndefined();
		expect(plan.nextCommandIds.Quick).toMatch(/^[a-z0-9]{8}$/);
		expect(plan.removedCommandIds).toEqual(['template:create:11223344']);
		expect(plan.addedOrUpdated.map((c) => c.mode)).toEqual(['create', 'insert']);
	});

	it('hydrates synchronously with zero Vault.read/cachedRead calls, preserves command IDs across live renames, and validates block eligibility lazily on invocation', async () => {
		noticeMessages.length = 0;
		const app = createMockApp() as App;
		const tplFile = createFakeTFile('Rhizome/templates/Daily.md');
		const insertOnlyEmptyFile = createFakeTFile('Rhizome/templates/TargetOnly.md');
		const fileContents = new Map<string, string>([
			['Rhizome/templates/Daily.md', '```rhizome\nHello\n```'],
			['Rhizome/templates/TargetOnly.md', '```rhizome\n{% target "Out/Note" %}\nBody\n```'],
		]);
		const fmMap = new Map<string, Record<string, unknown>>([
			['Rhizome/templates/Daily.md', { RhizomeCommand: ['create', 'insert'] }],
			['Rhizome/templates/TargetOnly.md', { 'rhizome-command': 'insert' }],
		]);

		const readSpy = vi.fn(async (f: TFile) => fileContents.get(f.path) ?? '');
		const cachedReadSpy = vi.fn(async (f: TFile) => fileContents.get(f.path) ?? '');
		app.vault.getMarkdownFiles = () => [tplFile, insertOnlyEmptyFile];
		app.vault.getFileByPath = (p: string) => {
			if (p === tplFile.path) return tplFile;
			if (p === insertOnlyEmptyFile.path) return insertOnlyEmptyFile;
			return null;
		};
		app.vault.getAbstractFileByPath = (p: string) => app.vault.getFileByPath(p);
		app.vault.read = readSpy;
		app.vault.cachedRead = cachedReadSpy;
		app.metadataCache.getFileCache = (f: TFile) => {
			const fm = fmMap.get(f.path);
			return fm ? { frontmatter: fm } : {};
		};

		const commandsById = new Map<string, Command>();
		const logs: Array<{ level: string; msg: string; meta: Record<string, unknown> }> = [];
		let savedCount = 0;

		const plugin = {
			app,
			manifest: createMockManifest(),
			isUnloaded: false,
			settings: {
				...DEFAULT_SETTINGS,
				rhizomeFolder: 'Rhizome',
				templateCommandIds: {},
			},
			loggerAdapter: {
				log: (level: string, msg: string, meta: Record<string, unknown>) => {
					logs.push({ level, msg, meta });
				},
			},
			getTemplateFolderConfig: (): { rhizomeFolder: string; configDir: string } => ({
				rhizomeFolder: plugin.settings.rhizomeFolder,
				configDir: '.obsidian',
			}),
			saveSettings: async () => {
				savedCount++;
			},
			addCommand: (cmd: Command) => {
				expect(cmd.hotkeys).toBeUndefined();
				commandsById.set(cmd.id, cmd);
				return cmd;
			},
			removeCommand: (id: string) => {
				commandsById.delete(id);
			},
			register: vi.fn(),
			registerEvent: vi.fn(),
			waitForVaultReady: () => Promise.resolve(),
		} as unknown as RhizomePlugin;

		const registrar = new TemplateCommandRegistrar(plugin);
		registrar.reconcileAll({ pruneMissingFiles: true });

		// Zero disk I/O during startup hydration!
		expect(readSpy).not.toHaveBeenCalled();
		expect(cachedReadSpy).not.toHaveBeenCalled();
		expect(savedCount).toBe(1);

		const dailyId = plugin.settings.templateCommandIds['Daily'];
		expect(dailyId).toMatch(/^[a-z0-9]{8}$/);
		expect(commandsById.get(`template:create:${dailyId}`)?.name).toBe(
			'Create new note from template: Daily',
		);
		expect(commandsById.get(`template:insert:${dailyId}`)?.name).toBe(
			'Insert from template: Daily',
		);

		// Live rename within templates/ preserves exact command ID and updates name in place
		const oldPath = tplFile.path;
		(tplFile as { path: string }).path = 'Rhizome/templates/Journal/Morning.md';
		const textVal = fileContents.get(oldPath)!;
		fileContents.delete(oldPath);
		fileContents.set(tplFile.path, textVal);
		const fmVal = fmMap.get(oldPath)!;
		fmMap.delete(oldPath);
		fmMap.set(tplFile.path, fmVal);

		registrar.handleRename(tplFile, oldPath);
		expect(plugin.settings.templateCommandIds['Daily']).toBeUndefined();
		expect(plugin.settings.templateCommandIds['Journal/Morning']).toBe(dailyId);
		expect(commandsById.get(`template:create:${dailyId}`)?.name).toBe(
			'Create new note from template: Journal/Morning',
		);
		expect(commandsById.get(`template:insert:${dailyId}`)?.name).toBe(
			'Insert from template: Journal/Morning',
		);
		expect(readSpy).not.toHaveBeenCalled();
		expect(cachedReadSpy).not.toHaveBeenCalled();

		// Relocating rhizomeFolder in Settings preserves templateCommandIds intact
		plugin.settings = { ...plugin.settings, rhizomeFolder: 'OtherFolder' };
		registrar.reconcileForFolderChange();
		expect(plugin.settings.templateCommandIds['Journal/Morning']).toBe(dailyId);
		expect(commandsById.has(`template:create:${dailyId}`)).toBe(false);

		// Restore rhizomeFolder -> re-registers with the exact same preserved ID!
		plugin.settings = { ...plugin.settings, rhizomeFolder: 'Rhizome' };
		registrar.reconcileForFolderChange();
		expect(commandsById.get(`template:create:${dailyId}`)?.name).toBe(
			'Create new note from template: Journal/Morning',
		);

		// Lazy execution validation on TargetOnly insert command (0 InsertBlocks -> Notice + warn, 0 edits)
		const targetOnlyId = plugin.settings.templateCommandIds['TargetOnly']!;
		const targetOnlyInsertCmd = commandsById.get(`template:insert:${targetOnlyId}`)!;
		expect(targetOnlyInsertCmd).toBeDefined();
		const hostNote = createFakeTFile('Notes/Host.md');
		const fakeEditor = {} as unknown as Editor;
		const fakeView = { file: hostNote } as unknown as MarkdownView;
		expect(targetOnlyInsertCmd.editorCheckCallback?.(true, fakeEditor, fakeView)).toBe(true);
		targetOnlyInsertCmd.editorCheckCallback?.(false, fakeEditor, fakeView);
		await new Promise((r) => setTimeout(r, 20));

		expect(logs.some((l) => l.level === 'warn' && l.meta.source === 'template.commands')).toBe(
			true,
		);
		expect(noticeMessages.length).toBeGreaterThan(0);

		// Opting out via RhizomeDoNotIndex: true unregisters commands without pruning ID
		const optedOutFm = {
			RhizomeCommand: ['create', 'insert'],
			RhizomeDoNotIndex: true,
		};
		fmMap.set(tplFile.path, optedOutFm);
		registrar.handleMetadataChanged(tplFile, {
			frontmatter: optedOutFm,
		});
		expect(commandsById.has(`template:create:${dailyId}`)).toBe(false);
		expect(plugin.settings.templateCommandIds['Journal/Morning']).toBe(dailyId);

		// Deleting the template prunes the ID
		registrar.handleMetadataDeleted(tplFile, {
			frontmatter: optedOutFm,
		});
		expect(plugin.settings.templateCommandIds['Journal/Morning']).toBeUndefined();

		registrar.dispose();
		expect(commandsById.size).toBe(0);
	});
});

describe('Chunk 5.6d — command capability pill badge & CM6 frontmatter lints/quick-fixes', () => {
	it('classifies command capability badges across participating blocks, invalid modes, and 0-InsertBlock templates while hiding all pills on RhizomeDoNotIndex: true', () => {
		const cfg = { rhizomeFolder: 'Rhizome', configDir: '.obsidian' };

		// Mixed companion template (block 0 = CreateBlock, block 1 = InsertBlock) with RhizomeCommand: create
		const mixedCreateDoc = [
			'---',
			'RhizomeCommand: create',
			'---',
			'```rhizome',
			'{% target "Notes/Sub" %}',
			'```',
			'```rhizome',
			'Inserted link',
			'```',
		].join('\n');
		const mixedCreateEntries = resolveDocumentCodeBlockCapabilities(
			'template',
			mixedCreateDoc,
			cfg,
			undefined,
			'Rhizome/templates/Sprint/Kickoff.md',
		);
		expect(mixedCreateEntries).toHaveLength(2);
		const block0Cmd = mixedCreateEntries[0]!.badges.find((b) => b.icon === 'command');
		const block1Cmd = mixedCreateEntries[1]!.badges.find((b) => b.icon === 'command');
		expect(block0Cmd).toBeDefined();
		expect(block0Cmd?.color).toBe('success');
		expect(block0Cmd?.tooltip).toContain('Create new note from template: Sprint/Kickoff');
		// Non-target block in mixed template is skipped by Create new note from template!
		expect(block1Cmd).toBeUndefined();

		// Target-only template with RhizomeCommand: insert -> warning on all blocks
		const targetOnlyInsertDoc = [
			'---',
			'RhizomeCommand: insert',
			'---',
			'```rhizome',
			'{% target "Notes/One" %}',
			'```',
			'```rhizome',
			'{% target "Notes/Two" %}',
			'```',
		].join('\n');
		const warnEntries = resolveDocumentCodeBlockCapabilities(
			'template',
			targetOnlyInsertDoc,
			cfg,
			undefined,
			'Rhizome/templates/Scaffolder.md',
		);
		expect(warnEntries).toHaveLength(2);
		for (const entry of warnEntries) {
			const cmdBadge = entry.badges.find((b) => b.icon === 'command');
			expect(cmdBadge?.color).toBe('warning');
		}

		// Direct classifyDocumentCodeBlockCapabilities with invalid mode -> warning on all blocks
		const invalidBadges = classifyDocumentCodeBlockCapabilities('template', [false], {
			modes: [],
			hasInvalidMode: true,
			displayPath: 'Daily',
		});
		expect(invalidBadges[0]?.find((b) => b.icon === 'command')?.color).toBe('warning');

		// RhizomeDoNotIndex: true hides all capability badges
		const optedOutDoc = [
			'---',
			'RhizomeDoNotIndex: true',
			'RhizomeCommand: create',
			'---',
			'```rhizome',
			'Body',
			'```',
		].join('\n');
		expect(
			resolveDocumentCodeBlockCapabilities(
				'template',
				optedOutDoc,
				cfg,
				undefined,
				'Rhizome/templates/Hidden.md',
			),
		).toEqual([]);
	});

	it('emits CM6 frontmatter warnings and 1-click single-edit-distance quick-fixes for RhizomeCommand typos, 0-InsertBlock mismatches, and outside-templates placement', () => {
		const cfg = { rhizomeFolder: 'Rhizome', configDir: '.obsidian' };
		const runLint = (raw: string, hostPath: string) =>
			buildRhizomeLintDiagnostics(
				Text.of(raw.split('\n')),
				(src, fromPath) =>
					analyzeRhizomeCodeBlock(src, ENGINE_CFG, Date.now(), undefined, {
						...(fromPath !== undefined ? { fromPath } : {}),
						sourcePath: hostPath,
						folderConfig: cfg,
					}),
				'.obsidian',
				{ hostPath, folderConfig: cfg },
			);

		// 1. Typo `RhizomeCommand: [create, insret]` -> warning on `insret` with `Change to 'insert'`
		const typoDoc = [
			'---',
			'RhizomeCommand: [create, "insret"]',
			'---',
			'```rhizome',
			'Body',
			'```',
		].join('\n');
		const scanned = scanFrontmatterRhizomeCommandText(typoDoc);
		expect(scanned).not.toBeNull();
		expect(scanned?.modes).toEqual(['create']);
		expect(scanned?.hasInvalidValue).toBe(true);

		const typoDiags = runLint(typoDoc, 'Rhizome/templates/Daily.md');
		const insretDiag = typoDiags.find((d) => d.severity === 'warning');
		expect(insretDiag).toBeDefined();
		expect(typoDoc.slice(insretDiag!.from, insretDiag!.to)).toBe('"insret"');
		const fixAction = insretDiag!.actions?.find((a) => a.name === "Change to 'insert'");
		expect(fixAction).toBeDefined();

		type ChangeSpec = { from: number; to: number; insert: string };
		let dispatchedChange: ChangeSpec | null = null;
		const fakeView = {
			state: { doc: Text.of(typoDoc.split('\n')) },
			dispatch: (tr: { changes: ChangeSpec }) => {
				dispatchedChange = tr.changes;
			},
		} as unknown as EditorView;
		fixAction!.apply(fakeView, insretDiag!.from, insretDiag!.to);
		expect(dispatchedChange).toEqual({
			from: insretDiag!.from,
			to: insretDiag!.to,
			insert: '"insert"',
		});

		// 2. `RhizomeCommand: creat` (unquoted) -> `Change to 'create'` replaces with unquoted `create`
		const creatDoc = ['---', 'RhizomeCommand: creat', '---', '```rhizome', 'Body', '```'].join(
			'\n',
		);
		const creatDiags = runLint(creatDoc, 'Rhizome/templates/Daily.md');
		const creatAction = creatDiags[0]?.actions?.find((a) => a.name === "Change to 'create'");
		expect(creatAction).toBeDefined();
		let secondDispatched: ChangeSpec | null = null;
		const creatView = {
			state: { doc: Text.of(creatDoc.split('\n')) },
			dispatch: (tr: { changes: ChangeSpec }) => {
				secondDispatched = tr.changes;
			},
		} as unknown as EditorView;
		creatAction!.apply(creatView, creatDiags[0]!.from, creatDiags[0]!.to);
		expect((secondDispatched as ChangeSpec | null)?.insert).toBe('create');

		// 3. `RhizomeCommand: insert` on a template with 0 InsertBlocks -> non-blocking warning
		const zeroInsertDoc = [
			'---',
			'RhizomeCommand: insert',
			'---',
			'```rhizome',
			'{% target "Notes/OnlyTarget" %}',
			'```',
		].join('\n');
		const zeroInsertDiags = runLint(zeroInsertDoc, 'Rhizome/templates/OnlyTarget.md');
		expect(zeroInsertDiags.some((d) => d.severity === 'warning')).toBe(true);

		// 4. `RhizomeCommand` outside `<rhizomeFolder>/templates/**` -> exact spec warning
		const outsideDoc = ['---', 'RhizomeCommand: create', '---', 'Normal note'].join('\n');
		const outsideDiags = runLint(outsideDoc, 'Notes/Regular.md');
		expect(
			outsideDiags.some(
				(d) =>
					d.severity === 'warning' &&
					d.message ===
						'RhizomeCommand only registers Command Palette commands for templates in "Rhizome/templates".',
			),
		).toBe(true);
	});

	it('mounts CM6 opening-fence capability pills on templates inside rhizomeFolder even when isIgnoredHostFile marks rhizomeFolder as index-ignored', () => {
		const tplFile = createFakeTFile('Rhizome/templates/LintTpl.md');
		const app = createMockApp({ files: [tplFile], markdownFiles: [tplFile] }) as App;
		const logger = { log: vi.fn() };
		const isIgnored = (f: TFile) => f.path.startsWith('Rhizome/');
		const backlinkIndex = new BacklinkIndex(app, isIgnored, logger);
		const docCache = new NormalizedDocumentCache(app, logger, undefined, isIgnored);
		const ext = createRhizomeEditorExtension(
			app,
			logger,
			backlinkIndex,
			docCache,
			undefined,
			() => Promise.resolve(),
			isIgnored,
			undefined,
			undefined,
			() => ({ rhizomeFolder: 'Rhizome', configDir: '.obsidian' }),
			{
				isIgnoredHostFile: (p) => p.startsWith('Rhizome/'),
			},
		);

		const docText = ['---', 'RhizomeCommand: insret', '---', '```rhizome', 'Body', '```'].join(
			'\n',
		);
		const state = EditorState.create({
			doc: docText,
			extensions: [
				editorInfoField.init(() => ({ file: tplFile }) as unknown as MarkdownView),
				ext,
			],
		});
		const fakeView = {
			state,
			visibleRanges: [{ from: 0, to: state.doc.length }],
		} as unknown as EditorView;

		// Find the ViewPlugin with `decorations` producing CodeBlockCapabilityFenceWidget
		interface PluginLike {
			readonly create?: (v: EditorView) => { readonly decorations?: DecorationSet };
		}
		const extList = (ext as readonly unknown[]).flat(4);
		let foundCapWidgetCount = 0;
		for (const item of extList) {
			if (
				item !== null &&
				typeof item === 'object' &&
				!('init' in item) &&
				typeof (item as PluginLike).create === 'function'
			) {
				const inst = (item as PluginLike).create!(fakeView);
				if (inst.decorations && typeof inst.decorations.between === 'function') {
					inst.decorations.between(0, state.doc.length, (_from, _to, val) => {
						const w = (val.spec as { widget?: { badges?: unknown[] } }).widget;
						if (w && Array.isArray(w.badges)) {
							foundCapWidgetCount += w.badges.length;
						}
					});
				}
			}
		}
		expect(foundCapWidgetCount).toBeGreaterThan(0);
	});
});

describe('Chunk 5.6d — Post-review regression suite', () => {
	it('Finding #1 & #4: register() defers full-vault scan out of synchronous onload, does not prune templateCommandIds on early metadataCache resolved before waitForVaultReady, and skips O(N) scans on unrelated metadata changes', async () => {
		const app = createMockApp() as App;
		let filesReady = false;
		const dailyFile = createFakeTFile('Rhizome/templates/Daily.md');
		const unrelatedNote = createFakeTFile('Notes/Journal.md');
		const getMarkdownFilesSpy = vi.fn(() => (filesReady ? [dailyFile, unrelatedNote] : []));
		app.vault.getMarkdownFiles = getMarkdownFilesSpy;
		app.vault.getFolderByPath = (p: string) =>
			filesReady && p === 'Rhizome/templates'
				? ({ path: p } as ReturnType<typeof app.vault.getFolderByPath>)
				: null;
		app.metadataCache.getFileCache = (f: TFile) =>
			f.path === dailyFile.path ? { frontmatter: { RhizomeCommand: 'create' } } : {};

		const handlers = new Map<string, (...args: unknown[]) => void>();
		app.metadataCache.on = ((name: string, cb: (...args: unknown[]) => void) => {
			handlers.set(name, cb);
			return { name, cb };
		}) as unknown as typeof app.metadataCache.on;

		let resolveVaultReady!: () => void;
		const vaultReadyPromise = new Promise<void>((resolve) => {
			resolveVaultReady = resolve;
		});

		const commandsById = new Map<string, Command>();
		const plugin = {
			app,
			manifest: createMockManifest(),
			isUnloaded: false,
			settings: {
				...DEFAULT_SETTINGS,
				rhizomeFolder: 'Rhizome',
				templateCommandIds: { Daily: 'ab12cd34', DeletedOffline: '99887766' },
			},
			loggerAdapter: { log: vi.fn() },
			getTemplateFolderConfig: () => ({ rhizomeFolder: 'Rhizome', configDir: '.obsidian' }),
			saveSettings: vi.fn(async () => {}),
			addCommand: (cmd: Command) => {
				commandsById.set(cmd.id, cmd);
				return cmd;
			},
			removeCommand: (id: string) => {
				commandsById.delete(id);
			},
			register: vi.fn(),
			registerEvent: vi.fn(),
			waitForVaultReady: () => vaultReadyPromise,
		} as unknown as RhizomePlugin;

		const registrar = new TemplateCommandRegistrar(plugin);
		registrar.register();

		// Finding #4: register() must not perform a synchronous full-vault scan during onload
		expect(getMarkdownFilesSpy).not.toHaveBeenCalled();

		// Finding #1: metadataCache 'resolved' firing before vault files are visible must NOT prune persisted IDs
		handlers.get('resolved')?.();
		expect(plugin.settings.templateCommandIds['Daily']).toBe('ab12cd34');
		expect(plugin.settings.templateCommandIds['DeletedOffline']).toBe('99887766');

		// Once vault becomes ready with templatesFolder present, Daily is preserved and DeletedOffline is pruned
		filesReady = true;
		resolveVaultReady();
		await vaultReadyPromise;
		await Promise.resolve();
		expect(plugin.settings.templateCommandIds).toEqual({ Daily: 'ab12cd34' });
		expect(commandsById.has('template:create:ab12cd34')).toBe(true);

		// Finding #4: editing an ordinary note outside templates/ without RhizomeCommand must return in O(1) without getMarkdownFiles()
		getMarkdownFilesSpy.mockClear();
		registrar.handleMetadataChanged(unrelatedNote, { frontmatter: { status: 'done' } });
		expect(getMarkdownFilesSpy).not.toHaveBeenCalled();
	});

	it('Finding #2 & #3: Object.prototype keys (toString, valueOf) never leak into stableIds and folder renames do not clobber sibling <folder>.md templates', () => {
		const cfg = { rhizomeFolder: 'Rhizome', configDir: '.obsidian' };

		// Finding #2: toString.md and valueOf.md mint real 8-char [a-z0-9] IDs and never copy Object.prototype functions on rename
		const plan = planTemplateCommandReconciliation({
			files: [
				{
					filePath: 'Rhizome/templates/toString.md',
					frontmatter: { RhizomeCommand: 'create' },
				},
				{
					filePath: 'Rhizome/templates/valueOf.md',
					frontmatter: { RhizomeCommand: 'insert' },
				},
			],
			currentCommandIds: {},
			activeRegisteredById: new Map(),
			folderConfig: cfg,
			pruneMissingFiles: true,
		});
		const idEntries = new Map(Object.entries(plan.nextCommandIds));
		expect(idEntries.get('toString')).toMatch(/^[a-z0-9]{8}$/);
		expect(idEntries.get('valueOf')).toMatch(/^[a-z0-9]{8}$/);
		for (const cmd of plan.desiredCommands) {
			expect(cmd.id).toMatch(/^template:(?:create|insert):[a-z0-9]{8}$/);
		}

		const unindexedToStringRename = migrateTemplateCommandIdsOnRename(
			{ Daily: '11223344' },
			'Rhizome/templates/toString.md',
			'Rhizome/templates/Renamed.md',
			cfg,
		);
		expect(unindexedToStringRename.changed).toBe(false);
		expect(unindexedToStringRename.nextCommandIds).toEqual({ Daily: '11223344' });

		// Finding #3: Renaming folder `Rhizome/templates/Daily` -> `Rhizome/templates/Journal` preserves sibling `Daily.md`!
		const siblingFolderRename = migrateTemplateCommandIdsOnRename(
			{
				Daily: '11111111',
				'Daily/Morning': '22222222',
			},
			'Rhizome/templates/Daily',
			'Rhizome/templates/Journal',
			cfg,
		);
		expect(siblingFolderRename.nextCommandIds).toEqual({
			Daily: '11111111',
			'Journal/Morning': '22222222',
		});
	});

	it('Finding #5 & #6: Raw YAML frontmatter scanner matches MetadataCache across indentless block lists, multi-line/trailing-comma/commented flow lists, and next-line scalars without splitting body lines', () => {
		// Indentless block list (`- create` at column 0)
		const indentlessDoc = [
			'---',
			'RhizomeCommand:',
			'- create',
			'- insert',
			'---',
			'```rhizome',
			'Body',
			'```',
		].join('\n');
		const indentlessScanned = scanFrontmatterRhizomeCommandText(indentlessDoc);
		expect(indentlessScanned?.modes).toEqual(['create', 'insert']);
		expect(indentlessScanned?.hasInvalidValue).toBe(false);

		// Multi-line flow sequence with inline `#` comment, comma inside comment, trailing comma, and col-0 `]`
		const multiFlowDoc = [
			'---',
			'RhizomeCommand: [',
			'  create, # keep, do not split comment comma',
			'  "insert",',
			']',
			'---',
			'```rhizome',
			'Body',
			'```',
		].join('\n');
		const multiFlowScanned = scanFrontmatterRhizomeCommandText(multiFlowDoc);
		expect(multiFlowScanned?.modes).toEqual(['create', 'insert']);
		expect(multiFlowScanned?.hasInvalidValue).toBe(false);

		// Next-line indented scalar and flow sequence
		const nextLineScalar = ['---', 'RhizomeCommand:', '  create', '---', 'Body'].join('\n');
		expect(scanFrontmatterRhizomeCommandText(nextLineScalar)?.modes).toEqual(['create']);
		expect(scanFrontmatterRhizomeCommandText(nextLineScalar)?.hasInvalidValue).toBe(false);

		const nextLineFlow = ['---', 'RhizomeCommand:', '  [insert, create]', '---', 'Body'].join(
			'\n',
		);
		expect(scanFrontmatterRhizomeCommandText(nextLineFlow)?.modes).toEqual([
			'create',
			'insert',
		]);
		expect(scanFrontmatterRhizomeCommandText(nextLineFlow)?.hasInvalidValue).toBe(false);

		// Document without YAML frontmatter mentioning RhizomeCommand in body prose returns null quickly
		const hugeBodyWithoutFm = `Heading\n${'RhizomeCommand: create\n'.repeat(500)}`;
		expect(scanFrontmatterRhizomeCommandText(hugeBodyWithoutFm)).toBeNull();
	});

	it('Finding #7: Single lint pass snapshots open workspace editors at most once across multiple blocks and transitive partials', () => {
		const p1 = createFakeTFile('Rhizome/partials/a.md');
		const p2 = createFakeTFile('Rhizome/partials/b.md');
		const tpl = createFakeTFile('Rhizome/templates/Multi.md');
		const app = createMockApp({ files: [p1, p2, tpl], markdownFiles: [p1, p2, tpl] }) as App;
		const getLeavesOfTypeSpy = vi.fn(() => []);
		app.workspace.getLeavesOfType = getLeavesOfTypeSpy;

		const store = new AuthoringCapabilityStore(
			app,
			() => ({ rhizomeFolder: 'Rhizome', configDir: '.obsidian' }),
			() => {},
		);
		store.ingestChangedFile(p1, '```rhizome\n{% render "b" %}\n```');
		store.ingestChangedFile(p2, '```rhizome\n{% target "Notes/Sub" %}\n```');

		const reader = store.createPerPassPartialReader();
		const rawDoc = [
			'---',
			'RhizomeCommand: insert',
			'---',
			'```rhizome',
			'{% render "a" %}',
			'```',
			'```rhizome',
			'{% render "a" %}',
			'```',
		].join('\n');

		buildRhizomeLintDiagnostics(
			Text.of(rawDoc.split('\n')),
			(src, fromPath) =>
				analyzeRhizomeCodeBlock(src, ENGINE_CFG, Date.now(), undefined, {
					...(fromPath !== undefined ? { fromPath } : {}),
					sourcePath: tpl.path,
					folderConfig: { rhizomeFolder: 'Rhizome', configDir: '.obsidian' },
				}),
			'.obsidian',
			{
				hostPath: tpl.path,
				folderConfig: { rhizomeFolder: 'Rhizome', configDir: '.obsidian' },
				readPartialOrLayoutSync: reader,
			},
		);
		expect(getLeavesOfTypeSpy).toHaveBeenCalledTimes(1);
	});
});
