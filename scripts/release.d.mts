import type {
	CommitClassification,
	CommitLike,
	ParsedReleaseNotesDraft,
	ParsedSemver,
} from './release-notes.mjs';

export type { CommitClassification, CommitLike, ParsedReleaseNotesDraft, ParsedSemver };

export interface GitLogCommitRecord {
	hash: string;
	shortHash: string;
	subject: string;
	body: string;
}

export interface ComputeNextVersionOptions {
	promote100?: boolean;
	lastTag?: string | null;
}

export interface ReleaseCliArgs {
	dryRun: boolean;
	promote100: boolean;
	notesOnly: boolean;
	applyReleaseNotes: boolean;
	cleanupReleaseNotes: boolean;
	verifyPush: boolean;
	autoNotes: boolean;
	fromTag: string | null;
	toRef: string;
	help: boolean;
}

export function parseSemver(version: string): ParsedSemver | null;
export function compareSemver(a: string, b: string): number;
export function parseGitLogRecords(rawOutput: string): GitLogCommitRecord[];
export function classifyCommit(commit: CommitLike): CommitClassification;
export function computeNextVersion(
	currentVersion: string,
	commits: readonly CommitLike[],
	options?: ComputeNextVersionOptions,
): string;
export function formatReleaseNotes(commits: readonly CommitLike[]): string;
export function parseCliArgs(argv: readonly string[]): ReleaseCliArgs;
export function ensureReleaseNotesReady(
	repoRoot: string,
	nextVersion: string,
	commits: readonly CommitLike[],
	options?: { autoNotes?: boolean },
): ParsedReleaseNotesDraft;
export const ALLOWED_RELEASE_COMMIT_FILES: ReadonlySet<string>;
export function isReleaseOnlyCommitPush(
	commitSubject: string,
	changedFiles: readonly string[],
	parentDiffFiles?: readonly string[],
): boolean;
export function isVersionOnlyPackageJsonChange(
	beforeRaw: string,
	afterRaw: string,
	expectedVersion: string,
): boolean;
export function isVersionOnlyLockfileChange(
	beforeRaw: string,
	afterRaw: string,
	expectedVersion: string,
): boolean;
export function runNpmVersionWithRollback(
	repoRoot: string,
	nextVersion: string,
	options?: {
		readonly execNpmVersion?: ((nextVersion: string, cwd: string) => void) | undefined;
	},
): void;
export function runVerifyPush(
	repoRoot: string,
	options?: {
		readonly execGit?: ((args: readonly string[], cwd: string) => string) | undefined;
		readonly runCommand?: ((scriptName: string) => void) | undefined;
		readonly logInfo?: ((message: string) => void) | undefined;
	},
): { readonly mode: 'release-fast-path' | 'full'; readonly scriptsRun: readonly string[] };
export function cleanupAfterRelease(
	repoRoot: string,
	options?: {
		readonly env?: Readonly<Record<string, string | undefined>> | undefined;
		readonly buildDevBundle?: ((opts: { repoRoot: string }) => Promise<unknown>) | undefined;
		readonly reloadObsidian?: ((opts: { repoRoot: string }) => Promise<unknown>) | undefined;
		readonly logInfo?: ((message: string) => void) | undefined;
	},
): Promise<{
	readonly removedDraft: boolean;
	readonly rebuiltDevBundle: boolean;
	readonly reloadedObsidian: boolean;
}>;
