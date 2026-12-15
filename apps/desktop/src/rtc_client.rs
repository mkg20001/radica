//! A native client of rtc-node's WebSocket, protocol v3 (`~/libp2p-rtc/PROTOCOL.md`, TASK-092). Used by the native
//! libp2p call engine (`call_libp2p.rs`) and the host's monitor session (`rtc_host.rs`). Native programs send no
//! `Origin`, so a grant for this client is the host's own, apart from the call window's.
//!
//! The pure parts (request builders, `parse_text`, data frames, `parse_hello`) are what tests pin; [`connect`] runs a
//! session on the caller's tokio runtime.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;

pub const SUBPROTOCOL: &str = "libp2p-rtc.v3";
pub const APP_NAME: &str = "Radica";
/// Every protocol Radica registers or opens starts with this (the grant's `scopes.protocols`).
pub const PROTOCOL_PREFIX: &str = "/radica/";
/// Spore's station protocol (`/spore/radio/1`), opened when listening to a Spore radio (TASK-113).
pub const SPORE_RADIO_PREFIX: &str = "/spore/radio/";
/// Said when the user denies Radica on the node's approval page.
pub const NOT_ALLOWED: &str = "Radica was not allowed on this rtc-node";
/// A message is at most 16 MiB (PROTOCOL.md), plus the channel id.
const MAX_FRAME: usize = 16 * 1024 * 1024 + 4;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const HELLO_TIMEOUT: Duration = Duration::from_secs(15);
/// The node forgets a pending approval after 10 minutes.
const APPROVAL_TIMEOUT: Duration = Duration::from_secs(10 * 60 + 30);
/// `status` and `graph` answer at once on a healthy node.
const QUERY_TIMEOUT: Duration = Duration::from_secs(10);
/// `register` and `reset` are local to the node; `open` dials, so it has none (the node gives up by itself).
const LOCAL_TIMEOUT: Duration = Duration::from_secs(15);

/// How to reach a node: its v3 URL (never with a token), the credential to send, and whether it is the user's own
/// node (a challenge may come) rather than the built-in one (its `--token` always works).
#[derive(Clone, PartialEq, Eq)]
pub struct NodeAccess {
    pub url: String,
    pub token: Option<String>,
    pub local: bool,
}

impl std::fmt::Debug for NodeAccess {
    // the token stays out of logs
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("NodeAccess")
            .field("url", &self.url)
            .field("token", &self.token.as_ref().map(|_| "…"))
            .field("local", &self.local)
            .finish()
    }
}

/// A request's `err`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RtcError {
    pub code: String,
    pub message: String,
}

impl std::fmt::Display for RtcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

fn closed_error(why: &str) -> RtcError {
    RtcError {
        code: "closed".into(),
        message: format!("the connection to rtc-node closed ({why})"),
    }
}

/// The v3 `hello` (contract 6). `status_scope`: host sessions ask for `status`/`graph`/`node` events.
pub fn hello_request(id: u64, token: Option<&str>, status_scope: bool) -> Value {
    json!({
        "id": id,
        "op": "hello",
        "version": 3,
        "regular": { "tor": true },
        "app": APP_NAME,
        "scopes": { "protocols": [PROTOCOL_PREFIX, SPORE_RADIO_PREFIX], "status": status_scope },
        "auth": token.map(|t| json!({ "token": t })),
    })
}

/// `register`, live framing (contract 7).
pub fn register_request(id: u64, protocol: &str) -> Value {
    json!({ "id": id, "op": "register", "protocol": protocol, "framing": "live" })
}

/// `open`, live framing; no `hint` key when there is none.
pub fn open_request(id: u64, peer: &str, protocol: &str, hint: &str) -> Value {
    let mut request =
        json!({ "id": id, "op": "open", "peer": peer, "protocol": protocol, "framing": "live" });
    if !hint.is_empty() {
        request["hint"] = hint.into();
    }
    request
}

/// `subscribe` to a relay-published stream by its ticket: a receive-only channel.
pub fn subscribe_request(id: u64, ticket: &str) -> Value {
    json!({ "id": id, "op": "subscribe", "ticket": ticket })
}

pub fn reset_request(id: u64, ch: u32) -> Value {
    json!({ "id": id, "op": "reset", "ch": ch })
}

pub fn status_request(id: u64) -> Value {
    json!({ "id": id, "op": "status" })
}

pub fn graph_request(id: u64) -> Value {
    json!({ "id": id, "op": "graph" })
}

/// A binary frame: `u32 BE channel id | payload`.
pub fn data_frame(ch: u32, bytes: &[u8]) -> Vec<u8> {
    let mut frame = Vec::with_capacity(4 + bytes.len());
    frame.extend_from_slice(&ch.to_be_bytes());
    frame.extend_from_slice(bytes);
    frame
}

/// A binary frame's channel and payload; None when shorter than the id.
pub fn parse_data(frame: &[u8]) -> Option<(u32, &[u8])> {
    let (id, payload) = frame.split_first_chunk::<4>()?;
    Some((u32::from_be_bytes(*id), payload))
}

/// One text frame from the node.
#[derive(Clone, Debug, PartialEq)]
pub enum Incoming {
    Reply {
        id: u64,
        result: Result<Value, RtcError>,
    },
    /// The user decided on the approval page (`hello`: the authorized reply).
    Auth {
        granted: bool,
        token: Option<String>,
        hello: Option<Value>,
    },
    /// A peer opened a channel on a protocol we registered.
    Channel {
        ch: u32,
        peer: String,
        protocol: String,
    },
    Credit {
        ch: u32,
        messages: u32,
    },
    Eof {
        ch: u32,
    },
    Stalled {
        ch: u32,
    },
    Resumed {
        ch: u32,
    },
    Closed {
        ch: u32,
        error: Option<Value>,
    },
    /// The peer's live sender dropped `lost` frames before the next one.
    Gap {
        ch: u32,
        lost: u64,
    },
    Hint {
        hint: String,
        identity: Option<String>,
    },
    Node(Value),
    /// Malformed, or an event Radica does not use.
    Unknown,
}

fn ch_of(v: &Value) -> Option<u32> {
    v["ch"].as_u64().and_then(|c| u32::try_from(c).ok())
}

pub fn parse_text(text: &str) -> Incoming {
    let Ok(v) = serde_json::from_str::<Value>(text) else {
        return Incoming::Unknown;
    };
    if let Some(id) = v["id"].as_u64() {
        if let Some(ok) = v.get("ok") {
            return Incoming::Reply {
                id,
                result: Ok(ok.clone()),
            };
        }
        if let Some(err) = v.get("err") {
            let text = |k: &str| err[k].as_str().unwrap_or_default().to_owned();
            return Incoming::Reply {
                id,
                result: Err(RtcError {
                    code: text("code"),
                    message: text("message"),
                }),
            };
        }
        return Incoming::Unknown;
    }
    let text = |k: &str| v[k].as_str().map(str::to_owned);
    let with_ch = |make: fn(u32) -> Incoming| ch_of(&v).map(make).unwrap_or(Incoming::Unknown);
    match v["ev"].as_str() {
        Some("auth") => Incoming::Auth {
            granted: v["granted"] == true,
            token: text("token"),
            hello: v.get("hello").filter(|h| h.is_object()).cloned(),
        },
        Some("incoming") => match (ch_of(&v), text("peer"), text("protocol")) {
            (Some(ch), Some(peer), Some(protocol)) => Incoming::Channel { ch, peer, protocol },
            _ => Incoming::Unknown,
        },
        Some("credit") => match (ch_of(&v), v["messages"].as_u64()) {
            (Some(ch), Some(m)) => Incoming::Credit {
                ch,
                messages: u32::try_from(m).unwrap_or(u32::MAX),
            },
            _ => Incoming::Unknown,
        },
        Some("eof") => with_ch(|ch| Incoming::Eof { ch }),
        Some("stalled") => with_ch(|ch| Incoming::Stalled { ch }),
        Some("resumed") => with_ch(|ch| Incoming::Resumed { ch }),
        Some("closed") => match ch_of(&v) {
            Some(ch) => Incoming::Closed {
                ch,
                error: v.get("error").filter(|e| !e.is_null()).cloned(),
            },
            None => Incoming::Unknown,
        },
        Some("gap") => match (ch_of(&v), v["lost"].as_u64()) {
            (Some(ch), Some(lost)) => Incoming::Gap { ch, lost },
            _ => Incoming::Unknown,
        },
        Some("hint") => match text("hint") {
            Some(hint) => Incoming::Hint {
                hint,
                identity: text("as"),
            },
            None => Incoming::Unknown,
        },
        Some("node") => match v.get("event") {
            Some(e) if e.is_object() => Incoming::Node(e.clone()),
            _ => Incoming::Unknown,
        },
        _ => Incoming::Unknown,
    }
}

/// The node asks the user (PROTOCOL.md *Challenge: `ui`*).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Challenge {
    /// The approval page, on the node (loopback).
    pub ui: String,
    /// Why the credential we sent was refused; it is then worthless and should be dropped.
    pub rejected: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Hello {
    Authorized {
        peer_id: String,
        hint: String,
        /// A new grant token (code exchange); a token we sent is not repeated.
        token: Option<String>,
    },
    Challenge(Challenge),
}

/// The `ok` of `hello`, or the `hello` of a granted `auth` event.
pub fn parse_hello(ok: &Value) -> Result<Hello, String> {
    if let Some(challenge) = ok.get("challenge") {
        let ui = challenge["ui"]
            .as_str()
            .ok_or("rtc-node offers no way to approve Radica")?;
        return Ok(Hello::Challenge(Challenge {
            ui: ui.to_owned(),
            rejected: ok["rejected"].as_str().map(str::to_owned),
        }));
    }
    let peer_id = ok["regular"]["peerId"]
        .as_str()
        .filter(|p| !p.is_empty())
        .ok_or("rtc-node gave this session no peer id")?;
    Ok(Hello::Authorized {
        peer_id: peer_id.to_owned(),
        hint: ok["regular"]["hint"]
            .as_str()
            .unwrap_or_default()
            .to_owned(),
        token: ok["token"].as_str().map(str::to_owned),
    })
}

/// What happened to the credential at `connect`: a new token to keep, or the one sent was refused.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Grant {
    pub new_token: Option<String>,
    pub rejected: bool,
}

/// What the node tells a running session, data included.
#[derive(Clone, Debug, PartialEq)]
pub enum SessionEvent {
    Incoming {
        ch: u32,
        peer: String,
        protocol: String,
    },
    Data {
        ch: u32,
        bytes: Vec<u8>,
    },
    Eof(u32),
    Stalled(u32),
    Resumed(u32),
    Closed {
        ch: u32,
        error: Option<Value>,
    },
    Gap {
        ch: u32,
        lost: u64,
    },
    Hint(String),
    Node(Value),
    /// The WebSocket is gone; nothing more comes.
    Gone(String),
}

enum Out {
    Msg(Message),
    Close,
}

#[derive(Default)]
struct Pending {
    replies: HashMap<u64, oneshot::Sender<Result<Value, RtcError>>>,
    /// Set once the socket is gone: later requests fail at once.
    gone: Option<String>,
}

type AuthEvent = (bool, Option<String>, Option<Value>);

#[derive(Default)]
struct Shared {
    pending: Mutex<Pending>,
    /// Frames each channel may still send.
    credit: Mutex<HashMap<u32, u32>>,
    auth: Mutex<Option<oneshot::Sender<AuthEvent>>>,
}

/// Requests on a session; cheap to clone. The session ends when the last [`Client`] and its [`Session`] are dropped,
/// or on [`Client::close`].
#[derive(Clone)]
pub struct Client {
    out: mpsc::UnboundedSender<Out>,
    shared: Arc<Shared>,
    next_id: Arc<AtomicU64>,
}

impl Client {
    async fn call(
        &self,
        build: impl FnOnce(u64) -> Value,
        timeout: Option<Duration>,
    ) -> Result<Value, RtcError> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        {
            let mut pending = self.shared.pending.lock().expect("pending lock");
            if let Some(why) = &pending.gone {
                return Err(closed_error(why));
            }
            pending.replies.insert(id, tx);
        }
        if self
            .out
            .send(Out::Msg(Message::text(build(id).to_string())))
            .is_err()
        {
            self.forget(id);
            return Err(closed_error("not running"));
        }
        let reply = match timeout {
            Some(t) => match tokio::time::timeout(t, rx).await {
                Ok(r) => r,
                Err(_) => {
                    self.forget(id);
                    return Err(RtcError {
                        code: "timeout".into(),
                        message: "rtc-node did not answer in time".into(),
                    });
                }
            },
            None => rx.await,
        };
        reply.unwrap_or_else(|_| {
            let why = self.shared.pending.lock().ok().and_then(|p| p.gone.clone());
            Err(closed_error(why.as_deref().unwrap_or("gone")))
        })
    }

    fn forget(&self, id: u64) {
        if let Ok(mut p) = self.shared.pending.lock() {
            p.replies.remove(&id);
        }
    }

    pub async fn register(&self, protocol: &str) -> Result<(), RtcError> {
        self.call(|id| register_request(id, protocol), Some(LOCAL_TIMEOUT))
            .await
            .map(drop)
    }

    /// A channel to `peer` on `protocol`; credit comes after this reply.
    pub async fn open(&self, peer: &str, protocol: &str, hint: &str) -> Result<u32, RtcError> {
        let ok = self
            .call(|id| open_request(id, peer, protocol, hint), None)
            .await?;
        ch_of(&ok).ok_or_else(|| RtcError {
            code: "bad_reply".into(),
            message: "rtc-node's open reply has no channel".into(),
        })
    }

    /// A receive-only channel on the stream `ticket` names; it dials the relay, so no timeout (as `open`).
    pub async fn subscribe(&self, ticket: &str) -> Result<u32, RtcError> {
        let ok = self.call(|id| subscribe_request(id, ticket), None).await?;
        ch_of(&ok).ok_or_else(|| RtcError {
            code: "bad_reply".into(),
            message: "rtc-node's subscribe reply has no channel".into(),
        })
    }

    /// Sends one message if the node gave `ch` credit; false when not (live media drops it then).
    pub fn send(&self, ch: u32, bytes: &[u8]) -> bool {
        {
            let Ok(mut credit) = self.shared.credit.lock() else {
                return false;
            };
            match credit.get_mut(&ch) {
                Some(c) if *c > 0 => *c -= 1,
                _ => return false,
            }
        }
        self.out
            .send(Out::Msg(Message::binary(data_frame(ch, bytes))))
            .is_ok()
    }

    /// Credit `ch` has left (tests, diagnostics).
    pub fn credit(&self, ch: u32) -> u32 {
        self.shared
            .credit
            .lock()
            .ok()
            .and_then(|c| c.get(&ch).copied())
            .unwrap_or(0)
    }

    /// Aborts `ch` both ways; the reply is not awaited.
    pub fn reset(&self, ch: u32) {
        if let Ok(mut credit) = self.shared.credit.lock() {
            credit.remove(&ch);
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let _ = self
            .out
            .send(Out::Msg(Message::text(reset_request(id, ch).to_string())));
    }

    /// The node's `Status` (needs the status scope).
    pub async fn status(&self) -> Result<Value, RtcError> {
        self.call(status_request, Some(QUERY_TIMEOUT)).await
    }

    /// The connection graph as an SVG document (needs the status scope).
    pub async fn graph(&self) -> Result<String, RtcError> {
        let ok = self.call(graph_request, Some(QUERY_TIMEOUT)).await?;
        ok["svg"]
            .as_str()
            .map(str::to_owned)
            .ok_or_else(|| RtcError {
                code: "bad_reply".into(),
                message: "rtc-node's graph reply has no svg".into(),
            })
    }

    /// Ends the session (a close frame); pending requests fail.
    pub fn close(&self) {
        let _ = self.out.send(Out::Close);
    }

    /// Whether the WebSocket is gone.
    pub fn is_gone(&self) -> bool {
        self.shared
            .pending
            .lock()
            .map(|p| p.gone.is_some())
            .unwrap_or(true)
    }
}

/// An authorized session.
pub struct Session {
    pub client: Client,
    pub events: mpsc::UnboundedReceiver<SessionEvent>,
    pub peer_id: String,
    pub hint: String,
}

/// Connects to `url` (`ws://…/v3`) and says hello with `token`. On a challenge, `on_challenge` hears it (open its
/// `ui` for the user; drop the stored token when `rejected`), and this waits for the user's decision. Must run on a
/// tokio runtime with time and IO enabled.
pub async fn connect(
    url: &str,
    token: Option<&str>,
    status_scope: bool,
    on_challenge: impl FnOnce(&Challenge),
) -> Result<(Session, Grant), String> {
    let mut request = url
        .into_client_request()
        .map_err(|e| format!("bad rtc-node URL: {e}"))?;
    request.headers_mut().insert(
        "Sec-WebSocket-Protocol",
        HeaderValue::from_static(SUBPROTOCOL),
    );
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_FRAME))
        .max_frame_size(Some(MAX_FRAME));
    let (ws, _) = tokio::time::timeout(
        CONNECT_TIMEOUT,
        tokio_tungstenite::connect_async_with_config(request, Some(config), true),
    )
    .await
    .map_err(|_| "rtc-node did not answer in time".to_string())?
    .map_err(|e| format!("cannot reach rtc-node: {e}"))?;

    let shared = Arc::new(Shared::default());
    let (auth_tx, auth_rx) = oneshot::channel();
    *shared.auth.lock().expect("auth lock") = Some(auth_tx);
    let (out, out_rx) = mpsc::unbounded_channel();
    let (events_tx, events) = mpsc::unbounded_channel();
    tokio::spawn(drive(ws, out_rx, shared.clone(), events_tx));
    let client = Client {
        out,
        shared,
        next_id: Arc::new(AtomicU64::new(1)),
    };
    let session = |client: Client, events, peer_id, hint| Session {
        client,
        events,
        peer_id,
        hint,
    };

    let ok = client
        .call(
            |id| hello_request(id, token, status_scope),
            Some(HELLO_TIMEOUT),
        )
        .await
        .map_err(|e| format!("rtc-node refused Radica: {e}"))?;
    match parse_hello(&ok)? {
        Hello::Authorized {
            peer_id,
            hint,
            token,
        } => Ok((
            session(client, events, peer_id, hint),
            Grant {
                new_token: token,
                rejected: false,
            },
        )),
        Hello::Challenge(challenge) => {
            on_challenge(&challenge);
            let (granted, token, hello) = tokio::time::timeout(APPROVAL_TIMEOUT, auth_rx)
                .await
                .map_err(|_| "nobody approved Radica on rtc-node in time".to_string())?
                .map_err(|_| {
                    "rtc-node closed the connection before Radica was approved".to_string()
                })?;
            if !granted {
                client.close();
                return Err(NOT_ALLOWED.into());
            }
            match parse_hello(&hello.ok_or("rtc-node granted no session")?)? {
                Hello::Authorized { peer_id, hint, .. } => Ok((
                    session(client, events, peer_id, hint),
                    Grant {
                        new_token: token,
                        rejected: challenge.rejected.is_some(),
                    },
                )),
                Hello::Challenge(_) => Err("rtc-node asked again after the approval".into()),
            }
        }
    }
}

/// Owns the WebSocket: replies to their requests, credit to the table, everything else to `events`.
async fn drive<S>(
    ws: tokio_tungstenite::WebSocketStream<S>,
    mut out: mpsc::UnboundedReceiver<Out>,
    shared: Arc<Shared>,
    events: mpsc::UnboundedSender<SessionEvent>,
) where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let (mut sink, mut stream) = ws.split();
    let why = loop {
        tokio::select! {
            msg = stream.next() => match msg {
                Some(Ok(Message::Text(text))) => handle_text(&text, &shared, &events),
                Some(Ok(Message::Binary(frame))) => {
                    if let Some((ch, payload)) = parse_data(&frame) {
                        let _ = events.send(SessionEvent::Data { ch, bytes: payload.to_vec() });
                    }
                }
                Some(Ok(Message::Close(frame))) => {
                    break frame.map_or_else(|| "closed".to_string(), |f| format!("{} {}", u16::from(f.code), f.reason));
                }
                Some(Ok(_)) => {}
                Some(Err(e)) => break e.to_string(),
                None => break "closed".to_string(),
            },
            msg = out.recv() => match msg {
                Some(Out::Msg(m)) => {
                    if let Err(e) = sink.send(m).await {
                        break e.to_string();
                    }
                }
                Some(Out::Close) | None => {
                    let _ = sink.send(Message::Close(None)).await;
                    break "closed by Radica".to_string();
                }
            },
        }
    };
    if let Ok(mut pending) = shared.pending.lock() {
        pending.gone = Some(why.clone());
        pending.replies.clear(); // their receivers fail
    }
    if let Ok(mut auth) = shared.auth.lock() {
        auth.take();
    }
    let _ = events.send(SessionEvent::Gone(why));
}

fn handle_text(text: &str, shared: &Shared, events: &mpsc::UnboundedSender<SessionEvent>) {
    let event = match parse_text(text) {
        Incoming::Reply { id, result } => {
            let tx = shared
                .pending
                .lock()
                .ok()
                .and_then(|mut p| p.replies.remove(&id));
            if let Some(tx) = tx {
                let _ = tx.send(result);
            }
            return;
        }
        Incoming::Auth {
            granted,
            token,
            hello,
        } => {
            if let Some(tx) = shared.auth.lock().ok().and_then(|mut a| a.take()) {
                let _ = tx.send((granted, token, hello));
            }
            return;
        }
        Incoming::Credit { ch, messages } => {
            if let Ok(mut credit) = shared.credit.lock() {
                let c = credit.entry(ch).or_default();
                *c = c.saturating_add(messages);
            }
            return;
        }
        Incoming::Unknown => return,
        Incoming::Channel { ch, peer, protocol } => SessionEvent::Incoming { ch, peer, protocol },
        Incoming::Eof { ch } => SessionEvent::Eof(ch),
        Incoming::Stalled { ch } => SessionEvent::Stalled(ch),
        Incoming::Resumed { ch } => SessionEvent::Resumed(ch),
        Incoming::Closed { ch, error } => {
            if let Ok(mut credit) = shared.credit.lock() {
                credit.remove(&ch);
            }
            SessionEvent::Closed { ch, error }
        }
        Incoming::Gap { ch, lost } => SessionEvent::Gap { ch, lost },
        Incoming::Hint { hint, .. } => SessionEvent::Hint(hint),
        Incoming::Node(e) => SessionEvent::Node(e),
    };
    let _ = events.send(event);
}

/// A fake rtc-node for tests: v3 hello per plan, and a hub that routes channels between its sessions (each session
/// gets its own peer id, as if each were a node), with live credit.
#[cfg(test)]
pub(crate) mod fake {
    use super::*;
    use tokio::net::TcpListener;
    use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};

    #[derive(Clone)]
    pub enum Plan {
        /// Authorize at once, with this new token in the reply.
        Authorize(Option<String>),
        /// Challenge (with `rejected` when a token was sent), then grant this token, or deny (None).
        Challenge(Option<String>),
    }

    #[derive(Default)]
    struct Hub {
        sessions: Vec<Peer>,
        /// (session, ch) → (session, ch)
        links: HashMap<(usize, u32), (usize, u32)>,
        /// (session, ch) → the ticket it subscribed to
        subs: HashMap<(usize, u32), String>,
        next_ch: u32,
    }

    struct Peer {
        peer_id: String,
        protocols: Vec<String>,
        tx: mpsc::UnboundedSender<Message>,
        authorized: bool,
    }

    pub struct FakeNode {
        pub url: String,
        /// Every text request any session sent.
        pub requests: Arc<Mutex<Vec<Value>>>,
        /// Upgrade requests' `Sec-WebSocket-Protocol` and whether an Origin came.
        pub handshakes: Arc<Mutex<Vec<(String, bool)>>>,
        /// Sessions that ended with a close frame from the client, and sessions that ended at all (TASK-103).
        ends: Arc<Mutex<Ends>>,
        hub: Arc<Mutex<Hub>>,
    }

    #[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
    pub struct Ends {
        pub closed: usize,
        pub ended: usize,
    }

    pub struct Options {
        pub plan: Plan,
        /// Credit each new channel starts with.
        pub credit: u32,
        /// Give a frame's credit back as it is forwarded (live channels).
        pub refill: bool,
    }

    impl Default for Options {
        fn default() -> Self {
            Options {
                plan: Plan::Authorize(None),
                credit: 16,
                refill: true,
            }
        }
    }

    impl FakeNode {
        pub async fn start(options: Options) -> FakeNode {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("ws://{}/v3", listener.local_addr().unwrap());
            let requests = Arc::new(Mutex::new(Vec::new()));
            let handshakes = Arc::new(Mutex::new(Vec::new()));
            let hub = Arc::new(Mutex::new(Hub::default()));
            let ends = Arc::new(Mutex::new(Ends::default()));
            let options = Arc::new(options);
            let (r, h, e, hb) = (
                requests.clone(),
                handshakes.clone(),
                ends.clone(),
                hub.clone(),
            );
            tokio::spawn(async move {
                while let Ok((tcp, _)) = listener.accept().await {
                    tokio::spawn(serve(
                        tcp,
                        options.clone(),
                        r.clone(),
                        h.clone(),
                        e.clone(),
                        hb.clone(),
                    ));
                }
            });
            FakeNode {
                url,
                requests,
                handshakes,
                ends,
                hub,
            }
        }

        /// How the sessions ended so far.
        pub fn ends(&self) -> Ends {
            *self.ends.lock().unwrap()
        }

        /// Sends `ev` (with `ch` set) on every channel of the session with `peer_id`.
        pub fn channel_event(&self, peer_id: &str, ev: Value) {
            let hub = self.hub.lock().unwrap();
            let Some(s) = hub.sessions.iter().position(|p| p.peer_id == peer_id) else {
                return;
            };
            for &(owner, ch) in hub.links.keys().chain(hub.subs.keys()) {
                if owner == s {
                    let mut ev = ev.clone();
                    ev["ch"] = ch.into();
                    let _ = hub.sessions[s].tx.send(Message::text(ev.to_string()));
                }
            }
        }

        /// Sends `bytes` as one data frame to every subscriber of `ticket`.
        pub fn publish(&self, ticket: &str, bytes: &[u8]) {
            let hub = self.hub.lock().unwrap();
            for (&(s, ch), t) in &hub.subs {
                if t == ticket {
                    let _ = hub.sessions[s].tx.send(Message::binary(data_frame(ch, bytes)));
                }
            }
        }

        /// Sends `ev` to every session.
        pub fn broadcast(&self, ev: Value) {
            for p in &self.hub.lock().unwrap().sessions {
                let _ = p.tx.send(Message::text(ev.to_string()));
            }
        }
    }

    async fn serve(
        tcp: tokio::net::TcpStream,
        options: Arc<Options>,
        requests: Arc<Mutex<Vec<Value>>>,
        handshakes: Arc<Mutex<Vec<(String, bool)>>>,
        ends: Arc<Mutex<Ends>>,
        hub: Arc<Mutex<Hub>>,
    ) {
        let seen = handshakes.clone();
        let callback = move |req: &Request, mut res: Response| -> Result<Response, ErrorResponse> {
            let proto = req
                .headers()
                .get("Sec-WebSocket-Protocol")
                .and_then(|v| v.to_str().ok())
                .unwrap_or_default()
                .to_owned();
            seen.lock()
                .unwrap()
                .push((proto.clone(), req.headers().contains_key("Origin")));
            if !proto.is_empty() {
                res.headers_mut().insert(
                    "Sec-WebSocket-Protocol",
                    HeaderValue::from_str(&proto).unwrap(),
                );
            }
            Ok(res)
        };
        let Ok(ws) = tokio_tungstenite::accept_hdr_async(tcp, callback).await else {
            return;
        };
        let (mut sink, mut stream) = ws.split();
        let (tx, mut rx) = mpsc::unbounded_channel::<Message>();
        let me = {
            let mut h = hub.lock().unwrap();
            let n = h.sessions.len();
            h.sessions.push(Peer {
                peer_id: format!("12D3KooWFake{}", n + 1),
                protocols: Vec::new(),
                tx: tx.clone(),
                authorized: false,
            });
            n
        };
        let send = |v: Value| {
            let _ = tx.send(Message::text(v.to_string()));
        };
        loop {
            tokio::select! {
                out = rx.recv() => match out {
                    Some(m) => {
                        let close = matches!(m, Message::Close(_));
                        if sink.send(m).await.is_err() || close {
                            break;
                        }
                    }
                    None => break,
                },
                msg = stream.next() => match msg {
                    Some(Ok(Message::Text(text))) => {
                        let req: Value = serde_json::from_str(&text).unwrap();
                        requests.lock().unwrap().push(req.clone());
                        handle(me, &req, &options, &hub, &send);
                    }
                    Some(Ok(Message::Binary(frame))) => {
                        let (ch, payload) = parse_data(&frame).unwrap();
                        let h = hub.lock().unwrap();
                        if let Some(&(peer, peer_ch)) = h.links.get(&(me, ch)) {
                            let _ = h.sessions[peer].tx.send(Message::binary(data_frame(peer_ch, payload)));
                            if options.refill {
                                send(json!({ "ev": "credit", "ch": ch, "messages": 1 }));
                            }
                        }
                    }
                    Some(Ok(Message::Close(_))) => {
                        ends.lock().unwrap().closed += 1;
                        break;
                    }
                    Some(Ok(_)) => {}
                    _ => break,
                },
            }
        }
        ends.lock().unwrap().ended += 1;
        // the session's channels go with it
        let mut h = hub.lock().unwrap();
        let mine: Vec<_> = h.links.keys().filter(|(s, _)| *s == me).copied().collect();
        for key in mine {
            if let Some((peer, peer_ch)) = h.links.remove(&key) {
                h.links.remove(&(peer, peer_ch));
                let _ = h.sessions[peer].tx.send(Message::text(
                    json!({ "ev": "closed", "ch": peer_ch, "error": { "code": "reset", "message": "gone" } })
                        .to_string(),
                ));
            }
        }
        h.subs.retain(|&(s, _), _| s != me);
        h.sessions[me].protocols.clear();
    }

    fn handle(me: usize, req: &Value, options: &Options, hub: &Mutex<Hub>, send: &dyn Fn(Value)) {
        let id = req["id"].clone();
        let ok = |v: Value| send(json!({ "id": id, "ok": v }));
        let err = |code: &str| send(json!({ "id": id, "err": { "code": code, "message": code } }));
        let mut h = hub.lock().unwrap();
        let peer_id = h.sessions[me].peer_id.clone();
        let authorized_reply = |token: Option<String>| {
            let mut reply = json!({
                "regular": { "peerId": peer_id, "hint": format!("rtc1.{peer_id}") }, "onion": null,
                "limits": { "maxMessage": 16777216, "window": 16, "windowBytes": 4194304 },
                "grant": { "scopes": req["scopes"], "origin": null },
            });
            if let Some(t) = token {
                reply["token"] = t.into();
            }
            reply
        };
        match req["op"].as_str() {
            Some("hello") => match &options.plan {
                Plan::Authorize(token) => {
                    h.sessions[me].authorized = true;
                    ok(authorized_reply(token.clone()));
                }
                Plan::Challenge(decision) => {
                    let mut reply =
                        json!({ "challenge": { "ui": "http://127.0.0.1:1/approve/abc" } });
                    if req["auth"]["token"].is_string() {
                        reply["rejected"] = "unknown token".into();
                    }
                    ok(reply);
                    match decision {
                        Some(token) => {
                            h.sessions[me].authorized = true;
                            send(
                                json!({ "ev": "auth", "granted": true, "token": token, "hello": authorized_reply(None) }),
                            );
                        }
                        None => {
                            send(json!({ "ev": "auth", "granted": false }));
                            let _ = h.sessions[me].tx.send(Message::Close(None));
                        }
                    }
                }
            },
            _ if !h.sessions[me].authorized => err("unauthorized"),
            Some("register") => {
                let protocol = req["protocol"].as_str().unwrap_or_default().to_owned();
                h.sessions[me].protocols.push(protocol);
                ok(json!({}));
            }
            Some("open") => {
                let protocol = req["protocol"].as_str().unwrap_or_default();
                let target = h.sessions.iter().position(|p| p.peer_id == req["peer"]);
                let Some(target) = target else {
                    return err("not_found");
                };
                if !h.sessions[target].protocols.iter().any(|p| p == protocol) {
                    return err("unsupported_protocol");
                }
                h.next_ch += 1;
                let mine = h.next_ch;
                h.next_ch += 1;
                let theirs = h.next_ch;
                h.links.insert((me, mine), (target, theirs));
                h.links.insert((target, theirs), (me, mine));
                ok(json!({ "ch": mine }));
                send(json!({ "ev": "credit", "ch": mine, "messages": options.credit }));
                let to = &h.sessions[target].tx;
                for ev in [
                    json!({ "ev": "incoming", "ch": theirs, "peer": peer_id, "protocol": protocol, "framing": "live" }),
                    json!({ "ev": "credit", "ch": theirs, "messages": options.credit }),
                ] {
                    let _ = to.send(Message::text(ev.to_string()));
                }
            }
            Some("subscribe") => {
                let ticket = req["ticket"].as_str().unwrap_or_default();
                // "rts1.refused": a relay that refuses the stream (radio's direct fallback)
                if ticket.is_empty() || ticket == "rts1.refused" {
                    return err("bad_request");
                }
                h.next_ch += 1;
                let ch = h.next_ch;
                h.subs.insert((me, ch), ticket.to_owned());
                ok(json!({ "ch": ch }));
            }
            Some("reset") => {
                let ch = req["ch"].as_u64().unwrap_or_default() as u32;
                if h.subs.remove(&(me, ch)).is_some() {
                    send(json!({ "ev": "closed", "ch": ch, "error": { "code": "reset", "message": "reset" } }));
                }
                if let Some((peer, peer_ch)) = h.links.remove(&(me, ch)) {
                    h.links.remove(&(peer, peer_ch));
                    let closed = |c: u32| json!({ "ev": "closed", "ch": c, "error": { "code": "reset", "message": "reset" } });
                    let _ = h.sessions[peer]
                        .tx
                        .send(Message::text(closed(peer_ch).to_string()));
                    send(closed(ch));
                }
                ok(json!({}));
            }
            Some("status") => ok(json!({ "connections": [], "reservations": [] })),
            Some("graph") => ok(json!({ "svg": "<svg xmlns=\"http://www.w3.org/2000/svg\"/>" })),
            _ => err("bad_request"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fake::{FakeNode, Options, Plan};
    use super::*;

    #[test]
    fn hello_is_v3_with_radica_and_spore_radio_scopes() {
        assert_eq!(
            hello_request(1, Some("tok"), true),
            json!({"id":1,"op":"hello","version":3,"regular":{"tor":true},"app":"Radica",
                   "scopes":{"protocols":["/radica/","/spore/radio/"],"status":true},"auth":{"token":"tok"}})
        );
        assert_eq!(
            hello_request(7, None, false),
            json!({"id":7,"op":"hello","version":3,"regular":{"tor":true},"app":"Radica",
                   "scopes":{"protocols":["/radica/","/spore/radio/"],"status":false},"auth":null})
        );
    }

    #[test]
    fn channels_are_live_and_an_empty_hint_is_left_out() {
        assert_eq!(
            register_request(2, "/radica/call/audio/1"),
            json!({"id":2,"op":"register","protocol":"/radica/call/audio/1","framing":"live"})
        );
        assert_eq!(
            open_request(3, "12D3A", "/radica/call/audio/1", "rtc1.x"),
            json!({"id":3,"op":"open","peer":"12D3A","protocol":"/radica/call/audio/1","framing":"live","hint":"rtc1.x"})
        );
        let no_hint = open_request(4, "12D3A", "/radica/call/audio/1", "");
        assert!(no_hint.get("hint").is_none());
        assert_eq!(no_hint["framing"], "live");
        assert_eq!(reset_request(5, 9), json!({"id":5,"op":"reset","ch":9}));
        assert_eq!(status_request(6), json!({"id":6,"op":"status"}));
        assert_eq!(graph_request(8), json!({"id":8,"op":"graph"}));
        assert_eq!(subscribe_request(9, "rts1.x"), json!({"id":9,"op":"subscribe","ticket":"rts1.x"}));
    }

    #[test]
    fn data_frames_carry_the_channel_big_endian() {
        assert_eq!(data_frame(0x0102_0304, b"hi"), [1, 2, 3, 4, b'h', b'i']);
        assert_eq!(parse_data(&[0, 0, 0, 9, 7]), Some((9, &[7u8][..])));
        assert_eq!(parse_data(&[0, 0, 0, 9]), Some((9, &[][..])));
        assert_eq!(parse_data(&[0, 0, 9]), None);
    }

    #[test]
    fn every_reply_and_event_parses() {
        let cases: Vec<(&str, Incoming)> = vec![
            (
                r#"{"id":3,"ok":{"ch":1}}"#,
                Incoming::Reply {
                    id: 3,
                    result: Ok(json!({"ch":1})),
                },
            ),
            (
                r#"{"id":4,"err":{"code":"not_found","message":"nobody"}}"#,
                Incoming::Reply {
                    id: 4,
                    result: Err(RtcError {
                        code: "not_found".into(),
                        message: "nobody".into(),
                    }),
                },
            ),
            (
                r#"{"ev":"auth","granted":true,"token":"t","hello":{"regular":{"peerId":"P"}}}"#,
                Incoming::Auth {
                    granted: true,
                    token: Some("t".into()),
                    hello: Some(json!({"regular":{"peerId":"P"}})),
                },
            ),
            (
                r#"{"ev":"auth","granted":false}"#,
                Incoming::Auth {
                    granted: false,
                    token: None,
                    hello: None,
                },
            ),
            (
                r#"{"ev":"incoming","ch":9,"peer":"12D3","protocol":"/radica/call/audio/1","framing":"live","as":"regular"}"#,
                Incoming::Channel {
                    ch: 9,
                    peer: "12D3".into(),
                    protocol: "/radica/call/audio/1".into(),
                },
            ),
            (
                r#"{"ev":"credit","ch":9,"messages":16}"#,
                Incoming::Credit {
                    ch: 9,
                    messages: 16,
                },
            ),
            (r#"{"ev":"eof","ch":9}"#, Incoming::Eof { ch: 9 }),
            (r#"{"ev":"stalled","ch":9}"#, Incoming::Stalled { ch: 9 }),
            (r#"{"ev":"resumed","ch":9}"#, Incoming::Resumed { ch: 9 }),
            (
                r#"{"ev":"closed","ch":9,"error":null}"#,
                Incoming::Closed { ch: 9, error: None },
            ),
            (
                r#"{"ev":"closed","ch":9,"error":{"code":"reset","message":"x"}}"#,
                Incoming::Closed {
                    ch: 9,
                    error: Some(json!({"code":"reset","message":"x"})),
                },
            ),
            (
                r#"{"ev":"gap","ch":5,"lost":3}"#,
                Incoming::Gap { ch: 5, lost: 3 },
            ),
            (
                r#"{"ev":"hint","as":"regular","hint":"rtc1.x"}"#,
                Incoming::Hint {
                    hint: "rtc1.x".into(),
                    identity: Some("regular".into()),
                },
            ),
            (
                r#"{"ev":"node","event":{"type":"connected","peer":"P"}}"#,
                Incoming::Node(json!({"type":"connected","peer":"P"})),
            ),
            (
                r#"{"ev":"ticket","ch":3,"ticket":"rts1"}"#,
                Incoming::Unknown,
            ),
            (r#"{"ev":"credit","ch":-1,"messages":1}"#, Incoming::Unknown),
            (r#"{"ev":"gap","ch":5}"#, Incoming::Unknown),
            (r#"{"id":1}"#, Incoming::Unknown),
            ("not json", Incoming::Unknown),
        ];
        for (text, want) in cases {
            assert_eq!(parse_text(text), want, "{text}");
        }
    }

    #[test]
    fn hello_replies_read_the_regular_identity_or_a_challenge() {
        assert_eq!(
            parse_hello(
                &json!({"regular":{"peerId":"P","hint":"rtc1.h"},"onion":null,"token":"new"})
            ),
            Ok(Hello::Authorized {
                peer_id: "P".into(),
                hint: "rtc1.h".into(),
                token: Some("new".into())
            })
        );
        assert_eq!(
            parse_hello(
                &json!({"challenge":{"ui":"http://127.0.0.1:7700/approve/1"},"rejected":"revoked"})
            ),
            Ok(Hello::Challenge(Challenge {
                ui: "http://127.0.0.1:7700/approve/1".into(),
                rejected: Some("revoked".into())
            }))
        );
        // v1's top-level peerId is not v3's
        assert!(parse_hello(&json!({"peerId":"P","hint":"h"})).is_err());
        assert!(parse_hello(&json!({"challenge":{"fs":{}}})).is_err());
    }

    #[test]
    fn the_token_stays_out_of_debug_output() {
        let access = NodeAccess {
            url: "ws://127.0.0.1:1/v3".into(),
            token: Some("secret".into()),
            local: false,
        };
        assert!(!format!("{access:?}").contains("secret"));
    }

    fn rt() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .unwrap()
    }

    #[test]
    fn an_authorized_hello_needs_no_approval() {
        rt().block_on(async {
            let node = FakeNode::start(Options::default()).await;
            let (session, grant) = connect(&node.url, Some("node-token"), true, |_| {
                panic!("no challenge")
            })
            .await
            .unwrap();
            assert_eq!(session.peer_id, "12D3KooWFake1");
            assert_eq!(session.hint, "rtc1.12D3KooWFake1");
            assert_eq!(grant, Grant::default());
            assert_eq!(
                node.handshakes.lock().unwrap()[0],
                (SUBPROTOCOL.to_owned(), false)
            );
            assert_eq!(
                node.requests.lock().unwrap()[0],
                hello_request(1, Some("node-token"), true)
            );
            assert!(session.client.status().await.unwrap()["connections"].is_array());
            assert!(session.client.graph().await.unwrap().starts_with("<svg"));
        });
    }

    #[test]
    fn a_new_token_in_the_hello_reply_is_handed_back() {
        rt().block_on(async {
            let node = FakeNode::start(Options {
                plan: Plan::Authorize(Some("fresh".into())),
                ..Options::default()
            })
            .await;
            let (_, grant) = connect(&node.url, None, false, |_| {}).await.unwrap();
            assert_eq!(
                grant,
                Grant {
                    new_token: Some("fresh".into()),
                    rejected: false
                }
            );
        });
    }

    #[test]
    fn a_challenge_waits_for_the_user_s_grant() {
        rt().block_on(async {
            let node = FakeNode::start(Options {
                plan: Plan::Challenge(Some("granted".into())),
                ..Options::default()
            })
            .await;
            let mut seen = None;
            let (session, grant) =
                connect(&node.url, Some("stale"), true, |c| seen = Some(c.clone()))
                    .await
                    .unwrap();
            assert_eq!(
                seen,
                Some(Challenge {
                    ui: "http://127.0.0.1:1/approve/abc".into(),
                    rejected: Some("unknown token".into())
                })
            );
            assert_eq!(
                grant,
                Grant {
                    new_token: Some("granted".into()),
                    rejected: true
                }
            );
            assert_eq!(session.peer_id, "12D3KooWFake1");
            session
                .client
                .register("/radica/call/audio/1")
                .await
                .unwrap();
        });
    }

    #[test]
    fn a_subscription_receives_the_stream_until_reset() {
        rt().block_on(async {
            let node = FakeNode::start(Options::default()).await;
            let (mut a, _) = connect(&node.url, None, false, |_| {}).await.unwrap();
            assert_eq!(a.client.subscribe("").await.unwrap_err().code, "bad_request");
            let ch = a.client.subscribe("rts1.station").await.unwrap();
            node.publish("rts1.other", b"not ours");
            node.publish("rts1.station", b"opus");
            assert_eq!(a.events.recv().await, Some(SessionEvent::Data { ch, bytes: b"opus".to_vec() }));
            node.channel_event(&a.peer_id, json!({ "ev": "gap", "lost": 2 }));
            assert_eq!(a.events.recv().await, Some(SessionEvent::Gap { ch, lost: 2 }));
            a.client.reset(ch);
            assert!(matches!(a.events.recv().await, Some(SessionEvent::Closed { ch: c, .. }) if c == ch));
        });
    }

    #[test]
    fn a_denied_challenge_is_an_error() {
        rt().block_on(async {
            let node = FakeNode::start(Options {
                plan: Plan::Challenge(None),
                ..Options::default()
            })
            .await;
            let mut asked = false;
            let result = connect(&node.url, None, false, |c| asked = c.rejected.is_none()).await;
            assert!(asked);
            assert_eq!(result.err().as_deref(), Some(NOT_ALLOWED));
        });
    }

    #[test]
    fn channels_route_data_and_credit_runs_out() {
        rt().block_on(async {
            let node = FakeNode::start(Options { credit: 2, refill: false, ..Options::default() }).await;
            let (mut a, _) = connect(&node.url, None, false, |_| {}).await.unwrap();
            let (mut b, _) = connect(&node.url, None, false, |_| {}).await.unwrap();
            b.client.register("/radica/call/audio/1").await.unwrap();
            assert_eq!(
                a.client.open("nobody", "/radica/call/audio/1", "").await.unwrap_err().code,
                "not_found"
            );
            assert_eq!(
                a.client.open(&b.peer_id, "/radica/other/1", "").await.unwrap_err().code,
                "unsupported_protocol"
            );
            let ch = a.client.open(&b.peer_id, "/radica/call/audio/1", &b.hint).await.unwrap();
            let Some(SessionEvent::Incoming { ch: theirs, peer, protocol }) = b.events.recv().await else {
                panic!("no incoming channel");
            };
            assert_eq!((peer.as_str(), protocol.as_str()), (a.peer_id.as_str(), "/radica/call/audio/1"));
            // credit comes as an event after the reply
            while a.client.credit(ch) < 2 {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            assert!(a.client.send(ch, b"one"));
            assert!(a.client.send(ch, b"two"));
            assert!(!a.client.send(ch, b"three"), "no credit left");
            assert!(!a.client.send(ch + 100, b"x"), "no such channel");
            for want in [&b"one"[..], b"two"] {
                assert_eq!(b.events.recv().await, Some(SessionEvent::Data { ch: theirs, bytes: want.to_vec() }));
            }
            node.channel_event(&b.peer_id, json!({ "ev": "gap", "lost": 3 }));
            assert_eq!(b.events.recv().await, Some(SessionEvent::Gap { ch: theirs, lost: 3 }));
            node.broadcast(json!({ "ev": "node", "event": { "type": "connected", "peer": "X" } }));
            assert_eq!(b.events.recv().await, Some(SessionEvent::Node(json!({ "type": "connected", "peer": "X" }))));
            a.client.reset(ch);
            assert!(matches!(b.events.recv().await, Some(SessionEvent::Closed { ch: c, .. }) if c == theirs));
            a.client.close();
            loop {
                match a.events.recv().await {
                    Some(SessionEvent::Gone(_)) => break,
                    Some(_) => {}
                    None => panic!("no Gone"),
                }
            }
            assert!(a.client.is_gone());
            assert_eq!(a.client.status().await.unwrap_err().code, "closed");
        });
    }

    #[test]
    fn an_unreachable_node_is_an_error() {
        rt().block_on(async {
            let port = std::net::TcpListener::bind("127.0.0.1:0")
                .unwrap()
                .local_addr()
                .unwrap()
                .port();
            let result = connect(&format!("ws://127.0.0.1:{port}/v3"), None, false, |_| {}).await;
            assert!(result.err().unwrap().starts_with("cannot reach rtc-node"));
        });
    }
}
