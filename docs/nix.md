# Nix package and NixOS module

Optional background Web Push uses `services.agora.pushVapidFile`, a private
runtime JSON credential loaded with systemd `LoadCredential`. The generation and
provisioning steps are below; see [push.md](push.md) for delivery and device limits.

The flake exports `packages.<system>.default` and `packages.<system>.agora` for
Apple Silicon macOS and x86_64/aarch64 Linux, plus `nixosModules.default` and
`nixosModules.agora`. The standalone expressions in `nix/` remain importable.

## Build and run

From this checkout:

```sh
nix build .
HERMES_ENDPOINT=https://hermes.example.com nix run .
```

Use `github:victorjacobs/agora` instead of `.` to build or run without cloning.
For direct use with Nixpkgs available as `<nixpkgs>`:

```sh
nix-build --expr 'let pkgs = import <nixpkgs> {}; in pkgs.callPackage ./nix/package.nix {}'
HERMES_ENDPOINT=https://hermes.example.com ./result/bin/agora
```

Open `http://127.0.0.1:5173/`. Set `AGORA_PORT` to choose another port.
The executable includes Node.js 24, the built UI, and production dependencies;
it runs independently of your working directory. Configure the endpoint with
environment variables, rather than a local `.env.local` file.

The package builds and checks the UI from the committed npm lockfile. Local
environment files, dependencies, and build artifacts are excluded from its
source. To select a Hermes profile when building:

```nix
agora.packages.${pkgs.stdenv.hostPlatform.system}.default.override { hermesProfile = "work"; }
```

Alternatively, use `pkgs.callPackage ./nix/package.nix { hermesProfile = "work"; }`.

## NixOS

Add `agora.nixosModules.default` to the system's modules when using a flake input,
as shown in the [README](../README.md#nix-package-and-nixos). A direct import also works:

```nix
{
  imports = [ /path/to/agora/nix/module.nix ];

  services.agora = {
    enable = true;
    hermesEndpoint = "https://hermes.example.com";
    port = 5173;
    # profile = "work";
  };
}
```

The module builds the package automatically. `services.agora.package` can
override it. `profile` is compiled into the default package; a custom package
must configure its own `hermesProfile` argument.

The `agora.service` system service uses a dynamic user, starts after networking,
and restarts on failure. It only listens on `127.0.0.1`; no firewall port is
opened. With `publicOrigin = null`, use a browser on the NixOS machine. The endpoint must support Hermes's
native PKCE login. Login grants persist in a private SQLite cache by default;
`sessionPersistence = false` opts out. The service does not read or write Hermes storage.

```sh
systemctl status agora
journalctl -u agora
```

## Public hosting with the Node bridge

> [!WARNING]
> **Hosted bridge login requires a change to Hermes.** Its native PKCE broker
> must accept an explicitly allowlisted HTTPS callback. The documented Hermes
> baseline accepts only loopback callbacks. Apply the patch in the Hermes build;
> Agora's package and module do not apply it. Laptop mode needs no patch.

Import the module as above, then configure Agora and Caddy on the serving machine:

```nix
{
  services.agora = {
    enable = true;
    hermesEndpoint = "https://hermes.foo.bar";
    publicOrigin = "https://agora.foo.bar";
    port = 5173;
  };

  services.caddy = {
    enable = true;
    virtualHosts."agora.foo.bar".extraConfig = ''
      reverse_proxy 127.0.0.1:5173
    '';
  };
  networking.firewall.allowedTCPPorts = [ 80 443 ];
}
```

Point the Agora DNS record to this machine. Caddy terminates HTTPS and proxies
all paths, including WebSocket upgrades, to Agora. The module runs the packaged
Node process on loopback; it does not configure a reverse proxy or open ports.
Keep this HTTP listener restricted to the same machine as the TLS proxy.

For Nginx, configure an HTTPS virtual host with one location:

```nix
services.nginx.virtualHosts."agora.foo.bar" = {
  forceSSL = true;
  enableACME = true;
  locations."/" = {
    proxyPass = "http://127.0.0.1:5173";
    proxyWebsockets = true;
    recommendedProxySettings = true;
    extraConfig = ''
      proxy_read_timeout 300s;
      proxy_send_timeout 300s;
      proxy_buffering off;
    '';
  };
};
```

Enable Nginx and configure ACME terms/email as usual. Preserve the public Host
and browser Origin. Do not proxy API/auth paths directly to Hermes or serve a
separate SPA fallback: the Node service serves the UI and owns the Agora callback.
It validates Host against `publicOrigin`, checks Origin on mutations/WebSockets,
and uses the configured origin for cookies and callbacks. Forwarded headers
cannot override that origin. The origin must be a canonical lowercase HTTPS
origin with no path, query, credentials, or fragment; omit the default `:443`.

### Hermes requirement

Keep Hermes's existing OIDC provider, `dashboard.public_url`, and provider callback
at `https://hermes.foo.bar/auth/callback`. In the patched native broker, allow
exactly `https://agora.foo.bar/auth/native/callback`. The allowlist's setting name
is defined by your patch; no such setting exists in the source baseline.
This is a second redirect performed by Hermes after the provider completes login,
not a new provider callback.

Hermes must advertise `native_pkce` through `/api/status`. The Node service
exchanges the one-time code with PKCE, keeps access/refresh tokens in memory,
and authenticates upstream HTTP requests with bearer tokens. It mints WebSocket
tickets and opens the upstream socket without a browser Origin. The browser
uses only the Agora origin, so neither proxy needs CORS headers or Origin rewrites.

### Runtime and options

| Option | Default | Purpose |
| --- | --- | --- |
| `enable` | `false` | Run the Node service. |
| `hermesEndpoint` | Required | Hermes dashboard endpoint, HTTPS or HTTP on loopback. |
| `publicOrigin` | `null` | Public HTTPS origin; null keeps laptop mode. |
| `port` | `5173` | Loopback HTTP port, used directly or by the reverse proxy. |
| `profile` | `null` | Profile compiled into the default package. |
| `package` | Module's package | Override the packaged application. |
| `sessionPersistence` | `true` | Persist the private login cache and notification metadata across restarts. |
| `sessionIdleSeconds` | `2592000` | Rolling idle expiry; background observation does not renew it. |
| `pushVapidFile` | `null` | Runtime string path to the VAPID JSON secret; null disables background Web Push. |

`publicOrigin` sets `AGORA_PUBLIC_ORIGIN` at runtime; it does not rebuild the UI.
The bridge uses Secure, HttpOnly, host-only session/login cookies in hosted mode.
The default cache at `/var/lib/agora/sessions.sqlite` contains plaintext tokens
and notification metadata, not conversations. Protect it and exclude it from
normal backups. The separate durable Agent placement database is
`/var/lib/agora/application.sqlite` (`AGORA_APP_DB`). Back up that application file
selectively with Agora stopped or SQLite's consistent backup facility; do not
include the plaintext login cache. The module retains `StateDirectory=agora`
even with `sessionPersistence=false`, because that option only disables auth/push
persistence, not durable Agent references. Deleting a login cache, logging out or
hiding Agent never removes its application data. See
[Agent storage lifecycle](experimental-agent-view.md#durable-application-metadata).
With auth persistence disabled, process restarts lose logins and push
registrations. Run a single process: active sockets and observers are not shared
between replicas. Logout clears the Agora session, sockets and push registrations;
it does not revoke your provider SSO session or sign out the Hermes dashboard.

Open Agora, sign in, and check that the final redirect returns to its
`/auth/native/callback`, then to `/`. `/api/auth/me` should return 200 and
`/api/ws` should upgrade with 101. Verify refresh, image loading, and logout.
An upstream 400 rejecting the callback means the Hermes patch/allowlist is
missing or does not match. A bridge 403 means public Host/Origin forwarding or
`publicOrigin` is incorrect. Check `journalctl -u agora` and proxy logs, but do
not log callback query strings containing one-time codes.

Tests exercise hosted login against a synthetic Hermes server. Live OIDC with
the patched Hermes deployment remains to be verified.

## Generate and provision the Web Push VAPID secret

Generate the key pair **once**, outside the checkout and Nix store. From a checkout
containing Web Push support, build the package and run its bundled helper with
Node from the development shell; no global npm install or Apple developer account
is needed:

```sh
nix build .
mkdir -p -m 700 "$HOME/.local/share/agora-secrets"
nix develop --command node ./result/share/agora/scripts/push-vapid.mjs \
  "$HOME/.local/share/agora-secrets/vapid.json" \
  mailto:operator@example.com
```

Replace `mailto:operator@example.com` with your real operator contact (an HTTPS
contact URL is also accepted). The helper writes a new `0600` JSON file containing
`publicKey`, `privateKey`, and `subject`, prints no key material, and refuses to
overwrite an existing file. Ensure an already-existing parent directory is private.

Provision that whole JSON file on the NixOS host through your existing secret
manager, such as sops-nix/agenix. Alternatively, for a manually managed root-only
runtime file, run the following **on the target host**, with the generated file
securely transferred there first:

```sh
sudo install -d -m 700 /var/lib/agora-secrets
sudo install -m 600 "$HOME/.local/share/agora-secrets/vapid.json" \
  /var/lib/agora-secrets/vapid.json
```

Point the module at that file using a **quoted string**, not a Nix path literal:

```nix
services.agora = {
  enable = true;
  hermesEndpoint = "https://hermes.example.com";
  publicOrigin = "https://agora.example.com";
  pushVapidFile = "/var/lib/agora-secrets/vapid.json";
  # With sops-nix instead:
  # pushVapidFile = config.sops.secrets.agora-push-vapid.path;
};
```

Keep the secret out of Git and Nix expressions. Do not use `builtins.readFile`,
`builtins.toFile`, or an inline JSON secret: these can copy private material into
the Nix store. `LoadCredential` makes the root-readable runtime file available to
the dynamic service user without making the source file world-readable.

Activate the configuration through your normal NixOS deployment workflow, then
check `systemctl status agora`. Keep the same key file across rebuilds and
restarts; store any recovery copy in an encrypted secret backup. Replacing the
key requires devices to disable and re-enable notifications. Leaving
`pushVapidFile = null` keeps push disabled; malformed keys fail service startup.

After activation, open the installed Home Screen app, sign in, open a chat, and
enable **Notifications** from the conversation picker. Test a reply with the app
closed, tap the notification, then test disable/logout. No pairing code is needed.
This physical-device acceptance remains necessary; see [push.md](push.md) for
best-effort delivery and pending-request limitations.

## Verify changes

From this repository:

```sh
nix flake check . --no-build
nix build .
nix eval --impure --json --expr 'let flake = builtins.getFlake (toString ./.); pkgs = import flake.inputs.nixpkgs { system = "x86_64-linux"; }; in import ./tests/nixos-module.nix { inherit pkgs; module = flake.nixosModules.default; }'
```

After building with a `result` link, run `node tests/nix-package.mjs ./result`
from the development shell to check the packaged server and favicon responses
from a separate working directory. The smoke check uses a loopback placeholder
endpoint and does not contact Hermes. Also run
`node tests/nix-package.mjs ./result https://agora.example.com` to check hosted
startup, public Host validation, and static assets through the configured Host.

When `package-lock.json` changes, update `npmDepsHash` in `nix/package.nix`.
Temporarily set it to `lib.fakeHash`, build, and use the hash reported by Nix.
