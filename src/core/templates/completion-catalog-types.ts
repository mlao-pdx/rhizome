import type { ScannedPositionMarker } from '@core/scanner';
import type { ObsidianPropertyType } from '@core/search';
import type { AuthoringFolderRole } from './completion-registry';
import type { PartialOrLayoutParamContract } from './partial-param-contract';

/**
 * Vault property candidate surfaced by `VaultPropertyTypeStore` ∪ `FrontmatterTypeTracker` ∪ `NormalizedDocumentCache`.
 */
export interface CatalogPropertyEntry {
	readonly rawKey: string;
	readonly propertyType: ObsidianPropertyType;
	readonly onThis: boolean;
}

/**
 * Live `<ExportPath>` leaf or namespace prefix surfaced from `ExportGraph`.
 */
export interface CatalogExportEntry {
	readonly canonicalPath: string;
	readonly ownerBasename: string | null;
	readonly isNamespacePrefix: boolean;
}

/**
 * Target partial or layout contract lookup result mirrored from `AuthoringCapabilityStore`.
 */
export type CatalogTargetContractResult =
	| { readonly status: 'ok'; readonly contract: PartialOrLayoutParamContract }
	| { readonly status: 'missing' };

/**
 * Static note subpath target (`this` or a static note literal) for `#Heading` / `^block-id` completion.
 */
export type CatalogSubpathReceiver =
	{ readonly kind: 'this' } | { readonly kind: 'note'; readonly target: string };

/**
 * Zero-disk-I/O live vault/index catalog provider interface consumed by `@core` completion resolvers.
 */
export interface LanguageCatalogProvider {
	getVaultProperties(): readonly CatalogPropertyEntry[];
	getClassifierContexts(baseKeys: readonly string[] | '*'): readonly string[];
	getPartialPaths(): readonly string[];
	getLayoutPaths(): readonly string[];
	resolveTargetContract(kind: 'partial' | 'layout', rawPath: string): CatalogTargetContractResult;
	getExportEntries(): readonly CatalogExportEntry[];
	getVaultNotePaths(): readonly string[];
	getVaultFolderPrefixes(): readonly string[];
	getPositionMarkers(staticTargetPath: string): readonly ScannedPositionMarker[];
	getSubpathsForReceiver(receiver: CatalogSubpathReceiver): {
		readonly headings: readonly string[];
		readonly blocks: readonly string[];
	} | null;
	getVaultTags(): readonly string[];
	isExternalSuggestionOpen?: (() => boolean) | undefined;
	getActiveTimeZone?: (() => string) | undefined;
	getSupportedValuesOf?: ((key: 'timeZone' | 'currency') => readonly string[]) | undefined;
}

/**
 * Local Pass-1 AST symbols extracted from the enclosing codeblock and layout (`Editor Ergonomics` §3.2 #8).
 */
export interface LocalCodeBlockSymbols {
	readonly queryNames: readonly string[];
	readonly inputPaths: ReadonlyArray<readonly string[]>;
	readonly localVars: ReadonlyArray<{
		readonly segments: readonly string[];
		readonly sourceKind: 'assign' | 'mock' | 'capture' | 'for' | 'import';
		readonly detail?: string | undefined;
	}>;
	readonly activeLayoutPath: string | null;
	readonly definedBlockNames: readonly string[];
}

/**
 * Options for `extractLocalCodeBlockSymbols`.
 */
export interface ExtractLocalSymbolsOptions {
	readonly folderRole: AuthoringFolderRole;
	readonly enclosingQueryName?: string | null | undefined;
	readonly resolveTargetContract?:
		((kind: 'partial' | 'layout', rawPath: string) => CatalogTargetContractResult) | undefined;
}
