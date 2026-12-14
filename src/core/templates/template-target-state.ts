import { BoundedLruMap } from '@core/cache/bounded-lru-map';
import { deepFreeze } from '@core/cache/deep-freeze';
import {
	EMPTY_FROZEN_ARRAY,
	FORBIDDEN_KEYS,
	initEngineConfig,
	type NormalizedDocument,
	normalizeObsidianMetadata,
	type ObsidianFileInput,
	type ResolvedEngineConfig,
} from '@core/search';
import type { Context } from 'liquidjs';
import { isDurationDropInstance } from './duration-drop';
import { isPlainRecord } from './projection-evaluator';
import {
	INTERACTIVE_RENDER_BUDGET,
	resolveIsReactive,
	resolveTemplateRenderBudget,
} from './render-limits';
import { overlayFrontmatterOnExistingDocument } from './target-existing-doc';
import { DEFAULT_TARGET_MODE, type NormalizedTargetMode } from './target-mode-options';
import { resolveInitialNewNoteTargetPath } from './target-path';
import { TemplateInputState } from './template-input-state';
import { TemporalDrop, unwrapLiquidValue } from './temporal-drop';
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
	type TemplateRuntimeContext,
	type TemplateTargetTabMode,
	type TemplateTrigger,
	type VaultQueryMatch,
} from './types';

export { TEMPLATE_TARGET_STATE_SYMBOL };

const fallbackConfigByZone = new BoundedLruMap<string, ResolvedEngineConfig>(64);

function getFallbackEngineConfig(timeZone: string): ResolvedEngineConfig {
	let cached = fallbackConfigByZone.get(timeZone);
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
 * Recursively converts a Liquid runtime value into a YAML/JSON-safe value suitable for
 * `FileManager.processFrontMatter()`, unwrapping `TemporalDrop` via `.toString()`.
 */
export function serializeFrontmatterValue(val: unknown): unknown {
	const u = unwrapLiquidValue(val);
	if (u === null || u === undefined) {
		return null;
	}
	if (u instanceof TemporalDrop || isDurationDropInstance(u)) {
		return u.toString();
	}
	if (u instanceof Date) {
		return Number.isNaN(u.getTime()) ? null : u.toISOString();
	}
	if (typeof u === 'string' || typeof u === 'boolean') {
		return u;
	}
	if (typeof u === 'number') {
		return Number.isFinite(u) ? (u === 0 ? 0 : u) : null;
	}
	if (Array.isArray(u)) {
		return (u as readonly unknown[]).map((item) => serializeFrontmatterValue(item));
	}
	if (isPlainRecord(u)) {
		const out: Record<string, unknown> = {};
		for (const key of Object.keys(u)) {
			if (FORBIDDEN_KEYS.has(key)) continue;
			out[key] = serializeFrontmatterValue(u[key]);
		}
		return out;
	}
	if (typeof u === 'bigint') {
		return u.toString();
	}
	if (typeof u === 'symbol') {
		return u.description ?? '';
	}
	return null;
}

/**
 * Deeply clones and freezes a plain frontmatter record so Liquid templates reading
 * `{{ frontmatter }}` observe an immutable snapshot.
 */
export function cloneFrozenFrontmatterSnapshot(
	raw: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
	const cloned = serializeFrontmatterValue(raw) as Record<string, unknown>;
	return deepFreeze(cloned);
}

function buildVirtualObsidianFileInput(
	targetPath: string,
	referenceTimeMs: number,
): ObsidianFileInput {
	const slashIdx = targetPath.lastIndexOf('/');
	const parentPath = slashIdx === -1 ? '' : targetPath.slice(0, slashIdx);
	const name = slashIdx === -1 ? targetPath : targetPath.slice(slashIdx + 1);
	const dotIdx = name.lastIndexOf('.');
	const basename = dotIdx > 0 ? name.slice(0, dotIdx) : name;
	const extension = dotIdx > 0 ? name.slice(dotIdx + 1) : 'md';
	return {
		path: targetPath,
		name,
		basename,
		extension,
		parent: parentPath.length > 0 ? { path: parentPath } : null,
		stat: {
			ctime: referenceTimeMs,
			mtime: referenceTimeMs,
			size: 0,
		},
	};
}

/**
 * Builds a frozen virtual `NormalizedDocument` for an in-flight `"newNote"` block from its
 * current `targetPath`, serialized `frontmatterRaw`, pinned `referenceTimeMs`, and `resolvedConfig`.
 */
export function buildVirtualNormalizedDocument(
	targetPath: string,
	frontmatterRaw: Readonly<Record<string, unknown>>,
	referenceTimeMs: number,
	resolvedConfig: ResolvedEngineConfig,
): NormalizedDocument {
	const fileInput = buildVirtualObsidianFileInput(targetPath, referenceTimeMs);
	const doc = normalizeObsidianMetadata(
		fileInput,
		{ frontmatter: frontmatterRaw },
		resolvedConfig,
	);
	doc.backlinks = EMPTY_FROZEN_ARRAY;
	return deepFreeze(doc);
}

/**
 * Projects the 11 Stage-1 `VaultQueryMatch` fields (plus non-enumerable `locations`) onto a frozen `@this` object.
 */
export function projectHostObjectFromDocument(doc: NormalizedDocument): VaultQueryMatch {
	return projectVaultQueryMatch(doc, doc.backlinks ?? EMPTY_FROZEN_ARRAY);
}

/**
 * Per-block mutable state holder attached behind `TEMPLATE_TARGET_STATE_SYMBOL` on `ctx.globals`.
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
	readonly rootRecord: Record<string, unknown>;
	readonly sourcePath: string;
	readonly hostPinned: boolean;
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
	if (!raw || typeof raw !== 'object') {
		return null;
	}
	if (isRawNormalizedDocument(raw)) {
		return projectVaultQueryMatch(raw, raw.backlinks ?? EMPTY_FROZEN_ARRAY);
	}
	return raw;
}

function normalizeCreatedNotesList(
	raw: readonly (VaultQueryMatch | NormalizedDocument)[] | undefined,
): readonly VaultQueryMatch[] {
	if (raw === undefined || raw.length === 0) {
		return EMPTY_FROZEN_ARRAY;
	}
	const projected: VaultQueryMatch[] = raw.map((el) =>
		isRawNormalizedDocument(el)
			? projectVaultQueryMatch(el, el.backlinks ?? EMPTY_FROZEN_ARRAY)
			: el,
	);
	return Object.freeze(projected);
}

/**
 * Initializes `TemplateTargetState` for a Pass 2 template render and binds it onto `rootRecord`
 * under `TEMPLATE_TARGET_STATE_SYMBOL`.
 */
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
			const defaultFolder = runtimeContext?.template?.folders.default ?? '';
			initialPath = resolveInitialNewNoteTargetPath(
				defaultFolder,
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
	const frontmatterRaw: Record<string, unknown> = {};
	const frontmatterSnapshot = Object.freeze({});
	const virtualDoc =
		trigger === 'newNote' && !hostPinned
			? buildVirtualNormalizedDocument(
					initialPath,
					frontmatterRaw,
					referenceTimeMs,
					resolvedConfig,
				)
			: null;

	const initialTabMode: TemplateTargetTabMode = runtimeContext?.tabMode ?? 'background';
	const inputState = runtimeContext?.inputState ?? new TemplateInputState();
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
		rootRecord,
		sourcePath: typeof runtimeContext?.sourcePath === 'string' ? runtimeContext.sourcePath : '',
		hostPinned,
		targetPath: initialPath,
		tabMode: initialTabMode,
		targetReached: false,
		targetMode: DEFAULT_TARGET_MODE,
		targetMarkers: null,
		targetSkipped: false,
		existingBaseDoc: null,
		frontmatterRaw,
		frontmatterSnapshot,
		hasFrontmatterMutations: false,
		virtualDoc,
		cursorSelections: EMPTY_FROZEN_ARRAY,
	};

	rootRecord['@trigger'] = trigger;
	rootRecord['@template'] = runtimeContext?.template ?? null;
	rootRecord['@active'] = isReactive
		? null
		: normalizeActiveNoteMatch(runtimeContext?.activeNote);
	rootRecord['@created'] = isReactive
		? EMPTY_FROZEN_ARRAY
		: normalizeCreatedNotesList(runtimeContext?.createdNotes);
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

/**
 * Reads the unshadowable `TemplateTargetState` from a LiquidJS `Context` or root scope object.
 */
export function readTemplateTargetState(
	ctxOrRoot: Context | Record<PropertyKey, unknown> | undefined,
): TemplateTargetState | null {
	if (!ctxOrRoot || typeof ctxOrRoot !== 'object') {
		return null;
	}
	if (TEMPLATE_TARGET_STATE_SYMBOL in ctxOrRoot) {
		const direct: unknown = Reflect.get(ctxOrRoot, TEMPLATE_TARGET_STATE_SYMBOL);
		return isTemplateTargetState(direct) ? direct : null;
	}
	const ctxInternal = ctxOrRoot as unknown as {
		globals?: Record<PropertyKey, unknown>;
		environments?: Record<PropertyKey, unknown>;
	};
	const fromGlobals = ctxInternal.globals?.[TEMPLATE_TARGET_STATE_SYMBOL];
	if (isTemplateTargetState(fromGlobals)) {
		return fromGlobals;
	}
	const fromEnvs = ctxInternal.environments?.[TEMPLATE_TARGET_STATE_SYMBOL];
	if (isTemplateTargetState(fromEnvs)) {
		return fromEnvs;
	}
	return null;
}

/**
 * Reads the unshadowable `isReactive` flag from a LiquidJS `Context` or root scope object,
 * defaulting to `true` when invoked outside a Pass 2 template render.
 */
export function isReactiveTemplateContext(
	ctxOrRoot: Context | Record<PropertyKey, unknown> | undefined,
): boolean {
	return readTemplateTargetState(ctxOrRoot)?.isReactive ?? true;
}

/**
 * Reads the active `RenderBudget` from a LiquidJS `Context` or root scope object,
 * defaulting to `INTERACTIVE_RENDER_BUDGET` when invoked outside a Pass 2 template render.
 */
export function readActiveRenderBudget(
	ctxOrRoot: Context | Record<PropertyKey, unknown> | undefined,
): RenderBudget {
	return readTemplateTargetState(ctxOrRoot)?.renderBudget ?? INTERACTIVE_RENDER_BUDGET;
}

/**
 * Records a non-blocking Pass 2 runtime `TemplateDiagnostic` on `state`, deduplicating
 * identical `(code, file, startOffset, endOffset, issue)` entries across loop iterations.
 */
export function recordTemplateRuntimeDiagnostic(
	state: TemplateTargetState | null | undefined,
	diagnostic: TemplateDiagnostic,
): void {
	if (!state) {
		return;
	}
	let seen = runtimeDiagnosticKeysByState.get(state);
	if (!seen) {
		seen = new Set<string>();
		runtimeDiagnosticKeysByState.set(state, seen);
	}
	const filePart = diagnostic.file ?? '';
	const beginPart = diagnostic.span ? String(diagnostic.span.startOffset) : '';
	const endPart = diagnostic.span ? String(diagnostic.span.endOffset) : '';
	const dedupeKey = `${diagnostic.code}\u0000${filePart}\u0000${beginPart}\u0000${endPart}\u0000${diagnostic.issue}`;
	if (seen.has(dedupeKey)) {
		return;
	}
	seen.add(dedupeKey);
	state.runtimeDiagnostics.push(Object.freeze({ ...diagnostic }));
}

/**
 * Records a vault-relative `.md` path read or probed by `| content` during Pass 2 so reactive
 * caches and `ActiveQueryRoster` can observe edits to referenced or transcluded notes.
 */
export function recordContentReadPath(
	state: TemplateTargetState | null | undefined,
	vaultPath: string,
): void {
	if (!state || typeof vaultPath !== 'string' || vaultPath.length === 0) {
		return;
	}
	state.contentReadPaths.add(vaultPath);
}

/**
 * Applies a validated `{% target %}` update to `state`: updates `targetPath`, `@target`,
 * `targetMode`, and `targetMarkers`, and in `"newNote"` mode claims/occupies the path and
 * binds virtual or existing `this`.
 */
export async function applyTargetPathMutation(
	state: TemplateTargetState,
	validatedPath: string,
	tabMode?: TemplateTargetTabMode,
	mode: NormalizedTargetMode = DEFAULT_TARGET_MODE,
	markers: readonly string[] | null = null,
): Promise<string> {
	state.targetReached = true;
	state.targetMode = mode;
	state.targetMarkers = markers;
	if (tabMode !== undefined) {
		state.tabMode = tabMode;
	}

	if (state.trigger !== 'newNote') {
		state.targetPath = validatedPath;
		state.targetSkipped = false;
		state.existingBaseDoc = null;
		state.rootRecord['@target'] = validatedPath;
		return validatedPath;
	}

	let resolvedPath = validatedPath;
	let existingDoc: NormalizedDocument | null = null;
	let skipped = false;

	if (mode.kind === 'create') {
		resolvedPath = state.claimRegistry
			? state.claimRegistry.claim(state.blockIndex, validatedPath)
			: validatedPath;
	} else if (mode.kind === 'if_missing') {
		if (state.claimRegistry?.claimIfMissing) {
			const res = state.claimRegistry.claimIfMissing(state.blockIndex, validatedPath);
			resolvedPath = res.claimed ? res.path : res.existingPath;
			skipped = !res.claimed;
		} else {
			const existing = state.resolveTargetDocument
				? await state.resolveTargetDocument(validatedPath)
				: null;
			if (existing !== null) {
				state.claimRegistry?.release?.(state.blockIndex);
				resolvedPath = existing.file.path;
				skipped = true;
			}
		}
	} else {
		const occ = state.claimRegistry?.occupyExact
			? state.claimRegistry.occupyExact(state.blockIndex, validatedPath)
			: { path: validatedPath, existedPriorToBlock: false };
		existingDoc = state.resolveTargetDocument
			? await state.resolveTargetDocument(occ.path)
			: null;
		resolvedPath = existingDoc?.file.path ?? occ.path;
	}

	state.targetPath = resolvedPath;
	state.targetSkipped = skipped;
	state.existingBaseDoc = existingDoc;
	state.rootRecord['@target'] = resolvedPath;

	if (!state.hostPinned) {
		const nextDoc =
			existingDoc !== null
				? overlayFrontmatterOnExistingDocument(
						existingDoc,
						state.frontmatterSnapshot,
						state.hasFrontmatterMutations,
						state.resolvedConfig,
					)
				: buildVirtualNormalizedDocument(
						resolvedPath,
						state.frontmatterSnapshot,
						state.referenceTimeMs,
						state.resolvedConfig,
					);
		state.virtualDoc = nextDoc;
		state.rootRecord['this'] = projectHostObjectFromDocument(nextDoc);
	}

	return resolvedPath;
}

/**
 * Applies a `{% frontmatter %}` mutation to `state`: replaces `frontmatterRaw` and frozen
 * `frontmatterSnapshot` (`@frontmatter`), and in `"newNote"` mode re-normalizes `this`.
 */
export function applyFrontmatterMutation(
	state: TemplateTargetState,
	nextFrontmatterRaw: Record<string, unknown>,
): void {
	const snapshot = cloneFrozenFrontmatterSnapshot(nextFrontmatterRaw);
	state.frontmatterRaw = nextFrontmatterRaw;
	state.frontmatterSnapshot = snapshot;
	state.hasFrontmatterMutations = true;
	state.rootRecord['@frontmatter'] = snapshot;

	if (state.trigger === 'newNote' && !state.hostPinned) {
		const nextDoc =
			state.existingBaseDoc !== null
				? overlayFrontmatterOnExistingDocument(
						state.existingBaseDoc,
						snapshot,
						true,
						state.resolvedConfig,
					)
				: buildVirtualNormalizedDocument(
						state.targetPath,
						snapshot,
						state.referenceTimeMs,
						state.resolvedConfig,
					);
		state.virtualDoc = nextDoc;
		state.rootRecord['this'] = projectHostObjectFromDocument(nextDoc);
	}
}
