//! Preparing sounds: loudness normalization (ADR 0004) and Ogg Opus encoding for uploads.

use ogg::writing::{PacketWriteEndInfo, PacketWriter};
use opus::{Application, Bitrate, Channels, Encoder};

use crate::Error;
use crate::mixer::soft_limit;

/// Loudness every sound is brought to.
pub const TARGET_LUFS: f64 = -16.0;
/// Most a quiet sound is raised, so near-silence isn't blown up into noise.
const MAX_BOOST_DB: f64 = 30.0;
/// Sample rate Opus encodes at; give [`encode_ogg_opus`] samples at this rate.
pub const OPUS_RATE: u32 = 48_000;
/// 20 ms frames.
const FRAME: usize = 960;

/// Loudness every sound plays at with its volume at 100%: [`TARGET_LUFS`] + 6 dB, as loud as
/// the board has always played sounds (it used to double them in the mixer).
pub const PLAY_LUFS: f64 = TARGET_LUFS + 6.0;

/// Integrated loudness of mono `samples`, None for silence. EBU R128 needs 400 ms, so a
/// shorter sound is measured looped to that length.
fn lufs(samples: &[f32], rate: u32) -> Option<f64> {
    let min = rate as usize * 2 / 5;
    let looped: Vec<f32>;
    let samples = if !samples.is_empty() && samples.len() < min {
        looped = samples.iter().cycle().take(min).copied().collect();
        &looped
    } else {
        samples
    };
    let mut meter = ebur128::EbuR128::new(1, rate, ebur128::Mode::I).ok()?;
    meter.add_frames_f32(samples).ok()?;
    meter.loudness_global().ok().filter(|l| l.is_finite())
}

/// Gain in dB that brings mono `samples` to [`TARGET_LUFS`]; 0 for silence.
pub fn loudness_gain_db(samples: &[f32], rate: u32) -> f32 {
    lufs(samples, rate).map_or(0.0, |l| (TARGET_LUFS - l).clamp(-40.0, MAX_BOOST_DB) as f32)
}

/// Levels a sound to play at [`PLAY_LUFS`], peaks already eased by the mix limiter's curve:
/// the limiter costs peaky sounds more loudness than dense ones, so the gain is corrected
/// until the limited result measures right. Every sound then comes out equally loud and a
/// volume slider sets exactly that level.
pub fn level(samples: &mut [f32], rate: u32) {
    let Some(start) = lufs(samples, rate) else {
        return;
    };
    let want = start + (PLAY_LUFS - start).clamp(-40.0, MAX_BOOST_DB);
    let original = samples.to_vec();
    let mut db = want - start;
    for _ in 0..4 {
        let g = 10f32.powf(db as f32 / 20.0);
        for (s, o) in samples.iter_mut().zip(&original) {
            *s = soft_limit(o * g);
        }
        match lufs(samples, rate) {
            Some(now) if (want - now).abs() > 0.05 => db = (db + want - now).min(40.0),
            _ => break,
        }
    }
}

/// Scales `samples` by `db`.
pub fn apply_gain(samples: &mut [f32], db: f32) {
    let g = 10f32.powf(db / 20.0);
    samples.iter_mut().for_each(|s| *s *= g);
}

/// Encodes mono samples at [`OPUS_RATE`] as an Ogg Opus file (RFC 7845).
pub fn encode_ogg_opus(samples: &[f32]) -> Result<Vec<u8>, Error> {
    let opus = |e: opus::Error| Error::Encode(e.to_string());
    let mut enc = Encoder::new(OPUS_RATE, Channels::Mono, Application::Audio).map_err(opus)?;
    enc.set_bitrate(Bitrate::Bits(64_000)).map_err(opus)?;
    let pre_skip = enc.get_lookahead().map_err(opus)?;
    let pre_skip = u16::try_from(pre_skip).map_err(|_| Error::Encode("bad lookahead".into()))?;
    const SERIAL: u32 = 1;
    let mut w = PacketWriter::new(Vec::new());

    let mut head = b"OpusHead".to_vec();
    head.extend([1, 1]); // version, channel count
    head.extend(pre_skip.to_le_bytes());
    head.extend(OPUS_RATE.to_le_bytes());
    head.extend([0, 0, 0]); // output gain, channel mapping family
    w.write_packet(head, SERIAL, PacketWriteEndInfo::EndPage, 0)?;
    let vendor = b"soundboard";
    let mut tags = b"OpusTags".to_vec();
    tags.extend((vendor.len() as u32).to_le_bytes());
    tags.extend(vendor);
    tags.extend(0u32.to_le_bytes()); // no comments
    w.write_packet(tags, SERIAL, PacketWriteEndInfo::EndPage, 0)?;

    // Padding past the end pushes the encoder's lookahead out; the last granule position
    // tells decoders where the real end is.
    let end = usize::from(pre_skip) + samples.len();
    let mut padded = samples.to_vec();
    padded.resize(end.div_ceil(FRAME).max(1) * FRAME, 0.0);
    let frames = padded.len() / FRAME;
    let mut packet = [0u8; 4000];
    for (i, frame) in padded.chunks_exact(FRAME).enumerate() {
        let len = enc.encode_float(frame, &mut packet).map_err(opus)?;
        let last = i + 1 == frames;
        let (info, granule) = if last {
            (PacketWriteEndInfo::EndStream, end)
        } else {
            (PacketWriteEndInfo::NormalPacket, (i + 1) * FRAME)
        };
        w.write_packet(packet[..len].to_vec(), SERIAL, info, granule as u64)?;
    }
    Ok(w.into_inner())
}

/// A 16-bit mono WAV file of `samples`: how recordings and the sound of videos are kept.
pub fn wav_bytes(samples: &[f32], rate: u32) -> Vec<u8> {
    let data = samples.len() as u32 * 2;
    let mut w = Vec::with_capacity(44 + data as usize);
    w.extend_from_slice(b"RIFF");
    w.extend_from_slice(&(36 + data).to_le_bytes());
    w.extend_from_slice(b"WAVEfmt ");
    // chunk size 16, PCM, 1 channel, rate, bytes per second, block align 2, 16 bits
    for v in [16, 1 | (1 << 16), rate, rate * 2, 2 | (16 << 16)] {
        w.extend_from_slice(&v.to_le_bytes());
    }
    w.extend_from_slice(b"data");
    w.extend_from_slice(&data.to_le_bytes());
    for s in samples {
        w.extend_from_slice(&((s.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes());
    }
    w
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wav_files_decode_back() {
        let s = sine(0.5, 0.5);
        let back = crate::decode(wav_bytes(&s, OPUS_RATE), OPUS_RATE, 20).expect("decode");
        assert_eq!(back.len(), s.len());
        assert!(s.iter().zip(back.iter()).all(|(a, b)| (a - b).abs() < 1e-3));
    }

    fn sine(amplitude: f32, secs: f32) -> Vec<f32> {
        let n = (OPUS_RATE as f32 * secs) as usize;
        (0..n)
            .map(|i| {
                amplitude * (i as f32 * 1000.0 * std::f32::consts::TAU / OPUS_RATE as f32).sin()
            })
            .collect()
    }

    #[test]
    fn gain_reaches_the_target() {
        // A 1 kHz sine at amplitude 0.1 in one channel measures about -23 LUFS.
        let gain = loudness_gain_db(&sine(0.1, 3.0), OPUS_RATE);
        assert!((gain - 7.0).abs() < 0.5, "gain {gain}");
        assert_eq!(loudness_gain_db(&vec![0.0; 48_000], OPUS_RATE), 0.0);
        // Shorter than the 400 ms R128 needs: measured looped, same answer.
        let short = loudness_gain_db(&sine(0.1, 0.1), OPUS_RATE);
        assert!((short - gain).abs() < 0.5, "short {short}");
    }

    #[test]
    fn levelled_sounds_play_equally_loud_and_never_pass_full_scale() {
        // Quiet and steady, short, and peaky (a loud click every 100 ms over a quiet hum).
        let peaky: Vec<f32> = sine(0.02, 2.0)
            .iter()
            .enumerate()
            .map(|(i, s)| if i % 4800 < 48 { 0.9 } else { *s })
            .collect();
        for mut s in [sine(0.05, 3.0), sine(0.5, 0.2), peaky] {
            level(&mut s, OPUS_RATE);
            let now = lufs(&s, OPUS_RATE).unwrap();
            assert!((now - PLAY_LUFS).abs() < 0.1, "{now} LUFS");
            assert!(s.iter().all(|x| x.abs() <= 1.0));
        }
        let mut silence = vec![0.0; 48_000];
        level(&mut silence, OPUS_RATE);
        assert!(silence.iter().all(|x| *x == 0.0));
    }

    #[test]
    fn opus_round_trips_through_our_decoder() {
        let input = sine(0.3, 2.0);
        let ogg = encode_ogg_opus(&input).expect("encode");
        assert!(ogg.starts_with(b"OggS"));
        assert!(ogg.len() < 30_000, "{} bytes for 2 s", ogg.len());
        let out = crate::decode(ogg, OPUS_RATE, 20).expect("decode");
        let diff = out.len() as i64 - input.len() as i64;
        assert!(diff.abs() <= FRAME as i64, "length off by {diff}");
        let peak = out.iter().fold(0.0f32, |m, s| m.max(s.abs()));
        assert!((0.2..0.4).contains(&peak), "peak {peak}");
    }
}
