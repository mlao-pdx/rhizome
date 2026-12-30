import type { RhizomeCommandMode } from '@core/search';
import type { PartialOrLayoutKind } from './partial-layout-block';
import { buildTemplateCommandName } from './template-command-config';

export type CodeBlockCapabilityIconId =
	| 'file-plus-2'
	| 'clipboard-paste'
	| 'link-2'
	| 'scissors-square-dashed-bottom'
	| 'file-stack'
	| 'command'
	| 'blocks';

export type CodeBlockCapabilityColor = 'success' | 'warning' | 'error';

export interface CodeBlockCapabilityBadge {
	readonly icon: CodeBlockCapabilityIconId;
	readonly color: CodeBlockCapabilityColor;
	readonly tooltip: string;
}

export interface TemplateCommandCapabilitySpec {
	readonly modes: readonly RhizomeCommandMode[];
	readonly hasInvalidMode: boolean;
	readonly displayPath?: string | null | undefined;
}

export function buildPartialOrLayoutExcessBlockBadges(
	folderKind: PartialOrLayoutKind,
	totalCount: number,
): readonly CodeBlockCapabilityBadge[] {
	if (totalCount <= 1) return Object.freeze([]);
	const lowerNoun = folderKind === 'layout' ? 'layout' : 'partial';
	return Object.freeze([
		Object.freeze({
			icon: 'blocks' as const,
			color: 'error' as const,
			tooltip: `Too many codeblocks (${String(totalCount)} found): ${lowerNoun} notes allow only one Rhizome codeblock per file.`,
		}),
	]);
}

function buildCommandCapabilityBadge(params: {
	readonly isCreateBlock: boolean;
	readonly createCount: number;
	readonly insertCount: number;
	readonly commandSpec: TemplateCommandCapabilitySpec;
}): CodeBlockCapabilityBadge | null {
	const { isCreateBlock, createCount, insertCount, commandSpec } = params;
	const hasZeroInsertsIssue = commandSpec.modes.includes('insert') && insertCount === 0;
	if (commandSpec.hasInvalidMode || commandSpec.modes.length === 0) {
		return Object.freeze({
			icon: 'command',
			color: 'warning',
			tooltip:
				'RhizomeCommand issue: unrecognized mode value (use "create", "insert", or ["create", "insert"]).',
		});
	}
	if (hasZeroInsertsIssue) {
		return Object.freeze({
			icon: 'command',
			color: 'warning',
			tooltip:
				'RhizomeCommand issue: "insert" requires at least one codeblock without {% target %}.',
		});
	}

	const displayPath =
		typeof commandSpec.displayPath === 'string' && commandSpec.displayPath.trim().length > 0
			? commandSpec.displayPath.trim()
			: null;
	const participatingTitles: string[] = [];
	if (commandSpec.modes.includes('create') && (isCreateBlock || createCount === 0)) {
		participatingTitles.push(
			displayPath
				? buildTemplateCommandName('create', displayPath)
				: 'Create new note from template',
		);
	}
	if (commandSpec.modes.includes('insert') && insertCount >= 1) {
		participatingTitles.push(
			displayPath ? buildTemplateCommandName('insert', displayPath) : 'Insert from template',
		);
	}
	if (participatingTitles.length === 0) {
		return null;
	}
	return Object.freeze({
		icon: 'command',
		color: 'success',
		tooltip: `Registered in Command Palette (${participatingTitles.join(' and ')}).`,
	});
}

export function classifySingleTemplateBlock(params: {
	readonly isCreateBlock: boolean;
	readonly createCount: number;
	readonly insertCount: number;
	readonly insertOrdinal: number;
	readonly commandSpec?: TemplateCommandCapabilitySpec | null | undefined;
}): readonly CodeBlockCapabilityBadge[] {
	const { isCreateBlock, createCount, insertCount, insertOrdinal, commandSpec } = params;
	const isMixedCompanion = createCount >= 1 && insertCount >= 1;
	const badges: CodeBlockCapabilityBadge[] = [];

	if (isCreateBlock || createCount === 0) {
		badges.push(
			Object.freeze({
				icon: 'file-plus-2',
				color: 'success',
				tooltip: isCreateBlock
					? 'Runs in Create new note from template: creates or updates this {% target %} note.'
					: insertCount > 1
						? 'Runs in Create new note from template: combines with the other codeblocks into one new note.'
						: 'Runs in Create new note from template: creates a new note.',
			}),
		);
	}

	if (insertCount >= 1) {
		badges.push(
			Object.freeze({
				icon: 'clipboard-paste',
				color: 'success',
				tooltip: isCreateBlock
					? 'Runs in Insert from template: creates or updates this {% target %} note and adds it to @created before inserting at each cursor.'
					: 'Runs in Insert from template: inserts rendered text at each cursor or selection.',
			}),
		);
	}

	if ((createCount === 0 && insertCount >= 1) || (createCount === 1 && insertCount === 0)) {
		badges.push(
			Object.freeze({
				icon: 'link-2',
				color: 'success',
				tooltip: isCreateBlock
					? 'Runs in Create new note from unresolved link: creates the missing note at the link path ({% target %} is ignored so the link resolves).'
					: 'Runs in Create new note from unresolved link: creates the missing note at the link path.',
			}),
		);
	}

	if (isMixedCompanion) {
		badges.push(
			Object.freeze({
				icon: 'scissors-square-dashed-bottom',
				color: 'success',
				tooltip: isCreateBlock
					? 'Companion extract workflow: extracts or updates this {% target %} note while sibling blocks leave text or a link behind at the cursor.'
					: 'Companion extract workflow: leaves text or a link (via @created) behind at the cursor after {% target %} blocks run (skipped by Create new note from template).',
			}),
		);
	}

	if (!isCreateBlock && insertOrdinal >= 1) {
		badges.push(
			Object.freeze({
				icon: 'file-stack',
				color: 'warning',
				tooltip:
					createCount === 0
						? 'Combined block: joins onto the preceding codeblock separated by a blank line instead of creating a separate note.'
						: 'Combined block: joins onto the preceding non-target codeblock separated by a blank line when inserting at each cursor.',
			}),
		);
	}

	if (commandSpec) {
		const cmdBadge = buildCommandCapabilityBadge({
			isCreateBlock,
			createCount,
			insertCount,
			commandSpec,
		});
		if (cmdBadge) badges.push(cmdBadge);
	}

	return Object.freeze(badges);
}
