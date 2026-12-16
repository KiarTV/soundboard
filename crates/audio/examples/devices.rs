//! Prints every audio device with its default format: `cargo run -p audio --example devices`.
use cpal::traits::DeviceTrait;

fn main() -> Result<(), audio::Error> {
    for d in audio::list_devices()? {
        let dev = cpal::traits::HostTrait::device_by_id(&cpal::default_host(), &d.id.parse()?);
        let cfg = dev.map(|dev| {
            if d.is_input {
                dev.default_input_config()
            } else {
                dev.default_output_config()
            }
        });
        let fmt = match cfg {
            Some(Ok(c)) => format!(
                "{} Hz, {} ch, {:?}",
                c.sample_rate(),
                c.channels(),
                c.sample_format()
            ),
            _ => "no default format".into(),
        };
        let kind = if d.is_input { "in " } else { "out" };
        let def = if d.is_default { "*" } else { " " };
        println!("{kind} {def} {:<45} {fmt}", d.name);
    }
    Ok(())
}
