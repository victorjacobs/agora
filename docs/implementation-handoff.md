# Implementation handoff

## Post / Projects supersession

The production Vue shell now implements the approved Post paper inbox: ivory/rust,
warm dark, plum user names, compact sans-serif messages and a serif heading
switcher. This supersedes older blue/green/rail presentation notes below, not the
existing Hermes transport/authentication contracts. Projects now means native
standalone Hermes conversations, not local groups or memberships. Only For later
uses scoped browser-local references. Desktop has one left selector, no duplicate
navigation/footer actions or hamburger, and one right title/overflow. The Agent
inbox retains its left geometry with a quiet thread placeholder even at zero asks.
See [Post and Projects](post-projects.md) for precise persistence boundaries,
ordinary-chat reuse, read acknowledgements and the fictional actual-app evidence
command. Live Hermes/OIDC and physical-device acceptance remain unverified.

## Steady reading and usage

Shared Project and Agent-thread transcripts stop automatic following when a reply
starts. Streaming text, activity, late layout growth and completion retain the
reader's visible content. The hold survives completion and explicit Latest jumps;
Latest moves once rather than latching back to streaming. Opening another chat
still positions its initial history at the end. Queued positioning yields to newer
scroll events, and read acknowledgements use actual latest-message visibility,
not the old 100px follow threshold.

`UsagePopover` is available in desktop and mobile headers, including Agent's
desktop inbox heading. It reuses `ProviderQuota` in embedded mode: one click loads
the existing read-only usage RPC without a second disclosure or eager polling.
It closes on Escape/outside/navigation/scope replacement, restores opener focus
on explicit dismissal, and guards late quota responses through child disposal.
Identity and deliberate sign out remain available there; duplicate logout clicks
are gated, and failures stay visible without invalidating the active chat. Account
is removed from routes/navigation/rendering/styles; legacy URLs normalize before
controller startup without creating a conversation.

Run the actual-Vue fixture checks with `AGORA_STEADY_READING_ONLY=1
AGORA_BROWSER_PATH=/path/to/chromium node scripts/agent-view-smoke.mjs`. The helper
checks stable retained content coordinates across Project/Agent desktop/mobile
scroll owners, including older reading and one-shot Latest, plus usage laziness,
popup bounds, dismissal, focus and draft preservation. Native anchoring may adjust
scrollTop while preserving content Y. Evidence is fictional Chromium emulation,
not live Hermes or physical-iOS acceptance.

Model-change intent is now announced to Agent only after the runtime is ready
and owned. A refused busy-runtime pick must not invalidate an otherwise verified
model or claim an unconfirmed change when no RPC was sent. A terminal quota-failure
fixture permits an explicit switch to another provider without replaying the ask.
This does not establish the cause of the user's exact live subscription error;
generic error events are not assumed terminal and their running state is retained.

## Assistant turn activity

`ConversationTurn` keeps meaningful prose and generated images in transcript order,
with one collapsed `TurnActivity` disclosure for all tool calls and reasoning in
that existing turn. The expanded ordered log uses lightweight expandable rows;
reasoning uses the existing sanitized Markdown renderer. No transcript grouping,
runtime, history or schema changes are involved. Only the latest assistant turn
can display live activity; approvals, questions and actionable errors remain
outside the log. Paragraph-led replies keep the author and first sentence inline,
including long and tool-heavy turns; wrapped lines and later paragraphs have a
6px inset. Non-prose openings retain their natural block layout. Usernames are
green in light/dark themes; Hermes stays blue. Disclosure choices survive live
completion/history-key replacement within the same known user/notification
boundary, without storing transcript content in browser storage.

User/assistant turns show a local-time `HH:mm` timestamp in a compact gutter.
Newly submitted messages and steers use their local send time; new live assistant
rows retain their first-received time internally, including reasoning/interim-only
starts, but their timestamp stays hidden until the reply finishes. While responding,
Hermes has one inline activity indicator beside its name; an empty initial phase
does not add an empty Activity disclosure. Tool/reasoning details remain expandable
without a duplicate spinner. Older replies keep their timestamps. Prompt sync and
completion/history recovery reconcile these provisional times with Hermes's
stored epoch-second `timestamp` field. Agent feed times also use 24-hour time.
Missing/invalid historical times stay absent; opening a chat never invents arrival
times for old rows or recovered inflight snapshots. The date is in the tooltip.

Classic chats and shared Agent threads also show the Agent feed's thin date
separator before the first dated turn and when its local calendar day changes.
Headings include the year and use the same turn timestamp as the
time gutter. Tool/progress blocks do not split an assistant turn at midnight;
undated history and task cards do not invent dates. Separators are display-only,
so raw history offsets, task anchors and Activity grouping remain unchanged.

Steers use the ordinary user row: the sender, muted `(steer)` modifier and first
sentence share a line. The modifier is part of the author header, not a separate
kind block that pushes the message downward; saved display text remains literal.

Internal recalled-memory blocks are excluded from saved and live chat display,
including split streaming fences and context-only rows. The display filter
recognizes Hermes's block wrapper plus recalled-context system note; ordinary
Hindsight discussion, inline tag mentions and fenced code examples remain literal.
It does not disable recall, rewrite Hermes history or change raw pagination cursors.
Inflight prompt recovery uses the same display projection before comparing with
the latest saved prompt, including recalled-context removal and image references.
The comparison allows the snapshot producer's outer-whitespace trimming but keeps
attachment identity and all durable repeated rows. This prevents a second,
untimestamped user row from splitting one assistant turn during recovery.
Normalize ordinary history rows' null/empty `display_kind` to the same absent
kind used by inflight snapshots, and null `display_metadata` to absent metadata.
Otherwise identical saved and recovered prompts compare as different kinds and
the untimestamped inflight copy is appended after assistant activity. Nonempty
typed kinds remain intact; this does not globally deduplicate matching text.

`tests/app.test.ts` covers ordering, counts, sanitization, disclosure choices and
historical live-state isolation. `scripts/agent-view-smoke.mjs` now includes
fictional multi-round reasoning/tool fixtures in classic chat and the shared Agent
thread, desktop collapsed/expanded/running captures and mobile completed captures.
It remains isolated HTTP/WebSocket acceptance, not live Hermes or physical iOS.

## Compact subagent disclosures

`BackgroundTasks` uses one borderless, initially collapsed Subagents disclosure
per existing task group. Its summary distinguishes active (including queued and
starting), failed, unknown, interrupted and completed counts. Disconnected cached
activity is unknown, not live. Connection/read errors remain flagged when closed.
Expanding shows one-line child summaries; each child expands to its full goal,
model, tool/count/nesting metadata and exact literal result or error text. Native
keyboard controls, stable child keys, coarse-pointer 44px targets and reduced
motion are retained. The existing pinned-work height cap still bounds expansion.

No task identity, result suppression or historical placement contracts changed.
Internal-notification rows are excluded from history and cached turn display.
Reconnect snapshots retain their producer-owned `display_kind`/`display_metadata`:
hidden/internal wakeups never become user messages, while delegation/process results
remain collapsed result disclosures with their literal evidence. Incoming prompt
sync tolerates filtered rows without a false sync error. The task-recovery browser
fixture covers all four inflight kinds with a real parent reply still visible.
Trailing task strips do not end the foreground assistant turn: live Activity and
its open choice follow the last actual turn through saved-history key replacement.
The recovery browser fixture now uses a real 500-raw-row capped window and current
profile/pin APIs, and still checks missing/cold results, early-warning siblings,
quoted result delimiters, reconnect, navigation and exact stored placement.

## Layout and scroll stability

Routine saved-model restoration stays pending without announcing an unconfirmed
model error before Hermes replies. Actual confirmation requirements and failed
restoration remain visible and keep Send blocked.

Accepted Agent asks hand off to a fresh root owner without unmounting the existing
composer; delayed connection/model setup remains readonly and does not display
the accepted thread's Stop/tasks or replay its draft. A failed replacement retries
only the next root, not the already mapped ask. Cold startup keeps its existing
feed layout. Background chat-list refresh retains the loaded server window and
uses a separate explicit-pagination indicator, so sidebar/switcher labels stay
steady. Scope/connection replacement invalidates pending list settlement and
cleanup. Returning to the selected chat does not resume it again or clear drafts.
Unchanged task/process roster snapshots do not trigger transcript scrolling;
same-height inline typing likewise preserves the reader's position. Genuine
content/layout growth still follows the latest reply when following is enabled.

Agent-feed prepends retain the current visible ask rather than showing the new
page's first row. Keep that reading anchor through late preview expansion above
it; a new placeholder entering the viewport is not a new reader selection.
Capture before Vue patches, including any scrolling during a pending fetch, and
adjust by the anchor's remaining displacement so native anchoring is not doubled.
Ignore unchanged display metadata, hidden workspaces and replaced root owners.

`ChatSurface` observes content, scrollport and footer geometry as well as message
updates. Layout-only growth follows the latest reply only while the reader is
following; it does not pull an older reader down. Older transcript pages use a
retained message anchor, not total-height deltas that include concurrent streaming
at the tail. Selection/profile replacement invalidates pending positioning.

On mobile, an oversized composer/footer scrolls inside its available height so
expanded pinned work, drafts and images cannot clip Send. Short-drawer overflow
uses the drawer's actual container height: a visual-viewport-only keyboard shrink
does not necessarily change layout-height media queries. Slash-command suggestions
remain in their owning form but use a fixed, visual-viewport-clamped overlay, so
the scrolling footer does not clip their options. Reposition on nested scroll and
form/viewport resize; clean listeners when suggestions close. The maintained Agent
and mobile-navigation browser smokes cover these geometry regressions with
fictional fixtures; native iOS keyboard/compositor behavior remains unverified.

## Default Agent view

Agent is enabled automatically for a verified endpoint/principal/profile and is
the default landing view. The Experimental setting and browser opt-in preference
are removed; old preference values have no effect. Explicit chat links and
`?view=chat` retain classic access, and unsupported/unverified scopes fall back to
classic chat. Default Agent URLs are established before last-chat restoration.
Confirmed Agent membership filters ordinary sidebar groups and the switcher.
This includes separately persisted prepared-session IDs created during model
setup, not just accepted asks. Preparation verifies native metadata and scoped
identity but never creates a feed row; accepted mapping promotes it. Existing
unmarked orphan sessions cannot safely be recovered by title, message count,
typed model markers or source and remain visible rather than hiding real chats.
Thread Open chat and explicit links still work. Owner-scoped reference-only GET lookups accept up to 40 repeated `id`
parameters, so older members are excluded without loading the whole feed or any
transcripts. In-flight lookups are coalesced, stale-scope replies discarded, and
lookup failures leave chats accessible with an explicit retry warning.

The feed shows the original first user message and an inset thread link, never
Hermes's generated title or assistant-answer excerpts. The owner-approved cache
includes just the first message's display text and durable root key alongside
titles, timestamps, proven reply totals and unread metadata. Display text is capped
at 16,384 characters, with an explicit ellipsis when truncated. Later prompts,
responses, tools, recalled context and image bytes are discarded. Warm snapshots
do not fetch each chat's transcript. Stale/missing metadata refreshes in a bounded,
coalesced server queue without blocking cached snapshots.
Background replies give that link a Slack-style unread dot and
bold weight; the thread shows a thin New divider before its first observed unread assistant
turn. A thread is acknowledged only while Agent is visible, the document is
foregrounded, its controller is ready, and the reader follows the latest messages.
Closing it, switching workspaces or scrolling up does not acknowledge new replies.
Read watermarks persist in the existing principal/endpoint/profile-scoped
application database and are shared across reloads/devices. They only advance;
older requests cannot acknowledge a reply that appeared afterward. Current thread
history can acknowledge a durable row ahead of a slow summary refresh. Cached
metadata still requires a verified authenticated request, and logout/scope changes
discard queued client work. Older bridges retain session-local read state and the
bounded latest-eight-row preview fallback. Missing IDs do not invent boundaries.
Exact reply totals count visible user/assistant turns after the
root (including followups/steers), excluding tools, reasoning-only turns and
system notices. Partial histories show `Replies` without an invented total.
The chronological feed opens at its newest ask, including already-loaded mounts.
It follows content and viewport resizing while at the bottom, so lazy ask previews
cannot leave the newest content below the viewport. Scrolling up suspends following;
hidden/inactive feed geometry does not overwrite that reading choice.
Original asks come from accepted submissions or verified oldest-history reads,
never from a title or a later followup in a partial latest-history window. The
cache stores the first message separately from the generated title, preserves it
through summary refreshes, and hydrates older title-only caches in the background.
Missing originals show loading/unavailable text, not a title attributed to the user. Actual chat
turns have 12px separation; paragraphs/progress blocks retain their tighter gaps.

Opening a thread retains known feed counts/roster status and the thread header's
control positions. Cold history reads show a compact loading state, not an empty
chat; warm recovery retains its transcript. Genuine disconnections still show
Unknown. Empty live assistant rows remain mounted through early thinking/status
updates, independently of whether reasoning text has arrived.

Classic chat and Agent use the same compact, one-line, auto-growing composer.
The form measures 54px on desktop and 56px on phones for both empty and short
one-line drafts; longer/wrapped content grows to the existing cap. Paperclip,
options and the icon-only Send/Steer arrow have 44px phone targets. Model/reasoning
controls live in a native Message options dialog in classic/Projects and the
Agent root, not a permanent second row. Escape, Done and backdrop close it and
restore the options trigger. Guarded decisions and errors stay outside the dialog;
ordinary model application uses the trigger's busy state without shifting layout.
The root's explicitly applied model/provider choice is durable Agent-owned
metadata scoped by verified endpoint, principal and profile. New root clients
restore it through session-scoped Hermes settings; existing thread clients retain
their own settings. Never persist an inventory default as an explicit choice,
silently approve a guarded switch, or send under a fallback while restoration is
unresolved. The read-only model label beneath the thread title uses that selected
thread's actual state, not the root preference; absent models stay absent.
An active session's known model/provider is not overwritten by `model.options`.
On the inspected Hermes gateway, an unspawned agent's inventory can still report
the profile default even after a session-scoped model switch was acknowledged.
Inventory refreshes update available choices and reasoning, using their current
model/provider only before a runtime exists or when its model is unknown. Session
snapshots, accepted switches and live `session.info` retain their existing update
paths. The Agent browser fixture deliberately keeps a different lazy inventory
default and uses the native value-only acknowledgement, covering manual choice,
fresh-client restoration, next-ask root replacement and thread model labels.
Thread replies remain settings-free, inline after the messages on desktop and
bottom-pinned with a separately scrolling transcript on mobile. `inline-flow`
controls desktop scrolling independently of the compact `inline-reply` styling.
Browser checks cover short/long threads, expanded drafts and reduced viewport
height; physical iOS keyboard acceptance remains unverified. Compact sizing is the
shared default, not an Agent-only mode.

History and Agent root/preview reads request `include_compacted=true`, Hermes's
deduplicated display transcript (active plus compaction-archived messages, not
rewound/deleted rows). The default active-only model context can be exhausted even
when saved older messages exist, incorrectly removing Load older after backfill.
History keeps the 50-raw-row API contract and backfills toward 20 visible
user/assistant turns, capped at ten pages per window. Later read failures retain
successful pages and raw cursors. Same-chat recovery preserves an older prefix
only when stable raw-row overlap proves the shifted cursor. These are bounded
reads, not a guarantee of 20 turns when a single huge turn consumes the cap.

See [experimental-agent-view.md](experimental-agent-view.md) for the approved
scope, shared production ChatSurface/ChatClient architecture, multiple independent
runtime sessions, reserved-versus-durable identity handling, stable verified
principal ownership, separate durable application SQLite lifecycle/backups and
synthetic-only acceptance boundaries. This explicit storage exception is additive
to the auth-cache exception described below; no Hermes internals are
read and no transcript database or independent identity provider is introduced.

## Mobile sidebar navigation

Chat history has only Pinned and Recents sections; Recents preserves the existing
upstream activity order without calendar buckets or a date-refresh timer. A header
magnifier opens the existing ConversationSwitcher, retaining ⌘K / Ctrl+K and search
behavior without a permanent sidebar input. Opening from the mobile drawer closes
it first; dismissing the switcher restores focus to the navigation opener. The
opt-in Agent destination uses the existing blue/indigo tokens, a small agent icon,
chevron, hover/focus affordances and an explicit selected state.

At widths up to 760px, the existing `navigationSheet` native dialog and deferred
Teleport now host one full-height sidebar on every workspace. Bottom tabs, More
and body selectors are removed. The same reactive chat list/search/pins/activity
and workspace catalogs remain in `App.vue`; Results and Cron
retain their original controllers. The header Usage popover retains lazy quota and sign out. Chat creation, workspace
and catalog selections close idempotently before asynchronous work; Escape,
backdrop, auth/profile/endpoint and breakpoint changes reuse the existing cleanup.
Mobile top-level headers now use one hamburger and static title, with workspace
switching and project search only in the drawer (plus ⌘K / Ctrl+K search). Agent
inbox has no search or New ask header action. Threads have only Back to Agent,
title/model and contextual overflow; Close thread is not duplicated there. Back
returns to the inbox button, while the existing swipe opens the same drawer even
from a thread and dismissal restores Back focus. Desktop heading controls remain
unchanged. Short viewports scroll the full
sidebar; normal phone viewports keep the account footer outside the catalog's
scroll owner. Desktop rail/sidebar layout is unchanged.

Agent is the first mobile workspace action, above Chat/Results/Jobs. The redundant
mobile New chat button is removed; Chat uses the existing new-chat action. Reopen
an existing chat through history/search to retain its own draft and runtime.
Desktop keeps its explicit New chat action. The Memory workspace and its
inspection/editing/pending-preview code are removed, including navigation,
badges and workspace-only API helpers. Legacy Memory URLs normalize to Chat when
they identify a stored chat, otherwise Agent. Inline native memory approvals
remain explicit in chats; no Hermes memory data or approval policy is changed.

`#app` owns the bottom safe area; there is no tab-bar height or extra shell inset.
The visualViewport sizing and touch-send focus guard are retained because they
also protect the composer independently of tabs. Only the obsolete tab visibility
class and its tab-only regression were removed. `scripts/mobile-navigation-smoke.mjs`
uses fictional HTTP/WebSocket fixtures for the real Vue app, including CDP safe-area
and keyboard simulations, drawer touch/focus/selection, short viewport scrolling,
New chat/sign out and desktop. `composer-enter-smoke.mjs` and `last-chat-smoke.mjs`
cover native input and durable selection separately. These do not establish
physical iOS native-edge/keyboard behavior or live authenticated acceptance.

The viewport-fixed `body` explicitly paints `var(--page)`, not just the root
canvas. WebKit's [fixed-container edge detection](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/page/LocalFrameView.cpp)
reads the candidate renderer's background and otherwise samples
[fixed/sticky layers separately](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/page/PageColorSampler.cpp).
Leaving the fixed body transparent can therefore prevent a definite edge color
even when the page looks solid. The browser smoke asserts the opaque theme-colored
body; this is a native top-edge blur candidate, not physical iOS confirmation.
No status-bar metadata, safe-area spacing or header positioning changes are made.

## Last-opened chat

`ChatClient` restores only after authentication and endpoint/launch-profile
discovery; unresolved scope never falls back to the bridge's browser origin.
The existing `/api/auth/me` contract at the research revision below exposes
`provider`, `user_id` and `org_id`; use these IDs, never display names or email,
to partition local references. Authenticated installations without stable
principal metadata skip browser-local recovery. This is not upstream tenancy.
References contain only stored chat IDs and profiles. Existing history/resume
logic remains authoritative for runtime IDs and compression descendants.
Explicit `?session=` URLs and newer user selections take priority. New chat and
logout clear the reference; missing metadata targets are discarded, while
temporary lookup/history failures keep the reference and leave startup usable.
`tests/last-chat.test.ts` and `scripts/last-chat-smoke.mjs` exercise fictional
lifecycle fixtures, not live OIDC or production Hermes.

## Native chat pins

See [server-pins.md](server-pins.md) for the inspected native flag/PATCH contract,
loss-preserving per-entry browser migration, profile/lineage identity, pin-backfill
pagination and browser-fixture acceptance limits. No Hermes or bridge API change
is required.

## Retired notification system

Browser and background reply notifications, observers and their storage API are
removed. See [retirement and upgrade](notification-retirement.md). Hermes protocol
notifications and unread/read-watermark evidence remain active.

## Terminal sudo password prompts

The installed `tui_gateway/contracts/server_requests.py` registers terminal
`sudo` with `SudoRequestParams` (`session_id`, optional `command` defaulting to
an empty string) and `ValueResult`. `tui_gateway/agent_callbacks.py` supplies the
original command redacted server-side and sets a 120-second `_ask` timeout.
Agora renders that command as inert text; it does not reconstruct the unredacted
command or execute sudo itself.

Answer through the existing `request.answer` RPC with
`{id, result: {value: <exact password>}, profile}`. Cancel with `{value: ""}`;
do not trim passwords or add `session_id` to this request-ID-scoped RPC.
The existing authenticated WebSocket and bridge forwarding need no new API.
Passwords are transient masked form state only, never composer/transcript content
or browser storage. Both model and DOM input clear before answering and on
disable, request replacement, and unmount (including server `request.cancel`).
Duplicate form submission is blocked; stale answers cannot target a replacement
request/profile/runtime, and sudo response errors do not display raw server text.
Resume restores pending requests, never typed passwords; no automatic retry.

Component/protocol tests and `scripts/sudo-request-smoke.mjs` use fictional inputs.
The browser fixture checks exact response JSON, cancellation, expiry notification,
request replay, disconnect/recovery, storage/history isolation, and three viewport
sizes. No real sudo execution or authenticated live acceptance was performed.
`display.install.sudo`, generic `secret`, and vault-management features are not
part of terminal sudo support and remain unsupported where previously unsupported.

## Browser credential prompts

Verified against the installed Hermes revision
`d526f14714ce8a95cafd7f3a95d1eab5b6e0b910` in
`tui_gateway/contracts/server_requests.py` and `tui_gateway/agent_callbacks.py`:

- `vault.save_login` carries `{origin, site}`; answer with
  `{value: JSON.stringify({identifier, password})}`.
- `vault.unlock_prompt` carries `{backend, display_name}`; answer with
  `{value: <master password>}`.
- `vault.code` carries optional `{site, hint}`; answer with `{value: <code>}`.
- Cancel any of these with `{value: ""}` through the existing `request.answer`
  RPC with `{id, result, profile}`. The request ID identifies the pending input;
  do not send `session_id`, which `RequestAnswerParams` rejects. Runtime session
  IDs remain necessary for session-scoped RPCs such as `approval.respond`.

Agora renders masked input cards and does not put answers into its composer,
transcript, or browser storage. Submitted cards prevent duplicate submission;
inputs clear when disconnected or replaced. Resume snapshots restore pending
requests, never previously typed secrets. Hermes owns encrypted login storage,
origin binding, manager unlock, and browser filling. No vault-management panel,
browser-preview bridge, or Hermes API patch is introduced. Unknown requests
remain explicitly unsupported. Component and protocol tests use synthetic
credentials; live browser-login/2FA acceptance remains unverified.

The initial client is now implemented. See [integration.md](integration.md) for
implementation behavior and validation limits. This document retains the original
research baseline and planning observations. The implemented UI now uses `/`,
not the original `/agora/` suggestion; see the current deployment guide. The original same-origin suggestion
is now optional: the owner requested standalone laptop use with a configurable
endpoint. See [integration.md](integration.md#laptop-connection) for the implemented
loopback PKCE service; native desktop packaging remains deferred.

## Objective and fixed decisions

**Required:** implement the small chat client described in [product.md](product.md).
Vue, Nix/direnv, direct Hermes manage/dashboard integration, and login through
Hermes OIDC are fixed. Hermes owns conversation persistence and execution; no
Agora identity or conversation database, agent runner, or independent authentication
backend. Storage exceptions are the disposable server-side SQLite login-session
cache described in [integration.md](integration.md#login-session-cache), plus the
durable Agent-owned metadata described above. Hermes storage access and an Agora
conversation database remain forbidden. The former push storage exception is retired.

**Suggested:** Vue 3 + TypeScript + Vite, npm with a lockfile, static production
assets, and a single server/profile. Choose remaining libraries during
implementation. Keep API and WebSocket state testable outside components.

## Current system and references

**Observed, 2026-10-05:** Agora was empty apart from `.git`. This handoff adds
documentation and a minimal Nix shell; there is no app, test suite, or deployment.
`~/dev/tob` uses Vue/TypeScript/Vite, npm, a Nix flake with direnv/devenv, and
same-origin routing. Relevant local files: `flake.nix`, `devenv.nix`, `.envrc`,
`frontend/package.json`, and `frontend/vite.config.ts`. Borrow conventions, not
its Go backend, PostgreSQL service, or password authentication.

Source snapshots inspected (not a tested compatibility matrix):

| Repository | Revision | Use |
| --- | --- | --- |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent/tree/e1fdf003a668f97bf5a53d7675c1e70b1dcfec34) | `e1fdf003a668f97bf5a53d7675c1e70b1dcfec34` | Authoritative dashboard and gateway contracts |
| [Hermes Conduit](https://github.com/kaishi00/hermes-conduit/tree/7ff9d85377f02a63b5fbd3a13866d4de538efa0b) | `7ff9d85377f02a63b5fbd3a13866d4de538efa0b` | Direct-client behavior and recovery reference |
| [hermes-webui](https://github.com/nesquena/hermes-webui/tree/8368f5522d086b604c6f23a6b22ea52c5cf40ebe) | `8368f5522d086b604c6f23a6b22ea52c5cf40ebe` | UI reference only; contains direct SQLite access |

The verified upstream command is `hermes dashboard`. “Manage/dashboard” in this
project means that built-in server, not a guessed `/manage` API or the separate
`gateway/platforms/api_server.py` API. Do not mix those protocols.

## Relevant upstream code

Paths below are relative to the pinned Hermes Agent tree above:

- `hermes_cli/web_routers/sessions.py`: HTTP session list/history/rename/delete.
- `hermes_cli/web_routers/chat_ws.py` and `hermes_cli/web_server_chat.py`:
  WebSocket mount, ticket authentication, and Host/Origin checks.
- `hermes_cli/dashboard_auth/routes.py`, `middleware.py`, `cookies.py`:
  browser login, callback, identity probe, refresh, logout, and ticket minting.
- `plugins/dashboard_auth/self_hosted/__init__.py`: generic OIDC provider.
- `tui_gateway/ws.py`, `tui_gateway/contracts/sessions.py`,
  `prompt_voice.py`, and `events.py`: wire behavior and typed contracts.
- `apps/shared/src/gateway-contract.generated.ts`, `gateway-events.ts`, and
  `json-rpc-gateway.ts`: existing TypeScript definitions/client machinery.
  Assess reuse and license obligations before copying or adding dependencies;
  do not import the entire upstream desktop application.
- `website/docs/user-guide/features/web-dashboard.md`: operator configuration.

In Conduit, inspect `Conduit/Services/HermesClient.swift`,
`PersistedTranscriptWindow.swift`, and `ChatResumePolicy.swift` for recovery
behavior. `NativeAuthClient.swift` documents the native PKCE protocol now used
by Agora’s local Node service. The callback terminates in that service, not in
the SPA; hosted static mode continues to use browser cookie login.

## Observed HTTP and WebSocket surface

This is an orientation map, not a complete schema. Inspect request/result types
against the actual server before implementation.

| Operation | Verified surface | Notes |
| --- | --- | --- |
| Server/auth status | `GET /api/status` | Inspect `auth_required`; ungated mode is not an OIDC test |
| Providers / identity | `GET /api/auth/providers`, `GET /api/auth/me` | Provider names come from Hermes; identity response omits tokens |
| Browser login | `GET /login?next=…` or `/auth/login?provider=…&next=…` | Full browser navigation; `next` must be a safe same-origin path |
| Callback / logout | `GET /auth/callback`, `POST /auth/logout` | Hermes sets/clears cookies; logout redirects to its login page |
| Live-chat credential | `POST /api/auth/ws-ticket` | Returns `ticket`, `ttl_seconds`; single-use, currently 30 seconds |
| Sessions | `GET /api/sessions?order=recent&limit=20&offset=0` | Profile-aware; server has pagination/filter defaults |
| History | `GET /api/sessions/{id}/messages` | Explicit `limit`, `offset`, `order=latest`; returns resolved ID and pagination |
| Rename / delete | `PATCH /api/sessions/{id}`, `DELETE /api/sessions/{id}` | Rename body includes `title` and optional `profile`; check deletion parameters |
| Live transport | `/api/ws` | JSON-RPC 2.0, not REST chat or SSE |

In gated mode, obtain a fresh ticket per socket attempt. The inspected server
accepts protocols `hermes-gateway-v1` and `hermes-gateway-ticket.<ticket>` together,
or `?ticket=…`. Prefer the supported subprotocol mechanism to keep tickets out of
URLs; verify it against the deployed version and proxy. Ordinary cookies alone
are not the documented ticket exchange. Never expose a static backend token.

The initial notification has `method: "event"` and
`params: {type: "gateway.ready", payload: …}`. Other events use that envelope,
with session identity and optional sequence information. Wait for readiness,
correlate RPC replies by ID, and support the upstream newline-delimited framing
(including coalesced events). Do not assume each message is one text delta.

Relevant RPCs are `session.create`, `session.resume`, `prompt.submit` (text and
session ID), and `session.interrupt`. Create returns both `session_id` and
`stored_session_id`. Incoming activity includes `message.start`, `message.delta`,
`message.complete`, tool/status events, and requests needing user input. Inspect
`approval.pending`, `approval.respond`, `request.answer`, and server-to-client
request contracts rather than inventing a generic approval payload.

## Original suggested browser/deployment arrangement (hosted mode)

Use one public origin, for example `https://hermes.example.com`:

| Public path | Owner |
| --- | --- |
| `/agora/` and its assets/client routes | Agora static files, with SPA fallback only here |
| `/api/*`, including `/api/ws` | Hermes, preserving HTTP errors and WebSocket upgrades |
| `/login`, `/auth/*`, and remaining dashboard routes | Hermes |

This preserves the existing dashboard and avoids cross-origin cookies/CORS as a
v1 requirement. A reverse proxy is routing infrastructure, not a second agent
backend. Do not put an SPA fallback in front of auth/API routes. Mirror this
layout in the Vite development proxy; confirm Host/Origin handling rather than
disabling Hermes's checks.

Login navigates to `/login?next=%2Fagora%2F` (or a validated conversation route).
Hermes performs the provider exchange at `/auth/callback`, sets HttpOnly cookies,
and returns to Agora. Probe `/api/auth/me`, then mint the socket ticket. On auth
expiry, pause actions and offer sign-in again; distinguish 401 from network/403
errors and avoid redirect loops. Logout must reach Hermes and clear local chat
state/close sockets. Hosted browser mode leaves refresh to Hermes. Laptop mode
instead performs native-token refresh in the local service, outside the browser.

Configure OIDC on Hermes, not in Vite environment variables. Relevant operator
settings are `HERMES_DASHBOARD_OIDC_ISSUER`, `HERMES_DASHBOARD_OIDC_CLIENT_ID`, and
`HERMES_DASHBOARD_PUBLIC_URL`. For the example above, public URL is
`https://hermes.example.com` and the registered callback is
`https://hermes.example.com/auth/callback`, not `/agora/`. The configured provider
can be `self-hosted`; discover available providers instead of hardcoding Nous.

**Observed trap:** this revision activates the auth gate on non-loopback binds;
the ordinary loopback dashboard is ungated. Putting a proxy in front does not
automatically turn authentication on. Verify `/api/status` reports auth required,
use a gated backend configuration, and keep its listening port restricted by the
deployment. A real login/callback test must exercise that configuration.

## Findings and constraints

- The dashboard is a machine-management surface. OIDC authenticates access;
  do not promise independent private chat accounts or invent client-side tenancy.
- REST history can resolve an ID to a compression descendant and include ancestor
  messages. Runtime IDs and durable IDs are distinct. Carry profile context
  consistently through REST and RPC, even without a profile picker.
- Resume snapshots contain running/pending state and can be partial. Paginate
  history explicitly, reconcile it with live activity, and prevent stale fetches
  from replacing the newly selected session. Do not concatenate snapshots blindly.
- A disconnect does not cancel a run. Reconnect with backoff and a new ticket,
  then resume/reconcile. Do not create a replacement chat when resume fails.
- A lost submit reply has an ambiguous outcome. Do not automatically resend;
  reconcile with Hermes and let the user decide if necessary. Create has an
  optional idempotency key in this revision; verify support before relying on it.
- Approval/input prompts can survive reconnects. Restore authoritative pending
  state, keep request IDs, and handle expired/already-answered requests visibly.
- Browser storage should not become a second transcript database. Use server
  history and transient UI state; avoid raw HTML and credential/content logging.

## Open questions for implementation

**Original unknowns:** the deployed Hermes revision, public URL, OIDC provider,
profile, and reverse-proxy setup. The owner subsequently supplied
`https://hermes-manage.vjcbs.be`; its public status advertises cookie and native
PKCE authentication through a self-hosted provider. Its exact revision remains
unverified. Confirm live authenticated behavior before claiming compatibility. The inspected HEAD is a research
baseline, not a minimum supported release or proof of successful integration.

**Unknown:** which upstream client/types can be consumed cleanly as a dependency
versus a small attributed subset. Check packaging, licensing, framing, heartbeat,
and replay behavior before writing new transport code.

**Suggested defaults, not additional features:** use `/agora/`, one server/profile,
and static assets. Resolve exact history reconciliation, deletion during a live
turn, and the supported approval/input shapes from the target server's contracts
and tests. Surface incompatibilities instead of silently dropping interactions.

## Validation

The shell can be checked with `nix flake check path:. --no-build`; use
`nix develop path:.` or direnv for application checks once implemented. Add and
document actual typecheck, test, and build commands with the application.

Meaningful automated coverage: RPC correlation/framing, auth expiry, ticket renewal,
session switching with delayed results, reconnect/history reconciliation without
duplicate prompts, ID changes, and pending approval recovery. Use synthetic data.

With a real gated Hermes + OIDC deployment, verify login/callback/return, refresh,
logout, new/resumed chat, streaming, stop, rename/delete, history pagination,
and an approval/clarification round trip. Reload during a run and disconnect
mid-stream; confirm resumption without restarting the prompt. Check desktop/mobile
layout, keyboard use, Markdown safety, and deep-link reloads. Record the tested
Hermes revision and deployment arrangement. Mock-only tests do not establish
OIDC, cookie, Origin, or proxy compatibility.

## Cron workspace contract

The Cron workspace uses dashboard HTTP APIs, checked against Hermes revision
`e1fdf003a668f97bf5a53d7675c1e70b1dcfec34` in
[`web_routers/cron.py`](https://github.com/NousResearch/hermes-agent/blob/e1fdf003a668f97bf5a53d7675c1e70b1dcfec34/hermes_cli/web_routers/cron.py)
and [`web_models.py`](https://github.com/NousResearch/hermes-agent/blob/e1fdf003a668f97bf5a53d7675c1e70b1dcfec34/hermes_cli/web_models.py).
This is source verification and mock coverage, not live authenticated validation.

- List: `GET /api/cron/jobs?profile=<name>` returns a job array.
- Create: `POST /api/cron/jobs?profile=<name>` accepts the creation fields directly.
- Edit: `PUT /api/cron/jobs/<id>?profile=<name>` accepts `{updates: {...}}`.
  Send only changed fields to preserve schedules and unexposed settings.
- Pause/resume/trigger: `POST /api/cron/jobs/<id>/<action>?profile=<name>`.
  Triggering a paused job also resumes it. Do not automatically retry writes.
- Delete: `DELETE /api/cron/jobs/<id>?profile=<name>`.
- Runs: `GET /api/cron/jobs/<id>/runs?profile=<name>&limit=<n>` returns
  `{runs, limit}`, capped at 100, with no offset pagination.

Resolve an explicit profile from the current conversation or
`GET /api/profiles/active` before listing or mutating jobs. Run conversations use
ordinary session-message history, read-only; never resume scheduler-owned
sessions through the chat WebSocket. Script-only `source: cron_output` rows expose
previews rather than full session history. Do not fetch their internal output
paths. The bridge permits only the listed cron route/method families, with its
existing authentication and Origin checks.

## Mid-turn steering

`session.steer` is verified in Hermes's `tui_gateway/contracts/sessions.py` and
`methods_session.py` at the cron research revision above. Send
`{session_id: <runtime ID>, profile, text}`. Only `status: "queued"` acknowledges
acceptance; `rejected` retains the draft. A compression race can enqueue guidance
for a subsequent turn, so do not promise immediate application. Unsupported
agents/methods return an RPC error. Never automatically fall back to
`prompt.submit`, interrupt, or retry an ambiguous steering request.

Agora exposes text-only steering while a turn is running, keeps Stop available,
and blocks steering during context compression or pending approval/input. History
already projects `display_kind: "steer"` into readable `display_content` through
the existing session-message API. Tests cover acknowledgements, rejection,
connection loss, stale responses after session switches, and composer submission.
Live steering against the deployed Hermes revision remains unverified.
