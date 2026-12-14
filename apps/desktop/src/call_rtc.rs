//! The `rust` call backend (TASK-084): webrtc-rs with `cpal` capture and playback, audio only, for webviews without
//! WebRTC (Linux) and for those who choose it. No audio passes through the webview. Ported from spore's `rtc.rs`: one
//! offer and one answer, each with all candidates (no trickle), same STUN, no TURN.

use std::sync::Arc;
use std::time::{Duration, Instant};

use rtc::ice::mdns::MulticastDnsMode;
use rtc::media::Sample;
use rtc::media_stream::MediaStreamTrack;
use rtc::peer_connection::configuration::media_engine::MIME_TYPE_OPUS;
use rtc::rtp_transceiver::rtp_sender::{
    RTCRtpCodec, RTCRtpCodecParameters, RTCRtpCodingParameters, RTCRtpEncodingParameters,
    RtpCodecKind,
};
use tokio::sync::{mpsc, oneshot, watch};

use crate::call_audio::{Audio, AudioChoice, FRAME, Io, MAX_CONCEALED, Opened, RATE, devices_for};
pub use crate::call_audio::{Desc, Event};
use webrtc::media_stream::track_local::TrackLocal;
use webrtc::media_stream::track_local::static_sample::TrackLocalStaticSample;
use webrtc::media_stream::track_remote::{TrackRemote, TrackRemoteEvent};
use webrtc::peer_connection::{
    MediaEngine, PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler,
    RTCConfigurationBuilder, RTCIceGatheringState, RTCIceServer, RTCPeerConnectionState,
    RTCSessionDescription, Registry, SettingEngineBuilder, register_default_interceptors,
};

const STUN: &str = "stun:stun.l.google.com:19302";
const GATHER_TIMEOUT: Duration = Duration::from_secs(4);
const LOST_TIMEOUT: Duration = Duration::from_secs(15);

enum Cmd {
    Answer(String),
    Mute(bool),
    Devices(AudioChoice),
}

/// One call's audio. Dropping it hangs up and releases the microphone.
pub struct Engine {
    cmds: mpsc::UnboundedSender<Cmd>,
    _stop: oneshot::Sender<()>,
}

impl Engine {
    /// A caller's engine (`offer` None, which emits `Offer`) or a callee's, which answers `offer`. Turns the
    /// microphone (`choice`'s, TASK-106) on: a callee's is started only after Accept. `deferred` (a caller with two offers, TASK-095): the
    /// offer comes first and the microphone opens only at [`Engine::accept`], so a call answered on its other
    /// transport, or dropped while ringing, never touches the audio devices.
    pub fn start(
        offer: Option<String>,
        deferred: bool,
        choice: AudioChoice,
        emit: impl Fn(Event) + Send + 'static,
    ) -> Engine {
        Self::spawn(
            offer,
            deferred,
            "0.0.0.0:0",
            vec![STUN.into()],
            devices_for,
            choice,
            emit,
        )
    }

    pub fn accept(&self, answer: String) {
        let _ = self.cmds.send(Cmd::Answer(answer));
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
        offer: Option<String>,
        deferred: bool,
        bind: &'static str,
        stun: Vec<String>,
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
            match runtime {
                Ok(runtime) => runtime.block_on(async {
                    tokio::select! {
                        _ = stopped => {}
                        r = session(offer, bind, stun, audio, io, commands, &emit) => {
                            if let Err(e) = r {
                                emit(Event::Error(e));
                            }
                        }
                    }
                }),
                Err(e) => emit(Event::Error(e.to_string())),
            }
        });
        Engine { cmds, _stop: stop }
    }
}

enum Net {
    State(RTCPeerConnectionState),
    Rtp(u16, bytes::Bytes),
}

struct Handler {
    gathered: watch::Sender<bool>,
    events: mpsc::UnboundedSender<Net>,
}

#[async_trait::async_trait]
impl PeerConnectionEventHandler for Handler {
    async fn on_ice_gathering_state_change(&self, state: RTCIceGatheringState) {
        if state == RTCIceGatheringState::Complete {
            let _ = self.gathered.send(true);
        }
    }

    async fn on_connection_state_change(&self, state: RTCPeerConnectionState) {
        let _ = self.events.send(Net::State(state));
    }

    async fn on_track(&self, track: Arc<dyn TrackRemote>) {
        let events = self.events.clone();
        tokio::spawn(async move {
            while let Some(event) = track.poll().await {
                match event {
                    TrackRemoteEvent::OnRtpPacket(p) => {
                        if events
                            .send(Net::Rtp(p.header.sequence_number, p.payload))
                            .is_err()
                        {
                            break;
                        }
                    }
                    TrackRemoteEvent::OnEnded => break,
                    _ => {}
                }
            }
        });
    }
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn opus_codec() -> RTCRtpCodec {
    RTCRtpCodec {
        mime_type: MIME_TYPE_OPUS.to_owned(),
        clock_rate: RATE,
        channels: 2, // how Opus is always named in SDP, mono or not
        sdp_fmtp_line: "minptime=10;useinbandfec=1".to_owned(),
        rtcp_feedback: vec![],
    }
}

/// The session runs until the connection is lost for good; the caller of `block_on` cancels it to hang up.
async fn session<G>(
    offer: Option<String>,
    bind: &str,
    stun: Vec<String>,
    mut audio: Audio<impl FnMut(&AudioChoice) -> Result<(Io, G, Opened), String>, G>,
    mut io: Io,
    mut commands: mpsc::UnboundedReceiver<Cmd>,
    emit: &impl Fn(Event),
) -> Result<(), String> {
    let (gathered, mut is_gathered) = watch::channel(false);
    let (events, mut network) = mpsc::unbounded_channel();

    // Opus and nothing else: a video offer gets its video refused
    let mut media = MediaEngine::default();
    media
        .register_codec(
            RTCRtpCodecParameters {
                rtp_codec: opus_codec(),
                payload_type: 111,
            },
            RtpCodecKind::Audio,
        )
        .map_err(err)?;
    let registry = register_default_interceptors(Registry::new(), &mut media).map_err(err)?;
    let ice_servers = if stun.is_empty() {
        vec![]
    } else {
        vec![RTCIceServer {
            urls: stun,
            ..Default::default()
        }]
    };
    let pc = PeerConnectionBuilder::new()
        .with_configuration(
            RTCConfigurationBuilder::new()
                .with_ice_servers(ice_servers)
                .build(),
        )
        .with_media_engine(media)
        .with_interceptor_registry(registry)
        // WebView2 and browsers hide LAN addresses behind .local names: resolve them, without revealing ours
        .with_setting_engine(
            SettingEngineBuilder::new()
                .with_multicast_dns_mode(MulticastDnsMode::QueryOnly)
                .with_multicast_dns_timeout(Some(Duration::from_secs(5)))
                .build(),
        )
        .with_handler(Arc::new(Handler { gathered, events }))
        .with_udp_addrs(vec![bind.to_string()])
        .build()
        .await
        .map_err(err)?;

    let ssrc = {
        use std::hash::{BuildHasher, RandomState};
        RandomState::new().hash_one(Instant::now()) as u32
    };
    let track = Arc::new(
        TrackLocalStaticSample::new(
            Instant::now(),
            MediaStreamTrack::new(
                "radica-call".to_owned(),
                format!("audio-{ssrc}"),
                "Radica call".to_owned(),
                RtpCodecKind::Audio,
                vec![RTCRtpEncodingParameters {
                    rtp_coding_parameters: RTCRtpCodingParameters {
                        ssrc: Some(ssrc),
                        ..Default::default()
                    },
                    codec: opus_codec(),
                    ..Default::default()
                }],
            ),
        )
        .map_err(err)?,
    );

    let answering = offer.is_some();
    if let Some(sdp) = offer {
        let offer = RTCSessionDescription::offer(sdp).map_err(err)?;
        pc.set_remote_description(offer).await.map_err(err)?;
    }
    let sender = pc
        .add_track(track.clone() as Arc<dyn TrackLocal>)
        .await
        .map_err(err)?;
    let local = if answering {
        pc.create_answer(None).await.map_err(err)?
    } else {
        pc.create_offer(None).await.map_err(err)?
    };
    pc.set_local_description(local).await.map_err(err)?;
    // after the timeout, whatever candidates there are
    let _ = tokio::time::timeout(GATHER_TIMEOUT, is_gathered.wait_for(|done| *done)).await;
    let sdp = pc.local_description().await.ok_or("no local description")?;
    emit(if answering {
        Event::Answer(Desc::Sdp(sdp.sdp))
    } else {
        Event::Offer(Desc::Sdp(sdp.sdp))
    });

    let mut encoder =
        opus::Encoder::new(RATE, opus::Channels::Mono, opus::Application::Voip).map_err(err)?;
    let mut decoder = opus::Decoder::new(RATE, opus::Channels::Mono).map_err(err)?;
    let mut pcm: Vec<i16> = Vec::new();
    let mut packet = [0u8; 4000];
    let mut heard = [0i16; FRAME * 6]; // room for Opus' longest frame, 120 ms
    let mut payload_type = None;
    let mut expected: Option<u16> = None;
    let mut muted = false;
    let mut lost: Option<tokio::time::Instant> = None;
    loop {
        tokio::select! {
            command = commands.recv() => match command {
                Some(Cmd::Answer(sdp)) => {
                    let answer = RTCSessionDescription::answer(sdp).map_err(err)?;
                    pc.set_remote_description(answer).await.map_err(err)?;
                    // a deferred caller's microphone: now that this transport won
                    if let Some(opened) = audio.open(&mut io)? {
                            emit(Event::Devices(opened));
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
                    // silence, not a gap: the other side's jitter buffer keeps its clock
                    if muted {
                        frame.fill(0);
                    }
                    if payload_type.is_none() {
                        // known once both descriptions are in
                        payload_type = sender.get_parameters().await.ok()
                            .and_then(|p| p.rtp_parameters.codecs.first().map(|c| c.payload_type));
                    }
                    let Some(pt) = payload_type else { continue };
                    let len = encoder.encode(&frame, &mut packet).map_err(err)?;
                    let sample = Sample {
                        data: bytes::Bytes::copy_from_slice(&packet[..len]),
                        duration: Duration::from_millis(20),
                        ..Sample::new(Instant::now())
                    };
                    // fails until the connection is up: that audio is not wanted later
                    let _ = track.sample_writer(ssrc, pt).write_sample(&sample).await;
                }
            }
            Some(event) = network.recv() => match event {
                Net::State(RTCPeerConnectionState::Connected) => {
                    lost = None;
                    emit(Event::Connected);
                }
                Net::State(RTCPeerConnectionState::Disconnected) => {
                    lost = Some(tokio::time::Instant::now() + LOST_TIMEOUT);
                    emit(Event::Disconnected);
                }
                Net::State(RTCPeerConnectionState::Failed) => {
                    emit(Event::Failed);
                    break;
                }
                Net::State(_) => {}
                Net::Rtp(seq, payload) => {
                    if let Some(expected) = expected {
                        let gap = seq.wrapping_sub(expected);
                        if gap >= 0x8000 {
                            continue; // late or duplicate: its slot has been played
                        }
                        // conceal short losses (Opus PLC) instead of a click
                        for _ in 0..gap.min(MAX_CONCEALED) {
                            if let Ok(n) = decoder.decode(&[], &mut heard[..FRAME], false) {
                                (io.speaker)(&heard[..n]);
                            }
                        }
                    }
                    expected = Some(seq.wrapping_add(1));
                    // an undecodable packet is the other side's problem: skip it
                    if let Ok(n) = decoder.decode(&payload, &mut heard, false) {
                        (io.speaker)(&heard[..n]);
                    }
                }
            },
            _ = tokio::time::sleep_until(lost.unwrap_or_else(tokio::time::Instant::now)), if lost.is_some() => {
                emit(Event::Failed);
                break;
            }
        }
    }
    pc.close().await.map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;
    use std::sync::mpsc::{Receiver, channel};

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

    fn engine(offer: Option<String>, tone: bool) -> (Engine, Receiver<Event>, Receiver<Vec<i16>>) {
        let (engine, events, heard, _) = counted(offer, tone, false);
        (engine, events, heard)
    }

    /// An engine fed a tone (or silence) instead of a microphone, on loopback, without STUN; with how often its
    /// devices were opened.
    fn counted(
        offer: Option<String>,
        tone: bool,
        deferred: bool,
    ) -> (Engine, Receiver<Event>, Receiver<Vec<i16>>, Opens) {
        counted_with(offer, tone, deferred, AudioChoice::default())
    }

    /// [`counted`] with these devices chosen.
    fn counted_with(
        offer: Option<String>,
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
        let engine = Engine::spawn(
            offer,
            deferred,
            "127.0.0.1:0",
            vec![],
            open,
            choice,
            move |e| match e {
                Event::Devices(o) => told.lock().unwrap().push(o),
                e => {
                    let _ = events.send(e);
                }
            },
        );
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
        let (a, a_events, _a_heard, opened) = counted(None, true, true);
        let Event::Offer(Desc::Sdp(offer)) = next(&a_events) else {
            panic!("no offer");
        };
        assert_eq!(opened.count(), 0, "no device while ringing");
        a.set_muted(true); // before the answer: remembered
        let (_b, b_events, b_heard) = engine(Some(offer), false);
        let Event::Answer(Desc::Sdp(answer)) = next(&b_events) else {
            panic!("no answer");
        };
        assert_eq!(opened.count(), 0);
        a.accept(answer);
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
        let (a, a_events, _, opened) = counted(None, true, true);
        assert!(matches!(next(&a_events), Event::Offer(Desc::Sdp(_))));
        drop(a);
        assert!(a_events.recv_timeout(Duration::from_secs(2)).is_err());
        assert_eq!(opened.count(), 0);
        // a deferred engine whose devices fail says so at the answer, not before
        let (events, got) = channel();
        let a = Engine::spawn(
            None,
            true,
            "127.0.0.1:0",
            vec![],
            |_: &AudioChoice| Err::<(Io, (), Opened), _>("No microphone was found".into()),
            AudioChoice::default(),
            move |e| {
                let _ = events.send(e);
            },
        );
        let Event::Offer(Desc::Sdp(offer)) = next(&got) else {
            panic!("no offer");
        };
        let (_b, b_events, _) = engine(Some(offer), false);
        let Event::Answer(Desc::Sdp(answer)) = next(&b_events) else {
            panic!("no answer");
        };
        a.accept(answer);
        assert_eq!(next(&got), Event::Error("No microphone was found".into()));
    }

    #[test]
    fn a_callee_is_never_deferred() {
        let (a, a_events, _) = engine(None, false);
        let Event::Offer(Desc::Sdp(offer)) = next(&a_events) else {
            panic!("no offer");
        };
        let (_b, b_events, _, opened) = counted(Some(offer), false, true);
        assert!(matches!(next(&b_events), Event::Answer(_)));
        assert_eq!(opened.count(), 1);
        drop(a);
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

    #[test]
    fn two_engines_hear_each_other_and_mute_silences() {
        let (a, a_events, _a_heard) = engine(None, true);
        let Event::Offer(Desc::Sdp(offer)) = next(&a_events) else {
            panic!("no offer");
        };
        assert!(
            offer.contains("a=candidate"),
            "the offer carries its candidates"
        );
        let (_b, b_events, b_heard) = engine(Some(offer), false);
        let Event::Answer(Desc::Sdp(answer)) = next(&b_events) else {
            panic!("no answer");
        };
        a.accept(answer);
        assert_eq!(next(&a_events), Event::Connected);
        assert_eq!(next(&b_events), Event::Connected);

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
    }

    #[test]
    fn a_video_offer_is_answered_with_audio_only() {
        let (events, got) = channel();
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let offer = runtime.block_on(async {
            let (gathered, _) = watch::channel(false);
            let (tx, _rx) = mpsc::unbounded_channel();
            let mut media = MediaEngine::default();
            media.register_default_codecs().unwrap();
            let pc = PeerConnectionBuilder::new()
                .with_media_engine(media)
                .with_handler(Arc::new(Handler {
                    gathered,
                    events: tx,
                }))
                .with_udp_addrs(vec!["127.0.0.1:0".to_string()])
                .build()
                .await
                .unwrap();
            for kind in [RtpCodecKind::Audio, RtpCodecKind::Video] {
                pc.add_transceiver_from_kind(kind, None).await.unwrap();
            }
            pc.create_offer(None).await.unwrap().sdp
        });
        assert!(offer.contains("m=video 9"), "{offer}");
        let open = |_: &AudioChoice| {
            let (_tx, mic) = mpsc::channel(1);
            let speaker = Box::new(|_: &[i16]| {});
            Ok((Io::new(mic, speaker), (), Opened::default()))
        };
        let _engine = Engine::spawn(
            Some(offer),
            false,
            "127.0.0.1:0",
            vec![],
            open,
            AudioChoice::default(),
            move |e| {
                let _ = events.send(e);
            },
        );
        let Event::Answer(Desc::Sdp(answer)) = next(&got) else {
            panic!("no answer");
        };
        assert!(answer.contains("m=audio 9"), "{answer}");
        assert!(answer.contains("m=video 0"), "{answer}");
    }

    #[test]
    fn a_device_that_cannot_open_is_an_error() {
        let (events, got) = channel();
        let _engine = Engine::spawn(
            None,
            false,
            "127.0.0.1:0",
            vec![],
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
        let (a, a_events, _a_heard, opened) =
            counted_with(None, true, false, mic("aaaaaaaaaaaaaaaa"));
        let Event::Offer(Desc::Sdp(offer)) = next(&a_events) else {
            panic!("no offer");
        };
        assert_eq!(
            opened.told(1),
            [labels_of(&mic("aaaaaaaaaaaaaaaa"))],
            "told at the open"
        );
        let (_b, b_events, b_heard) = engine(Some(offer), false);
        let Event::Answer(Desc::Sdp(answer)) = next(&b_events) else {
            panic!("no answer");
        };
        a.accept(answer);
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
        let (a, a_events, _, opened) = counted_with(None, true, true, mic("aaaaaaaaaaaaaaaa"));
        let Event::Offer(Desc::Sdp(offer)) = next(&a_events) else {
            panic!("no offer");
        };
        a.set_devices(mic("bbbbbbbbbbbbbbbb")); // while ringing: kept
        let (_b, b_events, _b_heard) = engine(Some(offer), false);
        let Event::Answer(Desc::Sdp(answer)) = next(&b_events) else {
            panic!("no answer");
        };
        assert_eq!(opened.count(), 0, "no device while ringing");
        a.accept(answer);
        assert_eq!(next(&a_events), Event::Connected);
        assert_eq!(next(&b_events), Event::Connected);
        assert_eq!(opened.choices(), [mic("bbbbbbbbbbbbbbbb")]);
        assert_eq!(opened.told(1), [labels_of(&mic("bbbbbbbbbbbbbbbb"))]);
    }

    #[test]
    fn a_device_unplugged_mid_call_falls_back_to_the_default_and_says_so() {
        let (a, a_events, _a_heard, opened) =
            counted_with(None, true, false, mic("aaaaaaaaaaaaaaaa"));
        let Event::Offer(Desc::Sdp(offer)) = next(&a_events) else {
            panic!("no offer");
        };
        let (_b, b_events, b_heard) = engine(Some(offer), false);
        let Event::Answer(Desc::Sdp(answer)) = next(&b_events) else {
            panic!("no answer");
        };
        a.accept(answer);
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
}
