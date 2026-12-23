import type { App, TFile as ObsidianTFile } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import { NotebookNavigatorOrderAdapter } from '../../../src/adapters/notebook-navigator-order-adapter';
import { createMockApp, TFile, TFolder } from '../../support/mock-obsidian-app';

vi.mock('obsidian', async () => await import('../../support/mock-obsidian-app'));

function makeFile(
	path: string,
	stat?: Partial<{ ctime: number; mtime: number; size: number }>,
): ObsidianTFile {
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
		ctime: stat?.ctime ?? 1_700_000_000_000,
		mtime: stat?.mtime ?? 1_700_000_000_000,
		size: stat?.size ?? 100,
	};
	return f as unknown as ObsidianTFile;
}

interface FakeNnHarness {
	readonly app: App;
	readonly registeredListeners: Map<string, () => void>;
	setEnabled(enabled: boolean): void;
	setPluginInstance(settings: Record<string, unknown> | null, started?: boolean): void;
	fireSettingsUpdate(): void;
}

function createNnTestApp(options: {
	files: ObsidianTFile[];
	folders?: TFolder[];
	frontmatters?: Readonly<Record<string, Record<string, unknown>>>;
	settings?: Record<string, unknown> | null;
	enabled?: boolean;
	started?: boolean;
}): FakeNnHarness {
	const fileCache = new Map<string, unknown>();
	for (const [p, fm] of Object.entries(options.frontmatters ?? {})) {
		fileCache.set(p, { frontmatter: fm });
	}
	const registeredListeners = new Map<string, () => void>();
	const enabledPlugins = new Set<string>(options.enabled === false ? [] : ['notebook-navigator']);
	const pluginsMap: Record<string, unknown> = {};

	const buildInstance = (
		settings: Record<string, unknown> | null,
		started = true,
	): Record<string, unknown> => ({
		settings,
		hasStartedWithSettings: started,
		registerSettingsUpdateListener: (id: string, cb: () => void) => {
			registeredListeners.set(id, cb);
		},
		unregisterSettingsUpdateListener: (id: string) => {
			registeredListeners.delete(id);
		},
	});

	if (options.settings !== undefined) {
		pluginsMap['notebook-navigator'] =
			options.settings === null
				? null
				: buildInstance(options.settings, options.started ?? true);
	} else {
		pluginsMap['notebook-navigator'] = buildInstance({}, options.started ?? true);
	}

	const app = createMockApp({
		files: options.files as unknown as TFile[],
		markdownFiles: (options.files as unknown as TFile[]).filter((f) => f.extension === 'md'),
		folders: options.folders ?? [],
		fileCache,
	}) as App & { plugins?: unknown };

	app.plugins = {
		enabledPlugins,
		plugins: pluginsMap,
	};

	return {
		app,
		registeredListeners,
		setEnabled(enabled: boolean) {
			if (enabled) enabledPlugins.add('notebook-navigator');
			else enabledPlugins.delete('notebook-navigator');
		},
		setPluginInstance(settings: Record<string, unknown> | null, started = true) {
			pluginsMap['notebook-navigator'] =
				settings === null ? null : buildInstance(settings, started);
		},
		fireSettingsUpdate() {
			for (const cb of [...registeredListeners.values()]) cb();
		},
	};
}

describe('NotebookNavigatorOrderAdapter (clean-room NN v3.5.3 parity)', () => {
	it('returns inactive snapshot with empty ranks when disabled, missing, unstarted, or settings null', () => {
		const files = [makeFile('A.md'), makeFile('B.md')];

		for (const scenario of [
			createNnTestApp({ files, enabled: false, settings: {} }),
			createNnTestApp({ files, enabled: true, settings: null }),
			createNnTestApp({ files, enabled: true, settings: {}, started: false }),
		]) {
			const adapter = new NotebookNavigatorOrderAdapter(scenario.app, () => false);
			expect(adapter.isActive()).toBe(false);
			const snap = adapter.computeOrder();
			expect(snap.active).toBe(false);
			expect(snap.providerId).toBeNull();
			expect(snap.ranks.size).toBe(0);
			adapter.dispose();
		}
	});

	it('traverses folderChildOrder ("/" + nested), folderTreeSortOverrides, Folder Notes, and skips ignored/non-md files with contiguous 1..K ranks', () => {
		const files = [
			makeFile('Preface.md'),
			makeFile('Rhizome/templates/Scene.md'),
			makeFile('Book/Act 2/Act 2.md'),
			makeFile('Book/Act 2/Scene B.md'),
			makeFile('Book/Act 2/Diagram.canvas'),
			makeFile('Book/Act 1/Act 1.md'),
			makeFile('Book/Act 1/Ch 10/Ten.md'),
			makeFile('Book/Act 1/Ch 2/Two.md'),
			makeFile('Appendix/Notes.md'),
		];
		const harness = createNnTestApp({
			files,
			settings: {
				folderChildOrder: {
					'/': ['Book'], // Appendix unlisted -> follows Book via folderSortOrder
					Book: ['Act 2', 'Act 1'], // child folder names
				},
				folderTreeSortOverrides: {
					'Book/Act 1': 'alpha-desc', // Ch 10 before Ch 2!
				},
				defaultFolderSort: 'filename-asc',
				enableFolderNotes: true,
				folderNoteNamePattern: '{{folder}}',
			},
		});

		const adapter = new NotebookNavigatorOrderAdapter(harness.app, (file) =>
			file.path.startsWith('Rhizome/'),
		);
		expect(adapter.isActive()).toBe(true);
		const snap = adapter.computeOrder();
		expect(snap.active).toBe(true);
		expect(snap.providerId).toBe('notebook-navigator');

		const orderedPaths = [...snap.ranks.entries()]
			.sort((a, b) => a[1] - b[1])
			.map(([p, r]) => `${r}:${p}`);
		expect(orderedPaths).toEqual([
			'1:Preface.md',
			'2:Book/Act 2/Act 2.md',
			'3:Book/Act 2/Scene B.md',
			'4:Book/Act 1/Act 1.md',
			'5:Book/Act 1/Ch 10/Ten.md',
			'6:Book/Act 1/Ch 2/Two.md',
			'7:Appendix/Notes.md',
		]);
		adapter.dispose();
	});

	it('honors folderSortOverrides (string & { option, propertyKey }), manualSortPropertyKey positive integers, and secondary tie-breaking', () => {
		const files = [
			makeFile('Scenes/Zero.md', { ctime: 100 }),
			makeFile('Scenes/Negative.md', { ctime: 200 }),
			makeFile('Scenes/Decimal.md', { ctime: 300 }),
			makeFile('Scenes/Alpha.md', { ctime: 400 }),
			makeFile('Scenes/Second.md', { ctime: 500 }),
			makeFile('Scenes/FirstB.md', { ctime: 600 }),
			makeFile('Scenes/FirstA.md', { ctime: 700 }),
		];
		const harness = createNnTestApp({
			files,
			frontmatters: {
				'Scenes/FirstB.md': { sort_index: 1 },
				'Scenes/FirstA.md': { sort_index: '1' },
				'Scenes/Second.md': { sort_index: '1,000' },
				'Scenes/Zero.md': { sort_index: 0 },
				'Scenes/Negative.md': { sort_index: -2 },
				'Scenes/Decimal.md': { sort_index: 1.5 },
				'Scenes/Alpha.md': { sort_index: 'abc' },
			},
			settings: {
				manualSortPropertyKey: 'sort_index',
				propertySortSecondary: 'title',
				folderSortOverrides: {
					Scenes: { option: 'property-desc', propertyKey: 'sort_index' },
				},
			},
		});

		const adapter = new NotebookNavigatorOrderAdapter(harness.app, () => false);
		const snap = adapter.computeOrder();
		const ordered = [...snap.ranks.entries()].sort((a, b) => a[1] - b[1]).map(([p]) => p);
		// Positive safe integers first (forced ascending even when property-desc matches manualSortPropertyKey),
		// tied rank 1 broken by secondary 'title' (FirstA before FirstB), then unranked sorted by 'title'
		expect(ordered).toEqual([
			'Scenes/FirstA.md',
			'Scenes/FirstB.md',
			'Scenes/Second.md',
			'Scenes/Alpha.md',
			'Scenes/Decimal.md',
			'Scenes/Negative.md',
			'Scenes/Zero.md',
		]);
		adapter.dispose();
	});

	it('supports general property-asc/desc, title-asc/desc with comma-separated frontmatterNameField, created/modified, and clean listener disposal on instance swap', () => {
		const files = [
			makeFile('Docs/N1.md', { mtime: 3000 }),
			makeFile('Docs/N2.md', { mtime: 1000 }),
			makeFile('Docs/N3.md', { mtime: 2000 }),
		];
		const harness = createNnTestApp({
			files,
			frontmatters: {
				'Docs/N1.md': { display_name: ['  ', 'Zeta'], rating: 2 },
				'Docs/N2.md': { title: 'Alpha', rating: 10 },
				'Docs/N3.md': { title: '   ' }, // falls back to basename N3, missing rating -> last!
			},
			settings: {
				useFrontmatterMetadata: true,
				frontmatterNameField: 'title, display_name',
				folderSortOverrides: {
					Docs: { option: 'property-desc', propertyKey: 'rating' },
				},
			},
		});

		const adapter = new NotebookNavigatorOrderAdapter(harness.app, () => false);
		let notifications = 0;
		const unsub = adapter.subscribe(() => {
			notifications++;
		});
		expect(harness.registeredListeners.has('rhizome-tree-order')).toBe(true);

		// General property-desc: 10 (N2) -> 2 (N1) -> missing null last (N3)
		const propOrder = [...adapter.computeOrder().ranks.entries()]
			.sort((a, b) => a[1] - b[1])
			.map(([p]) => p);
		expect(propOrder).toEqual(['Docs/N2.md', 'Docs/N1.md', 'Docs/N3.md']);

		// Switch override to string 'title-asc': Alpha (N2) -> N3 (basename fallback) -> Zeta (N1)
		harness.setPluginInstance({
			useFrontmatterMetadata: true,
			frontmatterNameField: 'title, display_name',
			folderSortOverrides: {
				Docs: 'title-asc',
			},
		});
		const titleOrder = [...adapter.computeOrder().ranks.entries()]
			.sort((a, b) => a[1] - b[1])
			.map(([p]) => p);
		expect(titleOrder).toEqual(['Docs/N2.md', 'Docs/N3.md', 'Docs/N1.md']);

		harness.fireSettingsUpdate();
		expect(notifications).toBe(1);

		unsub();
		adapter.dispose();
		expect(harness.registeredListeners.has('rhizome-tree-order')).toBe(false);
	});

	it('honors root-level folderSortOverrides["/"] for vault root notes', () => {
		const files = [makeFile('Alpha.md'), makeFile('Zeta.md')];
		const harness = createNnTestApp({
			files,
			settings: {
				defaultFolderSort: 'filename-asc',
				folderSortOverrides: {
					'/': 'filename-desc',
				},
			},
		});
		const adapter = new NotebookNavigatorOrderAdapter(harness.app, () => false);
		const ordered = [...adapter.computeOrder().ranks.entries()]
			.sort((a, b) => a[1] - b[1])
			.map(([p]) => p);
		expect(ordered).toEqual(['Zeta.md', 'Alpha.md']);
		adapter.dispose();
	});
});
