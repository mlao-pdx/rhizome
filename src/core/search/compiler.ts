import { deepFreezeAST } from './ast-utils';
import type { QueryImportsMap } from './import-reference';
import { lintQueryAST } from './linter';
import { parseAndLowerQuery } from './parser';
import { isValidReferenceTimeMs } from './temporal';
import type {
	CompileResult,
	NormalizedDocument,
	PreparedQuery,
	ResolvedEngineConfig,
} from './types';
import { validateQueryAST } from './validator';

/**
 * Compiles a search query string into a deeply frozen `PreparedQuery` and collects all errors, warnings, and hints.
 */
export function compileQuery(
	input: string,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc?: NormalizedDocument | null,
	knownQueryNames?: ReadonlySet<string>,
	imports?: QueryImportsMap,
): CompileResult {
	// Step 0: Validate referenceTimeMs
	if (!isValidReferenceTimeMs(referenceTimeMs)) {
		return {
			ast: null,
			prepared: null,
			diagnostics: [
				{
					code: 'ERROR_INVALID_CONFIG',
					severity: 'error',
					issue: `Invalid referenceTimeMs "${String(referenceTimeMs)}". Must be a safe integer within [-8640000000000000, 8640000000000000].`,
					hint: 'Provide a valid UTC epoch millisecond timestamp (e.g. Date.now()).',
					span: null,
				},
			],
			executable: false,
		};
	}

	// Step 1: Check length & lex/parse
	const parsed = parseAndLowerQuery(input);
	if (!parsed.ast) {
		return {
			ast: null,
			prepared: null,
			diagnostics: parsed.diagnostics,
			executable: false,
		};
	}

	// Steps 2-4: Semantic validation
	const {
		ast: resolvedAst,
		diagnostics: valDiagnostics,
		invalidPredicateNodes,
	} = validateQueryAST(
		parsed.ast,
		resolvedConfig,
		referenceTimeMs,
		parsed.invalidPredicateNodes,
		hostDoc,
		knownQueryNames,
	);

	// Step 5: Non-blocking linter pass
	const lintDiagnostics = lintQueryAST(resolvedAst, invalidPredicateNodes, resolvedConfig);

	// Step 6: Global compile gate & deep freeze
	const diagnostics = [...parsed.diagnostics, ...valDiagnostics, ...lintDiagnostics];
	const hasErrors = diagnostics.some((d) => d.severity === 'error');
	if (hasErrors) {
		return {
			ast: null,
			prepared: null,
			diagnostics,
			executable: false,
		};
	}

	const frozenAst = deepFreezeAST(resolvedAst);
	const prepared: PreparedQuery = Object.freeze({
		__brand: 'PreparedQuery' as const,
		ast: frozenAst,
		resolvedConfig,
		referenceTimeMs,
		...(hostDoc !== undefined ? { hostDoc } : {}),
		...(imports !== undefined ? { imports } : {}),
	});
	return {
		ast: frozenAst,
		prepared,
		diagnostics,
		executable: true,
	};
}
