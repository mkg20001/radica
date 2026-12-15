//! Listening to a Spore radio station through rtc-node (TASK-113 phase 2). The host tunes in to the station's
//! `/spore/radio/1` broadcast (the relay's copy first, the DJ directly as fallback, as Spore's `listen/radio.ts`) and
//! hands its raw Opus packets to the page in base64 batches; the page decodes and plays them in the Music player.
//!
//! [`Request::parse`] and [`Batcher`] are pure; [`run`] is the listener on the caller's runtime, [`listen`] runs it on a
//! thread of its own, as [`crate::rtc_host::Monitor`] does.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::Value;
use tokio::sync::mpsc;

use crate::rtc_client::{self, Client, NodeAccess, RtcError, SessionEvent};

/// Spore's station protocol (spore `src/lib/libp2pRadio.ts`).
pub const RADIO_PROTOCOL: &str = "/spore/radio/1";
/// The host stops this long after the page's last `radio` / `radio_alive`.
pub const IDLE: Duration = Duration::from_secs(15);
/// A batch goes to the page at least this often while packets come.
pub const BATCH_EVERY: Duration = Duration::from_millis(100);
pub const BATCH_PACKETS: usize = 5;
/// Older packets are dropped beyond this: it is live.
pub const MAX_BATCH: usize = 10;
/// Opus' own maximum is 1275 bytes; larger is not an Opus packet.
pub const MAX_PACKET: usize = 1500;
const MAX_FIELD: usize = 2048;
/// While on the relay, telling the DJ we listen is retried this often.
const PRESENCE_RETRY: Duration = Duration::from_secs(10);
/// A new channel's credit comes as an event right after the `open` reply.
const CREDIT_WAIT: Duration = Duration::from_secs(10);
const CLOSE_FLUSH: Duration = Duration::from_millis(200);

/// The page's `{v:1, op:"radio", peer, hint, stream}`: a decoded ticketless `lp2p:` invite.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Request {
    pub peer: String,
    /// `""`: none.
    pub hint: String,
    /// The relayed stream's ticket; `""`: dial the DJ.
    pub stream: String,
}

fn is_peer(s: &str) -> bool {
    (30..=128).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() && !matches!(b, b'0' | b'O' | b'I' | b'l'))
}

fn is_field(s: &str) -> bool {
    s.len() <= MAX_FIELD && s.bytes().all(|b| (0x20..=0x7e).contains(&b))
}

impl Request {
    /// None unless `peer` is base58 (30 to 128 chars) and `hint` / `stream` are printable ASCII of at most 2048 bytes.
    pub fn parse(msg: &Value) -> Option<Request> {
        let peer = msg["peer"].as_str().filter(|p| is_peer(p))?;
        let hint = msg["hint"].as_str().filter(|h| is_field(h))?;
        let stream = msg["stream"].as_str().filter(|s| is_field(s))?;
        Some(Request {
            peer: peer.to_owned(),
            hint: hint.to_owned(),
            stream: stream.to_owned(),
        })
    }
}

/// Opus packets to base64 batches for the page: one at [`BATCH_PACKETS`], or whatever is there at [`Batcher::flush`]
/// (every [`BATCH_EVERY`]). Empty and oversized packets are dropped, and at most [`MAX_BATCH`] wait, the newest.
#[derive(Default)]
pub struct Batcher {
    waiting: VecDeque<String>,
}

impl Batcher {
    pub fn push(&mut self, packet: &[u8]) -> Option<Vec<String>> {
        if packet.is_empty() || packet.len() > MAX_PACKET {
            return None;
        }
        self.waiting.push_back(crate::audio::base64_encode(packet));
        if self.waiting.len() > MAX_BATCH {
            self.waiting.pop_front();
        }
        (self.waiting.len() >= BATCH_PACKETS).then(|| self.waiting.drain(..).collect())
    }

    pub fn flush(&mut self) -> Option<Vec<String>> {
        (!self.waiting.is_empty()).then(|| self.waiting.drain(..).collect())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Route {
    Relay,
    Direct,
}

impl Route {
    pub fn as_str(self) -> &'static str {
        match self {
            Route::Relay => "relay",
            Route::Direct => "direct",
        }
    }
}

/// What the listener tells the host. After `Ended` or `Error` nothing more comes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Event {
    Playing {
        route: Route,
    },
    /// Base64 Opus packets, in order.
    Audio(Vec<String>),
    /// The station went away after playing (or the page went silent: `"idle"`).
    Ended(String),
    /// It never played.
    Error(String),
    /// A local node asks the user on this page (not checked yet: see `rtc_host::is_approval_url`).
    Approval(String),
    /// A local node's new grant for the native client, or None: drop the stored one.
    Token(Option<String>),
}

/// A station being listened to; dropping it stops listening (channels reset, session closed).
pub struct Radio {
    alive: mpsc::UnboundedSender<()>,
}

impl Radio {
    /// The page still plays it: the [`IDLE`] deadline starts again.
    pub fn alive(&self) {
        let _ = self.alive.send(());
    }
}

/// Starts listening on a thread of its own; `on` hears every [`Event`] from that thread.
pub fn listen(access: NodeAccess, request: Request, on: impl Fn(Event) + Send + 'static) -> Radio {
    let (alive, alive_rx) = mpsc::unbounded_channel();
    std::thread::spawn(move || {
        match tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
        {
            Ok(rt) => rt.block_on(run(access, request, IDLE, alive_rx, &on)),
            Err(e) => on(Event::Error(e.to_string())),
        }
    });
    Radio { alive }
}

enum Outcome {
    /// The [`Radio`] was dropped: nobody to tell.
    Stopped,
    Over(String),
}

/// Waits out `idle` after each `alive`; returns when it passes, or when the [`Radio`] is dropped.
async fn watch(alive: &mut mpsc::UnboundedReceiver<()>, idle: Duration) -> Outcome {
    loop {
        match tokio::time::timeout(idle, alive.recv()).await {
            Ok(Some(())) => {}
            Ok(None) => return Outcome::Stopped,
            Err(_) => return Outcome::Over("idle".into()),
        }
    }
}

/// The listener: connects, tunes in, forwards audio, until the station ends, `idle` passes without an `alive`, or the
/// sender of `alive` is dropped. Ends with exactly one `Ended` or `Error`, unless stopped.
pub async fn run(
    access: NodeAccess,
    request: Request,
    idle: Duration,
    mut alive: mpsc::UnboundedReceiver<()>,
    emit: &impl Fn(Event),
) {
    let watcher = watch(&mut alive, idle);
    tokio::pin!(watcher);
    let local = access.local;
    let connecting = rtc_client::connect(&access.url, access.token.as_deref(), false, |c| {
        if c.rejected.is_some() && local {
            emit(Event::Token(None));
        }
        emit(Event::Approval(c.ui.clone()));
    });
    let connected = tokio::select! {
        r = connecting => r,
        o = &mut watcher => {
            if let Outcome::Over(why) = o {
                emit(Event::Error(why));
            }
            return;
        }
    };
    let (session, grant) = match connected {
        Ok(s) => s,
        Err(e) => return emit(Event::Error(e)),
    };
    if local && grant.new_token.is_some() {
        emit(Event::Token(grant.new_token));
    }
    let rtc_client::Session {
        client, mut events, ..
    } = session;
    let played = AtomicBool::new(false);
    let outcome = tokio::select! {
        why = tune_in(&client, &mut events, &request, emit, &played) => Outcome::Over(why),
        o = &mut watcher => o,
    };
    client.close();
    let gone = async {
        while let Some(e) = events.recv().await {
            if matches!(e, SessionEvent::Gone(_)) {
                break;
            }
        }
    };
    let _ = tokio::time::timeout(CLOSE_FLUSH, gone).await;
    if let Outcome::Over(why) = outcome {
        emit(if played.load(Ordering::Relaxed) {
            Event::Ended(why)
        } else {
            Event::Error(why)
        });
    }
}

/// Opens `peer` on the radio protocol and sends `first` once the channel has credit.
async fn open_and_say(client: &Client, request: &Request, first: &str) -> Result<u32, RtcError> {
    let ch = client
        .open(&request.peer, RADIO_PROTOCOL, &request.hint)
        .await?;
    let said = async {
        while !client.send(ch, first.as_bytes()) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    };
    if tokio::time::timeout(CREDIT_WAIT, said).await.is_err() {
        client.reset(ch);
        return Err(RtcError {
            code: "timeout".into(),
            message: "the station never let Radica speak".into(),
        });
    }
    Ok(ch)
}

/// Presence on the DJ (after `delay`, retried every [`PRESENCE_RETRY`]): the channel goes to `tx`.
fn spawn_presence(
    client: &Client,
    request: &Request,
    ticket: &str,
    delay: Duration,
    tx: &mpsc::UnboundedSender<u32>,
) -> tokio::task::JoinHandle<()> {
    let (client, request, tx) = (client.clone(), request.clone(), tx.clone());
    let hello = format!("{ticket} stream");
    tokio::spawn(async move {
        tokio::time::sleep(delay).await;
        loop {
            match open_and_say(&client, &request, &hello).await {
                Ok(ch) => {
                    let _ = tx.send(ch);
                    return;
                }
                Err(e) => {
                    eprintln!(
                        "Radica radio: the DJ does not count us yet ({e}); listening through the relay"
                    )
                }
            }
            tokio::time::sleep(PRESENCE_RETRY).await;
        }
    })
}

/// Tunes in and forwards audio until the station is over; returns why.
async fn tune_in(
    client: &Client,
    events: &mut mpsc::UnboundedReceiver<SessionEvent>,
    request: &Request,
    emit: &impl Fn(Event),
    played: &AtomicBool,
) -> String {
    // one per tune-in: the DJ counts us once across reconnects
    let ticket = match crate::rtc_node::random_token() {
        Ok(t) => t,
        Err(e) => return e,
    };
    let mut audio = None;
    if !request.stream.is_empty() {
        match client.subscribe(&request.stream).await {
            Ok(ch) => audio = Some((ch, Route::Relay)),
            Err(e) => {
                eprintln!("Radica radio: the relayed stream failed ({e}); tuning in directly")
            }
        }
    }
    let (mut ch, mut route) = match audio {
        Some(a) => a,
        None => match open_and_say(client, request, &ticket).await {
            Ok(ch) => (ch, Route::Direct),
            Err(e) => return e.message,
        },
    };
    emit(Event::Playing { route });
    played.store(true, Ordering::Relaxed);

    let (presence_tx, mut presence_rx) = mpsc::unbounded_channel();
    let mut presence: Option<u32> = None;
    let mut presence_task = (route == Route::Relay)
        .then(|| spawn_presence(client, request, &ticket, Duration::ZERO, &presence_tx));
    let mut batcher = Batcher::default();
    let mut tick = tokio::time::interval(BATCH_EVERY);
    let why = loop {
        tokio::select! {
            _ = tick.tick() => {
                if let Some(batch) = batcher.flush() {
                    emit(Event::Audio(batch));
                }
            }
            Some(p) = presence_rx.recv() => {
                if route == Route::Relay && presence.is_none() {
                    presence = Some(p);
                } else {
                    client.reset(p);
                }
            }
            event = events.recv() => match event {
                Some(SessionEvent::Data { ch: c, bytes }) if c == ch => {
                    if let Some(batch) = batcher.push(&bytes) {
                        emit(Event::Audio(batch));
                    }
                }
                // the DJ moved the stream to another relay: its new ticket
                Some(SessionEvent::Data { ch: c, bytes }) if Some(c) == presence && route == Route::Relay => {
                    let Some(moved) = std::str::from_utf8(&bytes).ok().map(str::trim).filter(|t| !t.is_empty() && is_field(t)) else {
                        continue;
                    };
                    match client.subscribe(moved).await {
                        Ok(new) => {
                            client.reset(ch);
                            ch = new;
                        }
                        Err(e) => eprintln!("Radica radio: following the stream to its new relay failed ({e})"),
                    }
                }
                Some(SessionEvent::Closed { ch: c, error: Some(e) }) if c == ch && route == Route::Relay => {
                    eprintln!("Radica radio: the relayed stream broke ({e}); tuning in directly");
                    if let Some(t) = presence_task.take() {
                        t.abort();
                    }
                    if let Some(p) = presence.take() {
                        client.reset(p);
                    }
                    match open_and_say(client, request, &ticket).await {
                        Ok(direct) => {
                            ch = direct;
                            route = Route::Direct;
                            emit(Event::Playing { route });
                        }
                        Err(e) => break e.message,
                    }
                }
                Some(SessionEvent::Eof(c) | SessionEvent::Closed { ch: c, .. }) if c == ch => {
                    break "the station is off air".to_string();
                }
                Some(SessionEvent::Closed { ch: c, .. }) if Some(c) == presence => {
                    presence = None;
                    if route == Route::Relay {
                        presence_task = Some(spawn_presence(client, request, &ticket, PRESENCE_RETRY, &presence_tx));
                    }
                }
                Some(SessionEvent::Gone(why)) => break why,
                None => break "closed".to_string(),
                Some(_) => {}
            },
        }
    };
    if let Some(t) = presence_task {
        t.abort();
    }
    for c in [Some(ch), presence].into_iter().flatten() {
        client.reset(c);
    }
    why
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rtc_client::fake::{FakeNode, Options};
    use serde_json::json;
    use std::sync::{Arc, Mutex};

    const PEER: &str = "12D3KooWAbcdefghijkmnopqrstuvwxyzABCDEFGHJKLMN";

    #[test]
    fn parse_takes_a_decoded_invite_and_refuses_bad_fields() {
        let ok = json!({"v":1,"op":"radio","peer":PEER,"hint":"rtc1.x","stream":""});
        assert_eq!(
            Request::parse(&ok),
            Some(Request {
                peer: PEER.into(),
                hint: "rtc1.x".into(),
                stream: String::new()
            })
        );
        let with = |k: &str, v: Value| {
            let mut m = ok.clone();
            m[k] = v;
            Request::parse(&m)
        };
        assert!(
            with("peer", "12D3KooW0OIl".repeat(4).into()).is_none(),
            "not base58"
        );
        assert!(with("peer", "12D3KooW".into()).is_none(), "too short");
        assert!(with("peer", "a".repeat(129).into()).is_none(), "too long");
        assert!(with("hint", "a\nb".into()).is_none(), "control char");
        assert!(with("stream", "é".into()).is_none(), "not ASCII");
        assert!(
            with("stream", "a".repeat(2049).into()).is_none(),
            "oversized"
        );
        assert!(with("stream", "a".repeat(2048).into()).is_some());
        assert!(with("hint", Value::Null).is_none(), "missing");
        assert!(with("peer", 5.into()).is_none());
    }

    #[test]
    fn the_batcher_batches_caps_and_encodes() {
        let mut b = Batcher::default();
        for _ in 0..4 {
            assert_eq!(b.push(b"abc"), None);
        }
        assert_eq!(b.push(b"abc"), Some(vec!["YWJj".to_string(); 5]));
        assert_eq!(b.flush(), None);
        assert_eq!(b.push(&[0u8; MAX_PACKET + 1]), None);
        assert_eq!(b.push(&[]), None);
        assert_eq!(b.flush(), None, "dropped, not kept");
        b.push(b"ab");
        assert_eq!(b.flush(), Some(vec!["YWI=".to_string()]));
        // the 10-packet cap holds even if a batch was not taken (push emits at 5, so only reachable this way)
        b.waiting.extend((0..MAX_BATCH).map(|i| i.to_string()));
        let batch = b.push(b"a").unwrap();
        assert_eq!(
            (batch.len(), batch[0].as_str(), batch[9].as_str()),
            (MAX_BATCH, "1", "YQ==")
        );
    }

    fn rt() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .unwrap()
    }

    type Seen = Arc<Mutex<Vec<Event>>>;

    /// Runs the listener against `node` on the test runtime; returns its events and the `alive` sender.
    fn start(
        node: &FakeNode,
        request: Request,
        idle: Duration,
    ) -> (Seen, mpsc::UnboundedSender<()>, tokio::task::JoinHandle<()>) {
        let seen: Seen = Arc::default();
        let (tx, rx) = mpsc::unbounded_channel();
        let access = NodeAccess {
            url: node.url.clone(),
            token: None,
            local: false,
        };
        let s = seen.clone();
        let task = tokio::spawn(async move {
            run(access, request, idle, rx, &move |e| {
                s.lock().unwrap().push(e)
            })
            .await;
        });
        (seen, tx, task)
    }

    async fn until(seen: &Seen, what: impl Fn(&[Event]) -> bool) {
        for _ in 0..500 {
            if what(&seen.lock().unwrap()) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("never: {:?}", seen.lock().unwrap());
    }

    fn requests(node: &FakeNode, op: &str) -> Vec<Value> {
        node.requests
            .lock()
            .unwrap()
            .iter()
            .filter(|r| r["op"] == op)
            .cloned()
            .collect()
    }

    /// A Spore DJ on the fake node: registers the radio protocol.
    async fn dj(node: &FakeNode) -> rtc_client::Session {
        let (dj, _) = rtc_client::connect(&node.url, None, false, |_| {})
            .await
            .unwrap();
        dj.client.register(RADIO_PROTOCOL).await.unwrap();
        dj
    }

    fn audio(seen: &[Event]) -> Vec<String> {
        seen.iter()
            .filter_map(|e| {
                if let Event::Audio(a) = e {
                    Some(a.clone())
                } else {
                    None
                }
            })
            .flatten()
            .collect()
    }

    #[test]
    fn the_relay_first_with_presence_then_a_moved_stream() {
        rt().block_on(async {
            let node = FakeNode::start(Options::default()).await;
            let mut dj = dj(&node).await;
            let req = Request {
                peer: dj.peer_id.clone(),
                hint: dj.hint.clone(),
                stream: "rts1.a".into(),
            };
            let (seen, _alive, _) = start(&node, req, Duration::from_secs(30));
            until(&seen, |s| {
                s.contains(&Event::Playing {
                    route: Route::Relay,
                })
            })
            .await;
            // presence: "<ticket> stream" on the DJ's channel
            let Some(SessionEvent::Incoming { ch: dj_ch, .. }) = dj.events.recv().await else {
                panic!()
            };
            let Some(SessionEvent::Data { bytes, .. }) = dj.events.recv().await else {
                panic!()
            };
            let hello = String::from_utf8(bytes).unwrap();
            let (ticket, rest) = hello.split_once(' ').unwrap();
            assert_eq!((ticket.len(), rest), (64, "stream"));
            node.publish("rts1.a", b"one");
            until(&seen, |s| audio(s) == ["b25l"]).await;
            // the stream moves: its new ticket comes on the presence channel
            while dj.client.credit(dj_ch) == 0 {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            assert!(dj.client.send(dj_ch, b"rts1.b"));
            for _ in 0..500 {
                if requests(&node, "subscribe")
                    .iter()
                    .any(|r| r["ticket"] == "rts1.b")
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
            node.publish("rts1.a", b"old");
            node.publish("rts1.b", b"two");
            until(&seen, |s| audio(s) == ["b25l", "dHdv"]).await;
        });
    }

    #[test]
    fn no_stream_dials_the_dj_and_its_reset_is_off_air() {
        rt().block_on(async {
            let node = FakeNode::start(Options::default()).await;
            let mut dj = dj(&node).await;
            let req = Request {
                peer: dj.peer_id.clone(),
                hint: String::new(),
                stream: String::new(),
            };
            let (seen, _alive, _) = start(&node, req, Duration::from_secs(30));
            until(&seen, |s| {
                s.contains(&Event::Playing {
                    route: Route::Direct,
                })
            })
            .await;
            let Some(SessionEvent::Incoming { ch, .. }) = dj.events.recv().await else {
                panic!()
            };
            let Some(SessionEvent::Data { bytes, .. }) = dj.events.recv().await else {
                panic!()
            };
            assert_eq!(bytes.len(), 64, "the ticket alone");
            while dj.client.credit(ch) == 0 {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            for p in [&b"a"[..], b"b", b"c", b"d", b"e"] {
                assert!(dj.client.send(ch, p));
            }
            until(&seen, |s| audio(s).len() == 5).await;
            // the DJ stops: off air
            dj.client.reset(ch);
            until(&seen, |s| matches!(s.last(), Some(Event::Ended(_)))).await;
        });
    }

    #[test]
    fn a_closed_subscription_with_an_error_goes_direct() {
        rt().block_on(async {
            let node = FakeNode::start(Options::default()).await;
            let mut dj = dj(&node).await;
            let req = Request {
                peer: dj.peer_id.clone(),
                hint: String::new(),
                stream: "rts1.a".into(),
            };
            let (seen, _alive, _) = start(&node, req, Duration::from_secs(30));
            until(&seen, |s| {
                s.contains(&Event::Playing {
                    route: Route::Relay,
                })
            })
            .await;
            // the presence hello is through
            let next_data = async |dj: &mut rtc_client::Session| loop {
                if let Some(SessionEvent::Data { bytes, .. }) = dj.events.recv().await {
                    break String::from_utf8(bytes).unwrap();
                }
            };
            let hello = next_data(&mut dj).await;
            assert_eq!(requests(&node, "subscribe").len(), 1);
            // the relay breaks: every channel of the listener hears it (the fake cannot single one out)
            node.channel_event(
                "12D3KooWFake2",
                json!({ "ev": "closed", "error": { "code": "relay", "message": "gone" } }),
            );
            until(&seen, |s| {
                s.contains(&Event::Playing {
                    route: Route::Direct,
                })
            })
            .await;
            let tickets = [hello, next_data(&mut dj).await];
            assert_eq!(
                tickets[1],
                tickets[0].trim_end_matches(" stream"),
                "same ticket, direct"
            );
        });
    }

    #[test]
    fn a_refused_subscribe_dials_the_dj_with_the_ticket() {
        rt().block_on(async {
            let node = FakeNode::start(Options::default()).await;
            let mut dj = dj(&node).await;
            let req = Request {
                peer: dj.peer_id.clone(),
                hint: String::new(),
                stream: "rts1.refused".into(),
            };
            let (seen, _alive, _) = start(&node, req, Duration::from_secs(30));
            until(&seen, |s| {
                s.contains(&Event::Playing {
                    route: Route::Direct,
                })
            })
            .await;
            assert_eq!(requests(&node, "subscribe").len(), 1);
            assert!(!seen.lock().unwrap().contains(&Event::Playing { route: Route::Relay }));
            let Some(SessionEvent::Incoming { .. }) = dj.events.recv().await else {
                panic!()
            };
            let Some(SessionEvent::Data { bytes, .. }) = dj.events.recv().await else {
                panic!()
            };
            assert_eq!(bytes.len(), 64, "the ticket alone, no presence");
        });
    }

    #[test]
    fn without_alive_it_ends_idle_and_dropping_stops_silently() {
        rt().block_on(async {
            let node = FakeNode::start(Options::default()).await;
            let dj = dj(&node).await;
            let req = Request {
                peer: dj.peer_id.clone(),
                hint: String::new(),
                stream: String::new(),
            };
            let (seen, alive, _) = start(&node, req.clone(), Duration::from_millis(300));
            until(&seen, |s| {
                s.contains(&Event::Playing {
                    route: Route::Direct,
                })
            })
            .await;
            for _ in 0..5 {
                alive.send(()).unwrap();
                tokio::time::sleep(Duration::from_millis(150)).await;
            }
            assert!(
                !seen
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|e| matches!(e, Event::Ended(_))),
                "kept alive"
            );
            until(&seen, |s| s.last() == Some(&Event::Ended("idle".into()))).await;

            let (seen, alive, task) = start(&node, req, Duration::from_secs(30));
            until(&seen, |s| {
                s.contains(&Event::Playing {
                    route: Route::Direct,
                })
            })
            .await;
            drop(alive);
            task.await.unwrap();
            assert_eq!(
                *seen.lock().unwrap(),
                [Event::Playing {
                    route: Route::Direct
                }]
            );
        });
    }

    #[test]
    fn an_unreachable_station_is_an_error() {
        rt().block_on(async {
            let node = FakeNode::start(Options::default()).await;
            let req = Request {
                peer: PEER.into(),
                hint: String::new(),
                stream: String::new(),
            };
            let (seen, _alive, task) = start(&node, req, Duration::from_secs(30));
            task.await.unwrap();
            assert_eq!(*seen.lock().unwrap(), [Event::Error("not_found".into())]);
        });
    }
}
