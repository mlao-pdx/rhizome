import {
	type MarkdownPostProcessorContext,
	MarkdownRenderChild,
	normalizePath,
	setIcon,
	setTooltip,
	TFile,
} from 'obsidian';
import {
	type CodeBlockCapabilityBadge,
	resolveCodeBlockAuthoringFolderKind,
	resolveDocumentCodeBlockCapabilities,
	type TemplateFolderConfig,
} from '@core/templates';
import type RhizomePlugin from '../main';
import type { AuthoringCapabilityStore } from './codeblock-capability-store';
import { RHIZOME_TOP_RIGHT_LAYOUT_EVENT } from './codeblock-dom-controls';
import {
	type BoxRect,
	computeTopRightButtonPlacement,
	DEFAULT_CAPABILITY_ICON_SLOT_WIDTH,
	DEFAULT_CAPABILITY_PILL_PADDING_X,
	DEFAULT_COPY_BUTTON_HEIGHT,
	isWithinTopBandObstacleBounds,
	TOP_RIGHT_OBSTACLE_SELECTOR,
} from './codeblock-placement';
import { isDoNotIndexFile } from './template-session';

export interface MountedCapabilityPillHandle {
	readonly pillEl: HTMLSpanElement;
	dispose(): void;
}

function dispatchTopRightLayoutRefresh(hoverHost: HTMLElement): void {
	const dispatchFn = (hoverHost as { dispatchEvent?: (evt: unknown) => unknown }).dispatchEvent;
	if (typeof dispatchFn !== 'function') return;
	try {
		if (typeof CustomEvent === 'function') {
			dispatchFn.call(hoverHost, new CustomEvent(RHIZOME_TOP_RIGHT_LAYOUT_EVENT));
			return;
		}
	} catch {
		// Fall back to MockElement (type, init) signature in unit tests
	}
	try {
		(hoverHost as unknown as { dispatchEvent: (t: string) => void }).dispatchEvent(
			RHIZOME_TOP_RIGHT_LAYOUT_EVENT,
		);
	} catch {
		// Ignore unsupported synthetic event dispatch
	}
}

/**
 * Renders a `.rhizome-codeblock-capability-pill` span containing one themed Lucide icon and
 * plain-English hover tooltip per badge in `badges`.
 */
export function buildCodeBlockCapabilityPillElement(
	badges: readonly CodeBlockCapabilityBadge[],
	extraClass?: string,
): HTMLSpanElement {
	const cls = extraClass
		? `rhizome-codeblock-capability-pill ${extraClass}`
		: 'rhizome-codeblock-capability-pill';
	const pillEl = createSpan({
		cls,
		attr: {
			'aria-label': `Codeblock capabilities: ${badges.map((b) => b.tooltip).join(' ')}`,
		},
	});
	for (const badge of badges) {
		const iconEl = pillEl.createSpan({
			cls: `rhizome-codeblock-capability-item rhizome-icon rhizome-icon-${badge.color}`,
			attr: {
				'data-capability-icon': badge.icon,
				'data-capability-color': badge.color,
				'aria-label': badge.tooltip,
			},
		});
		setIcon(iconEl, badge.icon);
		setTooltip(iconEl, badge.tooltip, { placement: 'top', delay: 100 });
	}
	return pillEl;
}

/**
 * Mounts a capability pill in the top-right band of a collapsed Live Preview `.cm-embed-block`
 * (returning `null` in Reading view where no `.cm-embed-block` ancestor exists or when `badges` is empty).
 */
export function appendLivePreviewEmbedCapabilityPill(
	containerEl: HTMLElement,
	renderChild: MarkdownRenderChild,
	badges: readonly CodeBlockCapabilityBadge[],
): HTMLSpanElement | null {
	if (badges.length === 0) return null;
	const embedAncestor =
		typeof containerEl.closest === 'function'
			? containerEl.closest<HTMLElement>('.cm-embed-block')
			: null;
	if (!embedAncestor) return null;

	const pillEl = buildCodeBlockCapabilityPillElement(
		badges,
		'rhizome-codeblock-capability-pill-embed',
	);
	containerEl.appendChild(pillEl);

	const parentEl = (embedAncestor as { parentElement?: HTMLElement | null }).parentElement;
	const hoverHost = parentEl?.classList?.contains?.('el-pre') ? parentEl : embedAncestor;
	const fallbackWidth =
		DEFAULT_CAPABILITY_PILL_PADDING_X + badges.length * DEFAULT_CAPABILITY_ICON_SLOT_WIDTH;

	const syncPlacement = (): void => {
		if (typeof embedAncestor.getBoundingClientRect !== 'function') return;
		const hostRect = embedAncestor.getBoundingClientRect();
		const pillRect =
			typeof pillEl.getBoundingClientRect === 'function'
				? pillEl.getBoundingClientRect()
				: { width: fallbackWidth, height: DEFAULT_COPY_BUTTON_HEIGHT };
		const effWidth = pillRect.width > 0 ? pillRect.width : fallbackWidth;
		const effHeight = pillRect.height > 0 ? pillRect.height : DEFAULT_COPY_BUTTON_HEIGHT;
		const ownerWin = (hoverHost as { ownerDocument?: { defaultView?: Window | null } })
			.ownerDocument?.defaultView;
		const queryAllFn = (
			hoverHost as { querySelectorAll?: (selector: string) => ArrayLike<HTMLElement> }
		).querySelectorAll;
		const candidates =
			typeof queryAllFn === 'function'
				? Array.from(queryAllFn.call(hoverHost, TOP_RIGHT_OBSTACLE_SELECTOR))
				: [];
		const obstacleRects: BoxRect[] = [];
		for (const cand of candidates) {
			if (
				cand === pillEl ||
				cand.classList?.contains?.('rhizome-codeblock-capability-pill') ||
				cand.classList?.contains?.('rhizome-copy-markdown-button')
			) {
				continue;
			}
			if (typeof cand.getBoundingClientRect !== 'function') continue;
			const r = cand.getBoundingClientRect();
			if (!isWithinTopBandObstacleBounds(r, hostRect.top)) continue;
			if (
				ownerWin?.getComputedStyle &&
				ownerWin.getComputedStyle(cand).visibility === 'hidden'
			) {
				continue;
			}
			obstacleRects.push(r);
		}
		const placement = computeTopRightButtonPlacement({
			hostRect,
			buttonSize: { width: effWidth, height: effHeight },
			obstacleRects,
		});
		if (typeof pillEl.setCssProps === 'function') {
			pillEl.setCssProps({
				'--rhizome-cap-top': `${placement.top}px`,
				'--rhizome-cap-right': `${placement.right}px`,
			});
		}
	};
	syncPlacement();
	dispatchTopRightLayoutRefresh(hoverHost);

	const stopEvent = (evt: Event): void => {
		evt.stopPropagation();
	};
	const pointerEvents = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'] as const;
	const hoverEvents = ['pointerenter', 'focusin'] as const;
	if (typeof hoverHost.addEventListener === 'function') {
		for (const ev of hoverEvents) hoverHost.addEventListener(ev, syncPlacement);
	}
	if (typeof pillEl.addEventListener === 'function') {
		for (const ev of pointerEvents) pillEl.addEventListener(ev, stopEvent);
	}
	renderChild.register(() => {
		if (typeof hoverHost.removeEventListener === 'function') {
			for (const ev of hoverEvents) hoverHost.removeEventListener(ev, syncPlacement);
		}
		if (typeof pillEl.removeEventListener === 'function') {
			for (const ev of pointerEvents) pillEl.removeEventListener(ev, stopEvent);
		}
		dispatchTopRightLayoutRefresh(hoverHost);
	});
	return pillEl;
}

/**
 * Resolves and mounts the collapsed Live Preview capability pill for a rendered `rhizome` or
 * `rhizome-sample` codeblock via `ctx.getSectionInfo(containerEl)`.
 */
export function mountResolvedLivePreviewEmbedCapabilityPill(params: {
	readonly containerEl: HTMLElement;
	readonly renderChild: MarkdownRenderChild;
	readonly ctx: MarkdownPostProcessorContext;
	readonly sourcePath: string;
	readonly folderConfig: TemplateFolderConfig;
	readonly capabilityStore?: AuthoringCapabilityStore | undefined;
	readonly isIgnoredPath?: ((path: string) => boolean) | undefined;
}): HTMLSpanElement | null {
	const { containerEl, renderChild, ctx, sourcePath, folderConfig, capabilityStore } = params;
	if (!sourcePath || typeof ctx.getSectionInfo !== 'function') return null;
	const folderKind = resolveCodeBlockAuthoringFolderKind(sourcePath, folderConfig);
	if (folderKind === 'note') return null;
	if (params.isIgnoredPath?.(sourcePath) === true) return null;

	const section = ctx.getSectionInfo(containerEl);
	if (
		!section ||
		typeof section.text !== 'string' ||
		typeof section.lineStart !== 'number' ||
		section.lineStart < 0
	) {
		return null;
	}
	const liveText = capabilityStore
		? capabilityStore.resolveLiveHostText(sourcePath, section.text)
		: section.text;
	const badges = capabilityStore
		? capabilityStore.resolveBlockCapabilitiesAtLine(sourcePath, liveText, section.lineStart)
		: (resolveDocumentCodeBlockCapabilities(
				folderKind,
				liveText,
				folderConfig,
				undefined,
				sourcePath,
			).find((e) => e.fenceStartLine === section.lineStart + 1)?.badges ?? []);
	return appendLivePreviewEmbedCapabilityPill(containerEl, renderChild, badges);
}

/**
 * Creates a reusable `syncCapabilityPill(sourcePath)` callback bound to `plugin`, `containerEl`,
 * `outerChild`, and `ctx` for `CodeBlockMountController`, subscribing to live sibling-block and
 * partial/layout edits via `plugin.capabilityStore`.
 */
export function createMountedCapabilityPillSyncer(
	plugin: RhizomePlugin,
	containerEl: HTMLElement,
	outerChild: MarkdownRenderChild,
	ctx: MarkdownPostProcessorContext,
	outerSignal: AbortSignal,
): (sourcePath: string) => void {
	let activeHandle: MountedCapabilityPillHandle | null = null;
	let trackedSourcePath = '';
	const remount = (sourcePath: string): void => {
		trackedSourcePath = sourcePath;
		activeHandle?.dispose();
		activeHandle = null;
		if (outerSignal.aborted || sourcePath.length === 0) return;
		activeHandle = mountLivePreviewEmbedCapabilityPillForBlock(
			plugin,
			containerEl,
			outerChild,
			ctx,
			sourcePath,
		);
	};
	plugin.capabilityStore?.subscribeEmbedRefresh((targetHostPath) => {
		if (outerSignal.aborted || trackedSourcePath.length === 0) return;
		if (
			targetHostPath === null ||
			targetHostPath === trackedSourcePath ||
			normalizePath(targetHostPath) === normalizePath(trackedSourcePath)
		) {
			remount(trackedSourcePath);
		}
	}, outerSignal);
	return remount;
}

export function mountLivePreviewEmbedCapabilityPillForBlock(
	plugin: RhizomePlugin,
	containerEl: HTMLElement,
	outerChild: MarkdownRenderChild,
	ctx: MarkdownPostProcessorContext,
	sourcePath: string,
): MountedCapabilityPillHandle | null {
	const pillChild = new MarkdownRenderChild(containerEl);
	outerChild.addChild(pillChild);
	const pillEl = mountResolvedLivePreviewEmbedCapabilityPill({
		containerEl,
		renderChild: pillChild,
		ctx,
		sourcePath,
		folderConfig: {
			rhizomeFolder: plugin.settings.rhizomeFolder,
			configDir: plugin.app.vault.configDir,
		},
		capabilityStore: plugin.capabilityStore,
		isIgnoredPath: (path) => {
			const f = plugin.app.vault.getAbstractFileByPath(path);
			return f instanceof TFile ? isDoNotIndexFile(plugin.app, f) : false;
		},
	});
	if (!pillEl) {
		outerChild.removeChild(pillChild);
		return null;
	}
	return {
		pillEl,
		dispose: () => {
			pillEl.remove();
			outerChild.removeChild(pillChild);
		},
	};
}
