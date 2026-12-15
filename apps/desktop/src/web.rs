//! The desktop app: a window around Radica web, served by the local Freenet node, so the desktop does what the web
//! does from one codebase. Before the page can load, the node must run: this finds, installs or starts it with the same
//! code the native app uses ([`DesktopHost`]), showing each step in the window. With `RADICA_WEB_URL` (the local
//! testnet, [`WebTarget`]) it opens that contract instead, in a profile of its own, and only waits for that node.

use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, OnceLock,
};
use std::time::{Duration, Instant};

use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget};
use tao::window::{Window, WindowBuilder, WindowId};
use wry::{NewWindowResponse, PermissionKind, PermissionResponse, WebContext, WebView, WebViewBuilder};

use crate::call;
use crate::host::{DesktopHost, InstallStep, MANUAL_INSTALL_URL, NodeProbe};
use crate::rtc_host::{self, HostAction, Monitor, MonitorMsg, NodeHost, PageRequest, Route};
use crate::target::{self, Step, WebTarget};

/// Which Radica web this run opens: set once from the environment at the start of [`run_with_mode`].
static TARGET: OnceLock<WebTarget> = OnceLock::new();

/// This run's target; the published Radica until [`run_with_mode`] has read the environment (and in tests).
fn web_target() -> &'static WebTarget {
    TARGET.get_or_init(WebTarget::published)
}

const MAX_STORAGE_BYTES: usize = 8 * 1024 * 1024;

/// Radica web built into this binary (`build.rs`), opened when the user asks to go on without a node: chat over the
/// local network still works. Windows serves custom protocols as `https://<name>.localhost`, the others as `<name>://`;
/// either way a secure context, which WebCrypto needs.
mod bundled {
    include!(concat!(env!("OUT_DIR"), "/bundled_ui.rs"));
}
#[cfg(windows)]
const BUNDLED_ORIGIN: &str = "https://radica.localhost/";
#[cfg(not(windows))]
const BUNDLED_ORIGIN: &str = "radica://localhost/";

/// The response for `path` under the `radica` protocol: a bundled file, or 404.
fn bundled_response(path: &str) -> wry::http::Response<std::borrow::Cow<'static, [u8]>> {
    let path = path.trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    let found = bundled::FILES.iter().find(|(p, _)| *p == path);
    let mime = match path.rsplit('.').next().unwrap_or("") {
        "html" => "text/html",
        "js" | "mjs" => "text/javascript",
        "css" => "text/css",
        "json" | "webmanifest" => "application/json",
        "wasm" => "application/wasm",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "mp3" => "audio/mpeg",
        "ogg" => "audio/ogg",
        "wav" => "audio/wav",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    };
    let builder = wry::http::Response::builder();
    match found {
        Some((_, bytes)) => builder.header("Content-Type", mime).body(std::borrow::Cow::Borrowed(*bytes)),
        None => builder.status(404).body(std::borrow::Cow::Borrowed(&[][..])),
    }
    .unwrap()
}

fn is_radica_url(url: &str) -> bool {
    web_target().is_radica_url(url, BUNDLED_ORIGIN)
}

fn is_allowed_nav(url: &str) -> bool {
    web_target().is_allowed_nav(url, BUNDLED_ORIGIN)
}

enum Ui {
    Status(String),
    Failed(String),
    Open,
    Retry,
    Offline,
    VoiceEvent(crate::audio::VoiceEvent),
    Mesh(String),
    /// A call message from the page (`call:` IPC).
    CallPage(String),
    /// A call message from the call window of this id (`cw:` IPC).
    CallWindow(WindowId, String),
    /// An rtc-node message from the page (`rtc:` IPC).
    RtcPage(String),
    /// The built-in rtc-node's start of this generation is done.
    NodeStarted(u64, Result<crate::rtc_node::Node, String>),
    /// The built-in rtc-node is downloading: generation, bytes received, total.
    NodeProgress(u64, u64, Option<u64>),
    /// What the monitor session of this id says.
    Monitor(u64, MonitorMsg),
    /// The host's call engine (`rust` or native libp2p) of this call id and transport.
    Engine(String, call::Transport, crate::call_audio::Event),
    /// The native audio devices, listed off the event loop (TASK-106).
    AudioDevices(crate::call_audio::NativeDeviceList),
    /// [`call::CLOSE_GRACE`] has passed for the releasing window of this call (TASK-103).
    CallCloseDue(String),
    /// What the Spore radio listener of this id says (TASK-116).
    Radio(u64, crate::radio::Event),
    /// Radica's page asks for the storage file as it is now (`storage-read` IPC, TASK-114).
    StorageRead,
}

/// The Spore station being listened to: its id (events of a replaced one are dropped), and the local node's URL its
/// approval page must be on.
struct RadioRun {
    id: u64,
    local_url: Option<String>,
    radio: crate::radio::Radio,
}

/// Starts listening to `request` on the node in use, or tells the page why not.
fn start_radio(
    host: &NodeHost,
    request: crate::radio::Request,
    proxy: &EventLoopProxy<Ui>,
    id: u64,
    webview: &WebView,
) -> Option<RadioRun> {
    let Some(access) = host.access(rtc_host::Client::Native) else {
        post_radio_error(webview, "rtc-node is not running");
        return None;
    };
    let local_url = access.local.then(|| access.url.clone());
    let proxy = proxy.clone();
    let radio = crate::radio::listen(access, request, move |e| {
        let _ = proxy.send_event(Ui::Radio(id, e));
    });
    Some(RadioRun {
        id,
        local_url,
        radio,
    })
}

fn post_radio_error(webview: &WebView, why: &str) {
    if let Some(msg) = rtc_host::radio_json(&crate::radio::Event::Error(why.into())) {
        post_rtc_to_page(webview, &msg);
    }
}

/// Where the built-in rtc-node lives: its binary, and its state (identity, logs) for this app mode.
#[derive(Debug, PartialEq, Eq)]
struct NodeDirs {
    bin: PathBuf,
    state: PathBuf,
}

/// Everything the app keeps on disk for one mode and target. On a testnet each name carries the target's suffix and
/// sits under its [`data_root`](WebTarget::data_root), so it never shares a profile with the real Radica; the rtc-node
/// binary stays in the app's data folder, shared.
#[derive(Debug, PartialEq, Eq)]
struct ProfilePaths {
    /// The main window's webview profile (the web app's identity and keys).
    webview: Option<PathBuf>,
    /// The call window's webview profile.
    call: Option<PathBuf>,
    /// The native storage bridge's blob.
    storage: Option<PathBuf>,
    /// Local rtc-nodes' grants (`rtc_host::GrantStore`).
    grants: Option<PathBuf>,
    /// The built-in rtc-node's binary and state.
    node: Option<NodeDirs>,
}

/// [`ProfilePaths`] for `mode` and `target`, with the app's data folder `data` (none if the platform has none).
fn profile_paths(mode: AppMode, target: &WebTarget, data: Option<&Path>) -> ProfilePaths {
    let root = target.data_root(data);
    let suffix = target.suffix();
    let webview = format!("{}{suffix}", mode.webview_dir_name());
    let under = |name: String| root.as_ref().map(|r| r.join(name));
    ProfilePaths {
        call: under(format!("{webview}-call")),
        storage: under(format!("storage{suffix}.json")),
        grants: under(format!("rtc-node-grants{suffix}.json")),
        node: data.zip(root.as_ref()).map(|(d, r)| NodeDirs {
            bin: d.join("rtc-node"),
            state: r.join(format!("{webview}-p2p")),
        }),
        webview: under(webview),
    }
}

/// The app's data folder, where the profile lives unless a testnet says otherwise.
fn app_data_dir() -> Option<PathBuf> {
    directories::ProjectDirs::from("", "Freenet", "Radica").map(|d| d.data_local_dir().to_path_buf())
}

/// The built-in rtc-node, downloaded and started off the event loop. A result nobody wants any more is dropped by
/// `NodeHost::started`, which kills the process.
fn spawn_builtin(proxy: EventLoopProxy<Ui>, generation: u64, args: Vec<String>, dirs: Option<&NodeDirs>) {
    let dirs = dirs.map(|d| (d.bin.clone(), d.state.clone()));
    std::thread::spawn(move || {
        let result = match dirs {
            Some((bin, state)) => crate::rtc_node::start(&bin, &state, args, &mut |received, total| {
                let _ = proxy.send_event(Ui::NodeProgress(generation, received, total));
            }),
            None => Err("no data folder for rtc-node".to_string()),
        };
        let _ = proxy.send_event(Ui::NodeStarted(generation, result));
    });
}

/// The call engines running in the host, which hold the microphone: the `rust` backend's (the WebRTC leg) and native
/// libp2p's. A dual caller (TASK-095) has both until the answer chooses; each drops on its own.
#[derive(Default)]
struct HostEngines {
    rtc: Option<crate::call_rtc::Engine>,
    libp2p: Option<crate::call_libp2p::Engine>,
}

impl HostEngines {
    fn set_muted(&self, on: bool) {
        if let Some(e) = &self.rtc {
            e.set_muted(on);
        }
        if let Some(e) = &self.libp2p {
            e.set_muted(on);
        }
    }

    /// TASK-106: the audio devices to use, switched in a running engine or kept for a deferred one's open.
    fn set_devices(&self, choice: &crate::call_audio::AudioChoice) {
        if let Some(e) = &self.rtc {
            e.set_devices(choice.clone());
        }
        if let Some(e) = &self.libp2p {
            e.set_devices(choice.clone());
        }
    }

    /// Stop the engine of `transport`, or both.
    fn stop(&mut self, transport: Option<call::Transport>) {
        if transport != Some(call::Transport::Libp2p) {
            self.rtc = None;
        }
        if transport != Some(call::Transport::Webrtc) {
            self.libp2p = None;
        }
    }
}

/// List the native audio devices on a thread of its own: on ALSA, listing opens every PCM, which may take a while.
fn spawn_list_audio(proxy: EventLoopProxy<Ui>) {
    std::thread::spawn(move || {
        let _ = proxy.send_event(Ui::AudioDevices(crate::call_audio::list_devices()));
    });
}

/// A releasing call window (TASK-103) gets [`call::CLOSE_GRACE`] to say `released`; then the relay hears it is due.
fn spawn_close_due(proxy: EventLoopProxy<Ui>, call: String) {
    std::thread::spawn(move || {
        std::thread::sleep(call::CLOSE_GRACE);
        let _ = proxy.send_event(Ui::CallCloseDue(call));
    });
}

/// Carry out what the rtc-node host asks for.
fn perform_host(
    actions: Vec<HostAction>,
    proxy: &EventLoopProxy<Ui>,
    monitor: &mut Option<Monitor>,
    dirs: Option<&NodeDirs>,
    webview: &WebView,
) {
    for action in actions {
        match action {
            HostAction::StartBuiltin { generation, args } => {
                spawn_builtin(proxy.clone(), generation, args, dirs)
            }
            HostAction::StartMonitor {
                id,
                access,
                admin,
                interactive,
            } => {
                let proxy = std::sync::Mutex::new(proxy.clone());
                *monitor = Some(Monitor::start(access, admin, interactive, move |msg| {
                    if let Ok(p) = proxy.lock() {
                        let _ = p.send_event(Ui::Monitor(id, msg));
                    }
                }));
            }
            HostAction::StopMonitor => *monitor = None,
            HostAction::OpenApproval(ui) => launch_externally(&ui),
            HostAction::ToPage(msg) => post_rtc_to_page(webview, &msg),
        }
    }
}

/// Hand an rtc-node message (contract 3) to the page, only while the main window shows Radica.
fn post_rtc_to_page(webview: &WebView, msg: &serde_json::Value) {
    if webview.url().is_ok_and(|u| is_radica_url(&u)) {
        let d = serde_json::json!({ "type": "radica_rtc", "msg": msg });
        let _ = webview.evaluate_script(&post_to_frames(&d.to_string()));
    }
}

/// The second window, for a call's camera, microphone and controls. Fields drop in order: the webview first.
struct CallWindow {
    webview: WebView,
    window: Window,
}

/// The call window may use the microphone and camera and play the other side; nothing else.
fn call_permission(kind: PermissionKind) -> PermissionResponse {
    match kind {
        PermissionKind::Camera | PermissionKind::Microphone | PermissionKind::Autoplay => {
            PermissionResponse::Allow
        }
        _ => PermissionResponse::Deny,
    }
}

/// Harness mode (`WebTarget::mock_capture`, TASK-093): WebKitGTK's mock camera and microphone replace the real ones in
/// this webview, so `getUserMedia`/`enumerateDevices` never reach a real device. Read back, so a WebKit that ignores
/// the setting stops the harness run rather than falling back to the real devices.
#[cfg(any(target_os = "linux", target_os = "dragonfly", target_os = "freebsd", target_os = "openbsd", target_os = "netbsd"))]
fn use_mock_capture(webview: &WebView) -> Result<(), String> {
    use webkit2gtk::{SettingsExt, WebViewExt};
    use wry::WebViewExtUnix;
    let settings = WebViewExt::settings(&webview.webview()).ok_or("the webview has no settings")?;
    settings.set_enable_mock_capture_devices(true);
    if settings.enables_mock_capture_devices() {
        Ok(())
    } else {
        Err("WebKit did not turn on its mock capture devices".into())
    }
}

#[cfg(not(any(target_os = "linux", target_os = "dragonfly", target_os = "freebsd", target_os = "openbsd", target_os = "netbsd")))]
fn use_mock_capture(_webview: &WebView) -> Result<(), String> {
    Err("mock capture devices exist on WebKitGTK only".into())
}

/// [`use_mock_capture`] when this run is the harness's; nothing otherwise.
fn harness_media(webview: &WebView) -> Result<(), String> {
    if web_target().mock_capture() {
        use_mock_capture(webview).map_err(|e| format!("Radica (harness): {e}"))?;
    }
    Ok(())
}

/// A window on the bundled `call.html` and nowhere else, without `__radicaNative`: it only speaks `cw:` messages.
fn open_call_window(
    target: &EventLoopWindowTarget<Ui>,
    context: &mut WebContext,
    proxy: EventLoopProxy<Ui>,
    title: &str,
) -> Result<CallWindow, String> {
    let window = with_icon(
        WindowBuilder::new()
            .with_title(format!("{title} call"))
            .with_inner_size(tao::dpi::LogicalSize::new(480.0, 640.0)),
    )
    .build(target)
    .map_err(|e| e.to_string())?;
    let id = window.id();
    let url = format!("{BUNDLED_ORIGIN}call.html");
    let only = url.clone();
    // WebKitGTK registers a protocol once per context, and refuses the second call window otherwise
    let registered = context.is_custom_protocol_registered("radica");
    let mut builder = WebViewBuilder::new_with_web_context(context).with_url(url);
    if !registered {
        builder = builder.with_custom_protocol("radica".into(), |_, req| {
            bundled_response(req.uri().path())
        });
    }
    let builder = builder
        .with_navigation_handler(move |url| url == only)
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_permission_handler(call_permission)
        .with_ipc_handler(move |req| {
            if req.uri().to_string().starts_with(BUNDLED_ORIGIN)
                && let Some(json) = req.body().strip_prefix("cw:")
                && json.len() <= call::MAX_MESSAGE_BYTES
            {
                let _ = proxy.send_event(Ui::CallWindow(id, json.to_string()));
            }
        });
    #[cfg(target_os = "windows")]
    let builder = {
        use wry::WebViewBuilderExtWindows;
        builder.with_https_scheme(true)
    };
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    let webview = builder.build(&window).map_err(|e| e.to_string())?;
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let webview = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        builder
            .build_gtk(window.default_vbox().ok_or("no window box")?)
            .map_err(|e| e.to_string())?
    };
    harness_media(&webview)?;
    Ok(CallWindow { webview, window })
}

/// Hand a call message to the page, only while the main window shows Radica.
fn post_call_to_page(webview: &WebView, msg: &serde_json::Value) {
    if webview.url().is_ok_and(|u| is_radica_url(&u)) {
        let d = serde_json::json!({ "type": "radica_call", "msg": msg });
        let _ = webview.evaluate_script(&post_to_frames(&d.to_string()));
    }
}

const LOADING: &str = r#"<!doctype html><meta charset="utf-8"><title>Radica</title>
<style>
:root{color-scheme:light dark;--bg:#f6f3ea;--fg:#2b2a26;--muted:#77736a;--accent:#3d6b2a}
@media (prefers-color-scheme:dark){:root{--bg:#141310;--fg:#ecead8;--muted:#9a978a;--accent:#7fae5c}}
body{margin:0;height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:15px system-ui,sans-serif}
main{text-align:center;max-width:28rem;padding:16px}
h1{font:600 28px Georgia,serif;margin:0 0 12px}
p{color:var(--muted);margin:0 0 16px;white-space:pre-wrap}
button{display:none;border:0;border-radius:999px;padding:8px 20px;background:var(--accent);color:#fff;font:inherit;cursor:pointer}
.failed button{display:inline-block}.failed p{color:var(--fg)}
button.off{display:inline-block;background:none;color:var(--muted);margin-top:8px}
</style>
<main><h1>Radica</h1><p id="s">Looking for your Freenet node…</p>
<button onclick="window.ipc.postMessage('retry')">Try again</button><br>OFFLINE_BUTTON</main>
<script>
function setStatus(t,failed){document.getElementById('s').textContent=t;document.body.className=failed?'failed':''}
</script>"#;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AppMode {
    Full,
    Messenger,
}

impl AppMode {
    pub const fn title(self) -> &'static str {
        match self {
            AppMode::Full => "Radica",
            AppMode::Messenger => "Radica Messenger",
        }
    }

    pub const fn js_mode(self) -> &'static str {
        match self {
            AppMode::Full => "full",
            AppMode::Messenger => "messenger",
        }
    }

    pub const fn webview_dir_name(self) -> &'static str {
        match self {
            AppMode::Full => "webview",
            AppMode::Messenger => "webview-messenger",
        }
    }

    pub fn window_size(self) -> tao::dpi::LogicalSize<f64> {
        match self {
            AppMode::Full => tao::dpi::LogicalSize::new(1280.0, 860.0),
            AppMode::Messenger => tao::dpi::LogicalSize::new(1080.0, 780.0),
        }
    }
}

/// The loading page's first line, and what it says again on "Try again".
fn looking_text(target: &WebTarget) -> String {
    if target.testnet {
        format!("Looking for the testnet node at {}…", target.host_port)
    } else {
        "Looking for your Freenet node…".to_string()
    }
}

/// The page shown while the node comes up. A testnet has no offline mode: the bundled web is the real network's.
fn loading_html(mode: AppMode, target: &WebTarget) -> String {
    let offline = if bundled::FILES.is_empty() || target.testnet {
        ""
    } else {
        r#"<button class="off" onclick="window.ipc.postMessage('offline')">Open without Freenet (chat with people on this Wi-Fi only)</button>"#
    };
    LOADING
        .replace("Looking for your Freenet node…", &looking_text(target))
        .replace("Radica", &target.title(mode.title()))
        .replace("OFFLINE_BUTTON", offline)
}

/// The web opens profiles, docs and other Freenet apps with `window.open`, and navigates itself away when that returns
/// null. Here they go to the system browser, and the page gets a stand-in window so it stays where it is.
const OPEN_IN_BROWSER: &str = r#"window.open = function (url) {
  try {
    var m = "open:" + new URL(url, location.href).href;
    if (window === window.top && window.ipc) {
      window.ipc.postMessage(m);
    } else {
      window.parent.postMessage({ __radica_ipc__: true, msg: m }, "*");
    }
  } catch (e) {}
  return { closed: false, opener: null, focus() {}, close() {} };
};"#;

/// Radica runs in a sandboxed iframe the node's shell serves (no `allow-same-origin`): `window.localStorage` throws
/// there, and `storage.ts`'s fallback (`window.name` + URL hash) is lost whenever this window is closed and
/// reopened. `window.__radicaNative` gives it a real, file-backed alternative that survives that; `initial` is
/// read from disk once at startup and seeded here since the init script runs before the page's own JS does.
/// The script cannot change after the build, so a later document gets that launch copy from `getAll()` until its
/// `loadAll()` has fetched the file as it is now (TASK-114: `storage-read` IPC, answered through the top document's
/// `__radicaStorageReply` to the windows that asked); a `setAll` before the answer wins over it (`wrote`).
fn native_storage_script(initial_blob: &str, mode: AppMode, target: &WebTarget) -> String {
    let calls = capabilities_json();
    let regex = target.storage_regex();
    // A second app on one testnet (TASK-093): the page picks its own identity delegate instance from this
    // (`testnetConfig.ts` `testnetInstance`). Only in override mode, and absent otherwise, not empty.
    let instance = match (&target.instance, target.testnet) {
        (Some(i), true) => format!(
            ",\n    testnetInstance: {}",
            serde_json::to_string(i).unwrap_or_else(|_| "null".to_string())
        ),
        _ => String::new(),
    };
    format!(
        r#"(function() {{
  if (!/{regex}/.test(String(location.href || ""))) return;
  function sendIpc(msg) {{
    try {{
      if (window === window.top && window.ipc) {{
        window.ipc.postMessage(String(msg));
        return;
      }}
    }} catch (e) {{}}
    try {{
      window.parent.postMessage({{ __radica_ipc__: true, msg: String(msg) }}, "*");
    }} catch (e) {{}}
  }}
  // TASK-114: `storage-read` is answered with the whole store, secrets included, so only Radica's own windows may ask
  // and receive: a direct <iframe> of this top document whose `src` passes the guard, or this top document itself
  function radicaSrc(f) {{
    return /{regex}/.test(String((f && f.src) || ""));
  }}
  function frameOf(w) {{
    var fs = document.getElementsByTagName("iframe");
    for (var i = 0; i < fs.length; i++) {{
      if (fs[i].contentWindow === w) return fs[i];
    }}
    return null;
  }}
  var storageWaiters = [];
  if (window === window.top && !window.__radicaIpcRelay) {{
    window.__radicaIpcRelay = true;
    window.addEventListener("message", function(ev) {{
      var d = ev && ev.data;
      if (!d || d.__radica_ipc__ !== true || typeof d.msg !== "string") return;
      var frame = frameOf(ev.source);
      if (!frame) return;
      if (d.msg === "storage-read") {{
        if (!radicaSrc(frame)) return;
        storageWaiters.push(ev.source);
      }}
      try {{
        if (window.ipc) window.ipc.postMessage(d.msg);
      }} catch (e) {{}}
    }});
    Object.defineProperty(window, "__radicaStorageReply", {{
      value: function(json) {{
        var ws = storageWaiters;
        storageWaiters = [];
        var reply = {{ __radica_storage__: true, json: typeof json === "string" ? json : null }};
        for (var i = 0; i < ws.length; i++) {{
          var w = ws[i];
          if (w !== window && !radicaSrc(frameOf(w))) continue;
          try {{
            w.postMessage(reply, "*");
          }} catch (e) {{}}
        }}
      }},
      writable: false,
      configurable: false,
      enumerable: false
    }});
  }}
  var initial = {};
  var wrote = false, loading = null;
  // resolves true once getAll() returns the host's current file, false when the launch copy stays (no timeout here:
  // the page owns it). Memoised: one request per document.
  function loadAll() {{
    if (loading) return loading;
    loading = new Promise(function(resolve) {{
      var isTop = window === window.top;
      var from = isTop ? window : window.parent;
      function onReply(ev) {{
        var d = ev && ev.data;
        if (!d || d.__radica_storage__ !== true || ev.source !== from) return;
        window.removeEventListener("message", onReply);
        if (typeof d.json === "string") {{
          if (!wrote) initial = d.json;
          resolve(true);
        }} else {{
          resolve(false);
        }}
      }}
      window.addEventListener("message", onReply);
      if (!isTop) {{
        sendIpc("storage-read");
        return;
      }}
      try {{
        if (window.__radicaIpcRelay && window.ipc) {{
          storageWaiters.push(window);
          window.ipc.postMessage("storage-read");
          return;
        }}
      }} catch (e) {{}}
      window.removeEventListener("message", onReply);
      resolve(false);
    }});
    return loading;
  }}
  window.__radicaNative = {{
    getAppMode: function() {{ return {}; }},
    getAppVersion: function() {{ return {}; }},
    openExternal: function(url) {{
      try {{ sendIpc("open:" + new URL(url, location.href).href); }} catch (e) {{}}
    }},
    getAll: function() {{ return initial; }},
    loadAll: loadAll,
    setAll: function(json) {{
      initial = json;
      wrote = true;
      sendIpc("storage:" + json);
    }},
    canRecordVoice: function() {{ return true; }},
    startVoiceRec: function(maxSec) {{
      sendIpc("voice:start:" + Math.max(1, Math.min(60, Math.round(Number(maxSec) || 10))));
    }},
    stopVoiceRec: function() {{
      sendIpc("voice:stop");
    }},
    cancelVoiceRec: function() {{
      sendIpc("voice:cancel");
    }},
    meshSend: function(json) {{
      sendIpc("mesh:" + String(json));
    }},
    callCapabilities: function() {{ return {}; }},
    call: function(json) {{
      sendIpc("call:" + String(json));
    }},
    rtc: function(json) {{
      sendIpc("rtc:" + String(json));
    }}{instance}
  }};
}})();"#,
        serde_json::to_string(initial_blob).unwrap_or_else(|_| "\"\"".to_string()),
        serde_json::to_string(mode.js_mode()).unwrap_or_else(|_| "\"full\"".to_string()),
        serde_json::to_string(env!("CARGO_PKG_VERSION")).unwrap_or_else(|_| "\"\"".to_string()),
        serde_json::to_string(&calls).unwrap_or_else(|_| "\"\"".to_string())
    )
}

fn call_backends() -> &'static [&'static str] {
    call::backends(bundled::FILES.iter().any(|(p, _)| *p == "call.html"))
}

/// What `__radicaNative.callCapabilities()` tells the page (contract 1).
fn capabilities_json() -> String {
    serde_json::json!({
        "v": 1,
        "backends": call_backends(),
        "audioOnly": call::audio_only(),
        // TASK-096: of those, the backends whose video the call window carries when its verdict says yes (new pages
        // only; old ones read `audioOnly` alone and stay voice)
        "videoInWindow": call::video_in_window(),
        "rtcNode": has_rtc_node(),
        // TASK-095: this host and its call window take `open.also`, `open.enable`, `drop`, `peer_setup` and
        // `answer.transport`
        "dual": true,
        // TASK-106: `open.devices`, `op: "setup"` (the device setup window), the window's Devices menu
        "devices": true,
        // TASK-116: `op: "radio"` / `radio_alive` / `radio_stop`, `ev: "radio"` / `radio_audio`
        "radio": has_rtc_node(),
    })
    .to_string()
}

/// The IPC body a page sends to get the storage file as it is now (TASK-114). It must never start with `storage:`:
/// every host version writes a body with that prefix to disk.
const STORAGE_READ: &str = "storage-read";

/// What a storage IPC message asks the host for.
#[derive(Debug, PartialEq, Eq)]
enum StorageIpc<'a> {
    /// Replace the storage file with this blob (`storage:` + JSON).
    Write(&'a str),
    /// Answer with the file's current content ([`STORAGE_READ`]).
    Read,
}

/// A storage IPC message, if Radica's page sent it (and a blob to write is small enough). [`STORAGE_READ`] is matched
/// first and is never a write.
fn storage_ipc<'a>(origin: &str, body: &'a str) -> Option<StorageIpc<'a>> {
    if !is_radica_url(origin) {
        return None;
    }
    if body == STORAGE_READ {
        return Some(StorageIpc::Read);
    }
    let json = body.strip_prefix("storage:")?;
    (json.len() <= MAX_STORAGE_BYTES).then_some(StorageIpc::Write(json))
}

/// The storage file read now: its content, `""` when there is no path or no file yet (as the launch read), `None` on
/// any other error (logged without content: the page then keeps its launch copy).
fn read_storage_now(path: Option<&Path>) -> Option<String> {
    let Some(path) = path else { return Some(String::new()) };
    match std::fs::read_to_string(path) {
        Ok(s) => Some(s),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some(String::new()),
        Err(e) => {
            eprintln!("Radica: cannot read the storage file for the page: {e}");
            None
        }
    }
}

/// `s` as a JavaScript string literal: JSON, plus `<`, U+2028 and U+2029 escaped so it is safe in any script context.
fn js_string_literal(s: &str) -> String {
    serde_json::to_string(s)
        .unwrap_or_else(|_| "\"\"".to_string())
        .replace('<', "\\u003c")
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029")
}

/// The top document's answer to a `storage-read`: hands `blob` (or `null`, keep the launch copy) to the guarded
/// `__radicaStorageReply` of [`native_storage_script`], which posts it only to the windows that asked. Never through
/// [`post_to_frames`]: the blob holds the keys.
fn storage_reply_script(blob: Option<&str>) -> String {
    let arg = blob.map_or_else(|| "null".to_string(), js_string_literal);
    format!("window.__radicaStorageReply&&window.__radicaStorageReply({arg});")
}

/// An `rtc:` IPC message's JSON, if Radica's page sent it and it is small enough.
fn rtc_ipc<'a>(origin: &str, body: &'a str) -> Option<&'a str> {
    let msg = body.strip_prefix("rtc:")?;
    (is_radica_url(origin) && msg.len() <= rtc_host::MAX_RTC_MESSAGE_BYTES).then_some(msg)
}

/// The page may drive rtc-node through the host (`rtc:` IPC): an rtc-node build exists here and calls are bundled.
fn has_rtc_node() -> bool {
    call_backends().contains(&"libp2p")
}

/// Script that posts the JSON value `payload` to the window and each of its frames (Radica runs in the node's iframe).
fn post_to_frames(payload: &str) -> String {
    format!(
        "(function(d){{try{{window.postMessage(d,'*');var fs=document.getElementsByTagName('iframe');for(var i=0;i<fs.length;i++){{try{{fs[i].contentWindow.postMessage(d,'*');}}catch(e){{}}}}}}catch(e){{}}}})({payload});"
    )
}

fn write_storage_atomic(path: &std::path::Path, json: &str) -> std::io::Result<()> {
    rtc_host::write_private(path, json.as_bytes())
}

/// Only web pages, and the one app-handler link Radica itself renders (Spore Radio's hand-off to the Spore desktop
/// app), go to the system: anything else the page asks for (`file:`, an arbitrary app-handler URL) is refused.
fn is_safe_external_url(url: &str) -> bool {
    !url.chars().any(|c| c.is_control())
        && (url.starts_with("https://") || url.starts_with("http://") || url.starts_with("spore:radio:"))
}

fn open_external(url: &str) {
    if is_safe_external_url(url) {
        launch_externally(url);
    }
}

/// Hand `url` to the OS: the system browser for `http(s)`, or whatever app registered the scheme otherwise.
fn launch_externally(url: &str) {
    use std::process::Command;
    #[cfg(target_os = "windows")]
    {
        let sys_root = std::env::var_os("SystemRoot")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| std::path::PathBuf::from(r"C:\Windows"));
        let rundll32 = sys_root.join("System32").join("rundll32.exe");
        let _ = Command::new(rundll32)
            .args(["url.dll,FileProtocolHandler", url])
            .spawn();
    }
    #[cfg(target_os = "macos")]
    let _ = Command::new("open").arg(url).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let _ = Command::new("xdg-open").arg(url).spawn();
}

fn step_text(step: &InstallStep) -> String {
    match step {
        InstallStep::FindingRelease => "Finding the latest Freenet…".into(),
        InstallStep::Downloading {
            received,
            total: Some(t),
        } if *t > 0 => format!("Downloading Freenet… {}%", received * 100 / t),
        InstallStep::Downloading { received, .. } => {
            format!("Downloading Freenet… {} MB", received / 1_000_000)
        }
        InstallStep::Verifying => "Checking the download…".into(),
        InstallStep::Installing => "Installing Freenet…".into(),
        InstallStep::WaitingForInstaller => "Finish the Freenet installer to continue…".into(),
    }
}

/// The longest Freenet may take to answer once started: a first start sets up its data and joins the network.
const ANSWER_DEADLINE: Duration = Duration::from_secs(180);

/// Get a node running: install it if missing, start it if stopped, then wait for it to answer, counting the seconds.
fn bring_up(host: &DesktopHost, tell: &dyn Fn(Ui)) -> Result<(), String> {
    let mut started: Option<Instant> = None;
    loop {
        match host.probe() {
            NodeProbe::Running { .. } => return Ok(()),
            NodeProbe::Outdated { running, minimum } => {
                return Err(target::outdated_message(running.as_deref(), &minimum));
            }
            NodeProbe::NotInstalled if !host.can_install() => {
                return Err(format!(
                    "Freenet is not installed. Install it from {MANUAL_INSTALL_URL} and try again."
                ));
            }
            NodeProbe::NotInstalled => {
                host.install(&mut |s| tell(Ui::Status(step_text(&s))))?;
            }
            NodeProbe::InstalledNotRunning => match started {
                None => {
                    // `freenet service start` can take a while (on Windows it launches Freenet's wrapper)
                    let t0 = Instant::now();
                    std::thread::scope(|s| {
                        let start = s.spawn(|| host.start());
                        while !start.is_finished() {
                            tell(Ui::Status(format!(
                                "Starting Freenet… {} s",
                                t0.elapsed().as_secs()
                            )));
                            std::thread::sleep(Duration::from_secs(1));
                        }
                        start
                            .join()
                            .unwrap_or_else(|_| Err("starting Freenet crashed".into()))
                    })?;
                    started = Some(Instant::now());
                }
                Some(t) if t.elapsed() > ANSWER_DEADLINE => return Err(not_answering()),
                Some(t) => {
                    tell(Ui::Status(format!(
                        "Freenet is starting, waiting for it to answer… {} s",
                        t.elapsed().as_secs()
                    )));
                    std::thread::sleep(Duration::from_secs(1));
                }
            },
        }
    }
}

fn not_answering() -> String {
    let check = if cfg!(windows) {
        "Check that Freenet's icon is in the system tray (if not, open Freenet from the Start menu)"
    } else if cfg!(target_os = "macos") {
        "Check that Freenet's icon is in the menu bar (if not, open Freenet from Applications)"
    } else {
        "Check it with `freenet service status`, or restart it with `freenet service restart`"
    };
    format!(
        "Freenet was started but has not answered for {} minutes. {check}, then try again.",
        ANSWER_DEADLINE.as_secs() / 60
    )
}

/// Wait for a node the app does not manage (the testnet's): it never installs or starts anything, only probes once a
/// second until the node answers or [`target::UNMANAGED_DEADLINE`] has passed.
fn bring_up_unmanaged(host: &DesktopHost, target: &WebTarget, tell: &dyn Fn(Ui)) -> Result<(), String> {
    let t0 = Instant::now();
    loop {
        match target.unmanaged_step(&host.probe(), t0.elapsed()) {
            Step::Open => return Ok(()),
            Step::Fail(e) => return Err(e),
            Step::Wait => {
                tell(Ui::Status(format!(
                    "Waiting for the testnet node at {}… {} s",
                    target.host_port,
                    t0.elapsed().as_secs()
                )));
                std::thread::sleep(Duration::from_secs(1));
            }
        }
    }
}

fn spawn_bring_up(proxy: EventLoopProxy<Ui>, target: &'static WebTarget) {
    std::thread::spawn(move || {
        let tell = |u: Ui| {
            let _ = proxy.send_event(u);
        };
        let result = if target.testnet {
            bring_up_unmanaged(&DesktopHost::at(&target.version_url()), target, &tell)
        } else {
            bring_up(&DesktopHost::new(), &tell)
        };
        tell(match result {
            Ok(()) => Ui::Open,
            Err(e) => Ui::Failed(e),
        });
    });
}

/// Radica's icon on the window and the taskbar. Windows reads it from radica.exe (build.rs puts it there, at every
/// size); Linux gets the 64 px pixels; a macOS app takes its icon from its bundle.
#[cfg(windows)]
fn with_icon(builder: WindowBuilder) -> WindowBuilder {
    use tao::platform::windows::{IconExtWindows, WindowBuilderExtWindows};
    use tao::window::Icon;
    // without the icon the app still opens: a missing resource must not stop it
    let icon = |px: u32| Icon::from_resource(1, Some(tao::dpi::PhysicalSize::new(px, px))).ok();
    builder
        .with_window_icon(icon(32))
        .with_taskbar_icon(icon(256))
}
#[cfg(target_os = "macos")]
fn with_icon(builder: WindowBuilder) -> WindowBuilder {
    builder
}
#[cfg(not(any(windows, target_os = "macos")))]
fn with_icon(builder: WindowBuilder) -> WindowBuilder {
    let pixels = include_bytes!("../assets/icon-64.rgba").to_vec();
    builder.with_window_icon(tao::window::Icon::from_rgba(pixels, 64, 64).ok())
}

pub fn run() -> wry::Result<()> {
    run_with_mode(AppMode::Full)
}

/// Read `RADICA_WEB_URL` and its companions once; a malformed value stops the app (exit 2) rather than opening the
/// real network's Radica in its place.
fn init_target() -> &'static WebTarget {
    match WebTarget::from_env() {
        Ok(t) => TARGET.get_or_init(|| t),
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(2);
        }
    }
}

pub fn run_with_mode(mode: AppMode) -> wry::Result<()> {
    let web = init_target();
    let title = web.title(mode.title());
    let paths = profile_paths(mode, web, app_data_dir().as_deref());
    let event_loop = EventLoopBuilder::<Ui>::with_user_event().build();
    let window = with_icon(
        WindowBuilder::new()
            .with_title(&title)
            .with_inner_size(mode.window_size()),
    )
    .build(&event_loop)
    .map_err(|e| wry::Error::Io(std::io::Error::other(e)))?;
    // The web app keeps identity and keys in its storage: a fixed folder keeps them across runs.
    let mut context = WebContext::new(paths.webview.clone());
    let mut call_context = WebContext::new(paths.call.clone());
    let call_proxy = event_loop.create_proxy();
    let rtc_proxy = event_loop.create_proxy();
    let retry = event_loop.create_proxy();
    let offline_proxy = event_loop.create_proxy();
    let voice_proxy = event_loop.create_proxy();
    let voice_ctrl = Arc::new(crate::audio::NativeVoiceController::new());
    let voice_ctrl_ipc = Arc::clone(&voice_ctrl);
    let voice_ctrl_close = Arc::clone(&voice_ctrl);
    let radica_opened = Arc::new(AtomicBool::new(false));
    let radica_opened_ipc = Arc::clone(&radica_opened);
    let storage_path = paths.storage.clone();
    // TASK-114: the event loop answers `storage-read` from the file as it is then
    let storage_read_path = paths.storage.clone();
    let storage_proxy = event_loop.create_proxy();
    let mesh_proxy = event_loop.create_proxy();
    // a testnet stays off the LAN: without a mesh, `meshSend` is a no-op, as when the port can't be bound
    let mesh = if web.lan_mesh() {
        crate::mesh::Mesh::start(move |packet| {
            let _ = mesh_proxy.send_event(Ui::Mesh(packet));
        })
    } else {
        None
    };
    let initial_storage_blob = storage_path.as_ref().and_then(|p| std::fs::read_to_string(p).ok()).unwrap_or_default();
    let builder = WebViewBuilder::new_with_web_context(&mut context)
        .with_html(loading_html(mode, web))
        .with_initialization_script_for_main_only(OPEN_IN_BROWSER, false)
        .with_initialization_script_for_main_only(native_storage_script(&initial_storage_blob, mode, web), false)
        .with_custom_protocol("radica".into(), |_, req| bundled_response(req.uri().path()))
        .with_navigation_handler(|url| {
            if is_allowed_nav(&url) {
                true
            } else {
                open_external(&url);
                false
            }
        })
        .with_ipc_handler(move |req| {
            let origin_uri = req.uri().to_string();
            match req.body().strip_prefix("open:") {
                Some(url) => {
                    if is_radica_url(&origin_uri) {
                        open_external(url);
                    }
                }
                None if req.body() == "offline" => {
                    if !radica_opened_ipc.load(Ordering::Relaxed) && !web.testnet {
                        let _ = offline_proxy.send_event(Ui::Offline);
                    }
                }
                None if req.body() == "retry" => {
                    if !radica_opened_ipc.load(Ordering::Relaxed) {
                        let _ = retry.send_event(Ui::Retry);
                    }
                }
                None if req.body() == STORAGE_READ || req.body().starts_with("storage:") => {
                    match storage_ipc(&origin_uri, req.body()) {
                        Some(StorageIpc::Read) => {
                            let _ = storage_proxy.send_event(Ui::StorageRead);
                        }
                        Some(StorageIpc::Write(json)) => {
                            if let Some(p) = &storage_path {
                                let _ = write_storage_atomic(p, json);
                            }
                        }
                        None => {}
                    }
                }
                None => {
                    if let Some(packet) = req.body().strip_prefix("mesh:") {
                        if is_radica_url(&origin_uri)
                            && let Some(m) = &mesh
                        {
                            m.send(packet);
                        }
                    } else if let Some(msg) = req.body().strip_prefix("call:") {
                        if is_radica_url(&origin_uri) && msg.len() <= call::MAX_MESSAGE_BYTES {
                            let _ = call_proxy.send_event(Ui::CallPage(msg.to_string()));
                        }
                    } else if req.body().starts_with("rtc:") {
                        if let Some(msg) = rtc_ipc(&origin_uri, req.body()) {
                            let _ = rtc_proxy.send_event(Ui::RtcPage(msg.to_string()));
                        }
                    } else if req.body() == "voice:stop" {
                        if is_radica_url(&origin_uri) {
                            voice_ctrl_ipc.stop();
                        }
                    } else if req.body() == "voice:cancel" {
                        if is_radica_url(&origin_uri) {
                            voice_ctrl_ipc.cancel();
                        }
                    } else if let Some(sec_str) = req.body().strip_prefix("voice:start:")
                        && is_radica_url(&origin_uri)
                    {
                        let max_sec = sec_str.trim().parse::<u32>().unwrap_or(10).clamp(1, 60);
                        let vp = voice_proxy.clone();
                        voice_ctrl_ipc.start(max_sec, move |ev| {
                            let _ = vp.send_event(Ui::VoiceEvent(ev));
                        });
                    }
                }
            }
        })
        // `target="_blank"` links: the system browser too.
        .with_new_window_req_handler(|url, _| {
            open_external(&url);
            NewWindowResponse::Deny
        });
    // BUNDLED_ORIGIN on Windows: https, so the bundled page is a secure context
    #[cfg(target_os = "windows")]
    let builder = {
        use wry::WebViewBuilderExtWindows;
        builder.with_https_scheme(true)
    };
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    let webview = builder.build(&window)?;
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let webview = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        builder.build_gtk(window.default_vbox().expect("tao makes a vbox on Linux"))?
    };
    if let Err(e) = harness_media(&webview) {
        eprintln!("{e}");
        std::process::exit(2);
    }
    if web.mock_capture() {
        eprintln!("Radica (harness): WebKit mock capture devices on (no real camera or microphone)");
    }

    spawn_bring_up(event_loop.create_proxy(), web);
    let proxy = event_loop.create_proxy();
    // once the user goes on without a node, the node turning up later must not reload the chat under them
    let mut offline = false;
    let native_libp2p = call::native_libp2p();
    let mut relay = call::Relay::new(native_libp2p);
    let mut call_window: Option<CallWindow> = None;
    // held for their Drop: the microphone goes off
    let mut engines = HostEngines::default();
    // rtc-node: the host owns the built-in node (dropping it kills the process) and the monitor session
    let dirs = paths.node;
    let node_args = dirs
        .as_ref()
        .map(|d| crate::rtc_node::node_args(&d.state, BUNDLED_ORIGIN))
        .unwrap_or_default();
    let mut host: NodeHost = NodeHost::new(
        node_args,
        rtc_host::GrantStore::load(paths.grants),
        crate::rtc_node::this_asset().is_some(),
        native_libp2p,
    );
    let mut monitor: Option<Monitor> = None;
    // TASK-116: the Spore station being listened to, or the request waiting for the built-in node to start
    let mut radio: Option<RadioRun> = None;
    let mut radio_waiting: Option<crate::radio::Request> = None;
    let mut radio_ids = 0u64;
    // core-1 spike (TASK-084), until the camera check on hardware has passed: `RADICA_CALL_SPIKE=1 cargo run` opens
    // the call window at start
    #[cfg(debug_assertions)]
    if std::env::var_os("RADICA_CALL_SPIKE").is_some() {
        let open = serde_json::json!({ "v": 1, "op": "open", "call": "spike", "media": "video", "backend": "webview" });
        let _ = proxy.send_event(Ui::CallPage(open.to_string()));
    }
    event_loop.run(move |event, target, flow| {
        *flow = ControlFlow::Wait;
        let status = |text: &str, failed: bool| {
            let arg = serde_json::to_string(text).unwrap_or_default();
            let _ = webview.evaluate_script(&format!("setStatus({arg},{failed})"));
        };
        let mut calls = Vec::new();
        // the station stopped: a node stop deferred for it may run
        let mut radio_over = false;
        match event {
            Event::UserEvent(Ui::CallPage(msg)) => calls = relay.from_page(&msg, call_backends()),
            Event::UserEvent(Ui::CallWindow(id, msg)) => {
                if call_window.as_ref().is_some_and(|c| c.window.id() == id) {
                    calls = relay.from_window(&msg);
                }
            }
            Event::UserEvent(Ui::RtcPage(msg)) => match rtc_host::parse_request(&msg) {
                Some(PageRequest::Config(cfg)) => {
                    let busy = relay.busy() || radio.is_some() || radio_waiting.is_some();
                    let actions = host.configure(cfg, call_backends(), busy);
                    perform_host(actions, &proxy, &mut monitor, dirs.as_ref(), &webview);
                }
                Some(PageRequest::Status) => match (host.request_status(), &monitor) {
                    (Route::AskMonitor, Some(m)) => m.status(),
                    (Route::Now(v), _) => post_rtc_to_page(&webview, &v),
                    (Route::AskMonitor, None) => post_rtc_to_page(&webview, &host.status_json(None)),
                },
                Some(PageRequest::Graph) => match (host.request_graph(), &monitor) {
                    (Route::AskMonitor, Some(m)) => m.graph(),
                    (Route::Now(v), _) => post_rtc_to_page(&webview, &v),
                    (Route::AskMonitor, None) => post_rtc_to_page(
                        &webview,
                        &rtc_host::graph_json(Err("rtc-node is not connected".into())),
                    ),
                },
                Some(PageRequest::Connect) => {
                    let actions = host.connect();
                    perform_host(actions, &proxy, &mut monitor, dirs.as_ref(), &webview);
                }
                Some(PageRequest::Radio(request)) => {
                    // one station at a time
                    radio = None;
                    radio_waiting = None;
                    let (actions, ready) = host.call_needs_node();
                    perform_host(actions, &proxy, &mut monitor, dirs.as_ref(), &webview);
                    match ready {
                        rtc_host::Readiness::Ready => {
                            radio_ids += 1;
                            radio = start_radio(&host, request, &proxy, radio_ids, &webview);
                            radio_over = radio.is_none();
                        }
                        // `Ui::NodeStarted` starts it
                        rtc_host::Readiness::Pending => radio_waiting = Some(request),
                        rtc_host::Readiness::Failed(e) => {
                            post_radio_error(&webview, &e);
                            radio_over = true;
                        }
                    }
                }
                Some(PageRequest::RadioAlive) => {
                    if let Some(r) = &radio {
                        r.radio.alive();
                    }
                }
                Some(PageRequest::RadioStop) => {
                    radio_over = radio.take().is_some() | radio_waiting.take().is_some();
                }
                None => {}
            },
            Event::UserEvent(Ui::Radio(id, event)) if radio.as_ref().is_some_and(|r| r.id == id) => {
                match event {
                    crate::radio::Event::Approval(ui) => {
                        let url = radio.as_ref().and_then(|r| r.local_url.as_deref());
                        if url.is_some_and(|url| rtc_host::is_approval_url(&ui, url)) {
                            launch_externally(&ui);
                        }
                    }
                    crate::radio::Event::Token(token) => {
                        let actions = host.store_grant(rtc_host::Client::Native, token);
                        perform_host(actions, &proxy, &mut monitor, dirs.as_ref(), &webview);
                    }
                    event => {
                        if let Some(msg) = rtc_host::radio_json(&event) {
                            post_rtc_to_page(&webview, &msg);
                        }
                        if matches!(event, crate::radio::Event::Ended(_) | crate::radio::Event::Error(_)) {
                            radio = None;
                            radio_over = true;
                        }
                    }
                }
            }
            // a replaced station's last words
            Event::UserEvent(Ui::Radio(..)) => {}
            Event::UserEvent(Ui::NodeStarted(generation, result)) => {
                let actions = host.started(generation, result);
                perform_host(actions, &proxy, &mut monitor, dirs.as_ref(), &webview);
                if let Some(call) = relay.waiting_for_node().map(str::to_owned) {
                    match host.readiness() {
                        rtc_host::Readiness::Ready => {
                            // the native engine reaches the node as the host does, the call window (its libp2p leg on
                            // Windows, window video elsewhere) as itself, with its own grant
                            if let Some(engine) = host.access(rtc_host::Client::Native) {
                                let window = host.access(rtc_host::Client::Window);
                                calls.extend(relay.node_ready(&call, &engine, window.as_ref()).unwrap_or_default());
                            }
                        }
                        rtc_host::Readiness::Failed(e) => {
                            calls.extend(relay.node_failed(&call, &e).unwrap_or_default());
                        }
                        rtc_host::Readiness::Pending => {}
                    }
                }
                if let Some(request) = radio_waiting.take() {
                    match host.readiness() {
                        rtc_host::Readiness::Ready => {
                            radio_ids += 1;
                            radio = start_radio(&host, request, &proxy, radio_ids, &webview);
                            radio_over = radio.is_none();
                        }
                        rtc_host::Readiness::Failed(e) => {
                            post_radio_error(&webview, &e);
                            radio_over = true;
                        }
                        rtc_host::Readiness::Pending => radio_waiting = Some(request),
                    }
                }
            }
            Event::UserEvent(Ui::NodeProgress(generation, received, total)) => {
                host.progress(generation, received, total);
                if host.readiness() == rtc_host::Readiness::Pending
                    && let Some(call) = relay.waiting_for_node().map(str::to_owned)
                {
                    calls.extend(relay.node_progress(&call, received, total));
                }
            }
            Event::UserEvent(Ui::Monitor(id, msg)) => {
                let actions = host.monitor_msg(id, msg);
                perform_host(actions, &proxy, &mut monitor, dirs.as_ref(), &webview);
            }
            Event::UserEvent(Ui::Engine(call, transport, event)) => {
                calls = relay.engine_event(&call, transport, event)
            }
            Event::UserEvent(Ui::AudioDevices(list)) => calls = relay.audio_devices(&list),
            Event::UserEvent(Ui::CallCloseDue(call)) => calls = relay.close_due(&call),
            // after every `storage:` write the IPC handler took before it (same thread): the next document's state.
            // Main webview only, only while it shows Radica.
            Event::UserEvent(Ui::StorageRead) => {
                if webview.url().is_ok_and(|u| is_radica_url(&u)) {
                    let blob = read_storage_now(storage_read_path.as_deref());
                    let _ = webview.evaluate_script(&storage_reply_script(blob.as_deref()));
                }
            }
            Event::UserEvent(Ui::Status(s)) => status(&s, false),
            Event::UserEvent(Ui::Failed(e)) => status(&e, true),
            Event::UserEvent(Ui::Open) if offline => {}
            Event::UserEvent(Ui::Offline) => {
                offline = true;
                radica_opened.store(true, Ordering::Relaxed);
                let _ = webview.load_url(&format!("{BUNDLED_ORIGIN}index.html"));
            }
            Event::UserEvent(Ui::Open) => {
                radica_opened.store(true, Ordering::Relaxed);
                let _ = webview.load_url(&web.url);
            }
            Event::UserEvent(Ui::Retry) => {
                status(&looking_text(web), false);
                spawn_bring_up(proxy.clone(), web);
            }
            Event::UserEvent(Ui::VoiceEvent(ev)) => {
                if let Ok(payload) = serde_json::to_string(&ev.to_json()) {
                    let _ = webview.evaluate_script(&post_to_frames(&payload));
                }
            }
            Event::UserEvent(Ui::Mesh(packet)) => {
                let d = serde_json::json!({ "type": "radica_mesh", "data": packet });
                let _ = webview.evaluate_script(&post_to_frames(&d.to_string()));
            }
            Event::WindowEvent {
                window_id,
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if window_id == window.id() {
                    // `run` exits the process without running destructors
                    call_window = None;
                    engines = HostEngines::default();
                    monitor = None;
                    host.shutdown();
                    voice_ctrl_close.cancel();
                    *flow = ControlFlow::Exit;
                } else if call_window.as_ref().is_some_and(|c| c.window.id() == window_id) {
                    calls = relay.closed_by_user();
                }
            }
            _ => {}
        }
        if radio_over && radio.is_none() && radio_waiting.is_none() && !relay.busy() {
            // a stop of the built-in node deferred for the station happens now
            let actions = host.call_ended(call_backends());
            perform_host(actions, &proxy, &mut monitor, dirs.as_ref(), &webview);
        }
        // a libp2p call's NeedNode is answered with more actions for the relay: round again
        while !calls.is_empty() {
            let mut need_node: Option<String> = None;
            // the call, or its libp2p leg, is over: a node stop deferred for it may run
            let mut call_ended = false;
            let failed = relay.perform(std::mem::take(&mut calls), |action| {
                match action {
                    call::Action::Open => {
                        let opened = open_call_window(target, &mut call_context, proxy.clone(), &title)
                            .inspect_err(|e| eprintln!("Radica: could not open the call window: {e}"))?;
                        call_window = Some(opened);
                    }
                    call::Action::Close => {
                        call_window = None;
                        engines = HostEngines::default();
                        call_ended = true;
                    }
                    // the window was told `end`: its `released` comes through `Ui::CallWindow` (it is still
                    // `call_window`, shown), the deadline through `Ui::CallCloseDue`
                    call::Action::CloseSoon(call) => spawn_close_due(proxy.clone(), call),
                    call::Action::NeedNode(call) => need_node = Some(call),
                    call::Action::StartEngine(call, offer, deferred, choice) => {
                        let events = proxy.clone();
                        engines.rtc = Some(crate::call_rtc::Engine::start(offer, deferred, choice, move |e| {
                            let _ = events.send_event(Ui::Engine(call.clone(), call::Transport::Webrtc, e));
                        }));
                    }
                    call::Action::StartLibp2p(call, access, offer, deferred, choice) => {
                        let events = proxy.clone();
                        engines.libp2p = Some(crate::call_libp2p::Engine::start(
                            access,
                            offer,
                            deferred,
                            choice,
                            move |e| {
                                let _ = events.send_event(Ui::Engine(call.clone(), call::Transport::Libp2p, e));
                            },
                        ));
                    }
                    call::Action::EngineAnswer(sdp) => {
                        if let Some(e) = &engines.rtc {
                            e.accept(sdp);
                        }
                    }
                    call::Action::EngineAnswerP2p(p2p) => {
                        if let Some(e) = &engines.libp2p {
                            e.accept(p2p);
                        }
                    }
                    call::Action::EngineMute(on) => engines.set_muted(on),
                    call::Action::EngineDevices(choice) => engines.set_devices(&choice),
                    call::Action::ListAudio => spawn_list_audio(proxy.clone()),
                    call::Action::StopEngine(transport) => {
                        engines.stop(transport);
                        // a dual caller's dropped libp2p leg
                        if transport == Some(call::Transport::Libp2p) {
                            call_ended = true;
                        }
                    }
                    call::Action::OpenApproval(ui) => launch_externally(&ui),
                    call::Action::StoreToken(client, token) => {
                        let actions = host.store_grant(client, token);
                        perform_host(actions, &proxy, &mut monitor, dirs.as_ref(), &webview);
                    }
                    call::Action::ToWindow(msg) => {
                        if let Some(c) = &call_window {
                            let _ = c.webview.evaluate_script(&format!("window.radicaCall&&window.radicaCall({msg})"));
                        }
                    }
                    call::Action::ToPage(msg) => post_call_to_page(&webview, &msg),
                }
                Ok(())
            });
            if let Some(msg) = failed {
                post_call_to_page(&webview, &msg);
                call_window = None;
                engines = HostEngines::default();
                call_ended = true;
            }
            if call_ended && !relay.busy() && radio.is_none() && radio_waiting.is_none() {
                // a stop of the built-in node deferred for this call happens now
                let actions = host.call_ended(call_backends());
                perform_host(actions, &proxy, &mut monitor, dirs.as_ref(), &webview);
            }
            if let Some(call) = need_node {
                let (actions, ready) = host.call_needs_node();
                perform_host(actions, &proxy, &mut monitor, dirs.as_ref(), &webview);
                match ready {
                    rtc_host::Readiness::Ready => {
                        if let Some(engine) = host.access(rtc_host::Client::Native) {
                            let window = host.access(rtc_host::Client::Window);
                            calls.extend(relay.node_ready(&call, &engine, window.as_ref()).unwrap_or_default());
                        }
                    }
                    rtc_host::Readiness::Failed(e) => {
                        calls.extend(relay.node_failed(&call, &e).unwrap_or_default());
                    }
                    // `Ui::NodeStarted` finishes it
                    rtc_host::Readiness::Pending => {}
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The published Radica's page, as it was a constant here before TASK-093.
    const RADICA_WEB_URL: &str =
        "http://127.0.0.1:7509/v1/contract/web/Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw/";
    const MOCK_VISO: &str = "9vXoQh3pG8sKcYd7wLmNaBtRfE2uJzH5qWxC4yUiVkPo";

    fn testnet(profile: Option<&Path>) -> WebTarget {
        WebTarget::from_vars(
            Some("http://127.0.0.1:7510/v1/contract/web/Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw/"),
            Some(&format!("http://127.0.0.1:7510/v1/contract/web/{MOCK_VISO}/")),
            profile.and_then(Path::to_str),
            None,
        )
        .unwrap()
    }

    #[test]
    fn install_steps_read_as_progress() {
        let d = |received, total| InstallStep::Downloading { received, total };
        assert_eq!(step_text(&d(50, Some(200))), "Downloading Freenet… 25%");
        assert_eq!(step_text(&d(3_000_000, None)), "Downloading Freenet… 3 MB");
        assert_eq!(step_text(&d(1, Some(0))), "Downloading Freenet… 0 MB");
    }

    #[test]
    fn radica_and_allowed_nav_gate_untrusted_contracts() {
        assert_eq!(web_target(), &WebTarget::published());
        assert_eq!(web_target().url, RADICA_WEB_URL);
        assert!(is_radica_url(RADICA_WEB_URL));
        assert!(is_radica_url("http://localhost:7509/v1/contract/web/Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw/#p=1"));
        assert!(!is_radica_url("http://127.0.0.1:7509/v1/contract/web/GzHy3jnEtj26EoGqMsBpoawcY378hK9kp91rTcNYiAac/"));
        assert!(!is_radica_url("http://127.0.0.1:7509/v1/contract/web/Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2SwEVIL/"));

        assert!(is_allowed_nav(RADICA_WEB_URL));
        assert!(is_allowed_nav("http://127.0.0.1:7509/v1/contract/web/GzHy3jnEtj26EoGqMsBpoawcY378hK9kp91rTcNYiAac/?connect=v1"));
        assert!(is_allowed_nav("about:blank"));
        assert!(!is_allowed_nav("http://127.0.0.1:7509/v1/contract/web/SomeOtherApp/"));
        assert!(!is_allowed_nav(&format!("http://127.0.0.1:7509/v1/contract/web/{MOCK_VISO}/")));
        assert!(!is_allowed_nav("https://evil.example/"));
        assert!(is_safe_external_url("https://freenet.org"));
        assert!(is_safe_external_url("spore:radio:123"));
        assert!(!is_safe_external_url("https://freenet.org/\nevil"));
        assert!(!is_safe_external_url("file:///etc/passwd"));
    }

    #[test]
    fn bundled_ui_is_served_and_unknown_paths_are_404() {
        if bundled::FILES.is_empty() {
            return; // no ui/dist was built: the app has no offline mode, nothing to serve
        }
        let index = bundled_response("/");
        assert_eq!(index.status(), 200);
        assert_eq!(index.headers()["Content-Type"], "text/html");
        assert!(!bundled::FILES.iter().any(|(p, _)| p.starts_with("moderation/")));
        assert_eq!(bundled_response("/nope.js").status(), 404);
        assert!(is_radica_url(&format!("{BUNDLED_ORIGIN}index.html")));
        assert!(loading_html(AppMode::Messenger, &WebTarget::published()).contains("postMessage('offline')"));
        assert!(!loading_html(AppMode::Messenger, &testnet(None)).contains("postMessage('offline')"));
    }

    #[test]
    fn app_mode_configures_messenger_binary() {
        assert_eq!(AppMode::Full.title(), "Radica");
        assert_eq!(AppMode::Full.js_mode(), "full");
        assert_eq!(AppMode::Full.webview_dir_name(), "webview");
        assert_eq!(AppMode::Messenger.title(), "Radica Messenger");
        assert_eq!(AppMode::Messenger.js_mode(), "messenger");
        assert_eq!(AppMode::Messenger.webview_dir_name(), "webview-messenger");
        let published = WebTarget::published();
        assert!(loading_html(AppMode::Messenger, &published).contains("<h1>Radica Messenger</h1>"));
        assert!(loading_html(AppMode::Messenger, &published).contains("<title>Radica Messenger</title>"));
        assert!(loading_html(AppMode::Messenger, &published).contains("Looking for your Freenet node…"));
        let script = native_storage_script("{\"k\":\"v\"}", AppMode::Messenger, &published);
        assert!(script.contains("getAppMode: function() { return \"messenger\"; }"));
        assert!(script.contains("openExternal: function(url)"));
        assert!(script.contains("canRecordVoice: function() { return true; }"));
        assert!(script.contains("startVoiceRec: function(maxSec)"));
        assert!(script.contains("__radica_ipc__"));
        assert!(script.contains("sendIpc(\"mesh:\" + String(json))"));
        assert!(script.contains("function sendIpc("));
        let full_script = native_storage_script("{}", AppMode::Full, &published);
        assert!(full_script.contains("getAppMode: function() { return \"full\"; }"));
        assert!(full_script.contains(&format!("getAppVersion: function() {{ return \"{}\"; }}", env!("CARGO_PKG_VERSION"))));
        assert!(full_script.contains("callCapabilities: function() { return \"{\\\"audioOnly\\\":["));
        assert!(full_script.contains("\\\"backends\\\":["));
        assert!(full_script.contains(&format!("\\\"rtcNode\\\":{}", has_rtc_node())));
        assert!(full_script.contains("sendIpc(\"call:\" + String(json))"));
        assert!(full_script.contains("rtc: function(json)"));
        assert!(full_script.contains("sendIpc(\"rtc:\" + String(json))"));
    }

    #[test]
    fn the_bridge_script_guards_today_s_origins_without_an_override() {
        let script = native_storage_script("{}", AppMode::Full, &WebTarget::published());
        assert!(script.contains(
            r#"if (!/^(?:http:\/\/(?:127\.0\.0\.1|localhost):7509\/v1\/contract\/web\/Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw(?:[/?#]|$)|https:\/\/radica\.localhost\/|radica:\/\/localhost\/)/.test(String(location.href || ""))) return;"#
        ));
    }

    #[test]
    fn the_bridge_script_follows_an_override_target() {
        let script = native_storage_script("{}", AppMode::Full, &testnet(None));
        assert!(script.contains(
            r#"if (!/^(?:http:\/\/(?:127\.0\.0\.1|localhost):7510\/v1\/contract\/web\/Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw(?:[/?#]|$)|https:\/\/radica\.localhost\/|radica:\/\/localhost\/)/.test(String(location.href || ""))) return;"#
        ));
        assert!(!script.contains("7509"));
    }

    #[test]
    fn storage_ipc_reads_and_writes_only_for_radica() {
        let radica = RADICA_WEB_URL;
        assert_eq!(storage_ipc(radica, "storage-read"), Some(StorageIpc::Read));
        assert_eq!(storage_ipc(radica, "storage:{\"k\":\"v\"}"), Some(StorageIpc::Write("{\"k\":\"v\"}")));
        assert_eq!(storage_ipc(radica, "storage:"), Some(StorageIpc::Write("")));
        // the read request is never a write, and nothing near it is a read
        assert!(!"storage-read".starts_with("storage:"));
        assert_eq!(storage_ipc(radica, "storage-read "), None);
        assert_eq!(storage_ipc(radica, "storage-readx"), None);
        assert_eq!(storage_ipc(radica, "rtc:{}"), None);
        let other = "http://127.0.0.1:7509/v1/contract/web/GzHy3jnEtj26EoGqMsBpoawcY378hK9kp91rTcNYiAac/";
        assert_eq!(storage_ipc(other, "storage-read"), None);
        assert_eq!(storage_ipc(other, "storage:{}"), None);
        assert_eq!(storage_ipc("https://evil.example/", "storage-read"), None);
        let max = format!("storage:{}", "x".repeat(MAX_STORAGE_BYTES));
        assert_eq!(storage_ipc(radica, &max), Some(StorageIpc::Write(&max["storage:".len()..])));
        let big = format!("storage:{}", "x".repeat(MAX_STORAGE_BYTES + 1));
        assert_eq!(storage_ipc(radica, &big), None);
        assert_eq!(storage_ipc(&format!("{BUNDLED_ORIGIN}index.html"), "storage-read"), Some(StorageIpc::Read));
    }

    #[test]
    fn read_storage_now_reads_the_file_as_it_is() {
        let dir = std::env::temp_dir().join(format!("radica-read-storage-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("storage.json");
        assert_eq!(read_storage_now(None), Some(String::new()));
        assert_eq!(read_storage_now(Some(&file)), Some(String::new()), "no file yet");
        write_storage_atomic(&file, "{\"a\":\"1\"}").unwrap();
        assert_eq!(read_storage_now(Some(&file)).as_deref(), Some("{\"a\":\"1\"}"));
        write_storage_atomic(&file, "{}").unwrap();
        assert_eq!(read_storage_now(Some(&file)).as_deref(), Some("{}"), "the latest write, not a cached one");
        assert_eq!(read_storage_now(Some(&dir)), None, "a directory is an error, not an empty store");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn storage_reply_script_is_a_guarded_escaped_call() {
        assert_eq!(storage_reply_script(None), "window.__radicaStorageReply&&window.__radicaStorageReply(null);");
        assert_eq!(storage_reply_script(Some("")), "window.__radicaStorageReply&&window.__radicaStorageReply(\"\");");
        let blob = "{\"q\":\"a\\\"b\",\"h\":\"</script><b>\",\"ls\":\"x\u{2028}y\u{2029}z\",\"nl\":\"1\n2\"}";
        let script = storage_reply_script(Some(blob));
        let arg = script
            .strip_prefix("window.__radicaStorageReply&&window.__radicaStorageReply(")
            .and_then(|r| r.strip_suffix(");"))
            .unwrap();
        assert!(arg.starts_with('"') && arg.ends_with('"'));
        for raw in ['<', '\u{2028}', '\u{2029}', '\n'] {
            assert!(!arg.contains(raw), "{raw:?} left unescaped in {arg}");
        }
        assert!(arg.contains("\\u003c/script>"));
        assert_eq!(serde_json::from_str::<String>(arg).unwrap(), blob, "the literal reads back as the exact blob");
    }

    #[test]
    fn the_bridge_script_reads_the_store_through_the_relay() {
        let script = native_storage_script("{\"k\":\"v\"}", AppMode::Full, &testnet(None));
        // still the launch copy until loadAll answers
        assert!(script.contains(r#"var initial = "{\"k\":\"v\"}";"#), "{script}");
        assert!(script.contains("loadAll: loadAll,"));
        assert!(script.contains("function loadAll() {"));
        assert!(script.contains("if (loading) return loading;"));
        assert!(script.contains(r#"sendIpc("storage-read");"#));
        assert!(script.contains(r#"window.ipc.postMessage("storage-read");"#));
        assert!(script.contains(r#"if (d.msg === "storage-read") {"#));
        // the relay checks the asking frame's src against the guard's regex, on request and again on reply
        let regex = testnet(None).storage_regex();
        assert!(script.contains(&format!(r#"return /{regex}/.test(String((f && f.src) || ""));"#)));
        assert!(script.contains("if (!radicaSrc(frame)) return;"));
        assert!(script.contains("if (w !== window && !radicaSrc(frameOf(w))) continue;"));
        assert!(script.contains(r#"Object.defineProperty(window, "__radicaStorageReply", {"#));
        assert!(script.contains("writable: false,"));
        assert!(script.contains("configurable: false,"));
        assert!(script.contains("__radica_storage__: true"));
        assert!(script.contains("d.__radica_storage__ !== true || ev.source !== from"));
        assert!(script.contains("var from = isTop ? window : window.parent;"));
        // a write before the answer wins; null keeps the launch copy
        assert!(script.contains("wrote = true;"));
        assert!(script.contains("if (!wrote) initial = d.json;"));
        assert!(script.contains("resolve(false);"));
        // the reply never goes to every frame
        assert!(!script.contains("contentWindow.postMessage"));
        assert!(!script.contains(&post_to_frames("x")[..40]));
        // the reply hook and the relay live in the top document only, after the guard
        let guard = script.find(".test(String(location.href || \"\"))) return;").unwrap();
        let relay = script.find("if (window === window.top && !window.__radicaIpcRelay) {").unwrap();
        let reply = script.find("__radicaStorageReply").unwrap();
        assert!(guard < relay && relay < reply);
        // the host's call hands over nothing when the hook is missing (a document that failed the guard)
        assert!(storage_reply_script(Some("{}")).starts_with("window.__radicaStorageReply&&"));
    }

    #[test]
    fn only_a_testnet_instance_tells_the_page_its_name() {
        assert!(!native_storage_script("{}", AppMode::Full, &WebTarget::published()).contains("testnetInstance"));
        assert!(!native_storage_script("{}", AppMode::Full, &testnet(None)).contains("testnetInstance"));
        let b = WebTarget { instance: Some("b".into()), ..testnet(None) };
        let script = native_storage_script("{}", AppMode::Full, &b);
        assert!(script.contains("    },\n    testnetInstance: \"b\"\n  };"), "{script}");
        assert!(loading_html(AppMode::Full, &b).contains("<title>Radica (testnet B)</title>"));
        // never outside override mode, even if a target carried a name
        let odd = WebTarget { instance: Some("b".into()), ..WebTarget::published() };
        assert!(!native_storage_script("{}", AppMode::Full, &odd).contains("testnetInstance"));
    }

    #[test]
    fn a_testnet_page_says_testnet() {
        let t = testnet(None);
        let html = loading_html(AppMode::Full, &t);
        assert!(html.contains("<title>Radica (testnet)</title>"));
        assert!(html.contains("<h1>Radica (testnet)</h1>"));
        assert!(html.contains("Looking for the testnet node at 127.0.0.1:7510…"));
        assert!(!html.contains("OFFLINE_BUTTON"));
        assert!(loading_html(AppMode::Messenger, &t).contains("<h1>Radica Messenger (testnet)</h1>"));
        assert_eq!(looking_text(&WebTarget::published()), "Looking for your Freenet node…");
    }

    #[test]
    fn profile_paths_are_today_s_without_an_override() {
        let data = std::env::temp_dir().join("radica-paths-test");
        let p = profile_paths(AppMode::Full, &WebTarget::published(), Some(&data));
        assert_eq!(p.webview, Some(data.join("webview")));
        assert_eq!(p.call, Some(data.join("webview-call")));
        assert_eq!(p.storage, Some(data.join("storage.json")));
        assert_eq!(p.grants, Some(data.join("rtc-node-grants.json")));
        assert_eq!(p.node, Some(NodeDirs { bin: data.join("rtc-node"), state: data.join("webview-p2p") }));
        let m = profile_paths(AppMode::Messenger, &WebTarget::published(), Some(&data));
        assert_eq!(m.webview, Some(data.join("webview-messenger")));
        assert_eq!(m.call, Some(data.join("webview-messenger-call")));
        assert_eq!(m.node.map(|n| n.state), Some(data.join("webview-messenger-p2p")));
        let none = profile_paths(AppMode::Full, &WebTarget::published(), None);
        assert_eq!(
            none,
            ProfilePaths { webview: None, call: None, storage: None, grants: None, node: None }
        );
    }

    #[test]
    fn a_testnet_profile_never_shares_today_s_names() {
        let data = std::env::temp_dir().join("radica-paths-test");
        let p = profile_paths(AppMode::Full, &testnet(None), Some(&data));
        assert_eq!(p.webview, Some(data.join("webview-testnet")));
        assert_eq!(p.call, Some(data.join("webview-testnet-call")));
        assert_eq!(p.storage, Some(data.join("storage-testnet.json")));
        assert_eq!(p.grants, Some(data.join("rtc-node-grants-testnet.json")));
        assert_eq!(p.node, Some(NodeDirs { bin: data.join("rtc-node"), state: data.join("webview-testnet-p2p") }));

        let profile = std::env::temp_dir().join("radica-testnet-profile");
        let p = profile_paths(AppMode::Messenger, &testnet(Some(&profile)), Some(&data));
        assert_eq!(p.webview, Some(profile.join("webview-messenger-testnet")));
        assert_eq!(p.call, Some(profile.join("webview-messenger-testnet-call")));
        assert_eq!(p.storage, Some(profile.join("storage-testnet.json")));
        assert_eq!(p.grants, Some(profile.join("rtc-node-grants-testnet.json")));
        // the rtc-node binary is shared; its state is the testnet's
        assert_eq!(
            p.node,
            Some(NodeDirs { bin: data.join("rtc-node"), state: profile.join("webview-messenger-testnet-p2p") })
        );
        let without_data = profile_paths(AppMode::Full, &testnet(Some(&profile)), None);
        assert_eq!(without_data.storage, Some(profile.join("storage-testnet.json")));
        assert_eq!(without_data.node, None);
    }

    #[test]
    fn capabilities_follow_contract_1() {
        let caps: serde_json::Value = serde_json::from_str(&capabilities_json()).unwrap();
        assert_eq!(caps["v"], 1);
        assert_eq!(caps["backends"], serde_json::json!(call_backends()));
        assert_eq!(caps["audioOnly"], serde_json::json!(call::audio_only()));
        assert_eq!(caps["rtcNode"], has_rtc_node());
        assert_eq!(caps["radio"], has_rtc_node());
        assert_eq!(has_rtc_node(), call_backends().contains(&"libp2p"));
        // TASK-095: two legs per caller, enable-and-answer
        assert_eq!(caps["dual"], true);
        // TASK-106: device choice and the device setup window
        assert_eq!(caps["devices"], true);
        // TASK-096: libp2p video in the call window on Linux and macOS, `audioOnly` unchanged for old pages
        assert_eq!(caps["videoInWindow"], serde_json::json!(call::video_in_window()));
        if cfg!(windows) {
            assert_eq!(caps["videoInWindow"], serde_json::json!([]));
            assert_eq!(caps["audioOnly"], serde_json::json!(["rust"]));
        } else {
            assert_eq!(caps["videoInWindow"], serde_json::json!(["libp2p"]));
            assert_eq!(caps["audioOnly"], serde_json::json!(["rust", "libp2p"]));
        }
    }

    #[test]
    fn host_engines_stop_per_transport() {
        // without engines running, `stop` and `set_muted` only have to leave the right slots alone
        let mut engines = HostEngines::default();
        engines.stop(Some(call::Transport::Libp2p));
        engines.stop(None);
        engines.set_muted(true);
        engines.set_devices(&crate::call_audio::AudioChoice::default());
        assert!(engines.rtc.is_none() && engines.libp2p.is_none());
    }

    #[test]
    fn only_radica_s_page_reaches_rtc_node() {
        let config = r#"rtc:{"v":1,"op":"status"}"#;
        assert_eq!(rtc_ipc(RADICA_WEB_URL, config), Some(r#"{"v":1,"op":"status"}"#));
        assert_eq!(rtc_ipc(&format!("{BUNDLED_ORIGIN}index.html"), config), Some(r#"{"v":1,"op":"status"}"#));
        assert_eq!(rtc_ipc("http://127.0.0.1:7509/v1/contract/web/GzHy3jnEtj26EoGqMsBpoawcY378hK9kp91rTcNYiAac/", config), None);
        assert_eq!(rtc_ipc("https://evil.example/", config), None);
        assert_eq!(rtc_ipc(RADICA_WEB_URL, r#"call:{"v":1}"#), None);
        let big = format!("rtc:{}", "a".repeat(rtc_host::MAX_RTC_MESSAGE_BYTES + 1));
        assert_eq!(rtc_ipc(RADICA_WEB_URL, &big), None);
    }

    #[test]
    fn the_call_window_gets_devices_and_nothing_else() {
        use PermissionKind::*;
        for kind in [Camera, Microphone, Autoplay] {
            assert_eq!(call_permission(kind), PermissionResponse::Allow);
        }
        for kind in [Geolocation, Notifications, ClipboardRead, Other] {
            assert_eq!(call_permission(kind), PermissionResponse::Deny);
        }
    }
}
