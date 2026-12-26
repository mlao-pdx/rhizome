import type {
	App,
	MarkdownPostProcessorContext,
	MarkdownRenderChild as ObsidianRenderChild,
	PluginManifest,
	TFile as ObsidianTFile,
} from 'obsidian';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import {
	appendCopyMarkdownButton,
	type BoxRect,
	computeTopRightButtonPlacement,
	COPY_MARKDOWN_FEEDBACK_MS,
	guardOrMarkRhizomeBlock,
	RHIZOME_BLOCK_ATTR,
	RHIZOME_NESTED_INERT_ATTR,
	RHIZOME_STANDBY_ATTR,
} from '../../src/adapters/codeblock-dom-controls';
import { getDevQuiescenceController } from '../../src/adapters/dev-quiescence';
import {
	createInlineOutputSpan,
	createInlineStagingElement,
	unwrapStagingToReadingElement,
} from '../../src/adapters/inline-dom';
import { processRhizomeCodeBlock } from '../../src/adapters/rhizome-codeblock';
import { processRhizomeSampleCodeBlock } from '../../src/adapters/rhizome-sample-workbench';
import RhizomePlugin from '../../src/main';
import { createFakeHostElement } from '../helpers/obsidian-fakes';
import { MockElement } from '../support/mock-dom';
import {
	createMockApp,
	createMockManifest,
	MarkdownRenderChild,
	MarkdownRenderer,
	TFile,
} from '../support/mock-obsidian-app';

function rect(left: number, top: number, width: number, height: number): BoxRect {
	return { left, top, width, height, right: left + width, bottom: top + height };
}

function makeFile(path: string): ObsidianTFile {
	const name = path.split('/').pop() ?? path;
	return Object.assign(new TFile(), {
		path,
		name,
		basename: name.replace(/\.md$/i, ''),
		extension: 'md',
		parent: { path: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '' },
		stat: { ctime: 1000, mtime: 2000, size: 64 },
	}) as unknown as ObsidianTFile;
}

async function createPluginHarness() {
	const files = [makeFile('Notes/Alpha.md')];
	const fileCache = new Map([['Notes/Alpha.md', { tags: [{ tag: '#item', position: {} }] }]]);
	const app = createMockApp({ files, markdownFiles: files, fileCache }) as App;
	const plugin = new RhizomePlugin(app, createMockManifest() as PluginManifest);
	await plugin.onload();
	return { app, plugin };
}

const mkCtx = () =>
	({
		sourcePath: 'Notes/Alpha.md',
		addChild: () => {},
		getSectionInfo: () => null,
	}) as unknown as MarkdownPostProcessorContext;

describe('codeblock-dom-controls', () => {
	it('computes sweep-left top-right button placement across zero, single, and multi-icon layouts', () => {
		const hostRect = rect(100, 200, 500, 120); // right = 600
		const buttonSize = { width: 28, height: 24 };
		expect(computeTopRightButtonPlacement({ hostRect, buttonSize, obstacleRects: [] })).toEqual(
			{ top: 4, right: 4 },
		);
		const editBtn = rect(566, 206, 28, 24);
		expect(
			computeTopRightButtonPlacement({ hostRect, buttonSize, obstacleRects: [editBtn] }),
		).toEqual({ top: 6, right: 38 });
		const pluginBtn = rect(534, 206, 28, 24);
		expect(
			computeTopRightButtonPlacement({
				hostRect,
				buttonSize,
				obstacleRects: [pluginBtn, editBtn],
			}),
		).toEqual({ top: 6, right: 70 });
		expect(
			computeTopRightButtonPlacement({
				hostRect,
				buttonSize,
				obstacleRects: [rect(108, 206, 48, 24), rect(560, 260, 32, 24)],
			}),
		).toEqual({ top: 4, right: 4 });

		// Tall right-edge leaf overlays (e.g., markdown-minimap's .minimap-hitbox spanning the pane height)
		// shift `right` past the overlay without distorting `top`
		const minimapHitbox = rect(580, 40, 64, 900);
		expect(
			computeTopRightButtonPlacement({
				hostRect,
				buttonSize,
				obstacleRects: [minimapHitbox],
			}),
		).toEqual({ top: 4, right: 24 });
	});

	it('discovers leaf-level .minimap-hitbox overlays inside .view-content and shifts Copy Markdown left of them', () => {
		const viewContent = new MockElement('div', { cls: 'view-content' });
		const hitbox = viewContent.createDiv({ cls: 'minimap-hitbox' }) as MockElement & {
			getBoundingClientRect?: () => BoxRect;
		};
		hitbox.getBoundingClientRect = () => rect(636.7, 123.7, 61.3, 33.1);
		const readingView = viewContent.createDiv({ cls: 'markdown-reading-view' });
		const elPre = readingView.createDiv({ cls: 'el-pre' });
		const blockEl = elPre.createDiv({ cls: 'block-language-rhizome' }) as MockElement & {
			getBoundingClientRect?: () => BoxRect;
		};
		blockEl.getBoundingClientRect = () => rect(57.2, 129.0, 598.0, 42.0); // right = 655.2

		const child = new MarkdownRenderChild(blockEl);
		const btn = appendCopyMarkdownButton(
			blockEl as unknown as HTMLElement,
			child as unknown as ObsidianRenderChild,
			() => '**Items**: item-alpha',
		) as unknown as MockElement;
		expect(btn.getCssProp('--rhizome-copy-top')).toBe('4px');
		expect(btn.getCssProp('--rhizome-copy-right')).toBe('23px');
		child.unload();
	});

	it('guards nested rhizome and rhizome-sample blocks inside [data-rhizome-block] and inline output wrappers', async () => {
		const { plugin } = await createPluginHarness();
		const renderSpy = vi.spyOn(MarkdownRenderer, 'render').mockImplementation(async () => {});

		try {
			const minimalEl = createFakeHostElement();
			expect(guardOrMarkRhizomeBlock(minimalEl, 'hi', 'rhizome')).toBe(false);
			const outerEl = new MockElement('div');
			expect(guardOrMarkRhizomeBlock(outerEl as unknown as HTMLElement, 'x', 'rhizome')).toBe(
				false,
			);
			expect(outerEl.getAttribute(RHIZOME_BLOCK_ATTR)).toBe('rhizome');
			const nestedEl = outerEl.createDiv({ cls: 'block-language-rhizome' });
			const ctx = mkCtx();
			const nestedSrc = '{% query q %}#item{% endquery %}{{ @query.q.size }}';
			await processRhizomeCodeBlock(
				nestedSrc,
				nestedEl as unknown as HTMLElement,
				ctx,
				plugin,
			);
			expect(nestedEl.getAttribute(RHIZOME_NESTED_INERT_ATTR)).toBe('true');
			expect(nestedEl.querySelector('pre.language-rhizome')).not.toBeNull();
			expect(nestedEl.querySelector('code.language-rhizome')?.textContent).toBe(nestedSrc);
			expect(plugin.activeQueryRoster.size).toBe(0);
			expect(renderSpy).not.toHaveBeenCalled();

			// Direct processRhizomeSampleCodeBlock inside inline output wrapper also stays inert
			expect(
				(createInlineOutputSpan(1) as unknown as MockElement).getAttribute(
					RHIZOME_BLOCK_ATTR,
				),
			).toBe('inline');
			const staging = createInlineStagingElement(1) as unknown as MockElement;
			expect(staging.getAttribute(RHIZOME_BLOCK_ATTR)).toBe('inline');
			staging.createEl('table');
			const unwrapped = unwrapStagingToReadingElement(staging as unknown as HTMLElement, 1);
			expect((unwrapped.el as unknown as MockElement).getAttribute(RHIZOME_BLOCK_ATTR)).toBe(
				'inline',
			);

			const nestedSample = (unwrapped.el as unknown as MockElement).createDiv({
				cls: 'block-language-rhizome-sample',
			});
			await processRhizomeSampleCodeBlock(
				'{{ 1 | plus: 2 }}',
				nestedSample as unknown as HTMLElement,
				ctx,
				plugin,
			);
			expect(nestedSample.getAttribute(RHIZOME_NESTED_INERT_ATTR)).toBe('true');
			expect(nestedSample.querySelector('code.language-rhizome-sample')?.textContent).toBe(
				'{{ 1 | plus: 2 }}',
			);
		} finally {
			renderSpy.mockRestore();
		}
	});

	it('mounts Copy Markdown only on healthy non-blank rhizome renders, copies exact markdown, swaps icon, and omits on standby/blank/error', async () => {
		vi.useFakeTimers();
		const writeText = vi.fn(async (_t: string) => {});
		const prevDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
		Object.defineProperty(globalThis, 'navigator', {
			configurable: true,
			value: { clipboard: { writeText } },
		});

		const { plugin } = await createPluginHarness();
		const renderSpy = vi
			.spyOn(MarkdownRenderer, 'render')
			.mockImplementation(async (_app, md, targetEl) => {
				(targetEl as MockElement).createDiv({ text: md });
			});

		try {
			const ctx = mkCtx();

			// 1. Blank/whitespace and syntax-error outputs omit Copy Markdown button
			const blankEl = new MockElement('div');
			await processRhizomeCodeBlock(
				'   \n  ',
				blankEl as unknown as HTMLElement,
				ctx,
				plugin,
			);
			expect(blankEl.querySelector('.rhizome-copy-markdown-button')).toBeNull();
			const errEl = new MockElement('div');
			await processRhizomeCodeBlock(
				'{% if unclosed %}',
				errEl as unknown as HTMLElement,
				ctx,
				plugin,
			);
			expect(errEl.querySelector('.rhizome-copy-markdown-button')).toBeNull();

			// 3. Healthy non-blank output -> mounts Copy Markdown button, stops propagation, copies & swaps icon
			const embedHost = new MockElement('div', { cls: 'cm-embed-block' }) as MockElement & {
				getBoundingClientRect?: () => BoxRect;
			};
			embedHost.getBoundingClientRect = () => rect(0, 0, 400, 80);
			const editBtn = embedHost.createDiv({ cls: 'edit-block-button' }) as MockElement & {
				getBoundingClientRect?: () => BoxRect;
			};
			editBtn.getBoundingClientRect = () => rect(366, 6, 28, 24);
			const okEl = embedHost.createDiv({ cls: 'block-language-rhizome' });
			await processRhizomeCodeBlock(
				'Hello **World**',
				okEl as unknown as HTMLElement,
				ctx,
				plugin,
			);
			const copyBtn = okEl.querySelector('.rhizome-copy-markdown-button')!;
			expect(copyBtn.getAttribute('data-icon')).toBe('copy');
			expect(copyBtn.getAttribute('data-tooltip')).toBe('Copy Markdown');
			expect(copyBtn.getCssProp('--rhizome-copy-top')).toBe('6px');
			expect(copyBtn.getCssProp('--rhizome-copy-right')).toBe('38px');
			for (const ev of ['mousedown', 'pointerdown', 'click']) {
				expect(copyBtn.dispatchEvent(ev).propagationStopped).toBe(true);
			}
			await Promise.resolve();
			await Promise.resolve();
			expect(writeText).toHaveBeenCalledWith('Hello **World**');
			expect(copyBtn.classList.contains('is-copied')).toBe(true);
			expect(copyBtn.getAttribute('data-icon')).toBe('check');
			expect(copyBtn.getAttribute('data-tooltip')).toBe('Copied!');
			vi.advanceTimersByTime(COPY_MARKDOWN_FEEDBACK_MS);
			expect(copyBtn.classList.contains('is-copied')).toBe(false);
			expect(copyBtn.getAttribute('data-icon')).toBe('copy');
			expect(copyBtn.getAttribute('data-tooltip')).toBe('Copy Markdown');

			// 4. Standby render mounts [!info] callout with zero Copy button, then mounts Copy button on commit
			const standbyObs: Array<{ standbyAttr: string | null; hasCopyBtn: boolean }> = [];
			renderSpy.mockImplementation(async (_app, md, targetEl) => {
				const mockEl = targetEl as MockElement;
				mockEl.createDiv({ text: md });
				if (md.includes('Please stand-by.')) {
					void Promise.resolve()
						.then(() => Promise.resolve())
						.then(() => {
							standbyObs.push({
								standbyAttr: mockEl.getAttribute(RHIZOME_STANDBY_ATTR),
								hasCopyBtn:
									mockEl.querySelector('.rhizome-copy-markdown-button') !== null,
							});
						});
				}
			});
			const standbyEl = new MockElement('div');
			const largeSrc = `{% assign "${'0123456789'.repeat(10)}" as c %}{% for i in (1..1005) %}{{ c }}{% endfor %}`;
			const cyclePromise = processRhizomeCodeBlock(
				largeSrc,
				standbyEl as unknown as HTMLElement,
				ctx,
				plugin,
			);
			await vi.advanceTimersByTimeAsync(64);
			await cyclePromise;
			expect(standbyObs).toEqual([{ standbyAttr: 'true', hasCopyBtn: false }]);
			expect(standbyEl.getAttribute(RHIZOME_STANDBY_ATTR)).toBeNull();
			expect(standbyEl.querySelector('.rhizome-copy-markdown-button')).not.toBeNull();

			// 5. DevQuiescenceController standby latch parks tracked cycles without blocking flushAndSettle
			const qc = getDevQuiescenceController({});
			qc.holdStandby();
			const tracked = qc.startTrackedCycle('codeblock.runCycle');
			expect(qc.hasPendingWork()).toBe(true);
			const ac = new AbortController();
			let resumed = false;
			const gatePromise = tracked.awaitStandbyIfHeld(ac.signal, ac.signal).then(() => {
				resumed = true;
			});
			expect(qc.hasPendingWork() || resumed).toBe(false);
			qc.releaseStandby();
			expect(qc.hasPendingWork()).toBe(true);
			await gatePromise;
			tracked.finish();
			expect(resumed && !qc.hasPendingWork()).toBe(true);
			qc.dispose();

			// 6. Unloading renderChild cleans up pending timer cleanly
			const unloadChild = new MarkdownRenderChild(okEl);
			const directBtn = appendCopyMarkdownButton(
				okEl as unknown as HTMLElement,
				unloadChild as unknown as ObsidianRenderChild,
				() => 'Next',
			);
			(directBtn as unknown as MockElement).dispatchEvent('click');
			await Promise.resolve();
			unloadChild.unload();
			vi.advanceTimersByTime(COPY_MARKDOWN_FEEDBACK_MS * 2);
		} finally {
			renderSpy.mockRestore();
			vi.useRealTimers();
			if (prevDesc) Object.defineProperty(globalThis, 'navigator', prevDesc);
		}
	});
});
