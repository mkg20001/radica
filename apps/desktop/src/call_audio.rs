//! What both native call engines share (TASK-092): the default microphone and speaker through `cpal` at 48 kHz mono,
//! a resampler, Opus' frame size, and the events an engine reports. Moved unchanged from `call_rtc.rs`, so the `rust`
//! backend (`call_rtc.rs`) and native libp2p (`call_libp2p.rs`) run the same audio code.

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
}

/// Plays 48 kHz mono PCM.
pub type Speaker = Box<dyn FnMut(&[i16]) + Send>;

/// What [`devices`] opened, held for its `Drop`: the input and output streams stop when dropped.
pub enum Streams {
    Cpal(
        #[allow(dead_code)] cpal::Stream,
        #[allow(dead_code)] cpal::Stream,
    ),
    /// [`fake_devices`]: its microphone thread ends with the session's receiver.
    #[cfg(debug_assertions)]
    Fake,
}

/// The microphone and speaker as the session sees them: 48 kHz mono.
pub struct Io {
    pub mic: mpsc::Receiver<Vec<i16>>,
    pub speaker: Speaker,
}

/// A session's audio devices (TASK-095 deferred capture): opened before the session, or only once the call is
/// answered on this engine's transport. Until then the session reads a microphone that never speaks and plays into
/// nothing, and no device was touched.
pub struct Audio<F, G> {
    open: Option<F>,
    /// What `open` returned besides the `Io`, held for its `Drop`.
    _guard: Option<G>,
    /// Keeps the idle microphone's channel open (a closed one would end its `recv` at once).
    _idle: Option<mpsc::Sender<Vec<i16>>>,
}

impl<F: FnOnce() -> Result<(Io, G), String>, G> Audio<F, G> {
    /// The devices, open now.
    pub fn now(open: F) -> Result<(Self, Io), String> {
        let (io, guard) = open()?;
        let audio = Audio {
            open: None,
            _guard: Some(guard),
            _idle: None,
        };
        Ok((audio, io))
    }

    /// The devices, opened by [`Audio::open`]; an idle `Io` until then.
    pub fn later(open: F) -> (Self, Io) {
        let (tx, mic) = mpsc::channel(1);
        let io = Io {
            mic,
            speaker: Box::new(|_: &[i16]| {}),
        };
        let audio = Audio {
            open: Some(open),
            _guard: None,
            _idle: Some(tx),
        };
        (audio, io)
    }

    /// Open the devices into `io` if they wait for it; once.
    pub fn open(&mut self, io: &mut Io) -> Result<(), String> {
        if let Some(open) = self.open.take() {
            let (opened, guard) = open()?;
            *io = opened;
            self._guard = Some(guard);
            self._idle = None;
        }
        Ok(())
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

pub fn stream_error(e: cpal::StreamError) {
    eprintln!("Radica: call audio stream error: {e}");
}

pub fn capture<T>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    mut hear: impl FnMut(Vec<f32>) + Send + 'static,
) -> Result<cpal::Stream, cpal::BuildStreamError>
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
        stream_error,
        None,
    )
}

pub fn playback<T>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    queue: Arc<Mutex<VecDeque<f32>>>,
) -> Result<cpal::Stream, cpal::BuildStreamError>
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
        stream_error,
        None,
    )
}

/// The default microphone and speaker, running. A debug build with `RADICA_CALL_FAKE_AUDIO=1` uses
/// [`fake_devices`] instead (the headless e2e harness has no audio device).
pub fn devices() -> Result<(Io, Streams), String> {
    #[cfg(debug_assertions)]
    if std::env::var_os("RADICA_CALL_FAKE_AUDIO").is_some_and(|v| v == "1") {
        return Ok(fake_devices());
    }
    let host = cpal::default_host();
    let mic = host
        .default_input_device()
        .ok_or("No microphone was found")?;
    let speaker = host.default_output_device().ok_or("No speaker was found")?;
    let no_mic = |e: &dyn std::fmt::Display| format!("Could not open the microphone: {e}");
    let no_speaker = |e: &dyn std::fmt::Display| format!("Could not open the speaker: {e}");

    let supported = mic.default_input_config().map_err(|e| no_mic(&e))?;
    let format = supported.sample_format();
    let config: cpal::StreamConfig = supported.into();
    // a full queue drops audio: nothing old is sent later
    let (heard, mic_rx) = mpsc::channel(16);
    let mut up = Resampler::new(config.sample_rate.0, RATE);
    let hear = move |mono: Vec<f32>| {
        let pcm = up.run(&mono).iter().map(|s| s.to_sample::<i16>()).collect();
        let _ = heard.try_send(pcm);
    };
    let input = match format {
        SampleFormat::F32 => capture::<f32>(&mic, &config, hear),
        SampleFormat::I16 => capture::<i16>(&mic, &config, hear),
        SampleFormat::U16 => capture::<u16>(&mic, &config, hear),
        other => return Err(no_mic(&format!("unsupported format {other:?}"))),
    }
    .map_err(|e| no_mic(&e))?;

    let supported = speaker
        .default_output_config()
        .map_err(|e| no_speaker(&e))?;
    let format = supported.sample_format();
    let config: cpal::StreamConfig = supported.into();
    let queue = Arc::new(Mutex::new(VecDeque::new()));
    let output = match format {
        SampleFormat::F32 => playback::<f32>(&speaker, &config, queue.clone()),
        SampleFormat::I16 => playback::<i16>(&speaker, &config, queue.clone()),
        SampleFormat::U16 => playback::<u16>(&speaker, &config, queue.clone()),
        other => return Err(no_speaker(&format!("unsupported format {other:?}"))),
    }
    .map_err(|e| no_speaker(&e))?;

    let rate = config.sample_rate.0 as usize;
    let mut down = Resampler::new(RATE, config.sample_rate.0);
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

    input.play().map_err(|e| no_mic(&e))?;
    output.play().map_err(|e| no_speaker(&e))?;
    let io = Io {
        mic: mic_rx,
        speaker: Box::new(play),
    };
    Ok((io, Streams::Cpal(input, output)))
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
    let io = Io {
        mic,
        speaker: Box::new(|_: &[i16]| {}),
    };
    (io, Streams::Fake)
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
}
