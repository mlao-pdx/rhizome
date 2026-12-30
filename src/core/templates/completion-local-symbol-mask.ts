import { analyzeBlockTagContext } from './completion-block-context';
import {
	locateEnclosingScriptBody,
	resolveEnclosingScriptStatement,
} from './completion-script-statement';

function scanUnclosedScriptTags(scriptSlice: string): readonly string[] {
	const stack: string[] = [];
	const lines = scriptSlice.split(/\r?\n/);
	for (const line of lines) {
		const head = /^\s*([A-Za-z_][A-Za-z0-9_-]*)\b/.exec(line)?.[1];
		if (!head) continue;
		if (
			head === 'for' ||
			head === 'if' ||
			head === 'capture' ||
			head === 'query' ||
			head === 'callout' ||
			head === 'block'
		) {
			stack.push(head);
		} else if (head.startsWith('end') && head.length > 3) {
			const target = head.slice(3);
			const idx = stack.lastIndexOf(target);
			if (idx !== -1) stack.splice(idx);
		}
	}
	return stack;
}

/**
 * Strips the active incomplete statement/delimiter to a fixed token (so consecutive keystrokes
 * hit `LOCAL_SYMBOL_AST_CACHE` with an identical `maskedSource`) and closes any open script or
 * outer Liquid blocks so Pass 1 parses cleanly mid-authoring.
 */
export function maskActiveConstructAndCloseOpenBlocks(
	blockSource: string,
	cursorRelOffset: number,
): { readonly masked: string; readonly effectiveCursor: number } {
	const clamped = Math.max(0, Math.min(blockSource.length, cursorRelOffset));
	let masked = blockSource;
	let effectiveCursor = clamped;

	const scriptBounds = locateEnclosingScriptBody(blockSource, clamped);
	if (scriptBounds) {
		const stmt = resolveEnclosingScriptStatement(
			blockSource,
			scriptBounds.start,
			scriptBounds.end,
			clamped,
		);
		const stmtEnd = stmt.sliceStartInBlock + stmt.slice.length;
		masked = blockSource.slice(0, stmt.sliceStartInBlock) + blockSource.slice(stmtEnd);
		effectiveCursor = stmt.sliceStartInBlock;

		const adjustedScriptEnd = scriptBounds.end - (stmtEnd - stmt.sliceStartInBlock);
		const scriptInner = masked.slice(scriptBounds.start, adjustedScriptEnd);
		const openScriptTags = scanUnclosedScriptTags(scriptInner);
		if (openScriptTags.length > 0) {
			const scriptClosers: string[] = [];
			for (let i = openScriptTags.length - 1; i >= 0; i--) {
				scriptClosers.push(`end${openScriptTags[i]!}`);
			}
			masked =
				masked.slice(0, adjustedScriptEnd) +
				`\n${scriptClosers.join('\n')}\n` +
				masked.slice(adjustedScriptEnd);
		}
	} else {
		let idx = 0;
		while (idx < blockSource.length - 1) {
			const ch = blockSource[idx];
			const next = blockSource[idx + 1];
			if (ch === '{' && (next === '{' || next === '%')) {
				const closeSeq = next === '{' ? '}}' : '%}';
				const closeIdx = blockSource.indexOf(closeSeq, idx + 2);
				const endIdx = closeIdx === -1 ? blockSource.length : closeIdx + 2;
				if (idx <= clamped && clamped <= endIdx) {
					const inner = blockSource.slice(idx, endIdx);
					const tagHead =
						next === '%' ? /^\s*\{%-?\s*([a-zA-Z0-9_-]+)/.exec(inner) : null;
					const tagName = tagHead?.[1] ?? null;
					if (
						next === '{' ||
						tagName === null ||
						tagName === 'echo' ||
						tagName === 'assign' ||
						tagName === 'import' ||
						tagName === 'export' ||
						tagName === 'render' ||
						tagName === 'block' ||
						closeIdx === -1
					) {
						masked = blockSource.slice(0, idx) + blockSource.slice(endIdx);
						effectiveCursor = idx;
					}
					break;
				}
				idx = endIdx;
				continue;
			}
			idx++;
		}
	}

	const endCtx = analyzeBlockTagContext(masked, masked.length);
	if (endCtx.openTagStack.length === 0) {
		return { masked, effectiveCursor };
	}

	const closers: string[] = [];
	for (let i = endCtx.openTagStack.length - 1; i >= 0; i--) {
		const openTag = endCtx.openTagStack[i]!;
		if (openTag === 'rhizome') {
			closers.push('%}');
		} else {
			closers.push(`{% end${openTag} %}`);
		}
	}
	return { masked: `${masked}\n${closers.join('\n')}`, effectiveCursor };
}
