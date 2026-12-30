import {
	type App,
	getLanguage,
	type MarkdownPostProcessorContext,
	normalizePath,
	Platform,
} from 'obsidian';
import { hasRhizomeDoNotIndexFlag, type ResolvedEngineConfig } from '@core/search';
import {
	parseOpeningFenceLine,
	resolveCodeBlockHeadingLevel,
	type RhizomeCodeBlockFlavor,
	TargetPathClaimRegistry,
	type TemplateDiagnostic,
	type TemplateFolderConfig,
	TemplateInputState,
	type TemplatePlatformFlags,
	type TemplateRuntimeContext,
	type TemplateTargetTabMode,
} from '@core/templates';
import type RhizomePlugin from '../main';
import { createObsidianContentPort } from './obsidian-content-adapter';
import { buildTemplateMetadataSnapshot } from './template-folder-ladder';
import { loadExistingDiskTargetNote } from './template-target-resolver';
import { resolveDefaultTimeZone, VaultPropertyTypeStore } from './vault-property-type-store';
import {
	createVaultDirectoryChildrenLookup,
	createVaultTargetPathInspector,
	resolveSafeVaultRelativePath,
} from './vault-target-tree';

/**
 * Resolves `TemplatePlatformFlags` from Obsidian's `Platform` object while reconciling
 * `app.isMobile` when boolean so both real Capacitor mobile builds and `obsidian dev:mobile on`
 * desktop emulation switch `isMobile` / `isDesktop` and `LongFormRenderBudget` deterministically.
 */
export function resolveObsidianPlatformFlags(app?: App | null): TemplatePlatformFlags {
	const rawAppMobile =
		app && typeof app === 'object' ? (app as { isMobile?: unknown }).isMobile : undefined;
	const appIsMobile = typeof rawAppMobile === 'boolean' ? rawAppMobile : false;
	const isMobile = appIsMobile || Boolean(Platform.isMobile);
	const isDesktop = !isMobile;
	return Object.freeze({
		isDesktop,
		isMobile,
		isDesktopApp: Boolean(Platform.isDesktopApp),
		isMobileApp: Boolean(Platform.isMobileApp),
		isIosApp: Boolean(Platform.isIosApp),
		isAndroidApp: Boolean(Platform.isAndroidApp),
		isPhone: Boolean(Platform.isPhone),
		isTablet: Boolean(Platform.isTablet),
		isMacOS: Boolean(Platform.isMacOS),
		isWin: Boolean(Platform.isWin),
		isLinux: Boolean(Platform.isLinux),
		isSafari: Boolean(Platform.isSafari),
	});
}

export function lookupVaultMarkdownFile(
	plugin: RhizomePlugin,
	vaultRelativePath: string,
): ReturnType<typeof plugin.app.vault.getMarkdownFiles>[number] | undefined {
	const normalized = normalizePath(vaultRelativePath);
	return (
		plugin.app.vault.getFileByPath(normalized) ??
		plugin.app.vault.getMarkdownFiles().find((f) => f.path === normalized)
	);
}

export function lookupHostHeadingLevel(
	plugin: RhizomePlugin,
	sourcePath: string,
	ctx: MarkdownPostProcessorContext,
	el: HTMLElement,
): number {
	if (sourcePath.length === 0 || typeof ctx.getSectionInfo !== 'function') {
		return 0;
	}
	const sectionInfo = ctx.getSectionInfo(el);
	const lineStart = sectionInfo?.lineStart;
	if (typeof lineStart !== 'number' || !Number.isFinite(lineStart) || lineStart <= 0) {
		return 0;
	}
	const matchedFile = lookupVaultMarkdownFile(plugin, sourcePath);
	if (!matchedFile) {
		return 0;
	}
	const cache = plugin.app.metadataCache.getFileCache(matchedFile);
	return resolveCodeBlockHeadingLevel(cache?.headings, lineStart);
}

/**
 * Ensures `VaultPropertyTypeStore` is fresh via `stat` and returns `ResolvedEngineConfig` for `timeZone`.
 */
export async function resolveCodeBlockEngineConfig(
	plugin: RhizomePlugin,
	timeZone: string = resolveDefaultTimeZone(),
): Promise<{ readonly timeZone: string; readonly resolvedConfig: ResolvedEngineConfig }> {
	const store =
		plugin.propertyTypeStore ?? new VaultPropertyTypeStore(plugin.app, plugin.loggerAdapter);
	await store.ensureFresh();
	const resolvedConfig = store.getEngineConfig(timeZone);
	return { timeZone: resolvedConfig.timeZone, resolvedConfig };
}

export function buildBaseRuntimeContext(
	plugin: RhizomePlugin,
	referenceTimeMs: number,
	sourcePath: string,
	ctx: MarkdownPostProcessorContext,
	el: HTMLElement,
	resolvedConfig?: ResolvedEngineConfig,
	timeZoneOverride?: string,
): TemplateRuntimeContext {
	const vaultWithGetName = plugin.app.vault as { getName?: () => string };
	const vaultName =
		typeof vaultWithGetName.getName === 'function' ? vaultWithGetName.getName() : '';
	const language = typeof getLanguage === 'function' ? getLanguage() : 'en';
	const effectiveTimeZone = timeZoneOverride ?? resolveDefaultTimeZone();
	const effectiveConfig =
		resolvedConfig ??
		(plugin.propertyTypeStore?.isHydrated
			? plugin.propertyTypeStore.getEngineConfig(effectiveTimeZone)
			: undefined);
	const previewSnap =
		sourcePath.length > 0 ? plugin.previewInputStore?.get(sourcePath) : undefined;
	return {
		sourcePath,
		referenceTimeMs,
		timeZone: effectiveConfig?.timeZone ?? effectiveTimeZone,
		vault: vaultName,
		language,
		platform: resolveObsidianPlatformFlags(plugin.app),
		headingLevel: lookupHostHeadingLevel(plugin, sourcePath, ctx, el),
		trigger: 'dynamicCodeblock',
		isReactive: true,
		template: null,
		...(effectiveConfig !== undefined ? { resolvedConfig: effectiveConfig } : {}),
		...(previewSnap !== undefined
			? { inputState: TemplateInputState.fromSnapshot(previewSnap.input) }
			: {}),
		configDir: plugin.app.vault.configDir,
		rhizomeFolder: plugin.settings.rhizomeFolder,
		...(plugin.iconAdapter !== undefined ? { iconPort: plugin.iconAdapter } : {}),
		...(plugin.loggerAdapter !== undefined ? { logger: plugin.loggerAdapter } : {}),
		taskBlockIndex: plugin.taskBlockIndex,
		resolveTreeOrderRank: (p) => plugin.treeOrderIndex?.getRank(p) ?? null,
		isTreeOrderActive: plugin.treeOrderIndex?.isActive ?? false,
		contentPort: createObsidianContentPort(plugin, resolvedConfig, effectiveTimeZone),
	};
}

export async function buildDynamicRuntimeContextWithConfig(
	plugin: RhizomePlugin,
	referenceTimeMs: number,
	sourcePath: string,
	ctx: MarkdownPostProcessorContext,
	el: HTMLElement,
): Promise<{
	readonly runtimeContext: TemplateRuntimeContext;
	readonly resolvedConfig: ResolvedEngineConfig;
}> {
	const baseTz = resolveDefaultTimeZone();
	const { timeZone, resolvedConfig } = await resolveCodeBlockEngineConfig(plugin, baseTz);
	return {
		runtimeContext: buildBaseRuntimeContext(
			plugin,
			referenceTimeMs,
			sourcePath,
			ctx,
			el,
			resolvedConfig,
			timeZone,
		),
		resolvedConfig,
	};
}

/**
 * Inspects the opening fence line of a mounted `rhizome` or `rhizome-sample` codeblock via
 * `ctx.getSectionInfo(el)` using {@link parseOpeningFenceLine}, returning its `tabMode`,
 * normalized `fromPath`, and any Pass-1 `TEMPLATE_SYNTAX_ERROR` diagnostic when invalid
 * fence options are present.
 */
export function inspectMountedCodeBlockFence(
	ctx: MarkdownPostProcessorContext,
	el: HTMLElement,
	fallbackFlavor: RhizomeCodeBlockFlavor = 'rhizome',
	configDir?: string | null,
): {
	readonly tabMode: TemplateTargetTabMode;
	readonly fromPath: string | null;
	readonly fenceDiagnostic: TemplateDiagnostic | null;
} {
	if (typeof ctx.getSectionInfo !== 'function') {
		return { tabMode: 'background', fromPath: null, fenceDiagnostic: null };
	}
	const sectionInfo = ctx.getSectionInfo(el);
	const lineStart = sectionInfo?.lineStart;
	const docText = sectionInfo?.text;
	if (
		typeof lineStart !== 'number' ||
		!Number.isFinite(lineStart) ||
		lineStart < 0 ||
		typeof docText !== 'string' ||
		docText.length === 0
	) {
		return { tabMode: 'background', fromPath: null, fenceDiagnostic: null };
	}
	const lines = docText.split(/\r?\n/);
	const fenceLine = lines[lineStart] ?? '';
	const parsed = parseOpeningFenceLine(
		fenceLine,
		0,
		configDir !== undefined ? { configDir } : undefined,
	);
	if (!parsed || parsed.flavor === null) {
		return { tabMode: parsed?.tabMode ?? 'background', fromPath: null, fenceDiagnostic: null };
	}
	if (parsed.fenceInfoError !== null) {
		void fallbackFlavor;
		return {
			tabMode: 'background',
			fromPath: null,
			fenceDiagnostic: Object.freeze({
				code: 'TEMPLATE_SYNTAX_ERROR',
				severity: 'error',
				issue: parsed.fenceInfoError.issue,
				hint: parsed.fenceInfoError.hint,
				span: null,
				file: null,
			}),
		};
	}
	return { tabMode: parsed.tabMode, fromPath: parsed.fromPath, fenceDiagnostic: null };
}

export async function buildNewNotePreviewRuntimeContext(
	plugin: RhizomePlugin,
	referenceTimeMs: number,
	sourcePath: string,
	ctx: MarkdownPostProcessorContext,
	el: HTMLElement,
	folderConfig: TemplateFolderConfig,
): Promise<TemplateRuntimeContext> {
	const baseTz = resolveDefaultTimeZone();
	const { timeZone, resolvedConfig } = await resolveCodeBlockEngineConfig(plugin, baseTz);
	const base = buildBaseRuntimeContext(
		plugin,
		referenceTimeMs,
		sourcePath,
		ctx,
		el,
		resolvedConfig,
		timeZone,
	);
	const templateFile = lookupVaultMarkdownFile(plugin, sourcePath);
	const templateMeta = templateFile
		? await buildTemplateMetadataSnapshot(
				plugin.app,
				templateFile,
				folderConfig,
				plugin.settings.newNoteDefaultFolderRung ?? 'notebookNavigator',
				resolvedConfig,
				{ fallbackFolder: plugin.settings.newNoteFallbackFolder ?? '' },
			)
		: null;
	const claimRegistry = new TargetPathClaimRegistry(
		createVaultDirectoryChildrenLookup(plugin.app),
		{ inspectVaultPath: createVaultTargetPathInspector(plugin.app) },
	);
	const sectionLineStart =
		typeof ctx.getSectionInfo === 'function' ? ctx.getSectionInfo(el)?.lineStart : undefined;
	const fenceStartLine =
		typeof sectionLineStart === 'number' &&
		Number.isFinite(sectionLineStart) &&
		sectionLineStart >= 0
			? sectionLineStart + 1
			: 0;
	const previewStore = plugin.previewInputStore;
	const hasPreview = sourcePath.length > 0 && (previewStore?.has(sourcePath) ?? false);
	return {
		...base,
		trigger: 'newNote',
		isReactive: true,
		tabMode: inspectMountedCodeBlockFence(ctx, el, 'rhizome').tabMode,
		template: templateMeta,
		...(hasPreview && previewStore !== undefined
			? { createdNotes: previewStore.resolveCreatedForFenceLine(sourcePath, fenceStartLine) }
			: {}),
		claimRegistry,
		resolvedConfig,
		configDir: plugin.app.vault.configDir,
		rhizomeFolder: plugin.settings.rhizomeFolder,
		resolveTargetDocument: async (targetPath) => {
			const loaded = await loadExistingDiskTargetNote(plugin, resolvedConfig, targetPath, {
				cachedReadOnly: true,
			});
			return loaded?.doc ?? null;
		},
	};
}

export async function readVaultTemplateNote(
	plugin: RhizomePlugin,
	vaultRelativePath: string,
): Promise<string | null> {
	const normalized = resolveSafeVaultRelativePath(plugin.app.vault.configDir, vaultRelativePath);
	if (normalized === null) return null;
	const matchedFile = lookupVaultMarkdownFile(plugin, normalized);
	if (matchedFile) {
		const cache = plugin.app.metadataCache.getFileCache(matchedFile);
		if (hasRhizomeDoNotIndexFlag(cache?.frontmatter)) {
			return null;
		}
		if (typeof plugin.app.vault.cachedRead === 'function') {
			return plugin.app.vault.cachedRead(matchedFile);
		}
	}
	try {
		return await plugin.app.vault.adapter.read(normalized);
	} catch {
		return null;
	}
}
