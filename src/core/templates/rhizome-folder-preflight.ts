import { compareFolderPathsNaturally } from './folder-sort';
import {
	DEFAULT_RHIZOME_FOLDER,
	normalizeRhizomeFolderPath,
	parseCandidateFolderSegments,
	validateRhizomeFolderPath,
} from './folder-paths';
import type { InspectVaultPathFn } from './target-path';
import type { TemplateFolderMapping } from './template-mapping';

const REQUIRED_AUTHORING_SUBFOLDERS = ['templates', 'partials', 'layouts'] as const;

export interface ValidateRhizomeFolderSelectionOptions {
	readonly configDir?: string | undefined;
	readonly inspectVaultPath?: InspectVaultPathFn | undefined;
}

export interface RhizomeFolderChangeConsequenceInput {
	readonly nextRhizomeFolder: string;
	readonly configDir?: string | undefined;
	readonly templateCommandIds: Readonly<Record<string, string>>;
	readonly nextTemplatesFolderDisplayPaths: ReadonlySet<string>;
	readonly currentFallbackFolder: string;
	readonly currentTemplateMappings: readonly TemplateFolderMapping[];
}

export interface RhizomeFolderChangeConsequences {
	readonly requiresConfirmation: boolean;
	readonly orphanedCommandDisplayPaths: readonly string[];
	readonly overlappingFallbackFolder: string | null;
	readonly overlappingTemplateMappingFolders: readonly string[];
}

function isFolderInsidePrefixCaseInsensitive(candidate: string, prefix: string): boolean {
	const cleanCandidate = candidate
		.trim()
		.replace(/\\/g, '/')
		.replace(/^\/+|\/+$/g, '')
		.toLowerCase();
	const cleanPrefix = prefix
		.trim()
		.replace(/\\/g, '/')
		.replace(/^\/+|\/+$/g, '')
		.toLowerCase();
	if (cleanCandidate.length === 0 || cleanPrefix.length === 0) {
		return false;
	}
	return cleanCandidate === cleanPrefix || cleanCandidate.startsWith(`${cleanPrefix}/`);
}

/**
 * Validates a candidate `rhizomeFolder` setting value against both static path rules and
 * case-insensitive on-disk `TFile` (`kind === 'file'`) obstructions across every ancestor segment
 * of `<rhizomeFolder>` as well as `<rhizomeFolder>/{templates,partials,layouts}`.
 */
export function validateRhizomeFolderSelection(
	rawFolder: unknown,
	options?: ValidateRhizomeFolderSelectionOptions,
): string | undefined {
	const staticError = validateRhizomeFolderPath(rawFolder, options?.configDir);
	if (staticError !== undefined) {
		return staticError;
	}
	const inspectVaultPath = options?.inspectVaultPath;
	if (!inspectVaultPath || typeof rawFolder !== 'string') {
		return undefined;
	}
	const parsed = parseCandidateFolderSegments(rawFolder, options?.configDir);
	if (!parsed.ok) {
		return parsed.reason;
	}

	const segments = parsed.joined.split('/');
	let canonicalPrefix = '';
	for (let i = 0; i < segments.length; i++) {
		const seg = segments[i]!;
		const probe = i === 0 ? seg : `${canonicalPrefix}/${seg}`;
		const inspected = inspectVaultPath(probe);
		if (inspected?.kind === 'file') {
			return `Cannot use "${parsed.joined}" because "${inspected.canonicalPath}" is already a file in the vault.`;
		}
		canonicalPrefix = inspected?.kind === 'folder' ? inspected.canonicalPath : probe;
	}

	for (const sub of REQUIRED_AUTHORING_SUBFOLDERS) {
		const subProbe = `${canonicalPrefix}/${sub}`;
		const subInspected = inspectVaultPath(subProbe);
		if (subInspected?.kind === 'file') {
			return `Cannot use "${parsed.joined}" because "${subInspected.canonicalPath}" is already a file in the vault.`;
		}
	}

	return undefined;
}

/**
 * Evaluates pre-commit consequences when changing `rhizomeFolder` to `nextRhizomeFolder`:
 * orphaned `templateCommandIds` whose hotkey bindings will reset after restart/rebuild, and
 * configured `newNoteFallbackFolder` / `templateMappings` folders overlapped by `nextRhizomeFolder`.
 */
export function planRhizomeFolderChangeConsequences(
	input: RhizomeFolderChangeConsequenceInput,
): RhizomeFolderChangeConsequences {
	const resolvedNext = normalizeRhizomeFolderPath(
		input.nextRhizomeFolder,
		DEFAULT_RHIZOME_FOLDER,
		input.configDir,
	);

	const orphanedCommandDisplayPaths: string[] = [];
	for (const displayPath of Object.keys(input.templateCommandIds)) {
		if (!input.nextTemplatesFolderDisplayPaths.has(displayPath)) {
			orphanedCommandDisplayPaths.push(displayPath);
		}
	}
	orphanedCommandDisplayPaths.sort(compareFolderPathsNaturally);

	const trimmedFallback = input.currentFallbackFolder
		.trim()
		.replace(/\\/g, '/')
		.replace(/^\/+|\/+$/g, '');
	const overlappingFallbackFolder =
		trimmedFallback.length > 0 &&
		isFolderInsidePrefixCaseInsensitive(trimmedFallback, resolvedNext)
			? input.currentFallbackFolder
			: null;

	const overlappingTemplateMappingFolders: string[] = [];
	for (const mapping of input.currentTemplateMappings) {
		if (isFolderInsidePrefixCaseInsensitive(mapping.folder, resolvedNext)) {
			overlappingTemplateMappingFolders.push(mapping.folder);
		}
	}
	overlappingTemplateMappingFolders.sort(compareFolderPathsNaturally);

	const requiresConfirmation =
		orphanedCommandDisplayPaths.length > 0 ||
		overlappingFallbackFolder !== null ||
		overlappingTemplateMappingFolders.length > 0;

	return Object.freeze({
		requiresConfirmation,
		orphanedCommandDisplayPaths: Object.freeze(orphanedCommandDisplayPaths),
		overlappingFallbackFolder,
		overlappingTemplateMappingFolders: Object.freeze(overlappingTemplateMappingFolders),
	});
}
