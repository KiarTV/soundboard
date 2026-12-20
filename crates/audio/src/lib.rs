//! Audio engine: mic capture, mixer, outputs to the virtual cable and the headset.
//! No Tauri dependency. Audio callbacks never allocate, lock or log.

mod devices;
mod encode;
mod engine;
mod mixer;
mod record;
mod sound;

pub use devices::{DeviceInfo, list_devices};
pub use encode::{
    OPUS_RATE, PLAY_LUFS, TARGET_LUFS, apply_gain, encode_ogg_opus, level, loudness_gain_db,
    wav_bytes,
};
pub use engine::{Engine, EngineConfig, MAX_VOLUME, Volume};
pub use mixer::PlayMode;
pub use record::Recorder;
pub use sound::decode;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("audio device not found: {0}")]
    DeviceNotFound(String),
    #[error("{0}")]
    Unsupported(String),
    #[error("audio device error: {0}")]
    Device(#[from] cpal::Error),
    #[error("could not decode sound: {0}")]
    Decode(#[from] symphonia::core::errors::Error),
    #[error("could not resample sound: {0}")]
    Resample(String),
    #[error("{0}")]
    Io(#[from] std::io::Error),
    #[error("the sound is longer than {0} s")]
    TooLong(u64),
    #[error("could not encode sound: {0}")]
    Encode(String),
    #[error("audio thread stopped unexpectedly")]
    ThreadGone,
}
