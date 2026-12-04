import type { RhizomeSettings } from '../../../src/settings';
import { defineProbe, getRhizomePlugin, ProbeError } from './probe-harness';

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
	readonly hasDevFlushAndSettle: boolean;
	readonly hasCdpBridge: boolean;
	readonly hasCmBridge: boolean;
	readonly settled: boolean;
	readonly documentCacheSize: number;
	readonly documentCacheDigest: string;
	readonly bodyScanCacheSize: number;
	readonly activeQueryCount: number;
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

		return {
			vaultName: app.vault.getName(),
			pluginId: plugin.manifest.id,
			pluginVersion: plugin.manifest.version,
			hasDevFlushAndSettle,
			hasCdpBridge: cdp !== undefined,
			hasCmBridge: cm !== undefined,
			settled: shouldSettle,
			documentCacheSize: plugin.documentCache.size,
			documentCacheDigest: plugin.documentCache.digest(),
			bodyScanCacheSize: plugin.bodyScanCache.size,
			activeQueryCount: plugin.activeQueryRoster.size,
			settings: {
				...plugin.settings,
				excludedFolders: [...plugin.settings.excludedFolders],
			},
		};
	},
);
