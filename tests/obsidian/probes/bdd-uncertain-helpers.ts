export interface BddUncertainCalloutSnapshot {
	readonly metadata: string;
	readonly isCollapsed: boolean;
	readonly title: string;
}

export interface BddUncertainVisualsSnapshot {
	readonly distSparklineCount: number;
	readonly cmpMicrobarCount: number;
	readonly plotCount: number;
	readonly plotReadouts: readonly string[];
	readonly driversCount: number;
	readonly driverLinks: readonly string[];
	readonly uncertainCallouts: readonly BddUncertainCalloutSnapshot[];
	readonly inlineSplitCount: number;
}

function norm(val: string | null | undefined): string {
	return (val ?? '').replace(/\s+/g, ' ').trim();
}

export function extractUncertainVisualsSnapshot(
	modeRoot: HTMLElement,
): BddUncertainVisualsSnapshot {
	const distSparklineCount = modeRoot.querySelectorAll(
		'.rhizome-dist svg.rhizome-sparkline',
	).length;
	const cmpMicrobarCount = modeRoot.querySelectorAll('.rhizome-cmp svg.rhizome-microbar').length;
	const plots = Array.from(modeRoot.querySelectorAll<HTMLElement>('.rhizome-plot'));
	const plotReadouts = plots.map((el) =>
		norm(el.querySelector('[data-plot-readout="true"]')?.textContent),
	);
	const driversCount = modeRoot.querySelectorAll('.rhizome-drivers').length;
	const driverLinks = Array.from(
		modeRoot.querySelectorAll<HTMLAnchorElement>('.rhizome-drivers a.internal-link'),
	).map((a) => a.getAttribute('data-href') ?? '');

	const uncertainCallouts: BddUncertainCalloutSnapshot[] = Array.from(
		modeRoot.querySelectorAll<HTMLElement>('.callout[data-callout="uncertain"]'),
	).map((el) => ({
		metadata: el.getAttribute('data-callout-metadata') ?? '',
		isCollapsed: el.classList.contains('is-collapsed'),
		title: norm(el.querySelector('.callout-title-inner')?.textContent),
	}));

	const inlineSplitCount = modeRoot.querySelectorAll('.rhizome-uncertain-inline').length;

	return {
		distSparklineCount,
		cmpMicrobarCount,
		plotCount: plots.length,
		plotReadouts,
		driversCount,
		driverLinks,
		uncertainCallouts,
		inlineSplitCount,
	};
}

export function scrubFirstPlotAtRatio(
	modeRoot: HTMLElement,
	ratio: number,
): { readonly isScrubbing: boolean; readonly readout: string } {
	const plotEl = modeRoot.querySelector<HTMLElement>(
		'.rhizome-plot[data-rhizome-plot], .rhizome-plot-fan[data-rhizome-plot-fan]',
	);
	const svgEl = plotEl?.querySelector<SVGSVGElement>('svg.rhizome-plot-svg') ?? null;
	if (!plotEl || !svgEl) {
		throw new Error('No hydrated .rhizome-plot found in active view.');
	}
	const rect = svgEl.getBoundingClientRect();
	const clientX = rect.left + Math.max(0.05, Math.min(0.95, ratio)) * Math.max(100, rect.width);
	const clientY = rect.top + rect.height * 0.5;
	svgEl.dispatchEvent(
		new PointerEvent('pointermove', {
			bubbles: true,
			cancelable: true,
			clientX,
			clientY,
		}),
	);
	return {
		isScrubbing: plotEl.classList.contains('is-scrubbing'),
		readout: norm(plotEl.querySelector('[data-plot-readout="true"]')?.textContent),
	};
}

export function clickDriverLinkByHref(modeRoot: HTMLElement, targetHref: string): void {
	const anchors = Array.from(
		modeRoot.querySelectorAll<HTMLAnchorElement>('.rhizome-drivers a.internal-link'),
	);
	const match = anchors.find((a) => a.getAttribute('data-href') === targetHref);
	if (!match) {
		throw new Error(
			`No .rhizome-drivers link with data-href="${targetHref}" found (saw: ${anchors.map((a) => a.getAttribute('data-href')).join(', ')}).`,
		);
	}
	match.dispatchEvent(
		new MouseEvent('click', {
			bubbles: true,
			cancelable: true,
			button: 0,
		}),
	);
}
