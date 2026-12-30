import {
	FORBIDDEN_KEYS,
	hasRhizomeDoNotIndexFlag,
	parseRhizomeCommandFrontmatter,
	type RhizomeCommandMode,
} from '@core/search';
import { createBoundedCsprng, type RandomValuesProvider } from '@core/uncertain';
import { resolveTemplateFolders } from './folder-paths';
import { extractTemplateDisplayPath, normalizeTemplateMappingTarget } from './template-mapping';
import type { TemplateFolderConfig } from './types';
import { isPathInTemplatesFolder } from './vault-liquid-fs';

export interface TemplateCommandRegistrationSpec {
	readonly id: string;
	readonly name: string;
	readonly mode: RhizomeCommandMode;
	readonly filePath: string;
}

interface TemplateCommandFileEntry {
	readonly filePath: string;
	readonly frontmatter: Readonly<Record<string, unknown>> | null | undefined;
}

export interface TemplateCommandWarningEntry {
	readonly filePath: string;
	readonly reason: 'outside_templates_folder' | 'invalid_mode';
	readonly invalidEntries: readonly string[];
}

export interface ActiveRegisteredTemplateCommand {
	readonly name: string;
	readonly filePath: string;
	readonly mode: RhizomeCommandMode;
}

interface TemplateCommandReconcilePlan {
	readonly nextCommandIds: Readonly<Record<string, string>>;
	readonly idsChanged: boolean;
	readonly desiredCommands: readonly TemplateCommandRegistrationSpec[];
	readonly addedOrUpdated: readonly TemplateCommandRegistrationSpec[];
	readonly removedCommandIds: readonly string[];
	readonly warnings: readonly TemplateCommandWarningEntry[];
}

const STABLE_ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';
const STABLE_ID_LENGTH = 8;
const STABLE_ID_RE = /^[a-z0-9]{8}$/;

export function isValidTemplateCommandStableId(value: unknown): value is string {
	return typeof value === 'string' && STABLE_ID_RE.test(value);
}

function getOwnValidStableId(
	map: Readonly<Record<string, string>>,
	key: string,
): string | undefined {
	if (!Object.prototype.hasOwnProperty.call(map, key)) return undefined;
	const val = map[key];
	return isValidTemplateCommandStableId(val) ? val : undefined;
}

export function mintTemplateCommandStableId(
	existingIds: Iterable<string>,
	randomValues?: RandomValuesProvider,
): string {
	const used = new Set<string>(existingIds);
	const csprng = createBoundedCsprng(randomValues);
	for (;;) {
		let candidate = '';
		for (let i = 0; i < STABLE_ID_LENGTH; i++) {
			candidate += STABLE_ID_ALPHABET[csprng.pickIndex(STABLE_ID_ALPHABET.length)]!;
		}
		if (!used.has(candidate)) return candidate;
	}
}

export function normalizeTemplateCommandIds(
	raw: unknown,
	fallback: Readonly<Record<string, string>> = {},
	folderConfig?: TemplateFolderConfig,
): Readonly<Record<string, string>> {
	const source =
		raw !== null && typeof raw === 'object' && !Array.isArray(raw)
			? (raw as Readonly<Record<string, unknown>>)
			: fallback;
	const out: Record<string, string> = {};
	const usedIds = new Set<string>();
	for (const rawKey of Object.keys(source)) {
		if (!Object.prototype.hasOwnProperty.call(source, rawKey) || FORBIDDEN_KEYS.has(rawKey)) {
			continue;
		}
		const normDisplay = normalizeTemplateMappingTarget(rawKey, folderConfig);
		const rawVal = source[rawKey];
		if (
			normDisplay === null ||
			FORBIDDEN_KEYS.has(normDisplay) ||
			!isValidTemplateCommandStableId(rawVal) ||
			Object.prototype.hasOwnProperty.call(out, normDisplay) ||
			usedIds.has(rawVal)
		) {
			continue;
		}
		out[normDisplay] = rawVal;
		usedIds.add(rawVal);
	}
	return Object.freeze(out);
}

export function buildTemplateCommandId(mode: RhizomeCommandMode, stableId: string): string {
	return `template:${mode}:${stableId}`;
}

export function buildTemplateCommandName(mode: RhizomeCommandMode, displayPath: string): string {
	return mode === 'create'
		? `Create new note from template: ${displayPath}`
		: `Insert from template: ${displayPath}`;
}

function areCommandIdMapsEqual(
	a: Readonly<Record<string, string>>,
	b: Readonly<Record<string, string>>,
): boolean {
	const keysA = Object.keys(a);
	const keysB = Object.keys(b);
	return (
		keysA.length === keysB.length &&
		keysA.every((k) => Object.prototype.hasOwnProperty.call(b, k) && a[k] === b[k])
	);
}

function cleanVaultSlashes(rawPath: string): string {
	return rawPath
		.trim()
		.replace(/\\/g, '/')
		.replace(/\/+/g, '/')
		.replace(/^\/+|\/+$/g, '');
}

/** Migrates `<displayPath> -> <stableId>` entries across single-file and subfolder renames. */
export function migrateTemplateCommandIdsOnRename(
	currentIds: Readonly<Record<string, string>>,
	oldPath: string,
	newPath: string,
	folderConfig?: TemplateFolderConfig,
): { readonly nextCommandIds: Readonly<Record<string, string>>; readonly changed: boolean } {
	const normalized = normalizeTemplateCommandIds(currentIds, {}, folderConfig);
	const folders = resolveTemplateFolders(folderConfig);
	const cleanOld = cleanVaultSlashes(oldPath);
	const cleanNew = cleanVaultSlashes(newPath);
	if (cleanOld.length === 0 || cleanNew.length === 0 || cleanOld === cleanNew) {
		return { nextCommandIds: normalized, changed: false };
	}

	const oldIsMd = cleanOld.toLowerCase().endsWith('.md');
	const newIsMd = cleanNew.toLowerCase().endsWith('.md');
	const oldInTemplates = isPathInTemplatesFolder(cleanOld, folderConfig);
	const newInTemplates = isPathInTemplatesFolder(cleanNew, folderConfig);

	const next: Record<string, string> = { ...normalized };
	if (oldIsMd) {
		if (!oldInTemplates) {
			return { nextCommandIds: normalized, changed: false };
		}
		const oldDisplay = extractTemplateDisplayPath(cleanOld, folders.templatesFolder);
		const existingId = getOwnValidStableId(next, oldDisplay);
		if (existingId === undefined) {
			return { nextCommandIds: normalized, changed: false };
		}
		delete next[oldDisplay];
		if (newIsMd && newInTemplates) {
			const newDisplay = extractTemplateDisplayPath(cleanNew, folders.templatesFolder);
			if (!FORBIDDEN_KEYS.has(newDisplay)) {
				next[newDisplay] = existingId;
			}
		}
		const frozen = Object.freeze(next);
		return {
			nextCommandIds: frozen,
			changed: !areCommandIdMapsEqual(normalized, frozen),
		};
	}

	// Folder rename affecting `<templatesFolder>/<subPrefix>/...` (never sibling `<subPrefix>.md`)
	if (!oldInTemplates) {
		return { nextCommandIds: normalized, changed: false };
	}
	const oldPrefix = extractTemplateDisplayPath(cleanOld, folders.templatesFolder);
	const newPrefix = newInTemplates
		? extractTemplateDisplayPath(cleanNew, folders.templatesFolder)
		: null;
	for (const key of Object.keys(normalized)) {
		if (oldPrefix.length === 0 || key.startsWith(`${oldPrefix}/`)) {
			const id = getOwnValidStableId(next, key);
			if (id === undefined) continue;
			delete next[key];
			if (newPrefix !== null) {
				const relocated =
					oldPrefix.length === 0
						? newPrefix.length > 0
							? `${newPrefix}/${key}`
							: key
						: newPrefix.length > 0
							? `${newPrefix}${key.slice(oldPrefix.length)}`
							: key.slice(oldPrefix.length + 1);
				if (relocated.length > 0 && !FORBIDDEN_KEYS.has(relocated)) {
					next[relocated] = id;
				}
			}
		}
	}
	const frozen = Object.freeze(next);
	return {
		nextCommandIds: frozen,
		changed: !areCommandIdMapsEqual(normalized, frozen),
	};
}

export function planTemplateCommandReconciliation(params: {
	readonly files: readonly TemplateCommandFileEntry[];
	readonly currentCommandIds: Readonly<Record<string, string>>;
	readonly activeRegisteredById: ReadonlyMap<string, ActiveRegisteredTemplateCommand>;
	readonly folderConfig?: TemplateFolderConfig | undefined;
	readonly pruneMissingFiles?: boolean | undefined;
	readonly randomValues?: RandomValuesProvider | undefined;
}): TemplateCommandReconcilePlan {
	const {
		files,
		currentCommandIds,
		activeRegisteredById,
		folderConfig,
		pruneMissingFiles = false,
		randomValues,
	} = params;
	const folders = resolveTemplateFolders(folderConfig);
	const normalizedCurrent = normalizeTemplateCommandIds(currentCommandIds, {}, folderConfig);
	const nextIds: Record<string, string> = { ...normalizedCurrent };

	const sortedFiles = [...files].sort((a, b) =>
		a.filePath < b.filePath ? -1 : a.filePath > b.filePath ? 1 : 0,
	);
	const presentDisplayPaths = new Set<string>();
	for (const entry of sortedFiles) {
		if (
			entry.filePath.toLowerCase().endsWith('.md') &&
			isPathInTemplatesFolder(entry.filePath, folderConfig)
		) {
			presentDisplayPaths.add(
				extractTemplateDisplayPath(entry.filePath, folders.templatesFolder),
			);
		}
	}

	if (pruneMissingFiles) {
		for (const key of Object.keys(nextIds)) {
			if (!presentDisplayPaths.has(key)) {
				delete nextIds[key];
			}
		}
	}

	const usedIds = new Set<string>(Object.values(nextIds));
	const desiredCommands: TemplateCommandRegistrationSpec[] = [];
	const desiredIds = new Set<string>();
	const addedOrUpdated: TemplateCommandRegistrationSpec[] = [];
	const warnings: TemplateCommandWarningEntry[] = [];

	for (const entry of sortedFiles) {
		if (!entry.filePath.toLowerCase().endsWith('.md')) continue;
		if (hasRhizomeDoNotIndexFlag(entry.frontmatter)) continue;
		const parsed = parseRhizomeCommandFrontmatter(entry.frontmatter);
		if (!parsed.present) continue;

		if (!isPathInTemplatesFolder(entry.filePath, folderConfig)) {
			warnings.push(
				Object.freeze({
					filePath: entry.filePath,
					reason: 'outside_templates_folder',
					invalidEntries: Object.freeze([]),
				}),
			);
			continue;
		}

		if (parsed.invalidEntries.length > 0) {
			warnings.push(
				Object.freeze({
					filePath: entry.filePath,
					reason: 'invalid_mode',
					invalidEntries: parsed.invalidEntries,
				}),
			);
		}
		if (parsed.modes.length === 0) continue;

		const displayPath = extractTemplateDisplayPath(entry.filePath, folders.templatesFolder);
		if (FORBIDDEN_KEYS.has(displayPath)) continue;

		let stableId = getOwnValidStableId(nextIds, displayPath);
		if (!stableId) {
			stableId = mintTemplateCommandStableId(usedIds, randomValues);
			nextIds[displayPath] = stableId;
			usedIds.add(stableId);
		}

		for (const mode of parsed.modes) {
			const id = buildTemplateCommandId(mode, stableId);
			if (desiredIds.has(id)) continue;
			desiredIds.add(id);
			const spec: TemplateCommandRegistrationSpec = Object.freeze({
				id,
				name: buildTemplateCommandName(mode, displayPath),
				mode,
				filePath: entry.filePath,
			});
			desiredCommands.push(spec);
			const prev = activeRegisteredById.get(id);
			if (
				!prev ||
				prev.name !== spec.name ||
				prev.filePath !== spec.filePath ||
				prev.mode !== spec.mode
			) {
				addedOrUpdated.push(spec);
			}
		}
	}

	const removedCommandIds: string[] = [];
	for (const activeId of activeRegisteredById.keys()) {
		if (!desiredIds.has(activeId)) {
			removedCommandIds.push(activeId);
		}
	}

	const frozenIds = Object.freeze(nextIds);
	return Object.freeze({
		nextCommandIds: frozenIds,
		idsChanged: !areCommandIdMapsEqual(currentCommandIds, frozenIds),
		desiredCommands: Object.freeze(desiredCommands),
		addedOrUpdated: Object.freeze(addedOrUpdated),
		removedCommandIds: Object.freeze(removedCommandIds),
		warnings: Object.freeze(warnings),
	});
}
