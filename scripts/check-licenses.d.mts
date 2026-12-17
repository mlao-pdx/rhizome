export const ALLOWED_LICENSES: readonly string[];

export type SpdxAstNode =
	| { readonly type: 'id'; readonly id: string }
	| { readonly type: 'and' | 'or'; readonly left: SpdxAstNode; readonly right: SpdxAstNode };

export interface ProductionLicenseRecord {
	readonly id: string;
	readonly name: string;
	readonly version: string;
	readonly license: string;
	readonly allowed: boolean;
	readonly repository: string | null;
	readonly licenseFile: string | null;
}

export interface AuditProductionLicensesOptions {
	readonly repoRoot?: string | undefined;
	readonly allowedLicenses?: readonly string[] | undefined;
}

export interface AuditProductionLicensesResult {
	readonly ok: boolean;
	readonly packages: readonly ProductionLicenseRecord[];
	readonly disallowed: readonly ProductionLicenseRecord[];
	readonly missingNotices: readonly ProductionLicenseRecord[];
	readonly errors: readonly string[];
}

export function parseSpdxExpression(raw: unknown): SpdxAstNode | null;

export function isLicenseExpressionAllowed(
	rawLicense: unknown,
	allowedLicenses?: Iterable<string>,
): boolean;

export function isListedInNotices(
	noticesText: string,
	packageName: string,
	version: string,
): boolean;

export function auditProductionLicenses(
	options?: AuditProductionLicensesOptions,
): AuditProductionLicensesResult;

export function runCheckLicensesCli(
	argv?: readonly string[],
	io?: {
		readonly repoRoot?: string | undefined;
		readonly stdout?: ((text: string) => void) | undefined;
		readonly stderr?: ((text: string) => void) | undefined;
	},
): number;
