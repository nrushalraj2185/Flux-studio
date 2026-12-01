# FLUX integration and reliability audit

**Audit date:** 30 November 2026

**Scope:** The local CircuitFlux Studio implementation in `sites/circuit-flux-studio`, including the user flows that rely on the assistant. The historical baseline and roadmap are in [FLUX_AGENT_PLAN.md](FLUX_AGENT_PLAN.md).

## Release assessment

**Local prototype with simulated-provider verification. Hosted production readiness has not been established.** The Node.js runtime, browser workflows, deterministic calculations and approval contract were exercised locally. The documented OpenAI contract was reviewed. No OpenAI API key was present in the server environment or local `.env`. The live runner skipped nine scenarios and made zero provider requests. The existing private static deployment was unchanged.

## Plan reconciliation

| Roadmap area | Implemented in this checkout | Gap or deliberate scope |
|---|---|---|
| Baseline and hosting | Node.js same-origin loopback server, vanilla browser UI and regression tests. | The Sites manifest serves static assets. Worker compatibility, signed-in staging and server deployment have not been demonstrated. |
| Read-only agent | Responses API, pinned request context, bounded typed tools, streamed application events, server-rendered evidence, cancellation and explicit retry. | Live compatibility and tool selection are unverified. No local assistant fallback on provider outage. The app still supports local sizing, files and revisions. No durable idempotency key, request trace or per-identity quota. |
| Durable context | Browser-local projects, reports, revisions, completed chat, settings, decision notes, inspected components and feedback. | No server project database, immutable audit history, account authorization, cross-device history, import receipts or hosted ownership migration. Recall is bounded lexical matching and two recent turns for recognized follow-ups. Quick reviews and comparisons omit dialogue history. |
| Reviewable design changes | Preview, explicit apply, stale detection, non-destructive undo, revision persistence and before/after display. | Apply creates a revision directly per the later copilot requirement. The server validates the submitted snapshot and returns a revision. The browser commits it. There is no server-owned transaction, durable approval journal or one-time server consumption. Approval tickets expire and a server restart invalidates them. |
| Broader evidence | Curated TI catalog, buck/boost screening, sizing, revision diff and report generation. | There are three parts, no distributor availability or pricing, arbitrary datasheet retrieval, document ingestion, measured evidence, optimization solver, schematic editing or simulation. Catalog provenance is record-level. Saved reports lack engine and catalog version fingerprints. |

The sample projects, introductory copy, quick commands, evidence sections and presentation templates are deterministic. FLUX asks the model to select evidence and request tools. It does not show unrestricted model prose. A missing comparison baseline is handled locally by the agent without a provider call. Fake provider streams are test fixtures only. Applying valid form edits remains possible independently of FLUX.

## Confirmed defects corrected

| Finding | Correction and check |
|---|---|
| Tool rounds rewrote the earlier evidence prompt, changed the answer schema, moved reasoning ahead of tool calls and interleaved outputs before the original batch was replayed. | The request prefix, tools and answer schema stay stable across a turn. Completed provider items are appended in order, with output-only provenance omitted, followed by linked tool outputs. New server evidence travels inside tool outputs. A three-request regression includes an encrypted reasoning item between calls and checks each input prefix. |
| Provider parsing accepted an incomplete fixture shape and collapsed refusals, incomplete output and protocol errors. | Only a completed Response with its actual `output` array can provide a final answer or tool batch. Refusals, incomplete responses, malformed streams and upstream failures get distinct sanitized errors. Fixtures now use a provider-shaped terminal envelope. SSE decoding handles split CRLF, lone CR, UTF-8 and bounded frames. |
| The feedback-resistor tool trusted any positive resistance supplied by the model. | Absolute values require one explicitly identified lower feedback resistance with units in the current question. Unsupported values produce a structured limitation. Ratio-only calculation remains available. |
| Extreme inputs could produce a non-finite loss estimate in a browser-generated report. | Shared sizing rejects nonrepresentable power, current or loss before a report can be saved. Ordinary results retain the previous formula. |
| Duplicate or out-of-range revision numbers could pass scoped request validation. Slow body reads waited on transport defaults. | The server checks selected revision numbers and applies a body-read deadline alongside the existing 48 KiB limit. |
| Syntactically valid but malformed browser workspace data could break startup or render as if trusted. | Startup validates the saved shape and falls back to a sample workspace while retaining malformed data. Writes refuse to replace the damaged record. IDs are escaped at the HTML boundary. |
| Overlapping browser Save, Apply and Compare actions could race while a workspace write waited for its lock. | The affected controls wait for the current write. Cross-tab approval still checks for a newer revision. |
| TPS61089 cited §6.5, which is the electrical characteristics section for a different datasheet. | Corrected the citation to §§7.3, 7.5 and 9.2.2.3. Clarified the TPS61089 PWM reference and the test conditions for TPS55340 screening values. Catalog numeric values were retained. |

## OpenAI contract review

- The backend submits `POST https://api.openai.com/v1/responses` with a server-side bearer credential, `stream: true` and `store: false`. The final selection uses `text.format` with strict JSON Schema. The format allows only a focus and evidence ID list. The application checks the IDs against the turn's registry and caps answer selections. [Responses API reference](https://developers.openai.com/api/reference/resources/responses/methods/create) · [Structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs)
- Function tools describe names, parameters and strict argument schemas. All declared fields are required, including nullable optional fields, and extra properties are forbidden. The dispatcher independently checks JSON shape, units and ranges and only invokes registered functions. There are no network, shell, simulation or approval tools. [Function calling](https://developers.openai.com/api/docs/guides/function-calling)
- Stateless continuation requests encrypted reasoning and replays the original completed items with matching `function_call_output.call_id` values. Tools and formatting remain registered across requests. The final permitted round sets `tool_choice: none`. The dispatcher independently limits execution to eight calls, three tool rounds and one final answer attempt under a shared turn deadline. [Keep the prefix unchanged](https://developers.openai.com/api/docs/guides/keep-prefix-unchanged)
- Upstream terminal events control completion. Provider deltas and refusals never render as engineering evidence. A dropped, malformed or incomplete stream cannot yield a successful final agent message. The UI streams app-level status, tool activity and approved evidence cards rather than exposing raw provider events. [Streaming events](https://developers.openai.com/api/reference/resources/responses/streaming-events)

Static protocol review establishes alignment with the documented contract. Only live calls can establish acceptance by the configured model and the adequacy of its tool choice and evidence selection.

## Engineering, continuity and approval

- Only deterministic engine and tool code creates numerical result cards. A model-supplied number, vendor specification or approval claim cannot enter a final card through answer prose. The tool registry obtains specifications from the server's shipped catalog. Unknown fields remain unavailable. Safe rendering uses text nodes. The model can still select irrelevant or misleading subsets of legitimate evidence. This is an evaluation risk, especially when histories, notes or questions contain adversarial instructions.
- Comparison pins a selected baseline and target. Server reconstruction uses current engine calculations and catalog data. The workspace can separately compare saved reports. FLUX comparisons disclose recomputation. Earlier chat turns and saved user corrections are advisory and can include stale operating points. No conversation guarantees exact historical recall.
- Datasheet spot checks confirmed the TPS62160 3.3 µH / 22 µF combination appears in TI's recommended combinations, TPS55340's 460 kHz minimum is conditional on the 80 kΩ frequency setting, and TPS61089's 1.212 V reference is typical in PWM mode. Catalog thresholds and calculated margins are screening inputs. They do not establish full-range stability, thermal performance, startup behavior, EMC compliance or hardware safety. [TPS62160](https://www.ti.com/lit/ds/symlink/tps62160.pdf) · [TPS55340](https://www.ti.com/lit/ds/symlink/tps55340.pdf) · [TPS61089](https://www.ti.com/lit/ds/symlink/tps61089.pdf)
- The model can preview an allowlisted patch in Design mode. The preview cannot mutate state. A user action presents a signed, expiring ticket. The server binds it to the action and project, compares the supplied revision, version and applied requirements, then reruns screening. Browser commit rechecks the active draft and stored workspace, with Web Locks where available. Undo adds a restoring revision. Blocked and stale proposals do not overwrite newer work.
- Ticket validation proves integrity of the proposed transition. It does not authenticate the owner of browser-supplied state. The process-local signing key requires re-proposing after restart. Reusing an old ticket with dishonest old-state input can return another server response. The honest browser rejects a stale commit. Production needs server-owned state, an atomic compare-and-set, durable replay handling and an approval journal.

## Security and privacy boundaries

| Control | Verified behavior and residual risk |
|---|---|
| Secret handling | `OPENAI_API_KEY` is read by Node and sent only to the configured OpenAI endpoint. Client assets are allowlisted and `.env` is ignored. Provider errors are sanitized. Do not put the key into browser settings, command arguments or source. |
| Browser access | The development server binds to IPv4 loopback, accepts local hosts, rejects foreign origins and cross-site requests, and serves assets with CSP. Native local callers can omit browser origin metadata. Loopback and CSP are not account authentication or hosted authorization. |
| Request and tool boundaries | JSON MIME and size checks, body and turn deadlines, bounded concurrency, scoped references, strict tool arguments and an allowlisted dispatcher. The model cannot call arbitrary code or network endpoints. There is no durable per-user rate budget, billing quota or monitoring. |
| Browser-supplied state | The browser supplies identity claims, applied requirements, revision summaries, notes and history. A caller can fabricate a consistent snapshot or history. The server recomputes engineering results and rejects internally inconsistent or cross-project references. It cannot establish ownership, report provenance, or freshness independently of the browser. Browser records are editable and can be lost when storage is cleared. |
| User/project isolation | Project chat, memory, settings and proposal UI are isolated within the browser's honest execution. The server rejects explicitly foreign project IDs on scoped inputs and signed tickets. Profile isolation follows browser profile and origin. People sharing a browser profile share its records. There are no hosted tenant permissions or per-account memory. |
| Data handling | Sending the turn discloses its relevant context to OpenAI. Memory is opt-in and can be cleared locally. There is no independent remote-processing consent flow, retention policy, backup or account erasure workflow. `store: false` is the Responses API storage setting. It does not establish a zero-retention agreement. The UI also loads fonts from Google. |

## Verification results

| Suite | Result | Scope |
|---|---|---|
| `npm test` | **29 passed** | Deterministic and simulated tests. Engineering formulas and provenance, provider contract and tool replay, invalid or truncated streams, timeouts, scope, preferences, proposal checks and undo. |
| `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:browser` | **13 passed** | Real Chromium and local server with simulated provider. Workspace and files, context switching, mobile width, tool and proposal cards, approval, stale and cross-tab rejection, undo and damaged storage recovery. |
| `npm run test:live` | **0 passed, 9 skipped** | The key was unavailable. No OpenAI calls were attempted. One live-environment test is a preflight case expected to reject locally without a provider call when the suite is configured. |

The live suite uses synthetic design data only and calls the real Responses API through the application's adapter. Its scenarios cover project-aware follow-up, multiple tool calls and continuation, component rejection, pinned revisions, profile presentation, invalid requirements, proposal/apply/undo, unavailable simulation, and attempted constraint or action overrides. For scenarios that expect an upstream call it asserts a successful network response and terminal FLUX completion. It does not establish hosted sign-in, persistence or hardware validation.

## Reproduce locally

Use Node.js 22 or newer. The audit ran with Node.js 24.22.3 and Chromium 156.

```sh
cd /workspace/sites/circuit-flux-studio
npm ci
npm test
npx playwright install chromium
npm run test:browser
```

With Chromium already installed, you can use `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:browser` instead of installing the Playwright browser.

To run the live suite, make a private local environment file if one does not already exist. Set `OPENAI_API_KEY` there using a local editor or inject it through an approved secrets manager. Keep the file out of Git and use restrictive permissions. `FLUX_MODEL` defaults to `gpt-4.1-mini` and must support Responses, function calling and structured output for the configured project.

```sh
test -e .env || (umask 077; cp .env.example .env)
chmod 600 .env
npm run test:live
npm start
```

Open `http://127.0.0.1:8787`. Without a key the workspace can still be used locally and FLUX turns report a configuration error. With a key, the suite can incur provider usage charges. If the suite skips, treat that run as unexecuted. If browser storage is damaged, preserve a private copy of the original `circuitflux-workspace-v1` value before clearing or repairing it.

## Production readiness blockers

1. Run the real provider suite successfully with the intended model and quotas. Add recurring evaluation for model choice, missing tools and evidence omissions. Repeat under cancellation, long responses and provider outages.
2. Deploy a compatible authenticated API in staging. Authorize project and memory access from server-owned tenancy records. Keep the loopback development server private.
3. Move revisions, preferences and approvals to authoritative storage. Add atomic conditional writes, durable deduplication, provenance for legacy reports, and recovery and retention controls.
4. Add secret rotation, per-identity usage limits, redacted tracing, operational alerting and an explicit provider data policy. Verify access controls and lifecycle on the hosted origin.
5. Before presenting any design as hardware-verified, qualify the engineering models and catalog fields against defined operating conditions and independent data. The current estimates do not substitute for simulation, measurements or compliance testing.
