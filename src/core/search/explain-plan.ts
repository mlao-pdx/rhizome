import { Temporal } from '@js-temporal/polyfill';
import { type ExplainListItem, formatExplainList } from '../templates/explain/list-formatter';
import { collectReferencedPropertyKeys } from './ast-utils';
import { initEngineConfig } from './config';
import { buildQueryAstExplainItems } from './explain-ast-tree';
import type { ExplainConceptKey } from './explain-concepts';
import { formatDateIntervalWindow, formatLocalTimestampReference } from './explain-helpers';
import { astUsesHostReference, collectQueryReferences } from './graph-dag';
import type { QueryImportsMap } from './import-reference';
import { lintQueryAST } from './linter';
import { parseAndLowerQuery } from './parser';
import { FORBIDDEN_KEYS } from './property-coercion';
import { isValidReferenceTimeMs, parseTemporalExpr } from './temporal';
import {
	type EngineConfig,
	isValidPropertyType,
	type NormalizedDocument,
	type PropertyTypeRegistry,
	type ResolvedEngineConfig,
	type SearchAST,
	type SearchDiagnostic,
} from './types';
import { validateQueryAST } from './validator';

export interface AnalyzeQueryExplainOptions {
	readonly knownQueryNames?: ReadonlySet<string> | undefined;
	readonly extraDiagnostics?: readonly SearchDiagnostic[] | undefined;
	readonly hostDoc?: NormalizedDocument | null | undefined;
	readonly frontmatterTypes?: Readonly<PropertyTypeRegistry> | undefined;
	readonly imports?: QueryImportsMap | undefined;
	readonly getTreeOrderRank?: ((path: string) => number | null) | undefined;
}

export interface QueryExplainAnalysis {
	readonly input: string;
	readonly executable: boolean;
	readonly ast: SearchAST | null;
	readonly effectiveTimeZone: string;
	readonly displayTimeZone: string;
	readonly timeZoneValid: boolean;
	readonly referenceTimeMs: number;
	readonly validReferenceTime: boolean;
	readonly nowLocalIso: string | null;
	readonly todayLocalWindow: string;
	readonly dateTimeReference: string;
	readonly astItems: readonly ExplainListItem[];
	readonly astBullets: readonly string[];
	readonly diagnostics: readonly SearchDiagnostic[];
	readonly errorCount: number;
	readonly warningCount: number;
	readonly hintCount: number;
	readonly queriedKeys: ReadonlySet<string>;
	readonly pathFilterLiterals: readonly string[];
	readonly queryDependencies: readonly string[];
	readonly usesHostReference: boolean;
	readonly concepts: ReadonlySet<ExplainConceptKey>;
}

function isResolvedEngineConfig(
	cfg: ResolvedEngineConfig | EngineConfig,
): cfg is ResolvedEngineConfig {
	return (
		typeof cfg === 'object' &&
		cfg !== null &&
		'__brand' in cfg &&
		cfg.__brand === 'ResolvedEngineConfig'
	);
}

function buildFallbackResolvedConfig(raw: EngineConfig): ResolvedEngineConfig {
	const cleanTypes = Object.create(null) as PropertyTypeRegistry;
	for (const [rawKey, val] of Object.entries(raw?.propertyTypes ?? {})) {
		const key = rawKey.trim().toLowerCase();
		if (!key || FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(rawKey)) continue;
		if (isValidPropertyType(val) && !Object.prototype.hasOwnProperty.call(cleanTypes, key)) {
			cleanTypes[key] = val;
		}
	}
	const rawTz = typeof raw?.timeZone === 'string' ? raw.timeZone.trim() : '';
	const withTz = initEngineConfig({ timeZone: rawTz || 'UTC', propertyTypes: cleanTypes });
	if (withTz.ok) return withTz.config;
	const fallbackUtc = initEngineConfig({ timeZone: 'UTC', propertyTypes: cleanTypes });
	if (fallbackUtc.ok) return fallbackUtc.config;
	const minimal = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
	if (!minimal.ok) throw new Error('Unreachable: UTC empty config must succeed');
	return minimal.config;
}

/**
 * Analyzes `input` into a structured {@link QueryExplainAnalysis} with plain-language
 * `How Notes Match` steps (`astItems` and `astBullets`), diagnostics, and triggered concepts.
 */
export function analyzeQueryExplain(
	input: string,
	config: ResolvedEngineConfig | EngineConfig,
	referenceTimeMs: number,
	options?: AnalyzeQueryExplainOptions,
): QueryExplainAnalysis {
	const allDiagnostics: SearchDiagnostic[] = [];
	const concepts = new Set<ExplainConceptKey>();

	let effectiveConfig: ResolvedEngineConfig;
	let displayTimeZone: string;
	let tzValid = true;

	if (isResolvedEngineConfig(config)) {
		effectiveConfig = config;
		displayTimeZone = config.timeZone;
	} else {
		const cfgRes = initEngineConfig(config);
		if (cfgRes.ok) {
			effectiveConfig = cfgRes.config;
			displayTimeZone = cfgRes.config.timeZone;
		} else {
			tzValid = false;
			allDiagnostics.push(...cfgRes.diagnostics);
			effectiveConfig = buildFallbackResolvedConfig(config);
			displayTimeZone =
				typeof config?.timeZone === 'string' && config.timeZone.trim().length > 0
					? config.timeZone.trim()
					: effectiveConfig.timeZone;
		}
	}

	const validRefTime = isValidReferenceTimeMs(referenceTimeMs);
	const effectiveRefTimeMs = validRefTime ? referenceTimeMs : 0;
	if (!validRefTime) {
		allDiagnostics.push({
			code: 'ERROR_INVALID_CONFIG',
			severity: 'error',
			issue: `Invalid referenceTimeMs "${String(referenceTimeMs)}".`,
			hint: 'Provide a safe UTC epoch millisecond timestamp.',
			span: null,
		});
	}

	let nowLocalIso: string | null = null;
	let todayLocalWindow = '(unavailable)';
	if (validRefTime) {
		try {
			const zdt = Temporal.Instant.fromEpochMilliseconds(
				effectiveRefTimeMs,
			).toZonedDateTimeISO(effectiveConfig.timeZone);
			nowLocalIso = zdt.toString({ timeZoneName: 'never' });
			const todayRes = parseTemporalExpr('@today', {
				allowYearOnly: false,
				allowRelative: true,
				timeZone: effectiveConfig.timeZone,
				referenceTimeMs: effectiveRefTimeMs,
			});
			if (todayRes.ok) {
				todayLocalWindow = formatDateIntervalWindow(
					todayRes.interval,
					'==',
					effectiveConfig.timeZone,
				).localWindow;
			}
		} catch {
			nowLocalIso = null;
		}
	}

	const dateTimeReference = validRefTime
		? formatLocalTimestampReference(effectiveRefTimeMs, effectiveConfig.timeZone)
		: 'Invalid timestamp';

	const parsed = parseAndLowerQuery(input);
	allDiagnostics.push(...parsed.diagnostics);

	let resolvedAst: SearchAST | null = null;
	const hostDoc = options?.hostDoc;

	if (parsed.ast) {
		const validated = validateQueryAST(
			parsed.ast,
			effectiveConfig,
			effectiveRefTimeMs,
			parsed.invalidPredicateNodes,
			hostDoc,
			options?.knownQueryNames,
		);
		resolvedAst = validated.ast;
		allDiagnostics.push(...validated.diagnostics);
		allDiagnostics.push(
			...lintQueryAST(resolvedAst, validated.invalidPredicateNodes, effectiveConfig),
		);
	}

	if (options?.extraDiagnostics) {
		allDiagnostics.push(...options.extraDiagnostics);
	}

	const errorCount = allDiagnostics.filter((d) => d.severity === 'error').length;
	const warningCount = allDiagnostics.filter((d) => d.severity === 'warning').length;
	const hintCount = allDiagnostics.filter((d) => d.severity === 'hint').length;
	const executable = resolvedAst !== null && errorCount === 0;

	const queriedKeys: ReadonlySet<string> = resolvedAst
		? collectReferencedPropertyKeys(resolvedAst)
		: new Set();
	const queryDepsSet = new Set<string>();
	const pathFilterLiterals: string[] = [];
	const usesHostReference = resolvedAst !== null && astUsesHostReference(resolvedAst);

	if (resolvedAst) {
		for (const ref of collectQueryReferences(resolvedAst)) {
			if (ref.queryName) queryDepsSet.add(ref.queryName);
		}
	}

	const astItems: ExplainListItem[] = resolvedAst
		? buildQueryAstExplainItems(resolvedAst, {
				input,
				effectiveConfig,
				frontmatterTypes: options?.frontmatterTypes,
				referenceTimeMs: effectiveRefTimeMs,
				validRefTime,
				hostDoc,
				imports: options?.imports,
				getTreeOrderRank: options?.getTreeOrderRank,
				diagnostics: allDiagnostics,
				concepts,
				pathFilterLiterals,
			})
		: [];
	const astBullets = formatExplainList(astItems, true, '');

	return Object.freeze({
		input,
		executable,
		ast: resolvedAst,
		effectiveTimeZone: effectiveConfig.timeZone,
		displayTimeZone,
		timeZoneValid: tzValid,
		referenceTimeMs: effectiveRefTimeMs,
		validReferenceTime: validRefTime,
		nowLocalIso,
		todayLocalWindow,
		dateTimeReference,
		astItems: Object.freeze(astItems),
		astBullets: Object.freeze(astBullets),
		diagnostics: Object.freeze(allDiagnostics),
		errorCount,
		warningCount,
		hintCount,
		queriedKeys,
		pathFilterLiterals: Object.freeze(pathFilterLiterals),
		queryDependencies: Object.freeze([...queryDepsSet]),
		usesHostReference,
		concepts,
	});
}
