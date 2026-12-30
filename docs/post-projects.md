# Post and Projects

Post is the production Vue interface, not the standalone design prototype.
Agent remains home when its existing verified scope is available. The ivory/rust
palette and warm dark palette use local DM Sans and DM Serif Display fonts; there
are no external font requests. Desktop has an ask inbox and a thread, not a third
navigation rail. A single compact heading selector on the left offers Agent,
Projects, Results and Jobs; desktop has no hamburger or duplicate footer
navigation. A small header Usage gauge opens identity, deliberate sign out and lazy
quota in a popover. There is no Account screen. Mobile retains
the navigation drawer. The right header has a title and one keyboard-accessible
overflow menu and the same Usage gauge, not a row of duplicate navigation actions.

Mobile has one navigation drawer. Top-level headers show a hamburger and static
title, without a workspace dropdown. Search lives in the drawer and
⌘K / Ctrl+K; the inbox's root composer makes a New ask header button redundant
on both desktop and mobile. Projects retains New project.
Threads show Back to Agent, title/model, Usage and contextual overflow (For later
and Open chat), not a hamburger or duplicate Close thread. Back preserves inbox
scroll/drafts and exposes its drawer button; the existing edge swipe still opens
that same drawer from a thread. Unread markers remain in the drawer and on the
top-level hamburger.

## Requests

The inbox shows the original ask, real reply-count evidence, creation time/date,
known running/input status and unread state from the existing Agent controller.
Unknown totals remain “Replies”; unknown execution state is not called running.
All and Unread filter the loaded Agent window. For later filters browser-local
bookmarks; it does not change Hermes pins or remove an ask from Agent. Load older
asks remains available with any filter; filters do not search unloaded history.
The root and reply composers retain separate owners, drafts, attachments and
send/stop/recovery paths. Mobile switches between inbox and thread and preserves
the root draft. The desktop reply composer stays at the bottom of short threads;
long threads retain their scroll owner, older-history anchors and latest controls.
The desktop inbox keeps exactly the same left position and width when a thread
is selected, no thread is selected, or there are zero asks. Without selection,
the right pane shows only a small outline thread icon and “Select a thread”. It
is not a dashboard and contains no second root composer. Mobile shows only the
inbox until selection, then the full-screen thread with Back to Agent. Sending a
new question from the active mobile inbox opens its exact thread as soon as Hermes
accepts it and Agent membership is confirmed, without waiting for an answer or
the next composer setup. Leaving Agent, opening/closing a thread, crossing the
mobile/desktop breakpoint or replacing scope during submission cancels that automatic
navigation. Phone keyboard/browser-chrome height changes do not cancel it.
Errors, uncertain sends and recovery never auto-open or resend.
Desktop sends, Projects and thread replies are unchanged.

Mobile asks have no message divider lines; each local day has one heading rule.
Thread day lines, ask spacing and unread markers retain their existing behavior.

### Agent search

The Agent magnifier, drawer search while in Agent, and ⌘K / Ctrl+K open the
existing switcher labelled **Search Agent threads**. It matches loaded original
asks/titles/IDs and Hermes's native stored-message search, including older threads
outside the loaded feed. Native candidates require positive accepted membership
in the current verified endpoint/principal/profile; prepared sessions and Projects
are not results. Search ignores the inbox filters without changing them.

Native message search is limited to 100 Hermes matches before membership filtering;
the dialog says to refine the query when that limit is reached. Membership reads
use batches of at most 40 references. Searching does not hydrate transcripts or
crawl the feed. Blank search lists loaded accepted threads and offers explicit
older-page loading. Selecting uses the exact existing live Agent thread, not
classic chat; Back returns to the inbox with its filter and independent drafts.
Query/scope replacement and dialog closure discard pending results. Projects
search and its prior query remain separate; no new API or persistence is added.

## Compact composer

Agent asks, replies and Projects share one row: paperclip, auto-growing text,
an understated Message options icon (asks/Projects only), and a square Send arrow
with an accessible Send/Steer name. Phone controls, including attachment removal,
have 44px targets. Stop remains explicit during a running turn. Options opens a
native modal with full Model and Reasoning effort labels; Escape, Done or the
backdrop returns focus to its trigger. Confirmations, failures and notices remain
visible in the owning composer, not hidden inside options. Ordinary model
application does not add a status row or shift the fresh-ask composer.

Rendered form heights for both empty and short one-line text, measured in the
actual Vue app with fictional data (CSS pixels; footer padding excluded):

| Surface | Before | Now |
| --- | ---: | ---: |
| Desktop inbox, 1160px viewport | 85.8 | 54 |
| Desktop reply / Project | 52.8 | 54 |
| Phone inbox / Project, 320px and 390px | 95 | 56 |
| Phone reply, 320px and 390px | 62 | 56 |

Desktop inbox/reply forms align at the bottom of the split. Wrapped and multiline
drafts grow to the existing capped, scrolling textarea; clearing returns to the
single row. Attachments and actionable feedback can legitimately add height.
Transport, draft ownership, approvals, keyboard submission and reading anchors
are unchanged. These measurements do not establish physical iOS behavior.

## Projects

Each standalone ordinary Hermes conversation is a project. Projects is the
existing native Pinned/Recents history, with existing search, new, rename, pin and
confirmed delete operations labelled as projects. There is no Chats destination,
grouping, nested membership list, move-to-project action, extra workspace per
item, shared memory or project execution context. Choosing Projects does not
create a conversation; New project deliberately uses the native create path.

Existing standalone conversations remain visible without migration, copying,
deletion or reclassification. Confirmed Agent members and prepared Agent sessions
stay in Agent and are excluded from Projects/history/search. The internal
`?view=chat` / `?session=` route and thread “Open chat” recovery action remain
available for explicit deep links and safety handoff; they do not add a Chats
destination or turn Agent members into projects. Runtime/stored IDs, profile,
drafts, uncertain-send fences, native pins and last-opened recovery are unchanged.
Unread receipts can advance in explicit classic recovery only for observed rows
while foregrounded and following latest, never merely by opening a menu.

## Persistence and security boundaries

For later bookmark metadata lives under the existing compatibility key
`agora.workspaces:<JSON [endpoint, principal, launchProfile]>` in localStorage.
The version-1 value contains only:

- For-later bookmarks: chat `id` and `profile` references.

No project names, membership, selection, chat titles, asks, replies, transcripts,
drafts, attachments, model settings, passwords or tokens enter this store. The
only fields written are `version: 1` and `bookmarks`. Obsolete grouping fields
are ignored; loading does not migrate or write them. This is plaintext,
origin/browser/device-local UI metadata, not server-synced or included in Agora
application-database backups. Clearing site data loses bookmarks, not Hermes
conversations. Storage events refresh other tabs; concurrent edits can overwrite
one another. Projects themselves require no Agora-owned persistence.

Scope is required: unresolved endpoint, principal or launch profile (including
ungated dashboard identity) disables local bookmarks. Scope changes
clear the in-memory bookmarks; previous scoped metadata remains on that browser
for the same identity to return to. Logout/expired authentication never grants
access to cached conversations. This scoping is not a new identity store or a
claim of per-user Hermes isolation. Other applications or people with access to
that browser profile can inspect its localStorage.

Storage failure shows a warning and keeps current changes in this tab only.
Nothing falls back to an unscoped key. Loaded values are allowlisted into reference
fields before being written again. This metadata is separate from the existing
server-side Agent first-ask cache/read watermarks/model preference and the disposable
authentication-session cache; their existing retention and backup rules are unchanged.

Projects add no HTTP routes, gateway methods, bridge storage or Hermes patches.
They do not supply shared instructions, model defaults, repositories or working
directories. All authentication, prompts, approvals, execution and history continue
through the existing supported contracts. Sends are never automatically replayed.

## Screenshots

These are captures of the actual Vue application with fictional HTTP/WebSocket
fixtures, not mockups or live conversations. Desktop captures use 1160×780;
mobile captures use 390×844 in Chromium. They demonstrate layout, not physical
iOS keyboard or authenticated Hermes acceptance.

Desktop inbox and selected thread, with separate root and reply drafts:

![Post desktop split, light](screenshots/post-desktop-light-split.png)
![Post desktop split, dark](screenshots/post-desktop-dark-split.png)

Mobile inbox and full-screen thread; the inbox spans two days with one rule per
day and no message borders. Its unread marker comes from an incoming fixture
event, and For later shows the locally saved request:

![Post mobile inbox](screenshots/post-mobile-feed.png)
![Post mobile thread](screenshots/post-mobile-thread.png)

Desktop with no selection and with zero asks retains the same inbox geometry:

![Post inbox, no selected thread](screenshots/post-desktop-dark-inbox.png)
![Empty Agent inbox](screenshots/post-desktop-empty-agent.png)

Projects uses native standalone history, not grouped references. Dark desktop
shows a populated standalone conversation and its draft; mobile keeps drawer
access to Pinned/Recents alongside Agent:

![Standalone Projects, desktop dark](screenshots/post-projects-desktop-dark.png)
![Standalone project, mobile](screenshots/post-projects-mobile.png)
![Mobile navigation and native project history](screenshots/post-mobile-drawer-projects.png)

Model/reasoning is available on demand, without a permanent composer toolbar:

![Message options on desktop](screenshots/post-desktop-message-options.png)
![Message options on a phone](screenshots/post-mobile-message-options.png)

## Verification

`tests/bookmarks.test.ts` checks reference-only serialization, scope isolation,
obsolete-field rejection and blocked storage. Agent/app/menu regressions cover
the quiet placeholder, native Projects, explicit creation, request filters,
uncertain-send fences, read receipts and keyboard/focus cleanup.
`tests/composer-settings.test.ts` covers explicit setting choices and visible
guarded decisions/errors across modal closure and owner changes. Run:

```
npm test
npm run typecheck
npm run build
git diff --check
```

The maintained full-app HTTP/WebSocket harness has a Post acceptance mode:

```
export AGORA_EVIDENCE_DIR=/absolute/scratch/evidence
AGORA_POST_ONLY=1 AGORA_BROWSER_PATH=/path/to/chromium \
node scripts/agent-view-smoke.mjs
for name in desktop-light-split desktop-dark-split desktop-dark-inbox desktop-empty-agent projects-desktop-dark projects-mobile mobile-feed mobile-thread mobile-drawer-projects desktop-message-options mobile-message-options; do
  cp "$AGORA_EVIDENCE_DIR/$name.png" "docs/screenshots/post-$name.png"
done
```

Full and Post-only runs also write `agent-search.json` and `agent-search-*.png`:
desktop light/dark and mobile actual-Vue fixtures check mixed native results,
prepared exclusion, original asks, a thread beyond the initial 40-row feed,
keyboard/drawer entry, exact live-thread selection, browser Back and retained
drafts/filters. These are synthetic Chromium checks, not live login or physical iOS.

For focused mobile Send → live thread → Back and unchanged desktop Send checks,
run the same harness with `AGORA_AUTO_THREAD_ONLY=1`. It gates next-root setup
and changes phone viewport height while mapping is pending, without manually
clicking the new request. Results are in `auto-thread.json`.
Full and Post-only runs also render three asks and a four-message thread across
two days at 320/390px. `agent-days.json` records computed borders, day-rule
pseudo-elements and unchanged ask padding; `days-*.png` captures those fixtures.

It loads the actual Vue App with fail-closed fictional APIs and writes screenshots,
viewport/composer/control geometry, checksums and a JSON report. It exercises
native project creation/rename/pin/delete with authoritative fixture readbacks,
root/reply/project drafts, real incoming unread events, reload, exact desktop
inbox bounds across selected/unselected/zero asks and 320/390 mobile layouts.
`scripts/compact-composer-evidence.mjs` measures textarea, form, footer and action
geometry for empty, short, wrapped, multiline and cleared drafts in all three
contexts; it asserts exact single-row heights, split alignment, growth/capping,
nonoverlap, phone targets and native options keyboard/close behavior. The full
Agent smoke retains guarded model switching, root-handoff continuity, Stop/Steer,
draft ownership, attachment and reading-position checks. The navigation smoke
and Post fixture verify drawer-only headers, all destinations at 320/390px,
keyboard search, Back/scroll/draft retention and thread swipe/focus restoration.
The navigation smoke also covers populated Results/Jobs catalogs and account actions. It
uses a stricter 280→240px visual viewport for its crowded-footer/slash stress case:
the compact composer now fits the former 390px case without needing to scroll.
It does not contact a live Hermes installation. Baseline
captures must be taken before applying UI changes; production screenshot files
are not fixtures. Physical iOS keyboard/edge gestures, other browser engines and
live authenticated Hermes/OIDC compatibility remain operator acceptance work.

Keep the JSON reports, geometry captures and remaining acceptance images in the
scratch evidence directory, not the repository. Only the documented Post
images above are durable documentation. README classic-chat captures come from
`scripts/screenshot.mjs`; set `AGORA_EVIDENCE_DIR` to a separate scratch directory,
run it with `AGORA_BROWSER_PATH`, then copy `chat-light.png` and `chat-dark.png`
to `docs/screenshots/`. The navigation regression command is
`node scripts/mobile-navigation-smoke.mjs` with the same environment variables.
It also verifies the short, visual-viewport-only drawer scrolling rule, safe areas,
drafts, attachments, slash-command hit targets and rail-free desktop navigation.
