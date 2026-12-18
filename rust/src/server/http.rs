//! HTTP routes (owner: server). Byte-for-byte contract of the request handler in server.mjs:
//! host check first, POST /hook + /statusline (loopback, no Origin, JSON content-type, 64 KiB
//! limit measured in UTF-16 units → socket destroyed), 405 for any other non-GET, /stream,
//! /api/state, SHARED lib files, then public/ static files.

use super::lab::LabHandle;
use bytes::Bytes;
use http_body_util::{combinators::BoxBody, BodyExt, Full};
use hyper::body::Incoming;
use hyper::{Request, Response, StatusCode};
use std::convert::Infallible;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};

pub type Body = BoxBody<Bytes, Infallible>;

/// Hook / statusline body limit, in UTF-16 units of the decoded body (`body.length > 64 * 1024`).
pub const BODY_LIMIT: usize = 64 * 1024;

/// Server settings the routes need.
#[derive(Clone, Debug)]
pub struct HttpOpts {
    pub root: PathBuf,
    pub lan: bool,
    pub port: u16,
}

/// MIME table (anything else: application/octet-stream).
pub fn mime_for(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("js") | Some("mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("ico") => "image/x-icon",
        _ => "application/octet-stream",
    }
}

/// `hostAllowed(req)`: strip a trailing `:\d+`, lowercase; localhost / 127.0.0.1 / [::1] (always true with --lan).
pub fn host_allowed(host: Option<&str>, lan: bool) -> bool {
    let _ = host;
    lan
}

/// Peer is 127.0.0.1, ::1 or ::ffff:127.0.0.1.
pub fn is_loopback_peer(ip: IpAddr) -> bool {
    let _ = ip;
    false
}

/// Where a GET path resolves (`/` → `/index.html`; query already stripped; no percent-decoding).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StaticTarget {
    /// read this file (200, or 404 "not found" on any read error incl. a directory)
    File(PathBuf),
    /// path escapes public/: 403, empty body
    Forbidden,
}

/// SHARED whitelist → `<root>/lib/x.mjs`, else `<root>/public` + WHATWG-normalised pathname.
pub fn resolve_static(root: &Path, pathname: &str) -> StaticTarget {
    let _ = pathname;
    StaticTarget::File(root.join("public").join("index.html"))
}

/// Empty / text response helper.
pub fn simple(status: StatusCode, body: &'static str) -> Response<Body> {
    let mut r = Response::new(Full::new(Bytes::from_static(body.as_bytes())).boxed());
    *r.status_mut() = status;
    r
}

/// One request. `Err(DestroySocket)` = close the socket without a response (body over the limit).
pub async fn handle(
    req: Request<Incoming>,
    peer: SocketAddr,
    lab: LabHandle,
    opts: &HttpOpts,
) -> Result<Response<Body>, DestroySocket> {
    let _ = (req, peer, lab, opts);
    Ok(simple(StatusCode::NOT_FOUND, "not found"))
}

/// Bind (127.0.0.1, or 0.0.0.0 with --lan) and serve until the task is dropped.
/// Returns once the listener is bound (the accept loop runs on a spawned task).
pub async fn serve(lab: LabHandle, opts: HttpOpts) -> std::io::Result<SocketAddr> {
    use hyper::server::conn::http1;
    use hyper_util::rt::TokioIo;
    let ip = if opts.lan { "0.0.0.0" } else { "127.0.0.1" };
    let listener = tokio::net::TcpListener::bind((ip, opts.port)).await?;
    let addr = listener.local_addr()?;
    tokio::spawn(async move {
        loop {
            let Ok((stream, peer)) = listener.accept().await else { continue };
            let lab = lab.clone();
            let opts = opts.clone();
            tokio::spawn(async move {
                let svc = hyper::service::service_fn(move |req| {
                    let lab = lab.clone();
                    let opts = opts.clone();
                    async move { handle(req, peer, lab, &opts).await }
                });
                let _ = http1::Builder::new().serve_connection(TokioIo::new(stream), svc).await;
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
