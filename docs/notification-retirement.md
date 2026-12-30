# Notification retirement and upgrade

Agora no longer sends desktop, browser, reply or background push notifications.
It never requests notification permission or creates new push subscriptions or
service-worker registrations. Settings and Account are retired: the header Usage
popover contains identity, on-demand quota and a deliberate Sign out button.
The drawer itself contains no identity/sign-out
row. Composer model/reasoning controls are unrelated and remain available.

## Operator upgrade

- Stop/replace every old Agora bridge instance: an old running binary can still
  observe and deliver until stopped. This checkout does not activate any service.
- Remove `services.agora.pushVapidFile` from consuming NixOS configuration,
  including explicit `null` values; the option no longer exists.
- Remove `AGORA_PUSH_VAPID_FILE` and VAPID-only `LoadCredential`/secret provisioning
  after no old instance or rollback needs it. The VAPID generation CLI is removed.
  Do not delete shared secrets used by another application/deployment.
- Serve the new build at the existing origin, keeping `/sw.js` available with
  normal revalidation (not an immutable CDN response). It is only a retirement
  tombstone, not an active notification or offline worker.
- Reload old tabs. Browser worker updates are best-effort; closed/offline devices
  are not guaranteed to update immediately. A browser permission grant cannot be
  revoked by JavaScript; users may revoke it in site settings if desired.

## Narrow browser cleanup

On visits, Agora removes only `agora.reply-notifications` and
`agora.web-push-enabled`. It asks for the registration covering `/`, then requires
an exact current-origin root scope and exact `/sw.js` script for every present
active/waiting/installing worker before unsubscribing, closing that registration's
notifications and unregistering. It never enumerates other scopes, clears caches,
clears all site storage or touches bookmarks, pins, chat references or credentials.
A replacement script or a more specific scope is left alone. Failures do not block
startup and are retried on later visits; unsuccessful unsubscribe keeps the
registration for another attempt.

The `/sw.js` tombstone also unsubscribes/closes/unregisters its own root registration
when a previously installed worker updates, without opening an Agora tab. It has
no push, notification-click, fetch or offline-cache handlers and claims no clients.
No code registers it on a fresh install. Keep it through the retirement window;
removing the URL immediately would strand installed old workers. Browser scheduling
and physical iOS update/permission behavior remain outside synthetic acceptance.

## Historical Account captures

Fictional data rendered by the actual Vue app, not live Hermes. These capture the
retirement release before Account was replaced by the header Usage popover:

![Account on mobile](screenshots/account-mobile-dark.png)
![Account on desktop](screenshots/account-light.png)
![Account in dark appearance](screenshots/account-dark.png)

## Existing data

New login caches create only the `sessions` table. There is no subscription/watch
storage API, observer, replay cursor, VAPID config or push HTTP route. Existing
`push_subscriptions`/`push_watches` tables in old disposable caches are inert:
startup does not read them or drop tables across deployment scopes. Existing
foreign-key cascades still clear their records when the owning login is logged
out/expired/revoked. No automatic broad data migration or live database cleanup
is performed. If an operator wants to remove residual tables, stop all consumers
of that disposable cache and retire/recreate the cache through the normal
operator-controlled cache reset (requires signing in again). Do not apply a cache
reset to `application.sqlite`, shared deployments, Hermes storage or backups.

Auth token rotation, scope partitioning, idle expiry, durable logout and socket
invalidation are unchanged. Agent durable references/model preferences/read
watermarks and Hermes conversations are preserved. In-app unread dots, approvals,
questions, jobs, runtime resume and Hermes JSON-RPC/event notifications are not
browser notifications and remain active. PWA manifest, icons, Home Screen start
URL and standalone display are retained; Agora still does not provide offline
execution or caching.

## Dead-code audit evidence

The production entry remains `src/main.ts` → `App.vue`, with Post CSS always loaded.
The audit traced imports, Vue uses, bridge allowlists, package install/runtime
imports and synthetic harness entry points, not just matching the word “push”.

Additional removals with no production caller:

- `markdownExcerpt` and its sole `agent-preview.test.ts`: Agent now renders the
  original ask via `AgentView.ask`; no component imports that old answer excerpt.
  The shared preview Markdown parser remains required by inline HTML directives.
- `AgentChannel.onReply` forwarding hook: its only production consumer displayed
  browser notifications. `ChatClient.onReply` stays: Agent's scoped callback uses
  it for unread evidence, summary refresh and chat-list updates.
- `AgentChannel.hide`: no UI caller after removal of the Agent opt-in toggle.
  Existing disposal/scope fences and ordinary thread close remain exercised.
- `WorkspaceHeading.mobile` hamburger/`navigate` emit: both production placements
  are desktop-only. Mobile owns its single drawer and Back controls in App.
- `.app-rail`, `.rail-label`, `.brand-mark`, `.header-actions`,
  `.drawer-chat-actions`, `.sidebar-heading .new-chat`, `.agent-byline`, old
  identity-footer and sign-out-chevron CSS: no current template creates them.
  Harness assertions that old rails/tabs are absent remain useful regressions.
- Memory-workspace HTTP learning/memory read/write allowlist entries: no client
  calls since the workspace was retired. Routes now reject rather than forwarding;
  active profile discovery and inline memory approval RPCs are preserved.
- Push-only helpers, tests, replay/observer transport parsing, VAPID CLI packaging,
  dependency licenses and fake push responses in otherwise retained browser smokes.
  Session runtime smoke retains real PKCE, refresh/restart, resume and logout checks
  without its old encrypted-delivery receiver/preload.

Tests-only exports that still expose meaningful shared algorithms were not
indiscriminately deleted. Active protocol notification parsing and uncertain-send
recovery are intentionally unchanged. No protocol contracts or upstream Hermes
code were modified, so no live server or external repository was inspected.

## Verification boundaries

The retained suite covers Account navigation/lazy quota, failed logout without
invalidating a chat, scope-safe worker retirement and legacy-cache compatibility,
alongside the existing unread, approval, jobs and runtime recovery regressions.
The real Node-process smoke exercises PKCE, refresh-token rotation across process
restart, runtime resume, socket closure on logout and durable invalidation, with
no passive observers. Package smokes also check the manifest/icons, retirement
worker URL, rejected push route and absence of installed push dependencies/helpers.

Browser acceptance uses the actual Vue app with fictional, fail-closed HTTP and
WebSocket fixtures: mobile-navigation, full Agent, Post-only, screenshot, last-chat,
sudo-request, composer-enter, task-recovery, server-pins, inline-preview, process
and agent-cache smokes. Several older fixtures still assumed pre-Post New chat /
Rename controls or old theme colors; their selectors and readiness waits now use
Projects/contextual menus and the actual theme contract. Classic last-chat testing
explicitly uses `?view=chat`; it does not contradict default Agent landing.
Screenshot destinations honor `AGORA_EVIDENCE_DIR` for isolated captures.

Nix package build, module assertions and all-advertised-system flake evaluation
are checked separately. Only x86_64-linux is built/run; Darwin/aarch64-linux are
evaluation-only. Chromium viewport/touch/keyboard simulations are not physical
iOS acceptance. Worker retirement tests use API mocks and a worker-script VM,
not a real push provider or installed-device update schedule. Live Hermes/OIDC,
deployment activation and existing devices remain operator acceptance tasks.
The dependency installation still reports npm advisories in retained dependencies;
this retirement does not silently upgrade unrelated packages.
