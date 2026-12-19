import { Temporal } from '@js-temporal/polyfill';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { computeCodeBlockSentinelHash } from '../../src/adapters/render-sentinel-store';
import {
	createVaultLiquidFs,
	formatMomentDate,
	isDatePreset,
	parseRhizomeTemplatePass1,
	parseRhizomeTemplatePass1Async,
	renderParsedRhizomeTemplate,
	renderRhizomeTemplate,
	resolveTemplateFolders,
} from '../../src/core/templates';
import { assertProperty } from '../support/assertProperty';

const RESERVED_NAMES = new Set([
	'this',
	'query',
	'explain',
	'cutoff',
	'as',
	'asc',
	'desc',
	'true',
	'false',
	'nil',
	'null',
	'empty',
	'blank',
	'not',
	'and',
	'or',
	'contains',
	'__proto__',
	'prototype',
	'constructor',
]);

const validQueryNameArb = fc
	.stringMatching(/^[a-zA-Z_][a-zA-Z0-9_]{0,12}$/)
	.filter((name) => !RESERVED_NAMES.has(name.toLowerCase()));

const validExecutableQueryBodyArb = fc.constantFrom(
	'',
	'#work',
	'#task',
	'.status == "open"',
	'file.parent contains "notes"',
	'file.basename contains "readme"',
	'#alpha or #beta',
);

describe('LiquidJS Template Engine & {% query %} Property Invariants', () => {
	it('Single-Pass Batching & Zero-Scan Short-Circuit Invariant: N >= 1 valid queries call runQueries once; N = 0 or parse/compile errors call runQueries 0 times', async () => {
		const querySpecArb = fc.record({
			name: validQueryNameArb,
			query: validExecutableQueryBodyArb,
		});
		const uniqueQueriesArb = fc.uniqueArray(querySpecArb, {
			selector: (item) => item.name,
			minLength: 0,
			maxLength: 5,
		});

		await assertProperty(
			'templates/engine__single-pass-batching-and-zero-scan-short-circuit',
			fc.asyncProperty(uniqueQueriesArb, async (specs) => {
				let runQueriesCalls = 0;
				let capturedBatch: Readonly<Record<string, string>> = {};

				const template = specs
					.map(
						(s) =>
							`{% query ${s.name} %}${s.query}{% endquery %}\n{{ query.${s.name}.size }}`,
					)
					.join('\n');

				const res = await renderRhizomeTemplate(template, {
					runQueries: async (batch) => {
						runQueriesCalls++;
						capturedBatch = batch;
						const out: Record<string, unknown[]> = {};
						for (const s of specs) {
							out[s.name] = [{ id: s.name }];
						}
						return out;
					},
				});

				expect(res.ok).toBe(true);
				expect(res.diagnostics).toEqual([]);
				expect(res.queries).toHaveLength(specs.length);

				if (specs.length === 0) {
					expect(runQueriesCalls).toBe(0);
				} else {
					expect(runQueriesCalls).toBe(1);
					expect(Object.keys(capturedBatch).sort()).toEqual(
						specs.map((s) => s.name).sort(),
					);
				}
			}),
		);
	});

	it('Unified Error vs. Sample Fallback Contract Invariant: production short-circuits with ok: false on failed queries while rhizome-sample binds failed queries to []', async () => {
		const queryEntryArb = fc.record({
			name: validQueryNameArb,
			query: validExecutableQueryBodyArb,
			status: fc.constantFrom<'matches' | 'empty' | 'failed'>('matches', 'empty', 'failed'),
		});
		const uniqueEntriesArb = fc.uniqueArray(queryEntryArb, {
			selector: (e) => e.name,
			minLength: 1,
			maxLength: 4,
		});

		await assertProperty(
			'templates/engine__unified-error-and-sample-fallback-contract',
			fc.asyncProperty(uniqueEntriesArb, async (entries) => {
				const template = entries
					.map(
						(e) =>
							`{% query ${e.name} %}${e.status === 'failed' ? '[unclosed' : e.query}{% endquery %}\nCOUNT_${e.name}={{ query.${e.name}.size | default: -1 }}`,
					)
					.concat([
						'HOST={{ this.file.basename }}',
						'HIDDEN_HOST={{ query["◊host"] | default: "NONE" }}',
						'RANGE={{ @yesterday..@tomorrow }}',
						'CMP={% if @today in @thisyear and @yesterday < @today and @tomorrow > @today %}OK{% endif %}',
					])
					.join('\n');

				const payload: Record<string, unknown[]> = {
					'◊host': [{ file: { basename: 'HostDoc' } }],
				};
				for (const e of entries) {
					if (e.status === 'matches') {
						payload[e.name] = [{ file: { basename: 'A' } }];
					} else if (e.status === 'empty') {
						payload[e.name] = [];
					}
				}

				const anyFailed = entries.some((e) => e.status === 'failed');
				const runtimeContext = {
					referenceTimeMs: Date.UTC(2026, 9, 31, 8, 33, 0, 0),
					timeZone: 'UTC',
				};

				const prodRes = await renderRhizomeTemplate(template, {
					runQueries: async () => payload,
					runtimeContext,
				});

				if (anyFailed) {
					expect(prodRes.ok).toBe(false);
					expect(prodRes.markdown).toContain('> [!danger] Query Error:');
					expect(prodRes.markdown).not.toContain('HOST=HostDoc');
				} else {
					expect(prodRes.ok).toBe(true);
					expect(prodRes.markdown).toContain('HOST=HostDoc');
					expect(prodRes.markdown).toContain('HIDDEN_HOST=NONE');
					expect(prodRes.markdown).toContain('RANGE=2026-10-30..2026-11-01');
					expect(prodRes.markdown).toContain('CMP=OK');
				}

				const parsed = parseRhizomeTemplatePass1(template);
				const sampleRes = await renderParsedRhizomeTemplate(
					template,
					parsed,
					payload,
					runtimeContext,
					undefined,
					{ allowFailedQueries: true },
				);
				expect(sampleRes.ok).toBe(true);
				for (const e of entries) {
					const expectedCount = e.status === 'matches' ? 1 : 0;
					expect(sampleRes.markdown).toContain(`COUNT_${e.name}=${expectedCount}`);
				}
			}),
		);
	});

	it('Totality & Duplicate-Name Rejection Invariant: renderRhizomeTemplate never throws on arbitrary fuzz inputs and rejects duplicate query names with 0 vault scans', async () => {
		const fragmentArb = fc.constantFrom(
			'{% query a %}',
			'{% query a explain %}',
			'{% query a, cutoff: 5 %}',
			'{% query a, cutoff:0 %}',
			'{% query cutoff %}',
			'{% query a, cutoff: -1 %}',
			'{% query %}',
			'{% query 123bad %}',
			'{% endquery %}',
			'{% endquery extra %}',
			'{% rhizome\n  echo 1 + 2\n%}',
			"{% rhizome\n  comment\n    don't (\n  endcomment\n-%}",
			'{% comment %}',
			'{% comment-%}',
			'{% endcomment %}',
			'{%-endcomment-%}',
			'{% comment %} a {% comment %} b {% endcomment %} c {% endcomment %}',
			'{% raw-%}{{ this }}{%-endraw-%}',
			'{% # comment %}',
			'{{ query.a.size }}',
			'{{ @query.a.size }}',
			'{% for x in ["a", "b"] %}{{ x }}{{ @loop.index }}{% endfor %}',
			'{% if unclosed %}',
			'{{ unclosed',
			'tag:work [status: active]',
			'\n',
		);
		const fuzzTemplateArb = fc.oneof(
			fc.string({ maxLength: 100 }),
			fc.array(fragmentArb, { minLength: 1, maxLength: 12 }).map((arr) => arr.join(' ')),
		);

		await assertProperty(
			'templates/engine__fuzz-totality-and-duplicate-name-rejection',
			fc.asyncProperty(
				fuzzTemplateArb,
				validQueryNameArb,
				validExecutableQueryBodyArb,
				validExecutableQueryBodyArb,
				async (fuzzInput, dupName, q1, q2) => {
					const fuzzRes = await renderRhizomeTemplate(fuzzInput, {
						runQueries: async () => ({}),
					});
					expect(typeof fuzzRes.ok).toBe('boolean');
					expect(typeof fuzzRes.markdown).toBe('string');
					if (!fuzzRes.ok) {
						expect(fuzzRes.diagnostics.length).toBeGreaterThan(0);
						expect(fuzzRes.markdown).toContain('[!danger]');
					}

					let dupScans = 0;
					const dupTemplate = `{% query ${dupName} %}${q1}{% endquery %}\n{% query ${dupName} %}${q2}{% endquery %}`;
					const dupRes = await renderRhizomeTemplate(dupTemplate, {
						runQueries: async () => {
							dupScans++;
							return {};
						},
					});
					expect(dupRes.ok).toBe(false);
					expect(dupScans).toBe(0);
					expect(dupRes.diagnostics.some((d) => d.code === 'DUPLICATE_QUERY_NAME')).toBe(
						true,
					);
				},
			),
		);
	});

	it('Vault FS Sandbox Containment Invariant: createVaultLiquidFs never invokes readTemplateFile for paths outside configured folders, dot-directories, or Rhizome/logs', async () => {
		const pathCandidateArb = fc.oneof(
			fc.string({ maxLength: 60 }),
			fc.constantFrom(
				'../secret.md',
				'../../etc/passwd',
				'/etc/passwd',
				'C:\\Windows\\win.ini',
				'https://example.com/a.md',
				'file:///etc/passwd',
				'.config-dir/plugins/rhizome/data.json',
				'Rhizome/logs/123.md',
				'Rhizome/partials/../logs/123.md',
				'Rhizome/partials/valid-card',
				'sub/item.md',
			),
		);

		const folderConfigArb = fc.record({
			rhizomeFolder: fc.oneof(
				fc.constant(undefined),
				fc.constant('Rhizome'),
				fc.constant('◊Rhizome'),
				fc.constant(''),
				fc.constant('/'),
				fc.constant('../bad'),
				fc.constant('.config-dir/rhizome'),
				fc.constant('mock-config/rhizome'),
				fc.constant('Custom/Rhizome'),
			),
		});

		await assertProperty(
			'templates/vault-fs__sandbox-containment-invariant',
			fc.asyncProperty(
				folderConfigArb,
				pathCandidateArb,
				async (rawFolders, candidateFile) => {
					const resolved = resolveTemplateFolders({
						...(rawFolders.rhizomeFolder !== undefined
							? { rhizomeFolder: rawFolders.rhizomeFolder }
							: {}),
						configDir: 'mock-config',
					});

					const allowedPrefixes = [
						`${resolved.templatesFolder}/`,
						`${resolved.partialsFolder}/`,
						`${resolved.layoutsFolder}/`,
					];

					const requestedPaths: string[] = [];
					const fs = createVaultLiquidFs(resolved, async (vaultPath) => {
						requestedPaths.push(vaultPath);
						return '```rhizome\nok\n```';
					});

					const resolvedPath = fs.resolve(resolved.partialsFolder, candidateFile, '.md');
					const isContained =
						fs.contains?.(resolved.partialsFolder, resolvedPath) ?? false;
					const exists = await fs.exists(resolvedPath);

					if (!isContained) {
						expect(exists).toBe(false);
					}
					for (const p of requestedPaths) {
						expect(allowedPrefixes.some((prefix) => p.startsWith(prefix))).toBe(true);
						expect(p.split('/').some((seg) => seg.startsWith('.'))).toBe(false);
						expect(p.startsWith('mock-config')).toBe(false);
						expect(p.startsWith(resolved.logsFolder)).toBe(false);
					}
				},
			),
		);
	});

	it('Moment & Preset Date Filter Invariant: Moment tokens, tz: option, and localized presets render deterministically across timestamps and locales', async () => {
		const epochMsArb = fc.integer({
			min: Date.UTC(1900, 0, 1, 0, 0, 0, 0),
			max: Date.UTC(2100, 11, 31, 23, 59, 59, 999),
		});

		const momentTokenArb = fc.constantFrom(
			'YYYY',
			'YY',
			'MM',
			'MMM',
			'MMMM',
			'DD',
			'D',
			'ddd',
			'dddd',
			'HH',
			'mm',
			'ss',
			'Z',
			'[literal]',
		);
		const presetArb = fc.constantFrom('iso', 'short', 'medium', 'long', 'full');
		const localeArb = fc.constantFrom('en', 'fr', 'de');
		const tzArb = fc.constantFrom('UTC', 'America/New_York', '+05:30');

		await assertProperty(
			'templates/date-filter__moment-and-strftime-dual-flavor-equivalence',
			fc.asyncProperty(
				epochMsArb,
				fc.array(momentTokenArb, { minLength: 1, maxLength: 6 }),
				presetArb,
				localeArb,
				tzArb,
				async (ms, tokens, preset, locale, tz) => {
					expect(isDatePreset(preset)).toBe(true);
					const momentFmt = tokens.join(' ');
					const zdt =
						Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO('UTC');
					const isoDate = `${String(zdt.year).padStart(4, '0')}-${String(zdt.month).padStart(2, '0')}-${String(zdt.day).padStart(2, '0')}`;
					expect(formatMomentDate(ms, 'YYYY-MM-DD', 'UTC', 'UTC', locale)).toBe(isoDate);

					const res = await renderRhizomeTemplate(
						`M={{ this.file.created | date: ${JSON.stringify(momentFmt)}, tz: ${JSON.stringify(tz)} }}\nP={{ this.file.created | date: ${JSON.stringify(preset)}, tz: ${JSON.stringify(tz)} }}`,
						{
							runQueries: async () => ({
								'◊host': [{ file: { created: ms }, properties: {} }],
							}),
							runtimeContext: {
								sourcePath: 'Host.md',
								referenceTimeMs: ms,
								timeZone: 'UTC',
								language: locale,
							},
						},
					);
					expect(res.ok).toBe(true);
					const expectedM = formatMomentDate(ms, momentFmt, tz, 'UTC', locale);
					const expectedP = formatMomentDate(ms, preset, tz, 'UTC', locale);
					expect(res.markdown).toBe(`M=${expectedM}\nP=${expectedP}`);
				},
			),
		);
	});

	it('Cutoff Truncation, Immutability & Callout Quote Integrity Invariant: Pass 2 slices above active cutoff without mutating input arrays and keeps callout blockquotes intact on arbitrary sourcePath strings', async () => {
		const queryCutoffSpecArb = fc.record({
			name: validQueryNameArb,
			cutoffOpt: fc.oneof(
				fc.constant<number | null>(null),
				fc.constant(0),
				fc.integer({ min: 1, max: 15 }),
			),
			compactColon: fc.boolean(),
			matchCount: fc.integer({ min: 0, max: 25 }),
		});
		const uniqueSpecsArb = fc.uniqueArray(queryCutoffSpecArb, {
			selector: (s) => s.name,
			minLength: 1,
			maxLength: 4,
		});
		const arbitrarySourcePathArb = fc.oneof(
			fc.constant<string | undefined>(undefined),
			fc.constant(''),
			fc.constant('Notes/Clean.md'),
			fc.string({ maxLength: 40 }),
		);

		await assertProperty(
			'templates/engine__cutoff-truncation-immutability-and-callout-integrity',
			fc.asyncProperty(uniqueSpecsArb, arbitrarySourcePathArb, async (specs, sourcePath) => {
				const templateBody = specs
					.map((s) => {
						const cutoffArg =
							s.cutoffOpt === null
								? ''
								: s.compactColon
									? `cutoff:${s.cutoffOpt}`
									: `cutoff: ${s.cutoffOpt}`;
						const headerArgs =
							cutoffArg.length > 0 ? `${s.name}, ${cutoffArg}` : s.name;
						return `{% query ${headerArgs} %}#tag{% endquery %}\nSIZE_${s.name}={{ query.${s.name}.size }}`;
					})
					.join('\n');
				const template = `BODY_START\n${templateBody}`;

				const inputArrays = new Map<string, unknown[]>();
				const rawPayload: Record<string, unknown[]> = {};
				for (const s of specs) {
					const arr = Array.from({ length: s.matchCount }, (_, idx) => ({ idx }));
					inputArrays.set(s.name, arr);
					rawPayload[s.name] = arr;
				}

				const res = await renderRhizomeTemplate(template, {
					runQueries: async () => rawPayload,
					...(sourcePath !== undefined ? { runtimeContext: { sourcePath } } : {}),
				});

				expect(res.ok).toBe(true);
				let anyWarn = false;
				for (const s of specs) {
					expect(inputArrays.get(s.name)).toHaveLength(s.matchCount);
					const effectiveCutoff = s.cutoffOpt === null ? 5_000 : s.cutoffOpt;
					const expectedSize =
						effectiveCutoff === 0
							? s.matchCount
							: Math.min(s.matchCount, effectiveCutoff);
					expect(res.markdown).toContain(`SIZE_${s.name}=${expectedSize}`);

					const shouldWarn = effectiveCutoff > 0 && s.matchCount > effectiveCutoff;
					if (shouldWarn) {
						anyWarn = true;
						expect(res.markdown).toContain(
							`> [!warning]- Query \`${s.name}\` ${s.matchCount} matches; cut-off at ${effectiveCutoff}`,
						);
					} else {
						expect(res.markdown).not.toContain(`Query \`${s.name}\``);
					}
				}

				const bodyMarkerIdx = res.markdown.indexOf('BODY_START\n');
				expect(bodyMarkerIdx).toBeGreaterThanOrEqual(0);
				if (anyWarn) {
					expect(res.markdown.startsWith('> [!warning]-')).toBe(true);
					const calloutsPrefix = res.markdown.slice(0, bodyMarkerIdx);
					expect(calloutsPrefix.endsWith('\n\n')).toBe(true);
					const trimmedPrefix = calloutsPrefix.slice(0, -2);
					for (const block of trimmedPrefix.split('\n\n')) {
						for (const line of block.split('\n')) {
							expect(line.startsWith('>')).toBe(true);
						}
					}
				} else {
					expect(bodyMarkerIdx).toBe(0);
				}
			}),
		);
	});

	it('Partial & Layout Single-Block Prose Isolation & Line-Offset Invariant: arbitrary surrounding YAML frontmatter, prose, and non-Rhizome fences never leak into rendered output, never alter sentinel hashes, and shift .md line numbers by bodyStartLine - 1', async () => {
		const safeWordArb = fc.stringMatching(/^[A-Za-z][A-Za-z0-9 _-]{0,18}$/);
		const flavorArb = fc.constantFrom('rhizome', 'rhizome-sample');
		const fenceOptArb = fc.constantFrom(
			'',
			' active',
			' closed',
			' from "Notes/SimHost.md"',
			' from "Notes/SimHost.md" closed',
		);
		const prefixSpecArb = fc.record({
			hasFrontmatter: fc.boolean(),
			fmTitle: safeWordArb,
			proseLines: fc.array(safeWordArb, { minLength: 0, maxLength: 4 }),
			hasExampleFence: fc.boolean(),
			exampleBody: safeWordArb,
			flavor: flavorArb,
			fenceOpt: fenceOptArb,
			trailingProse: fc.array(safeWordArb, { minLength: 0, maxLength: 3 }),
		});

		const buildPartialMarkdown = (
			spec: {
				hasFrontmatter: boolean;
				fmTitle: string;
				proseLines: string[];
				hasExampleFence: boolean;
				exampleBody: string;
				flavor: string;
				fenceOpt: string;
				trailingProse: string[];
			},
			innerLines: string[],
		): { markdown: string; expectedBodyStartLine: number } => {
			const prefix: string[] = [];
			if (spec.hasFrontmatter) {
				prefix.push('---', `title: ${spec.fmTitle}`, '---');
			}
			for (const p of spec.proseLines) {
				prefix.push(`Prose: ${p}`);
			}
			if (spec.hasExampleFence) {
				prefix.push('```liquid', `{{ "${spec.exampleBody}" }}`, '```');
			}
			prefix.push(`\`\`\`${spec.flavor}${spec.fenceOpt}`);
			const expectedBodyStartLine = prefix.length + 1;
			const full = [
				...prefix,
				...innerLines,
				'```',
				...spec.trailingProse.map((t) => `Footer: ${t}`),
			];
			return { markdown: full.join('\n'), expectedBodyStartLine };
		};

		await assertProperty(
			'templates/partial-layout-block__prose-isolation-and-line-offset-invariant',
			fc.asyncProperty(
				prefixSpecArb,
				prefixSpecArb,
				safeWordArb,
				fc.integer({ min: 0, max: 3 }),
				async (specA, specB, payloadVal, innerPadLines) => {
					const pad = Array.from({ length: innerPadLines }, (_, i) => `{% # pad ${i} %}`);
					const validInner = [
						...pad,
						'{% query q, cutoff: 1 %}#item{% endquery %}',
						'OUT={{ v }}:{{ query.q.size }}',
					];
					const builtA = buildPartialMarkdown(specA, validInner);
					const builtB = buildPartialMarkdown(specB, validInner);

					const caller = `{% render "card", v: ${JSON.stringify(payloadVal)} %}`;
					const parsedA = await parseRhizomeTemplatePass1Async(
						caller,
						undefined,
						async (p) => (p === 'Rhizome/partials/card.md' ? builtA.markdown : null),
					);
					const parsedB = await parseRhizomeTemplatePass1Async(
						caller,
						undefined,
						async (p) => (p === 'Rhizome/partials/card.md' ? builtB.markdown : null),
					);

					expect(parsedA.env.fileLineOffsets.get('Rhizome/partials/card.md')).toBe(
						builtA.expectedBodyStartLine - 1,
					);
					expect(
						computeCodeBlockSentinelHash('Host.md', caller, parsedA.env.fileSources),
					).toBe(
						computeCodeBlockSentinelHash('Host.md', caller, parsedB.env.fileSources),
					);

					const res = await renderRhizomeTemplate(caller, {
						runQueries: async () => ({ q: [1, 2] }),
						readTemplateFile: async (p) =>
							p === 'Rhizome/partials/card.md' ? builtA.markdown : null,
					});
					expect(res.ok).toBe(true);
					const expectedQueryMdLine = builtA.expectedBodyStartLine + innerPadLines;
					expect(res.markdown).toContain(
						`> Defined in [[Rhizome/partials/card.md]] (line ${expectedQueryMdLine}).`,
					);
					expect(res.markdown.trimEnd().endsWith(`OUT=${payloadVal}:1`)).toBe(true);

					// Runtime error on line after query reports exact 1-based .md line number
					const errInner = [...pad, '{{ @2026-10-05..@2026-10-01 }}'];
					const builtErr = buildPartialMarkdown(specA, errInner);
					const errRes = await renderRhizomeTemplate('{% render "card" %}', {
						runQueries: async () => ({}),
						readTemplateFile: async (p) =>
							p === 'Rhizome/partials/card.md' ? builtErr.markdown : null,
					});
					expect(errRes.ok).toBe(false);
					expect(errRes.markdown).toContain(
						`(in 'Rhizome/partials/card.md', line ${builtErr.expectedBodyStartLine + innerPadLines}, column 4)`,
					);
				},
			),
		);
	});
});
