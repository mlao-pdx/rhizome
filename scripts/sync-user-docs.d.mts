import type { ExecFileLike } from './obsidian-ctl.mjs';
import type {
	UserDocsBinaryEntry,
	UserDocsDriftIssue,
	UserDocsMarkdownEntry,
	UserDocsSyncOutput,
} from '../tests/obsidian/probes/user-docs-sync';

export type { UserDocsBinaryEntry, UserDocsDriftIssue, UserDocsMarkdownEntry, UserDocsSyncOutput };

export const DEFAULT_SYNC_TIMEOUT_MS: number;
export const MAX_PROBE_PAYLOAD_BYTES: number;

export class SyncUserDocsError extends Error {
	readonly code: string;
	readonly drift: readonly unknown[] | null;

	constructor(
		code: string,
		message: string,
		details?: {
			readonly cause?: unknown;
			readonly drift?: readonly unknown[] | undefined;
		},
	);
}

export function splitSourceMarkdownFrontmatter(rawMarkdown: string): {
	readonly rawYaml: string | null;
	readonly body: string;
};

export function formatSourceProvenanceStamp(sourceRelPath: string): string;

export function mapDocsUserRelativePath(relInsideDocsUser: string): {
	readonly vaultPath: string;
	readonly role: 'prose' | 'example' | 'asset';
};

export function detectFrontmatterIsolationFlag001(
	rawYaml: string | null,
	sourceRelPath: string,
): boolean;

export function detectLiveHostInlineExpressions(markdownBody: string): boolean;

export function buildUserDocsManifest(repoRoot?: string): {
	readonly markdownEntries: UserDocsMarkdownEntry[];
	readonly binaryEntries: UserDocsBinaryEntry[];
};

export type ParsedSyncDocsCliArgs =
	| { readonly mode: 'help' }
	| { readonly mode: 'sync' | 'check'; readonly timeoutMs: number | undefined };

export function parseSyncDocsCliArgs(argv: readonly string[]): ParsedSyncDocsCliArgs;
export function formatSyncDocsUsageText(): string;

export function executeUserDocsPipeline(options: {
	readonly mode: 'sync' | 'check';
	readonly repoRoot?: string | undefined;
	readonly vault?: string | undefined;
	readonly timeoutMs?: number | undefined;
	readonly execFileImpl?: ExecFileLike | undefined;
}): Promise<UserDocsSyncOutput>;

export function runSyncUserDocsCli(
	argv: readonly string[],
	io?: {
		readonly repoRoot?: string | undefined;
		readonly vault?: string | undefined;
		readonly execFileImpl?: ExecFileLike | undefined;
		readonly stdout?: ((text: string) => void) | undefined;
		readonly stderr?: ((text: string) => void) | undefined;
	},
): Promise<number>;
