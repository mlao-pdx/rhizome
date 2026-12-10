import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureVaultReady, execObsidianCli, runProbe } from '../../scripts/obsidian-ctl.mjs';
import {
	assertCleanDevErrors,
	ensureDevPluginReloaded,
	inspectScenarioEditor,
	inspectScenarioNoteDom,
	inspectScenarioOverlays,
	invokeBddCdpInput,
	invokeBddEditorSettings,
	invokeBddLifecycle,
	invokeBddUiOverlays,
	invokeBddVault,
	invokeObsidianCommand,
} from './bdd-harness';
import type {
	BddLifecycleAfterEachOutput,
	BddLifecycleSetupOutput,
	BddLifecycleTeardownOutput,
} from './probes/bdd-lifecycle';
import type { PluginStatusOutput } from './probes/plugin-status';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

describe('Chunk 0.4 — Live Rung 1 CDP focus invariance & afterEach overlay hygiene', () => {
	let setupState: BddLifecycleSetupOutput | null = null;

	beforeAll(async () => {
		await ensureDevPluginReloaded(REPO_ROOT);
		setupState = await invokeBddLifecycle<BddLifecycleSetupOutput>({ action: 'setup' });
		await assertCleanDevErrors('harness suite setup');
	});

	afterAll(async () => {
		if (!setupState) return;
		const teardownState = await invokeBddLifecycle<BddLifecycleTeardownOutput>({
			action: 'teardown',
			preRunSettings: setupState.preRunSettings,
			quarantinedPrefixes: setupState.quarantinedPrefixes,
			preRunActiveFilePath: setupState.preRunActiveFilePath,
			trackedAuthorFolders: setupState.trackedAuthorFolders,
		});
		await assertCleanDevErrors('harness suite teardown');
		expect(teardownState.finalSettings).toEqual(setupState.preRunSettings);
		expect(teardownState.authorFolderDigests).toEqual(setupState.authorFolderDigests);
	});

	it('dispatches Rung 1 CDP typing, Undo, and multi-range CM6 selections without stealing OS focus', async () => {
		expect(setupState).not.toBeNull();
		await invokeBddVault({
			action: 'seedNotes',
			notes: [
				{
					path: 'Test/harness-focus.md',
					content: '# Focus Check\n\nAlpha line\nBeta line\n',
				},
			],
		});
		await invokeBddEditorSettings({
			action: 'openNote',
			path: 'Test/harness-focus.md',
			mode: 'Live Preview',
		});
		await invokeBddEditorSettings({
			action: 'setCursor',
			path: 'Test/harness-focus.md',
			position: { line: 2, ch: 10 },
		});

		const typeRes = await invokeBddCdpInput({
			action: 'typeText',
			path: 'Test/harness-focus.md',
			target: 'editor',
			text: '!',
		});
		if (!typeRes.windowFocusedBefore) {
			expect(typeRes.windowFocusedAfter).toBe(false);
		}
		const afterType = await inspectScenarioEditor('Test/harness-focus.md');
		expect(afterType.cm6.value).toContain('Alpha line!');

		const undoRes = await invokeBddCdpInput({
			action: 'pressKey',
			path: 'Test/harness-focus.md',
			target: 'editor',
			key: 'Mod+z',
		});
		if (!undoRes.windowFocusedBefore) {
			expect(undoRes.windowFocusedAfter).toBe(false);
		}
		const afterUndo = await inspectScenarioEditor('Test/harness-focus.md');
		expect(afterUndo.cm6.value).not.toContain('Alpha line!');

		await invokeBddEditorSettings({
			action: 'setSelections',
			path: 'Test/harness-focus.md',
			ranges: [
				{ anchor: { line: 2, ch: 0 }, head: { line: 2, ch: 5 } },
				{ anchor: { line: 3, ch: 0 }, head: { line: 3, ch: 4 } },
			],
		});
		const multiSnap = await inspectScenarioEditor('Test/harness-focus.md');
		expect(multiSnap.cm6.selections.map((s) => s.selectedText)).toEqual(['Alpha', 'Beta']);

		const afterState = await invokeBddLifecycle<BddLifecycleAfterEachOutput>({
			action: 'afterEach',
			baselineSettings: setupState!.baselineSettings,
			quarantinedPrefixes: setupState!.quarantinedPrefixes,
		});
		expect(afterState.leakedTestCachePaths).toEqual([]);
		await assertCleanDevErrors('focus test afterEach');
	});

	it('cleans up leaked TemplatePickerModal, RhizomeInlineSuggest, Settings sub-page, and crash sentinels in afterEach', async () => {
		expect(setupState).not.toBeNull();
		await invokeBddEditorSettings({
			action: 'updateSetting',
			key: 'rhizomeFolder',
			value: 'Test/_rhizome',
		});
		await invokeBddVault({
			action: 'seedNotes',
			notes: [
				{
					path: 'Test/_rhizome/templates/Quick.md',
					content: '```rhizome\n{% target "Test/out.md" %}\nHello\n```\n',
				},
				{
					path: 'Test/harness-leak.md',
					content: '# Leak Host\n\n```rhizome\nHello block\n```\n\n',
				},
			],
		});
		await invokeBddEditorSettings({
			action: 'openNote',
			path: 'Test/harness-leak.md',
			mode: 'Live Preview',
		});

		await invokeBddEditorSettings({ action: 'seedQuarantine', path: 'Test/harness-leak.md' });
		const quarantinedSnap = await inspectScenarioNoteDom('Test/harness-leak.md');
		expect(quarantinedSnap.codeblocks[0]?.hasQuarantineCallout).toBe(true);
		expect(quarantinedSnap.codeblocks[0]?.hasRetryButton).toBe(true);
		await invokeBddEditorSettings({
			action: 'clickQuarantineRetry',
			path: 'Test/harness-leak.md',
		});
		const recoveredSnap = await inspectScenarioNoteDom('Test/harness-leak.md');
		expect(recoveredSnap.codeblocks[0]?.hasQuarantineCallout).toBe(false);
		expect(recoveredSnap.codeblocks[0]?.text).toContain('Hello block');

		// Re-seed sentinel + leave inline suggest, Settings Diagnostics sub-page, and TemplatePickerModal open.
		await invokeBddEditorSettings({ action: 'seedQuarantine', path: 'Test/harness-leak.md' });
		await invokeBddEditorSettings({
			action: 'setCursor',
			path: 'Test/harness-leak.md',
			position: { line: 6, ch: 0 },
		});
		await invokeBddCdpInput({
			action: 'typeText',
			path: 'Test/harness-leak.md',
			target: 'editor',
			text: '`lo',
		});
		await invokeBddUiOverlays({ action: 'openSettingsTab', tabId: 'rhizome' });
		await invokeBddUiOverlays({ action: 'openDiagnosticsSubPage' });
		await invokeObsidianCommand('rhizome:create-note-from-template');

		const openSnap = await inspectScenarioOverlays();
		expect(openSnap.settings.isOpen).toBe(true);
		expect(openSnap.settings.activeSubPageTitle).toBe('Diagnostics');
		expect(openSnap.modal?.kind).toBe('templatePicker');

		const afterState = await invokeBddLifecycle<BddLifecycleAfterEachOutput>({
			action: 'afterEach',
			baselineSettings: setupState!.baselineSettings,
			quarantinedPrefixes: setupState!.quarantinedPrefixes,
		});
		expect(afterState.closedSettings).toBe(true);
		expect(afterState.closedModals).toBeGreaterThanOrEqual(1);
		expect(afterState.purgedSentinels).toBeGreaterThanOrEqual(1);
		expect(afterState.remainingModals).toBe(0);
		expect(afterState.remainingSuggests).toBe(0);
		expect(afterState.leakedTestCachePaths).toEqual([]);
		expect(afterState.documentCacheDigest).toBe(setupState!.baselineDocumentCacheDigest);

		const cleanOverlays = await inspectScenarioOverlays();
		expect(cleanOverlays.modal).toBeNull();
		expect(cleanOverlays.settings.isOpen).toBe(false);
		expect(cleanOverlays.suggest.isOpen).toBe(false);
		await assertCleanDevErrors('overlay cleanup test afterEach');
	});

	it("auto-dismisses Obsidian About/Settings and What's new startup modals while failing fast on unknown user modals", async () => {
		expect(setupState).not.toBeNull();

		// 1. Open Obsidian's real Settings -> General ("about") tab + a simulated What's new release-notes modal.
		await invokeBddUiOverlays({ action: 'openSettingsTab', tabId: 'about' });
		await execObsidianCli([
			'eval',
			'code=(()=>{const c=document.body.createDiv({cls:"modal-container",attr:{"data-bdd-test-modal":"benign"}});c.createDiv({cls:"modal-bg"});const m=c.createDiv({cls:"modal"});const btn=m.createDiv({cls:"modal-close-button"});btn.addEventListener("click",()=>c.remove());m.createDiv({cls:"modal-title",text:"What\'s new in v1.15.1"});m.createDiv({cls:"modal-content release-notes-view",text:"Updated to 1.15.1"});return "ok";})()',
		]);

		const preflight = await ensureVaultReady();
		expect(preflight.closedSettings).toBe(true);
		expect(preflight.dismissedModals).toEqual(['Settings (about)', "What's new in v1.15.1"]);
		const statusProbe = await runProbe<PluginStatusOutput>(
			'plugin-status',
			{ settle: false },
			{ repoRoot: REPO_ROOT },
		);
		expect(statusProbe.ok).toBe(true);
		if (statusProbe.ok) {
			expect(statusProbe.data.isMobile).toBe(setupState!.wasMobile);
		}
		const afterBenign = await inspectScenarioOverlays();
		expect(afterBenign.settings.isOpen).toBe(false);
		expect(afterBenign.modal).toBeNull();

		// 2. Inject an unrecognized destructive user confirmation modal and verify both preflight and setup fail fast without clicking CTA.
		try {
			await execObsidianCli([
				'eval',
				'code=(()=>{const c=document.body.createDiv({cls:"modal-container",attr:{"data-bdd-test-modal":"blocking"}});const m=c.createDiv({cls:"modal"});m.createDiv({cls:"modal-title",text:"Delete important note?"});const b=m.createEl("button",{cls:"mod-warning",text:"Delete"});b.addEventListener("click",()=>{window.__bddClickedDanger=true;});return "ok";})()',
			]);

			await expect(ensureVaultReady({ retries: 2 })).rejects.toMatchObject({
				code: 'BLOCKING_MODAL_OPEN',
			});

			const setupBlocked = await runProbe(
				'bdd-lifecycle',
				{ action: 'setup' },
				{ repoRoot: REPO_ROOT, throwOnError: false },
			);
			expect(setupBlocked.ok).toBe(false);
			if (!setupBlocked.ok) {
				expect(setupBlocked.error.code).toBe('BLOCKING_MODAL_OPEN');
			}

			const dangerClicked = await execObsidianCli([
				'eval',
				'code=String(Boolean(window.__bddClickedDanger))',
			]);
			expect(dangerClicked.stdout).toContain('false');
		} finally {
			await execObsidianCli([
				'eval',
				'code=(()=>{document.querySelectorAll("[data-bdd-test-modal]").forEach((el)=>el.remove());delete window.__bddClickedDanger;return "cleaned";})()',
			]);
		}
		await assertCleanDevErrors('preflight modal guard test');
	});
});
