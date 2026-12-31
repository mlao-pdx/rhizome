import {
	type App,
	ConfirmationModal,
	type SettingDefinitionRender,
	type TextComponent,
} from 'obsidian';
import {
	DEFAULT_RHIZOME_FOLDER,
	extractTemplateDisplayPath,
	normalizeRhizomeFolderPath,
	planRhizomeFolderChangeConsequences,
	resolveTemplateFolders,
	type RhizomeFolderChangeConsequences,
	type TemplateFolderMapping,
	validateRhizomeFolderSelection,
} from '@core/templates';
import { collectMarkdownFilesInTemplatesFolder } from '../adapters/template-mapping-resolver';
import { createVaultTargetPathInspector } from '../adapters/vault-target-tree';
import { attachInlineSettingErrorHelpers, VaultFolderSuggest } from './excluded-folders-setting';

export interface RhizomeFolderSettingOptions {
	readonly app: App;
	readonly getValue: () => string;
	readonly isOnboardingActive: () => boolean;
	readonly getTemplateCommandIds: () => Readonly<Record<string, string>>;
	readonly getFallbackFolder: () => string;
	readonly getTemplateMappings: () => readonly TemplateFolderMapping[];
	readonly registerFlushHandler?:
		((flush: (() => Promise<void>) | undefined) => void) | undefined;
	readonly onCommit: (nextFolder: string) => Promise<void>;
}

function collectCandidateTemplateDisplayPaths(
	app: App,
	nextRhizomeFolder: string,
): ReadonlySet<string> {
	const folderConfig = {
		rhizomeFolder: nextRhizomeFolder,
		configDir: app.vault.configDir,
	};
	const resolved = resolveTemplateFolders(folderConfig);
	const files = collectMarkdownFilesInTemplatesFolder(app, folderConfig);
	const set = new Set<string>();
	for (const file of files) {
		const displayPath = extractTemplateDisplayPath(file.path, resolved.templatesFolder);
		if (displayPath.length > 0) {
			set.add(displayPath);
		}
	}
	return set;
}

function populateConsequenceConfirmationContent(
	contentEl: HTMLElement,
	nextFolder: string,
	consequences: RhizomeFolderChangeConsequences,
): void {
	contentEl.empty();
	contentEl.createEl('p', {
		text: `Switch the Rhizome folder to "${nextFolder}"? Existing files in your previous Rhizome folder will stay where they are.`,
	});

	if (consequences.orphanedCommandDisplayPaths.length > 0) {
		const count = consequences.orphanedCommandDisplayPaths.length;
		const noun = count === 1 ? 'template command' : 'template commands';
		contentEl.createEl('p', {
			text: `${count} custom ${noun} (${consequences.orphanedCommandDisplayPaths.join(', ')}) are not present in "${nextFolder}/templates". Their commands will reappear if you switch back later, but any hotkeys assigned to them will be cleared on the next Obsidian restart or index rebuild.`,
		});
	}

	if (consequences.overlappingFallbackFolder !== null) {
		contentEl.createEl('p', {
			text: `Your fallback new-note folder ("${consequences.overlappingFallbackFolder}") is inside "${nextFolder}" and will reset to the vault root (/).`,
		});
	}

	if (consequences.overlappingTemplateMappingFolders.length > 0) {
		contentEl.createEl('p', {
			text: `Folder template rules inside "${nextFolder}" (${consequences.overlappingTemplateMappingFolders.join(', ')}) will not match while "${nextFolder}" is the Rhizome folder.`,
		});
	}
}

function confirmRhizomeFolderConsequences(
	app: App,
	nextFolder: string,
	consequences: RhizomeFolderChangeConsequences,
): Promise<boolean> {
	return new Promise<boolean>((resolve) => {
		let settled = false;
		const finish = (confirmed: boolean): void => {
			if (settled) return;
			settled = true;
			resolve(confirmed);
		};

		const modal = new ConfirmationModal(app);
		modal
			.addClass('rhizome-folder-confirm-modal')
			.setTitle('Change Rhizome folder?')
			.addButton((btn) =>
				btn
					.setButtonText('Change folder')
					.setCta()
					.onClick(() => {
						finish(true);
					}),
			)
			.addCancelButton('Cancel');
		populateConsequenceConfirmationContent(modal.contentEl, nextFolder, consequences);

		const origOnClose = modal.onClose.bind(modal);
		modal.onClose = (): void => {
			origOnClose();
			finish(false);
		};

		modal.open();
	});
}

/**
 * Builds the declarative `SettingDefinitionRender` item for `RhizomeSettings.rhizomeFolder`:
 * pairs `VaultFolderSuggest` with commit-on-`blur`/`Enter`/pick (zero per-keystroke folder spam),
 * inline `TFile` obstruction rejection, onboarding accent-border pulse, and a single pre-commit
 * `ConfirmationModal` when hotkey IDs or fallback/mapping folders are affected.
 */
export function buildRhizomeFolderSettingItem(
	options: RhizomeFolderSettingOptions,
): SettingDefinitionRender {
	return {
		name: 'Rhizome folder',
		desc: 'Vault-relative root folder where Rhizome stores templates, partials, layouts, and logs.',
		render: (setting) => {
			setting.settingEl.classList.add('rhizome-folder-setting');
			const { clearError, showError } = attachInlineSettingErrorHelpers(setting.settingEl);
			const inspectVaultPath = createVaultTargetPathInspector(options.app);
			let textComponent: TextComponent | undefined;
			let suggest: VaultFolderSuggest | undefined;
			let activeCommit: Promise<void> | null = null;
			let cleanupBlur: (() => void) | undefined;
			let cleanupKeydown: (() => void) | undefined;

			const syncOnboardingPulse = (): void => {
				textComponent?.inputEl.classList.toggle(
					'rhizome-folder-onboarding-pulse',
					options.isOnboardingActive(),
				);
			};

			const commitCandidate = (raw: string): Promise<void> => {
				if (activeCommit !== null) {
					return activeCommit;
				}
				if (!textComponent) {
					return Promise.resolve();
				}
				const configDir = options.app.vault.configDir;
				const validationError = validateRhizomeFolderSelection(raw, {
					configDir,
					inspectVaultPath,
				});
				if (validationError !== undefined) {
					showError(validationError);
					return Promise.resolve();
				}

				clearError();
				const normalized = normalizeRhizomeFolderPath(
					raw,
					DEFAULT_RHIZOME_FOLDER,
					configDir,
				);
				const current = options.getValue();
				if (normalized === current && !options.isOnboardingActive()) {
					textComponent.setValue(current);
					return Promise.resolve();
				}

				const runCommit = (async (): Promise<void> => {
					try {
						if (normalized !== current) {
							const consequences = planRhizomeFolderChangeConsequences({
								nextRhizomeFolder: normalized,
								configDir,
								templateCommandIds: options.getTemplateCommandIds(),
								nextTemplatesFolderDisplayPaths:
									collectCandidateTemplateDisplayPaths(options.app, normalized),
								currentFallbackFolder: options.getFallbackFolder(),
								currentTemplateMappings: options.getTemplateMappings(),
							});
							if (consequences.requiresConfirmation) {
								const confirmed = await confirmRhizomeFolderConsequences(
									options.app,
									normalized,
									consequences,
								);
								if (!confirmed) {
									textComponent?.setValue(options.getValue());
									clearError();
									return;
								}
							}
						}

						textComponent?.setValue(normalized);
						await options.onCommit(normalized);
						syncOnboardingPulse();
					} finally {
						activeCommit = null;
					}
				})();
				activeCommit = runCommit;
				return runCommit;
			};

			const flushPendingInput = async (): Promise<void> => {
				if (activeCommit !== null) {
					await activeCommit;
					return;
				}
				if (textComponent) {
					await commitCandidate(textComponent.getValue());
				}
			};
			options.registerFlushHandler?.(flushPendingInput);

			setting.addText((text) => {
				textComponent = text;
				text.setPlaceholder(DEFAULT_RHIZOME_FOLDER);
				text.setValue(options.getValue());
				syncOnboardingPulse();

				text.onChange((raw) => {
					if (!setting.settingEl.classList.contains('is-invalid')) {
						return;
					}
					const err = validateRhizomeFolderSelection(raw, {
						configDir: options.app.vault.configDir,
						inspectVaultPath,
					});
					if (err === undefined) {
						clearError();
					}
				});

				suggest = new VaultFolderSuggest(
					options.app,
					text.inputEl,
					() => [],
					(picked) => {
						void commitCandidate(picked);
					},
				);

				const onBlur = (): void => {
					void commitCandidate(text.getValue());
				};
				const onKeyDown = (evt: KeyboardEvent): void => {
					if (evt.key === 'Enter' && !evt.isComposing) {
						evt.preventDefault();
						suggest?.close();
						void commitCandidate(text.getValue());
					}
				};

				text.inputEl.addEventListener('blur', onBlur);
				text.inputEl.addEventListener('keydown', onKeyDown);
				cleanupBlur = () => {
					text.inputEl.removeEventListener('blur', onBlur);
				};
				cleanupKeydown = () => {
					text.inputEl.removeEventListener('keydown', onKeyDown);
				};
			});

			return () => {
				options.registerFlushHandler?.(undefined);
				cleanupBlur?.();
				cleanupKeydown?.();
				suggest?.close();
			};
		},
	};
}
