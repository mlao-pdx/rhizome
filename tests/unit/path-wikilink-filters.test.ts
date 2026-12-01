import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { initEngineConfig, normalizeObsidianMetadata } from '../../src/core/search';
import {
	basenameFilter,
	evaluateInlineRhizomeExpression,
	extensionFilter,
	parentFilter,
	pathFilter,
	projectVaultQueryMatch,
	renderRhizomeTemplate,
	segmentsFilter,
	subpathFilter,
} from '../../src/core/templates';
import { assertProperty } from '../support/assertProperty';

function buildSampleMatch() {
	const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
	if (!cfgRes.ok) throw new Error('Expected valid config');

	const doc = normalizeObsidianMetadata(
		{
			path: 'Archive/2026/Q4 Report.md',
			basename: 'Q4 Report',
			parent: { path: 'Archive/2026' },
			stat: { ctime: 1_700_000_000_000, mtime: 1_700_000_060_000, size: 512 },
		},
		{
			frontmatter: { title: 'Quarterly Review' },
			headings: [
				{
					heading: 'Summary',
					level: 1,
					position: {
						start: { line: 4, col: 0, offset: 40 },
						end: { line: 4, col: 9, offset: 49 },
					},
				},
			],
			links: [
				{
					link: 'Team/Alice#Bio',
					original: '[[Team/Alice#Bio|Alice Lead]]',
					displayText: 'Alice Lead',
					position: {
						start: { line: 5, col: 0, offset: 50 },
						end: { line: 5, col: 29, offset: 79 },
					},
				},
				{
					link: 'Team/Bob#Role',
					original: '[[Team/Bob#Role]]',
					displayText: 'Team/Bob > Role',
					position: {
						start: { line: 6, col: 0, offset: 80 },
						end: { line: 6, col: 17, offset: 97 },
					},
				},
				{
					link: 'MissingDoc#Intro',
					original: '[[MissingDoc#Intro]]',
					displayText: 'MissingDoc > Intro',
					position: {
						start: { line: 7, col: 0, offset: 98 },
						end: { line: 7, col: 20, offset: 118 },
					},
				},
				{
					link: '^summary-block',
					original: '[[^summary-block]]',
					displayText: '^summary-block',
					position: {
						start: { line: 8, col: 0, offset: 119 },
						end: { line: 8, col: 18, offset: 137 },
					},
				},
			],
		},
		cfgRes.config,
		[],
		(raw) =>
			raw === 'Team/Alice' ? 'People/Alice.md' : raw === 'Team/Bob' ? 'People/Bob.md' : null,
	);

	return projectVaultQueryMatch(doc, [
		{ path: 'Hubs/Index.md', count: 2, origin: 'Hubs/Index.md' },
	]);
}

describe('Path decomposition filters & | wikilink', () => {
	it('decomposes strings, VaultQueryMatch, NormalizedLink, BacklinkRef, origin items, and arrays', async () => {
		const match = buildSampleMatch();
		// Confirm real Obsidian unaliased link with #Heading keeps label === null even when displayText === 'Team/Bob > Role'
		expect(match.links[0]?.label).toBe('Alice Lead');
		expect(match.links[1]?.label).toBeNull();
		expect(match.links[2]?.path).toBeNull();
		expect(match.links[2]?.target).toBe('MissingDoc#Intro');

		const source = [
			'{% query notes %}{% endquery %}',
			'{% assign n = @query.notes[0] %}',
			'note_path={{ n | path }}|note_sub={{ n | subpath }}|note_parent={{ n | parent }}|note_base={{ n | basename }}|note_ext={{ n | extension }}|note_segs={{ n | segments | json }}',
			'str_all={{ "a/b.v1/c.md#Heading" | path }}|{{ "a/b.v1/c.md#Heading" | subpath }}|{{ "a/b.v1/c.md#Heading" | parent }}|{{ "a/b.v1/c.md#Heading" | basename }}|{{ "a/b.v1/c.md#Heading" | extension }}|{{ "a/b.v1/c.md#Heading" | segments | json }}',
			'root_str={{ "Root.md" | parent }}|{{ "a/b" | extension }}|{{ "" | segments | json }}',
			'links_paths={{ n.links | path | json }}',
			'links_subs={{ n.links | subpath | json }}',
			'self_blk={{ n.links[3] | extension }}|{{ n.links[3] | basename }}|{{ n.links[3] | segments | json }}',
			'origin_parts={{ n.headings[0] | path }}|{{ n.headings[0] | subpath }}|{{ n.headings[0] | basename }}',
		].join('\n');

		const res = await renderRhizomeTemplate(source, {
			runQueries: async () => ({ notes: [match] }),
		});
		expect(res.ok).toBe(true);
		expect(res.markdown).toContain(
			'note_path=Archive/2026/Q4 Report.md|note_sub=|note_parent=Archive/2026|note_base=Q4 Report|note_ext=md|note_segs=["Archive","2026","Q4 Report.md"]',
		);
		expect(res.markdown).toContain(
			'str_all=a/b.v1/c.md|#Heading|a/b.v1|c|md|["a","b.v1","c.md"]',
		);
		expect(res.markdown).toContain('root_str=||[]');
		expect(res.markdown).toContain(
			'links_paths=["People/Alice.md","People/Bob.md",null,"Archive/2026/Q4 Report.md"]',
		);
		expect(res.markdown).toContain('links_subs=["#Bio","#Role","#Intro","^summary-block"]');
		expect(res.markdown).toContain('self_blk=md|Q4 Report|["Archive","2026","Q4 Report.md"]');
		expect(res.markdown).toContain('origin_parts=Archive/2026/Q4 Report.md|#Summary|Q4 Report');
	});

	it('constructs wikilinks and embeds across strings, notes, links, origins, custom labels, subpaths, and Markdown tables', async () => {
		const match = buildSampleMatch();
		const source = [
			'{% query notes %}{% endquery %}',
			'{% assign n = @query.notes[0] %}',
			'w_str={{ "Folder/Note.md#H" | wikilink }}',
			'w_simple={{ "Simple.md" | wikilink }}',
			'w_bare={{ "MissingNote" | wikilink }}',
			'w_note={{ n | wikilink }}',
			'w_note_custom={{ n | wikilink: properties.title, subpath: "Overview" }}',
			'w_embed={{ "Assets/Arch.png" | wikilink: "400", embed: true }}',
			'w_links={{ n.links | wikilink | join: " ; " }}',
			'w_origin={{ n.headings[0].origin | wikilink }}',
			'w_backlink={{ n.backlinks[0] | wikilink }}',
			'{{ @query.notes | table: (@item | wikilink) as Note }}',
		].join('\n');

		const res = await renderRhizomeTemplate(source, {
			runQueries: async () => ({ notes: [match] }),
		});
		expect(res.ok).toBe(true);
		expect(res.markdown).toContain('w_str=[[Folder/Note.md#H|Note]]');
		expect(res.markdown).toContain('w_simple=[[Simple.md|Simple]]');
		expect(res.markdown).toContain('w_bare=[[MissingNote]]');
		expect(res.markdown).toContain('w_note=[[Archive/2026/Q4 Report.md|Q4 Report]]');
		expect(res.markdown).toContain(
			'w_note_custom=[[Archive/2026/Q4 Report.md#Overview|Quarterly Review]]',
		);
		expect(res.markdown).toContain('w_embed=![[Assets/Arch.png|400]]');
		expect(res.markdown).toContain(
			'w_links=[[People/Alice.md#Bio|Alice Lead]] ; [[People/Bob.md#Role|Bob]] ; [[MissingDoc#Intro|MissingDoc]] ; [[Archive/2026/Q4 Report.md#^summary-block|Q4 Report]]',
		);
		expect(res.markdown).toContain('w_origin=[[Archive/2026/Q4 Report.md#Summary|Q4 Report]]');
		expect(res.markdown).toContain('w_backlink=[[Hubs/Index.md|Index]]');
		// Table escapes internal wikilink pipe as \|
		expect(res.markdown).toContain('| [[Archive/2026/Q4 Report.md\\|Q4 Report]] |');

		// Also works in inline ◊ expressions
		const inlineRes = evaluateInlineRhizomeExpression('@this | wikilink', match);
		expect(inlineRes.ok).toBe(true);
		if (inlineRes.ok) {
			expect(inlineRes.markdown).toBe('[[Archive/2026/Q4 Report.md|Q4 Report]]');
		}
	});

	it('rejects invalid Pass-1 arguments on zero-arg path filters and | wikilink', async () => {
		for (const bad of [
			'{{ "a/b.md" | basename: "extra" }}',
			'{{ "a/b.md" | path: foo: 1 }}',
			'{{ "a/b.md" | wikilink: "A", "B" }}',
			'{{ "a/b.md" | wikilink: unknown: true }}',
			'{{ "a/b.md" | wikilink: "A" as alias }}',
		]) {
			const res = await renderRhizomeTemplate(bad, { runQueries: async () => ({}) });
			expect(res.ok, `Expected '${bad}' to fail Pass-1 validation`).toBe(false);
		}
	});

	it('property: path/subpath and parent/basename/extension round-trip invariants hold across arbitrary vault paths', async () => {
		const segArb = fc
			.stringMatching(/^[A-Za-z0-9 _-]{1,12}$/)
			.filter((s) => s.trim().length > 0);
		const extArb = fc.constantFrom('', 'md', 'pdf', 'canvas', 'png');
		const subpathArb = fc.oneof(
			fc.constant(''),
			segArb.map((h) => `#${h}`),
			fc.stringMatching(/^[A-Za-z0-9-]{1,10}$/).map((id) => `#^${id}`),
		);

		await assertProperty(
			'templates/path-filters__round-trip-decomposition',
			fc.property(
				fc.array(segArb, { minLength: 0, maxLength: 4 }),
				segArb,
				extArb,
				subpathArb,
				(folderSegs, base, ext, sub) => {
					const leaf = ext.length > 0 ? `${base}.${ext}` : base;
					const fullPath =
						folderSegs.length > 0 ? `${folderSegs.join('/')}/${leaf}` : leaf;
					const fullTarget = `${fullPath}${sub}`;

					expect(pathFilter(fullTarget)).toBe(fullPath);
					expect(subpathFilter(fullTarget)).toBe(sub);
					expect(parentFilter(fullTarget)).toBe(folderSegs.join('/'));
					expect(basenameFilter(fullTarget)).toBe(base);
					expect(extensionFilter(fullTarget)).toBe(ext);
					expect(segmentsFilter(fullTarget)).toEqual([...folderSegs, leaf]);
				},
			),
		);
	});
});
