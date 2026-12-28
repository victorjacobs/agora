# Nix package and NixOS module

The flake exports `packages.<system>.default` and `packages.<system>.agora` for
Apple Silicon macOS and x86_64/aarch64 Linux, plus `nixosModules.default` and
`nixosModules.agora`. The standalone expressions in `nix/` remain importable.

## Build and run

```sh
nix build path:.
HERMES_ENDPOINT=https://hermes.example.com ./result/bin/agora
```

Use `github:victorjacobs/agora` instead of `path:.` to build without cloning.
Open `http://127.0.0.1:5173/`. Set `AGORA_PORT` to choose another port.
The executable includes Node.js 24, the built UI and production dependencies;
it runs independently of your working directory. Configure the endpoint with
environment variables rather than a local `.env.local` file.

The package builds and checks the UI from the npm lockfile. Local environment
files, dependencies and build artifacts are excluded from its source.
To select a Hermes profile when building:

```nix
agora.packages.${pkgs.stdenv.hostPlatform.system}.default.override { hermesProfile = "work"; }
```

Alternatively use `pkgs.callPackage ./nix/package.nix { hermesProfile = "work"; }`.

## NixOS

Add `agora.nixosModules.default` to the system's modules when using a flake input,
as shown in the [README](../README.md#nix-package-and-nixos). Direct import works:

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
and restarts on failure. It listens only on `127.0.0.1`; no firewall port is
opened. With `publicOrigin = null`, use a browser on the NixOS machine. The endpoint
must support Hermes native PKCE login. The service never accesses Hermes storage.

## Public hosting with the Node bridge

Hosted bridge login requires a change to Hermes: its native PKCE broker must
accept the exact HTTPS callback. The documented baseline accepts only loopback
callbacks. Apply the allowlist patch in the Hermes build; Agora does not apply it.
Laptop mode needs no patch.

```nix
{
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
}
```

Point Agora DNS at the proxy. Proxy every path, including WebSocket upgrades,
to the bridge. Preserve Host and browser Origin; do not route API/auth directly
to Hermes or add a separate SPA fallback. The canonical configured HTTPS origin
controls cookies and callbacks, not forwarded headers. It cannot contain a path,
query, credentials or fragment. Keep the loopback HTTP listener restricted.

For Nginx use one HTTPS location with `proxyPass = "http://127.0.0.1:5173"`,
`proxyWebsockets = true`, normal proxy headers and buffering disabled.
Keep Hermes's existing OIDC callback at `https://hermes.foo.bar/auth/callback`.
The patched native broker must additionally allow exactly
`https://agora.foo.bar/auth/native/callback`; its setting name depends on the
operator's patch. Hermes must advertise `native_pkce` through `/api/status`.
Tokens stay server-side; the bridge uses bearer requests and mints socket tickets.
Neither proxy needs CORS headers or Origin rewrites.

## Runtime and options

| Option | Default | Purpose |
| --- | --- | --- |
| `enable` | `false` | Run the Node service. |
| `hermesEndpoint` | Required | HTTPS dashboard endpoint, or HTTP on loopback. |
| `publicOrigin` | `null` | Public HTTPS origin; null keeps laptop mode. |
| `port` | `5173` | Loopback HTTP port. |
| `profile` | `null` | Profile compiled into the default package. |
| `package` | Module's package | Override the packaged application. |
| `sessionPersistence` | `true` | Persist the private login cache across restarts. |
| `sessionIdleSeconds` | `2592000` | Rolling login idle expiry. |

`publicOrigin` sets `AGORA_PUBLIC_ORIGIN` at runtime without rebuilding the UI.
Hosted cookies are Secure, HttpOnly and host-only. The cache at
`/var/lib/agora/sessions.sqlite` contains plaintext authentication tokens, not
conversations. Protect it and exclude it from ordinary backups.
The separate `/var/lib/agora/application.sqlite` (`AGORA_APP_DB`) contains durable
Agent metadata. Back it up selectively with Agora stopped or SQLite's consistent
backup facility. Never discard it during authentication-cache cleanup.
`StateDirectory=agora`, mode `0700`, and `UMask=0077` remain enabled even with
`sessionPersistence=false`: that option selects `:memory:` for logins, not Agent
metadata. Logout invalidates the login and sockets without removing Agent data;
it does not revoke the provider SSO session or sign out the Hermes dashboard.
Run one bridge process per database: refresh single-flight and sockets are not
shared across replicas. See [Agent storage lifecycle](experimental-agent-view.md#durable-application-metadata).

## Upgrade from notification-enabled releases

Remove `services.agora.pushVapidFile` from consuming configurations (even a `null`
assignment is no longer an option). Remove the `AGORA_PUSH_VAPID_FILE` environment
variable and obsolete VAPID-only secret/credential provisioning when no older
instance needs it. The module no longer installs a VAPID helper or loads that
credential. See [safe retirement and legacy storage](notification-retirement.md).
No service activation, credential deletion or live-data changes are performed by
this source cleanup.

## Verify changes

```sh
nix flake check path:. --no-build
nix build path:.
nix eval --impure --json --expr 'let flake = builtins.getFlake ("path:" + toString ./.); pkgs = import flake.inputs.nixpkgs { system = "x86_64-linux"; }; in import ./tests/nixos-module.nix { inherit pkgs; module = flake.nixosModules.default; }'
nix develop path:. --command node tests/nix-package.mjs ./result
nix develop path:. --command node tests/nix-package.mjs ./result https://agora.example.com
nix develop path:. --command node tests/session-runtime.mjs ./result
```

Package smokes start isolated loopback fixtures, never a live Hermes server.
Check the actual hosted login/callback, refresh, images, socket and logout after
operator activation; synthetic acceptance cannot verify a live OIDC provider.
An upstream callback rejection means the Hermes allowlist is missing/mismatched;
a bridge 403 indicates public Host/Origin or origin configuration. Do not log
callback query strings containing one-time codes.
When `package-lock.json` changes, temporarily use `lib.fakeHash` for `npmDepsHash`,
build and copy the reported `got: sha256-…` value into `nix/package.nix`.
