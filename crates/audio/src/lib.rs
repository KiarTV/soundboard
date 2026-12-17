//! Audio engine: mic capture, mixer, outputs to the virtual cable and the headset.
//! No Tauri dependency. Audio callbacks never allocate, lock or log.

mod devices;
mod engine;
mod mixer;
mod sound;

pub use devices::{DeviceInfo, list_devices};
pub use engine::{Engine, EngineConfig, MAX_VOLUME, Volume};
pub use mixer::PlayMode;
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
    #[error("the sound is longer than {} s", sound::MAX_DECODE_SECS)]
    TooLong,
    #[error("audio thread stopped unexpectedly")]
    ThreadGone,
}
