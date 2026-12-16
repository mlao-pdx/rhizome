import {
	AbstractInputSuggest,
	type App,
	type SettingDefinitionRender,
	type TextComponent,
} from 'obsidian';
import { hasInternalRhizomeFlag, INTERNAL_RHIZOME_CODES } from '@core/search';
import {
	compareFolderPathsNaturally,
	extractTemplateDisplayPath,
	normalizeTemplateMappingFolder,
	normalizeTemplateMappingTarget,
	resolveTemplateFolders,
	type TemplateFolderConfig,
	type TemplateFolderMapping,
	validateTemplateMappingFolder,
} from '@core/templates';
import {
	collectMarkdownFilesInTemplatesFolder,
	resolveExecutableMappedTemplateFile,
} from '../adapters/template-mapping-resolver';
import { attachInlineSettingErrorHelpers, VaultFolderSuggest } from './excluded-folders-setting';

export interface TemplateMappingsSettingOptions {
	readonly app: App;
	readonly getRhizomeFolder: () => string;
	readonly getTemplateMappings: () => readonly TemplateFolderMapping[];
	readonly onChange: (next: readonly TemplateFolderMapping[]) => Promise<void>;
}

/**
 * Type-ahead popover listing candidate template `displayPath` values under `<rhizomeFolder>/templates`
 * (excluding `◊Rhizome.001` notes), sorted in natural folder order.
 */
export class VaultTemplateSuggest extends AbstractInputSuggest<string> {
	constructor(
		app: App,
		textInputEl: HTMLInputElement,
		private readonly getRhizomeFolder: () => string,
		private readonly onPick?: (value: string) => void,
	) {
		super(app, textInputEl);
	}

	public override getSuggestions(query: string): string[] {
		const folderConfig: TemplateFolderConfig = {
			rhizomeFolder: this.getRhizomeFolder(),
			configDir: this.app.vault.configDir,
		};
		const resolved = resolveTemplateFolders(folderConfig);
		const candidateFiles = collectMarkdownFilesInTemplatesFolder(this.app, folderConfig);
		if (candidateFiles.length === 0) {
			return [];
		}
		const needle = query
			.trim()
			.replace(/\\/g, '/')
			.replace(/^\/+|\/+$/g, '')
			.toLowerCase();
		const seen = new Set<string>();
		const candidates: string[] = [];

		for (const file of candidateFiles) {
			const cache = this.app.metadataCache.getFileCache(file);
			if (
				hasInternalRhizomeFlag(
					cache?.frontmatter,
					INTERNAL_RHIZOME_CODES.DO_NOT_INDEX_OR_QUERY,
				)
			) {
				continue;
			}
			const displayPath = extractTemplateDisplayPath(file.path, resolved.templatesFolder);
			if (displayPath.length === 0 || seen.has(displayPath)) {
				continue;
			}
			if (needle.length > 0 && !displayPath.toLowerCase().includes(needle)) {
				continue;
			}
			seen.add(displayPath);
			candidates.push(displayPath);
		}

		candidates.sort(compareFolderPathsNaturally);
		return candidates;
	}

	public override renderSuggestion(value: string, el: HTMLElement): void {
		el.textContent = value;
	}

	public override selectSuggestion(value: string, _evt: MouseEvent | KeyboardEvent): void {
		this.setValue(value);
		this.onPick?.(value);
		this.close();
	}
}

/**
 * Builds the declarative `SettingDefinitionRender` items for `RhizomeSettings.templateMappings`:
 * an inline two-input (**Folder** + **Template**) + **Add** row with inline validation, followed by
 * naturally sorted removable rows for each configured folder template.
 */
export function buildTemplateMappingsSettingItems(
	options: TemplateMappingsSettingOptions,
): SettingDefinitionRender[] {
	const items: SettingDefinitionRender[] = [
		{
			name: 'Folder templates',
			desc: 'Automatically use a template when creating notes in a folder or its subfolders.',
			render: (setting) => {
				setting.settingEl.classList.add('rhizome-template-mappings-add-setting');
				const { clearError, showError } = attachInlineSettingErrorHelpers(
					setting.settingEl,
				);
				let folderInput: TextComponent | undefined;
				let templateInput: TextComponent | undefined;
				let folderSuggest: VaultFolderSuggest | undefined;
				let templateSuggest: VaultTemplateSuggest | undefined;
				let submitting = false;

				const submitCandidate = async (): Promise<void> => {
					if (submitting || !folderInput || !templateInput) {
						return;
					}
					const configDir = options.app.vault.configDir;
					const rhizomeFolder = options.getRhizomeFolder();
					const folderConfig: TemplateFolderConfig = { rhizomeFolder, configDir };
					const resolved = resolveTemplateFolders(folderConfig);

					const rawFolder = folderInput.getValue();
					const folderError = validateTemplateMappingFolder(
						rawFolder,
						rhizomeFolder,
						configDir,
					);
					if (folderError !== undefined) {
						showError(folderError);
						return;
					}
					const normFolder = normalizeTemplateMappingFolder(rawFolder, configDir);
					if (normFolder === null) {
						return;
					}

					const rawTemplate = templateInput.getValue();
					const normTemplate = normalizeTemplateMappingTarget(rawTemplate, folderConfig);
					if (normTemplate === null) {
						showError(
							rawTemplate.trim().length === 0
								? 'Enter a template name.'
								: `Template path must refer to a note inside "${resolved.templatesFolder}".`,
						);
						return;
					}

					submitting = true;
					try {
						const verified = await resolveExecutableMappedTemplateFile(
							options.app,
							normTemplate,
							folderConfig,
						);
						if (!verified.ok) {
							showError(verified.message);
							return;
						}

						clearError();
						folderInput.setValue('');
						templateInput.setValue('');
						folderSuggest?.close();
						templateSuggest?.close();

						const current = options.getTemplateMappings();
						const lowerFolder = normFolder.toLowerCase();
						const withoutExisting = current.filter(
							(item) => item.folder.toLowerCase() !== lowerFolder,
						);
						await options.onChange([
							...withoutExisting,
							{ folder: normFolder, template: verified.displayPath },
						]);
					} finally {
						submitting = false;
					}
				};

				const cleanups: Array<() => void> = [];
				const attachEnterSubmit = (inputEl: HTMLInputElement): void => {
					const onKeyDown = (evt: KeyboardEvent): void => {
						if (evt.key === 'Enter' && !evt.isComposing) {
							evt.preventDefault();
							void submitCandidate();
						}
					};
					inputEl.addEventListener('keydown', onKeyDown);
					cleanups.push(() => inputEl.removeEventListener('keydown', onKeyDown));
				};

				setting.addText((text) => {
					folderInput = text;
					text.inputEl.classList.add('rhizome-template-mapping-folder-input');
					text.setPlaceholder('Folder (e.g. Projects)');
					text.onChange(() => clearError());
					folderSuggest = new VaultFolderSuggest(
						options.app,
						text.inputEl,
						() => [],
						() => clearError(),
						options.getRhizomeFolder,
					);
					attachEnterSubmit(text.inputEl);
				});

				setting.addText((text) => {
					templateInput = text;
					text.inputEl.classList.add('rhizome-template-mapping-template-input');
					text.setPlaceholder('Template (e.g. Project)');
					text.onChange(() => clearError());
					templateSuggest = new VaultTemplateSuggest(
						options.app,
						text.inputEl,
						options.getRhizomeFolder,
						() => clearError(),
					);
					attachEnterSubmit(text.inputEl);
				});

				setting.addButton((button) =>
					button.setButtonText('Add').onClick(async () => {
						await submitCandidate();
					}),
				);

				return () => {
					for (const fn of cleanups) fn();
					folderSuggest?.close();
					templateSuggest?.close();
				};
			},
		},
	];

	for (const mapping of options.getTemplateMappings()) {
		items.push({
			name: mapping.folder,
			desc: mapping.template,
			searchable: false,
			render: (setting) => {
				setting.settingEl.classList.add('rhizome-template-mapping-row');
				setting.addExtraButton((button) =>
					button
						.setIcon('trash-2')
						.setTooltip(`Remove ${mapping.folder}`)
						.onClick(async () => {
							const current = options.getTemplateMappings();
							await options.onChange(
								current.filter(
									(item) =>
										item.folder.toLowerCase() !== mapping.folder.toLowerCase(),
								),
							);
						}),
				);
			},
		});
	}

	return items;
}
