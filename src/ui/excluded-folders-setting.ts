import {
	AbstractInputSuggest,
	type App,
	type SettingDefinitionRender,
	type TextComponent,
} from 'obsidian';
import {
	compareFolderPathsNaturally,
	isPathInRhizomeFolder,
	normalizeExcludedFolderPath,
	normalizeFallbackFolderPath,
	validateExcludedFolderPath,
	validateFallbackFolderPath,
} from '@core/templates';

export interface ExcludedFoldersSettingOptions {
	readonly app: App;
	readonly getExcludedFolders: () => readonly string[];
	readonly onChange: (next: readonly string[]) => Promise<void>;
}

export interface FallbackFolderSettingOptions {
	readonly app: App;
	readonly getValue: () => string;
	readonly getRhizomeFolder: () => string;
	readonly onChange: (next: string) => Promise<void>;
}

/**
 * Folder-path type-ahead popover for vault folder settings (`Excluded folders` and
 * `Fallback new-note folder`), suggesting valid vault folders sorted lexicographically.
 */
export class VaultFolderSuggest extends AbstractInputSuggest<string> {
	constructor(
		app: App,
		textInputEl: HTMLInputElement,
		private readonly getExcludedFolders: () => readonly string[],
		private readonly onPick?: (value: string) => void,
		private readonly getRhizomeFolder?: () => string,
	) {
		super(app, textInputEl);
	}

	public override getSuggestions(query: string): string[] {
		const rawFolders = this.app.vault.getAllFolders(false);
		if (!Array.isArray(rawFolders)) {
			return [];
		}

		const configDir = this.app.vault.configDir;
		const rhizomeFolder = this.getRhizomeFolder?.();
		const excluded = new Set(this.getExcludedFolders());
		const seen = new Set<string>();
		const needle = query
			.trim()
			.replace(/\\/g, '/')
			.replace(/^\/+|\/+$/g, '')
			.toLowerCase();
		const candidates: string[] = [];

		for (const folder of rawFolders) {
			const rawPath = folder?.path;
			if (typeof rawPath !== 'string' || rawPath === '' || rawPath === '/') {
				continue;
			}
			const normalized = normalizeExcludedFolderPath(rawPath, configDir);
			if (normalized === null || excluded.has(normalized) || seen.has(normalized)) {
				continue;
			}
			if (
				rhizomeFolder !== undefined &&
				isPathInRhizomeFolder(normalized, { rhizomeFolder, configDir })
			) {
				continue;
			}
			if (needle.length > 0 && !normalized.toLowerCase().includes(needle)) {
				continue;
			}
			seen.add(normalized);
			candidates.push(normalized);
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

export function attachInlineSettingErrorHelpers(settingEl: HTMLElement): {
	readonly clearError: () => void;
	readonly showError: (message: string) => void;
} {
	let errorEl: HTMLElement | null = null;
	return {
		clearError: (): void => {
			settingEl.classList.remove('is-invalid');
			if (errorEl) {
				errorEl.parentElement?.removeChild(errorEl);
				errorEl = null;
			}
		},
		showError: (message: string): void => {
			settingEl.classList.add('is-invalid');
			if (!errorEl) {
				errorEl = settingEl.createDiv({
					cls: 'rhizome-setting-validation-error',
					text: message,
				});
			} else {
				errorEl.textContent = message;
			}
		},
	};
}

/**
 * Builds the declarative `SettingDefinitionRender` item for `RhizomeSettings.newNoteFallbackFolder`,
 * wiring `VaultFolderSuggest` (filtering out `configDir` and `rhizomeFolder` subtrees) and inline
 * validation (`""` and `"/"` denote vault root; valid non-existent folders are accepted).
 */
export function buildFallbackFolderSettingItem(
	options: FallbackFolderSettingOptions,
): SettingDefinitionRender {
	return {
		name: 'Fallback new-note folder',
		desc: 'Fallback folder used when higher-priority folder sources do not resolve to a location.',
		render: (setting) => {
			setting.settingEl.classList.add('rhizome-fallback-folder-setting');
			const { clearError, showError } = attachInlineSettingErrorHelpers(setting.settingEl);
			let suggest: VaultFolderSuggest | undefined;
			let cleanupBlur: (() => void) | undefined;

			const applyCandidate = async (raw: string): Promise<void> => {
				const configDir = options.app.vault.configDir;
				const rhizomeFolder = options.getRhizomeFolder();
				const validationError = validateFallbackFolderPath(raw, rhizomeFolder, configDir);
				if (validationError !== undefined) {
					showError(validationError);
					return;
				}
				clearError();
				const normalized = normalizeFallbackFolderPath(raw, rhizomeFolder, configDir);
				if (normalized !== options.getValue()) {
					await options.onChange(normalized);
				}
			};

			setting.addText((text) => {
				text.setPlaceholder('Vault root (/)');
				text.setValue(options.getValue());
				text.onChange((raw) => {
					void applyCandidate(raw);
				});
				suggest = new VaultFolderSuggest(
					options.app,
					text.inputEl,
					() => [],
					(picked) => {
						void applyCandidate(picked);
					},
					options.getRhizomeFolder,
				);
				const onBlur = (): void => {
					const err = validateFallbackFolderPath(
						text.getValue(),
						options.getRhizomeFolder(),
						options.app.vault.configDir,
					);
					if (err === undefined) {
						text.setValue(options.getValue());
					}
				};
				text.inputEl.addEventListener('blur', onBlur);
				cleanupBlur = () => {
					text.inputEl.removeEventListener('blur', onBlur);
				};
			});

			return () => {
				cleanupBlur?.();
				suggest?.close();
			};
		},
	};
}

/**
 * Builds the declarative `SettingDefinitionRender` items for `RhizomeSettings.excludedFolders`:
 * an inline folder-suggest input + **Add** button row with inline validation, followed by compact
 * removable rows for each currently excluded folder prefix.
 */
export function buildExcludedFoldersSettingItems(
	options: ExcludedFoldersSettingOptions,
): SettingDefinitionRender[] {
	const items: SettingDefinitionRender[] = [
		{
			name: 'Excluded folders',
			desc: 'Vault-relative folder prefixes excluded from indexing and queries.',
			render: (setting) => {
				setting.settingEl.classList.add('rhizome-excluded-folders-add-setting');
				const { clearError, showError } = attachInlineSettingErrorHelpers(
					setting.settingEl,
				);
				let textComponent: TextComponent | undefined;
				let suggest: VaultFolderSuggest | undefined;
				let submitting = false;

				const submitCandidate = async (): Promise<void> => {
					if (submitting || !textComponent) {
						return;
					}
					const raw = textComponent.getValue();
					const configDir = options.app.vault.configDir;
					const validationError = validateExcludedFolderPath(raw, configDir);
					if (validationError !== undefined) {
						showError(validationError);
						return;
					}
					const normalized = normalizeExcludedFolderPath(raw, configDir);
					if (normalized === null) {
						return;
					}
					clearError();
					const current = options.getExcludedFolders();
					if (current.includes(normalized)) {
						textComponent.setValue('');
						suggest?.close();
						return;
					}
					submitting = true;
					try {
						textComponent.setValue('');
						suggest?.close();
						await options.onChange([...current, normalized]);
					} finally {
						submitting = false;
					}
				};

				let cleanupKeydown: (() => void) | undefined;

				setting.addText((text) => {
					textComponent = text;
					text.setPlaceholder('e.g. Documentation or Archive/2025');
					text.onChange(() => {
						clearError();
					});
					suggest = new VaultFolderSuggest(
						options.app,
						text.inputEl,
						options.getExcludedFolders,
						() => clearError(),
					);
					const onKeyDown = (evt: KeyboardEvent): void => {
						if (evt.key === 'Enter' && !evt.isComposing) {
							evt.preventDefault();
							void submitCandidate();
						}
					};
					text.inputEl.addEventListener('keydown', onKeyDown);
					cleanupKeydown = () => {
						text.inputEl.removeEventListener('keydown', onKeyDown);
					};
				});

				setting.addButton((button) =>
					button.setButtonText('Add').onClick(async () => {
						await submitCandidate();
					}),
				);

				return () => {
					cleanupKeydown?.();
					suggest?.close();
				};
			},
		},
	];

	for (const folder of options.getExcludedFolders()) {
		items.push({
			name: folder,
			searchable: false,
			render: (setting) => {
				setting.settingEl.classList.add('rhizome-excluded-folder-row');
				setting.addExtraButton((button) =>
					button
						.setIcon('trash-2')
						.setTooltip(`Remove ${folder}`)
						.onClick(async () => {
							const current = options.getExcludedFolders();
							await options.onChange(current.filter((item) => item !== folder));
						}),
				);
			},
		});
	}

	return items;
}
