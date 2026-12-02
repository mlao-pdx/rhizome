import {
	AbstractInputSuggest,
	type App,
	type SettingDefinitionRender,
	type TextComponent,
	type TFolder,
} from 'obsidian';
import { normalizeExcludedFolderPath, validateExcludedFolderPath } from '@core/templates';

export interface ExcludedFoldersSettingOptions {
	readonly app: App;
	readonly getExcludedFolders: () => readonly string[];
	readonly onChange: (next: readonly string[]) => Promise<void>;
}

/**
 * Folder-path type-ahead popover for the `Excluded folders` setting input.
 * Suggests valid vault folders not already present in `excludedFolders`, sorted lexicographically.
 */
export class VaultFolderSuggest extends AbstractInputSuggest<string> {
	constructor(
		app: App,
		textInputEl: HTMLInputElement,
		private readonly getExcludedFolders: () => readonly string[],
		private readonly onPick?: (value: string) => void,
	) {
		super(app, textInputEl);
	}

	public override getSuggestions(query: string): string[] {
		const getAllFolders = (
			this.app.vault as { getAllFolders?: (includeRoot?: boolean) => TFolder[] }
		).getAllFolders;
		if (typeof getAllFolders !== 'function') {
			return [];
		}
		const rawFolders = getAllFolders.call(this.app.vault, false);
		if (!Array.isArray(rawFolders)) {
			return [];
		}

		const configDir = this.app.vault.configDir;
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
			if (needle.length > 0 && !normalized.toLowerCase().includes(needle)) {
				continue;
			}
			seen.add(normalized);
			candidates.push(normalized);
		}

		candidates.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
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

				let textComponent: TextComponent | undefined;
				let suggest: VaultFolderSuggest | undefined;
				let errorEl: HTMLElement | null = null;
				let submitting = false;

				const clearError = (): void => {
					setting.settingEl.classList.remove('is-invalid');
					if (errorEl) {
						errorEl.parentElement?.removeChild(errorEl);
						errorEl = null;
					}
				};

				const showError = (message: string): void => {
					setting.settingEl.classList.add('is-invalid');
					if (!errorEl) {
						errorEl = setting.settingEl.createDiv({
							cls: 'rhizome-setting-validation-error',
							text: message,
						});
					} else {
						errorEl.textContent = message;
					}
				};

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
