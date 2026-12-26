import { builtinModules, createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import esbuild from 'esbuild';
import { indexedDB as fakeIndexedDB } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	clearAllDevPendingMetadataParses,
	clearDevPendingMetadataParse,
	disposeDevQuiescenceController,
	getDevQuiescenceController,
	noteDevPendingMetadataParse,
	registerDevFlushHook,
	trackDevPromise,
} from '../../src/adapters/dev-quiescence';
import * as mockObsidian from '../support/mock-obsidian-app';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

describe('Chunk 0.2 — DevQuiescenceController & __DEV__ tree-shaking', () => {
	const prevIndexedDB = globalThis.indexedDB;

	beforeEach(() => {
		globalThis.indexedDB = fakeIndexedDB;
	});

	afterEach(() => {
		globalThis.indexedDB = prevIndexedDB;
	});

	it('drains multi-wave cascades in causal order without sleeping debounce intervals', async () => {
		const app = {};
		const events: string[] = [];

		let pendingProseTimer: ReturnType<typeof setTimeout> | null = null;
		let pendingResetTimer: ReturnType<typeof setTimeout> | null = null;
		let pendingRefreshTimer: ReturnType<typeof setTimeout> | null = null;
		let pendingIdbTimer: ReturnType<typeof setTimeout> | null = null;

		registerDevFlushHook(app, 'prose', () => {
			if (pendingProseTimer === null) {
				return false;
			}
			clearTimeout(pendingProseTimer);
			pendingProseTimer = null;
			events.push('flush:prose');
			// Flushing prose schedules a 500 ms reactive refresh timer and a 250 ms IDB timer
			pendingRefreshTimer = setTimeout(() => {
				pendingRefreshTimer = null;
			}, 500);
			pendingIdbTimer = setTimeout(() => {
				pendingIdbTimer = null;
			}, 250);
			return true;
		});

		registerDevFlushHook(app, 'reset', () => {
			if (pendingResetTimer === null) {
				return false;
			}
			clearTimeout(pendingResetTimer);
			pendingResetTimer = null;
			events.push('flush:reset');
			// Reset spawns a codeblock runCycle() promise which in turn mounts a child inline render
			void trackDevPromise(
				app,
				(async () => {
					await Promise.resolve();
					events.push('render:codeblock');
					void trackDevPromise(
						app,
						(async () => {
							await new Promise<void>((r) => setTimeout(r, 2));
							events.push('render:inline');
							void trackDevPromise(
								app,
								(async () => {
									await Promise.resolve();
									events.push('sentinel:postPaintCleanup');
								})(),
								'codeblock.postRenderPaintCleanup',
							);
						})(),
						'inline.mount',
					);
				})(),
				'codeblock.runCycle',
			);
			return true;
		});

		registerDevFlushHook(app, 'refresh', () => {
			if (pendingRefreshTimer === null) {
				return false;
			}
			clearTimeout(pendingRefreshTimer);
			pendingRefreshTimer = null;
			events.push('flush:refresh');
			void trackDevPromise(
				app,
				(async () => {
					await Promise.resolve();
					events.push('roster:nudge');
				})(),
				'activeQueryRoster.nudge',
			);
			return true;
		});

		registerDevFlushHook(app, 'idb', async () => {
			if (pendingIdbTimer === null) {
				return false;
			}
			clearTimeout(pendingIdbTimer);
			pendingIdbTimer = null;
			await Promise.resolve();
			events.push('flush:idb');
			return true;
		});

		// Stage a pending Vault -> MetadataCache parse ticket that resolves after 5 ms and arms timers
		noteDevPendingMetadataParse(app, 'Test/note.md', 200);
		setTimeout(() => {
			events.push('metadata:changed');
			pendingProseTimer = setTimeout(() => {
				pendingProseTimer = null;
			}, 1_000);
			pendingResetTimer = setTimeout(() => {
				pendingResetTimer = null;
			}, 500);
			clearDevPendingMetadataParse(app, 'Test/note.md');
		}, 5);

		const controller = getDevQuiescenceController(app);
		expect(controller.hasPendingWork()).toBe(true);

		const startedAt = Date.now();
		await controller.flushAndSettle(() => Promise.resolve());
		const elapsedMs = Date.now() - startedAt;

		expect(elapsedMs).toBeLessThan(200);
		expect(controller.hasPendingWork()).toBe(false);
		expect(events).toHaveLength(9);
		expect(events.indexOf('metadata:changed')).toBeLessThan(events.indexOf('flush:prose'));
		expect(events.indexOf('flush:prose')).toBeLessThan(events.indexOf('flush:reset'));
		expect(events.indexOf('flush:reset')).toBeLessThan(events.indexOf('flush:refresh'));
		expect(events.indexOf('flush:refresh')).toBeLessThan(events.indexOf('flush:idb'));
		expect(events.indexOf('flush:reset')).toBeLessThan(events.indexOf('render:codeblock'));
		expect(events.indexOf('render:codeblock')).toBeLessThan(events.indexOf('render:inline'));
		expect(events.indexOf('render:inline')).toBeLessThan(
			events.indexOf('sentinel:postPaintCleanup'),
		);
		expect(events.indexOf('flush:refresh')).toBeLessThan(events.indexOf('roster:nudge'));

		disposeDevQuiescenceController(app);
	});

	it('propagates rejected tracked promises to callers without unhandled rejections and settles cleanly', async () => {
		const app = {};
		const controller = getDevQuiescenceController(app);

		const failing = trackDevPromise(
			app,
			new Promise<never>((_, reject) => {
				setTimeout(() => reject(new Error('expected test rejection')), 2);
			}),
			'failing.task',
		);

		const [, caught] = await Promise.all([
			controller.flushAndSettle(() => Promise.resolve()),
			failing.catch((err: unknown) => err),
		]);

		expect(caught).toBeInstanceOf(Error);
		expect((caught as Error).message).toBe('expected test rejection');
		expect(controller.hasPendingWork()).toBe(false);

		disposeDevQuiescenceController(app);
	});

	it('throws a descriptive timeout error naming unsettled categories when a promise hangs', async () => {
		const app = {};
		const controller = getDevQuiescenceController(app);

		let releaseHung!: () => void;
		void trackDevPromise(
			app,
			new Promise<void>((resolve) => {
				releaseHung = resolve;
			}),
			'stuck.codeblockRender',
		);

		await expect(
			controller.flushAndSettle(() => Promise.resolve(), { timeoutMs: 25 }),
		).rejects.toThrow(/timed out after 25 ms.*stuck\.codeblockRender/);

		releaseHung();
		clearAllDevPendingMetadataParses(app);
		disposeDevQuiescenceController(app);
		expect(controller.hasPendingWork()).toBe(false);
	});

	it('tree-shakes src/adapters/dev-quiescence.ts and devFlushAndSettle 100% out of production builds', async () => {
		const prodBuild = await esbuild.build({
			entryPoints: [path.join(REPO_ROOT, 'src/main.ts')],
			bundle: true,
			write: false,
			format: 'cjs',
			target: 'es2022',
			metafile: true,
			treeShaking: true,
			minify: true,
			logLevel: 'silent',
			external: [
				'obsidian',
				'electron',
				'@codemirror/*',
				'@lezer/*',
				...builtinModules,
				...builtinModules.map((m) => `node:${m}`),
			],
			define: {
				__DEV__: 'false',
			},
			alias: {
				'@core': path.join(REPO_ROOT, 'src/core'),
				'@ports': path.join(REPO_ROOT, 'src/ports'),
			},
		});

		const outputMeta = Object.values(prodBuild.metafile.outputs)[0]!;
		const emittedInputs = Object.keys(outputMeta.inputs);
		expect(emittedInputs.some((input) => input.endsWith('dev-quiescence.ts'))).toBe(false);

		const prodJs = prodBuild.outputFiles[0]!.text;
		expect(prodJs).not.toContain('devFlushAndSettle');
		expect(prodJs).not.toContain('DevQuiescenceController');
		expect(prodJs).not.toContain('notePendingMetadataParse');
	});

	it('wires devFlushAndSettle onto RhizomePlugin in __DEV__ builds and flushes 500 ms debounce timers immediately', async () => {
		const devBuild = await esbuild.build({
			entryPoints: [path.join(REPO_ROOT, 'src/main.ts')],
			bundle: true,
			write: false,
			format: 'cjs',
			target: 'es2022',
			treeShaking: true,
			minify: false,
			logLevel: 'silent',
			external: [
				'obsidian',
				'electron',
				'@codemirror/*',
				'@lezer/*',
				...builtinModules,
				...builtinModules.map((m) => `node:${m}`),
			],
			define: {
				__DEV__: 'true',
			},
			alias: {
				'@core': path.join(REPO_ROOT, 'src/core'),
				'@ports': path.join(REPO_ROOT, 'src/ports'),
			},
		});

		const devJs = devBuild.outputFiles[0]!.text;
		const nodeRequire = createRequire(import.meta.url);
		const customRequire = (specifier: string): unknown => {
			if (specifier === 'obsidian') {
				return mockObsidian;
			}
			return nodeRequire(specifier);
		};
		const cjsModule = { exports: {} as { default?: unknown } };
		const evaluateBundle = vm.runInThisContext(
			`(function(exports, module, require) {\n${devJs}\n})`,
		) as (exportsObj: unknown, moduleObj: unknown, reqFn: (id: string) => unknown) => void;
		evaluateBundle(cjsModule.exports, cjsModule, customRequire);

		const DevRhizomePlugin = cjsModule.exports.default as new (
			app: unknown,
			manifest: unknown,
		) => {
			settingTab: unknown;
			devFlushAndSettle?: () => Promise<void>;
			registeredCleanups: Array<() => unknown>;
			onload: () => Promise<void>;
			onunload: () => void;
			query: (
				queries: Record<string, string>,
				options?: unknown,
				onUpdate?: (res: Record<string, Array<{ file: { path: string } }>>) => void,
			) => Promise<Record<string, Array<{ file: { path: string } }>>>;
		};

		const files: mockObsidian.TFile[] = [];
		const fileCache = new Map<string, unknown>();
		const app = mockObsidian.createMockApp({
			files,
			markdownFiles: files,
			fileCache,
		}) as {
			vault: {
				trigger: (event: string, ...args: unknown[]) => void;
				cachedRead?: (file: { path: string }) => Promise<string>;
			};
			metadataCache: {
				trigger: (event: string, ...args: unknown[]) => void;
			};
		};
		const fileTexts = new Map<string, string>();
		app.vault.cachedRead = async (file: { path: string }) => fileTexts.get(file.path) ?? '';

		const plugin = new DevRhizomePlugin(app, mockObsidian.createMockManifest());
		await plugin.onload();

		expect(plugin.settingTab).toBeDefined();
		expect(typeof plugin.devFlushAndSettle).toBe('function');

		const observedMatches: string[][] = [];
		const initial = await plugin.query(
			{ tagged: '.status == "ready"' },
			undefined,
			(updated) => {
				observedMatches.push((updated.tagged ?? []).map((m) => m.file.path));
			},
		);
		expect(initial.tagged).toEqual([]);

		// Simulate Vault.create -> delayed MetadataCache.changed -> 500 ms REACTIVE_QUERY_DEBOUNCE_MS
		const newFile = new mockObsidian.TFile();
		newFile.path = 'Test/live.md';
		newFile.name = 'live.md';
		newFile.basename = 'live';
		newFile.extension = 'md';
		newFile.parent = { path: 'Test' };
		newFile.stat = { ctime: 1_700_000_000_000, mtime: 1_700_000_000_100, size: 42 };
		files.push(newFile);
		const markdownText = '---\nstatus: ready\n---\nHello\n';
		fileTexts.set(newFile.path, markdownText);

		app.vault.trigger('create', newFile);
		setTimeout(() => {
			const parsedCache = { frontmatter: { status: 'ready' } };
			fileCache.set(newFile.path, parsedCache);
			app.metadataCache.trigger('changed', newFile, markdownText, parsedCache);
		}, 5);

		const startedAt = Date.now();
		await plugin.devFlushAndSettle!();
		const elapsedMs = Date.now() - startedAt;

		expect(elapsedMs).toBeLessThan(200);
		expect(observedMatches).toEqual([['Test/live.md']]);

		for (const cleanup of plugin.registeredCleanups) {
			cleanup();
		}
		plugin.onunload();
		expect(plugin.devFlushAndSettle).toBeUndefined();
	});

	it('preserves unhandledRejection reporting on fire-and-forget void trackDevPromise calls', async () => {
		const app = {};
		const controller = getDevQuiescenceController(app);
		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown): void => {
			unhandled.push(reason);
		};
		process.on('unhandledRejection', onUnhandled);
		try {
			void trackDevPromise(
				app,
				new Promise<never>((_, reject) => {
					window.setTimeout(() => reject(new Error('uncaught fire-and-forget')), 2);
				}),
				'fireAndForget.task',
			);
			await controller.flushAndSettle(() => Promise.resolve());
			await new Promise<void>((r) => window.setTimeout(r, 10));
			expect(unhandled).toHaveLength(1);
			expect((unhandled[0] as Error).message).toBe('uncaught fire-and-forget');
			expect(controller.hasPendingWork()).toBe(false);
		} finally {
			process.off('unhandledRejection', onUnhandled);
			disposeDevQuiescenceController(app);
		}
	});

	it('settles schedulePostRenderPaintCleanup via fallback timer in __DEV__ when rAF is occluded', async () => {
		const calloutsBuild = await esbuild.build({
			entryPoints: [path.join(REPO_ROOT, 'src/adapters/codeblock-callouts.ts')],
			bundle: true,
			write: false,
			format: 'cjs',
			target: 'es2022',
			logLevel: 'silent',
			external: ['obsidian'],
			define: {
				__DEV__: 'true',
			},
			alias: {
				'@core': path.join(REPO_ROOT, 'src/core'),
				'@ports': path.join(REPO_ROOT, 'src/ports'),
			},
		});

		const nodeRequire = createRequire(import.meta.url);
		const cjsMod = { exports: {} as Record<string, unknown> };
		const evalCallouts = vm.runInThisContext(
			`(function(exports, module, require) {\n${calloutsBuild.outputFiles[0]!.text}\n})`,
		) as (exportsObj: unknown, moduleObj: unknown, reqFn: (id: string) => unknown) => void;
		evalCallouts(cjsMod.exports, cjsMod, (id) =>
			id === 'obsidian' ? mockObsidian : nodeRequire(id),
		);

		const scheduleCleanup = cjsMod.exports.schedulePostRenderPaintCleanup as (
			cb: () => void,
			containerEl?: unknown,
			app?: object,
		) => void;

		// Use an occluded ownerWin whose visibilityState stays 'visible' while rAF never fires
		let cancelledRaf = false;
		let cleanupRan = false;
		const occludedWin = {
			document: {
				visibilityState: 'visible',
				addEventListener: () => {},
				removeEventListener: () => {},
			},
			requestAnimationFrame: () => 77,
			cancelAnimationFrame: (id: number) => {
				if (id === 77) {
					cancelledRaf = true;
				}
			},
			setTimeout: (fn: () => void, ms: number) => window.setTimeout(fn, ms),
		};

		const app = {};
		scheduleCleanup(
			() => {
				cleanupRan = true;
			},
			{ ownerDocument: { defaultView: occludedWin } },
			app,
		);

		const startedAt = Date.now();
		await new Promise<void>((resolve) => {
			window.setTimeout(resolve, 55);
		});
		const elapsedMs = Date.now() - startedAt;

		expect(elapsedMs).toBeLessThan(200);
		expect(cleanupRan).toBe(true);
		expect(cancelledRaf).toBe(true);
	});

	it('tracks headless ExportValueCache producer evaluation and Live Preview inline import refreshes in __DEV__', async () => {
		const importsBuild = await esbuild.build({
			stdin: {
				contents: `
					export { ExportGraph } from './src/adapters/export-graph';
					export { ExportValueCache } from './src/adapters/export-value-cache';
					export {
						InlineImportCoordinator,
						bindLivePreviewInlineImports,
					} from './src/adapters/inline-import-coordinator';
					export { getDevQuiescenceController, disposeDevQuiescenceController } from './src/adapters/dev-quiescence';
					export { scanNoteExportedCodeblocks } from './src/core/scanner';
				`,
				resolveDir: REPO_ROOT,
				loader: 'ts',
			},
			bundle: true,
			write: false,
			format: 'cjs',
			target: 'es2022',
			logLevel: 'silent',
			external: ['obsidian'],
			define: {
				__DEV__: 'true',
			},
			alias: {
				'@core': path.join(REPO_ROOT, 'src/core'),
				'@ports': path.join(REPO_ROOT, 'src/ports'),
			},
		});

		const nodeRequire = createRequire(import.meta.url);
		const cjsMod = { exports: {} as Record<string, unknown> };
		const evalImports = vm.runInThisContext(
			`(function(exports, module, require) {\n${importsBuild.outputFiles[0]!.text}\n})`,
		) as (exportsObj: unknown, moduleObj: unknown, reqFn: (id: string) => unknown) => void;
		evalImports(cjsMod.exports, cjsMod, (id) =>
			id === 'obsidian' ? mockObsidian : nodeRequire(id),
		);

		const {
			ExportGraph,
			ExportValueCache,
			InlineImportCoordinator,
			bindLivePreviewInlineImports,
			getDevQuiescenceController,
			disposeDevQuiescenceController,
			scanNoteExportedCodeblocks,
		} = cjsMod.exports as {
			ExportGraph: typeof import('../../src/adapters/export-graph').ExportGraph;
			ExportValueCache: typeof import('../../src/adapters/export-value-cache').ExportValueCache;
			InlineImportCoordinator: typeof import('../../src/adapters/inline-import-coordinator').InlineImportCoordinator;
			bindLivePreviewInlineImports: typeof import('../../src/adapters/inline-import-coordinator').bindLivePreviewInlineImports;
			getDevQuiescenceController: typeof import('../../src/adapters/dev-quiescence').getDevQuiescenceController;
			disposeDevQuiescenceController: typeof import('../../src/adapters/dev-quiescence').disposeDevQuiescenceController;
			scanNoteExportedCodeblocks: typeof import('../../src/core/scanner').scanNoteExportedCodeblocks;
		};

		let releaseQueryGate!: () => void;
		const queryGate = new Promise<void>((resolve) => {
			releaseQueryGate = resolve;
		});

		const app = {
			vault: {
				configDir: '.obsidian',
				getName: () => 'obsidian-narradin',
				getFileByPath: () => null,
				getAbstractFileByPath: () => null,
				getMarkdownFiles: () => [],
			},
			metadataCache: {
				getFileCache: () => null,
			},
		};
		const fakePlugin = {
			app,
			settings: { rhizomeFolder: 'Test/_rhizome' },
			documentCache: { mutationRevision: 1 },
			backlinkIndex: { projectionRevision: 0 },
			bodyScanCache: { getBodyRevision: () => 0, proseRevision: 0 },
			query: async () => {
				await queryGate;
				return {};
			},
		};

		const graph = new ExportGraph();
		const cache = new ExportValueCache(fakePlugin as never, graph);
		const coordinator = new InlineImportCoordinator(graph);
		const controller = getDevQuiescenceController(app);
		const abortController = new AbortController();

		try {
			const styleSrc = '{% export "guillemets" as rhizome.typography.quotes %}';
			const delta = graph.upsertNote(
				'Test/style-sheet.md',
				scanNoteExportedCodeblocks(`\`\`\`rhizome\n${styleSrc}\n\`\`\``),
			);

			let livePreviewRefreshes = 0;
			bindLivePreviewInlineImports(
				[['rhizome', 'typography', 'quotes']],
				cache,
				coordinator,
				abortController.signal,
				() => {
					livePreviewRefreshes++;
				},
				app,
			);

			// Initial mount and live notify must register in-flight work on DevQuiescenceController
			expect(controller.hasPendingWork()).toBe(true);
			window.setTimeout(() => releaseQueryGate(), 15);
			await controller.flushAndSettle(() => Promise.resolve());
			expect(livePreviewRefreshes).toBe(1);
			expect(
				cache.buildTemplateImportSnapshot().leaves.get('rhizome.typography.quotes')?.value,
			).toBe('guillemets');

			// Now simulate background update of style-sheet.md with a delayed headless re-evaluation
			let releaseUpdateGate!: () => void;
			const updateGate = new Promise<void>((resolve) => {
				releaseUpdateGate = resolve;
			});
			fakePlugin.query = async () => {
				await updateGate;
				return {};
			};
			const updatedSrc = '{% export "curly" as rhizome.typography.quotes %}';
			const updateDelta = graph.upsertNote(
				'Test/style-sheet.md',
				scanNoteExportedCodeblocks(`\`\`\`rhizome\n${updatedSrc}\n\`\`\``),
			);
			expect(delta.changed).toBe(true);
			cache.applyGraphDelta(updateDelta);
			coordinator.notifyChangedPaths(updateDelta.affectedCanonicalPaths);

			expect(controller.hasPendingWork()).toBe(true);
			window.setTimeout(() => releaseUpdateGate(), 15);
			await controller.flushAndSettle(() => Promise.resolve());
			expect(livePreviewRefreshes).toBe(2);
			expect(
				cache.buildTemplateImportSnapshot().leaves.get('rhizome.typography.quotes')?.value,
			).toBe('curly');
		} finally {
			abortController.abort();
			coordinator.dispose();
			cache.dispose();
			disposeDevQuiescenceController(app);
		}
	});
});
