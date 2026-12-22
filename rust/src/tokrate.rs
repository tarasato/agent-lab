//! Tokens per second of the latest finished reply (owner: files). Port of lib/tokrate.mjs; the
//! definition is documented there. Read-only; only numbers leave this module.

use crate::js::{date_parse, js_round};
use crate::workflow::{field, num_value, read_tail_text};
use indexmap::IndexMap;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub const RATE_MIN_TOKENS: f64 = 50.0;
pub const RATE_MIN_MS: f64 = 1000.0;
/// Bytes read from the end of a transcript; the second size only when the first has no usable reply.
pub const RATE_TAILS: [u64; 2] = [256 * 1024, 2 * 1024 * 1024];
const RATE_CACHE_MAX: usize = 500;

/// `{tps, at}`
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rate {
    pub tps: f64,
    /// when the reply ended, ms
    pub at: f64,
}

impl Rate {
    pub fn value(&self) -> Value {
        json!({ "tps": num_value(self.tps), "at": num_value(self.at) })
    }
}

struct Reply {
    id: String,
    start: Option<f64>,
    end: f64,
}

/// `createRateMeter({main, cut})`: feed records in file order.
pub struct RateMeter {
    main: bool,
    cut: bool,
    asked: Option<f64>,
    request: Option<f64>,
    cur: Option<Reply>,
}

impl RateMeter {
    pub fn new(main: bool, cut: bool) -> Self {
        Self { main, cut, asked: None, request: None, cur: None }
    }

    /// The rate when this record completes a measurable reply.
    pub fn push(&mut self, j: &Value) -> Option<Rate> {
        if self.main && field(j, "isSidechain") == Some(&Value::Bool(true)) {
            return None;
        }
        let ts = date_parse(field(j, "timestamp")?.as_str()?);
        if !ts.is_finite() {
            return None;
        }
        match field(j, "type").and_then(Value::as_str)? {
            "api-request" => {
                self.request = Some(ts);
                return None;
            }
            "user" => {
                self.asked = Some(ts);
                return None;
            }
            "assistant" => {}
            _ => return None,
        }
        let m = field(j, "message")?;
        let id = field(m, "id")?.as_str().filter(|s| !s.is_empty())?;
        if field(m, "model").and_then(Value::as_str) == Some("<synthetic>")
            || field(j, "isApiErrorMessage") == Some(&Value::Bool(true))
        {
            return None;
        }
        match &mut self.cur {
            Some(c) if c.id == id => c.end = c.end.max(ts),
            _ => {
                if let Some(c) = &self.cur {
                    self.asked = Some(self.asked.map_or(c.end, |a| a.max(c.end)));
                }
                // a request older than the last user record belongs to an earlier reply; one newer than the reply was written late
                let request = self.request.filter(|r| *r <= ts && self.asked.is_none_or(|a| *r >= a));
                let mut start = request.or(self.asked);
                if self.cut && self.cur.is_none() && start != self.request {
                    start = None;
                }
                self.cur = Some(Reply { id: id.into(), start, end: ts });
            }
        }
        // stop_reason is only there once the reply is finished
        field(m, "stop_reason")?.as_str().filter(|s| !s.is_empty())?;
        let c = self.cur.as_ref()?;
        let out = field(field(m, "usage")?, "output_tokens").filter(|v| v.is_number())?.as_f64()?;
        let ms = c.end - c.start?;
        (out >= RATE_MIN_TOKENS && ms >= RATE_MIN_MS)
            .then(|| Rate { tps: js_round((out * 10000.0) / ms) / 10.0, at: c.end })
    }
}

/// `rateOf(records, {main, cut})`: the last rate the records give.
pub fn rate_of<'a>(records: impl IntoIterator<Item = &'a Value>, main: bool, cut: bool) -> Option<Rate> {
    let mut meter = RateMeter::new(main, cut);
    records.into_iter().fold(None, |last, j| meter.push(j).or(last))
}

/// Bookkeeping records start with their type: skipped without parsing.
fn other(line: &str) -> bool {
    line.strip_prefix("{\"type\":\"")
        .is_some_and(|t| !["api-request\"", "user\"", "assistant\""].iter().any(|k| t.starts_with(k)))
}

/// `latestRate(file, {main, tails})`: `main` = false for a sub-agent's file.
pub fn latest_rate(file: &Path, main: bool, tails: &[u64]) -> Option<Rate> {
    for bytes in tails {
        let (text, start, _) = read_tail_text(file, *bytes)?;
        let mut meter = RateMeter::new(main, start > 0);
        let mut last = None;
        for line in text.split('\n').skip(usize::from(start > 0)).filter(|l| !other(l)) {
            if let Ok(j) = crate::js::parse_json(line) {
                last = meter.push(&j).or(last);
            }
        }
        if last.is_some() || start == 0 {
            return last;
        }
    }
    None
}

/// `RateCache`: latest_rate per file, read again only when the file changed.
#[derive(Default)]
pub struct RateCache {
    /// file → (size, `at` of its rate)
    seen: IndexMap<PathBuf, (u64, f64)>,
}

impl RateCache {
    /// The rate when it is new since the last call for this file.
    pub fn fresh(&mut self, file: &Path, main: bool) -> Option<Rate> {
        let size = std::fs::metadata(file).ok()?.len();
        let was = self.seen.get(file).copied();
        if was.is_some_and(|(s, _)| s == size) {
            return None;
        }
        let r = latest_rate(file, main, &RATE_TAILS);
        let was_at = was.map(|(_, at)| at);
        self.seen.shift_remove(file);
        self.seen.insert(file.to_path_buf(), (size, r.map(|r| r.at).or(was_at).unwrap_or(0.0)));
        if self.seen.len() > RATE_CACHE_MAX {
            self.seen.shift_remove_index(0);
        }
        r.filter(|r| was_at != Some(r.at))
    }
}
