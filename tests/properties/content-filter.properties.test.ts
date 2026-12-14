import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { renderRhizomeTemplate, type ContentPort } from '../../src/core/templates';
import { assertProperty } from '../support/assertProperty';

function makeMapPort(files: Readonly<Record<string, string>>): ContentPort {
	return {
		readNoteContent(vaultPath: string): string | null {
			return Object.prototype.hasOwnProperty.call(files, vaultPath)
				? files[vaultPath]!
				: null;
		},
		resolveMarkdownLink(rawLinkpath: string) {
			const clean = rawLinkpath.trim();
			const withMd = clean.endsWith('.md') ? clean : `${clean}.md`;
			if (Object.prototype.hasOwnProperty.call(files, withMd)) {
				return { path: withMd };
			}
			return null;
		},
	};
}

const arbSafeAlphaNum = fc.stringMatching(/^[A-Za-z][A-Za-z0-9_-]{2,14}$/);

const arbProseParagraph = fc
	.array(fc.stringMatching(/^[A-Za-z0-9,.;!?]{1,12}$/), { minLength: 1, maxLength: 8 })
	.map((words) => words.join(' '));

describe('content-filter property suite', () => {
	it('content-filter__frontmatter-zero-leakage', () => {
		return assertProperty(
			'content-filter__frontmatter-zero-leakage',
			fc.asyncProperty(
				arbSafeAlphaNum,
				arbSafeAlphaNum,
				fc.array(arbProseParagraph, { minLength: 0, maxLength: 4 }),
				fc.boolean(),
				fc.constantFrom('---', '...'),
				async (fmKey, fmVal, bodyParas, withBom, closer) => {
					const secretToken = `FMSECRET_${fmVal}_END`;
					const rawNote = [
						`${withBom ? '\uFEFF' : ''}---`,
						`${fmKey}: "${secretToken}"`,
						closer,
						'',
						'# Heading One',
						'',
						...bodyParas,
					].join('\n');
					const port = makeMapPort({ 'Note.md': rawNote });
					const res = await renderRhizomeTemplate('{{ "Note.md" | content }}', {
						runQueries: async () => ({}),
						runtimeContext: {
							sourcePath: 'Host.md',
							isReactive: true,
							contentPort: port,
						},
					});
					expect(res.ok).toBe(true);
					expect(res.markdown).not.toContain(secretToken);
				},
			),
			{ numRuns: 150 },
		);
	});

	it('content-filter__regex-non-code-isolation', () => {
		return assertProperty(
			'content-filter__regex-non-code-isolation',
			fc.asyncProperty(
				arbSafeAlphaNum,
				arbProseParagraph,
				arbProseParagraph,
				async (tokenSuffix, leadProse, trailProse) => {
					const marker = `SCRUB_${tokenSuffix}`;
					const inlineCode = `\`const keepInline = "${marker}";\``;
					const fencedCode = `\`\`\`js\nconst keepFenced = "${marker}";\n\`\`\``;
					const rawNote = [
						`${leadProse} ${marker} ${inlineCode}`,
						'',
						fencedCode,
						'',
						`${marker} ${trailProse}`,
					].join('\n');
					const port = makeMapPort({ 'Code.md': rawNote });
					const res = await renderRhizomeTemplate(
						'{{ "Code.md" | content: exclude: [/SCRUB_[A-Za-z0-9_-]+/] }}',
						{
							runQueries: async () => ({}),
							runtimeContext: {
								sourcePath: 'Host.md',
								isReactive: true,
								contentPort: port,
							},
						},
					);
					expect(res.ok).toBe(true);
					expect(res.markdown).toContain(inlineCode);
					expect(res.markdown).toContain(fencedCode);
					const withoutCode = res.markdown
						.replace(inlineCode, '')
						.replace(fencedCode, '');
					expect(withoutCode).not.toContain(marker);
				},
			),
			{ numRuns: 150 },
		);
	});

	it('content-filter__blank-line-collapse-invariant', () => {
		const arbGap = fc
			.array(fc.constantFrom('', '   ', '\t\t', '%% dropped %%'), {
				minLength: 1,
				maxLength: 6,
			})
			.map((lines) => `\n${lines.join('\n')}\n`);

		return assertProperty(
			'content-filter__blank-line-collapse-invariant',
			fc.asyncProperty(
				fc.array(arbProseParagraph, { minLength: 1, maxLength: 6 }),
				arbGap,
				async (paras, gap) => {
					const rawNote = `\n\n${paras.join(gap)}\n   \n\n`;
					const port = makeMapPort({ 'Gaps.md': rawNote });
					const res = await renderRhizomeTemplate(
						'{{ "Gaps.md" | content: exclude: ["comments"] }}',
						{
							runQueries: async () => ({}),
							runtimeContext: {
								sourcePath: 'Host.md',
								isReactive: true,
								contentPort: port,
							},
						},
					);
					expect(res.ok).toBe(true);
					expect(res.markdown).not.toMatch(/\n{3,}/);
					expect(res.markdown).not.toMatch(/^\n|\n$/);
				},
			),
			{ numRuns: 150 },
		);
	});

	it('content-filter__pair-tilde-inner-prose-preservation', () => {
		return assertProperty(
			'content-filter__pair-tilde-inner-prose-preservation',
			fc.asyncProperty(
				arbSafeAlphaNum,
				arbProseParagraph,
				fc.constantFrom('"comments"', '"properties"', '"comments", "properties"'),
				async (propKey, innerProse, excludeRule) => {
					const rawNote = `Before %%~${propKey}::%%${innerProse}%%~%% After.`;
					const port = makeMapPort({ 'Pair.md': rawNote });
					const res = await renderRhizomeTemplate(
						`{{ "Pair.md" | content: exclude: [${excludeRule}] }}`,
						{
							runQueries: async () => ({}),
							runtimeContext: {
								sourcePath: 'Host.md',
								isReactive: true,
								contentPort: port,
							},
						},
					);
					expect(res.ok).toBe(true);
					expect(res.markdown).toBe(`Before ${innerProse} After.`);
					expect(res.markdown).not.toContain('%%');
				},
			),
			{ numRuns: 150 },
		);
	});

	it('content-filter__cyclic-transclusion-bounded-termination', () => {
		const nodeIds = ['N0', 'N1', 'N2', 'N3', 'N4', 'N5', 'N6'] as const;
		const arbAdj = fc.array(fc.subarray([...nodeIds], { minLength: 0, maxLength: 2 }), {
			minLength: nodeIds.length,
			maxLength: nodeIds.length,
		});

		return assertProperty(
			'content-filter__cyclic-transclusion-bounded-termination',
			fc.asyncProperty(arbAdj, async (adj) => {
				const files: Record<string, string> = {};
				for (let i = 0; i < nodeIds.length; i++) {
					const id = nodeIds[i]!;
					const embeds = (adj[i] ?? []).map((target) => `![[${target}]]`).join('\n\n');
					files[`${id}.md`] =
						embeds.length > 0 ? `Body_${id}\n\n${embeds}` : `Body_${id}`;
				}
				const port = makeMapPort(files);
				const res = await renderRhizomeTemplate('{{ "N0.md" | content }}', {
					runQueries: async () => ({}),
					runtimeContext: {
						sourcePath: 'Host.md',
						isReactive: true,
						contentPort: port,
					},
				});
				expect(res.ok).toBe(true);
				expect(res.markdown).toContain('Body_N0');
				expect(res.markdown).not.toMatch(/\n{3,}/);
			}),
			{ numRuns: 120 },
		);
	});

	it('content-filter__adversarial-inline-delimiters-linear-termination', () => {
		const arbToken = fc.constantFrom(
			'[',
			'![',
			'[[',
			'![[',
			']',
			']]',
			'](',
			'(',
			')',
			'\\\\',
			'\\[',
			'\\]',
			'\\(',
			'\\)',
			' #tag',
			' #123',
			'[^1]',
			'[^unclosed',
			'^[inline]',
			'^[unclosed',
			'word',
			' ',
			'\n',
		);
		const arbExcludeSubset = fc.subarray(
			['embeds', 'links', 'tags', 'footnotes', 'blockids'] as const,
			{ minLength: 1, maxLength: 5 },
		);

		return assertProperty(
			'content-filter__adversarial-inline-delimiters-linear-termination',
			fc.asyncProperty(
				fc.array(arbToken, { minLength: 1, maxLength: 80 }),
				arbExcludeSubset,
				async (tokens, rules) => {
					const rawNote = tokens.join('');
					const port = makeMapPort({ 'Fuzz.md': rawNote });
					const ruleList = rules.map((r) => `"${r}"`).join(', ');
					const res = await renderRhizomeTemplate(
						`{{ "Fuzz.md" | content: transclude: false, exclude: [${ruleList}] }}`,
						{
							runQueries: async () => ({}),
							runtimeContext: {
								sourcePath: 'Host.md',
								isReactive: true,
								contentPort: port,
							},
						},
					);
					expect(res.ok).toBe(true);
				},
			),
			{ numRuns: 200 },
		);
	});
});
