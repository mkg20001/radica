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

/// The input and output streams [`devices`] opened; they stop when dropped.
pub type Streams = (cpal::Stream, cpal::Stream);

/// The microphone and speaker as the session sees them: 48 kHz mono.
pub struct Io {
    pub mic: mpsc::Receiver<Vec<i16>>,
    pub speaker: Speaker,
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

/// The default microphone and speaker, running.
pub fn devices() -> Result<(Io, Streams), String> {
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
    Ok((io, (input, output)))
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
}
