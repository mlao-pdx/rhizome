import type { RhizomeSettings } from '../../../src/settings';
import { markScenarioLeaf } from './bdd-probe-helpers';
import { defineProbe, getRhizomePlugin, ProbeError } from './probe-harness';

const LOG_SEGMENT_RE = /(?:^|\/)\d+\.md$/;

/** Optional input parameters for `plugin-status`. */
export interface PluginStatusInput {
	readonly settle?: boolean | undefined;
	readonly timeoutMs?: number | undefined;
}

/** Structured diagnostic snapshot returned by `plugin-status`. */
export interface PluginStatusOutput {
	readonly vaultName: string;
	readonly pluginId: string;
	readonly pluginVersion: string;
	readonly isMobile: boolean;
	readonly hasDevFlushAndSettle: boolean;
	readonly hasCdpBridge: boolean;
	readonly hasCmBridge: boolean;
	readonly settled: boolean;
	readonly documentCacheSize: number;
	readonly documentCacheDigest: string;
	readonly taskBlockIndexSize: number;
	readonly taskBlockIndexDigest: string;
	readonly bodyScanCacheSize: number;
	readonly activeQueryCount: number;
	readonly activeFilePath: string | null;
	readonly openTestLeafPaths: readonly string[];
	readonly testLogFileCount: number;
	readonly testLogLatestPath: string | null;
	readonly testLogLatestText: string | null;
	readonly registeredTemplateCommands: ReadonlyArray<{
		readonly id: string;
		readonly name: string;
	}>;
	readonly settings: RhizomeSettings;
}

export default defineProbe<PluginStatusInput, PluginStatusOutput>(
	async ({ app, input, cdp, cm }) => {
		const plugin = getRhizomePlugin(app);
		const shouldSettle = input.settle !== false;
		const hasDevFlushAndSettle = typeof plugin.devFlushAndSettle === 'function';

		if (shouldSettle) {
			if (!hasDevFlushAndSettle || !plugin.devFlushAndSettle) {
				throw new ProbeError(
					'DEV_BUILD_REQUIRED',
					'Rhizome is loaded from a production build without devFlushAndSettle(). Build a dev bundle before settling.',
				);
			}
			await plugin.devFlushAndSettle(
				typeof input.timeoutMs === 'number' ? { timeoutMs: input.timeoutMs } : undefined,
			);
		}

		const activeFilePath = app.workspace?.getActiveFile?.()?.path ?? null;
		const openTestLeafPaths: string[] = [];
		app.workspace?.iterateAllLeaves?.((leaf) => {
			const filePath = (leaf.view as { file?: { path?: string } | null })?.file?.path;
			if (typeof filePath === 'string' && filePath.startsWith('Test/')) {
				markScenarioLeaf(leaf);
				if (!openTestLeafPaths.includes(filePath)) {
					openTestLeafPaths.push(filePath);
				}
			}
		});

		let testLogFileCount = 0;
		let testLogLatestPath: string | null = null;
		let testLogLatestText: string | null = null;
		if (plugin.settings.rhizomeFolder.startsWith('Test/') && plugin.loggerAdapter) {
			await plugin.loggerAdapter.flush?.();
			const logsFolder = plugin.loggerAdapter.logsFolderPath;
			const adapter = app.vault?.adapter;
			if (
				typeof logsFolder === 'string' &&
				adapter &&
				typeof adapter.exists === 'function' &&
				typeof adapter.list === 'function' &&
				(await adapter.exists(logsFolder))
			) {
				const listed = await adapter.list(logsFolder);
				const segments = listed.files.filter((f) => LOG_SEGMENT_RE.test(f)).sort();
				testLogFileCount = segments.length;
				const latest = segments[segments.length - 1] ?? null;
				if (latest !== null && typeof adapter.read === 'function') {
					testLogLatestPath = latest;
					testLogLatestText = await adapter.read(latest);
				}
			}
		}

		const commandsMap =
			(
				app as unknown as {
					commands?: {
						commands?: Record<string, { readonly id?: string; readonly name?: string }>;
					};
				}
			).commands?.commands ?? {};
		const registeredTemplateCommands = Object.keys(commandsMap)
			.filter((key) => key.startsWith(`${plugin.manifest.id}:template:`))
			.sort()
			.map((key) => ({
				id: key,
				name: commandsMap[key]?.name ?? '',
			}));

		return {
			vaultName: app.vault.getName(),
			pluginId: plugin.manifest.id,
			pluginVersion: plugin.manifest.version,
			isMobile: Boolean((app as { isMobile?: unknown }).isMobile),
			hasDevFlushAndSettle,
			hasCdpBridge: cdp !== undefined,
			hasCmBridge: cm !== undefined,
			settled: shouldSettle,
			documentCacheSize: plugin.documentCache.size,
			documentCacheDigest: plugin.documentCache.digest(),
			taskBlockIndexSize: plugin.taskBlockIndex?.size ?? 0,
			taskBlockIndexDigest: plugin.taskBlockIndex?.digest() ?? '0000000000000000',
			bodyScanCacheSize: plugin.bodyScanCache.size,
			activeQueryCount: plugin.activeQueryRoster.size,
			activeFilePath,
			openTestLeafPaths,
			testLogFileCount,
			testLogLatestPath,
			testLogLatestText,
			registeredTemplateCommands,
			settings: {
				...plugin.settings,
				templateMappings: (plugin.settings.templateMappings ?? []).map((m) => ({ ...m })),
				templateCommandIds: { ...(plugin.settings.templateCommandIds ?? {}) },
				excludedFolders: [...(plugin.settings.excludedFolders ?? [])],
			},
		};
	},
);
