{ pkgs, module ? ../nix/module.nix }:

let
  evaluate = settings: import (pkgs.path + "/nixos/lib/eval-config.nix") {
    system = "x86_64-linux";
    modules = [
      module
      {
        system.stateVersion = "26.05";
        services.agora = settings;
      }
    ];
  };
  enabled = (evaluate {
    enable = true;
    hermesEndpoint = "https://hermes.example.com";
    port = 8123;
    profile = "work";
  }).config;
  push = (evaluate {
    enable = true;
    hermesEndpoint = "https://hermes.example.com";
    pushVapidFile = "/run/secrets/agora-push-vapid";
  }).config;
  disabled = (evaluate { }).config;
  memoryOnly = (evaluate {
    enable = true;
    hermesEndpoint = "https://hermes.example.com";
    sessionPersistence = false;
  }).config;
  customIdle = (evaluate {
    enable = true;
    hermesEndpoint = "https://hermes.example.com";
    sessionIdleSeconds = 3600;
  }).config;
  insecure = (evaluate {
    enable = true;
    hermesEndpoint = "http://hermes.example.com";
  }).config;
  hosted = (evaluate {
    enable = true;
    hermesEndpoint = "https://hermes.foo.bar";
    publicOrigin = "https://agora.foo.bar";
  }).config;
  invalidOrigin = (evaluate {
    enable = true;
    hermesEndpoint = "https://hermes.foo.bar";
    publicOrigin = "https://agora.foo.bar/path";
  }).config;
  idleType = (evaluate { }).options.services.agora.sessionIdleSeconds.type;
  service = enabled.systemd.services.agora;
  failedAssertions = cfg: builtins.filter
    (entry: !entry.assertion)
    cfg.assertions;
in
assert service.environment.HERMES_ENDPOINT == "https://hermes.example.com";
assert service.environment.AGORA_PORT == "8123";
assert enabled.services.agora.sessionPersistence;
assert enabled.services.agora.sessionIdleSeconds == 2592000;
assert service.environment.AGORA_SESSION_DB == "/var/lib/agora/sessions.sqlite";
assert service.environment.AGORA_SESSION_IDLE_SECONDS == "2592000";
assert service.serviceConfig.StateDirectory == "agora";
assert service.serviceConfig.StateDirectoryMode == "0700";
assert service.serviceConfig.UMask == "0077";
assert memoryOnly.systemd.services.agora.environment.AGORA_SESSION_DB == ":memory:";
assert memoryOnly.systemd.services.agora.environment.AGORA_SESSION_IDLE_SECONDS == "2592000";
assert memoryOnly.systemd.services.agora.serviceConfig.StateDirectory == "agora";
assert memoryOnly.systemd.services.agora.serviceConfig.StateDirectoryMode == "0700";
assert memoryOnly.systemd.services.agora.environment.AGORA_APP_DB == "/var/lib/agora/application.sqlite";
assert service.environment.AGORA_APP_DB == "/var/lib/agora/application.sqlite";
assert memoryOnly.systemd.services.agora.serviceConfig.DynamicUser;
assert memoryOnly.systemd.services.agora.serviceConfig.ProtectSystem == "strict";
assert memoryOnly.systemd.services.agora.serviceConfig.UMask == "0077";
assert customIdle.systemd.services.agora.environment.AGORA_SESSION_IDLE_SECONDS == "3600";
assert customIdle.systemd.services.agora.environment.AGORA_SESSION_DB == "/var/lib/agora/sessions.sqlite";
assert !(idleType.check 0);
assert !(idleType.check (-1));
assert !(idleType.check "3600");
assert !(service.environment ? AGORA_PUBLIC_ORIGIN);
assert !(service.environment ? AGORA_PUSH_VAPID_FILE);
assert !(service.serviceConfig ? LoadCredential);
assert push.systemd.services.agora.environment.AGORA_PUSH_VAPID_FILE == "%d/push-vapid";
assert push.systemd.services.agora.serviceConfig.LoadCredential == [ "push-vapid:/run/secrets/agora-push-vapid" ];
assert hosted.systemd.services.agora.environment.AGORA_PUBLIC_ORIGIN == "https://agora.foo.bar";
assert !(builtins.any (entry: pkgs.lib.hasPrefix "services.agora.publicOrigin" entry.message) (failedAssertions hosted));
assert builtins.any (entry: pkgs.lib.hasPrefix "services.agora.publicOrigin" entry.message) (failedAssertions invalidOrigin);
assert service.serviceConfig.ExecStart == "${enabled.services.agora.package}/bin/agora";
assert service.serviceConfig.DynamicUser;
assert service.serviceConfig.ProtectSystem == "strict";
assert service.wantedBy == [ "multi-user.target" ];
assert enabled.services.agora.package.VITE_HERMES_PROFILE == "work";
assert !(disabled.systemd.services ? agora);
assert !(builtins.any (entry: pkgs.lib.hasPrefix "services.agora.hermesEndpoint" entry.message) (failedAssertions enabled));
assert builtins.any (entry: pkgs.lib.hasPrefix "services.agora.hermesEndpoint" entry.message) (failedAssertions insecure);
{
  result = "passed";
  unit = enabled.systemd.units."agora.service".text;
  memoryUnit = memoryOnly.systemd.units."agora.service".text;
  customIdleUnit = customIdle.systemd.units."agora.service".text;
}
