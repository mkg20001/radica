//! Calls (TASK-084, TASK-092): the relay between the page, which signals and moderates, and the call window
//! (`call.html`), which captures and plays, or only shows the controls when the host carries the media (the `rust`
//! backend, and native libp2p on Linux and macOS). Every message is JSON with `v: 1`. This holds the one call and says
//! what to do; `web.rs` does it.

use serde_json::{Value, json};

use crate::call_libp2p::P2p;
use crate::rtc_client::NodeAccess;
use crate::rtc_host::{Client, is_approval_url, is_token};

/// The largest message either side may send (an offer, or one video frame).
pub const MAX_MESSAGE_BYTES: usize = 256 * 1024;

/// The open message's fields only the host may set: stripped from the page's.
const HOST_FIELDS: [&str; 4] = ["node", "nodeToken", "nodeLocal", "hostMedia"];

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

/// Whether libp2p call media runs in the host here (`call_libp2p.rs`) rather than in the call window.
pub fn native_libp2p() -> bool {
    !cfg!(windows)
}

#[derive(Debug, PartialEq)]
pub enum Action {
    /// Create the call window; its `ready` brings the `open` message.
    Open,
    /// Destroy the call window, which releases the microphone and camera.
    Close,
    /// This libp2p call needs rtc-node: `node_ready` or `node_failed` follows, now or once the node is up.
    NeedNode(String),
    /// The `rust` backend's engine (`call_rtc.rs`), which turns the microphone on. With an offer, it answers.
    StartEngine(String, Option<String>),
    EngineAnswer(String),
    /// The native libp2p engine (`call_libp2p.rs`), which turns the microphone on. With an offer, it answers.
    StartLibp2p(String, NodeAccess, Option<P2p>),
    EngineAnswerP2p(P2p),
    EngineMute(bool),
    StopEngine,
    /// Open a local rtc-node's approval page in the system browser (checked against the node's address).
    OpenApproval(String),
    /// Keep (or drop, None) a local rtc-node's grant for `Client`.
    StoreToken(Client, Option<String>),
    ToWindow(Value),
    ToPage(Value),
}

pub struct Relay {
    current: Option<Call>,
    /// libp2p media runs here, not in the call window (Linux, macOS).
    native_libp2p: bool,
}

/// Windows' behaviour: libp2p media in the call window.
impl Default for Relay {
    fn default() -> Self {
        Relay::new(false)
    }
}

struct Call {
    id: String,
    /// The `open` message, until the window is ready for it.
    open: Option<Value>,
    ready: bool,
    /// A libp2p call whose `open` still waits for its node.
    needs_node: bool,
    libp2p: bool,
    /// The host does the media (`rust`, native libp2p); the window is controls only.
    host_media: bool,
    /// A `rust` callee's offer, until Accept.
    offer: Option<String>,
    /// A native libp2p callee's offer, until Accept.
    p2p_offer: Option<P2p>,
    /// How this libp2p call reaches its node, once known.
    access: Option<NodeAccess>,
}

impl Call {
    /// The local node's URL, when this libp2p call uses one.
    fn local_url(&self) -> Option<&str> {
        self.access
            .as_ref()
            .filter(|a| a.local)
            .map(|a| a.url.as_str())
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

impl Relay {
    pub fn new(native_libp2p: bool) -> Self {
        Relay {
            current: None,
            native_libp2p,
        }
    }

    fn is_current(&self, msg: &Value) -> bool {
        self.current
            .as_ref()
            .is_some_and(|c| msg["call"] == c.id.as_str())
    }

    /// A libp2p call is current: its node must stay up.
    pub fn busy(&self) -> bool {
        self.current.as_ref().is_some_and(|c| c.libp2p)
    }

    pub fn from_page(&mut self, text: &str, backends: &[&str]) -> Vec<Action> {
        let Some(mut msg) = parse(text) else {
            return Vec::new();
        };
        match msg["op"].as_str() {
            Some("open") => {
                let Some(id) = msg["call"].as_str().map(str::to_owned) else {
                    return Vec::new();
                };
                if !msg["backend"]
                    .as_str()
                    .is_some_and(|b| backends.contains(&b))
                {
                    let e = error(&id, "unsupported", "This app cannot make this call");
                    return vec![Action::ToPage(e)];
                }
                if self.current.is_some() {
                    let e = error(&id, "busy", "A call window is already open");
                    return vec![Action::ToPage(e)];
                }
                // the node's address and credentials, and who carries the media, are only ever the host's to set
                if let Some(o) = msg.as_object_mut() {
                    for field in HOST_FIELDS {
                        o.remove(field);
                    }
                }
                let libp2p = msg["backend"] == "libp2p";
                let rust = msg["backend"] == "rust";
                let native = libp2p && self.native_libp2p;
                let callee = msg["role"] == "callee";
                if rust || native {
                    msg["hostMedia"] = true.into();
                }
                let offer = msg["offer"].as_str().map(str::to_owned);
                let p2p_offer = p2p_of(&msg["p2p"]).filter(|_| native && callee);
                let start = if libp2p {
                    Some(Action::NeedNode(id.clone()))
                } else {
                    // a callee's microphone waits for Accept
                    (rust && !callee).then(|| Action::StartEngine(id.clone(), None))
                };
                self.current = Some(Call {
                    id,
                    open: Some(msg),
                    ready: false,
                    needs_node: libp2p,
                    libp2p,
                    host_media: rust || native,
                    offer: offer.filter(|_| rust && callee),
                    p2p_offer,
                    access: None,
                });
                [Action::Open].into_iter().chain(start).collect()
            }
            Some("answer") if self.is_current(&msg) => {
                let engine = self
                    .current
                    .as_ref()
                    .filter(|c| c.host_media)
                    .and_then(|c| {
                        if c.libp2p {
                            p2p_of(&msg["p2p"]).map(Action::EngineAnswerP2p)
                        } else {
                            msg["sdp"]
                                .as_str()
                                .map(|sdp| Action::EngineAnswer(sdp.to_owned()))
                        }
                    });
                engine.into_iter().chain([Action::ToWindow(msg)]).collect()
            }
            Some("verdict") if self.is_current(&msg) => vec![Action::ToWindow(msg)],
            Some("end") if self.is_current(&msg) => {
                self.current = None;
                vec![Action::Close]
            }
            // the debug build's hardware spike (`web.rs`) outlives the reset the page sends as it loads
            Some("reset")
                if cfg!(debug_assertions)
                    && self.current.as_ref().is_some_and(|c| c.id == "spike") =>
            {
                Vec::new()
            }
            Some("reset") if self.current.take().is_some() => vec![Action::Close],
            _ => Vec::new(),
        }
    }

    pub fn from_window(&mut self, text: &str) -> Vec<Action> {
        let Some(msg) = parse(text) else {
            return Vec::new();
        };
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
                if let Some(offer) = c.offer.take() {
                    return vec![Action::StartEngine(c.id.clone(), Some(offer))];
                }
                match (&c.access, c.p2p_offer.take()) {
                    (Some(access), Some(offer)) => {
                        vec![Action::StartLibp2p(
                            c.id.clone(),
                            access.clone(),
                            Some(offer),
                        )]
                    }
                    _ => Vec::new(),
                }
            }
            Some("mute") if self.is_current(&msg) => match msg["on"].as_bool() {
                Some(on) => vec![Action::EngineMute(on)],
                None => Vec::new(),
            },
            // the microphone goes off at once, not when the page's `end` comes back
            Some("decline" | "hangup") if self.is_current(&msg) => {
                vec![Action::StopEngine, Action::ToPage(msg)]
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

    /// The local node's URL when the current call is a libp2p call in the window (Windows) on a local node.
    fn window_local_url(&self) -> Option<String> {
        self.current
            .as_ref()
            .filter(|c| c.libp2p && !c.host_media)
            .and_then(|c| c.local_url().map(str::to_owned))
    }

    /// The `open` message, once the window can take it and it is complete.
    fn send_open(&mut self) -> Vec<Action> {
        self.current
            .as_mut()
            .filter(|c| c.ready && !c.needs_node)
            .and_then(|c| c.open.take())
            .map(Action::ToWindow)
            .into_iter()
            .collect()
    }

    /// The node for `call` is there, reached with `access`. `None` when that call is over.
    pub fn node_ready(&mut self, call: &str, access: &NodeAccess) -> Option<Vec<Action>> {
        let c = self.current.as_mut().filter(|c| c.id == call && c.libp2p)?;
        if !c.needs_node {
            return Some(Vec::new()); // told once
        }
        c.needs_node = false;
        c.access = Some(access.clone());
        let mut actions = Vec::new();
        if c.host_media {
            // a caller's microphone starts now, a callee's at Accept
            if c.open.as_ref().is_some_and(|o| o["role"] != "callee") {
                actions.push(Action::StartLibp2p(c.id.clone(), access.clone(), None));
            }
        } else if let Some(open) = &mut c.open {
            open["node"] = access.url.clone().into();
            if let Some(token) = &access.token {
                open["nodeToken"] = token.clone().into();
            }
            if access.local {
                open["nodeLocal"] = true.into();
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

    /// rtc-node could not be had: the page hears why and ends the call.
    pub fn node_failed(&self, call: &str, why: &str) -> Option<Value> {
        let c = self.current.as_ref().filter(|c| c.id == call)?;
        Some(error(
            &c.id,
            "libp2p",
            &format!("libp2p is not available: {why}"),
        ))
    }

    /// What the host's engine (`rust` or native libp2p) of `call` reports, as the messages the page and the window
    /// know.
    pub fn engine_event(&self, call: &str, event: crate::call_audio::Event) -> Vec<Action> {
        use crate::call_audio::{Desc, Event};
        let Some(c) = self.current.as_ref().filter(|c| c.id == call) else {
            return Vec::new();
        };
        let page = |ev: &str| Action::ToPage(json!({ "v": 1, "ev": ev, "call": call }));
        let desc = |ev: &str, desc: Desc| {
            Action::ToPage(match desc {
                Desc::Sdp(sdp) => json!({ "v": 1, "ev": ev, "call": call, "sdp": sdp }),
                Desc::P2p { peer_id, hint } => {
                    json!({ "v": 1, "ev": ev, "call": call, "p2p": { "peerId": peer_id, "hint": hint } })
                }
            })
        };
        let state = |state: &str, message: Option<&str>| {
            Action::ToWindow(
                json!({ "v": 1, "op": "state", "call": call, "state": state, "message": message }),
            )
        };
        match event {
            Event::Offer(d) => vec![desc("offer", d)],
            Event::Answer(d) => vec![desc("answer", d)],
            Event::Connected => vec![state("connected", None), page("connected")],
            Event::Disconnected => vec![state("disconnected", None)],
            Event::Failed => vec![
                state("failed", None),
                Action::ToPage(json!({ "v": 1, "ev": "hangup", "call": call, "reason": "failed" })),
            ],
            Event::Error(why) => vec![
                state("failed", Some(&why)),
                Action::ToPage(error(call, "devices", &why)),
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
        }
    }

    /// The user closed the call window: it goes, and the page hangs up.
    pub fn closed_by_user(&mut self) -> Vec<Action> {
        let mut actions = vec![Action::Close];
        if let Some(c) = self.current.take() {
            actions.push(Action::ToPage(
                json!({ "v": 1, "ev": "closed", "call": c.id }),
            ));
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
                return self.current.take().map(|c| error(&c.id, "window", &why));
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
        assert_eq!(
            relay.from_page(r#"{"v":1,"op":"end","call":"aa"}"#, &[]),
            [Action::Close]
        );
        assert!(relay.from_page(r#"{"v":1,"op":"reset"}"#, &[]).is_empty());
    }

    #[test]
    fn closing_the_window_tells_the_page_once() {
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
        assert!(relay.node_ready("bb", &access(false)).is_none());
        assert!(relay.node_failed("bb", "no").is_none());
        assert!(matches!(
            relay.node_progress("aa", 1, None),
            Some(Action::ToWindow(m)) if m["op"] == "progress"
        ));
        let sent = relay.node_ready("aa", &access(false)).unwrap();
        let [Action::ToWindow(m)] = &sent[..] else {
            panic!("{sent:?}");
        };
        assert_eq!(m["node"], "ws://127.0.0.1:7700/v3");
        assert_eq!(m["nodeToken"], "tok");
        assert!(m.get("nodeLocal").is_none() && m.get("hostMedia").is_none());
        assert_eq!(relay.waiting_for_node(), None);
        assert_eq!(relay.node_ready("aa", &access(false)), Some(vec![]), "once");

        // the other way round: node first, then the window; a local node may challenge
        let mut relay = Relay::default();
        relay.from_page(open, &["libp2p"]);
        assert_eq!(relay.node_ready("aa", &access(true)), Some(vec![]));
        let sent = relay.from_window(r#"{"v":1,"ev":"ready"}"#);
        assert!(
            matches!(&sent[..], [Action::ToWindow(m)] if m["node"] == "ws://127.0.0.1:7700/v3" && m["nodeLocal"] == true)
        );
        assert_eq!(
            relay.node_failed("aa", "no").map(|m| m["code"].clone()),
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
        let sent = relay.node_ready("aa", &bare).unwrap();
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
            match relay.node_ready("aa", &bare) {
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
            r#"{"v":1,"op":"open","call":"aa","backend":"libp2p","role":"caller","media":"video"}"#;
        let mut relay = Relay::new(true);
        assert_eq!(
            relay.from_page(caller, &["libp2p"]),
            [Action::Open, Action::NeedNode("aa".into())]
        );
        relay.from_window(r#"{"v":1,"ev":"ready"}"#);
        let sent = relay.node_ready("aa", &access(false)).unwrap();
        let [Action::StartLibp2p(call, a, None), Action::ToWindow(open)] = &sent[..] else {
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
        let sent = relay.node_ready("bb", &access(true)).unwrap();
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
            [Action::StartLibp2p("bb".into(), access(true), Some(offer))]
        );
        assert!(relay.from_window(accept).is_empty(), "once");
        let hangup = relay.from_window(r#"{"v":1,"ev":"hangup","call":"bb"}"#);
        assert!(matches!(
            &hangup[..],
            [Action::StopEngine, Action::ToPage(_)]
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
        relay.node_ready("aa", &access(true));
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
        relay.node_ready("aa", &access(false));
        assert!(
            relay
                .from_window(&approve("http://127.0.0.1:7700/approve/1"))
                .is_empty()
        );
        assert!(relay.from_window(&token(r#""grant""#)).is_empty());

        // a native call's window is controls only: the engine asks, not the window
        let mut relay = Relay::new(true);
        relay.from_page(open, &["libp2p"]);
        relay.node_ready("aa", &access(true));
        assert!(relay.from_window(&token(r#""grant""#)).is_empty());
    }

    #[test]
    fn native_engine_events_ask_the_user_and_keep_the_grant() {
        use crate::call_audio::{Desc, Event};
        let caller = r#"{"v":1,"op":"open","call":"aa","backend":"libp2p","role":"caller"}"#;
        let mut relay = Relay::new(true);
        relay.from_page(caller, &["libp2p"]);
        relay.node_ready("aa", &access(true));
        let asked = relay.engine_event(
            "aa",
            Event::Approval("http://127.0.0.1:7700/approve/9".into()),
        );
        assert!(matches!(
            &asked[..],
            [Action::OpenApproval(ui), Action::ToWindow(m)] if ui.ends_with("/approve/9") && m["state"] == "approval"
        ));
        let evil = relay.engine_event("aa", Event::Approval("http://evil.example/".into()));
        assert!(matches!(&evil[..], [Action::ToWindow(m)] if m["state"] == "approval"));
        assert_eq!(
            relay.engine_event("aa", Event::Token(Some("t".into()))),
            [Action::StoreToken(Client::Native, Some("t".into()))]
        );
        assert_eq!(
            relay.engine_event("aa", Event::Token(None)),
            [Action::StoreToken(Client::Native, None)]
        );
        let offer = relay.engine_event(
            "aa",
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
        relay.node_ready("aa", &access(false));
        assert!(
            relay
                .engine_event("aa", Event::Token(Some("t".into())))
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
            [Action::Open, Action::StartEngine("aa".into(), None)]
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
            [Action::StartEngine("bb".into(), Some("o".into()))]
        );
        assert!(relay.from_window(accept).is_empty()); // once
        let hangup = relay.from_window(r#"{"v":1,"ev":"hangup","call":"bb"}"#);
        assert!(matches!(
            &hangup[..],
            [Action::StopEngine, Action::ToPage(_)]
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
        let relay = opened();
        assert!(relay.engine_event("bb", Event::Connected).is_empty());
        let offer = relay.engine_event("aa", Event::Offer(Desc::Sdp("s".into())));
        assert!(matches!(&offer[..], [Action::ToPage(m)] if m["ev"] == "offer" && m["sdp"] == "s"));
        let failed = relay.engine_event("aa", Event::Failed);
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
        assert_eq!(native_libp2p(), !cfg!(windows));
    }
}
