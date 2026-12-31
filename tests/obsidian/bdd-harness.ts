import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import {
	ensureVaultReady,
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
	BddEditorInspectionOutput,
	BddInlinePropertiesSidebarReport,
	BddNoteDomSnapshot,
	BddPlotScrubOutput,
	BddQuerySnapshot,
} from './probes/bdd-assertions';
import type { BddCdpInput, BddCdpInputOutput } from './probes/bdd-cdp-input';
import type { BddEditorSettingsInput, BddEditorSettingsOutput } from './probes/bdd-editor-settings';
import type {
	BddLifecycleAfterEachOutput,
	BddLifecycleInput,
	BddLifecycleOutput,
	BddLifecycleSetupOutput,
	BddLifecycleTeardownOutput,
} from './probes/bdd-lifecycle';
import type { BddUiOverlaysInput, BddUiOverlaysSnapshot } from './probes/bdd-ui-overlays';
import type { BddTreeOrderInput, BddTreeOrderOutput } from './probes/bdd-tree-order';
import type { BddVaultInput, BddVaultOutput } from './probes/bdd-vault';
import type { PluginStatusOutput } from './probes/plugin-status';

async function unwrapProbe<T>(name: string, input: unknown): Promise<T> {
	const env = await runProbe<T>(name, input);
	if (!env.ok) throw new Error(`${name} failed [${env.error.code}]: ${env.error.message}`);
	return env.data;
}

/** Runs `bdd-lifecycle` inside `obsidian-narradin` and returns its typed output payload. */
export async function invokeBddLifecycle<T extends BddLifecycleOutput = BddLifecycleOutput>(
	input: BddLifecycleInput,
): Promise<T> {
	return unwrapProbe<T>('bdd-lifecycle', input);
}

/** Runs `bdd-vault` inside `obsidian-narradin` and returns its typed output payload. */
export async function invokeBddVault(input: BddVaultInput): Promise<BddVaultOutput> {
	return unwrapProbe<BddVaultOutput>('bdd-vault', input);
}

/** Runs `bdd-editor-settings` inside `obsidian-narradin` and returns its typed output payload. */
export async function invokeBddEditorSettings(
	input: BddEditorSettingsInput,
): Promise<BddEditorSettingsOutput> {
	return unwrapProbe<BddEditorSettingsOutput>('bdd-editor-settings', input);
}

/** Dispatches focus-free Rung 1 CDP input inside `obsidian-narradin` via `bdd-cdp-input`. */
export async function invokeBddCdpInput(input: BddCdpInput): Promise<BddCdpInputOutput> {
	return unwrapProbe<BddCdpInputOutput>('bdd-cdp-input', input);
}

/** Drives or inspects modals, Settings UI, and `EditorSuggest` popups via `bdd-ui-overlays`. */
export async function invokeBddUiOverlays(
	input: BddUiOverlaysInput,
): Promise<BddUiOverlaysSnapshot> {
	return unwrapProbe<BddUiOverlaysSnapshot>('bdd-ui-overlays', input);
}

/** Configures or toggles real Notebook Navigator state in `obsidian-narradin` via `bdd-tree-order`. */
export async function invokeBddTreeOrder(input: BddTreeOrderInput): Promise<BddTreeOrderOutput> {
	return unwrapProbe<BddTreeOrderOutput>('bdd-tree-order', input);
}

/** Inspects settled plugin, workspace, and Test log state via `plugin-status`. */
export async function inspectPluginStatus(): Promise<PluginStatusOutput> {
	return unwrapProbe<PluginStatusOutput>('plugin-status', { settle: true });
}

/** Reloads Rhizome on startup so diagnostic logging bar state can be verified cleanly. */
export async function reloadPluginForStartupCheck(
	repoRoot: string = path.resolve(import.meta.dirname, '../..'),
): Promise<PluginStatusOutput> {
	await reloadPluginInObsidian({ repoRoot, skipPreflight: true, buildDev: true });
	return inspectPluginStatus();
}

/** Inspects active modals, Settings UI, and `EditorSuggest` popups via `bdd-ui-overlays`. */
export async function inspectScenarioOverlays(): Promise<BddUiOverlaysSnapshot> {
	return invokeBddUiOverlays({ action: 'inspect' });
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

/** Inspects CodeMirror 6 state, selections, lint diagnostics, and Live Preview widgets. */
export async function inspectScenarioEditor(notePath: string): Promise<BddEditorInspectionOutput> {
	const env = await runProbe<BddAssertionsOutput>('bdd-assertions', {
		action: 'inspectEditor',
		path: notePath,
	} satisfies BddAssertionsInput);
	if (!env.ok || env.data.action !== 'inspectEditor') {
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

/** Inspects the live DOM of the open `rhizome-inline-properties` sidebar leaf via `bdd-assertions`. */
export async function inspectInlinePropertiesSidebarDom(): Promise<BddInlinePropertiesSidebarReport> {
	const env = await runProbe<BddAssertionsOutput>('bdd-assertions', {
		action: 'inspectInlinePropertiesSidebar',
	} satisfies BddAssertionsInput);
	if (!env.ok || env.data.action !== 'inspectInlinePropertiesSidebar') {
		throw new Error(
			!env.ok
				? `bdd-assertions failed [${env.error.code}]: ${env.error.message}`
				: 'Unexpected bdd-assertions response variant.',
		);
	}
	return env.data.sidebar;
}

export async function scrubScenarioPlot(
	notePath: string,
	ratio: number,
): Promise<BddPlotScrubOutput> {
	const env = await runProbe<BddAssertionsOutput>('bdd-assertions', {
		action: 'scrubPlot',
		path: notePath,
		ratio,
	} satisfies BddAssertionsInput);
	if (!env.ok || env.data.action !== 'scrubPlot') {
		throw new Error(
			!env.ok
				? `bdd-assertions failed [${env.error.code}]: ${env.error.message}`
				: 'Unexpected bdd-assertions response variant.',
		);
	}
	return env.data;
}

export async function clickScenarioDriverLink(notePath: string, href: string): Promise<void> {
	const env = await runProbe<BddAssertionsOutput>('bdd-assertions', {
		action: 'clickDriverLink',
		path: notePath,
		href,
	} satisfies BddAssertionsInput);
	if (!env.ok || env.data.action !== 'clickDriverLink') {
		throw new Error(
			!env.ok
				? `bdd-assertions failed [${env.error.code}]: ${env.error.message}`
				: 'Unexpected bdd-assertions response variant.',
		);
	}
}

/** Triggers an Obsidian command by ID via `obsidian-ctl` and settles the plugin. */
export async function invokeObsidianCommand(commandId: string): Promise<void> {
	await execObsidianCli(['command', `id=${commandId}`]);
	await runProbe('plugin-status', { settle: true });
}

let mobileEmulationDirty = false;
let devBuildReloadPromise: Promise<void> | null = null;

/** Builds the dev bundle and reloads Rhizome once per Vitest worker run. */
export async function ensureDevPluginReloaded(repoRoot: string): Promise<void> {
	if (!devBuildReloadPromise) {
		devBuildReloadPromise = reloadPluginInObsidian({ repoRoot, buildDev: true }).then(() => {});
	}
	await devBuildReloadPromise;
}

/** Toggles mobile emulation in `obsidian-narradin` via `obsidian dev:mobile` and awaits full reload + settle. */
export async function setObsidianMobileEmulation(enabled: boolean): Promise<void> {
	try {
		const pre = await runProbe<PluginStatusOutput>(
			'plugin-status',
			{ settle: false },
			{ throwOnError: false },
		);
		if (pre.ok && pre.data.isMobile === enabled) {
			return;
		}
	} catch {
		// Proceed with explicit toggle when pre-check cannot reach eval yet.
	}

	mobileEmulationDirty = true;
	await execObsidianCli(['dev:mobile', enabled ? 'on' : 'off']);
	// `obsidian dev:mobile` triggers an asynchronous full Electron window reload ("Reloading...");
	// wait briefly for unload to begin, then poll vault readiness and `plugin-status` until settled.
	await new Promise<void>((resolve) => setTimeout(resolve, 500));
	await ensureVaultReady({
		retries: 30,
		retryDelayMs: 300,
		failOnBlockingModal: false,
	});

	let lastErr: unknown = null;
	for (let attempt = 1; attempt <= 30; attempt++) {
		try {
			const post = await runProbe<PluginStatusOutput>(
				'plugin-status',
				{ settle: true },
				{ throwOnError: false },
			);
			if (post.ok && post.data.isMobile === enabled) {
				return;
			}
			lastErr = post.ok
				? new Error(
						`Expected app.isMobile=${String(enabled)}, saw ${String(post.data.isMobile)}`,
					)
				: new Error(`${post.error.code}: ${post.error.message}`);
		} catch (err) {
			lastErr = err;
		}
		await new Promise<void>((resolve) => setTimeout(resolve, 300));
	}
	throw new Error(
		`Timed out waiting for Obsidian mobile emulation (${String(enabled)}) reload to settle: ${
			lastErr instanceof Error ? lastErr.message : String(lastErr)
		}`,
	);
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
			if (entry.isDirectory()) walk(full);
			else if (entry.isFile() && entry.name.endsWith('.feature')) results.push(full);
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
		await ensureDevPluginReloaded(repoRoot);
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

		expect(afterState.remainingModals).toBe(0);
		expect(afterState.remainingSuggests).toBe(0);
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
		expect(teardownState.typesJsonDigest).toEqual(setupState.typesJsonDigest);
		console.info(
			'[Manual QA check] First-install Rhizome folder onboarding (Settings -> Rhizome auto-open + pulsing accent border on uninitialized data.json) is bypassed during automated BDD to keep authorFolderDigests invariant — verify once manually on a fresh vault.',
		);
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
