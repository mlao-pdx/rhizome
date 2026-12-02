export interface ParsedSemver {
	major: number;
	minor: number;
	patch: number;
	raw: string;
}

export interface CommitLike {
	hash?: string;
	shortHash?: string;
	subject: string;
	body?: string;
}

export type CommitClassification = 'release-chore' | 'breaking' | 'feat' | 'fix' | 'perf' | 'other';

export type ReleaseSectionTitle =
	'Breaking changes' | 'Features' | 'Fixes' | 'Performance improvements';

export interface ReleaseNotesSection {
	title: ReleaseSectionTitle;
	body: string;
}

export interface ParsedReleaseNotesDraft {
	summary: string;
	sections: ReleaseNotesSection[];
}

export interface ExtractChangelogNotesOptions {
	fromTag?: string | null;
	toTag: string;
}

export const README_SUMMARY_START_MARKER: '<!-- release-summary:start -->';
export const README_SUMMARY_END_MARKER: '<!-- release-summary:end -->';
export const DEFAULT_CHANGELOG_PREAMBLE: string;
export const ALLOWED_RELEASE_SECTIONS: readonly [
	'Breaking changes',
	'Features',
	'Fixes',
	'Performance improvements',
];

export function parseSemver(version: string): ParsedSemver | null;
export function compareSemver(a: string, b: string): number;
export function classifyCommit(commit: CommitLike): CommitClassification;
export function parseReleaseNotesDraft(rawMarkdown: string): ParsedReleaseNotesDraft;
export function renderReleaseNotesEntry(parsedDraft: ParsedReleaseNotesDraft): string;
export function formatReadmeReleaseCallout(version: string, summary: string): string;
export function formatChangelogReleaseBlock(
	version: string,
	isoDate: string,
	parsedDraft: ParsedReleaseNotesDraft,
): string;
export function collectCommitNoteSections(commits: readonly CommitLike[]): ReleaseNotesSection[];
export function buildAutoReleaseNotesDraft(
	nextVersion: string,
	commits: readonly CommitLike[],
): string;
export function updateReadmeReleaseSummary(
	readmeMarkdown: string,
	version: string,
	summary: string,
): string;
export function prependChangelogRelease(
	changelogMarkdown: string,
	version: string,
	isoDate: string,
	parsedDraft: ParsedReleaseNotesDraft,
): string;
export function extractChangelogNotes(
	changelogMarkdown: string,
	options: ExtractChangelogNotesOptions,
): string | null;
