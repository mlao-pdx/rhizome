import { describe, expect, it } from 'vitest';
import { scanNoteBody } from '../../src/core/scanner';
import {
	initEngineConfig,
	normalizeObsidianMetadata,
	registerMatchDocument,
} from '../../src/core/search';
import {
	NULL_MATCH_PROTO,
	projectVaultQueryMatch,
	renderRhizomeTemplate,
	type ContentPort,
	type TemplateMetadataObject,
} from '../../src/core/templates';

describe('{% frontmatter <ArgList> %} tag', () => {
	const PINNED_MS = Date.UTC(2026, 10, 23, 14, 30, 0); // 2026-11-23T14:30Z

	it('supports record/note merges, omitted as on paths, deep as paths, parenthesized pipelines, array literals, and TemporalDrop serialization', async () => {
		const cfgRes = initEngineConfig({
			timeZone: 'UTC',
			propertyTypes: {
				priority: 'number',
				created: 'date',
			},
		});
		expect(cfgRes.ok).toBe(true);
		if (!cfgRes.ok) return;

		const sourceNote = {
			file: { path: 'Seeds/Source.md', basename: 'Source' },
			properties: { author: 'Grace', ignoredField: 'drop' },
			tags: ['seed'],
			headings: [],
		};

		const source = [
			'{% query seeds %}#seed{% endquery %}',
			'{% assign "Kickoff" as title %}',
			'{% frontmatter (query.seeds[0].properties | pick: author), title, (null | default: "in-progress") as status, "Ada" as meta.owner, @today as created, (@today + 7d) as due, 42 as priority, true as active %}',
			'FM={{ @frontmatter | json }}',
			'PROPS={{ this.properties | json }}',
		].join('\n');

		const res = await renderRhizomeTemplate(source, {
			runQueries: async () => ({ seeds: [sourceNote] }),
			runtimeContext: {
				trigger: 'newNote',
				referenceTimeMs: PINNED_MS,
				timeZone: 'UTC',
				resolvedConfig: cfgRes.config,
			},
		});

		expect(res.ok).toBe(true);
		expect(res.hasFrontmatterMutations).toBe(true);
		expect(res.frontmatter).toEqual({
			author: 'Grace',
			title: 'Kickoff',
			status: 'in-progress',
			meta: { owner: 'Ada' },
			created: '2026-11-23',
			due: '2026-11-30',
			priority: 42,
			active: true,
		});
		expect(res.markdown).toContain('"created":"2026-11-23"');
		expect(res.markdown).toContain('"priority":42');
	});

	it('applies last-executed-wins precedence across {% layout %}, {% block %}, and {% render %} partials without pick array promotion', async () => {
		const files: Record<string, string> = {
			'Rhizome/layouts/base.md': [
				'```rhizome',
				'{% frontmatter "layout-default" as status, "base" as meta.layer, "keep" as meta.shared %}',
				'{% block main %}{% endblock %}',
				'```',
			].join('\n'),
			'Rhizome/partials/override.md':
				'```rhizome\n{% frontmatter override_status as status, partial_tags as tags %}\n```',
		};

		const source = [
			'{% layout "base" %}',
			'{% block main %}',
			'{% frontmatter ["#alpha", "#beta"] as tags, "child" as meta.layer %}',
			'{% render "override", "final-status" as override_status, ["gamma"] as partial_tags %}',
			'status={{ @frontmatter.status }}|layer={{ @frontmatter.meta.layer }}|shared={{ @frontmatter.meta.shared }}|tags={{ this.tags | join: "," }}',
			'{% endblock %}',
		].join('\n');

		const res = await renderRhizomeTemplate(source, {
			runQueries: async () => ({}),
			readTemplateFile: async (p) => files[p] ?? null,
			runtimeContext: {
				trigger: 'newNote',
				referenceTimeMs: PINNED_MS,
				timeZone: 'UTC',
			},
		});

		expect(res.ok).toBe(true);
		expect(res.frontmatter).toEqual({
			status: 'final-status',
			meta: {
				layer: 'child',
				shared: 'keep',
			},
			tags: ['gamma'],
		});
		expect(res.markdown).toContain('status=final-status|layer=child|shared=keep|tags=gamma');
	});

	it('promotes tags, aliases, and cssclasses onto virtual this in newNote mode while omitting them from this.properties', async () => {
		const source = [
			'{% frontmatter ["#Work/Q4", "#urgent"] as tags, ["Alias One", "Alias Two"] as aliases, "wide-page" as cssclasses, "open" as state %}',
			'tags={{ this.tags | join: "|" }};aliases={{ this.aliases | join: "|" }};css={{ this.cssclasses | join: "|" }};props={{ this.properties | json }}',
		].join('\n');

		const res = await renderRhizomeTemplate(source, {
			runQueries: async () => ({}),
			runtimeContext: {
				trigger: 'newNote',
				referenceTimeMs: PINNED_MS,
				timeZone: 'UTC',
			},
		});

		expect(res.ok).toBe(true);
		expect(res.markdown.trim()).toBe(
			'tags=Work/Q4|urgent;aliases=Alias One|Alias Two;css=wide-page;props={"state":"open"}',
		);
	});

	it('stages {{ @frontmatter }} for commit in non-reactive atCursor while staying a non-mutating noop in reactive dynamicCodeblock', async () => {
		const hostMatch = {
			file: { path: 'Notes/Host.md', basename: 'Host' },
			tags: ['original-host-tag'],
			properties: { state: 'host-state' },
		};
		const source = [
			'{%- frontmatter "mutated" as state, "new-tag" as tags -%}',
			'{{ @trigger }}|fm={{ @frontmatter.state }}|this={{ this.properties.state }}|tags={{ this.tags | join: "," }}',
		].join('\n');

		const reactiveRes = await renderRhizomeTemplate(source, {
			runQueries: async () => ({}),
			resolveHost: async () => hostMatch,
			runtimeContext: {
				sourcePath: 'Notes/Host.md',
				trigger: 'dynamicCodeblock',
				referenceTimeMs: PINNED_MS,
				timeZone: 'UTC',
			},
		});
		expect(reactiveRes.ok).toBe(true);
		expect(reactiveRes.markdown).toBe(
			'dynamicCodeblock|fm=mutated|this=host-state|tags=original-host-tag',
		);
		expect(reactiveRes.frontmatter).toBeUndefined();

		const atCursorRes = await renderRhizomeTemplate(source, {
			runQueries: async () => ({}),
			resolveHost: async () => hostMatch,
			runtimeContext: {
				sourcePath: 'Notes/Host.md',
				trigger: 'atCursor',
				isReactive: false,
				referenceTimeMs: PINNED_MS,
				timeZone: 'UTC',
			},
		});
		expect(atCursorRes.ok).toBe(true);
		expect(atCursorRes.markdown).toBe(
			'atCursor|fm=mutated|this=host-state|tags=original-host-tag',
		);
		expect(atCursorRes.hasFrontmatterMutations).toBe(true);
		expect(atCursorRes.frontmatter).toEqual({ state: 'mutated', tags: 'new-tag' });
	});

	it('emits INVALID_FRONTMATTER_TAG_ARGS on empty, literal-without-as, named key:value, or trailing-comma arguments', async () => {
		const badTemplates = [
			'{% frontmatter %}',
			'{% frontmatter "literal_without_as" %}',
			'{% frontmatter 42 %}',
			'{% frontmatter ["a", "b"] %}',
			'{% frontmatter @today %}',
			'{% frontmatter status: "open" %}',
			'{% frontmatter title, %}',
		];

		for (const tpl of badTemplates) {
			const res = await renderRhizomeTemplate(tpl, {
				runQueries: async () => ({}),
				runtimeContext: { trigger: 'newNote', timeZone: 'UTC' },
			});
			expect(res.ok, `Expected '${tpl}' to fail`).toBe(false);
			expect(res.diagnostics[0]?.code).toBe('INVALID_FRONTMATTER_TAG_ARGS');
		}
	});

	it('copies only frontmatter-sourced user properties, tags, aliases, and cssclasses from a VaultQueryMatch while excluding body/inline occurrences and ◊Rhizome', async () => {
		const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
		if (!cfgRes.ok) throw new Error('Expected valid config');

		const sourceDoc = normalizeObsidianMetadata(
			{
				path: 'Seeds/ProjectSeed.md',
				basename: 'ProjectSeed',
				parent: { path: 'Seeds' },
				stat: { ctime: PINNED_MS, mtime: PINNED_MS, size: 256 },
			},
			{
				frontmatter: {
					category: 'engineering',
					owner: 'Alice',
					tags: ['#seed-tag'],
					aliases: ['Seed Alias'],
					cssclasses: ['wide-layout'],
					RhizomeDoNotIndex: true,
					RhizomeCommand: ['create', 'insert'],
				},
				tags: [{ tag: '#body-only-tag' }],
			},
			cfgRes.config,
			[
				{ key: 'owner', value: 'BobInline', line: 10 },
				{ key: 'inlineOnly', value: 'excluded', line: 11 },
				{ key: 'tag', value: 'inline-dv-tag', line: 12 },
				{ key: 'alias', value: 'Inline Alias', line: 13 },
			],
		);
		const seedMatch = projectVaultQueryMatch(sourceDoc);

		// Confirm Stage-1 properties merged both frontmatter + inline ('Alice' + 'BobInline'),
		// whereas {% frontmatter query.seeds[0] %} copies strictly frontmatter-sourced entries!
		expect(seedMatch.properties['owner']).toEqual(['Alice', 'BobInline']);
		expect(seedMatch.properties['inlineOnly']).toBe('excluded');

		const res = await renderRhizomeTemplate(
			'{% query seeds %}{% endquery %}{%- frontmatter query.seeds[0] -%}done',
			{
				runQueries: async () => ({ seeds: [seedMatch] }),
				runtimeContext: {
					trigger: 'newNote',
					referenceTimeMs: PINNED_MS,
					timeZone: 'UTC',
				},
			},
		);

		expect(res.ok).toBe(true);
		expect(res.frontmatter).toEqual({
			category: 'engineering',
			owner: 'Alice',
			tags: ['seed-tag'],
			aliases: ['Seed Alias'],
			cssclasses: ['wide-layout'],
		});
		expect(res.frontmatter?.['inlineOnly']).toBeUndefined();
		expect(res.frontmatter?.['RhizomeDoNotIndex']).toBeUndefined();
		expect(res.frontmatter?.['RhizomeCommand']).toBeUndefined();
	});

	it('excludes all Stage 1 inline carriers (Rhizome ./!/~/bare, Dataview []/(), inline system keys, prose #tags, and RhizomeDoNotIndex/RhizomeCommand) on VaultQueryMatch and raw NormalizedDocument vs. .properties', async () => {
		const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
		if (!cfgRes.ok) throw new Error('Expected valid config');

		const body = [
			'---',
			'status: published',
			'owner: Alice',
			'---',
			'',
			'Prose with #prose-tag %%!bangKey:: bangVal%% %%.owner:: BobInline%% %%.dotOnly:: dotVal%% %%~tildeKey::%%tildeVal%%~%%.',
			'- bareKey:: bareVal',
			'Dataview [dvBracket:: bVal] and (dvParen:: pVal).',
			'%%.tags:: #inline-sys-tag%% %%.aliases:: Inline Sys Alias%% %%.cssclasses:: inline-css%%',
		].join('\n');

		const cache = {
			frontmatter: {
				status: 'published',
				owner: 'Alice',
				tags: ['#fm-tag', 'fm-tag'],
				aliases: ['FM Alias', 'FM Alias'],
				cssclasses: ['fm-card wide'],
				RhizomeDoNotIndex: true,
				RhizomeCommand: 'create',
				position: {
					start: { line: 0, col: 0, offset: 0 },
					end: { line: 3, col: 3, offset: 37 },
				},
			},
			tags: [
				{
					tag: '#prose-tag',
					position: {
						start: { line: 5, col: 11, offset: 50 },
						end: { line: 5, col: 21, offset: 60 },
					},
				},
			],
		};

		const scanned = scanNoteBody(body);
		const sourceDoc = normalizeObsidianMetadata(
			{
				path: 'Scenes/Scene01.md',
				basename: 'Scene01',
				parent: { path: 'Scenes' },
				stat: { ctime: PINNED_MS, mtime: PINNED_MS, size: body.length },
			},
			cache,
			cfgRes.config,
			scanned.inlineProperties,
			undefined,
			scanned.tasks,
		);
		const projectedMatch = projectVaultQueryMatch(sourceDoc);

		// Verify both projected VaultQueryMatch and raw NormalizedDocument produce identical frontmatter-only output
		for (const candidate of [projectedMatch, sourceDoc] as const) {
			const cloneRes = await renderRhizomeTemplate(
				'{% query seeds %}{% endquery %}{%- frontmatter query.seeds[0] -%}ok',
				{
					runQueries: async () => ({ seeds: [candidate] }),
					runtimeContext: {
						trigger: 'newNote',
						referenceTimeMs: PINNED_MS,
						timeZone: 'UTC',
					},
				},
			);
			expect(cloneRes.ok).toBe(true);
			expect(cloneRes.frontmatter).toEqual({
				status: 'published',
				owner: 'Alice',
				tags: ['fm-tag'],
				aliases: ['FM Alias'],
				cssclasses: ['fm-card', 'wide'],
			});
		}

		// Contrast directly against passing `.properties` explicitly, which copies the merged map
		const propsRes = await renderRhizomeTemplate(
			'{% query seeds %}{% endquery %}{%- frontmatter query.seeds[0].properties -%}ok',
			{
				runQueries: async () => ({ seeds: [projectedMatch] }),
				runtimeContext: {
					trigger: 'newNote',
					referenceTimeMs: PINNED_MS,
					timeZone: 'UTC',
				},
			},
		);
		expect(propsRes.ok).toBe(true);
		expect(propsRes.frontmatter).toEqual({
			status: 'published',
			owner: ['Alice', 'BobInline'],
			bangKey: 'bangVal',
			dotOnly: 'dotVal',
			tildeKey: 'tildeVal',
			bareKey: 'bareVal',
			dvBracket: 'bVal',
			dvParen: 'pVal',
		});
		expect(propsRes.frontmatter?.['tags']).toBeUndefined();
		expect(propsRes.frontmatter?.['◊Rhizome']).toBeUndefined();
	});

	it('round-trips linear > contextual keys, literal () / | keys, types.json verbatim > keys, and fallback keys without collapsing contexts', async () => {
		const cfgRes = initEngineConfig({
			timeZone: 'UTC',
			propertyTypes: { 'pipe > key': 'number', edge: 'text' },
		});
		if (!cfgRes.ok) throw new Error('Expected valid config');

		const sourceDoc = normalizeObsidianMetadata(
			{
				path: 'Lore/Ringbearers.md',
				basename: 'Ringbearers',
				parent: { path: 'Lore' },
				stat: { ctime: PINNED_MS, mtime: PINNED_MS, size: 512 },
			},
			{
				frontmatter: {
					'Frodo > Shire': 3,
					'Frodo > Mordor': 9,
					'Cost (USD)': 50,
					'A | B': 'pipe-literal',
					'Pipe > Key': 11,
					'a\\>b': 'gt-escaped',
					'\\ edge ': 'leading-space',
					'trailing\\': 'fallback-literal',
				},
			},
			cfgRes.config,
			[{ key: 'Frodo', contexts: ['Shire'], value: 99, source: 'rhizome', line: 12 }],
		);
		const match = projectVaultQueryMatch(sourceDoc);

		const res = await renderRhizomeTemplate(
			[
				'{% query lore %}{% endquery %}',
				'{%- frontmatter query.lore[0] -%}',
				'shire={{ this.(Frodo > Shire) }}|mordor={{ this.(Frodo > Mordor) }}|cost={{ this.properties["Cost (USD)"] }}|verbatim={{ this.properties["Pipe > Key"] }}',
			].join('\n'),
			{
				runQueries: async () => ({ lore: [match] }),
				runtimeContext: {
					trigger: 'newNote',
					referenceTimeMs: PINNED_MS,
					timeZone: 'UTC',
					resolvedConfig: cfgRes.config,
				},
			},
		);

		expect(res.ok).toBe(true);
		expect(res.markdown.trim()).toBe('shire=3|mordor=9|cost=50|verbatim=11');
		expect(res.frontmatter).toEqual({
			'Frodo > Shire': 3,
			'Frodo > Mordor': 9,
			'Cost (USD)': 50,
			'A | B': 'pipe-literal',
			'Pipe > Key': 11,
			'a\\>b': 'gt-escaped',
			'\\ edge': 'leading-space',
			'trailing\\': 'fallback-literal',
		});

		const reNormalized = normalizeObsidianMetadata(
			{
				path: 'Lore/Cloned.md',
				basename: 'Cloned',
				parent: { path: 'Lore' },
				stat: { ctime: PINNED_MS, mtime: PINNED_MS, size: 256 },
			},
			{ frontmatter: res.frontmatter },
			cfgRes.config,
		);
		const origFmOccs = sourceDoc.propertyOccurrences
			.filter((o) => o.source === 'frontmatter')
			.map((o) => ({
				key: o.key,
				rawKey: o.rawKey,
				contexts: o.contexts,
				rawValue: o.rawValue,
			}));
		const clonedFmOccs = reNormalized.propertyOccurrences.map((o) => ({
			key: o.key,
			rawKey: o.rawKey,
			contexts: o.contexts,
			rawValue: o.rawValue,
		}));
		expect(clonedFmOccs).toEqual(origFmOccs);
	});

	it('extracts strictly frontmatter provenance from structural VaultQueryMatch shapes (locations, flat *Locations, and NULL_MATCH_PROTO empty host)', async () => {
		const nestedLocationsNote = {
			file: { path: 'Mock/Nested.md', basename: 'Nested' },
			properties: {
				owner: ['Alice', 'BobInline'],
				inlineOnly: 'drop',
				RhizomeDoNotIndex: true,
				RhizomeCommand: 'create',
			},
			tags: ['fm-tag', 'inline-tag'],
			aliases: ['FM Alias', 'Inline Alias'],
			cssclasses: ['card compact', 'compact'],
			locations: {
				aliases: [
					{ alias: 'FM Alias', source: 'frontmatter', origin: 'Mock/Nested.md' },
					{ alias: 'Inline Alias', source: 'rhizome', origin: 'Mock/Nested.md' },
				],
				tags: [
					{ tag: '#fm-tag', source: 'frontmatter', origin: 'Mock/Nested.md' },
					{ tag: 'inline-tag', source: 'inline', origin: 'Mock/Nested.md' },
				],
				properties: [
					{
						property: 'owner',
						contexts: [],
						tags: [],
						value: 'Alice',
						source: 'frontmatter',
						origin: 'Mock/Nested.md',
					},
					{
						property: 'Frodo',
						contexts: ['Shire'],
						tags: [],
						value: 4,
						source: 'frontmatter',
						origin: 'Mock/Nested.md',
					},
					{
						property: 'owner',
						contexts: [],
						tags: [],
						value: 'BobInline',
						source: 'rhizome',
						origin: 'Mock/Nested.md',
					},
					{
						property: 'RhizomeDoNotIndex',
						contexts: [],
						tags: [],
						value: true,
						source: 'frontmatter',
						origin: 'Mock/Nested.md',
					},
					{
						property: 'RhizomeCommand',
						contexts: [],
						tags: [],
						value: 'create',
						source: 'frontmatter',
						origin: 'Mock/Nested.md',
					},
				],
			},
		};

		const flatLocationsNote = {
			file: { path: 'Mock/Flat.md', basename: 'Flat' },
			properties: { stage: 'seed', inlineNote: 'skip' },
			aliasLocations: [
				{ alias: 'Flat Alias', source: 'frontmatter', origin: 'Mock/Flat.md' },
			],
			tagLocations: [
				{ tag: '#flat-fm', source: 'frontmatter', origin: 'Mock/Flat.md' },
				{ tag: 'flat-inline', source: 'dataview', origin: 'Mock/Flat.md' },
			],
			propertyLocations: [
				{ property: 'stage', contexts: [], value: 'seed', source: 'frontmatter' },
				{ property: 'inlineNote', contexts: [], value: 'skip', source: 'dataview' },
			],
		};

		const nestedRes = await renderRhizomeTemplate(
			'{% query q %}{% endquery %}{%- frontmatter query.q[0] -%}',
			{
				runQueries: async () => ({ q: [nestedLocationsNote] }),
				runtimeContext: { trigger: 'newNote', timeZone: 'UTC' },
			},
		);
		expect(nestedRes.ok).toBe(true);
		expect(nestedRes.frontmatter).toEqual({
			aliases: ['FM Alias'],
			tags: ['fm-tag'],
			cssclasses: ['card', 'compact'],
			owner: 'Alice',
			'Frodo > Shire': 4,
		});

		const flatRes = await renderRhizomeTemplate(
			'{% query q %}{% endquery %}{%- frontmatter query.q[0] -%}',
			{
				runQueries: async () => ({ q: [flatLocationsNote] }),
				runtimeContext: { trigger: 'newNote', timeZone: 'UTC' },
			},
		);
		expect(flatRes.ok).toBe(true);
		expect(flatRes.frontmatter).toEqual({
			aliases: ['Flat Alias'],
			tags: ['flat-fm'],
			stage: 'seed',
		});

		// Empty NULL_MATCH_PROTO host (e.g. missing pinned `from "<path>"` note) writes zero spurious fields
		const nullHostRes = await renderRhizomeTemplate('{%- frontmatter this -%}', {
			runQueries: async () => ({}),
			resolveHost: async () => null,
			fromPath: 'Missing/Host.md',
			runtimeContext: {
				trigger: 'newNote',
				hostPinned: true,
				timeZone: 'UTC',
			},
		});
		expect(nullHostRes.ok).toBe(true);
		expect(nullHostRes.frontmatter).toEqual({});

		// Unbacked NULL_MATCH_PROTO mock host stub falls back to filtered `properties` + `cssclasses`
		const mockHostRes = await renderRhizomeTemplate('{%- frontmatter this -%}', {
			runQueries: async () => ({}),
			resolveHost: async () => ({
				file: { path: 'Notes/Host.md', basename: 'Host' },
				tags: ['host-tag'],
				cssclasses: ['host-css'],
				properties: {
					state: 'host-state',
					RhizomeDoNotIndex: true,
					RhizomeCommand: 'insert',
				},
			}),
			fromPath: 'Notes/Host.md',
			runtimeContext: {
				trigger: 'newNote',
				hostPinned: true,
				timeZone: 'UTC',
			},
		});
		expect(mockHostRes.ok).toBe(true);
		expect(mockHostRes.frontmatter).toEqual({
			cssclasses: ['host-css'],
			state: 'host-state',
		});

		// Plain record carrying `RhizomeDoNotIndex` / `RhizomeCommand` still omits reserved internal flags
		const plainRecRes = await renderRhizomeTemplate(
			'{% query q %}{% endquery %}{%- frontmatter query.q[0].extra -%}',
			{
				runQueries: async () => ({
					q: [
						{
							extra: {
								role: 'editor',
								RhizomeDoNotIndex: true,
								RhizomeCommand: 'create',
							},
						},
					],
				}),
				runtimeContext: { trigger: 'newNote', timeZone: 'UTC' },
			},
		);
		expect(plainRecRes.ok).toBe(true);
		expect(plainRecRes.frontmatter).toEqual({ role: 'editor' });
	});

	it('clones frontmatter cleanly from | content enriched VaultQueryMatch clones and @template without leaking transient fields or RhizomeDoNotIndex/RhizomeCommand', async () => {
		const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
		if (!cfgRes.ok) throw new Error('Expected valid config');

		const sceneDoc = normalizeObsidianMetadata(
			{
				path: 'Scenes/Opening.md',
				basename: 'Opening',
				parent: { path: 'Scenes' },
				stat: { ctime: PINNED_MS, mtime: PINNED_MS, size: 120 },
			},
			{
				frontmatter: {
					pov: 'Sam',
					tags: ['#chapter'],
					RhizomeDoNotIndex: false,
				},
				tags: [{ tag: '#prose-only' }],
			},
			cfgRes.config,
			[{ key: 'beat', value: 'escape', source: 'rhizome', line: 5 }],
		);
		const sceneMatch = projectVaultQueryMatch(sceneDoc);

		const tplDoc = normalizeObsidianMetadata(
			{
				path: 'Rhizome/templates/SceneTpl.md',
				basename: 'SceneTpl',
				parent: { path: 'Rhizome/templates' },
				stat: { ctime: PINNED_MS, mtime: PINNED_MS, size: 80 },
			},
			{
				frontmatter: {
					templateKind: 'scene',
					RhizomeDoNotIndex: true,
					RhizomeCommand: 'create',
				},
			},
			cfgRes.config,
			[{ key: 'tplInline', value: 'hidden', source: 'rhizome', line: 4 }],
		);
		const tplProjected = projectVaultQueryMatch(tplDoc);
		const templateMeta = Object.assign(
			Object.create(NULL_MATCH_PROTO) as Record<string, unknown>,
			{
				file: tplProjected.file,
				aliases: tplProjected.aliases,
				tags: tplProjected.tags,
				cssclasses: tplProjected.cssclasses,
				headings: tplProjected.headings,
				links: tplProjected.links,
				embeds: tplProjected.embeds,
				blocks: tplProjected.blocks,
				tasks: tplProjected.tasks,
				properties: tplProjected.properties,
				backlinks: tplProjected.backlinks,
				folders: Object.freeze({
					notebookNavigator: '',
					obsidianFiles: '',
					activeNote: '',
					default: '',
				}),
			},
		) as unknown as TemplateMetadataObject;
		registerMatchDocument(templateMeta, tplDoc);
		Object.freeze(templateMeta);

		const contentPort: ContentPort = {
			readNoteContent: (p) =>
				p === 'Scenes/Opening.md'
					? '---\npov: Sam\n---\n\nDawn broke over the hills.'
					: null,
			resolveMarkdownLink: () => null,
		};

		const res = await renderRhizomeTemplate(
			[
				'{% query scenes %}{% endquery %}',
				'{% assign (query.scenes[0] | content: "*" as bodyText) as enriched %}',
				'{%- frontmatter @template, enriched -%}',
				'{{ enriched.bodyText }}',
			].join('\n'),
			{
				runQueries: async () => ({ scenes: [sceneMatch] }),
				runtimeContext: {
					trigger: 'newNote',
					isReactive: false,
					referenceTimeMs: PINNED_MS,
					timeZone: 'UTC',
					template: templateMeta,
					contentPort,
				},
			},
		);

		expect(res.ok).toBe(true);
		expect(res.markdown.trim()).toBe('Dawn broke over the hills.');
		expect(res.frontmatter).toEqual({
			templateKind: 'scene',
			pov: 'Sam',
			tags: ['chapter'],
		});
		expect(res.frontmatter?.['bodyText']).toBeUndefined();
		expect(res.frontmatter?.['prose']).toBeUndefined();
		expect(res.frontmatter?.['folders']).toBeUndefined();
		expect(res.frontmatter?.['◊Rhizome']).toBeUndefined();
	});

	it('rejects out-of-bounds static and dynamic numeric subscripts with INVALID_FRONTMATTER_TAG_ARGS and honors left-to-right note vs. field precedence', async () => {
		for (const tpl of [
			'{% query seeds %}#none{% endquery %}{% frontmatter query.seeds[0] %}',
			'{% query seeds %}#none{% endquery %}{% assign 0 as idx %}{% frontmatter query.seeds[idx] %}',
			'{% query seeds %}#none{% endquery %}{% for i in (0..1) %}{% frontmatter query.seeds[i] %}{% endfor %}',
		]) {
			const emptyIdxRes = await renderRhizomeTemplate(tpl, {
				runQueries: async () => ({ seeds: [] }),
				runtimeContext: { trigger: 'newNote', timeZone: 'UTC' },
			});
			expect(emptyIdxRes.ok, `Expected '${tpl}' to fail`).toBe(false);
			expect(emptyIdxRes.diagnostics[0]?.code).toBe('INVALID_FRONTMATTER_TAG_ARGS');
			expect(emptyIdxRes.frontmatter).toBeUndefined();
		}

		const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
		if (!cfgRes.ok) throw new Error('Expected valid config');
		const doc = normalizeObsidianMetadata(
			{
				path: 'Seeds/Note.md',
				basename: 'Note',
				parent: { path: 'Seeds' },
				stat: { ctime: PINNED_MS, mtime: PINNED_MS, size: 64 },
			},
			{ frontmatter: { status: 'from-note', priority: 2 } },
			cfgRes.config,
		);
		const note = projectVaultQueryMatch(doc);

		// Dynamic string property key subscript continues to resolve its implicit leaf
		const dynPropRes = await renderRhizomeTemplate(
			'{% query s %}{% endquery %}{% assign "status" as col %}{%- frontmatter query.s[0].properties[col] -%}',
			{
				runQueries: async () => ({ s: [note] }),
				runtimeContext: { trigger: 'newNote', timeZone: 'UTC' },
			},
		);
		expect(dynPropRes.ok).toBe(true);
		expect(dynPropRes.frontmatter).toEqual({ status: 'from-note' });

		const noteWinsRes = await renderRhizomeTemplate(
			'{% query s %}{% endquery %}{%- frontmatter "draft" as status, query.s[0] -%}',
			{
				runQueries: async () => ({ s: [note] }),
				runtimeContext: { trigger: 'newNote', timeZone: 'UTC' },
			},
		);
		expect(noteWinsRes.ok).toBe(true);
		expect(noteWinsRes.frontmatter).toEqual({ status: 'from-note', priority: 2 });

		const fieldWinsRes = await renderRhizomeTemplate(
			'{% query s %}{% endquery %}{%- frontmatter query.s[0], "final" as status -%}',
			{
				runQueries: async () => ({ s: [note] }),
				runtimeContext: { trigger: 'newNote', timeZone: 'UTC' },
			},
		);
		expect(fieldWinsRes.ok).toBe(true);
		expect(fieldWinsRes.frontmatter).toEqual({ status: 'final', priority: 2 });
	});
});
