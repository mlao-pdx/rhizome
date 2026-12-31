export const ALLOWED_COMMIT_TYPES: readonly string[];

export interface ParsedConventionalHeader {
	readonly type: string;
	readonly scope: string | null;
	readonly breaking: boolean;
	readonly description: string;
}

export type CommitMessageValidationResult =
	| {
			readonly ok: true;
			readonly ignoredMergeOrRevert?: true | undefined;
			readonly parsed?: ParsedConventionalHeader | undefined;
	  }
	| {
			readonly ok: false;
			readonly errors: readonly string[];
	  };

export function stripGitCommentLines(rawMessage: string, commentChar?: string): string;

export function validateCommitMessage(
	rawMessage: string,
	options?: {
		readonly commentChar?: string | undefined;
		readonly stripComments?: boolean | undefined;
	},
): CommitMessageValidationResult;

export interface ValidateCommitRangeOptions {
	readonly repoRoot?: string | undefined;
	readonly rangeSpec?: string | null | undefined;
	readonly revisionSpecs?: readonly string[] | undefined;
	readonly execGit?: ((args: readonly string[], cwd: string) => string) | undefined;
}

export interface InvalidCommitRecord {
	readonly hash: string;
	readonly shortHash: string;
	readonly subject: string;
	readonly errors: readonly string[];
}

export interface CommitRangeValidationResult {
	readonly ok: boolean;
	readonly rangeSpec: string;
	readonly checkedCount: number;
	readonly invalidCommits: readonly InvalidCommitRecord[];
}

export function validateCommitRange(
	options?: ValidateCommitRangeOptions,
): CommitRangeValidationResult;

export function runCheckCommitMsgCli(
	argv?: readonly string[],
	io?: {
		readonly repoRoot?: string | undefined;
		readonly readFile?: ((filePath: string) => string) | undefined;
		readonly execGit?: ((args: readonly string[], cwd: string) => string) | undefined;
		readonly stdout?: ((text: string) => void) | undefined;
		readonly stderr?: ((text: string) => void) | undefined;
	},
): number;
