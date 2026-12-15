import { isValidPropertyType } from '@core/search/types';
import { invokeBddEditorSettings, invokeBddVault } from '../bdd-harness';
import {
	dataTableToRecords,
	Given,
	type PickleDocString,
	type PickleTable,
	When,
} from '../gherkin-bridge';

function formatYamlScalar(raw: string): string {
	const trimmed = raw.trim();
	if (
		trimmed === 'true' ||
		trimmed === 'false' ||
		trimmed === 'null' ||
		/^-?\d+(?:\.\d+)?$/.test(trimmed) ||
		(trimmed.startsWith('[') && trimmed.endsWith(']'))
	) {
		return trimmed;
	}
	return JSON.stringify(raw);
}

function buildMarkdownFromRow(row: Readonly<Record<string, string>>): {
	readonly path: string;
	readonly content: string;
} {
	const notePath = row.path?.trim() ?? '';
	if (notePath.length === 0) {
		throw new Error('Notes DataTable requires a non-empty "path" column on every row.');
	}
	const body = row.body ?? '';
	const fmLines: string[] = [];
	for (const [key, value] of Object.entries(row)) {
		if (key === 'path' || key === 'body' || value.trim().length === 0) {
			continue;
		}
		fmLines.push(`${key}: ${formatYamlScalar(value)}`);
	}
	const content =
		fmLines.length > 0
			? `---\n${fmLines.join('\n')}\n---\n\n${body}\n`
			: body.endsWith('\n')
				? body
				: `${body}\n`;
	return { path: notePath, content };
}

function parseFrontmatterScalar(raw: string): unknown {
	if (raw === 'true') return true;
	if (raw === 'false') return false;
	if (raw === 'null') return null;
	return raw;
}

function ensureMdSuffix(name: string): string {
	return name.toLowerCase().endsWith('.md') ? name : `${name}.md`;
}

Given('a folder {string} exists', async (_world, folderPath: string) => {
	await invokeBddVault({ action: 'seedFolders', folders: [folderPath] });
});

Given('a note {string} with content:', async (_world, notePath: string, doc: PickleDocString) => {
	await invokeBddVault({
		action: 'seedNotes',
		notes: [{ path: notePath, content: doc.content }],
	});
});

Given('the following notes exist:', async (_world, table: PickleTable) => {
	const notes = dataTableToRecords(table).map(buildMarkdownFromRow);
	await invokeBddVault({ action: 'seedNotes', notes });
});

Given(
	'a partial {string} in {string} with content:',
	async (_world, partialName: string, rootFolder: string, doc: PickleDocString) => {
		const cleanRoot = rootFolder.replace(/\/+$/g, '');
		await invokeBddVault({
			action: 'seedNotes',
			notes: [
				{
					path: `${cleanRoot}/partials/${ensureMdSuffix(partialName)}`,
					content: doc.content,
				},
			],
		});
	},
);

Given(
	'a layout {string} in {string} with content:',
	async (_world, layoutName: string, rootFolder: string, doc: PickleDocString) => {
		const cleanRoot = rootFolder.replace(/\/+$/g, '');
		await invokeBddVault({
			action: 'seedNotes',
			notes: [
				{
					path: `${cleanRoot}/layouts/${ensureMdSuffix(layoutName)}`,
					content: doc.content,
				},
			],
		});
	},
);

Given(
	'a template {string} in {string} with content:',
	async (_world, templateName: string, rootFolder: string, doc: PickleDocString) => {
		const cleanRoot = rootFolder.replace(/\/+$/g, '');
		await invokeBddVault({
			action: 'seedNotes',
			notes: [
				{
					path: `${cleanRoot}/templates/${ensureMdSuffix(templateName)}`,
					content: doc.content,
				},
			],
		});
	},
);

When(
	'I set frontmatter {string} to {string} on {string}',
	async (_world, key: string, value: string, notePath: string) => {
		await invokeBddVault({
			action: 'updateFrontmatter',
			path: notePath,
			set: { [key]: parseFrontmatterScalar(value) },
		});
	},
);

When(
	'I set numeric frontmatter {string} to {int} on {string}',
	async (_world, key: string, value: number, notePath: string) => {
		await invokeBddVault({
			action: 'updateFrontmatter',
			path: notePath,
			set: { [key]: value },
		});
	},
);

When(
	'I remove frontmatter {string} from {string}',
	async (_world, key: string, notePath: string) => {
		await invokeBddVault({
			action: 'updateFrontmatter',
			path: notePath,
			unset: [key],
		});
	},
);

When(
	'a note {string} is created in the background with content:',
	async (_world, notePath: string, doc: PickleDocString) => {
		await invokeBddVault({
			action: 'seedNotes',
			notes: [{ path: notePath, content: doc.content }],
		});
	},
);

When(
	'the note {string} is updated in the background to:',
	async (_world, notePath: string, doc: PickleDocString) => {
		await invokeBddVault({
			action: 'modifyContent',
			path: notePath,
			content: doc.content,
		});
	},
);

When('I rename {string} to {string}', async (world, fromPath: string, toPath: string) => {
	await invokeBddVault({ action: 'rename', fromPath, toPath });
	if (world.activeNotePath === fromPath) {
		world.activeNotePath = toPath;
	}
});

When('I move {string} to trash', async (world, notePath: string) => {
	await invokeBddVault({ action: 'trash', path: notePath });
	if (world.activeNotePath === notePath) {
		world.activeNotePath = null;
	}
});

Given(
	'test property {string} has vault type {string}',
	async (_world, key: string, rawType: string) => {
		if (!isValidPropertyType(rawType)) {
			throw new Error(`Unsupported Obsidian property type "${rawType}".`);
		}
		await invokeBddEditorSettings({
			action: 'setTestPropertyType',
			key,
			propertyType: rawType,
		});
	},
);
