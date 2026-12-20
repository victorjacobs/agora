# Agent view

**Agent** is the default landing view for a fresh `/` on a verified stable
endpoint/principal/profile scope. It enables automatically whenever that scope
is verified, ignoring the old browser-local opt-in preference. There is no
Settings checkbox or disabling toggle. Explicit chat links and classic **Chat**
navigation remain available in the existing sidebar. Classic chats, including chats named
“Main”, keep their existing behavior. No existing chat is classified or migrated.
There is no save/bookmark or “For later” feature.

Each root ask creates a separate ordinary Hermes chat using `session.create`
(`source: desktop`, `close_on_disconnect: false`, a new idempotency key) and
`prompt.submit`. A model/reasoning choice prepares and configures that same real
session through the existing production settings APIs. Slash commands remain
available inside classic chats and owning threads; the root ask composer directs
them there without creating a phantom channel entry. The next root starts with
Hermes's profile defaults. Root asks run independently. A selected thread uses
its owning `ChatClient` for followups, steering, Stop, approvals and input requests.
The shared `ChatSurface` renders classic chats and threads, including tools,
reasoning, tasks, processes, images, files and previews. Agent-created chats remain
ordinary Hermes history, but confirmed members stay out of Pinned, Recents and
the chat switcher. **Open chat** in a thread and explicit chat links still provide
classic access without changing Agent membership.
Only verified endpoint/principal/profile-scoped membership controls filtering,
never titles or Hermes source heuristics. Candidate IDs outside the loaded feed
window are checked in batches of at most 40 through repeated `id` parameters on
the existing metadata GET. These checks do not load transcripts or populate the
feed. Failed lookups preserve access and show an explicit retry warning.

Desktop uses a channel feed and side thread; mobile uses a full-screen thread
and the same left sidebar, never bottom tabs. Messages use compact, left-aligned
bold author names inline with the first paragraph (the signed-in display name,
or “You” when unavailable, and “Hermes” in the blue accent) rather than user bubbles
or avatars. Rich blocks keep their normal layout. On desktop the compact thread
reply follows the last message in the same scroll area. On mobile it stays at
the bottom like classic chat, with an independently scrolling transcript. Thread
replies have no model/reasoning selectors; Agent roots
retain those selectors. Classic chats use the same compact, auto-growing textbox
while retaining their model/reasoning controls.
Root, reply and classic drafts are
separate transient state. No browser-local Agent preference controls availability
or default landing. Membership/order is server-side
and shared by authenticated devices of the same principal/profile. Reloading
refetches transcripts from Hermes; only the first user message's display text is
cached for the feed, never replies or full transcript copies.

Navigating to classic Chat does not remove references, delete Hermes chats, or
stop active work. Returning to Agent restores the feed. Signing out closes
browser transports, not Hermes execution. The same
principal's references survive logout, login expiry and a new login. A different
principal, endpoint or profile gets a separate channel. This isolates Agora
placement metadata, **not** access to Hermes's installation-wide chat APIs.

## Durable application metadata

This feature requires the Node bridge and stable verified `/api/auth/me`
`provider` and `user_id` values (plus nullable/optional `org_id`). Ungated/static
installations or an unavailable identity/metadata API show Agent as unavailable
and fall back to classic chat; a missing stable endpoint/principal/profile scope
never enables Agent. They do not reinterpret existing chats or substitute an empty channel.

`AGORA_APP_DB` selects a **durable**, separate SQLite application database. The
default is `$XDG_STATE_HOME/agora/application.sqlite`, falling back to
`~/.local/state/agora/application.sqlite`. An empty path or `:memory:` is rejected
by the runtime configuration helper. The bridge opens it lazily on the first
Agent metadata request, using the existing Node SQLite infrastructure without
another dependency. Its private directory/file modes are `0700`/`0600`. Run one
bridge process per deployment, as required by the existing authentication bridge.

The database holds a hash of the verified principal and canonical endpoint,
explicit profile, stored Hermes chat ID, monotonic ordering and creation time.
It also caches Hermes titles, the first user message's display text and durable
root key, activity timestamps, proven visible reply counts, durable reply IDs,
cache freshness and monotonic read watermarks. First-message text is capped at
16,384 characters with an explicit ellipsis when longer; image-only roots show
`Image` without storing image bytes. It contains no full transcript, later prompt,
assistant response, recalled context, reasoning, tool output, credentials,
runtime ID, browser-session ID or duplicated execution state. Each authenticated request
re-verifies identity server-side. The client cannot choose an owner. Membership writes require an exact current
endpoint/principal/profile scope precondition, so a delayed write from an earlier
login is rejected before storage rather than only ignored after its response. Mutations
retain the bridge's Host/Origin/CSRF checks; request fields, response identity,
profile and ordering are validated. A post-submit authenticated Hermes metadata
lookup must confirm the exact stored ID/profile before membership is written.
`session.create` alone only reserves an ID in the inspected Hermes baseline; it
is not proof of durable history.

Model/reasoning setup can persist a chat with a typed `model_switch` row before
any human ask. Agent records verified prepared-session IDs separately from feed
references, under the same owner/profile, so those chats stay out of ordinary
history, pins and search across reloads. Page reads advertise
`preparedSessions: true`; POST `{scope, action: "prepare", id}` verifies native
ID/profile and the current principal before saving. A native 404 returns
`prepared: false` without claiming durable provenance; live root/recovery IDs
remain hidden locally and registration retries at subsequent settlement or an
explicit membership retry. Bounded ID lookups return `preparedIds` separately
from accepted `entries`. Accepted reference mapping removes the prepared marker
and adds the ask normally; preparation alone never manufactures a feed entry.

Old orphan sessions with no saved Agent provenance remain visible. Untitled
names, empty counts, `model_switch` markers and `source: desktop` also occur in
ordinary chats and cannot safely reconstruct ownership. No chats are deleted or
globally hidden by title/count, and direct chat links remain available.

Agent's model/provider preference is stored separately in the same application
database, under that verified owner/profile. Page reads advertise
`modelPreference: null | {model, provider}`; `POST /api/agora/agent?profile=...`
with `{scope, action: "model", model, provider}` saves and returns that preference.
This writes only Agora metadata, not Hermes global configuration. The client
records explicitly applied session choices, restores them for new root composers
through existing Hermes model controls, and leaves each existing thread's actual
session settings untouched. Guarded switches still require explicit confirmation;
failed/unavailable restoration blocks sending under a silent default. A failed
metadata save remains visible and retryable without disabling the already applied
model. Older bridges that omit the field receive no unsupported preference POST;
the UI warns that a new selection cannot be remembered next launch.

Unlike `sessions.sqlite`, **back up `application.sqlite`**. Stop Agora, copy this
file to the private backup destination, then restart; stopping the UI bridge
does not cancel Hermes runs. Alternatively use SQLite's consistent online backup
facility. Restore it to the same configured path with private ownership/modes
before starting Agora. Do not copy a live SQLite file with an ordinary file copy.
Do not include the plaintext credential cache `sessions.sqlite` in the same
ordinary backup rule. There is deliberately no expiry, logout cascade or
navigation cleanup for application references. Removing the application database deliberately
loses Agent placement/order, model preference, cached summaries and read watermarks; Hermes history remains intact. Do not delete it
as routine auth-cache cleanup.

The NixOS module sets `AGORA_APP_DB=/var/lib/agora/application.sqlite` and retains
`StateDirectory=agora` (`0700`, `UMask=0077`) even when
`sessionPersistence=false`. That option controls **only** the disposable auth
cache. Back up the application file selectively, not the whole mixed state
directory. No operator data migration or deployment is performed by this change.
The owner's explicit approval of server-side titles, counts, timestamps, unread
metadata and only the first user message extends the original reference-only
storage exception. The database and its backups now contain that first-message
text and must be treated as private. This does not authorize caching later
conversation contents or reading Hermes internals.

## Failure and bounded-read behavior

Create/prompt operations are never automatically retried. Lost or malformed
acknowledgements retain an unknown/recoverable state. A mapping outage never
claims a successful channel launch: the real chat remains accessible in classic
history. **Recover Agent reference** never creates or resubmits a prompt. An accepted
submission may retry its failed metadata write; an unknown submission must first
match the exact original user text and image count in authoritative bounded
stored history. Empty, different or unavailable history cannot be mapped as a
successful ask. A definitive creation/upload/submit rejection instead retains
text and images behind **Keep editing draft**; that explicit action only prepares
a client and restores the draft, without creating or sending a chat. Check an uncertain chat before deciding whether
to send again. No custom source markers or title hacks are used.

The feed loads a newest chronological window of 40 references with cached summaries,
then pages older ones by a monotonic cursor. A warm feed needs no per-chat browser
history reads: it shows the cached original first message, counts and unread state
immediately, not an AI-generated title. Existing title-only caches hydrate the
original in the background through a bounded oldest-history read; latest-history
windows never establish the root. Known originals are retained across refreshes
and restarts rather than fetched repeatedly. Missing originals show a neutral
loading/unavailable state, never a later prompt or generated title. Assistant
excerpts are not shown in the feed. Stale/missing cache
rows refresh server-side with bounded concurrency, coalescing and failure backoff;
the client uses bounded consolidated snapshot followups while refreshes are pending.
Exact counts cover visible replies after the root, including followups/steers but
not tools, reasoning-only rows or system notices. Counts remain unknown when the
bounded read cannot prove completeness; raw message totals are never called replies.
Deep-linked older threads require an exact owner-scoped membership lookup, which
does not launch background history scans. Full rich history is fetched in the
browser only for the selected thread through existing history/recovery. Older
bridges retain the two-concurrent-preview fallback (one oldest/eight latest rows).
Background
ask sockets retain live execution events; only the selected Agent thread polls
task/process details. Each isolated client is immutably bound to its expected verified endpoint,
principal and profile. Reconnect re-verifies the scope before WebSocket attachment,
history reads or resume; a changed scope expires the client and disables actions.
Uncertain or in-flight sending controllers never detach. An explicit classic
handoff quarantines the target classic chat before opening it, and retains the
Agent uncertainty until explicit acknowledgement in that view. Idle confirmed
offscreen controllers can detach while keeping drafts in memory; detachment never interrupts Hermes. Active work is never evicted by
workspace navigation. Feed refreshes occur only while Agent is visible and the
document is foregrounded. Missing/deleted history shows an unavailable preview;
references are not silently reassigned or deleted.

## Verification

Focused Vitest tests cover durable owner/profile/endpoint separation, restart,
logout/new-login and second-login restoration, CSRF, stored identity verification,
isolated last-chat/catalog behavior, independent launches, response scope fencing,
ambiguous submission, lazy bounded previews and deep links.

```sh
AGORA_BROWSER_PATH=/path/to/chromium \
AGORA_EVIDENCE_DIR="$TMPDIR/agora-agent-evidence" \
  node scripts/agent-view-smoke.mjs
```

This runs the actual Vue app against fail-closed fictional HTTP/WebSocket fixtures,
with no production/private Hermes requests or database access. Coverage targets default
Agent landing, ignored legacy preferences, classic navigation and explicit chat
links, unsupported-scope fallback, independent running roots, exact followup/Stop ownership, draft
separation, reload, second-device feed restoration, metadata failure recovery
and ambiguous-disconnect no-resend. It captures desktop classic/split and mobile
settings/feed/thread/sidebar with a provenance manifest and screenshot hashes.
Chromium emulation is not physical iOS/WebKit or live authenticated acceptance.
The inspected source baseline is the existing handoff's
`e1fdf003a668f97bf5a53d7675c1e70b1dcfec34`; no Hermes changes are required or made.
