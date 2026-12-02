export interface ParsedSemver {
	major: number;
	minor: number;
	patch: number;
	raw: string;
}

export interface GitLogCommitRecord {
	hash: string;
	shortHash: string;
	subject: string;
	body: string;
}

export interface CommitLike {
	hash?: string;
	shortHash?: string;
	subject: string;
	body?: string;
}

export type CommitClassification = 'release-chore' | 'breaking' | 'feat' | 'patch';

export interface ComputeNextVersionOptions {
	promote100?: boolean;
	lastTag?: string | null;
}

export interface ReleaseCliArgs {
	dryRun: boolean;
	promote100: boolean;
	notesOnly: boolean;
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
