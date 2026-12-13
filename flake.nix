{
  description = "Radica: decentralized social media on Freenet";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs = { self, nixpkgs, flake-utils }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = nixpkgs.legacyPackages.${system};
        inherit (pkgs) lib stdenv;

        # wry/tao link webkitgtk + gtk on Linux; cpal needs ALSA. WebKitGTK plays audio/video and
        # WebRTC through GStreamer and does TLS through glib-networking: without them calls go silent.
        gst = with pkgs.gst_all_1; [ gstreamer gst-plugins-base gst-plugins-good gst-plugins-bad gst-libav ];
        linuxLibs = with pkgs; [ webkitgtk_4_1 gtk3 libsoup_3 glib-networking alsa-lib ] ++ gst;
        # TASK-094: the headless desktop harness (virtual X display, window driving, screenshots). Linux only: xvfb-run
        # and friends do not exist for Darwin, and the harness refuses to run there.
        harnessTools = with pkgs; [ xvfb xdotool imagemagick xwd xwininfo ];
      in
      {
        devShells.default = pkgs.mkShell {
          packages = with pkgs; [
            cargo rustc rustfmt clippy rust-analyzer
            nodejs
            pkg-config
            cmake # the opus crate builds the bundled libopus
          ] ++ lib.optionals stdenv.hostPlatform.isLinux (linuxLibs ++ harnessTools);

          shellHook = lib.optionalString stdenv.hostPlatform.isLinux ''
            export GIO_EXTRA_MODULES=${pkgs.glib-networking}/lib/gio/modules''${GIO_EXTRA_MODULES:+:$GIO_EXTRA_MODULES}
            export GST_PLUGIN_SYSTEM_PATH_1_0=${lib.makeSearchPathOutput "lib" "lib/gstreamer-1.0" gst}
            export XDG_DATA_DIRS=${pkgs.gsettings-desktop-schemas}/share/gsettings-schemas/${pkgs.gsettings-desktop-schemas.name}:${pkgs.gtk3}/share/gsettings-schemas/${pkgs.gtk3.name}''${XDG_DATA_DIRS:+:$XDG_DATA_DIRS}
          '';
        };

        # `nix run .#desktop` from the checkout: build ui/dist, then build and open the desktop app.
        # ponytail: runs in the dev shell instead of a sandboxed package: the UI build downloads the
        # moderation model and has a git npm dependency. Package it when we ship it through Nix.
        apps.desktop = {
          type = "app";
          program = toString (pkgs.writeShellScript "radica-desktop" ''
            exec ${pkgs.nix}/bin/nix develop "''${RADICA_FLAKE:-.}" --command sh -c \
              '[ -d ui/node_modules ] || npm --prefix ui ci; npm run app'
          '');
        };
        # TASK-093: a local Freenet node on 127.0.0.1:7510 (state in .testnet/), this checkout's Radica and a mock Viso
        # published to it, test data seeded, the desktop app opened on it. freenet/fdev come from the user's PATH.
        # Arguments go to the runner: nix run .#desktop-testnet -- --fresh
        apps.desktop-testnet = {
          type = "app";
          program = toString (pkgs.writeShellScript "radica-desktop-testnet" ''
            exec ${pkgs.nix}/bin/nix develop "''${RADICA_FLAKE:-.}" --command sh -c \
              '[ -d ui/node_modules ] || npm --prefix ui ci; npm run app:testnet -- "$@"' sh "$@"
          '');
        };
        # TASK-093: a second app (instance B, profile .testnet/desktop-b) on the testnet desktop-testnet already runs, to
        # test messages and calls between two users. Starts no node and leaves it running; start desktop-testnet first.
        apps.desktop-testnet-b = {
          type = "app";
          program = toString (pkgs.writeShellScript "radica-desktop-testnet-b" ''
            exec ${pkgs.nix}/bin/nix develop "''${RADICA_FLAKE:-.}" --command sh -c \
              '[ -d ui/node_modules ] || npm --prefix ui ci; npm run app:testnet-b -- "$@"' sh "$@"
          '');
        };
        # TASK-094: the testnet desktop app on its own virtual X display (Xvfb), never on yours; screenshots, clicks,
        # keys and the page's DOM for agents and scripts. Linux only. State in .testnet-harness/, port 7520.
        # nix run .#desktop-testnet-headless -- --fresh --script my-check.mjs   (or: run --hold, then ctl …, stop)
        apps.desktop-testnet-headless = {
          type = "app";
          program = toString (pkgs.writeShellScript "radica-desktop-testnet-headless" ''
            exec ${pkgs.nix}/bin/nix develop "''${RADICA_FLAKE:-.}" --command sh -c \
              '[ -d ui/node_modules ] || npm --prefix ui ci; npm run app:testnet-headless -- "$@"' sh "$@"
          '');
        };
      });
}
