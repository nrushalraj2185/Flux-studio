# CircuitFlux Studio

CircuitFlux Studio is a browser workspace for preliminary buck and boost regulator screening, component sizing, and revision comparison. FLUX is the project-scoped engineering assistant.

## Install and run

Use Node.js 22 or newer. For local development:

```sh
npm ci
cp .env.example .env
```

Set `OPENAI_API_KEY` in the local `.env` file, then start Studio:

```sh
npm start
```

Open http://127.0.0.1:8787. Use the same address and port between sessions so the browser can find its existing project data.

| Server variable | Purpose | Default |
|---|---|---|
| `OPENAI_API_KEY` | Required for FLUX. The local server reads it and sends it only to the OpenAI Responses API. | Unset |
| `FLUX_MODEL` | A Responses API model with streaming and strict structured output support. | `gpt-4.1-mini` |
| `PORT` | Loopback HTTP port. | `8787` |

Design, Files, and Compare work without an API key. FLUX displays a configuration error when asked without one. The server is loopback-only and lacks multi-user authentication. Use the local endpoint for development. A hosted rollout requires a protected server entry point, an authorized runtime secret and staging checks. See [the architecture plan](docs/FLUX_AGENT_PLAN.md).

Project data remains in the existing browser storage. The local origin has its own workspace and does not automatically load projects from the private Site. To bring over a previous design, download its requirements or report JSON and use **Files → Import previous JSON**. This creates a baseline evaluated with the current catalog. The private Site still serves the earlier static build.

## Use FLUX

Ask FLUX about the active project from the right sidebar. **Review design** examines the current requirements, regulator shortlist, sizing, rejections and evidence limits. Use **Inspect** on a candidate to add that part to the project context. The regulator shown in the topology is the highest-ranked candidate. Studio does not record a separate final regulator choice.

**Explain changes** uses the selected baseline and target. A draft target includes valid unsaved values. FLUX recomputes both sides with the current engine and catalog. The Compare table continues to use the applied draft or stored reports, so it can differ from the FLUX preview. Without a baseline, FLUX asks for one without making a provider call.

Valid edits are held in memory per project while the page is open and are marked as unsaved previews. Invalid or incomplete edits are excluded, and FLUX labels the fallback to the applied draft. A preview never applies your changes or saves a revision.

A provider request includes the active project name and ID and curated engineering evidence for the selected workflow. Revision references are limited to the current comparison. With memory enabled, free-form chat includes up to six relevant completed turns from the same project. Quick actions use no chat history. Studio sends no project files or other projects, and the server sets `store: false` on the model request.

FLUX shows progress while the model chooses evidence and engineering tools. The server streams each tool’s activity and validates the final evidence selection before displaying the answer. Cards distinguish project inputs, assumptions, current-engine estimates and datasheet catalog entries. Datasheet citations link to the curated source. The model cannot insert measurements, simulation results or new part ratings into the answer. If the provider request fails or is stopped, **Retry** resends the pinned question and design context.

## Engineering copilot modes

- **Ask** explains designs, components and trade-offs. Inspect a candidate to make it available to the assistant. **Compare components** requests a table with screening results, peak-current headroom and estimated peak current from the real catalog screen.
- **Design** proposes edits to the applied converter requirements. For example, ask “Raise the output load to 0.6 A” in the **Sensor power rail** project. The proposal card shows changed fields, output power, estimated loss and the top screened candidate. A scenario with no eligible catalog candidate can be reviewed but cannot be applied.
- **Validate** reviews engineering constraints and sizing. **Explain changes** still uses the selected revision baseline and target.

Use **Apply as revision** to approve. The backend rechecks the signed proposal against the active project, latest revision, and applied requirements, then reruns screening. The browser saves the approved revision to the local workspace. Unsaved form edits, changed drafts or newer revisions block approval. **Dismiss** only closes the approval path. **Undo change** is available on the applied card while its revision is still the current head and restores the previous requirements in a new revision. Proposal and undo controls live in the active chat session. Restarting the local server invalidates outstanding approvals.

The copilot edits converter requirements. The topology view is a diagram. Studio has no schematic editor or simulator.

## Personalization and memory

Open **Design assistant settings** in the FLUX header. Enable memory to save conversations and use preferences. You can inspect and edit experience, explanation style, design priority, preferred manufacturers, preferred packages and budget. **Delete saved preferences** removes the profile and its confirmation, and turns memory off.

- **User memory** stores the profile in the current browser profile and Studio origin. Experience and explanation style shape the presentation while the evidence cards stay intact. Design preferences are sent only for relevant requests and are advisory. They do not change the engineering engine, constraints or candidate screening.
- **Project memory** uses Studio's existing project data for requirements, screened alternatives and saved revisions. FLUX adds the last inspected component, explicit design decisions and up to 20 completed conversations per project. Unsaved requirements remain a preview. The current request can use those inputs without saving a revision.
- **Feedback memory** saves explicit preference confirmations and project-scoped acceptance, rejection and correction entries. Use **Remember feedback** on a completed answer. A saved correction is a user note until independently verified.

Memory starts off. Turning it off pauses automatic saving and recall. Previously saved data remains available to inspect or delete in settings, and current design context is still available to FLUX. **Clear project memory** deletes that project's FLUX conversations, notes, selection and feedback. It retains the design and saved revisions. Separate browser profiles and origins have separate storage. This local release has no cross-device sync or account isolation within a shared browser profile.

## Engineering tools

The model can choose from ten read-only functions. Design mode also has a read-only proposal tool. The tools use the active project or one of the two pinned comparison sides. Reports are available to download from the conversation and do not create or modify revisions.

| Tool | Result |
|---|---|
| `get_project_context` | Active project, draft requirements, inspected component and pinned revision labels. |
| `search_components` | Matches from the local TI catalog by part number and topology. |
| `get_component_specifications` | Curated manufacturer datasheet values, units, source and operating conditions. Unknown values remain unavailable. |
| `rank_components` | Screened candidates ranked by estimated peak-current headroom, with rejection reasons. |
| `calculate_inductor` | Nominal inductance in µH and estimated peak, RMS and ripple currents in A. |
| `calculate_capacitor` | Nominal and effective output capacitance in µF and an ESR ceiling in Ω. |
| `calculate_feedback_resistors` | Datasheet-based resistor ratio and ideal upper resistance in Ω when the user supplies the lower resistance. |
| `validate_design` | Preliminary screening results, rejected constraints, and unavailable validation. |
| `compare_revisions` | Typed differences between the selected baseline and target under the current engine. |
| `generate_design_report` | Downloadable JSON containing the selected design’s requirements, calculations and candidate results. |

Simulation is unavailable. The workspace has no simulation engine. The design tools return preliminary calculations and screening results.

Tools accept strict JSON arguments. Unit suffixes define numeric inputs, and the server rejects strings in numeric fields and nonpositive resistance values. Tools cannot access the shell, run model-generated code or fetch arbitrary URLs. Each turn permits up to eight calls across three tool rounds under the shared request deadline. Manufacturer checks use only the shipped curated records with datasheet references. The local catalog provides neither live distributor inventory nor coverage beyond its listed parts.

## Implementation

- `dist/app.mjs` retains Studio's project, file, revision, and comparison workflows. `dist/flux-panel.mjs` manages the project-scoped transcript and consumes the same-origin event stream.
- `server/local.mjs` serves the static assets and mounts `POST /api/v1/projects/:projectId/flux/turns`. Project IDs correlate client-side history in this stateless local release.
- `dist/project-context.mjs` captures typed, allowlisted snapshots from the active browser project. `server/flux/context.mjs` checks project scope, resolves only referenced revisions, reruns the sizing engine, and exposes report, component, and comparison data.
- `server/flux/request.mjs` bounds requests and verifies project-scoped history. `server/flux/evidence.mjs` builds provider evidence from recalculated context. `server/flux/agent.mjs` orchestrates the turn independently of the provider.
- Project scope checks enforce consistency between the local request, revisions, component and history. The loopback server has no project database or remote project lookup. Hosted multi-user ownership must be enforced against server-side records before hosting this API.
- `server/flux/openai.mjs` handles streamed OpenAI Responses API function calls and a strict final plan of evidence IDs. The tool registry is in `server/flux/engineering-tools.mjs`. It validates arguments, runs deterministic functions and returns structured results and evidence for the next model step. `server/flux/route.mjs` owns HTTP validation, timeouts, cancellation and SSE.
- Future tools can add verified evidence through the agent's evidence builder. An authenticated server-side history repository can later replace browser-local memory. Hosted project authorization and storage are separate rollout steps.

## Test

```sh
npm test
npx playwright install chromium
npm run test:browser
```

If Chromium is already installed, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to its executable path when running the browser suite. Neither suite needs a real API key. They exercise the frontend and local backend against a simulated streaming Responses API. To smoke-test a live call after configuring a key, open the sample project and ask FLUX to explain its revision changes.

For the current reliability assessment, provider contract checks and credential-safe live suite setup, see [FLUX integration audit](docs/FLUX_AGENT_AUDIT.md).
