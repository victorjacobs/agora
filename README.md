# Agora

A focused chat client for [Hermes Agent](https://github.com/NousResearch/hermes-agent).
Run it on your laptop and connect to your own Hermes server, or host it alongside
the Hermes dashboard. Hermes runs the agent, stores conversations, and handles
sign-in. Agora provides the chat interface.

> [!WARNING]
> **Hosting Agora on its own domain with the Node bridge requires a Hermes change.**
> Hermes must allow the exact HTTPS callback
> `https://<your-agora-domain>/auth/native/callback` in its native PKCE broker.
> The source baseline only allows localhost callbacks. Setting an OIDC-provider
> callback or adding CORS headers does not enable this. Apply the callback
> allowlist patch in your Hermes build before using hosted bridge login.
> Laptop mode works with unmodified Hermes.

- Streamed replies, Markdown in user messages and replies, code, and inline generated images.
  Replies append without moving the reading position, including when you were at
  the bottom. **Latest messages** jumps once; it does not resume automatic streaming scroll.
  Fenced and indented code blocks have **Copy code** buttons with brief confirmation;
  if clipboard access fails, Agora selects the code and offers manual-copy instructions.
  Messages sent through another client appear in the open chat when its turn starts.
- Generated PDFs and other non-image `MEDIA:` files appear as filename cards with
  download links, including in saved chat history. Local files download through
  Hermes's authenticated file API in the selected profile; no raw server paths
  need to be copied. Inline PDF viewing is not implemented.
- Assistant replies can show self-contained HTML with a standalone
  `::preview{file="~/charts/example.html"}` line. Previews have light/dark theme
  variables, inline scripts, bounded auto-height, **Expand**, **Download**, and
  a missing-file retry state. They run in opaque sandboxed frames, not the chat
  page; external dependencies, navigation, and chat/approval actions are blocked.
  See [HTML preview syntax, isolation and limits](docs/inline-previews.md).
- Attach images or PDFs with the paperclip, paste from your clipboard, or drop files onto
  the composer. Review/remove previews before sending; attachment-only messages work.
  Supports PNG, JPEG, WebP, GIF and PDF: up to 8 files combined, each at most 10 MiB.
  PDFs upload as original files through Hermes's `file.attach` API and appear as
  filename/download cards, not page images or an embedded viewer. Failed sends retain
  the draft and attachments; uncertain outcomes require checking before resending.
  Click any chat image to enlarge it and download it from the viewer; close with Escape, the close button, or
  a click outside the image viewer.
- Inline memory approval cards with the proposed change and explicit save/reject controls.
- Results: a read-only, newest-first feed of scheduled
  job outputs, with **All results** or a single sidebar job and run-status filtering.
  Assistant replies use safe Markdown; run conversations and older messages open
  on demand. **Manage job** opens that exact job in Cron. Script-only output is
  labeled as a limited preview, not a full result. Hermes returns at most 100
  recent runs per job, not an unlimited archive.
- Cron workspace to create/edit scheduled jobs, pause/resume, run now, delete,
  and inspect recent runs and their conversations.
- On-demand provider quota and credit balances, with a picker for multiple providers.
- A compact chat list with only Pinned and Recents sections, with foreground-work and unread-reply indicators.
  A static terminal icon marks confirmed running background processes, separately
  from the foreground spinner; both can appear together. Waiting for input keeps
  its existing indicator. Unknown, unavailable, or disconnected process status
  does not show as running. Delegated-task indicators are unchanged.
  Search loaded titles and stored message text; cron-job and subagent chats are excluded.
  Genuine branched chats remain visible. Subagent results stay hidden even when
  Hermes is configured to include them in its own session lists.
- Synced chat pins: use the pin icon on a chat row or in its header. Older pinned
  chats stay above Recents. Pins are shared by clients of the same Hermes
  endpoint/profile and exempt chats from automatic archiving. Existing browser
  pins import automatically after connection; failed imports keep their references
  visible with a retry action. See [pin migration and limits](docs/server-pins.md).
- A conversation switcher from the sidebar's magnifier or **⌘K / Ctrl+K**. Type to search, use ↑/↓ to choose,
  Enter to open, and Escape to close.
  In Agent it is **Search Agent threads**: accepted threads only in the verified
  scope, including original asks and older native message matches beyond the feed.
  Projects keeps its own search. Agent needs no New ask button beside its root composer.
- Expandable tool activity and background-task progress, results, and errors.
  Subagents use a single collapsed line per task group, with active/problem counts
  always visible and full goals, tool progress and literal results on expansion.
  Running tasks stay above the composer; finished tasks remain in the transcript.
  The existing saved delegation-result renderer predates this fix. Historical
  placement uses exact final-unit envelopes, not just a shared batch ID: early
  failure warnings do not hide sibling results. Batch child deduplication is
  disabled because unescaped quoted headers cannot prove coverage. Single-unit
  deduplication requires one unambiguous RESULT delimiter and any saved summary.
  Reload restores saved batch cards, not individual children; older results require
  loading older messages.
- Single-row, auto-growing composers with an icon-only Send arrow and a directly
  accessible paperclip. Message options opens model/reasoning choices for Agent
  asks and Projects; thread replies stay settings-free. Empty and short one-line
  forms are 54px on desktop and 56px on phones, with 44px phone action targets.
  Guarded model confirmations and errors remain visible outside options.
- Slash commands with server-provided suggestions: type `/`, choose with ↑/↓ and
  Tab (or Enter on desktop), or tap a suggestion, add arguments, then send. Command output appears in the chat.
- Command approval cards with readable command text, **Allow once**, and **Reject**.
  Remembered approvals appear only when Hermes offers them. Clarification questions
  can be answered directly in chat.
- Terminal sudo password cards show the command redacted by Hermes and offer
  masked input, **Submit**, and **Cancel**. Passwords go only through Hermes's
  request-response channel, never chat or browser storage; spaces are preserved.
  Inputs clear on submission, cancellation, withdrawal, replacement, or disconnect.
  Hermes owns the 120-second prompt timeout. Requires its terminal `sudo` request
  hook; dashboard installer sudo prompts and generic secret requests remain unsupported.
- Masked browser-login prompts for saving a website login, unlocking a password
  manager, and entering a verification/2FA code. Values go through Hermes's input
  request channel, not chat messages; Agora does not save them in browser storage.
  Inputs clear on submission, cancellation, or disconnection. Requires Hermes's
  vault server-request hooks; this does not embed or control a browser in Agora.
- New chats, history, rename, delete, and stop controls.
- Agent is the default landing view at `/` after sign-in on a verified stable
  endpoint/principal/profile scope. Home Screen launches explicitly open Agent
  instead of restoring the last chat. Explicit chat/thread links and classic
  recovery routes remain available. Explicit classic launches retain last-chat
  restoration; New chat and sign out clear the remembered chat.
- **Steer** a running turn with text from the composer, or press Enter on desktop. Hermes
  accepts the guidance without interrupting the turn and applies it when safe;
  a compression race can queue it for a later turn. Images and approval prompts
  must be handled separately. Rejected steers stay in the draft; uncertain sends
  are never automatically retried. Requires Hermes `session.steer` support.

- **Agent**: the default channel of independent asks,
  each backed by a real Hermes chat. Desktop side threads and mobile full-screen
  threads use the existing rich chat controls. It enables automatically whenever
  its stable scope is verified, ignoring the old local opt-in preference; there is
  no Settings checkbox or disabling toggle. Confirmed Agent members stay separate
  from ordinary chat lists, including verified model-preparation sessions before
  an ask is sent; explicit chat links and **Open chat** retain classic
  access. The Agent model choice is remembered for new asks across app launches
  in the same signed-in endpoint/profile scope. Existing threads retain their
  own Hermes chat settings; their current model appears beneath **Thread**.
  Requires the Node bridge and a verified stable login; missing stable
  scope falls back to classic chat. See [storage, backup and recovery](docs/experimental-agent-view.md).
- Automatic light/dark appearance and a layout that works on desktop and mobile.
- **Post inbox and Projects**: ivory/rust and warm dark paper surfaces, independent
  Agent asks on the left and the selected thread on the right. All/Unread/For later
  filters use actual unread evidence and browser-local bookmarks. Projects sit
  beside Agent in the heading switcher and drawer: each ordinary standalone Hermes
  conversation is a project, using native Pinned/Recents, search, new, rename, pin
  and confirmed delete. No local grouping, membership or extra project level;
  existing standalone history stays visible, Agent members stay Agent. Only For
  later bookmarks are browser/device-local references. See [boundaries](docs/post-projects.md).
  Mobile workspace headers have one hamburger and a static title; all workspace
  switching and project search live in the single drawer (⌘K / Ctrl+K also searches).
  Agent threads show Back to Agent, title/model, Usage and contextual actions—no
  hamburger or duplicate navigation in overflow. Return to the inbox to open the
  drawer by button; the existing edge swipe still opens that same drawer.
  Agent comes first when available, followed by Projects, Results and Jobs.
  New project starts a native conversation; existing projects remain in search/history/pins
  with their activity indicators. There is no Account screen or drawer footer;
  identity, on-demand quota and deliberate sign out are in the header **Usage** popover.
  Results jobs and scheduled jobs are selected in the same
  sidebar, with no bottom tabs or More sheet. An **experimental** exact-left-edge
  swipe also opens it (on iOS, only in the installed PWA); physical iPhone testing
  remains required before merge. See the [trial boundaries and acceptance gate](docs/experimental-conversation-drawer.md).
  Desktop uses a single left heading switcher, search and new, without an extra rail,
  hamburger or duplicate footer navigation. The Agent inbox stays left with the
  same width even without selection or asks; its right pane quietly says Select
  a thread. Projects, Results and Jobs retain their workspace sidebars. The small
  header gauge opens usage and sign out without leaving the current workspace;
  neither Account nor Settings is a navigation destination.
  The composer fits the keyboard viewport without reserving tab space.

Post acceptance captures are generated from the real Vue app using fictional
HTTP/WebSocket fixtures; see [the evidence command](docs/post-projects.md#verification).

Standalone Projects in the same Post shell, with fictional conversation data:

![Classic chat in the light Post theme](docs/screenshots/chat-light.png)
![Classic chat in the dark Post theme](docs/screenshots/chat-dark.png)

See [Post inbox, mobile threads and Projects screenshots](docs/post-projects.md#screenshots).

## Run on your laptop

You need:

- Nix with flakes enabled, plus direnv configured with Nix support.
- A running Hermes **built-in dashboard** reachable from your laptop.
- For authenticated remote use, Hermes must advertise `native_pkce` in
  `GET /api/status` and have its sign-in provider configured.

Agora connects to Hermes's dashboard HTTP APIs and chat WebSocket. It does not
connect to `hermes-webui` or the separate Hermes API-server interface.

Clone this repository, then run these commands from its root:

```sh
direnv allow
npm ci
cp .env.example .env.local
```

Edit `.env.local` and set your server address:

```dotenv
HERMES_ENDPOINT=https://hermes.example.com
```

Start Agora:

```sh
agora-dev
```

Open **http://127.0.0.1:5173/** and click **Sign in with Hermes** if prompted.
Complete the sign-in in your browser. Keep the local process running while using
Agora. Restart it after changing the endpoint.

The local service connects to remote Hermes on your behalf, so Hermes does not
need to host Agora or enable browser CORS. Login survives page refreshes and
process restarts through a disposable server-side SQLite session cache, while
Hermes's grants remain valid. Desktop packaging is not implemented yet.

### Configuration

| Setting | Purpose |
| --- | --- |
| `HERMES_ENDPOINT` | Remote dashboard URL for the Node bridge. HTTPS is required except for loopback test servers. URL path prefixes are supported. |
| `VITE_HERMES_PROFILE` | Optional Hermes profile. Omit it to use the server's launch profile. Vite reads this when starting development or building the UI. |
| `AGORA_PUBLIC_ORIGIN` | Optional canonical HTTPS origin, e.g. `https://agora.example.com`. Enables hosted bridge login; requires the Hermes callback allowlist change. Omit for laptop mode. |
| `AGORA_PORT` | Port for `agora-start`; defaults to `5173`. |
| `AGORA_APP_DB` | Durable Agent references and prepared-session IDs, model/provider preference, cached first user messages, thread titles/timestamps/counts and read watermarks—not full transcripts or replies. Defaults to `$XDG_STATE_HOME/agora/application.sqlite`, or `~/.local/state/agora/application.sqlite`. Protect its message text and back it up separately; do not treat it as an auth cache. |
| `AGORA_SESSION_DB` | SQLite login-session cache path for the Node bridge (including Vite development). Defaults to `$XDG_STATE_HOME/agora/sessions.sqlite`, or `~/.local/state/agora/sessions.sqlite` if unset. Set `:memory:` to disable disk persistence. |
| `AGORA_SESSION_IDLE_SECONDS` | Positive integer rolling idle limit; defaults to `2592000` (30 days). Authenticated HTTP activity renews the limit and cookie lifetime. |
| `HERMES_TARGET` | Development proxy target when `HERMES_ENDPOINT` is omitted; defaults to `http://127.0.0.1:8080`. |

Keep provider credentials on Hermes. `.env.local` is ignored by Git.

### Login-session cache

The bridge stores access/refresh tokens, including rotated refresh tokens, only
server-side. The browser receives an opaque persistent HttpOnly cookie, with a
Max-Age matching the rolling idle limit. Pending PKCE logins remain memory-only;
if the process restarts during sign-in, start sign-in again. Completed sessions
survive restarts, but persistence does not extend Hermes/identity-provider token
expiry or bypass revocation. Logout, idle expiry, and definitive upstream refresh
rejection remove the cached session. Records are scoped to the exact canonical
Hermes endpoint and hosted public origin, so changing deployments cannot reuse
them.

**The cache contains plaintext authentication tokens.** The bridge creates its
cache directory with mode `0700` and database with mode `0600`; protect the host
and exclude this cache from source publication and ordinary data backups. It is
not an identity store or conversation database. Browser-session IDs are hashed
in the cache, but tokens are not encrypted. Run one bridge per database file:
SQLite supports simultaneous handles, but token-refresh single-flight is
process-local. Stop the bridge before removing
the disposable database; removal requires signing in again without affecting
Hermes conversation history. `AGORA_SESSION_DB=:memory:` restores restart-bound
logins.

After upgrading from memory-only sessions, sign in once again: existing sessions
cannot be migrated. This change does not deploy or activate a running service;
live authenticated restart acceptance remains to be checked by the operator.

### Run the built application

From the development shell:

```sh
npm run build
agora-start
```

Open the same local URL. This serves `dist/` without development hot reload.
`HERMES_ENDPOINT` is read at startup, so changing the server does not require a
new build. Changing `VITE_HERMES_PROFILE` does.

Tool calls and any reasoning Hermes provides share one collapsed **Activity**
log per assistant turn. While running, the same line shows the latest known
operation. Open it for ordered, expandable reasoning and tool rows; progress,
answers, images, files and previews stay in the conversation. Some providers do
not expose reasoning.

Context compression shows a pinned spinner above the message box, including when
you run `/compress`. It clears when Hermes finishes or resumes normal work.

## Development

The app uses Vue, TypeScript, and Vite. The Nix shell provides Node.js 24, npm,
Git, ripgrep, and the project commands. The flake supports Apple Silicon macOS
and x86_64/aarch64 Linux.

After `direnv allow` and `npm ci`:

| Command | Purpose |
| --- | --- |
| `agora-dev` | Start the development server with hot reload. |
| `agora-check` | Run type checking, tests, and the production build. |
| `npm run typecheck` | Check TypeScript and Vue components. |
| `npm test` | Run the Vitest suite. |
| `npm run build` | Build the UI into `dist/`. |
| `node tests/session-runtime.mjs [package-path]` | Real Node-process session smoke test with a synthetic PKCE upstream; verifies restart persistence, rotated refresh tokens, and durable logout. Optionally tests a built package path. |
| `AGORA_BROWSER_PATH=/path/to/chromium node scripts/last-chat-smoke.mjs` | Fictional full-app fixtures: bare-URL reload restoration, deep links, delayed selection, missing/temporarily unavailable targets, New chat and sign out. No live Hermes access. |
| `AGORA_BROWSER_PATH=/path/to/chromium node scripts/sudo-request-smoke.mjs` | Fictional HTTP/WebSocket fixtures: exact sudo submission, cancellation, withdrawal, replay, disconnect/recovery, no chat/storage leakage, and desktop/mobile/landscape controls. No real sudo execution or live Hermes access. |
| `AGORA_BROWSER_PATH=/path/to/chromium node scripts/composer-enter-smoke.mjs` | Fictional HTTP/WebSocket fixtures: native Enter newlines on a wide touch tablet, exact multiline Send payloads, and unchanged shortcuts in a narrow non-touch desktop window. No live Hermes access. |
| `AGORA_BROWSER_PATH=/path/to/chromium node scripts/mobile-navigation-smoke.mjs` | Actual full-app navigation with fictional HTTP/WebSocket fixtures at 390×844 and 1280×900. Checks selectors, modal closing/focus, draft preservation, and simulated keyboard layout; captures dark screenshots and a provenance manifest. Set `AGORA_EVIDENCE_DIR` to choose the output directory. No live Hermes access or physical-device keyboard claim. |
| `AGORA_BROWSER_PATH=/path/to/chromium node scripts/task-recovery-smoke.mjs` | Fictional browser fixtures: terminal roster placement, older-history pagination, cold refresh with empty roster, navigation/reconnect, streaming, and desktop/mobile/landscape DOM order. No live Hermes access. |
| `agora-start` | Serve a built UI with the local Hermes connection service. |
| `agora-screenshot` | Regenerate the README screenshots using sample data. |
| `agora-icons` | Regenerate raster favicons from the original [icon](docs/branding/icon.png). |

Without direnv, use the same Nix environment explicitly:

```sh
nix develop path:. --command npm ci
nix develop path:. --command agora-dev
```

Before submitting changes:

```sh
nix develop path:. --command agora-check
nix flake check path:. --no-build
```

Commit changes to `package-lock.json` or `flake.lock` when changing dependencies
or Nix inputs. Dependencies (`node_modules/`), build output (`dist/`), and local
configuration are ignored by Git.

To regenerate the screenshots, run `agora-screenshot`. It uses Playwright with
an installed Chrome/Chromium browser, automatically finding Chrome on macOS.
Set `AGORA_BROWSER_PATH` if your browser executable is elsewhere. The command
starts its own temporary server and mocks Hermes responses; it does not access
your server or include your conversation history.

### Code layout

| Path | Responsibility |
| --- | --- |
| `src/App.vue` and Vue components | Chat interface, sidebar, tool/task views, and sign-in. |
| `src/hermes/chat.ts` | Conversation state, streaming, recovery, approvals, and session switching. |
| `src/hermes/api.ts`, `gateway.ts`, `types.ts` | Hermes HTTP and WebSocket contracts. |
| `src/hermes/transcript.ts`, `media.ts` | History normalization and image loading. |
| `src/ResultsView.vue`, `src/hermes/results.ts` | Read-only scheduled outputs, evidence-based status, bounded reads, and run inspection. |
| `src/theme.css`, `src/style.css`, `src/post.css` | System appearance, shared layout and Post inbox/project presentation. |
| `src/local-workspaces.ts` | Scoped browser-local For later references only; no project groups or transcripts. |
| `server/` | Local/hosted login, authenticated API/WebSocket forwarding, and production serving. |
| `tests/` | Interface, transport, protocol, authentication, and recovery tests. |

Keep Hermes protocol and authentication logic outside Vue components. Verify
upstream contracts before changing request parameters or event handling.

## Nix package and NixOS

Build or run the packaged application directly from the flake:

```sh
nix build github:victorjacobs/agora
HERMES_ENDPOINT=https://hermes.example.com nix run github:victorjacobs/agora
```

For a local checkout, use `nix build .` or `nix run .`. The package includes
Node.js and production dependencies. Open `http://127.0.0.1:5173/`.

To use Agora in a NixOS configuration flake:

```nix
{
  inputs.agora.url = "github:victorjacobs/agora";
  inputs.agora.inputs.nixpkgs.follows = "nixpkgs";

  outputs = { nixpkgs, agora, ... }: {
    nixosConfigurations.my-machine = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [
        ./configuration.nix
        agora.nixosModules.default
        {
          services.agora = {
            enable = true;
            hermesEndpoint = "https://hermes.example.com";
          };
        }
      ];
    };
  };
}
```

Add these entries to your existing configuration flake, which must already
declare `inputs.nixpkgs`. The module builds Agora with your system's Nixpkgs.
Its service listens on loopback. Use it directly on a laptop or behind an HTTPS
reverse proxy when `publicOrigin` is configured.

The module enables `services.agora.sessionPersistence` by default and uses
`/var/lib/agora/sessions.sqlite`, managed by systemd's `StateDirectory=agora`
with mode `0700`. `DynamicUser`, the existing sandbox, and `UMask=0077` remain
in place. Set `services.agora.sessionPersistence = false` for `:memory:` storage
while retaining a managed state directory for durable Agent metadata. `services.agora.sessionIdleSeconds` accepts
a positive integer and defaults to `2592000` (30 days); for example,
`services.agora.sessionIdleSeconds = 3600` sets a one-hour rolling idle limit.
Treat `sessions.sqlite` as a disposable credential cache, excluded from ordinary
backups. Selectively back up `application.sqlite`, the durable Agent reference/order
file; never discard it during routine authentication-cache cleanup. See
[Agent storage lifecycle](docs/experimental-agent-view.md#durable-application-metadata).

Exports are `packages.<system>.default` (also named `agora`) and
`nixosModules.default` (also named `agora`). The implementations remain in
[nix/package.nix](nix/package.nix) and [nix/module.nix](nix/module.nix), which can
also be imported directly. See [Nix packaging and NixOS](docs/nix.md) for profile
overrides, service options, and hosted deployment.

## Host Agora on its own domain

> [!WARNING]
> **This mode requires the Hermes HTTPS callback allowlist patch described above.**
> Agora does not apply that patch. An unmodified Hermes on the documented source
> baseline will reject hosted sign-in.

Run the production Node service behind Caddy or Nginx. It serves the UI and
handles API/WebSocket forwarding to your Hermes installation:

```dotenv
HERMES_ENDPOINT=https://hermes.foo.bar
AGORA_PUBLIC_ORIGIN=https://agora.foo.bar
```

```sh
npm run build
agora-start
```

The service listens at `127.0.0.1:5173`. Proxy the entire Agora domain to it:

```caddyfile
agora.foo.bar {
    reverse_proxy 127.0.0.1:5173
}
```

On NixOS, import the module and configure:

```nix
services.agora = {
  enable = true;
  hermesEndpoint = "https://hermes.foo.bar";
  publicOrigin = "https://agora.foo.bar";
};
services.caddy = {
  enable = true;
  virtualHosts."agora.foo.bar".extraConfig = ''
    reverse_proxy 127.0.0.1:5173
  '';
};
networking.firewall.allowedTCPPorts = [ 80 443 ];
```

Point Agora's DNS at the proxy. Keep Hermes's `dashboard.public_url` and its
OIDC-provider callback on the Hermes domain. Configure the patched Hermes broker
to allow exactly `https://agora.foo.bar/auth/native/callback` as its final client
callback. The configuration key depends on your Hermes patch; it is not an
existing setting in the documented baseline. No CORS or Hermes proxy Host/Origin
changes are needed.

Browser session cookies are Secure and HttpOnly. Access/refresh tokens stay in
the server-side SQLite cache; refreshing Agora and restarting the service keep
valid completed logins within the rolling idle limit. Run one bridge process per
deployment; the cache does not provide multi-process coordination.
See [NixOS hosting](docs/nix.md#public-hosting-with-the-node-bridge) and
[authentication details](docs/integration.md#hosted-node-bridge).

Static hosting through Hermes's browser-cookie flow is also described in the
[integration notes](docs/integration.md#hosting-at-the-domain-root).

## Behavior and compatibility

Touchscreen page zoom is intentionally disabled throughout Agora. In the image
viewer, pinch or use the zoom buttons/wheel to enlarge only the image, drag to
pan, and use **Fit** to reset. The viewer controls and the rest of the UI stay
the same size. Single-finger scrolling outside the image viewer and desktop
keyboard/browser zoom remain available. Touch-device text fields use at least
16px text to avoid iOS focus zoom. Physical iPhone/iPad gesture behavior still
needs confirmation.

On touch-first devices (the same coarse-pointer detection used for keyboard
dismissal), Enter adds a native newline, including with an attached keyboard and
in landscape. Use **Send** or **Steer** to submit. Desktop Enter sends or steers;
Shift+Enter adds a newline. A narrow desktop window retains desktop shortcuts.
Touch Enter also leaves slash suggestions untouched; tap a suggestion or use Tab.
Submitting on touch devices dismisses the keyboard without reopening it when
Hermes responds. Desktop submissions keep composer focus.

Links in messages and reasoning traces request a separate browser context instead
of replacing Agora. In an installed iOS/iPadOS PWA, ordinary HTTPS link clicks use
`firefox://open-url?url=…` to request the separate Firefox app, not the in-app
browser. Firefox must be installed; this targets Firefox explicitly rather than
detecting the OS default browser. There is no browser picker or automatic fallback
when Firefox is unavailable. Physical-device confirmation is still required.
Original link destinations remain intact for copying
and long-press menus. Ordinary browser tabs, other platforms, modified clicks,
HTTP/relative links, and other URL schemes retain normal link behaviour.
Sign-in stays in Agora's existing flow; image previews and downloads are unchanged.

Agora keeps access/refresh tokens in the bridge's server-side session cache. Drafts,
transcripts, and unread markers are not persisted in browser storage. Hermes
retains saved conversation history.
Classic recovery remembers only the last-opened chat's stored ID and profile, scoped
to the resolved Hermes endpoint, launch profile, and authenticated principal IDs
(or the ungated dashboard). No titles, messages or tokens are saved. If scope or
principal metadata is unavailable, local restoration is skipped; explicit chat
links still work. On supported scopes a fresh `/` opens Agent instead of restoring
that reference; explicit classic navigation remains available. A missing chat clears the reference; temporary failures retain
it for a later reload or reconnect without blocking the chat list.

Losing a connection does not stop an agent. Agora recovers history and runtime
state before enabling actions. If a send's outcome is uncertain, it retains the
draft and asks you to check the conversation; it never automatically resends it.

Generated images load through Hermes's authenticated media routes. Remote-image
previews depend on Hermes's CDN allowlist. Background-task visibility depends on
the gateway's supported events and session-scoped roster.

Provider quota is available through the header gauge labelled **Usage**. Choose a provider to see its
remaining limits, reset times, or credit balance. Agora queries Hermes’s read-only
`hermes usage --provider … --json` command through the gateway; credentials stay
on Hermes. Providers without a quota endpoint, or older Hermes versions without
this command, show quota as unavailable. Checking quota does not change the chat’s
model or start an agent turn.


The source-verified compatibility baseline is Hermes revision
[`e1fdf003a668f97bf5a53d7675c1e70b1dcfec34`](https://github.com/NousResearch/hermes-agent/tree/e1fdf003a668f97bf5a53d7675c1e70b1dcfec34).
Tests use synthetic Hermes responses; full authenticated live acceptance testing
is still pending. Check the [integration notes](docs/integration.md) when using a
different revision. Dashboard access is access to the operator's Hermes
installation; Agora does not provide independent per-user isolation.

Memory requests remain inline in their conversation. Approval cards show the
proposed change and offer **Save this change** or **Reject**; showing a card never
answers it automatically. Agora has no separate Memory workspace or saved-memory
editor. Hermes memory and its approval policy remain unchanged.

## Further documentation

- [Product scope](docs/product.md)
- [Notification retirement and upgrade](docs/notification-retirement.md)
- [Integration, authentication, and deployment](docs/integration.md)
- [Implementation handoff and upstream research](docs/implementation-handoff.md)
- [Contributor/agent instructions](AGENTS.md)
- [Upstream attribution](THIRD_PARTY_NOTICES.md)

## Cron jobs

Choose **Jobs** in the heading switcher or navigation drawer. Jobs belong to the current chat's Hermes
profile, or Hermes's active profile before a chat is selected. Use **+** to create
one; schedules accept cron expressions, intervals (for example `every 30m`), or
one-time dates. Hermes validates and executes the schedule. Optional execution
settings include model/provider, skills, an existing server-side script, and a
working directory. Editing preserves settings that Agora does not expose.

The pane refreshes every 15 seconds while visible, except during editing or
confirmation. **Run now** and **Delete** require confirmation. Triggering a paused
job also resumes it in Hermes. Failed writes are never automatically retried;
refresh before repeating an action if its outcome is uncertain.

Recent runs show Hermes's status and usage data. **View conversation** loads a
read-only transcript in a focused dialog; close it with **Close**, Escape, or a
click outside to return to the job. It does not resume or interrupt scheduler-owned
sessions. Refresh an open transcript to see newer messages. Script-only runs show
the output preview returned by Hermes, which may be truncated. The run list is
limited to the latest 100 runs supported by the API. This requires Hermes's
built-in `/api/cron/jobs` endpoints; Agora does not patch Hermes or read its files.
