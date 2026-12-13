//! Calls (TASK-084, TASK-092): the relay between the page, which signals and moderates, and the call window
//! (`call.html`), which captures and plays, or only shows the controls when the host carries the media (the `rust`
//! backend, and native libp2p on Linux and macOS). Every message is JSON with `v: 1`. This holds the one call and says
//! what to do; `web.rs` does it. TASK-096: a native libp2p video call's video is the window's (its own rtc-node session,
//! **window video**), its audio the native engine's. TASK-099: the page's choice of devices (`open.devices`, rebuilt
//! here), switched from the window's Devices menu mid-call (`ev: "devices"`), native audio devices listed for the window
//! (`ev: "list"`, `op: "native_devices"`), what the engines opened (`op: "device_state"`), and the **device setup
//! window**: the call window opened without a call (`op: "setup"`, `call: "setup"`) to choose devices in Settings.
//! TASK-103: a call that ends while its window has its `open` is a **window release**: the window hears `op: "end"`,
//! releases its media and rtc-node sessions, says `ev: "released"`, and only then goes (or after [`CLOSE_GRACE`]).

use std::time::Duration;

use serde_json::{Value, json};

use crate::call_audio::{AudioChoice, NativeDeviceList, Opened};
use crate::call_libp2p::P2p;
use crate::rtc_client::NodeAccess;
use crate::rtc_host::{Client, is_approval_url, is_token};

/// The largest message either side may send (an offer, or one video frame).
pub const MAX_MESSAGE_BYTES: usize = 256 * 1024;

/// The open message's fields only the host may set: stripped from the page's.
const HOST_FIELDS: [&str; 5] = ["node", "nodeToken", "nodeLocal", "hostMedia", "windowVideo"];

/// The device setup window's id: never a call's (a page `open` with it is refused).
pub const SETUP: &str = "setup";

/// How long a releasing call window may take to say `released` before it is destroyed anyway (TASK-103).
pub const CLOSE_GRACE: Duration = Duration::from_millis(1000);

/// The kinds of a device choice (`callDevices.ts` `DeviceKind`).
const DEVICE_KINDS: [&str; 3] = ["audioIn", "videoIn", "audioOut"];
/// A device label's length in characters, after trimming.
const MAX_DEVICE_LABEL: usize = 128;
/// A webview `deviceId`'s length in bytes (printable ASCII).
const MAX_WEB_DEVICE_ID: usize = 256;

/// What the page is told this app can do. Nothing without the call page in the binary. Linux's webview has no WebRTC;
/// libp2p needs an rtc-node build for this machine.
pub fn backends(has_call_page: bool) -> &'static [&'static str] {
    backends_on(std::env::consts::OS, std::env::consts::ARCH, has_call_page)
}

/// [`backends`] for `os`/`arch` (`std::env::consts`).
pub fn backends_on(os: &str, arch: &str, has_call_page: bool) -> &'static [&'static str] {
    let libp2p = crate::rtc_node::asset_name(os, arch).is_some();
    match (has_call_page, os, libp2p) {
        (false, _, _) => &[],
        (true, "windows" | "macos", true) => &["webview", "rust", "libp2p"],
        (true, "windows" | "macos", false) => &["webview", "rust"],
        (true, _, true) => &["rust", "libp2p"],
        (true, _, false) => &["rust"],
    }
}

/// The backends whose media here is audio only: `rust` always, libp2p where it runs natively (not Windows).
pub fn audio_only() -> &'static [&'static str] {
    audio_only_on(std::env::consts::OS)
}

pub fn audio_only_on(os: &str) -> &'static [&'static str] {
    if os == "windows" {
        &["rust"]
    } else {
        &["rust", "libp2p"]
    }
}

/// The backends whose video here is the call window's, when its video verdict says yes (TASK-096): libp2p where its
/// audio runs natively (Linux, macOS). New pages read it beside `audioOnly`, which old pages still read alone.
pub fn video_in_window() -> &'static [&'static str] {
    video_in_window_on(std::env::consts::OS)
}

pub fn video_in_window_on(os: &str) -> &'static [&'static str] {
    if os == "windows" { &[] } else { &["libp2p"] }
}

/// Whether libp2p call media runs in the host here (`call_libp2p.rs`) rather than in the call window.
pub fn native_libp2p() -> bool {
    !cfg!(windows)
}

/// A call's transport, as the page's signals name it (TASK-095).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Transport {
    Webrtc,
    Libp2p,
}

impl Transport {
    pub fn name(self) -> &'static str {
        match self {
            Transport::Webrtc => "webrtc",
            Transport::Libp2p => "libp2p",
        }
    }

    fn parse(v: &Value) -> Option<Transport> {
        match v.as_str()? {
            "webrtc" => Some(Transport::Webrtc),
            "libp2p" => Some(Transport::Libp2p),
            _ => None,
        }
    }

    /// The transport a host backend carries.
    fn of(backend: &str) -> Transport {
        if backend == "libp2p" {
            Transport::Libp2p
        } else {
            Transport::Webrtc
        }
    }
}

#[derive(Debug, PartialEq)]
pub enum Action {
    /// Create the call window; its `ready` brings the `open` message.
    Open,
    /// Destroy the call window, which releases the microphone and camera.
    Close,
    /// The window of this call was told `op: "end"` and is releasing (TASK-103): destroy it on its `released`, or when
    /// [`Relay::close_due`] for this id comes, which `web.rs` sends after [`CLOSE_GRACE`].
    CloseSoon(String),
    /// This libp2p call needs rtc-node: `node_ready` or `node_failed` follows, now or once the node is up.
    NeedNode(String),
    /// The `rust` backend's engine (`call_rtc.rs`). With an offer, it answers. Deferred (a dual caller's WebRTC leg):
    /// it offers without opening the microphone, which waits for `EngineAnswer`.
    /// It opens the chosen audio devices (TASK-099).
    StartEngine(String, Option<String>, bool, AudioChoice),
    EngineAnswer(String),
    /// The native libp2p engine (`call_libp2p.rs`). With an offer, it answers. Deferred as `StartEngine`.
    StartLibp2p(String, NodeAccess, Option<P2p>, bool, AudioChoice),
    EngineAnswerP2p(P2p),
    /// Every running engine: before a dual call's answer both legs remember it.
    EngineMute(bool),
    /// Every running engine: use these audio devices (switched now, or kept for a deferred open).
    EngineDevices(AudioChoice),
    /// List the native audio devices off the event loop; the list comes back to [`Relay::audio_devices`].
    ListAudio,
    /// Stop the engine of that transport, or all (None). A stopped libp2p leg lets a deferred node stop run.
    StopEngine(Option<Transport>),
    /// Open a local rtc-node's approval page in the system browser (checked against the node's address).
    OpenApproval(String),
    /// Keep (or drop, None) a local rtc-node's grant for `Client`.
    StoreToken(Client, Option<String>),
    ToWindow(Value),
    ToPage(Value),
}

pub struct Relay {
    current: Option<Call>,
    /// The id of the ended call whose window was told `end` and is releasing (never beside `current` or `setup`).
    closing: Option<String>,
    /// The device setup window, open without a call (never beside one).
    setup: Option<Setup>,
    /// A native device list was asked for and has not come back.
    listing: bool,
    /// libp2p media runs here, not in the call window (Linux, macOS).
    native_libp2p: bool,
}

/// The device setup window (TASK-099): its `op: "setup"` waits for the window's `ready` and, when this host carries
/// audio, for the native device list.
struct Setup {
    open: Option<Value>,
    ready: bool,
    /// The setup message's `native` is still to come.
    needs_list: bool,
}

/// Windows' behaviour: libp2p media in the call window.
impl Default for Relay {
    fn default() -> Self {
        Relay::new(false)
    }
}

/// One transport's half of the call: a callee and a single-transport caller have one, a dual caller two until the
/// answer names the chosen one.
#[derive(Clone, Copy, Debug)]
struct Leg {
    transport: Transport,
    /// The host does this leg's media (`rust`, native libp2p); the window is controls only for it.
    host_media: bool,
}

struct Call {
    id: String,
    /// The `open` message, until the window is ready for it.
    open: Option<Value>,
    ready: bool,
    callee: bool,
    legs: Vec<Leg>,
    /// A caller offering both transports (`open.also`, TASK-095): events to the page name their transport, a leg
    /// may fail or be dropped on its own until the answer chooses.
    dual: bool,
    /// The transport the answer chose (dual calls).
    chosen: Option<Transport>,
    /// The libp2p leg waits for its node (a single libp2p call's `open` too).
    needs_node: bool,
    /// A callee asked to turn this transport on first (`open.enable`): nothing starts before the window's `enable`.
    enable: Option<Transport>,
    enabled: bool,
    /// A `rust` callee's offer, until Accept.
    offer: Option<String>,
    /// A native libp2p callee's offer, until Accept.
    p2p_offer: Option<P2p>,
    /// How the libp2p leg reaches its node, once known.
    access: Option<NodeAccess>,
    /// Window messages that must follow the `open` (a `drop` or `node` before the window was ready).
    after_open: Vec<Value>,
    /// A video call with a native libp2p leg: the window carries that leg's video on its own node session
    /// (`windowVideo` on the leg in its `open`), the engine its audio (TASK-096).
    window_video: bool,
    /// The window's video verdict: the first one counts.
    video: Option<bool>,
    /// The libp2p engine's offer or answer for the page, held until the verdict says whether it is video.
    held: Option<Value>,
    /// The device choice (TASK-099), rebuilt by [`devices_of`]; Null when the page sent none.
    devices: Value,
    /// Its native part, for the engines.
    audio: AudioChoice,
}

impl Call {
    fn leg(&self, t: Transport) -> Option<Leg> {
        self.legs.iter().copied().find(|l| l.transport == t)
    }

    /// The local node's URL, when this libp2p call uses one.
    fn local_url(&self) -> Option<&str> {
        self.access
            .as_ref()
            .filter(|a| a.local)
            .map(|a| a.url.as_str())
    }

    /// A single libp2p call's `open` carries the node, so it waits for it; a dual or enable call's does not.
    fn holds_open(&self) -> bool {
        self.needs_node && !self.dual && self.enable.is_none()
    }

    /// Before a dual call's answer, a leg's failure is that leg's, not the call's.
    fn legs_open(&self) -> bool {
        self.dual && self.chosen.is_none()
    }

    /// `msg` to the window now, or right after the `open` it must follow.
    fn tell_window(&mut self, msg: Value) -> Vec<Action> {
        if self.open.is_some() {
            self.after_open.push(msg);
            Vec::new()
        } else {
            vec![Action::ToWindow(msg)]
        }
    }

    /// Like `tell_window`, but a newer message of the same `op` replaces one still waiting (Debug mode's ids: only
    /// the latest matters, and the page may never send it again).
    fn tell_window_latest(&mut self, msg: Value) -> Vec<Action> {
        if self.open.is_some() {
            self.after_open.retain(|m| m["op"] != msg["op"]);
        }
        self.tell_window(msg)
    }

    /// Whether the window's video verdict for the libp2p leg still counts.
    fn awaits_verdict(&self) -> bool {
        self.window_video && self.video.is_none() && self.leg(Transport::Libp2p).is_some()
    }

    /// Drop the leg of `t`: its engine, its node wait, an offer held for the verdict.
    fn drop_leg(&mut self, t: Transport) -> Action {
        self.legs.retain(|l| l.transport != t);
        if t == Transport::Libp2p {
            self.needs_node = false;
            self.held = None;
        }
        Action::StopEngine(Some(t))
    }
}

fn parse(text: &str) -> Option<Value> {
    if text.len() > MAX_MESSAGE_BYTES {
        return None;
    }
    let msg: Value = serde_json::from_str(text).ok()?;
    (msg["v"] == 1).then_some(msg)
}

fn error(call: &str, code: &str, message: &str) -> Value {
    json!({ "v": 1, "ev": "error", "call": call, "code": code, "message": message })
}

/// A signal's `p2p: {peerId, hint}`, with the page's own limits.
fn p2p_of(v: &Value) -> Option<P2p> {
    let peer_id = v["peerId"]
        .as_str()
        .filter(|p| !p.is_empty() && p.len() <= 128)?;
    let hint = v["hint"].as_str().filter(|h| h.len() <= 8 * 1024)?;
    Some(P2p {
        peer_id: peer_id.to_owned(),
        hint: hint.to_owned(),
    })
}

/// The longest PeerId a debug line shows (as `p2p_of`).
const MAX_PEER_ID: usize = 128;

/// A page's `CallDebug` for the window's debug panel, or `Value::Null` (Debug mode off): only `transport`, `me`,
/// `peer`, `confirmed` and `path`, each a known value or null (`confirmed` false); anything else is dropped. A
/// PeerId is 1 to 128 ASCII letters and digits (base58 / base32 multibase). None when `info` is neither an object
/// nor null.
fn debug_info(info: &Value) -> Option<Value> {
    if info.is_null() {
        return Some(Value::Null);
    }
    let o = info.as_object()?;
    let one_of = |key: &str, allowed: &[&str]| {
        o.get(key)
            .and_then(Value::as_str)
            .filter(|v| allowed.contains(v))
            .map_or(Value::Null, |v| v.into())
    };
    let peer_id = |key: &str| {
        o.get(key)
            .and_then(Value::as_str)
            .filter(|p| {
                !p.is_empty()
                    && p.len() <= MAX_PEER_ID
                    && p.bytes().all(|b| b.is_ascii_alphanumeric())
            })
            .map_or(Value::Null, |p| p.into())
    };
    Some(json!({
        "transport": one_of("transport", &["webrtc", "libp2p"]),
        "me": peer_id("me"),
        "peer": peer_id("peer"),
        "confirmed": o.get("confirmed").and_then(Value::as_bool).unwrap_or(false),
        "path": one_of("path", &["direct", "relayed"]),
    }))
}

/// Remove what only the host may set from a page's message, which may be forwarded to the window.
fn strip_host_fields(msg: &mut Value) {
    if let Some(o) = msg.as_object_mut() {
        for field in HOST_FIELDS {
            o.remove(field);
        }
    }
}

/// One chosen device of a page's or window's device choice, rebuilt: `label` 1 to 128 characters after trimming (else
/// the kind is dropped), `web` 1 to 256 printable ASCII, `native` 16 lowercase hex digits (else the field is dropped).
fn device_ref(v: &Value) -> Option<Value> {
    let o = v.as_object()?;
    let label = o.get("label")?.as_str()?.trim();
    if label.is_empty() || label.chars().count() > MAX_DEVICE_LABEL {
        return None;
    }
    let mut out = json!({ "label": label });
    let web = o.get("web").and_then(Value::as_str).filter(|w| {
        !w.is_empty()
            && w.len() <= MAX_WEB_DEVICE_ID
            && w.bytes().all(|b| (0x20..=0x7e).contains(&b))
    });
    if let Some(web) = web {
        out["web"] = web.into();
    }
    let native = o
        .get("native")
        .and_then(Value::as_str)
        .filter(|n| n.len() == 16 && n.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
    if let Some(native) = native {
        out["native"] = native.into();
    }
    Some(out)
}

/// A page's or window's `CallDevices`, rebuilt from the three known kinds only (`callDevices.ts`
/// `parseCallDevices` has the same limits); None when it is not an object.
pub fn devices_of(v: &Value) -> Option<Value> {
    let o = v.as_object()?;
    let kinds = DEVICE_KINDS
        .iter()
        .filter_map(|&k| Some((k.to_owned(), device_ref(o.get(k)?)?)));
    Some(Value::Object(kinds.collect()))
}

/// The native part of a rebuilt device choice: the engines' audio devices.
fn audio_choice(devices: &Value) -> AudioChoice {
    let native = |kind: &str| devices[kind]["native"].as_str().map(str::to_owned);
    AudioChoice {
        input: native("audioIn"),
        output: native("audioOut"),
    }
}

/// A native device list as the window reads it (`NativeDeviceList`): ids and names only.
fn list_json(list: &NativeDeviceList) -> Value {
    let devices = |l: &[crate::call_audio::NativeDevice]| {
        l.iter()
            .map(|d| json!({ "id": d.id, "label": d.label }))
            .collect::<Vec<_>>()
    };
    json!({ "inputs": devices(&list.inputs), "outputs": devices(&list.outputs) })
}

/// `op: "device_state"`: what the engine opened, and which chosen devices it replaced by the default.
fn device_state(call: &str, opened: &Opened) -> Value {
    let fallback: Vec<&str> = [
        ("audioIn", opened.fallback_input),
        ("audioOut", opened.fallback_output),
    ]
    .into_iter()
    .filter_map(|(kind, on)| on.then_some(kind))
    .collect();
    json!({
        "v": 1, "op": "device_state", "call": call,
        "input": opened.input, "output": opened.output, "fallback": fallback,
    })
}

/// How a window reaches the node: the host-only fields of an `open` (or its `also`) and of `op: "node"`.
fn node_fields(target: &mut Value, access: &NodeAccess) {
    target["node"] = access.url.clone().into();
    if let Some(token) = &access.token {
        target["nodeToken"] = token.clone().into();
    }
    if access.local {
        target["nodeLocal"] = true.into();
    }
}

/// An engine's offer or answer once the window's video verdict is in: marked voice when it said no.
fn with_verdict(mut msg: Value, video: bool) -> Value {
    if !video {
        msg["media"] = "audio".into();
    }
    msg
}

/// Name the transport on an event for the page (dual calls only, so single calls stay as they were).
fn tagged(mut msg: Value, t: Option<Transport>) -> Value {
    if let Some(t) = t {
        msg["transport"] = t.name().into();
    }
    msg
}

impl Relay {
    pub fn new(native_libp2p: bool) -> Self {
        Relay {
            current: None,
            closing: None,
            setup: None,
            listing: false,
            native_libp2p,
        }
    }

    fn is_current(&self, msg: &Value) -> bool {
        self.current
            .as_ref()
            .is_some_and(|c| msg["call"] == c.id.as_str())
    }

    /// A libp2p leg is current (not one still waiting for the user to enable libp2p): its node must stay up.
    pub fn busy(&self) -> bool {
        self.current.as_ref().is_some_and(|c| {
            c.leg(Transport::Libp2p).is_some()
                && !(c.enable == Some(Transport::Libp2p) && !c.enabled)
        })
    }

    pub fn from_page(&mut self, text: &str, backends: &[&str]) -> Vec<Action> {
        let Some(mut msg) = parse(text) else {
            return Vec::new();
        };
        // the node's address and credentials, and who carries the media, are only ever the host's to set
        strip_host_fields(&mut msg);
        match msg["op"].as_str() {
            Some("open") => self.open(msg, backends),
            Some("setup") => self.open_setup(&msg, backends),
            Some("answer") if self.is_current(&msg) => self.answer(msg),
            Some("drop") if self.is_current(&msg) => {
                let Some(t) = Transport::parse(&msg["transport"]) else {
                    return Vec::new();
                };
                let Some(c) = self.current.as_mut() else {
                    return Vec::new();
                };
                if !c.dual || c.chosen.is_some() || c.leg(t).is_none() {
                    return Vec::new();
                }
                let stop = c.drop_leg(t);
                let told = json!({ "v": 1, "op": "drop", "call": c.id, "transport": t.name() });
                [stop].into_iter().chain(c.tell_window(told)).collect()
            }
            Some("peer_setup") if self.is_current(&msg) => {
                let call = msg["call"].clone();
                vec![Action::ToWindow(
                    json!({ "v": 1, "op": "peer_setup", "call": call }),
                )]
            }
            Some("verdict") if self.is_current(&msg) => vec![Action::ToWindow(msg)],
            // Debug mode's call ids (page-set): rebuilt from the known fields only
            // (held until the window has its `open`: the first one comes right after the page's `open`)
            Some("debug") if self.is_current(&msg) => match msg.get("info").and_then(debug_info) {
                Some(info) => {
                    let Some(c) = self.current.as_mut() else {
                        return Vec::new();
                    };
                    let told = json!({ "v": 1, "op": "debug", "call": c.id, "info": info });
                    c.tell_window_latest(told)
                }
                None => Vec::new(),
            },
            Some("end") if self.is_current(&msg) => match self.current.take() {
                Some(c) => self.release_window(c),
                None => Vec::new(),
            },
            // the debug build's hardware spike (`web.rs`) outlives the reset the page sends as it loads
            Some("reset")
                if cfg!(debug_assertions)
                    && self.current.as_ref().is_some_and(|c| c.id == "spike") =>
            {
                Vec::new()
            }
            Some("reset") if self.current.is_some() => match self.current.take() {
                Some(c) => self.release_window(c),
                None => Vec::new(),
            },
            // a reload while a window releases: it goes now
            Some("reset") if self.closing.take().is_some() => vec![Action::Close],
            Some("reset") if self.setup.take().is_some() => vec![Action::Close],
            _ => Vec::new(),
        }
    }

    /// The page's `op: "setup"` (Settings → Choose…): the call window without a call, to choose devices. Refused
    /// during a call; its message waits for the window and, when this host carries audio, the native device list.
    fn open_setup(&mut self, msg: &Value, backends: &[&str]) -> Vec<Action> {
        if self.current.is_some() {
            return vec![Action::ToPage(error(SETUP, "busy", "A call is open"))];
        }
        if backends.is_empty() {
            let e = error(SETUP, "unsupported", "This app cannot make calls");
            return vec![Action::ToPage(e)];
        }
        if self.setup.is_some() {
            return Vec::new(); // its window is open
        }
        let has = |b: &str| backends.contains(&b);
        // the host's own engines: their devices are listed here; the webview's are the window's to list
        let native_audio = has("rust") || (has("libp2p") && self.native_libp2p);
        let web_audio = has("webview") || (has("libp2p") && !self.native_libp2p);
        let web_video = has("webview") || has("libp2p");
        let devices = msg
            .get("devices")
            .and_then(devices_of)
            .unwrap_or_else(|| json!({}));
        let open = json!({
            "v": 1, "op": "setup", "call": SETUP, "devices": devices, "native": null,
            "web": { "audio": web_audio, "video": web_video },
        });
        self.setup = Some(Setup {
            open: Some(open),
            ready: false,
            needs_list: native_audio,
        });
        let mut actions = self.close_releasing();
        actions.push(Action::Open);
        if native_audio {
            actions.extend(self.list());
        }
        actions
    }

    /// Close the device setup window, if open (a call's `open` replaces it).
    fn close_setup(&mut self) -> Vec<Action> {
        match self.setup.take() {
            Some(_) => vec![
                Action::Close,
                Action::ToPage(json!({ "v": 1, "ev": "closed", "call": SETUP })),
            ],
            None => Vec::new(),
        }
    }

    /// The window of a call that just ended (taken out of `current`), TASK-103. One that has its `open` may hold media
    /// and rtc-node sessions (window video, the Windows libp2p leg): it hears `end` and goes on its `released` or at
    /// [`close_due`](Self::close_due). One that never got its `open` holds none and goes now. The engines stop at once
    /// either way, so the microphone goes off with no added delay.
    fn release_window(&mut self, c: Call) -> Vec<Action> {
        if !(c.ready && c.open.is_none()) {
            return vec![Action::Close];
        }
        let end = json!({ "v": 1, "op": "end", "call": c.id });
        self.closing = Some(c.id.clone());
        vec![
            Action::StopEngine(None),
            Action::ToWindow(end),
            Action::CloseSoon(c.id),
        ]
    }

    /// A window still releasing goes now: a new window (a call's or the device setup's) replaces it.
    fn close_releasing(&mut self) -> Vec<Action> {
        match self.closing.take() {
            Some(_) => vec![Action::Close],
            None => Vec::new(),
        }
    }

    /// [`CLOSE_GRACE`] after a [`Action::CloseSoon`] for `call`: the window goes if it is still releasing that call
    /// (a timer for a window already gone, or replaced, does nothing).
    pub fn close_due(&mut self, call: &str) -> Vec<Action> {
        if self.closing.as_deref() == Some(call) {
            self.closing = None;
            vec![Action::Close]
        } else {
            Vec::new()
        }
    }

    /// Ask for the native device list, unless it is already on its way.
    fn list(&mut self) -> Option<Action> {
        (!std::mem::replace(&mut self.listing, true)).then_some(Action::ListAudio)
    }

    /// The setup message, once the window is ready and the native list is in.
    fn send_setup(&mut self) -> Vec<Action> {
        let Some(s) = self.setup.as_mut().filter(|s| s.ready && !s.needs_list) else {
            return Vec::new();
        };
        s.open.take().map(Action::ToWindow).into_iter().collect()
    }

    /// What the device setup window says: `ready`, `devices` (to the page, rebuilt), `list`, `done`; nothing else.
    fn setup_window_says(&mut self, msg: &Value) -> Vec<Action> {
        match msg["ev"].as_str() {
            Some("ready") => {
                if let Some(s) = &mut self.setup {
                    s.ready = true;
                }
                self.send_setup()
            }
            _ if msg["call"] != SETUP => Vec::new(),
            Some("devices") => match msg.get("devices").and_then(devices_of) {
                Some(devices) => vec![Action::ToPage(
                    json!({ "v": 1, "ev": "devices", "call": SETUP, "devices": devices }),
                )],
                None => Vec::new(),
            },
            Some("list") if self.setup.as_ref().is_some_and(|s| s.open.is_none()) => {
                self.list().into_iter().collect()
            }
            Some("done") => self.close_setup(),
            _ => Vec::new(),
        }
    }

    /// The native audio devices, listed off the event loop: into the held setup message, or to the call window
    /// (`op: "native_devices"`), where the current call's chosen devices stay even when a list taken mid-call misses
    /// them (on ALSA a device busy in this call is not listed).
    pub fn audio_devices(&mut self, list: &NativeDeviceList) -> Vec<Action> {
        self.listing = false;
        if let Some(s) = self.setup.as_mut() {
            let json = list_json(list);
            return match &mut s.open {
                Some(open) => {
                    open["native"] = json;
                    s.needs_list = false;
                    self.send_setup()
                }
                None => vec![Action::ToWindow(
                    json!({ "v": 1, "op": "native_devices", "call": SETUP, "list": json }),
                )],
            };
        }
        let Some(c) = self.current.as_mut() else {
            return Vec::new();
        };
        let mut list = list.clone();
        for (kind, devices) in [
            ("audioIn", &mut list.inputs),
            ("audioOut", &mut list.outputs),
        ] {
            let chosen = &c.devices[kind];
            if let (Some(id), Some(label)) = (chosen["native"].as_str(), chosen["label"].as_str())
                && !devices.iter().any(|d| d.id == id)
            {
                devices.push(crate::call_audio::NativeDevice {
                    id: id.to_owned(),
                    label: label.to_owned(),
                });
            }
        }
        let msg = json!({ "v": 1, "op": "native_devices", "call": c.id, "list": list_json(&list) });
        c.tell_window_latest(msg)
    }

    /// The page's `open`: one leg (as before TASK-095), a caller's two (`also: "libp2p"`), or a callee's that waits
    /// for the user to enable its transport (`enable`).
    fn open(&mut self, mut msg: Value, backends: &[&str]) -> Vec<Action> {
        let Some(id) = msg["call"].as_str().map(str::to_owned) else {
            return Vec::new();
        };
        if id == SETUP {
            return Vec::new(); // the setup window's, never a call's
        }
        let unsupported = || {
            vec![Action::ToPage(error(
                &id,
                "unsupported",
                "This app cannot make this call",
            ))]
        };
        let Some(backend) = msg["backend"]
            .as_str()
            .filter(|b| backends.contains(b))
            .map(str::to_owned)
        else {
            return unsupported();
        };
        if self.current.is_some() {
            let e = error(&id, "busy", "A call window is already open");
            return vec![Action::ToPage(e)];
        }
        // the device choice (page-set): rebuilt from the known fields only, never a host field
        let devices = match msg.get("devices").and_then(devices_of) {
            Some(d) => {
                msg["devices"] = d.clone();
                d
            }
            None => {
                if let Some(o) = msg.as_object_mut() {
                    o.remove("devices");
                }
                Value::Null
            }
        };
        let audio = audio_choice(&devices);
        let callee = msg["role"] == "callee";
        let primary = Transport::of(&backend);
        // a second leg: libp2p beside a WebRTC backend, for a caller, where libp2p runs
        let dual = match msg.get("also") {
            None | Some(Value::Null) => false,
            Some(also) => {
                let named = also.as_str().or_else(|| also["backend"].as_str());
                if named != Some("libp2p")
                    || !backends.contains(&"libp2p")
                    || msg["role"] != "caller"
                    || primary != Transport::Webrtc
                {
                    return unsupported();
                }
                true
            }
        };
        let enable = match msg.get("enable") {
            None | Some(Value::Null) => None,
            Some(t) => match Transport::parse(t) {
                Some(t) if callee && !dual && t == primary => Some(t),
                _ => return unsupported(),
            },
        };
        let rust = backend == "rust";
        let native = self.native_libp2p;
        let primary_host = rust || (primary == Transport::Libp2p && native);
        if primary_host {
            msg["hostMedia"] = true.into();
        }
        let mut legs = vec![Leg {
            transport: primary,
            host_media: primary_host,
        }];
        if dual {
            // built afresh: nothing the page put in `also` reaches the window
            let mut also = json!({ "backend": "libp2p" });
            if native {
                also["hostMedia"] = true.into();
            }
            msg["also"] = also;
            legs.push(Leg {
                transport: Transport::Libp2p,
                host_media: native,
            });
        }
        let libp2p = legs.iter().any(|l| l.transport == Transport::Libp2p);
        // a native libp2p leg of a video call: its video in the window (the node follows with `node_ready`)
        let window_video = native && libp2p && msg["media"] == "video";
        if window_video {
            let leg = if dual { &mut msg["also"] } else { &mut msg };
            leg["windowVideo"] = true.into();
        }
        let offer = msg["offer"]
            .as_str()
            .filter(|_| rust && callee)
            .map(str::to_owned);
        let p2p_offer =
            p2p_of(&msg["p2p"]).filter(|_| primary == Transport::Libp2p && native && callee);
        // a call replaces the device setup window, and a window still releasing goes now
        let mut actions = self.close_releasing();
        actions.extend(self.close_setup());
        actions.push(Action::Open);
        if dual {
            // both offers without a device: the microphone opens on the leg the answer chooses
            if rust {
                actions.push(Action::StartEngine(id.clone(), None, true, audio.clone()));
            }
            actions.push(Action::NeedNode(id.clone()));
        } else if enable.is_some() {
            // nothing, not even rtc-node, before the user agrees
        } else if libp2p {
            actions.push(Action::NeedNode(id.clone()));
        } else if rust && !callee {
            // a callee's microphone waits for Accept
            actions.push(Action::StartEngine(id.clone(), None, false, audio.clone()));
        }
        self.current = Some(Call {
            id,
            open: Some(msg),
            ready: false,
            callee,
            legs,
            dual,
            chosen: None,
            needs_node: libp2p && enable.is_none(),
            enable,
            enabled: false,
            offer,
            p2p_offer,
            access: None,
            after_open: Vec::new(),
            window_video,
            video: None,
            held: None,
            devices,
            audio,
        });
        actions
    }

    /// The callee's answer reached the page. In a dual call it names the chosen transport: the other leg stops.
    fn answer(&mut self, msg: Value) -> Vec<Action> {
        let Some(c) = self.current.as_mut() else {
            return Vec::new();
        };
        let mut actions = Vec::new();
        let leg = if c.dual {
            if c.chosen.is_some() {
                return Vec::new(); // chosen once
            }
            let named = match msg.get("transport") {
                // a page that left it out: the description says which
                None => match (msg["sdp"].is_string(), msg["p2p"].is_object()) {
                    (true, false) => Some(Transport::Webrtc),
                    (false, true) => Some(Transport::Libp2p),
                    _ => None,
                },
                Some(t) => Transport::parse(t),
            };
            let Some(leg) = named.and_then(|t| c.leg(t)) else {
                return Vec::new();
            };
            c.chosen = Some(leg.transport);
            let others: Vec<Transport> = c
                .legs
                .iter()
                .map(|l| l.transport)
                .filter(|&t| t != leg.transport)
                .collect();
            // the window closes its own losing leg on this answer
            actions.extend(others.into_iter().map(|t| c.drop_leg(t)));
            Some(leg)
        } else {
            c.legs.first().copied()
        };
        let engine = leg
            .filter(|l| l.host_media)
            .and_then(|l| match l.transport {
                Transport::Libp2p => p2p_of(&msg["p2p"]).map(Action::EngineAnswerP2p),
                Transport::Webrtc => msg["sdp"]
                    .as_str()
                    .map(|sdp| Action::EngineAnswer(sdp.to_owned())),
            });
        actions.extend(engine);
        actions.push(Action::ToWindow(msg));
        actions
    }

    pub fn from_window(&mut self, text: &str) -> Vec<Action> {
        let Some(msg) = parse(text) else {
            return Vec::new();
        };
        // a releasing window is done (TASK-103): only for the call it was told `end` of
        if msg["ev"] == "released" {
            if self
                .closing
                .as_ref()
                .is_some_and(|id| msg["call"] == id.as_str())
            {
                self.closing = None;
                return vec![Action::Close];
            }
            return Vec::new();
        }
        if self.setup.is_some() {
            return self.setup_window_says(&msg);
        }
        match msg["ev"].as_str() {
            Some("ready") => {
                if let Some(c) = &mut self.current {
                    c.ready = true;
                }
                self.send_open()
            }
            // a host-media window is controls only: these two are for the host
            Some("accept") if self.is_current(&msg) => {
                let Some(c) = self.current.as_mut() else {
                    return Vec::new();
                };
                // an enable call starts on `enable`, which is its Accept
                if c.enable.is_some() {
                    return Vec::new();
                }
                if let Some(offer) = c.offer.take() {
                    return vec![Action::StartEngine(
                        c.id.clone(),
                        Some(offer),
                        false,
                        c.audio.clone(),
                    )];
                }
                match (&c.access, &c.p2p_offer) {
                    (Some(access), Some(_)) => vec![Action::StartLibp2p(
                        c.id.clone(),
                        access.clone(),
                        c.p2p_offer.take(),
                        false,
                        c.audio.clone(),
                    )],
                    _ => Vec::new(),
                }
            }
            // the user pressed "Enable … and answer": the page turns the setting on, the transport starts
            Some("enable") if self.is_current(&msg) => {
                let Some(c) = self.current.as_mut() else {
                    return Vec::new();
                };
                let Some(t) = c.enable.filter(|_| !c.enabled) else {
                    return Vec::new();
                };
                c.enabled = true;
                let mut actions = vec![Action::ToPage(msg)];
                match t {
                    // `rust` answers now; the webview window answers itself
                    Transport::Webrtc => actions.extend(c.offer.take().map(|o| {
                        Action::StartEngine(c.id.clone(), Some(o), false, c.audio.clone())
                    })),
                    Transport::Libp2p => {
                        c.needs_node = true;
                        actions.push(Action::NeedNode(c.id.clone()));
                    }
                }
                actions
            }
            // the window's video verdict (TASK-096): the host's alone, the first one counts; it releases the engine's
            // offer or answer, marked voice when it says no
            Some("video") if self.is_current(&msg) => {
                let Some(ok) = msg["ok"].as_bool() else {
                    return Vec::new();
                };
                let Some(c) = self.current.as_mut().filter(|c| c.awaits_verdict()) else {
                    return Vec::new();
                };
                c.video = Some(ok);
                c.held
                    .take()
                    .map(|m| Action::ToPage(with_verdict(m, ok)))
                    .into_iter()
                    .collect()
            }
            // the window's Devices menu (TASK-099): the page keeps the choice, the host's engines switch
            Some("devices") if self.is_current(&msg) => {
                let Some(devices) = msg.get("devices").and_then(devices_of) else {
                    return Vec::new();
                };
                let Some(c) = self.current.as_mut() else {
                    return Vec::new();
                };
                c.audio = audio_choice(&devices);
                c.devices = devices.clone();
                let told = json!({ "v": 1, "ev": "devices", "call": c.id, "devices": devices });
                let mut actions = vec![Action::ToPage(told)];
                if c.legs.iter().any(|l| l.host_media) {
                    actions.push(Action::EngineDevices(c.audio.clone()));
                }
                actions
            }
            // the native devices, for a call whose audio the host carries
            Some("list")
                if self.is_current(&msg)
                    && self
                        .current
                        .as_ref()
                        .is_some_and(|c| c.legs.iter().any(|l| l.host_media)) =>
            {
                self.list().into_iter().collect()
            }
            Some("mute") if self.is_current(&msg) => match msg["on"].as_bool() {
                Some(on) => vec![Action::EngineMute(on)],
                None => Vec::new(),
            },
            // the microphone goes off at once, not when the page's `end` comes back
            Some("decline" | "hangup") if self.is_current(&msg) => {
                vec![Action::StopEngine(None), Action::ToPage(msg)]
            }
            // a libp2p window on a local node asks the user, and keeps the grant it got
            Some("node_approve") if self.is_current(&msg) => {
                let local = self.window_local_url();
                match (msg["ui"].as_str(), local) {
                    (Some(ui), Some(url)) if is_approval_url(ui, &url) => {
                        vec![Action::OpenApproval(ui.to_owned())]
                    }
                    _ => Vec::new(),
                }
            }
            Some("node_token") if self.is_current(&msg) && self.window_local_url().is_some() => {
                match &msg["token"] {
                    Value::Null => vec![Action::StoreToken(Client::Window, None)],
                    Value::String(t) if is_token(t) => {
                        vec![Action::StoreToken(Client::Window, Some(t.clone()))]
                    }
                    _ => Vec::new(),
                }
            }
            Some("offer" | "answer" | "connected" | "frame" | "report" | "hide" | "error")
                if self.is_current(&msg) =>
            {
                vec![Action::ToPage(msg)]
            }
            _ => Vec::new(),
        }
    }

    /// The local node's URL when the current call has a libp2p leg in the window (Windows) or window video (TASK-096)
    /// on a local node.
    fn window_local_url(&self) -> Option<String> {
        self.current
            .as_ref()
            .filter(|c| {
                c.leg(Transport::Libp2p)
                    .is_some_and(|l| !l.host_media || c.window_video)
            })
            .and_then(|c| c.local_url().map(str::to_owned))
    }

    /// The `open` message (and what must follow it), once the window can take it and it is complete.
    fn send_open(&mut self) -> Vec<Action> {
        let Some(c) = self.current.as_mut().filter(|c| c.ready && !c.holds_open()) else {
            return Vec::new();
        };
        let Some(open) = c.open.take() else {
            return Vec::new();
        };
        [Action::ToWindow(open)]
            .into_iter()
            .chain(c.after_open.drain(..).map(Action::ToWindow))
            .collect()
    }

    /// The node for `call` is there: the native engine reaches it with `engine`, the call window (its libp2p leg on
    /// Windows, window video elsewhere) with `window`, its own grant. `None` when that call is over or has no libp2p
    /// leg.
    pub fn node_ready(
        &mut self,
        call: &str,
        engine: &NodeAccess,
        window: Option<&NodeAccess>,
    ) -> Option<Vec<Action>> {
        let c = self.current.as_mut().filter(|c| c.id == call)?;
        let leg = c.leg(Transport::Libp2p)?;
        if !c.needs_node {
            return Some(Vec::new()); // told once
        }
        if !leg.host_media && window.is_none() {
            return self.node_failed(call, "the call window cannot reach rtc-node");
        }
        c.needs_node = false;
        c.access = Some(engine.clone());
        let access = engine;
        let mut actions = Vec::new();
        if leg.host_media {
            if c.dual {
                // a dual caller's libp2p offer, its microphone at the answer
                actions.push(Action::StartLibp2p(
                    c.id.clone(),
                    access.clone(),
                    None,
                    true,
                    c.audio.clone(),
                ));
            } else if c.enable.is_some() {
                // the user enabled libp2p to answer: that was the Accept
                let offer = c.p2p_offer.take();
                actions.push(Action::StartLibp2p(
                    c.id.clone(),
                    access.clone(),
                    offer,
                    false,
                    c.audio.clone(),
                ));
            } else if !c.callee {
                // a caller's microphone starts now, a callee's at Accept
                actions.push(Action::StartLibp2p(
                    c.id.clone(),
                    access.clone(),
                    None,
                    false,
                    c.audio.clone(),
                ));
            }
        }
        // the window's own session: its libp2p leg (Windows), or window video beside the native engine; window video
        // without one gets no node, and its verdict says no
        if let Some(window) = window.filter(|_| !leg.host_media || c.window_video) {
            if let Some(open) = &mut c.open {
                // the window has not had its `open`: it carries the node (in `also` for a dual call's libp2p leg)
                node_fields(if c.dual { &mut open["also"] } else { open }, window);
            } else {
                let mut node = json!({ "v": 1, "op": "node", "call": c.id });
                node_fields(&mut node, window);
                actions.push(Action::ToWindow(node));
            }
        }
        actions.extend(self.send_open());
        Some(actions)
    }

    /// rtc-node is downloading: the window may show how far it is.
    pub fn node_progress(&self, call: &str, received: u64, total: Option<u64>) -> Option<Action> {
        let c = self.current.as_ref()?;
        (c.id == call && c.ready).then(|| {
            Action::ToWindow(json!({ "v": 1, "op": "progress", "call": call, "received": received, "total": total }))
        })
    }

    /// The id of the current call while it waits for its node.
    pub fn waiting_for_node(&self) -> Option<&str> {
        self.current
            .as_ref()
            .filter(|c| c.needs_node)
            .map(|c| c.id.as_str())
    }

    /// rtc-node could not be had: the page hears why and ends the call, or, for a dual call's libp2p leg before the
    /// answer, drops that leg (`drop`) and goes on with the other.
    pub fn node_failed(&mut self, call: &str, why: &str) -> Option<Vec<Action>> {
        let c = self.current.as_mut().filter(|c| c.id == call)?;
        let msg = error(&c.id, "libp2p", &format!("libp2p is not available: {why}"));
        if !c.legs_open() {
            return Some(vec![Action::ToPage(msg)]);
        }
        if c.leg(Transport::Libp2p).is_none() {
            return Some(Vec::new());
        }
        c.needs_node = false;
        Some(vec![
            Action::StopEngine(Some(Transport::Libp2p)),
            Action::ToPage(tagged(msg, Some(Transport::Libp2p))),
        ])
    }

    /// What the host's engine (`rust` or native libp2p) of `call` and `transport` reports, as the messages the page
    /// and the window know. A dropped leg's late events are dropped too. A window-video call's libp2p offer or answer
    /// waits for the window's video verdict (TASK-096).
    pub fn engine_event(
        &mut self,
        call: &str,
        transport: Transport,
        event: crate::call_audio::Event,
    ) -> Vec<Action> {
        // what the engine opened: for the window only, the newest one counts
        if let crate::call_audio::Event::Devices(opened) = &event {
            return match self
                .current
                .as_mut()
                .filter(|c| c.id == call && c.leg(transport).is_some())
            {
                Some(c) => c.tell_window_latest(device_state(call, opened)),
                None => Vec::new(),
            };
        }
        let actions = self.engine_actions(call, transport, event);
        let Some(c) = self
            .current
            .as_mut()
            .filter(|c| c.id == call && c.window_video && transport == Transport::Libp2p)
        else {
            return actions;
        };
        let mut out = Vec::with_capacity(actions.len());
        for action in actions {
            match action {
                // the leg broke before the answer: what it held goes with it
                Action::StopEngine(Some(Transport::Libp2p)) => {
                    c.held = None;
                    out.push(action);
                }
                Action::ToPage(m) if m["ev"] == "offer" || m["ev"] == "answer" => match c.video {
                    Some(ok) => out.push(Action::ToPage(with_verdict(m, ok))),
                    None => c.held = Some(m),
                },
                other => out.push(other),
            }
        }
        out
    }

    fn engine_actions(
        &self,
        call: &str,
        transport: Transport,
        event: crate::call_audio::Event,
    ) -> Vec<Action> {
        use crate::call_audio::{Desc, Event};
        let Some(c) = self
            .current
            .as_ref()
            .filter(|c| c.id == call && c.leg(transport).is_some())
        else {
            return Vec::new();
        };
        let tag = c.dual.then_some(transport);
        let page = |ev: &str| Action::ToPage(json!({ "v": 1, "ev": ev, "call": call }));
        let desc = |ev: &str, desc: Desc| {
            let msg = match desc {
                Desc::Sdp(sdp) => json!({ "v": 1, "ev": ev, "call": call, "sdp": sdp }),
                Desc::P2p { peer_id, hint } => {
                    json!({ "v": 1, "ev": ev, "call": call, "p2p": { "peerId": peer_id, "hint": hint } })
                }
            };
            Action::ToPage(tagged(msg, tag))
        };
        let state = |state: &str, message: Option<&str>| {
            Action::ToWindow(
                json!({ "v": 1, "op": "state", "call": call, "state": state, "message": message }),
            )
        };
        // before a dual call's answer a broken leg is dropped, the other one lives on: the window is not told
        let leg_failed = |code: &str, why: &str| {
            vec![
                Action::StopEngine(Some(transport)),
                Action::ToPage(tagged(error(call, code, why), tag)),
            ]
        };
        match event {
            Event::Offer(d) => vec![desc("offer", d)],
            Event::Answer(d) => vec![desc("answer", d)],
            Event::Connected => vec![state("connected", None), page("connected")],
            Event::Disconnected => vec![state("disconnected", None)],
            Event::Failed if c.legs_open() => leg_failed("failed", "The connection failed"),
            Event::Error(why) if c.legs_open() => leg_failed("devices", &why),
            Event::Failed => vec![
                state("failed", None),
                Action::ToPage(tagged(
                    json!({ "v": 1, "ev": "hangup", "call": call, "reason": "failed" }),
                    tag,
                )),
            ],
            Event::Error(why) => vec![
                state("failed", Some(&why)),
                Action::ToPage(tagged(error(call, "devices", &why), tag)),
            ],
            // a local node asks the user: its own page only
            Event::Approval(ui) => {
                let open = c
                    .local_url()
                    .filter(|url| is_approval_url(&ui, url))
                    .map(|_| Action::OpenApproval(ui));
                open.into_iter().chain([state("approval", None)]).collect()
            }
            Event::Token(token) if c.local_url().is_some() => {
                vec![Action::StoreToken(Client::Native, token)]
            }
            Event::Token(_) => Vec::new(),
            Event::Devices(_) => Vec::new(), // `engine_event`'s
        }
    }

    /// The user closed the call window: the page hangs up, and the window goes, after releasing when it has its
    /// `open` (TASK-103). Closed again while it releases, it goes now.
    pub fn closed_by_user(&mut self) -> Vec<Action> {
        if self.setup.is_some() {
            return self.close_setup();
        }
        let Some(c) = self.current.take() else {
            self.closing = None;
            return vec![Action::Close];
        };
        let closed = Action::ToPage(json!({ "v": 1, "ev": "closed", "call": c.id }));
        let mut actions = self.release_window(c);
        match actions.first() {
            // the page hears it as the engines stop, before the window's release
            Some(Action::StopEngine(_)) => actions.insert(1, closed),
            _ => actions.push(closed),
        }
        actions
    }

    /// Carry out `actions` in order with `act`. A window that cannot be opened ends the call, so what was queued after
    /// it (the microphone, `rtc-node`) must not start: the page's `end` would no longer reach it. Returns what the page
    /// then has to hear.
    pub fn perform(
        &mut self,
        actions: Vec<Action>,
        mut act: impl FnMut(Action) -> Result<(), String>,
    ) -> Option<Value> {
        for action in actions {
            if let Err(why) = act(action) {
                // a list asked for in this round never runs
                self.listing = false;
                if let Some(c) = self.current.take() {
                    return Some(error(&c.id, "window", &why));
                }
                return self.setup.take().map(|_| error(SETUP, "window", &why));
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const OPEN: &str = r#"{"v":1,"op":"open","call":"aa","backend":"webview","node":"ws://evil"}"#;

    fn opened() -> Relay {
        let mut relay = Relay::default();
        assert_eq!(relay.from_page(OPEN, &["webview"]), [Action::Open]);
        relay
    }

    #[test]
    fn open_is_held_until_ready_and_carries_no_node() {
        let mut relay = opened();
        let held = relay.from_window(r#"{"v":1,"ev":"ready"}"#);
        let [Action::ToWindow(msg)] = held.as_slice() else {
            panic!("{held:?}");
        };
        assert_eq!(msg["op"], "open");
        assert!(msg.get("node").is_none());
        assert!(relay.from_window(r#"{"v":1,"ev":"ready"}"#).is_empty());
    }

    #[test]
    fn a_second_call_is_busy_and_an_unknown_backend_unsupported() {
        let mut relay = opened();
        let second = r#"{"v":1,"op":"open","call":"bb","backend":"webview"}"#;
        let reply = relay.from_page(second, &["webview"]);
        assert!(
            matches!(&reply[..], [Action::ToPage(m)] if m["code"] == "busy" && m["call"] == "bb")
        );
        let reply = Relay::default().from_page(OPEN, &[]);
        assert!(matches!(&reply[..], [Action::ToPage(m)] if m["code"] == "unsupported"));
    }

    #[test]
    fn only_the_current_call_gets_through() {
        let mut relay = opened();
        for stale in [
            r#"{"v":1,"op":"end","call":"bb"}"#,
            r#"{"v":1,"op":"answer","call":"bb"}"#,
        ] {
            assert!(relay.from_page(stale, &["webview"]).is_empty());
        }
        assert!(
            relay
                .from_window(r#"{"v":1,"ev":"offer","call":"bb"}"#)
                .is_empty()
        );
        assert!(
            relay
                .from_window(r#"{"v":1,"ev":"closed","call":"aa"}"#)
                .is_empty()
        ); // host-made only
        assert!(
            relay
                .from_window(r#"{"ev":"offer","call":"aa"}"#)
                .is_empty()
        ); // no version
        let offer = relay.from_window(r#"{"v":1,"ev":"offer","call":"aa","sdp":"x"}"#);
        assert!(matches!(&offer[..], [Action::ToPage(m)] if m["sdp"] == "x"));
        let answer = relay.from_page(r#"{"v":1,"op":"answer","call":"aa"}"#, &["webview"]);
        assert!(matches!(&answer[..], [Action::ToWindow(_)]));
        // never `ready`, so it never had its `open` and holds nothing: it goes at once (TASK-103 releases the others)
        assert_eq!(
            relay.from_page(r#"{"v":1,"op":"end","call":"aa"}"#, &[]),
            [Action::Close]
        );
        assert!(relay.from_page(r#"{"v":1,"op":"reset"}"#, &[]).is_empty());
    }

    #[test]
    fn closing_the_window_tells_the_page_once() {
        // a window without its `open` goes at once (a ready one releases first, TASK-103)
        let mut relay = opened();
        let actions = relay.closed_by_user();
        assert!(
            matches!(&actions[..], [Action::Close, Action::ToPage(m)] if m["ev"] == "closed" && m["call"] == "aa")
        );
        assert_eq!(relay.closed_by_user(), [Action::Close]);
        assert_eq!(
            opened().from_page(r#"{"v":1,"op":"reset"}"#, &[]),
            [Action::Close]
        );
    }

    #[test]
    fn the_debug_spike_outlives_the_page_s_reset() {
        let mut relay = Relay::default();
        relay.from_page(&OPEN.replace("\"aa\"", "\"spike\""), &["webview"]);
        let actions = relay.from_page(r#"{"v":1,"op":"reset"}"#, &[]);
        assert_eq!(actions.is_empty(), cfg!(debug_assertions));
    }

    #[test]
    fn oversized_messages_are_dropped() {
        let big = format!(
            r#"{{"v":1,"op":"reset","x":"{}"}}"#,
            "a".repeat(MAX_MESSAGE_BYTES)
        );
        assert!(opened().from_page(&big, &["webview"]).is_empty());
    }

    fn access(local: bool) -> NodeAccess {
        NodeAccess {
            url: "ws://127.0.0.1:7700/v3".into(),
            token: Some("tok".into()),
            local,
        }
    }

    #[test]
    fn a_libp2p_open_waits_for_both_the_window_and_the_node() {
        let open = r#"{"v":1,"op":"open","call":"aa","backend":"libp2p","node":"ws://evil"}"#;
        let mut relay = Relay::default();
        assert_eq!(
            relay.from_page(open, &["libp2p"]),
            [Action::Open, Action::NeedNode("aa".into())]
        );
        assert!(relay.busy());
        assert_eq!(relay.waiting_for_node(), Some("aa"));
        assert!(relay.from_window(r#"{"v":1,"ev":"ready"}"#).is_empty());
        assert!(
            relay
                .node_ready("bb", &access(false), Some(&access(false)))
                .is_none()
        );
        assert!(relay.node_failed("bb", "no").is_none());
        assert!(matches!(
            relay.node_progress("aa", 1, None),
            Some(Action::ToWindow(m)) if m["op"] == "progress"
        ));
        let sent = relay
            .node_ready("aa", &access(false), Some(&access(false)))
            .unwrap();
        let [Action::ToWindow(m)] = &sent[..] else {
            panic!("{sent:?}");
        };
        assert_eq!(m["node"], "ws://127.0.0.1:7700/v3");
        assert_eq!(m["nodeToken"], "tok");
        assert!(m.get("nodeLocal").is_none() && m.get("hostMedia").is_none());
        assert_eq!(relay.waiting_for_node(), None);
        assert_eq!(
            relay.node_ready("aa", &access(false), Some(&access(false))),
            Some(vec![]),
            "once"
        );

        // the other way round: node first, then the window; a local node may challenge
        let mut relay = Relay::default();
        relay.from_page(open, &["libp2p"]);
        assert_eq!(
            relay.node_ready("aa", &access(true), Some(&access(true))),
            Some(vec![])
        );
        let sent = relay.from_window(r#"{"v":1,"ev":"ready"}"#);
        assert!(
            matches!(&sent[..], [Action::ToWindow(m)] if m["node"] == "ws://127.0.0.1:7700/v3" && m["nodeLocal"] == true)
        );
        assert_eq!(
            relay.node_failed("aa", "no").map(|a| match &a[..] {
                [Action::ToPage(m)] => m["code"].clone(),
                other => panic!("{other:?}"),
            }),
            Some("libp2p".into())
        );
        // a local node without a window grant yet: no token
        let mut relay = Relay::default();
        relay.from_page(open, &["libp2p"]);
        relay.from_window(r#"{"v":1,"ev":"ready"}"#);
        let bare = NodeAccess {
            token: None,
            ..access(true)
        };
        let sent = relay.node_ready("aa", &bare, Some(&bare)).unwrap();
        assert!(matches!(&sent[..], [Action::ToWindow(m)] if m.get("nodeToken").is_none()));
    }

    #[test]
    fn the_page_cannot_set_host_fields() {
        for backend in ["webview", "rust", "libp2p"] {
            let open = format!(
                r#"{{"v":1,"op":"open","call":"aa","backend":"{backend}","node":"ws://evil","nodeToken":"x","nodeLocal":true,"hostMedia":true}}"#
            );
            let mut relay = Relay::default();
            relay.from_page(&open, &[backend]);
            let mut sent = relay.from_window(r#"{"v":1,"ev":"ready"}"#);
            let bare = NodeAccess {
                token: None,
                ..access(false)
            };
            match relay.node_ready("aa", &bare, Some(&bare)) {
                Some(more) => sent.extend(more),
                None => assert_ne!(backend, "libp2p", "only libp2p calls take a node"),
            }
            let [Action::ToWindow(msg)] = &sent[..] else {
                panic!("{backend}: {sent:?}");
            };
            assert!(
                msg.get("nodeToken").is_none() && msg.get("nodeLocal").is_none(),
                "{backend}: {msg}"
            );
            assert_ne!(msg["node"], "ws://evil", "{backend}");
            // on this relay (Windows' behaviour) only the rust backend carries its media in the host
            assert_eq!(msg["hostMedia"] == true, backend == "rust", "{backend}");
        }
    }

    #[test]
    fn a_native_libp2p_caller_starts_at_node_ready_and_a_callee_at_accept() {
        let caller =
            r#"{"v":1,"op":"open","call":"aa","backend":"libp2p","role":"caller","media":"audio"}"#;
        let mut relay = Relay::new(true);
        assert_eq!(
            relay.from_page(caller, &["libp2p"]),
            [Action::Open, Action::NeedNode("aa".into())]
        );
        relay.from_window(r#"{"v":1,"ev":"ready"}"#);
        let sent = relay
            .node_ready("aa", &access(false), Some(&access(false)))
            .unwrap();
        let [
            Action::StartLibp2p(call, a, None, false, _),
            Action::ToWindow(open),
        ] = &sent[..]
        else {
            panic!("{sent:?}");
        };
        assert_eq!((call.as_str(), a), ("aa", &access(false)));
        assert_eq!(open["hostMedia"], true);
        assert!(
            open.get("node").is_none() && open.get("nodeToken").is_none(),
            "no token for the window"
        );
        // the callee's answer goes to the engine and the window
        let answer = relay.from_page(
            r#"{"v":1,"op":"answer","call":"aa","p2p":{"peerId":"12D3B","hint":"rtc1.b"},"media":"audio"}"#,
            &["libp2p"],
        );
        let p2p = P2p {
            peer_id: "12D3B".into(),
            hint: "rtc1.b".into(),
        };
        assert!(
            matches!(&answer[..], [Action::EngineAnswerP2p(p), Action::ToWindow(_)] if *p == p2p)
        );
        assert_eq!(
            relay.from_window(r#"{"v":1,"ev":"mute","call":"aa","on":true}"#),
            [Action::EngineMute(true)]
        );

        let callee = r#"{"v":1,"op":"open","call":"bb","backend":"libp2p","role":"callee","p2p":{"peerId":"12D3A","hint":""}}"#;
        let mut relay = Relay::new(true);
        relay.from_page(callee, &["libp2p"]);
        relay.from_window(r#"{"v":1,"ev":"ready"}"#);
        let sent = relay
            .node_ready("bb", &access(true), Some(&access(true)))
            .unwrap();
        assert!(
            matches!(&sent[..], [Action::ToWindow(m)] if m["hostMedia"] == true),
            "{sent:?}"
        );
        let accept = r#"{"v":1,"ev":"accept","call":"bb"}"#;
        let offer = P2p {
            peer_id: "12D3A".into(),
            hint: String::new(),
        };
        assert_eq!(
            relay.from_window(accept),
            [Action::StartLibp2p(
                "bb".into(),
                access(true),
                Some(offer),
                false,
                AudioChoice::default()
            )]
        );
        assert!(relay.from_window(accept).is_empty(), "once");
        let hangup = relay.from_window(r#"{"v":1,"ev":"hangup","call":"bb"}"#);
        assert!(matches!(
            &hangup[..],
            [Action::StopEngine(None), Action::ToPage(_)]
        ));
    }

    #[test]
    fn a_window_on_a_local_node_may_ask_the_user_and_keep_its_grant() {
        let open = r#"{"v":1,"op":"open","call":"aa","backend":"libp2p"}"#;
        let approve =
            |ui: &str| format!(r#"{{"v":1,"ev":"node_approve","call":"aa","ui":"{ui}"}}"#);
        let token = |t: &str| format!(r#"{{"v":1,"ev":"node_token","call":"aa","token":{t}}}"#);

        let mut relay = Relay::default();
        relay.from_page(open, &["libp2p"]);
        relay.node_ready("aa", &access(true), Some(&access(true)));
        assert_eq!(
            relay.from_window(&approve("http://127.0.0.1:7700/approve/1")),
            [Action::OpenApproval(
                "http://127.0.0.1:7700/approve/1".into()
            )]
        );
        for bad in [
            "http://evil.example:7700/approve/1",
            "http://127.0.0.1:7701/approve/1",
            "file:///etc/passwd",
        ] {
            assert!(relay.from_window(&approve(bad)).is_empty(), "{bad}");
        }
        assert_eq!(
            relay.from_window(&token(r#""grant""#)),
            [Action::StoreToken(Client::Window, Some("grant".into()))]
        );
        assert_eq!(
            relay.from_window(&token("null")),
            [Action::StoreToken(Client::Window, None)]
        );
        assert!(relay.from_window(&token(r#""has space""#)).is_empty());
        assert!(relay.from_window(&token("7")).is_empty());
        let stale = r#"{"v":1,"ev":"node_token","call":"zz","token":"t"}"#;
        assert!(relay.from_window(stale).is_empty());

        // the built-in node: nothing to approve or keep
        let mut relay = Relay::default();
        relay.from_page(open, &["libp2p"]);
        relay.node_ready("aa", &access(false), Some(&access(false)));
        assert!(
            relay
                .from_window(&approve("http://127.0.0.1:7700/approve/1"))
                .is_empty()
        );
        assert!(relay.from_window(&token(r#""grant""#)).is_empty());

        // a native call's window is controls only: the engine asks, not the window
        let mut relay = Relay::new(true);
        relay.from_page(open, &["libp2p"]);
        relay.node_ready("aa", &access(true), Some(&access(true)));
        assert!(relay.from_window(&token(r#""grant""#)).is_empty());
    }

    #[test]
    fn native_engine_events_ask_the_user_and_keep_the_grant() {
        use crate::call_audio::{Desc, Event};
        let caller = r#"{"v":1,"op":"open","call":"aa","backend":"libp2p","role":"caller"}"#;
        let mut relay = Relay::new(true);
        relay.from_page(caller, &["libp2p"]);
        relay.node_ready("aa", &access(true), Some(&access(true)));
        let asked = relay.engine_event(
            "aa",
            Transport::Libp2p,
            Event::Approval("http://127.0.0.1:7700/approve/9".into()),
        );
        assert!(matches!(
            &asked[..],
            [Action::OpenApproval(ui), Action::ToWindow(m)] if ui.ends_with("/approve/9") && m["state"] == "approval"
        ));
        let evil = relay.engine_event(
            "aa",
            Transport::Libp2p,
            Event::Approval("http://evil.example/".into()),
        );
        assert!(matches!(&evil[..], [Action::ToWindow(m)] if m["state"] == "approval"));
        assert_eq!(
            relay.engine_event("aa", Transport::Libp2p, Event::Token(Some("t".into()))),
            [Action::StoreToken(Client::Native, Some("t".into()))]
        );
        assert_eq!(
            relay.engine_event("aa", Transport::Libp2p, Event::Token(None)),
            [Action::StoreToken(Client::Native, None)]
        );
        let offer = relay.engine_event(
            "aa",
            Transport::Libp2p,
            Event::Offer(Desc::P2p {
                peer_id: "12D3A".into(),
                hint: "rtc1.a".into(),
            }),
        );
        assert!(matches!(
            &offer[..],
            [Action::ToPage(m)] if m["ev"] == "offer" && m["p2p"] == json!({"peerId":"12D3A","hint":"rtc1.a"}) && m.get("sdp").is_none()
        ));

        // the built-in node keeps no grant
        let mut relay = Relay::new(true);
        relay.from_page(caller, &["libp2p"]);
        relay.node_ready("aa", &access(false), Some(&access(false)));
        assert!(
            relay
                .engine_event("aa", Transport::Libp2p, Event::Token(Some("t".into())))
                .is_empty()
        );
    }

    #[test]
    fn rust_windows_are_controls_only() {
        let mut relay = Relay::default();
        relay.from_page(
            r#"{"v":1,"op":"open","call":"aa","backend":"rust","role":"caller"}"#,
            &["rust"],
        );
        assert!(!relay.busy(), "not a libp2p call");
        let sent = relay.from_window(r#"{"v":1,"ev":"ready"}"#);
        assert!(matches!(&sent[..], [Action::ToWindow(m)] if m["hostMedia"] == true));
    }

    #[test]
    fn a_rust_caller_s_engine_starts_at_open_and_a_callee_s_at_accept() {
        let caller = r#"{"v":1,"op":"open","call":"aa","backend":"rust","role":"caller"}"#;
        let mut relay = Relay::default();
        assert_eq!(
            relay.from_page(caller, &["rust"]),
            [
                Action::Open,
                Action::StartEngine("aa".into(), None, false, AudioChoice::default())
            ]
        );
        let answer = relay.from_page(r#"{"v":1,"op":"answer","call":"aa","sdp":"x"}"#, &["rust"]);
        assert!(matches!(
            &answer[..],
            [Action::EngineAnswer(s), Action::ToWindow(_)] if s == "x"
        ));

        let callee =
            r#"{"v":1,"op":"open","call":"bb","backend":"rust","role":"callee","offer":"o"}"#;
        let mut relay = Relay::default();
        assert_eq!(relay.from_page(callee, &["rust"]), [Action::Open]);
        assert_eq!(
            relay.from_window(r#"{"v":1,"ev":"mute","call":"bb","on":true}"#),
            [Action::EngineMute(true)]
        );
        let accept = r#"{"v":1,"ev":"accept","call":"bb"}"#;
        assert_eq!(
            relay.from_window(accept),
            [Action::StartEngine(
                "bb".into(),
                Some("o".into()),
                false,
                AudioChoice::default()
            )]
        );
        assert!(relay.from_window(accept).is_empty()); // once
        let hangup = relay.from_window(r#"{"v":1,"ev":"hangup","call":"bb"}"#);
        assert!(matches!(
            &hangup[..],
            [Action::StopEngine(None), Action::ToPage(_)]
        ));
    }

    #[test]
    fn only_a_rust_callee_s_accept_starts_an_engine() {
        let mut relay = opened();
        assert!(
            relay
                .from_window(r#"{"v":1,"ev":"accept","call":"aa"}"#)
                .is_empty()
        );
    }

    #[test]
    fn engine_events_reach_only_their_own_call() {
        use crate::call_audio::{Desc, Event};
        let mut relay = opened();
        assert!(
            relay
                .engine_event("bb", Transport::Webrtc, Event::Connected)
                .is_empty()
        );
        // a transport this call does not have
        assert!(
            relay
                .engine_event("aa", Transport::Libp2p, Event::Connected)
                .is_empty()
        );
        let offer =
            relay.engine_event("aa", Transport::Webrtc, Event::Offer(Desc::Sdp("s".into())));
        assert!(matches!(&offer[..], [Action::ToPage(m)] if m["ev"] == "offer" && m["sdp"] == "s"));
        let failed = relay.engine_event("aa", Transport::Webrtc, Event::Failed);
        assert!(matches!(
            &failed[..],
            [Action::ToWindow(_), Action::ToPage(m)] if m["ev"] == "hangup" && m["reason"] == "failed"
        ));
    }

    #[test]
    fn a_window_that_cannot_open_starts_neither_microphone_nor_node() {
        for backend in ["rust", "libp2p"] {
            let open = format!(
                r#"{{"v":1,"op":"open","call":"aa","backend":"{backend}","role":"caller"}}"#
            );
            let mut relay = Relay::default();
            let actions = relay.from_page(&open, &[backend]);
            assert_eq!(actions.len(), 2);
            let mut done = Vec::new();
            let told = relay.perform(actions, |a| {
                done.push(a);
                Err("no window".into())
            });
            assert_eq!(done, [Action::Open]);
            assert!(told.is_some_and(|m| m["code"] == "window" && m["call"] == "aa"));
            // the call is over: the next one is not "busy"
            assert_eq!(relay.from_page(&open, &[backend])[0], Action::Open);
        }
    }

    // TASK-095: dual callers, enable-and-answer

    const ALL: &[&str] = &["webview", "rust", "libp2p"];

    fn dual(backend: &str) -> String {
        format!(
            r#"{{"v":1,"op":"open","call":"aa","backend":"{backend}","role":"caller","media":"audio","also":"libp2p"}}"#
        )
    }

    fn ready(relay: &mut Relay) -> Vec<Action> {
        relay.from_window(r#"{"v":1,"ev":"ready"}"#)
    }

    fn p2p(peer: &str) -> P2p {
        P2p {
            peer_id: peer.into(),
            hint: "rtc1.x".into(),
        }
    }

    #[test]
    fn a_dual_open_needs_a_webrtc_caller_and_libp2p_here() {
        let unsupported = |open: &str, backends: &[&str]| {
            let reply = Relay::default().from_page(open, backends);
            matches!(&reply[..], [Action::ToPage(m)] if m["code"] == "unsupported")
        };
        assert!(unsupported(&dual("libp2p"), ALL), "libp2p beside libp2p");
        assert!(
            unsupported(&dual("webview"), &["webview", "rust"]),
            "no libp2p here"
        );
        assert!(unsupported(
            &dual("webview").replace("caller", "callee"),
            ALL
        ));
        assert!(
            unsupported(&dual("webview").replace(r#""role":"caller","#, ""), ALL),
            "role named"
        );
        for also in [
            r#""webview""#,
            r#""rust""#,
            "true",
            r#"{"backend":"rust"}"#,
            "[]",
        ] {
            let open = dual("webview").replace(r#""libp2p"}"#, &format!("{also}}}"));
            assert!(unsupported(&open, ALL), "{open}");
        }
        let both = dual("webview").replace(r#""also""#, r#""enable":"webrtc","also""#);
        assert!(unsupported(&both, ALL), "also and enable");

        // Windows: both legs in the window; the node is fetched at once, nothing captures
        let mut relay = Relay::default();
        assert_eq!(
            relay.from_page(&dual("webview"), ALL),
            [Action::Open, Action::NeedNode("aa".into())]
        );
        assert!(relay.busy());
        // Linux: the rust leg offers deferred, the native libp2p leg once the node is there
        let mut relay = Relay::new(true);
        assert_eq!(
            relay.from_page(&dual("rust"), &["rust", "libp2p"]),
            [
                Action::Open,
                Action::StartEngine("aa".into(), None, true, AudioChoice::default()),
                Action::NeedNode("aa".into())
            ]
        );
        assert_eq!(
            relay
                .node_ready("aa", &access(false), Some(&access(false)))
                .unwrap(),
            [Action::StartLibp2p(
                "aa".into(),
                access(false),
                None,
                true,
                AudioChoice::default()
            )]
        );
        let sent = ready(&mut relay);
        let [Action::ToWindow(open)] = &sent[..] else {
            panic!("{sent:?}");
        };
        assert_eq!(open["hostMedia"], true);
        assert_eq!(open["also"], json!({"backend":"libp2p","hostMedia":true}));
    }

    #[test]
    fn the_page_cannot_set_host_fields_inside_also_or_anywhere_else() {
        let evil = r#""node":"ws://evil","nodeToken":"x","nodeLocal":true,"hostMedia":true"#;
        let open = format!(
            r#"{{"v":1,"op":"open","call":"aa","backend":"webview","role":"caller",{evil},"also":{{"backend":"libp2p",{evil}}}}}"#
        );
        let bare = NodeAccess {
            token: None,
            ..access(false)
        };
        // the window is ready first: the dual open is not held for the node, `node` follows
        let mut relay = Relay::default();
        relay.from_page(&open, ALL);
        let sent = ready(&mut relay);
        let [Action::ToWindow(msg)] = &sent[..] else {
            panic!("{sent:?}");
        };
        for field in HOST_FIELDS {
            assert!(msg.get(field).is_none(), "{field}: {msg}");
        }
        assert_eq!(
            msg["also"],
            json!({"backend":"libp2p"}),
            "nothing of the page's also"
        );
        let sent = relay.node_ready("aa", &bare, Some(&bare)).unwrap();
        assert_eq!(
            sent,
            [Action::ToWindow(
                json!({"v":1,"op":"node","call":"aa","node":"ws://127.0.0.1:7700/v3"})
            )]
        );
        // the node first: it goes into `also`, not the top level
        let mut relay = Relay::default();
        relay.from_page(&open, ALL);
        assert_eq!(
            relay.node_ready("aa", &access(true), Some(&access(true))),
            Some(vec![])
        );
        let sent = ready(&mut relay);
        let [Action::ToWindow(msg)] = &sent[..] else {
            panic!("{sent:?}");
        };
        assert!(msg.get("node").is_none() && msg.get("nodeToken").is_none());
        assert_eq!(
            msg["also"],
            json!({"backend":"libp2p","node":"ws://127.0.0.1:7700/v3","nodeToken":"tok","nodeLocal":true})
        );
        // nothing else the page sends carries them to the window
        let node = format!(r#"{{"v":1,"op":"node","call":"aa",{evil}}}"#);
        assert!(
            relay.from_page(&node, ALL).is_empty(),
            "op node is the host's"
        );
        for op in ["verdict", "peer_setup", "drop"] {
            let msg = format!(r#"{{"v":1,"op":"{op}","call":"aa","transport":"libp2p",{evil}}}"#);
            for a in relay.from_page(&msg, ALL) {
                if let Action::ToWindow(m) = a {
                    for field in HOST_FIELDS {
                        assert!(m.get(field).is_none(), "{op} {field}: {m}");
                    }
                }
            }
        }
        let mut relay = Relay::default();
        relay.from_page(&open, ALL);
        let answer =
            format!(r#"{{"v":1,"op":"answer","call":"aa","transport":"webrtc","sdp":"s",{evil}}}"#);
        let sent = relay.from_page(&answer, ALL);
        let Some(Action::ToWindow(m)) = sent.last() else {
            panic!("{sent:?}");
        };
        for field in HOST_FIELDS {
            assert!(m.get(field).is_none(), "answer {field}: {m}");
        }
    }

    #[test]
    fn a_dual_caller_s_answer_keeps_the_chosen_leg_and_stops_the_other() {
        // Linux, libp2p chosen
        let mut relay = Relay::new(true);
        relay.from_page(&dual("rust"), &["rust", "libp2p"]);
        relay.node_ready("aa", &access(false), Some(&access(false)));
        let answer = r#"{"v":1,"op":"answer","call":"aa","transport":"libp2p","p2p":{"peerId":"12D3B","hint":"rtc1.x"},"media":"audio"}"#;
        let sent = relay.from_page(answer, &["rust", "libp2p"]);
        assert!(
            matches!(&sent[..], [
                Action::StopEngine(Some(Transport::Webrtc)),
                Action::EngineAnswerP2p(p),
                Action::ToWindow(m),
            ] if *p == p2p("12D3B") && m["transport"] == "libp2p"),
            "{sent:?}"
        );
        assert!(relay.busy(), "the libp2p leg won");
        assert!(
            relay.from_page(answer, &["rust", "libp2p"]).is_empty(),
            "chosen once"
        );
        assert!(
            relay
                .engine_event("aa", Transport::Webrtc, crate::call_audio::Event::Connected)
                .is_empty(),
            "the stopped leg's late events are dropped"
        );

        // WebRTC chosen: the libp2p leg goes, and with it the call's hold on the node
        let mut relay = Relay::new(true);
        relay.from_page(&dual("rust"), &["rust", "libp2p"]);
        let answer = r#"{"v":1,"op":"answer","call":"aa","transport":"webrtc","sdp":"s"}"#;
        let sent = relay.from_page(answer, &["rust", "libp2p"]);
        assert!(
            matches!(&sent[..], [
                Action::StopEngine(Some(Transport::Libp2p)),
                Action::EngineAnswer(s),
                Action::ToWindow(_),
            ] if s == "s"),
            "{sent:?}"
        );
        assert!(!relay.busy());
        assert_eq!(relay.waiting_for_node(), None);
        assert_eq!(
            relay.node_ready("aa", &access(false), Some(&access(false))),
            None,
            "no libp2p leg left"
        );

        // Windows, all in the window: only the losing leg's stop (for the node) and the answer
        let mut relay = Relay::default();
        relay.from_page(&dual("webview"), ALL);
        // a page that left the transport out: the description says which
        let sent = relay.from_page(r#"{"v":1,"op":"answer","call":"aa","sdp":"s"}"#, ALL);
        assert!(
            matches!(
                &sent[..],
                [
                    Action::StopEngine(Some(Transport::Libp2p)),
                    Action::ToWindow(_)
                ]
            ),
            "{sent:?}"
        );
        // neither or both descriptions, or a transport the call does not offer: no choice
        for bad in [
            r#"{"v":1,"op":"answer","call":"aa"}"#,
            r#"{"v":1,"op":"answer","call":"aa","sdp":"s","p2p":{"peerId":"p","hint":""}}"#,
            r#"{"v":1,"op":"answer","call":"aa","transport":"carrier-pigeon","sdp":"s"}"#,
        ] {
            let mut relay = Relay::default();
            relay.from_page(&dual("webview"), ALL);
            assert!(relay.from_page(bad, ALL).is_empty(), "{bad}");
        }
    }

    #[test]
    fn a_dropped_leg_stops_and_the_window_hears_after_its_open() {
        let mut relay = Relay::default();
        relay.from_page(&dual("webview"), ALL);
        let drop = |t: &str| format!(r#"{{"v":1,"op":"drop","call":"aa","transport":"{t}"}}"#);
        // before the window is ready: held until its open
        assert_eq!(
            relay.from_page(&drop("libp2p"), ALL),
            [Action::StopEngine(Some(Transport::Libp2p))]
        );
        assert!(!relay.busy());
        assert_eq!(relay.waiting_for_node(), None);
        assert_eq!(
            relay.node_ready("aa", &access(false), Some(&access(false))),
            None
        );
        assert!(relay.from_page(&drop("libp2p"), ALL).is_empty(), "once");
        let sent = ready(&mut relay);
        assert!(
            matches!(&sent[..], [Action::ToWindow(o), Action::ToWindow(d)]
                if o["op"] == "open" && d == &json!({"v":1,"op":"drop","call":"aa","transport":"libp2p"})),
            "{sent:?}"
        );
        // after: at once
        let mut relay = Relay::new(true);
        relay.from_page(&dual("rust"), &["rust", "libp2p"]);
        ready(&mut relay);
        let sent = relay.from_page(&drop("webrtc"), &["rust", "libp2p"]);
        assert!(
            matches!(&sent[..], [Action::StopEngine(Some(Transport::Webrtc)), Action::ToWindow(d)] if d["op"] == "drop"),
            "{sent:?}"
        );
        assert!(relay.busy(), "the libp2p leg is left");
        // not in a single call, not after the choice, not an unknown transport
        assert!(opened().from_page(&drop("webrtc"), ALL).is_empty());
        let mut relay = Relay::default();
        relay.from_page(&dual("webview"), ALL);
        assert!(relay.from_page(&drop("tin-can"), ALL).is_empty());
        relay.from_page(r#"{"v":1,"op":"answer","call":"aa","transport":"libp2p","p2p":{"peerId":"p","hint":""}}"#, ALL);
        assert!(relay.from_page(&drop("libp2p"), ALL).is_empty());
    }

    #[test]
    fn a_dual_leg_fails_alone_until_the_answer() {
        use crate::call_audio::{Desc, Event};
        let mut relay = Relay::new(true);
        relay.from_page(&dual("rust"), &["rust", "libp2p"]);
        let offer =
            relay.engine_event("aa", Transport::Webrtc, Event::Offer(Desc::Sdp("s".into())));
        assert!(
            matches!(&offer[..], [Action::ToPage(m)] if m["ev"] == "offer" && m["transport"] == "webrtc" && m["sdp"] == "s"),
            "{offer:?}"
        );
        // the node cannot be had: the libp2p leg's error, no window state, the WebRTC leg lives
        let failed = relay.node_failed("aa", "offline").unwrap();
        assert!(
            matches!(&failed[..], [Action::StopEngine(Some(Transport::Libp2p)), Action::ToPage(m)]
                if m["ev"] == "error" && m["code"] == "libp2p" && m["transport"] == "libp2p"),
            "{failed:?}"
        );
        assert_eq!(relay.waiting_for_node(), None, "told once");
        // a WebRTC engine that breaks while ringing: its own error
        let failed = relay.engine_event("aa", Transport::Webrtc, Event::Error("no network".into()));
        assert!(
            matches!(&failed[..], [Action::StopEngine(Some(Transport::Webrtc)), Action::ToPage(m)]
                if m["ev"] == "error" && m["transport"] == "webrtc" && m["message"] == "no network"),
            "{failed:?}"
        );
        let failed = relay.engine_event("aa", Transport::Webrtc, Event::Failed);
        assert!(
            matches!(&failed[..], [Action::StopEngine(Some(Transport::Webrtc)), Action::ToPage(m)] if m["transport"] == "webrtc")
        );

        // after the answer the chosen leg is the call: as a single call, with its transport named
        let mut relay = Relay::new(true);
        relay.from_page(&dual("rust"), &["rust", "libp2p"]);
        relay.node_ready("aa", &access(false), Some(&access(false)));
        relay.from_page(r#"{"v":1,"op":"answer","call":"aa","transport":"libp2p","p2p":{"peerId":"p","hint":""}}"#, ALL);
        let failed = relay.engine_event("aa", Transport::Libp2p, Event::Failed);
        assert!(
            matches!(&failed[..], [Action::ToWindow(w), Action::ToPage(m)]
                if w["state"] == "failed" && m["ev"] == "hangup" && m["transport"] == "libp2p"),
            "{failed:?}"
        );
        // a single call's events stay as they were: no transport
        let mut relay = opened();
        let failed = relay.engine_event("aa", Transport::Webrtc, Event::Error("x".into()));
        assert!(
            matches!(&failed[..], [Action::ToWindow(_), Action::ToPage(m)] if m.get("transport").is_none())
        );
        let mut relay = Relay::default();
        relay.from_page(
            r#"{"v":1,"op":"open","call":"aa","backend":"libp2p","role":"caller"}"#,
            ALL,
        );
        assert!(
            matches!(&relay.node_failed("aa", "x").unwrap()[..], [Action::ToPage(m)] if m.get("transport").is_none())
        );
    }

    #[test]
    fn peer_setup_mute_and_hangup_in_a_dual_call() {
        let mut relay = Relay::new(true);
        relay.from_page(&dual("rust"), &["rust", "libp2p"]);
        assert_eq!(
            relay.from_page(r#"{"v":1,"op":"peer_setup","call":"aa","extra":1}"#, ALL),
            [Action::ToWindow(
                json!({"v":1,"op":"peer_setup","call":"aa"})
            )]
        );
        assert!(
            relay
                .from_page(r#"{"v":1,"op":"peer_setup","call":"bb"}"#, ALL)
                .is_empty()
        );
        assert_eq!(
            relay.from_window(r#"{"v":1,"ev":"mute","call":"aa","on":true}"#),
            [Action::EngineMute(true)]
        );
        let hangup = relay.from_window(r#"{"v":1,"ev":"hangup","call":"aa","transport":"webrtc"}"#);
        assert!(
            matches!(&hangup[..], [Action::StopEngine(None), Action::ToPage(m)] if m["transport"] == "webrtc")
        );
        let offer =
            relay.from_window(r#"{"v":1,"ev":"offer","call":"aa","transport":"webrtc","sdp":"s"}"#);
        assert!(matches!(&offer[..], [Action::ToPage(m)] if m["transport"] == "webrtc"));
    }

    fn enable_open(backend: &str, t: &str) -> String {
        format!(
            r#"{{"v":1,"op":"open","call":"bb","backend":"{backend}","role":"callee","enable":"{t}","offer":"o","p2p":{{"peerId":"12D3A","hint":"rtc1.x"}}}}"#
        )
    }

    #[test]
    fn an_enable_open_starts_nothing_until_the_user_enables() {
        for (open, backends) in [
            (enable_open("rust", "libp2p"), ALL),
            (enable_open("libp2p", "webrtc"), ALL),
            (enable_open("libp2p", "radio"), ALL),
            (
                enable_open("libp2p", "libp2p").replace("callee", "caller"),
                ALL,
            ),
        ] {
            let reply = Relay::default().from_page(&open, backends);
            assert!(
                matches!(&reply[..], [Action::ToPage(m)] if m["code"] == "unsupported"),
                "{open}"
            );
        }

        // native libp2p (Linux, macOS): no node until the click, then the engine answers at once
        let mut relay = Relay::new(true);
        assert_eq!(
            relay.from_page(&enable_open("libp2p", "libp2p"), ALL),
            [Action::Open]
        );
        assert!(!relay.busy());
        assert_eq!(relay.waiting_for_node(), None);
        let sent = ready(&mut relay);
        assert!(
            matches!(&sent[..], [Action::ToWindow(m)] if m["enable"] == "libp2p" && m["hostMedia"] == true),
            "not held for the node: {sent:?}"
        );
        let accept = r#"{"v":1,"ev":"accept","call":"bb"}"#;
        assert!(relay.from_window(accept).is_empty(), "enable is the accept");
        let enable = r#"{"v":1,"ev":"enable","call":"bb"}"#;
        let sent = relay.from_window(enable);
        assert!(
            matches!(&sent[..], [Action::ToPage(m), Action::NeedNode(c)] if m["ev"] == "enable" && c == "bb"),
            "{sent:?}"
        );
        assert!(relay.from_window(enable).is_empty(), "once");
        assert!(relay.busy());
        assert_eq!(relay.waiting_for_node(), Some("bb"));
        assert!(relay.node_progress("bb", 5, Some(10)).is_some());
        assert_eq!(
            relay
                .node_ready("bb", &access(false), Some(&access(false)))
                .unwrap(),
            [Action::StartLibp2p(
                "bb".into(),
                access(false),
                Some(p2p("12D3A")),
                false,
                AudioChoice::default()
            )]
        );
        assert!(relay.from_window(accept).is_empty(), "started once");

        // libp2p in the window (Windows): the window gets the node after its open
        let mut relay = Relay::default();
        relay.from_page(&enable_open("libp2p", "libp2p"), ALL);
        ready(&mut relay);
        relay.from_window(enable);
        assert_eq!(
            relay
                .node_ready("bb", &access(true), Some(&access(true)))
                .unwrap(),
            [Action::ToWindow(json!({
                "v":1,"op":"node","call":"bb","node":"ws://127.0.0.1:7700/v3","nodeToken":"tok","nodeLocal":true
            }))]
        );
        // a window on a local node may now ask the user
        assert_eq!(
            relay.from_window(
                r#"{"v":1,"ev":"node_approve","call":"bb","ui":"http://127.0.0.1:7700/approve/1"}"#
            ),
            [Action::OpenApproval(
                "http://127.0.0.1:7700/approve/1".into()
            )]
        );
        // and a failed node ends the call as in a single one
        assert!(
            matches!(&relay.node_failed("bb", "x").unwrap()[..], [Action::ToPage(m)] if m["code"] == "libp2p")
        );

        // WebRTC: `rust` answers at the click, the webview window answers itself
        let mut relay = Relay::default();
        assert_eq!(
            relay.from_page(&enable_open("rust", "webrtc"), ALL),
            [Action::Open]
        );
        assert!(relay.from_window(accept).is_empty());
        let sent = relay.from_window(enable);
        assert!(
            matches!(&sent[..], [Action::ToPage(_), Action::StartEngine(c, Some(o), false, _)] if c == "bb" && o == "o")
        );
        let mut relay = Relay::default();
        relay.from_page(&enable_open("webview", "webrtc"), ALL);
        assert!(matches!(
            &relay.from_window(enable)[..],
            [Action::ToPage(_)]
        ));
        // an ordinary call has no enable
        let mut relay = Relay::default();
        relay.from_page(
            r#"{"v":1,"op":"open","call":"bb","backend":"rust","role":"callee","offer":"o"}"#,
            ALL,
        );
        assert!(relay.from_window(enable).is_empty());
    }

    #[test]
    fn a_native_callee_s_accept_before_the_node_keeps_its_offer() {
        let callee = r#"{"v":1,"op":"open","call":"bb","backend":"libp2p","role":"callee","p2p":{"peerId":"12D3A","hint":"rtc1.x"}}"#;
        let mut relay = Relay::new(true);
        relay.from_page(callee, ALL);
        assert!(
            relay
                .from_window(r#"{"v":1,"ev":"accept","call":"bb"}"#)
                .is_empty()
        );
        relay.node_ready("bb", &access(false), Some(&access(false)));
        assert_eq!(
            relay.from_window(r#"{"v":1,"ev":"accept","call":"bb"}"#),
            [Action::StartLibp2p(
                "bb".into(),
                access(false),
                Some(p2p("12D3A")),
                false,
                AudioChoice::default()
            )]
        );
    }

    #[test]
    fn debug_info_reaches_the_window_of_the_current_call_only_with_known_fields() {
        let mut relay = Relay::new(true);
        relay.from_page(&dual("rust"), &["rust", "libp2p"]);
        ready(&mut relay);
        let me = "12D3KooWAbc";
        let debug = |call: &str, info: &str| {
            format!(r#"{{"v":1,"op":"debug","call":"{call}","info":{info}}}"#)
        };
        let full = format!(
            r#"{{"transport":"libp2p","me":"{me}","peer":"QmPeer9","confirmed":true,"path":"relayed","node":"ws://evil","html":"<b>x</b>"}}"#
        );
        assert_eq!(
            relay.from_page(&debug("aa", &full), ALL),
            [Action::ToWindow(json!({
                "v":1,"op":"debug","call":"aa",
                "info":{"transport":"libp2p","me":me,"peer":"QmPeer9","confirmed":true,"path":"relayed"}
            }))]
        );
        // bad values become null (confirmed false), missing ones too
        let long = "a".repeat(MAX_PEER_ID + 1);
        let bad = format!(
            r#"{{"transport":"carrier-pigeon","me":"{long}","peer":"<img src=x>","confirmed":"yes","path":7}}"#
        );
        let none = json!({"transport":null,"me":null,"peer":null,"confirmed":false,"path":null});
        for info in [bad.as_str(), "{}", r#"{"me":"","peer":null}"#] {
            let sent = relay.from_page(&debug("aa", info), ALL);
            assert!(
                matches!(&sent[..], [Action::ToWindow(m)] if m["info"] == none),
                "{info}: {sent:?}"
            );
        }
        let at_limit = "b".repeat(MAX_PEER_ID);
        let sent = relay.from_page(&debug("aa", &format!(r#"{{"peer":"{at_limit}"}}"#)), ALL);
        assert!(
            matches!(&sent[..], [Action::ToWindow(m)] if m["info"]["peer"] == at_limit.as_str())
        );
        // Debug mode off mid-call: the panel hides
        assert_eq!(
            relay.from_page(&debug("aa", "null"), ALL),
            [Action::ToWindow(
                json!({"v":1,"op":"debug","call":"aa","info":null})
            )]
        );
        // not for another call, not without an info object
        assert!(relay.from_page(&debug("bb", &full), ALL).is_empty());
        for info in [r#""12D3""#, "[]", "1"] {
            assert!(
                relay.from_page(&debug("aa", info), ALL).is_empty(),
                "{info}"
            );
        }
        assert!(
            relay
                .from_page(r#"{"v":1,"op":"debug","call":"aa"}"#, ALL)
                .is_empty()
        );
        assert!(
            Relay::default()
                .from_page(&debug("aa", &full), ALL)
                .is_empty(),
            "no call"
        );
    }

    #[test]
    fn a_debug_before_the_window_is_ready_arrives_after_the_open_and_only_the_newest() {
        let debug = |call: &str, transport: &str| {
            format!(
                r#"{{"v":1,"op":"debug","call":"{call}","info":{{"transport":"{transport}"}}}}"#
            )
        };
        let info = |transport: &str| json!({"transport":transport,"me":null,"peer":null,"confirmed":false,"path":null});
        // a WebRTC callee: the page's first (and only) debug comes right after its `open`
        let mut relay = Relay::default();
        let callee = r#"{"v":1,"op":"open","call":"aa","backend":"webview","role":"callee"}"#;
        assert_eq!(relay.from_page(callee, ALL), [Action::Open]);
        assert!(
            relay.from_page(&debug("aa", "libp2p"), ALL).is_empty(),
            "held"
        );
        assert!(
            relay.from_page(&debug("aa", "webrtc"), ALL).is_empty(),
            "held"
        );
        let sent = ready(&mut relay);
        let [Action::ToWindow(open), Action::ToWindow(told)] = &sent[..] else {
            panic!("{sent:?}");
        };
        assert_eq!(open["op"], "open");
        assert_eq!(
            told,
            &json!({"v":1,"op":"debug","call":"aa","info":info("webrtc")}),
            "the newest only"
        );
        // once the window has its `open`, at once
        assert_eq!(
            relay.from_page(&debug("aa", "libp2p"), ALL),
            [Action::ToWindow(
                json!({"v":1,"op":"debug","call":"aa","info":info("libp2p")})
            )]
        );

        // a dual caller: a `drop` queued with it keeps its place, Debug mode off replaces the waiting ids
        let mut relay = Relay::new(true);
        relay.from_page(&dual("rust"), &["rust", "libp2p"]);
        relay.from_page(&debug("aa", "webrtc"), ALL);
        relay.from_page(
            r#"{"v":1,"op":"drop","call":"aa","transport":"libp2p"}"#,
            ALL,
        );
        relay.from_page(r#"{"v":1,"op":"debug","call":"aa","info":null}"#, ALL);
        let sent = ready(&mut relay);
        let ops: Vec<_> = sent
            .iter()
            .map(|a| match a {
                Action::ToWindow(m) => m["op"].as_str().unwrap_or_default().to_owned(),
                other => panic!("{other:?}"),
            })
            .collect();
        assert_eq!(ops, ["open", "drop", "debug"]);
        assert!(matches!(&sent[2], Action::ToWindow(m) if m["info"].is_null()));

        // a single libp2p call: the window is ready but its `open` waits for the node, and so does the debug
        let mut relay = Relay::default();
        let libp2p = r#"{"v":1,"op":"open","call":"aa","backend":"libp2p","role":"callee"}"#;
        relay.from_page(libp2p, ALL);
        assert!(ready(&mut relay).is_empty());
        assert!(relay.from_page(&debug("aa", "libp2p"), ALL).is_empty());
        let sent = relay
            .node_ready("aa", &access(false), Some(&access(false)))
            .unwrap();
        assert!(
            matches!(&sent[..], [Action::ToWindow(o), Action::ToWindow(d)] if o["op"] == "open" && d["info"] == info("libp2p")),
            "{sent:?}"
        );
    }

    #[test]
    fn a_native_libp2p_engine_tells_the_page_its_peer_id() {
        use crate::call_audio::{Desc, Event};
        let mine = || Desc::P2p {
            peer_id: "12D3Me".into(),
            hint: "rtc1.me".into(),
        };
        // a dual caller: its libp2p leg's offer, named (the page's `me`)
        let mut relay = Relay::new(true);
        relay.from_page(&dual("rust"), &["rust", "libp2p"]);
        relay.node_ready("aa", &access(false), Some(&access(false)));
        let offer = relay.engine_event("aa", Transport::Libp2p, Event::Offer(mine()));
        assert!(
            matches!(&offer[..], [Action::ToPage(m)]
                if m["ev"] == "offer" && m["transport"] == "libp2p" && m["p2p"]["peerId"] == "12D3Me"),
            "{offer:?}"
        );
        // a callee: its answer
        let callee = r#"{"v":1,"op":"open","call":"bb","backend":"libp2p","role":"callee","p2p":{"peerId":"12D3A","hint":""}}"#;
        let mut relay = Relay::new(true);
        relay.from_page(callee, ALL);
        relay.node_ready("bb", &access(false), Some(&access(false)));
        let answer = relay.engine_event("bb", Transport::Libp2p, Event::Answer(mine()));
        assert!(
            matches!(&answer[..], [Action::ToPage(m)] if m["ev"] == "answer" && m["p2p"]["peerId"] == "12D3Me"),
            "{answer:?}"
        );
        // `connected` comes only through the signalled peer's channels (`PeerGate`): the page's `confirmed`
        let connected = relay.engine_event("bb", Transport::Libp2p, Event::Connected);
        assert!(
            matches!(&connected[..], [Action::ToWindow(_), Action::ToPage(m)] if m["ev"] == "connected")
        );
    }

    // TASK-096: window video beside the native libp2p engine

    /// The call window's own grant on the local node (the engine's is `access(true)`'s "tok").
    fn win() -> NodeAccess {
        NodeAccess {
            token: Some("wtok".into()),
            ..access(true)
        }
    }

    fn video(open: &str) -> String {
        open.replace(r#""media":"audio""#, r#""media":"video""#)
    }

    const VIDEO_CALLER: &str =
        r#"{"v":1,"op":"open","call":"aa","backend":"libp2p","role":"caller","media":"video"}"#;
    const VIDEO_CALLEE: &str = r#"{"v":1,"op":"open","call":"bb","backend":"libp2p","role":"callee","media":"video","p2p":{"peerId":"12D3A","hint":"rtc1.x"}}"#;

    fn verdict(call: &str, ok: &str) -> String {
        format!(r#"{{"v":1,"ev":"video","call":"{call}","ok":{ok}}}"#)
    }

    fn mine() -> crate::call_audio::Desc {
        crate::call_audio::Desc::P2p {
            peer_id: "12D3Me".into(),
            hint: "rtc1.me".into(),
        }
    }

    #[test]
    fn a_native_libp2p_video_leg_gets_window_video_and_the_window_s_own_node_access() {
        let window_fields =
            json!({"node":"ws://127.0.0.1:7700/v3","nodeToken":"wtok","nodeLocal":true});
        let has_window_fields = |m: &Value| {
            ["node", "nodeToken", "nodeLocal"]
                .iter()
                .all(|f| m[f] == window_fields[f])
        };
        // a single caller: the engine starts with its access, the held `open` carries the window's
        let mut relay = Relay::new(true);
        relay.from_page(VIDEO_CALLER, ALL);
        assert!(ready(&mut relay).is_empty(), "held for the node");
        let sent = relay.node_ready("aa", &access(true), Some(&win())).unwrap();
        let [
            Action::StartLibp2p(_, engine, None, false, _),
            Action::ToWindow(open),
        ] = &sent[..]
        else {
            panic!("{sent:?}");
        };
        assert_eq!(engine, &access(true), "the engine keeps the native grant");
        assert_eq!(open["hostMedia"], true);
        assert_eq!(open["windowVideo"], true);
        assert!(has_window_fields(open), "{open}");

        // a single callee: the same, the engine waits for Accept
        let mut relay = Relay::new(true);
        relay.from_page(VIDEO_CALLEE, ALL);
        ready(&mut relay);
        let sent = relay.node_ready("bb", &access(true), Some(&win())).unwrap();
        assert!(
            matches!(&sent[..], [Action::ToWindow(o)] if o["windowVideo"] == true && has_window_fields(o)),
            "{sent:?}"
        );
        assert_eq!(
            relay.from_window(r#"{"v":1,"ev":"accept","call":"bb"}"#),
            [Action::StartLibp2p(
                "bb".into(),
                access(true),
                Some(p2p("12D3A")),
                false,
                AudioChoice::default()
            )]
        );

        // a dual caller, the window first: `also` names window video, the node follows in `op: "node"`
        let mut relay = Relay::new(true);
        relay.from_page(&video(&dual("rust")), &["rust", "libp2p"]);
        let sent = ready(&mut relay);
        let [Action::ToWindow(open)] = &sent[..] else {
            panic!("{sent:?}");
        };
        assert!(
            open.get("windowVideo").is_none(),
            "the WebRTC leg is the host's"
        );
        assert_eq!(
            open["also"],
            json!({"backend":"libp2p","hostMedia":true,"windowVideo":true})
        );
        assert_eq!(
            relay.node_ready("aa", &access(true), Some(&win())).unwrap(),
            [
                Action::StartLibp2p(
                    "aa".into(),
                    access(true),
                    None,
                    true,
                    AudioChoice::default()
                ),
                Action::ToWindow(json!({
                    "v":1,"op":"node","call":"aa","node":"ws://127.0.0.1:7700/v3","nodeToken":"wtok","nodeLocal":true
                })),
            ]
        );
        // the node first: in `also`
        let mut relay = Relay::new(true);
        relay.from_page(&video(&dual("webview")), ALL);
        relay.node_ready("aa", &access(true), Some(&win()));
        let sent = ready(&mut relay);
        let [Action::ToWindow(open)] = &sent[..] else {
            panic!("{sent:?}");
        };
        assert!(open.get("node").is_none() && open.get("hostMedia").is_none());
        assert_eq!(open["also"]["windowVideo"], true);
        assert!(has_window_fields(&open["also"]), "{open}");

        // an enable callee: window video in its `open`, the node after the click
        let mut relay = Relay::new(true);
        relay.from_page(
            &enable_open("libp2p", "libp2p").replace(r#""role""#, r#""media":"video","role""#),
            ALL,
        );
        let sent = ready(&mut relay);
        assert!(
            matches!(&sent[..], [Action::ToWindow(o)] if o["windowVideo"] == true && o.get("node").is_none()),
            "{sent:?}"
        );
        relay.from_window(r#"{"v":1,"ev":"enable","call":"bb"}"#);
        let sent = relay.node_ready("bb", &access(true), Some(&win())).unwrap();
        assert!(
            matches!(&sent[..], [Action::StartLibp2p(_, a, Some(_), false, _), Action::ToWindow(n)]
                if *a == access(true) && n["op"] == "node" && has_window_fields(n)),
            "{sent:?}"
        );

        // no window access: window video gets no node (its verdict says no), the engine still starts
        let mut relay = Relay::new(true);
        relay.from_page(VIDEO_CALLER, ALL);
        ready(&mut relay);
        let sent = relay.node_ready("aa", &access(false), None).unwrap();
        assert!(
            matches!(&sent[..], [Action::StartLibp2p(..), Action::ToWindow(o)]
                if o["windowVideo"] == true && o.get("node").is_none()),
            "{sent:?}"
        );
        // a Windows window leg without one cannot work: the call hears why
        let mut relay = Relay::default();
        relay.from_page(VIDEO_CALLER, ALL);
        assert!(
            matches!(&relay.node_ready("aa", &access(false), None).unwrap()[..], [Action::ToPage(m)] if m["code"] == "libp2p")
        );

        // no window video: a voice call, Windows (its window carries all), a webrtc-only call
        for (native, open, backends) in [
            (true, VIDEO_CALLER.replace("video", "audio"), ALL),
            (true, VIDEO_CALLER.replace(r#","media":"video""#, ""), ALL),
            (true, dual("rust"), &["rust", "libp2p"][..]),
            (false, VIDEO_CALLER.to_owned(), ALL),
            (false, video(&dual("webview")), ALL),
            (true, VIDEO_CALLER.replace("libp2p", "rust"), ALL),
        ] {
            let mut relay = Relay::new(native);
            relay.from_page(&open, backends);
            let mut sent = ready(&mut relay);
            sent.extend(
                relay
                    .node_ready("aa", &access(true), Some(&win()))
                    .unwrap_or_default(),
            );
            for a in &sent {
                if let Action::ToWindow(m) = a {
                    assert!(
                        m.get("windowVideo").is_none() && m["also"].get("windowVideo").is_none(),
                        "{open}: {m}"
                    );
                    if native {
                        assert!(
                            m.get("node").is_none() && m["also"].get("node").is_none(),
                            "{open}: {m}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn the_page_cannot_set_window_video() {
        let evil = r#""windowVideo":true,"hostMedia":true,"node":"ws://evil""#;
        for (native, open, backends) in [
            (true, VIDEO_CALLER.replace("video", "audio"), ALL),
            (true, dual("rust"), &["rust", "libp2p"][..]),
            (false, VIDEO_CALLER.to_owned(), ALL),
            (false, video(&dual("webview")), ALL),
        ] {
            let open = open
                .replace(r#""call":"aa","#, &format!(r#""call":"aa",{evil},"#))
                .replace(
                    r#""also":"libp2p""#,
                    &format!(r#""also":{{"backend":"libp2p",{evil}}}"#),
                );
            let mut relay = Relay::new(native);
            relay.from_page(&open, backends);
            let mut sent = ready(&mut relay);
            sent.extend(
                relay
                    .node_ready("aa", &access(false), Some(&access(false)))
                    .unwrap_or_default(),
            );
            assert!(!sent.is_empty(), "{open}");
            for a in &sent {
                if let Action::ToWindow(m) = a {
                    assert!(m.get("windowVideo").is_none(), "{open}: {m}");
                    assert!(m["also"].get("windowVideo").is_none(), "{open}: {m}");
                    assert_ne!(m["node"], "ws://evil");
                }
            }
            // and nothing waits for a verdict the page could fake
            let offer = relay.engine_event(
                "aa",
                Transport::Libp2p,
                crate::call_audio::Event::Offer(mine()),
            );
            if native {
                assert!(
                    matches!(&offer[..], [Action::ToPage(m)] if m["ev"] == "offer" && m.get("media").is_none()),
                    "{open}: {offer:?}"
                );
            }
            assert!(relay.from_window(&verdict("aa", "false")).is_empty());
        }
        // nor a page `answer` that would reach the window
        let mut relay = Relay::new(true);
        relay.from_page(VIDEO_CALLER, ALL);
        let sent = relay.from_page(
            &format!(
                r#"{{"v":1,"op":"answer","call":"aa","p2p":{{"peerId":"p","hint":""}},{evil}}}"#
            ),
            ALL,
        );
        let Some(Action::ToWindow(m)) = sent.last() else {
            panic!("{sent:?}");
        };
        assert!(m.get("windowVideo").is_none() && m.get("hostMedia").is_none());
    }

    #[test]
    fn a_window_video_offer_waits_for_the_verdict_which_stays_with_the_host() {
        use crate::call_audio::Event;
        // a single caller, offer first: held, released as it was by a yes
        let mut relay = Relay::new(true);
        relay.from_page(VIDEO_CALLER, ALL);
        relay.node_ready("aa", &access(false), Some(&access(false)));
        assert!(
            relay
                .engine_event("aa", Transport::Libp2p, Event::Offer(mine()))
                .is_empty(),
            "held"
        );
        // not a verdict: no `ok`, a string, another call
        for bad in [
            r#"{"v":1,"ev":"video","call":"aa"}"#.to_owned(),
            verdict("aa", r#""yes""#),
            verdict("zz", "true"),
        ] {
            assert!(relay.from_window(&bad).is_empty(), "{bad}");
        }
        let sent = relay.from_window(&verdict("aa", "true"));
        assert_eq!(
            sent,
            [Action::ToPage(
                json!({"v":1,"ev":"offer","call":"aa","p2p":{"peerId":"12D3Me","hint":"rtc1.me"}})
            )],
            "the offer only, not the verdict"
        );
        assert!(
            relay.from_window(&verdict("aa", "false")).is_empty(),
            "the first counts"
        );
        // the engine's other events are not held
        assert!(matches!(
            &relay.engine_event("aa", Transport::Libp2p, Event::Connected)[..],
            [Action::ToWindow(_), Action::ToPage(m)] if m["ev"] == "connected"
        ));

        // a single caller, verdict first (no): the offer goes at once, marked voice
        let mut relay = Relay::new(true);
        relay.from_page(VIDEO_CALLER, ALL);
        relay.node_ready("aa", &access(false), Some(&access(false)));
        assert!(relay.from_window(&verdict("aa", "false")).is_empty());
        assert!(relay.from_window(&verdict("aa", "true")).is_empty());
        let offer = relay.engine_event("aa", Transport::Libp2p, Event::Offer(mine()));
        assert!(
            matches!(&offer[..], [Action::ToPage(m)] if m["ev"] == "offer" && m["media"] == "audio" && m.get("transport").is_none()),
            "{offer:?}"
        );

        // a callee: its engine's answer, held from Accept until the verdict
        let mut relay = Relay::new(true);
        relay.from_page(VIDEO_CALLEE, ALL);
        relay.node_ready("bb", &access(false), Some(&access(false)));
        relay.from_window(r#"{"v":1,"ev":"accept","call":"bb"}"#);
        assert!(
            relay
                .engine_event("bb", Transport::Libp2p, Event::Answer(mine()))
                .is_empty()
        );
        let sent = relay.from_window(&verdict("bb", "false"));
        assert!(
            matches!(&sent[..], [Action::ToPage(m)] if m["ev"] == "answer" && m["media"] == "audio" && m["p2p"]["peerId"] == "12D3Me"),
            "{sent:?}"
        );

        // an enable callee: the same after the click
        let mut relay = Relay::new(true);
        relay.from_page(
            &enable_open("libp2p", "libp2p").replace(r#""role""#, r#""media":"video","role""#),
            ALL,
        );
        relay.from_window(r#"{"v":1,"ev":"enable","call":"bb"}"#);
        relay.node_ready("bb", &access(false), Some(&access(false)));
        assert!(
            relay
                .engine_event("bb", Transport::Libp2p, Event::Answer(mine()))
                .is_empty()
        );
        let sent = relay.from_window(&verdict("bb", "true"));
        assert!(
            matches!(&sent[..], [Action::ToPage(m)] if m["ev"] == "answer" && m.get("media").is_none()),
            "{sent:?}"
        );

        // a dual caller: only the libp2p leg's offer waits, tagged with its transport
        let mut relay = Relay::new(true);
        relay.from_page(&video(&dual("rust")), &["rust", "libp2p"]);
        relay.node_ready("aa", &access(false), Some(&access(false)));
        let rtc = relay.engine_event(
            "aa",
            Transport::Webrtc,
            Event::Offer(crate::call_audio::Desc::Sdp("s".into())),
        );
        assert!(
            matches!(&rtc[..], [Action::ToPage(m)] if m["sdp"] == "s" && m.get("media").is_none())
        );
        assert!(
            relay
                .engine_event("aa", Transport::Libp2p, Event::Offer(mine()))
                .is_empty()
        );
        let sent = relay.from_window(&verdict("aa", "false"));
        assert!(
            matches!(&sent[..], [Action::ToPage(m)] if m["transport"] == "libp2p" && m["media"] == "audio"),
            "{sent:?}"
        );
    }

    #[test]
    fn a_dropped_libp2p_leg_forgets_what_it_held() {
        use crate::call_audio::Event;
        let held = |relay: &mut Relay| {
            relay.node_ready("aa", &access(false), Some(&access(false)));
            assert!(
                relay
                    .engine_event("aa", Transport::Libp2p, Event::Offer(mine()))
                    .is_empty()
            );
        };
        // the page drops it
        let mut relay = Relay::new(true);
        relay.from_page(&video(&dual("rust")), &["rust", "libp2p"]);
        ready(&mut relay);
        held(&mut relay);
        relay.from_page(
            r#"{"v":1,"op":"drop","call":"aa","transport":"libp2p"}"#,
            ALL,
        );
        assert!(relay.from_window(&verdict("aa", "true")).is_empty());
        // the answer chooses WebRTC
        let mut relay = Relay::new(true);
        relay.from_page(&video(&dual("rust")), &["rust", "libp2p"]);
        held(&mut relay);
        relay.from_page(
            r#"{"v":1,"op":"answer","call":"aa","transport":"webrtc","sdp":"s"}"#,
            ALL,
        );
        assert!(relay.from_window(&verdict("aa", "false")).is_empty());
        // the engine breaks before the answer
        let mut relay = Relay::new(true);
        relay.from_page(&video(&dual("rust")), &["rust", "libp2p"]);
        held(&mut relay);
        let failed = relay.engine_event("aa", Transport::Libp2p, Event::Error("no mic".into()));
        assert!(
            matches!(&failed[..], [Action::StopEngine(Some(Transport::Libp2p)), Action::ToPage(m)] if m["ev"] == "error"),
            "{failed:?}"
        );
        assert!(relay.from_window(&verdict("aa", "true")).is_empty());
    }

    #[test]
    fn window_video_asks_the_user_and_keeps_the_window_s_grant() {
        let approve =
            r#"{"v":1,"ev":"node_approve","call":"aa","ui":"http://127.0.0.1:7700/approve/1"}"#;
        let token = r#"{"v":1,"ev":"node_token","call":"aa","token":"grant"}"#;
        let mut relay = Relay::new(true);
        relay.from_page(VIDEO_CALLER, ALL);
        relay.node_ready("aa", &access(true), Some(&win()));
        assert_eq!(
            relay.from_window(approve),
            [Action::OpenApproval(
                "http://127.0.0.1:7700/approve/1".into()
            )]
        );
        assert_eq!(
            relay.from_window(token),
            [Action::StoreToken(Client::Window, Some("grant".into()))]
        );
        assert!(
            relay
                .from_window(&approve.replace("127.0.0.1:7700", "evil.example"))
                .is_empty()
        );
        // the built-in node: nothing to approve
        let mut relay = Relay::new(true);
        relay.from_page(VIDEO_CALLER, ALL);
        relay.node_ready("aa", &access(false), Some(&access(false)));
        assert!(relay.from_window(approve).is_empty() && relay.from_window(token).is_empty());
        // a dual caller whose libp2p leg is gone: neither
        let mut relay = Relay::new(true);
        relay.from_page(&video(&dual("rust")), &["rust", "libp2p"]);
        relay.node_ready("aa", &access(true), Some(&win()));
        relay.from_page(
            r#"{"v":1,"op":"drop","call":"aa","transport":"libp2p"}"#,
            ALL,
        );
        assert!(relay.from_window(approve).is_empty() && relay.from_window(token).is_empty());
    }

    #[test]
    fn no_call_page_means_no_calls() {
        assert!(backends(false).is_empty());
        assert!(backends(true).contains(&"rust"));
        assert_eq!(
            backends(true).contains(&"webview"),
            cfg!(any(windows, target_os = "macos"))
        );
    }

    #[test]
    fn each_desktop_offers_what_it_can() {
        let table: [(&str, &str, &[&str]); 7] = [
            ("windows", "x86_64", &["webview", "rust", "libp2p"]),
            ("windows", "aarch64", &["webview", "rust"]),
            ("macos", "aarch64", &["webview", "rust", "libp2p"]),
            ("macos", "x86_64", &["webview", "rust"]),
            ("linux", "x86_64", &["rust", "libp2p"]),
            ("linux", "aarch64", &["rust", "libp2p"]),
            ("linux", "riscv64", &["rust"]),
        ];
        for (os, arch, want) in table {
            assert_eq!(backends_on(os, arch, true), want, "{os}/{arch}");
            assert!(backends_on(os, arch, false).is_empty());
        }
        assert_eq!(audio_only_on("windows"), ["rust"]);
        assert_eq!(audio_only_on("linux"), ["rust", "libp2p"]);
        assert_eq!(audio_only_on("macos"), ["rust", "libp2p"]);
        assert_eq!(audio_only(), audio_only_on(std::env::consts::OS));
        // TASK-096: libp2p video in the call window where its audio is native
        assert!(video_in_window_on("windows").is_empty());
        assert_eq!(video_in_window_on("linux"), ["libp2p"]);
        assert_eq!(video_in_window_on("macos"), ["libp2p"]);
        assert_eq!(video_in_window(), video_in_window_on(std::env::consts::OS));
        assert_eq!(native_libp2p(), !cfg!(windows));
    }

    // TASK-099: device choice, native device lists, the device setup window

    const MIC2: &str = "0123456789abcdef";
    const SPK2: &str = "fedcba9876543210";

    fn native_list() -> NativeDeviceList {
        use crate::call_audio::NativeDevice;
        NativeDeviceList {
            inputs: vec![NativeDevice {
                id: "1111111111111111".into(),
                label: "Fake microphone 1".into(),
            }],
            outputs: vec![NativeDevice {
                id: SPK2.into(),
                label: "Fake speaker 2".into(),
            }],
        }
    }

    fn chosen() -> Value {
        json!({
            "audioIn": { "label": "Fake microphone 2", "native": MIC2 },
            "audioOut": { "label": "Fake speaker 2", "native": SPK2 },
            "videoIn": { "label": "Mock video device 2", "web": "cam-2" },
        })
    }

    fn mic2() -> AudioChoice {
        AudioChoice {
            input: Some(MIC2.into()),
            output: Some(SPK2.into()),
        }
    }

    fn with_devices(open: &str, devices: &Value) -> String {
        let mut msg: Value = serde_json::from_str(open).unwrap();
        msg["devices"] = devices.clone();
        msg.to_string()
    }

    #[test]
    fn devices_are_rebuilt_from_known_kinds_and_fields_only() {
        for junk in [json!(null), json!("x"), json!([1]), json!(7)] {
            assert_eq!(devices_of(&junk), None, "{junk}");
        }
        assert_eq!(devices_of(&json!({})), Some(json!({})));
        let got = devices_of(&json!({
            "audioIn": { "label": "  Mic 2 ", "web": "abc", "native": MIC2, "extra": 1 },
            "speakers": { "label": "x" },
            "node": "ws://evil",
            "hostMedia": true,
        }));
        assert_eq!(
            got,
            Some(json!({ "audioIn": { "label": "Mic 2", "web": "abc", "native": MIC2 } }))
        );
        let one = |r: Value| devices_of(&json!({ "videoIn": r })).unwrap()["videoIn"].clone();
        // labels: 1 to 128 characters after trimming, else the kind goes
        for bad in [
            json!(""),
            json!("   "),
            json!("x".repeat(129)),
            json!(5),
            json!(null),
        ] {
            assert_eq!(
                one(json!({ "label": bad, "web": "w" })),
                Value::Null,
                "{bad}"
            );
        }
        assert_eq!(one(json!("Cam")), Value::Null, "not an object");
        let wide = "é".repeat(128);
        assert_eq!(one(json!({ "label": wide }))["label"], wide.as_str());
        // web: 1 to 256 printable ASCII; native: 16 lowercase hex; a bad field goes, the kind stays
        let w256 = "w".repeat(256);
        assert_eq!(
            one(json!({ "label": "c", "web": w256 }))["web"],
            w256.as_str()
        );
        for bad in [
            json!(""),
            json!("w".repeat(257)),
            json!("a\nb"),
            json!("é"),
            json!(3),
        ] {
            assert_eq!(
                one(json!({ "label": "c", "web": bad })),
                json!({ "label": "c" })
            );
        }
        for bad in [
            json!("0123456789ABCDEF"),
            json!("0123456789abcde"),
            json!("0123456789abcdef0"),
            json!("0123456789abcdeg"),
            json!(1),
        ] {
            assert_eq!(
                one(json!({ "label": "c", "native": bad })),
                json!({ "label": "c" })
            );
        }
        assert_eq!(audio_choice(&chosen()), mic2());
        assert_eq!(audio_choice(&Value::Null), AudioChoice::default());
    }

    #[test]
    fn open_devices_are_rebuilt_reach_the_window_and_open_the_engine_s_audio() {
        let caller = r#"{"v":1,"op":"open","call":"aa","backend":"rust","role":"caller"}"#;
        let mut devices = chosen();
        devices["audioIn"]["node"] = "ws://evil".into();
        devices["junk"] = json!({ "label": "x" });
        let mut relay = Relay::default();
        assert_eq!(
            relay.from_page(&with_devices(caller, &devices), &["rust"]),
            [
                Action::Open,
                Action::StartEngine("aa".into(), None, false, mic2())
            ]
        );
        let sent = ready(&mut relay);
        let [Action::ToWindow(open)] = &sent[..] else {
            panic!("{sent:?}");
        };
        assert_eq!(open["devices"], chosen());
        // devices cannot carry host fields to the top
        let sneaky = json!({ "hostMedia": true, "node": "ws://evil", "windowVideo": true });
        let mut relay = Relay::default();
        relay.from_page(&with_devices(OPEN, &sneaky), &["webview"]);
        let sent = ready(&mut relay);
        let [Action::ToWindow(open)] = &sent[..] else {
            panic!("{sent:?}");
        };
        assert_eq!(open["devices"], json!({}));
        assert!(open.get("hostMedia").is_none() && open.get("node").is_none());
        // not an object: no devices at all (an old page's open, the window shows no Devices menu)
        let mut relay = Relay::default();
        relay.from_page(&with_devices(OPEN, &json!("x")), &["webview"]);
        let sent = ready(&mut relay);
        assert!(matches!(&sent[..], [Action::ToWindow(o)] if o.get("devices").is_none()));
        // a callee's engine opens the choice at Accept; native libp2p's too
        let callee =
            r#"{"v":1,"op":"open","call":"bb","backend":"rust","role":"callee","offer":"o"}"#;
        let mut relay = Relay::default();
        relay.from_page(&with_devices(callee, &chosen()), &["rust"]);
        assert_eq!(
            relay.from_window(r#"{"v":1,"ev":"accept","call":"bb"}"#),
            [Action::StartEngine(
                "bb".into(),
                Some("o".into()),
                false,
                mic2()
            )]
        );
        let caller =
            r#"{"v":1,"op":"open","call":"aa","backend":"libp2p","role":"caller","media":"audio"}"#;
        let mut relay = Relay::new(true);
        relay.from_page(&with_devices(caller, &chosen()), &["libp2p"]);
        let sent = relay.node_ready("aa", &access(false), None).unwrap();
        assert!(matches!(&sent[0], Action::StartLibp2p(_, _, None, false, c) if *c == mic2()));
        // a dual caller's two deferred legs
        let mut relay = Relay::new(true);
        let actions = relay.from_page(&with_devices(&dual("rust"), &chosen()), ALL);
        assert!(matches!(&actions[1], Action::StartEngine(_, None, true, c) if *c == mic2()));
        let sent = relay.node_ready("aa", &access(false), None).unwrap();
        assert!(matches!(&sent[0], Action::StartLibp2p(_, _, None, true, c) if *c == mic2()));
    }

    #[test]
    fn the_window_s_devices_reach_the_page_rebuilt_and_the_host_s_engines() {
        let callee =
            r#"{"v":1,"op":"open","call":"bb","backend":"rust","role":"callee","offer":"o"}"#;
        let mut relay = Relay::default();
        relay.from_page(callee, &["rust"]);
        ready(&mut relay);
        let mut devices = chosen();
        devices["audioIn"]["hostMedia"] = true.into();
        let ev = json!({ "v": 1, "ev": "devices", "call": "bb", "devices": devices }).to_string();
        let got = relay.from_window(&ev);
        assert_eq!(
            got,
            [
                Action::ToPage(
                    json!({ "v": 1, "ev": "devices", "call": "bb", "devices": chosen() })
                ),
                Action::EngineDevices(mic2()),
            ]
        );
        // the engine started later opens the window's choice
        assert_eq!(
            relay.from_window(r#"{"v":1,"ev":"accept","call":"bb"}"#),
            [Action::StartEngine(
                "bb".into(),
                Some("o".into()),
                false,
                mic2()
            )]
        );
        // junk, or another call's: nothing
        for bad in [
            r#"{"v":1,"ev":"devices","call":"bb","devices":"x"}"#,
            r#"{"v":1,"ev":"devices","call":"bb"}"#,
            r#"{"v":1,"ev":"devices","call":"zz","devices":{}}"#,
        ] {
            assert!(relay.from_window(bad).is_empty(), "{bad}");
        }
        // a webview call: the page keeps it, no engine
        let mut relay = opened();
        let ev = json!({ "v": 1, "ev": "devices", "call": "aa", "devices": chosen() }).to_string();
        assert!(
            matches!(&relay.from_window(&ev)[..], [Action::ToPage(m)] if m["devices"] == chosen())
        );
    }

    #[test]
    fn native_devices_are_listed_once_at_a_time_and_keep_the_call_s_choice() {
        let caller =
            r#"{"v":1,"op":"open","call":"aa","backend":"libp2p","role":"caller","media":"audio"}"#;
        let list = r#"{"v":1,"ev":"list","call":"aa"}"#;
        let mut relay = Relay::new(true);
        relay.from_page(&with_devices(caller, &chosen()), &["libp2p"]);
        ready(&mut relay);
        relay.node_ready("aa", &access(false), None);
        assert_eq!(relay.from_window(list), [Action::ListAudio]);
        assert!(relay.from_window(list).is_empty(), "one on its way");
        assert!(
            relay
                .from_window(r#"{"v":1,"ev":"list","call":"zz"}"#)
                .is_empty()
        );
        let sent = relay.audio_devices(&native_list());
        let [Action::ToWindow(m)] = &sent[..] else {
            panic!("{sent:?}");
        };
        assert_eq!(m["op"], "native_devices");
        assert_eq!(m["call"], "aa");
        // the chosen microphone is busy in this call (ALSA lists it no more): it stays an option; the speaker was there
        assert_eq!(
            m["list"],
            json!({
                "inputs": [
                    { "id": "1111111111111111", "label": "Fake microphone 1" },
                    { "id": MIC2, "label": "Fake microphone 2" },
                ],
                "outputs": [{ "id": SPK2, "label": "Fake speaker 2" }],
            })
        );
        assert_eq!(
            relay.from_window(list),
            [Action::ListAudio],
            "again once back"
        );
        // a webview call's audio is the window's: nothing to list here
        let mut relay = opened();
        assert!(
            relay
                .from_window(r#"{"v":1,"ev":"list","call":"aa"}"#)
                .is_empty()
        );
        // a list nobody waits for any more
        assert!(Relay::default().audio_devices(&native_list()).is_empty());
    }

    #[test]
    fn what_the_engine_opened_reaches_the_window_after_its_open_newest_only() {
        use crate::call_audio::Event;
        let caller = r#"{"v":1,"op":"open","call":"aa","backend":"rust","role":"caller"}"#;
        let mut relay = Relay::default();
        relay.from_page(caller, &["rust"]);
        let opened = |input: &str, fallback_input: bool| Opened {
            input: Some(input.into()),
            output: Some("default".into()),
            fallback_input,
            fallback_output: false,
        };
        // before the window is ready: held, the newest only
        assert!(
            relay
                .engine_event("aa", Transport::Webrtc, Event::Devices(opened("x", false)))
                .is_empty()
        );
        assert!(
            relay
                .engine_event(
                    "aa",
                    Transport::Webrtc,
                    Event::Devices(opened("default", true))
                )
                .is_empty()
        );
        let sent = ready(&mut relay);
        let [Action::ToWindow(open), Action::ToWindow(state)] = &sent[..] else {
            panic!("{sent:?}");
        };
        assert_eq!(open["op"], "open");
        assert_eq!(
            *state,
            json!({
                "v": 1, "op": "device_state", "call": "aa",
                "input": "default", "output": "default", "fallback": ["audioIn"],
            })
        );
        let sent = relay.engine_event("aa", Transport::Webrtc, Event::Devices(Opened::default()));
        assert!(
            matches!(&sent[..], [Action::ToWindow(m)] if m["fallback"] == json!([]) && m["input"].is_null())
        );
        // another call's, or a transport this call does not have
        assert!(
            relay
                .engine_event("zz", Transport::Webrtc, Event::Devices(Opened::default()))
                .is_empty()
        );
        assert!(
            relay
                .engine_event("aa", Transport::Libp2p, Event::Devices(Opened::default()))
                .is_empty()
        );
    }

    const SETUP_MSG: &str = r#"{"v":1,"op":"setup"}"#;

    fn setup_with(devices: &Value) -> String {
        json!({ "v": 1, "op": "setup", "devices": devices }).to_string()
    }

    #[test]
    fn the_setup_window_waits_for_ready_and_the_native_list() {
        // Linux: native audio (rust, libp2p), video in the window
        let mut relay = Relay::new(true);
        let mut devices = chosen();
        devices["node"] = "ws://evil".into();
        assert_eq!(
            relay.from_page(&setup_with(&devices), &["rust", "libp2p"]),
            [Action::Open, Action::ListAudio]
        );
        assert!(!relay.busy(), "setup is not a call");
        assert_eq!(relay.waiting_for_node(), None);
        assert!(ready(&mut relay).is_empty(), "the list is not in");
        let sent = relay.audio_devices(&native_list());
        let [Action::ToWindow(m)] = &sent[..] else {
            panic!("{sent:?}");
        };
        assert_eq!(
            *m,
            json!({
                "v": 1, "op": "setup", "call": "setup", "devices": chosen(),
                "native": list_json(&native_list()),
                "web": { "audio": false, "video": true },
            })
        );
        // the list first, then the window
        let mut relay = Relay::new(true);
        relay.from_page(SETUP_MSG, &["rust", "libp2p"]);
        assert!(relay.audio_devices(&native_list()).is_empty());
        let sent = ready(&mut relay);
        assert!(
            matches!(&sent[..], [Action::ToWindow(m)] if m["devices"] == json!({}) && m["native"]["inputs"][0]["label"] == "Fake microphone 1")
        );
        // Windows: webview audio and video, rust's native audio
        let mut relay = Relay::default();
        assert_eq!(
            relay.from_page(SETUP_MSG, ALL),
            [Action::Open, Action::ListAudio]
        );
        relay.audio_devices(&native_list());
        let sent = ready(&mut relay);
        assert!(
            matches!(&sent[..], [Action::ToWindow(m)] if m["web"] == json!({"audio": true, "video": true}))
        );
        // only the webview: no native list
        let mut relay = Relay::default();
        assert_eq!(relay.from_page(SETUP_MSG, &["webview"]), [Action::Open]);
        let sent = ready(&mut relay);
        assert!(
            matches!(&sent[..], [Action::ToWindow(m)] if m["native"].is_null() && m["web"]["audio"] == true)
        );
        // only rust: no video path
        let mut relay = Relay::new(true);
        relay.from_page(SETUP_MSG, &["rust"]);
        relay.audio_devices(&native_list());
        let sent = ready(&mut relay);
        assert!(
            matches!(&sent[..], [Action::ToWindow(m)] if m["web"] == json!({"audio": false, "video": false}))
        );
        // open once; no calls here, no setup
        assert!(relay.from_page(SETUP_MSG, &["rust"]).is_empty());
        let reply = Relay::default().from_page(SETUP_MSG, &[]);
        assert!(
            matches!(&reply[..], [Action::ToPage(m)] if m["code"] == "unsupported" && m["call"] == "setup")
        );
    }

    #[test]
    fn setup_is_refused_during_a_call_and_a_call_replaces_it() {
        let mut relay = opened();
        let reply = relay.from_page(SETUP_MSG, &["webview"]);
        assert!(
            matches!(&reply[..], [Action::ToPage(m)] if m["ev"] == "error" && m["code"] == "busy" && m["call"] == "setup")
        );
        let mut relay = Relay::default();
        relay.from_page(SETUP_MSG, &["webview"]);
        let actions = relay.from_page(OPEN, &["webview"]);
        assert_eq!(
            actions,
            [
                Action::Close,
                Action::ToPage(json!({ "v": 1, "ev": "closed", "call": "setup" })),
                Action::Open,
            ]
        );
        // the new window's ready brings the call's open
        assert!(matches!(&ready(&mut relay)[..], [Action::ToWindow(m)] if m["op"] == "open"));
        // "setup" is never a call's id
        let mut relay = Relay::default();
        let open = OPEN.replace(r#""aa""#, r#""setup""#);
        assert!(relay.from_page(&open, &["webview"]).is_empty());
        assert_eq!(relay.from_page(SETUP_MSG, &["webview"]), [Action::Open]);
    }

    #[test]
    fn the_setup_window_says_only_ready_devices_list_and_done() {
        let mut relay = Relay::new(true);
        relay.from_page(SETUP_MSG, &["rust", "libp2p"]);
        relay.audio_devices(&native_list());
        assert!(matches!(&ready(&mut relay)[..], [Action::ToWindow(_)]));
        let mut devices = chosen();
        devices["videoIn"]["web"] = "a\u{1}b".into();
        let ev =
            json!({ "v": 1, "ev": "devices", "call": "setup", "devices": devices }).to_string();
        let mut want = chosen();
        want["videoIn"] = json!({ "label": "Mock video device 2" });
        assert_eq!(
            relay.from_window(&ev),
            [Action::ToPage(
                json!({ "v": 1, "ev": "devices", "call": "setup", "devices": want })
            )],
            "rebuilt, no engine"
        );
        for other in [
            "frame",
            "report",
            "hide",
            "offer",
            "answer",
            "accept",
            "enable",
            "video",
            "mute",
            "hangup",
            "decline",
            "error",
            "connected",
            "node_approve",
            "node_token",
            "closed",
        ] {
            let msg = format!(r#"{{"v":1,"ev":"{other}","call":"setup","on":true,"ok":true}}"#);
            assert!(relay.from_window(&msg).is_empty(), "{other}");
        }
        assert!(
            relay
                .from_window(r#"{"v":1,"ev":"devices","call":"aa","devices":{}}"#)
                .is_empty()
        );
        assert_eq!(
            relay.from_window(r#"{"v":1,"ev":"list","call":"setup"}"#),
            [Action::ListAudio]
        );
        assert!(matches!(
            &relay.audio_devices(&native_list())[..],
            [Action::ToWindow(m)] if m["op"] == "native_devices" && m["call"] == "setup"
        ));
        let closed = || Action::ToPage(json!({ "v": 1, "ev": "closed", "call": "setup" }));
        assert_eq!(
            relay.from_window(r#"{"v":1,"ev":"done","call":"setup"}"#),
            [Action::Close, closed()]
        );
        assert!(
            relay
                .from_window(r#"{"v":1,"ev":"done","call":"setup"}"#)
                .is_empty()
        );
        // closed by the user, or by the page's reset
        let mut relay = Relay::default();
        relay.from_page(SETUP_MSG, &["webview"]);
        assert_eq!(relay.closed_by_user(), [Action::Close, closed()]);
        assert_eq!(relay.closed_by_user(), [Action::Close]);
        let mut relay = Relay::default();
        relay.from_page(SETUP_MSG, &["webview"]);
        assert_eq!(
            relay.from_page(r#"{"v":1,"op":"reset"}"#, &[]),
            [Action::Close]
        );
        assert_eq!(relay.from_page(SETUP_MSG, &["webview"]), [Action::Open]);
    }

    #[test]
    fn a_setup_window_that_cannot_open_tells_the_page_and_lists_nothing_more() {
        let mut relay = Relay::new(true);
        let actions = relay.from_page(SETUP_MSG, &["rust"]);
        let told = relay.perform(actions, |_| Err("no window".into()));
        assert!(told.is_some_and(|m| m["code"] == "window" && m["call"] == "setup"));
        // nothing on its way: the next setup lists again
        assert_eq!(
            relay.from_page(SETUP_MSG, &["rust"]),
            [Action::Open, Action::ListAudio]
        );
    }

    /// TASK-103: a call that ends while its window has its `open` gives the window a moment to release its media and
    /// rtc-node sessions (window video) before the host destroys it.
    #[test]
    fn a_page_end_lets_a_ready_window_release_first() {
        let mut relay = Relay::new(true);
        relay.from_page(VIDEO_CALLER, ALL);
        ready(&mut relay);
        let sent = relay.node_ready("aa", &access(true), Some(&win())).unwrap();
        assert!(
            sent.iter()
                .any(|a| matches!(a, Action::ToWindow(m) if m["op"] == "open" && m["windowVideo"] == true)),
            "{sent:?}"
        );
        let actions = relay.from_page(r#"{"v":1,"op":"end","call":"aa"}"#, ALL);
        assert!(
            actions
                .iter()
                .any(|a| matches!(a, Action::ToWindow(m) if m["op"] == "end" && m["call"] == "aa")),
            "the window hears the end: {actions:?}"
        );
        assert!(
            !actions.contains(&Action::Close),
            "not destroyed before it released: {actions:?}"
        );
    }

    /// A libp2p video caller on a native relay whose window has its `open` (window video, its own rtc-node session).
    fn window_video_call() -> Relay {
        let mut relay = Relay::new(true);
        relay.from_page(VIDEO_CALLER, ALL);
        ready(&mut relay);
        relay.node_ready("aa", &access(true), Some(&win())).unwrap();
        relay
    }

    fn end_of(call: &str) -> Action {
        Action::ToWindow(json!({ "v": 1, "op": "end", "call": call }))
    }

    fn released(call: &str) -> String {
        format!(r#"{{"v":1,"ev":"released","call":"{call}"}}"#)
    }

    const END: &str = r#"{"v":1,"op":"end","call":"aa"}"#;

    #[test]
    fn a_ready_window_hears_end_and_goes_on_its_released() {
        let mut relay = window_video_call();
        // the engines stop with the `end`, not at the `Close`
        assert_eq!(
            relay.from_page(END, ALL),
            [
                Action::StopEngine(None),
                end_of("aa"),
                Action::CloseSoon("aa".into())
            ]
        );
        assert!(
            !relay.busy(),
            "the call is over: a node stop may be decided"
        );
        assert!(
            relay.from_page(END, ALL).is_empty(),
            "the page's `end` once"
        );
        assert_eq!(relay.from_window(&released("aa")), [Action::Close]);
        assert!(relay.from_window(&released("aa")).is_empty(), "once");
        assert!(relay.close_due("aa").is_empty(), "its timer finds it gone");
        // a webview window (a Windows libp2p leg in the window) releases the same way
        let mut relay = opened();
        ready(&mut relay);
        assert_eq!(
            relay.from_page(END, &["webview"]),
            [
                Action::StopEngine(None),
                end_of("aa"),
                Action::CloseSoon("aa".into())
            ]
        );
        assert_eq!(relay.from_window(&released("aa")), [Action::Close]);
    }

    #[test]
    fn close_due_closes_once_and_a_stale_id_does_nothing() {
        let mut relay = window_video_call();
        relay.from_page(END, ALL);
        assert!(relay.close_due("bb").is_empty(), "another call's timer");
        assert_eq!(relay.close_due("aa"), [Action::Close]);
        assert!(relay.close_due("aa").is_empty());
        assert!(relay.from_window(&released("aa")).is_empty(), "too late");
        assert!(Relay::new(true).close_due("aa").is_empty());
    }

    #[test]
    fn a_stale_or_foreign_released_is_dropped() {
        // nothing releasing: a current call's window cannot end it with `released`
        let mut relay = window_video_call();
        assert!(relay.from_window(&released("aa")).is_empty());
        assert!(relay.busy(), "still on");
        relay.from_page(END, ALL);
        for other in [
            released("bb"),
            released("setup"),
            r#"{"v":1,"ev":"released"}"#.to_owned(),
            r#"{"ev":"released","call":"aa"}"#.to_owned(),
        ] {
            assert!(relay.from_window(&other).is_empty(), "{other}");
        }
        assert_eq!(relay.from_window(&released("aa")), [Action::Close]);
        // the setup window never releases
        let mut relay = Relay::default();
        relay.from_page(r#"{"v":1,"op":"setup"}"#, &["webview"]);
        assert!(relay.from_window(&released("setup")).is_empty());
    }

    #[test]
    fn a_window_without_its_open_goes_at_once() {
        // not ready yet
        let mut relay = Relay::new(true);
        relay.from_page(VIDEO_CALLER, ALL);
        assert_eq!(relay.from_page(END, ALL), [Action::Close]);
        // ready, its `open` held for the node
        let mut relay = Relay::new(true);
        relay.from_page(VIDEO_CALLER, ALL);
        assert!(ready(&mut relay).is_empty());
        assert_eq!(relay.from_page(END, ALL), [Action::Close]);
        assert!(relay.close_due("aa").is_empty(), "nothing releasing");
        // the user's close and the page's reset too
        let mut relay = Relay::new(true);
        relay.from_page(VIDEO_CALLER, ALL);
        assert!(matches!(
            &relay.closed_by_user()[..],
            [Action::Close, Action::ToPage(m)] if m["ev"] == "closed"
        ));
        let mut relay = Relay::new(true);
        relay.from_page(VIDEO_CALLER, ALL);
        assert_eq!(
            relay.from_page(r#"{"v":1,"op":"reset"}"#, ALL),
            [Action::Close]
        );
    }

    #[test]
    fn the_user_s_close_and_the_page_s_reset_let_a_ready_window_release() {
        let closed = Action::ToPage(json!({ "v": 1, "ev": "closed", "call": "aa" }));
        let mut relay = window_video_call();
        assert_eq!(
            relay.closed_by_user(),
            [
                Action::StopEngine(None),
                closed,
                end_of("aa"),
                Action::CloseSoon("aa".into())
            ]
        );
        // the page's `end` that follows is not current
        assert!(relay.from_page(END, ALL).is_empty());
        // closed again while it releases: it goes now, and its timer finds it gone
        assert_eq!(relay.closed_by_user(), [Action::Close]);
        assert!(relay.close_due("aa").is_empty());
        assert!(relay.from_window(&released("aa")).is_empty());

        let reset = r#"{"v":1,"op":"reset"}"#;
        let mut relay = window_video_call();
        assert_eq!(
            relay.from_page(reset, ALL),
            [
                Action::StopEngine(None),
                end_of("aa"),
                Action::CloseSoon("aa".into())
            ]
        );
        // a second reset (the page loading again) does not wait
        assert_eq!(relay.from_page(reset, ALL), [Action::Close]);
        assert!(relay.from_page(reset, ALL).is_empty());
        assert!(relay.close_due("aa").is_empty());
    }

    #[test]
    fn a_new_window_replaces_a_releasing_one_first() {
        let mut relay = window_video_call();
        relay.from_page(END, ALL);
        let next = VIDEO_CALLER.replace(r#""aa""#, r#""cc""#);
        assert_eq!(
            relay.from_page(&next, ALL),
            [Action::Close, Action::Open, Action::NeedNode("cc".into())]
        );
        assert!(relay.close_due("aa").is_empty(), "the old timer");
        assert!(relay.from_window(&released("aa")).is_empty());
        assert!(relay.busy(), "the new call holds the node");
        // a refused open leaves the releasing window alone
        let mut relay = window_video_call();
        relay.from_page(END, ALL);
        let refused = relay.from_page(&next, &["webview"]);
        assert!(matches!(&refused[..], [Action::ToPage(m)] if m["code"] == "unsupported"));
        assert_eq!(relay.from_window(&released("aa")), [Action::Close]);
        // the device setup window
        let mut relay = window_video_call();
        relay.from_page(END, ALL);
        assert_eq!(
            relay.from_page(r#"{"v":1,"op":"setup"}"#, &["webview"]),
            [Action::Close, Action::Open]
        );
        assert!(relay.close_due("aa").is_empty());
    }

    #[test]
    fn nothing_of_the_ended_call_gets_through_while_its_window_releases() {
        let mut relay = window_video_call();
        relay.from_page(END, ALL);
        use crate::call_audio::Event;
        for event in [
            Event::Connected,
            Event::Failed,
            Event::Offer(mine()),
            Event::Devices(Opened::default()),
        ] {
            assert!(
                relay
                    .engine_event("aa", Transport::Libp2p, event)
                    .is_empty(),
                "an engine already stopped"
            );
        }
        for ev in [
            "hangup", "decline", "offer", "frame", "mute", "accept", "devices", "list", "ready",
        ] {
            let msg = format!(r#"{{"v":1,"ev":"{ev}","call":"aa","on":true}}"#);
            assert!(relay.from_window(&msg).is_empty(), "{ev}");
        }
        assert!(relay.audio_devices(&native_list()).is_empty());
        assert!(
            relay
                .node_ready("aa", &access(true), Some(&win()))
                .is_none()
        );
        assert_eq!(relay.from_window(&released("aa")), [Action::Close]);
    }

    #[test]
    fn close_soon_is_carried_out_like_any_other_action() {
        let mut relay = window_video_call();
        let actions = relay.from_page(END, ALL);
        let mut done = Vec::new();
        assert!(
            relay
                .perform(actions, |a| {
                    done.push(a);
                    Ok(())
                })
                .is_none()
        );
        assert_eq!(done.last(), Some(&Action::CloseSoon("aa".into())));
        assert_eq!(relay.close_due("aa"), [Action::Close]);
    }
}
