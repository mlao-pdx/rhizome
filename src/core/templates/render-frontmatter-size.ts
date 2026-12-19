import { MAX_TEMPLATE_OUTPUT_CHARS, createTemplateOutputLimitError } from './render-limits';

/**
 * Estimates serialized YAML frontmatter character length for a plain staged `frontmatter` object
 * (including `---\n...\n---\n` delimiters when non-empty), throwing `createTemplateOutputLimitError(maxChars)`
 * immediately if accumulated characters exceed `maxChars`.
 */
export function measureSerializedFrontmatterCharsBounded(
	value: unknown,
	maxChars: number = MAX_TEMPLATE_OUTPUT_CHARS,
): number {
	let total = 0;

	const addChars = (delta: number): void => {
		total += delta;
		if (total > maxChars) {
			throw createTemplateOutputLimitError(maxChars);
		}
	};

	const walk = (node: unknown, depth: number): void => {
		if (node === null || node === undefined) {
			addChars(4);
			return;
		}
		if (typeof node === 'string') {
			addChars(node.length + 2);
			return;
		}
		if (typeof node === 'number' || typeof node === 'boolean') {
			addChars(String(node).length);
			return;
		}
		if (Array.isArray(node)) {
			if (node.length === 0) {
				addChars(2);
				return;
			}
			for (let i = 0; i < node.length; i++) {
				addChars(depth * 2 + 3);
				walk(node[i], depth + 1);
			}
			return;
		}
		if (typeof node === 'object') {
			const keys = Object.keys(node);
			if (keys.length === 0) {
				addChars(2);
				return;
			}
			if (depth === 0) {
				addChars(8); // leading & trailing ---\n
			}
			for (const key of keys) {
				addChars(depth * 2 + key.length + 3);
				walk((node as Record<string, unknown>)[key], depth + 1);
			}
		}
	};

	if (value && typeof value === 'object' && !Array.isArray(value)) {
		if (Object.keys(value).length === 0) {
			return 0;
		}
	}
	walk(value, 0);
	return total;
}
