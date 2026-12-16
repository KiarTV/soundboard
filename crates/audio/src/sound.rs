use std::io::Cursor;
use std::path::Path;
use std::sync::{Arc, LazyLock};

use rubato::audioadapter_buffers::direct::InterleavedSlice;
use rubato::{Fft, FixedSync, Resampler};
use symphonia::core::codecs::audio::AudioDecoderOptions;
use symphonia::core::codecs::registry::CodecRegistry;
use symphonia::core::common::Tier;
use symphonia::core::errors::Error as SymError;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::{FormatOptions, TrackType};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;

use crate::Error;

/// Symphonia's codecs plus Opus, which Discord's soundboard downloads use.
static CODECS: LazyLock<CodecRegistry> = LazyLock::new(|| {
    let mut codecs = CodecRegistry::new();
    symphonia::default::register_enabled_codecs(&mut codecs);
    codecs.register_audio_decoder_at_tier::<symphonia_opus::OpusDecoder>(Tier::Fallback);
    codecs
});

/// A decoded sound from the local sounds folder.
pub struct LoadedSound {
    /// File name; stable key for hotkeys and favorites.
    pub key: String,
    /// File name without the extension, shown on the board.
    pub name: String,
    /// Mono samples at the engine rate.
    pub data: Arc<[f32]>,
}

/// Result of [`load_folder`].
pub struct LoadedFolder {
    pub sounds: Vec<LoadedSound>,
    /// `(file name, reason)` for files that could not be decoded.
    pub failed: Vec<(String, String)>,
}

const EXTENSIONS: [&str; 4] = ["mp3", "wav", "ogg", "flac"];

/// Decodes every MP3/WAV/OGG/FLAC file directly in `dir`, sorted by name. Files that fail to
/// decode are listed in [`LoadedFolder::failed`] instead of stopping the rest.
pub fn load_folder(dir: &Path, rate: u32) -> Result<LoadedFolder, Error> {
    let mut paths: Vec<_> = std::fs::read_dir(dir)?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            p.extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
        })
        .collect();
    paths.sort();
    let (mut sounds, mut failed) = (Vec::new(), Vec::new());
    for path in paths {
        let key = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        match std::fs::read(&path)
            .map_err(Error::from)
            .and_then(|b| decode(b, rate))
        {
            Ok(data) => sounds.push(LoadedSound {
                name: path
                    .file_stem()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                key,
                data,
            }),
            Err(e) => failed.push((key, e.to_string())),
        }
    }
    Ok(LoadedFolder { sounds, failed })
}

/// Decodes an audio file into mono f32 at `rate` Hz, ready for the mixer.
pub fn decode(bytes: Vec<u8>, rate: u32) -> Result<Arc<[f32]>, Error> {
    let mss = MediaSourceStream::new(Box::new(Cursor::new(bytes)), Default::default());
    let mut format = symphonia::default::get_probe().probe(
        &Hint::new(),
        mss,
        FormatOptions::default(),
        MetadataOptions::default(),
    )?;
    let track = format
        .default_track(TrackType::Audio)
        .ok_or_else(|| Error::Unsupported("file has no audio track".into()))?;
    let params = track
        .codec_params
        .as_ref()
        .and_then(|p| p.audio())
        .ok_or_else(|| Error::Unsupported("unknown audio codec".into()))?;
    let mut decoder = CODECS.make_audio_decoder(params, &AudioDecoderOptions::default())?;
    let track_id = track.id;

    let (mut mono, mut src_rate, mut packet_buf) = (Vec::new(), 0, Vec::new());
    while let Some(packet) = format.next_packet()? {
        if packet.track_id != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(SymError::DecodeError(_) | SymError::IoError(_)) => continue, // skip a bad packet
            Err(e) => return Err(e.into()),
        };
        src_rate = decoded.spec().rate();
        let channels = decoded.spec().channels().count().max(1);
        decoded.copy_to_vec_interleaved(&mut packet_buf);
        mono.extend(
            packet_buf
                .chunks_exact(channels)
                .map(|f| f.iter().sum::<f32>() / channels as f32),
        );
    }
    if mono.is_empty() {
        return Err(Error::Unsupported("file contains no audio".into()));
    }
    if src_rate == rate {
        return Ok(mono.into());
    }
    resample(&mono, src_rate, rate).map(Into::into)
}

fn resample(input: &[f32], from: u32, to: u32) -> Result<Vec<f32>, Error> {
    let err = |e: &dyn std::fmt::Display| Error::Resample(e.to_string());
    let mut r = Fft::<f32>::new(from as usize, to as usize, 1024, 1, FixedSync::Input)
        .map_err(|e| err(&e))?;
    let mut out = vec![0.0; r.process_all_needed_output_len(input.len())];
    let inp = InterleavedSlice::new(input, 1, input.len()).map_err(|e| err(&e))?;
    let frames = out.len();
    let mut outp = InterleavedSlice::new_mut(&mut out, 1, frames).map_err(|e| err(&e))?;
    let (_, written) = r
        .process_all_into_buffer(&inp, &mut outp, input.len(), None)
        .map_err(|e| err(&e))?;
    out.truncate(written);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEST_WAV: &[u8] = include_bytes!("../../../fixtures/test-sound.wav");

    #[test]
    fn decodes_and_resamples_the_test_sound() {
        // Fixture: 0.8 s, 44.1 kHz, mono.
        let same = decode(TEST_WAV.to_vec(), 44_100).expect("decode");
        assert_eq!(same.len(), 35_280);
        let up = decode(TEST_WAV.to_vec(), 48_000).expect("resample");
        assert!((up.len() as i64 - 38_400).abs() <= 2, "{}", up.len());
        let peak = up.iter().fold(0.0f32, |m, s| m.max(s.abs()));
        assert!(peak > 0.3 && peak <= 1.0, "peak {peak}");
    }

    #[test]
    fn decodes_opus_in_ogg() {
        // Same chime encoded with libopus, like Discord's soundboard downloads.
        let opus = include_bytes!("../../../fixtures/test-sound-opus.ogg");
        let data = decode(opus.to_vec(), 48_000).expect("decode opus");
        assert!(
            (data.len() as i64 - 38_400).abs() <= 1_000,
            "{}",
            data.len()
        );
    }

    #[test]
    fn loads_a_folder_and_reports_bad_files() {
        let dir = std::env::temp_dir().join(format!("soundboard-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        std::fs::write(dir.join("b chime.WAV"), TEST_WAV).expect("write");
        std::fs::write(dir.join("a broken.mp3"), [0u8; 64]).expect("write");
        std::fs::write(dir.join("notes.txt"), "not audio").expect("write");
        let LoadedFolder { sounds, failed } = load_folder(&dir, 44_100).expect("load");
        std::fs::remove_dir_all(&dir).expect("cleanup");
        assert_eq!(sounds.len(), 1);
        assert_eq!(
            (sounds[0].key.as_str(), sounds[0].name.as_str()),
            ("b chime.WAV", "b chime")
        );
        assert_eq!(failed.len(), 1);
        assert_eq!(failed[0].0, "a broken.mp3");
    }

    #[test]
    fn rejects_garbage() {
        assert!(decode(vec![0; 64], 48_000).is_err());
    }
}
