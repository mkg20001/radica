{
  description = "Radica: decentralized social media on Freenet";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-utils.url = "github:numtide/flake-utils";
    # TASK-105: the fedlink bridge for the testnet fediverse (`nix develop .#e2e-fedlink`, `--fedlink`). Pinned to the
    # fedlink `feat/radica-follow` commit Radica's fedlink client is checked against (1a39f1b: `trunk` b30cb92 + clover-extract
    # e701bc7, which reads a testnet Radica's feeds; production stays at b30cb92); bump it with
    # ui/testnet/fedlink/clover-pins.json. No `follows`: fedlink builds with its own pinned nixpkgs and Rust. Local fedlink
    # work: --override-input fedlink git+file:///path/to/freenet-activitypub-bridge?ref=feat/radica-follow
    fedlink.url = "github:free-network/fedlink/1a39f1bf2ba793eef5efac24d5daa465ba48111d";
  };

  outputs = { self, nixpkgs, flake-utils, fedlink }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = nixpkgs.legacyPackages.${system};
        inherit (pkgs) lib stdenv;

        # wry/tao link webkitgtk + gtk on Linux; cpal needs ALSA and PipeWire (TASK-117: libpipewire-0.3/libspa-0.2
        # headers + .pc, bindings made by bindgen at build time). WebKitGTK plays audio/video and
        # WebRTC through GStreamer and does TLS through glib-networking: without them calls go silent.
        gst = with pkgs.gst_all_1; [ gstreamer gst-plugins-base gst-plugins-good gst-plugins-bad gst-libav ];
        linuxLibs = with pkgs; [ webkitgtk_4_1 gtk3 libsoup_3 glib-networking alsa-lib pipewire ] ++ gst;
        # TASK-094: the headless desktop harness (virtual X display, window driving, screenshots). Linux only: xvfb-run
        # and friends do not exist for Darwin, and the harness refuses to run there.
        harnessTools = with pkgs; [ xvfb xdotool imagemagick xwd xwininfo ];

        devPackages = with pkgs; [
          cargo rustc rustfmt clippy rust-analyzer
          nodejs
          pkg-config
          cmake # the opus crate builds the bundled libopus
        ] ++ lib.optionals stdenv.hostPlatform.isLinux (linuxLibs ++ harnessTools ++ [
          # cpal's pipewire-sys/libspa-sys run bindgen: sets LIBCLANG_PATH and the cc-wrapper's include paths
          rustPlatform.bindgenHook
        ]);

        devShellHook = lib.optionalString stdenv.hostPlatform.isLinux ''
          export GIO_EXTRA_MODULES=${pkgs.glib-networking}/lib/gio/modules''${GIO_EXTRA_MODULES:+:$GIO_EXTRA_MODULES}
          export GST_PLUGIN_SYSTEM_PATH_1_0=${lib.makeSearchPathOutput "lib" "lib/gstreamer-1.0" gst}
          export XDG_DATA_DIRS=${pkgs.gsettings-desktop-schemas}/share/gsettings-schemas/${pkgs.gsettings-desktop-schemas.name}:${pkgs.gtk3}/share/gsettings-schemas/${pkgs.gtk3.name}''${XDG_DATA_DIRS:+:$XDG_DATA_DIRS}
        '';

        # TASK-097: the Freenet tools pin (freenet-core release binaries by URL + sha256). Bumping = edit this one file;
        # `npm run ci:e2e` checks `freenet --version` / `fdev --version` against it too.
        freenetPin = builtins.fromJSON (builtins.readFile ./ui/testnet/freenet-tools.json);
        pinAssets = freenetPin.assets.${system} or null;
        # The release tarballs hold one file at the root, mode 0644; the Linux builds are static (musl), no patchelf.
        pinnedTool = tool: version: pkgs.stdenvNoCC.mkDerivation {
          pname = "${tool}-bin";
          inherit version;
          src = pkgs.fetchurl { url = freenetPin.base + pinAssets.${tool}.file; sha256 = pinAssets.${tool}.sha256; };
          sourceRoot = ".";
          dontConfigure = true;
          dontBuild = true;
          dontFixup = true;
          installPhase = "install -Dm755 ${tool} $out/bin/${tool}";
          meta.mainProgram = tool;
        };
        freenetBin = pinnedTool "freenet" freenetPin.version;
        fdevBin = pinnedTool "fdev" freenetPin.fdevVersion;

        # TASK-097: software GL for the e2e shell. A non-NixOS host (the CI runner) has no /run/opengl-driver, so nixpkgs'
        # libglvnd finds no EGL/GLX vendor and WebKitGTK cannot create its display: point it at the pinned mesa (llvmpipe).
        e2eGlHook = ''
          export __EGL_VENDOR_LIBRARY_FILENAMES=${pkgs.mesa}/share/glvnd/egl_vendor.d/50_mesa.json
          export __GLX_VENDOR_LIBRARY_NAME=mesa
          export LIBGL_DRIVERS_PATH=${pkgs.mesa}/lib/dri
          export GBM_BACKENDS_PATH=${pkgs.mesa}/lib/gbm
          export LIBGL_ALWAYS_SOFTWARE=1
          export FONTCONFIG_FILE=${pkgs.makeFontsConf { fontDirectories = [ pkgs.dejavu_fonts ]; }}
        '';

        # TASK-105/102: the testnet fediverse tools (a fedlink bridge and GoToSocial), only where both exist; elsewhere
        # empty, and `testnet.mjs` says the tools are missing and starts the testnet without the fediverse.
        fedlinkBridge = fedlink.packages.${system}.fedlink-bridge or null;
        fedlinkTools = lib.optionals
          (fedlinkBridge != null && lib.meta.availableOn stdenv.hostPlatform pkgs.gotosocial)
          [ fedlinkBridge pkgs.gotosocial ];
      in
      {
        devShells = {
          default = pkgs.mkShell {
            packages = devPackages;
            shellHook = devShellHook;
          };
          # TASK-102: the shell of `nix run .#desktop-testnet` / `-headless` (`RADICA_TESTNET_SHELL` picks another): the
          # default shell plus the testnet fediverse tools, so the runner starts the local bridge + GoToSocial by default.
          # The user's own freenet/fdev from PATH (real-node mode as before), no pinned tools, no software GL: an
          # interactive app on the user's display. Apart from `default` so `nix develop` / `nix run .#desktop` never
          # build fedlink; the first entry builds fedlink-bridge from source (the same derivation as `e2e-fedlink`).
          testnet = pkgs.mkShell {
            packages = devPackages ++ fedlinkTools;
            shellHook = devShellHook;
          };
        } // lib.optionalAttrs (pinAssets != null) {
          # TASK-097: the shell CI and `npm run ci:e2e` run in: the default shell plus the pinned freenet/fdev (ahead of
          # the user's own on PATH) and, on Linux, software GL and fixed fonts so screenshots look the same everywhere.
          # The default shell keeps the user's own freenet (real-node mode, desktop-testnet).
          # TASK-100: plus continuwuity (binary `conduwuit`), the throwaway local Matrix homeserver of the Matrix bridge
          # e2e step (`npm run e2e:matrix`); only where nixpkgs builds it.
          e2e = pkgs.mkShell {
            packages = devPackages ++ [ freenetBin fdevBin ]
              ++ lib.optionals stdenv.hostPlatform.isLinux [ pkgs.mesa pkgs.dejavu_fonts ]
              ++ lib.optionals (lib.meta.availableOn stdenv.hostPlatform pkgs.matrix-continuwuity)
                [ pkgs.matrix-continuwuity ];
            shellHook = devShellHook + lib.optionalString stdenv.hostPlatform.isLinux e2eGlHook;
          };
          # TASK-105: the e2e shell plus a fedlink bridge and GoToSocial, for the testnet fediverse (`testnet.mjs --fedlink`,
          # the best-effort `e2e-fedlink` step: RADICA_E2E_SHELL=e2e-fedlink nix run .#ci-e2e). Apart from `e2e` so the
          # plain e2e run never builds fedlink. Keeps the e2e shell's continuwuity, so a full run here also has `e2e-matrix`.
          e2e-fedlink = pkgs.mkShell {
            packages = devPackages ++ [ freenetBin fdevBin ] ++ fedlinkTools
              ++ lib.optionals stdenv.hostPlatform.isLinux [ pkgs.mesa pkgs.dejavu_fonts ]
              ++ lib.optionals (lib.meta.availableOn stdenv.hostPlatform pkgs.matrix-continuwuity)
                [ pkgs.matrix-continuwuity ];
            shellHook = devShellHook + lib.optionalString stdenv.hostPlatform.isLinux e2eGlHook;
          };
        };

        packages = lib.optionalAttrs (pinAssets != null) {
          freenet-bin = freenetBin;
          fdev-bin = fdevBin;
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
        # TASK-102: runs in devShells.testnet, so the testnet fediverse (local fedlink bridge + GoToSocial) is on by
        # default; `-- --no-fedlink` turns it off, RADICA_TESTNET_SHELL=default skips building the tools.
        # Arguments go to the runner: nix run .#desktop-testnet -- --fresh
        apps.desktop-testnet = {
          type = "app";
          program = toString (pkgs.writeShellScript "radica-desktop-testnet" ''
            exec ${pkgs.nix}/bin/nix develop "''${RADICA_FLAKE:-.}#''${RADICA_TESTNET_SHELL:-testnet}" --command sh -c \
              '[ -d ui/node_modules ] || npm --prefix ui ci; npm run app:testnet -- "$@"' sh "$@"
          '');
        };
        # TASK-093: a second app (instance B, profile .testnet/desktop-b) on the testnet desktop-testnet already runs, to
        # test messages and calls between two users. Starts no node and leaves it running; start desktop-testnet first.
        # Stays in the default shell: attaching starts no bridge, B sees A's through the build.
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
        # TASK-102: in devShells.testnet like desktop-testnet (fediverse on by default; RADICA_TESTNET_SHELL picks another).
        apps.desktop-testnet-headless = {
          type = "app";
          program = toString (pkgs.writeShellScript "radica-desktop-testnet-headless" ''
            exec ${pkgs.nix}/bin/nix develop "''${RADICA_FLAKE:-.}#''${RADICA_TESTNET_SHELL:-testnet}" --command sh -c \
              '[ -d ui/node_modules ] || npm --prefix ui ci; npm run app:testnet-headless -- "$@"' sh "$@"
          '');
        };
        # TASK-097: the CI end-to-end sequence (unit tests, UI build, check-no-testnet, desktop tests, the harness e2e
        # scripts on a fresh testnet, the Matrix bridge e2e of TASK-100) in the e2e shell; the same thing
        # .github/workflows/e2e.yml runs. attester/'s dependencies too: two UI tests and the bridge import attester/src.
        # nix run .#ci-e2e -- --only tools,unit   (--skip id,…, --list)
        # RADICA_E2E_SHELL picks the shell (default e2e; e2e-fedlink adds the testnet fediverse for the e2e-fedlink step).
        apps.ci-e2e = {
          type = "app";
          program = toString (pkgs.writeShellScript "radica-ci-e2e" ''
            exec ${pkgs.nix}/bin/nix develop "''${RADICA_FLAKE:-.}#''${RADICA_E2E_SHELL:-e2e}" --command sh -c \
              '[ -d ui/node_modules ] || npm --prefix ui ci; [ -d attester/node_modules ] || npm --prefix attester ci; npm run ci:e2e -- "$@"' sh "$@"
          '');
        };
      });
}
