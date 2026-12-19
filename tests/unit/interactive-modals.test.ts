import type { App } from 'obsidian';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import { durationSpanFromStep } from '@core/search';
import { DurationDrop, TemporalDrop, TemplateInputState } from '@core/templates';
import type {
	PromptFieldDescriptor,
	SuggestRequestDescriptor,
} from '@ports/interactive-input-port';
import { getDevQuiescenceController } from '../../src/adapters/dev-quiescence';
import { toVaultQueryMatch } from '../../src/adapters/vault-query-runner';
import { ObsidianInteractiveInputAdapter } from '../../src/ui/obsidian-interactive-input-adapter';
import { openModalWithUnloadSignal } from '../../src/ui/modal-lifecycle';
import { PromptModal } from '../../src/ui/prompt-modal';
import {
	formatSuggestCandidate,
	SuggestMultipleModal,
	SuggestSingleModal,
} from '../../src/ui/suggest-modal';
import { TemplateErrorModal } from '../../src/ui/template-error-modal';
import { TemplatePickerModal } from '../../src/ui/template-picker-modal';
import type { MockElement } from '../support/mock-dom';
import {
	createdSettings,
	createMockApp,
	type Modal as MockModal,
	openedModals,
	TFile,
} from '../support/mock-obsidian-app';
import { makeTestNote } from './template-input-state.arbitraries';

function mockEl(el: unknown): MockElement {
	return el as MockElement;
}

describe('Chunk 4.2 — PromptModal, SuggestModal, & ObsidianInteractiveInputAdapter', () => {
	let app: App;

	beforeEach(() => {
		openedModals.length = 0;
		createdSettings.length = 0;
		app = createMockApp() as App;
	});

	describe('PromptModal', () => {
		it('renders all 6 field types, focuses/selects first text input, configures date/datetime precision, and submits typed values', async () => {
			const fields: readonly PromptFieldDescriptor[] = [
				{
					type: 'text',
					segments: ['scene', 'title'],
					canonicalPath: 'scene.title',
					label: 'Scene › Title',
					defaultValue: 'Act I',
				},
				{
					type: 'multiline',
					segments: ['summary'],
					canonicalPath: 'summary',
					label: 'Summary',
					defaultValue: 'Line 1\nLine 2',
				},
				{
					type: 'number',
					segments: ['tension'],
					canonicalPath: 'tension',
					label: 'Tension',
					defaultValue: 7.5,
				},
				{
					type: 'checkbox',
					segments: ['draft'],
					canonicalPath: 'draft',
					label: 'Draft',
					defaultValue: true,
				},
				{
					type: 'date',
					segments: ['shootDate'],
					canonicalPath: 'shootDate',
					label: 'Shoot Date',
					defaultValue: '2026-12-15',
				},
				{
					type: 'datetime',
					segments: ['callTime'],
					canonicalPath: 'callTime',
					label: 'Call Time',
					defaultValue: '2026-12-15T08:30:45',
				},
				{
					type: 'datetime',
					segments: ['wrapTime'],
					canonicalPath: 'wrapTime',
					label: 'Wrap Time',
					defaultValue: '2026-12-15T17:00',
				},
			];

			const adapter = new ObsidianInteractiveInputAdapter(app);
			const resultPromise = adapter.promptFields(fields);
			const rawModal = openedModals.at(-1) as MockModal;
			expect(rawModal).toBeInstanceOf(PromptModal);
			const contentEl = rawModal.contentEl;

			const rows = contentEl.querySelectorAll('.rhizome-prompt-row');
			expect(rows).toHaveLength(7);
			expect(rows[0]?.getAttribute('data-rhizome-prompt-path')).toBe('scene.title');
			expect(rows[0]?.getAttribute('data-rhizome-prompt-label')).toBe('Scene › Title');

			const firstInput = mockEl(rows[0]?.querySelector('input'));
			expect(firstInput.focused).toBe(true);
			expect(firstInput.selected).toBe(true);
			expect(firstInput.value).toBe('Act I');
			firstInput.value = 'Act II';

			const multilineTa = mockEl(rows[1]?.querySelector('textarea'));
			expect(multilineTa.value).toBe('Line 1\nLine 2');
			// Plain Enter inside multiline must not submit the modal
			contentEl.querySelector('form')?.dispatchEvent('keydown', {
				key: 'Enter',
				target: multilineTa,
				metaKey: false,
				ctrlKey: false,
				shiftKey: false,
				isComposing: false,
			});
			expect(rawModal.isOpen).toBe(true);
			multilineTa.value = 'Updated line 1\nUpdated line 2';

			const dateInput = mockEl(rows[4]?.querySelector('input'));
			expect(dateInput.max).toBe('9999-12-31');

			const secDtInput = mockEl(rows[5]?.querySelector('input'));
			expect(secDtInput.step).toBe('1');
			expect(secDtInput.max).toBe('9999-12-31T23:59:59');

			const minDtInput = mockEl(rows[6]?.querySelector('input'));
			expect(minDtInput.step).toBe('');
			expect(minDtInput.max).toBe('9999-12-31T23:59');

			// Mod+Enter submits from anywhere in the form, including multiline
			contentEl.querySelector('form')?.dispatchEvent('keydown', {
				key: 'Enter',
				target: multilineTa,
				metaKey: true,
				ctrlKey: false,
				shiftKey: false,
				isComposing: false,
			});

			const res = await resultPromise;
			expect(res).toEqual({
				cancelled: false,
				values: [
					'Act II',
					'Updated line 1\nUpdated line 2',
					7.5,
					true,
					'2026-12-15',
					'2026-12-15T08:30:45',
					'2026-12-15T17:00',
				],
			});
		});

		it('submits blank number/date/datetime as null, blocks invalid numeric input inline until fixed, and cancels on Escape', async () => {
			const fields: readonly PromptFieldDescriptor[] = [
				{
					type: 'number',
					segments: ['score'],
					canonicalPath: 'score',
					label: 'Score',
					defaultValue: null,
				},
				{
					type: 'date',
					segments: ['due'],
					canonicalPath: 'due',
					label: 'Due',
					defaultValue: null,
				},
				{
					type: 'datetime',
					segments: ['at'],
					canonicalPath: 'at',
					label: 'At',
					defaultValue: null,
				},
			];

			const adapter = new ObsidianInteractiveInputAdapter(app);
			const p1 = adapter.promptFields(fields);
			const m1 = openedModals.at(-1) as MockModal;
			const numInput = mockEl(
				m1.contentEl.querySelectorAll('.rhizome-prompt-row')[0]!.querySelector('input'),
			);

			// Non-numeric text triggers inline error and keeps modal open
			numInput.value = 'not-a-number';
			numInput.dispatchEvent('keydown', {
				key: 'Enter',
				target: numInput,
				shiftKey: false,
				isComposing: false,
			});
			expect(m1.isOpen).toBe(true);
			expect(
				m1.contentEl.querySelector('.rhizome-prompt-field-error')?.textContent,
			).toContain('valid number');

			// Chromium badInput validity also blocks submission
			numInput.value = '';
			numInput.validity = { badInput: true };
			numInput.dispatchEvent('keydown', {
				key: 'Enter',
				target: numInput,
				shiftKey: false,
				isComposing: false,
			});
			expect(m1.isOpen).toBe(true);

			// Clearing to valid blank submits null across number, date, and datetime
			numInput.validity = { badInput: false };
			numInput.dispatchEvent('input', {});
			expect(m1.contentEl.querySelector('.rhizome-prompt-field-error')).toBeNull();
			numInput.dispatchEvent('keydown', {
				key: 'Enter',
				target: numInput,
				shiftKey: false,
				isComposing: false,
			});
			expect(await p1).toEqual({ cancelled: false, values: [null, null, null] });

			// Escape cancels idempotently
			const p2 = adapter.promptFields(fields);
			const m2 = openedModals.at(-1) as MockModal;
			m2.contentEl.querySelector('form')?.dispatchEvent('keydown', {
				key: 'Escape',
				target: m2.contentEl,
				isComposing: false,
			});
			expect(await p2).toEqual({ cancelled: true });
		});
	});

	describe('SuggestSingleModal & SuggestMultipleModal', () => {
		it('formats note vs scalar/temporal/duration candidates and handles selectSuggestion close->onClose ordering', async () => {
			const ada = toVaultQueryMatch(makeTestNote('Cast/Main/Ada.md'));
			const rootNote = toVaultQueryMatch(makeTestNote('Home.md'));
			const temporal = new TemporalDrop({
				start: Date.UTC(2026, 11, 15, 0, 0, 0),
				end: Date.UTC(2026, 11, 16, 0, 0, 0),
				grain: 'day',
				isRange: false,
				timeZone: 'UTC',
				referenceTimeMs: Date.UTC(2026, 11, 15, 12, 0, 0),
				raw: '2026-12-15',
			});
			const duration = new DurationDrop(durationSpanFromStep(2, 'd')!, 'en');

			expect(formatSuggestCandidate(ada, 0)).toMatchObject({
				title: 'Ada',
				subtitle: 'Cast/Main',
				searchText: 'Ada Cast/Main/Ada',
			});
			expect(formatSuggestCandidate(rootNote, 1)).toMatchObject({
				title: 'Home',
				subtitle: null,
				searchText: 'Home',
			});
			expect(formatSuggestCandidate(temporal, 2).title).toBe('2026-12-15');
			expect(formatSuggestCandidate(duration, 3).title).toBe('2d');

			const req: SuggestRequestDescriptor<typeof ada> = {
				segments: ['lead'],
				canonicalPath: 'lead',
				label: 'Lead',
				candidates: [ada, rootNote],
				initialSelectedIndices: [1],
			};

			const adapter = new ObsidianInteractiveInputAdapter(app);
			const p = adapter.suggestSingle(req);
			const modal = openedModals.at(-1) as unknown as SuggestSingleModal<typeof ada>;
			expect(modal).toBeInstanceOf(SuggestSingleModal);

			// Initial highlight seeded to index 1
			const renderedItems = mockEl(modal.resultContainerEl).querySelectorAll(
				'.suggestion-item',
			);
			expect(renderedItems[0]?.classList.contains('is-selected')).toBe(false);
			expect(renderedItems[1]?.classList.contains('is-selected')).toBe(true);

			// Exercise real Obsidian selectSuggestion (calls close() -> onClose() before onChooseItem)
			const matches = modal.getSuggestions('Cast/Main');
			expect(matches).toHaveLength(1);
			modal.selectSuggestion(matches[0]!, {} as KeyboardEvent);

			const res = await p;
			expect(res).toEqual({ cancelled: false, value: ada });
		});

		it('supports multi-select filtering (leaving Space unbound), keyboard/click toggling, candidate-order preservation, 0-candidate empty state, and Escape', async () => {
			const ada = toVaultQueryMatch(makeTestNote('Cast/Ada.md'));
			const bob = toVaultQueryMatch(makeTestNote('Cast/Bob Lovelace.md'));
			const cy = toVaultQueryMatch(makeTestNote('Cast/Cy.md'));

			const adapter = new ObsidianInteractiveInputAdapter(app);
			const p = adapter.suggestMultiple({
				segments: ['cast'],
				canonicalPath: 'cast',
				label: 'Cast',
				candidates: [ada, bob, cy],
				initialSelectedIndices: [2], // Cy pre-checked!
			});
			const modal = openedModals.at(-1) as MockModal;
			expect(modal).toBeInstanceOf(SuggestMultipleModal);
			const root = modal.contentEl.querySelector('.rhizome-suggest-multi')!;
			const filterInput = root.querySelector('.rhizome-suggest-multi-filter')!;

			// Space inside filter input does NOT toggle Cy or any other item
			filterInput.value = 'Bob Lovelace';
			filterInput.dispatchEvent('input', {});
			root.dispatchEvent('keydown', {
				key: ' ',
				target: filterInput,
				isComposing: false,
			});
			const filteredItems = root.querySelectorAll('.rhizome-suggest-multi-item');
			expect(filteredItems).toHaveLength(1);
			expect(filteredItems[0]?.getAttribute('data-checked')).toBe('false');

			// Tab toggles highlighted filtered candidate (Bob, index 1)
			root.dispatchEvent('keydown', {
				key: 'Tab',
				target: filterInput,
				shiftKey: false,
				metaKey: false,
				ctrlKey: false,
				altKey: false,
				isComposing: false,
			});
			expect(
				root
					.querySelectorAll('.rhizome-suggest-multi-item')[0]
					?.getAttribute('data-checked'),
			).toBe('true');

			// Clear filter, toggle Ada (highlighted at pos 0) via Enter, navigate & uncheck Bob (pos 1) via click without rebuilding row DOM nodes!
			filterInput.value = '';
			filterInput.dispatchEvent('input', {});
			const rowsBeforeInteraction = root.querySelectorAll('.rhizome-suggest-multi-item');
			root.dispatchEvent('keydown', {
				key: 'Enter',
				target: filterInput,
				metaKey: false,
				ctrlKey: false,
				isComposing: false,
			});
			root.dispatchEvent('keydown', {
				key: 'ArrowDown',
				target: filterInput,
				isComposing: false,
			});
			const listEl = root.querySelector('.rhizome-suggest-multi-list')!;
			listEl.dispatchEvent('click', { target: rowsBeforeInteraction[1] });
			const rowsAfterInteraction = root.querySelectorAll('.rhizome-suggest-multi-item');
			expect(rowsAfterInteraction[0]).toBe(rowsBeforeInteraction[0]);
			expect(rowsAfterInteraction[1]).toBe(rowsBeforeInteraction[1]);

			// Confirm via Mod+Enter -> returns [ada, cy] in original candidate order (0, 2) even though Cy was checked first!
			root.dispatchEvent('keydown', {
				key: 'Enter',
				target: filterInput,
				metaKey: false,
				ctrlKey: true,
				isComposing: false,
			});
			const res = await p;
			expect(res.cancelled).toBe(false);
			if (!res.cancelled) {
				expect(Object.isFrozen(res.values)).toBe(true);
				expect(res.values).toEqual([ada, cy]);
			}

			// 0-candidate multiple: true allows Enter to submit [] directly
			const pEmpty = adapter.suggestMultiple({
				segments: ['tags'],
				canonicalPath: 'tags',
				label: 'Tags',
				candidates: [],
			});
			const emptyModal = openedModals.at(-1) as MockModal;
			const emptyRoot = emptyModal.contentEl.querySelector('.rhizome-suggest-multi')!;
			expect(emptyRoot.querySelector('.rhizome-suggest-multi-empty')?.textContent).toContain(
				'No items available.',
			);
			const emptyInput = emptyRoot.querySelector('.rhizome-suggest-multi-filter')!;
			emptyRoot.dispatchEvent('keydown', {
				key: 'Enter',
				target: emptyInput,
				metaKey: false,
				ctrlKey: false,
				isComposing: false,
			});
			expect(await pEmpty).toEqual({ cancelled: false, values: [] });
		});

		it('resolves initial selection indices from prior/touched TemplateInputState and parks DevTrackedCycle tickets while open', async () => {
			const adaV1 = toVaultQueryMatch(makeTestNote('Cast/Ada.md'));
			const adaV2 = toVaultQueryMatch(makeTestNote('Cast/Ada.md'));
			const bob = toVaultQueryMatch(makeTestNote('Cast/Bob.md'));

			const state = TemplateInputState.withPriorDefaults({
				lead: adaV1,
				ensemble: [bob, adaV1],
			});
			expect(state.resolveSuggestInitialSelection(['lead'], [bob, adaV2], false)).toEqual([
				1,
			]);
			expect(state.resolveSuggestInitialSelection(['ensemble'], [bob, adaV2], true)).toEqual([
				0, 1,
			]);

			const qCtrl = getDevQuiescenceController(app);
			const cycle = qCtrl.startTrackedCycle('test.modal');
			expect(qCtrl.hasPendingWork()).toBe(true);

			const adapter = new ObsidianInteractiveInputAdapter(app, {
				wrapModalWait: (fn) => cycle.awaitUserModal(fn),
			});
			const pending = adapter.promptFields([
				{
					type: 'text',
					segments: ['name'],
					canonicalPath: 'name',
					label: 'Name',
					defaultValue: 'A',
				},
			]);
			// While modal is open, ticket is released so devFlushAndSettle does not hang!
			expect(qCtrl.hasPendingWork()).toBe(false);

			openedModals.at(-1)?.close();
			const out = await pending;
			expect(out).toEqual({ cancelled: true });
			// Ticket is re-acquired before continuing Pass 2 until cycle.finish()!
			expect(qCtrl.hasPendingWork()).toBe(true);
			cycle.finish();
			expect(qCtrl.hasPendingWork()).toBe(false);
		});

		it('auto-closes open PromptModal, SuggestSingleModal, and SuggestMultipleModal on signal abort and cleans up abort listeners', async () => {
			// 1. PromptModal open -> signal aborts -> closes modal and resolves cancelled: true
			const ac1 = new AbortController();
			const adapter1 = new ObsidianInteractiveInputAdapter(app, { signal: ac1.signal });
			const pPrompt = adapter1.promptFields([
				{
					type: 'text',
					segments: ['title'],
					canonicalPath: 'title',
					label: 'Title',
					defaultValue: '',
				},
			]);
			const mPrompt = openedModals.at(-1)!;
			expect(mPrompt.isOpen).toBe(true);
			ac1.abort();
			expect(mPrompt.isOpen).toBe(false);
			expect(await pPrompt).toEqual({ cancelled: true });

			// Already-aborted signal returns cancelled: true without opening a modal
			const priorModalCount = openedModals.length;
			expect(await adapter1.promptFields([])).toEqual({ cancelled: true });
			expect(openedModals.length).toBe(priorModalCount);

			// 2. SuggestSingleModal open -> signal aborts -> closes modal and resolves cancelled: true
			const ac2 = new AbortController();
			const adapter2 = new ObsidianInteractiveInputAdapter(app, { signal: ac2.signal });
			const pSingle = adapter2.suggestSingle({
				segments: ['pick'],
				canonicalPath: 'pick',
				label: 'Pick',
				candidates: ['alpha', 'beta'],
			});
			const mSingle = openedModals.at(-1)!;
			expect(mSingle.isOpen).toBe(true);
			ac2.abort();
			expect(mSingle.isOpen).toBe(false);
			expect(await pSingle).toEqual({ cancelled: true });

			// 3. SuggestMultipleModal open -> signal aborts -> closes modal and resolves cancelled: true
			const ac3 = new AbortController();
			const adapter3 = new ObsidianInteractiveInputAdapter(app, { signal: ac3.signal });
			const pMulti = adapter3.suggestMultiple({
				segments: ['picks'],
				canonicalPath: 'picks',
				label: 'Picks',
				candidates: ['alpha', 'beta'],
			});
			const mMulti = openedModals.at(-1)!;
			expect(mMulti.isOpen).toBe(true);
			ac3.abort();
			expect(mMulti.isOpen).toBe(false);
			expect(await pMulti).toEqual({ cancelled: true });

			// 4. Normal close removes abort listener cleanly before abort fires later
			const ac4 = new AbortController();
			const removeSpy = vi.spyOn(ac4.signal, 'removeEventListener');
			const adapter4 = new ObsidianInteractiveInputAdapter(app, { signal: ac4.signal });
			const pNormal = adapter4.suggestSingle({
				segments: ['pick'],
				canonicalPath: 'pick',
				label: 'Pick',
				candidates: ['alpha'],
			});
			openedModals.at(-1)?.close();
			expect(await pNormal).toEqual({ cancelled: true });
			expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
			ac4.abort();

			// 5. openModalWithUnloadSignal closes TemplatePickerModal & TemplateErrorModal on abort and cleans up on manual close
			const acPicker = new AbortController();
			const picker = new TemplatePickerModal(app, [], 'newNote', () => {});
			openModalWithUnloadSignal(picker, acPicker.signal);
			expect((picker as unknown as MockModal).isOpen).toBe(true);
			acPicker.abort();
			expect((picker as unknown as MockModal).isOpen).toBe(false);

			const acErr = new AbortController();
			const removeErrSpy = vi.spyOn(acErr.signal, 'removeEventListener');
			const fakeTplFile = Object.assign(new TFile(), {
				path: 'Templates/Broken.md',
				basename: 'Broken',
			}) as unknown as import('obsidian').TFile;
			const errModal = new TemplateErrorModal(app, {
				title: 'Cannot create note',
				templateFile: fakeTplFile,
				errorGroups: [],
			});
			openModalWithUnloadSignal(errModal, acErr.signal);
			expect((errModal as unknown as MockModal).isOpen).toBe(true);
			errModal.close();
			expect((errModal as unknown as MockModal).isOpen).toBe(false);
			expect(removeErrSpy).toHaveBeenCalledWith('abort', expect.any(Function));
		});
	});
});
