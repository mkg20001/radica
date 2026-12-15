//! What both native call engines share (TASK-092): the microphone and speaker through `cpal` at 48 kHz mono, a
//! resampler, Opus' frame size, and the events an engine reports. Moved from `call_rtc.rs`, so the `rust` backend
//! (`call_rtc.rs`) and native libp2p (`call_libp2p.rs`) run the same audio code. TASK-106: the user's choice of
//! devices ([`AudioChoice`], opaque ids from [`device_id`]), listed by [`list_devices`], opened by [`devices_for`] with
//! the default in place of a device that is gone, and switched mid-call by [`Audio::switch`].

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, Sample as _, SampleFormat, SizedSample};
use tokio::sync::mpsc;

pub const RATE: u32 = 48_000;
/// 20 ms of mono audio, what Opus frames carry.
pub const FRAME: usize = 960;
/// Gaps longer than this many lost packets are not concealed.
pub const MAX_CONCEALED: u16 = 5;

/// A session's offer or answer: an SDP (`rust`), or a node's peer id and hint (libp2p).
#[derive(Debug, PartialEq)]
pub enum Desc {
    Sdp(String),
    P2p { peer_id: String, hint: String },
}

/// Plays 48 kHz mono PCM.
pub type Speaker = Box<dyn FnMut(&[i16]) + Send>;

/// The microphone or the speaker.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dir {
    In,
    Out,
}

/// The audio devices the user chose (TASK-106): opaque [`device_id`]s, None for the system default.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AudioChoice {
    pub input: Option<String>,
    pub output: Option<String>,
}

impl AudioChoice {
    fn of(&self, dir: Dir) -> Option<&str> {
        match dir {
            Dir::In => self.input.as_deref(),
            Dir::Out => self.output.as_deref(),
        }
    }
}

/// One device as the page and the call window see it: an opaque id and a name, nothing else.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NativeDevice {
    pub id: String,
    pub label: String,
}

/// What [`list_devices`] found.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct NativeDeviceList {
    pub inputs: Vec<NativeDevice>,
    pub outputs: Vec<NativeDevice>,
}

/// The devices an open (or a switch) actually got: their names, and for each direction whether a chosen device was
/// not available and the default opened instead.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Opened {
    pub input: Option<String>,
    pub output: Option<String>,
    pub fallback_input: bool,
    pub fallback_output: bool,
}

/// What an engine tells the page and the call window (`call::Relay::engine_event`).
#[derive(Debug, PartialEq)]
pub enum Event {
    Offer(Desc),
    Answer(Desc),
    Connected,
    Disconnected,
    Failed,
    Error(String),
    /// A local rtc-node asks the user: open this approval page.
    Approval(String),
    /// A local rtc-node's grant for the host: a new token to keep, or None to drop the stored one.
    Token(Option<String>),
    /// The audio devices just opened (after each open, switch or fallback).
    Devices(Opened),
}

/// A device lost again this soon after the last one was replaced ends the call ([`Audio::lost`]).
pub const LOST_AGAIN: std::time::Duration = std::time::Duration::from_secs(2);

/// The longest device name the page and the window are shown (`callDevices.ts`' label limit).
pub const MAX_LABEL_CHARS: usize = 128;

/// A device's opaque id: the first 16 hex digits of `sha256("radica-call-audio:" + "in"|"out" + ":" + key)`, where
/// the key is cpal's stable `DeviceId` string (host-prefixed, e.g. `pipewire:alsa_input.pci-...`, TASK-117; the fake
/// devices use their names). The same key gives the same id on every run; the page never learns more than this and
/// the label.
pub fn device_id(dir: Dir, key: &str) -> String {
    use sha2::{Digest, Sha256};
    let dir = match dir {
        Dir::In => "in",
        Dir::Out => "out",
    };
    let digest = Sha256::digest(format!("radica-call-audio:{dir}:{key}").as_bytes());
    hex::encode(&digest[..8])
}

/// A device name as shown: control characters as spaces, trimmed, at most [`MAX_LABEL_CHARS`] characters.
pub fn device_label(name: &str) -> String {
    let clean: String = name
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    clean.trim().chars().take(MAX_LABEL_CHARS).collect()
}

/// The list of these `(key, name)` devices: ids from the key ([`device_id`]), labels from the name by
/// [`device_label`]; devices with an empty label and repeated keys dropped (two devices may share a label).
pub fn list_of(
    inputs: impl IntoIterator<Item = (String, String)>,
    outputs: impl IntoIterator<Item = (String, String)>,
) -> NativeDeviceList {
    let devices = |dir: Dir, found: &mut dyn Iterator<Item = (String, String)>| {
        let mut seen = std::collections::HashSet::new();
        found
            .filter(|(key, name)| !device_label(name).is_empty() && seen.insert(key.clone()))
            .map(|(key, name)| NativeDevice {
                id: device_id(dir, &key),
                label: device_label(&name),
            })
            .collect()
    };
    NativeDeviceList {
        inputs: devices(Dir::In, &mut inputs.into_iter()),
        outputs: devices(Dir::Out, &mut outputs.into_iter()),
    }
}

/// The microphones and speakers of `cpal`'s default host (an error is an empty list). On Linux that host is PipeWire
/// when its socket is there, else PulseAudio, else ALSA (TASK-117). Can be slow (ALSA opens every PCM), so it runs
/// off the event loop. A debug build with `RADICA_CALL_FAKE_AUDIO=1` lists [`fake_list`] instead.
pub fn list_devices() -> NativeDeviceList {
    #[cfg(debug_assertions)]
    if fake_audio() {
        return fake_list();
    }
    let host = cpal::default_host();
    let keyed = |devices: Option<Vec<cpal::Device>>| -> Vec<(String, String)> {
        devices
            .unwrap_or_default()
            .iter()
            .filter_map(|d| Some((device_key(d)?, device_name(d))))
            .collect()
    };
    let inputs = keyed(host.input_devices().ok().map(Iterator::collect));
    let outputs = keyed(host.output_devices().ok().map(Iterator::collect));
    list_of(inputs, outputs)
}

/// A cpal device's key for [`device_id`]: its host's stable `DeviceId` string (unique per device; names can repeat,
/// and PipeWire's are localized).
fn device_key(d: &cpal::Device) -> Option<String> {
    d.id().ok().map(|id| id.to_string())
}

/// A cpal device's human name (empty when the host gives none).
fn device_name(d: &cpal::Device) -> String {
    d.description()
        .map(|desc| desc.name().to_owned())
        .unwrap_or_default()
}

/// What [`devices_for`] opened, held for its `Drop`: the input and output streams stop when dropped.
pub enum Streams {
    /// The input and the output stream (boxed: cpal 0.18's streams are large).
    Cpal(#[allow(dead_code)] Box<(cpal::Stream, cpal::Stream)>),
    /// [`fake_devices`]: its microphone thread ends with the session's receiver.
    #[cfg(debug_assertions)]
    Fake,
}

/// The microphone and speaker as the session sees them: 48 kHz mono.
pub struct Io {
    pub mic: mpsc::Receiver<Vec<i16>>,
    pub speaker: Speaker,
    /// A device of this direction went away mid-call (unplugged): the session switches to the default
    /// ([`Audio::lost`]). Closed, so never firing, unless made by [`Io::with_lost`].
    pub lost: mpsc::UnboundedReceiver<Dir>,
}

impl Io {
    pub fn new(mic: mpsc::Receiver<Vec<i16>>, speaker: Speaker) -> Io {
        Io::with_lost(mic, speaker, mpsc::unbounded_channel().1)
    }

    pub fn with_lost(
        mic: mpsc::Receiver<Vec<i16>>,
        speaker: Speaker,
        lost: mpsc::UnboundedReceiver<Dir>,
    ) -> Io {
        Io { mic, speaker, lost }
    }

    /// A microphone that never speaks (while `tx` lives) and a speaker that plays into nothing.
    fn idle() -> (Io, mpsc::Sender<Vec<i16>>) {
        let (tx, mic) = mpsc::channel(1);
        (Io::new(mic, Box::new(|_: &[i16]| {})), tx)
    }
}

/// A session's audio devices (TASK-095 deferred capture): opened before the session, or only once the call is
/// answered on this engine's transport. Until then the session reads a microphone that never speaks and plays into
/// nothing, and no device was touched. TASK-106: `open` opens the devices of an [`AudioChoice`], which
/// [`Audio::switch`] changes, also mid-call.
pub struct Audio<F, G> {
    open: F,
    choice: AudioChoice,
    /// Deferred, and not opened yet.
    waiting: bool,
    /// What the last open got.
    last: Option<Opened>,
    /// When a lost device was last replaced.
    lost_at: Option<std::time::Instant>,
    /// What `open` returned besides the `Io`, held for its `Drop`.
    guard: Option<G>,
    /// Keeps the idle microphone's channel open (a closed one would end its `recv` at once).
    idle: Option<mpsc::Sender<Vec<i16>>>,
}

impl<F: FnMut(&AudioChoice) -> Result<(Io, G, Opened), String>, G> Audio<F, G> {
    /// The devices of `choice`, open now.
    pub fn now(open: F, choice: AudioChoice) -> Result<(Self, Io, Opened), String> {
        let mut audio = Audio {
            open,
            choice,
            waiting: false,
            last: None,
            lost_at: None,
            guard: None,
            idle: None,
        };
        let (mut io, idle) = Io::idle();
        audio.idle = Some(idle);
        let want = audio.choice.clone();
        let opened = audio.reopen(&mut io, &want)?;
        Ok((audio, io, opened))
    }

    /// The devices, opened by [`Audio::open`] with the choice of then; an idle `Io` until then.
    pub fn later(open: F, choice: AudioChoice) -> (Self, Io) {
        let (io, idle) = Io::idle();
        let audio = Audio {
            open,
            choice,
            waiting: true,
            last: None,
            lost_at: None,
            guard: None,
            idle: Some(idle),
        };
        (audio, io)
    }

    /// Open the devices into `io` if they wait for it; once. What opened, when it did now.
    pub fn open(&mut self, io: &mut Io) -> Result<Option<Opened>, String> {
        if !self.waiting {
            return Ok(None);
        }
        self.waiting = false;
        let want = self.choice.clone();
        self.reopen(io, &want).map(Some)
    }

    /// Use the devices of `choice` from now on: kept for [`Audio::open`] while deferred; open devices are closed
    /// first (a hardware PCM opens once) and those of `choice` opened, or the defaults if that fails. Nothing is
    /// reopened when the choice is the same and got what it asked for (a camera change reaches the engines too).
    pub fn switch(&mut self, io: &mut Io, choice: AudioChoice) -> Result<Option<Opened>, String> {
        let same = choice == self.choice
            && self
                .last
                .as_ref()
                .is_some_and(|o| !o.fallback_input && !o.fallback_output);
        self.choice = choice;
        if self.waiting || same {
            return Ok(None);
        }
        let want = self.choice.clone();
        self.reopen(io, &want).map(Some)
    }

    pub fn choice(&self) -> &AudioChoice {
        &self.choice
    }

    /// The device of `dir` went away mid-call: reopen with the default for it (a fallback when one was chosen; the
    /// choice is kept, a later switch or open tries it again). Lost again within [`LOST_AGAIN`] is an error: the
    /// defaults do not hold either.
    pub fn lost(&mut self, io: &mut Io, dir: Dir) -> Result<Option<Opened>, String> {
        if self.waiting {
            return Ok(None);
        }
        let now = std::time::Instant::now();
        if self
            .lost_at
            .is_some_and(|t| now.duration_since(t) < LOST_AGAIN)
        {
            return Err("The audio device stopped working".into());
        }
        self.lost_at = Some(now);
        let mut want = self.choice.clone();
        match dir {
            Dir::In => want.input = None,
            Dir::Out => want.output = None,
        }
        let mut opened = self.reopen(io, &want)?;
        match dir {
            Dir::In => opened.fallback_input |= self.choice.input.is_some(),
            Dir::Out => opened.fallback_output |= self.choice.output.is_some(),
        }
        self.last = Some(opened.clone());
        Ok(Some(opened))
    }

    /// Close what is open, then open `want`; failing that, the defaults (marked as a fallback for what `want`
    /// chose). Both failing leaves `io` idle and is the error.
    fn reopen(&mut self, io: &mut Io, want: &AudioChoice) -> Result<Opened, String> {
        self.guard = None;
        let (idle_io, idle) = Io::idle();
        *io = idle_io;
        self.idle = Some(idle);
        let got = match (self.open)(want) {
            Ok(x) => Ok(x),
            Err(e) if *want != AudioChoice::default() => {
                eprintln!(
                    "Radica: the chosen call audio devices failed ({e}), trying the defaults"
                );
                (self.open)(&AudioChoice::default()).map(|(io, g, mut opened)| {
                    opened.fallback_input |= want.input.is_some();
                    opened.fallback_output |= want.output.is_some();
                    (io, g, opened)
                })
            }
            Err(e) => Err(e),
        };
        let (opened_io, guard, opened) = got?;
        *io = opened_io;
        self.guard = Some(guard);
        self.idle = None;
        self.last = Some(opened.clone());
        Ok(opened)
    }
}

/// Linear resampling of a stream given in pieces.
pub struct Resampler {
    /// Input samples per output sample.
    step: f64,
    /// The next output's position, counted from `last`.
    pos: f64,
    last: f32,
}

impl Resampler {
    pub fn new(from: u32, to: u32) -> Self {
        Resampler {
            step: from as f64 / to as f64,
            pos: 1.0,
            last: 0.0,
        }
    }

    pub fn run(&mut self, input: &[f32]) -> Vec<f32> {
        let mut out = Vec::with_capacity((input.len() as f64 / self.step) as usize + 1);
        while self.pos < input.len() as f64 {
            let i = self.pos as usize;
            let a = if i == 0 { self.last } else { input[i - 1] };
            out.push(a + (input[i] - a) * (self.pos - i as f64) as f32);
            self.pos += self.step;
        }
        self.pos -= input.len() as f64;
        if let Some(&last) = input.last() {
            self.last = last;
        }
        out
    }
}

/// Whether a stream error means its device is gone and the stream must be reopened: the device went away
/// (`DeviceNotAvailable`: unplugged; ALSA's `ENODEV`/`ENOENT`; a chosen PipeWire node removed) or the stream died
/// (`StreamInvalidated`). `DeviceChanged` is not: the default-device stream already rerouted itself.
pub fn is_lost(e: &cpal::Error) -> bool {
    matches!(
        e.kind(),
        cpal::ErrorKind::DeviceNotAvailable | cpal::ErrorKind::StreamInvalidated
    )
}

/// A stream's error callback: logged; a lost device is told on `lost` once (ALSA repeats it in a loop), quietly
/// after that. A rerouted default (`DeviceChanged`) is only logged.
pub fn stream_error(
    dir: Dir,
    lost: mpsc::UnboundedSender<Dir>,
) -> impl FnMut(cpal::Error) + Send + 'static {
    let mut told = false;
    move |e| {
        if e.kind() == cpal::ErrorKind::DeviceChanged {
            eprintln!("Radica: call audio rerouted to the new default device: {e}");
        } else if !is_lost(&e) {
            eprintln!("Radica: call audio stream error: {e}");
        } else if !told {
            told = true;
            eprintln!("Radica: call audio device lost: {e}");
            let _ = lost.send(dir);
        }
    }
}

pub fn capture<T>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    mut hear: impl FnMut(Vec<f32>) + Send + 'static,
    lost: mpsc::UnboundedSender<Dir>,
) -> Result<cpal::Stream, cpal::Error>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    let channels = config.channels.max(1) as usize;
    device.build_input_stream(
        config,
        move |data: &[T], _| {
            hear(
                data.chunks(channels)
                    .map(|f| f.iter().map(|&s| s.to_sample::<f32>()).sum::<f32>() / channels as f32)
                    .collect(),
            )
        },
        stream_error(Dir::In, lost),
        None,
    )
}

pub fn playback<T>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    queue: Arc<Mutex<VecDeque<f32>>>,
    lost: mpsc::UnboundedSender<Dir>,
) -> Result<cpal::Stream, cpal::Error>
where
    T: SizedSample + FromSample<f32>,
{
    let channels = config.channels.max(1) as usize;
    device.build_output_stream(
        config,
        move |data: &mut [T], _| {
            let Ok(mut queue) = queue.lock() else { return };
            for frame in data.chunks_mut(channels) {
                let s = T::from_sample(queue.pop_front().unwrap_or(0.0));
                frame.fill(s);
            }
        },
        stream_error(Dir::Out, lost),
        None,
    )
}

/// Whether a debug build runs on fake devices (`RADICA_CALL_FAKE_AUDIO=1`, the headless e2e harness).
#[cfg(debug_assertions)]
fn fake_audio() -> bool {
    std::env::var_os("RADICA_CALL_FAKE_AUDIO").is_some_and(|v| v == "1")
}

/// The microphone and speaker of `choice`, running: a chosen device that is gone or will not open is replaced by the
/// default (and says so in [`Opened`]); only the chosen directions enumerate devices. A debug build with
/// `RADICA_CALL_FAKE_AUDIO=1` uses [`fake_devices_for`] instead (the headless e2e harness has no audio device).
pub fn devices_for(choice: &AudioChoice) -> Result<(Io, Streams, Opened), String> {
    #[cfg(debug_assertions)]
    if fake_audio() {
        return Ok(fake_devices_for(choice));
    }
    let host = cpal::default_host();
    let (lost, lost_rx) = mpsc::unbounded_channel();
    let ((mic, input), input_label, fallback_input) =
        open_either(&host, Dir::In, choice, |d| open_input(d, lost.clone()))?;
    let ((speaker, output), output_label, fallback_output) =
        open_either(&host, Dir::Out, choice, |d| open_output(d, lost.clone()))?;
    let opened = Opened {
        input: Some(input_label),
        output: Some(output_label),
        fallback_input,
        fallback_output,
    };
    let io = Io::with_lost(mic, speaker, lost_rx);
    Ok((io, Streams::Cpal(Box::new((input, output))), opened))
}

/// The device of `dir` the choice names, if it is there.
fn chosen_device(host: &cpal::Host, dir: Dir, id: &str) -> Option<cpal::Device> {
    let mut devices = match dir {
        Dir::In => host.input_devices().ok()?,
        Dir::Out => host.output_devices().ok()?,
    };
    devices.find(|d| device_key(d).is_some_and(|key| device_id(dir, &key) == id))
}

/// `open` on the chosen device of `dir`, or on the default one: what it gave, the device's label, and whether the
/// default replaced a chosen device.
fn open_either<T>(
    host: &cpal::Host,
    dir: Dir,
    choice: &AudioChoice,
    open: impl Fn(&cpal::Device) -> Result<T, String>,
) -> Result<(T, String, bool), String> {
    let label = |d: &cpal::Device| device_label(&device_name(d));
    let mut fallback = false;
    if let Some(id) = choice.of(dir) {
        fallback = true;
        match chosen_device(host, dir, id) {
            Some(d) => match open(&d) {
                Ok(x) => return Ok((x, label(&d), false)),
                Err(e) => eprintln!("Radica: the chosen call audio device failed: {e}"),
            },
            None => eprintln!("Radica: the chosen call audio device is not there"),
        }
    }
    let device = match dir {
        Dir::In => host
            .default_input_device()
            .ok_or("No microphone was found")?,
        Dir::Out => host.default_output_device().ok_or("No speaker was found")?,
    };
    open(&device).map(|x| (x, label(&device), fallback))
}

/// A microphone, running: 48 kHz mono chunks.
fn open_input(
    mic: &cpal::Device,
    lost: mpsc::UnboundedSender<Dir>,
) -> Result<(mpsc::Receiver<Vec<i16>>, cpal::Stream), String> {
    let no_mic = |e: &dyn std::fmt::Display| format!("Could not open the microphone: {e}");
    let supported = mic.default_input_config().map_err(|e| no_mic(&e))?;
    let format = supported.sample_format();
    let config: cpal::StreamConfig = supported.into();
    // a full queue drops audio: nothing old is sent later
    let (heard, mic_rx) = mpsc::channel(16);
    let mut up = Resampler::new(config.sample_rate, RATE);
    let hear = move |mono: Vec<f32>| {
        let pcm = up.run(&mono).iter().map(|s| s.to_sample::<i16>()).collect();
        let _ = heard.try_send(pcm);
    };
    let input = match format {
        SampleFormat::F32 => capture::<f32>(mic, config, hear, lost),
        SampleFormat::I16 => capture::<i16>(mic, config, hear, lost),
        SampleFormat::U16 => capture::<u16>(mic, config, hear, lost),
        // cpal 0.18 ranks I32/I24 above I16 in default configs (e.g. ALSA `hw:` devices)
        SampleFormat::I32 => capture::<i32>(mic, config, hear, lost),
        SampleFormat::I24 => capture::<cpal::I24>(mic, config, hear, lost),
        other => return Err(no_mic(&format!("unsupported format {other:?}"))),
    }
    .map_err(|e| no_mic(&e))?;
    input.play().map_err(|e| no_mic(&e))?;
    Ok((mic_rx, input))
}

/// A speaker, running: plays 48 kHz mono.
fn open_output(
    speaker: &cpal::Device,
    lost: mpsc::UnboundedSender<Dir>,
) -> Result<(Speaker, cpal::Stream), String> {
    let no_speaker = |e: &dyn std::fmt::Display| format!("Could not open the speaker: {e}");
    let supported = speaker
        .default_output_config()
        .map_err(|e| no_speaker(&e))?;
    let format = supported.sample_format();
    let config: cpal::StreamConfig = supported.into();
    let queue = Arc::new(Mutex::new(VecDeque::new()));
    let output = match format {
        SampleFormat::F32 => playback::<f32>(speaker, config, queue.clone(), lost),
        SampleFormat::I16 => playback::<i16>(speaker, config, queue.clone(), lost),
        SampleFormat::U16 => playback::<u16>(speaker, config, queue.clone(), lost),
        SampleFormat::I32 => playback::<i32>(speaker, config, queue.clone(), lost),
        SampleFormat::I24 => playback::<cpal::I24>(speaker, config, queue.clone(), lost),
        other => return Err(no_speaker(&format!("unsupported format {other:?}"))),
    }
    .map_err(|e| no_speaker(&e))?;

    let rate = config.sample_rate as usize;
    let mut down = Resampler::new(RATE, config.sample_rate);
    let play = move |pcm: &[i16]| {
        let mono: Vec<f32> = pcm.iter().map(|s| s.to_sample::<f32>()).collect();
        let samples = down.run(&mono);
        if let Ok(mut queue) = queue.lock() {
            queue.extend(samples);
            // over 300 ms behind: skip to the last 60 ms
            if queue.len() > rate * 3 / 10 {
                let old = queue.len() - rate * 6 / 100;
                queue.drain(..old);
            }
        }
    };
    output.play().map_err(|e| no_speaker(&e))?;
    Ok((Box::new(play), output))
}

/// The fake devices' names (debug builds, `RADICA_CALL_FAKE_AUDIO=1`): the first of each is the default.
#[cfg(debug_assertions)]
const FAKE_INPUTS: [&str; 2] = ["Fake microphone 1", "Fake microphone 2"];
#[cfg(debug_assertions)]
const FAKE_OUTPUTS: [&str; 2] = ["Fake speaker 1", "Fake speaker 2"];

/// What a debug build with `RADICA_CALL_FAKE_AUDIO=1` lists: two microphones and two speakers, ids as real ones
/// (each name is its own key, so the ids are those of before TASK-117).
#[cfg(debug_assertions)]
pub fn fake_list() -> NativeDeviceList {
    let keyed = |n: &str| (n.to_owned(), n.to_owned());
    list_of(FAKE_INPUTS.map(keyed), FAKE_OUTPUTS.map(keyed))
}

/// [`fake_devices`], as if `choice`'s devices of [`fake_list`] had opened; an unknown id opens the first (the default)
/// and is a fallback.
#[cfg(debug_assertions)]
pub fn fake_devices_for(choice: &AudioChoice) -> (Io, Streams, Opened) {
    let pick = |dir: Dir, names: &[&str]| -> (String, bool) {
        let Some(id) = choice.of(dir) else {
            return (names[0].to_owned(), false);
        };
        match names.iter().find(|n| device_id(dir, n) == id) {
            Some(n) => ((*n).to_owned(), false),
            None => (names[0].to_owned(), true),
        }
    };
    let (input, fallback_input) = pick(Dir::In, &FAKE_INPUTS);
    let (output, fallback_output) = pick(Dir::Out, &FAKE_OUTPUTS);
    let (io, streams) = fake_devices();
    let opened = Opened {
        input: Some(input),
        output: Some(output),
        fallback_input,
        fallback_output,
    };
    (io, streams, opened)
}

/// A silent 48 kHz microphone (10 ms of zeros every 10 ms) and a speaker that discards: debug builds only, for the
/// headless e2e (`RADICA_CALL_FAKE_AUDIO=1`). The microphone's thread ends once the session drops its receiver.
#[cfg(debug_assertions)]
pub fn fake_devices() -> (Io, Streams) {
    let (tx, mic) = mpsc::channel(16);
    std::thread::spawn(move || {
        while tx.blocking_send(vec![0i16; FRAME / 2]).is_ok() {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    });
    (Io::new(mic, Box::new(|_: &[i16]| {})), Streams::Fake)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resampling_in_pieces_keeps_the_rate() {
        let mut down = Resampler::new(RATE, 44_100);
        let total: usize = (0..100).map(|_| down.run(&[0.5; 480]).len()).sum();
        assert!((44_090..=44_110).contains(&total), "{total}");
        let mut same = Resampler::new(RATE, RATE);
        assert_eq!(same.run(&[0.1, 0.2]), [0.1]);
        assert_eq!(same.run(&[0.3]), [0.2]);
    }

    #[test]
    fn the_fake_microphone_is_silent_at_48_khz_and_stops_with_its_receiver() {
        let (mut io, _streams) = fake_devices();
        let start = std::time::Instant::now();
        let mut samples = 0;
        while samples < RATE as usize / 5 {
            let chunk = io.mic.blocking_recv().expect("the fake microphone runs");
            assert!(chunk.iter().all(|&s| s == 0));
            samples += chunk.len();
        }
        // 200 ms of audio takes about 200 ms
        assert!(start.elapsed() >= std::time::Duration::from_millis(150));
        (io.speaker)(&[1, 2, 3]);
        drop(io); // the thread's next send fails and it ends
    }

    #[test]
    fn device_ids_are_16_hex_stable_and_per_direction() {
        let id = device_id(Dir::In, "sysdefault:CARD=PCH");
        assert_eq!(id.len(), 16);
        assert!(
            id.bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()),
            "{id}"
        );
        assert_eq!(id, device_id(Dir::In, "sysdefault:CARD=PCH"));
        assert_ne!(id, device_id(Dir::Out, "sysdefault:CARD=PCH"));
        assert_ne!(id, device_id(Dir::In, "pipewire"));
        // sha256("radica-call-audio:in:default"), first 8 bytes
        use sha2::{Digest, Sha256};
        let want = hex::encode(&Sha256::digest(b"radica-call-audio:in:default")[..8]);
        assert_eq!(device_id(Dir::In, "default"), want);
    }

    #[test]
    fn lists_drop_empty_names_and_repeats_and_clean_labels() {
        let long = "x".repeat(200);
        let same = |n: &str| (n.to_owned(), n.to_owned());
        let list = list_of(
            [
                same("default"),
                same("default"),
                same("  "),
                same("a\nb"),
                same(&long),
            ],
            [same("pipewire")],
        );
        let labels: Vec<&str> = list.inputs.iter().map(|d| d.label.as_str()).collect();
        assert_eq!(labels, ["default", "a b", &long[..MAX_LABEL_CHARS]]);
        // the id is the full name's
        assert_eq!(list.inputs[2].id, device_id(Dir::In, &long));
        assert_eq!(
            list.outputs,
            [NativeDevice {
                id: device_id(Dir::Out, "pipewire"),
                label: "pipewire".into()
            }]
        );
    }

    #[test]
    fn the_fake_list_has_two_of_each_and_opens_by_id() {
        let list = fake_list();
        let labels = |l: &[NativeDevice]| l.iter().map(|d| d.label.clone()).collect::<Vec<_>>();
        assert_eq!(
            labels(&list.inputs),
            ["Fake microphone 1", "Fake microphone 2"]
        );
        assert_eq!(labels(&list.outputs), ["Fake speaker 1", "Fake speaker 2"]);
        assert!(
            list.inputs
                .iter()
                .chain(&list.outputs)
                .all(|d| d.id.len() == 16)
        );

        let (_io, _s, opened) = fake_devices_for(&AudioChoice::default());
        assert_eq!(
            opened,
            Opened {
                input: Some("Fake microphone 1".into()),
                output: Some("Fake speaker 1".into()),
                fallback_input: false,
                fallback_output: false,
            }
        );
        let choice = AudioChoice {
            input: Some(list.inputs[1].id.clone()),
            output: Some(list.outputs[1].id.clone()),
        };
        let (_io, _s, opened) = fake_devices_for(&choice);
        assert_eq!(opened.input.as_deref(), Some("Fake microphone 2"));
        assert_eq!(opened.output.as_deref(), Some("Fake speaker 2"));
        assert!(!opened.fallback_input && !opened.fallback_output);
    }

    #[test]
    fn an_unknown_fake_id_opens_the_default_and_says_so() {
        let choice = AudioChoice {
            input: Some("0123456789abcdef".into()),
            // an input's id is not an output's
            output: Some(fake_list().inputs[1].id.clone()),
        };
        let (_io, _s, opened) = fake_devices_for(&choice);
        assert_eq!(opened.input.as_deref(), Some("Fake microphone 1"));
        assert_eq!(opened.output.as_deref(), Some("Fake speaker 1"));
        assert!(opened.fallback_input && opened.fallback_output);
    }

    /// A factory that records each choice it opened; `fail` ids fail to open.
    #[allow(clippy::type_complexity)]
    fn recording(
        fail: &'static [&'static str],
    ) -> (
        impl FnMut(&AudioChoice) -> Result<(Io, (), Opened), String>,
        Arc<Mutex<Vec<AudioChoice>>>,
    ) {
        let log = Arc::new(Mutex::new(Vec::new()));
        let seen = log.clone();
        let open = move |c: &AudioChoice| {
            seen.lock().unwrap().push(c.clone());
            if [&c.input, &c.output]
                .into_iter()
                .flatten()
                .any(|id| fail.contains(&id.as_str()))
            {
                return Err("No such device".to_string());
            }
            let (_tx, mic) = mpsc::channel(1);
            let opened = Opened {
                input: c.input.clone(),
                output: c.output.clone(),
                ..Opened::default()
            };
            Ok((Io::new(mic, Box::new(|_: &[i16]| {})), (), opened))
        };
        (open, log)
    }

    fn choice(input: &str) -> AudioChoice {
        AudioChoice {
            input: Some(input.into()),
            output: None,
        }
    }

    #[test]
    fn a_switch_closes_then_opens_once_and_the_same_choice_is_not_reopened() {
        let (open, log) = recording(&[]);
        let (mut audio, mut io, opened) = Audio::now(open, choice("aaaaaaaaaaaaaaaa")).unwrap();
        assert_eq!(opened.input.as_deref(), Some("aaaaaaaaaaaaaaaa"));
        let next = audio.switch(&mut io, choice("bbbbbbbbbbbbbbbb")).unwrap();
        assert_eq!(
            next.and_then(|o| o.input).as_deref(),
            Some("bbbbbbbbbbbbbbbb")
        );
        assert_eq!(
            *log.lock().unwrap(),
            [choice("aaaaaaaaaaaaaaaa"), choice("bbbbbbbbbbbbbbbb")]
        );
        // a camera change sends the same audio choice: nothing reopens
        assert_eq!(
            audio.switch(&mut io, choice("bbbbbbbbbbbbbbbb")).unwrap(),
            None
        );
        assert_eq!(log.lock().unwrap().len(), 2);
        assert_eq!(audio.choice(), &choice("bbbbbbbbbbbbbbbb"));
    }

    #[test]
    fn a_failing_choice_opens_the_defaults_and_both_failing_is_an_error() {
        let (open, log) = recording(&["dead"]);
        let (mut audio, mut io, _) = Audio::now(open, AudioChoice::default()).unwrap();
        let opened = audio.switch(&mut io, choice("dead")).unwrap().unwrap();
        assert!(opened.fallback_input && !opened.fallback_output);
        assert_eq!(opened.input, None, "the defaults");
        assert_eq!(
            *log.lock().unwrap(),
            [
                AudioChoice::default(),
                choice("dead"),
                AudioChoice::default()
            ]
        );
        // a fallback is retried with the same choice (the device may be back)
        assert!(audio.switch(&mut io, choice("dead")).unwrap().is_some());

        let open =
            |_: &AudioChoice| Err::<(Io, (), Opened), _>("No microphone was found".to_string());
        let (mut audio, mut io) = Audio::later(open, choice("x"));
        assert_eq!(
            audio.switch(&mut io, choice("y")),
            Ok(None),
            "deferred: kept"
        );
        assert_eq!(audio.open(&mut io), Err("No microphone was found".into()));
    }

    #[test]
    fn a_deferred_switch_is_kept_for_the_open() {
        let (open, log) = recording(&[]);
        let (mut audio, mut io) = Audio::later(open, choice("aaaaaaaaaaaaaaaa"));
        assert_eq!(
            audio.switch(&mut io, choice("bbbbbbbbbbbbbbbb")).unwrap(),
            None
        );
        assert!(log.lock().unwrap().is_empty(), "no device before the open");
        let opened = audio.open(&mut io).unwrap().unwrap();
        assert_eq!(opened.input.as_deref(), Some("bbbbbbbbbbbbbbbb"));
        assert_eq!(audio.open(&mut io).unwrap(), None, "once");
        assert_eq!(*log.lock().unwrap(), [choice("bbbbbbbbbbbbbbbb")]);
    }

    #[test]
    fn a_lost_device_is_told_once_and_other_errors_only_logged() {
        use cpal::{Error, ErrorKind};
        assert!(is_lost(&Error::new(ErrorKind::DeviceNotAvailable)));
        assert!(is_lost(&Error::new(ErrorKind::StreamInvalidated)));
        assert!(!is_lost(&Error::new(ErrorKind::DeviceChanged)));
        assert!(!is_lost(&Error::with_message(
            ErrorKind::BackendError,
            "pa_context_connect failed"
        )));
        assert!(!is_lost(&Error::with_message(
            ErrorKind::Xrun,
            "ALSA function 'snd_pcm_prepare' failed with error 'Broken pipe (32)'"
        )));
        let (tx, mut rx) = mpsc::unbounded_channel();
        let mut on_error = stream_error(Dir::Out, tx);
        on_error(Error::new(ErrorKind::Xrun));
        on_error(Error::new(ErrorKind::BackendError));
        for _ in 0..3 {
            on_error(Error::new(ErrorKind::DeviceChanged));
        }
        assert!(rx.try_recv().is_err(), "not a loss");
        for _ in 0..3 {
            on_error(Error::new(ErrorKind::DeviceNotAvailable));
        }
        assert_eq!(rx.try_recv(), Ok(Dir::Out));
        assert!(rx.try_recv().is_err(), "once");
        // a stream that died is a loss too, and a later reroute still is not
        let (tx, mut rx) = mpsc::unbounded_channel();
        let mut on_error = stream_error(Dir::In, tx);
        on_error(Error::new(ErrorKind::DeviceChanged));
        on_error(Error::new(ErrorKind::StreamInvalidated));
        on_error(Error::new(ErrorKind::DeviceNotAvailable));
        on_error(Error::new(ErrorKind::DeviceChanged));
        assert_eq!(rx.try_recv(), Ok(Dir::In));
        assert!(rx.try_recv().is_err(), "once");
    }

    #[test]
    fn a_pipewire_style_key_gives_a_pinned_id() {
        // sha256("radica-call-audio:in:pipewire:alsa_input.pci-0000_00_1f.3.analog-stereo")[..8]
        let key = "pipewire:alsa_input.pci-0000_00_1f.3.analog-stereo";
        assert_eq!(device_id(Dir::In, key), "a0934cb99d19cb94");
        assert_ne!(device_id(Dir::Out, key), device_id(Dir::In, key));
    }

    #[test]
    fn lists_keep_devices_with_one_label_under_different_keys_and_dedupe_by_key() {
        let pair = |k: &str, n: &str| (k.to_owned(), n.to_owned());
        let name = "Built-in Audio Analog Stereo";
        let list = list_of(
            [
                pair("pipewire:alsa_input.pci-a.analog-stereo", name),
                pair("pipewire:alsa_input.usb-b.analog-stereo", name),
                // the same key again, under another name: dropped, the first one's label stays
                pair("pipewire:alsa_input.pci-a.analog-stereo", "Other name"),
                // a key without a label is dropped and does not block a later labelled one
                pair("pipewire:alsa_input.usb-c.mono", " \t "),
                pair("pipewire:alsa_input.usb-c.mono", "USB mic"),
            ],
            [pair("pipewire:alsa_output.pci-a.analog-stereo", name)],
        );
        let ids: Vec<&str> = list.inputs.iter().map(|d| d.id.as_str()).collect();
        assert_eq!(
            ids,
            [
                device_id(Dir::In, "pipewire:alsa_input.pci-a.analog-stereo"),
                device_id(Dir::In, "pipewire:alsa_input.usb-b.analog-stereo"),
                device_id(Dir::In, "pipewire:alsa_input.usb-c.mono"),
            ]
        );
        let labels: Vec<&str> = list.inputs.iter().map(|d| d.label.as_str()).collect();
        assert_eq!(labels, [name, name, "USB mic"]);
        assert_ne!(list.inputs[0].id, list.inputs[1].id);
        // the id is the key's, never the label's
        assert_ne!(list.inputs[0].id, device_id(Dir::In, name));
        assert_eq!(
            list.outputs[0].id,
            device_id(Dir::Out, "pipewire:alsa_output.pci-a.analog-stereo")
        );
    }

    #[test]
    fn the_fake_ids_are_those_of_before_task_117() {
        // pinned: e2e-call-devices and stored page choices rely on them
        let list = fake_list();
        let ids = |l: &[NativeDevice]| l.iter().map(|d| d.id.clone()).collect::<Vec<_>>();
        assert_eq!(ids(&list.inputs), ["05d15b1350b3a55f", "0cc1cd3fe30299ea"]);
        assert_eq!(ids(&list.outputs), ["60953e26141c2725", "5d032b5f5b709813"]);
    }

    #[test]
    fn a_lost_device_reopens_the_default_keeps_the_choice_and_twice_is_an_error() {
        let (open, log) = recording(&[]);
        let both = AudioChoice {
            input: Some("aaaaaaaaaaaaaaaa".into()),
            output: Some("bbbbbbbbbbbbbbbb".into()),
        };
        let (mut audio, mut io, _) = Audio::now(open, both.clone()).unwrap();
        let opened = audio.lost(&mut io, Dir::In).unwrap().unwrap();
        assert!(opened.fallback_input && !opened.fallback_output);
        assert_eq!(opened.input, None);
        assert_eq!(
            opened.output.as_deref(),
            Some("bbbbbbbbbbbbbbbb"),
            "the speaker stays"
        );
        assert_eq!(audio.choice(), &both, "kept for later");
        assert_eq!(
            log.lock().unwrap()[1],
            AudioChoice {
                input: None,
                output: Some("bbbbbbbbbbbbbbbb".into())
            }
        );
        assert!(audio.lost(&mut io, Dir::Out).is_err(), "lost again at once");
        // the same choice again after a fallback: tried again
        assert!(audio.switch(&mut io, both).unwrap().is_some());

        // nothing chosen: the default again, no notice
        let (open, _) = recording(&[]);
        let (mut audio, mut io, _) = Audio::now(open, AudioChoice::default()).unwrap();
        let opened = audio.lost(&mut io, Dir::Out).unwrap().unwrap();
        assert!(!opened.fallback_input && !opened.fallback_output);
        // a deferred one has nothing open to lose
        let (open, log) = recording(&[]);
        let (mut audio, mut io) = Audio::later(open, AudioChoice::default());
        assert_eq!(audio.lost(&mut io, Dir::In), Ok(None));
        assert!(log.lock().unwrap().is_empty());
    }

    #[test]
    fn the_fake_devices_never_report_a_loss() {
        let (mut io, _streams) = fake_devices();
        assert_eq!(
            io.lost.try_recv(),
            Err(mpsc::error::TryRecvError::Disconnected)
        );
        let (mut io, _streams, _) = fake_devices_for(&AudioChoice::default());
        assert!(io.lost.try_recv().is_err());
    }
}
