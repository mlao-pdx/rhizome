import type { App, TFile as ObsidianTFile } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import {
	compareFolderPathsNaturally,
	extractTemplateDisplayPath,
	normalizeTemplateMappingFolder,
	normalizeTemplateMappings,
	normalizeTemplateMappingTarget,
	resolveMappedTemplateForFolder,
	type TemplateFolderMapping,
	validateTemplateMappingFolder,
} from '../../src/core/templates';
import {
	buildTemplateMappingsSettingItems,
	VaultTemplateSuggest,
} from '../../src/ui/template-mappings-setting';
import { createFakeTFile } from '../helpers/obsidian-fakes';
import { MockElement } from '../support/mock-dom';
import { createMockApp, Setting, TFolder } from '../support/mock-obsidian-app';

describe('template-mapping core & Settings UI helpers', () => {
	it('sorts folder paths in natural segment-wise order with shorter ancestor prefixes first', () => {
		const unsorted = [
			'Projects/Sprint 10',
			'Projects/Sprint 2/Task 10',
			'Projects/Sprint 2',
			'Projects/Sprint 2/Task 2',
			'Projects',
			'Archive',
		];
		expect([...unsorted].sort(compareFolderPathsNaturally)).toEqual([
			'Archive',
			'Projects',
			'Projects/Sprint 2',
			'Projects/Sprint 2/Task 2',
			'Projects/Sprint 2/Task 10',
			'Projects/Sprint 10',
		]);
	});

	it('validates mapping folders and normalizes relative template identifiers safely', () => {
		expect(validateTemplateMappingFolder('Projects/2026', '◊Rhizome', '.obsidian')).toBe(
			undefined,
		);
		expect(typeof validateTemplateMappingFolder('', '◊Rhizome', '.obsidian')).toBe('string');
		expect(typeof validateTemplateMappingFolder('/', '◊Rhizome', '.obsidian')).toBe('string');
		expect(typeof validateTemplateMappingFolder('◊Rhizome', '◊Rhizome', '.obsidian')).toBe(
			'string',
		);
		expect(
			typeof validateTemplateMappingFolder('◊rhizome/templates', '◊Rhizome', '.obsidian'),
		).toBe('string');
		expect(typeof validateTemplateMappingFolder('.obsidian/sub', '◊Rhizome', '.obsidian')).toBe(
			'string',
		);

		expect(normalizeTemplateMappingFolder('  /Projects//2026/ ', '.obsidian')).toBe(
			'Projects/2026',
		);
		expect(normalizeTemplateMappingFolder('/', '.obsidian')).toBeNull();

		const cfg = { rhizomeFolder: '◊Rhizome', configDir: '.obsidian' };
		expect(normalizeTemplateMappingTarget('Daily', cfg)).toBe('Daily');
		expect(normalizeTemplateMappingTarget('Meetings/Weekly.md', cfg)).toBe('Meetings/Weekly');
		expect(normalizeTemplateMappingTarget('◊Rhizome/templates/Meetings/Weekly.MD', cfg)).toBe(
			'Meetings/Weekly',
		);

		// Regression: Unicode characters whose .toLowerCase() changes length (e.g. "İ" -> "i\u0307")
		const unicodeCfg = { rhizomeFolder: 'İnbox', configDir: '.obsidian' };
		expect(normalizeTemplateMappingTarget('İnbox/templates/Daily.md', unicodeCfg)).toBe(
			'Daily',
		);
		expect(extractTemplateDisplayPath('İnbox/templates/Sub/Daily.md', 'İnbox/templates')).toBe(
			'Sub/Daily',
		);

		for (const bad of [
			'',
			'.md',
			'../outside',
			'.hidden',
			'Sub/.secret',
			'logs/run',
			'◊Rhizome/logs/run.md',
			'◊Rhizome/partials/Card.md',
			'◊Rhizome/layouts/Base.md',
			'bad:name',
			'ctrl\x00char',
		]) {
			expect(normalizeTemplateMappingTarget(bad, cfg)).toBeNull();
		}
	});

	it('resolves longest-prefix non-root folder mappings case-insensitively and ignores rhizomeFolder/root', () => {
		const cfg = { rhizomeFolder: '◊Rhizome', configDir: '.obsidian' };
		const mappings = normalizeTemplateMappings(
			[
				{ folder: 'Projects', template: 'Project' },
				{ folder: 'Projects/2026', template: 'AnnualProject' },
				{ folder: '◊Rhizome/sub', template: 'IgnoredInsideRhizome' },
			],
			[],
			cfg,
		);

		expect(resolveMappedTemplateForFolder('', mappings, cfg)).toBeNull();
		expect(resolveMappedTemplateForFolder('/', mappings, cfg)).toBeNull();
		expect(resolveMappedTemplateForFolder('Unmapped/Sub', mappings, cfg)).toBeNull();
		expect(resolveMappedTemplateForFolder('ProjectsExtra', mappings, cfg)).toBeNull();
		expect(resolveMappedTemplateForFolder('◊Rhizome/sub/deep', mappings, cfg)).toBeNull();

		expect(resolveMappedTemplateForFolder('projects', mappings, cfg)).toEqual({
			folder: 'Projects',
			template: 'Project',
		});
		expect(resolveMappedTemplateForFolder('projects/q1', mappings, cfg)).toEqual({
			folder: 'Projects',
			template: 'Project',
		});
		expect(resolveMappedTemplateForFolder('projects/2026/q4', mappings, cfg)).toEqual({
			folder: 'Projects/2026',
			template: 'AnnualProject',
		});
	});

	it('wires VaultTemplateSuggest and buildTemplateMappingsSettingItems (add, update in place, validation errors, and remove)', async () => {
		const files: ObsidianTFile[] = [
			createFakeTFile('◊Rhizome/templates/Sprint 10.md'),
			createFakeTFile('◊Rhizome/templates/Sprint 2.md'),
			createFakeTFile('◊Rhizome/templates/NoBlocks.md'),
			createFakeTFile('◊Rhizome/templates/Excluded001.md'),
		];
		const contents = new Map<string, string>([
			['◊Rhizome/templates/Sprint 10.md', '```rhizome\nTen\n```'],
			['◊Rhizome/templates/Sprint 2.md', '```rhizome-sample\nTwo\n```'],
			['◊Rhizome/templates/NoBlocks.md', '# Prose only'],
			['◊Rhizome/templates/Excluded001.md', '```rhizome\nIgnored\n```'],
		]);
		const caches = new Map<string, Record<string, unknown>>([
			[
				'◊Rhizome/templates/Excluded001.md',
				{ frontmatter: { '◊Rhizome': { '001': 'skip' } } },
			],
		]);

		const rawApp = createMockApp({
			files,
			markdownFiles: files,
			fileCache: caches,
		}) as { vault: Record<string, unknown> };
		const templatesFolderNode = new TFolder();
		templatesFolderNode.path = '◊Rhizome/templates';
		(templatesFolderNode as unknown as { children: unknown[] }).children = [...files];
		let markdownFilesCalls = 0;
		rawApp.vault['getMarkdownFiles'] = () => {
			markdownFilesCalls += 1;
			return [...files];
		};
		rawApp.vault['getFolderByPath'] = (p: string) =>
			p === '◊Rhizome/templates' ? templatesFolderNode : null;
		rawApp.vault['cachedRead'] = async (f: ObsidianTFile) => contents.get(f.path) ?? '';
		rawApp.vault['getFileByPath'] = (p: string) => files.find((x) => x.path === p) ?? null;
		rawApp.vault['getAbstractFileByPath'] = (p: string) => {
			const f = files.find((x) => x.path === p);
			if (f) return f;
			if (p === '◊Rhizome/templates') return templatesFolderNode;
			if (p === '◊Rhizome') {
				const fld = new TFolder();
				fld.path = p;
				return fld;
			}
			return null;
		};
		rawApp.vault['getAllLoadedFiles'] = () => [...files];
		rawApp.vault['getAllFolders'] = () => [];
		const app = rawApp as unknown as App;

		const inputEl = new MockElement('input') as unknown as HTMLInputElement;
		const tplSuggest = new VaultTemplateSuggest(app, inputEl, () => '◊Rhizome');
		expect(tplSuggest.getSuggestions('')).toEqual(['NoBlocks', 'Sprint 2', 'Sprint 10']);
		expect(markdownFilesCalls).toBe(0);

		let state: readonly TemplateFolderMapping[] = [];
		const renderDefs = () =>
			buildTemplateMappingsSettingItems({
				app,
				getRhizomeFolder: () => '◊Rhizome',
				getTemplateMappings: () => state,
				onChange: async (next) => {
					state = normalizeTemplateMappings(next, [], {
						rhizomeFolder: '◊Rhizome',
						configDir: '.obsidian',
					});
				},
			});

		const hostEl = new MockElement('div') as unknown as HTMLElement;
		const addSetting = new Setting(hostEl);
		renderDefs()[0]!.render(addSetting as never, {} as never);

		expect(addSetting.texts).toHaveLength(2);
		const folderText = addSetting.texts[0]!;
		const templateText = addSetting.texts[1]!;
		const addBtn = addSetting.buttons[0]!;

		// 1. Reject template with zero codeblocks
		folderText.setValue('Projects');
		templateText.setValue('NoBlocks');
		await addBtn.clickHandler?.({} as MouseEvent);
		expect(
			addSetting.settingEl.querySelector('.rhizome-setting-validation-error')?.textContent,
		).toContain('does not contain a fenced rhizome codeblock');
		expect(state).toEqual([]);

		// 2. Add valid mapping (even for uncreated folder)
		folderText.setValue('Inbox');
		templateText.setValue('Sprint 2');
		await addBtn.clickHandler?.({} as MouseEvent);
		expect(state).toEqual([{ folder: 'Inbox', template: 'Sprint 2' }]);

		// 3. Re-adding same folder case-insensitively updates template in place
		folderText.setValue('inbox');
		templateText.setValue('Sprint 10');
		await addBtn.clickHandler?.({} as MouseEvent);
		expect(state).toEqual([{ folder: 'inbox', template: 'Sprint 10' }]);

		// 4. Removable row deletes mapping
		const rowSetting = new Setting(hostEl);
		renderDefs()[1]!.render(rowSetting as never, {} as never);
		await rowSetting.extraButtons[0]!.clickHandler?.();
		expect(state).toEqual([]);
	});
});
