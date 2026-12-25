import { type App, Keymap, MarkdownRenderChild } from 'obsidian';
import type { PlotInteractivePayload } from '@core/templates';

function parsePlotPayload(raw: string | null): PlotInteractivePayload | null {
	if (!raw) return null;
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object') return null;
		const rec = parsed as Record<string, unknown>;
		if (
			typeof rec.plotLeft !== 'number' ||
			typeof rec.plotWidth !== 'number' ||
			typeof rec.plotTop !== 'number' ||
			typeof rec.plotBottom !== 'number' ||
			!Array.isArray(rec.density) ||
			!Array.isArray(rec.cdf) ||
			!Array.isArray(rec.xLabels) ||
			rec.cdf.length < 2 ||
			rec.xLabels.length !== rec.cdf.length
		) {
			return null;
		}
		return parsed as PlotInteractivePayload;
	} catch {
		return null;
	}
}

function clamp01(v: number): number {
	return v < 0 ? 0 : v > 1 ? 1 : v;
}

function mountSinglePlotChild(plotEl: HTMLElement, parentChild: MarkdownRenderChild): void {
	if (plotEl.dataset.rhizomePlotHydrated === 'true') return;
	const payload = parsePlotPayload(plotEl.getAttribute('data-rhizome-plot'));
	if (!payload) return;

	const svgEl = plotEl.querySelector('svg.rhizome-plot-svg');
	const crosshairEl = plotEl.querySelector('[data-plot-crosshair="true"]');
	const cursorLine = crosshairEl?.querySelector('line.rhizome-plot-cursor-line') ?? null;
	const cursorDot = crosshairEl?.querySelector('circle.rhizome-plot-cursor-dot') ?? null;
	const readoutEl = plotEl.querySelector<HTMLElement>('[data-plot-readout="true"]');
	if (!svgEl || !crosshairEl || !cursorLine || !cursorDot || !readoutEl) return;

	plotEl.dataset.rhizomePlotHydrated = 'true';
	const defaultReadout = readoutEl.textContent ?? '';
	const plotChild = new MarkdownRenderChild(plotEl);
	parentChild.addChild(plotChild);

	const updateAtClientX = (clientX: number): void => {
		const rect = svgEl.getBoundingClientRect();
		if (!(rect.width > 0)) return;
		const viewW = 560;
		const svgX = ((clientX - rect.left) / rect.width) * viewW;
		const norm = clamp01((svgX - payload.plotLeft) / payload.plotWidth);
		const bins = payload.cdf.length;
		const exactIdx = norm * (bins - 1);
		const lo = Math.floor(exactIdx);
		const hi = Math.min(bins - 1, lo + 1);
		const frac = exactIdx - lo;

		const cdfLo = Number(payload.cdf[lo] ?? 0);
		const cdfHi = Number(payload.cdf[hi] ?? cdfLo);
		const interpCdf = clamp01(cdfLo + frac * (cdfHi - cdfLo));

		const dLo = Number(payload.density[lo] ?? 0);
		const dHi = Number(payload.density[hi] ?? dLo);
		const interpDens = clamp01(dLo + frac * (dHi - dLo));

		const cx = payload.plotLeft + norm * payload.plotWidth;
		const cy = payload.plotBottom - interpDens * (payload.plotBottom - payload.plotTop);
		const xStr = String(Math.round(cx * 100) / 100);
		const yStr = String(Math.round(cy * 100) / 100);

		cursorLine.setAttribute('x1', xStr);
		cursorLine.setAttribute('x2', xStr);
		cursorDot.setAttribute('cx', xStr);
		cursorDot.setAttribute('cy', yStr);
		plotEl.classList.add('is-scrubbing');

		const nearestIdx = Math.max(0, Math.min(bins - 1, Math.round(exactIdx)));
		const xLabel = String(payload.xLabels[nearestIdx] ?? '');
		const lePct = Math.round(interpCdf * 1000) / 10;
		const gePct = Math.round((1 - interpCdf) * 1000) / 10;
		readoutEl.textContent = payload.isTemporal
			? `At ${xLabel}: ${String(lePct)}% chance on or before · ${String(gePct)}% after`
			: `At ${xLabel}: ${String(lePct)}% chance of ${xLabel} or less · ${String(gePct)}% chance of more`;
	};

	const clearCrosshair = (): void => {
		plotEl.classList.remove('is-scrubbing');
		readoutEl.textContent = defaultReadout;
	};

	plotChild.registerDomEvent(
		svgEl as unknown as HTMLElement,
		'pointermove',
		(evt: PointerEvent) => {
			updateAtClientX(evt.clientX);
		},
	);
	plotChild.registerDomEvent(
		svgEl as unknown as HTMLElement,
		'pointerdown',
		(evt: PointerEvent) => {
			evt.stopPropagation();
			updateAtClientX(evt.clientX);
		},
	);
	plotChild.registerDomEvent(svgEl as unknown as HTMLElement, 'pointerleave', () => {
		clearCrosshair();
	});
}

function wireDriverInternalLinks(
	containerEl: HTMLElement,
	renderChild: MarkdownRenderChild,
	app: App,
	sourcePath: string,
): void {
	const links = containerEl.querySelectorAll<HTMLAnchorElement>(
		'.rhizome-drivers a.internal-link[data-href]',
	);
	for (let i = 0; i < links.length; i++) {
		const anchor = links[i]!;
		if (anchor.dataset.rhizomeLinkWired === 'true') continue;
		anchor.dataset.rhizomeLinkWired = 'true';

		const openTarget = (evt: MouseEvent | KeyboardEvent): void => {
			const href = anchor.getAttribute('data-href');
			if (!href) return;
			evt.preventDefault();
			evt.stopPropagation();
			void app.workspace.openLinkText(href, sourcePath, Keymap.isModEvent(evt));
		};

		renderChild.registerDomEvent(anchor, 'click', (evt: MouseEvent) => {
			if (evt.button === 0) openTarget(evt);
		});
		renderChild.registerDomEvent(anchor, 'auxclick', (evt: MouseEvent) => {
			if (evt.button === 1) openTarget(evt);
		});
		renderChild.registerDomEvent(anchor, 'keydown', (evt: KeyboardEvent) => {
			if (evt.key === 'Enter') openTarget(evt);
		});
	}
}

/**
 * Attaches `MarkdownRenderChild`-scoped interactive hover/touch CDF crosshairs onto `.rhizome-plot`
 * elements and wires internal WikiLink navigation on `.rhizome-drivers` anchors inside `containerEl`.
 */
export function hydrateUncertainInteractiveElements(
	containerEl: HTMLElement,
	renderChild: MarkdownRenderChild,
	app: App,
	sourcePath: string,
): void {
	const plots = containerEl.querySelectorAll<HTMLElement>('.rhizome-plot[data-rhizome-plot]');
	for (let i = 0; i < plots.length; i++) {
		mountSinglePlotChild(plots[i]!, renderChild);
	}
	if (plotElMatchesSelf(containerEl)) {
		mountSinglePlotChild(containerEl, renderChild);
	}
	wireDriverInternalLinks(containerEl, renderChild, app, sourcePath);
}

function plotElMatchesSelf(el: HTMLElement): boolean {
	return el.classList.contains('rhizome-plot') && el.hasAttribute('data-rhizome-plot');
}
