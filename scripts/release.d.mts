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
