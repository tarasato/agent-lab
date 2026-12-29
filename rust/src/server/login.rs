//! The password of the page (--pwd). Port of lib/login.mjs: without it a browser gets the login page and nothing
//! else, on this machine too; the right one gives a session cookie with a random token of this server.

use super::http::{Body, DestroySocket};
use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper::body::Incoming;
use hyper::header::{HeaderValue, CACHE_CONTROL, CONTENT_TYPE, COOKIE, LOCATION, SET_COOKIE};
use hyper::{Method, Request, Response, StatusCode};
use std::collections::HashMap;
use std::net::IpAddr;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Wrong passwords per address and [`WINDOW`].
pub const TRIES: usize = 5;
pub const WINDOW: Duration = Duration::from_secs(60);
const BODY_MAX: usize = 1024;
const ADDRESSES_MAX: usize = 1000;
/// A login that never completes does not hold its socket.
const BODY_TIMEOUT: Duration = Duration::from_secs(30);

pub struct Login {
    pwd: String,
    /// `name=token`: a name of its own keeps two labs on one host apart (cookies do not know ports)
    cookie: String,
    wrong: Mutex<HashMap<IpAddr, Vec<Instant>>>,
}

impl std::fmt::Debug for Login {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Login")
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Answer {
    Ok,
    Wrong,
    Slow,
}

/// Equal, in a time that does not tell how much of it is.
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && std::hint::black_box(a.iter().zip(b).fold(0, |d, (x, y)| d | (x ^ y))) == 0
}

impl Login {
    pub fn new(pwd: String) -> Login {
        let mut random = [0u8; 20];
        getrandom::fill(&mut random).expect("random numbers for the login");
        let hex: String = random.iter().map(|x| format!("{x:02x}")).collect();
        Login { pwd, cookie: format!("agentlab_{}={}", &hex[..8], &hex[8..]), wrong: Mutex::default() }
    }

    /// What the form sent (text/plain: `pwd=…` and a line end).
    pub fn check(&self, address: IpAddr, body: &str, now: Instant) -> Answer {
        let mut wrong = self.wrong.lock().unwrap_or_else(|e| e.into_inner());
        wrong.retain(|_, times| {
            times.retain(|t| now.duration_since(*t) < WINDOW);
            !times.is_empty()
        });
        let tries = wrong.get(&address).map_or(0, Vec::len);
        if tries >= TRIES || (tries == 0 && wrong.len() >= ADDRESSES_MAX) {
            return Answer::Slow;
        }
        let pwd =
            body.strip_prefix("pwd=").map(|p| p.strip_suffix('\n').map_or(p, |p| p.strip_suffix('\r').unwrap_or(p)));
        if pwd.is_some_and(|p| same(p.as_bytes(), self.pwd.as_bytes())) {
            wrong.remove(&address);
            return Answer::Ok;
        }
        wrong.entry(address).or_default().push(now);
        Answer::Wrong
    }

    fn knows(&self, req: &Request<Incoming>) -> bool {
        let all = req.headers().get_all(COOKIE);
        all.iter().any(|v| v.as_bytes().split(|b| *b == b';').any(|c| same(c.trim_ascii(), self.cookie.as_bytes())))
    }

    /// `guard(req, …)`: gives the request back when this browser has given the password, else the answer to it.
    pub async fn guard(
        &self,
        req: Request<Incoming>,
        peer: IpAddr,
        pathname: &str,
        root: &Path,
    ) -> Result<Result<Request<Incoming>, Response<Body>>, DestroySocket> {
        if pathname == "/login" && req.method() == Method::POST {
            let read = async {
                let (mut body, mut all) = (req.into_body(), Vec::new());
                while let Some(f) = body.frame().await {
                    if let Ok(d) = f.map_err(|_| DestroySocket)?.into_data() {
                        all.extend_from_slice(&d);
                        if all.len() > BODY_MAX {
                            return Err(DestroySocket);
                        }
                    }
                }
                Ok(all)
            };
            let body = tokio::time::timeout(BODY_TIMEOUT, read).await.map_err(|_| DestroySocket)??;
            let is = self.check(peer, &String::from_utf8_lossy(&body), Instant::now());
            return Ok(Err(match is {
                Answer::Ok => {
                    let mut r = answer(StatusCode::SEE_OTHER, String::new());
                    r.headers_mut().insert(LOCATION, HeaderValue::from_static("/"));
                    let cookie = format!("{}; Path=/; HttpOnly; SameSite=Lax", self.cookie);
                    r.headers_mut().insert(SET_COOKIE, HeaderValue::try_from(cookie).expect("hex"));
                    r
                }
                Answer::Wrong => answer(StatusCode::UNAUTHORIZED, page(root, "wrong").await),
                Answer::Slow => answer(StatusCode::TOO_MANY_REQUESTS, page(root, "slow").await),
            }));
        }
        if self.knows(&req) {
            return Ok(if pathname == "/login" { Err(answer(StatusCode::NO_CONTENT, String::new())) } else { Ok(req) });
        }
        let html = if pathname == "/" && req.method() == Method::GET { page(root, "").await } else { String::new() };
        Ok(Err(answer(StatusCode::UNAUTHORIZED, html)))
    }
}

async fn page(root: &Path, state: &str) -> String {
    let html = tokio::fs::read_to_string(root.join("public").join("login.html")).await.unwrap_or_default();
    html.replacen("data-login=\"\"", &format!("data-login=\"{state}\""), 1)
}

fn answer(status: StatusCode, html: String) -> Response<Body> {
    let mut r = Response::new(Full::new(Bytes::from(html)).boxed());
    *r.status_mut() = status;
    r.headers_mut().insert(CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
    r.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    r
}
