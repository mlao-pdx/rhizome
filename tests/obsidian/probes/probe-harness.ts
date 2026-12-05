import type { Diagnostic } from '@codemirror/lint';
import type { EditorSelection, EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { App } from 'obsidian';
import type RhizomePlugin from '../../../src/main';

/** Standard machine-readable error codes returned inside `ProbeErrorEnvelope`. */
export type ProbeErrorCode =
	| 'PATH_GUARD_VIOLATION'
	| 'PLUGIN_NOT_LOADED'
	| 'DEV_BUILD_REQUIRED'
	| 'INVALID_INPUT'
	| 'CDP_UNAVAILABLE'
	| 'OVERLAY_NOT_OPEN'
	| 'BLOCKING_MODAL_OPEN'
	| 'PROBE_RUNTIME_ERROR';

/** Window-scoped Electron `webContents.debugger` bridge injected by `obsidian-ctl`. */
export interface ProbeCdpBridge {
	sendCommand<TResult = unknown>(
		method: string,
		params?: Readonly<Record<string, unknown>>,
	): Promise<TResult>;
	suspendFocusEmulation?(): Promise<void>;
	isWindowFocused(): boolean;
	cleanup(): Promise<void>;
}

/** Singleton CodeMirror 6 runtime bridge injected by `obsidian-ctl`. */
export interface ProbeCmBridge {
	forceLinting(view: EditorView): void;
	forEachDiagnostic(
		state: EditorState,
		callback: (diagnostic: Diagnostic, from: number, to: number) => void,
	): void;
	readonly EditorSelection?: typeof EditorSelection | undefined;
	createSelection(
		state: EditorState,
		ranges: ReadonlyArray<{ readonly anchor: number; readonly head?: number | undefined }>,
		mainIndex?: number,
	): EditorSelection;
}

/** Obsidian YAML 1.2 parser bridge injected by `obsidian-ctl`. */
export interface ProbeYamlBridge {
	parseYaml(yaml: string): unknown;
}

/** Successful JSON envelope returned by an `obsidian-ctl` probe. */
export interface ProbeSuccessEnvelope<T> {
	readonly ok: true;
	readonly data: T;
}

/** Structured error payload carried inside `ProbeErrorEnvelope`. */
export interface ProbeErrorDetail {
	readonly code: string;
	readonly message: string;
	readonly stack?: string | undefined;
}

/** Failure JSON envelope returned by an `obsidian-ctl` probe. */
export interface ProbeErrorEnvelope {
	readonly ok: false;
	readonly error: ProbeErrorDetail;
}

/** Discriminated JSON envelope returned by every `obsidian-ctl` probe. */
export type ProbeEnvelope<T> = ProbeSuccessEnvelope<T> | ProbeErrorEnvelope;

/** Execution context injected into every typed probe by `obsidian-ctl`. */
export interface ProbeContext<TInput> {
	readonly app: App;
	readonly input: TInput;
	readonly cdp?: ProbeCdpBridge | undefined;
	readonly cm?: ProbeCmBridge | undefined;
	readonly yaml?: ProbeYamlBridge | undefined;
}

/** Compiled probe wrapper exposing `execute` for `obsidian eval` invocation. */
export interface RegisteredProbe<TInput, TOutput> {
	execute(rawContext: {
		readonly app: App;
		readonly input?: TInput | undefined;
		readonly cdp?: ProbeCdpBridge | undefined;
		readonly cm?: ProbeCmBridge | undefined;
		readonly yaml?: ProbeYamlBridge | undefined;
	}): Promise<ProbeEnvelope<TOutput>>;
}

/** Structured error thrown inside probes to report a specific `ProbeErrorCode`. */
export class ProbeError extends Error {
	readonly code: string;

	constructor(code: ProbeErrorCode | (string & {}), message: string) {
		super(message);
		this.name = 'ProbeError';
		this.code = code;
	}
}

const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:[\\/]/;
const ILLEGAL_PATH_CHAR_RE = /[\\:*?"<>|]/;
const NBSP_CHAR_RE = /[\u00A0\u202F]/g;

function hasControlChars(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) {
			return true;
		}
	}
	return false;
}

function assertSandboxedMutationPath(
	rawPath: unknown,
	rootSegment: 'Test' | 'Documentation',
	configDir: string = '.obsidian',
): string {
	if (typeof rawPath !== 'string') {
		throw new ProbeError(
			'PATH_GUARD_VIOLATION',
			`Mutation target path must be a non-empty string under "${rootSegment}/".`,
		);
	}
	if (hasControlChars(rawPath)) {
		throw new ProbeError(
			'PATH_GUARD_VIOLATION',
			'Mutation target path cannot contain control characters.',
		);
	}

	const normalizedSpaces = rawPath.replace(NBSP_CHAR_RE, ' ').trim();
	if (normalizedSpaces.length === 0) {
		throw new ProbeError(
			'PATH_GUARD_VIOLATION',
			`Mutation target path cannot be empty (must reside under "${rootSegment}/").`,
		);
	}
	if (normalizedSpaces.startsWith('/')) {
		throw new ProbeError(
			'PATH_GUARD_VIOLATION',
			`Mutation target path "${rawPath}" must be vault-relative without a leading "/".`,
		);
	}
	if (
		URL_SCHEME_RE.test(normalizedSpaces) ||
		WINDOWS_DRIVE_RE.test(normalizedSpaces) ||
		ILLEGAL_PATH_CHAR_RE.test(normalizedSpaces)
	) {
		throw new ProbeError(
			'PATH_GUARD_VIOLATION',
			`Mutation target path "${rawPath}" contains disallowed characters or drive/scheme prefixes.`,
		);
	}

	const rawSegments = normalizedSpaces.replace(/\/+$/g, '').split('/');
	const cleanSegments: string[] = [];
	for (let i = 0; i < rawSegments.length; i++) {
		const seg = rawSegments[i]!.trim();
		if (seg.length === 0) {
			throw new ProbeError(
				'PATH_GUARD_VIOLATION',
				`Mutation target path "${rawPath}" contains an empty path segment.`,
			);
		}
		if (seg === '.' || seg === '..' || seg.startsWith('.') || seg.endsWith('.')) {
			throw new ProbeError(
				'PATH_GUARD_VIOLATION',
				`Mutation target path "${rawPath}" cannot contain ".", "..", or dot-prefixed/suffixed segments.`,
			);
		}
		cleanSegments.push(seg);
	}

	const joined = cleanSegments.join('/');
	const normConfigDir = configDir
		.trim()
		.replace(/\\/g, '/')
		.replace(/^\/+|\/+$/g, '')
		.toLowerCase();
	const lowerJoined = joined.toLowerCase();
	if (
		normConfigDir.length > 0 &&
		(lowerJoined === normConfigDir ||
			lowerJoined.startsWith(`${normConfigDir}/`) ||
			normConfigDir.startsWith(`${lowerJoined}/`))
	) {
		throw new ProbeError(
			'PATH_GUARD_VIOLATION',
			`Mutation target path "${joined}" overlaps with vault configDir "${configDir}".`,
		);
	}

	if (
		cleanSegments.length < 2 ||
		cleanSegments[0] !== rootSegment ||
		!joined.startsWith(`${rootSegment}/`)
	) {
		throw new ProbeError(
			'PATH_GUARD_VIOLATION',
			`Mutation target path "${joined}" is outside the "${rootSegment}/" sandbox boundary.`,
		);
	}

	return joined;
}

/**
 * Validates and normalizes a vault-relative mutation target path, enforcing that automated
 * test mutations stay strictly inside `Test/<child...>` and never touch `Rhizome/`,
 * `Documentation/`, `.obsidian/`, hidden dot-segments, or the vault root.
 */
export function assertTestMutationPath(rawPath: unknown, configDir: string = '.obsidian'): string {
	return assertSandboxedMutationPath(rawPath, 'Test', configDir);
}

/**
 * Validates and normalizes a vault-relative documentation target path, enforcing that
 * user-docs sync mutations stay strictly inside `Documentation/<child...>` and never touch
 * `Rhizome/`, `Test/`, `.obsidian/`, hidden dot-segments, or the vault root.
 */
export function assertDocumentationMutationPath(
	rawPath: unknown,
	configDir: string = '.obsidian',
): string {
	return assertSandboxedMutationPath(rawPath, 'Documentation', configDir);
}

interface AppWithPluginRegistry extends App {
	readonly plugins?: {
		readonly plugins?: Readonly<Record<string, unknown>>;
	};
}

/** Looks up the active `RhizomePlugin` instance on `app`, throwing `PLUGIN_NOT_LOADED` if absent. */
export function getRhizomePlugin(app: App, pluginId: string = 'rhizome'): RhizomePlugin {
	const candidate = (app as AppWithPluginRegistry).plugins?.plugins?.[pluginId];
	if (!candidate || typeof candidate !== 'object') {
		throw new ProbeError(
			'PLUGIN_NOT_LOADED',
			`Rhizome plugin ("${pluginId}") is not loaded in vault "${app.vault.getName()}".`,
		);
	}
	return candidate as RhizomePlugin;
}

/**
 * Looks up `RhizomePlugin` and verifies that `__DEV__`-guarded `devFlushAndSettle()` is present,
 * throwing `DEV_BUILD_REQUIRED` if the vault is currently running a production `main.js` bundle.
 */
export function requireDevRhizomePlugin(
	app: App,
	pluginId: string = 'rhizome',
): RhizomePlugin & { devFlushAndSettle: NonNullable<RhizomePlugin['devFlushAndSettle']> } {
	const plugin = getRhizomePlugin(app, pluginId);
	if (typeof plugin.devFlushAndSettle !== 'function') {
		throw new ProbeError(
			'DEV_BUILD_REQUIRED',
			'Rhizome is loaded from a production build without devFlushAndSettle(). Build a dev bundle before running live probes.',
		);
	}
	return plugin as RhizomePlugin & {
		devFlushAndSettle: NonNullable<RhizomePlugin['devFlushAndSettle']>;
	};
}

/** Wraps a typed probe handler so execution always resolves to a JSON-serializable `ProbeEnvelope`. */
export function defineProbe<TInput = Record<string, never>, TOutput = unknown>(
	handler: (ctx: ProbeContext<TInput>) => TOutput | Promise<TOutput>,
): RegisteredProbe<TInput, TOutput> {
	return {
		async execute(rawContext: {
			readonly app: App;
			readonly input?: TInput | undefined;
			readonly cdp?: ProbeCdpBridge | undefined;
			readonly cm?: ProbeCmBridge | undefined;
			readonly yaml?: ProbeYamlBridge | undefined;
		}): Promise<ProbeEnvelope<TOutput>> {
			try {
				const data = await handler({
					app: rawContext.app,
					input: (rawContext.input ?? {}) as TInput,
					...(rawContext.cdp !== undefined ? { cdp: rawContext.cdp } : {}),
					...(rawContext.cm !== undefined ? { cm: rawContext.cm } : {}),
					...(rawContext.yaml !== undefined ? { yaml: rawContext.yaml } : {}),
				});
				return { ok: true, data };
			} catch (err: unknown) {
				if (err instanceof ProbeError) {
					return {
						ok: false,
						error: {
							code: err.code,
							message: err.message,
							...(typeof err.stack === 'string' ? { stack: err.stack } : {}),
						},
					};
				}
				const message = err instanceof Error ? err.message : String(err);
				return {
					ok: false,
					error: {
						code: 'PROBE_RUNTIME_ERROR',
						message,
						...(err instanceof Error && typeof err.stack === 'string'
							? { stack: err.stack }
							: {}),
					},
				};
			}
		},
	};
}
