{ config, lib, pkgs, ... }:

let
  cfg = config.services.agora;
  inherit (lib) mkEnableOption mkIf mkOption types;
in
{
  options.services.agora = {
    enable = mkEnableOption "the Agora Hermes connection service";

    package = mkOption {
      type = types.package;
      default = pkgs.callPackage ./package.nix { hermesProfile = cfg.profile; };
      defaultText = lib.literalExpression "pkgs.callPackage ./package.nix { hermesProfile = config.services.agora.profile; }";
      description = "Agora package to run.";
    };

    hermesEndpoint = mkOption {
      type = types.str;
      example = "https://hermes.example.com";
      description = "Hermes built-in dashboard endpoint. Requires HTTPS except for loopback test servers.";
    };

    publicOrigin = mkOption {
      type = types.nullOr types.str;
      default = null;
      example = "https://agora.example.com";
      description = "Public HTTPS origin when running behind a reverse proxy. Null uses laptop loopback login. Hosted login requires Hermes to allow this origin's /auth/native/callback through its native broker.";
    };

    port = mkOption {
      type = types.port;
      default = 5173;
      description = "HTTP port on 127.0.0.1. In hosted mode, proxy the public origin to this port.";
    };

    sessionPersistence = mkOption {
      type = types.bool;
      default = true;
      description = "Persist disposable server-side login sessions in SQLite across service restarts. Contains plaintext authentication tokens, not conversations or identities.";
    };

    sessionIdleSeconds = mkOption {
      type = types.ints.positive;
      default = 2592000;
      description = "Rolling login-session idle limit in seconds, renewed by authenticated HTTP activity. Does not extend upstream token expiry or revocation.";
    };

    pushVapidFile = mkOption {
      type = types.nullOr types.str;
      default = null;
      example = "/run/secrets/agora-push-vapid";
      description = "Runtime path to a private JSON file containing stable VAPID publicKey, privateKey and subject. Passed with systemd LoadCredential, never read into the Nix store. Null disables background Web Push.";
    };

    profile = mkOption {
      type = types.nullOr types.str;
      default = null;
      description = "Hermes profile baked into the default package's UI. Null uses the server's launch profile. With a custom package, configure its hermesProfile argument instead.";
    };
  };

  config = mkIf cfg.enable {
    assertions = [
      {
        assertion = lib.hasPrefix "https://" cfg.hermesEndpoint
          || builtins.match "http://(127[.]0[.]0[.]1|localhost|[[]::1[]])(:[0-9]+)?(/.*)?" cfg.hermesEndpoint != null;
        message = "services.agora.hermesEndpoint must use HTTPS, or HTTP on loopback.";
      }
      {
        assertion = cfg.publicOrigin == null || builtins.match "https://[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]+)?/?" cfg.publicOrigin != null;
        message = "services.agora.publicOrigin must be an HTTPS origin without credentials, path, query, or fragment.";
      }
    ];

    systemd.services.agora = {
      description = "Agora Hermes chat client";
      wantedBy = [ "multi-user.target" ];
      wants = [ "network-online.target" ];
      after = [ "network-online.target" ];

      environment = {
        HERMES_ENDPOINT = cfg.hermesEndpoint;
        AGORA_PORT = toString cfg.port;
        AGORA_SESSION_DB = if cfg.sessionPersistence then "/var/lib/agora/sessions.sqlite" else ":memory:";
        AGORA_SESSION_IDLE_SECONDS = toString cfg.sessionIdleSeconds;
        AGORA_APP_DB = "/var/lib/agora/application.sqlite";
        NODE_ENV = "production";
      } // lib.optionalAttrs (cfg.publicOrigin != null) {
        AGORA_PUBLIC_ORIGIN = cfg.publicOrigin;
      } // lib.optionalAttrs (cfg.pushVapidFile != null) {
        AGORA_PUSH_VAPID_FILE = "%d/push-vapid";
      };

      serviceConfig = {
        ExecStart = lib.getExe cfg.package;
        DynamicUser = true;
        Restart = "on-failure";
        RestartSec = "5s";
        TimeoutStopSec = "15s";
        UMask = "0077";
        StateDirectory = "agora";
        StateDirectoryMode = "0700";
        NoNewPrivileges = true;
        PrivateTmp = true;
        ProtectHome = true;
        ProtectSystem = "strict";
        RestrictSUIDSGID = true;
        LockPersonality = true;
        RestrictAddressFamilies = [ "AF_UNIX" "AF_INET" "AF_INET6" ];
      } // lib.optionalAttrs (cfg.pushVapidFile != null) {
        LoadCredential = [ "push-vapid:${cfg.pushVapidFile}" ];
      };
    };
  };
}
