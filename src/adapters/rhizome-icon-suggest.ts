import {
	type App,
	type Editor,
	type EditorPosition,
	EditorSuggest,
	type EditorSuggestContext,
	type EditorSuggestTriggerInfo,
	getIconIds,
	prepareFuzzySearch,
	renderResults,
	type SearchResult,
	setIcon,
	type TFile,
} from 'obsidian';
import {
	ICON_THEME_COLOR_TOKENS,
	ICON_THEME_TEXT_TOKENS,
	type IconColorToken,
} from '@core/templates';
import {
	buildIconSuggestReplacement,
	detectIconSuggestTrigger,
	type IconSuggestTriggerMatch,
} from './rhizome-icon-suggest-triggers';

export type IconColorTierLabel = 'Theme text' | 'Theme color';

/**
 * Suggestion item rendered by {@link RhizomeIconSuggest} in either Lucide icon mode or
 * `color:` theme-token mode.
 */
export type IconSuggestItem =
	| {
			readonly kind: 'lucide';
			readonly name: string;
			readonly match: SearchResult | null;
	  }
	| {
			readonly kind: 'color';
			readonly token: IconColorToken;
			readonly tier: IconColorTierLabel;
			readonly matchedAlias: 'dimmed' | null;
			readonly match: SearchResult | null;
	  };

interface ColorCatalogEntry {
	readonly token: IconColorToken;
	readonly tier: IconColorTierLabel;
	readonly order: number;
}

const COLOR_CATALOG: readonly ColorCatalogEntry[] = Object.freeze([
	...ICON_THEME_TEXT_TOKENS.map((token, idx): ColorCatalogEntry => ({
		token,
		tier: 'Theme text',
		order: idx,
	})),
	...ICON_THEME_COLOR_TOKENS.map((token, idx): ColorCatalogEntry => ({
		token,
		tier: 'Theme color',
		order: ICON_THEME_TEXT_TOKENS.length + idx,
	})),
]);

function setElementText(el: HTMLElement, text: string): void {
	if (typeof el.setText === 'function') {
		el.setText(text);
	} else {
		el.textContent = text;
	}
}

/**
 * Obsidian `EditorSuggest` providing zero-bundle-weight Lucide icon discovery (`getIconIds()`)
 * and live CSS-variable color completion across prose backtick-`icon` triggers, expression-start
 * `icon` triggers, `"..." | icon` string literals, and `| icon: color: ...` option slots.
 *
 * @see docs/spec/Icon.md
 */
export class RhizomeIconSuggest extends EditorSuggest<IconSuggestItem> {
	private cachedLucideNames: readonly string[] | null = null;
	private layoutReady = false;
	private activeTrigger: IconSuggestTriggerMatch | null = null;
	private readonly iconIdsProvider: () => readonly string[];

	constructor(app: App, iconIdsProvider: () => readonly string[] = getIconIds) {
		super(app);
		this.limit = 50;
		this.iconIdsProvider = iconIdsProvider;

		const ws = (
			app as unknown as {
				readonly workspace?: {
					readonly layoutReady?: boolean;
					readonly onLayoutReady?: (cb: () => void) => void;
				};
			}
		).workspace;
		if (ws?.layoutReady === true) {
			this.layoutReady = true;
		} else if (typeof ws?.onLayoutReady === 'function') {
			ws.onLayoutReady(() => {
				this.layoutReady = true;
			});
		} else {
			this.layoutReady = true;
		}
	}

	private getLucideIconNames(): readonly string[] {
		if (this.cachedLucideNames !== null) {
			return this.cachedLucideNames;
		}
		if (!this.layoutReady) {
			return [];
		}
		const rawIds = typeof this.iconIdsProvider === 'function' ? this.iconIdsProvider() : [];
		const unique = new Set<string>();
		for (let i = 0; i < rawIds.length; i++) {
			const id = rawIds[i]!;
			if (typeof id === 'string' && id.startsWith('lucide-') && id.length > 7) {
				unique.add(id.slice(7).toLowerCase());
			}
		}
		const sorted = Object.freeze([...unique].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
		if (sorted.length > 0) {
			this.cachedLucideNames = sorted;
		}
		return sorted;
	}

	override onTrigger(
		cursor: EditorPosition,
		editor: Editor,
		_file: TFile | null,
	): EditorSuggestTriggerInfo | null {
		const hit = detectIconSuggestTrigger(editor, cursor);
		this.activeTrigger = hit;
		if (hit === null) {
			return null;
		}
		return {
			start: hit.start,
			end: hit.end,
			query: hit.query,
		};
	}

	private resolveContextTrigger(context: EditorSuggestContext): IconSuggestTriggerMatch | null {
		if (
			this.activeTrigger !== null &&
			this.activeTrigger.start.line === context.start.line &&
			this.activeTrigger.start.ch === context.start.ch &&
			this.activeTrigger.end.line === context.end.line &&
			this.activeTrigger.end.ch === context.end.ch
		) {
			return this.activeTrigger;
		}
		const detected = detectIconSuggestTrigger(context.editor, context.end);
		this.activeTrigger = detected;
		return detected;
	}

	override getSuggestions(context: EditorSuggestContext): IconSuggestItem[] {
		const trigger = this.resolveContextTrigger(context);
		const query = (trigger?.query ?? context.query ?? '').trim();

		if (trigger?.mode === 'color') {
			if (query.length === 0) {
				return COLOR_CATALOG.map((entry) => ({
					kind: 'color',
					token: entry.token,
					tier: entry.tier,
					matchedAlias: null,
					match: null,
				}));
			}
			const fuzzy = prepareFuzzySearch(query);
			const scored: Array<{
				readonly item: IconSuggestItem;
				readonly score: number;
				readonly order: number;
			}> = [];
			for (const entry of COLOR_CATALOG) {
				const direct = fuzzy(entry.token);
				const alias = entry.token === 'muted' ? fuzzy('dimmed') : null;
				if (direct !== null && (alias === null || direct.score >= alias.score)) {
					scored.push({
						item: {
							kind: 'color',
							token: entry.token,
							tier: entry.tier,
							matchedAlias: null,
							match: direct,
						},
						score: direct.score,
						order: entry.order,
					});
				} else if (alias !== null) {
					scored.push({
						item: {
							kind: 'color',
							token: entry.token,
							tier: entry.tier,
							matchedAlias: 'dimmed',
							match: null,
						},
						score: alias.score,
						order: entry.order,
					});
				}
			}
			scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.order - b.order));
			return scored.slice(0, this.limit).map((s) => s.item);
		}

		const lucideNames = this.getLucideIconNames();
		if (query.length === 0) {
			return lucideNames.slice(0, this.limit).map((name) => ({
				kind: 'lucide',
				name,
				match: null,
			}));
		}
		const fuzzy = prepareFuzzySearch(query);
		const scored: Array<{ readonly name: string; readonly match: SearchResult }> = [];
		for (let i = 0; i < lucideNames.length; i++) {
			const name = lucideNames[i]!;
			const match = fuzzy(name);
			if (match !== null) {
				scored.push({ name, match });
			}
		}
		scored.sort((a, b) =>
			b.match.score !== a.match.score
				? b.match.score - a.match.score
				: a.name < b.name
					? -1
					: a.name > b.name
						? 1
						: 0,
		);
		return scored.slice(0, this.limit).map((s) => ({
			kind: 'lucide',
			name: s.name,
			match: s.match,
		}));
	}

	override renderSuggestion(item: IconSuggestItem, el: HTMLElement): void {
		if (typeof el.addClass === 'function') {
			el.addClass('mod-complex');
		} else {
			el.classList?.add('mod-complex');
		}

		const iconEl = el.createDiv({ cls: 'suggestion-icon' });
		if (item.kind === 'lucide') {
			setIcon(iconEl, `lucide-${item.name}`);
		} else {
			iconEl.createSpan({
				cls: `rhizome-icon-color-swatch rhizome-icon-${item.token}`,
				attr: { 'aria-hidden': 'true' },
			});
		}

		const contentEl = el.createDiv({ cls: 'suggestion-content' });
		const titleEl = contentEl.createDiv({ cls: 'suggestion-title' });
		const label = item.kind === 'lucide' ? item.name : item.token;
		if (item.match !== null) {
			renderResults(titleEl, label, item.match);
		} else {
			setElementText(titleEl, label);
		}

		if (item.kind === 'color') {
			const auxEl = el.createDiv({ cls: 'suggestion-aux' });
			const noteText =
				item.matchedAlias === 'dimmed' ? `${item.tier} (alias: dimmed)` : item.tier;
			auxEl.createSpan({ cls: 'suggestion-note', text: noteText });
		}
	}

	override selectSuggestion(item: IconSuggestItem, _evt: MouseEvent | KeyboardEvent): void {
		const ctx = this.context;
		if (!ctx) {
			return;
		}
		const trigger = this.resolveContextTrigger(ctx);
		if (!trigger) {
			return;
		}
		const selectedValue = item.kind === 'lucide' ? item.name : item.token;
		const { text, cursor } = buildIconSuggestReplacement(trigger, selectedValue);
		ctx.editor.replaceRange(text, trigger.replaceFrom, trigger.replaceTo);
		ctx.editor.setCursor(cursor);
		this.activeTrigger = null;
		this.close();
	}
}
