export const DEFAULT_MAX_LINES: number;
export const MAIN_TS_MAX_LINES: number;
export const RATCHET_SHRINK_THRESHOLD: number;
export const STRUCTURAL_EXEMPTIONS: Readonly<Record<string, number>>;
export const LEGACY_FILE_CEILINGS: Readonly<Record<string, number>>;
export const MODULE_STATE_ALLOWLIST: ReadonlySet<string>;
export const BANNED_OPTIONAL_MOCK_METHODS: ReadonlySet<string>;

export type CodeHealthRuleId =
	| 'file-size-ceiling'
	| 'file-size-ratchet'
	| 'stale-file-ceiling'
	| 'test-only-symbol'
	| 'mock-leak'
	| 'mutable-module-state'
	| 'stale-module-state-allowlist'
	| 'hexagonal-boundary'
	| 'eslint-config-order'
	| 'ambient-temporal'
	| 'insecure-prng'
	| 'cross-vault-localstorage'
	| 'css-theme-hygiene'
	| 'manifest-versions-invariant';

export interface CodeHealthViolation {
	readonly rule: CodeHealthRuleId;
	readonly file: string;
	readonly line: number;
	readonly message: string;
}

export interface AuditCodeHealthOptions {
	readonly repoRoot?: string | undefined;
	readonly legacyFileCeilings?: Readonly<Record<string, number>> | undefined;
	readonly structuralExemptions?: Readonly<Record<string, number>> | undefined;
	readonly moduleStateAllowlist?: ReadonlySet<string> | undefined;
	readonly defaultMaxLines?: number | undefined;
	readonly mainMaxLines?: number | undefined;
	readonly ratchetShrinkThreshold?: number | undefined;
}

export interface AuditCodeHealthResult {
	readonly ok: boolean;
	readonly checkedFileCount: number;
	readonly violations: readonly CodeHealthViolation[];
}

export function countFileLines(content: string): number;

export function auditCodeHealth(options?: AuditCodeHealthOptions): AuditCodeHealthResult;

export function runCheckCodeHealthCli(
	argv?: readonly string[],
	io?: {
		readonly repoRoot?: string | undefined;
		readonly legacyFileCeilings?: Readonly<Record<string, number>> | undefined;
		readonly structuralExemptions?: Readonly<Record<string, number>> | undefined;
		readonly moduleStateAllowlist?: ReadonlySet<string> | undefined;
		readonly stdout?: ((text: string) => void) | undefined;
		readonly stderr?: ((text: string) => void) | undefined;
	},
): number;
