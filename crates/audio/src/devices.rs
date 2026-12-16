use cpal::traits::{DeviceTrait, HostTrait};
use serde::Serialize;

use crate::Error;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    /// Stable cpal device id (`wasapi:...`), survives reboots.
    pub id: String,
    pub name: String,
    pub is_input: bool,
    pub is_default: bool,
}

/// All WASAPI input and output devices. Devices that fail to report a name are skipped.
pub fn list_devices() -> Result<Vec<DeviceInfo>, Error> {
    let host = cpal::default_host();
    let default_in = host.default_input_device().and_then(|d| d.id().ok());
    let default_out = host.default_output_device().and_then(|d| d.id().ok());
    let mut out = Vec::new();
    for (is_input, devices) in [
        (true, host.input_devices()?.collect::<Vec<_>>()),
        (false, host.output_devices()?.collect()),
    ] {
        let default = if is_input { &default_in } else { &default_out };
        for d in devices {
            let (Ok(id), Ok(desc)) = (d.id(), d.description()) else {
                continue;
            };
            out.push(DeviceInfo {
                is_default: default.as_ref() == Some(&id),
                id: id.to_string(),
                name: desc.name().to_string(),
                is_input,
            });
        }
    }
    Ok(out)
}

pub(crate) fn find_device(id: &str) -> Result<cpal::Device, Error> {
    let parsed = id.parse()?;
    cpal::default_host()
        .device_by_id(&parsed)
        .ok_or_else(|| Error::DeviceNotFound(id.to_string()))
}
