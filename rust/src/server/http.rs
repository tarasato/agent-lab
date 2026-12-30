//! HTTP routes (owner: server). Byte-for-byte contract of the request handler in server.mjs:
//! host check first, POST /hook + /statusline (loopback, no Origin, JSON content-type, 64 KiB
//! limit measured in UTF-16 units → socket destroyed), the user's sounds, 405 for any other non-GET,
//! /stream, /api/state, SHARED lib files, then public/ static files.

use super::lab::{Cmd, LabHandle};
use crate::sound_files::{
    is_list, list_presets, max_bytes, read_list, remove_sound, save_sound, sound_target, Target, MAP, MAP_MAX, PRESET,
    SETTINGS,
};
use bytes::Bytes;
use http_body_util::{combinators::BoxBody, BodyExt, Full};
use hyper::body::Incoming;
use hyper::header::{HeaderValue, CACHE_CONTROL, CONTENT_TYPE, HOST, ORIGIN};
use hyper::{Method, Request, Response, StatusCode, Uri};
use std::convert::Infallible;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::path::{Path, PathBuf};

pub type Body = BoxBody<Bytes, Infallible>;

/// Hook / statusline body limit, in UTF-16 units of the decoded body (`body.length > 64 * 1024`).
pub const BODY_LIMIT: usize = 64 * 1024;

/// hyper's header read timeout (it also bounds idle keep-alive connections). Node: 60 s for
/// headers, 5 s keep-alive; hyper has one knob, so its default 30 s is used for both.
pub const HEADER_READ_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

/// Node's `server.requestTimeout` (300 s): a hook / statusline body must arrive within it.
pub const REQUEST_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(300);

/// Pause after accept() fails for a reason other than one dead connection (EMFILE, ENFILE, ENOMEM).
pub const ACCEPT_BACKOFF: std::time::Duration = std::time::Duration::from_millis(100);

/// accept() errors that are about one connection only (retry at once), as hyper's own examples do.
fn is_connection_error(e: &std::io::Error) -> bool {
    use std::io::ErrorKind::*;
    matches!(e.kind(), ConnectionRefused | ConnectionAborted | ConnectionReset)
}

/// Server settings the routes need.
#[derive(Clone, Debug)]
pub struct HttpOpts {
    pub root: PathBuf,
    /// the user's own sounds: a folder per preset
    pub sounds: PathBuf,
    pub lan: bool,
    /// other devices get the last line of background commands too
    pub lan_output: bool,
    /// other devices see all that this machine sees
    pub lan_all: bool,
    /// the password of the page (--pwd)
    pub login: Option<std::sync::Arc<super::login::Login>>,
    pub port: u16,
}

const JSON_TYPE: &str = "application/json; charset=utf-8";

/// MIME table (anything else: application/octet-stream).
pub fn mime_for(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("js") | Some("mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        Some("ogg") => "audio/ogg",
        Some("json") => JSON_TYPE,
        Some("ico") => "image/x-icon",
        _ => "application/octet-stream",
    }
}

/// `hostName(req)`: the Host header without a trailing `:\d+`, in lower case.
fn host_name(host: Option<&str>) -> String {
    let h = host.unwrap_or("");
    let digits = h.trim_end_matches(|c: char| c.is_ascii_digit());
    let h = match digits.strip_suffix(':') {
        Some(rest) if digits.len() < h.len() => rest,
        _ => h,
    };
    h.to_lowercase()
}

/// `hostAllowed(req)`: localhost / 127.0.0.1 / [::1] (always true with --lan).
pub fn host_allowed(host: Option<&str>, lan: bool) -> bool {
    lan || matches!(host_name(host).as_str(), "localhost" | "127.0.0.1" | "[::1]")
}

/// Peer is 127.0.0.1, ::1 or ::ffff:127.0.0.1.
pub fn is_loopback_peer(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4 == Ipv4Addr::LOCALHOST,
        IpAddr::V6(v6) => v6 == Ipv6Addr::LOCALHOST || v6.to_ipv4_mapped() == Some(Ipv4Addr::LOCALHOST),
    }
}

/// Thought log: at most THOUGHTS_PER_SEC requests per THOUGHTS_WINDOW per connection.
pub const THOUGHTS_PER_SEC: usize = 5;
pub const THOUGHTS_WINDOW: std::time::Duration = std::time::Duration::from_millis(1000);

/// Per-connection state (Node keys it by the socket in a WeakMap).
#[derive(Default)]
pub struct Conn {
    /// the address of this machine that the connection came to
    local: Option<IpAddr>,
    /// recent thought-log request times
    thought_hits: std::sync::Mutex<Vec<std::time::Instant>>,
}

impl Conn {
    /// Count one thought request; false = over the limit (429, not counted).
    pub fn thought_hit(&self, now: std::time::Instant) -> bool {
        let mut hits = self.thought_hits.lock().unwrap_or_else(|e| e.into_inner());
        hits.retain(|t| now.duration_since(*t) < THOUGHTS_WINDOW);
        if hits.len() >= THOUGHTS_PER_SEC {
            return false;
        }
        hits.push(now);
        true
    }
}

/// `/^\/api\/agent\/([^/]+)\/([^/]+)\/(thoughts|call)$/` on the pathname → (sid, aid, is it a call), still percent-encoded.
pub fn thoughts_path(pathname: &str) -> Option<(&str, &str, bool)> {
    let (rest, what) = pathname.strip_prefix("/api/agent/")?.rsplit_once('/')?;
    let (sid, aid) = rest.split_once('/')?;
    let known = matches!(what, "thoughts" | "call");
    (known && !sid.is_empty() && !aid.is_empty() && !aid.contains('/')).then_some((sid, aid, what == "call"))
}

/// `/^\/api\/job\/([^/]+)\/([^/]+)$/` on the pathname → (sid, id).
pub fn job_path(pathname: &str) -> Option<(&str, &str)> {
    let (sid, id) = pathname.strip_prefix("/api/job/")?.split_once('/')?;
    (!sid.is_empty() && !id.is_empty() && !id.contains('/')).then_some((sid, id))
}

/// `/^[\w-]{1,64}$/`.
pub fn safe_id(s: &str) -> bool {
    (1..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// `localOnly(req)`: a loopback socket (127.x, ::ffff:127.x, ::1) AND a loopback Host header
/// (localhost, [::1], 127.d.d.d; port stripped, lowercased), also with --lan.
pub fn thoughts_local(peer: IpAddr, host: Option<&str>) -> bool {
    let loop_ip = match peer {
        IpAddr::V4(v4) => v4.octets()[0] == 127,
        IpAddr::V6(v6) => v6 == Ipv6Addr::LOCALHOST || v6.to_ipv4_mapped().is_some_and(|v4| v4.octets()[0] == 127),
    };
    if !loop_ip {
        return false;
    }
    let h = host_name(host);
    let dotted = || {
        let mut parts = h.strip_prefix("127.").map(|r| r.split('.').collect::<Vec<_>>()).unwrap_or_default();
        parts.len() == 3 && parts.iter_mut().all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
    };
    h == "localhost" || h == "[::1]" || dotted()
}

/// `onThisMachine(req)`: a browser on this machine, by loopback or by the LAN address of the machine itself
/// (a connection from the very address that it came to). The Host has to name that address, so a page from
/// elsewhere or a tunnel does not pass.
pub fn on_this_machine(peer: IpAddr, local: Option<IpAddr>, host: Option<&str>) -> bool {
    thoughts_local(peer, host) || (local == Some(peer) && host_name(host) == peer.to_string())
}

/// With --lan-all another device sees what this machine sees, if it asks for it by an address (its own one, or
/// the public one in front of it): a page from elsewhere that got a name for that address (DNS rebinding) does not
/// pass. With --pwd a name will do: such a page does not have the cookie.
pub fn by_address(host: Option<&str>) -> bool {
    host_name(host).parse::<Ipv4Addr>().is_ok()
}

/// The user's own sounds. Whoever sees the page hears them; only the page on this machine changes them.
async fn sounds_route(
    req: Request<Incoming>,
    peer: SocketAddr,
    conn: &Conn,
    dir: &Path,
    pathname: &str,
) -> Result<Response<Body>, DestroySocket> {
    let send = |status: StatusCode, body: Bytes, ctype: &'static str| {
        let mut r = with_type(status, ctype, body);
        r.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        r.headers_mut().insert("x-content-type-options", HeaderValue::from_static("nosniff"));
        Ok(r)
    };
    let just = |status: StatusCode| send(status, Bytes::new(), JSON_TYPE);
    let (host, origin) = (header_str(&req, HOST), header_str(&req, ORIGIN).unwrap_or_default());
    let own = on_this_machine(peer.ip(), conn.local, host.as_deref())
        && (origin.is_empty() || Some(&origin) == host.map(|h| format!("http://{h}")).as_ref());
    let dir = dir.to_path_buf();
    let all = pathname == "/api/sounds";
    if all && req.method() == Method::GET {
        let read = move || (read_list(&dir.join(SETTINGS), max_bytes(PRESET)), list_presets(&dir));
        let (settings, presets) = tokio::task::spawn_blocking(read).await.unwrap_or_default();
        let body = crate::js::stringify(&serde_json::json!({ "edit": own, "settings": settings, "presets": presets }));
        return send(StatusCode::OK, Bytes::from(body), JSON_TYPE);
    }
    if all && req.method() != Method::PUT {
        return just(StatusCode::METHOD_NOT_ALLOWED);
    }
    let at = if all { Some(Target { id: String::new(), file: Some(SETTINGS.into()) }) } else { sound_target(pathname) };
    let file = at.as_ref().and_then(|t| t.file.clone());
    if req.method() == Method::GET {
        let (Some(at), Some(file)) = (at, file) else { return just(StatusCode::NOT_FOUND) };
        let path = dir.join(&at.id).join(&file);
        return match tokio::fs::read(&path).await {
            Err(_) => just(StatusCode::NOT_FOUND),
            Ok(buf) => send(StatusCode::OK, Bytes::from(buf), mime_for(Path::new(&file.to_lowercase()))),
        };
    }
    let delete = req.method() == Method::DELETE;
    if !delete && !(req.method() == Method::PUT && (at.is_none() || file.is_some())) {
        return just(StatusCode::METHOD_NOT_ALLOWED);
    }
    let max = file.as_deref().map_or(0, max_bytes);
    let read = async {
        let (mut body, mut data, mut size) = (req.into_body(), Vec::new(), 0usize);
        while let Some(f) = body.frame().await {
            let Ok(f) = f else { return Err(DestroySocket) };
            if let Ok(d) = f.into_data() {
                size += d.len();
                if own && size <= max {
                    data.extend_from_slice(&d);
                }
            }
        }
        Ok((data, size))
    };
    let Ok(body) = tokio::time::timeout(REQUEST_TIMEOUT, read).await else { return Err(DestroySocket) };
    let (data, size) = body?;
    if !own {
        return just(StatusCode::FORBIDDEN);
    }
    let Some(at) = at else { return just(StatusCode::BAD_REQUEST) };
    let done = |r: Result<std::io::Result<()>, tokio::task::JoinError>, failed: StatusCode| {
        just(if matches!(r, Ok(Ok(()))) { StatusCode::NO_CONTENT } else { failed })
    };
    let Some(file) = file.filter(|_| !delete) else {
        return done(tokio::task::spawn_blocking(move || remove_sound(&dir, &at)).await, StatusCode::NOT_FOUND);
    };
    if size > max {
        return just(StatusCode::PAYLOAD_TOO_LARGE);
    }
    if is_list(&file) && crate::js::parse_json(&String::from_utf8_lossy(&data)).is_err() {
        return just(StatusCode::BAD_REQUEST);
    }
    let save = tokio::task::spawn_blocking(move || save_sound(&dir, &at.id, &file, &data)).await;
    done(save, StatusCode::INTERNAL_SERVER_ERROR)
}

/// The map that all devices share. A change is {by, choices} or {by, world}, which are kept, or {by, act}, which
/// is only passed on: something that a viewer did to the wild islanders. Every page hears of it on the stream.
async fn map_route(
    req: Request<Incoming>,
    trusted: bool,
    dir: &Path,
    lab: &LabHandle,
) -> Result<Response<Body>, DestroySocket> {
    let send = |status: StatusCode, body: String| {
        let mut r = with_type(status, JSON_TYPE, Bytes::from(body));
        r.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        r.headers_mut().insert("x-content-type-options", HeaderValue::from_static("nosniff"));
        Ok(r)
    };
    let just = |status: StatusCode| send(status, String::new());
    let origin = header_str(&req, ORIGIN).unwrap_or_default();
    let from = origin.strip_prefix("https://").or(origin.strip_prefix("http://")).unwrap_or(&origin);
    let own = trusted && (origin.is_empty() || Some(from) == header_str(&req, HOST).as_deref());
    let dir = dir.to_path_buf();
    if req.method() == Method::GET {
        let read = move || MAP.map(|(_, file)| read_list(&dir.join(file), MAP_MAX));
        let [choices, world] = tokio::task::spawn_blocking(read).await.unwrap_or_default();
        let body = serde_json::json!({ "edit": own, "choices": choices, "world": world });
        return send(StatusCode::OK, crate::js::stringify(&body));
    }
    if req.method() != Method::PUT {
        return just(StatusCode::METHOD_NOT_ALLOWED);
    }
    let read = async {
        let (mut body, mut data, mut size) = (req.into_body(), Vec::new(), 0usize);
        while let Some(f) = body.frame().await {
            let Ok(f) = f else { return Err(DestroySocket) };
            if let Ok(d) = f.into_data() {
                size += d.len();
                if own && size <= MAP_MAX {
                    data.extend_from_slice(&d);
                }
            }
        }
        Ok((data, size))
    };
    let Ok(body) = tokio::time::timeout(REQUEST_TIMEOUT, read).await else { return Err(DestroySocket) };
    let (data, size) = body?;
    if !own {
        return just(StatusCode::FORBIDDEN);
    }
    if size > MAP_MAX {
        return just(StatusCode::PAYLOAD_TOO_LARGE);
    }
    let Ok(j) = crate::js::parse_json(&String::from_utf8_lossy(&data)) else { return just(StatusCode::BAD_REQUEST) };
    let there = |k: &&str| j.get(*k).is_some_and(|v| !v.is_null());
    let Some(what) = ["choices", "world", "act"].into_iter().find(there) else { return just(StatusCode::BAD_REQUEST) };
    if let Some((_, file)) = MAP.into_iter().find(|(k, _)| *k == what) {
        let text = crate::js::stringify(&j[what]);
        let save = tokio::task::spawn_blocking(move || save_sound(&dir, "", file, text.as_bytes())).await;
        if !matches!(save, Ok(Ok(()))) {
            return just(StatusCode::INTERNAL_SERVER_ERROR);
        }
    }
    let by = j.get("by").and_then(|v| v.as_str()).unwrap_or_default();
    let frame = crate::event::frame::event("map", &serde_json::json!({ "by": by, what: j[what] }));
    lab.with(move |l| l.tell(&frame)).await;
    just(StatusCode::NO_CONTENT)
}

/// `url.searchParams.get(k)` (form-urlencoded: `+` = space, percent-decoded, first match).
pub fn query_param(query: Option<&str>, k: &str) -> Option<String> {
    let dec = |x: &str| -> String {
        let b = x.as_bytes();
        let mut out = Vec::with_capacity(b.len());
        let mut i = 0;
        while i < b.len() {
            match b[i] {
                b'+' => out.push(b' '),
                b'%' if i + 2 < b.len() && b[i + 1].is_ascii_hexdigit() && b[i + 2].is_ascii_hexdigit() => {
                    let h = |c: u8| (c as char).to_digit(16).unwrap_or(0) as u8;
                    out.push(h(b[i + 1]) * 16 + h(b[i + 2]));
                    i += 3;
                    continue;
                }
                c => out.push(c),
            }
            i += 1;
        }
        String::from_utf8_lossy(&out).into_owned()
    };
    query?.split('&').filter(|p| !p.is_empty()).find_map(|p| {
        let (n, v) = p.split_once('=').unwrap_or((p, ""));
        (dec(n) == k).then(|| dec(v))
    })
}

/// JSON answer of the thought route: no-store, nosniff, never any CORS header.
fn thoughts_json(status: StatusCode, body: &serde_json::Value) -> Response<Body> {
    let mut r = with_type(status, "application/json; charset=utf-8", Bytes::from(crate::js::stringify(body)));
    let h = r.headers_mut();
    h.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    r
}

/// What the thought route needs from the lab (read in one actor step; the file is read outside).
struct ThoughtCtx {
    main: Option<PathBuf>,
    projects_root: PathBuf,
    own_agents: std::collections::HashSet<String>,
    /// other sessions: (id, country name or '')
    others: Vec<(String, String)>,
}

/// `privateRoute`: who may read private text (a thought log, a job), and how often. Loopback socket AND loopback
/// Host (also with --lan; `all`: --lan-all, see by_address), ≤ 5 requests per second per connection, no CORS, no-store.
fn refuse(
    req: &Request<Incoming>,
    peer: SocketAddr,
    conn: &Conn,
    all: bool,
    sid: &str,
    id: &str,
) -> Option<Response<Body>> {
    use serde_json::json;
    if !all && !thoughts_local(peer.ip(), header_str(req, HOST).as_deref()) {
        return Some(thoughts_json(StatusCode::FORBIDDEN, &json!({ "local": false })));
    }
    if !conn.thought_hit(std::time::Instant::now()) {
        return Some(thoughts_json(StatusCode::TOO_MANY_REQUESTS, &json!({ "error": "slow down" })));
    }
    (!safe_id(sid) || !safe_id(id)).then(not_found)
}

fn not_found() -> Response<Body> {
    thoughts_json(StatusCode::NOT_FOUND, &serde_json::json!({ "error": "not found" }))
}

/// GET /api/job/:sid/:id: how a background job was called, its script and the end of its output.
async fn job_route(lab: &LabHandle, sid: &str, id: &str) -> Response<Body> {
    let (sid, id) = (sid.to_string(), id.to_string());
    let Some(source) = lab.with(move |l| l.jobs.source(&sid, &id)).await.flatten() else { return not_found() };
    let Ok(permit) = THOUGHT_READS.acquire().await else { return not_found() };
    let read = move || {
        let _permit = permit;
        let home = crate::agents::home_dir().unwrap_or_default();
        crate::bgtasks::job_detail(&source, &home.to_string_lossy())
    };
    tokio::task::spawn_blocking(read).await.map_or_else(|_| not_found(), |v| thoughts_json(StatusCode::OK, &v))
}

/// GET /api/agent/:sid/:aid/thoughts, and /call?line=&id=: one tool call of that log in full.
async fn thoughts_route(req: &Request<Incoming>, lab: &LabHandle, sid: &str, aid: &str, call: bool) -> Response<Body> {
    use serde_json::json;
    let s = sid.to_string();
    let ctx = lab
        .with(move |l| ThoughtCtx {
            // tail mode: the tailed project's sessions are not in `transcripts`
            main: l.country_file(&s),
            projects_root: l.opts.projects_root.clone(),
            own_agents: l
                .state
                .sessions
                .get(&s)
                .map(|x| x.agents.keys().into_iter().map(str::to_string).collect())
                .unwrap_or_default(),
            others: l
                .state
                .sessions
                .values()
                .filter(|x| x.id != s)
                .map(|x| (x.id.clone(), x.country.as_ref().map(|c| c.name.clone()).unwrap_or_default()))
                .collect(),
        })
        .await;
    let Some(ctx) = ctx else { return not_found() };
    let Some(main) = ctx.main.clone() else { return not_found() };
    let q = |k: &str| query_param(req.uri().query(), k).filter(|v| !v.is_empty());
    let (before, after, limit) = (q("before"), q("after"), q("limit"));
    let (line, id) = (q("line").unwrap_or_default(), q("id").unwrap_or_default());
    let (sid, aid) = (sid.to_string(), aid.to_string());
    // Node reads thoughts synchronously on its one thread; cap parallel reads the same way so many
    // connections (each under its own rate limit) cannot multiply the scan buffers. The permit moves
    // into the blocking task: it is held until the read really ends, even if the client goes away.
    let Ok(permit) = THOUGHT_READS.acquire().await else { return not_found() };
    let out = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let dir = main.parent().map(Path::to_path_buf).unwrap_or_else(|| PathBuf::from("."));
        let topts = crate::thoughts::TranscriptOpts { root: ctx.projects_root.clone(), main: Some(main.clone()) };
        let file = crate::thoughts::agent_transcript(&dir, &sid, &aid, &topts)?;
        let cursor = |v: &str| (1..=15).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_digit());
        if call {
            if !cursor(&line) || !safe_id(&id) {
                return Some(Err("bad call"));
            }
            return crate::thoughts::read_call(&file, line.parse().ok()?, &id).map(Ok);
        }
        let mut cur = [None, None, None];
        for (i, v) in [before, after, limit].into_iter().enumerate() {
            if let Some(v) = v {
                if !cursor(&v) {
                    return Some(Err("bad cursor"));
                }
                cur[i] = v.parse::<u64>().ok();
            }
        }
        let peer_name = |to: &str| -> Option<String> {
            if crate::js::utf16_len(to) < 8 || to == sid || ctx.own_agents.contains(to) {
                return None;
            }
            let (id, name) = ctx.others.iter().find(|(id, _)| id == to || id.starts_with(to))?;
            Some(if name.is_empty() { crate::js::utf16_prefix(id, 8).to_string() } else { name.clone() })
        };
        let opts = crate::thoughts::ThoughtsOpts {
            before: cur[0],
            after: cur[1],
            limit: cur[2],
            main: aid == "main",
            peer_name: Some(&peer_name),
        };
        Some(Ok(crate::thoughts::read_thoughts(&file, &opts)))
    })
    .await
    .ok()
    .flatten();
    match out {
        None => not_found(),
        Some(Err(why)) => thoughts_json(StatusCode::BAD_REQUEST, &json!({ "error": why })),
        Some(Ok(v)) => thoughts_json(StatusCode::OK, &v),
    }
}

/// Thought-log reads running at once (each backward scan can hold a few MB).
pub const THOUGHT_READS_MAX: usize = 2;
static THOUGHT_READS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(THOUGHT_READS_MAX);

/// Where a GET path resolves (`/` → `/index.html`; query already stripped; no percent-decoding).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StaticTarget {
    /// read this file (200, or 404 "not found" on any read error incl. a directory)
    File(PathBuf),
    /// path escapes public/: 403, empty body
    Forbidden,
}

fn is_single_dot(s: &str) -> bool {
    s == "." || s.eq_ignore_ascii_case("%2e")
}

fn is_double_dot(s: &str) -> bool {
    matches!(s.to_ascii_lowercase().as_str(), ".." | ".%2e" | "%2e." | "%2e%2e")
}

/// WHATWG path percent-encode set (C0 controls, space, `"#<>?\`{}`, DEL and non-ASCII).
fn encode_segment(seg: &str) -> String {
    let mut out = String::with_capacity(seg.len());
    for b in seg.bytes() {
        if b <= 0x20 || b >= 0x7f || matches!(b, b'"' | b'#' | b'<' | b'>' | b'?' | b'`' | b'{' | b'}') {
            out.push_str(&format!("%{b:02X}"));
        } else {
            out.push(b as char);
        }
    }
    out
}

/// `new URL(target, 'http://x').pathname` for a request-target's path: `\` counts as `/`,
/// `.` / `..` segments (also `%2e` forms) are resolved, nothing is percent-decoded, and a
/// leading `//host` (scheme-relative) is dropped.
pub fn whatwg_pathname(raw: &str) -> String {
    let is_sep = |c: char| c == '/' || c == '\\';
    let mut rest = raw;
    let mut chars = rest.chars();
    if chars.next().is_some_and(is_sep) && chars.next().is_some_and(is_sep) {
        // scheme-relative: skip the authority
        let after = &rest[2..];
        rest = match after.find(is_sep) {
            Some(i) => &after[i..],
            None => "",
        };
    }
    let rest = rest.strip_prefix(is_sep).unwrap_or(rest);
    let parts: Vec<&str> = rest.split(is_sep).collect();
    let mut out: Vec<String> = Vec::new();
    let n = parts.len();
    for (i, seg) in parts.iter().enumerate() {
        let last = i + 1 == n;
        if is_double_dot(seg) {
            out.pop();
            if last {
                out.push(String::new());
            }
        } else if is_single_dot(seg) {
            if last {
                out.push(String::new());
            }
        } else {
            out.push(encode_segment(seg));
        }
    }
    format!("/{}", out.join("/"))
}

/// Pathname of a request URI (origin-form or absolute-form), as `new URL(req.url, 'http://x')`.
pub fn pathname_of(uri: &Uri) -> String {
    whatwg_pathname(uri.path())
}

/// SHARED whitelist → `<root>/lib/x.mjs`, else `<root>/public` + WHATWG-normalised pathname.
pub fn resolve_static(root: &Path, pathname: &str) -> StaticTarget {
    let rel = if pathname == "/" { "/index.html" } else { pathname };
    if super::SHARED.contains(&rel) {
        return StaticTarget::File(root.join(rel.trim_start_matches('/')));
    }
    // path.join(ROOT, 'public', path.normalize(rel).replace(/^([/\\])+/, ''))
    let base = root.join("public");
    let is_sep = |c: char| c == '/' || (cfg!(windows) && c == '\\');
    let mut stack: Vec<&str> = Vec::new();
    for seg in rel.split(is_sep) {
        match seg {
            "" | "." => {}
            ".." => {
                stack.pop();
            }
            s => stack.push(s),
        }
    }
    let mut file = base.clone();
    for s in &stack {
        file.push(s);
    }
    // path.normalize keeps a trailing slash: '/index.html/' must fail to read (ENOTDIR), as in Node
    if !stack.is_empty() && rel.ends_with(is_sep) {
        file.as_mut_os_string().push(std::path::MAIN_SEPARATOR_STR);
    }
    if !file.starts_with(&base) || file.components().count() < base.components().count() {
        return StaticTarget::Forbidden;
    }
    StaticTarget::File(file)
}

/// Empty / text response helper.
pub fn simple(status: StatusCode, body: &'static str) -> Response<Body> {
    let mut r = Response::new(Full::new(Bytes::from_static(body.as_bytes())).boxed());
    *r.status_mut() = status;
    r
}

fn with_type(status: StatusCode, ctype: &'static str, body: Bytes) -> Response<Body> {
    let mut r = Response::new(Full::new(body).boxed());
    *r.status_mut() = status;
    r.headers_mut().insert(CONTENT_TYPE, HeaderValue::from_static(ctype));
    r
}

fn header_str<B>(req: &Request<B>, name: hyper::header::HeaderName) -> Option<String> {
    req.headers().get(name).map(|v| String::from_utf8_lossy(v.as_bytes()).into_owned())
}

/// One request. `Err(DestroySocket)` = close the socket without a response (body over the limit).
pub async fn handle(
    req: Request<Incoming>,
    peer: SocketAddr,
    conn: &Conn,
    lab: LabHandle,
    opts: &HttpOpts,
) -> Result<Response<Body>, DestroySocket> {
    if !host_allowed(header_str(&req, HOST).as_deref(), opts.lan) {
        return Ok(simple(StatusCode::FORBIDDEN, "forbidden host"));
    }
    let pathname = pathname_of(req.uri());

    if req.method() == Method::POST && (pathname == "/hook" || pathname == "/statusline") {
        // Only local processes (the hook script) may post. Browsers are refused (no CORS, Origin check).
        let origin = header_str(&req, ORIGIN).is_some_and(|o| !o.is_empty());
        let json_ct =
            header_str(&req, CONTENT_TYPE).unwrap_or_default().to_ascii_lowercase().contains("application/json");
        if !is_loopback_peer(peer.ip()) || origin || !json_ct {
            return Ok(simple(StatusCode::FORBIDDEN, ""));
        }
        let read = async {
            let mut body = req.into_body();
            let mut text = String::new();
            let mut units = 0usize;
            while let Some(f) = body.frame().await {
                let Ok(f) = f else { return Err(DestroySocket) }; // aborted request: no 'end', no response
                if let Ok(d) = f.into_data() {
                    // Node: `body += chunk` (each chunk decoded on its own)
                    let s = String::from_utf8_lossy(&d);
                    units += crate::js::utf16_len(&s);
                    text.push_str(&s);
                    if units > BODY_LIMIT {
                        return Err(DestroySocket);
                    }
                }
            }
            Ok(text)
        };
        // Node's requestTimeout: a body that never completes does not hold the socket forever.
        let Ok(text) = tokio::time::timeout(REQUEST_TIMEOUT, read).await else { return Err(DestroySocket) };
        let text = text?;
        let Ok(j) = crate::js::parse_json(&text) else {
            return Ok(simple(StatusCode::BAD_REQUEST, ""));
        };
        // Node publishes before it answers: wait until the actor has applied the post, so whatever
        // the client does after the 204 (another post, a virtual-clock advance) comes after it.
        let statusline = pathname == "/statusline";
        lab.with(move |l| if statusline { l.on_statusline(j) } else { l.on_hook(j) }).await;
        return Ok(simple(StatusCode::NO_CONTENT, ""));
    }

    let req = match &opts.login {
        Some(login) => match login.guard(req, peer.ip(), &pathname, &opts.root).await? {
            Ok(req) => req,
            Err(answer) => return Ok(answer),
        },
        None => req,
    };

    if pathname == "/api/sounds" || pathname.starts_with("/sounds/") {
        return sounds_route(req, peer, conn, &opts.sounds, &pathname).await;
    }

    let all = opts.lan_all && (opts.login.is_some() || by_address(header_str(&req, HOST).as_deref()));
    if pathname == "/api/map" {
        let trusted = all || on_this_machine(peer.ip(), conn.local, header_str(&req, HOST).as_deref());
        return map_route(req, trusted, &opts.sounds, &lab).await;
    }

    if req.method() != Method::GET {
        return Ok(simple(StatusCode::METHOD_NOT_ALLOWED, ""));
    }

    if let Some((sid, aid, call)) = thoughts_path(&pathname) {
        let no = refuse(&req, peer, conn, all, sid, aid);
        return Ok(if let Some(no) = no { no } else { thoughts_route(&req, &lab, sid, aid, call).await });
    }
    if let Some((sid, id)) = job_path(&pathname) {
        let no = refuse(&req, peer, conn, all, sid, id);
        return Ok(if let Some(no) = no { no } else { job_route(&lab, sid, id).await });
    }

    // What background jobs wrote last goes to this machine only, unless --lan-output or --lan-all says otherwise.
    let output = opts.lan_output || all || on_this_machine(peer.ip(), conn.local, header_str(&req, HOST).as_deref());
    if pathname == "/stream" {
        let Some((id, mut sse)) = lab.subscribe(output).await else {
            return Ok(simple(StatusCode::SERVICE_UNAVAILABLE, ""));
        };
        let l = lab.clone();
        sse.on_drop(move || l.send(Cmd::Unsubscribe(id)));
        let mut r = Response::new(sse.boxed());
        let h = r.headers_mut();
        h.insert(CONTENT_TYPE, HeaderValue::from_static("text/event-stream"));
        h.insert(CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        h.insert(hyper::header::CONNECTION, HeaderValue::from_static("keep-alive"));
        h.insert("x-accel-buffering", HeaderValue::from_static("no"));
        return Ok(r);
    }

    if pathname == "/api/state" {
        let Some(hello) = lab.hello(output).await else {
            return Ok(simple(StatusCode::SERVICE_UNAVAILABLE, ""));
        };
        return Ok(with_type(StatusCode::OK, "application/json", Bytes::from(crate::js::stringify(&hello))));
    }

    match resolve_static(&opts.root, &pathname) {
        StaticTarget::Forbidden => Ok(simple(StatusCode::FORBIDDEN, "")),
        StaticTarget::File(file) => match tokio::fs::read(&file).await {
            Err(_) => Ok(simple(StatusCode::NOT_FOUND, "not found")),
            Ok(buf) => {
                let mut r = with_type(StatusCode::OK, mime_for(&file), Bytes::from(buf));
                r.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("no-cache"));
                Ok(r)
            }
        },
    }
}

/// Bind (127.0.0.1, or 0.0.0.0 with --lan) and serve until the lab is closed.
/// Returns once the listener is bound (the accept loop runs on a spawned task).
pub async fn serve(lab: LabHandle, opts: HttpOpts) -> std::io::Result<SocketAddr> {
    use hyper::server::conn::http1;
    use hyper_util::rt::{TokioIo, TokioTimer};
    let ip = if opts.lan { "0.0.0.0" } else { "127.0.0.1" };
    let listener = tokio::net::TcpListener::bind((ip, opts.port)).await?;
    let addr = listener.local_addr()?;
    tokio::spawn(async move {
        loop {
            let accepted = tokio::select! {
                a = listener.accept() => a,
                _ = lab.closed() => break, // server.close(): stop accepting
            };
            let (stream, peer) = match accepted {
                Ok(a) => a,
                Err(e) => {
                    // EMFILE / ENFILE leave the listener readable: retrying at once would spin the
                    // (single) worker thread. libuv parks on a reserve fd; we back off instead.
                    if !is_connection_error(&e) {
                        tokio::time::sleep(ACCEPT_BACKOFF).await;
                    }
                    continue;
                }
            };
            let lab = lab.clone();
            let opts = opts.clone();
            let local = stream.local_addr().ok().map(|a| a.ip());
            let conn = std::sync::Arc::new(Conn { local, ..Default::default() });
            tokio::spawn(async move {
                let svc = hyper::service::service_fn(move |req| {
                    let lab = lab.clone();
                    let opts = opts.clone();
                    let conn = conn.clone();
                    async move { handle(req, peer, &conn, lab, &opts).await }
                });
                // The timer turns on hyper's header read timeout, which also bounds the idle wait
                // between keep-alive requests (Node: headersTimeout 60 s, keepAliveTimeout 5 s).
                let _ = http1::Builder::new()
                    .timer(TokioTimer::new())
                    .header_read_timeout(HEADER_READ_TIMEOUT)
                    .serve_connection(TokioIo::new(stream), svc)
                    .await;
            });
        }
    });
    Ok(addr)
}

/// Error used to abort a connection with no response (Node's `req.destroy()`).
#[derive(Debug)]
pub struct DestroySocket;

impl std::fmt::Display for DestroySocket {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("request body over the limit")
    }
}

impl std::error::Error for DestroySocket {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_check() {
        for ok in ["localhost", "LOCALHOST:6767", "127.0.0.1:1", "[::1]", "[::1]:6767", "LocalHost"] {
            assert!(host_allowed(Some(ok), false), "{ok}");
        }
        for bad in
            ["evil.com", "localhost:", "localhost:x", "localhost.evil", "", "127.0.0.2", "::1", "localhost:80:80"]
        {
            assert!(!host_allowed(Some(bad), false), "{bad}");
        }
        assert!(!host_allowed(None, false));
        assert!(host_allowed(Some("evil.com"), true), "--lan skips the check");
        assert!(host_allowed(None, true));
    }

    #[test]
    fn loopback_peers() {
        assert!(is_loopback_peer("127.0.0.1".parse().unwrap()));
        assert!(is_loopback_peer("::1".parse().unwrap()));
        assert!(is_loopback_peer("::ffff:127.0.0.1".parse().unwrap()));
        assert!(!is_loopback_peer("127.0.0.2".parse().unwrap()));
        assert!(!is_loopback_peer("192.168.1.5".parse().unwrap()));
        assert!(!is_loopback_peer("::ffff:192.168.1.5".parse().unwrap()));
    }

    #[test]
    fn pathname_matches_whatwg() {
        // expected values from Node: new URL(p, 'http://x').pathname
        let cases = [
            ("/..", "/"),
            ("/../server.mjs", "/server.mjs"),
            ("/%2e%2e/server.mjs", "/server.mjs"),
            ("/%2E%2e/x", "/x"),
            ("/.%2e/x", "/x"),
            ("/a/./b/../c", "/a/c"),
            ("/a/..", "/"),
            ("/a/.", "/a/"),
            ("//evil/x", "/x"),
            ("/\\..\\x", "/x"),
            ("/a b", "/a%20b"),
            ("/lib/../lib/state.mjs", "/lib/state.mjs"),
            ("/%2e", "/"),
            ("/x/%2e%2e/", "/"),
            ("/", "/"),
            ("/%2e%2e%2fx", "/%2e%2e%2fx"),
        ];
        for (raw, want) in cases {
            assert_eq!(whatwg_pathname(raw), want, "{raw}");
        }
    }

    #[test]
    fn static_targets() {
        let root = Path::new("/r");
        assert_eq!(resolve_static(root, "/"), StaticTarget::File(root.join("public").join("index.html")));
        assert_eq!(resolve_static(root, "/lib/state.mjs"), StaticTarget::File(root.join("lib").join("state.mjs")));
        assert_eq!(
            resolve_static(root, "/lib/other.mjs"),
            StaticTarget::File(root.join("public").join("lib").join("other.mjs"))
        );
        // path.normalize of an absolute path cannot climb above it
        assert_eq!(
            resolve_static(root, "/../../etc/passwd"),
            StaticTarget::File(root.join("public").join("etc").join("passwd"))
        );
        let StaticTarget::File(f) = resolve_static(root, "/index.html/") else { panic!() };
        assert!(f.to_string_lossy().ends_with(&format!("index.html{}", std::path::MAIN_SEPARATOR)));
        #[cfg(windows)]
        assert_eq!(resolve_static(root, "/C:/x"), StaticTarget::Forbidden);
    }

    #[test]
    fn mime_table() {
        assert_eq!(mime_for(Path::new("a.html")), "text/html; charset=utf-8");
        assert_eq!(mime_for(Path::new("a.mjs")), "text/javascript; charset=utf-8");
        assert_eq!(mime_for(Path::new("a.ico")), "image/x-icon");
        assert_eq!(mime_for(Path::new("a.HTML")), "application/octet-stream");
        assert_eq!(mime_for(Path::new("a.txt")), "application/octet-stream");
        assert_eq!(mime_for(Path::new(".bashrc")), "application/octet-stream");
    }
}
