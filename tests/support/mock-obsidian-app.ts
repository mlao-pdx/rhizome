/**
 * Minimal hand-rolled stand-ins for the pieces of the `obsidian` package
 * that `src/main.ts`, `src/settings.ts`, and the logger adapter import as
 * runtime values.
 *
 * `obsidian` ships types only (`node_modules/obsidian/package.json` has
 * `"main": ""`) — there is no real implementation to load in tests. Tests
 * substitute this module for the real one via:
 *
 * `vi.mock('obsidian', () => import('../support/mock-obsidian-app'));`
 *
 * Keep this intentionally small: cover only what those files currently
 * touch (`addSettingTab`, `register`, `loadData`/`saveData`, and the
 * `PluginSettingTab`/`Setting` constructors they call, plus `Notice` and
 * `normalizePath` for the logger adapter). Grow it only as those files
 * grow — do not pre-build mock surface for unused Obsidian APIs.
 */

import { StateEffect, StateField } from '@codemirror/state';
import {
	installGlobalObsidianDomHelpers,
	MockElement,
	type MockDomElementOptions,
} from './mock-dom';

// Obsidian plugin code schedules timers through `window` and constructs DOM nodes via
// global `createEl`/`createDiv`/`createSpan`; Node-based tests have neither by default.
if (typeof window === 'undefined') {
	(global as { window?: unknown }).window = global;
}
installGlobalObsidianDomHelpers();

export class Plugin {
	app: unknown;
	manifest: unknown;
	readonly registeredCleanups: Array<() => unknown> = [];
	readonly registeredEvents: unknown[] = [];
	readonly domEvents: Array<{
		el: unknown;
		type: string;
		callback: (...args: unknown[]) => unknown;
	}> = [];
	readonly settingTabs: unknown[] = [];
	readonly postProcessors: Array<(el: HTMLElement, ctx: unknown) => unknown> = [];
	readonly codeBlockProcessors = new Map<
		string,
		(source: string, el: HTMLElement, ctx: unknown) => unknown
	>();
	readonly editorSuggests: unknown[] = [];
	readonly commands: unknown[] = [];
	readonly editorExtensions: unknown[] = [];
	readonly views = new Map<string, (leaf: unknown) => unknown>();

	constructor(app: unknown, manifest: unknown) {
		this.app = app;
		this.manifest = manifest;
	}

	addSettingTab(settingTab: unknown): void {
		this.settingTabs.push(settingTab);
	}

	register(callback: () => unknown): void {
		this.registeredCleanups.push(callback);
	}

	registerEvent(eventRef: unknown): void {
		this.registeredEvents.push(eventRef);
		this.register(() => {
			(eventRef as { off?: () => void } | null)?.off?.();
		});
	}

	registerView(type: string, viewCreator: (leaf: unknown) => unknown): void {
		this.views.set(type, viewCreator);
		const appRegistry = (
			this.app as { __mockViewRegistry?: Map<string, (leaf: unknown) => unknown> } | null
		)?.__mockViewRegistry;
		appRegistry?.set(type, viewCreator);
		this.register(() => {
			this.views.delete(type);
			if (appRegistry?.get(type) === viewCreator) {
				appRegistry.delete(type);
			}
		});
	}

	registerDomEvent(
		el: unknown,
		type: string,
		callback: (...args: unknown[]) => unknown,
		options?: unknown,
	): void {
		const record = { el, type, callback };
		this.domEvents.push(record);
		const target = el as {
			addEventListener?: (t: string, cb: (...a: unknown[]) => unknown, o?: unknown) => void;
			removeEventListener?: (
				t: string,
				cb: (...a: unknown[]) => unknown,
				o?: unknown,
			) => void;
		} | null;
		if (target && typeof target.addEventListener === 'function') {
			target.addEventListener(type, callback, options);
		}
		this.register(() => {
			const idx = this.domEvents.indexOf(record);
			if (idx !== -1) {
				this.domEvents.splice(idx, 1);
			}
			if (target && typeof target.removeEventListener === 'function') {
				target.removeEventListener(type, callback, options);
			}
		});
	}

	registerMarkdownCodeBlockProcessor(
		language: string,
		handler: (source: string, el: HTMLElement, ctx: unknown) => unknown,
	): void {
		this.codeBlockProcessors.set(language, handler);
	}

	registerMarkdownPostProcessor(
		postProcessor: (el: HTMLElement, ctx: unknown) => unknown,
	): unknown {
		this.postProcessors.push(postProcessor);
		return postProcessor;
	}

	registerEditorSuggest(editorSuggest: unknown): void {
		this.editorSuggests.push(editorSuggest);
	}

	addCommand(command: unknown): unknown {
		const cmdId =
			command !== null && typeof command === 'object' && 'id' in command
				? (command as { readonly id?: unknown }).id
				: undefined;
		if (typeof cmdId === 'string') {
			const existingIdx = this.commands.findIndex(
				(c) =>
					c !== null &&
					typeof c === 'object' &&
					(c as { readonly id?: unknown }).id === cmdId,
			);
			if (existingIdx !== -1) {
				this.commands[existingIdx] = command;
				return command;
			}
		}
		this.commands.push(command);
		return command;
	}

	removeCommand(commandId: string): void {
		const idx = this.commands.findIndex(
			(c) =>
				c !== null &&
				typeof c === 'object' &&
				(c as { readonly id?: unknown }).id === commandId,
		);
		if (idx !== -1) {
			this.commands.splice(idx, 1);
		}
	}

	registerEditorExtension(extension: unknown): void {
		this.editorExtensions.push(extension);
	}

	async loadData(): Promise<unknown> {
		return undefined;
	}

	async saveData(_data: unknown): Promise<void> {}

	onunload(): void {}

	unload(): void {
		for (const cb of [...this.registeredCleanups]) {
			cb();
		}
		this.registeredCleanups.length = 0;
		this.onunload();
	}
}

export class MarkdownRenderChild {
	containerEl: unknown;
	readonly cleanups: Array<() => unknown> = [];
	readonly children: MarkdownRenderChild[] = [];
	unloaded = false;

	constructor(containerEl: unknown) {
		this.containerEl = containerEl;
	}

	register(cb: () => unknown): void {
		this.cleanups.push(cb);
	}

	addChild<T extends MarkdownRenderChild>(child: T): T {
		this.children.push(child);
		return child;
	}

	removeChild<T extends MarkdownRenderChild>(child: T): T {
		const idx = this.children.indexOf(child);
		if (idx !== -1) {
			this.children.splice(idx, 1);
		}
		child.unload();
		return child;
	}

	onunload(): void {}

	unload(): void {
		if (this.unloaded) {
			return;
		}
		this.unloaded = true;
		for (const child of [...this.children]) {
			child.unload();
		}
		this.children.length = 0;
		for (const cb of [...this.cleanups]) {
			cb();
		}
		this.cleanups.length = 0;
		this.onunload();
	}
}

export const MarkdownRenderer = {
	render: async (
		_app: unknown,
		_markdown: string,
		_el: unknown,
		_sourcePath: string,
		_component: unknown,
	): Promise<void> => {},
};

/**
 * Messages passed to `Notice` constructions, in order. Tests assert on
 * this to verify user-visible failure surfaces (e.g. the persistence
 * adapter's latched untrusted-database Notice).
 */
export const noticeMessages: string[] = [];

export class Notice {
	constructor(message?: string) {
		if (message !== undefined) {
			noticeMessages.push(message);
		}
	}
}

export const openedModals: Modal[] = [];

class ModalContentElement extends MockElement {
	private readonly ownerModal: Modal;

	constructor(ownerModal: Modal) {
		super('div');
		this.ownerModal = ownerModal;
	}

	override empty(): void {
		this.ownerModal.paragraphs.length = 0;
		super.empty();
	}

	override createEl(tag: string, options?: MockDomElementOptions | string): MockElement {
		if (options && typeof options === 'object' && options.text !== undefined) {
			this.ownerModal.paragraphs.push(options.text);
		}
		return super.createEl(tag, options);
	}
}

export class Modal {
	app: unknown;
	title = '';
	isOpen = false;
	readonly paragraphs: string[] = [];
	modalEl: MockElement;
	contentEl: ModalContentElement;

	constructor(app: unknown) {
		this.app = app;
		this.modalEl = new MockElement('div', { cls: 'modal' });
		this.contentEl = new ModalContentElement(this);
	}

	setTitle(title: string): this {
		this.title = title;
		return this;
	}

	setContent(content: string | DocumentFragment): this {
		this.contentEl.empty();
		if (typeof content === 'string') {
			this.contentEl.textContent = content;
			this.paragraphs.push(content);
		} else {
			this.contentEl.appendChild(content as unknown as MockElement);
		}
		return this;
	}

	onOpen(): void {}

	onClose(): void {}

	open(): void {
		this.isOpen = true;
		openedModals.push(this);
		this.onOpen();
	}

	close(): void {
		this.isOpen = false;
		this.onClose();
	}
}

export class MockConfirmationButton {
	buttonEl = new MockElement('button');
	buttonText = '';
	isCta = false;
	isDestructive = false;
	isCancel = false;
	isInitialFocus = false;
	isSecondary = false;
	clickHandler: ((evt: MouseEvent) => unknown) | undefined;

	constructor(private readonly ownerModal: ConfirmationModal) {
		this.buttonEl.addEventListener('click', (evt) => {
			void this.trigger(evt as MouseEvent);
		});
	}

	setButtonText(text: string): this {
		this.buttonText = text;
		this.buttonEl.textContent = text;
		return this;
	}

	setCta(): this {
		this.isCta = true;
		this.buttonEl.classList.add('mod-cta');
		return this;
	}

	setDestructive(): this {
		this.isDestructive = true;
		return this;
	}

	setInitialFocus(): this {
		this.isInitialFocus = true;
		return this;
	}

	setSecondary(): this {
		this.isSecondary = true;
		return this;
	}

	setCancel(): this {
		this.isCancel = true;
		return this;
	}

	onClick(callback: (evt: MouseEvent) => unknown): this {
		this.clickHandler = callback;
		return this;
	}

	async trigger(evt: MouseEvent = {} as MouseEvent): Promise<void> {
		const res = await this.clickHandler?.(evt);
		if (!res && this.ownerModal.isOpen) {
			this.ownerModal.close();
		}
	}
}

export class ConfirmationModal extends Modal {
	buttonContainerEl = new MockElement('div', { cls: 'modal-button-container' });
	readonly buttons: MockConfirmationButton[] = [];

	addClass(cls: string): this {
		this.modalEl.classList.add(cls);
		return this;
	}

	addButton(cb: (btn: MockConfirmationButton) => unknown): this {
		const btn = new MockConfirmationButton(this);
		this.buttonContainerEl.appendChild(btn.buttonEl);
		this.buttons.push(btn);
		cb(btn);
		return this;
	}

	addCancelButton(text = 'Cancel'): this {
		return this.addButton((btn) => {
			btn.setButtonText(text).setCancel();
		});
	}
}

export class FuzzySuggestModal<T> extends Modal {
	placeholder = '';
	inputEl: MockElement & { value: string };
	resultContainerEl: MockElement;

	constructor(app: unknown) {
		super(app);
		this.inputEl = new MockElement('input', { cls: 'prompt-input' });
		this.resultContainerEl = new MockElement('div', { cls: 'prompt-results' });
	}

	setPlaceholder(placeholder: string): void {
		this.placeholder = placeholder;
	}

	override onOpen(): void {
		super.onOpen();
		this.refreshMockSuggestions();
	}

	refreshMockSuggestions(): Array<{
		item: T;
		match: { score: number; matches: [number, number][] };
	}> {
		const matches = this.getSuggestions(this.inputEl.value ?? '');
		this.resultContainerEl.empty();
		for (let i = 0; i < matches.length; i++) {
			const m = matches[i]!;
			const el = this.resultContainerEl.createDiv({
				cls: i === 0 ? ['suggestion-item', 'is-selected'] : ['suggestion-item'],
			});
			this.renderSuggestion(m, el as unknown as HTMLElement);
		}
		return matches;
	}

	getSuggestions(
		query: string,
	): Array<{ item: T; match: { score: number; matches: [number, number][] } }> {
		const items = this.getItems();
		const trimmed = query.trim();
		if (trimmed.length === 0) {
			return items.map((item) => ({ item, match: { score: 0, matches: [] } }));
		}
		const matcher = prepareFuzzySearch(trimmed);
		const out: Array<{ item: T; match: { score: number; matches: [number, number][] } }> = [];
		for (const item of items) {
			const res = matcher(this.getItemText(item));
			if (res !== null) out.push({ item, match: res });
		}
		out.sort((a, b) => b.match.score - a.match.score);
		return out;
	}

	selectSuggestion(
		value: { item: T; match: { score: number; matches: [number, number][] } },
		evt: MouseEvent | KeyboardEvent,
	): void {
		this.close();
		this.onChooseItem(value.item, evt);
	}

	getItems(): T[] {
		return [];
	}

	getItemText(_item: T): string {
		return '';
	}

	renderSuggestion(_item: { item: T }, _el: HTMLElement): void {}

	onChooseItem(_item: T, _evt: MouseEvent | KeyboardEvent): void {}
}

export class PluginSettingTab {
	app: unknown;
	plugin: unknown;

	constructor(app: unknown, plugin: unknown) {
		this.app = app;
		this.plugin = plugin;
	}

	getSettingDefinitions(): unknown[] {
		return [];
	}

	update(): void {}

	refreshDomState(): void {}

	getControlValue(_key: string): unknown {
		return undefined;
	}

	setControlValue(_key: string, _value: unknown): void | Promise<void> {}

	hide(): void {}
}

export const createdSettings: Setting[] = [];

export class Setting {
	settingEl = new MockElement('div', { cls: 'setting-item' });
	infoEl: MockElement;
	nameEl: MockElement;
	descEl: MockElement;
	controlEl: MockElement;
	name = '';
	desc = '';
	readonly texts: MockTextComponent[] = [];
	readonly textAreas: MockTextAreaComponent[] = [];
	readonly toggles: MockToggleComponent[] = [];
	readonly dropdowns: MockDropdownComponent[] = [];
	readonly buttons: MockButtonComponent[] = [];
	readonly extraButtons: MockExtraButtonComponent[] = [];

	constructor(containerEl: unknown) {
		this.infoEl = this.settingEl.createDiv({ cls: 'setting-item-info' });
		this.nameEl = this.infoEl.createDiv({ cls: 'setting-item-name' });
		this.descEl = this.infoEl.createDiv({ cls: 'setting-item-description' });
		this.controlEl = this.settingEl.createDiv({ cls: 'setting-item-control' });
		if (containerEl instanceof MockElement) {
			containerEl.appendChild(this.settingEl);
		}
		createdSettings.push(this);
	}

	setName(name: string): this {
		this.name = name;
		this.nameEl.textContent = name;
		return this;
	}

	setDesc(desc: string): this {
		this.desc = desc;
		this.descEl.textContent = desc;
		return this;
	}

	setClass(cls: string): this {
		this.settingEl.classList.add(cls);
		return this;
	}

	addText(configure: (component: MockTextComponent) => unknown): this {
		const text = new MockTextComponent();
		this.controlEl.appendChild(text.inputEl);
		this.texts.push(text);
		configure(text);
		return this;
	}

	addTextArea(configure: (component: MockTextAreaComponent) => unknown): this {
		const textArea = new MockTextAreaComponent();
		this.controlEl.appendChild(textArea.inputEl);
		this.textAreas.push(textArea);
		configure(textArea);
		return this;
	}

	addToggle(configure: (component: MockToggleComponent) => unknown): this {
		const toggle = new MockToggleComponent();
		this.controlEl.appendChild(toggle.toggleEl);
		this.toggles.push(toggle);
		configure(toggle);
		return this;
	}

	addDropdown(configure: (component: MockDropdownComponent) => unknown): this {
		const dropdown = new MockDropdownComponent();
		this.dropdowns.push(dropdown);
		configure(dropdown);
		return this;
	}

	addButton(configure: (component: MockButtonComponent) => unknown): this {
		const button = new MockButtonComponent();
		this.controlEl.appendChild(button.buttonEl);
		this.buttons.push(button);
		configure(button);
		return this;
	}

	addExtraButton(configure: (component: MockExtraButtonComponent) => unknown): this {
		const extraButton = new MockExtraButtonComponent();
		this.extraButtons.push(extraButton);
		configure(extraButton);
		return this;
	}
}

/** Minimal stand-in for Obsidian's `TextAreaComponent`. */
export class MockTextAreaComponent {
	inputEl: MockElement & { value: string };
	placeholder = '';
	disabled = false;
	changeHandler: ((value: string) => unknown) | undefined;

	constructor() {
		const el = new MockElement('textarea') as MockElement & { value: string };
		el.value = '';
		this.inputEl = el;
	}

	getValue(): string {
		return this.inputEl.value;
	}

	setValue(value: string): this {
		this.inputEl.value = value;
		return this;
	}

	setPlaceholder(placeholder: string): this {
		this.placeholder = placeholder;
		return this;
	}

	setDisabled(disabled: boolean): this {
		this.disabled = disabled;
		return this;
	}

	onChange(callback: (value: string) => unknown): this {
		this.changeHandler = callback;
		return this;
	}
}

/** Minimal stand-in for Obsidian's `ToggleComponent`. */
export class MockToggleComponent {
	toggleEl = new MockElement('div', { cls: 'checkbox-container' });
	value = false;
	disabled = false;
	changeHandler: ((value: boolean) => unknown) | undefined;

	getValue(): boolean {
		return this.value;
	}

	setValue(on: boolean): this {
		this.value = Boolean(on);
		this.toggleEl.classList.toggle('is-enabled', this.value);
		return this;
	}

	setDisabled(disabled: boolean): this {
		this.disabled = disabled;
		return this;
	}

	onChange(callback: (value: boolean) => unknown): this {
		this.changeHandler = callback;
		return this;
	}

	triggerToggle(next?: boolean): void {
		this.setValue(next ?? !this.value);
		this.changeHandler?.(this.value);
	}
}

/** Minimal stand-in for Obsidian's `TextComponent`. */
export class MockTextComponent {
	inputEl: MockElement & { value: string };
	placeholder = '';
	disabled = false;
	changeHandler: ((value: string) => unknown) | undefined;

	constructor() {
		const el = new MockElement('input') as MockElement & { value: string };
		el.value = '';
		this.inputEl = el;
	}

	getValue(): string {
		return this.inputEl.value;
	}

	setValue(value: string): this {
		this.inputEl.value = value;
		return this;
	}

	setPlaceholder(placeholder: string): this {
		this.placeholder = placeholder;
		return this;
	}

	setDisabled(disabled: boolean): this {
		this.disabled = disabled;
		return this;
	}

	onChange(callback: (value: string) => unknown): this {
		this.changeHandler = callback;
		return this;
	}

	onChanged(): void {
		this.changeHandler?.(this.inputEl.value);
	}
}

/** Minimal stand-in for Obsidian's `ExtraButtonComponent`. */
export class MockExtraButtonComponent {
	extraSettingsEl = new MockElement('div');
	icon = '';
	tooltip = '';
	disabled = false;
	clickHandler: (() => unknown) | undefined;

	setIcon(icon: string): this {
		this.icon = icon;
		return this;
	}

	setTooltip(tooltip: string): this {
		this.tooltip = tooltip;
		return this;
	}

	setDisabled(disabled: boolean): this {
		this.disabled = disabled;
		return this;
	}

	onClick(callback: () => unknown): this {
		this.clickHandler = callback;
		return this;
	}
}

/** Minimal stand-in for Obsidian's `DropdownComponent`. */
export class MockDropdownComponent {
	readonly options: Array<{ value: string; display: string }> = [];
	value = '';
	changeHandler: ((value: string) => unknown) | undefined;

	addOption(value: string, display: string): this {
		this.options.push({ value, display });
		return this;
	}

	setValue(value: string): this {
		this.value = value;
		return this;
	}

	onChange(callback: (value: string) => unknown): this {
		this.changeHandler = callback;
		return this;
	}
}

/** Minimal stand-in for Obsidian's `ButtonComponent`. */
export class MockButtonComponent {
	buttonEl = new MockElement('button');
	buttonText = '';
	isCta = false;
	isDestructive = false;
	clickHandler: ((evt: MouseEvent) => unknown) | undefined;

	constructor() {
		this.buttonEl.addEventListener('click', (evt) => {
			this.clickHandler?.(evt as MouseEvent);
		});
	}

	setButtonText(text: string): this {
		this.buttonText = text;
		this.buttonEl.textContent = text;
		return this;
	}

	setCta(): this {
		this.isCta = true;
		this.buttonEl.classList.add('mod-cta');
		return this;
	}

	setDestructive(): this {
		this.isDestructive = true;
		return this;
	}

	onClick(callback: (evt: MouseEvent) => unknown): this {
		this.clickHandler = callback;
		return this;
	}
}

/**
 * Minimal stand-in for Obsidian's `normalizePath`: collapses repeated
 * slashes and strips a trailing slash. Sufficient for the logger
 * adapter's path joins in tests; the real implementation additionally
 * handles Windows separators and `.`/`..` segments, which nothing here
 * exercises.
 */
export function normalizePath(path: string): string {
	return path.replace(/\/+/g, '/').replace(/\/$/, '');
}

export function getLanguage(): string {
	return 'en';
}

export const Platform = {
	isDesktop: true,
	isMobile: false,
	isDesktopApp: true,
	isMobileApp: false,
	isIosApp: false,
	isAndroidApp: false,
	isPhone: false,
	isTablet: false,
	isMacOS: true,
	isWin: false,
	isLinux: false,
	isSafari: false,
	resourcePathPrefix: 'app://local/',
};

export const Keymap = {
	isModEvent(evt?: MouseEvent | KeyboardEvent | null): boolean | 'tab' | 'split' | 'window' {
		if (!evt) return false;
		const mod = Platform.isMacOS ? Boolean(evt.metaKey) : Boolean(evt.ctrlKey);
		if (!mod) return false;
		if (evt.altKey && evt.shiftKey) return 'window';
		if (evt.altKey) return 'split';
		return 'tab';
	},
};

export class App {}

export function setIcon(el: HTMLElement, iconId: string): void {
	if (el && typeof el.setAttribute === 'function') {
		el.setAttribute('data-icon', iconId);
	}
}

const DEFAULT_MOCK_LUCIDE_ICONS: readonly string[] = Object.freeze([
	'lucide-alert-triangle',
	'lucide-book-open',
	'lucide-check',
	'lucide-circle-help',
	'lucide-flame',
	'lucide-heart',
	'lucide-sparkles',
	'lucide-star',
]);

let mockRegisteredIcons: ReadonlyMap<string, string> = new Map(
	DEFAULT_MOCK_LUCIDE_ICONS.map((id) => [
		id,
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="svg-icon ${id}"><path d="M0 0h24v24H0z"/></svg>`,
	]),
);

export function setMockRegisteredIcons(entries: ReadonlyMap<string, string> | null): void {
	if (entries === null) {
		mockRegisteredIcons = new Map(
			DEFAULT_MOCK_LUCIDE_ICONS.map((id) => [
				id,
				`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="svg-icon ${id}"><path d="M0 0h24v24H0z"/></svg>`,
			]),
		);
	} else {
		mockRegisteredIcons = entries;
	}
}

export function getIcon(iconId: string): SVGSVGElement | null {
	const markup = mockRegisteredIcons.get(iconId);
	if (markup === undefined) {
		return null;
	}
	return { outerHTML: markup } as unknown as SVGSVGElement;
}

export function getIconIds(): string[] {
	return [...mockRegisteredIcons.keys()];
}

export function prepareFuzzySearch(
	query: string,
): (text: string) => { score: number; matches: Array<[number, number]> } | null {
	const needle = query.trim().toLowerCase();
	return (text: string) => {
		if (needle.length === 0) {
			return { score: 0, matches: [] };
		}
		const hay = text.toLowerCase();
		const exactIdx = hay.indexOf(needle);
		if (exactIdx !== -1) {
			const bonus = exactIdx === 0 ? 10 : 0;
			return {
				score: bonus - (hay.length - needle.length) * 0.01,
				matches: [[exactIdx, exactIdx + needle.length]],
			};
		}
		const matches: Array<[number, number]> = [];
		let hPos = 0;
		let gaps = 0;
		for (let i = 0; i < needle.length; i++) {
			const found = hay.indexOf(needle[i]!, hPos);
			if (found === -1) {
				return null;
			}
			if (found > hPos) {
				gaps += found - hPos;
			}
			const prev = matches[matches.length - 1];
			if (prev && prev[1] === found) {
				prev[1] = found + 1;
			} else {
				matches.push([found, found + 1]);
			}
			hPos = found + 1;
		}
		return { score: -1 - gaps * 0.1, matches };
	};
}

export function renderResults(
	el: HTMLElement,
	text: string,
	result: { matches?: ReadonlyArray<readonly [number, number]> } | null,
): void {
	const ranges = result?.matches ?? [];
	if (ranges.length === 0) {
		el.textContent = text;
		return;
	}
	let cursor = 0;
	for (const [start, end] of ranges) {
		if (start > cursor && typeof el.appendText === 'function') {
			el.appendText(text.slice(cursor, start));
		}
		if (typeof el.createSpan === 'function') {
			el.createSpan({ cls: 'suggestion-highlight', text: text.slice(start, end) });
		}
		cursor = end;
	}
	if (cursor < text.length && typeof el.appendText === 'function') {
		el.appendText(text.slice(cursor));
	}
	if (typeof el.createSpan !== 'function') {
		el.textContent = text;
	}
}

export function setTooltip(
	el: HTMLElement,
	tooltip: string,
	options?: { placement?: string; delay?: number },
): void {
	if (el && typeof el.setAttribute === 'function') {
		el.setAttribute('data-tooltip', tooltip);
		if (options?.placement) {
			el.setAttribute('data-tooltip-position', options.placement);
		}
		if (typeof options?.delay === 'number') {
			el.setAttribute('data-tooltip-delay', String(options.delay));
		}
	}
}

export const createdInputSuggests: unknown[] = [];

export class AbstractInputSuggest<T> {
	app: unknown;
	textInputEl: { value?: string | undefined };
	limit = 100;
	isOpen = false;
	selectHandlers: Array<(value: T, evt: MouseEvent | KeyboardEvent) => unknown> = [];

	constructor(app: unknown, textInputEl: unknown) {
		this.app = app;
		this.textInputEl =
			typeof textInputEl === 'object' && textInputEl !== null ? textInputEl : {};
		createdInputSuggests.push(this);
	}

	open(): void {
		this.isOpen = true;
	}

	close(): void {
		this.isOpen = false;
	}

	setValue(value: string): void {
		this.textInputEl.value = value;
	}

	getValue(): string {
		return typeof this.textInputEl.value === 'string' ? this.textInputEl.value : '';
	}

	onSelect(callback: (value: T, evt: MouseEvent | KeyboardEvent) => unknown): this {
		this.selectHandlers.push(callback);
		return this;
	}

	getSuggestions(_query: string): T[] | Promise<T[]> {
		return [];
	}

	renderSuggestion(_value: T, _el: HTMLElement): void {}

	selectSuggestion(_value: T, _evt: MouseEvent | KeyboardEvent): void {}
}

export class EditorSuggest<T> {
	app: unknown;
	context: {
		editor: unknown;
		file: unknown;
		start: { line: number; ch: number };
		end: { line: number; ch: number };
		query: string;
	} | null = null;
	limit = 20;
	isOpen = false;
	scope = {
		register: (
			_modifiers: string[],
			_key: string | null,
			_func: (evt: KeyboardEvent) => boolean | void,
		) => ({}),
	};

	constructor(app: unknown) {
		this.app = app;
	}

	setInstructions(_instructions: unknown[]): void {}

	open(): void {
		this.isOpen = true;
	}

	close(): void {
		this.isOpen = false;
	}

	onTrigger(_cursor: unknown, _editor: unknown, _file: unknown): unknown {
		return null;
	}

	getSuggestions(_context: unknown): T[] | Promise<T[]> {
		return [];
	}

	renderSuggestion(_value: T, _el: HTMLElement): void {}

	selectSuggestion(_value: T, _evt: MouseEvent | KeyboardEvent): void {}
}

/**
 * Helper effect allowing CodeMirror 6 tests to toggle `editorLivePreviewField` dynamically.
 */
export const setMockLivePreviewEffect = StateEffect.define<boolean>();

/**
 * Stand-in for Obsidian's `editorLivePreviewField` (`StateField<boolean>`).
 */
export const editorLivePreviewField = StateField.define<boolean>({
	create: () => false,
	update(value, tr) {
		for (const eff of tr.effects) {
			if (eff.is(setMockLivePreviewEffect)) {
				return eff.value;
			}
		}
		return value;
	},
});

/**
 * Helper effect allowing CodeMirror 6 tests to update `editorInfoField` dynamically.
 */
export const setMockEditorInfoEffect = StateEffect.define<{ file: TFile | null }>();

/**
 * Stand-in for Obsidian's `editorInfoField` state field (`StateField<{ file: TFile | null }>`),
 * usable both in real `EditorState` instances and via reference equality in fake `state.field()` mocks.
 */
export const editorInfoField = StateField.define<{ file: TFile | null }>({
	create: () => ({ file: null }),
	update(value, tr) {
		for (const eff of tr.effects) {
			if (eff.is(setMockEditorInfoEffect)) {
				return eff.value;
			}
		}
		return value;
	},
});

export class TAbstractFile {
	path = '';
}

export class TFolder extends TAbstractFile {
	name = '';
	children: TAbstractFile[] = [];
}

export class TFile extends TAbstractFile {
	name = '';
	basename = '';
	extension = '';
	parent: { path: string } | null = null;
	stat = { ctime: 0, mtime: 0, size: 0 };
	deleted?: boolean;
}

export class ItemView {
	app: unknown;
	leaf: unknown;
	icon = '';
	navigation = true;
	containerEl: MockElement;
	contentEl: MockElement;
	readonly cleanups: Array<() => unknown> = [];
	readonly registeredEvents: unknown[] = [];
	readonly domEvents: Array<{
		el: unknown;
		type: string;
		callback: (...args: unknown[]) => unknown;
	}> = [];
	unloaded = false;

	constructor(leaf: unknown) {
		this.leaf = leaf;
		this.app = (leaf as { app?: unknown } | null)?.app;
		this.containerEl = new MockElement('div', { cls: 'view-content-wrapper' });
		this.containerEl.createDiv({ cls: 'view-header' });
		this.contentEl = this.containerEl.createDiv({ cls: 'view-content' });
	}

	getViewType(): string {
		return '';
	}

	getDisplayText(): string {
		return '';
	}

	getIcon(): string {
		return this.icon;
	}

	register(cb: () => unknown): void {
		this.cleanups.push(cb);
	}

	registerEvent(eventRef: unknown): void {
		this.registeredEvents.push(eventRef);
		this.register(() => {
			(eventRef as { off?: () => void } | null)?.off?.();
		});
	}

	registerDomEvent(
		el: unknown,
		type: string,
		callback: (...args: unknown[]) => unknown,
		options?: unknown,
	): void {
		const record = { el, type, callback };
		this.domEvents.push(record);
		const target = el as {
			addEventListener?: (t: string, cb: (...a: unknown[]) => unknown, o?: unknown) => void;
			removeEventListener?: (
				t: string,
				cb: (...a: unknown[]) => unknown,
				o?: unknown,
			) => void;
		} | null;
		if (target && typeof target.addEventListener === 'function') {
			target.addEventListener(type, callback, options);
		}
		this.register(() => {
			const idx = this.domEvents.indexOf(record);
			if (idx !== -1) {
				this.domEvents.splice(idx, 1);
			}
			if (target && typeof target.removeEventListener === 'function') {
				target.removeEventListener(type, callback, options);
			}
		});
	}

	protected async onOpen(): Promise<void> {}

	protected async onClose(): Promise<void> {}

	async open(): Promise<void> {
		this.unloaded = false;
		await this.onOpen();
	}

	async close(): Promise<void> {
		if (this.unloaded) {
			return;
		}
		this.unloaded = true;
		for (const cb of [...this.cleanups]) {
			cb();
		}
		this.cleanups.length = 0;
		await this.onClose();
	}

	onunload(): void {}

	unload(): void {
		void this.close();
		this.onunload();
	}
}

export interface MockEditorSelectionRange {
	anchor: { line: number; ch: number };
	head?: { line: number; ch: number };
}

export class MockEditor {
	private docText = '';
	private selections: Array<{
		anchor: { line: number; ch: number };
		head: { line: number; ch: number };
	}> = [{ anchor: { line: 0, ch: 0 }, head: { line: 0, ch: 0 } }];
	focused = false;
	cm?: unknown;

	constructor(initialText = '') {
		this.docText = initialText;
	}

	getValue(): string {
		return this.docText;
	}

	setValue(value: string): void {
		this.docText = value;
		const maxOff = this.docText.length;
		this.selections = this.selections.map((s) => ({
			anchor: this.offsetToPos(Math.min(maxOff, this.posToOffset(s.anchor))),
			head: this.offsetToPos(Math.min(maxOff, this.posToOffset(s.head))),
		}));
	}

	lineCount(): number {
		return this.docText.split('\n').length;
	}

	getLine(line: number): string {
		const lines = this.docText.split('\n');
		return line >= 0 && line < lines.length ? lines[line]! : '';
	}

	posToOffset(pos: { line: number; ch: number }): number {
		const lines = this.docText.split('\n');
		const clampedLine = Math.max(0, Math.min(pos.line, lines.length - 1));
		let offset = 0;
		for (let i = 0; i < clampedLine; i++) {
			offset += lines[i]!.length + 1;
		}
		const lineLen = lines[clampedLine]?.length ?? 0;
		return offset + Math.max(0, Math.min(pos.ch, lineLen));
	}

	offsetToPos(offset: number): { line: number; ch: number } {
		const clamped = Math.max(0, Math.min(Math.trunc(offset), this.docText.length));
		let line = 0;
		let lineStart = 0;
		for (let i = 0; i < clamped; i++) {
			if (this.docText.charCodeAt(i) === 0x0a) {
				line++;
				lineStart = i + 1;
			}
		}
		return { line, ch: clamped - lineStart };
	}

	getCursor(side?: string): { line: number; ch: number } {
		const main = this.selections[0] ?? { anchor: { line: 0, ch: 0 }, head: { line: 0, ch: 0 } };
		const anchorOff = this.posToOffset(main.anchor);
		const headOff = this.posToOffset(main.head);
		if (side === 'from') {
			return anchorOff <= headOff ? { ...main.anchor } : { ...main.head };
		}
		if (side === 'to') {
			return anchorOff <= headOff ? { ...main.head } : { ...main.anchor };
		}
		if (side === 'anchor') {
			return { ...main.anchor };
		}
		return { ...main.head };
	}

	setCursor(pos: { line: number; ch: number } | number, ch?: number): void {
		const target =
			typeof pos === 'number' ? { line: pos, ch: ch ?? 0 } : { line: pos.line, ch: pos.ch };
		const clamped = this.offsetToPos(this.posToOffset(target));
		this.selections = [{ anchor: clamped, head: clamped }];
	}

	setSelection(anchor: { line: number; ch: number }, head?: { line: number; ch: number }): void {
		const a = this.offsetToPos(this.posToOffset(anchor));
		const h = head ? this.offsetToPos(this.posToOffset(head)) : a;
		this.selections = [{ anchor: a, head: h }];
	}

	setSelections(ranges: readonly MockEditorSelectionRange[], main?: number): void {
		if (ranges.length === 0) return;
		const mapped = ranges.map((r) => {
			const a = this.offsetToPos(this.posToOffset(r.anchor));
			const h = r.head ? this.offsetToPos(this.posToOffset(r.head)) : a;
			return { anchor: a, head: h };
		});
		if (typeof main === 'number' && main > 0 && main < mapped.length) {
			const primary = mapped[main]!;
			this.selections = [primary, ...mapped.filter((_, idx) => idx !== main)];
		} else {
			this.selections = mapped;
		}
	}

	listSelections(): Array<{
		anchor: { line: number; ch: number };
		head: { line: number; ch: number };
	}> {
		return this.selections.map((s) => ({ anchor: { ...s.anchor }, head: { ...s.head } }));
	}

	getSelection(): string {
		const fromOff = this.posToOffset(this.getCursor('from'));
		const toOff = this.posToOffset(this.getCursor('to'));
		return this.docText.slice(fromOff, toOff);
	}

	replaceRange(
		replacement: string,
		from: { line: number; ch: number },
		to?: { line: number; ch: number },
	): void {
		const f = this.posToOffset(from);
		const t = to ? this.posToOffset(to) : f;
		const start = Math.min(f, t);
		const end = Math.max(f, t);
		this.docText = this.docText.slice(0, start) + replacement + this.docText.slice(end);
	}

	replaceSelection(replacement: string): void {
		const fromOff = this.posToOffset(this.getCursor('from'));
		const toOff = this.posToOffset(this.getCursor('to'));
		this.docText = this.docText.slice(0, fromOff) + replacement + this.docText.slice(toOff);
		const caret = this.offsetToPos(fromOff + replacement.length);
		this.selections = [{ anchor: caret, head: caret }];
	}

	transaction(tx: {
		changes?: Array<{
			from: { line: number; ch: number };
			to?: { line: number; ch: number };
			text: string;
		}>;
		selections?: Array<{
			from: { line: number; ch: number };
			to?: { line: number; ch: number };
		}>;
		selection?: { from: { line: number; ch: number }; to?: { line: number; ch: number } };
	}): void {
		if (tx.changes && tx.changes.length > 0) {
			const sorted = tx.changes
				.map((c) => {
					const f = this.posToOffset(c.from);
					const t = c.to ? this.posToOffset(c.to) : f;
					return { from: Math.min(f, t), to: Math.max(f, t), text: c.text };
				})
				.sort((a, b) => b.from - a.from);
			let nextText = this.docText;
			for (const c of sorted) {
				nextText = nextText.slice(0, c.from) + c.text + nextText.slice(c.to);
			}
			this.docText = nextText;
		}
		if (tx.selections && tx.selections.length > 0) {
			this.setSelections(
				tx.selections.map((s) => ({ anchor: s.from, head: s.to ?? s.from })),
			);
		} else if (tx.selection) {
			this.setSelection(tx.selection.from, tx.selection.to ?? tx.selection.from);
		}
	}

	focus(): void {
		this.focused = true;
	}
}

export class MarkdownView {
	file: TFile | null = null;
	leaf: unknown = null;
	containerEl: MockElement = new MockElement('div', { cls: 'view-content' });
	mode: 'source' | 'preview' = 'source';
	data = '';
	editor: MockEditor = new MockEditor();
	getViewType(): string {
		return 'markdown';
	}
	getMode(): 'source' | 'preview' {
		return this.mode;
	}
	getViewData(): string {
		return this.data.length > 0 ? this.data : (this.editor.getValue?.() ?? '');
	}
}

/**
 * Minimal stand-in for Obsidian's `FileSystemAdapter`. `RhizomePlugin` is
 * desktop-only, so `onload()` narrows `vault.adapter` to this class via
 * `instanceof` and reads the vault root from it.
 */
export class FileSystemAdapter {
	getBasePath(): string {
		return '/mock/vault';
	}

	getFullPath(normalizedPath: string): string {
		return normalizedPath === '' ? '/mock/vault' : `/mock/vault/${normalizedPath}`;
	}

	async exists(_normalizedPath: string): Promise<boolean> {
		return false;
	}

	async read(_normalizedPath: string): Promise<string> {
		throw new Error('File not found');
	}

	async stat(
		normalizedPath: string,
	): Promise<{ type: 'file' | 'folder'; ctime: number; mtime: number; size: number } | null> {
		if (this.exists !== FileSystemAdapter.prototype.exists) {
			const present = await this.exists(normalizedPath);
			if (!present) {
				return null;
			}
		}
		try {
			const content = await this.read(normalizedPath);
			const byteSize = new TextEncoder().encode(content).byteLength;
			return { type: 'file', ctime: 0, mtime: 1, size: byteSize };
		} catch {
			return null;
		}
	}
}

function createEventBus() {
	const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>();
	return {
		on: (event: string, callback: (...args: unknown[]) => unknown) => {
			let list = listeners.get(event);
			if (!list) {
				list = [];
				listeners.set(event, list);
			}
			list.push(callback);
			return {
				event,
				callback,
				off: () => {
					const idx = list.indexOf(callback);
					if (idx !== -1) {
						list.splice(idx, 1);
					}
				},
			};
		},
		offref: (ref: unknown) => {
			(ref as { off?: () => void } | null)?.off?.();
		},
		trigger: (event: string, ...args: unknown[]) => {
			for (const cb of [...(listeners.get(event) ?? [])]) {
				cb(...args);
			}
		},
	};
}

export interface MockAppOptions {
	/** All vault files (`vault.getFiles()`), including non-Markdown files. */
	files?: unknown[];
	/** Markdown files (`vault.getMarkdownFiles()`); defaults to `files` whose path ends in `.md`. */
	markdownFiles?: unknown[];
	/** Optional folder list returned by `vault.getAllFolders(includeRoot?)`. */
	folders?: TFolder[];
	/** Inverse-link metadata keyed by source path then target path. */
	resolvedLinks?: Record<string, Record<string, number>>;
	/** Per-path metadata cache entries returned by `getFileCache`/`getCache`. */
	fileCache?: Map<string, unknown> | Record<string, unknown>;
	/** Optional `getFileCache` override, taking precedence over `fileCache`. */
	getFileCache?: (file: { path?: string }) => unknown;
}

function lookupFileCache(
	fileCache: MockAppOptions['fileCache'],
	path: string | undefined,
): unknown {
	if (!path) return null;
	if (fileCache instanceof Map) {
		return fileCache.get(path) ?? null;
	}
	if (fileCache && Object.prototype.hasOwnProperty.call(fileCache, path)) {
		return fileCache[path] ?? null;
	}
	return null;
}

/** A minimal `app` value sufficient for `RhizomePlugin`'s current `onload()` and `query()`. */
export function createMockApp(options: MockAppOptions = {}): unknown {
	const vaultEvents = createEventBus();
	const metadataEvents = createEventBus();
	const workspaceEvents = createEventBus();
	const files = options.files ?? [];
	const markdownFiles =
		options.markdownFiles ??
		files.filter((file) => {
			const path = (file as { path?: unknown }).path;
			return typeof path === 'string' && path.toLowerCase().endsWith('.md');
		});
	const metadataCache = {
		resolvedLinks: options.resolvedLinks ?? {},
		getFileCache: (file: { path?: string }): unknown =>
			options.getFileCache
				? options.getFileCache(file)
				: lookupFileCache(options.fileCache, file?.path),
		getCache: (path: string): unknown => metadataCache.getFileCache({ path }),
		getFirstLinkpathDest: () => null,
		on: metadataEvents.on,
		offref: metadataEvents.offref,
		trigger: metadataEvents.trigger,
	};
	const folders = options.folders ?? [];
	const mockViewRegistry = new Map<string, (leaf: unknown) => unknown>();
	interface MockLeaf {
		app: unknown;
		view: unknown;
		openFile: (
			file: TFile,
			openState?: { active?: boolean; state?: Record<string, unknown> },
		) => Promise<void>;
		getViewState: () => { type: string; state: Record<string, unknown> };
		setViewState: (
			vs: { type: string; state?: Record<string, unknown>; active?: boolean },
			eState?: { focus?: boolean },
		) => Promise<void>;
		detach: () => void;
	}
	const openLeaves: MockLeaf[] = [];
	const revealedLeaves: unknown[] = [];
	let activeLeaf: MockLeaf | null = null;
	let appRef: unknown = null;
	const createDefaultLeaf = (): MockLeaf => {
		const mdView = new MarkdownView();
		mdView.containerEl = new MockElement('div', { cls: 'view-content' });
		let currentType = 'markdown';
		let currentState: Record<string, unknown> = { mode: 'source', source: false };
		const leaf: MockLeaf = {
			app: appRef,
			view: mdView,
			openFile: async (
				file: TFile,
				openState?: { active?: boolean; state?: Record<string, unknown> },
			): Promise<void> => {
				if (!(leaf.view instanceof MarkdownView)) {
					await (leaf.view as { close?: () => Promise<void> } | null)?.close?.();
					const nextMd = new MarkdownView();
					nextMd.leaf = leaf;
					nextMd.containerEl = new MockElement('div', { cls: 'view-content' });
					leaf.view = nextMd;
				}
				const targetView = leaf.view as MarkdownView;
				targetView.file = file;
				currentType = 'markdown';
				if (openState?.state) {
					currentState = { ...currentState, ...openState.state };
					targetView.mode = currentState.mode === 'preview' ? 'preview' : 'source';
				}
				if (!openLeaves.includes(leaf)) {
					openLeaves.push(leaf);
				}
				if (openState?.active !== false) {
					activeLeaf = leaf;
				}
			},
			getViewState: () => ({
				type: currentType,
				state: { ...currentState },
			}),
			setViewState: async (vs, eState) => {
				const prevType = currentType;
				currentType = vs.type;
				currentState = { ...(vs.state ?? {}) };
				if (vs.type === 'markdown') {
					if (!(leaf.view instanceof MarkdownView)) {
						await (leaf.view as { close?: () => Promise<void> } | null)?.close?.();
						const nextMd = new MarkdownView();
						nextMd.leaf = leaf;
						nextMd.containerEl = new MockElement('div', { cls: 'view-content' });
						leaf.view = nextMd;
					}
					(leaf.view as MarkdownView).mode =
						currentState.mode === 'preview' ? 'preview' : 'source';
				} else if (vs.type !== prevType || !(leaf.view instanceof ItemView)) {
					await (leaf.view as { close?: () => Promise<void> } | null)?.close?.();
					const creator = mockViewRegistry.get(vs.type);
					if (creator) {
						const created = creator(leaf);
						leaf.view = created;
						await (created as { open?: () => Promise<void> } | null)?.open?.();
					} else {
						leaf.view = {
							leaf,
							getViewType: () => vs.type,
						};
					}
				}
				if (!openLeaves.includes(leaf)) {
					openLeaves.push(leaf);
				}
				if (vs.active === true || eState?.focus === true) {
					activeLeaf = leaf;
				}
			},
			detach: () => {
				const idx = openLeaves.indexOf(leaf);
				if (idx !== -1) {
					openLeaves.splice(idx, 1);
				}
				if (activeLeaf === leaf) {
					activeLeaf = openLeaves[openLeaves.length - 1] ?? null;
				}
				void (leaf.view as { close?: () => Promise<void> } | null)?.close?.();
			},
		};
		mdView.leaf = leaf;
		openLeaves.push(leaf);
		return leaf;
	};
	const vault: Record<string, unknown> = {
		configDir: 'mock-config',
		adapter: new FileSystemAdapter(),
		getName: () => 'MockVault',
		getFiles: () => files,
		getMarkdownFiles: () => markdownFiles,
		getAllLoadedFiles: () => [...files, ...folders],
		getFileByPath: (path: string) =>
			files.find((file) => (file as { path?: string }).path === path) ?? null,
		getFolderByPath: (path: string) => {
			const clean = path.replace(/^\/+|\/+$/g, '');
			const rootGetter = vault['getRoot'] as (() => TFolder) | undefined;
			const root = typeof rootGetter === 'function' ? rootGetter() : null;
			if (clean.length === 0) {
				return root;
			}
			const direct = folders.find((folder) => (folder as { path?: string }).path === clean);
			if (direct) {
				return direct;
			}
			if (!root) {
				return null;
			}
			let cur: TFolder = root;
			for (const seg of clean.split('/')) {
				const found = cur.children.find(
					(child): child is TFolder => child instanceof TFolder && child.name === seg,
				);
				if (!found) {
					return null;
				}
				cur = found;
			}
			return cur;
		},
		getAbstractFileByPath: (path: string) =>
			files.find((file) => (file as { path?: string }).path === path) ??
			folders.find((folder) => (folder as { path?: string }).path === path) ??
			(path === '/' ? ((vault['getRoot'] as (() => TFolder) | undefined)?.() ?? null) : null),
		getAllFolders: (includeRoot?: boolean) => {
			if (includeRoot) {
				const root = new TFolder();
				root.path = '';
				root.name = '';
				return [root, ...folders];
			}
			return [...folders];
		},
		getRoot: () => {
			const root = new TFolder();
			root.path = '/';
			root.name = '';
			root.children = [];
			const loadedGetter = vault['getAllLoadedFiles'] as
				(() => ReadonlyArray<unknown>) | undefined;
			const loaded =
				typeof loadedGetter === 'function' ? loadedGetter() : [...files, ...folders];
			const folderByLower = new Map<string, TFolder>([['', root]]);
			const ensureFolderNode = (rawDirPath: string): TFolder => {
				const clean = rawDirPath.replace(/^\/+|\/+$/g, '');
				if (clean.length === 0) return root;
				const existing = folderByLower.get(clean.toLowerCase());
				if (existing) return existing;
				const slash = clean.lastIndexOf('/');
				const parentPath = slash === -1 ? '' : clean.slice(0, slash);
				const segName = slash === -1 ? clean : clean.slice(slash + 1);
				const parentFolder = ensureFolderNode(parentPath);
				const canonicalPath =
					parentFolder.path && parentFolder.path !== '/'
						? `${parentFolder.path}/${segName}`
						: segName;
				const node = new TFolder();
				node.path = canonicalPath;
				node.name = segName;
				node.children = [];
				parentFolder.children.push(node);
				folderByLower.set(clean.toLowerCase(), node);
				return node;
			};
			for (const entry of loaded) {
				if (!entry || typeof entry !== 'object') continue;
				const rawPath = (entry as { path?: unknown }).path;
				if (typeof rawPath !== 'string' || rawPath.length === 0 || rawPath === '/')
					continue;
				if (
					entry instanceof TFolder ||
					Array.isArray((entry as { children?: unknown }).children)
				) {
					ensureFolderNode(rawPath);
				}
			}
			for (const entry of loaded) {
				if (!entry || typeof entry !== 'object') continue;
				const rawPath = (entry as { path?: unknown }).path;
				if (typeof rawPath !== 'string' || rawPath.length === 0 || rawPath === '/')
					continue;
				if (
					entry instanceof TFolder ||
					Array.isArray((entry as { children?: unknown }).children)
				) {
					continue;
				}
				const clean = rawPath.replace(/^\/+|\/+$/g, '');
				const slash = clean.lastIndexOf('/');
				const parentFolder = slash === -1 ? root : ensureFolderNode(clean.slice(0, slash));
				parentFolder.children.push(entry as TFile);
			}
			return root;
		},
		createFolder: async (rawFolderPath: string) => {
			const clean = rawFolderPath.replace(/^\/+|\/+$/g, '');
			const existing = folders.find((f) => (f as { path?: string }).path === clean);
			if (existing) {
				throw new Error('Folder already exists.');
			}
			const folder = new TFolder();
			folder.path = clean;
			folder.name = clean.slice(clean.lastIndexOf('/') + 1);
			folder.children = [];
			folders.push(folder);
			return folder;
		},
		on: vaultEvents.on,
		offref: vaultEvents.offref,
		trigger: vaultEvents.trigger,
	};
	const appObj = {
		__mockViewRegistry: mockViewRegistry,
		loadLocalStorage: () => 'en',
		fileManager: {
			getNewFileParent: () => ({ path: '' }),
		},
		vault,
		metadataCache,
		workspace: {
			containerEl: new MockElement('div', { cls: 'workspace' }),
			revealedLeaves,
			layoutReady: true,
			onLayoutReady: (cb: () => unknown) => {
				cb();
			},
			getLeaf: (_newLeaf?: boolean | 'tab' | 'split' | 'window') => {
				const leaf = createDefaultLeaf();
				activeLeaf = leaf;
				return leaf;
			},
			getRightLeaf: (_split: boolean) => createDefaultLeaf(),
			getMostRecentLeaf: () => activeLeaf,
			setActiveLeaf: (leaf: unknown) => {
				activeLeaf = leaf as MockLeaf | null;
			},
			getActiveViewOfType: <T>(type: new (...args: never[]) => T): T | null =>
				activeLeaf?.view instanceof type ? activeLeaf.view : null,
			getActiveFile: () => (activeLeaf?.view as { file?: TFile | null } | null)?.file ?? null,
			getLeavesOfType: (type: string) =>
				openLeaves.filter((l) => l.getViewState().type === type),
			iterateAllLeaves: (cb: (leaf: unknown) => void) => {
				for (const leaf of [...openLeaves]) {
					cb(leaf);
				}
			},
			openLinkText: async (
				_linktext: string,
				_sourcePath: string,
				_newLeaf?: boolean | 'tab' | 'split' | 'window',
			): Promise<void> => {},
			revealLeaf: async (leaf?: unknown) => {
				if (leaf !== undefined) {
					revealedLeaves.push(leaf);
				}
			},
			on: workspaceEvents.on,
			offref: workspaceEvents.offref,
			trigger: workspaceEvents.trigger,
		},
	};
	appRef = appObj;
	return appObj;
}

/** Minimal YAML serializer stand-in for `stringifyYaml` imported from `'obsidian'`. */
export function stringifyYaml(value: unknown): string {
	const formatScalar = (v: unknown): string => {
		if (v === null || v === undefined) return 'null';
		if (typeof v === 'boolean' || typeof v === 'number') return String(v);
		if (typeof v === 'string') return JSON.stringify(v);
		return JSON.stringify(v);
	};
	const renderNode = (node: unknown, indent: string): string[] => {
		if (Array.isArray(node)) {
			if (node.length === 0) return [`${indent}[]`];
			return node.flatMap((item) => {
				if (item && typeof item === 'object' && !Array.isArray(item)) {
					const sub = renderNode(item, `${indent}  `);
					return sub.map((l, idx) => (idx === 0 ? `${indent}- ${l.trimStart()}` : l));
				}
				return [`${indent}- ${formatScalar(item)}`];
			});
		}
		if (node && typeof node === 'object') {
			const keys = Object.keys(node);
			if (keys.length === 0) return [`${indent}{}`];
			const out: string[] = [];
			for (const k of keys) {
				const child = (node as Record<string, unknown>)[k];
				if (Array.isArray(child)) {
					if (child.length === 0) {
						out.push(`${indent}${k}: []`);
					} else {
						out.push(`${indent}${k}:`);
						out.push(...renderNode(child, `${indent}  `));
					}
				} else if (child && typeof child === 'object') {
					out.push(`${indent}${k}:`);
					out.push(...renderNode(child, `${indent}  `));
				} else {
					out.push(`${indent}${k}: ${formatScalar(child)}`);
				}
			}
			return out;
		}
		return [`${indent}${formatScalar(node)}`];
	};
	return `${renderNode(value, '').join('\n')}\n`;
}

/** A minimal `manifest` value sufficient to construct `RhizomePlugin`. */
export function createMockManifest(): unknown {
	return {
		id: 'rhizome',
		name: 'Rhizome',
		version: '0.0.0-test',
		minAppVersion: '0.0.0',
		author: 'test',
		description: 'Test manifest for smoke tests.',
	};
}
