//! The user's own sounds: names, limits, who may change them. Ports test/sound-files.test.mjs.

#[path = "server_util.rs"]
mod util;

use agent_lab::sound_files::{list_presets, remove_sound, save_sound, sound_target, Target};
use serde_json::{json, Value};
use std::path::Path;
use util::*;

fn names(dir: &Path) -> Vec<String> {
    let mut all: Vec<String> =
        std::fs::read_dir(dir).unwrap().map(|d| d.unwrap().file_name().into_string().unwrap()).collect();
    all.sort();
    all
}

#[test]
fn a_path_names_a_preset_or_a_file_in_it_and_nothing_else() {
    let at = |id: &str, file: Option<&str>| Some(Target { id: id.into(), file: file.map(str::to_string) });
    assert_eq!(sound_target("/sounds/My%20sounds"), at("My sounds", None));
    assert_eq!(sound_target("/sounds/a/preset.json"), at("a", Some("preset.json")));
    assert_eq!(sound_target("/sounds/%E0%B8%81%201/50%25%20ding.WAV"), at("ก 1", Some("50% ding.WAV")));
    let long = "n".repeat(201);
    for name in [
        "", ".", "..", ".git", "%2e%2e", "a%2Fb", "a%5Cb", "C%3A", "a%00", "a.", "a%20", "con", "Aux.x", "lpt1", "%",
        "%+f", "%ff", &long,
    ] {
        assert_eq!(sound_target(&format!("/sounds/{name}")), None, "{name}");
        assert_eq!(sound_target(&format!("/sounds/{name}/a.wav")), None, "{name}");
    }
    let long = format!("{}.wav", "n".repeat(197));
    for file in [
        "a.exe",
        "preset.json.bak",
        "x.json",
        "wav",
        "a.wav/",
        "b/a.wav",
        "..%2Fa.wav",
        ".a.wav",
        ".wav",
        "con.wav",
        "AUX.ogg",
        &long,
    ] {
        assert_eq!(sound_target(&format!("/sounds/a/{file}")), None, "{file}");
    }
    for path in ["/sounds", "/sounds/", "/sounds//a.wav", "/x/sounds/a"] {
        assert_eq!(sound_target(path), None, "{path}");
    }
}

#[tokio::test]
async fn kept_served_and_deleted_by_this_machine_only() {
    let tmp = TempDir::new("sounds");
    let s = start(opts(tmp.path())).await;
    let (a, dir) = (s.addr, tmp.path().join("sounds"));
    let own = format!("localhost:{}", s.port());
    let ask = |method: &'static str, path: &'static str, host: String, origin: Option<String>, body: Vec<u8>| async move {
        let origin: Vec<(&str, &str)> = origin.iter().map(|o| ("Origin", o.as_str())).collect();
        request(a, method, path, Some(&host), &origin, &body).await.unwrap()
    };
    let put = |path: &'static str, body: &str| ask("PUT", path, own.clone(), None, body.as_bytes().to_vec());

    assert_eq!(get(a, "/api/sounds").await.json(), json!({ "edit": true, "settings": null, "presets": [] }));
    assert_eq!(put("/sounds/My%20set/ding.wav", "RIFF").await.status, 204);
    assert_eq!(put("/sounds/My%20set/preset.json", r#"{"name":"One"}"#).await.status, 204);
    let list = json!({ "edit": true, "settings": null, "presets": [{ "id": "My set", "preset": { "name": "One" } }] });
    assert_eq!(get(a, "/api/sounds").await.json(), list);
    let r = get(a, "/sounds/My%20set/ding.wav").await;
    assert_eq!((r.status, r.header("content-type"), r.text().as_str()), (200, Some("audio/wav"), "RIFF"));
    assert_eq!(r.header("x-content-type-options"), Some("nosniff"));

    let phone = format!("192.168.1.5:{}", s.port());
    let r = ask("GET", "/api/sounds", phone.clone(), None, vec![]).await;
    assert_eq!(r.status, 403, "without --lan the page is for this machine");
    for (host, origin) in [(phone, None), (own.clone(), Some("http://evil.example")), (own.clone(), Some("null"))] {
        for (method, path) in
            [("PUT", "/sounds/My%20set/b.wav"), ("PUT", "/api/sounds"), ("DELETE", "/sounds/My%20set")]
        {
            let r = ask(method, path, host.clone(), origin.map(str::to_string), b"x".to_vec()).await;
            assert_eq!(r.status, 403, "{method} {host} {origin:?}");
        }
    }
    assert_eq!(names(&dir.join("My set")), ["ding.wav", "preset.json"]);

    assert_eq!((put("/api/sounds", "{").await.status, put("/api/sounds", r#"{"volume":40}"#).await.status), (400, 204));
    assert_eq!(get(a, "/api/sounds").await.json()["settings"], json!({ "volume": 40 }));
    assert_eq!(ask("DELETE", "/api/sounds", own.clone(), None, vec![]).await.status, 405);
    std::fs::remove_file(dir.join("settings.json")).unwrap();

    let same = Some(format!("http://{own}"));
    let big = vec![0; 10 * 1024 * 1024 + 1];
    assert_eq!(ask("PUT", "/sounds/My%20set/big.wav", own.clone(), same.clone(), big.clone()).await.status, 413);
    assert_eq!(ask("PUT", "/sounds/My%20set/big.wav", own.clone(), same, big[1..].to_vec()).await.status, 204);
    assert_eq!(put("/sounds/My%20set/preset.json", "{").await.status, 400);
    assert_eq!(ask("DELETE", "/sounds/My%20set", own.clone(), None, vec![]).await.status, 204);
    assert_eq!(ask("DELETE", "/sounds/My%20set", own.clone(), None, vec![]).await.status, 404);
    assert!(names(&dir).is_empty());
    s.h.close().await;
}

#[test]
fn a_preset_goes_with_its_sounds_but_not_with_what_somebody_else_put_there() {
    let tmp = TempDir::new("sounds");
    let dir = tmp.path().join("deep/sounds");
    let whole = |id: &str| Target { id: id.into(), file: None };
    for (id, file) in [("a", "a.wav"), ("a", "preset.json"), ("b", "B.OGG")] {
        save_sound(&dir, id, file, b"x").unwrap();
    }
    std::fs::write(dir.join("a/notes.txt"), "mine").unwrap();
    std::fs::write(dir.join("b/.c.wav.part"), "half").unwrap();
    remove_sound(&dir, &whole("a")).unwrap();
    remove_sound(&dir, &whole("b")).unwrap();
    assert_eq!((names(&dir), names(&dir.join("a"))), (vec!["a".to_string()], vec!["notes.txt".to_string()]));
    assert!(remove_sound(&dir, &whole("b")).is_err() && remove_sound(&dir, &whole("none")).is_err());

    // a link is not followed
    #[cfg(unix)]
    {
        save_sound(tmp.path(), "elsewhere", "preset.json", b"{}").unwrap();
        std::os::unix::fs::symlink(tmp.path().join("elsewhere"), dir.join("link")).unwrap();
        assert!(remove_sound(&dir, &whole("link")).is_err());
        assert_eq!(names(&tmp.path().join("elsewhere")), ["preset.json"]);
        assert_eq!(list_presets(&dir), [json!({ "id": "a", "preset": null })], "nor is it a preset");
    }
}

#[test]
fn every_folder_is_listed_with_null_for_a_list_that_cannot_be_read() {
    let tmp = TempDir::new("sounds");
    let put = |id: &str, text: &str| {
        std::fs::create_dir(tmp.path().join(id)).unwrap();
        std::fs::write(tmp.path().join(id).join("preset.json"), text).unwrap();
    };
    put("b", "\u{feff}{\"name\":\"B\"}");
    put("B", "[]");
    put("ก", "1");
    put(".hidden", "{}");
    put("broken", "{");
    put("large", &format!("{}{{}}", " ".repeat(128 * 1024)));
    std::fs::create_dir(tmp.path().join("empty")).unwrap();
    std::fs::write(tmp.path().join("file"), "{}").unwrap();
    let all: Vec<Value> = list_presets(tmp.path()).iter().map(|p| json!([p["id"], p["preset"]])).collect();
    let expected =
        json!([["B", []], ["b", { "name": "B" }], ["broken", null], ["empty", null], ["large", null], ["ก", 1]]);
    assert_eq!(json!(all), expected);
    assert!(list_presets(&tmp.path().join("none")).is_empty());
}
