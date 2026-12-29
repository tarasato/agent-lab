//! The sounds that a user adds (port of lib/sound-files.mjs): one folder per preset below sounds/, with
//! preset.json (its name, and which file belongs to which alert) and the audio files. The page puts and
//! deletes single files.

use crate::js;
use regex::Regex;
use serde_json::{json, Value};
use std::io;
use std::path::Path;
use std::sync::LazyLock;

pub const PRESET: &str = "preset.json";
/// Which preset plays, what is on and how loud: beside the presets, for every device that has nothing of its own.
pub const SETTINGS: &str = "settings.json";
/// The map that all devices share: what was chosen for it, and the world of the wild islanders (a text of the page).
pub const MAP: [(&str, &str); 2] = [("choices", "map.json"), ("world", "world.json")];
/// The most bytes that a change of the map may have.
pub const MAP_MAX: usize = 512 * 1024;
pub fn is_list(file: &str) -> bool {
    file == PRESET || file == SETTINGS
}
static AUDIO: LazyLock<Regex> = LazyLock::new(|| js::js_regex(r"\.(?:wav|mp3|ogg)$", "i"));

/// The most bytes that a file of this name may have.
pub fn max_bytes(file: &str) -> usize {
    if is_list(file) {
        128 * 1024
    } else {
        10 * 1024 * 1024
    }
}

/// Can every system keep something of this name? No path, nothing hidden, none of the device names of Windows.
fn safe_name(s: &str) -> bool {
    static BAD: LazyLock<Regex> = LazyLock::new(|| {
        js::js_regex(r#"[\x00-\x1f\x7f/\\:*?"<>|]|^\.|[. ]$|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)"#, "i")
    });
    !s.is_empty() && s.len() <= 200 && !BAD.is_match(s)
}

/// A preset, or a file in it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Target {
    pub id: String,
    pub file: Option<String>,
}

/// `decodeURIComponent(s)`, None where that throws.
fn decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = b.get(i + 1..i + 3).filter(|h| h.iter().all(u8::is_ascii_hexdigit))?;
            out.push(u8::from_str_radix(std::str::from_utf8(hex).ok()?, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// `soundTarget(pathname)`: what the path /sounds/<preset>[/<file>] names.
pub fn sound_target(pathname: &str) -> Option<Target> {
    let rest = pathname.strip_prefix("/sounds/")?;
    let (id, file) = match rest.split_once('/') {
        Some((id, file)) => (decode(id)?, Some(decode(file).filter(|_| !file.is_empty() && !file.contains('/'))?)),
        None => (decode(rest)?, None),
    };
    let known = |f: &String| f == PRESET || (safe_name(f) && AUDIO.is_match(f));
    (safe_name(&id) && file.as_ref().is_none_or(known)).then_some(Target { id, file })
}

/// `readList(…)`: what a preset.json or the settings say, None when that cannot be read.
pub fn read_list(f: &Path, max: usize) -> Option<Value> {
    if std::fs::metadata(f).ok()?.len() > max as u64 {
        return None;
    }
    let bytes = std::fs::read(f).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    js::parse_json(text.strip_prefix('\u{feff}').unwrap_or(&text)).ok()
}

/// `listPresets(dir)`: every folder with what its preset.json says (the page checks that), null when it
/// cannot be read.
pub fn list_presets(dir: &Path) -> Vec<Value> {
    let Ok(all) = std::fs::read_dir(dir) else { return vec![] };
    let mut ids: Vec<String> = all
        .flatten()
        .filter(|d| d.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|d| d.file_name().into_string().ok())
        .filter(|id| safe_name(id))
        .collect();
    ids.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    ids.iter()
        .map(|id| json!({ "id": id, "preset": read_list(&dir.join(id).join(PRESET), max_bytes(PRESET)) }))
        .collect()
}

/// `saveSound(dir, target, data)`: the folder comes with the first file, and a crash never leaves half a file.
pub fn save_sound(dir: &Path, id: &str, file: &str, data: &[u8]) -> io::Result<()> {
    let folder = dir.join(id);
    let part = folder.join(format!(".{file}.part"));
    std::fs::create_dir_all(&folder)?;
    std::fs::write(&part, data)?;
    std::fs::rename(&part, folder.join(file))
}

/// `removeSound(dir, target)`: one file, or a preset with all its sounds. The folder goes too, unless
/// something else is left in it.
pub fn remove_sound(dir: &Path, at: &Target) -> io::Result<()> {
    let folder = dir.join(&at.id);
    if let Some(file) = &at.file {
        std::fs::remove_file(folder.join(file))?;
    } else {
        if !std::fs::symlink_metadata(&folder)?.is_dir() {
            return Err(io::ErrorKind::NotFound.into());
        }
        let ours = |f: &String| AUDIO.is_match(f) || f.ends_with(".part");
        let files: Vec<String> = std::fs::read_dir(&folder)?
            .flatten()
            .filter_map(|d| d.file_name().into_string().ok())
            .filter(ours)
            .collect();
        // preset.json first: whatever happens then, the preset is gone from the list
        match std::fs::remove_file(folder.join(PRESET)) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
        for f in files {
            std::fs::remove_file(folder.join(f))?;
        }
    }
    let _ = std::fs::remove_dir(&folder); // not empty: it stays
    Ok(())
}
