# noSoEasilyDistracted — Task Handoff Record

Persistent development progress record for AI coding agents. Factual and concise. Updated after each completed task.

## 1. Current Project State

- **Repository**: `notSoEasilyDistracted` at `C:\Users\vansh\OneDrive\Desktop\GitHub\notSoEasilyDistracted-background-integration`
- **Current branch**: `feature/background-integration`
- **Remote**: `https://github.com/mynamevansh/notSoEasilyDistracted.git`
- **Last commit / integration base**: `1cb9953bbf78190964b26da812a65604778624ea`
- **Current development phase**: Shared background integration hardening
- **Current active task**: Shared background integration and reliability hardening are complete on this branch. V2 is authoritative; supported V1 website-management operations remain available through the compatibility boundary with their response protocol and permanent-delete semantics preserved.
- **Completed background work**: Policy and tab-inventory synchronization pending states are persisted independently. Each successful component refresh clears only its own state; startup recovers outstanding work, partial retries retain other pending work, and synchronization-only retry does not repeat committed mutations.
- **Latest verification**: `npm test` passed 25 files: 750 passed, 2 skipped. `npm run typecheck`, `npm run lint`, `npm run build` (production build), and `git diff --check` passed. These are the latest recorded results; tests were not rerun for documentation-only updates.
- **Remaining work**: Browser DNR synchronization and actual Chrome rule installation/removal are not implemented. Chrome runtime behavior, browser-side cleanup acknowledgement, and popup/dashboard runtime behavior remain unverified.
- **Next task**: Treat browser DNR synchronization as a separate task, with a confirmed Chrome API synchronization contract and runtime verification plan.

## 2. Completed Tasks

### Independent Background Synchronization Pending-State Reliability

- Root cause: a process-local shared Boolean was overwritten by each refresh attempt. A policy-only success could set it false while a prior inventory failure remained outstanding.
- Replaced the shared Boolean with two persisted pending flags: `policyPending` and `tabInventoryPending`. The new `BackgroundSynchronizationRepository` uses the existing `chrome.storage.local` area with a namespaced key; it is not a second database. State is version-validated and repository operations are serialized.
- A committed mutation persists its required pending flags before attempting follow-up work. Policy success clears only `policyPending`; inventory success clears only `tab inventory pending`. Failed work remains persisted. Normal category mutations do not attempt unrelated pending inventory work, and responses include independent `pending` values plus `pendingStatePersisted`.
- Startup checks persisted state and retries only outstanding components. If no work is pending, it retains the existing startup behavior and requests both initial refreshes. The explicit `RETRY_BACKGROUND_SYNCHRONIZATION` operation reads pending state and does not repeat the mutation. A synchronization queue prevents concurrent or repeated retries from duplicating component work.
- If storage cannot be read or pending state cannot be persisted, the response reports synchronization failure and `pendingStatePersisted: false`; in-memory flags are retained for same-worker retry. Durability cannot be guaranteed while Chrome storage itself is unavailable. Restart recovery is verified for successfully persisted pending state.
- Tests added/extended:
  - Dispatcher tests cover policy success/inventory failure, later policy-only mutation preserving inventory pending, each partial retry outcome, startup retry of only persisted outstanding work, concurrent retry serialization, and no repeated target mutation.
  - Repository tests verify persistence across new repository instances (restart simulation) and serialized concurrent updates retaining both flags.
- Focused command: `npm test -- --pool=threads --maxWorkers=1 tests/background-message-dispatcher.test.ts tests/background-synchronization-repository.test.ts tests/background-manager.test.ts` — 3 files passed, 27 tests passed.
- Full verification:
  - `npm test` — 25 files passed, 750 passed, 2 skipped.
  - `npm run typecheck` — passed.
  - `npm run lint` — passed.
  - `npm run build` — passed.
  - `npx eslint src/background/index.ts src/storage/background-synchronization-repository.ts src/types/messages.ts tests/background-message-dispatcher.test.ts tests/background-synchronization-repository.test.ts` — passed.
  - `git diff --check` — passed.
- Browser DNR synchronization and actual Chrome rule installation/removal remain unimplemented and unverified. A generated blocking policy snapshot is not evidence that Chrome rules are installed.
- Overall project completion remains approximately 43% provisional; reliability work does not count as completion of browser blocking.

### V1 Compatibility and Background Integration Hardening

- Added additive mutation synchronization status to V1 and V2 success responses: `mutationCommitted`, `synchronization`, and `retry`. Existing callers continue to receive the original `ok`, `type`, `operation`, and `data` fields. Storage failures remain error responses; committed mutations do not become mutation errors when policy or tab-inventory refresh fails.
- Added `RETRY_BACKGROUND_SYNCHRONIZATION` to the target-management request contract. The retry path reruns policy snapshot and tab-inventory follow-up work only; it never repeats the original mutation. Startup also retries follow-up synchronization because it calls the same refresh path.
- Kept mixed V1/V2 list behavior explicit: `GET_WEBSITES` returns `unsupported-message` when any target cannot be represented faithfully as V1. No partial list is exposed, so existing consumers cannot mistake a filtered list for a complete website database.
- Made target reads reconcile persisted DNR ownership against authoritative V2 target storage. DNR-dependent target mutations and permanent deletion perform reconciliation before allocation or deletion-dependent work. If reconciliation persistence fails, dependent operations fail; they are not allowed to continue against uncertain ownership state.
- Permanent-deletion recovery no longer relies solely on an in-memory flag. Target deletion persists V2 target removal first; subsequent reads and newly created service instances reconcile active assignments for missing targets into retired assignments, preserving `managedRuleIds` and unrelated records. Existing V4 registry state is sufficient; no schema change or second database was introduced.
- Browser DNR synchronization was not implemented. Registry retirement does not prove that Chrome rules were removed.
- Files changed: `src/background/index.ts`, `src/services/target-management-service.ts`, `src/types/messages.ts`, `tests/background-message-dispatcher.test.ts`, `tests/website-management-compatibility-adapter.test.ts`, `tests/target-management-service.test.ts`, and `TASK_HANDOFF.md`.
- Focused regression command: `npm test -- --pool=threads --maxWorkers=1 tests/background-message-dispatcher.test.ts tests/website-management-compatibility-adapter.test.ts tests/target-management-service.test.ts` — 3 files passed, 116 tests passed.
- Full verification:
  - `npm test` — 24 files passed, 743 tests passed, 2 skipped.
  - `npm run typecheck` — passed.
  - `npm run lint` — passed.
  - `npm run build` — passed.
  - Targeted ESLint passed for `src/background/index.ts`, `src/background/background-manager.ts`, `src/services/target-management-service.ts`, `src/services/website-management-compatibility-adapter.ts`, `src/types/messages.ts`, `tests/background-message-dispatcher.test.ts`, `tests/website-management-compatibility-adapter.test.ts`, and `tests/target-management-service.test.ts`.
  - `git diff --check` — passed.
- Historical status at that task: follow-up synchronization pending state was process-local. Superseded by **Independent Background Synchronization Pending-State Reliability**, which persists policy and tab-inventory pending flags separately. Neither state represents Chrome DNR installation. Chrome runtime, browser rule installation/removal, and browser-side recovery confirmation remain unverified.
- Overall project completion remains approximately 43% provisional because no complete approved roadmap exists. This task improved reliability but is not counted as browser blocking feature completion.

### Task 5.5.1e — Chrome Event Coordinator

**What was implemented**:
- Pure `recoverCheckpoint()` engine API with separate service-worker restart and browser-startup behavior (`src/engines/usage/usage-accounting-engine.ts:968-1019`)
- Preserve active sessions during service-worker restarts; apply persisted five-minute grace during actual browser startup (engine `isBrowserStartup` branch `usage-accounting-engine.ts:991-1009`; coordinator `startupReason` set only by `runtime.onStartup` `chrome-event-coordinator.ts:129-134`)
- `target-returned` without `target-left` when switching between tabs belonging to the same target (`chrome-event-coordinator.ts:271-283`)
- Exactly one `ChromeEventCoordinator` instance, owned by `BackgroundManager` (module-level singleton `chromeEventCoordinator` `chrome-event-coordinator.ts:343`; `BackgroundManager.coordinator` `background-manager.ts:20,34`)
- Chrome event listeners registered synchronously during module evaluation; events queued until `start()` completes, then processed in order (`chrome-event-coordinator.ts:38-47`, `136-145`, `50-62`)
- Background-tab navigation never changes active-tab attribution (`handleCommitted` early return `chrome-event-coordinator.ts:95-100`)
- Pause accounting when active-tab/target resolution uncertain; no incorrect attribution (`reconcileActiveTab` `chrome-event-coordinator.ts:174-291`)
- `Date.now()` consistently for persisted timestamps; no browser/service-worker downtime charged (`recover()` `chrome-event-coordinator.ts:74`, `reconcileActiveTab` `:177`, reset `lastAccountedAt` without charging gap `:81-84`)
- No broad `tabs` permission; manifest uses `["storage", "idle", "webNavigation"]` (`public/manifest.json:14`)
- DNR operations read-only; no blocking-rule synchronization
**Files modified** (pre-existing, untouched by this task):
- `public/manifest.json` — added `idle`, `webNavigation` permissions
- `src/background/background-manager.ts` — owns coordinator instance
- `src/background/index.ts` — initializes background manager

**Files added** (new, untracked):
- `src/background/chrome-event-coordinator.ts`
- `src/engines/usage/usage-accounting-engine.ts`
- `src/types/usage-data.ts`
- `src/storage/usage-data-repository.ts`
- `src/services/target-management-service.ts`
- `src/storage/dnr-ownership-registry-repository.ts`
- `src/engines/blocking/target-resolver.ts`
- `tests/chrome-event-coordinator.test.ts`
- `tests/usage-accounting-engine.test.ts`
- Plus supporting test files for DNR/target/repository

**Important technical decisions**:
- Single coordinator instance shared via module export; `BackgroundManager` owns it via constructor injection with default singleton
- Event listeners registered in constructor at module evaluation time; `processing` promise chain serializes all reconciles
- `recoverCheckpoint` is pure (no side effects); coordinator persists results via `repository.updateData`
- Five-minute grace (`USAGE_SESSION_GRACE_PERIOD_MS`) applied only on browser startup (`runtime.onStartup`), not service-worker restart

**Tests executed and results**:
- Focused: `tests/chrome-event-coordinator.test.ts` — 17 passed; `tests/usage-accounting-engine.test.ts` — 41 passed (58 total, 0 failed)
- Full suite: 20 files, 671 tests passed, 0 failed
- Typecheck (`tsc -b --pretty`): passed
- Lint (`eslint .`): passed
- Build (`tsc -b && vite build`): passed

### Task 5.5.1f — Usage Coordinator Reliability Audit (read-only)

**What was done**: Read-only technical audit of Phase 5 usage tracking. No code changes.

**Findings** (recorded for future implementation):
- F2 (High): Event state mutated outside serial queue; rapid events can lose/misattribute intervals
- F3 (High): `tabUrls` in-memory lost on service-worker restart; no `tabs` permission to rebuild; incorrect grace/session end risk
- F7 (Low): `targetPaused` lacks checkpoint target validation; `paused()` clears identity for all pause reasons; `-1` tab/window contexts rejected by engine
- F1/F4/F5/F6 (Low): local-date UTC vs local mismatch; idle-query failures silently skip; `documentId` unused; startup recovery missing active-session/target cross-check

**Files affected**: none (audit only)

### Task 5.5.1f.2 — Design Corrections (read-only)

**What was done**: Corrected designs for F2, F3, F7. No code changes.

**Designs recorded**:
- F2: Immutable event snapshots captured at fire time; canonical state mutated only inside serialized queue in `applyEvent`; each reconcile uses state after its own event
- F3: Explicit tab-confidence levels (`Unknown | Partial | Reconciled`); complete tab visibility not achievable with existing permissions; conservative approach never falsely concludes no same-target tabs remain
- F7: Checkpoint identity rules — Checkpoint A + event B must not overwrite A; null checkpoint + non-null event must not establish unverified target; idle/locked/unfocused pauses preserve identity; corrupt timestamps clear identity safely

**Files affected**: none (design only)

### Task 5.5.1f.7 — Permission and Match-Pattern Design Correction (read-only)

**What was done**: Read-only architecture audit of tab-inventory permission design. Corrected match-pattern finding: `*.example.com` matches both apex and subdomains (MDN WebExtensions spec). No code changes.

**Verified Chrome API behavior** (official docs: match_patterns, permissions reference):
- `*` scheme matches both http and https (single pattern covers both protocols)
- `*.example.com` matches "The given host (and port) and any of its subdomains" — includes apex `example.com` — only ONE pattern needed for registrable-domain
- Path required but ignored for host permissions (use `/*`)
- `optional_host_permissions` is correct manifest key for runtime-requested host permissions
- `chrome.permissions.request()` requires user gesture; only requests origins declared in `optional_host_permissions`; paths ignored when requesting
- `chrome.permissions.getAll()` callable from service worker without gesture

**Corrected pattern table** (derive from `target.domains` in target-resolver.ts:98-107, 209-211):
| Scope | Domain | Required patterns |
|---|---|---|
| `hostname` | `example.com` | `*://example.com/*` |
| `registrable-domain` | `example.com` | `*://*.example.com/*` |
| `service` | `[example.com, api.example.com]` | `*://example.com/*`, `*://api.example.com/*` |

**Preserves `resolveTargetForUrl()` semantics** (target-resolver.ts:220-347): disabled targets skipped (line 288-290); only http/https (line 256-263); exact-hostname vs subtree matching consistent.

**User-gesture architecture** (UI owns permission request; background owns storage):
1. User submits new target in popup/dashboard â†’ UI computes required origin patterns from target scope/domains
2. UI directly calls `chrome.permissions.request({origins: patterns})` (genuine click handler)
3. UI sends permission result (granted/denied) + target operation to background via `chrome.runtime.onMessage` (index.ts:184-234)
4. Background validates and updates target storage (TargetManagementService owns storage — NOT moved to UI)
5. Background reconciles tab inventory via coordinator (chrome-event-coordinator.ts:70-89)

**Permission declaration** (proposed, not yet implemented):
```json
"optional_host_permissions": ["*://*/*"]
```
Broad but optional declaration required because target domains are runtime-discovered; narrower per-target origins requested at runtime via `chrome.permissions.request()`. Per-target static declaration is infeasible for dynamic targets.

**Cannot safely conclude no tabs remain** when: no granted host permission for target; permission revoked; domain discovered before grant; pending navigation with null URL.

**Dependency order**: F2 â†’ F3 â†’ F7. F3 depends on F2's serialized event/query ordering.

**Files affected**: none (audit only). Documentation update only.

### Task 5.5.1f.8 — Final Match-Pattern Correction and Handoff Update (read-only)

**What was done**: Read-only final verification and handoff documentation update. Confirmed f.7 match-pattern correction: `*.example.com` matches apex `example.com` plus subdomains — ONE pattern suffices for registrable-domain targets (MDN WebExtensions spec). No application code changes; no tests run.

**Confirmed match-pattern table** (derive from `target.domains` in target-resolver.ts:98-107, 209-211):
| Scope | Domain | Required patterns |
|---|---|---|
| `hostname` | `example.com` | `*://example.com/*` |
| `registrable-domain` | `example.com` | `*://*.example.com/*` |
| `service` | `[example.com, api.example.com]` | `*://example.com/*`, `*://api.example.com/*` |

**Optional host permission architecture**:
- Manifest: `"optional_host_permissions": ["*://*/*"]` (proposed, not yet implemented)
- Runtime-discovered target domains requested via `chrome.permissions.request({origins: patterns})`
- Paths on origin patterns ignored when requesting (permissions API docs)
- `chrome.permissions.request()` requires genuine user gesture (popup/dashboard click handler)
- `chrome.permissions.getAll()` callable from service worker without gesture

**User-gesture flow** (UI owns permission request; background owns storage):
1. User submits new target â†’ UI computes origin patterns from target scope/domains
2. UI calls `chrome.permissions.request()` directly (genuine click handler)
3. UI sends permission result + target op to background via `chrome.runtime.onMessage` (index.ts:184-234)
4. Background validates and updates target storage (TargetManagementService owns storage — NOT moved to UI)
5. Background reconciles tab inventory via coordinator (chrome-event-coordinator.ts:70-89)

**Dependency order**: F2 â†’ F3 â†’ F7. F2 before F3. F7 independent. F3 requires optional_host_permissions manifest addition + chrome.permissions API usage.

**Remaining runtime-verification requirements**:
- Confirm Chrome matches `*.example.com` against apex `example.com` at runtime (MDN spec says yes; verify)
- Confirm `chrome.permissions.request()` gesture requirement satisfied by popup click handler

**Cannot safely conclude no tabs remain** when: no granted host permission; permission revoked; domain discovered before grant; pending navigation with null URL.

**Files affected**: none (audit/documentation only). `TASK_HANDOFF.md` documentation update only.

### Task 5.5.1f.9-R4 — Correct F2 Queue Reliability Tests

**What was corrected and why**:
- `queue continues after a transient event-processing failure` failed `repository.getData()` before `coordinator.start()`. `start()` calls `recover()` (`chrome-event-coordinator.ts:76-82`, `95-97`), so the throw happened during startup recovery and set `recoveryRequired`. Later reconciles took the pause path (`chrome-event-coordinator.ts:226-230`) and never created the session the test required.
- Replaced that test with two tests. Startup and initial recovery now succeed. The failure is injected only after the queue is processing events.

**Files modified**:
- `tests/chrome-event-coordinator.test.ts`
- `TASK_HANDOFF.md`
- Production source was not modified.

**Important test-design decisions**:
- Queue continuation (`tests/chrome-event-coordinator.test.ts:725`): after a successful start, the next `getData()` throws once inside the first queued reconcile. A tab switch is already queued behind that failure. Assertions require the pre-switch 5s on target-a and the post-switch 5s on target-b (`accumulatedMs` 5000/5000, checkpoint target-b, active tab 2). A stalled queue would charge 10s to target-a and leave target-b at 0.
- Recovery safety (`tests/chrome-event-coordinator.test.ts:777`): after a successful start, the next `updateData()` throws once. `safeUpdateData` wraps that as `PersistenceError` (`chrome-event-coordinator.ts:184-192`) and `recordFailure` sets `recoveryRequired` (`chrome-event-coordinator.ts:179-181`). The test asserts the persisted session, checkpoint target, `accountedThroughTimestampMs`, and daily totals stay at the pre-failure baseline. It does not require a later target-b session, because the pause path skips charging.
- Existing ordering and usage-accounting tests were left in place. Assertions were not relaxed.

**Verification** (this task, working tree):
- `npx vitest run --root . tests/chrome-event-coordinator.test.ts` — 21 passed, 0 failed
- `npx vitest run --root . tests/usage-accounting-engine.test.ts` — 41 passed, 0 failed
- Combined focused run — 62 passed, 0 failed
- `npm test` — 20 files, 675 passed, 0 failed
- `npm run typecheck` (`tsc -b --pretty`) — passed
- `npm run lint` (`eslint .`) — passed
- `npm run build` (`tsc -b && vite build`) — passed

**Remaining issues**:
- A `getData()` failure during `accountInterval` / `accountEvent` is not a `PersistenceError`, so it does not set `recoveryRequired`. If that failed reconcile is the target switch and a later reconcile runs at a later timestamp, the uncheckpointed gap is charged to the previous target. Not changed; production edit needs approval.
- F3 `chrome.permissions.request()` still needs a genuine popup/dashboard click. Host-permission revocation still needs runtime verification.

**Status reconciliation**: F2 is complete, including the later R7 reliability hardening. F3 implementation is complete in Task 5.5.1f.3 and its runtime verification is still outstanding. This historical “next task” entry is superseded.

## 3. Current In-Progress Task

F2, F3, and F7 implementation work is complete.

- **F2 — Serialized Chrome Event Processing and Failure Recovery**: completed, including R7 hardening. Events are serialized, queued failures do not break later work, and uncertain persistence/recovery state avoids charging uncertain intervals.
- **F3 — Target-Specific Tab Inventory and Optional Host Permissions**: implementation complete; depends on F2, which is satisfied. Chrome runtime checks for the popup permission gesture, URL-filtered tab results, and permission revocation remain outstanding.
- **F7 — Checkpoint Identity and Pause-State Safety**: complete and verified as recorded in the preceding F7 entry. It is independent of F3 implementation.

**Next actionable item**: Perform F3 Chrome runtime verification as an integration check. This is not another implementation task and can be done now; it need not block unrelated work unless that work relies on live permission or tab-visibility behavior.

**Roadmap limitation**: No original Phase 5 roadmap or task-order document is present in the repository. The handoff records findings for F1/F4/F5/F6 but does not specify their task IDs, ordering, or dependencies. The exact next implementation task among them cannot be verified from current project documentation; consult the original roadmap before selecting one. No earlier implementation dependency for F2, F3, or F7 remains unsatisfied.

## 4. Verification Status

| Check | Command | Status | Result |
|---|---|---|---|
| Coordinator tests | `npx vitest run --root . tests/chrome-event-coordinator.test.ts` | Passed | 21 passed, 0 failed |
| Usage accounting tests | `npx vitest run --root . tests/usage-accounting-engine.test.ts` | Passed | 41 passed, 0 failed |
| Focused tests (both files) | `npx vitest run --root . tests/chrome-event-coordinator.test.ts tests/usage-accounting-engine.test.ts` | Passed | 62 passed, 0 failed |
| Full test suite | `npm test` | Passed | 20 files, 675 passed, 0 failed |
| Typecheck | `npm run typecheck` | Passed | `tsc -b --pretty` clean |
| Lint | `npm run lint` | Passed | `eslint .` clean |
| Build | `npm run build` | Passed | `tsc -b && vite build` produced `dist/` |

Verified after Task 5.5.1f.9-R4 against the current working tree. No failing tests.

---

## 5. Git Status (read-only reference)

The latest status snapshot is recorded in the task completion report, not duplicated here because this handoff's historical status snapshots have become stale. Existing modifications and untracked files were preserved during the F7 reconciliation.

### Task 5.5.1f.9-R7 — Final Reliability Hardening

**Root causes addressed**:
- Initial recovery was fenced by startup but an unsuccessful/paused checkpoint result could flow into reconciliation without an explicit retryable failure state.
- A failed queued event marked recovery as required, but nested queue work could make a single flush return before the appended recovery operation completed.
- Idle callbacks queried the state after arrival and could observe a later state; startup reason was mutated before queue ownership.
- Equal-timestamp tab events did not update in-memory attribution context even when they correctly added no interval duration.
- A backwards event timestamp skipped interval accounting without persisting a safe pause.
- Paused accounting results were ignored rather than persisting their safe checkpoint and requiring recovery.
- The repository already used local calendar dates consistently; timezone mutation tests depended on a process model that does not support runtime TZ changes in worker threads.

**Implementation summary**:
- Recovery attempts are coalesced, executed through the existing FIFO queue, and leave recovery required after failed reads, writes, or non-successful checkpoint recovery. Recovery clears the flag only after checkpoint validation and persistence; recovery reconciliation establishes a fresh baseline without charging pending time.
- `flush()` drains nested queue additions to a stable tail. Same-time events update canonical attribution state while older timestamps cannot overwrite newer state.
- Idle-state callbacks capture Chrome's event state at arrival, update state in the queue, and treat unknown state as idle. Browser-startup recovery is queued as an immutable startup event.
- Paused accounting results are persisted and then force recovery; rejected results force recovery without replacing stored data. Backwards timestamps use the engine's safe pause path.
- The coordinator and repository continue using `localCalendarDate()` for device-local dates. Local midnight, UTC/local difference, DST, and timezone-change tests were exercised where supported.

**Files changed for R7**:
- `src/background/chrome-event-coordinator.ts`
- `tests/chrome-event-coordinator.test.ts`
- `TASK_HANDOFF.md`

**Verification**:
- `npx vitest run --root . --pool=threads --maxWorkers=1 tests/chrome-event-coordinator.test.ts` — 33 passed, 0 failed, 3 skipped (36 total).
- `npx vitest run --root . --pool=threads --maxWorkers=1 tests/usage-accounting-engine.test.ts` — 42 passed, 0 failed.
- `npx vitest run --root . --pool=threads --maxWorkers=1 tests/usage-data-repository.test.ts` — 32 passed, 0 failed.
- `npm test -- --pool=threads --maxWorkers=1` — 22 files, 690 passed, 0 failed, 3 skipped (693 total).
- With `TZ=America/New_York`: `npx vitest run --root . --pool=threads --maxWorkers=1 tests/chrome-event-coordinator.test.ts -t 'local calendar date'` — 3 passed, 0 failed, 33 skipped (the runtime timezone-change test is unsupported in worker threads).
- With `TZ=America/New_York`: `npx vitest run --root . --pool=forks --maxWorkers=1 tests/chrome-event-coordinator.test.ts -t 'local calendar date'` — 4 passed, 0 failed, 32 skipped. This forked run required elevated execution because the sandbox blocks child process creation (`spawn EPERM`).
- `npm run typecheck` (`tsc -b --pretty`) — passed.
- `npm run lint` (`eslint .`) — failed on pre-existing untracked `tests/__debug.test.ts` (two `no-explicit-any` errors) and warned about an unused disable directive in `tests/__mocktest.test.ts`. Neither file was modified. `npx eslint src/background/chrome-event-coordinator.ts tests/chrome-event-coordinator.test.ts` — passed.
- `npm run build` (`tsc -b && vite build`) — passed; Vite built the production bundle.

**Remaining blockers / follow-up**:
- No R7 implementation blocker identified. Runtime timezone-switch coverage requires a forked worker on this Windows environment; the focused forked run passed after sandbox escalation.
- Global lint remains blocked by the two pre-existing untracked test files listed above.
- Idle pause follow-up: see the Task 5.5.1e correction entry below.
- **Status reconciliation**: F2 is complete, including R7. F3 implementation was completed separately and remains pending Chrome runtime verification only. This historical “next task” entry is superseded.

### Task 5.5.1e — Idle Pause Context Correction (follow-up)

**Correction summary**:
- Idle target pauses now pass `activeContext: null` while retaining the previously accounted target ID in coordinator state.
- The next interval is eligible only when the prior target and active context are both present, so time during idle is excluded.
- The existing `targetPaused()` accounting engine behavior was verified and left unchanged; it preserves target identity and does not complete the open session.

**Files modified**:
- `src/background/chrome-event-coordinator.ts`
- `tests/chrome-event-coordinator.test.ts`
- `TASK_HANDOFF.md`

**Regression coverage**:
- Updated `preserves the target and open session across idle without charging idle time` to assert paused checkpoint status, preserved target ID, null active context, open session identity, no usage during idle, and eligible usage after returning active.

**Verification**:
- `npx vitest run --root . --pool=threads --maxWorkers=1 tests/chrome-event-coordinator.test.ts tests/usage-accounting-engine.test.ts` — blocked before collection: both suites failed to transform because referenced `tsconfig.node.json` is absent; 0 tests ran.
- `npx eslint src/background/chrome-event-coordinator.ts tests/chrome-event-coordinator.test.ts` — passed, exit 0.
- `npm run typecheck` — blocked with TS5083 because `tsconfig.node.json` is absent.
- `npx tsc --noEmit -p tsconfig.app.json` — passed for application source; this does not typecheck the Vitest tests.
- `npm run build` — blocked at `tsc -b` with TS5083 because `tsconfig.node.json` is absent; Vite did not run.

**Remaining blocker**: `tsconfig.node.json` is already deleted in the workspace and is referenced by `tsconfig.json`; it was not restored or otherwise changed. Global lint also has previously reported errors in `tests/__debug.test.ts` and a warning in `tests/__mocktest.test.ts`.

**Next task**: Task 5.5.1f.3 — F3 target-specific tab inventory and optional host permissions; it depends on F2. Establish a runnable verification baseline after resolving the existing TypeScript configuration deletion.

### Missing TypeScript/Vite Configuration Investigation

**Root cause and history**:
- `tsconfig.node.json` exists in `HEAD` and was introduced with the Vite extension configuration; no commit deleted it. The current deletion was an uncommitted working-tree change.
- `tsconfig.json` references `tsconfig.node.json`. Its historical configuration includes `vite.config.ts`.
- `vite.config.ts` is also an uncommitted working-tree deletion. It was not restored because it is a separate existing change that this task did not explicitly authorize replacing.

**Files changed for this investigation**:
- `tsconfig.node.json` was restored from the known repository configuration, without comments.
- `tests/chrome-event-coordinator.test.ts` gained an assertion that exactly one session exists for the target during idle and after resumption.
- `TASK_HANDOFF.md` records this investigation.
- No production source was changed. Existing modifications and untracked files were preserved.

**Verification**:
- `npx vitest run --root . --pool=threads --maxWorkers=1 tests/chrome-event-coordinator.test.ts tests/usage-accounting-engine.test.ts` — 2 files passed; 75 passed, 3 skipped, 0 failed (78 total).
- `npm run typecheck` — failed with TS18003 because restored `tsconfig.node.json` includes the still-missing `vite.config.ts`.
- `npx eslint src/background/chrome-event-coordinator.ts tests/chrome-event-coordinator.test.ts` — passed, exit 0.
- `npm run lint` — failed on pre-existing `tests/__debug.test.ts` errors at lines 91 and 101; `tests/__mocktest.test.ts` emitted one unused-disable warning.
- `npm run build` — failed at `tsc -b` with the same TS18003 error; Vite did not run.

**Idle-pause verification status**: The focused coordinator and accounting tests now execute and pass. Task 5.5.1e is not fully verified because the required project typecheck and build remain blocked, and global lint has pre-existing errors.

**Remaining decision/blocker**: Restoring `vite.config.ts` from repository history would resolve the missing input for the node TypeScript project and restore the extension’s multi-entry Vite build configuration, but would overwrite an existing uncommitted deletion. It was intentionally left untouched pending explicit authorization. F3 is not safe to begin until the verification baseline is resolved.

### Vite Config Blocker Follow-up

`git diff -- vite.config.ts` confirms a working-tree deletion; `git show HEAD:vite.config.ts` confirms the historical multi-entry extension configuration. No commit documents the local deletion, so whether it was intentional is unknown. The file was not restored to preserve the existing deletion. `tsconfig.node.json` and the idle-pause implementation were not changed in this follow-up.

**Verification**:
- `npx vitest run --root . --pool=threads --maxWorkers=1 tests/chrome-event-coordinator.test.ts tests/usage-accounting-engine.test.ts` — 2 files passed; 75 passed, 3 skipped, 0 failed.
- `npm run typecheck` — failed with TS18003 because `tsconfig.node.json` includes the missing `vite.config.ts`.
- `npx eslint src/background/chrome-event-coordinator.ts tests/chrome-event-coordinator.test.ts` — passed, exit 0.
- `npm run lint` — failed on existing `tests/__debug.test.ts` errors at lines 91 and 101; `tests/__mocktest.test.ts` emitted one warning.
- `npm run build` — failed at `tsc -b` with the same TS18003 error; Vite did not run.

**Status**: Idle-pause focused tests pass, but Task 5.5.1e is not fully verified because typecheck/build remain blocked and global lint has unrelated errors. F3 must wait until the Vite config deletion is resolved.

### Vite Config Restoration and Phase 5.5.1e Verification

Restored `vite.config.ts` exactly from `git show HEAD:vite.config.ts`. This restores the React plugin, extension root/public paths, and popup/dashboard/blocked/background build entries. `tsconfig.node.json` and idle-pause production logic were not changed.

**Files changed for this task**:
- `vite.config.ts`
- `TASK_HANDOFF.md`

**Verification**:
- `npm run typecheck` — passed, exit 0 (`tsc -b --pretty`).
- `npm run build` — passed, exit 0 (`tsc -b && vite build`); Vite 8.3.8 transformed 58 modules and built popup, dashboard, blocked, and background entries.
- Focused tests were not rerun for this configuration-only restoration. The latest run after the idle regression assertion was `npx vitest run --root . --pool=threads --maxWorkers=1 tests/chrome-event-coordinator.test.ts tests/usage-accounting-engine.test.ts` — 2 files passed; 75 passed, 3 skipped, 0 failed (78 total).
- Global lint was not rerun; the existing unrelated debug-test errors and mock-test warning remain as previously recorded.

**Status**: Task 5.5.1e focused tests, typecheck, and production build are verified. Global lint still has unrelated existing errors. The verification prerequisites for F3 are satisfied; F3 was not started in this task.

### Task 5.5.1f.3 — Target-Specific Tab Inventory and Optional Host Permissions

**Implementation**:
- Added resolver-derived Chrome match-pattern generation. `hostname` uses an exact host pattern; `registrable-domain` uses an apex-and-subdomain pattern. The existing resolver treats each `service` host and its subdomains as matches, so each service host uses a wildcard subdomain pattern. This follows the user's clarification to preserve resolver semantics and supersedes the earlier exact-service-pattern table above.
- Added `optional_host_permissions` for runtime-discovered web hosts without adding the broad `tabs` permission. The popup now requests only the selected target origins directly in its submit gesture, then sends the add request to the background. A denied or cancelled request does not add the target.
- The coordinator performs URL-filtered queries after startup, permission changes, and target mutations. Per-target inventories are `Unknown`, `Partial`, or `Reconciled`; incomplete permissions, query errors, URL-less tabs, pending navigation, and conflicts cannot prove an inventory empty. Missing or revoked visibility keeps tab-close handling conservative. Event-driven inventory changes remain serialized through the F2 queue. Active-tab discovery occurs only during startup recovery, not later retry recovery.
- Target mutation dispatch refreshes inventory after add, update, enable/disable, and soft removal. Background service remains the owner of target validation and storage.

**Files changed**:
- `public/manifest.json`
- `src/background/chrome-event-coordinator.ts`
- `src/background/index.ts`
- `src/engines/blocking/target-resolver.ts`
- `src/popup/Popup.tsx`
- `src/popup/target-permission-flow.ts`
- `tests/background-message-dispatcher.test.ts`
- `tests/chrome-event-coordinator.test.ts`
- `tests/target-permission-flow.test.ts`
- `tests/target-resolver.test.ts`
- `TASK_HANDOFF.md`

**Verification**:
- Focused: `npx vitest run --root . --pool=threads --maxWorkers=1 tests/target-resolver.test.ts tests/target-permission-flow.test.ts tests/chrome-event-coordinator.test.ts tests/background-message-dispatcher.test.ts` — 4 files passed; 76 passed, 3 skipped.
- Full suite: `npm test -- --pool=threads --maxWorkers=1` — 23 files passed; 699 passed, 3 skipped.
- `npm run typecheck` — passed.
- `npx eslint src/background/chrome-event-coordinator.ts src/background/index.ts src/engines/blocking/target-resolver.ts src/popup/Popup.tsx src/popup/target-permission-flow.ts tests/chrome-event-coordinator.test.ts tests/target-resolver.test.ts tests/target-permission-flow.test.ts tests/background-message-dispatcher.test.ts` — passed.
- `npm run build` — passed; Vite 8.3.8 built 59 modules and emitted popup, dashboard, blocked, and background entries.

**Runtime verification**: Tests use Chrome API mocks. The extension was not loaded in Chrome during this task. Manually verify the optional host permission prompt, URL-filtered tab results, and permission revocation behavior in Chrome before release.

**Status**: F3 implementation is complete; the Chrome runtime checks listed above remain outstanding. F7 was completed afterward.

### Task 5.5.1f — F7 Checkpoint Identity and Pause-State Safety

**Implementation**:
- Pausable accounting failures preserve the last checkpoint target identity for recoverable input/state failures; untrusted or corrupt timestamps clear the identity and active context. Confirmed daily/session usage remains unchanged on paused results.
- `target-paused` retains only the existing checkpoint target ID. A mismatched or null checkpoint cannot be replaced by an event target ID; active context is cleared on every pause. `target-left` events with a different checkpoint identity pause safely without changing sessions.
- Idle and browser-unfocused ineligible intervals preserve the established identity. The coordinator also retains its in-memory identity across idle, locked, and browser-unfocused pauses.
- Runtime active-context validation requires non-negative safe integer tab/window IDs. The coordinator rejects invalid activation IDs and only builds contexts from valid Chrome IDs. No usage schema change or dependency was added.

**Files changed for F7**:
- `src/engines/usage/usage-accounting-engine.ts`
- `src/background/chrome-event-coordinator.ts`
- `tests/usage-accounting-engine.test.ts`
- `tests/chrome-event-coordinator.test.ts`
- `TASK_HANDOFF.md`

**Regression coverage**:
- Added checkpoint A/event B and null checkpoint/event B pause tests, including mismatched `target-left`.
- Added identity-preservation checks for idle and browser-unfocused pauses and a coordinator test for locked state.
- Negative and backwards timestamps assert clock-anomaly pause, cleared identity/context, and unchanged confirmed usage. Coordinator backwards-clock coverage asserts the same safe checkpoint behavior.
- Added a coordinator test proving synthetic negative tab/window IDs do not persist a context. Existing F2 queue/recovery and F3 inventory/resolver tests remain in their suites.

**Verification**:
- `npx vitest run --root . --pool=threads --maxWorkers=1 tests/usage-accounting-engine.test.ts tests/chrome-event-coordinator.test.ts tests/target-resolver.test.ts` — 3 files passed; 114 passed, 3 skipped.
- `npm test -- --pool=threads --maxWorkers=1` — 23 files passed; 707 passed, 3 skipped.
- `npm run typecheck` — passed.
- `npx eslint src/engines/usage/usage-accounting-engine.ts src/background/chrome-event-coordinator.ts tests/usage-accounting-engine.test.ts tests/chrome-event-coordinator.test.ts tests/target-resolver.test.ts` — passed.
- `npm run build` — passed; Vite 8.3.8 built 59 modules.
- No Chrome runtime test was performed. Existing F3 permission and inventory runtime checks remain outstanding.

**Workspace**: Existing modified and untracked files were preserved. No staging, commit, push, branch, reset, or cleanup operation was performed.

**Current reconciliation**:
- F2 serialized event processing and recovery are complete, including R7 hardening.
- F3 target-specific inventory and optional host permission implementation is complete. Its outstanding Chrome checks are runtime validation, not implementation dependencies for F7.
- F7 checkpoint identity and pause-state safety is complete and verified by the results above.
- The next actionable item is F3 Chrome runtime verification. It can be performed now as an integration check; it need not block unrelated implementation unless that work depends on live tab visibility or permission behavior.
- The repository contains no original roadmap/task-order document, and the handoff does not define an order among F1, F4, F5, and F6. Therefore an exact next implementation task ID/title and its dependencies cannot be verified from available project documentation. Do not infer or invent that order; consult the original roadmap before selecting one.

### Popup Dashboard Navigation

**Implementation**:
- Added a visible “Open dashboard” button to the popup. Its click handler opens `chrome.runtime.getURL('dashboard/index.html')` in a new tab using `chrome.tabs.create()`.
- Added a popup navigation helper that reports tab-opening failures in the popup status area. No permissions or dashboard UI changes were needed.

**Files changed**:
- `src/popup/Popup.tsx`
- `src/popup/dashboard-navigation.ts`
- `tests/dashboard-navigation.test.ts`
- `TASK_HANDOFF.md`

**Verification**:
- `npx vitest run --root . --pool=threads --maxWorkers=1 tests/dashboard-navigation.test.ts` — 1 file passed; 2 tests passed.
- `npx eslint src/popup/Popup.tsx src/popup/dashboard-navigation.ts tests/dashboard-navigation.test.ts` — passed, exit 0.
- `npm run typecheck` — passed, exit 0 (`tsc -b --pretty`).
- `npm run build` — passed, exit 0; Vite 8.3.8 transformed 60 modules and emitted `dist/dashboard/index.html` and `dist/popup/index.html`.

**Remaining verification**: No live Chrome click test was performed; automated coverage verifies the URL passed to the tab-creation API and the handled API failure result.

### Dashboard Foundation — Layout, Sidebar and Navigation

**Implementation**:
- Replaced the dashboard placeholder with a responsive application shell, branded sidebar, semantic section navigation, page header, and Overview landing page.
- Added page-switching navigation for Overview, Websites, Focus Modes, Usage Analytics, and Settings. Unimplemented sections show explicit “Coming soon” states; no usage or website data is fabricated.
- Added dashboard-scoped CSS, including narrow-screen horizontal navigation and visible keyboard focus styling. Popup, manifest, and services were not changed.

**Files changed**:
- `src/dashboard/Dashboard.tsx`
- `src/dashboard/dashboard.css`
- `tests/dashboard.test.tsx`
- `TASK_HANDOFF.md`

**Verification**:
- `npx vitest run --root . --pool=threads --maxWorkers=1 tests/dashboard.test.tsx` — 1 file passed; 2 tests passed.
- `npx eslint src/dashboard/Dashboard.tsx tests/dashboard.test.tsx` — passed, exit 0.
- `npm run typecheck` — passed, exit 0 (`tsc -b --pretty`).
- `npm run build` — passed, exit 0; Vite 8.3.8 transformed 61 modules and emitted the dashboard HTML, JavaScript, and CSS bundles.

**Remaining work**: The Websites, Focus Modes, Usage Analytics, and Settings sections are navigation placeholders. No data integrations or working controls were added.

### DNR Stable Paired Rule Assignments

**Implementation**:
- Upgraded DNR ownership registry storage to schema V3, assigning each configured target stable `main-frame-redirect` and `other-resource-block` IDs. V2's existing single assignment maps to `main-frame-redirect`; the companion is allocated around all reserved IDs and migration is persisted before returning.
- V1 and other unassigned legacy managed IDs remain opaque reservations. Existing role assignments are preserved, migration/load is idempotent, and registry validation checks role validity, unique IDs, complete pairs, and target references when the target set is available.
- `isEnabled = false` means ineligible for desired rules; enabled targets are eligible for both stable assignments when any independent blocking reason is active. Clearing one reason must not clear other reasons. This task does not evaluate reasons, generate rules, or synchronize browser DNR state.

**Files changed for this task**:
- `src/dnr/dnr-rule-id-allocation.ts`
- `src/types/dnr-synchronization.ts`
- `src/storage/dnr-ownership-registry-repository.ts`
- `src/services/target-management-service.ts`
- `src/background/background-manager.ts`
- `tests/dnr-rule-id-allocation.test.ts`
- `tests/dnr-ownership-registry.test.ts`
- `tests/dnr-ownership-registry-repository.test.ts`
- `tests/target-management-service.test.ts`
- `tests/background-manager.test.ts`
- `TASK_HANDOFF.md`

**Verification**:
- `npx vitest run --root . --pool=threads --maxWorkers=1 tests/dnr-rule-id-allocation.test.ts tests/dnr-ownership-registry.test.ts tests/dnr-ownership-registry-repository.test.ts tests/target-management-service.test.ts tests/background-manager.test.ts` — 5 files passed; 188 tests passed.
- `npm run typecheck` — passed (exit 0).
- `npx eslint src/dnr/dnr-rule-id-allocation.ts src/types/dnr-synchronization.ts src/storage/dnr-ownership-registry-repository.ts src/services/target-management-service.ts src/background/background-manager.ts tests/dnr-rule-id-allocation.test.ts tests/dnr-ownership-registry.test.ts tests/dnr-ownership-registry-repository.test.ts tests/target-management-service.test.ts tests/background-manager.test.ts` — passed (exit 0).
- `npm run build` — passed (exit 0); Vite 8.3.8 transformed 61 modules and emitted background, popup, dashboard, and blocked-page bundles.

**Remaining work**: DNR rule generation and Chrome synchronization remain unimplemented and must be handled by later tasks.

### DNR Ownership Registry Pre-flight Audit

**Repository and environment**:
- Project repository is `notSoEasilyDistracted` on branch `feature/target-storage-migration`, HEAD `1573a6d`.
- `TASK_HANDOFF.md` and `README.md` exist. `CLAUDE.md` and `AGENTS.md` are absent from the project root.
- `tsconfig.node.json` and `vite.config.ts` both exist; the node TS project includes `vite.config.ts`.
- Before this task's edits, the working tree already contained the modified and untracked files shown by `git status --short`; all were preserved.

**Audit finding and correction**:
- Confirmed count-only comparison in both `BackgroundManager.initializeOnce()` and `TargetManagementService.reconcileDnrAssignments()`. Equal-length assignment arrays with different target, role, or rule ID contents could be considered unchanged.
- Added deterministic, order-independent comparisons for full role assignments and managed rule ID values. Allocation, migration, stable assignment, and legacy reservation behavior were not changed.
- Added a regression assertion for a two-target assignment set where one target is replaced while the assignment count remains constant, plus role/rule ID and order-insensitivity checks.

**Verification before the correction**:
- `npm test` — passed, 25 files; 709 passed, 2 skipped.
- `npm run typecheck` — passed (`tsc -b --pretty`).
- `npm run build` — passed (`tsc -b && vite build`), 61 modules transformed.

**Verification after the correction**:
- `npx vitest run --root . --pool=threads --maxWorkers=1 tests/dnr-rule-id-allocation.test.ts tests/background-manager.test.ts tests/target-management-service.test.ts` — passed, 3 files; 132 tests.
- `npm test -- --pool=threads --maxWorkers=1` — passed, 25 files; 709 passed, 3 skipped.
- `npm run typecheck` — passed (`tsc -b --pretty`).
- `npm run build` — passed (`tsc -b && vite build`), 61 modules transformed.
- Initial default-pool focused invocation hit Windows `spawn EPERM` before tests started. Retrying with the project's thread pool and one worker passed.

### DNR Same-Count Target Replacement Persistence Test

- Added a `BackgroundManager` startup regression with two stored targets replacing one of two registry targets. Both the old and reconciled assignment sets contain four entries.
- Startup now excludes assignments for removed targets before allocation, while keeping all prior managed IDs reserved. The remaining target keeps its stable pair; the replacement gets a new pair; the updated registry is persisted through the real repository API.
- Added a second reconciliation test with a controlled allocator result that remaps the same four IDs across the same two targets. Assignment count and managed ID values are unchanged, so the test specifically proves that changed assignment contents trigger `save()` through `BackgroundManager`.
- Focused tests: `npx vitest run --root . --pool=threads --maxWorkers=1 tests/background-manager.test.ts tests/target-management-service.test.ts tests/dnr-rule-id-allocation.test.ts` — 3 files passed; 134 tests.
- Full tests: `npm test -- --pool=threads --maxWorkers=1` — 25 files passed; 711 passed, 3 skipped.
- `npm run typecheck`, `npm run build`, and `git diff --check` — passed.

### Pure DNR Rule Builder

- Added `buildDnrRules()` in `src/dnr/dnr-rule-builder.ts`. It takes targets, category assignments, blocking rules, the evaluation timestamp, and the V3 ownership registry; it returns deterministic Chrome DNR `Rule[]` and performs no browser or storage operations.
- Eligibility is delegated to the existing blocking rule evaluator for each configured normalized target domain. Disabled targets and targets with no active blocking reason produce no rules; any active reason produces the assigned redirect and non-main-frame block pair.
- Conditions reuse resolver-generated match patterns: exact `hostname` targets use a host-anchored regex; `registrable-domain` and `service` targets use destination `requestDomains`. Chrome documentation confirms `requestDomains` matches request destinations and subdomains, and that `excludedResourceTypes` excludes the listed resource types.
- The builder validates registry integrity, target references, role assignments, and duplicate generated IDs before returning any rules. It does not install or synchronize rules.
- Tests: `tests/dnr-rule-builder.test.ts` covers eligibility, independent reasons, redirect/block actions, disjoint resource types, hostname/subdomain scopes, destination matching, and invalid ownership.
- Focused tests: `npx vitest run --root . --pool=threads --maxWorkers=1 tests/dnr-rule-builder.test.ts tests/blocking-rule-evaluator.test.ts tests/target-resolver.test.ts tests/dnr-ownership-registry.test.ts` — 4 files passed; 90 tests.
- Full tests: `npm test -- --pool=threads --maxWorkers=1` — 26 files passed; 719 passed, 3 skipped.
- `npm run typecheck`, `npm run build`, focused ESLint, and `git diff --check` — passed.
- Browser rule installation and runtime matching verification remain outside this task.

### DNR Browser Synchronization Pre-flight — Blocked on Ownership Model

- No synchronization engine currently exists; `ChromeDynamicDnrAdapter` is only an API wrapper. Target `REMOVE_TARGET` is a soft disable, which retains the target and its role assignments. On startup, however, `BackgroundManager` filters assignments whose target IDs are absent while retaining their IDs in `managedRuleIds`. After this point V3 cannot distinguish those retired IDs from opaque legacy/reserved IDs, so deleting from `managedRuleIds` would be unsafe and leaving retired rules installed cannot be ruled out.
- V3 contains active `assignments`, `managedRuleIds`, and a confirmed generation ID; it has no retired ownership/tombstone or installed-rule snapshot. `managedRuleIds` intentionally includes unassigned IDs and is not sufficient evidence of browser-rule ownership.
- Recommended prerequisite before synchronization: introduce a V4 registry with explicit `retiredAssignments` (target, role, rule ID). On target disappearance, move known assignments there while keeping IDs reserved. Synchronization may remove only exact IDs in active or retired assignment metadata; clear retired records only after `getDynamicRules()` confirms absence or `updateDynamicRules()` succeeds, then persist. Keep existing unassigned V1/V2/V3 IDs opaque and reserved. V3->V4 migration should preserve current assignments and IDs; it cannot reconstruct target ownership for IDs already unassigned in V3, so those remain reserved and must never be auto-deleted. The current checkout has no prior DNR installation path, which limits this unknown-history issue for this repository version.
- This V4 change alters the ownership schema, migration and target reconciliation, so synchronization implementation was stopped here rather than choosing a migration policy implicitly.
- Additional missing prerequisites: the manifest lacks `declarativeNetRequestWithHostAccess`/`declarativeNetRequest` and `web_accessible_resources` for `/blocked/index.html`; the production build entry exists and `dist/blocked/index.html` is present from a prior build. `TargetManagementService` does not synchronize on target mutations, and there is no persisted blocking-rule provider for the evaluator's executable `BlockingRule` inputs. Host-access-gated DNR plus the existing optional host-grant flow is the recommended permission fit, subject to product approval of the prompt behavior.
- Focused existing tests: `npx vitest run --root . --pool=threads --maxWorkers=1 tests/background-manager.test.ts tests/target-management-service.test.ts tests/dnr-ownership-registry.test.ts tests/dnr-ownership-registry-repository.test.ts tests/dnr-rule-id-allocation.test.ts tests/dnr-rule-builder.test.ts tests/dynamic-dnr-adapter.test.ts` — 7 files passed; 207 tests.
- Full suite: `npm test -- --pool=threads --maxWorkers=1` — 26 files passed; 722 passed, 3 skipped.
- `npm run typecheck` and `npm run build` fail before build output on existing `tests/blocking-rule-evaluator.test.ts:69` TS2769/TS2493 (zero-argument mock call indexed as having an argument). No source or manifest changes were made during this pre-flight.
- No complete approved roadmap or previous overall completion percentage is recorded. A provisional whole-project estimate is about 40%; it is not a scope-complete measurement. This blocked pre-flight changes the estimate by 0 points.

### DNR Ownership Registry Reliability Verification

- Verified replacement reconciliation removes the deleted target's active assignments, retains its previous IDs in `managedRuleIds`, and does not allocate those reserved IDs to the replacement. The same BackgroundManager test exercises the real role allocator.
- Verified a same-count target-to-rule remapping with unchanged managed IDs triggers `save()` through startup reconciliation.
- Verified a second manager instance reads persisted assignments unchanged across restart without allocating or saving.
- Verified an initially empty registry is reconciled once and a second startup with the saved registry causes no extra write.
- Verified a failed registry `save()` rejects initialization and prevents coordinator startup; retry succeeds and persists the assignments.
- Focused registry/startup suite: `npx vitest run --root . --pool=threads --maxWorkers=1 tests/background-manager.test.ts tests/dnr-rule-id-allocation.test.ts tests/dnr-ownership-registry.test.ts tests/dnr-ownership-registry-repository.test.ts` — 4 files passed; 103 tests.
- Full suite: `npm test -- --pool=threads --maxWorkers=1` — 26 files passed; 722 passed, 3 skipped.
- `npm run typecheck` and `npm run build` are currently blocked by existing TS2769/TS2493 errors at `tests/blocking-rule-evaluator.test.ts:69`, where the test indexes a zero-argument matcher mock call. No DNR production behavior was changed in this verification task.
- `git diff --check` — passed.

### DNR Ownership Registry V4 — Retired Assignment Tracking

- Added V4 `retiredAssignments` metadata so startup reconciliation moves disappeared targets' known role assignments out of the active set while preserving their IDs in permanent `managedRuleIds` reservations. If a target returns, reconciliation can restore its prior pair.
- Added V3-to-V4 migration that preserves active assignments, reserved IDs, and generation metadata without inventing ownership for opaque legacy IDs.
- V4 validation checks complete active and retired role pairs, duplicate IDs and target-role assignments, managed-ID ownership, and active-target exclusion for tombstones.
- At the time of the V4 implementation, the repository exposed a caller-driven acknowledgement method that retained `managedRuleIds`; this was removed in the subsequent V4 acknowledgement safety task because no trusted synchronizer exists to confirm browser-rule removal.
- Target reconciliation preserves tombstones, and startup tests cover replacement/non-reuse, restart stability, idempotence, persistence failure/retry, and remapping.
- Updated the DNR rule-builder test registry fixture to V4 because the shared registry schema now requires `retiredAssignments`; no rule-builder production logic changed.
- Focused registry/startup/allocation/builder tests: 6 files passed, 210 tests passed.
- Full suite: 26 files passed, 730 passed, 3 skipped.
- `npm run typecheck` and `npm run build` are blocked by the existing `tests/blocking-rule-evaluator.test.ts:69` TS2769/TS2493 zero-argument matcher mock indexing errors. A newly exposed repository mock type error was fixed in `tests/background-manager.test.ts`; the two unrelated baseline errors remain.
- `git diff --check` — passed. No DNR rule generation, browser synchronization, manifest, or UI work was introduced in this task.

### V4 Registry Acknowledgement and Typecheck Reliability Fixes

- Removed `acknowledgeRetiredAssignments()` from the registry repository API and implementation. Retired assignments now remain persisted until a future trusted synchronizer can verify the corresponding browser rules are absent; managed ID reservations remain intact. No confirmation mechanism is implied while synchronization is absent.
- Hardened repository `save()` to reject any update that drops retired ownership records. It permits reactivating the exact same target/role/rule ID when a target returns, preserving stable ownership without discarding the tombstone's information.
- Confirmed the V4 validator error correctly states schema version 4. Added an assertion that validating a V3-shaped record through the V4 validator reports that message; the separate V3 migration validator correctly reports version 3.
- Typed the blocking matcher test mock as `BlockingRule['matches']`, preserving the matcher-context call and key assertions while fixing TS2769/TS2493.
- Added repository coverage proving no acknowledgement method is exposed, retired assignments plus reservations survive persistence, tombstone removal is rejected, and a returned target can reactivate its prior pair.
- Focused tests (`tests/dnr-ownership-registry.test.ts`, `tests/dnr-ownership-registry-repository.test.ts`, `tests/background-manager.test.ts`, `tests/target-management-service.test.ts`, and `tests/blocking-rule-evaluator.test.ts`): 5 files passed, 204 tests passed.
- Full suite: `npm test -- --pool=threads --maxWorkers=1` — 26 files passed; 731 passed, 3 skipped.
- `npm run typecheck`, `npm run build`, focused ESLint, and `git diff --check` — passed.
- No DNR synchronization or browser installation was implemented. Browser-level blocking has not been verified.
- Overall project completion remains a provisional estimate of about 40%; no complete weighted roadmap is available, and maintenance/test corrections do not materially increase feature completion.

### Persisted Blocking Policy Provider

- Added `BlockingPolicyProvider`, exposed through `BackgroundManager.getBlockingPolicySnapshot()`. It reloads validated target/category, usage, and V4 ownership data for each snapshot, returns `BuildDnrRulesInput` plus `nextEvaluationAtMs`, and validates generated `BlockingRule`s. No snapshot cache can become stale after persistence changes.
- Enabled selected targets produce target-scoped manual blocking decisions. Persisted daily and active-session limits produce independent reasons only when the existing usage engine reports them exceeded. The provider uses the usage engine's limit evaluator and local calendar date; it does not recalculate accounting.
- The background initializes a policy snapshot at worker startup and recomputes it after target creation/update/enable/disable and category assignment. Subsequent calls observe newly persisted usage state. No Chrome DNR installation was added.
- The current data model has no category-block policy, focus-mode state (including Flexible/Strict), focus-session policy, or scheduled restriction definitions. Daily/session limit records are supported, but no user-facing limit configuration API was found. Schedule activation is therefore unsupported; the provider exposes next local midnight for daily reevaluation, while the future sync scheduler must trigger it.
- Focused tests: `tests/blocking-policy-provider.test.ts` and related manager/dispatcher/usage/builder files — 5 files, 89 tests passed.
- Full suite: 27 files; 742 passed, 3 skipped. Typecheck, build, focused ESLint, and `git diff --check` passed.
- Browser DNR synchronization and Chrome/Brave runtime blocking remain unverified. Overall completion is provisionally about 43% using an illustrative weighted feature estimate; no complete roadmap is available.

### Approved Git Branch Separation and Recovery - 2026-12-15

**Recovery backup**:
- Backup directory: `C:\Users\vansh\OneDrive\Desktop\GitHub\notSoEasilyDistracted-recovery-20261215-113054-9f8c823e`
- Manifest: `manifest.csv`; 48 original status entries: 20 modified, 1 deleted, 27 untracked.
- Copied 47 current files and recorded the deleted `src/engines/README.md` path plus its HEAD blob. An independent SHA-256 comparison confirmed every copied file matches the recovery source and the manifest status/path set matches the source.
- `git-metadata/repository.bundle` passed `git bundle verify` and contains the original branch, main, and origin refs. Branch `feature/target-storage-migration` and HEAD `1573a6daae0fb514d18990f829d2971c0cc84932` are recorded with status, remote, worktree, history, config, and binary diff snapshots.
- The generated `verification.txt` has an incorrect `deleted_paths=0` summary due to PowerShell boolean counting; the manifest correctly records one deletion, and the independent verification confirmed it. Do not rely on that one summary field.
- Two incomplete backup attempts were left untouched. Use only the fully verified directory above.

**Branches and worktrees**:

| Branch | Worktree | Base / dependency | Local commit | Ownership |
|---|---|---|---|---|
| `feature/target-storage-migration` | `C:\Users\vansh\OneDrive\Desktop\GitHub\notSoEasilyDistracted` | Existing branch at `1573a6d` | No new commit | Original recovery source; retains the mixed uncommitted changes |
| `feature/target-management` | `C:\Users\vansh\OneDrive\Desktop\GitHub\notSoEasilyDistracted-target-management` | `1573a6d` | `f22e1a8ab3ae22e30628473ed82fb30d9dd8e45b` | Target V2 migration/service, resolver, paired DNR assignments and V4 ownership foundation |
| `feature/usage-tracking` | `C:\Users\vansh\OneDrive\Desktop\GitHub\notSoEasilyDistracted-usage-tracking` | `feature/target-management` at `f22e1a8` | `bf0da3527e7442a191145664adf26b75ad8c0fe7` | Usage engine/data/coordinator and F3 optional-host-permission flow |
| `feature/dnr-policy-pipeline` | `C:\Users\vansh\OneDrive\Desktop\GitHub\notSoEasilyDistracted-dnr-policy-pipeline` | `feature/usage-tracking` at `bf0da35` | `1cb9953bbf78190964b26da812a65604778624ea` | Pure DNR rule builder and persisted blocking-policy provider |
| `feature/dashboard-foundation` | `C:\Users\vansh\OneDrive\Desktop\GitHub\notSoEasilyDistracted-dashboard-foundation` | Independent from `1573a6d` | No commit; six intended changes remain uncommitted | Dashboard shell and popup dashboard-navigation hunk |

No push, merge, rebase, cherry-pick, reset, clean, stash, restore, or deletion was performed. No commit was made on the original branch. The dashboard branch needs no dependency commit and was therefore left uncommitted.

**Files transferred**:
- Target management: `src/dnr/dnr-rule-id-allocation.ts`, `src/engines/blocking/target-resolver.ts`, `src/migrations/website-management-migration.ts`, `src/services/target-management-service.ts`, `src/storage/dnr-ownership-registry-repository.ts`, `src/storage/website-management-repository.ts`, `src/types/dnr-synchronization.ts`, `src/types/messages.ts`; tests `tests/dnr-ownership-registry-repository.test.ts`, `tests/dnr-ownership-registry.test.ts`, `tests/dnr-rule-id-allocation.test.ts`, `tests/target-management-service.test.ts`, `tests/target-resolver.test.ts`, `tests/website-management-migration.test.ts`, `tests/website-management-repository.test.ts`, and `tests/website-service.test.ts`.
- Usage/F3: `public/manifest.json`, `src/background/chrome-event-coordinator.ts`, `src/engines/usage/usage-accounting-engine.ts`, `src/popup/Popup.tsx` (target-onboarding hunk only), `src/popup/target-permission-flow.ts`, `src/storage/usage-data-repository.ts`, and `src/types/usage-data.ts`; tests `tests/chrome-event-coordinator.test.ts`, `tests/target-permission-flow.test.ts`, `tests/usage-accounting-engine.test.ts`, and `tests/usage-data-repository.test.ts`.
- DNR policy: `src/dnr/dnr-rule-builder.ts`, `src/services/blocking-policy-provider.ts`, `tests/blocking-policy-provider.test.ts`, and `tests/dnr-rule-builder.test.ts`.
- Dashboard: `src/dashboard/Dashboard.tsx`, `src/dashboard/dashboard.css`, `src/popup/Popup.tsx` (dashboard-navigation hunk only), `src/popup/dashboard-navigation.ts`, `tests/dashboard.test.tsx`, and `tests/dashboard-navigation.test.ts`.

**Shared integration and hold items**:
- `src/background/background-manager.ts`, `src/background/index.ts`, `tests/background-manager.test.ts`, and `tests/background-message-dispatcher.test.ts` remain in the original recovery source. Their changes integrate target migration, usage coordination, registry reconciliation, policy refresh, and message dispatch; no single task owns the complete hunks. Do not transfer or commit these until the integration ownership and exact split are approved.
- Popup changes were split by hunk: target-permission flow is on usage/F3; dashboard opening is on dashboard-foundation. The original full popup file remains untouched.
- `tests/__debug.test.ts`, `tests/__mocktest.test.ts`, `tests/blocking-rule-evaluator.test.ts`, `tsconfig.app.json`, `tsconfig.node.json`, `tsconfig.test.json`, and the deletion of `src/engines/README.md` remain in the original recovery source for review. The handoff itself remains unstaged and uncommitted there.
- `feature/dnr-synchronization` was not created: no synchronizer is implemented, DNR permissions/web-accessible blocked-page setup remain unresolved, and runtime verification is absent.
- The usage popup request and provider are module-level changes; shared background manager/dispatcher integration remains held, so these separated worktrees do not claim end-to-end blocking or runtime integration.

**Verification**:
- Target-management: `npm test -- --pool=threads --maxWorkers=1 tests/target-management-service.test.ts tests/website-management-migration.test.ts tests/website-management-repository.test.ts tests/website-service.test.ts tests/dnr-rule-id-allocation.test.ts tests/dnr-ownership-registry.test.ts tests/dnr-ownership-registry-repository.test.ts tests/target-resolver.test.ts` - 8 files, 310 passed. Focused ESLint, `npm run typecheck`, and `npm run build` passed.
- Usage/F3: `npm test -- --pool=threads --maxWorkers=1 tests/chrome-event-coordinator.test.ts tests/usage-accounting-engine.test.ts tests/usage-data-repository.test.ts tests/target-permission-flow.test.ts` - 4 files, 123 passed, 3 skipped. Focused source/test ESLint, `npm run typecheck`, and `npm run build` passed. The first lint command also included `public/manifest.json`, which ESLint ignored with one configuration warning and no code errors.
- DNR policy: `npm test -- --pool=threads --maxWorkers=1 tests/dnr-rule-builder.test.ts tests/blocking-policy-provider.test.ts tests/blocking-rule-evaluator.test.ts tests/target-resolver.test.ts tests/dnr-ownership-registry.test.ts` - 5 files, 104 passed. Focused ESLint, `npm run typecheck`, and `npm run build` passed.
- Dashboard: `npm test -- --pool=threads --maxWorkers=1 tests/dashboard.test.tsx tests/dashboard-navigation.test.ts` - 2 files, 4 passed. Focused ESLint, `npm run typecheck`, and `npm run build` passed.
- Focused ESLint commands passed: target-management `npx eslint src/dnr/dnr-rule-id-allocation.ts src/engines/blocking/target-resolver.ts src/migrations/website-management-migration.ts src/services/target-management-service.ts src/storage/dnr-ownership-registry-repository.ts src/storage/website-management-repository.ts src/types/dnr-synchronization.ts src/types/messages.ts tests/dnr-ownership-registry-repository.test.ts tests/dnr-ownership-registry.test.ts tests/dnr-rule-id-allocation.test.ts tests/target-management-service.test.ts tests/target-resolver.test.ts tests/website-management-migration.test.ts tests/website-management-repository.test.ts tests/website-service.test.ts`; usage/F3 `npx eslint src/background/chrome-event-coordinator.ts src/engines/usage/usage-accounting-engine.ts src/popup/target-permission-flow.ts src/storage/usage-data-repository.ts src/types/usage-data.ts tests/chrome-event-coordinator.test.ts tests/target-permission-flow.test.ts tests/usage-accounting-engine.test.ts tests/usage-data-repository.test.ts`; DNR policy `npx eslint src/dnr/dnr-rule-builder.ts src/services/blocking-policy-provider.ts tests/dnr-rule-builder.test.ts tests/blocking-policy-provider.test.ts`; dashboard `npx eslint src/dashboard/Dashboard.tsx src/popup/dashboard-navigation.ts src/popup/Popup.tsx tests/dashboard.test.tsx tests/dashboard-navigation.test.ts`.
- No Chrome runtime verification was performed. Dependencies were installed from the existing lockfile separately in the new worktrees after the first dashboard test invocation failed to resolve worktree-local packages.

**Recovery-source status and remaining work**:
- The original branch remains at `1573a6d`; all 46 other copied file contents and the deleted path still match the verified backup. The only intentional original-worktree content update for this recovery task is this handoff section; all source/test changes remain present.
- Current branch completions establish dependency ancestry only. Target-management is the parent for usage/F3; usage/F3 is the parent for the blocking-policy pipeline; dashboard-foundation is independent.
- Remaining work: obtain ownership approval for the shared background integration hunks, then transfer and verify those without mixing modules. Browser permission/tab behavior and browser DNR synchronization remain unverified/unimplemented.
- Overall project completion remains approximately 43% provisional, based on the prior illustrative feature estimate; no approved complete roadmap exists. No new feature development was performed during this separation task.

### Permanent GitHub Copilot Repository Instructions - 2026-12-15

- Created `.github/copilot-instructions.md` at the repository root because neither that file nor the `.github` directory existed during preflight.
- The document includes the complete 11-section project instructions previously provided in this conversation, including mandatory inspection, branch isolation and Git safety, token efficiency, dependency-driven development, beginner-friendly documentation, implementation/testing rules, DNR ownership safety, handoff requirements, provisional overall completion reporting, final report format, and stop-and-ask conditions.
- Branch: `feature/target-storage-migration` at `1573a6d`. No branch, commit, push, merge, or other Git history operation was performed. Existing mixed worktree changes were preserved.
- Files changed: `.github/copilot-instructions.md` (created); `TASK_HANDOFF.md` (this record appended). No application source code changed.
- Verification: confirmed the instructions file content and location; compared Git status to the pre-task manifest. All 48 prior status entries remain unchanged; the only additional path is `.github/copilot-instructions.md`. Other worktrees and the recovery backup were not modified.
- No tests were run because this was a documentation-only task. The file uses GitHub Copilot's repository-wide instruction path; actual loading in a VS Code session was not runtime-tested.
- Overall project completion remains approximately 43% provisional; no complete approved roadmap is available. Recommended next task remains the shared background integration transfer, only after approval of the ownership plan.

### Shared Background Integration — V1 Compatibility Gate Blocked

- Created worktree `C:\Users\vansh\OneDrive\Desktop\GitHub\notSoEasilyDistracted-background-integration` on `feature/background-integration`, based exactly on `1cb9953bbf78190964b26da812a65604778624ea`. The dependency ancestry is `1573a6d` → `f22e1a8` → `bf0da35` → `1cb9953`.
- Copied `.github/copilot-instructions.md` byte-for-byte from the original recovery worktree and copied this handoff with its historical records. No commit, push, merge, or rebase was performed.
- The four shared background files (`src/background/background-manager.ts`, `src/background/index.ts`, `tests/background-manager.test.ts`, and `tests/background-message-dispatcher.test.ts`) were not transferred or modified because the required V1 compatibility check found an incompatible storage boundary.
- User decision: preserve the existing `WEBSITE_MANAGEMENT` V1 dispatch behavior and semantics alongside `TARGET_MANAGEMENT` V2; do not translate V1 calls to V2, change permanent V1 removal into V2 soft-disable, or remove V1 code without a separate deprecation decision.
- Compatibility finding: `WebsiteManagementRepository.initializeOnce()` converts persisted V1 website storage to V2 target storage and persists V2. The existing `WebsiteService.loadData()` rejects any initialized schema other than V1 with `invalid-storage-data` (“V1 website operations cannot use V2 target-management storage.”). Consequently, retaining the current V1 dispatcher unchanged after V2 startup would leave its service unable to read or mutate the migrated data. No semantics-preserving dual-storage or compatibility adapter is established in the current code. Implementing one would require a separate design, particularly to preserve permanent V1 deletion without affecting V2 soft-disable or target/registry ownership.
- Integration is stopped at this gate as requested; no unsafe translation, compatibility workaround, or application code change was made. No tests, typecheck, lint, or build were run because no application changes were made and the required compatibility design is unresolved. Chrome runtime behavior was not tested.
- Original recovery worktree and recovery backup were not modified.
- Remaining limitation: shared background initialization, V2 dispatch, registry reconciliation, policy refresh, and inventory refresh remain unintegrated on this branch.
- Recommended next task: define a semantics-preserving storage and API compatibility design for V1 and V2, including removal and identifier behavior, then resume this isolated integration.
- Overall project completion remains approximately 43% provisional; the full approved roadmap is unavailable.

### V1 Compatibility Adapter over V2 — Implemented

- Implemented the `WebsiteManagementCompatibilityAdapter` at the background request boundary. V2 target storage remains authoritative; the adapter calls `TargetManagementService` and does not create a V1 database or dual-write.
- Preserved all seven V1 operations for faithfully representable V1-style targets: `GET_WEBSITES`, `GET_WEBSITE_BY_ID`, `ADD_WEBSITE`, `UPDATE_WEBSITE`, `REMOVE_WEBSITE`, `ASSIGN_CATEGORY`, and `SET_WEBSITE_ENABLED`. Opaque IDs and V1 response shapes are retained. Incompatible or missing V2 metadata returns explicit V1 errors; `GET_WEBSITES` fails explicitly rather than returning a lossy partial list.
- Migration now preserves the V1 hostname as `legacyWebsiteHostname` metadata in V2. V2 identity changes invalidate that metadata, and client-supplied metadata is rejected by V2 request validation. Existing V2-native targets without the required metadata are not projected as V1 websites or mutated through V1 operations.
- V1 `REMOVE_WEBSITE` uses `permanentlyDeleteTarget()` and removes the target plus category association. It does not call V2 `removeTarget()` (soft-disable). Ownership reconciliation retires assignments and preserves managed rule-ID reservations. If registry persistence fails, the operation attempts recovery; it reports failure when bookkeeping remains incomplete and requires reconciliation before later service access. Startup performs reconciliation. No DNR browser synchronization was added.
- Background initialization migrates V1 storage to V2, reconciles the ownership registry, then starts the usage coordinator. Background dispatch continues to support V1 and V2 messages, with policy snapshot refresh after relevant mutations and tab inventory refresh after target mutations.
- Files changed: `src/background/background-manager.ts`, `src/background/index.ts`, `src/migrations/website-management-migration.ts`, `src/services/target-management-service.ts`, new `src/services/website-management-compatibility-adapter.ts`, `src/types/blocking-target.ts`, `src/types/messages.ts`, `tests/background-manager.test.ts`, `tests/background-message-dispatcher.test.ts`, new `tests/website-management-compatibility-adapter.test.ts`, `tests/website-management-migration.test.ts`, and `tests/website-management-repository.test.ts`. The repository test expectation was updated to include migrated hostname metadata. No popup, dashboard, usage-engine, DNR-builder, or browser synchronization implementation was changed.
- Verification:
  - Focused background/target/DNR/policy/usage command: `npm test -- --pool=threads --maxWorkers=1 tests/background-manager.test.ts tests/background-message-dispatcher.test.ts tests/website-management-compatibility-adapter.test.ts tests/website-management-migration.test.ts tests/target-management-service.test.ts tests/dnr-ownership-registry.test.ts tests/dnr-ownership-registry-repository.test.ts tests/blocking-policy-provider.test.ts tests/chrome-event-coordinator.test.ts tests/usage-accounting-engine.test.ts tests/usage-data-repository.test.ts` — 11 files passed, 319 passed, 3 skipped.
  - Full suite: `npm test` — 24 files passed, 737 passed, 2 skipped.
  - Typecheck: `npm run typecheck` — passed.
  - Targeted ESLint: `npx eslint src/background/background-manager.ts src/background/index.ts src/migrations/website-management-migration.ts src/services/target-management-service.ts src/services/website-management-compatibility-adapter.ts src/types/blocking-target.ts src/types/messages.ts tests/background-manager.test.ts tests/background-message-dispatcher.test.ts tests/website-management-migration.test.ts tests/website-management-compatibility-adapter.test.ts tests/website-management-repository.test.ts` — passed.
  - Full lint: `npm run lint` — passed.
  - Build: `npm run build` — passed.
  - `git diff --check` — passed.
- No Chrome runtime, browser rule installation, or actual DNR blocking verification was performed. No full approved roadmap is available; overall project completion remains approximately 43% provisional.
- Branch/worktree: `feature/background-integration` at the required base commit `1cb9953bbf78190964b26da812a65604778624ea`. Changes remain uncommitted. The original recovery worktree and recovery backup were not modified.
- Remaining task: assess browser-level DNR synchronization separately; do not claim end-to-end browser blocking until synchronization and runtime validation are implemented.
