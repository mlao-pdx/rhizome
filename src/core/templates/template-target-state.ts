import { BoundedLruMap } from '@core/cache/bounded-lru-map';
import {
	EMPTY_FROZEN_ARRAY,
	initEngineConfig,
	type NormalizedDocument,
	type ResolvedEngineConfig,
} from '@core/search';
import type { Context } from 'liquidjs';
import {
	INTERACTIVE_RENDER_BUDGET,
	resolveIsReactive,
	resolveTemplateRenderBudget,
} from './render-limits';
import { DEFAULT_TARGET_MODE, type NormalizedTargetMode } from './target-mode-options';
import { resolveInitialNewNoteTargetPath } from './target-path';
import { TemplateInputState } from './template-input-state';
import {
	applyFrontmatterMutation,
	applyTargetPathMutation,
	buildVirtualNormalizedDocument,
	cloneFrozenFrontmatterSnapshot,
	projectHostObjectFromDocument,
	serializeFrontmatterValue,
} from './template-target-mutations';
import {
	type ContentPort,
	type CursorSelectionRange,
	type IconPort,
	type InteractiveInputPort,
	isRawNormalizedDocument,
	projectVaultQueryMatch,
	type RenderBudget,
	type TargetPathClaimPort,
	TEMPLATE_TARGET_STATE_SYMBOL,
	type TemplateDiagnostic,
	type TemplateLazyQueryOptions,
	type TemplateRuntimeContext,
	type TemplateTargetTabMode,
	type TemplateTrigger,
	type VaultQueryMatch,
} from './types';

export {
	applyFrontmatterMutation,
	applyTargetPathMutation,
	buildVirtualNormalizedDocument,
	cloneFrozenFrontmatterSnapshot,
	projectHostObjectFromDocument,
	serializeFrontmatterValue,
	TEMPLATE_TARGET_STATE_SYMBOL,
};

export interface LazyQueryExecutionResult {
	readonly matched: boolean;
	readonly rawRows: unknown[];
	readonly effectiveRows: unknown[];
	readonly calloutMarkdown: string;
}

const fallbackConfigByZone = new BoundedLruMap<string, ResolvedEngineConfig>(64);

function getFallbackEngineConfig(timeZone: string): ResolvedEngineConfig {
	const cached = fallbackConfigByZone.get(timeZone);
	if (cached !== undefined) {
		return cached;
	}
	const res = initEngineConfig({ timeZone, propertyTypes: {} });
	if (res.ok) {
		fallbackConfigByZone.set(timeZone, res.config);
		return res.config;
	}
	const utcRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
	if (!utcRes.ok) {
		throw new Error('Failed to initialize fallback UTC engine config.');
	}
	fallbackConfigByZone.set(timeZone, utcRes.config);
	return utcRes.config;
}

/**
 * Per-invocation mutable Pass-2 state holder attached behind `TEMPLATE_TARGET_STATE_SYMBOL` on `ctx.globals`.
 */
export interface TemplateTargetState {
	readonly trigger: TemplateTrigger;
	readonly isReactive: boolean;
	readonly renderBudget: RenderBudget;
	readonly blockIndex: number;
	readonly referenceTimeMs: number;
	readonly timeZone: string;
	readonly configDir: string | null;
	readonly rhizomeFolder: string | null;
	readonly resolvedConfig: ResolvedEngineConfig;
	readonly claimRegistry: TargetPathClaimPort | undefined;
	readonly iconPort: IconPort | undefined;
	readonly contentPort: ContentPort | undefined;
	readonly inputPort: InteractiveInputPort | undefined;
	readonly inputState: TemplateInputState;
	readonly resolveTargetDocument:
		| ((targetPath: string) => Promise<NormalizedDocument | null> | NormalizedDocument | null)
		| undefined;
	readonly contentReadPaths: Set<string>;
	readonly runtimeDiagnostics: TemplateDiagnostic[];
	readonly uncutQueryPaths: Map<string, readonly string[]>;
	readonly lazyCutoffCallouts: string[];
	readonly rootRecord: Record<string, unknown>;
	readonly sourcePath: string;
	readonly hostPinned: boolean;
	lazyQueryNames: ReadonlySet<string> | null;
	runLazyQuery:
		| ((
				name: string,
				queryText: string,
				lazyOptions: TemplateLazyQueryOptions,
		  ) => Promise<LazyQueryExecutionResult>)
		| null;
	queryPayload: Readonly<Record<string, unknown[]>>;
	targetPath: string;
	tabMode: TemplateTargetTabMode;
	targetReached: boolean;
	targetMode: NormalizedTargetMode;
	targetMarkers: readonly string[] | null;
	targetSkipped: boolean;
	existingBaseDoc: NormalizedDocument | null;
	frontmatterRaw: Record<string, unknown>;
	frontmatterSnapshot: Readonly<Record<string, unknown>>;
	hasFrontmatterMutations: boolean;
	virtualDoc: NormalizedDocument | null;
	cursorSelections: readonly CursorSelectionRange[];
}

const runtimeDiagnosticKeysByState = new WeakMap<TemplateTargetState, Set<string>>();

function normalizeActiveNoteMatch(
	raw: VaultQueryMatch | NormalizedDocument | null | undefined,
): VaultQueryMatch | null {
	if (!raw || typeof raw !== 'object') return null;
	return isRawNormalizedDocument(raw)
		? projectVaultQueryMatch(raw, raw.backlinks ?? EMPTY_FROZEN_ARRAY)
		: raw;
}

function normalizeCreatedNotesList(
	raw: readonly (VaultQueryMatch | NormalizedDocument)[] | undefined,
): readonly VaultQueryMatch[] {
	if (!raw || raw.length === 0) return EMPTY_FROZEN_ARRAY;
	return Object.freeze(
		raw.map((el) =>
			isRawNormalizedDocument(el)
				? projectVaultQueryMatch(el, el.backlinks ?? EMPTY_FROZEN_ARRAY)
				: el,
		),
	);
}

/** Initializes `TemplateTargetState` for Pass 2 and binds it onto `rootRecord`. */
export function attachTemplateTargetState(
	rootRecord: Record<string, unknown>,
	referenceTimeMs: number,
	timeZone: string,
	runtimeContext?: TemplateRuntimeContext,
): TemplateTargetState {
	const trigger: TemplateTrigger = runtimeContext?.trigger ?? 'dynamicCodeblock';
	const isReactive = resolveIsReactive(runtimeContext);
	const renderBudget = resolveTemplateRenderBudget(runtimeContext);
	const blockIndex = runtimeContext?.blockIndex ?? 0;
	const configDir = runtimeContext?.configDir ?? null;
	const rhizomeFolder = runtimeContext?.rhizomeFolder ?? null;
	const resolvedConfig = runtimeContext?.resolvedConfig ?? getFallbackEngineConfig(timeZone);
	const claimRegistry = runtimeContext?.claimRegistry;

	let initialPath: string;
	if (trigger === 'newNote') {
		if (
			typeof runtimeContext?.initialTargetPath === 'string' &&
			runtimeContext.initialTargetPath.trim().length > 0
		) {
			initialPath = runtimeContext.initialTargetPath;
		} else {
			initialPath = resolveInitialNewNoteTargetPath(
				runtimeContext?.template?.folders.default ?? '',
				blockIndex,
				claimRegistry,
				configDir,
				rhizomeFolder,
			);
		}
	} else {
		initialPath =
			typeof runtimeContext?.sourcePath === 'string' ? runtimeContext.sourcePath : '';
	}

	const hostPinned = runtimeContext?.hostPinned === true;
	const seedFm = runtimeContext?.initialFrontmatter;
	const hasSeedFm = seedFm !== undefined && Object.keys(seedFm).length > 0;
	const frontmatterRaw: Record<string, unknown> = hasSeedFm
		? (serializeFrontmatterValue(seedFm) as Record<string, unknown>)
		: {};
	const frontmatterSnapshot = hasSeedFm
		? cloneFrozenFrontmatterSnapshot(frontmatterRaw)
		: Object.freeze({});
	const hasFrontmatterMutations =
		runtimeContext?.hasInitialFrontmatterMutations === true || hasSeedFm;
	const virtualDoc =
		trigger === 'newNote' && !hostPinned
			? buildVirtualNormalizedDocument(
					initialPath,
					frontmatterSnapshot,
					referenceTimeMs,
					resolvedConfig,
				)
			: null;

	const initialTabMode: TemplateTargetTabMode = runtimeContext?.tabMode ?? 'background';
	const inputState = runtimeContext?.inputState ?? new TemplateInputState();
	const initialQueryPayload =
		rootRecord['query'] && typeof rootRecord['query'] === 'object'
			? (rootRecord['query'] as Readonly<Record<string, unknown[]>>)
			: Object.freeze(Object.create(null) as Record<string, unknown[]>);
	const state: TemplateTargetState = {
		trigger,
		isReactive,
		renderBudget,
		blockIndex,
		referenceTimeMs,
		timeZone,
		configDir,
		rhizomeFolder,
		resolvedConfig,
		claimRegistry,
		iconPort: runtimeContext?.iconPort,
		contentPort: runtimeContext?.contentPort,
		inputPort: runtimeContext?.inputPort,
		inputState,
		resolveTargetDocument: runtimeContext?.resolveTargetDocument,
		contentReadPaths: new Set<string>(),
		runtimeDiagnostics: [],
		uncutQueryPaths: new Map<string, readonly string[]>(),
		lazyCutoffCallouts: [],
		rootRecord,
		sourcePath: typeof runtimeContext?.sourcePath === 'string' ? runtimeContext.sourcePath : '',
		hostPinned,
		lazyQueryNames: null,
		runLazyQuery: null,
		queryPayload: initialQueryPayload,
		targetPath: initialPath,
		tabMode: initialTabMode,
		targetReached: false,
		targetMode: DEFAULT_TARGET_MODE,
		targetMarkers: null,
		targetSkipped: false,
		existingBaseDoc: null,
		frontmatterRaw,
		frontmatterSnapshot,
		hasFrontmatterMutations,
		virtualDoc,
		cursorSelections: EMPTY_FROZEN_ARRAY,
	};

	rootRecord['@trigger'] = trigger;
	rootRecord['@template'] = runtimeContext?.template ?? null;
	rootRecord['@active'] = isReactive
		? null
		: normalizeActiveNoteMatch(runtimeContext?.activeNote);
	rootRecord['@created'] =
		!isReactive || (trigger === 'newNote' && !hostPinned)
			? normalizeCreatedNotesList(runtimeContext?.createdNotes)
			: EMPTY_FROZEN_ARRAY;
	rootRecord['@target'] = initialPath;
	rootRecord['@frontmatter'] = frontmatterSnapshot;
	inputState.subscribeRootRecord(rootRecord);
	if (virtualDoc !== null) {
		rootRecord['this'] = projectHostObjectFromDocument(virtualDoc);
	}

	Object.defineProperty(rootRecord, TEMPLATE_TARGET_STATE_SYMBOL, {
		value: state,
		enumerable: false,
		configurable: false,
		writable: false,
	});
	return state;
}

function isTemplateTargetState(val: unknown): val is TemplateTargetState {
	return Boolean(
		val &&
		typeof val === 'object' &&
		'trigger' in val &&
		'rootRecord' in val &&
		'frontmatterRaw' in val,
	);
}

/** Reads the unshadowable `TemplateTargetState` from a LiquidJS `Context` or root scope object. */
export function readTemplateTargetState(
	ctxOrRoot: Context | Record<PropertyKey, unknown> | undefined,
): TemplateTargetState | null {
	if (!ctxOrRoot || typeof ctxOrRoot !== 'object') return null;
	if (TEMPLATE_TARGET_STATE_SYMBOL in ctxOrRoot) {
		const direct: unknown = Reflect.get(ctxOrRoot, TEMPLATE_TARGET_STATE_SYMBOL);
		return isTemplateTargetState(direct) ? direct : null;
	}
	const ctxInternal = ctxOrRoot as unknown as {
		globals?: Record<PropertyKey, unknown>;
		environments?: Record<PropertyKey, unknown>;
	};
	const fromGlobals = ctxInternal.globals?.[TEMPLATE_TARGET_STATE_SYMBOL];
	if (isTemplateTargetState(fromGlobals)) return fromGlobals;
	const fromEnvs = ctxInternal.environments?.[TEMPLATE_TARGET_STATE_SYMBOL];
	return isTemplateTargetState(fromEnvs) ? fromEnvs : null;
}

export function isReactiveTemplateContext(
	ctxOrRoot: Context | Record<PropertyKey, unknown> | undefined,
): boolean {
	return readTemplateTargetState(ctxOrRoot)?.isReactive ?? true;
}

export function readActiveRenderBudget(
	ctxOrRoot: Context | Record<PropertyKey, unknown> | undefined,
): RenderBudget {
	return readTemplateTargetState(ctxOrRoot)?.renderBudget ?? INTERACTIVE_RENDER_BUDGET;
}

export function recordTemplateRuntimeDiagnostic(
	state: TemplateTargetState | null | undefined,
	diagnostic: TemplateDiagnostic,
): void {
	if (!state) return;
	let seen = runtimeDiagnosticKeysByState.get(state);
	if (!seen) {
		seen = new Set<string>();
		runtimeDiagnosticKeysByState.set(state, seen);
	}
	const filePart = diagnostic.file ?? '';
	const beginPart = diagnostic.span ? String(diagnostic.span.startOffset) : '';
	const endPart = diagnostic.span ? String(diagnostic.span.endOffset) : '';
	const dedupeKey = `${diagnostic.code}\u0000${filePart}\u0000${beginPart}\u0000${endPart}\u0000${diagnostic.issue}`;
	if (seen.has(dedupeKey)) return;
	seen.add(dedupeKey);
	state.runtimeDiagnostics.push(Object.freeze({ ...diagnostic }));
}

export function recordContentReadPath(
	state: TemplateTargetState | null | undefined,
	vaultPath: string,
): void {
	if (!state || typeof vaultPath !== 'string' || vaultPath.length === 0) return;
	state.contentReadPaths.add(vaultPath);
}
