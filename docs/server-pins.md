# Server-backed chat pins

Pins use Hermes's native `pinned` session flag, not an Agora database. Pin/unpin
first reads `/api/sessions/{id}/mutation-snapshot?profile=…`, then sends the observed
revision/generation and a unique request ID with `{pinned, profile}` in its PATCH.
Counters are never guessed. Only a genuinely unsupported snapshot route (404)
permits the legacy request; authentication, conflict, unavailable or malformed
snapshot replies never trigger an unfenced fallback. The response and a subsequent
detail read must confirm the pin flag. Failed/unconfirmed actions roll back the
optimistic indicator. No chat title or message is migrated.

Pins are shared by clients accessing the same Hermes endpoint and profile,
**not private to an individual login**. Native pins also exempt chats from
Hermes's automatic archive sweep. Another client's changes appear after reload,
reconnect, browser focus/visibility recovery, or **Retry pins**; there is no
pin-change push subscription or continuous polling.

## Automatic migration

Existing `agora.pinned-conversations` references remain visible while Agora
imports them. Migration waits for the authenticated gateway to be ready and a
resolved Hermes endpoint and profile. A transient bridge-discovery failure never
falls back to importing an unrelated browser-origin backup. An omitted profile
is resolved through `/api/profiles/active`; references for other profiles and
endpoints are left intact until those scopes are visited.

Each entry is handled independently:

1. Read that chat's native flag. Preserve any existing server-only pins.
2. Persist a temporary `migrationAttempted: true` marker on that reference in
   the **existing** backup key before the potentially ambiguous operation.
3. Send `pinned: true` only when needed; never send `false` during import.
4. Validate the response and read the exact target back. Only then remove that
   one local reference. A confirmed 404 may also remove a missing reference;
   authentication/network/server errors never discard it.

The temporary marker and reference disappear together after acknowledgement;
there is no permanent local pin set or global migrated flag. If browser storage
cannot be read or written, Agora keeps the backup, reports the permission/storage
problem, and blocks unsafe migration/unpin changes to those legacy entries.
Already-confirmed imports retry acknowledgement rather than sending `true` again.
If a page closes during an uncertain import and the server is now unpinned,
Agora cannot distinguish a failed import from another client's intentional
unpin: it keeps the reference pending. **Retry pins** only reconciles this state;
it never replays an uncertain pin write. A separate **Import old pins** action
asks for confirmation before pinning those chats again, including chats unpinned
on another device. **Unpin chat** accepts the server's unpinned state instead.
Entries that failed
before a write attempt can retry automatically on reconnect.

An active per-chat write disables its pin control (including known compression
aliases) with a saving state. Queued imports recheck whether the reference still
exists, so unpinning a different pending entry cannot be overwritten by a late
import. Reconnecting during a pre-write read resumes automatic import when the
obsolete operation releases its lock. Scope changes and logout invalidate late client-side settlement. Requests
already accepted by Hermes cannot be cancelled. Revision conflicts are surfaced,
never automatically retried; another deliberate action obtains a fresh snapshot.

## Verified upstream contract

Checked against installed Hermes 0.23.5 source, revision
`a428f5344f777ccafe389c79d5b09384abef1437`,
not against a private/live session DB; the deployed server revision is unverified:

- `hermes_cli/web_routers/sessions.py`: mutation snapshots, fenced PATCH flag update, profile ownership
  on detail reads, and boolean flags in session lists. Detail flags may be SQLite
  `0`/`1`; Agora accepts those as well as JSON booleans.
- `hermes_cli/web_server_sessions.py`: unfenced mutations are refused with HTTP
  409 `client_upgrade_required`; missing partial identity is also rejected.
  The authenticated gateway owner remains the writer. Rename/delete use the same
  identity requirement (DELETE carries its identity in query parameters).
- Pin updates cover the compression lineage. Projected list rows expose the live
  tip plus `_lineage_ids`; Agora uses only that explicit
  metadata to collapse an older root/middle reference, never title/parent guesses.
- The list API backfills all eligible native pins after its limited SQL window.
  It may return more than 20 rows, including archived pins outside `total`.
  Agora advances its recent-list cursor using returned `offset + limit` (20 as
  the compatibility fallback), not displayed/deduplicated row counts. Backfill
  rows do not hide Load more or skip recent chats.

A Hermes version without native pin metadata/update support leaves migration
pending with an error; Agora does not invent an endpoint or replace server pins
with browser state. Hidden/source-filtered native chats remain subject to the
server's list policy. This does not change delegated-session classification.

## Verification

Focused API/hook/component tests cover additive migration, partial acknowledgement,
readback failures, missing chats, storage failures including reload ambiguity,
endpoint/profile changes, queued unpin races, compression identity, focus recovery,
selected-header state and native-backfill pagination. Bridge tests confirm the
authenticated PATCH forwarding and Origin checks, plus the narrow read-only
mutation-snapshot route. Modern/legacy contract tests cover observed counters,
snapshot validation, no-write failures and conflicts without automatic replay.

Run the actual Vue application with fictional fixtures and two independent browser
contexts:

```sh
AGORA_BROWSER_PATH=/path/to/chromium \
AGORA_EVIDENCE_DIR=/path/to/scratch/evidence \
  nix develop path:. --command node scripts/server-pins-smoke.mjs
```

The script checks automatic migration/reload, a second client's unpin, independent
server-flag changes, retained older pins through 503/reload/retry, and modern
revision-fenced requests with explicit conflict recovery. It writes a
JSON report and a synthetic-data screenshot to the requested scratch directory.
This is browser-fixture evidence, not live authenticated Hermes/OIDC or physical
mobile-device acceptance. No Hermes database, session files, or credentials are
read or modified by these checks.
