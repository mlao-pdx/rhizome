const NON_SORT_MOD_FILTERS: ReadonlySet<string> = new Set([
	'icon',
	'highlight',
	'emphasis',
	'italic',
	'strong',
	'bold',
	'strike',
	'smallcaps',
	'nowrap',
	'banner',
	'typography',
]);

function throwHint(err: (m: string) => Error, msg: string, hint: string): never {
	const e = err(msg) as Error & { hint?: string };
	e.hint = hint;
	throw e;
}

export function assertFilterSurfaceAndModifiers(
	name: string,
	isInline: boolean,
	stack: readonly string[] | undefined,
	err: (m: string) => Error,
): void {
	if (name !== 'content' && name !== 'banner') return;
	const isBanner = name === 'banner';
	if (isInline) {
		throwHint(
			err,
			isBanner
				? "Filter '| banner' emits a multi-line centered block and cannot be used inside an inline '◊' expression."
				: "Filter '| content' is asynchronous and cannot be used inside an inline '◊' expression.",
			isBanner
				? "Move '| banner' into a fenced 'rhizome' codeblock (e.g. '{{ title | banner }}')."
				: "Move '| content' into a fenced 'rhizome' codeblock (e.g. '{{ this | content }}').",
		);
	}
	if (stack && stack.length > 0) {
		const enc = stack[stack.length - 1]!;
		throwHint(
			err,
			isBanner
				? `Filter '| banner' emits a multi-line centered block and cannot be evaluated inside synchronous '| ${enc}' arguments.`
				: `Filter '| content' is asynchronous and cannot be evaluated inside synchronous '| ${enc}' arguments.`,
			isBanner
				? `Apply '| banner' to the final string or array output after '| ${enc}'.`
				: `Enrich items with '| content: "*" as prose' before '| ${enc}' (e.g. '{{ notes | content: "*" as prose | ${enc}: ... }}').`,
		);
	}
}

export function checkBareNonSortFilterModifier(
	name: string,
	rem: string,
	err: (m: string) => Error,
): void {
	if (!NON_SORT_MOD_FILTERS.has(name)) return;
	const m = /^(as|asc|desc)(?![a-zA-Z0-9_-])/i.exec(rem);
	if (!m) return;
	const kw = m[1]!.toLowerCase();
	throwHint(
		err,
		kw === 'as'
			? `Unexpected 'as' clause on '| ${name}': wrap the pipeline in parentheses to name a projected field.`
			: `Sort direction '${kw}' is not supported in '| ${name}' (only '| sort' accepts 'asc' / 'desc').`,
		'Wrap the pipeline in parentheses to name a projected field, e.g. \'("star" | icon) as Status\'.',
	);
}
