import type { App } from 'obsidian';
import { validateTemplateMappingFolder } from '@core/templates/template-mapping';
import type RhizomePlugin from '../../../src/main';
import { assertTestMutationPath, ProbeError } from './probe-harness';

export interface BddTemplateMappingUiRow {
	readonly folder: string;
	readonly template: string;
}

export type BddTemplateMappingsUiAction =
	| {
			readonly action: 'addTemplateMappingUi';
			readonly folder: string;
			readonly template: string;
	  }
	| { readonly action: 'removeTemplateMappingUi'; readonly folder: string }
	| {
			readonly action: 'focusTemplateMappingTemplateSuggestUi';
			readonly query?: string | undefined;
	  };

function norm(value: string | null | undefined): string {
	return (value ?? '').replace(/\s+/g, ' ').trim();
}

/** Captures rendered **Folder templates** rows and inline validation error from the Settings page. */
export function captureTemplateMappingsUiState(pageRoot: HTMLElement | null): {
	readonly templateMappingsUiRows: readonly BddTemplateMappingUiRow[];
	readonly templateMappingsValidationError: string | null;
} {
	const errEl = pageRoot?.querySelector<HTMLElement>(
		'.rhizome-template-mappings-add-setting .rhizome-setting-validation-error',
	);
	const rows = pageRoot
		? Array.from(pageRoot.querySelectorAll<HTMLElement>('.rhizome-template-mapping-row')).map(
				(el) => ({
					folder: norm(el.querySelector('.setting-item-name')?.textContent),
					template: norm(el.querySelector('.setting-item-description')?.textContent),
				}),
			)
		: [];
	return {
		templateMappingsUiRows: rows,
		templateMappingsValidationError: errEl ? norm(errEl.textContent) || null : null,
	};
}

/** Handles **Folder templates** Settings UI interactions for `bdd-ui-overlays`. */
export async function tryExecuteTemplateMappingsUiAction(
	app: App,
	plugin: RhizomePlugin,
	root: HTMLElement | null,
	input: { readonly action: string },
): Promise<boolean> {
	const act = input as BddTemplateMappingsUiAction;
	if (act.action === 'addTemplateMappingUi') {
		if (
			validateTemplateMappingFolder(
				act.folder,
				plugin.settings.rhizomeFolder,
				app.vault.configDir,
			) === undefined
		) {
			assertTestMutationPath(act.folder, app.vault.configDir);
		}
		const row = root?.querySelector<HTMLElement>('.rhizome-template-mappings-add-setting');
		const folderInp = row?.querySelector<HTMLInputElement>(
			'input.rhizome-template-mapping-folder-input',
		);
		const templateInp = row?.querySelector<HTMLInputElement>(
			'input.rhizome-template-mapping-template-input',
		);
		const btn = row
			? Array.from(row.querySelectorAll<HTMLButtonElement>('button')).find(
					(b) => norm(b.textContent) === 'Add',
				)
			: undefined;
		if (!folderInp || !templateInp || !btn) {
			throw new ProbeError('OVERLAY_NOT_OPEN', 'Folder templates Add row is not open.');
		}
		folderInp.value = act.folder;
		folderInp.dispatchEvent(new Event('input', { bubbles: true }));
		templateInp.value = act.template;
		templateInp.dispatchEvent(new Event('input', { bubbles: true }));
		btn.click();
		if (typeof window !== 'undefined') {
			await new Promise<void>((resolve) => window.setTimeout(resolve, 25));
		}
		return true;
	}
	if (act.action === 'removeTemplateMappingUi') {
		const row = root
			? Array.from(root.querySelectorAll<HTMLElement>('.rhizome-template-mapping-row')).find(
					(el) =>
						norm(el.querySelector('.setting-item-name')?.textContent) === act.folder,
				)
			: undefined;
		const btn = row?.querySelector<HTMLElement>('.clickable-icon, button');
		if (!btn) {
			throw new ProbeError(
				'INVALID_INPUT',
				`Folder template row "${act.folder}" was not found.`,
			);
		}
		btn.click();
		return true;
	}
	if (act.action === 'focusTemplateMappingTemplateSuggestUi') {
		const row = root?.querySelector<HTMLElement>('.rhizome-template-mappings-add-setting');
		const templateInp = row?.querySelector<HTMLInputElement>(
			'input.rhizome-template-mapping-template-input',
		);
		if (!templateInp) {
			throw new ProbeError('OVERLAY_NOT_OPEN', 'Folder templates template input not open.');
		}
		templateInp.focus();
		if (act.query !== undefined) {
			templateInp.value = act.query;
		}
		templateInp.dispatchEvent(new Event('input', { bubbles: true }));
		return true;
	}
	return false;
}
