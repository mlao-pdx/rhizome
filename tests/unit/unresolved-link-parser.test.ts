import { describe, expect, it } from 'vitest';
import {
	classifyInternalLinkTarget,
	classifyUnresolvedLinkTemplateBlocks,
	extractInternalLinkAtOffset,
	isParsedBlockCreateBlock,
	parseRhizomeTemplatePass1,
	renderRhizomeTemplate,
	TargetPathClaimRegistry,
} from '../../src/core/templates';

describe('unresolved-link-parser', () => {
	describe('extractInternalLinkAtOffset — wiki-links and Markdown links', () => {
		it('extracts bare, path-qualified, aliased, table-escaped, subpath, and dotted wiki-links', () => {
			const bare = 'See [[Bare Note]] here.';
			const bareHit = extractInternalLinkAtOffset(bare, bare.indexOf('Bare'));
			expect(bareHit).toMatchObject({
				syntax: 'wikilink',
				rawText: '[[Bare Note]]',
				target: {
					kind: 'note',
					linkpath: 'Bare Note',
					resolvedLinkpath: 'Bare Note',
					subpath: '',
					rawLinktext: 'Bare Note',
					isPathQualified: false,
					hasInvalidTraversal: false,
				},
			});
			// Boundary offsets: start of `[[` and end of `]]`
			expect(extractInternalLinkAtOffset(bare, bare.indexOf('[['))?.target.linkpath).toBe(
				'Bare Note',
			);
			expect(extractInternalLinkAtOffset(bare, bare.indexOf(']]') + 2)?.target.linkpath).toBe(
				'Bare Note',
			);
			expect(extractInternalLinkAtOffset(bare, bare.indexOf(']]') + 3)).toBeNull();

			const aliased = 'Check [[Projects/2026/Note#Section 1|Custom Alias]] now.';
			const aliasedHit = extractInternalLinkAtOffset(aliased, aliased.indexOf('Custom'));
			expect(aliasedHit?.target).toEqual({
				kind: 'note',
				linkpath: 'Projects/2026/Note',
				resolvedLinkpath: 'Projects/2026/Note',
				subpath: '#Section 1',
				rawLinktext: 'Projects/2026/Note#Section 1',
				isPathQualified: true,
				hasInvalidTraversal: false,
			});

			const tableRow = '| [[Dir/Table Note\\|Row Label]] | Value |';
			const tableHit = extractInternalLinkAtOffset(tableRow, tableRow.indexOf('Row'));
			expect(tableHit?.target.linkpath).toBe('Dir/Table Note');

			const blockRef = 'Ref [[Notes/Idea#^abc123]]';
			const blockHit = extractInternalLinkAtOffset(blockRef, blockRef.indexOf('^abc'));
			expect(blockHit?.target).toMatchObject({
				linkpath: 'Notes/Idea',
				subpath: '#^abc123',
				isPathQualified: true,
			});

			const dotted = 'Plan [[v1.0 Roadmap]] and [[2026.12.16]]';
			expect(
				extractInternalLinkAtOffset(dotted, dotted.indexOf('v1.0'))?.target.linkpath,
			).toBe('v1.0 Roadmap');
			expect(
				extractInternalLinkAtOffset(dotted, dotted.indexOf('2026'))?.target.linkpath,
			).toBe('2026.12.16');
		});

		it('extracts percent-encoded, angle-bracketed, titled, code-labeled, and relative Markdown links', () => {
			const encoded = 'Open [Spec](Dir/My%20Note.md#Sec%202 "Spec Title") next.';
			const hit = extractInternalLinkAtOffset(encoded, encoded.indexOf('Spec]'));
			expect(hit?.syntax).toBe('markdown');
			expect(hit?.target).toEqual({
				kind: 'note',
				linkpath: 'Dir/My Note.md',
				resolvedLinkpath: 'Dir/My Note.md',
				subpath: '#Sec 2',
				rawLinktext: 'Dir/My Note.md#Sec 2',
				isPathQualified: true,
				hasInvalidTraversal: false,
			});

			const angled = 'Read [Guide](<Areas/Deep Folder/Guide Note.md>)';
			expect(
				extractInternalLinkAtOffset(angled, angled.indexOf('Guide]'))?.target
					.resolvedLinkpath,
			).toBe('Areas/Deep Folder/Guide Note.md');

			const codeLabel = 'Call [`runQuery()`](Docs/RunQuery.md) directly.';
			expect(
				extractInternalLinkAtOffset(codeLabel, codeLabel.indexOf('runQuery'))?.target
					.resolvedLinkpath,
			).toBe('Docs/RunQuery.md');

			const relSame = 'Sibling [Next](./Next%20Step.md) and [Parent](../Parent.md)';
			expect(
				extractInternalLinkAtOffset(
					relSame,
					relSame.indexOf('Next]'),
					'Projects/Alpha/Index.md',
				)?.target,
			).toMatchObject({
				resolvedLinkpath: 'Projects/Alpha/Next Step.md',
				isPathQualified: true,
				hasInvalidTraversal: false,
			});
			expect(
				extractInternalLinkAtOffset(
					relSame,
					relSame.indexOf('Parent]'),
					'Projects/Alpha/Index.md',
				)?.target,
			).toMatchObject({
				resolvedLinkpath: 'Projects/Parent.md',
				isPathQualified: true,
				hasInvalidTraversal: false,
			});

			const escapedRoot = 'Bad [Escape](../../Outside.md)';
			expect(
				extractInternalLinkAtOffset(
					escapedRoot,
					escapedRoot.indexOf('Escape]'),
					'Projects/Index.md',
				)?.target,
			).toMatchObject({
				isPathQualified: true,
				hasInvalidTraversal: true,
			});
		});

		it('excludes embeds, escaped brackets, external URLs, same-note subpaths, and non-Markdown extensions', () => {
			const wikiEmbed = '![[Embedded Note]]';
			expect(extractInternalLinkAtOffset(wikiEmbed, 4)).toBeNull();

			const mdEmbed = '![Diagram](Docs/Diagram.md)';
			expect(extractInternalLinkAtOffset(mdEmbed, 4)).toBeNull();

			const escaped = '\\[[Escaped Wiki]] and \\[Escaped Md](Note.md)';
			expect(
				extractInternalLinkAtOffset(escaped, escaped.indexOf('Escaped Wiki')),
			).toBeNull();
			expect(extractInternalLinkAtOffset(escaped, escaped.indexOf('Escaped Md'))).toBeNull();

			const external =
				'[Web](https://example.com/a.md) [Mail](mailto:a@b.c) [Obs](obsidian://open) [Proto](//cdn.example.com)';
			for (const token of ['Web', 'Mail', 'Obs', 'Proto']) {
				expect(extractInternalLinkAtOffset(external, external.indexOf(token))).toBeNull();
			}

			const sameNote = 'Jump [[#Overview]] or [[#^blk1]] or [Top](#overview)';
			expect(extractInternalLinkAtOffset(sameNote, sameNote.indexOf('#Overview'))).toBeNull();
			expect(extractInternalLinkAtOffset(sameNote, sameNote.indexOf('#^blk1'))).toBeNull();
			expect(extractInternalLinkAtOffset(sameNote, sameNote.indexOf('Top'))).toBeNull();

			const attachments = [
				'[[Board.canvas]]',
				'[[Table.base]]',
				'[[Paper.pdf]]',
				'[[Image.png]]',
				'[[Photo.jpeg]]',
				'[[Clip.mp3]]',
				'[[Video.mp4]]',
				'[[Data.csv]]',
				'[Sheet](Data/Export.xlsx)',
			];
			for (const sample of attachments) {
				expect(extractInternalLinkAtOffset(sample, 3)).toBeNull();
			}

			// `.excalidraw.md` ends with `.md` and remains a valid Markdown note target
			const excalidrawMd = '[[Sketch.excalidraw.md]]';
			expect(extractInternalLinkAtOffset(excalidrawMd, 4)?.target.linkpath).toBe(
				'Sketch.excalidraw.md',
			);
		});

		it('ignores links inside YAML frontmatter, fenced/indented code, %%...%% comments, <!--...--> comments, and inline code', () => {
			const doc = [
				'---',
				'related: "[[FrontmatterLink]]"',
				'---',
				'Inline code `[[InlineCodeLink]]` and ``[MdCode](Code.md)``.',
				'Obsidian %% [[InlineCommentLink]] %% comment.',
				'%%',
				'[[BlockCommentLink]]',
				'%%',
				'<!-- [[HtmlCommentLink]] -->',
				'```markdown',
				'[[FencedLink]]',
				'```',
				'',
				'    [[IndentedCodeLink]]',
				'',
				'Real [[ValidBodyLink]]!',
			].join('\n');

			for (const ignored of [
				'FrontmatterLink',
				'InlineCodeLink',
				'MdCode',
				'InlineCommentLink',
				'BlockCommentLink',
				'HtmlCommentLink',
				'FencedLink',
				'IndentedCodeLink',
			]) {
				expect(extractInternalLinkAtOffset(doc, doc.indexOf(ignored))).toBeNull();
			}
			expect(
				extractInternalLinkAtOffset(doc, doc.indexOf('ValidBodyLink'))?.target.linkpath,
			).toBe('ValidBodyLink');
		});
	});

	describe('classifyInternalLinkTarget & classifyUnresolvedLinkTemplateBlocks', () => {
		it('classifies external, subpath, extension, and note targets cleanly', () => {
			expect(classifyInternalLinkTarget('   ')).toEqual({ kind: 'empty' });
			expect(classifyInternalLinkTarget('#Section')).toEqual({
				kind: 'sameNoteSubpath',
				subpath: '#Section',
			});
			expect(classifyInternalLinkTarget('https://obsidian.md')).toEqual({
				kind: 'externalUri',
			});
			expect(classifyInternalLinkTarget('Assets/Chart.svg')).toEqual({
				kind: 'nonMarkdownExtension',
				extension: 'svg',
			});
			expect(classifyInternalLinkTarget('/RootNote')).toMatchObject({
				kind: 'note',
				resolvedLinkpath: 'RootNote',
				isPathQualified: true,
			});
		});

		it('accepts only 0-Create + >=1-Insert or 1-Create + 0-Insert block compositions', () => {
			expect(classifyUnresolvedLinkTemplateBlocks([])).toEqual({
				eligible: false,
				reason: 'noBlocks',
				createBlockCount: 0,
				insertBlockCount: 0,
			});
			expect(classifyUnresolvedLinkTemplateBlocks([true])).toEqual({
				eligible: true,
				kind: 'singleCreateBlock',
				createBlockCount: 1,
				insertBlockCount: 0,
			});
			expect(classifyUnresolvedLinkTemplateBlocks([false])).toEqual({
				eligible: true,
				kind: 'concatenatedInsertBlocks',
				createBlockCount: 0,
				insertBlockCount: 1,
			});
			expect(classifyUnresolvedLinkTemplateBlocks([false, false])).toEqual({
				eligible: true,
				kind: 'concatenatedInsertBlocks',
				createBlockCount: 0,
				insertBlockCount: 2,
			});
			expect(classifyUnresolvedLinkTemplateBlocks([true, true])).toEqual({
				eligible: false,
				reason: 'multipleCreateBlocks',
				createBlockCount: 2,
				insertBlockCount: 0,
			});
			expect(classifyUnresolvedLinkTemplateBlocks([true, false])).toEqual({
				eligible: false,
				reason: 'mixedBlocks',
				createBlockCount: 1,
				insertBlockCount: 1,
			});
		});
	});

	describe('lockTargetPath Pass-2 no-op on TargetTag', () => {
		it('treats {% target %} as a Pass-2 no-op while preserving Pass-1 classification and syntax checks', async () => {
			const source = [
				'{%- target "Other/IgnoredPath", mode: "if_missing" -%}',
				'{%- frontmatter "active" as status -%}',
				'Path={{ this.file.path }}|Target={{ @target }}|Status={{ this.properties.status }}',
			].join('\n');

			const parsed = parseRhizomeTemplatePass1(source);
			expect(isParsedBlockCreateBlock(parsed, source)).toBe(true);

			let claimCalls = 0;
			const registry = new TargetPathClaimRegistry(() => {
				claimCalls++;
				return ['Projects/Linked Note.md'];
			});

			const res = await renderRhizomeTemplate(source, {
				runQueries: async () => ({}),
				runtimeContext: {
					trigger: 'newNote',
					isReactive: false,
					renderBudget: 'interactive',
					initialTargetPath: 'Projects/Linked Note.md',
					lockTargetPath: true,
					claimRegistry: registry,
				},
			});

			expect(res.ok).toBe(true);
			expect(claimCalls).toBe(0);
			expect(res.targetReached).toBe(true);
			expect(res.targetSkipped).toBe(false);
			expect(res.targetPath).toBe('Projects/Linked Note.md');
			expect(res.markdown).toBe(
				'Path=Projects/Linked Note.md|Target=Projects/Linked Note.md|Status=active',
			);

			// Pass-1 syntax errors on {% target %} are still caught
			const broken = await renderRhizomeTemplate('{% target %}', {
				runQueries: async () => ({}),
				runtimeContext: {
					trigger: 'newNote',
					isReactive: false,
					initialTargetPath: 'Projects/Linked Note.md',
					lockTargetPath: true,
				},
			});
			expect(broken.ok).toBe(false);
			expect(broken.diagnostics[0]?.code).toBe('INVALID_TARGET_PATH_ARGS');
		});
	});
});
