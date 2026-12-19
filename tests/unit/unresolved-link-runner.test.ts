import type {
	App,
	Command,
	Editor,
	MarkdownFileInfo,
	PluginManifest,
	TFile as ObsidianTFile,
} from 'obsidian';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import { classifyInternalLinkTarget } from '../../src/core/templates';
import { triggerNewNoteFromUnresolvedLink } from '../../src/adapters/unresolved-link-runner';
import { resolveAndVerifyUnresolvedLinkTarget } from '../../src/adapters/vault-target-tree';
import RhizomePlugin from '../../src/main';
import {
	discoverExecutableTemplates,
	TemplatePickerModal,
} from '../../src/ui/template-picker-modal';
import {
	createMockApp,
	createMockManifest,
	MarkdownView,
	MockEditor,
	noticeMessages,
	openedModals,
	TFile,
	TFolder,
} from '../support/mock-obsidian-app';

function makeFile(path: string): ObsidianTFile {
	const slash = path.lastIndexOf('/');
	const name = slash === -1 ? path : path.slice(slash + 1);
	const dot = name.lastIndexOf('.');
	const f = new TFile();
	f.path = path;
	f.name = name;
	f.basename = dot === -1 ? name : name.slice(0, dot);
	f.extension = dot === -1 ? '' : name.slice(dot + 1);
	f.parent = { path: slash === -1 ? '' : path.slice(0, slash) };
	f.stat = {
		ctime: Date.UTC(2026, 11, 10, 10, 0, 0),
		mtime: Date.UTC(2026, 11, 11, 12, 0, 0),
		size: 100,
	};
	return f as unknown as ObsidianTFile;
}

function makeNoteTarget(raw: string, sourcePath = '') {
	const classified = classifyInternalLinkTarget(raw, { sourcePath });
	if (classified.kind !== 'note') {
		throw new Error(`Expected note target for "${raw}", received ${classified.kind}`);
	}
	return classified;
}

async function createUnresolvedHarness(activePath = 'Projects/Hub.md') {
	const files: ObsidianTFile[] = [];
	const folderSet = new Set<string>();
	const contents = new Map<string, string>();
	const frontmatters = new Map<string, Record<string, unknown>>();
	const fileCaches = new Map<string, Record<string, unknown>>();
	const openedTabs: Array<{ path: string; active: boolean; subpath?: string }> = [];
	const openLinkCalls: Array<{ linktext: string; sourcePath: string; newLeaf: unknown }> = [];

	const rawApp = createMockApp({
		files,
		markdownFiles: files,
		fileCache: fileCaches,
	}) as {
		vault: Record<string, unknown>;
		workspace: Record<string, unknown>;
		metadataCache: Record<string, unknown>;
		fileManager?: Record<string, unknown>;
		commands?: {
			commands: Record<
				string,
				{
					id: string;
					name: string;
					editorCheckCallback?: (
						checking: boolean,
						ed: Editor,
						ctx: unknown,
					) => boolean | void;
				}
			>;
		};
	};

	const addFolder = (folderPath: string): void => {
		const parts = folderPath
			.replace(/^\/+|\/+$/g, '')
			.split('/')
			.filter(Boolean);
		let acc = '';
		for (const p of parts) {
			acc = acc ? `${acc}/${p}` : p;
			folderSet.add(acc);
		}
	};

	const putFile = (
		path: string,
		body = '',
		cache: Record<string, unknown> = {},
	): ObsidianTFile => {
		const existing = files.find((x) => x.path === path);
		const tf = existing ?? makeFile(path);
		if (!existing) files.push(tf);
		contents.set(path, body);
		fileCaches.set(path, cache);
		if (cache.frontmatter && typeof cache.frontmatter === 'object') {
			frontmatters.set(path, { ...(cache.frontmatter as Record<string, unknown>) });
		}
		const slash = path.lastIndexOf('/');
		if (slash > 0) addFolder(path.slice(0, slash));
		return tf;
	};

	rawApp.vault['read'] = async (f: ObsidianTFile) => contents.get(f.path) ?? '';
	rawApp.vault['cachedRead'] = async (f: ObsidianTFile) => contents.get(f.path) ?? '';
	rawApp.vault['getAllFolders'] = (includeRoot?: boolean) => {
		const list = [...folderSet].map((p) => {
			const fld = new TFolder();
			fld.path = p;
			fld.name = p.slice(p.lastIndexOf('/') + 1);
			return fld;
		});
		if (includeRoot) {
			const root = new TFolder();
			root.path = '';
			root.name = '';
			return [root, ...list];
		}
		return list;
	};
	rawApp.vault['getAllLoadedFiles'] = () => [
		...files,
		...[...folderSet].map((p) => {
			const fld = new TFolder();
			fld.path = p;
			fld.name = p.slice(p.lastIndexOf('/') + 1);
			return fld;
		}),
	];
	rawApp.vault['getAbstractFileByPath'] = (p: string) => {
		const f = files.find((x) => x.path === p);
		if (f) return f;
		if (folderSet.has(p)) {
			const fld = new TFolder();
			fld.path = p;
			fld.name = p.slice(p.lastIndexOf('/') + 1);
			return fld;
		}
		return null;
	};
	rawApp.vault['createFolder'] = async (p: string) => {
		addFolder(p);
		const fld = new TFolder();
		fld.path = p;
		return fld;
	};
	rawApp.vault['create'] = async (p: string, data: string) => putFile(p, data, {});

	rawApp.metadataCache['getFirstLinkpathDest'] = (linkpath: string) => {
		const clean = linkpath.replace(/^\/+/, '');
		const withMd = clean.toLowerCase().endsWith('.md') ? clean : `${clean}.md`;
		return (
			files.find(
				(f) =>
					f.path.toLowerCase() === withMd.toLowerCase() ||
					(!clean.includes('/') && f.name.toLowerCase() === withMd.toLowerCase()),
			) ?? null
		);
	};

	rawApp.fileManager = {
		getNewFileParent: () => ({ path: '' }),
		processFrontMatter: async (
			file: ObsidianTFile,
			fn: (fm: Record<string, unknown>) => void,
		): Promise<void> => {
			const fm = frontmatters.get(file.path) ?? {};
			fn(fm);
			frontmatters.set(file.path, fm);
			fileCaches.set(file.path, { ...(fileCaches.get(file.path) ?? {}), frontmatter: fm });
		},
	};

	const sourceFile = putFile(activePath, 'Initial [[Missing Note]] body', {
		frontmatter: { owner: 'Ada' },
	});
	const sourceView = new MarkdownView();
	sourceView.file = sourceFile;
	let currentActiveLeaf: {
		view: MarkdownView;
		openFile: (
			file: ObsidianTFile,
			state?: { active?: boolean; eState?: { subpath?: string } },
		) => Promise<void>;
	} = {
		view: sourceView,
		openFile: async (file) => {
			sourceView.file = file;
		},
	};
	sourceView.leaf = currentActiveLeaf;

	const openLeaves = [currentActiveLeaf];
	rawApp.workspace['getActiveFile'] = () => currentActiveLeaf.view.file;
	rawApp.workspace['getMostRecentLeaf'] = () => currentActiveLeaf;
	rawApp.workspace['setActiveLeaf'] = (leaf: typeof currentActiveLeaf) => {
		currentActiveLeaf = leaf;
	};
	rawApp.workspace['getLeavesOfType'] = (type: string) => (type === 'markdown' ? openLeaves : []);
	rawApp.workspace['openLinkText'] = async (
		linktext: string,
		sourcePath: string,
		newLeaf: unknown,
	) => {
		openLinkCalls.push({ linktext, sourcePath, newLeaf });
	};
	rawApp.workspace['getLeaf'] = () => {
		const v = new MarkdownView();
		const createdLeaf: typeof currentActiveLeaf = {
			view: v,
			openFile: async (file, state) => {
				v.file = file;
				openedTabs.push({
					path: file.path,
					active: state?.active === true,
					...(state?.eState?.subpath !== undefined
						? { subpath: state.eState.subpath }
						: {}),
				});
				if (state?.active === true) {
					currentActiveLeaf = createdLeaf;
				}
			},
		};
		v.leaf = createdLeaf;
		openLeaves.push(createdLeaf);
		currentActiveLeaf = createdLeaf;
		return createdLeaf;
	};

	const registeredCommands: Record<string, Command> = {};
	const baseApp = rawApp as unknown as App;
	const plugin = new RhizomePlugin(baseApp, createMockManifest() as PluginManifest);
	const origAddCommand = plugin.addCommand.bind(plugin);
	plugin.addCommand = (cmd) => {
		registeredCommands[cmd.id] = cmd;
		return origAddCommand(cmd);
	};
	await plugin.onload();

	return {
		app: baseApp,
		rawApp,
		plugin,
		sourceFile,
		sourceView,
		getActiveFilePath: () => currentActiveLeaf.view.file?.path ?? null,
		files,
		folderSet,
		contents,
		frontmatters,
		openedTabs,
		openLinkCalls,
		registeredCommands,
		addFolder,
		putFile,
	};
}

describe('unresolved-link-runner & target verification', () => {
	beforeEach(() => {
		openedModals.length = 0;
		noticeMessages.length = 0;
	});

	it('resolves bare vs path-qualified targets, canonicalizes case-insensitive folders, and detects obstructions without " 1" suffixes', async () => {
		const h = await createUnresolvedHarness('Projects/Hub.md');
		h.addFolder('Areas/DeepCase');
		h.putFile('Projects/BlockerFile.md', 'file blocking folder');
		h.addFolder('Projects/FolderCollision.md');

		// Bare link joins FolderLadder.default (`Projects`)
		expect(
			resolveAndVerifyUnresolvedLinkTarget(h.app, {
				resolvedLinkpath: 'Fresh Idea',
				isPathQualified: false,
				defaultFolder: 'Projects',
				configDir: h.app.vault.configDir,
				rhizomeFolder: h.plugin.settings.rhizomeFolder,
			}),
		).toEqual({
			kind: 'create',
			targetPath: 'Projects/Fresh Idea.md',
			parentFolder: 'Projects',
		});

		// Case-insensitive existing ancestor canonicalization (`areas/deepcase/Sub/Note`)
		expect(
			resolveAndVerifyUnresolvedLinkTarget(h.app, {
				resolvedLinkpath: 'areas/deepcase/Sub/Note',
				isPathQualified: true,
				defaultFolder: 'Projects',
				configDir: h.app.vault.configDir,
				rhizomeFolder: h.plugin.settings.rhizomeFolder,
			}),
		).toEqual({
			kind: 'create',
			targetPath: 'Areas/DeepCase/Sub/Note.md',
			parentFolder: 'Areas/DeepCase/Sub',
		});

		// Existing note opens without suffixing `" 1"`
		expect(
			resolveAndVerifyUnresolvedLinkTarget(h.app, {
				resolvedLinkpath: 'projects/blockerfile',
				isPathQualified: true,
				defaultFolder: '',
				configDir: h.app.vault.configDir,
				rhizomeFolder: h.plugin.settings.rhizomeFolder,
			}),
		).toEqual({
			kind: 'openExistingNote',
			existingPath: 'Projects/BlockerFile.md',
		});

		// Ancestor TFile obstruction
		expect(
			resolveAndVerifyUnresolvedLinkTarget(h.app, {
				resolvedLinkpath: 'Projects/BlockerFile.md/Child',
				isPathQualified: true,
				defaultFolder: '',
				configDir: h.app.vault.configDir,
				rhizomeFolder: h.plugin.settings.rhizomeFolder,
			}),
		).toMatchObject({
			kind: 'obstructed',
			reason: 'ancestor_file',
			obstructingPath: 'Projects/BlockerFile.md',
		});

		// Leaf TFolder obstruction (`Projects/FolderCollision.md`)
		expect(
			resolveAndVerifyUnresolvedLinkTarget(h.app, {
				resolvedLinkpath: 'Projects/FolderCollision',
				isPathQualified: true,
				defaultFolder: '',
				configDir: h.app.vault.configDir,
				rhizomeFolder: h.plugin.settings.rhizomeFolder,
			}),
		).toMatchObject({
			kind: 'obstructed',
			reason: 'leaf_folder',
			obstructingPath: 'Projects/FolderCollision.md',
		});
	});

	it('filters TemplatePicker discovery with singleNoteOnly to 0-Create or 1-Create+0-Insert templates', async () => {
		const h = await createUnresolvedHarness();
		h.putFile(
			'◊Rhizome/templates/InsertSingle.md',
			'```rhizome\nHello {{ this.file.basename }}\n```',
		);
		h.putFile(
			'◊Rhizome/templates/InsertMulti.md',
			'```rhizome\nPart 1\n```\n\n```rhizome\nPart 2\n```',
		);
		h.putFile(
			'◊Rhizome/templates/CreateSingle.md',
			'```rhizome\n{% target "Other/Path" %}\nBody\n```',
		);
		h.putFile(
			'◊Rhizome/templates/CreateTwo.md',
			'```rhizome\n{% target "A" %}\n```\n\n```rhizome\n{% target "B" %}\n```',
		);
		h.putFile(
			'◊Rhizome/templates/MixedPack.md',
			'```rhizome\n{% target "Companion" %}\n```\n\n```rhizome\nInserted\n```',
		);

		const items = await discoverExecutableTemplates(h.app, h.plugin.getTemplateFolderConfig(), {
			singleNoteOnly: true,
		});
		expect(items.map((i) => i.displayPath)).toEqual([
			'CreateSingle',
			'InsertMulti',
			'InsertSingle',
		]);
	});

	it('delegates clicks transparently to openLinkText when zero eligible templates exist, while command/menu show an explanatory Notice', async () => {
		const h = await createUnresolvedHarness('Projects/Hub.md');

		const clickRes = await triggerNewNoteFromUnresolvedLink(h.plugin, {
			sourceFile: h.sourceFile,
			target: makeNoteTarget('Missing/Note#Intro'),
			invocation: 'click',
			newLeaf: 'tab',
		});
		expect(clickRes).toEqual({ kind: 'delegatedToObsidian' });
		expect(h.openLinkCalls).toEqual([
			{ linktext: 'Missing/Note#Intro', sourcePath: 'Projects/Hub.md', newLeaf: 'tab' },
		]);
		expect(noticeMessages).toEqual([]);

		// Only a multi-note template exists -> click still delegates transparently, command explains why
		h.putFile(
			'◊Rhizome/templates/MultiOnly.md',
			'```rhizome\n{% target "A" %}\n```\n\n```rhizome\n{% target "B" %}\n```',
		);
		const clickMultiOnly = await triggerNewNoteFromUnresolvedLink(h.plugin, {
			sourceFile: h.sourceFile,
			target: makeNoteTarget('Missing/Second'),
			invocation: 'click',
		});
		expect(clickMultiOnly).toEqual({ kind: 'delegatedToObsidian' });
		expect(noticeMessages).toEqual([]);

		const cmdRes = await triggerNewNoteFromUnresolvedLink(h.plugin, {
			sourceFile: h.sourceFile,
			target: makeNoteTarget('Missing/Second'),
			invocation: 'command',
		});
		expect(cmdRes).toEqual({ kind: 'noEligibleTemplates' });
		expect(noticeMessages.some((m) => m.includes('No single-note templates found'))).toBe(true);
	});

	it('auto-runs mapped single-CreateBlock template with locked TargetNote, @active, and staged frontmatter, and falls back to picker on ineligible mapping', async () => {
		const h = await createUnresolvedHarness('Projects/Hub.md');
		h.putFile(
			'◊Rhizome/templates/ProjectNote.md',
			[
				'```rhizome',
				'{%- target "Wrong/IgnoredTarget", mode: "if_missing" -%}',
				'{%- frontmatter @active.properties.owner as lead, "draft" as status -%}',
				'# {{ this.file.basename }}',
				'Target={{ @target }}|From={{ @active.file.path }}',
				'```',
			].join('\n'),
		);
		h.plugin.settings.templateMappings = [{ folder: 'Projects', template: 'ProjectNote' }];

		const autoRes = await triggerNewNoteFromUnresolvedLink(h.plugin, {
			sourceFile: h.sourceFile,
			target: makeNoteTarget('Roadmap#Milestones'),
			invocation: 'click',
		});
		expect(autoRes.kind).toBe('executed');
		expect(openedModals).toHaveLength(0);
		expect(h.contents.get('Projects/Roadmap.md')).toBe(
			'# Roadmap\nTarget=Projects/Roadmap.md|From=Projects/Hub.md',
		);
		expect(h.frontmatters.get('Projects/Roadmap.md')).toEqual({
			lead: 'Ada',
			status: 'draft',
		});
		// Default `background` TabMode opens background tab with subpath and keeps Hub active
		expect(h.openedTabs).toEqual([
			{ path: 'Projects/Roadmap.md', active: false, subpath: '#Milestones' },
		]);
		expect(h.getActiveFilePath()).toBe('Projects/Hub.md');

		// Mapping pointing to a multi-note template warns, preserves mapping, and falls back to picker
		h.putFile(
			'◊Rhizome/templates/MultiPack.md',
			'```rhizome\n{% target "A" %}\n```\n\n```rhizome\n{% target "B" %}\n```',
		);
		h.plugin.settings.templateMappings = [{ folder: 'Areas', template: 'MultiPack' }];

		const fallbackRes = await triggerNewNoteFromUnresolvedLink(h.plugin, {
			sourceFile: h.sourceFile,
			target: makeNoteTarget('Areas/Health/Plan'),
			invocation: 'click',
		});
		expect(fallbackRes).toEqual({ kind: 'pickerOpened', itemCount: 1 });
		expect(h.plugin.settings.templateMappings).toEqual([
			{ folder: 'Areas', template: 'MultiPack' },
		]);
		expect(noticeMessages.some((m) => m.includes('creates multiple notes'))).toBe(true);
		expect(openedModals[openedModals.length - 1]).toBeInstanceOf(TemplatePickerModal);
	});

	it('concatenates multiple InsertBlocks with \\n\\n, merges frontmatter, folds TabMode, and honors uncreated fallback folder', async () => {
		const h = await createUnresolvedHarness('Journal/Today.md');
		h.plugin.settings.newNoteDefaultFolderRung = 'fallback';
		h.plugin.settings.newNoteFallbackFolder = 'Inbox/Untriaged';

		h.putFile(
			'◊Rhizome/templates/ConcatNote.md',
			[
				'```rhizome closed',
				'{%- frontmatter "note" as kind -%}',
				'Header for {{ this.file.path }}',
				'```',
				'',
				'```rhizome active',
				'{%- frontmatter "ready" as stage -%}',
				'Body from {{ @active.file.basename }}',
				'```',
			].join('\n'),
		);

		const pickerRes = await triggerNewNoteFromUnresolvedLink(h.plugin, {
			sourceFile: h.sourceFile,
			target: makeNoteTarget('Quick Capture'),
			invocation: 'command',
		});
		expect(pickerRes).toEqual({ kind: 'pickerOpened', itemCount: 1 });
		const picker = openedModals[0];
		if (!(picker instanceof TemplatePickerModal)) {
			throw new Error('Expected TemplatePickerModal to be open');
		}
		picker.onChooseItem(picker.getItems()[0]!);

		await vi.waitFor(() => {
			expect(h.contents.has('Inbox/Untriaged/Quick Capture.md')).toBe(true);
		});
		expect(h.folderSet.has('Inbox/Untriaged')).toBe(true);
		expect(h.contents.get('Inbox/Untriaged/Quick Capture.md')).toBe(
			'Header for Inbox/Untriaged/Quick Capture.md\n\nBody from Today',
		);
		expect(h.frontmatters.get('Inbox/Untriaged/Quick Capture.md')).toEqual({
			kind: 'note',
			stage: 'ready',
		});
		// `closed` + `open` (`active`) folds to `active`
		expect(h.getActiveFilePath()).toBe('Inbox/Untriaged/Quick Capture.md');
	});

	it('gates create-note-from-unresolved-link command and populates editor-menu with chosen-template override when mapped', async () => {
		const h = await createUnresolvedHarness('Projects/Hub.md');
		h.putFile('Projects/Existing.md', 'already here');
		h.plugin.settings.templateMappings = [{ folder: 'Projects', template: 'AnyTpl' }];

		const doc =
			'Plain text [[Existing]] and ![[EmbedMissing]] and [[BrandNew]] and [Ext](https://obsidian.md)';
		const mockEditor = new MockEditor(doc);
		const fakeEditor = mockEditor as unknown as Editor;

		const cmd = h.registeredCommands['create-note-from-unresolved-link']!;
		const fileCtx = h.sourceView as unknown as MarkdownFileInfo;
		expect(cmd).toBeDefined();

		// Plain text -> unavailable
		mockEditor.setCursor({ line: 0, ch: 2 });
		expect(cmd.editorCheckCallback?.(true, fakeEditor, fileCtx)).toBe(false);

		// Resolved link [[Existing]] -> unavailable
		mockEditor.setCursor({ line: 0, ch: doc.indexOf('Existing') });
		expect(cmd.editorCheckCallback?.(true, fakeEditor, fileCtx)).toBe(false);

		// Embed ![[EmbedMissing]] -> unavailable
		mockEditor.setCursor({ line: 0, ch: doc.indexOf('EmbedMissing') });
		expect(cmd.editorCheckCallback?.(true, fakeEditor, fileCtx)).toBe(false);

		// External link -> unavailable
		mockEditor.setCursor({ line: 0, ch: doc.indexOf('Ext') });
		expect(cmd.editorCheckCallback?.(true, fakeEditor, fileCtx)).toBe(false);

		// Unresolved [[BrandNew]] -> available + populates both editor-menu items because `Projects` is mapped
		mockEditor.setCursor({ line: 0, ch: doc.indexOf('BrandNew') });
		expect(cmd.editorCheckCallback?.(true, fakeEditor, fileCtx)).toBe(true);

		const menuTitles: string[] = [];
		const fakeMenu = {
			addItem: (
				cb: (item: {
					setTitle: (t: string) => unknown;
					setIcon: () => unknown;
					onClick: () => unknown;
				}) => void,
			) => {
				const itemObj = {
					setTitle: (t: string) => {
						menuTitles.push(t);
						return itemObj;
					},
					setIcon: () => itemObj,
					onClick: () => itemObj,
				};
				cb(itemObj);
			},
		};
		(h.rawApp.workspace['trigger'] as (...args: unknown[]) => void)(
			'editor-menu',
			fakeMenu,
			fakeEditor,
			h.sourceView,
		);
		expect(menuTitles).toEqual([
			'Create new note from unresolved link',
			'Create new note from unresolved link with chosen template',
		]);

		// Active line without `[` bails out before materializing full document text
		let getValueCalls = 0;
		const fastBailEditor = {
			getLine: () => 'Plain prose line with no brackets',
			getValue: () => {
				getValueCalls++;
				return 'Plain prose line with no brackets';
			},
			getCursor: () => ({ line: 0, ch: 5 }),
			posToOffset: (pos: { ch: number }) => pos.ch,
		} as unknown as Editor;
		expect(cmd.editorCheckCallback?.(true, fastBailEditor, fileCtx)).toBe(false);
		expect(getValueCalls).toBe(0);
	});

	it('opens TemplateErrorModal with zero vault writes when a template fails preflight', async () => {
		const h = await createUnresolvedHarness('Projects/Hub.md');
		h.putFile('◊Rhizome/templates/Broken.md', '```rhizome\n{% if unclosed %}\n```');
		h.plugin.settings.templateMappings = [{ folder: 'Projects', template: 'Broken' }];

		const res = await triggerNewNoteFromUnresolvedLink(h.plugin, {
			sourceFile: h.sourceFile,
			target: makeNoteTarget('NeverCreated'),
			invocation: 'command',
		});
		expect(res.kind).toBe('executed');
		if (res.kind === 'executed') {
			expect(res.outcome.ok).toBe(false);
			expect(res.outcome.errorGroups.length).toBe(1);
		}
		expect(h.contents.has('Projects/NeverCreated.md')).toBe(false);
		expect(openedModals.length).toBe(1);
	});
});
