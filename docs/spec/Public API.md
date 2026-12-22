# Rhizome Public Plugin API (`plugin.api`): Specification

## Terminology

Obsidian terms such as note, frontmatter, workspace leaf, and vault are assumed to be understood. Code symbols, file paths, and syntax elements are written as `inline code`. Defined domain terms from `docs/spec/One-time Templates.md` and `docs/spec/Architecture and Code Health Specification.md` (such as `VaultIndexCoordinator`, `ActiveQueryRoster`, `TemplateTargetState`, and `InteractiveRenderBudget`) carry the same meanings here.

- **RhizomePublicApi** is the frozen, SemVer-governed JavaScript/TypeScript object exposed on `app.plugins.plugins['rhizome']?.api` (starting in Rhizome `1.0.0`) allowing third-party Obsidian plugins and scripts to await index readiness and evaluate headless reactive Rhizome templates without touching internal plugin properties.
- **BootReconcileBarrier** is the one-time startup milestone inside `VaultIndexCoordinator` after `waitForVaultReady()` (`metadataCache` resolution + `.obsidian/types.json` hydration) **and** `runStartupReconcile()` (`BodyScanCache` IndexedDB hydration + vault body/prose/mention/export/tree-order reconciliation) have both settled.
- **HeadlessApiRender** is a strictly read-only, in-memory template evaluation (`trigger: 'api'`, `isReactive: true`, `isHeadlessApi: true`) executing synchronous Pass 1 (`parseRhizomeTemplatePass1` with zero disk reads) and `InteractiveRenderBudget`-bounded Pass 2 (`renderParsedRhizomeTemplate`), returning a structured `{ ok, output, diagnostics }` envelope with zero vault mutations, zero `ExportGraph` registrations, and zero `RenderSentinelStore` writes.
- **AckOnNudgeLease** is the self-cleaning reactive subscription protocol governing `onNudge(result, renew)` callbacks: whenever a vault change produces a new output hash, the subscription immediately suspends from `ActiveQueryRoster` evaluation and starts a `RHIZOME_API_NUDGE_LEASE_MS = 5_000` (`5,000 ms`) timer, permanently disposing itself unless the caller invokes `renew()` within that window.

---

## 1. Release Posture, Entry Point, & SemVer Contract

1. **`1.0.0` introduction (held out of `0.9.x`):** `plugin.api` is intentionally absent during the `0.9.x` Community Directory language-stabilization series and ships in **`1.0.0`** once query/template semantics are settled and the lease lifecycle has burned in under Layer 4 Markov soak (`Chunk 6.1`).
2. **Frozen public entry point:**
   - Accessed via `app.plugins.plugins['rhizome']?.api` (or `(app.plugins.getPlugin('rhizome') as { api?: RhizomePublicApi } | null)?.api`).
   - Constructed by `createRhizomePublicApi(...)` in `src/adapters/public-api.ts` (`<= 350` LOC) and attached as a `Object.freeze(...)` `readonly api: RhizomePublicApi` field on `RhizomePlugin` (`src/main.ts <= 250` LOC).
   - All other properties on `RhizomePlugin` remain unsupported private internals.
3. **Zero settings toggles (Principle #9):** The Public API is always available when Rhizome is enabled; it adds zero toggles to `RhizomeSettings`.
4. **SemVer compatibility rule:** From `1.0.0` onward, `docs/api/rhizome.d.ts` is an additive-only contract within `1.x` (`getVersion()` returns `manifest.version`); breaking signature or envelope changes require a major version bump.

---

## 2. Public TypeScript Contract (`docs/api/rhizome.d.ts`)

Because Obsidian community plugins are not distributed via `npm`, Rhizome publishes a standalone, zero-import declaration file at `docs/api/rhizome.d.ts` (referencing no `obsidian` or internal `@core/*` types so consumers can copy it into any TypeScript project without dependency conflicts):

```ts
export interface RhizomeApiDiagnostic {
	readonly severity: 'error' | 'warning';
	readonly code: string;
	readonly issue: string;
	readonly hint?: string;
	readonly line?: number;
	readonly column?: number;
}

export type RhizomeApiRenderEnvelope =
	| {
			readonly ok: true;
			readonly output: string;
			readonly diagnostics: readonly RhizomeApiDiagnostic[];
	  }
	| {
			readonly ok: false;
			readonly output: null;
			readonly diagnostics: readonly RhizomeApiDiagnostic[];
	  };

export type RhizomeApiRenderResult = RhizomeApiRenderEnvelope & {
	/** Immediately cancels the `onNudge` subscription (idempotent no-op if already disposed or when `onNudge` was omitted). */
	readonly unsubscribe: () => void;
};

export type RhizomeApiNudgeCallback = (
	result: RhizomeApiRenderEnvelope,
	renew: () => void,
) => void;

export interface RhizomeApiReadyOptions {
	/** Optional AbortSignal to cancel waiting before `onReady` resolves. */
	readonly signal?: AbortSignal;
}

export interface RhizomeApiRenderOptions {
	/** Optional vault-relative note path used to resolve `this`, relative links, `| content` recursion, and spatial filters. */
	readonly from?: string;
	/** Optional AbortSignal to cancel an in-flight `render()` call and automatically dispose any `onNudge` subscription. */
	readonly signal?: AbortSignal;
}

export interface RhizomePublicApi {
	/** Shipped Rhizome SemVer string matching `manifest.json` (for example, `"1.0.0"`). */
	getVersion(): string;
	/** `true` once the initial startup reconcile barrier has completed (stays `true` across subsequent manual `rebuildIndex()` runs). */
	readonly isReady: boolean;
	/** Resolves (and invokes `callback`, if provided) once Rhizome's initial index hydration and vault reconciliation have completed. */
	onReady(callback?: () => void, options?: RhizomeApiReadyOptions): Promise<void>;
	/** Evaluates raw Rhizome template/query source headlessly in read-only reactive mode, optionally subscribing to output-hash-gated updates. */
	render(
		source: string,
		options?: RhizomeApiRenderOptions,
		onNudge?: RhizomeApiNudgeCallback,
	): Promise<RhizomeApiRenderResult>;
}
```

### 2.1 Automated `.d.ts` Signature Consistency Gate

`tests/unit/public-api-dts-parity.test.ts` parses `docs/api/rhizome.d.ts` and `src/adapters/public-api.ts` with the TypeScript compiler API (`import ts from 'typescript'`) during `npm test` (and `preversion`) and asserts 1:1 parity across:

1. Exported type/interface names (`RhizomePublicApi`, `RhizomeApiRenderOptions`, `RhizomeApiReadyOptions`, `RhizomeApiNudgeCallback`, `RhizomeApiRenderResult`, `RhizomeApiRenderEnvelope`, `RhizomeApiDiagnostic`).
2. `RhizomePublicApi` member names, parameter optionality, and normalized parameter/return type texts.
3. Zero `import` statements inside `docs/api/rhizome.d.ts`.

---

## 3. Readiness Barrier & `rebuildIndex()` Semantics

### 3.1 Two-Stage Startup Barrier (`onReady` & `isReady`)

1. **Resolution milestone:** `VaultIndexCoordinator` exposes a dedicated `waitForStartupReconcile(signal?: AbortSignal): Promise<void>` promise that resolves **only after** both:
   - `waitForVaultReady()` (`metadataCache` resolved + `VaultPropertyTypeStore.ensureFresh()`), **and**
   - `runStartupReconcile()` (`BodyScanCache` IndexedDB hydration + vault body, prose, task, tree-order, mention, and `ExportGraph` reconciliation) have finished.
2. **Late-caller & callback behavior:**
   - Before `BootReconcileBarrier` resolves, `api.isReady` is `false`. Once resolved, `api.isReady` transitions monotonically to `true` for the remainder of the plugin session (until `Plugin.onunload()`).
   - If `api.isReady === true` when `onReady(cb, { signal })` is called (and `signal?.aborted` is not true), `cb` is scheduled via `queueMicrotask` and the returned `Promise<void>` resolves cleanly.
   - If `signal` aborts—or `RhizomePlugin.onunload()` runs—before readiness completes, `cb` is **not** invoked and the returned `Promise` rejects with a standard `AbortError` (`DOMException('Aborted', 'AbortError')`).
   - Exceptions thrown inside a caller's `callback` are caught and logged via `LoggerPort` (`source: 'api.onReady'`) so one faulty third-party listener never breaks sibling `onReady` waiters or Rhizome boot.

### 3.2 Behavior Across Forced `rebuildIndex()`

1. **One-time boot barrier:** Manual **Rebuild index** (`VaultIndexCoordinator.rebuildIndex()`) does **not** flip `api.isReady` back to `false` and does **not** re-fire `onReady` callbacks.
2. **In-flight rebuild queueing:** `VaultIndexCoordinator` tracks `activeRebuildPromise: Promise<void> | null` across `clear()` $\to$ `reconcileVaultBodies()`. Any `api.render(...)` call arriving while `activeRebuildPromise !== null` awaits `activeRebuildPromise` (observing `options?.signal`) before running Pass 1.5 queries so callers experience at most a longer response time and **never** observe an empty half-cleared index.
3. **Post-rebuild reactive nudge:** When `rebuildIndex()` finishes, `activeQueryRoster.nudge()` re-evaluates active API subscriptions and fires `onNudge` strictly on those whose rendered output hash changed.

---

## 4. Headless Reactive Evaluation (`render`)

### 4.1 Input Contract & Host Context (`from`)

1. **Raw template body only:** `source` is raw Rhizome template/query source (e.g., `{% query q %}tag == #project{% endquery %}{{ query.q | json }}`)—never an outer ` ```rhizome ` Markdown fence. Passing fenced Markdown fails Pass 1 or renders literal backticks, eliminating `rhizome-sample` or fence-mode ambiguity.
2. **Host resolution (`options?.from`):**
   - When `options?.from` is provided, it is normalized as a vault-relative path (`normalizePath`) and passed as `fromPath` (and `TemplateTargetState.sourcePath` for `this`, relative links, `| content` self-recursion detection, and spatial filters `inside` / `encloses`—matching reactive fenced ` ```rhizome from "<path>" ` semantics), while the codeblock's own Pass-1 authoring file path remains `null` so folder-gated partial/layout rules (`{% mock %}` allowance and `{% query %}` rejection) never fire on `options?.from`.
   - When `options?.from` is omitted, `this` evaluates to `null` (`VACUOUS` in 4VL). One-time trigger globals (`@active`, `@created`, `@selection`, `@selections`, `@clipboard`) always evaluate to `null`/empty in `HeadlessApiRender`.
3. **Zero preview-store leakage:** Even if `options?.from` points inside `Rhizome/templates/`, `Rhizome/partials/`, or `Rhizome/layouts/`, `HeadlessApiRender` forces `isTemplatePreview = false` and never reads `previewInputStore`.

### 4.2 Engine Reuse & Read-Only Tag No-Ops

`HeadlessApiRender` reuses Rhizome's standard `parseRhizomeTemplatePass1` $\to$ `runVaultQuery` $\to$ `renderParsedRhizomeTemplate` pipeline with `trigger: 'api'`, `isReactive: true`, and `isHeadlessApi: true` on `TemplateTargetState` (`InteractiveRenderBudget` enforced; `RenderSentinelStore` skipped because `MarkdownRenderer.render()` is never called):

| Construct                                                                                                   | Headless API Behavior                                                                                                                                                                  |
| :---------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{% query %}`, `{{ ... }}`, Liquid control flow, `\| json`, `\| table`, `\| list`, `\| content`, `\| tasks` | Full reactive evaluation (including `\| icon` inline `<svg class="rhizome-icon">` via `IconPort` and `\| visualize` fenced ` ```mermaid ` emission).                                   |
| `{% import %}` / `@import.<path>` / `rhizome.*`                                                             | Allowed (reads live vault exports via `ExportValueCache` and tracks upstream export dependencies for reactive nudges).                                                                 |
| `{% export %}`                                                                                              | **Pure no-op:** Emits `""`, registers zero declarations in `ExportGraph`, and emits zero clash diagnostics.                                                                            |
| `{% render %}` (partials)                                                                                   | **Pure no-op:** Emits `""` and performs zero Pass-1/Pass-2 disk reads under `partials/`.                                                                                               |
| `{% layout %}` / `{% block %}`                                                                              | **Pure no-op on layout:** Skips loading external `layouts/` files (zero disk reads, zero `ActiveQueryRoster.onReset` file-watch coupling) and renders inline template tokens directly. |
| `{% mock %}`                                                                                                | **Rejected in Pass 1 (`TEMPLATE_SYNTAX_ERROR`):** Permitted strictly inside `.md` files authored in `partialsFolder` and `layoutsFolder` (regardless of `options?.from`).              |
| `{% target %}`, `{% frontmatter %}`, `{% prompt %}`, `{% suggest %}`, `{% cursor %}`                        | **Pure no-op** via existing `state.isReactive === true` guards (`@active`, `@created`, `@selection`, `@selections`, `@clipboard` evaluate to empty/`null`).                            |

### 4.3 Structured Envelope Semantics (Principle #2: _Judge, Don't Sentence_)

- **Success (including non-fatal warnings):** When Pass 1 and Pass 2 complete without `'error'`-severity diagnostics, returns `{ ok: true, output: renderedString, diagnostics }` (never injecting `[!warning]` or `[!danger]` Obsidian callout Markdown into `output`, so JSON/CSV consumers can parse `output` directly).
- **Failure (Pass-1 syntax/validation error, Pass-1.5 query error, or Pass-2 runtime/`InteractiveRenderBudget` error):** Returns `{ ok: false, output: null, diagnostics }` where `diagnostics` contains at least one `{ severity: 'error', code, issue, ... }` entry. `render()` resolves to `{ ok: false, ... }` on authoring/template errors and rejects its `Promise` **only** if aborted via `options?.signal` or called after `Plugin.onunload()`.

---

## 5. Reactive Subscription & Ack-on-Nudge Lease Lifecycle

```mermaid
sequenceDiagram
    participant P as 3rd-Party Plugin
    participant API as Rhizome Public API
    participant Roster as ActiveQueryRoster

    P->>API: onReady(cb)
    Note over API: Waits for metadataCache + types.json<br/>+ BodyScanCache IDB hydrate & reconcile
    API-->>P: cb() invoked

    P->>API: render(code, { from }, onNudge)
    Note over API: Pass 1 (sync, no-op layout/render/export)<br/>Pass 1.5 (runVaultQuery, awaits any active rebuild)<br/>Pass 2 (isReactive: true, no-op target/frontmatter/prompt)
    API->>Roster: Register subscription (tracks lastOutputHash)
    API-->>P: { ok: true, output: "...", diagnostics: [], unsubscribe }

    Note over Roster: Vault note changes (or rebuildIndex finishes)
    Roster->>API: Payload changed -> re-run Pass 2
    Note over API: Compare newOutputHash !== lastOutputHash
    API->>Roster: Suspend subscription & start 5,000 ms timer
    API->>P: onNudge(newResult, renew)
    alt Caller calls renew() within 5,000 ms
        P->>API: renew()
        API->>Roster: Clear timer & resume subscription
    else 5,000 ms elapses without renew() (or unsubscribe / signal.abort)
        Note over API,Roster: Subscription permanently disposed
    end
```

### 5.1 Output-Hash Gating

1. When `onNudge` is omitted, `render()` performs a one-shot evaluation, registers zero `ActiveQueryRoster` or `ExportGraph` listeners, and returns a no-op `unsubscribe`.
2. When `onNudge` is provided (and `!options?.signal?.aborted`), `render()` computes `lastEmittedHash = hashEnvelope({ ok, output, diagnostics })` (FNV-1a / fast deterministic hash over `ok`, `output`, and serialized `diagnostics`) and registers a reactive entry in `ActiveQueryRoster` (including `contentReadPaths`, `TaskBlockIndex` IDs, `usesFileNnOrder`, `usesProse`, `usesMentions`, and upstream `@import` paths).
3. On subsequent vault nudges:
   - First-level gate: `ActiveQueryRoster` skips Pass 2 completely when input query/extra hashes are unchanged.
   - Second-level gate: When Pass 2 runs, `newHash = hashEnvelope(nextEnvelope)` is compared against `lastEmittedHash`. **If `newHash === lastEmittedHash`, `onNudge` is NOT called** and the subscription remains quietly active.

### 5.2 `5,000 ms` Ack-on-Nudge Lease, Coalescing, & Explicit `unsubscribe`

`export const RHIZOME_API_NUDGE_LEASE_MS = 5_000;`

1. **Suspend & start lease on nudge:** When `newHash !== lastEmittedHash`:
   - `lastEmittedHash` updates to `newHash`.
   - The subscription immediately transitions to `'suspended'` (detached/skipped by `ActiveQueryRoster` so an abandoned caller incurs zero further query/Pass-2 evaluations during the lease window) and starts a `window.setTimeout` timer for `RHIZOME_API_NUDGE_LEASE_MS` (`5,000 ms`, chosen above Chromium's `>= 1,000 ms` background-tab/mobile timer-throttling floor).
   - Rhizome invokes `onNudge(nextEnvelope, renew)` inside a `try/catch` (logging uncaught caller errors to `LoggerPort` `source: 'api.onNudge'`).
2. **Synchronous or async `renew()`:**
   - Calling `renew()` (either synchronously inside `onNudge` or asynchronously within `5,000 ms`) clears the lease timer and re-attaches the subscription to `ActiveQueryRoster`.
   - **Missed-mutation check on async `renew()`:** If vault mutations occurred while the subscription was `'suspended'` between `onNudge` delivery and an asynchronous `renew()` call, `renew()` triggers a single catch-up check so the caller never misses an edit that landed during its `renew()` delay.
   - Calling `renew()` after `unsubscribe()`, `signal` abort, `5,000 ms` expiry, or `Plugin.onunload()` is a safe idempotent no-op.
3. **Explicit good-citizen cleanup:**
   - Calling `res.unsubscribe()` (designed for `component.register(res.unsubscribe)`) or aborting `options.signal` immediately clears any active `5,000 ms` lease timer, detaches from `ActiveQueryRoster` / `ExportGraph`, and marks the subscription permanently `'disposed'`.
   - `RhizomePlugin.onunload()` disposes all active and suspended API leases deterministically, clearing every pending `5,000 ms` timer (`0` leaked timers).
4. **Dev/Soak accounting (`__DEV__`):** Under `if (__DEV__)`, the API controller exposes read-only `activeSubscriptionCount` and `suspendedLeaseCount` accessors (and registers pending Pass-2 evaluations with `devFlushAndSettle()`, while intentionally **not** awaiting the `5,000 ms` caller-owned lease timer in `devFlushAndSettle()`) so Layer 4 Soak Oracle #4 verifies `activeQueryRoster.size === mountedDomBlocks + api.activeSubscriptionCount` and confirms `suspendedLeaseCount -> 0` after `5,000 ms`.

---

## 6. Developer Documentation Boundary (`docs/dev/public-api.md`)

1. **Out of Zensical end-user site (`docs/user/`):** Because third-party plugin integration targets TypeScript/JavaScript plugin developers rather than vault authors, the Public API is **not** added to `docs/user/` or `zensical.toml` (keeping `/llms.txt` and `ai-guide.md` focused strictly on vault authoring without tempting LLMs to write JS plugin code when users ask for Rhizome queries).
2. **Repository developer docs:**
   - `docs/api/rhizome.d.ts` — Copyable zero-dependency TypeScript definitions.
   - `docs/dev/public-api.md` — Concise integration guide covering `onReady`, one-shot vs. reactive `render` (Markdown and `| json` patterns), `this.register(res.unsubscribe)` + `renew()` Ack-on-Nudge lifecycle, no-op tag table, and SemVer stability policy.
   - `README.md` — Adds a single concise bullet/link under developer/documentation signposts pointing plugin authors to `docs/dev/public-api.md` and `docs/api/rhizome.d.ts`.

---

## 7. Decision Records

### `I001` — Reactive Subscription Leak Defense (`Ack-on-Nudge` Lease + `unsubscribe` vs. Unbounded Callbacks or LRU Caps)

```mermaid
flowchart TD
  I001{{"(Rev 1.0)<br/>Issue: How should Rhizome's headless render() API prevent memory and<br/>evaluation leaks from unloaded or forgetful 3rd-party plugin callers<br/>without penalizing long-lived legitimate subscribers?"}}

  I001 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Manual unsubscribe() only<br/>(permanent until caller cleans up)"])
  I001 ip002@==> P002(["REJECTED<br/>(Rev 1.0)<br/>Fixed 64-entry LRU cap or sliding<br/>polling TTL heartbeat"])
  I001 ip003@==> P003(["ACCEPTED<br/>(Rev 1.0)<br/>5,000 ms Ack-on-Nudge suspend/renew() lease<br/>paired with explicit unsubscribe() & AbortSignal"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Zero timer state; familiar<br/>EventEmitter listener signature"]
  P001 con001@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Callers lacked MarkdownRenderChild DOM lifecycle;<br/>forgotten modals/views leak forever until vault close"]

  P002 pro002@-- "+" --> P006["(Rev 1.0 - benefit)<br/>Caps worst-case retained<br/>subscriptions in memory"]
  P002 con002@-. "-" .-> P007["(Rev 1.0 - cost)<br/>64-entry LRU silently evicts innocent long-lived<br/>sidebar plugins watching quiet notes"]
  P002 con003@-. "-" .-> P008["(Rev 1.0 - cost)<br/>Sliding TTL forces callers to run setInterval<br/>heartbeats when the vault is completely idle"]

  P003 pro003@-- "+" --> P009["(Rev 1.0 - benefit)<br/>Zero polling on quiet vaults; suspends immediately<br/>on nudge and reaps dead callers after 5,000 ms"]
  P003 pro004@-- "+" --> P010["(Rev 1.0 - benefit)<br/>5,000 ms clears Chromium >= 1,000 ms background<br/>tab and mobile timer throttling safely"]
  P003 pro005@-- "+" --> P011["(Rev 1.0 - benefit)<br/>unsubscribe() fits Obsidian Component.register()<br/>for 0 ms deterministic teardown by good citizens"]
  P003 con004@-. "-" .-> P012["(Rev 1.0 - cost)<br/>Callers wanting continuous updates must invoke<br/>renew() inside or within 5 s of onNudge"]

  P009 thus001@---> C001("(Rev 1.0)<br/>Unacknowledged nudges suspend from ActiveQueryRoster immediately and dispose at 5,000 ms")
  P011 thus002@---> C002("(Rev 1.0)<br/>render() returns { ok, output, diagnostics, unsubscribe } and honors options.signal")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I001 issue
  class P001,P002 rejected
  class P003 accepted
  class P004,P005,P006,P007,P008,P009,P010,P011,P012 argument
  class C001,C002 consequence
  class pro001,pro002,pro003,pro004,pro005 linkPro
  class con001,con002,con003,con004 linkCon

  ip003@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  pro005@{ animate: true }
  con004@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
```

### `I002` — Headless Tag Surface (`{% render %}`, `{% layout %}`, `{% export %}` No-Ops) & Error Envelope

```mermaid
flowchart TD
  I002{{"(Rev 1.0)<br/>Issue: How should headless API render() handle external template files<br/>(render/layout), ExportGraph declarations, and error reporting?"}}

  I002 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Full async partial/layout disk walks +<br/>rendered [!danger] Markdown error strings"])
  I002 ip002@==> P002(["ACCEPTED<br/>(Rev 1.0)<br/>Sync Pass 1 with no-op render/layout/export +<br/>discriminated { ok, output: string | null, diagnostics }"])

  P002 win001@-- "wins over" --> P001

  P001 pro001@-- "+" --> P003["(Rev 1.0 - benefit)<br/>3rd-party callers can reuse vault<br/>Rhizome/partials/ and layouts/ files"]
  P001 con001@-. "-" .-> P004["(Rev 1.0 - cost)<br/>Requires async Pass-1 disk I/O and onReset<br/>re-parse plumbing on every partial edit"]
  P001 con002@-. "-" .-> P005["(Rev 1.0 - cost)<br/>[!danger] callout strings break JSON.parse()<br/>for programmatic data consumers"]

  P002 pro002@-- "+" --> P006["(Rev 1.0 - benefit)<br/>Reuses sync parseRhizomeTemplatePass1 with zero<br/>disk reads and zero ExportGraph pollution"]
  P002 pro003@-- "+" --> P007["(Rev 1.0 - benefit)<br/>ok: false sets output: null while ok: true<br/>preserves non-fatal Principle #2 warnings"]
  P002 con003@-. "-" .-> P008["(Rev 1.0 - cost)<br/>Plugin authors compose their own<br/>partial/layout strings in JS/TS"]

  P006 thus001@---> C001("(Rev 1.0)<br/>TemplateTargetState.isHeadlessApi short-circuits render, layout, and export in ~15 lines")
  P007 thus002@---> C002("(Rev 1.0)<br/>JSON and Markdown API callers branch cleanly on result.ok without parsing callout prose")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I002 issue
  class P001 rejected
  class P002 accepted
  class P003,P004,P005,P006,P007,P008 argument
  class C001,C002 consequence
  class pro001,pro002,pro003 linkPro
  class con001,con002,con003 linkCon

  ip002@{ animate: true }
  pro002@{ animate: true }
  pro003@{ animate: true }
  con003@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
```
