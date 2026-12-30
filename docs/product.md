# First-version scope

## Required outcome

A user signs in through the Hermes dashboard's OIDC flow, opens or creates a
session, sends a message, sees the reply arrive, and returns later to continue
the same conversation. Hermes is the source of truth throughout. Agora can run
on a laptop and connect to a remote Hermes endpoint configured in `.env.local`;
Hermes does not need to host the UI. A production Node bridge can also serve
Agora behind an HTTPS reverse proxy using AGORA_PUBLIC_ORIGIN; hosted login
requires an operator-maintained Hermes HTTPS callback allowlist patch. Native
desktop packaging is deferred.

## Core interface

- Session list ordered by recent activity, with loading, empty, and error states
  and a way to load more. New chat, open/resume, rename, and confirmed delete.
  Show a running indicator and distinguish sessions waiting for input.
  Use only Pinned and Recents sections, preserving recent-activity order. Search
  opens from a header magnifier or ⌘K / Ctrl+K rather than a permanent search field.
  Native Hermes pins keep chats above Recents and sync across clients of the
  same endpoint/profile (not per-login isolation). Existing local references migrate
  additively with per-entry confirmation and visible pending/retry state; see
  [migration and archive semantics](server-pins.md).
- Conversation view with user/assistant messages, readable Markdown and code
  blocks, and compact tool activity. Load older history without fetching every
  conversation in advance.
  Generated non-image `MEDIA:` files, including PDFs, render as filename cards
  with authenticated, profile-scoped downloads; code examples stay literal.
- Text composer with send and stop controls. Keep an unsent draft during a
  temporary disconnect; show sending, running, reconnecting, and failed states.
  Attach images and PDFs through the picker, paste or drop: up to eight files,
  each at most 10 MiB. PDF uploads preserve the original file and render filename
  cards with profile-scoped downloads. No inline PDF viewer; steers remain text-only.
- Inline memory approval cards show the proposed change and explicit save/reject
  controls in the owning conversation. No separate Memory workspace, saved-memory
  editor or staged-write preview browser; Hermes memory remains enabled and
  requests are never answered automatically.
- Results workspace with All results selected initially.
  Individual sidebar jobs filter a chronological output feed; no duplicate job
  dropdown. Render actual assistant output with safe Markdown, not run titles.
  Group visible runs by their local calendar day, with dated Today/Yesterday
  headings and horizontal divider lines. Card headings and footer actions carry
  decorative document/settings icons; run times use readable relative-day labels.
  Running, Finished and Unknown describe per-run evidence; Finished does not imply
  success. Never apply a job’s latest status to older runs. Script-only runs show
  API previews with their full-output limitation. Conversations and older history
  load on demand, read-only. Manage job opens the exact Cron job after loading.
  Limit the feed to recent runs supported by Hermes, with bounded output pages
  and concurrent reads; refresh only an active, connected, visible workspace.
- Cron workspace for creating/editing jobs, pause/resume, confirmed manual runs
  and deletion, and read-only recent run history through the dashboard APIs.
- Explicit controls for agent approval/clarification requests needed to finish
  an ordinary chat. Show unsupported requests clearly; never silently accept them.
  Terminal `sudo` requests show Hermes's redacted command and a transient masked
  password input with explicit Submit/Cancel. Preserve the exact password and
  send it directly through `request.answer`, never chat/history/browser storage.
  Clear the field on submission, cancellation, withdrawal, replacement, and
  disconnect. Hermes controls expiry; app-level installer sudo and generic secret
  capture are outside this feature.
- Login/logout and a clear expired-session state. Preserve the selected chat
  across login and reload using its URL, or a browser-local stored-ID/profile
  reference scoped to the resolved endpoint, launch profile and available
  authenticated principal IDs for classic fallback. A fresh `/` lands on Agent
  when its stable endpoint/principal/profile scope is verified. Explicit chat
  links and newer user choices win over automatic landing/restoration. New chat,
  selected-chat deletion and explicit logout
  clear the remembered selection; temporary connection failures do not.
  Completed bridge logins survive process restarts through a disposable
  server-side SQLite cache with a rolling 30-day idle limit by default.
  Tokens never enter browser storage; Hermes still controls grant expiry and
  revocation. Logout and idle expiry clear the cached login, not conversations.
  Memory-only storage remains an explicit opt-out; pending sign-ins must restart
  after a process restart. This cache is not an identity or transcript database.
  Signed-out users see a dedicated sign-in screen with
  one prominent sign-in action; connection errors remain visible there.

- Responsive layout, keyboard-accessible controls, visible focus, and sensible
  scrolling that preserves the current reading location as Hermes starts, streams
  and completes a reply, even when initially at the bottom. Latest messages is a
  one-shot jump, not an automatic-follow toggle. Opening a chat still loads its latest history.
  On mobile, one native full-height left drawer replaces all bottom tabs and
  More. Top-level headers use one hamburger and a static title, never a workspace
  dropdown. Agent inbox search stays in the drawer and ⌘K / Ctrl+K; the always-visible
  root composer needs no duplicate New ask button. Thread headers use Back
  to Agent, title/model, Usage and contextual overflow, with no hamburger or duplicate
  navigation actions. Back returns to the inbox's drawer button; the existing
  edge swipe still opens the same drawer from threads. Agent comes first
  when available, followed by Projects, Results and Jobs. New project starts a native conversation;
  Projects navigation retains the current one. Search/history/pins and activity indicators
  retain access to existing chats. There is no Account destination or drawer footer.
  Workspace-specific result jobs (including All results) and
  scheduled jobs use the same drawer, not duplicate selectors in the main body.
  Selection, Escape and backdrop close it idempotently and restore focus.
  A small header Usage gauge opens identity, deliberate sign out and on-demand quota
  in an anchored popover, without navigating or changing drafts. Quota loads only
  when opened, in the active profile; Escape/outside closes it and scope changes
  discard pending results. Legacy Account URLs normalize without creating a chat.
  There is no Settings destination or browser/background reply notification system.
  Post desktop uses one left heading switcher, no hamburger or
  duplicate footer navigation; Projects, Results and Jobs retain their
  workspace sidebars. Chat drafts, attachments and runtime/profile state remain owned by the
  existing controllers. The composer uses the available viewport and safe area,
  with no tab reservation. The existing experimental swipe and button fallback
  retain their physical-iOS acceptance boundary.

Session deletion must use the upstream API and display upstream failures. Keep
selection, history, and live events associated with the correct session when
switching quickly. On reconnect, recover the server's state before enabling more
actions; losing a socket does not mean the agent stopped.

## Suggested defaults

One configured Hermes server and one configured/default profile per deployment.
Use Hermes's configured model and agent settings. While a turn is active, expose
text-only steering through `session.steer`; keep Stop available. Do not silently
fall back to a new prompt or retry an uncertain steer. Still handle busy
states returned by Hermes, including work started from another client.

## Default Agent channel

Agent is automatically enabled on a verified stable endpoint/principal/profile
scope and is the default landing view for a fresh `/`, ignoring any old local
opt-in preference. There is no Settings checkbox or disabling toggle. It does not
change or classify existing classic chats. Each root ask is an independent
ordinary Hermes chat. Confirmed Agent members are excluded from Pinned, Recents
and the ordinary chat switcher; explicit chat links, thread **Open chat**, and
internal classic recovery remain available. Followups, Stop and input
requests stay bound to that chat. Desktop side threads and mobile full-screen
threads reuse the rich chat surface and existing sidebar. The Node bridge and
verified stable scope are required; missing scope or unsupported installations
fall back to classic chat without reclassifying history. Durable
principal/endpoint/profile-scoped metadata includes reference/order, cached Hermes
titles and timestamps, proven reply counts, and monotonic read watermarks. The
feed displays the original first user message, not Hermes's generated title.
This owner-approved storage exception also permits caching only that first
message's display text, capped at 16,384 characters with an explicit ellipsis for
longer messages. Later prompts, responses, tools, recalled context and image bytes
are excluded. The cache remains separate from disposable authentication data.
Cached feed rows render without loading each chat's messages, then refresh in the background.
Unread replies use dots and bold reply links, with a New divider in the thread.
The Agent sidebar entry also shows one dot while known unread replies remain,
including in the mobile drawer and while another workspace is open.
Only the visible thread following the latest messages is marked read; read state
survives reloads and is shared by devices in that same authenticated scope.
Hermes titles are cached, never rewritten to classify chats. For later bookmarks
are explicitly browser-local, reference-only UI metadata. Older bridges retain the bounded preview/session-local fallback.
See [contracts, lifecycle and evidence](experimental-agent-view.md).

Agent remembers the explicitly applied model/provider choice for new asks in its
durable signed-in endpoint/principal/profile scope, across launches and devices.
It applies that choice through Hermes's existing session settings, not global
configuration. Restoring a choice never silently confirms a guarded model switch
or submits a prompt. An unavailable or unconfirmed saved model must not silently
send using the default; choose another model or resolve the confirmation first.
Existing threads keep their own Hermes model. A compact, read-only model label
appears beneath the thread title on desktop and mobile, without adding model
selectors to the thread composer. Unknown models are omitted, not guessed.

## Post and Projects

Post implements the approved ivory/rust request inbox and warm dark counterpart,
with Agent home, separate root/reply composers and desktop split/mobile list-thread
navigation. Desktop keeps the same left inbox width and position even without a
selection or asks, with a quiet outline icon and “Select a thread” on the right;
mobile remains inbox-only until selected. Projects is native standalone Hermes
conversation history with Pinned/Recents, search, new, rename, pin and confirmed
delete. There is no Chats destination, grouping, membership metadata, move action
or extra project level. Existing standalone history stays visible without
migration; Agent members stay Agent. Only For later bookmarks use scoped local
reference metadata. No shared context, models, repositories or execution settings are implied. See
[Post persistence, contracts and acceptance](post-projects.md).

## Deferred

Multiple-server/profile management, global model/provider settings, prompt editing or
branching, uploads other than images/PDFs, inline PDF viewing, voice, terminal/file browser, tasks/boards, skills,
MCP management, analytics, offline mode, and custom account
management. No feature parity with Hermes's dashboard, Conduit, or hermes-webui.

## Acceptance

With a real OIDC-enabled Hermes dashboard, a user can sign in, create a chat,
stream a reply, stop a turn, answer an approval/clarification, resume after a
reload, rename/delete a session, and log out. A dropped connection or expired
login produces a recoverable state without duplicated prompts or messages.
No Agora process needs the Hermes home directory or database mounted.

In-chat background activity includes a delegated-task panel with goals, lifecycle
status, model, tool activity, and expandable results or errors. Task completion
notices in stored history are distinguished from user messages.
Running tasks stay pinned above the composer while the transcript scrolls.
When a task finishes, its card is placed at that point in the conversation.

The shared composer is one row for empty and short one-line drafts: a 54px form
on desktop and 56px on phones, with 44px phone action targets and an icon-only,
accessibly named Send/Steer arrow. Longer content grows to the existing scrolling
cap. Agent asks and Projects expose model/reasoning through one Message options
icon; replies stay settings-free. Hermes supplies the inventory and remains
authoritative for applied settings. Guarded switches require explicit confirmation;
decisions and errors stay visible outside options.
