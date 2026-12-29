//! --pwd: the login page and nothing else until a browser gave the password. Twin of test/login.test.mjs.

#[path = "server_util.rs"]
mod util;

use agent_lab::server::http::HttpOpts;
use agent_lab::server::login::{Answer, Login, TRIES, WINDOW};
use std::sync::Arc;
use std::time::Instant;
use util::*;

#[tokio::test]
async fn nothing_but_the_login_page_before_the_password() {
    let tmp = TempDir::new("login");
    let o = opts(tmp.path());
    let http =
        HttpOpts { lan: true, lan_all: true, login: Some(Arc::new(Login::new("open ก=1".into()))), ..http_opts(&o) };
    let s = serve(o, http, T0, |_| {}).await;
    let a = s.addr;
    let first = get(a, "/").await;
    assert_eq!(first.status, 401);
    assert!(first.text().contains("data-login=\"\"") && first.text().contains("type=\"password\""));
    for url in
        ["/stream", "/api/state", "/api/sounds", "/app.js", "/index.html", "/lib/state.mjs", "/api/job/a/b", "/login"]
    {
        let r = get(a, url).await;
        assert_eq!((r.status, r.text().as_str()), (401, ""), "{url}");
    }
    assert_eq!(request(a, "PUT", "/sounds/a/b.mp3", Some("localhost"), &[], b"x").await.unwrap().status, 401);
    assert_eq!(post_json(a, "/hook", &serde_json::json!({ "events": [] })).await, 204, "hooks as before");
    let login = |pwd: &str| {
        let body = format!("pwd={pwd}\r\n");
        async move { request(a, "POST", "/login", Some("localhost"), &[], body.as_bytes()).await }
    };
    let no = login("open").await.unwrap();
    assert!(no.status == 401 && no.header("set-cookie").is_none() && no.text().contains("data-login=\"wrong\""));
    let yes = login("open ก=1").await.unwrap();
    assert_eq!((yes.status, yes.header("location")), (303, Some("/")));
    let set = yes.header("set-cookie").unwrap().to_string();
    assert!(set.starts_with("agentlab_") && set.ends_with("; Path=/; HttpOnly; SameSite=Lax"), "{set}");
    let cookie = format!("x=1; {}", set.split(';').next().unwrap());
    let with = |url: &'static str, host: &'static str, cookie: String| async move {
        request(a, "GET", url, Some(host), &[("Cookie", &cookie)], b"").await.unwrap().status
    };
    for (url, code) in [("/", 200), ("/api/state", 200), ("/app.js", 200), ("/login", 204)] {
        assert_eq!(with(url, "localhost", cookie.clone()).await, code, "{url}");
    }
    assert_eq!(with("/api/job/a/b", "lab.example", cookie.clone()).await, 404, "with --lan-all, by a name too");
    assert_eq!(with("/", "localhost", cookie[..cookie.len() - 1].into()).await, 401);
    assert!(login(&"x".repeat(2000)).await.is_none(), "too long: no answer");
    s.h.close().await;
}

#[test]
fn five_wrong_passwords_in_a_minute_then_that_address_waits() {
    let (l, other) = (Login::new("right".into()), Login::new("right".into()));
    let (a, b) = ("192.168.7.20".parse().unwrap(), "192.168.7.21".parse().unwrap());
    let now = Instant::now();
    for i in 0..TRIES {
        assert_eq!(l.check(a, if i > 0 { "pwd=wrong\r\n" } else { "right" }, now), Answer::Wrong);
    }
    assert_eq!((l.check(a, "pwd=right\r\n", now), l.check(b, "pwd=right\r\n", now)), (Answer::Slow, Answer::Ok));
    assert_eq!(l.check(a, "pwd=right\n", now + WINDOW), Answer::Ok);
    assert_eq!(format!("{l:?}{other:?}"), "LoginLogin", "never in a log");
}
