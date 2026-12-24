import { EMPTY_PROSE_HIERARCHY_STATS } from '@core/scanner';
import { deepFreeze } from '@core/cache/deep-freeze';
import {
	EMPTY_FROZEN_ARRAY,
	FORBIDDEN_KEYS,
	type NormalizedDocument,
	normalizeObsidianMetadata,
	type ObsidianFileInput,
	type ResolvedEngineConfig,
} from '@core/search';
import { isAnyUncertainDrop, isUncertainSpec } from '@core/uncertain';
import { isDurationDropInstance } from './duration-drop';
import { isPlainRecord } from './projection-evaluator';
import { overlayFrontmatterOnExistingDocument } from './target-existing-doc';
import { DEFAULT_TARGET_MODE, type NormalizedTargetMode } from './target-mode-options';
import type { TargetClaimDiagnosticSite } from './target-path';
import type { TemplateTargetState } from './template-target-state';
import { TemporalDrop, unwrapLiquidValue } from './temporal-drop';
import { projectVaultQueryMatch, type TemplateTargetTabMode, type VaultQueryMatch } from './types';

/**
 * Recursively converts a Liquid runtime value into a YAML/JSON-safe value suitable for
 * `FileManager.processFrontMatter()`, unwrapping `TemporalDrop` via `.toString()`.
 */
export function serializeFrontmatterValue(val: unknown): unknown {
	const u = unwrapLiquidValue(val);
	if (u === null || u === undefined) {
		return null;
	}
	if (u instanceof TemporalDrop || isDurationDropInstance(u) || isAnyUncertainDrop(u)) {
		return u.toString();
	}
	if (isUncertainSpec(u)) {
		return `~${String(u.low)}, ${String(u.high)}~`;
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
	doc.mentions = EMPTY_FROZEN_ARRAY;
	return deepFreeze(doc);
}

/**
 * Projects the Stage-1 `VaultQueryMatch` fields (plus non-enumerable `locations`) onto a frozen `this` object.
 */
export function projectHostObjectFromDocument(
	doc: NormalizedDocument,
	nnOrder: number | null = null,
): VaultQueryMatch {
	return projectVaultQueryMatch(
		doc,
		doc.backlinks ?? EMPTY_FROZEN_ARRAY,
		nnOrder,
		EMPTY_PROSE_HIERARCHY_STATS,
		doc.mentions ?? EMPTY_FROZEN_ARRAY,
	);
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
	site?: TargetClaimDiagnosticSite,
): Promise<string> {
	state.targetReached = true;
	state.targetMode = mode;
	state.targetMarkers = markers;
	if (tabMode !== undefined) {
		state.tabMode = tabMode;
	}

	if (!state.targetStaging) {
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
			? state.claimRegistry.claim(state.blockIndex, validatedPath, site)
			: validatedPath;
	} else if (mode.kind === 'if_missing') {
		if (state.claimRegistry?.claimIfMissing) {
			const res = state.claimRegistry.claimIfMissing(state.blockIndex, validatedPath, site);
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
			? state.claimRegistry.occupyExact(state.blockIndex, validatedPath, site)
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
						state.resolveLinkPath,
					)
				: buildVirtualNormalizedDocument(
						resolvedPath,
						state.frontmatterSnapshot,
						state.referenceTimeMs,
						state.resolvedConfig,
					);
		state.virtualDoc = nextDoc;
		const existingRank =
			existingDoc !== null
				? (state.resolveTreeOrderRank?.(existingDoc.file.path) ?? null)
				: null;
		state.rootRecord['this'] = projectHostObjectFromDocument(nextDoc, existingRank);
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
	if (state.uncertainBranchDepth > 0) {
		const err = new Error(
			"'{% frontmatter %}' cannot execute inside an uncertain '{% if %}' branch.",
		) as Error & { hint?: string };
		err.hint =
			"Collapse the condition with an explicit threshold (e.g. '>= 80%') or assign an uncertain value to a variable and stage it via '{% frontmatter %}' outside the '{% if %}' block.";
		throw err;
	}
	const snapshot = cloneFrozenFrontmatterSnapshot(nextFrontmatterRaw);
	state.frontmatterRaw = nextFrontmatterRaw;
	state.frontmatterSnapshot = snapshot;
	state.hasFrontmatterMutations = true;
	state.rootRecord['@frontmatter'] = snapshot;

	if (
		(state.targetStaging || (!state.isReactive && state.existingBaseDoc !== null)) &&
		!state.hostPinned
	) {
		const nextDoc =
			state.existingBaseDoc !== null
				? overlayFrontmatterOnExistingDocument(
						state.existingBaseDoc,
						snapshot,
						true,
						state.resolvedConfig,
						state.resolveLinkPath,
					)
				: buildVirtualNormalizedDocument(
						state.targetPath,
						snapshot,
						state.referenceTimeMs,
						state.resolvedConfig,
					);
		state.virtualDoc = nextDoc;
		const existingRank =
			state.existingBaseDoc !== null
				? (state.resolveTreeOrderRank?.(state.existingBaseDoc.file.path) ?? null)
				: null;
		state.rootRecord['this'] = projectHostObjectFromDocument(nextDoc, existingRank);
	}
}
