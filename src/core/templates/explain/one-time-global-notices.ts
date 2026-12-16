import type { PartialScopeSummary } from './scope-analyzer';
import type { OutlineWalkContext, TemplateCheckNotice } from './template-steps-walker';

const QUOTED_STR_MASK_RE = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g;
const AT_ACTIVE_REF_RE = /(?:^|[^a-zA-Z0-9_.-])@active(?![a-zA-Z0-9_-])/;
const AT_CREATED_REF_RE = /(?:^|[^a-zA-Z0-9_.-])@created(?![a-zA-Z0-9_-])/;
const AT_SELECTION_REF_RE = /(?:^|[^a-zA-Z0-9_.-])@selection(?![a-zA-Z0-9_-])/;
const AT_SELECTIONS_REF_RE = /(?:^|[^a-zA-Z0-9_.-])@selections(?![a-zA-Z0-9_-])/;
const AT_CLIPBOARD_REF_RE = /(?:^|[^a-zA-Z0-9_.-])@clipboard(?![a-zA-Z0-9_-])/;

export function addCheckNoticeUnique(ctx: OutlineWalkContext, notice: TemplateCheckNotice): void {
	if (!ctx.notices.some((n) => n.key === notice.key)) {
		ctx.notices.push(notice);
	}
}

export function checkLiveCodeblockOneTimeGlobalReads(
	rawExpr: string,
	ctx: OutlineWalkContext,
): void {
	if (!ctx.isDynamicNullTemplate || ctx.activeFileChain.size > 0 || !rawExpr.includes('@')) {
		return;
	}
	const unquoted = rawExpr.replace(QUOTED_STR_MASK_RE, ' ');
	if (/@template\s*\./.test(unquoted)) {
		addCheckNoticeUnique(ctx, {
			key: 'root-null-template',
			lead: '**Null `@template` Read**: Reads `@template.*` in a live codeblock outside `templatesFolder`, where `@template` is `null`.',
			fix: 'Guard `@template.*` reads with `{% if @template %}` or render inside `templatesFolder`.',
		});
	}
	if (AT_ACTIVE_REF_RE.test(unquoted)) {
		addCheckNoticeUnique(ctx, {
			key: 'root-null-active',
			lead: '**Null `@active` Read**: Reads `@active` in a live codeblock outside `templatesFolder`, where `@active` is always `null` to keep reactive views deterministic.',
			fix: 'Use `this` to read the hosting note in live codeblocks, or move this template inside `templatesFolder` for one-time runs.',
		});
	}
	if (AT_CREATED_REF_RE.test(unquoted)) {
		addCheckNoticeUnique(ctx, {
			key: 'root-empty-created',
			lead: '**Empty `@created` Read**: Reads `@created` in a live codeblock outside `templatesFolder`, where `@created` is always `[]`.',
			fix: 'Move this template inside `templatesFolder` to link notes staged by earlier `{% target %}` blocks during one-time runs.',
		});
	}
	if (AT_SELECTION_REF_RE.test(unquoted)) {
		addCheckNoticeUnique(ctx, {
			key: 'root-empty-selection',
			lead: '**Empty `@selection` Read**: Reads `@selection` in a live codeblock outside `templatesFolder`, where `@selection` is always `""` to keep reactive views deterministic.',
			fix: 'Move this template inside `templatesFolder` and run **Insert from template** or **Create new note from template** to read editor selections.',
		});
	}
	if (AT_SELECTIONS_REF_RE.test(unquoted)) {
		addCheckNoticeUnique(ctx, {
			key: 'root-empty-selections',
			lead: '**Empty `@selections` Read**: Reads `@selections` in a live codeblock outside `templatesFolder`, where `@selections` is always `[]` to keep reactive views deterministic.',
			fix: 'Move this template inside `templatesFolder` and run **Insert from template** or **Create new note from template** to read editor selections.',
		});
	}
	if (AT_CLIPBOARD_REF_RE.test(unquoted)) {
		addCheckNoticeUnique(ctx, {
			key: 'root-empty-clipboard',
			lead: '**Empty `@clipboard` Read**: Reads `@clipboard` in a live codeblock outside `templatesFolder`, where `@clipboard` is always `""` (live codeblocks never read the system clipboard).',
			fix: 'Move this template inside `templatesFolder` and run **Insert from template** or **Create new note from template** to read clipboard text.',
		});
	}
}

export function addPartialOneTimeGlobalNotices(
	ctx: OutlineWalkContext,
	partialId: string,
	resolvedLabel: string,
	scopeInfo: PartialScopeSummary,
): void {
	if (scopeInfo.readsNullTemplate) {
		addCheckNoticeUnique(ctx, {
			key: `partial-null-template:${partialId}`,
			lead: `**Null \`@template\` Read**: Partial ${resolvedLabel} reads \`@template.*\`, which is \`null\` in a live codeblock outside \`templatesFolder\`.`,
			fix: 'Guard `@template.*` reads with `{% if @template %}` or render inside `templatesFolder`.',
		});
	}
	if (scopeInfo.readsNullActive) {
		addCheckNoticeUnique(ctx, {
			key: `partial-null-active:${partialId}`,
			lead: `**Null \`@active\` Read**: Partial ${resolvedLabel} reads \`@active\`, which is \`null\` in a live codeblock outside \`templatesFolder\`.`,
			fix: 'Use `this` to read the hosting note in live codeblocks, or render inside `templatesFolder` for one-time runs.',
		});
	}
	if (scopeInfo.readsEmptyCreated) {
		addCheckNoticeUnique(ctx, {
			key: `partial-empty-created:${partialId}`,
			lead: `**Empty \`@created\` Read**: Partial ${resolvedLabel} reads \`@created\`, which is \`[]\` in a live codeblock outside \`templatesFolder\`.`,
			fix: 'Render inside `templatesFolder` to link notes staged by earlier `{% target %}` blocks during one-time runs.',
		});
	}
	if (scopeInfo.readsEmptySelection) {
		addCheckNoticeUnique(ctx, {
			key: `partial-empty-selection:${partialId}`,
			lead: `**Empty \`@selection\` Read**: Partial ${resolvedLabel} reads \`@selection\`, which is \`""\` in a live codeblock outside \`templatesFolder\`.`,
			fix: 'Render inside `templatesFolder` via **Insert from template** or **Create new note from template** to read editor selections.',
		});
	}
	if (scopeInfo.readsEmptySelections) {
		addCheckNoticeUnique(ctx, {
			key: `partial-empty-selections:${partialId}`,
			lead: `**Empty \`@selections\` Read**: Partial ${resolvedLabel} reads \`@selections\`, which is \`[]\` in a live codeblock outside \`templatesFolder\`.`,
			fix: 'Render inside `templatesFolder` via **Insert from template** or **Create new note from template** to read editor selections.',
		});
	}
	if (scopeInfo.readsEmptyClipboard) {
		addCheckNoticeUnique(ctx, {
			key: `partial-empty-clipboard:${partialId}`,
			lead: `**Empty \`@clipboard\` Read**: Partial ${resolvedLabel} reads \`@clipboard\`, which is \`""\` in a live codeblock outside \`templatesFolder\`.`,
			fix: 'Render inside `templatesFolder` via **Insert from template** or **Create new note from template** to read clipboard text.',
		});
	}
}
