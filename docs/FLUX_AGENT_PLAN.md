# FLUX agent architecture and implementation roadmap

**Status:** Proposal for review. Audit baseline is Studio commit `ee4079f`. Future paths and API contracts in this document are proposed.

## 1. Repository audit

The Studio Git root is `/workspace/sites/circuit-flux-studio`. The separate `/workspace/circuit-fluxagent` directory contains the original CLI prototype. The Studio deployment archive and example outputs under `/workspace/work` are working artifacts. The audit covered all six tracked Studio files and the four CLI project files.

| Source | Current role |
|---|---|
| [`dist/index.html`](../dist/index.html) | Static HTML. Project sidebar and generated file links, Design / Files / Compare views, editable requirements, revision save, assistant composer and OpenAI configuration dialog. |
| [`dist/style.css`](../dist/style.css) | Responsive three-panel layout, inherited dark theme, accessible focus styles and external Google Fonts. |
| [`dist/app.mjs`](../dist/app.mjs) | Vanilla browser JavaScript ES module. Owns the UI, project and revision state, import/export, Canvas topology diagram and both assistant modes. |
| [`dist/engine.mjs`](../dist/engine.mjs) | Pure JavaScript requirement parsing, feasibility screening, steady-state sizing, ranking and comparison. |
| [`dist/catalog.json`](../dist/catalog.json) | Three manually curated TI records with datasheet links, sections and qualifications. The shipped catalog is identical to the CLI copy at the audited revision. |
| [`.openai/hosting.json`](../.openai/hosting.json) | Existing private Sites deployment, serving `dist` as static assets. No application Worker, database, storage binding or application API exists. The hosting sign-in gate controls access to the site. |
| `/workspace/circuit-fluxagent/{flux.py,catalog.json,boost-range.json,README.md}` | Independent Python standard-library CLI. `Requirements`, `parse_prompt`, `screen` and `design` implement the original model. It emits JSON to stdout and neither serves requests nor participates in the browser workflow. |

Studio has no frontend framework, package manifest, build step, application server or checked-in test suite. The browser loads `app.mjs` and fetches the local catalog. Model mode calls OpenAI directly from the browser.

### Projects, draft and revision lifecycle

- New project parses a constrained brief with `parseBrief()`, validates via `evaluate()`, then writes a project with a UUID, name, requirements, timestamp and empty revision list. Project switching changes the active UUID.
- **Apply & evaluate** reads the requirements form, validates and replaces the project's stored draft requirements. **Save revision** evaluates the applied draft and appends `{id, number, created, report}`. Edits still sitting in form controls are outside the applied draft. Draft reports are recomputed from the current catalog. Saved reports are serialized snapshots.
- The Files view selects the draft or a stored revision. Its three filenames are projections of the selected report. Download serializes a projection to a browser Blob and includes the project slug and draft or revision number in the filename.

| Generated file | Current content | Current persistence |
|---|---|---|
| `requirements.json` | `report.requirements` with topology, input range, output voltage, load, ripple limit and efficiency. | Draft requirements are stored on the project and duplicated in each saved report snapshot. |
| `report.json` | Requirements, catalog label, output power, estimated loss, assumptions, shortlisted candidates and rejections. | Saved as the revision's full `report` object. Draft report is computed on demand. |
| `component-shortlist.json` | `{shortlist, rejected}` from the selected report. | Derived on demand. No separate stored file or file object. |

- **Compare** reads one saved revision and a target of draft or another saved revision in the active project. `comparable()` projects requirements, power/loss, and candidate status, operating points, sizing and reasons keyed by MPN. `diff()` flattens fields and computes target minus baseline for numerical values. It does not compare catalog versions, assumptions or full citation metadata as distinct fields. Files and Compare share an in-memory target selector. An unresolved revision ID silently falls back to the draft in `selectedReport()`.
- **Import previous JSON** accepts a requirements object or a report with `requirements`, capped at 1 MB. It extracts supported fields, re-evaluates them against the current catalog, inserts the resulting snapshot as an imported revision and selects it as the baseline. The original report, tool versions and file bytes are discarded. A standalone shortlist is not sufficient input. An imported baseline therefore represents current-engine re-evaluation, not a byte-for-byte historical result.

### Browser storage

`localStorage['circuitflux-workspace-v1']` contains one JSON document per browser origin:

```text
{ active: projectId, projects: [
  { id, name, req, updated, revisions: [{ id, number, created, report, imported? }] }
] }
```

The app loads it once. A missing value, parse failure or read exception yields two in-memory sample projects. Successful project mutations and selections write the whole document synchronously. State is only replaced after the write succeeds. The app reports storage write failures, but it has no schema validation for parsed data, concurrent-tab coordination, transaction or cross-device synchronization. The site sign-in identity is not part of the storage key. Tabs on the same origin can overwrite each other's snapshots. Resetting site data drops local revisions.

The active view, file selection, comparison IDs, session model configuration and per-project chat transcripts are in memory. Transcripts are keyed by project in a `Map` and the existing history is truncated to 20 entries before a new user/reply pair is appended. Neither chat history nor the API key persists on reload.

### Engineering implementation and boundaries

| Function | Existing behavior |
|---|---|
| `parseBrief()` | Regex parses a single nominal VIN, VOUT and current, converts mA to A and infers buck or boost when omitted. A form supports VIN ranges. Defaults are 30 mV peak-to-peak ripple and 85% assumed efficiency. The parser is intentionally narrow and differs slightly from the CLI grammar. |
| `evaluate()` | Validates finite positive inputs, VIN order, efficiency and topology compatibility. Filters by catalog topology and screens VIN/VOUT, known continuous load rating, estimated duty, peak-current budget and full-load continuous-conduction envelope. |
| `evaluate()` sizing | Computes worst-case input current, duty and ripple bounds, nominal inductance, normal peak/RMS current, effective and nominal output capacitance, ESR ceiling, feedback ratio, output power and estimated loss. Uses a 30% inductor ripple heuristic, 10% current margin, 80% inductance retention, 50% capacitance retention and a 50/50 output ripple budget. TPS62160 uses its catalog reference LC pair. |
| `evaluate()` selection | Ranks survivors by estimated peak-current headroom and then MPN. Retains screened-out MPNs and reasons. Known tabulated evidence has device-specific test conditions. Missing duty limits produce a qualification on survivors. |
| `comparable()`, `diff()` | Provide repeatable structured inputs for explaining revision differences. They do not diagnose causality or validate hardware. |

The three catalog parts are TPS62160, TPS55340 and TPS61089. Catalog values are curated data, not live distributor results. A shortlist entry means **preliminary steady-state screen**. The Canvas shows a topology block diagram. There is no schematic or netlist editor, SPICE execution, loop-stability calculation, startup or transient model, thermal/layout validation, sourcing feed, automated datasheet retrieval or circuit optimization routine.

Read-only audit verification ran Node syntax checks and re-ran the two prompt examples and ranged boost case through the JS and Python engines. Requirements, candidate ordering and JS sizing fields agreed within numerical tolerance. The comparison smoke check identified the 0.4 A to 0.5 A load change. This does not establish complete cross-language parity. For example, the Python result includes explicit candidate status and additional preliminary qualification text.

### Existing assistant and gaps

| Area | Current implementation and gap |
|---|---|
| Local mode | `localAnswer()` uses a keyword regex for comparison questions and templates for comparison, no-candidate or top-candidate responses. It uses actual outputs, but most questions in the same branch get the same answer. The default welcome, demo projects and quick actions are hardcoded. |
| Model mode | Browser posts to OpenAI Chat Completions with session-entered key and model, default `gpt-4.1-mini`. The model gets a fixed system prompt and one message carrying the question, active draft report, a generic baseline marker and computed deltas. This is a real provider integration. The connection badge reflects configured fields and is not proof of a valid credential. |
| Context | The transcript is display state and previous turns are never sent to the model. Revision IDs, exact baseline and target identity, selected artifact, design versions and source fields lack structured provenance in the request. A revision comparison can target a saved revision while the supplied main report describes the draft. The local error fallback can read the live baseline selector after an async provider failure. |
| Agency | Single completion with a 35-second timeout, plain-text response, and local fallback. No tools, controlled retrieval, persistent memory, cancellation from the UI, evidence validation, structured proposals, or approval flow. |
| Privacy | The key is held in browser memory and sent as a bearer token. The draft report and comparison are sent directly to the provider when configured. There is no server-side key isolation, ownership authorization for project data, model allowlist, usage caps, attention to project-scoped memory, or policy configuration. |

## 2. Architecture decision

**Extend the existing UI and deterministic engine with a same-origin, server-side FLUX service.** Keep the current HTML/CSS, project sidebar, Design / Files / Compare workflow and local evaluation. Deploy FLUX under the existing Site identity and origin as a Sites-supported Worker with static asset serving. Use the browser fallback during provider outages and for users who keep projects local. Validate Worker asset routing, private access, authenticated request headers and runtime bindings in a staging environment before changing the production hosting manifest. This is a hosting migration, not a UI rewrite.

```text
Studio UI and local workflow
  -> same-origin /api/v1/projects/{projectId}/flux/...
  -> session identity + project authorization + request validation
  -> immutable turn context + scoped history/preferences
  -> FLUX orchestration -> provider adapter
                        -> deterministic engineering tools
                        -> project/revision/attachment readers
  <- structured answer + evidence + optional proposal
  -> explicit user action for a draft edit
  -> existing Save revision workflow
```

### Context contract and turn lifecycle

1. UI captures the selected project, applied draft version, selected revision IDs, optional selected file, question and thread ID at send time. Unsaved form values remain outside the context. The composer shows which project and revisions it will use. Switching projects does not change in-flight context.
2. Server authenticates the actor and authorizes the project, thread and every revision/artifact reference. During the transitional browser-local phase, require explicit cloud-send consent and accept a bounded snapshot scoped to that request. Server validates requirements and recomputes the draft with the pinned current engine/catalog. Legacy historical reports may be shown verbatim and marked `client_snapshot / version_unknown` after schema validation. Do not claim they were reproduced. Bad or foreign revision IDs fail explicitly.
3. Assemble a context manifest containing draft version or content hash, baseline and target IDs, selected artifacts, engine and catalog version, latest scoped conversation turns, and applicable user preferences. Keep primary numeric evidence and version identifiers even when trimming old dialogue. A comparison should carry evidence for both selected sides. Treat a question explicitly about a different revision as requiring a valid reference or clarification.
4. Ask the provider for structured output and allow a bounded sequence of typed read-only calls. Validate all inputs inside the server, return typed results and source IDs, and reject unknown tools. The final answer includes text, verified evidence references, open checks, and optional structured draft suggestions. Resolve citations to known evidence, and render estimates, qualifications and missing data alongside conclusions.
5. Stream status and output to the initiating thread only. Persist a completed turn and its context manifest once using a client-generated idempotency key. Store a compact cancellation/error record instead of a misleading partial conclusion. Cancel on request where supported, cap elapsed time and provider calls, and fall back to local analysis without silently substituting a different project or baseline.
6. A future draft proposal carries an allowlisted requirements patch, base draft version, projected deterministic results and validation findings. The user reviews before applying. The server verifies current draft version and reevaluates before writing. Concurrent edits yield a conflict and require a refreshed proposal. Applying a patch and saving a revision stay distinct.

### Scope and personalization

| Scope | Contents and precedence |
|---|---|
| User | Explicit default units, detail level, preferred manufacturers and optional design defaults. Settings can be inspected, edited and cleared. Never infer or retain sensitive facts by default. |
| Project | Owner-approved goals, design notes, constraints and tradeoffs. Current confirmed requirements are authoritative. Project constraints override generic defaults, and a stated preference never overrides an electrical limit. |
| Thread | Ordered user and assistant turns, explicit project/revision references and a bounded rolling summary if needed. Summaries are conversational aids. Numeric findings must still come from the pinned engineering report or a tool result. |
| Request | Question, evaluated draft identity and selected revision/artifact IDs. Read access defaults to the active project. Cross-project sharing or history is outside the initial scope. |

When a brief lacks required values, return questions or a typed requirement proposal that labels assumptions. Keep preference updates explicit. The first release can support a small settings profile and thread continuity without vector storage or automatic memory extraction.

### Tool surface

| Proposed callable tool | Result and guardrail |
|---|---|
| `get_project_context` | Resolve requirements, revision metadata, candidate decisions and source references from the pinned turn scope. Read-only and project-authorized. |
| `evaluate_design` | Shared engine against an immutable requirements object or allowlisted hypothetical patch. Returns typed report, validation errors and engine/catalog version. Hypotheticals never mutate drafts. |
| `compare_revisions` | Reuse `comparable()` and `diff()`. Resolve both sides explicitly and flag differing engine/catalog versions. Distinguish comparing as stored from separately re-evaluating both under a common version. |
| `get_component_evidence` | Return typed datasheet facts, manufacturer and MPN, test conditions, value class, revision and available section/page references. Initial implementation reads the curated catalog. Absent facts are unknown. |
| `review_design` | Emit typed findings with severity, source, explanation and a deterministic check status. Separate input validation and preliminary screens from checks requiring simulation or measurements. |
| `suggest_requirement_change` | Optional proposal for a user review card after deterministic what-if evaluation. It cannot apply or save a change. |
| `rank_design_options` | Later, evaluate a bounded set of alternatives against explicit objectives such as headroom, efficiency evidence or component count. Return tradeoffs and rejected constraints. No single optimum when evidence or weights are missing. |

No general shell, arbitrary network fetch, implicit cross-project reads, autonomous file writes or provider-generated catalog edits are needed. Distributor availability and datasheet retrieval may become their own adapters once there is a curated evidence and ingestion process.

## 3. Proposed API and persistence

All hosted JSON routes use `/api/v1`, application authentication and consistent errors such as `{code, message, requestId}`. Validate shape, ownership, project scope, artifact size and content limits before provider calls. Use opaque IDs and cursor pagination for lists. Use `409` for stale drafts or conflicting replay, `422` for invalid engineering requirements, `429` for quota, and a generic `404` for out-of-scope resource IDs. A provider failure after streaming starts is delivered as a typed terminal event.

| Route | Proposed contract and phase |
|---|---|
| `POST /projects/:projectId/flux/turns` | Phase 1. Accept `clientTurnId`, optional `threadId`, `question`, explicit draft/revision selection and, during local mode, a consented bounded snapshot. Return `text/event-stream` events `accepted`, `tool_status`, `text_delta`, `completed` or `error`. Include request/turn IDs and final evidence and proposal IDs. Phase 2 adds durable replay by client turn ID. |
| `GET /projects/:projectId/flux/threads` and `GET /projects/:projectId/flux/threads/:threadId/turns` | Phase 2. List authorized threads and paginated turns. |
| `DELETE /projects/:projectId/flux/threads/:threadId` | Phase 2. Remove the user's thread, associated turns and summaries under the retention policy. Keep minimal scrubbed operational audit data. |
| `GET /preferences`, `PATCH /preferences`, `DELETE /preferences` | Phase 2. Read, update or reset the authenticated user's explicit preferences. Project preferences use a distinct project-scoped record. |
| `GET /projects`, `POST /projects`, `PATCH /projects/:projectId/draft` | Phase 2. List/create owned projects and replace the applied, validated requirements with an expected draft version or `If-Match`. Existing project UI consumes a repository adapter. |
| `GET /projects/:projectId/revisions`, `POST /projects/:projectId/revisions` | Phase 2. List snapshots or evaluate and save the exact expected draft version using an idempotency key. Assign revision numbers atomically. |
| `GET /projects/:projectId/revisions/:revisionId/files/:kind` | Phase 2. Serve a compatible requirements, report or shortlist projection. Also allow draft export through a validated draft reference. |
| `POST /projects/imports` | Phase 2. Explicit import of a local workspace after preview. Record import keys and legacy provenance, validate snapshots without rewriting them, and return per-project outcomes and ID mappings. |
| `POST /projects/:projectId/flux/proposals/:proposalId/apply` | Phase 3. Explicit approved application with proposal and expected draft version. Enforce ownership, allowlisted fields, revalidation and replay safety. |

Phase 1 can return a stateless FLUX turn and supply recent client turns as bounded, untrusted context. In this phase a local ID names a request snapshot and does not grant access to any hosted project. The server may validate it as a client-side correlation ID for the authenticated caller and must avoid using it to query project, thread or artifact storage. Phase 2 switches to server-resolved references for synced projects. Start with browser abort for cancellation. Add a server cancellation endpoint only if background execution is introduced.

### Logical data model

Use D1 for structured records and relationships. Keep generated JSON files as projections of versioned reports. Add R2 only if uploaded PDFs, original file bytes, or large evidence and export bundles become necessary.

| Model | Proposed fields and invariants |
|---|---|
| `projects` | `id, owner_user_id, name, draft_requirements_json, draft_version, created_at, updated_at`. Server identity is authoritative. Index owner and update time. |
| `revisions` | `id, project_id, number, created_by, created_at, requirements_json, report_json, report_schema_version, engine_version, catalog_version, snapshot_hash, origin`. Append-only snapshots, unique project and number. Unknown legacy versions stay unknown. |
| `artifacts` *(optional)* | `id, project_id, revision_id?, kind, content_type, sha256, size, object_key, created_at, provenance`. Add with real attachments. Authorize metadata and bytes together. |
| `user_preferences` / `project_preferences` | Typed settings keyed by user or project, timestamps and provenance. Record which settings were applied in a turn. |
| `flux_threads` | `id, project_id, owner_user_id, created_at, updated_at, summary?`. Index by project, owner and updated time. |
| `flux_turns` | `id, thread_id, client_turn_id, user_text, assistant_result_json, context_manifest_json, status, provider_model, prompt_version, usage, created_at, completed_at`. Unique client turn ID within thread. Pin comparable evidence to typed reference or explicit immutable payload when it is needed for replay. |
| `flux_tool_runs` | `id, turn_id, tool_name, tool_version, input_fingerprint, evidence_refs, status, duration_ms`. Keep raw traces out of operational logs. Persist bounded evidence needed for explanation. |
| `flux_proposals` | `id, project_id, turn_id, base_draft_version, typed_patch, preview_report, created_at, expires_at, status, applied_draft_version?`. Scope and apply in one authorized conditional transaction. |
| `import_receipts` | `owner_user_id, import_key, legacy_project_id, content_hash, hosted_project_id, outcome, imported_at`. Support safe retries and avoid duplicate imports. |

Use explicit SI units on compatibility fields and stable engine/catalog/schema version metadata on new records. Preserve existing field shapes and filenames in legacy-compatible exports. A new versioned envelope or manifest may accompany exports without requiring consumers of the existing three files to parse a new wrapper. Preserve the stored reports when the catalog changes. Use a distinctly labeled recomputation for migration or what-if analysis.

### Local storage transition

1. Preserve `circuitflux-workspace-v1` and the current local project flow in the first release. Before changing state handling, add validated reads that retain malformed original bytes for user recovery. Separate data storage from UI rendering via a `ProjectRepository` interface.
2. Offer **import local projects** in hosted mode. Preview project/revision counts, demonstrate export, preserve IDs when safe and map collisions. Preserve both original report and source timestamps for valid legacy snapshots. Tag them `legacy_browser_snapshot`; record the import rather than applying a new catalog to their historical values.
3. On import, confirm ownership server-side and reconcile per project. Use content fingerprints and import receipts for retries. Keep local and hosted projects visibly distinguishable. Retain browser data until the user explicitly removes it. Use server draft version checks for hosted conflicts and avoid silent last-writer-wins synchronization.
4. Keep device-local UI preferences in browser storage. Add cross-tab notifications for local mode and test actual write conflict behavior before advertising support for concurrent edits. Stop short of offline multi-device merges in this roadmap.

## 4. Proposed repository changes and dependencies

These paths are relative to the Studio Git root. Introduce source/build separation when adding the Worker. Published `dist` becomes build output at that stage. Move the current engine and catalog without changing their behavior, then generate both browser and Worker copies from the same source graph.

| Proposed file or directory | Purpose |
|---|---|
| `src/client/app.mjs`, `src/client/flux-panel.mjs` | Preserve the current UI entry point and extract assistant controls, consent, pinned context labels, streaming and structured rendering. |
| `src/client/project-repository.mjs` and `src/client/local-project-store.mjs` | Adapt local and hosted data access while preserving current browser key and file schema. |
| `src/shared/engine.mjs`, `src/shared/catalog.json`, `src/shared/contracts.ts` | One shipped engine/catalog source and shared versioned DTO validation. Keep the Python prototype outside the hosted request path. |
| `src/server/worker.ts`, `src/server/auth.ts`, `src/server/routes/{flux,projects,preferences}.ts` | Worker entry, same-origin routes, auth verification and ownership boundary. |
| `src/server/flux/{context,orchestrator,tools,evidence}.ts` | Pin turn context, validate tools and structured responses, and resolve evidence IDs. |
| `src/server/flux/providers/{types,openai}.ts` | Provider-neutral interface and OpenAI Responses API adapter with structured output and function calling. Start with native server-side `fetch`. |
| `src/server/db/{schema,repositories}.ts`, `migrations/` | D1 schema and versioned migrations once hosted persistence starts. Use parameterized queries and staged migrations. |
| `package.json`, `tsconfig.json`, `.env.example`, `.openai/hosting.json` | Minimal build/test commands, TypeScript configuration and service binding names. Preserve Site identity. Only placeholder key names belong in tracked files. |
| `tests/{fixtures,engine,api,flux,e2e}/` | Golden fixtures, deterministic tests, provider stubs, isolation tests and UI scenarios. |

**Runtime choices.** Keep vanilla browser JavaScript. Use TypeScript for server/shared contracts, a single schema validator such as Zod, native Worker Fetch/Streams, and one supported Sites Worker build configuration. Use the existing Sites sign-in and deployment stack. Add D1 in Phase 2, then consider R2 only for files. Prefer native D1 prepared statements and checked-in SQL unless the chosen starter already supplies a migration and schema toolchain. Pin dependencies and verify Worker compatibility and placement before committing to libraries.

**Test tooling.** Node's test runner can cover the shared engine, with a Worker-compatible integration runner for routes and bindings, and Playwright for browser workflow checks. These are development dependencies. A mocked provider stays in tests. A paid live smoke test runs separately with an authorized secret and synthetic design context.

## 5. Security, privacy and observability

- Trust Sites-injected authenticated identity only on the protected platform ingress. Key records by the stable Site user ID, ignore client-supplied ownership, and authorize every resource reference. Test spoofed headers and direct Worker bypass during staging. Keep the existing audience.
- Store `OPENAI_API_KEY` in hosted runtime secrets, with an allowlisted model and approved key provisioning. Keep provider secrets out of source, browser storage, response payloads and logs. Retire the current browser key dialog when hosted FLUX is available. Show local versus cloud mode and the exact classes of project data sent to the provider.
- Treat user input, historical revisions, filenames, datasheets and model output as untrusted. Restrict tools to typed allowlists checked at execution time. Model output cannot authorize mutations, broaden context or retrieve other projects. Escape output, constrain citation URLs, configure CSP, and review external fonts/assets when tightening it. Apply same-origin request checks for mutations, disable broad CORS and avoid caching private responses.
- Enforce request size, input limits, tool call counts, provider timeout and per-user budgets. Start with an explicit configurable bound such as at most three model calls and five tool calls per turn. Prevent duplicate write effects and retries that unexpectedly double-charge. Cancellation should stop additional tool/provider work when possible.
- Minimize persisted content. Publish user controls for history, preference reset and cloud consent. Define chat/tool trace retention and deletion behavior before durable rollout, including backups and provider retention terms. Keep operational telemetry to request IDs, timing, error classes, model/version and token usage by default. Avoid logging prompts, project electrical details, keys and file contents.
- Report evidence classes and operating-condition caveats. Typical limits are conditional evidence. Unavailable checks stay `unknown` or `not evaluated`. Claims of hardware validation require separate simulation or measurement records with conditions and provenance.
- Future attachment intake must enforce type and size, isolate parsing and validate embedded content. Future external retrieval uses curated sources or allowlisted adapter endpoints with SSRF controls. Retrieved text is evidence only and must not be promoted to agent instructions.

## 6. Test and rollout requirements

| Coverage | Acceptance checks |
|---|---|
| Engineering regression | Freeze the three audited examples. TPS62160 is shortlisted at 5 V to 3.3 V / 0.5 A, both entries are rejected at 5 V to 15 V / 2 A, and the ranged 12 V / 1 A case retains TPS61089 then TPS55340. Check formulas, corner selection, units, missing ratings, invalid boundaries, and no non-finite serialized results. Preserve comparison behavior while making absent revisions explicit. |
| Data and export | Create, edit, save and reload. Check revision immutability, all three filename shapes, Blob downloads, import validation, original historical report preservation during migration, compare-to-draft and compare-to-revision, and distinction between import and re-evaluation. Test malformed/full storage, failed import, idempotent retry and concurrent draft/revision writes. |
| API and ownership | Test unauthenticated calls, cross-user and cross-project reference attempts, unexpected input fields, stale versions, quota, oversized requests and dependency errors. Validate migrations and staged rollback. Ensure credentials cannot be recovered from client assets or response/log tests. |
| FLUX reliability | Stub provider timeouts, partial streams, malformed arguments, invalid output, hallucinated citation IDs, repeated tool calls and disconnects. Assert tools are bounded and facts match the pinned evidence. Check project switch mid-stream and separate project threads. Confirm local fallback uses the captured turn context. |
| Agent evaluation | Maintain scenarios for follow-up questions, missing requirements, unknown ratings, rejected candidates, analysis of revision changes, instruction injection in attachments, and hypotheticals. Use deterministic assertions for calculations, source IDs and tool calls. Review clarity and characterization of uncertainty separately. Treat fabricated numerical evidence, unapproved mutation and project data leakage as release blockers. |
| Browser and deployment | Run the signed-in Start → Apply → Save → Files → Compare workflow and confirm reload behavior. Verify consent and accessible keyboard navigation during streaming. Test existing private gate, same-origin routing and a staged real-model request with synthetic data before enabling hosted FLUX. |

### Phase 0 — Freeze the baseline

Record existing behavior with engine fixtures, browser workflow tests and legacy storage exports. Agree on the project data that may be sent to the model, retention and secret ownership. Spike Worker static assets, protected API identity and response streaming with a synthetic staging route. **Exit:** regression suite captures current behavior and same-origin hosting is verified.

### Phase 1 — Read-only FLUX

Add the Worker, provider adapter, request-scoped context, typed tools, sources and assistant UI. Keep the current local project store. Add explicit opt-in for cloud requests and consistent local fallback. Resolve exact draft and comparison references on send. **Exit:** FLUX answers vetted questions with verified, project-scoped evidence. Existing sizing, revisions, import and downloads still work with the provider disabled.

### Phase 2 — Durable project context and personalization

Add D1 projects, immutable revisions, threads and explicit preferences. Migrate via opt-in local import, preserve historical reports, and show draft/revision provenance. Add authorized history and deletion. **Exit:** reload/device continuity works for hosted projects, imports replay safely, and project isolation tests pass.

### Phase 3 — Reviewable design proposals

Add typed what-if options and approval cards backed by deterministic re-evaluation. Require explicit apply with an optimistic version check. Preserve the separate Save revision action. **Exit:** no model call modifies a project by itself, conflicts recover cleanly, and diffs show engineering impact.

### Phase 4 — Broader evidence and validation

Introduce curated datasheet facts, optional scoped document retrieval, distributor adapters, and separately scoped simulation or measurement evidence when requirements justify them. Add bounded optimization based on stated objectives. **Exit:** each new source has field-level provenance, and every check explicitly distinguishes calculated, simulated and measured outcomes.

Roll out per phase behind capability flags. During a provider or Worker incident, switch the assistant to local analysis. Once cloud projects exist, keep the project/revision API available or make an explicit read/export fallback available. Rolling back to a static release alone would hide access to hosted records. Keep database migrations additive and backward compatible during rollout.
