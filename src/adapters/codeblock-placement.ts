/**
 * Pure geometry and selector constants for Rhizome codeblock DOM controls.
 * Kept free of runtime `obsidian` imports so both adapters and live-Obsidian probes share one contract.
 */

/**
 * DOM attribute stamped onto executed Rhizome output containers (`rhizome`, `rhizome-sample`,
 * and `inline`) so nested fenced Rhizome blocks inside rendered output stay inert.
 */
export const RHIZOME_BLOCK_ATTR = 'data-rhizome-block';

/** DOM attribute stamped onto nested fenced Rhizome containers rendered as inert code blocks. */
export const RHIZOME_NESTED_INERT_ATTR = 'data-rhizome-nested-inert';

/** DOM attribute stamped onto a `rhizome` container while its `[!info]` standby callout is active. */
export const RHIZOME_STANDBY_ATTR = 'data-rhizome-standby';

/** Duration in milliseconds that the Copy Markdown button displays its `'check'` state. */
export const COPY_MARKDOWN_FEEDBACK_MS = 1_500;

/** Selector matching top-right control candidates inside a codeblock hover container. */
export const TOP_RIGHT_OBSTACLE_SELECTOR =
	'.edit-block-button, .copy-code-button, button, .clickable-icon, [role="button"], .rhizome-codeblock-capability-pill';

/** Selector matching leaf-level right-gutter interactive overlays inside `.view-content`. */
export const LEAF_RIGHT_EDGE_OBSTACLE_SELECTOR = '.minimap-hitbox';

export const DEFAULT_COPY_BUTTON_WIDTH = 28;
export const DEFAULT_COPY_BUTTON_HEIGHT = 24;
export const DEFAULT_CAPABILITY_ICON_SLOT_WIDTH = 20;
export const DEFAULT_CAPABILITY_PILL_PADDING_X = 10;
const DEFAULT_BASE_INSET = 4;
const DEFAULT_ICON_GAP = 4;

/** Minimal geometry rectangle accepted by `computeTopRightButtonPlacement`. */
export interface BoxRect {
	readonly top: number;
	readonly right: number;
	readonly bottom: number;
	readonly left: number;
	readonly width: number;
	readonly height: number;
}

/** Computed physical CSS offsets (in CSS pixels) for `.rhizome-copy-markdown-button`. */
export interface TopRightButtonPlacement {
	readonly top: number;
	readonly right: number;
}

/** Checks whether `rect` falls inside the top-band icon dimensions relative to `hostTop`. */
export function isWithinTopBandObstacleBounds(rect: BoxRect, hostTop: number): boolean {
	return (
		rect.width > 0 &&
		rect.height > 0 &&
		rect.width <= 220 &&
		rect.height <= 44 &&
		rect.top >= hostTop - 8 &&
		rect.top - hostTop <= 20
	);
}

/** Checks whether `rect` is a tall or right-gutter overlay intersecting the codeblock's top band. */
export function isRightEdgeOverlayObstacleBounds(rect: BoxRect, hostRect: BoxRect): boolean {
	return (
		rect.width > 0 &&
		rect.height > 0 &&
		rect.width <= 220 &&
		rect.left > hostRect.left &&
		rect.left < hostRect.right &&
		rect.right >= hostRect.right - 24 &&
		rect.top <= hostRect.top + 36 &&
		rect.bottom >= hostRect.top
	);
}

/**
 * Computes collision-free physical `top` and `right` offsets for `.rhizome-copy-markdown-button`
 * by sweeping leftward past any visible top-right icons or right-gutter overlays inside `hostRect`.
 */
export function computeTopRightButtonPlacement(params: {
	readonly hostRect: BoxRect;
	readonly buttonSize: { readonly width: number; readonly height: number };
	readonly obstacleRects: readonly BoxRect[];
	readonly rightEdgeOverlayRects?: readonly BoxRect[] | undefined;
	readonly baseInset?: number | undefined;
	readonly gap?: number | undefined;
}): TopRightButtonPlacement {
	const { hostRect, obstacleRects } = params;
	const rightEdgeOverlayRects = params.rightEdgeOverlayRects ?? [];
	const baseInset = params.baseInset ?? DEFAULT_BASE_INSET;
	const gap = params.gap ?? DEFAULT_ICON_GAP;
	const btnWidth =
		params.buttonSize.width > 0 ? params.buttonSize.width : DEFAULT_COPY_BUTTON_WIDTH;
	const btnHeight =
		params.buttonSize.height > 0 ? params.buttonSize.height : DEFAULT_COPY_BUTTON_HEIGHT;
	if (hostRect.width <= 0 || hostRect.height <= 0) {
		return { top: baseInset, right: baseInset };
	}

	const topIconObstacles = obstacleRects
		.filter(
			(r) =>
				isWithinTopBandObstacleBounds(r, hostRect.top) &&
				r.right > hostRect.left &&
				r.left < hostRect.right,
		)
		.sort((a, b) => b.right - a.right);

	const rightmost = topIconObstacles[0];
	const top =
		rightmost !== undefined && hostRect.right - rightmost.right <= 24
			? Math.max(0, Math.round(rightmost.top - hostRect.top))
			: baseInset;

	const sweepObstacles = [
		...topIconObstacles,
		...obstacleRects.filter(
			(r) =>
				!isWithinTopBandObstacleBounds(r, hostRect.top) &&
				isRightEdgeOverlayObstacleBounds(r, hostRect),
		),
		...rightEdgeOverlayRects.filter((r) => isRightEdgeOverlayObstacleBounds(r, hostRect)),
	].sort((a, b) => b.right - a.right);

	let right = baseInset;
	const candTop = hostRect.top + top;
	const candBottom = candTop + btnHeight;
	for (const obs of sweepObstacles) {
		const candRight = hostRect.right - right;
		const candLeft = candRight - btnWidth;
		if (
			candLeft < obs.right + gap &&
			candRight > obs.left - gap &&
			candTop < obs.bottom &&
			candBottom > obs.top
		) {
			right = Math.max(right, Math.ceil(hostRect.right - obs.left + gap));
		}
	}
	return { top, right };
}
