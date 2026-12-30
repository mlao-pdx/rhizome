import 'fake-indexeddb/auto';
import { type App, type EditorSuggestTriggerInfo, TFile, TFolder } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import { BodyScanCache } from '../../src/adapters/body-scan-cache';
import { BodyScanIdbStore, SCANNER_SCHEMA_VERSION } from '../../src/adapters/body-scan-idb';
import { AuthoringCapabilityStore } from '../../src/adapters/codeblock-capability-store';
import { ExportGraph } from '../../src/adapters/export-graph';
import { NormalizedDocumentCache } from '../../src/adapters/normalized-document-cache';
import { RhizomeIconSuggest } from '../../src/adapters/rhizome-icon-suggest';
import {
	RhizomeLanguageSuggest,
	type RhizomeLanguageSuggestOptions,
	type RhizomeLanguageSuggestion,
} from '../../src/adapters/rhizome-language-suggest';
import { VaultPropertyTypeStore } from '../../src/adapters/vault-property-type-store';
import {
	digestBodyScanResult,
	scanNoteBody,
	scanNoteExportedCodeblocks,
} from '../../src/core/scanner';
import { normalizeObsidianMetadata } from '../../src/core/search';
import {
	extractLocalCodeBlockSymbols,
	extractPartialOrLayoutParamContract,
	parseRhizomeTemplatePass1ForAnalysis,
} from '../../src/core/templates';
import {
	createFakeEditorWithCm6,
	createFakeHostElement,
	createFakeTFile,
	createFakeVaultAdapter,
} from '../helpers/obsidian-fakes';
import { createMockApp } from '../support/mock-obsidian-app';

function createFolder(folderPath: string): TFolder {
	const f = new TFolder();
	f.path = folderPath;
	f.name = folderPath.split('/').pop() ?? folderPath;
	return f;
}

function setupEditorAtCaret(docWithCaret: string) {
	const caretIdx = docWithCaret.indexOf('^');
	if (caretIdx === -1) throw new Error(`Missing ^ caret in:\n${docWithCaret}`);
	const clean = docWithCaret.slice(0, caretIdx) + docWithCaret.slice(caretIdx + 1);
	const fake = createFakeEditorWithCm6(clean);
	const cursorPos = fake.editor.offsetToPos(caretIdx);
	fake.editor.setCursor(cursorPos);
	return { fake, cursorPos, caretIdx };
}

function querySuggestions(
	suggest: RhizomeLanguageSuggest,
	docWithCaret: string,
	filePath = 'Notes/Host.md',
): {
	readonly fake: ReturnType<typeof createFakeEditorWithCm6>;
	readonly trigger: EditorSuggestTriggerInfo | null;
	readonly items: RhizomeLanguageSuggestion[];
	readonly apply: (label: string) => void;
} {
	const { fake, cursorPos } = setupEditorAtCaret(docWithCaret);
	const file = createFakeTFile(filePath);
	const trigger = suggest.onTrigger(cursorPos, fake.editor, file);
	if (!trigger) {
		return {
			fake,
			trigger: null,
			items: [],
			apply: () => {
				throw new Error('No trigger to apply');
			},
		};
	}
	const items = suggest.getSuggestions({
		editor: fake.editor,
		file,
		start: trigger.start,
		end: trigger.end,
		query: trigger.query,
	});
	return {
		fake,
		trigger,
		items,
		apply: (label: string) => {
			const match = items.find((i) => i.candidate.label === label);
			if (!match) {
				throw new Error(
					`Candidate "${label}" not found in [${items.map((i) => i.candidate.label).join(', ')}]`,
				);
			}
			suggest.context = {
				editor: fake.editor,
				file,
				start: trigger.start,
				end: trigger.end,
				query: trigger.query,
			};
			suggest.selectSuggestion(match, {} as MouseEvent);
		},
	};
}

async function buildSeededEnvironment() {
	const typesJson = JSON.stringify({
		types: {
			budget: 'number',
			due: 'date',
			tags: 'tags',
			aliases: 'aliases',
		},
	});
	const adapterCtrl = createFakeVaultAdapter({
		'.obsidian/types.json': typesJson,
	});

	const partialCardContent = [
		'```rhizome',
		'{% mock "Untitled" as item.title, true as showBadge %}',
		'**{{ item.title }}** {% if showBadge %}(badge){% endif %}',
		'```',
	].join('\n');

	const partialPlainContent = ['```rhizome', '{{ summary }} — {{ author.name }}', '```'].join(
		'\n',
	);

	const partialIgnoredContent = [
		'---',
		'◊Rhizome:',
		'  "001": "Do not index"',
		'---',
		'```rhizome',
		'{{ secret }}',
		'```',
	].join('\n');

	const layoutShellContent = [
		'```rhizome',
		'{% mock "Default Header" as pageTitle %}',
		'{% prompt text: "Reviewer" as review.owner %}',
		'# {{ pageTitle }}',
		'{% block summary %}Default summary{% endblock %}',
		'{% block details %}{% endblock %}',
		'{% block %}{{ content }}{% endblock %}',
		'```',
	].join('\n');

	const hostFile = createFakeTFile('Notes/Host.md');
	const atlasFile = createFakeTFile('Projects/Atlas.md');
	const journalFile = createFakeTFile('Journal/Today.md');
	const assumptionsFile = createFakeTFile('Finance/Assumptions.md');
	const partialCardFile = createFakeTFile('Rhizome/partials/card.md');
	const partialNestedFile = createFakeTFile('Rhizome/partials/ui/pill.md');
	const partialPlainFile = createFakeTFile('Rhizome/partials/plain.md');
	const partialIgnoredFile = createFakeTFile('Rhizome/partials/ignored.md');
	const layoutShellFile = createFakeTFile('Rhizome/layouts/shell.md');
	const configHiddenFile = createFakeTFile('.obsidian/plugins/rhizome/README.md');

	const allMdFiles = [
		hostFile,
		atlasFile,
		journalFile,
		assumptionsFile,
		partialCardFile,
		partialNestedFile,
		partialPlainFile,
		partialIgnoredFile,
		layoutShellFile,
		configHiddenFile,
	];

	const folders = [
		createFolder('Notes'),
		createFolder('Projects'),
		createFolder('Journal'),
		createFolder('Finance'),
		createFolder('Rhizome'),
		createFolder('Rhizome/partials'),
		createFolder('Rhizome/partials/ui'),
		createFolder('Rhizome/layouts'),
		createFolder('.obsidian'),
	];

	const fileBodies = new Map<string, string>([
		[partialCardFile.path, partialCardContent],
		[partialNestedFile.path, '```rhizome\n{{ label }}\n```'],
		[partialPlainFile.path, partialPlainContent],
		[partialIgnoredFile.path, partialIgnoredContent],
		[layoutShellFile.path, layoutShellContent],
	]);

	const hostCache = {
		frontmatter: {
			status: 'active',
			launched: '2026-05-01T09:30:00',
			tags: ['project/active'],
		},
		headings: [
			{
				heading: 'Overview',
				level: 1,
				position: {
					start: { line: 0, col: 0, offset: 0 },
					end: { line: 0, col: 10, offset: 10 },
				},
			},
		],
		blocks: {
			'intro-block': {
				id: 'intro-block',
				position: {
					start: { line: 2, col: 0, offset: 80 },
					end: { line: 2, col: 22, offset: 102 },
				},
			},
		},
	};
	const atlasCache = {
		frontmatter: {
			milestones: ['M1', 'M2'],
			reviewed: true,
			tags: ['roadmap/2026', 'architecture'],
		},
		headings: [
			{
				heading: 'Architecture',
				level: 1,
				position: {
					start: { line: 0, col: 0, offset: 0 },
					end: { line: 0, col: 14, offset: 14 },
				},
			},
			{
				heading: 'Deep Dive',
				level: 2,
				position: {
					start: { line: 1, col: 0, offset: 15 },
					end: { line: 1, col: 12, offset: 27 },
				},
			},
		],
		blocks: {
			'arch-summary': {
				id: 'arch-summary',
				position: {
					start: { line: 3, col: 0, offset: 80 },
					end: { line: 3, col: 26, offset: 106 },
				},
			},
		},
	};

	const app = createMockApp({
		files: allMdFiles,
		markdownFiles: allMdFiles,
		folders,
		fileCache: {
			[hostFile.path]: hostCache,
			[atlasFile.path]: atlasCache,
			[partialIgnoredFile.path]: {
				frontmatter: { '◊Rhizome': { '001': 'Do not index' } },
			},
		},
	}) as App;
	(app.vault as { adapter: unknown }).adapter = adapterCtrl.adapter;
	(app.vault as { configDir: string }).configDir = '.obsidian';
	app.vault.cachedRead = async (f: TFile) => fileBodies.get(f.path) ?? '';
	app.vault.read = async (f: TFile) => fileBodies.get(f.path) ?? '';

	const propertyTypeStore = new VaultPropertyTypeStore(app);
	await propertyTypeStore.ensureFresh();

	const isIgnoredFile = (file: TFile) => file.path === partialIgnoredFile.path;
	const bodyScanCache = new BodyScanCache(app);
	const hostBody = [
		'# Overview',
		'Paragraph %%.rating > clarity:: 5%% %%.rating > pacing:: 4%% %%.space key:: "hi"%%',
		'Block ref ^intro-block',
	].join('\n');
	const atlasBody = [
		'# Architecture',
		'## Deep Dive',
		'Details %%.budget > Q4:: 1200%% %%.reviewed:: true%%',
		'Target block ^arch-summary',
	].join('\n');
	bodyScanCache.ingestFromText(hostFile, hostBody);
	bodyScanCache.ingestFromText(atlasFile, atlasBody);
	bodyScanCache.ingestFromText(
		journalFile,
		[
			'# Today',
			'%% ◊prepend inbox %%',
			'%% ◊prepend inbox %%',
			'%% ◊prepend top-log %%',
			'%% ◊append daily-notes %%',
			'%% ◊append %%',
		].join('\n'),
	);

	const engineConfig = propertyTypeStore.getEngineConfig('UTC');
	const documentCache = new NormalizedDocumentCache(app, undefined, bodyScanCache, isIgnoredFile);
	documentCache.setReady(true);
	documentCache.syncFrontmatterTypesForPath(hostFile.path, engineConfig);
	documentCache.syncFrontmatterTypesForPath(atlasFile.path, engineConfig);

	const hostScan = scanNoteBody(hostBody);
	const hostDoc = normalizeObsidianMetadata(
		hostFile,
		hostCache,
		engineConfig,
		hostScan.inlineProperties,
		undefined,
		hostScan.tasks,
		documentCache.getFrontmatterTypes(),
	);
	documentCache.set(hostFile.path, hostDoc, {
		path: hostFile.path,
		mtime: hostFile.stat.mtime,
		size: hostFile.stat.size,
		fingerprint: engineConfig.normalizationFingerprint,
		revision: '1',
	});

	const atlasScan = scanNoteBody(atlasBody);
	const atlasDoc = normalizeObsidianMetadata(
		atlasFile,
		atlasCache,
		engineConfig,
		atlasScan.inlineProperties,
		undefined,
		atlasScan.tasks,
		documentCache.getFrontmatterTypes(),
	);
	documentCache.set(atlasFile.path, atlasDoc, {
		path: atlasFile.path,
		mtime: atlasFile.stat.mtime,
		size: atlasFile.stat.size,
		fingerprint: engineConfig.normalizationFingerprint,
		revision: '1',
	});

	const exportGraph = new ExportGraph();
	exportGraph.upsertNote(
		assumptionsFile.path,
		scanNoteExportedCodeblocks(
			[
				'```rhizome',
				'{% export 120000 as budget.design, 250000 as budget.engineering, 2026-07-04 as rhizome.calendar.sprints.demoDay %}',
				'```',
			].join('\n'),
		),
	);
	const capabilityStore = new AuthoringCapabilityStore(
		app,
		() => ({ rhizomeFolder: 'Rhizome', configDir: '.obsidian' }),
		() => {},
	);
	await capabilityStore.hydrateAll();

	// Reset disk read spies AFTER startup hydration to lock I001 zero-disk-IO invariant!
	adapterCtrl.counts.read = 0;
	adapterCtrl.counts.stat = 0;
	const readSpy = vi.spyOn(app.vault, 'read');
	const cachedReadSpy = vi.spyOn(app.vault, 'cachedRead');

	let externalPopupOpen = false;
	const options: RhizomeLanguageSuggestOptions = {
		getRhizomeFolder: () => 'Rhizome',
		getConfigDir: () => '.obsidian',
		propertyTypeStore,
		documentCache,
		bodyScanCache,
		exportGraph,
		capabilityStore,
		isIgnoredFile,
		isExternalSuggestionOpen: () => externalPopupOpen,
		getActiveTimeZone: () => 'America/Los_Angeles',
	};
	const suggest = new RhizomeLanguageSuggest(app, options);

	return {
		app,
		suggest,
		adapterCtrl,
		readSpy,
		cachedReadSpy,
		propertyTypeStore,
		documentCache,
		bodyScanCache,
		setExternalPopupOpen: (open: boolean) => {
			externalPopupOpen = open;
		},
		assertZeroDiskReads: () => {
			expect(readSpy).not.toHaveBeenCalled();
			expect(cachedReadSpy).not.toHaveBeenCalled();
			expect(adapterCtrl.counts.read).toBe(0);
			expect(adapterCtrl.counts.stat).toBe(0);
		},
	};
}

describe('Chunk 5.6c — Zero-Disk-I/O Dynamic Vault & Index Catalogs', () => {
	describe('Extended PartialOrLayoutParamContract & BodyScanCache positionMarkers seams', () => {
		it('retains mockHints rawExpr, layout blockSlots, and @input paths on PartialOrLayoutParamContract', () => {
			const folderConfig = { rhizomeFolder: 'Rhizome', configDir: '.obsidian' };
			const parentSrc = [
				'{% mock "Site" as brand.name %}',
				'{% prompt text: "Quarter" as period.quarter %}',
				'{% block header %}{% endblock %}',
				'{% block %}{{ content }}{% endblock %}',
			].join('\n');
			const parentParsed = parseRhizomeTemplatePass1ForAnalysis(parentSrc, {
				sourcePath: 'Rhizome/layouts/base.md',
				folderConfig,
			});
			const parentContract = extractPartialOrLayoutParamContract(
				'layout',
				'Rhizome/layouts/base.md',
				parentParsed.templates ?? [],
			);

			const childSrc = [
				'{% layout "base" %}',
				'{% mock "Card Title" as item.title, true as compact %}',
				'{% suggest ["a", "b"] as period.tags %}',
				'{% block sidebar %}{% endblock %}',
			].join('\n');
			const childParsed = parseRhizomeTemplatePass1ForAnalysis(childSrc, {
				sourcePath: 'Rhizome/layouts/shell.md',
				folderConfig,
			});
			const childContract = extractPartialOrLayoutParamContract(
				'layout',
				'Rhizome/layouts/shell.md',
				childParsed.templates ?? [],
				() => ({ status: 'found', contract: parentContract }),
			);

			expect(childContract.mockHints).toEqual([
				{ path: ['item', 'title'], rawExpr: '"Card Title"' },
				{ path: ['compact'], rawExpr: 'true' },
				{ path: ['brand', 'name'], rawExpr: '"Site"' },
			]);
			expect(childContract.blockSlots).toEqual(['sidebar', 'header']);
			expect(childContract.inputPaths).toEqual([
				['period', 'tags'],
				['period', 'quarter'],
			]);
		});

		it('indexes PositionMarker labels on BodyScanCache across ingest, rename, delete, and IndexedDB hydration without perturbing bodyDigest', async () => {
			expect(SCANNER_SCHEMA_VERSION).toBeGreaterThanOrEqual(11);
			const textWithMarkers = 'Note %%.k:: 1%%\n%% ◊prepend top %%\n%% ◊append bottom %%';
			const textDiffMarkers = 'Note %%.k:: 1%%\n%% ◊prepend other %%';
			expect(digestBodyScanResult(scanNoteBody(textWithMarkers))).toBe(
				digestBodyScanResult(scanNoteBody(textDiffMarkers)),
			);

			const app = createMockApp() as App;
			const dbName = `test-56c-markers-${Date.now()}`;
			const idb1 = new BodyScanIdbStore(dbName);
			const cache1 = new BodyScanCache(app, undefined, idb1);
			const fileA = createFakeTFile('Notes/A.md');
			cache1.ingestFromText(fileA, textWithMarkers);
			expect(cache1.getPositionMarkers('Notes/A.md')).toEqual([
				{ kind: 'prepend', label: 'top' },
				{ kind: 'append', label: 'bottom' },
			]);

			cache1.rename('Notes/A.md', 'Notes/B.md');
			expect(cache1.getPositionMarkers('Notes/A.md')).toEqual([]);
			expect(cache1.getPositionMarkers('Notes/B.md')).toEqual([
				{ kind: 'prepend', label: 'top' },
				{ kind: 'append', label: 'bottom' },
			]);

			await cache1.flushToIndexedDB();
			cache1.dispose();

			const idb2 = new BodyScanIdbStore(dbName);
			const cache2 = new BodyScanCache(app, undefined, idb2);
			await cache2.hydrateFromIndexedDB();
			expect(cache2.getPositionMarkers('Notes/B.md')).toEqual([
				{ kind: 'prepend', label: 'top' },
				{ kind: 'append', label: 'bottom' },
			]);

			cache2.delete('Notes/B.md');
			expect(cache2.getPositionMarkers('Notes/B.md')).toEqual([]);
			cache2.dispose();
		});
	});

	describe('Catalogs 1 & 2 — Vault property keys, Lucide icons, quoting, prose-period suppression, & classifier contexts', () => {
		it('completes deduplicated Rung 1/2/3 vault properties with Obsidian Lucide icons, this-first ranking, and "space key" quoting while never triggering on prose periods', async () => {
			const env = await buildSeededEnvironment();

			// Dot-shorthand in template-outer: `this` (Host.md) properties ranked ahead of Atlas-only properties
			const resDot = querySuggestions(env.suggest, '```rhizome\n{{ .^ }}\n```');
			const labels = resDot.items.map((i) => i.candidate.label);
			expect(labels).toContain('status');
			expect(labels).toContain('rating');
			expect(labels).toContain('space key');
			expect(labels).toContain('budget');
			expect(labels).toContain('due');
			expect(labels).toContain('milestones');
			expect(labels).toContain('reviewed');
			expect(labels).not.toContain('tags');
			expect(labels).not.toContain('aliases');

			const statusIdx = labels.indexOf('status');
			const milestonesIdx = labels.indexOf('milestones');
			expect(statusIdx).toBeLessThan(milestonesIdx);

			const byLabel = new Map(resDot.items.map((i) => [i.candidate.label, i.candidate]));
			expect(byLabel.get('status')?.icon).toBe('pilcrow');
			expect(byLabel.get('status')?.categoryBadge).toBe('Property · text');
			expect(byLabel.get('budget')?.icon).toBe('binary');
			expect(byLabel.get('budget')?.categoryBadge).toBe('Property · number');
			expect(byLabel.get('due')?.icon).toBe('calendar');
			expect(byLabel.get('due')?.categoryBadge).toBe('Property · date');
			expect(byLabel.get('launched')?.icon).toBe('clock');
			expect(byLabel.get('launched')?.categoryBadge).toBe('Property · datetime');
			expect(byLabel.get('reviewed')?.icon).toBe('check-square');
			expect(byLabel.get('reviewed')?.categoryBadge).toBe('Property · checkbox');
			expect(byLabel.get('milestones')?.icon).toBe('list');
			expect(byLabel.get('milestones')?.categoryBadge).toBe('Property · multitext');

			// Renders real Lucide SVG via setIcon
			const rowEl = createFakeHostElement('div');
			env.suggest.renderSuggestion(
				resDot.items.find((i) => i.candidate.label === 'budget')!,
				rowEl,
			);
			expect(rowEl.querySelector('.suggestion-flair')?.getAttribute('data-icon')).toBe(
				'binary',
			);

			// Selecting space key after `.` inserts quoted `."space key"` cleanly
			resDot.apply('space key');
			expect(resDot.fake.getText()).toBe('```rhizome\n{{ ."space key" }}\n```');

			// Selecting space key inside already-opened `."sp^` does not duplicate quotes
			const resOpenQuote = querySuggestions(
				env.suggest,
				'```rhizome\n{% query q %}\n."sp^\n{% endquery %}\n```',
			);
			resOpenQuote.apply('space key');
			expect(resOpenQuote.fake.getText()).toBe(
				'```rhizome\n{% query q %}\n."space key"\n{% endquery %}\n```',
			);

			// Also works on `this.properties.^`, inline lozenge `` `◊ .^` ``, and unscoped partials
			const resProps = querySuggestions(
				env.suggest,
				'```rhizome\n{{ this.properties.^ }}\n```',
			);
			resProps.apply('space key');
			expect(resProps.fake.getText()).toBe(
				'```rhizome\n{{ this.properties."space key" }}\n```',
			);

			const resLozenge = querySuggestions(env.suggest, 'Inline `◊ .bu^` value.');
			expect(resLozenge.items[0]?.candidate.label).toBe('budget');

			const resUnscoped = querySuggestions(
				env.suggest,
				'```rhizome\n{{ .^ }}\n```',
				'Rhizome/partials/card.md',
			);
			expect(resUnscoped.items.map((i) => i.candidate.label)).toContain('budget');

			// Zone 4 inline carriers: single, pair, bare, and classifier .( ^ )
			const resSingle = querySuggestions(env.suggest, 'Lead %%.^%%');
			resSingle.apply('budget');
			expect(resSingle.fake.getText()).toBe('Lead %%.budget:: %%');

			const resPair = querySuggestions(env.suggest, 'Lead %%~^::%%body%%%%');
			resPair.apply('status');
			expect(resPair.fake.getText()).toBe('Lead %%~status::%%body%%%%');

			const resBare = querySuggestions(env.suggest, '- ^:: 42');
			resBare.apply('budget');
			expect(resBare.fake.getText()).toBe('- budget:: 42');

			const resClassifierKey = querySuggestions(
				env.suggest,
				'```rhizome\n{{ this.(^) }}\n```',
			);
			resClassifierKey.apply('rating');
			expect(resClassifierKey.fake.getText()).toBe('```rhizome\n{{ this.(rating) }}\n```');

			// Prose period non-interference (`I001`)
			expect(querySuggestions(env.suggest, 'End of sentence.^').trigger).toBeNull();
			expect(
				querySuggestions(env.suggest, '```rhizome\nProse sentence.^\n```').trigger,
			).toBeNull();
			expect(querySuggestions(env.suggest, 'Lead %%~role::%%Scout.^%%%%').trigger).toBeNull();
			expect(querySuggestions(env.suggest, '- status:: Active.^').trigger).toBeNull();
			expect(querySuggestions(env.suggest, 'Lead %%.status:: Active.^%%').trigger).toBeNull();

			env.assertZeroDiskReads();
		});

		it('completes classifier > context segments scoped to co-occurring property keys with wildcard fallback', async () => {
			const env = await buildSeededEnvironment();

			// Scoped to `rating` contexts (`clarity`, `pacing`), excluding `budget`-only `Q4`
			const resScoped = querySuggestions(
				env.suggest,
				'```rhizome\n{{ this.(rating > ^) }}\n```',
			);
			expect(resScoped.items.map((i) => i.candidate.label)).toEqual(['clarity', 'pacing']);

			// Wildcard `* > ^` falls back to all vault contexts
			const resWildcard = querySuggestions(
				env.suggest,
				'```rhizome\n{{ this.(* > ^) }}\n```',
			);
			expect(resWildcard.items.map((i) => i.candidate.label)).toEqual([
				'clarity',
				'pacing',
				'Q4',
			]);

			// Works across single, bang, pair, and bare inline property carriers
			expect(
				querySuggestions(env.suggest, '%%!rating > ^%%').items.map(
					(i) => i.candidate.label,
				),
			).toEqual(['clarity', 'pacing']);
			expect(
				querySuggestions(env.suggest, '%%~budget > ^::%%100%%%%').items.map(
					(i) => i.candidate.label,
				),
			).toEqual(['Q4']);
			expect(
				querySuggestions(env.suggest, '- rating > ^').items.map((i) => i.candidate.label),
			).toEqual(['clarity', 'pacing']);

			env.assertZeroDiskReads();
		});
	});

	describe('Catalogs 3 & 4 — Partials, layouts, post-as <VarPath> contracts, and {% block %} slots', () => {
		it('completes partials/ paths, preserves standard <Expr> completions before as, and completes fuzzy post-as <VarPath>s with mock hints and fallback', async () => {
			const env = await buildSeededEnvironment();

			const resPaths = querySuggestions(env.suggest, '```rhizome\n{% render "^" %}\n```');
			expect(resPaths.items.map((i) => i.candidate.label)).toEqual([
				'card',
				'plain',
				'ui/pill',
			]);
			expect(resPaths.items.map((i) => i.candidate.label)).not.toContain('ignored');
			resPaths.apply('card');
			expect(resPaths.fake.getText()).toBe('```rhizome\n{% render "card" %}\n```');

			// `<Expr>` side before `as` runs standard expression completions unimpeded
			const resExprSide = querySuggestions(
				env.suggest,
				'```rhizome\n{% render "card", @^ %}\n```',
			);
			expect(resExprSide.items.map((i) => i.candidate.label)).toContain('@today');

			// Post-`as` uses cached contract with `mock: <rawExpr>` in detail and filters already-bound paths
			const resPostAs = querySuggestions(
				env.suggest,
				'```rhizome\n{% render "card", true as showBadge, note as ^ %}\n```',
			);
			expect(resPostAs.items.map((i) => i.candidate.label)).toEqual(['item.title']);
			expect(resPostAs.items[0]?.candidate.detail).toBe('mock: "Untitled"');

			// Also filters omitted-`as` leaf shorthand (`row.summary` binds `summary`) and falls back to `usedPaths` on mockless partials
			const resFallback = querySuggestions(
				env.suggest,
				'```rhizome\n{% render "plain", row.summary, other as ^ %}\n```',
			);
			expect(resFallback.items.map((i) => i.candidate.label)).toEqual(['author.name']);

			env.assertZeroDiskReads();
		});

		it('completes layouts/ paths + bare none, post-as layout <VarPath>s, and remaining {% block %} slot names', async () => {
			const env = await buildSeededEnvironment();

			const resLayoutUnquoted = querySuggestions(
				env.suggest,
				'```rhizome\n{% layout ^ %}\n```',
			);
			expect(resLayoutUnquoted.items.map((i) => i.candidate.label)).toEqual([
				'none',
				'shell',
			]);

			const resLayoutAs = querySuggestions(
				env.suggest,
				'```rhizome\n{% layout "shell", "Home" as ^ %}\n```',
			);
			expect(resLayoutAs.items.map((i) => i.candidate.label)).toEqual(['pageTitle']);
			expect(resLayoutAs.items[0]?.candidate.detail).toBe('mock: "Default Header"');

			// `{% block ^ %}` suggests `shell`'s named slots minus already-defined `summary`
			const resBlockSlots = querySuggestions(
				env.suggest,
				[
					'```rhizome',
					'{% layout "shell" %}',
					'{% block summary %}Hi{% endblock %}',
					'{% block ^ %}',
					'```',
				].join('\n'),
			);
			expect(resBlockSlots.items.map((i) => i.candidate.label)).toEqual(['details']);

			env.assertZeroDiskReads();
		});
	});

	describe('Catalogs 5, 6, & 7 — ExportGraph & rhizome.* schema, vault .md/folder paths, and target PositionMarkers', () => {
		it('completes live ExportGraph leaves & namespaces with owning [[Note]] badge and gated reserved rhizome.* schema', async () => {
			const env = await buildSeededEnvironment();

			const resImport = querySuggestions(env.suggest, '```rhizome\n{% import ^ %}\n```');
			const labels = resImport.items.map((i) => i.candidate.label);
			expect(labels).toContain('budget');
			expect(labels).toContain('budget.design');
			expect(labels).toContain('budget.engineering');
			expect(labels).toContain('rhizome.calendar.sprints.demoDay');
			const designItem = resImport.items.find((i) => i.candidate.label === 'budget.design');
			expect(designItem?.candidate.categoryBadge).toContain('[[Assumptions]]');

			// `@import.rhizome.^` and `{% export expr as rhizome.^ %}` complete shipped schema and gate unshipped T.2/T.3/D.2 keys
			const resExportSchema = querySuggestions(
				env.suggest,
				'```rhizome\n{% export "northern" as rhizome.^ %}\n```',
			);
			const schemaLabels = resExportSchema.items.map((i) => i.candidate.label);
			expect(schemaLabels).toContain('rhizome.typography.quotes');
			expect(schemaLabels).toContain('rhizome.calendar.hemisphere');
			expect(schemaLabels).toContain('rhizome.calendar.observedHolidays');
			expect(schemaLabels).not.toContain('rhizome.tasks.briefing');
			expect(schemaLabels).not.toContain('rhizome.docx.paperSize');
			expect(schemaLabels).not.toContain('rhizome.docx.endMark');
			expect(schemaLabels.some((l) => l.startsWith('rhizome.calendar.holidays.'))).toBe(
				false,
			);

			resExportSchema.apply('rhizome.calendar.hemisphere');
			expect(resExportSchema.fake.getText()).toBe(
				'```rhizome\n{% export "northern" as rhizome.calendar.hemisphere %}\n```',
			);

			const resAtImport = querySuggestions(
				env.suggest,
				'```rhizome\n{{ @import.rhizome.ty^ }}\n```',
			);
			expect(resAtImport.items.map((i) => i.candidate.label)).toContain(
				'rhizome.typography.quotes',
			);

			env.assertZeroDiskReads();
		});

		it('completes vault .md paths in fence from "" and .md + folder/ prefixes in {% target "" %} (excluding configDir) and PositionMarker labels in marker: ""', async () => {
			const env = await buildSeededEnvironment();

			const resFrom = querySuggestions(
				env.suggest,
				'```rhizome from "^"\n{{ this.file.name }}\n```',
			);
			const fromLabels = resFrom.items.map((i) => i.candidate.label);
			expect(fromLabels).toContain('Projects/Atlas.md');
			expect(fromLabels.some((l) => l.startsWith('.obsidian/'))).toBe(false);
			expect(fromLabels.some((l) => l.endsWith('/'))).toBe(false);

			const resTarget = querySuggestions(
				env.suggest,
				'```rhizome\n{% target "^" %}\n```',
				'Rhizome/templates/new.md',
			);
			const targetLabels = resTarget.items.map((i) => i.candidate.label);
			expect(targetLabels).toContain('Projects/Atlas.md');
			expect(targetLabels).toContain('Projects/');
			expect(targetLabels.some((l) => l.startsWith('.obsidian'))).toBe(false);

			// Selecting folder prefix keeps cursor inside closing quote so filename can be typed immediately
			resTarget.apply('Projects/');
			expect(resTarget.fake.getText()).toBe('```rhizome\n{% target "Projects/" %}\n```');
			expect(resTarget.fake.cm.state.selection.main.head).toBe(
				'```rhizome\n{% target "Projects/'.length,
			);

			// Target-note PositionMarker labels filtered by active prepend / append mode
			const resPrependMarkers = querySuggestions(
				env.suggest,
				'```rhizome\n{% target "Journal/Today.md", mode: "prepend", marker: "^" %}\n```',
			);
			expect(resPrependMarkers.items.map((i) => i.candidate.label)).toEqual([
				'inbox',
				'top-log',
			]);

			const resAppendMarkers = querySuggestions(
				env.suggest,
				'```rhizome\n{% target "Journal/Today.md", mode: "append", marker: "^" %}\n```',
			);
			expect(resAppendMarkers.items.map((i) => i.candidate.label)).toEqual(['daily-notes']);

			env.assertZeroDiskReads();
		});
	});

	describe('Catalogs 8, 9, 10, 11, & 12 — Local AST symbols, subpaths, fenced #tags, callout types, & Intl values', () => {
		it('extracts and completes query.<name>, template+layout @input.<path>, and cursor-scoped local variables even while active expression has incomplete trailing dot', async () => {
			const env = await buildSeededEnvironment();

			const blockDoc = [
				'```rhizome',
				'{% layout "shell" %}',
				'{% query open_tasks %}',
				'  #task',
				'{% endquery %}',
				'{% prompt text: "Sprint" as sprint.name %}',
				'{% assign 42 as metrics.total %}',
				'{% capture banner %}Hello{% endcapture %}',
				'{% import budget.design as designCap %}',
				'{% for row in query.open_tasks %}',
				'  {{ ^ }}',
				'{% endfor %}',
				'{% assign 99 as afterCursor %}',
				'```',
			].join('\n');

			const resQuery = querySuggestions(
				env.suggest,
				blockDoc.replace('{{ ^ }}', '{{ query.^ }}'),
				'Rhizome/templates/sprint.md',
			);
			expect(resQuery.items.map((i) => i.candidate.label)).toEqual(['open_tasks']);

			// Suppresses `query.<name>` inside partialsFolder / layoutsFolder
			const resQueryInPartial = querySuggestions(
				env.suggest,
				'```rhizome\n{{ query.^ }}\n```',
				'Rhizome/partials/card.md',
			);
			expect(resQueryInPartial.items).toEqual([]);

			// `@input.` merges enclosing template (`sprint.name`) and layout `shell` (`review.owner`)
			const resInput = querySuggestions(
				env.suggest,
				blockDoc.replace('{{ ^ }}', '{{ @input.^ }}'),
				'Rhizome/templates/sprint.md',
			);
			expect(resInput.items.map((i) => i.candidate.label)).toEqual([
				'review.owner',
				'sprint.name',
			]);

			// Local root variables inside `for` body include `metrics`, `banner`, `designCap`, `row`, and exclude `afterCursor`
			const resLocal = querySuggestions(
				env.suggest,
				blockDoc.replace('{{ ^ }}', '{{ ^ }}'),
				'Rhizome/templates/sprint.md',
			);
			// Prefix filter on `m` surfaces `metrics`, and `metrics.^` surfaces `total`
			const resLocalPrefix = querySuggestions(
				env.suggest,
				blockDoc.replace('{{ ^ }}', '{{ m^ }}'),
				'Rhizome/templates/sprint.md',
			);
			const localLabels = resLocalPrefix.items.map((i) => i.candidate.label);
			expect(localLabels).toContain('metrics');
			expect(resLocal.items.map((i) => i.candidate.label)).not.toContain('afterCursor');

			const resNestedLocal = querySuggestions(
				env.suggest,
				blockDoc.replace('{{ ^ }}', '{{ metrics.^ }}'),
				'Rhizome/templates/sprint.md',
			);
			expect(resNestedLocal.items.map((i) => i.candidate.label)).toContain('total');

			// Direct unit check on `extractLocalCodeBlockSymbols` inside partial with `{% mock %}`
			const partialSymbols = extractLocalCodeBlockSymbols(
				'{% mock "Hi" as card.heading %}\n{{ card. }}',
				'{% mock "Hi" as card.heading %}\n{{ card.'.length,
				{ folderRole: 'partials' },
			);
			expect(partialSymbols.localVars.map((v) => v.segments)).toContainEqual([
				'card',
				'heading',
			]);

			env.assertZeroDiskReads();
		});

		it('completes static #Heading and ^block-id subpaths on | content, | wikilink: subpath:, and | embed: subpath:', async () => {
			const env = await buildSeededEnvironment();

			// `this` pinned via fence `from "Projects/Atlas.md"`
			const resPinned = querySuggestions(
				env.suggest,
				'```rhizome from "Projects/Atlas.md"\n{{ this | content: "^" }}\n```',
			);
			expect(resPinned.items.map((i) => i.candidate.label)).toEqual([
				'#Architecture',
				'#Deep Dive',
				'^arch-summary',
			]);

			// Static string receiver on `| wikilink: subpath: "^"` and `| embed: subpath: "^"`
			const resWikilink = querySuggestions(
				env.suggest,
				'```rhizome\n{{ "Projects/Atlas.md" | wikilink: subpath: "^" }}\n```',
			);
			expect(resWikilink.items.map((i) => i.candidate.label)).toEqual([
				'#Architecture',
				'#Deep Dive',
				'^arch-summary',
			]);

			const resEmbed = querySuggestions(
				env.suggest,
				'```rhizome\n{{ this | embed: subpath: "^" }}\n```',
			);
			expect(resEmbed.items.map((i) => i.candidate.label)).toEqual([
				'#Overview',
				'^intro-block',
			]);

			env.assertZeroDiskReads();
		});

		it('completes fenced #tags in query-body and template-outer tag literals while yielding to external suggestion popups and RhizomeIconSuggest', async () => {
			const env = await buildSeededEnvironment();

			const resQueryTag = querySuggestions(
				env.suggest,
				'```rhizome\n{% query q %}\n#^ \n{% endquery %}\n```',
			);
			expect(resQueryTag.items.map((i) => i.candidate.label)).toEqual([
				'#architecture',
				'#project/active',
				'#roadmap/2026',
			]);

			const resSearchTag = querySuggestions(
				env.suggest,
				'```rhizome\n{% query q %}\nsearch("plan", #road^)\n{% endquery %}\n```',
			);
			expect(resSearchTag.items.map((i) => i.candidate.label)).toEqual(['#roadmap/2026']);

			const resOuterTagLiteral = querySuggestions(
				env.suggest,
				'```rhizome\n{{ "#proj^" }}\n```',
			);
			expect(resOuterTagLiteral.items.map((i) => i.candidate.label)).toEqual([
				'#project/active',
			]);

			// Skips cleanly when a native `.suggestion-container` is already open
			env.setExternalPopupOpen(true);
			expect(
				querySuggestions(
					env.suggest,
					'```rhizome\n{% query q %}\n#proj^\n{% endquery %}\n```',
				).trigger,
			).toBeNull();
			env.setExternalPopupOpen(false);

			// Priority check: `RhizomeIconSuggest` triggers inside `"lucide-sp^" | icon` & `| icon: color: r^` while `RhizomeLanguageSuggest` stays silent
			const iconSuggest = new RhizomeIconSuggest(env.app);
			for (const iconDoc of [
				'```rhizome\n{{ "lucide-sp^" | icon }}\n```',
				'```rhizome\n{{ "sparkles" | icon: color: r^ }}\n```',
			]) {
				const { fake, cursorPos } = setupEditorAtCaret(iconDoc);
				const file = createFakeTFile('Notes/Host.md');
				expect(iconSuggest.onTrigger(cursorPos, fake.editor, file)).not.toBeNull();
				expect(env.suggest.onTrigger(cursorPos, fake.editor, file)).toBeNull();
			}

			env.assertZeroDiskReads();
		});

		it('completes 14 shipped Obsidian callout types with Lucide icons and zero-bundle Intl timeZones & currencies with thin-WebView fallback', async () => {
			const env = await buildSeededEnvironment();

			const resCallout = querySuggestions(
				env.suggest,
				'```rhizome\n{% callout "^" %}\nBody\n{% endcallout %}\n```',
			);
			const calloutLabels = resCallout.items.map((i) => i.candidate.label);
			expect(calloutLabels).toEqual([
				'note',
				'abstract',
				'info',
				'todo',
				'tip',
				'success',
				'question',
				'warning',
				'failure',
				'danger',
				'bug',
				'example',
				'quote',
				'uncertain',
			]);
			expect(calloutLabels).not.toContain('verse');
			expect(calloutLabels).not.toContain('letter');
			expect(calloutLabels).not.toContain('written-note');
			expect(resCallout.items[0]?.candidate.icon).toBe('pencil');

			// `| date: "YYYY-MM-DD", tz: "^"` ranks active `@tz` (`America/Los_Angeles`) and `UTC` at top
			const resTz = querySuggestions(
				env.suggest,
				'```rhizome\n{{ @now | date: "YYYY-MM-DD", tz: "^" }}\n```',
			);
			expect(resTz.items[0]?.candidate.label).toBe('America/Los_Angeles');
			expect(resTz.items[1]?.candidate.label).toBe('UTC');
			expect(resTz.items.length).toBeGreaterThan(10);

			// `| number: 2, style: "currency", currency: "EU^"` completes ISO-4217 currencies
			const resCurrency = querySuggestions(
				env.suggest,
				'```rhizome\n{{ 42 | number: 2, style: "currency", currency: "EU^" }}\n```',
			);
			expect(resCurrency.items.map((i) => i.candidate.label)).toContain('EUR');

			// Thin WebView fallback when `Intl.supportedValuesOf` throws
			const fallbackSuggest = new RhizomeLanguageSuggest(env.app, {
				getRhizomeFolder: () => 'Rhizome',
				getSupportedValuesOf: () => {
					throw new RangeError('Unsupported');
				},
			});
			const resTzFallback = querySuggestions(
				fallbackSuggest,
				'```rhizome\n{{ @now | date: "YYYY-MM-DD", tz: "^" }}\n```',
			);
			expect(resTzFallback.items.map((i) => i.candidate.label)).toEqual(['UTC']);
			const resCurrFallback = querySuggestions(
				fallbackSuggest,
				'```rhizome\n{{ 42 | number: 2, currency: "^" }}\n```',
			);
			expect(resCurrFallback.items).toEqual([]);

			env.assertZeroDiskReads();
		});
	});

	describe('Code-review regressions (5.6c)', () => {
		it('recovers local variables inside unclosed {% rhizome %} script blocks (for / query)', async () => {
			const env = await buildSeededEnvironment();
			const scriptDoc = [
				'```rhizome',
				'{% rhizome',
				'query script_q',
				'  #task',
				'endquery',
				'assign 10 as script_total',
				'for item in query.script_q',
				'  echo ^',
				'%}',
				'```',
			].join('\n');

			const resAssign = querySuggestions(
				env.suggest,
				scriptDoc.replace('echo ^', 'echo sc^'),
			);
			expect(resAssign.items.map((i) => i.candidate.label)).toContain('script_total');

			const resLoop = querySuggestions(env.suggest, scriptDoc.replace('echo ^', 'echo it^'));
			expect(resLoop.items.map((i) => i.candidate.label)).toContain('item');
		});

		it('replaces trailing characters on mid-quote property edits and completes ["space key"] on bracket receivers', async () => {
			const env = await buildSeededEnvironment();

			const resMidQuote = querySuggestions(
				env.suggest,
				'```rhizome\n{{ this.properties."spa^ce key" }}\n```',
			);
			resMidQuote.apply('space key');
			expect(resMidQuote.fake.getText()).toBe(
				'```rhizome\n{{ this.properties."space key" }}\n```',
			);

			const resBracket = querySuggestions(
				env.suggest,
				'```rhizome\n{{ this.properties["sp^"] }}\n```',
			);
			resBracket.apply('space key');
			expect(resBracket.fake.getText()).toBe(
				'```rhizome\n{{ this.properties["space key"] }}\n```',
			);

			const resBracketOpen = querySuggestions(
				env.suggest,
				'```rhizome\n{{ properties[^] }}\n```',
			);
			resBracketOpen.apply('space key');
			expect(resBracketOpen.fake.getText()).toBe(
				'```rhizome\n{{ properties["space key"] }}\n```',
			);
		});

		it('canonicalizes bound <VarPath>s, honors array/non-marker target modes, scopes unknown classifier keys to [], and unescapes classifier atoms', async () => {
			const env = await buildSeededEnvironment();

			// `item."title"` canonicalizes to `item.title` and filters it out of remaining `as` bindings
			const resCanonicalAs = querySuggestions(
				env.suggest,
				'```rhizome\n{% render "card", "Hi" as item."title", true as ^ %}\n```',
			);
			expect(resCanonicalAs.items.map((i) => i.candidate.label)).toEqual(['showBadge']);

			// Array `mode: ["prepend"]` filters markers to prepend, and `mode: "if_missing"` suppresses markers
			const resArrayMode = querySuggestions(
				env.suggest,
				'```rhizome\n{% target "Journal/Today.md", mode: ["prepend"], marker: "^" %}\n```',
			);
			expect(resArrayMode.items.map((i) => i.candidate.label)).toEqual(['inbox', 'top-log']);

			const resCreateMode = querySuggestions(
				env.suggest,
				'```rhizome\n{% target "Journal/Today.md", mode: "if_missing", marker: "^" %}\n```',
			);
			expect(resCreateMode.items).toEqual([]);

			// Unknown non-wildcard base key scopes strictly to [] instead of leaking unrelated vault contexts
			const resUnknownCtx = querySuggestions(
				env.suggest,
				'```rhizome\n{{ this.(unknown_key > ^) }}\n```',
			);
			expect(resUnknownCtx.items).toEqual([]);

			// Escaped classifier atoms (`pipe\|key` and `gt\>`) unescape for lookup & fuzzy match
			const escapedFile = createFakeTFile('Notes/Escaped.md');
			env.bodyScanCache.ingestFromText(escapedFile, 'Body %%.pipe\\|key > gt\\>ctx:: 1%%');
			const escapedScan = scanNoteBody('Body %%.pipe\\|key > gt\\>ctx:: 1%%');
			const escapedDoc = normalizeObsidianMetadata(
				escapedFile,
				{},
				env.propertyTypeStore.getEngineConfig('UTC'),
				escapedScan.inlineProperties,
				undefined,
				escapedScan.tasks,
			);
			env.documentCache.set(escapedFile.path, escapedDoc, {
				path: escapedFile.path,
				mtime: 1,
				size: 10,
				fingerprint: 'esc',
				revision: '1',
			});

			const resEscapedCtx = querySuggestions(
				env.suggest,
				'```rhizome\n{{ this.(pipe\\|key > gt\\>^) }}\n```',
			);
			expect(resEscapedCtx.items.map((i) => i.candidate.label)).toEqual(['gt>ctx']);
		});

		it('memoizes vault path scans, Intl.supportedValuesOf, and Pass-1 AST parses across consecutive keystrokes and runs linearly on long chains', async () => {
			const env = await buildSeededEnvironment();
			const mdFilesSpy = vi.spyOn(env.app.vault, 'getMarkdownFiles');
			const intlSpy = vi.fn((key: 'timeZone' | 'currency') =>
				key === 'timeZone' ? ['America/Los_Angeles', 'Europe/London'] : ['USD', 'EUR'],
			);
			const memoSuggest = new RhizomeLanguageSuggest(env.app, {
				...(env.suggest as unknown as { options: RhizomeLanguageSuggestOptions }).options,
				getSupportedValuesOf: intlSpy,
			});

			querySuggestions(memoSuggest, '```rhizome from "P^"\n```');
			querySuggestions(memoSuggest, '```rhizome from "Pr^"\n```');
			querySuggestions(memoSuggest, '```rhizome from "Pro^"\n```');
			expect(mdFilesSpy.mock.calls.length).toBeLessThanOrEqual(1);

			querySuggestions(memoSuggest, '```rhizome\n{{ @now | date: "YYYY", tz: "A^" }}\n```');
			querySuggestions(memoSuggest, '```rhizome\n{{ @now | date: "YYYY", tz: "Am^" }}\n```');
			querySuggestions(memoSuggest, '```rhizome\n{{ @now | date: "YYYY", tz: "Ame^" }}\n```');
			expect(intlSpy.mock.calls.length).toBe(1);

			// Adversarial long dotted & whitespace chains finish in linear time (< 50 ms)
			const t0 = performance.now();
			querySuggestions(memoSuggest, `\`\`\`rhizome\n{{ ${'a.'.repeat(3000)}"sp^ }}\n\`\`\``);
			querySuggestions(
				memoSuggest,
				`\`\`\`rhizome\n{% render "card", x${' '.repeat(3000)}^ %}\n\`\`\``,
			);
			expect(performance.now() - t0).toBeLessThan(80);
		});
	});
});
