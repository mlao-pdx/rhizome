import { type App, Keymap, MarkdownRenderChild } from 'obsidian';
import type { FanPlotInteractivePayload, PlotInteractivePayload } from '@core/templates';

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

function parseFanPlotPayload(raw: string | null): FanPlotInteractivePayload | null {
	if (!raw) return null;
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object') return null;
		const rec = parsed as Record<string, unknown>;
		if (
			typeof rec.plotLeft !== 'number' ||
			typeof rec.plotWidth !== 'number' ||
			!Array.isArray(rec.steps) ||
			rec.steps.length < 2
		) {
			return null;
		}
		return parsed as FanPlotInteractivePayload;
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
		const svgX = ((clientX - rect.left) / rect.width) * 560;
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

function mountSingleFanPlotChild(plotEl: HTMLElement, parentChild: MarkdownRenderChild): void {
	if (plotEl.dataset.rhizomePlotHydrated === 'true') return;
	const payload = parseFanPlotPayload(plotEl.getAttribute('data-rhizome-plot-fan'));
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
		const svgX = ((clientX - rect.left) / rect.width) * 560;
		let bestIdx = 0;
		let bestDist = Infinity;
		for (let i = 0; i < payload.steps.length; i++) {
			const d = Math.abs(payload.steps[i]!.xPx - svgX);
			if (d < bestDist) {
				bestDist = d;
				bestIdx = i;
			}
		}
		const st = payload.steps[bestIdx]!;
		const xStr = String(st.xPx);
		cursorLine.setAttribute('x1', xStr);
		cursorLine.setAttribute('x2', xStr);
		cursorLine.setAttribute('y1', String(st.y95Px));
		cursorLine.setAttribute('y2', String(st.y5Px));
		cursorDot.setAttribute('cx', xStr);
		cursorDot.setAttribute('cy', String(st.y50Px));
		plotEl.classList.add('is-scrubbing');

		const rng = st.p5Label === st.p95Label ? st.p5Label : `${st.p5Label} .. ${st.p95Label}`;
		readoutEl.textContent = `At ${st.xLabel}: 90% range ${rng} · 50/50: ${st.p50Label}`;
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

function wireCollapsibleCalloutFoldGuard(
	containerEl: HTMLElement,
	renderChild: MarkdownRenderChild,
): void {
	const titles = containerEl.querySelectorAll<HTMLElement>(
		'.callout.is-collapsible > .callout-title',
	);
	for (let i = 0; i < titles.length; i++) {
		const titleEl = titles[i]!;
		if (titleEl.dataset.rhizomeFoldGuarded === 'true') continue;
		titleEl.dataset.rhizomeFoldGuarded = 'true';

		renderChild.registerDomEvent(titleEl, 'mousedown', (evt: MouseEvent) => {
			evt.stopPropagation();
		});
		renderChild.registerDomEvent(titleEl, 'pointerdown', (evt: PointerEvent) => {
			evt.stopPropagation();
		});
		renderChild.registerDomEvent(titleEl, 'click', (evt: MouseEvent) => {
			evt.stopPropagation();
		});
	}
}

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
	const fanPlots = containerEl.querySelectorAll<HTMLElement>(
		'.rhizome-plot-fan[data-rhizome-plot-fan]',
	);
	for (let i = 0; i < fanPlots.length; i++) {
		mountSingleFanPlotChild(fanPlots[i]!, renderChild);
	}
	if (containerEl.classList.contains('rhizome-plot')) {
		if (containerEl.hasAttribute('data-rhizome-plot')) {
			mountSinglePlotChild(containerEl, renderChild);
		} else if (containerEl.hasAttribute('data-rhizome-plot-fan')) {
			mountSingleFanPlotChild(containerEl, renderChild);
		}
	}
	wireDriverInternalLinks(containerEl, renderChild, app, sourcePath);
	wireCollapsibleCalloutFoldGuard(containerEl, renderChild);
}
