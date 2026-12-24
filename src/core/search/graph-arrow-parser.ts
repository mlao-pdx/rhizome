import type { GraphDirection, GraphScopeName, HopBounds, SearchDiagnostic } from './types';

/** Maximum explicit or `*`-bounded hop count allowed in graph traversal quantifiers. */
export const MAX_GRAPH_HOPS = 64;

/** Canonical built-in scopes that support graph traversal arrows and targets. */
export const GRAPH_SCOPE_NAMES: readonly GraphScopeName[] = Object.freeze([
	'links',
	'embeds',
	'backlinks',
	'mentions',
]);

const GRAPH_SCOPE_SET: ReadonlySet<string> = new Set<string>(GRAPH_SCOPE_NAMES);
const HOP_RANGE_RE = /^(\d*)\.\.(\d+|\*)$/;

export function isGraphScopeCanonicalName(
	canonicalScope: string,
): canonicalScope is GraphScopeName {
	return GRAPH_SCOPE_SET.has(canonicalScope);
}

export type ParsedGraphArrowResult =
	| { readonly ok: true; readonly direction: GraphDirection; readonly hops: HopBounds }
	| {
			readonly ok: false;
			readonly direction: GraphDirection;
			readonly hops: HopBounds;
			readonly issue: string;
			readonly hint: string | null;
	  };

export function parseGraphArrow(rawArrow: string): ParsedGraphArrowResult {
	const direction: GraphDirection = rawArrow.startsWith('<-') ? 'incoming' : 'outgoing';
	const arrowPrefix = direction === 'incoming' ? '<-' : '->';
	const quant = rawArrow.slice(2);

	if (quant === '') {
		return {
			ok: true,
			direction,
			hops: { minHops: 1, maxHops: 1, unbounded: false, raw: rawArrow },
		};
	}
	if (quant === '*') {
		return {
			ok: true,
			direction,
			hops: { minHops: 1, maxHops: MAX_GRAPH_HOPS, unbounded: true, raw: rawArrow },
		};
	}

	const rangeMatch = HOP_RANGE_RE.exec(quant);
	if (!rangeMatch) {
		const numHint =
			/^\d+$/.test(quant) && Number(quant) >= 1
				? `Use "${arrowPrefix}..${quant}" for up to ${quant} hops or "${arrowPrefix}${quant}..${quant}" for exact ${quant} hops.`
				: `Use "${arrowPrefix}", "${arrowPrefix}*", "${arrowPrefix}..3", or "${arrowPrefix}1..3".`;
		return {
			ok: false,
			direction,
			hops: { minHops: 1, maxHops: 1, unbounded: false, raw: rawArrow },
			issue: `Invalid graph hop quantifier "${rawArrow}".`,
			hint: numHint,
		};
	}

	const minStr = rangeMatch[1]!;
	const maxStr = rangeMatch[2]!;
	const minHops = minStr === '' ? 1 : Number(minStr);
	const unbounded = maxStr === '*';
	const maxHops = unbounded ? MAX_GRAPH_HOPS : Number(maxStr);
	const fallbackHops: HopBounds = {
		minHops: Number.isSafeInteger(minHops) ? minHops : 1,
		maxHops: Number.isSafeInteger(maxHops) ? maxHops : 1,
		unbounded,
		raw: rawArrow,
	};

	if (
		!Number.isSafeInteger(minHops) ||
		minHops < 0 ||
		(!unbounded && !Number.isSafeInteger(maxHops)) ||
		minHops > MAX_GRAPH_HOPS ||
		(!unbounded && maxHops > MAX_GRAPH_HOPS)
	) {
		return {
			ok: false,
			direction,
			hops: fallbackHops,
			issue: `Hop quantifier "${rawArrow}" exceeds the maximum allowed bound of ${MAX_GRAPH_HOPS} hops.`,
			hint: `Use "${arrowPrefix}*" for unbounded reachability, or specify hop bounds <= ${MAX_GRAPH_HOPS}.`,
		};
	}
	if (maxHops < 1) {
		return {
			ok: false,
			direction,
			hops: fallbackHops,
			issue: `Hop quantifier "${rawArrow}" must allow at least 1 hop (got maxHops = ${maxHops}).`,
			hint: `Use "${arrowPrefix}..1" or "${arrowPrefix}0..1".`,
		};
	}
	if (minHops > maxHops) {
		return {
			ok: false,
			direction,
			hops: fallbackHops,
			issue: `Hop quantifier "${rawArrow}" has minimum hops (${minHops}) greater than maximum hops (${maxHops}).`,
			hint: `Use "${arrowPrefix}${maxHops}..${minHops}" instead.`,
		};
	}

	return {
		ok: true,
		direction,
		hops: { minHops, maxHops, unbounded, raw: rawArrow },
	};
}

export { type HopBounds, type SearchDiagnostic };
