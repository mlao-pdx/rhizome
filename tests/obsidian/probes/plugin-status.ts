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
				testLogFileCount = listed.files.filter((f) => LOG_SEGMENT_RE.test(f)).length;
			}
		}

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
			settings: {
				...plugin.settings,
				templateMappings: (plugin.settings.templateMappings ?? []).map((m) => ({ ...m })),
				excludedFolders: [...(plugin.settings.excludedFolders ?? [])],
			},
		};
	},
);
