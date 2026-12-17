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
export const AI_GUIDE_START_MARKER: '<!-- ai-guide-release:start -->';
export const AI_GUIDE_END_MARKER: '<!-- ai-guide-release:end -->';
export const DEFAULT_DOCS_SITE_URL: 'https://mlao-pdx.github.io/rhizome/';
export const MAX_DUCK_AI_URL_LENGTH: 600;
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
export function buildDuckAiPrefillUrl(prompt: string): string;
export function formatAiGuideReleaseBlock(version: string, siteUrl?: string): string;
export function updateAiGuideReleaseBlock(
	markdown: string,
	version: string,
	siteUrl?: string,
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
