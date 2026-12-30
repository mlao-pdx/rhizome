import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { hasRhizomeDoNotIndexFlag, parseRhizomeCommandFrontmatter } from '../../src/core/search';
import {
	type ActiveRegisteredTemplateCommand,
	hasDoNotIndexFrontmatterText,
	migrateTemplateCommandIdsOnRename,
	planTemplateCommandReconciliation,
	scanFrontmatterRhizomeCommandText,
} from '../../src/core/templates';
import { assertProperty } from '../support/assertProperty';

const FOLDER_CFG = { rhizomeFolder: 'Rhizome', configDir: '.obsidian' } as const;

const doNotIndexKeyArb = fc
	.tuple(
		fc.constantFrom('RhizomeDoNotIndex', 'rhizome-do-not-index'),
		fc.array(fc.boolean(), { minLength: 20, maxLength: 20 }),
	)
	.map(([base, flips]) =>
		[...base]
			.map((ch, idx) => (flips[idx % flips.length] ? ch.toUpperCase() : ch.toLowerCase()))
			.join(''),
	);

const commandKeyArb = fc
	.tuple(
		fc.constantFrom('RhizomeCommand', 'rhizome-command'),
		fc.array(fc.boolean(), { minLength: 16, maxLength: 16 }),
	)
	.map(([base, flips]) =>
		[...base]
			.map((ch, idx) => (flips[idx % flips.length] ? ch.toUpperCase() : ch.toLowerCase()))
			.join(''),
	);

describe('Chunk 5.6d property invariants (I005)', () => {
	it('P56d-1: hasRhizomeDoNotIndexFlag and hasDoNotIndexFrontmatterText agree across case, hyphenation, quoting, and line endings', async () => {
		await assertProperty(
			'5.6d/p1__do-not-index-parity',
			fc.property(
				doNotIndexKeyArb,
				fc.constantFrom(
					{ yaml: 'true', parsed: true, expected: true },
					{ yaml: 'TRUE', parsed: true, expected: true },
					{ yaml: '"True"', parsed: 'True', expected: true },
					{ yaml: "'true'", parsed: 'true', expected: true },
					{ yaml: 'false', parsed: false, expected: false },
					{ yaml: '"false"', parsed: 'false', expected: false },
					{ yaml: '0', parsed: 0, expected: false },
				),
				fc.constantFrom('', '"', "'"),
				fc.constantFrom('\n', '\r\n', '\r'),
				fc.boolean(),
				fc.constantFrom('---', '...'),
				(key, valSpec, keyQuote, eol, withBom, closer) => {
					const fmKeyLine = `${keyQuote}${key}${keyQuote}: ${valSpec.yaml}`;
					const rawDoc = [
						`${withBom ? '\uFEFF' : ''}---`,
						fmKeyLine,
						closer,
						'RhizomeDoNotIndex: true',
					].join(eol);
					expect(hasRhizomeDoNotIndexFlag({ [key]: valSpec.parsed })).toBe(
						valSpec.expected,
					);
					expect(hasDoNotIndexFrontmatterText(rawDoc)).toBe(valSpec.expected);
				},
			),
		);
	});

	it('P56d-2: scanFrontmatterRhizomeCommandText slices exact UTF-16 tokens, deduplicates create -> insert, and quick-fix replacements round-trip to valid modes', async () => {
		const tokenEntryArb = fc.constantFrom(
			{ text: 'create', parsed: 'create' },
			{ text: 'CREATE', parsed: 'CREATE' },
			{ text: '"insert"', parsed: 'insert' },
			{ text: "'Insert'", parsed: 'Insert' },
			{ text: 'creat', parsed: 'creat' },
			{ text: '"insret"', parsed: 'insret' },
			{ text: "'crate'", parsed: 'crate' },
			{ text: 'bogus_mode', parsed: 'bogus_mode' },
		);

		await assertProperty(
			'5.6d/p2__rhizome-command-scan-and-quickfix-roundtrip',
			fc.property(
				commandKeyArb,
				fc.array(tokenEntryArb, { minLength: 1, maxLength: 4 }),
				fc.constantFrom('scalar_or_flow', 'block'),
				(key, items, style) => {
					const useScalar = style === 'scalar_or_flow' && items.length === 1;
					const fmBody = useScalar
						? `${key}: ${items[0]!.text}`
						: style === 'scalar_or_flow'
							? `${key}: [${items.map((i) => i.text).join(', ')}]`
							: `${key}:\n${items.map((i) => `  - ${i.text}`).join('\n')}`;
					const rawDoc = `---\n${fmBody}\n---\n\`\`\`rhizome\nHello\n\`\`\``;
					const parsedRecord = parseRhizomeCommandFrontmatter({
						[key]: useScalar ? items[0]!.parsed : items.map((i) => i.parsed),
					});
					const scanned = scanFrontmatterRhizomeCommandText(rawDoc);
					expect(scanned).not.toBeNull();
					expect(scanned!.modes).toEqual(parsedRecord.modes);
					expect(scanned!.hasInvalidValue).toBe(
						parsedRecord.invalidEntries.length > 0 || parsedRecord.modes.length === 0,
					);
					expect(scanned!.tokens).toHaveLength(items.length);

					for (const tok of scanned!.tokens) {
						expect(rawDoc.slice(tok.from, tok.to)).toBe(tok.rawToken);
						if (tok.suggestedMode !== null) {
							const replacement =
								tok.quoteChar !== null
									? `${tok.quoteChar}${tok.suggestedMode}${tok.quoteChar}`
									: tok.suggestedMode;
							const patched =
								rawDoc.slice(0, tok.from) + replacement + rawDoc.slice(tok.to);
							const rescanned = scanFrontmatterRhizomeCommandText(patched);
							expect(rescanned?.modes).toContain(tok.suggestedMode);
						}
					}
				},
			),
		);
	});

	it('P56d-3: TemplateCommandRegistrar reconciliation is idempotent, collision-free, and preserves command IDs across chained renames while pruning moved-out/deleted templates', async () => {
		const tplNames = ['Daily', 'Weekly', 'Meetings/Sync', 'Sprint/Retro', 'Archive/Note'];
		const tplEntryArb = fc.subarray(tplNames, { minLength: 1, maxLength: 5 }).chain((names) =>
			fc.tuple(
				...names.map((name) =>
					fc.record({
						displayPath: fc.constant(name),
						modes: fc.constantFrom<readonly string[]>(
							['create'],
							['insert'],
							['insert', 'create'],
						),
						optedOut: fc.boolean(),
					}),
				),
			),
		);

		await assertProperty(
			'5.6d/p3__template-command-reconcile-and-rename-invariants',
			fc.property(tplEntryArb, (templates) => {
				const files = templates.map((t) => ({
					filePath: `Rhizome/templates/${t.displayPath}.md`,
					frontmatter: {
						RhizomeCommand: t.modes,
						...(t.optedOut ? { RhizomeDoNotIndex: true } : {}),
					},
				}));

				const first = planTemplateCommandReconciliation({
					files,
					currentCommandIds: {},
					activeRegisteredById: new Map(),
					folderConfig: FOLDER_CFG,
					pruneMissingFiles: true,
				});

				// All minted IDs are unique 8-char [a-z0-9]
				const idValues = Object.values(first.nextCommandIds);
				expect(new Set(idValues).size).toBe(idValues.length);
				for (const id of idValues) {
					expect(id).toMatch(/^[a-z0-9]{8}$/);
				}

				// Second pass on identical state is strictly idempotent
				const activeMap = new Map<string, ActiveRegisteredTemplateCommand>(
					first.desiredCommands.map((c) => [
						c.id,
						{ name: c.name, filePath: c.filePath, mode: c.mode },
					]),
				);
				const second = planTemplateCommandReconciliation({
					files,
					currentCommandIds: first.nextCommandIds,
					activeRegisteredById: activeMap,
					folderConfig: FOLDER_CFG,
					pruneMissingFiles: true,
				});
				expect(second.idsChanged).toBe(false);
				expect(second.addedOrUpdated).toEqual([]);
				expect(second.removedCommandIds).toEqual([]);

				// Renaming a registered template inside templates/ preserves its exact command ID
				const activeTpl = templates.find((t) => !t.optedOut);
				if (activeTpl) {
					const origStableId = first.nextCommandIds[activeTpl.displayPath]!;
					expect(origStableId).toBeDefined();
					const oldFilePath = `Rhizome/templates/${activeTpl.displayPath}.md`;
					const newFilePath = 'Rhizome/templates/RenamedFolder/Relocated.md';
					const migrated = migrateTemplateCommandIdsOnRename(
						first.nextCommandIds,
						oldFilePath,
						newFilePath,
						FOLDER_CFG,
					);
					expect(migrated.nextCommandIds['RenamedFolder/Relocated']).toBe(origStableId);
					expect(migrated.nextCommandIds[activeTpl.displayPath]).toBeUndefined();

					// Moving outside templates/ prunes the ID
					const movedOut = migrateTemplateCommandIdsOnRename(
						migrated.nextCommandIds,
						newFilePath,
						'Outside/Relocated.md',
						FOLDER_CFG,
					);
					expect(movedOut.nextCommandIds['RenamedFolder/Relocated']).toBeUndefined();
				}
			}),
		);
	});
});
