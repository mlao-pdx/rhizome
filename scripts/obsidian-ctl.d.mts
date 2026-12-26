import type {
	ProbeCdpBridge,
	ProbeCmBridge,
	ProbeContext,
	ProbeEnvelope,
	ProbeYamlBridge,
} from '../tests/obsidian/probes/probe-harness';

export type { ProbeCdpBridge, ProbeCmBridge, ProbeContext, ProbeEnvelope, ProbeYamlBridge };

export const DEFAULT_VAULT: 'obsidian-narradin';
export const DEFAULT_CLI_TIMEOUT_MS: number;
export const DEFAULT_PREFLIGHT_TIMEOUT_MS: number;
export const DEFAULT_PREFLIGHT_RETRIES: number;
export const DEFAULT_PREFLIGHT_RETRY_DELAY_MS: number;
export const DEFAULT_CLI_MAX_BUFFER_BYTES: number;

export type ExecFileLike = (
	file: string,
	args: readonly string[],
	options: { encoding: 'utf8'; timeout: number; maxBuffer: number; killSignal?: string },
	callback: (error: Error | null, stdout: string, stderr: string) => void,
) => unknown;

export class ObsidianCtlError extends Error {
	readonly code: string;
	readonly stdout: string;
	readonly stderr: string;
	readonly exitCode: number | null;
	readonly envelope: unknown;

	constructor(
		code: string,
		message: string,
		details?: {
			readonly stdout?: string | undefined;
			readonly stderr?: string | undefined;
			readonly exitCode?: number | null | undefined;
			readonly envelope?: unknown;
			readonly cause?: unknown;
		},
	);
}

export interface ExecObsidianCliOptions {
	readonly vault?: string | undefined;
	readonly timeoutMs?: number | undefined;
	readonly maxBufferBytes?: number | undefined;
	readonly execFileImpl?: ExecFileLike | undefined;
}

export interface ExecObsidianCliResult {
	readonly stdout: string;
	readonly stderr: string;
	readonly args: string[];
}

export interface BundleProbeOptions {
	readonly repoRoot?: string | undefined;
	readonly useCache?: boolean | undefined;
}

export interface BundleProbeResult {
	readonly code: string;
	readonly entryPath: string;
	readonly fromCache: boolean;
}

export interface RunProbeOptions extends ExecObsidianCliOptions {
	readonly repoRoot?: string | undefined;
	readonly throwOnError?: boolean | undefined;
	readonly useCache?: boolean | undefined;
}

export interface EnsureVaultReadyOptions {
	readonly vault?: string | undefined;
	readonly pingTimeoutMs?: number | undefined;
	readonly retries?: number | undefined;
	readonly retryDelayMs?: number | undefined;
	readonly failOnBlockingModal?: boolean | undefined;
	readonly execFileImpl?: ExecFileLike | undefined;
}

export interface EnsureVaultReadyResult {
	readonly ready: boolean;
	readonly vaultName: string;
	readonly closedSettings: boolean;
	readonly dismissedModals: string[];
	readonly blockingModals: string[];
	readonly attempts: number;
}

export interface ReloadPluginOptions extends ExecObsidianCliOptions {
	readonly repoRoot?: string | undefined;
	readonly buildDev?: boolean | undefined;
	readonly buildOutfile?: string | undefined;
	readonly skipPreflight?: boolean | undefined;
	readonly settleAfterReload?: boolean | undefined;
	readonly pingTimeoutMs?: number | undefined;
	readonly retries?: number | undefined;
}

export interface ReloadPluginResult {
	readonly pluginId: string;
	readonly reloadStdout: string;
	readonly devErrors: string;
	readonly dismissedModals: string[];
	readonly settled: boolean;
}

export type ParsedCtlCliArgs =
	| { readonly mode: 'help' }
	| { readonly mode: 'build-dev' }
	| {
			readonly mode: 'preflight';
			readonly timeoutMs: number | undefined;
			readonly retries: number | undefined;
	  }
	| {
			readonly mode: 'probe';
			readonly target: string;
			readonly input: unknown;
			readonly timeoutMs: number | undefined;
	  }
	| { readonly mode: 'settle'; readonly timeoutMs: number | undefined }
	| {
			readonly mode: 'reload';
			readonly buildDev: boolean;
			readonly timeoutMs: number | undefined;
	  }
	| { readonly mode: 'cli'; readonly cliArgs: string[] };

export function clearProbeBundleCache(): void;
export function isCleanDevErrorsOutput(rawStdout: string): boolean;
export function execObsidianCli(
	args: readonly string[],
	options?: ExecObsidianCliOptions,
): Promise<ExecObsidianCliResult>;
export function resolveProbeEntryPath(probeNameOrPath: string, repoRoot?: string): string;
export function bundleProbeSource(
	probeNameOrPath: string,
	options?: BundleProbeOptions,
): Promise<BundleProbeResult>;
export function buildProbeEvalExpression(bundledCode: string, input?: unknown): string;
export function parseEvalEnvelopeOutput(rawStdout: string): ProbeEnvelope<unknown>;
export function runProbe<TOutput = unknown>(
	probeNameOrPath: string,
	input?: unknown,
	options?: RunProbeOptions,
): Promise<ProbeEnvelope<TOutput>>;
export function buildPreflightEvalExpression(): string;
export function ensureVaultReady(
	options?: EnsureVaultReadyOptions,
): Promise<EnsureVaultReadyResult>;
export function buildDevPluginBundle(options?: {
	readonly repoRoot?: string | undefined;
	readonly outfile?: string | undefined;
}): Promise<{ readonly outfile: string }>;
export function reloadPluginInObsidian(options?: ReloadPluginOptions): Promise<ReloadPluginResult>;
export function parseCtlCliArgs(argv: readonly string[]): ParsedCtlCliArgs;
export function formatUsageText(): string;
export function runObsidianCtlCli(
	argv: readonly string[],
	io?: {
		readonly repoRoot?: string | undefined;
		readonly vault?: string | undefined;
		readonly execFileImpl?: ExecFileLike | undefined;
		readonly stdout?: ((text: string) => void) | undefined;
		readonly stderr?: ((text: string) => void) | undefined;
	},
): Promise<number>;
