import type {
	CachedMetadata,
	MarkdownFileInfo,
	MarkdownView,
	TAbstractFile,
	TFile,
} from 'obsidian';
import { parseRhizomeCommandFrontmatter } from '@core/search';
import {
	type ActiveRegisteredTemplateCommand,
	isPathInTemplatesFolder,
	migrateTemplateCommandIdsOnRename,
	planTemplateCommandReconciliation,
	resolveTemplateFolders,
	type TemplateCommandRegistrationSpec,
	type TemplateCommandWarningEntry,
} from '@core/templates';
import type RhizomePlugin from '../main';
import { trackDevPromise } from './dev-quiescence';
import { markSensitive } from './logger-format';
import {
	validateAndInvokeTemplateCreateCommand,
	validateAndInvokeTemplateInsertCommand,
} from './template-command-invoker';

function isMarkdownEditorCtx(ctx: MarkdownView | MarkdownFileInfo): ctx is MarkdownView & {
	readonly file: TFile;
} {
	return Boolean(
		ctx.file &&
		typeof ctx.file.extension === 'string' &&
		ctx.file.extension.toLowerCase() === 'md',
	);
}

/**
 * Hydrates and reconciles zero-default-hotkey dynamic `RhizomeCommand` Command Palette commands
 * (`template:create:<stableId>`, `template:insert:<stableId>`) strictly from `MetadataCache`
 * with zero disk I/O during startup or file-event reconciliation.
 */
export class TemplateCommandRegistrar {
	private readonly activeById = new Map<string, ActiveRegisteredTemplateCommand>();
	private readonly loggedWarnings = new Map<string, string>();
	private disposed = false;

	constructor(private readonly plugin: RhizomePlugin) {}

	register(): void {
		this.disposed = false;
		const { app } = this.plugin;
		this.plugin.register(() => this.dispose());

		this.plugin.registerEvent(
			app.metadataCache.on('resolved', () => {
				this.reconcileAll({ pruneMissingFiles: false });
			}),
		);
		this.plugin.registerEvent(
			app.metadataCache.on('changed', (file, _data, cache) => {
				this.handleMetadataChanged(file, cache);
			}),
		);
		this.plugin.registerEvent(
			app.metadataCache.on('deleted', (file, prevCache) => {
				this.handleMetadataDeleted(file, prevCache);
			}),
		);
		this.plugin.registerEvent(
			app.vault.on('rename', (file, oldPath) => {
				this.handleRename(file, oldPath);
			}),
		);

		const readySync = this.plugin
			.waitForVaultReady(this.plugin.unloadSignal ?? undefined)
			.then(() => {
				if (!this.disposed && !this.plugin.isUnloaded) {
					const folders = resolveTemplateFolders(this.plugin.getTemplateFolderConfig());
					const vaultPopulated =
						app.vault.getMarkdownFiles().length > 0 ||
						app.vault.getFolderByPath(folders.templatesFolder) !== null;
					this.reconcileAll({ pruneMissingFiles: vaultPopulated });
				}
			})
			.catch((err: unknown) => {
				if (!this.disposed && !this.plugin.isUnloaded) {
					this.plugin.loggerAdapter?.log(
						'error',
						'Failed to reconcile template commands on startup',
						{
							source: 'template.commands',
							error: err instanceof Error ? err.message : String(err),
						},
					);
				}
			});
		if (__DEV__) void trackDevPromise(app, readySync, 'startup.templateCommands');
	}

	reconcileAll(options?: {
		readonly pruneMissingFiles?: boolean;
		readonly persistIds?: boolean;
	}): void {
		if (this.disposed || this.plugin.isUnloaded) return;
		const { app } = this.plugin;
		const folderConfig = this.plugin.getTemplateFolderConfig();
		const mdFiles = app.vault.getMarkdownFiles();
		const relevantEntries: Array<{
			readonly filePath: string;
			readonly frontmatter: Readonly<Record<string, unknown>> | undefined;
		}> = [];
		for (const f of mdFiles) {
			if ((f as { deleted?: boolean }).deleted) continue;
			const inTemplates = isPathInTemplatesFolder(f.path, folderConfig);
			const frontmatter = app.metadataCache.getFileCache(f)?.frontmatter;
			if (!inTemplates && !parseRhizomeCommandFrontmatter(frontmatter).present) {
				continue;
			}
			relevantEntries.push({ filePath: f.path, frontmatter });
		}

		const plan = planTemplateCommandReconciliation({
			files: relevantEntries,
			currentCommandIds: this.plugin.settings.templateCommandIds,
			activeRegisteredById: this.activeById,
			folderConfig,
			pruneMissingFiles: options?.pruneMissingFiles ?? false,
		});

		this.emitReconcileWarnings(plan.warnings);

		for (const removedId of plan.removedCommandIds) {
			this.plugin.removeCommand(removedId);
			this.activeById.delete(removedId);
		}

		for (const spec of plan.addedOrUpdated) {
			this.registerOrUpdateSpec(spec);
		}

		if (plan.idsChanged) {
			this.plugin.settings = {
				...this.plugin.settings,
				templateCommandIds: plan.nextCommandIds,
			};
			if (options?.persistIds !== false) {
				this.persistSettings();
			}
		}
	}

	reconcileForFolderChange(): void {
		this.reconcileAll({ pruneMissingFiles: false });
	}

	handleMetadataChanged(file: TFile, cache?: CachedMetadata | null): void {
		if (this.disposed || this.plugin.isUnloaded) return;
		const folderConfig = this.plugin.getTemplateFolderConfig();
		if (!isPathInTemplatesFolder(file.path, folderConfig)) {
			const fm =
				cache?.frontmatter ?? this.plugin.app.metadataCache.getFileCache(file)?.frontmatter;
			if (
				!parseRhizomeCommandFrontmatter(fm).present &&
				!this.loggedWarnings.has(file.path)
			) {
				return;
			}
		}
		this.reconcileAll({ pruneMissingFiles: false });
	}

	handleMetadataDeleted(file: TFile, _prevCache?: CachedMetadata | null): void {
		const hadWarning = this.loggedWarnings.delete(file.path);
		if (this.disposed || this.plugin.isUnloaded) return;
		const folderConfig = this.plugin.getTemplateFolderConfig();
		if (!isPathInTemplatesFolder(file.path, folderConfig) && !hadWarning) {
			return;
		}
		const migrated = migrateTemplateCommandIdsOnRename(
			this.plugin.settings.templateCommandIds,
			file.path,
			'__deleted__',
			folderConfig,
		);
		if (migrated.changed) {
			this.plugin.settings = {
				...this.plugin.settings,
				templateCommandIds: migrated.nextCommandIds,
			};
			this.persistSettings();
		}
		this.reconcileAll({ pruneMissingFiles: false });
	}

	handleRename(file: TAbstractFile, oldPath: string): void {
		const hadWarning = this.loggedWarnings.delete(oldPath);
		if (this.disposed || this.plugin.isUnloaded) return;
		const folderConfig = this.plugin.getTemplateFolderConfig();
		if (
			!isPathInTemplatesFolder(oldPath, folderConfig) &&
			!isPathInTemplatesFolder(file.path, folderConfig) &&
			!hadWarning
		) {
			return;
		}
		const migrated = migrateTemplateCommandIdsOnRename(
			this.plugin.settings.templateCommandIds,
			oldPath,
			file.path,
			folderConfig,
		);
		if (migrated.changed) {
			this.plugin.settings = {
				...this.plugin.settings,
				templateCommandIds: migrated.nextCommandIds,
			};
		}
		this.reconcileAll({ pruneMissingFiles: false });
		if (migrated.changed) {
			this.persistSettings();
		}
	}

	dispose(): void {
		this.disposed = true;
		for (const id of [...this.activeById.keys()]) {
			this.plugin.removeCommand(id);
		}
		this.activeById.clear();
		this.loggedWarnings.clear();
	}

	private persistSettings(): void {
		const p = this.plugin.saveSettings().catch(() => undefined);
		if (__DEV__) void trackDevPromise(this.plugin.app, p, 'templateCommands.saveIds');
	}

	private emitReconcileWarnings(warnings: readonly TemplateCommandWarningEntry[]): void {
		const activeWarnPaths = new Set<string>();
		const folders = resolveTemplateFolders(this.plugin.getTemplateFolderConfig());
		for (const w of warnings) {
			activeWarnPaths.add(w.filePath);
			const sig = `${w.reason}:${w.invalidEntries.join(',')}`;
			if (this.loggedWarnings.get(w.filePath) === sig) continue;
			this.loggedWarnings.set(w.filePath, sig);
			if (w.reason === 'outside_templates_folder') {
				this.plugin.loggerAdapter?.log(
					'warn',
					`Ignored RhizomeCommand outside templates folder on ${markSensitive(w.filePath)}`,
					{
						source: 'template.commands',
						templatesFolder: markSensitive(folders.templatesFolder),
					},
				);
			} else {
				this.plugin.loggerAdapter?.log(
					'warn',
					`Ignored unrecognized RhizomeCommand mode on ${markSensitive(w.filePath)}`,
					{
						source: 'template.commands',
						invalidEntries: w.invalidEntries.map((e) => markSensitive(e)),
					},
				);
			}
		}
		for (const existingPath of [...this.loggedWarnings.keys()]) {
			if (!activeWarnPaths.has(existingPath)) {
				this.loggedWarnings.delete(existingPath);
			}
		}
	}

	private registerOrUpdateSpec(spec: TemplateCommandRegistrationSpec): void {
		const { id, name, mode } = spec;
		this.activeById.set(id, { name, filePath: spec.filePath, mode });
		const resolveCurrentFilePath = (): string =>
			this.activeById.get(id)?.filePath ?? spec.filePath;

		if (mode === 'create') {
			this.plugin.addCommand({
				id,
				name,
				callback: () => {
					const run = validateAndInvokeTemplateCreateCommand(
						this.plugin,
						resolveCurrentFilePath(),
					);
					if (__DEV__) void trackDevPromise(this.plugin.app, run, `cmd.${id}`);
				},
			});
			return;
		}

		this.plugin.addCommand({
			id,
			name,
			editorCheckCallback: (checking, editor, ctx) => {
				if (!isMarkdownEditorCtx(ctx)) return false;
				if (!checking) {
					const run = validateAndInvokeTemplateInsertCommand(
						this.plugin,
						editor,
						ctx.file,
						resolveCurrentFilePath(),
					);
					if (__DEV__) void trackDevPromise(this.plugin.app, run, `cmd.${id}`);
				}
				return true;
			},
		});
	}
}
