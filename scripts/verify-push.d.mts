export type VerifyPushMode =
	'stamp-hit' | 'tier0-internal-docs' | 'release-fast-path' | 'tier2-user-docs' | 'full';

export interface VerifyPushStamp {
	readonly treeSha: string;
	readonly nodeVersion: string;
	readonly lockfileHash: string;
	readonly verifiedAt: string;
}

export interface VerifyPushStep {
	readonly label: string;
	readonly bin: string;
	readonly args: readonly string[];
}

export interface VerifyPushResult {
	readonly mode: VerifyPushMode;
	readonly scriptsRun: readonly string[];
	readonly treeSha: string | null;
	readonly wroteStamp: boolean;
}

export const REQUIRED_ZENSICAL_OUTPUTS: readonly string[];

export function classifyChangedFileTier(
	relPath: string,
): 'tier0-internal-docs' | 'tier2-user-docs' | 'tier3-code';
export function touchesZensicalInputs(changedFiles: readonly string[]): boolean;
export function touchesLicenseInputs(changedFiles: readonly string[]): boolean;
export function parsePorcelainPaths(porcelainOutput: string): string[];
export function computeWorkingTreeSha(
	repoRoot: string,
	options?: {
		readonly includeWorkingTree?: boolean | undefined;
		readonly execGit?:
			((args: readonly string[], cwd: string, env?: NodeJS.ProcessEnv) => string) | undefined;
	},
): string | null;
export function readVerifyPushStamp(stampPath: string): VerifyPushStamp | null;
export function writeVerifyPushStamp(stampPath: string, stamp: VerifyPushStamp): void;
export function runZensicalDocsCheck(
	repoRoot: string,
	options?: {
		readonly env?: Readonly<Record<string, string | undefined>> | undefined;
		readonly spawnBin?:
			| ((bin: string, args: readonly string[], cwd: string, env?: NodeJS.ProcessEnv) => void)
			| undefined;
		readonly resolveBinary?: ((name: string) => string | null) | undefined;
		readonly logInfo?: ((message: string) => void) | undefined;
	},
): {
	readonly skipped: boolean;
	readonly bootstrappedVenv: boolean;
	readonly verifiedOutputs: readonly string[];
};
export function runSmartVerifyPush(
	repoRoot: string,
	options?: {
		readonly forceFull?: boolean | undefined;
		readonly prePush?: boolean | undefined;
		readonly execGit?:
			((args: readonly string[], cwd: string, env?: NodeJS.ProcessEnv) => string) | undefined;
		readonly runStep?: ((step: VerifyPushStep) => void) | undefined;
		readonly runCommand?: ((scriptName: string) => void) | undefined;
		readonly runZensical?: (() => void) | undefined;
		readonly computeTreeSha?:
			| ((opts?: { readonly includeWorkingTree?: boolean | undefined }) => string | null)
			| undefined;
		readonly stampPath?: string | undefined;
		readonly lockfileHash?: string | undefined;
		readonly nodeVersion?: string | undefined;
		readonly fileExists?: ((relPath: string) => boolean) | undefined;
		readonly logInfo?: ((message: string) => void) | undefined;
	},
): VerifyPushResult;
