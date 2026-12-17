//! The shared library on Supabase: downloads sound files into the local cache and uploads
//! new ones. The UI owns login and the sound list; it passes the user's token with each call.

use std::path::{Path, PathBuf};

use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::settings;

const BUCKET: &str = "sounds";
const MAX_BYTES: usize = 2_000_000;
const MAX_MS: u64 = 15_000;

/// Where and as whom to reach Supabase: project URL, publishable key, user's access token.
#[derive(Deserialize, Clone)]
pub struct Remote {
    pub url: String,
    pub key: String,
    pub token: String,
}

/// A row of the `sounds` table, as far as the app needs it.
#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LibrarySound {
    pub id: String,
    pub name: String,
    pub storage_path: String,
}

pub fn cache_dir() -> PathBuf {
    settings::app_dir().join("cache")
}

/// Cache file for a sound: its id plus the extension of the stored file.
pub fn cache_file(s: &LibrarySound) -> PathBuf {
    let ext = Path::new(&s.storage_path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("bin");
    cache_dir().join(format!("{}.{ext}", s.id))
}

impl Remote {
    fn request(
        &self,
        client: &reqwest::Client,
        method: reqwest::Method,
        path: &str,
    ) -> reqwest::RequestBuilder {
        client
            .request(method, format!("{}{path}", self.url))
            .header("apikey", &self.key)
            .bearer_auth(&self.token)
    }
}

/// Downloads every sound that is not cached yet and deletes cache files of removed sounds.
/// Returns `(sound name, reason)` for downloads that failed.
pub async fn fetch_missing(remote: &Remote, sounds: &[LibrarySound]) -> Vec<(String, String)> {
    let dir = cache_dir();
    if let Err(e) = std::fs::create_dir_all(&dir) {
        return vec![(dir.display().to_string(), e.to_string())];
    }
    let keep: Vec<PathBuf> = sounds.iter().map(cache_file).collect();
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for path in entries.flatten().map(|e| e.path()) {
            if !keep.contains(&path) {
                let _ = std::fs::remove_file(path);
            }
        }
    }
    let client = reqwest::Client::new();
    let mut failed = Vec::new();
    for (s, file) in sounds.iter().zip(&keep) {
        if file.exists() {
            continue;
        }
        let path = format!(
            "/storage/v1/object/authenticated/{BUCKET}/{}",
            s.storage_path
        );
        let result = async {
            let res = remote
                .request(&client, reqwest::Method::GET, &path)
                .send()
                .await?;
            res.error_for_status()?.bytes().await
        }
        .await;
        match result {
            // Write then rename, so a half-written file never looks cached.
            Ok(bytes) => {
                let tmp = file.with_extension("part");
                if let Err(e) =
                    std::fs::write(&tmp, &bytes).and_then(|()| std::fs::rename(&tmp, file))
                {
                    failed.push((s.name.clone(), e.to_string()));
                }
            }
            Err(e) => failed.push((s.name.clone(), format!("download failed: {e}"))),
        }
    }
    failed
}

fn content_type(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" | "opus" => "audio/ogg",
        "flac" => "audio/flac",
        _ => return None,
    })
}

/// The lowercase extension of a file the app can play, if it is one.
pub fn audio_ext(file: &Path) -> Option<String> {
    file.extension()
        .and_then(|e| e.to_str())
        .map(str::to_lowercase)
        .filter(|e| content_type(e).is_some())
}

pub fn hash(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Checks a file against the library's limits. Returns its extension and length in ms.
pub fn check_file(file: &Path, bytes: &[u8]) -> Result<(String, u64), String> {
    let ext = audio_ext(file).ok_or("Only MP3, WAV, OGG and FLAC files can be uploaded.")?;
    if bytes.len() > MAX_BYTES {
        return Err("The file is larger than 2 MB.".into());
    }
    let rate = 48_000;
    let samples =
        audio::decode(bytes.to_vec(), rate).map_err(|e| format!("Could not read it: {e}"))?;
    let ms = samples.len() as u64 * 1000 / u64::from(rate);
    if ms == 0 {
        return Err("The file has no audio.".into());
    }
    // shortcut: no trimming yet, long files are refused; the trim view comes in Phase 4.
    if ms > MAX_MS {
        return Err(format!(
            "It is {:.1} s long; sounds can be 15 s at most.",
            ms as f64 / 1000.0
        ));
    }
    Ok((ext, ms))
}

/// Uploads one file into the user's folder and adds it to the `sounds` table. Returns the new
/// row's id.
pub async fn upload(remote: &Remote, user_id: &str, file: &Path) -> Result<String, String> {
    let bytes = std::fs::read(file).map_err(|e| e.to_string())?;
    let (ext, duration_ms) = check_file(file, &bytes)?;
    let file_hash = hash(&bytes);
    let storage_path = format!("{user_id}/{file_hash}.{ext}");
    let name: String = file
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Sound")
        .trim()
        .chars()
        .take(40)
        .collect();
    let client = reqwest::Client::new();

    let res = remote
        .request(
            &client,
            reqwest::Method::POST,
            &format!("/storage/v1/object/{BUCKET}/{storage_path}"),
        )
        .header(
            "content-type",
            content_type(&ext).unwrap_or("application/octet-stream"),
        )
        .body(bytes.clone())
        .send()
        .await
        .map_err(|e| format!("Upload failed: {e}"))?;
    let status = res.status();
    // 409/400 "already exists": the same file is in storage; the row insert below decides.
    if !status.is_success() && status != reqwest::StatusCode::CONFLICT {
        let body = res.text().await.unwrap_or_default();
        if !body.contains("already exists") {
            return Err(format!("Upload failed ({status}): {body}"));
        }
    }

    let row = serde_json::json!({
        "name": if name.is_empty() { "Sound".to_string() } else { name },
        "uploader": user_id,
        "storage_path": storage_path,
        "file_hash": file_hash,
        "duration_ms": duration_ms,
        "size_bytes": bytes.len(),
    });
    let res = remote
        .request(&client, reqwest::Method::POST, "/rest/v1/sounds?select=id")
        .header("prefer", "return=representation")
        .json(&row)
        .send()
        .await
        .map_err(|e| format!("Saving failed: {e}"))?;
    if res.status().is_success() {
        #[derive(Deserialize)]
        struct Row {
            id: String,
        }
        let rows: Vec<Row> = res
            .json()
            .await
            .map_err(|e| format!("Saving failed: {e}"))?;
        return rows
            .into_iter()
            .next()
            .map(|r| r.id)
            .ok_or_else(|| "Saving failed: no row came back.".into());
    }
    let status = res.status();
    let body = res.text().await.unwrap_or_default();
    if body.contains("file_hash") {
        return Err("This sound is already in the library.".into());
    }
    // Don't leave an orphan file in storage when the row was refused.
    let _ = remote
        .request(
            &client,
            reqwest::Method::DELETE,
            &format!("/storage/v1/object/{BUCKET}/{storage_path}"),
        )
        .send()
        .await;
    Err(format!("Saving failed ({status}): {body}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const WAV: &[u8] = include_bytes!("../../fixtures/test-sound.wav");

    #[test]
    fn checks_type_and_length() {
        assert_eq!(
            check_file(Path::new("a/Chime.WAV"), WAV),
            Ok(("wav".into(), 800))
        );
        assert!(check_file(Path::new("a.txt"), WAV).is_err());
        assert_eq!(audio_ext(Path::new("x/Horn.Mp3")), Some("mp3".into()));
        assert_eq!(audio_ext(Path::new("x/notes.txt")), None);
        assert!(check_file(Path::new("a.wav"), b"garbage").is_err());
        assert_eq!(hash(b"abc").len(), 64);
    }
}
