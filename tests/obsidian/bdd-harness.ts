import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import {
	execObsidianCli,
	isCleanDevErrorsOutput,
	reloadPluginInObsidian,
	runProbe,
} from '../../scripts/obsidian-ctl.mjs';
import {
	type BddScenarioWorld,
	bddStepRegistry,
	compileFeatureSource,
	registerCompiledFeatures,
} from './gherkin-bridge';
import type {
	BddAssertionsInput,
	BddAssertionsOutput,
	BddNoteDomSnapshot,
	BddQuerySnapshot,
} from './probes/bdd-assertions';
import type { BddEditorSettingsInput, BddEditorSettingsOutput } from './probes/bdd-editor-settings';
import type {
	BddLifecycleAfterEachOutput,
	BddLifecycleInput,
	BddLifecycleOutput,
	BddLifecycleSetupOutput,
	BddLifecycleTeardownOutput,
} from './probes/bdd-lifecycle';
import type { BddVaultInput, BddVaultOutput } from './probes/bdd-vault';

/** Runs `bdd-lifecycle` inside `obsidian-narradin` and returns its typed output payload. */
export async function invokeBddLifecycle<T extends BddLifecycleOutput = BddLifecycleOutput>(
	input: BddLifecycleInput,
): Promise<T> {
	const env = await runProbe<T>('bdd-lifecycle', input);
	if (!env.ok) {
		throw new Error(`bdd-lifecycle failed [${env.error.code}]: ${env.error.message}`);
	}
	return env.data;
}

/** Runs `bdd-vault` inside `obsidian-narradin` and returns its typed output payload. */
export async function invokeBddVault(input: BddVaultInput): Promise<BddVaultOutput> {
	const env = await runProbe<BddVaultOutput>('bdd-vault', input);
	if (!env.ok) {
		throw new Error(`bdd-vault failed [${env.error.code}]: ${env.error.message}`);
	}
	return env.data;
}

/** Runs `bdd-editor-settings` inside `obsidian-narradin` and returns its typed output payload. */
export async function invokeBddEditorSettings(
	input: BddEditorSettingsInput,
): Promise<BddEditorSettingsOutput> {
	const env = await runProbe<BddEditorSettingsOutput>('bdd-editor-settings', input);
	if (!env.ok) {
		throw new Error(`bdd-editor-settings failed [${env.error.code}]: ${env.error.message}`);
	}
	return env.data;
}

/** Inspects the settled DOM of an open scenario note via `bdd-assertions`. */
export async function inspectScenarioNoteDom(notePath: string): Promise<BddNoteDomSnapshot> {
	const env = await runProbe<BddAssertionsOutput>('bdd-assertions', {
		action: 'inspectNoteDom',
		path: notePath,
	} satisfies BddAssertionsInput);
	if (!env.ok || env.data.action !== 'inspectNoteDom') {
		throw new Error(
			!env.ok
				? `bdd-assertions failed [${env.error.code}]: ${env.error.message}`
				: 'Unexpected bdd-assertions response variant.',
		);
	}
	return env.data;
}

/** Executes `plugin.query({ match: query })` after settling via `bdd-assertions`. */
export async function runLiveVaultQuery(query: string): Promise<BddQuerySnapshot> {
	const env = await runProbe<BddAssertionsOutput>('bdd-assertions', {
		action: 'runQuery',
		query,
	} satisfies BddAssertionsInput);
	if (!env.ok || env.data.action !== 'runQuery') {
		throw new Error(
			!env.ok
				? `bdd-assertions failed [${env.error.code}]: ${env.error.message}`
				: 'Unexpected bdd-assertions response variant.',
		);
	}
	return env.data;
}

/** Triggers an Obsidian command by ID via `obsidian-ctl` and settles the plugin. */
export async function invokeObsidianCommand(commandId: string): Promise<void> {
	await execObsidianCli(['command', `id=${commandId}`]);
	await runProbe('plugin-status', { settle: true });
}

let mobileEmulationDirty = false;

/** Toggles mobile emulation in `obsidian-narradin` via `obsidian dev:mobile` and settles. */
export async function setObsidianMobileEmulation(enabled: boolean): Promise<void> {
	mobileEmulationDirty = true;
	await execObsidianCli(['dev:mobile', enabled ? 'on' : 'off']);
	await runProbe('plugin-status', { settle: true });
}

/** Asserts that `obsidian dev:errors` contains zero uncaught exceptions or console errors. */
export async function assertCleanDevErrors(stage: string): Promise<void> {
	const res = await execObsidianCli(['dev:errors']);
	if (!isCleanDevErrorsOutput(res.stdout)) {
		throw new Error(`obsidian dev:errors was non-empty during ${stage}:\n${res.stdout.trim()}`);
	}
}

function discoverFeatureFiles(featuresDir: string): string[] {
	if (!fs.existsSync(featuresDir)) return [];
	const results: string[] = [];
	const walk = (dir: string): void => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				walk(full);
			} else if (entry.isFile() && entry.name.endsWith('.feature')) {
				results.push(full);
			}
		}
	};
	walk(featuresDir);
	return results.sort();
}

/** Discovers `.feature` files, boot-validates all steps, and wires Vitest lifecycle gates. */
export function runLiveObsidianFeatures(featuresDir: string): void {
	const featurePaths = discoverFeatureFiles(featuresDir);
	if (featurePaths.length === 0) {
		throw new Error(`No .feature files found under "${featuresDir}".`);
	}

	const repoRoot = path.resolve(import.meta.dirname, '../..');
	const compiledFeatures = featurePaths.map((absPath) => {
		const relUri = path.relative(repoRoot, absPath).replace(/\\/g, '/');
		const source = fs.readFileSync(absPath, 'utf8');
		return compileFeatureSource(source, relUri, bddStepRegistry);
	});

	let setupState: BddLifecycleSetupOutput | null = null;
	let currentWorld: BddScenarioWorld | null = null;

	beforeAll(async () => {
		await reloadPluginInObsidian({ repoRoot, buildDev: true });
		setupState = await invokeBddLifecycle<BddLifecycleSetupOutput>({ action: 'setup' });
		await assertCleanDevErrors('suite setup');
	});

	beforeEach(() => {
		currentWorld = {
			activeNotePath: null,
			mobileEmulationToggled: false,
			lastQueryMatches: null,
			scratch: {},
		};
	});

	afterEach(async () => {
		if (!setupState) return;
		let preCleanupError: Error | null = null;
		try {
			await assertCleanDevErrors('scenario execution');
		} catch (err) {
			preCleanupError = err instanceof Error ? err : new Error(String(err));
		}

		if (currentWorld?.mobileEmulationToggled || mobileEmulationDirty) {
			await setObsidianMobileEmulation(setupState.wasMobile);
			mobileEmulationDirty = false;
		}
		const afterState = await invokeBddLifecycle<BddLifecycleAfterEachOutput>({
			action: 'afterEach',
			baselineSettings: setupState.baselineSettings,
			quarantinedPrefixes: setupState.quarantinedPrefixes,
		});
		await assertCleanDevErrors('afterEach cleanup');

		expect(afterState.leakedTestCachePaths).toEqual([]);
		expect(afterState.documentCacheSize).toBe(setupState.baselineDocumentCacheSize);
		expect(afterState.documentCacheDigest).toBe(setupState.baselineDocumentCacheDigest);

		if (preCleanupError !== null) {
			throw preCleanupError;
		}
	});

	afterAll(async () => {
		if (!setupState) return;
		if (currentWorld?.mobileEmulationToggled || mobileEmulationDirty) {
			await setObsidianMobileEmulation(setupState.wasMobile);
			mobileEmulationDirty = false;
		}
		let teardownState = await invokeBddLifecycle<BddLifecycleTeardownOutput>({
			action: 'teardown',
			preRunSettings: setupState.preRunSettings,
			quarantinedPrefixes: setupState.quarantinedPrefixes,
			preRunActiveFilePath: setupState.preRunActiveFilePath,
			trackedAuthorFolders: setupState.trackedAuthorFolders,
		});
		if (teardownState.finalIsMobile !== setupState.wasMobile) {
			await setObsidianMobileEmulation(setupState.wasMobile);
			mobileEmulationDirty = false;
			teardownState = await invokeBddLifecycle<BddLifecycleTeardownOutput>({
				action: 'teardown',
				preRunSettings: setupState.preRunSettings,
				quarantinedPrefixes: setupState.quarantinedPrefixes,
				preRunActiveFilePath: setupState.preRunActiveFilePath,
				trackedAuthorFolders: setupState.trackedAuthorFolders,
			});
		}
		await assertCleanDevErrors('suite teardown');

		expect(teardownState.finalIsMobile).toBe(setupState.wasMobile);
		expect(teardownState.finalSettings).toEqual(setupState.preRunSettings);
		expect(teardownState.authorFolderDigests).toEqual(setupState.authorFolderDigests);
	});

	registerCompiledFeatures(compiledFeatures, {
		registrar: { describe, test },
		getWorld: () => {
			if (!currentWorld) {
				throw new Error('Scenario world was not initialized before step execution.');
			}
			return currentWorld;
		},
	});
}
