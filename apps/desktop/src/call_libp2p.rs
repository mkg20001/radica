//! Native libp2p calls (TASK-092): on Linux and macOS, whose webviews lack WebCodecs, the app itself is the rtc-node
//! client. Audio only: `cpal` capture and playback (`call_audio.rs`), Opus mono 48 kHz, on `/radica/call/audio/1` with
//! live framing, each chunk framed as `callLibp2p.ts`'s `packChunk`, so a Windows call window and this engine talk to
//! each other. Each side sends on the channel it opens and plays the one the peer opens; the peer is the PeerId from the
//! sealed call signal (`PeerGate`, as `createPeerGate`).

use std::time::Duration;

use tokio::sync::{mpsc, oneshot};

use crate::call_audio::{
    Audio, AudioChoice, Desc, Event, FRAME, Io, MAX_CONCEALED, Opened, RATE, devices_for,
};
use crate::rtc_client::{self, Client, NodeAccess, SessionEvent};

pub const AUDIO_PROTOCOL: &str = "/radica/call/audio/1";
const AUDIO_BITRATE: i32 = 32_000;
/// A chunk is at most this big (`callLibp2p.ts`).
const MAX_CHUNK_BYTES: usize = 512 * 1024;
/// Channels held while the peer's PeerId is not known yet.
const MAX_HELD_CHANNELS: usize = 8;
const RETRY: Duration = Duration::from_secs(2);
const LOST_TIMEOUT: Duration = Duration::from_secs(15);
/// How long a hang-up waits for the close frame to leave (TASK-103).
const CLOSE_FLUSH: Duration = Duration::from_millis(200);
/// One Opus frame, in the microseconds WebCodecs timestamps count.
const FRAME_US: f64 = 20_000.0;

/// A node's identity as the call signal carries it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct P2p {
    pub peer_id: String,
    pub hint: String,
}

/// `0x01 | f64 BE timestamp | data`: a `packChunk` "key" chunk, which every audio chunk is.
pub fn pack_chunk(timestamp: f64, data: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(9 + data.len());
    bytes.push(1);
    bytes.extend_from_slice(&timestamp.to_be_bytes());
    bytes.extend_from_slice(data);
    bytes
}

/// A peer's chunk, as `parseChunk` reads it.
#[derive(Debug, PartialEq)]
pub struct Chunk<'a> {
    pub key: bool,
    pub timestamp: f64,
    pub data: &'a [u8],
}

/// None for a wrong type, an empty or oversized chunk, or a timestamp that is not a safe integer once truncated.
pub fn parse_chunk(bytes: &[u8]) -> Option<Chunk<'_>> {
    if bytes.len() <= 9 || bytes.len() > MAX_CHUNK_BYTES || !matches!(bytes[0], 1 | 2) {
        return None;
    }
    let timestamp = f64::from_be_bytes(bytes[1..9].try_into().ok()?);
    // JavaScript's Number.MAX_SAFE_INTEGER
    if !timestamp.is_finite() || timestamp.trunc().abs() > 9_007_199_254_740_991.0 {
        return None;
    }
    Some(Chunk {
        key: bytes[0] == 1,
        timestamp,
        data: &bytes[9..],
    })
}

/// What to do with an incoming channel.
#[derive(Debug, PartialEq, Eq)]
pub enum Gate {
    Accept,
    Hold,
    Reset,
}

/// Lets through only channels of the PeerId named in the sealed signal. Until that is known, up to 8 are held.
#[derive(Default)]
pub struct PeerGate {
    peer: Option<String>,
    held: Vec<(u32, String)>,
}

impl PeerGate {
    pub fn offer(&mut self, ch: u32, peer: &str) -> Gate {
        match &self.peer {
            Some(p) if p == peer => Gate::Accept,
            None if self.held.len() < MAX_HELD_CHANNELS => {
                self.held.push((ch, peer.to_owned()));
                Gate::Hold
            }
            _ => Gate::Reset,
        }
    }

    /// The peer is known now: the held channels it opened are accepted (in order), the others reset.
    pub fn verify(&mut self, peer_id: &str) -> (Vec<u32>, Vec<u32>) {
        self.peer = Some(peer_id.to_owned());
        let (accept, reset): (Vec<_>, Vec<_>) =
            self.held.drain(..).partition(|(_, p)| p == peer_id);
        (
            accept.into_iter().map(|(ch, _)| ch).collect(),
            reset.into_iter().map(|(ch, _)| ch).collect(),
        )
    }

    /// Forget a held channel that closed.
    pub fn drop_held(&mut self, ch: u32) {
        self.held.retain(|(c, _)| *c != ch);
    }
}

/// How many lost frames a `gap` of `lost` conceals with Opus' loss concealment.
pub fn concealed(lost: u64) -> usize {
    lost.min(u64::from(MAX_CONCEALED)) as usize
}

enum Cmd {
    Accept(P2p),
    Mute(bool),
    Devices(AudioChoice),
}

/// One native libp2p call's audio. Dropping it hangs up and releases the microphone.
pub struct Engine {
    cmds: mpsc::UnboundedSender<Cmd>,
    _stop: oneshot::Sender<()>,
}

impl Engine {
    /// A caller's engine (`offer` None: it emits `Offer`, then waits for `accept`) or a callee's, which opens to the
    /// offer's peer and emits `Answer`. Turns the microphone (`choice`'s, TASK-106) on: a callee's is started only after Accept. `deferred`
    /// (a caller with two offers, TASK-095): connects and registers, emits `Offer`, and opens the microphone only at
    /// [`Engine::accept`], so a call answered on its other transport never touches the audio devices.
    pub fn start(
        access: NodeAccess,
        offer: Option<P2p>,
        deferred: bool,
        choice: AudioChoice,
        emit: impl Fn(Event) + Send + 'static,
    ) -> Engine {
        Self::spawn(access, offer, deferred, devices_for, choice, emit)
    }

    /// The callee's answer reached a caller.
    pub fn accept(&self, answer: P2p) {
        let _ = self.cmds.send(Cmd::Accept(answer));
    }

    pub fn set_muted(&self, on: bool) {
        let _ = self.cmds.send(Cmd::Mute(on));
    }

    /// Use these audio devices (TASK-106): switched now when open, kept for the open while deferred.
    pub fn set_devices(&self, choice: AudioChoice) {
        let _ = self.cmds.send(Cmd::Devices(choice));
    }

    /// `open` runs on the engine's own thread: `cpal` streams cannot leave the one that made them (a deferred one
    /// in the session, which `block_on` polls on this thread too).
    fn spawn<G: 'static>(
        access: NodeAccess,
        offer: Option<P2p>,
        deferred: bool,
        open: impl FnMut(&AudioChoice) -> Result<(Io, G, Opened), String> + Send + 'static,
        choice: AudioChoice,
        emit: impl Fn(Event) + Send + 'static,
    ) -> Engine {
        let (cmds, commands) = mpsc::unbounded_channel();
        let (stop, stopped) = oneshot::channel();
        // only a caller waits for its answer: a callee's engine starts at Accept
        let deferred = deferred && offer.is_none();
        std::thread::spawn(move || {
            let (audio, io) = if deferred {
                Audio::later(open, choice)
            } else {
                match Audio::now(open, choice) {
                    Ok((audio, io, opened)) => {
                        emit(Event::Devices(opened));
                        (audio, io)
                    }
                    Err(e) => return emit(Event::Error(e)),
                }
            };
            let runtime = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build();
            // the session hears the stop itself, so a hang-up ends it with a close frame (TASK-103)
            match runtime {
                Ok(runtime) => runtime.block_on(async {
                    if let Err(e) =
                        session(access, offer, audio, io, commands, stopped, &emit).await
                    {
                        emit(Event::Error(e));
                    }
                }),
                Err(e) => emit(Event::Error(e.to_string())),
            }
        });
        Engine { cmds, _stop: stop }
    }
}

/// Opens our sending channel to `peer`, every 2 s until it works; a failed hint is dropped so the node looks the peer
/// up. Ends with the runtime when the call does.
fn open_to(client: Client, peer: P2p, opened: mpsc::UnboundedSender<u32>) {
    tokio::spawn(async move {
        let mut hint = peer.hint;
        loop {
            match client.open(&peer.peer_id, AUDIO_PROTOCOL, &hint).await {
                Ok(ch) => {
                    let _ = opened.send(ch);
                    return;
                }
                Err(e) => {
                    eprintln!("Radica: libp2p open: {e}");
                    if client.is_gone() {
                        return;
                    }
                    hint.clear();
                    tokio::time::sleep(RETRY).await;
                }
            }
        }
    });
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Ends the session with a close frame and waits, at most [`CLOSE_FLUSH`], for it to leave (the session's `Gone`, or
/// its events ending when it is already gone).
async fn close_session(client: &Client, events: &mut mpsc::UnboundedReceiver<SessionEvent>) {
    client.close();
    let gone = async {
        while let Some(e) = events.recv().await {
            if matches!(e, SessionEvent::Gone(_)) {
                break;
            }
        }
    };
    let _ = tokio::time::timeout(CLOSE_FLUSH, gone).await;
}

/// The call, until it fails for good or `stopped` comes (the engine was dropped: a hang-up). Once connected, it always
/// ends its rtc-node session with a close frame.
async fn session<G>(
    access: NodeAccess,
    offer: Option<P2p>,
    audio: Audio<impl FnMut(&AudioChoice) -> Result<(Io, G, Opened), String>, G>,
    io: Io,
    commands: mpsc::UnboundedReceiver<Cmd>,
    mut stopped: oneshot::Receiver<()>,
    emit: &impl Fn(Event),
) -> Result<(), String> {
    let local = access.local;
    let connecting = rtc_client::connect(&access.url, access.token.as_deref(), true, |c| {
        if c.rejected.is_some() && local {
            emit(Event::Token(None));
        }
        emit(Event::Approval(c.ui.clone()));
    });
    // no session yet: nothing to close
    let (session, grant) = tokio::select! {
        _ = &mut stopped => return Ok(()),
        r = connecting => r?,
    };
    if local && let Some(token) = grant.new_token {
        emit(Event::Token(Some(token)));
    }
    let rtc_client::Session {
        client,
        mut events,
        peer_id,
        hint,
    } = session;
    let mine = P2p { peer_id, hint };
    let result = call(
        &client,
        &mut events,
        mine,
        offer,
        audio,
        io,
        commands,
        &mut stopped,
        emit,
    )
    .await;
    close_session(&client, &mut events).await;
    result
}

/// The call on a connected session, until it fails for good or `stopped` comes.
#[allow(clippy::too_many_arguments)]
async fn call<G>(
    client: &Client,
    events: &mut mpsc::UnboundedReceiver<SessionEvent>,
    mine: P2p,
    offer: Option<P2p>,
    mut audio: Audio<impl FnMut(&AudioChoice) -> Result<(Io, G, Opened), String>, G>,
    mut io: Io,
    mut commands: mpsc::UnboundedReceiver<Cmd>,
    stopped: &mut oneshot::Receiver<()>,
    emit: &impl Fn(Event),
) -> Result<(), String> {
    tokio::select! {
        _ = &mut *stopped => return Ok(()),
        r = client.register(AUDIO_PROTOCOL) => r.map_err(err)?,
    }

    let (opened_tx, mut opened) = mpsc::unbounded_channel();
    let mut gate = PeerGate::default();
    let mut sending: Option<u32> = None;
    let mut receiving: Option<u32> = None;
    let mut peer: Option<P2p> = None;
    let mut lost: Option<tokio::time::Instant> = None;
    let mut muted = false;

    let mut encoder =
        opus::Encoder::new(RATE, opus::Channels::Mono, opus::Application::Voip).map_err(err)?;
    encoder
        .set_bitrate(opus::Bitrate::Bits(AUDIO_BITRATE))
        .map_err(err)?;
    let mut decoder = opus::Decoder::new(RATE, opus::Channels::Mono).map_err(err)?;
    let mut pcm: Vec<i16> = Vec::new();
    let mut packet = [0u8; 4000];
    let mut heard = [0i16; FRAME * 6]; // room for Opus' longest frame, 120 ms
    let mut frames: u64 = 0;

    // a callee knows its peer from the offer; a caller learns it from the answer
    let verify = |gate: &mut PeerGate,
                  receiving: &mut Option<u32>,
                  lost: &mut Option<tokio::time::Instant>,
                  p: &P2p| {
        let (accept, reset) = gate.verify(&p.peer_id);
        for ch in reset {
            client.reset(ch);
        }
        accept_channels(client, accept, receiving, lost, emit);
        open_to(client.clone(), p.clone(), opened_tx.clone());
    };
    match offer {
        Some(o) => {
            verify(&mut gate, &mut receiving, &mut lost, &o);
            peer = Some(o);
            emit(Event::Answer(Desc::P2p {
                peer_id: mine.peer_id.clone(),
                hint: mine.hint.clone(),
            }));
        }
        None => emit(Event::Offer(Desc::P2p {
            peer_id: mine.peer_id.clone(),
            hint: mine.hint.clone(),
        })),
    }

    loop {
        tokio::select! {
            // hung up: the session closes with a close frame
            _ = &mut *stopped => break,
            command = commands.recv() => match command {
                Some(Cmd::Accept(answer)) => {
                    if peer.is_none() {
                        // a deferred caller's microphone: now that this transport won
                        if let Some(opened) = audio.open(&mut io)? {
                            emit(Event::Devices(opened));
                        }
                        verify(&mut gate, &mut receiving, &mut lost, &answer);
                        peer = Some(answer);
                    }
                }
                Some(Cmd::Mute(on)) => muted = on,
                Some(Cmd::Devices(choice)) => {
                    if let Some(opened) = audio.switch(&mut io, choice)? {
                        emit(Event::Devices(opened));
                    }
                }
                None => break,
            },
            // a device went away mid-call (unplugged): its default instead
            Some(dir) = io.lost.recv() => {
                if let Some(opened) = audio.lost(&mut io, dir)? {
                    emit(Event::Devices(opened));
                }
            }
            Some(chunk) = io.mic.recv() => {
                pcm.extend(chunk);
                while pcm.len() >= FRAME {
                    let mut frame: Vec<i16> = pcm.drain(..FRAME).collect();
                    let timestamp = frames as f64 * FRAME_US;
                    frames += 1;
                    let Some(ch) = sending else { continue };
                    // silence, not a gap: the other side keeps its clock
                    if muted {
                        frame.fill(0);
                    }
                    let len = encoder.encode(&frame, &mut packet).map_err(err)?;
                    // no credit: the other side is behind, and old audio is not wanted later
                    client.send(ch, &pack_chunk(timestamp, &packet[..len]));
                }
            }
            Some(ch) = opened.recv() => {
                if let Some(old) = sending.replace(ch) {
                    client.reset(old);
                }
            }
            event = events.recv() => match event {
                Some(SessionEvent::Incoming { ch, peer: from, protocol }) => {
                    if protocol != AUDIO_PROTOCOL {
                        client.reset(ch);
                        continue;
                    }
                    match gate.offer(ch, &from) {
                        Gate::Accept => accept_channels(client, vec![ch], &mut receiving, &mut lost, emit),
                        Gate::Hold => {}
                        Gate::Reset => client.reset(ch),
                    }
                }
                Some(SessionEvent::Data { ch, bytes }) => {
                    if receiving != Some(ch) {
                        continue;
                    }
                    if let Some(chunk) = parse_chunk(&bytes) {
                        // an undecodable packet is the other side's problem: skip it
                        if let Ok(n) = decoder.decode(chunk.data, &mut heard, false) {
                            (io.speaker)(&heard[..n]);
                        }
                    }
                }
                Some(SessionEvent::Gap { ch, lost: n }) => {
                    if receiving == Some(ch) {
                        // conceal short losses (Opus PLC) instead of a click
                        for _ in 0..concealed(n) {
                            if let Ok(n) = decoder.decode(&[], &mut heard[..FRAME], false) {
                                (io.speaker)(&heard[..n]);
                            }
                        }
                    }
                }
                Some(SessionEvent::Resumed(ch)) => {
                    if receiving == Some(ch) || sending == Some(ch) {
                        connected(&mut lost, emit);
                    }
                }
                Some(SessionEvent::Stalled(ch) | SessionEvent::Eof(ch)) => {
                    if receiving == Some(ch) || sending == Some(ch) {
                        disconnected(&mut lost, emit);
                    }
                }
                Some(SessionEvent::Closed { ch, .. }) => {
                    gate.drop_held(ch);
                    if receiving == Some(ch) {
                        receiving = None;
                        disconnected(&mut lost, emit);
                    }
                    if sending == Some(ch) {
                        sending = None;
                        disconnected(&mut lost, emit);
                        // the peer may come back (a restarted node): open again
                        if let Some(p) = &peer {
                            open_to(client.clone(), p.clone(), opened_tx.clone());
                        }
                    }
                }
                Some(SessionEvent::Hint(_) | SessionEvent::Node(_)) => {}
                Some(SessionEvent::Gone(why)) => {
                    eprintln!("Radica: rtc-node session ended: {why}");
                    emit(Event::Failed);
                    break;
                }
                None => break,
            },
            _ = tokio::time::sleep_until(lost.unwrap_or_else(tokio::time::Instant::now)), if lost.is_some() => {
                emit(Event::Failed);
                break;
            }
        }
    }
    Ok(())
}

/// The peer's channels: the newest one plays, older ones are reset.
fn accept_channels(
    client: &Client,
    channels: Vec<u32>,
    receiving: &mut Option<u32>,
    lost: &mut Option<tokio::time::Instant>,
    emit: &impl Fn(Event),
) {
    for ch in channels {
        if let Some(old) = receiving.replace(ch) {
            client.reset(old);
        }
        connected(lost, emit);
    }
}

fn connected(lost: &mut Option<tokio::time::Instant>, emit: &impl Fn(Event)) {
    *lost = None;
    emit(Event::Connected);
}

/// Lost for 15 s is a failed call; one timer, from the first loss.
fn disconnected(lost: &mut Option<tokio::time::Instant>, emit: &impl Fn(Event)) {
    if lost.is_none() {
        *lost = Some(tokio::time::Instant::now() + LOST_TIMEOUT);
        emit(Event::Disconnected);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rtc_client::fake::{FakeNode, Options, Plan};
    use std::sync::Arc;
    use std::sync::Mutex;
    use std::sync::mpsc::{Receiver, channel};

    #[test]
    fn chunks_match_pack_chunk_s_test_vector() {
        let bytes = pack_chunk(20_000.0, &[1, 2, 3]);
        assert_eq!(
            bytes,
            [
                0x01, 0x40, 0xD3, 0x88, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03
            ]
        );
        assert_eq!(
            parse_chunk(&bytes),
            Some(Chunk {
                key: true,
                timestamp: 20_000.0,
                data: &[1, 2, 3]
            })
        );
        let mut delta = bytes.clone();
        delta[0] = 2;
        assert!(parse_chunk(&delta).is_some_and(|c| !c.key));
    }

    #[test]
    fn bad_chunks_are_refused() {
        let ok = pack_chunk(40_000.0, &[9]);
        for kind in [0u8, 3, 255] {
            let mut b = ok.clone();
            b[0] = kind;
            assert_eq!(parse_chunk(&b), None, "type {kind}");
        }
        assert_eq!(parse_chunk(&ok[..9]), None, "no data");
        assert_eq!(parse_chunk(&[1]), None);
        assert_eq!(parse_chunk(&[]), None);
        assert!(parse_chunk(&pack_chunk(0.0, &vec![0; MAX_CHUNK_BYTES - 9])).is_some());
        assert_eq!(
            parse_chunk(&pack_chunk(0.0, &vec![0; MAX_CHUNK_BYTES - 8])),
            None,
            "over 512 KiB"
        );
        for t in [f64::NAN, f64::INFINITY, 2f64.powi(60)] {
            assert_eq!(parse_chunk(&pack_chunk(t, &[1])), None, "{t}");
        }
    }

    #[test]
    fn the_gate_holds_up_to_eight_and_lets_only_the_signalled_peer_in() {
        let mut gate = PeerGate::default();
        for ch in 0..8 {
            let from = if ch == 3 { "evil" } else { "peer" };
            assert_eq!(gate.offer(ch, from), Gate::Hold);
        }
        assert_eq!(gate.offer(8, "peer"), Gate::Reset, "a ninth is not held");
        gate.drop_held(7);
        assert_eq!(gate.verify("peer"), (vec![0, 1, 2, 4, 5, 6], vec![3]));
        assert_eq!(gate.offer(9, "peer"), Gate::Accept);
        assert_eq!(gate.offer(10, "evil"), Gate::Reset);
    }

    #[test]
    fn gaps_conceal_at_most_five_frames() {
        assert_eq!(concealed(0), 0);
        assert_eq!(concealed(3), 3);
        assert_eq!(concealed(1000), 5);
    }

    /// What a test engine's devices did: each choice it opened, each `Event::Devices` it told.
    #[derive(Clone, Default)]
    struct Opens {
        choices: Arc<Mutex<Vec<AudioChoice>>>,
        told: Arc<Mutex<Vec<Opened>>>,
        /// The newest open's `Io.lost`, to play an unplugged device.
        lost: Arc<Mutex<Option<mpsc::UnboundedSender<crate::call_audio::Dir>>>>,
    }

    impl Opens {
        fn count(&self) -> usize {
            self.choices.lock().unwrap().len()
        }

        /// Unplug the open device of `dir`.
        fn unplug(&self, dir: crate::call_audio::Dir) {
            let lost = self.lost.lock().unwrap();
            lost.as_ref().expect("no device open").send(dir).unwrap();
        }

        fn choices(&self) -> Vec<AudioChoice> {
            self.choices.lock().unwrap().clone()
        }

        /// The first `n` `Event::Devices`, once there are that many.
        fn told(&self, n: usize) -> Vec<Opened> {
            let until = std::time::Instant::now() + Duration::from_secs(20);
            loop {
                let told = self.told.lock().unwrap().clone();
                if told.len() >= n || std::time::Instant::now() > until {
                    return told;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    }

    /// The `Opened` of a test factory: the ids it was asked for, as labels.
    fn labels_of(choice: &AudioChoice) -> Opened {
        Opened {
            input: choice.input.clone(),
            output: choice.output.clone(),
            ..Opened::default()
        }
    }

    fn mic(id: &str) -> AudioChoice {
        AudioChoice {
            input: Some(id.into()),
            output: None,
        }
    }

    fn engine(
        access: NodeAccess,
        offer: Option<P2p>,
        tone: bool,
    ) -> (Engine, Receiver<Event>, Receiver<Vec<i16>>) {
        let (engine, events, heard, _) = counted(access, offer, tone, false);
        (engine, events, heard)
    }

    /// An engine fed a tone (or silence) instead of a microphone; with how often its devices were opened.
    fn counted(
        access: NodeAccess,
        offer: Option<P2p>,
        tone: bool,
        deferred: bool,
    ) -> (Engine, Receiver<Event>, Receiver<Vec<i16>>, Opens) {
        counted_with(access, offer, tone, deferred, AudioChoice::default())
    }

    /// [`counted`] with these devices chosen.
    fn counted_with(
        access: NodeAccess,
        offer: Option<P2p>,
        tone: bool,
        deferred: bool,
        choice: AudioChoice,
    ) -> (Engine, Receiver<Event>, Receiver<Vec<i16>>, Opens) {
        let (events, got) = channel();
        let (played, heard) = channel();
        let opened = Opens::default();
        let choices = opened.choices.clone();
        let unplug = opened.lost.clone();
        let open = move |choice: &AudioChoice| {
            choices.lock().unwrap().push(choice.clone());
            let played = played.clone();
            let (tx, mic) = mpsc::channel(16);
            std::thread::spawn(move || {
                let mut t = 0u32;
                loop {
                    // 10 ms of 440 Hz
                    let chunk = (0..480)
                        .map(|_| {
                            t += 1;
                            let v = (t as f32 * 440.0 * std::f32::consts::TAU / RATE as f32).sin();
                            if tone { (v * 12_000.0) as i16 } else { 0 }
                        })
                        .collect();
                    if tx.blocking_send(chunk).is_err() {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
            });
            let speaker = Box::new(move |pcm: &[i16]| {
                let _ = played.send(pcm.to_vec());
            });
            let (lost, lost_rx) = mpsc::unbounded_channel();
            *unplug.lock().unwrap() = Some(lost);
            Ok((Io::with_lost(mic, speaker, lost_rx), (), labels_of(choice)))
        };
        let told = opened.told.clone();
        let engine = Engine::spawn(access, offer, deferred, open, choice, move |e| match e {
            Event::Devices(o) => told.lock().unwrap().push(o),
            e => {
                let _ = events.send(e);
            }
        });
        (engine, got, heard, opened)
    }

    /// Mean loudness of the next `samples` that `heard` plays.
    fn loudness(heard: &Receiver<Vec<i16>>, samples: usize) -> f64 {
        let mut got = Vec::new();
        while got.len() < samples {
            got.extend(
                heard
                    .recv_timeout(Duration::from_secs(20))
                    .expect("no audio"),
            );
        }
        (got.iter().map(|&s| (s as f64).powi(2)).sum::<f64>() / got.len() as f64).sqrt()
    }

    #[test]
    fn a_deferred_caller_offers_first_and_opens_its_devices_once_at_the_answer() {
        let (_rt, node) = fake(Options::default());
        let (a, a_events, _a_heard, opened) = counted(builtin(&node), None, true, true);
        let Event::Offer(Desc::P2p { peer_id, hint }) = next(&a_events) else {
            panic!("no offer");
        };
        assert_eq!(opened.count(), 0, "no device while ringing");
        a.set_muted(true); // before the answer: remembered
        let (_b, b_events, b_heard) = engine(builtin(&node), Some(P2p { peer_id, hint }), false);
        let Event::Answer(Desc::P2p { peer_id, hint }) = next(&b_events) else {
            panic!("no answer");
        };
        assert_eq!(opened.count(), 0);
        a.accept(P2p { peer_id, hint });
        assert_eq!(next(&a_events), Event::Connected);
        assert_eq!(next(&b_events), Event::Connected);
        assert_eq!(opened.count(), 1, "opened once, at the answer");
        loudness(&b_heard, FRAME * 10); // Opus' start-up
        assert!(
            loudness(&b_heard, FRAME * 25) < 100.0,
            "the mute set while ringing holds"
        );
        a.set_muted(false);
        loudness(&b_heard, FRAME * 25);
        assert!(loudness(&b_heard, FRAME * 25) > 4000.0, "the tone arrives");
        assert_eq!(opened.count(), 1);
    }

    #[test]
    fn a_deferred_caller_dropped_while_ringing_never_opens_its_devices() {
        let (_rt, node) = fake(Options::default());
        let (a, a_events, _, opened) = counted(builtin(&node), None, true, true);
        assert!(matches!(next(&a_events), Event::Offer(Desc::P2p { .. })));
        drop(a);
        assert!(a_events.recv_timeout(Duration::from_secs(2)).is_err());
        assert_eq!(opened.count(), 0);
        // a callee is never deferred
        let peer = P2p {
            peer_id: "12D3A".into(),
            hint: String::new(),
        };
        let (_b, b_events, _, opened) = counted(builtin(&node), Some(peer), false, true);
        assert!(matches!(next(&b_events), Event::Answer(_)));
        assert_eq!(opened.count(), 1);
    }

    /// The next event but `Devices`.
    fn next(events: &Receiver<Event>) -> Event {
        loop {
            match events
                .recv_timeout(Duration::from_secs(20))
                .expect("no event from the engine")
            {
                Event::Devices(_) => {}
                e => return e,
            }
        }
    }

    fn fake(options: Options) -> (tokio::runtime::Runtime, FakeNode) {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .unwrap();
        let node = rt.block_on(FakeNode::start(options));
        (rt, node)
    }

    fn builtin(node: &FakeNode) -> NodeAccess {
        NodeAccess {
            url: node.url.clone(),
            token: Some("node-token".into()),
            local: false,
        }
    }

    #[test]
    fn two_engines_hear_each_other_through_the_node_and_mute_silences() {
        let (_rt, node) = fake(Options::default());
        let (a, a_events, _a_heard) = engine(builtin(&node), None, true);
        let Event::Offer(Desc::P2p { peer_id, hint }) = next(&a_events) else {
            panic!("no offer");
        };
        assert!(!hint.is_empty());
        let (_b, b_events, b_heard) = engine(builtin(&node), Some(P2p { peer_id, hint }), false);
        let Event::Answer(Desc::P2p { peer_id, hint }) = next(&b_events) else {
            panic!("no answer");
        };
        a.accept(P2p { peer_id, hint });
        assert_eq!(next(&a_events), Event::Connected);
        assert_eq!(next(&b_events), Event::Connected);

        // every client asked for live framing
        for r in node.requests.lock().unwrap().iter() {
            if r["op"] == "register" || r["op"] == "open" {
                assert_eq!(r["framing"], "live", "{r}");
                assert_eq!(r["protocol"], AUDIO_PROTOCOL);
            }
            if r["op"] == "hello" {
                assert_eq!(r["auth"]["token"], "node-token");
                assert_eq!(r["scopes"]["status"], true);
            }
        }

        let loudness = |samples: usize| {
            let mut got = Vec::new();
            while got.len() < samples {
                got.extend(
                    b_heard
                        .recv_timeout(Duration::from_secs(20))
                        .expect("no audio"),
                );
            }
            (got.iter().map(|&s| (s as f64).powi(2)).sum::<f64>() / got.len() as f64).sqrt()
        };
        loudness(FRAME * 10); // Opus' start-up
        assert!(loudness(FRAME * 25) > 4000.0, "the tone arrives");

        a.set_muted(true);
        loudness(FRAME * 25); // what was on its way
        assert!(loudness(FRAME * 25) < 100.0, "muted is silent");

        drop(a); // hanging up ends the thread and its events
        assert!(a_events.recv_timeout(Duration::from_secs(5)).is_err());
        // b loses its peer's channels
        assert_eq!(next(&b_events), Event::Disconnected);
    }

    #[test]
    fn a_local_node_asks_for_approval_and_hands_back_its_grant() {
        let (_rt, node) = fake(Options {
            plan: Plan::Challenge(Some("granted".into())),
            ..Options::default()
        });
        let access = NodeAccess {
            url: node.url.clone(),
            token: Some("revoked".into()),
            local: true,
        };
        let (_a, events, _) = engine(access, None, false);
        assert_eq!(
            next(&events),
            Event::Token(None),
            "the refused token is dropped"
        );
        assert_eq!(
            next(&events),
            Event::Approval("http://127.0.0.1:1/approve/abc".into())
        );
        assert_eq!(next(&events), Event::Token(Some("granted".into())));
        assert!(matches!(next(&events), Event::Offer(Desc::P2p { .. })));
    }

    #[test]
    fn a_denied_approval_is_an_error() {
        let (_rt, node) = fake(Options {
            plan: Plan::Challenge(None),
            ..Options::default()
        });
        let access = NodeAccess {
            url: node.url.clone(),
            token: None,
            local: true,
        };
        let (_a, events, _) = engine(access, None, false);
        assert!(matches!(next(&events), Event::Approval(_)));
        assert_eq!(next(&events), Event::Error(rtc_client::NOT_ALLOWED.into()));
    }

    #[test]
    fn a_device_that_cannot_open_is_an_error() {
        let (events, got) = channel();
        let access = NodeAccess {
            url: "ws://127.0.0.1:1/v3".into(),
            token: None,
            local: false,
        };
        let _engine = Engine::spawn(
            access,
            None,
            false,
            |_: &AudioChoice| Err::<(Io, (), Opened), _>("No microphone was found".into()),
            AudioChoice::default(),
            move |e| {
                let _ = events.send(e);
            },
        );
        assert_eq!(next(&got), Event::Error("No microphone was found".into()));
    }

    #[test]
    fn a_switch_mid_call_reopens_once_with_the_new_choice() {
        let (_rt, node) = fake(Options::default());
        let (a, a_events, _a_heard, opened) =
            counted_with(builtin(&node), None, true, false, mic("aaaaaaaaaaaaaaaa"));
        let Event::Offer(Desc::P2p { peer_id, hint }) = next(&a_events) else {
            panic!("no offer");
        };
        assert_eq!(
            opened.told(1),
            [labels_of(&mic("aaaaaaaaaaaaaaaa"))],
            "told at the open"
        );
        let (_b, b_events, b_heard) = engine(builtin(&node), Some(P2p { peer_id, hint }), false);
        let Event::Answer(Desc::P2p { peer_id, hint }) = next(&b_events) else {
            panic!("no answer");
        };
        a.accept(P2p { peer_id, hint });
        assert_eq!(next(&a_events), Event::Connected);
        assert_eq!(next(&b_events), Event::Connected);
        loudness(&b_heard, FRAME * 10); // Opus' start-up
        a.set_devices(mic("bbbbbbbbbbbbbbbb"));
        assert_eq!(
            opened.told(2),
            [
                labels_of(&mic("aaaaaaaaaaaaaaaa")),
                labels_of(&mic("bbbbbbbbbbbbbbbb"))
            ]
        );
        assert_eq!(
            opened.choices(),
            [mic("aaaaaaaaaaaaaaaa"), mic("bbbbbbbbbbbbbbbb")],
            "reopened once"
        );
        loudness(&b_heard, FRAME * 25);
        assert!(
            loudness(&b_heard, FRAME * 25) > 4000.0,
            "the new microphone is heard"
        );
        // the same choice again (a camera change): nothing reopens
        a.set_devices(mic("bbbbbbbbbbbbbbbb"));
        a.set_muted(true); // after it in the queue
        loudness(&b_heard, FRAME * 25);
        assert!(loudness(&b_heard, FRAME * 25) < 100.0);
        assert_eq!(opened.count(), 2);
        assert_eq!(opened.told.lock().unwrap().len(), 2, "told once per open");
    }

    #[test]
    fn a_deferred_caller_opens_the_choice_it_has_at_the_answer() {
        let (_rt, node) = fake(Options::default());
        let (a, a_events, _, opened) =
            counted_with(builtin(&node), None, true, true, mic("aaaaaaaaaaaaaaaa"));
        let Event::Offer(Desc::P2p { peer_id, hint }) = next(&a_events) else {
            panic!("no offer");
        };
        a.set_devices(mic("bbbbbbbbbbbbbbbb")); // while ringing: kept
        let (_b, b_events, _b_heard) = engine(builtin(&node), Some(P2p { peer_id, hint }), false);
        let Event::Answer(Desc::P2p { peer_id, hint }) = next(&b_events) else {
            panic!("no answer");
        };
        assert_eq!(opened.count(), 0, "no device while ringing");
        a.accept(P2p { peer_id, hint });
        assert_eq!(next(&a_events), Event::Connected);
        assert_eq!(next(&b_events), Event::Connected);
        assert_eq!(opened.choices(), [mic("bbbbbbbbbbbbbbbb")]);
        assert_eq!(opened.told(1), [labels_of(&mic("bbbbbbbbbbbbbbbb"))]);
    }

    #[test]
    fn a_device_unplugged_mid_call_falls_back_to_the_default_and_says_so() {
        let (_rt, node) = fake(Options::default());
        let (a, a_events, _a_heard, opened) =
            counted_with(builtin(&node), None, true, false, mic("aaaaaaaaaaaaaaaa"));
        let Event::Offer(Desc::P2p { peer_id, hint }) = next(&a_events) else {
            panic!("no offer");
        };
        let (_b, b_events, b_heard) = engine(builtin(&node), Some(P2p { peer_id, hint }), false);
        let Event::Answer(Desc::P2p { peer_id, hint }) = next(&b_events) else {
            panic!("no answer");
        };
        a.accept(P2p { peer_id, hint });
        assert_eq!(next(&a_events), Event::Connected);
        assert_eq!(next(&b_events), Event::Connected);
        loudness(&b_heard, FRAME * 10); // Opus' start-up
        opened.unplug(crate::call_audio::Dir::In);
        let told = opened.told(2);
        assert_eq!(
            told[1],
            Opened {
                fallback_input: true,
                ..Opened::default()
            },
            "the default microphone, and a notice"
        );
        assert_eq!(
            opened.choices(),
            [mic("aaaaaaaaaaaaaaaa"), AudioChoice::default()]
        );
        loudness(&b_heard, FRAME * 25);
        assert!(loudness(&b_heard, FRAME * 25) > 4000.0, "the call goes on");
        // the choice is kept: choosing it again tries it again
        a.set_devices(mic("aaaaaaaaaaaaaaaa"));
        assert_eq!(opened.told(3)[2], labels_of(&mic("aaaaaaaaaaaaaaaa")));
        assert_eq!(opened.count(), 3);
    }

    /// TASK-103: hanging up ends the engine's rtc-node session with a close frame, not by dropping the socket under it,
    /// and the engine's thread is done within the flush's bound.
    #[test]
    fn a_dropped_engine_ends_its_session_with_a_close_frame() {
        use crate::rtc_client::fake::Ends;
        let ends_within = |node: &FakeNode, want: Ends| {
            let until = std::time::Instant::now() + Duration::from_secs(1);
            while node.ends() != want && std::time::Instant::now() < until {
                std::thread::sleep(Duration::from_millis(5));
            }
            node.ends()
        };
        let (_rt, node) = fake(Options::default());
        // a caller ringing
        let (a, a_events, _) = engine(builtin(&node), None, false);
        assert!(matches!(next(&a_events), Event::Offer(Desc::P2p { .. })));
        assert_eq!(node.ends(), Ends::default());
        drop(a);
        let one = Ends {
            closed: 1,
            ended: 1,
        };
        assert_eq!(ends_within(&node, one), one, "a close frame within 1 s");
        assert!(
            matches!(
                a_events.recv_timeout(Duration::from_secs(1)),
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected)
            ),
            "its thread ends, and no event after the hang-up"
        );
        // both connected, the callee hangs up
        let (a, a_events, _) = engine(builtin(&node), None, true);
        let Event::Offer(Desc::P2p {
            peer_id: pa,
            hint: ha,
        }) = next(&a_events)
        else {
            panic!("no offer");
        };
        let (b, b_events, _) = engine(
            builtin(&node),
            Some(P2p {
                peer_id: pa,
                hint: ha,
            }),
            true,
        );
        let Event::Answer(Desc::P2p { peer_id, hint }) = next(&b_events) else {
            panic!("no answer");
        };
        a.accept(P2p { peer_id, hint });
        assert_eq!(next(&a_events), Event::Connected);
        assert_eq!(next(&b_events), Event::Connected);
        drop(b);
        let two = Ends {
            closed: 2,
            ended: 2,
        };
        assert_eq!(ends_within(&node, two), two);
        assert_eq!(
            next(&a_events),
            Event::Disconnected,
            "the caller loses its peer"
        );
        drop(a);
        let three = Ends {
            closed: 3,
            ended: 3,
        };
        assert_eq!(ends_within(&node, three), three);
    }
}
