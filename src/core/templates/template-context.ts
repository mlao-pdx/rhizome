import { EMPTY_PROSE_HIERARCHY_STATS } from '@core/scanner';
import {
	EMPTY_FROZEN_ARRAY,
	EMPTY_FROZEN_RECORD,
	FORBIDDEN_KEYS,
	forwardMatchDocument,
	isValidReferenceTimeMs,
	parseSingleTemporalAtom,
} from '@core/search';
import {
	buildImportNamespaceTree,
	makeExportConflictWarningDiagnostic,
} from './export-conflict-sentinel';
import { attachTaskRuntimeState } from './task-projection';
import { attachTemplateTargetState } from './template-target-state';
import { attachUncertainSeedState } from './uncertain-liquid-tokens';
import {
	type HeadingContextState,
	isBareRelativeTemporalAtom,
	normalizeInitialHeadingLevel,
	resolveValidTimeZone,
	TEMPORAL_CONTEXT_META_SYMBOL,
	TemporalDrop,
} from './temporal-drop';
import {
	isRawNormalizedDocument,
	NULL_MATCH_PROTO,
	projectVaultQueryMatch,
	type TemplatePlatformFlags,
	type TemplateRuntimeContext,
} from './types';

/**
 * Reserved internal query key used to fetch the hosting note's normalized metadata
 * through the standard `plugin.query` / `ActiveQueryRoster` pipeline.
 * All `'◊'`-prefixed keys are stripped from the user-facing `query.*` namespace.
 */
export const HOST_QUERY_KEY = '◊host';

const DEFAULT_PLATFORM_FLAGS: TemplatePlatformFlags = Object.freeze({
	isDesktop: true,
	isMobile: false,
	isDesktopApp: true,
	isMobileApp: false,
	isIosApp: false,
	isAndroidApp: false,
	isPhone: false,
	isTablet: false,
	isMacOS: false,
	isWin: false,
	isLinux: false,
	isSafari: false,
});

function normalizePlatformFlags(raw?: Partial<TemplatePlatformFlags>): TemplatePlatformFlags {
	if (!raw || typeof raw !== 'object') {
		return DEFAULT_PLATFORM_FLAGS;
	}
	return Object.freeze({
		isDesktop: Boolean(raw.isDesktop ?? DEFAULT_PLATFORM_FLAGS.isDesktop),
		isMobile: Boolean(raw.isMobile ?? DEFAULT_PLATFORM_FLAGS.isMobile),
		isDesktopApp: Boolean(raw.isDesktopApp ?? DEFAULT_PLATFORM_FLAGS.isDesktopApp),
		isMobileApp: Boolean(raw.isMobileApp ?? DEFAULT_PLATFORM_FLAGS.isMobileApp),
		isIosApp: Boolean(raw.isIosApp ?? DEFAULT_PLATFORM_FLAGS.isIosApp),
		isAndroidApp: Boolean(raw.isAndroidApp ?? DEFAULT_PLATFORM_FLAGS.isAndroidApp),
		isPhone: Boolean(raw.isPhone ?? DEFAULT_PLATFORM_FLAGS.isPhone),
		isTablet: Boolean(raw.isTablet ?? DEFAULT_PLATFORM_FLAGS.isTablet),
		isMacOS: Boolean(raw.isMacOS ?? DEFAULT_PLATFORM_FLAGS.isMacOS),
		isWin: Boolean(raw.isWin ?? DEFAULT_PLATFORM_FLAGS.isWin),
		isLinux: Boolean(raw.isLinux ?? DEFAULT_PLATFORM_FLAGS.isLinux),
		isSafari: Boolean(raw.isSafari ?? DEFAULT_PLATFORM_FLAGS.isSafari),
	});
}

function resolveTemporalAnchorDrop(
	atIdentifier: string,
	timeZone: string,
	referenceTimeMs: number,
): TemporalDrop | null {
	const parsed = parseSingleTemporalAtom(atIdentifier, {
		allowYearOnly: true,
		allowRelative: true,
		timeZone,
		referenceTimeMs,
	});
	if (!parsed.ok) {
		return null;
	}
	return TemporalDrop.fromDateInterval(parsed.interval, timeZone, referenceTimeMs);
}

function projectQueryElementsIfNeeded(
	arr: unknown[],
	resolveTreeOrderRank?: (path: string) => number | null,
): unknown[] {
	let anyRawDoc = false;
	for (let i = 0; i < arr.length; i++) {
		if (isRawNormalizedDocument(arr[i])) {
			anyRawDoc = true;
			break;
		}
	}
	if (!anyRawDoc) {
		return arr;
	}
	const projected = arr.map((el) =>
		isRawNormalizedDocument(el)
			? projectVaultQueryMatch(
					el,
					el.backlinks ?? EMPTY_FROZEN_ARRAY,
					resolveTreeOrderRank?.(el.file.path) ?? null,
				)
			: el,
	);
	return Object.freeze(projected) as unknown as unknown[];
}

/**
 * Extracts the user-facing `query` map from a raw batched query payload, stripping all
 * `'◊'`-prefixed internal keys (such as `'◊host'`) and prototype-pollution keys.
 */
export function extractUserQueryMap(
	rawPayload: Readonly<Record<string, unknown>>,
	resolveTreeOrderRank?: (path: string) => number | null,
): Readonly<Record<string, unknown[]>> {
	const queryMap = Object.create(null) as Record<string, unknown[]>;
	if (!rawPayload || typeof rawPayload !== 'object') {
		return Object.freeze(queryMap);
	}

	for (const key of Object.keys(rawPayload)) {
		if (FORBIDDEN_KEYS.has(key) || key.startsWith('◊')) {
			continue;
		}
		const val = rawPayload[key];
		if (Array.isArray(val)) {
			queryMap[key] = projectQueryElementsIfNeeded(val, resolveTreeOrderRank);
		}
	}

	return Object.freeze(queryMap);
}

function buildHostContextObject(
	rawHostCandidate: unknown,
	resolveTreeOrderRank?: (path: string) => number | null,
): Record<string, unknown> {
	if (rawHostCandidate && typeof rawHostCandidate === 'object') {
		if (Object.getPrototypeOf(rawHostCandidate) === NULL_MATCH_PROTO) {
			return rawHostCandidate as Record<string, unknown>;
		}
		if (isRawNormalizedDocument(rawHostCandidate)) {
			return projectVaultQueryMatch(
				rawHostCandidate,
				rawHostCandidate.backlinks ?? EMPTY_FROZEN_ARRAY,
				resolveTreeOrderRank?.(rawHostCandidate.file.path) ?? null,
			) as unknown as Record<string, unknown>;
		}
	}

	const hostMatch =
		rawHostCandidate && typeof rawHostCandidate === 'object'
			? (rawHostCandidate as Record<string, unknown>)
			: null;

	const hostObject = Object.assign(Object.create(NULL_MATCH_PROTO) as Record<string, unknown>, {
		file: hostMatch && 'file' in hostMatch ? hostMatch.file : null,
		aliases:
			hostMatch && Array.isArray(hostMatch.aliases) ? hostMatch.aliases : EMPTY_FROZEN_ARRAY,
		tags: hostMatch && Array.isArray(hostMatch.tags) ? hostMatch.tags : EMPTY_FROZEN_ARRAY,
		cssclasses:
			hostMatch && Array.isArray(hostMatch.cssclasses)
				? hostMatch.cssclasses
				: EMPTY_FROZEN_ARRAY,
		headings:
			hostMatch && Array.isArray(hostMatch.headings)
				? hostMatch.headings
				: EMPTY_FROZEN_ARRAY,
		links: hostMatch && Array.isArray(hostMatch.links) ? hostMatch.links : EMPTY_FROZEN_ARRAY,
		embeds:
			hostMatch && Array.isArray(hostMatch.embeds) ? hostMatch.embeds : EMPTY_FROZEN_ARRAY,
		blocks:
			hostMatch && Array.isArray(hostMatch.blocks) ? hostMatch.blocks : EMPTY_FROZEN_ARRAY,
		tasks: hostMatch && Array.isArray(hostMatch.tasks) ? hostMatch.tasks : EMPTY_FROZEN_ARRAY,
		properties:
			hostMatch && hostMatch.properties && typeof hostMatch.properties === 'object'
				? hostMatch.properties
				: EMPTY_FROZEN_RECORD,
		backlinks:
			hostMatch && Array.isArray(hostMatch.backlinks)
				? hostMatch.backlinks
				: EMPTY_FROZEN_ARRAY,
		prose:
			hostMatch && hostMatch.prose && typeof hostMatch.prose === 'object'
				? hostMatch.prose
				: hostMatch && hostMatch.file
					? EMPTY_PROSE_HIERARCHY_STATS
					: null,
		mentions:
			hostMatch && Array.isArray(hostMatch.mentions)
				? hostMatch.mentions
				: EMPTY_FROZEN_ARRAY,
	});
	if (hostMatch !== null) {
		forwardMatchDocument(hostMatch, hostObject);
	}
	return Object.freeze(hostObject);
}

const EMPTY_FROZEN_INPUT: Readonly<Record<string, unknown>> = Object.freeze(
	Object.create(null) as Record<string, unknown>,
);

/**
 * Constructs the root LiquidJS scope object for Pass 2 rendering:
 * - Binds the hosting note's 11 Stage-1 fields under `root['this']`.
 * - Exposes user query results under `query.<name>` (excluding `'◊'`-prefixed internal keys).
 * - Exposes `@vault`, `@tz`, `@language`, `@platform.*`, `@input`, `@active`, and `@created` at the root.
 * - Exposes all built-in relative `@*` temporal literals (`@now`, `@today`, `@today-7d`, `@today+7d`,
 *   `@thisweek`, `@thismonth`, `@thisquarter`, `@thisyear`, etc.) as `TemporalDrop` instances.
 */
export function buildRhizomeTemplateContext(
	rawPayload: Readonly<Record<string, unknown>>,
	runtimeContext?: TemplateRuntimeContext,
): Record<string, unknown> {
	const referenceTimeMs = isValidReferenceTimeMs(runtimeContext?.referenceTimeMs)
		? runtimeContext.referenceTimeMs
		: Date.now();
	const timeZone = resolveValidTimeZone(runtimeContext?.timeZone);
	const vault = typeof runtimeContext?.vault === 'string' ? runtimeContext.vault : '';
	const language =
		typeof runtimeContext?.language === 'string' && runtimeContext.language.trim().length > 0
			? runtimeContext.language.trim()
			: 'en';
	const platform = normalizePlatformFlags(runtimeContext?.platform);

	const hostEntries =
		rawPayload && typeof rawPayload === 'object' ? rawPayload[HOST_QUERY_KEY] : undefined;
	const rawHostCandidate: unknown =
		Array.isArray(hostEntries) && hostEntries.length > 0
			? (hostEntries as readonly unknown[])[0]
			: null;
	const hostObject = buildHostContextObject(
		rawHostCandidate,
		runtimeContext?.resolveTreeOrderRank,
	);

	const root: Record<string, unknown> = {
		this: hostObject,
		query: extractUserQueryMap(rawPayload, runtimeContext?.resolveTreeOrderRank),
		'@vault': vault,
		'@tz': timeZone,
		'@language': language,
		'@platform': platform,
		'@input': EMPTY_FROZEN_INPUT,
		'@index': null,
		'@prev': null,
		'@next': null,
	};

	const initialHeadingLevel = normalizeInitialHeadingLevel(runtimeContext?.headingLevel);
	const headingState: HeadingContextState = runtimeContext?.headingState ?? {
		level: initialHeadingLevel,
		initialLevel: initialHeadingLevel,
	};

	Object.defineProperty(root, TEMPORAL_CONTEXT_META_SYMBOL, {
		value: Object.freeze({ timeZone, referenceTimeMs, language, headingState }),
		enumerable: false,
		configurable: false,
		writable: false,
	});

	const targetState = attachTemplateTargetState(root, referenceTimeMs, timeZone, runtimeContext);
	attachTaskRuntimeState(root, runtimeContext);
	root['@import'] = buildImportNamespaceTree(runtimeContext?.importSnapshot, (conflict) => {
		if (!targetState.emittedConflictWarnings.has(conflict.canonicalPath)) {
			targetState.emittedConflictWarnings.add(conflict.canonicalPath);
			targetState.runtimeDiagnostics.push(makeExportConflictWarningDiagnostic(conflict));
		}
	});
	attachUncertainSeedState(root, {
		inlineSpanOrdinal: runtimeContext?.inlineSpanOrdinal ?? null,
		ownerName: runtimeContext?.sourcePath ?? `block:${String(runtimeContext?.blockIndex ?? 0)}`,
		exportSeedKey: runtimeContext?.exportSeedKey ?? null,
		randomValues: runtimeContext?.randomValues,
	});

	const ensureDynamicTemporalKey = (target: Record<string, unknown>, prop: PropertyKey): void => {
		if (
			typeof prop !== 'string' ||
			!prop.startsWith('@') ||
			prop in target ||
			FORBIDDEN_KEYS.has(prop)
		) {
			return;
		}
		if (isBareRelativeTemporalAtom(prop.slice(1))) {
			const drop = resolveTemporalAnchorDrop(prop, timeZone, referenceTimeMs);
			if (drop) {
				target[prop] = drop;
			}
		}
	};

	return new Proxy(root, {
		has(target, prop) {
			ensureDynamicTemporalKey(target, prop);
			return Object.prototype.hasOwnProperty.call(target, prop);
		},
		getOwnPropertyDescriptor(target, prop) {
			ensureDynamicTemporalKey(target, prop);
			return Object.getOwnPropertyDescriptor(target, prop);
		},
		get(target, prop, receiver) {
			ensureDynamicTemporalKey(target, prop);
			if (!Object.prototype.hasOwnProperty.call(target, prop)) {
				return undefined;
			}
			return Reflect.get(target, prop, receiver) as unknown;
		},
	});
}
