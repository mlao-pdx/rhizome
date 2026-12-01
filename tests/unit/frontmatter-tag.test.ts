import { describe, expect, it } from 'vitest';
import { initEngineConfig, normalizeObsidianMetadata } from '../../src/core/search';
import { projectVaultQueryMatch, renderRhizomeTemplate } from '../../src/core/templates';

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
			'{% query seeds %}tag:seed{% endquery %}',
			'{% assign title = "Kickoff" %}',
			'{% frontmatter (@query.seeds[0].properties | pick: author), title, (nil | default: "in-progress") as status, "Ada" as meta.owner, @today as created, (@today + 7d) as due, 42 as priority, true as active %}',
			'FM={{ @frontmatter | json }}',
			'PROPS={{ @this.properties | json }}',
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
			'◊Rhizome/layouts/base.md': [
				'{% frontmatter "layout-default" as status, "base" as meta.layer, "keep" as meta.shared %}',
				'{% block main %}{% endblock %}',
			].join('\n'),
			'◊Rhizome/partials/override.md':
				'{% frontmatter override_status as status, partial_tags as tags %}',
		};

		const source = [
			'{% layout "base" %}',
			'{% block main %}',
			'{% frontmatter ["#alpha", "#beta"] as tags, "child" as meta.layer %}',
			'{% render "override", override_status: "final-status", partial_tags: ["gamma"] %}',
			'status={{ @frontmatter.status }}|layer={{ @frontmatter.meta.layer }}|shared={{ @frontmatter.meta.shared }}|tags={{ @this.tags | join: "," }}',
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

	it('promotes tags, aliases, and cssclasses onto virtual @this in newNote mode while omitting them from @this.properties', async () => {
		const source = [
			'{% frontmatter ["#Work/Q4", "#urgent"] as tags, ["Alias One", "Alias Two"] as aliases, "wide-page" as cssclasses, "open" as state %}',
			'tags={{ @this.tags | join: "|" }};aliases={{ @this.aliases | join: "|" }};css={{ @this.cssclasses | join: "|" }};props={{ @this.properties | json }}',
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

	it('updates {{ @frontmatter }} while acting as a non-mutating noop on @this in atCursor and dynamicCodeblock modes', async () => {
		const hostMatch = {
			file: { path: 'Notes/Host.md', basename: 'Host' },
			tags: ['original-host-tag'],
			properties: { state: 'host-state' },
		};
		const source = [
			'{%- frontmatter "mutated" as state, "new-tag" as tags -%}',
			'{{ @trigger }}|fm={{ @frontmatter.state }}|this={{ @this.properties.state }}|tags={{ @this.tags | join: "," }}',
		].join('\n');

		for (const trigger of ['atCursor', 'dynamicCodeblock'] as const) {
			const res = await renderRhizomeTemplate(source, {
				runQueries: async () => ({}),
				resolveHost: async () => hostMatch,
				runtimeContext: {
					sourcePath: 'Notes/Host.md',
					trigger,
					referenceTimeMs: PINNED_MS,
					timeZone: 'UTC',
				},
			});
			expect(res.ok).toBe(true);
			expect(res.markdown).toBe(
				`${trigger}|fm=mutated|this=host-state|tags=original-host-tag`,
			);
			expect(res.frontmatter).toBeUndefined();
		}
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
					'◊Rhizome': { '001': 'Internal flag' },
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
		// whereas {% frontmatter @query.seeds[0] %} copies strictly frontmatter-sourced entries!
		expect(seedMatch.properties['owner']).toEqual(['Alice', 'BobInline']);
		expect(seedMatch.properties['inlineOnly']).toBe('excluded');

		const res = await renderRhizomeTemplate(
			'{% query seeds %}{% endquery %}{%- frontmatter @query.seeds[0] -%}done',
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
		expect(res.frontmatter?.['◊Rhizome']).toBeUndefined();
	});
});
