//! Secret masking (owner: model). Port of lib/redact.mjs.

use crate::js::{js_regex, js_string, utf16_len, utf16_prefix};
use regex::Regex;
use serde_json::Value;
use std::sync::LazyLock;

/// Replacement text for a masked secret.
pub const MASK: &str = "***";

/// PATTERNS of lib/redact.mjs, as JS sources (flags, replacement in Rust `${n}` syntax).
const PATTERN_SRC: &[(&str, &str, &str)] = &[
    // PEM private keys
    (r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)", "g", MASK),
    // key=value / key: value style secrets
    (
        r#"\b([\w.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|auth|credential|private[_-]?key)[\w.-]*)(\s*[=:]\s*)(?:(?:Bearer|Basic|Token)\s+)?("[^"]*"|'[^']*'|[^\s&,;"']+)"#,
        "gi",
        "${1}${2}***",
    ),
    // Authorization headers
    (r"\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{6,}", "gi", "${1} ***"),
    // credentials inside URLs  scheme://user:pass@host
    (r"([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@", "gi", "${1}***@"),
    // JWTs (eyJ...)
    (r"\beyJ[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]+){0,2}", "g", MASK),
    // OpenAI / Anthropic style keys
    (r"\bsk-[A-Za-z0-9_-]{6,}", "g", MASK),
    // Supabase keys / tokens
    (r"\bsb[pa]?_[A-Za-z0-9_]{6,}", "g", MASK),
    // GitHub tokens
    (r"\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{10,}", "g", MASK),
    (r"\bgithub_pat_[A-Za-z0-9_]{10,}", "g", MASK),
    // Slack, AWS, Google
    (r"\bxox[abposr]-[A-Za-z0-9-]{6,}", "g", MASK),
    (r"\bAKIA[0-9A-Z]{12,}", "g", MASK),
    (r"\bAIza[0-9A-Za-z_-]{20,}", "g", MASK),
    // Telegram bot tokens 123456:ABC...
    (r"\b\d{6,}:[A-Za-z0-9_-]{25,}", "g", MASK),
    // long opaque strings (hex / base64-ish) that look like keys
    (r"\b[A-Fa-f0-9]{32,}\b", "g", MASK),
    (r"[A-Za-z0-9+/_-]{40,}={0,2}", "g", MASK),
];

static PATTERNS: LazyLock<Vec<(Regex, &'static str)>> =
    LazyLock::new(|| PATTERN_SRC.iter().map(|(re, fl, rep)| (js_regex(re, fl), *rep)).collect());

static WS_RUN: LazyLock<Regex> = LazyLock::new(|| js_regex(r"\s+", "g"));

/// `redact(input)`: `String(input ?? '')` with every PATTERNS match replaced.
pub fn redact(input: &str) -> String {
    let mut s = input.to_string();
    for (re, rep) in PATTERNS.iter() {
        if let std::borrow::Cow::Owned(o) = re.replace_all(&s, *rep) {
            s = o;
        }
    }
    s
}

/// `String(v ?? '')` (undefined/null → "").
fn js_text(input: Option<&Value>) -> String {
    match input {
        None | Some(Value::Null) => String::new(),
        Some(v) => js_string(v),
    }
}

/// `redact` for any JSON value (`String(v)` coercion first, undefined/null → "").
pub fn redact_value(input: Option<&Value>) -> String {
    redact(&js_text(input))
}

/// Room for the whole name of an agent (the longest real ones have about 50 letters).
pub const NAME_MAX: usize = 64;

/// `short(input, max = 40)`: redact, collapse whitespace, trim, cut by UTF-16 length with '…'.
/// Accepted divergence: the cut never splits a surrogate pair (it stops before it).
pub fn short(input: &str, max: usize) -> String {
    let r = redact(input);
    let collapsed = WS_RUN.replace_all(&r, " ");
    // every JS whitespace run is now a single ' ', so String.prototype.trim() = trim ' '
    let s = collapsed.trim_matches(' ');
    if utf16_len(s) > max {
        let mut out = utf16_prefix(s, max.saturating_sub(1).max(1)).to_string();
        out.push('…');
        out
    } else {
        s.to_string()
    }
}

/// `short` for any JSON value.
pub fn short_value(input: Option<&Value>, max: usize) -> String {
    short(&js_text(input), max)
}

/// `looksSecret(input)`.
pub fn looks_secret(input: &str) -> bool {
    redact(input) != input
}

// ---------------------------------------------------------------------------------------------
// redactText (long free text: the thought log)

/// `SECRET_VAL` of lib/redact.mjs.
const SECRET_VAL: &str = r#"("[^"]*"|'[^']*'|[^\s&,;"'`]+)"#;

/// TEXT_PATTERNS of lib/redact.mjs except the last one (the opaque-token rule uses lookahead,
/// see [`mask_opaque_values`]).
static TEXT_PATTERNS: LazyLock<Vec<(Regex, &'static str)>> = LazyLock::new(|| {
    let env_upper = format!(
        r"\b((?:[A-Z][A-Z0-9_]*)?(?:KEY|KEYS|SALT|SIG|SIGNATURE|PASS|PASSWORD|PASSPHRASE|PIN|SECRET|TOKEN|DSN))\b(\s*[=:]\s*){SECRET_VAL}"
    );
    let env_lower = format!(
        r"\b([a-z0-9]+(?:_[a-z0-9]+)*_(?:key|keys|salt|sig|signature|pass|pin|secret|token|dsn))\b(\s*[=:]\s*){SECRET_VAL}"
    );
    let secret_key = r"[\w.-]*(?:password|passwd|pwd|passphrase|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential|authorization|_key|_salt|_dsn)[\w.-]*";
    let json = format!(r#"("{secret_key}"\s*:\s*)"(?:[^"\\]|\\.)*""#);
    let json_in_text = format!(r#"(\\+"{secret_key}\\+"\s*:\s*\\+")[^"]*"#);
    vec![
        // JSON, as such and inside a string: "password": "…"
        (js_regex(&json, "gi"), "${1}\"***\""),
        (js_regex(&json_in_text, "gi"), "${1}***"),
        // env-style names ending in KEY / SALT / SIG / PASS / PIN … (HKDF_SALT=, DELETE_SIG_KEY=, ORG_KEY: …)
        (js_regex(&env_upper, "g"), "${1}${2}***"),
        (js_regex(&env_lower, "gi"), "${1}${2}***"),
        // credentials as CLI arguments: curl -u / --user user:pass, sshpass -p X, mysql -pX, --password X
        (js_regex(r#"((?:^|\s)(?:-u|--user)(?:\s+|=))("?)([^\s:"]+):([^\s"]+)"#, "g"), "${1}${2}${3}:***"),
        (js_regex(r"(\bsshpass\s+-p\s*)(\S+)", "g"), "${1}***"),
        (js_regex(r"(\b(?:mysql|mysqldump|mysqladmin|mariadb|mariadb-dump)\b[^\n|;&]*?\s-p)(\S+)", "g"), "${1}***"),
        (
            js_regex(
                r#"((?:^|\s)--(?:password|passwd|pwd|pass|passphrase|secret|token|api-key|key)(?:=|\s+))("[^"]*"|'[^']*'|\S+)"#,
                "gi",
            ),
            "${1}***",
        ),
        // vendor keys like sk_live_… / pk_test_… / skey_test_…
        (js_regex(r"\b[a-z]{2,8}_(?:test|live|prod)_[A-Za-z0-9]{8,}", "g"), MASK),
    ]
});

/// Head of the opaque-token rule: `[=:]\s*["']?` (greedy, as the JS backtracker tries it first).
static OPAQUE_HEAD: LazyLock<Regex> = LazyLock::new(|| js_regex(r#"[=:]\s*["']?"#, "g"));

fn opaque_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'_' | b'.' | b'-')
}

/// `s.replace(/([=:]\s*["']?)(?!\/\/)(?=[A-Za-z0-9+/_.-]*[A-Za-z])(?=[A-Za-z0-9+/_.-]*\d)[A-Za-z0-9+/_.-]{20,}={0,2}/g, '$1***')`
/// without lookahead. At a `=` / `:` the head takes all whitespace and an optional quote; every
/// shorter head the backtracker could fall back to is followed by whitespace or the quote, which
/// cannot start the token, so this one head decides the match. The token is then the whole run of
/// token chars there (greedy, and the lookaheads only look inside that run) plus up to two `=`.
fn mask_opaque_values(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = String::with_capacity(s.len());
    let mut copied = 0; // bytes of `s` already in `out`
    let mut from = 0; // where the next match attempt starts
    while let Some(m) = OPAQUE_HEAD.find_at(s, from) {
        let q = m.end();
        let mut r = q;
        while r < b.len() && opaque_char(b[r]) {
            r += 1;
        }
        let run = &b[q..r];
        let ok = run.len() >= 20
            && !run.starts_with(b"//")
            && run.iter().any(u8::is_ascii_alphabetic)
            && run.iter().any(u8::is_ascii_digit);
        if !ok {
            from = m.start() + 1; // the head is one ASCII byte: always a char boundary
            continue;
        }
        let mut end = r;
        while end < b.len() && end - r < 2 && b[end] == b'=' {
            end += 1;
        }
        out.push_str(&s[copied..q]);
        out.push_str(MASK);
        copied = end;
        from = end;
    }
    out.push_str(&s[copied..]);
    out
}

/// `redactText(input)`: [`redact`] plus the rules for long free text (env-style names, CLI
/// credentials, vendor keys, opaque values after `=` / `:`).
pub fn redact_text(input: &str) -> String {
    let mut s = redact(input);
    for (re, rep) in TEXT_PATTERNS.iter() {
        if let std::borrow::Cow::Owned(o) = re.replace_all(&s, *rep) {
            s = o;
        }
    }
    mask_opaque_values(&s)
}

/// Room for a line that a program wrote.
pub const LINE_MAX: usize = 120;

/// `shortLine(input)`: one line of free text, masked as such and cut.
pub fn short_line(input: &str) -> String {
    short(&redact_text(input), LINE_MAX)
}

#[cfg(test)]
mod redact_text_tests {
    use super::*;

    #[test]
    fn redact_text_opaque_values() {
        let mixed = "abcDEF123ghiJKL456mnoPQR789";
        assert_eq!(redact_text(&format!("value={mixed}")), "value=***");
        assert_eq!(redact_text(&format!("v: \"{mixed}==\" end")), "v: \"***\" end");
        assert_eq!(redact_text(&format!("x=={mixed}")), "x==***");
        // no digit / no letter / too short / a URL: kept
        for s in
            ["v=abcdefghijklmnopqrstuvwxyz", "v=12345678901234567890123", "v=abc123", "url=https://example.com/a/b"]
        {
            assert_eq!(redact_text(s), s);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake() -> Vec<(&'static str, String)> {
        vec![
            ("openai", format!("sk-{}", "A".repeat(30))),
            ("anthropic", format!("sk-ant-api03-{}", "b".repeat(40))),
            ("jwt", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl".to_string()),
            ("supabase", format!("sb_secret_{}", "x".repeat(24))),
            ("supabasePat", format!("sbp_{}", "1".repeat(40))),
            ("github", format!("ghp_{}", "Z".repeat(36))),
            ("githubPat", format!("github_pat_{}", "9".repeat(30))),
            ("aws", format!("AKIA{}", "Q".repeat(16))),
            ("google", format!("AIza{}", "k".repeat(35))),
            ("slack", format!("xoxb-{}", "1".repeat(20))),
        ]
    }

    #[test]
    fn known_token_formats_are_masked() {
        for (name, secret) in fake() {
            let out = redact(&format!("value {secret} end"));
            assert!(!out.contains(&secret), "{name} leaked: {out}");
            assert!(out.contains("***"));
        }
    }

    #[test]
    fn key_value_and_headers_are_masked() {
        assert_eq!(redact("password=hunter2"), "password=***");
        assert_eq!(redact("API_KEY: abc123"), "API_KEY: ***");
        assert_eq!(redact(r#"curl -H "Authorization: Bearer abcdef123456""#), r#"curl -H "Authorization: ***""#);
        assert_eq!(redact("postgres://user:pa55@db.example.com/x"), "postgres://***@db.example.com/x");
        assert_eq!(redact(r#"token="quoted value""#), "token=***");
    }

    #[test]
    fn private_keys_and_long_opaque_strings_are_masked() {
        assert_eq!(redact("-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----"), "***");
        assert_eq!(redact(&format!("hash {}", "a1".repeat(20))), "hash ***");
    }

    #[test]
    fn ordinary_text_is_untouched() {
        for s in ["README.md", "npm test", "git push", "src/app/page.tsx", "Map the API routes", "ส่องกล้อง README"]
        {
            assert_eq!(redact(s), s);
            assert!(!looks_secret(s));
        }
    }

    #[test]
    fn short_redacts_collapses_and_truncates() {
        assert_eq!(short("a   b\n c", 40), "a b c");
        assert_eq!(short(&"x".repeat(10), 5), "xxxx…");
        assert!(!short(&format!("see ghp_{}", "Z".repeat(36)), 80).contains("ghp_"));
        assert_eq!(short_value(Some(&Value::Null), 40), "");
        assert_eq!(short_value(None, 40), "");
        assert_eq!(short_value(Some(&serde_json::json!(12)), 40), "12");
        // max 1 keeps one char
        assert_eq!(short("abc", 1), "a…");
        // never splits a surrogate pair
        assert_eq!(short("a😀bcd", 3), "a…");
        assert_eq!(redact_value(Some(&serde_json::json!(true))), "true");
    }
}
