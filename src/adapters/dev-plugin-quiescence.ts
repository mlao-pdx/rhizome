import { parseYaml } from 'obsidian';
import type RhizomePlugin from '../main';
import {
	clearDevPendingMetadataParse,
	disposeDevQuiescenceController,
	getDevQuiescenceController,
	noteDevPendingMetadataParse,
	registerDevFlushHook,
} from './dev-quiescence';

export interface DevCoordinatorFlushHooks {
	readonly isVaultReady: () => boolean;
	readonly flushResetTimer: () => boolean;
	readonly flushRefreshTimer: () => boolean;
	readonly flushPropertyTypeTimer: () => boolean;
}

function isMarkdownPath(path: unknown): boolean {
	return typeof path === 'string' && path.toLowerCase().endsWith('.md');
}

/**
 * Wires `__DEV__`-only vault pending-parse tracking, timer flush hooks, and `dev*` methods onto
 * `RhizomePlugin`. Invoked exclusively behind `if (__DEV__)` so production builds tree-shake it.
 */
export function wireDevPluginQuiescence(
	plugin: RhizomePlugin,
	hooks: DevCoordinatorFlushHooks,
): void {
	plugin.registerEvent(
		plugin.app.vault.on('create', (file) => {
			if (hooks.isVaultReady() && isMarkdownPath(file?.path)) {
				noteDevPendingMetadataParse(plugin.app, file.path);
			}
		}),
	);
	plugin.registerEvent(
		plugin.app.vault.on('modify', (file) => {
			if (hooks.isVaultReady() && isMarkdownPath(file?.path)) {
				noteDevPendingMetadataParse(plugin.app, file.path);
			}
		}),
	);
	plugin.registerEvent(
		plugin.app.vault.on('delete', (file) => {
			if (typeof file?.path === 'string') {
				clearDevPendingMetadataParse(plugin.app, file.path);
			}
		}),
	);
	plugin.register(registerDevFlushHook(plugin.app, 'reset', () => hooks.flushResetTimer()));
	plugin.register(
		registerDevFlushHook(plugin.app, 'reset', () => {
			plugin.indexCoordinator?.treeOrderAdapter.notifyExternalStateMaybeChanged();
			return plugin.treeOrderIndex?.reconcileNow() ?? false;
		}),
	);
	plugin.register(registerDevFlushHook(plugin.app, 'refresh', () => hooks.flushRefreshTimer()));
	plugin.register(
		registerDevFlushHook(plugin.app, 'reset', () => hooks.flushPropertyTypeTimer()),
	);
	plugin.register(() => {
		delete plugin.devFlushAndSettle;
		delete plugin.devHoldStandby;
		delete plugin.devReleaseStandby;
		delete plugin.devParseYaml;
		disposeDevQuiescenceController(plugin.app);
	});
	plugin.devFlushAndSettle = (options) =>
		getDevQuiescenceController(plugin.app).flushAndSettle(
			() => plugin.waitForVaultReady(),
			options,
		);
	plugin.devHoldStandby = () => getDevQuiescenceController(plugin.app).holdStandby();
	plugin.devReleaseStandby = () => getDevQuiescenceController(plugin.app).releaseStandby();
	plugin.devParseYaml = (yaml) => parseYaml(yaml);
	plugin.addCommand({
		id: 'dev-dump-normalized-document-cache',
		name: 'Dump normalized document cache digest',
		callback: () => {
			plugin.loggerAdapter.log('debug', 'Normalized document cache digest', {
				source: 'query.cache',
				count: plugin.documentCache.size,
				digest: plugin.documentCache.digest(),
			});
		},
	});
}
