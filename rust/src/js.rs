//! JS-compat primitives (owner: core). Everything that must behave exactly like V8 lives here.
//!
//! - [`JsMap`]: object with JS key order (canonical array-index keys first, ascending, then insertion order).
//! - [`js_number`] / [`stringify`]: `Number.prototype.toString` / `JSON.stringify` output.
//! - [`truthy`], [`js_string`], [`is_finite`], UTF-16 helpers, [`js_round`], [`date_parse`].
//! - [`js_regex`]: JS-semantics regex builder (ASCII `\w \d \b`, JS `\s`, ASCII-only `/i`).

use indexmap::IndexMap;
use serde::de::{Deserialize, Deserializer, MapAccess, Visitor};
use serde::ser::{Serialize, SerializeMap, Serializer};
use serde_json::Value;
use std::fmt;
use std::marker::PhantomData;

// ---------------------------------------------------------------------------------------------
// JsMap

/// Is `k` a canonical array index ("0", "1", … up to 2^32-2, no leading zeros)? JS iterates those first.
pub fn is_array_index(k: &str) -> bool {
    if k.is_empty() || k.len() > 10 || !k.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    if k.len() > 1 && k.starts_with('0') {
        return false;
    }
    k.parse::<u64>().map(|n| n < u32::MAX as u64).unwrap_or(false)
}

/// A JS object keyed by user data (sessions, agents, spawns, tools).
/// Storage keeps insertion order; iteration yields index-like keys first (ascending), as V8 does.
#[derive(Clone, Debug, PartialEq)]
pub struct JsMap<V> {
    inner: IndexMap<String, V>,
}

impl<V> Default for JsMap<V> {
    fn default() -> Self {
        Self { inner: IndexMap::new() }
    }
}

impl<V> JsMap<V> {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn len(&self) -> usize {
        self.inner.len()
    }
    pub fn is_empty(&self) -> bool {
        self.inner.is_empty()
    }
    pub fn contains_key(&self, k: &str) -> bool {
        self.inner.contains_key(k)
    }
    pub fn get(&self, k: &str) -> Option<&V> {
        self.inner.get(k)
    }
    pub fn get_mut(&mut self, k: &str) -> Option<&mut V> {
        self.inner.get_mut(k)
    }
    /// `obj[k] = v`: an existing key keeps its position.
    pub fn insert(&mut self, k: impl Into<String>, v: V) -> Option<V> {
        self.inner.insert(k.into(), v)
    }
    /// `delete obj[k]` (order of the rest preserved).
    pub fn remove(&mut self, k: &str) -> Option<V> {
        self.inner.shift_remove(k)
    }
    /// `Object.keys(obj)` order.
    pub fn keys(&self) -> Vec<&str> {
        self.order().into_iter().map(|i| self.inner.get_index(i).unwrap().0.as_str()).collect()
    }
    /// `Object.entries(obj)` order.
    pub fn iter(&self) -> impl Iterator<Item = (&String, &V)> {
        self.order().into_iter().map(move |i| self.inner.get_index(i).unwrap())
    }
    /// `Object.values(obj)` order.
    pub fn values(&self) -> impl Iterator<Item = &V> {
        self.iter().map(|(_, v)| v)
    }
    /// Mutable access in JS order.
    pub fn values_mut(&mut self) -> impl Iterator<Item = &mut V> {
        let order = self.order();
        let mut slots: Vec<Option<&mut V>> = self.inner.values_mut().map(Some).collect();
        order.into_iter().map(move |i| slots[i].take().unwrap()).collect::<Vec<_>>().into_iter()
    }
    pub fn retain(&mut self, mut f: impl FnMut(&str, &mut V) -> bool) {
        self.inner.retain(|k, v| f(k, v));
    }
    fn order(&self) -> Vec<usize> {
        let mut idx: Vec<(u64, usize)> = Vec::new();
        let mut rest: Vec<usize> = Vec::new();
        for (i, k) in self.inner.keys().enumerate() {
            if is_array_index(k) {
                idx.push((k.parse().unwrap(), i));
            } else {
                rest.push(i);
            }
        }
        idx.sort_unstable();
        idx.into_iter().map(|(_, i)| i).chain(rest).collect()
    }
}

impl<V: Serialize> Serialize for JsMap<V> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut m = s.serialize_map(Some(self.len()))?;
        for (k, v) in self.iter() {
            m.serialize_entry(k, v)?;
        }
        m.end()
    }
}

impl<'de, V: Deserialize<'de>> Deserialize<'de> for JsMap<V> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V2<V>(PhantomData<V>);
        impl<'de, V: Deserialize<'de>> Visitor<'de> for V2<V> {
            type Value = JsMap<V>;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("an object")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<JsMap<V>, A::Error> {
                let mut out = JsMap::new();
                while let Some((k, v)) = a.next_entry::<String, V>()? {
                    out.insert(k, v); // duplicate key: last wins, first position kept (as JSON.parse)
                }
                Ok(out)
            }
        }
        d.deserialize_map(V2(PhantomData))
    }
}

// ---------------------------------------------------------------------------------------------
// Numbers

/// `Number.prototype.toString()` (radix 10). NaN/±Infinity give "NaN"/"Infinity"/"-Infinity".
pub fn js_number(x: f64) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    if x == 0.0 {
        return "0".into(); // -0 prints as 0
    }
    let neg = x < 0.0;
    // Shortest round-trip digits from Rust's `{:e}`: "d.ddddde±n"
    let e = format!("{:e}", x.abs());
    let (mant, exp) = e.split_once('e').unwrap();
    let digits: String = mant.chars().filter(|c| *c != '.').collect();
    let k = digits.len() as i32;
    let n = exp.parse::<i32>().unwrap() + 1; // decimal point position (ECMA-262 Number::toString)
    let mut s = String::new();
    if neg {
        s.push('-');
    }
    if k <= n && n <= 21 {
        s.push_str(&digits);
        s.extend(std::iter::repeat_n('0', (n - k) as usize));
    } else if 0 < n && n <= 21 {
        s.push_str(&digits[..n as usize]);
        s.push('.');
        s.push_str(&digits[n as usize..]);
    } else if -6 < n && n <= 0 {
        s.push_str("0.");
        s.extend(std::iter::repeat_n('0', (-n) as usize));
        s.push_str(&digits);
    } else {
        let e = n - 1;
        s.push_str(&digits[..1]);
        if k > 1 {
            s.push('.');
            s.push_str(&digits[1..]);
        }
        s.push('e');
        s.push(if e >= 0 { '+' } else { '-' });
        s.push_str(&e.abs().to_string());
    }
    s
}

/// Number as `JSON.stringify` writes it (non-finite → null).
pub fn json_number(x: f64) -> String {
    if x.is_finite() {
        js_number(x)
    } else {
        "null".into()
    }
}

/// Newtype that serialises an f64 the JS way when written through [`stringify`].
/// (Plain serde_json would write `1.0`; always emit wire JSON with [`stringify`].)
#[derive(Clone, Copy, Debug, Default, PartialEq, PartialOrd)]
pub struct JsNum(pub f64);

impl Serialize for JsNum {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let x = self.0;
        if !x.is_finite() {
            s.serialize_unit()
        } else if x.fract() == 0.0 && x.abs() < 9.007_199_254_740_992e15 {
            s.serialize_i64(x as i64)
        } else {
            s.serialize_f64(x)
        }
    }
}

impl<'de> Deserialize<'de> for JsNum {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let v = Value::deserialize(d)?;
        Ok(JsNum(v.as_f64().unwrap_or(f64::NAN)))
    }
}

/// `Math.round(x)`: nearest integer, ties toward +Infinity; -0.5 ≤ x < 0 gives -0 (as V8).
/// Computed as floor + compare, so 0.49999999999999994 rounds to 0 (not `floor(x + 0.5)` = 1).
pub fn js_round(x: f64) -> f64 {
    if !x.is_finite() || x == 0.0 {
        return x;
    }
    if (-0.5..0.0).contains(&x) {
        return -0.0;
    }
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

/// `Number.isFinite(v)`: true only for real finite numbers (never strings).
pub fn is_finite(v: &Value) -> bool {
    v.as_f64().is_some_and(f64::is_finite)
}

/// Value as f64 if it is a JSON number.
pub fn num(v: &Value) -> Option<f64> {
    v.as_f64()
}

// ---------------------------------------------------------------------------------------------
// Coercion

/// JS truthiness of a JSON value (undefined = `None`).
pub fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|x| x != 0.0 && !x.is_nan()),
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Array(_)) | Some(Value::Object(_)) => true,
    }
}

/// `String(v)`: numbers per [`js_number`], arrays joined with ',', objects "[object Object]".
pub fn js_string(v: &Value) -> String {
    match v {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => js_number(n.as_f64().unwrap_or(f64::NAN)),
        Value::String(s) => s.clone(),
        Value::Array(a) => {
            a.iter().map(|x| if x.is_null() { String::new() } else { js_string(x) }).collect::<Vec<_>>().join(",")
        }
        Value::Object(_) => "[object Object]".into(),
    }
}

// ---------------------------------------------------------------------------------------------
// UTF-16

/// `s.length`.
pub fn utf16_len(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

/// `s.slice(0, n)` by UTF-16 units. Accepted divergence: never splits a surrogate pair (stops before it).
pub fn utf16_prefix(s: &str, n: usize) -> &str {
    let mut units = 0;
    for (i, c) in s.char_indices() {
        let w = c.len_utf16();
        if units + w > n {
            return &s[..i];
        }
        units += w;
    }
    s
}

// ---------------------------------------------------------------------------------------------
// fs.Stats times

/// `st.mtimeMs` = sec*1e3 + nsec/1e6 (fractional, as Node).
pub fn mtime_ms(m: &std::fs::Metadata) -> f64 {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        m.mtime() as f64 * 1e3 + m.mtime_nsec() as f64 / 1e6
    }
    #[cfg(not(unix))]
    {
        sys_time_ms(m.modified().ok())
    }
}

/// `st.birthtimeMs` (0 when the platform / filesystem has none, so `birthtimeMs || mtimeMs` works).
pub fn birthtime_ms(m: &std::fs::Metadata) -> f64 {
    sys_time_ms(m.created().ok())
}

fn sys_time_ms(t: Option<std::time::SystemTime>) -> f64 {
    t.and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as f64 * 1e3 + d.subsec_nanos() as f64 / 1e6)
        .unwrap_or(0.0)
}

// ---------------------------------------------------------------------------------------------
// Date.parse

/// Largest |time value| a JS Date holds (TimeClip).
const MAX_TIME_MS: f64 = 8.64e15;

/// Days from 1970-01-01 to `y-m-01` (proleptic Gregorian, `m` 1-based). ECMA-262 MakeDay.
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Local wall time → epoch ms through libc mktime, resolved the way V8 does: an ambiguous wall time
/// (the repeated hour when DST ends) takes the earlier instant (the DST reading), a skipped one
/// (the gap when DST starts) is read with the offset in force before the gap.
#[cfg(unix)]
fn local_to_utc_ms(y: i64, mo: i64, d: i64, h: i64, mi: i64, s: i64, ms: f64) -> f64 {
    let Ok(year) = libc::c_int::try_from(y - 1900) else { return f64::NAN };
    let tm_for = |isdst: libc::c_int| {
        // SAFETY: tm is a plain C struct; all-zero is a valid value.
        let mut tm: libc::tm = unsafe { std::mem::zeroed() };
        tm.tm_year = year;
        tm.tm_mon = (mo - 1) as libc::c_int;
        tm.tm_mday = d as libc::c_int;
        tm.tm_hour = h as libc::c_int;
        tm.tm_min = mi as libc::c_int;
        tm.tm_sec = s as libc::c_int;
        tm.tm_isdst = isdst;
        tm
    };
    let wanted = tm_for(0);
    // SAFETY: valid pointers to initialised tm structs (mktime / localtime_r only read/normalise them).
    let same_wall = |t: libc::time_t| -> bool {
        let mut out: libc::tm = unsafe { std::mem::zeroed() };
        if unsafe { libc::localtime_r(&t, &mut out) }.is_null() {
            return false;
        }
        // compare against the normalised wall clock (day 31 of a 30-day month rolls over, as in V8)
        let mut norm = wanted;
        unsafe { libc::timegm(&mut norm) };
        (out.tm_year, out.tm_mon, out.tm_mday, out.tm_hour, out.tm_min, out.tm_sec)
            == (norm.tm_year, norm.tm_mon, norm.tm_mday, norm.tm_hour, norm.tm_min, norm.tm_sec)
    };
    let mut best: Option<libc::time_t> = None;
    for isdst in [0, 1] {
        let mut tm = tm_for(isdst);
        let t = unsafe { libc::mktime(&mut tm) };
        if t == -1 && !same_wall(-1) {
            continue;
        }
        if same_wall(t) {
            best = Some(best.map_or(t, |b: libc::time_t| b.min(t)));
        }
    }
    let t = match best {
        Some(t) => t,
        None => {
            // in a DST gap: the offset before the gap (tm_isdst = 0 is the standard reading)
            let mut tm = tm_for(-1);
            let t = unsafe { libc::mktime(&mut tm) };
            if t == -1 && !same_wall(-1) {
                return days_from_civil(y, mo, d) as f64 * 864e5 + (h * 3600 + mi * 60 + s) as f64 * 1e3 + ms;
            }
            t
        }
    };
    t as f64 * 1e3 + ms
}

/// Non-unix builds have no libc mktime here: local time is taken as UTC (documented divergence).
#[cfg(not(unix))]
fn local_to_utc_ms(y: i64, mo: i64, d: i64, h: i64, mi: i64, s: i64, ms: f64) -> f64 {
    days_from_civil(y, mo, d) as f64 * 864e5 + (h * 3600 + mi * 60 + s) as f64 * 1e3 + ms
}

/// `Date.parse(s)` for the ISO 8601 / RFC 3339 forms V8 parses natively:
/// `YYYY`, `YYYY-MM`, `YYYY-MM-DD` (and `±YYYYYY` years) = UTC; `T` (or `t` / one space)
/// `HH:mm[:ss[.f+]]` with `Z` / `±HH:mm` / `±HHmm` = that zone, without a zone = local time.
/// Days 1-31 for any month (V8 rolls Feb 30 over), `24:00[:00[.000]]` allowed.
/// Anything else (V8's legacy fallback forms like `Dec 19 2026`) = NaN.
pub fn date_parse(s: &str) -> f64 {
    parse_iso(s.as_bytes()).unwrap_or(f64::NAN)
}

fn parse_iso(b: &[u8]) -> Option<f64> {
    let mut i = 0;
    let digits = |i: &mut usize, n: usize| -> Option<i64> {
        if *i + n > b.len() || !b[*i..*i + n].iter().all(u8::is_ascii_digit) {
            return None;
        }
        let v = std::str::from_utf8(&b[*i..*i + n]).ok()?.parse().ok()?;
        *i += n;
        Some(v)
    };
    // year
    let year = match b.first()? {
        b'+' | b'-' => {
            let neg = b[0] == b'-';
            i = 1;
            let y = digits(&mut i, 6)?;
            if neg && y == 0 {
                return None; // -000000 is not allowed
            }
            if neg {
                -y
            } else {
                y
            }
        }
        _ => digits(&mut i, 4)?,
    };
    let (mut month, mut day) = (1, 1);
    if b.get(i) == Some(&b'-') {
        i += 1;
        month = digits(&mut i, 2)?;
        if b.get(i) == Some(&b'-') {
            i += 1;
            day = digits(&mut i, 2)?;
        }
    }
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let (mut h, mut mi, mut sec, mut ms) = (0i64, 0i64, 0i64, 0f64);
    let mut has_time = false;
    if matches!(b.get(i), Some(b'T' | b't' | b' ')) && b.len() > i + 1 {
        i += 1;
        has_time = true;
        h = digits(&mut i, 2)?;
        if b.get(i) != Some(&b':') {
            return None;
        }
        i += 1;
        mi = digits(&mut i, 2)?;
        if b.get(i) == Some(&b':') {
            i += 1;
            sec = digits(&mut i, 2)?;
            if b.get(i) == Some(&b'.') {
                i += 1;
                let st = i;
                while i < b.len() && b[i].is_ascii_digit() {
                    i += 1;
                }
                if i == st {
                    return None;
                }
                // milliseconds = first three digits (V8 truncates the rest)
                let frac = std::str::from_utf8(&b[st..i]).ok()?;
                let mut three: String = frac.chars().take(3).collect();
                while three.len() < 3 {
                    three.push('0');
                }
                ms = three.parse::<f64>().ok()?;
            }
        }
        if h > 24 || mi > 59 || sec > 59 || (h == 24 && (mi > 0 || sec > 0 || ms > 0.0)) {
            return None;
        }
    }
    // zone
    let mut offset_min: Option<i64> = None;
    match b.get(i) {
        None => {}
        Some(b'Z' | b'z') => {
            offset_min = Some(0);
            i += 1;
        }
        Some(c @ (b'+' | b'-')) if has_time => {
            let sign = if *c == b'-' { -1 } else { 1 };
            i += 1;
            let oh = digits(&mut i, 2)?;
            if b.get(i) == Some(&b':') {
                i += 1;
            }
            let om = digits(&mut i, 2)?;
            if oh > 23 || om > 59 {
                return None;
            }
            offset_min = Some(sign * (oh * 60 + om));
        }
        _ => return None,
    }
    if i != b.len() {
        return None;
    }
    let t = if !has_time || offset_min.is_some() {
        let days = days_from_civil(year, month, day) as f64;
        days * 864e5 + (h * 3600 + mi * 60 + sec) as f64 * 1e3 + ms - offset_min.unwrap_or(0) as f64 * 6e4
    } else {
        local_to_utc_ms(year, month, day, h, mi, sec, ms)
    };
    if t.is_nan() || t.abs() > MAX_TIME_MS {
        return None;
    }
    Some(t)
}

// ---------------------------------------------------------------------------------------------
// Regex

/// JS `\s` (WhiteSpace + LineTerminator), as the inside of a character class.
const JS_SPACE: &str =
    r"\t\n\x0B\x0C\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}";
const JS_WORD: &str = "A-Za-z0-9_";
const JS_DIGIT: &str = "0-9";

/// Build a regex with JS semantics from a JS source pattern and flags (`g` / `y` / `u` ignored).
///
/// Translation: `\w` = `[A-Za-z0-9_]`, `\d` = `[0-9]`, `\b` / `\B` ASCII (`(?-u:\b)`), `\s` = the JS
/// whitespace set (incl. U+FEFF, not U+0085), `.` excludes `\r` / U+2028 / U+2029 as in JS,
/// `/i` folds ASCII letters only (no `ſ`→s or Kelvin sign→k matches), `/m` and `/s` map across.
/// Character classes are rebuilt so Rust's nested-class / set-operation syntax never triggers.
///
/// Panics on lookaround and backreferences (the regex crate has neither): hand-code those patterns.
pub fn js_regex(pattern: &str, flags: &str) -> regex::Regex {
    let src =
        translate_js_regex(pattern, flags).unwrap_or_else(|e| panic!("unsupported JS regex /{pattern}/{flags}: {e}"));
    regex::Regex::new(&src).unwrap_or_else(|e| panic!("bad JS regex /{pattern}/{flags} (as {src}): {e}"))
}

/// The Rust regex source [`js_regex`] compiles (exposed for tests and debugging).
pub fn translate_js_regex(pattern: &str, flags: &str) -> Result<String, String> {
    let icase = flags.contains('i');
    let dotall = flags.contains('s');
    let multiline = flags.contains('m');
    let p: Vec<char> = pattern.chars().collect();
    let mut out = String::new();
    if multiline {
        out.push_str("(?m)");
    }
    let mut i = 0;
    while i < p.len() {
        let c = p[i];
        match c {
            '\\' => {
                let (s, n) = escape_outside(&p, i, icase)?;
                out.push_str(&s);
                i += n;
            }
            '[' => {
                let (s, n) = class(&p, i, icase)?;
                out.push_str(&s);
                i += n;
            }
            '(' => {
                if p.get(i + 1) == Some(&'?') {
                    match p.get(i + 2) {
                        Some(':') => {
                            out.push_str("(?:");
                            i += 3;
                        }
                        Some('=') | Some('!') => return Err("lookahead is not supported".into()),
                        Some('<') if matches!(p.get(i + 3), Some('=') | Some('!')) => {
                            return Err("lookbehind is not supported".into())
                        }
                        Some('<') => {
                            out.push_str("(?P<");
                            i += 3;
                        }
                        _ => return Err("bad group".into()),
                    }
                } else {
                    out.push('(');
                    i += 1;
                }
            }
            '.' => {
                out.push_str(if dotall { r"[\s\S]" } else { r"[^\n\r\x{2028}\x{2029}]" });
                i += 1;
            }
            '{' => {
                // a quantifier only when it is complete ({n}, {n,}, {n,m}); else a literal (Annex B)
                let mut j = i + 1;
                let mut ok = false;
                let st = j;
                while j < p.len() && p[j].is_ascii_digit() {
                    j += 1;
                }
                if j > st {
                    if p.get(j) == Some(&',') {
                        j += 1;
                        while j < p.len() && p[j].is_ascii_digit() {
                            j += 1;
                        }
                    }
                    ok = p.get(j) == Some(&'}');
                }
                if ok {
                    out.extend(&p[i..=j]);
                    i = j + 1;
                } else {
                    out.push_str(r"\{");
                    i += 1;
                }
            }
            '}' => {
                out.push_str(r"\}");
                i += 1;
            }
            ']' => {
                out.push_str(r"\]");
                i += 1;
            }
            '^' | '$' | '|' | ')' | '*' | '+' | '?' => {
                out.push(c);
                i += 1;
            }
            _ => {
                out.push_str(&literal(c, icase));
                i += 1;
            }
        }
    }
    Ok(out)
}

/// A literal char outside a class.
fn literal(c: char, icase: bool) -> String {
    let v = if icase { case_variants(c) } else { Vec::new() };
    if v.is_empty() {
        regex::escape(&c.to_string())
    } else {
        let mut s = format!("[\\x{{{:X}}}", c as u32);
        for o in v {
            s.push_str(&format!("\\x{{{:X}}}", o as u32));
        }
        s.push(']');
        s
    }
}

/// Other chars `c` matches under JS `/i` without `u` (Canonicalize = toUpperCase, but never
/// mapping a non-ASCII char onto ASCII: so no `ſ`→S or Kelvin sign→K).
fn case_variants(c: char) -> Vec<char> {
    let single = |mut it: Box<dyn Iterator<Item = char>>| match (it.next(), it.next()) {
        (Some(x), None) => Some(x),
        _ => None,
    };
    let canon = |x: char| -> char {
        match single(Box::new(x.to_uppercase())) {
            Some(u) if !(x as u32 >= 128 && (u as u32) < 128) => u,
            _ => x,
        }
    };
    let k = canon(c);
    let mut out = Vec::new();
    let mut cands = vec![k];
    cands.extend(single(Box::new(c.to_lowercase())));
    cands.extend(single(Box::new(k.to_lowercase())));
    for o in cands {
        if o != c && canon(o) == k && !out.contains(&o) {
            out.push(o);
        }
    }
    out
}

fn hex_at(p: &[char], at: usize, n: usize) -> Option<u32> {
    if at + n > p.len() {
        return None;
    }
    let s: String = p[at..at + n].iter().collect();
    if s.chars().all(|c| c.is_ascii_hexdigit()) {
        u32::from_str_radix(&s, 16).ok()
    } else {
        None
    }
}

/// One escape as a single code point (shared by classes and literals). Returns (char, consumed).
fn escape_char(p: &[char], i: usize) -> Result<(char, usize), String> {
    let e = *p.get(i + 1).ok_or("trailing backslash")?;
    let ch = |u: u32| char::from_u32(u).ok_or_else(|| format!("lone surrogate \\u{u:04X}"));
    Ok(match e {
        'n' => ('\n', 2),
        'r' => ('\r', 2),
        't' => ('\t', 2),
        'v' => ('\x0B', 2),
        'f' => ('\x0C', 2),
        '0' if !p.get(i + 2).is_some_and(char::is_ascii_digit) => ('\0', 2),
        'x' => match hex_at(p, i + 2, 2) {
            Some(u) => (ch(u)?, 4),
            None => ('x', 2),
        },
        'u' => {
            if p.get(i + 2) == Some(&'{') {
                return Err("\\u{...} needs the u flag".into());
            }
            match hex_at(p, i + 2, 4) {
                Some(u) => (ch(u)?, 6),
                None => ('u', 2),
            }
        }
        'c' => match p.get(i + 2) {
            Some(l) if l.is_ascii_alphabetic() => (ch((*l as u32) % 32)?, 3),
            _ => ('\\', 1),
        },
        c if c.is_ascii_digit() => return Err("backreferences / octal escapes are not supported".into()),
        // identity escape: \/ \. \- \( ... and any other char stands for itself
        c => (c, 2),
    })
}

/// An escape outside a class → (Rust source, consumed chars).
fn escape_outside(p: &[char], i: usize, icase: bool) -> Result<(String, usize), String> {
    let e = *p.get(i + 1).ok_or("trailing backslash")?;
    Ok(match e {
        'w' => (format!("[{JS_WORD}]"), 2),
        'W' => (format!("[^{JS_WORD}]"), 2),
        'd' => (format!("[{JS_DIGIT}]"), 2),
        'D' => (format!("[^{JS_DIGIT}]"), 2),
        's' => (format!("[{JS_SPACE}]"), 2),
        'S' => (format!("[^{JS_SPACE}]"), 2),
        'b' => (r"(?-u:\b)".into(), 2),
        'B' => (r"(?-u:\B)".into(), 2),
        'k' if p.get(i + 2) == Some(&'<') => return Err("named backreferences are not supported".into()),
        _ => {
            let (c, n) = escape_char(p, i)?;
            (literal(c, icase), n)
        }
    })
}

/// One class item: a code point or a predefined set (`\w` etc., as class body text).
enum ClassAtom {
    /// (code point, came from an escape: an escaped `-` is never a range dash)
    Char(char, bool),
    Set(String),
}

/// A `[...]` class → (Rust source, consumed chars).
fn class(p: &[char], start: usize, icase: bool) -> Result<(String, usize), String> {
    let mut i = start + 1;
    let negate = p.get(i) == Some(&'^');
    if negate {
        i += 1;
    }
    let mut atoms: Vec<ClassAtom> = Vec::new();
    loop {
        let c = *p.get(i).ok_or("unterminated character class")?;
        if c == ']' {
            i += 1;
            break;
        }
        if c == '\\' {
            let e = *p.get(i + 1).ok_or("trailing backslash")?;
            let set = match e {
                'w' => Some(JS_WORD.to_string()),
                'W' => Some(format!("[^{JS_WORD}]")),
                'd' => Some(JS_DIGIT.to_string()),
                'D' => Some(format!("[^{JS_DIGIT}]")),
                's' => Some(JS_SPACE.to_string()),
                'S' => Some(format!("[^{JS_SPACE}]")),
                _ => None,
            };
            if let Some(s) = set {
                atoms.push(ClassAtom::Set(s));
                i += 2;
            } else if e == 'b' {
                atoms.push(ClassAtom::Char('\x08', true));
                i += 2;
            } else {
                let (ch, n) = escape_char(p, i)?;
                atoms.push(ClassAtom::Char(ch, true));
                i += n;
            }
        } else {
            atoms.push(ClassAtom::Char(c, false));
            i += 1;
        }
    }
    let consumed = i - start;
    // empty classes: [] never matches, [^] matches anything
    if atoms.is_empty() {
        return Ok((if negate { r"[\s\S]".into() } else { r"[^\s\S]".into() }, consumed));
    }
    // ranges: atom '-' atom (a '-' next to a set, or at either end, is a literal)
    let mut items: Vec<String> = Vec::new();
    let esc = |c: char| format!("\\x{{{:X}}}", c as u32);
    let mut k = 0;
    while k < atoms.len() {
        match &atoms[k] {
            ClassAtom::Set(s) => {
                items.push(s.clone());
                k += 1;
            }
            ClassAtom::Char(a, _) => {
                let is_range = k + 2 < atoms.len()
                    && matches!(atoms[k + 1], ClassAtom::Char('-', false))
                    && matches!(atoms[k + 2], ClassAtom::Char(..));
                if is_range {
                    let ClassAtom::Char(b, _) = atoms[k + 2] else { unreachable!() };
                    if (b as u32) < (*a as u32) {
                        return Err("range out of order in character class".into());
                    }
                    items.push(format!("{}-{}", esc(*a), esc(b)));
                    if icase {
                        for (lo, hi, delta) in [('a', 'z', -32i32), ('A', 'Z', 32)] {
                            let (x, y) = ((*a).max(lo), b.min(hi));
                            if x <= y {
                                let f = |c: char| char::from_u32((c as i32 + delta) as u32).unwrap();
                                items.push(format!("{}-{}", esc(f(x)), esc(f(y))));
                            }
                        }
                    }
                    k += 3;
                } else {
                    items.push(esc(*a));
                    if icase {
                        for o in case_variants(*a) {
                            items.push(esc(o));
                        }
                    }
                    k += 1;
                }
            }
        }
    }
    let body = items.join("");
    Ok((format!("[{}{}]", if negate { "^" } else { "" }, body), consumed))
}

// ---------------------------------------------------------------------------------------------
// JSON.parse

/// `JSON.parse(text)`. Same grammar as serde_json, except a lone UTF-16 surrogate escape
/// (`"\ud83d"` with no low half, or a stray `"\ude00"`) is accepted, as V8 does, and decoded to
/// U+FFFD (a Rust `String` cannot hold a lone surrogate). Claude Code transcripts and the hook
/// client (which cuts strings in UTF-16 units) both produce such escapes.
pub fn parse_json(text: &str) -> serde_json::Result<Value> {
    serde_json::from_str(&fix_lone_surrogates(text))
}

/// Replace every unpaired `\uD800`–`\uDFFF` escape with `�` (borrowed when there is none).
pub fn fix_lone_surrogates(text: &str) -> std::borrow::Cow<'_, str> {
    fn hex4(b: &[u8], at: usize) -> Option<u16> {
        let h = b.get(at..at + 4)?;
        let s = std::str::from_utf8(h).ok()?;
        if !s.bytes().all(|c| c.is_ascii_hexdigit()) {
            return None;
        }
        u16::from_str_radix(s, 16).ok()
    }
    let b = text.as_bytes();
    let mut out: Option<String> = None;
    let mut copied = 0usize; // bytes of `text` already pushed to `out`
    let mut i = 0usize;
    while i < b.len() {
        if b[i] != b'\\' {
            i += 1;
            continue;
        }
        if b.get(i + 1) != Some(&b'u') {
            i += 2; // any other escape (including `\\`): skip both bytes
            continue;
        }
        let Some(u) = hex4(b, i + 2) else {
            i += 2; // malformed: let serde_json report it
            continue;
        };
        if (0xD800..0xDC00).contains(&u)
            && b.get(i + 6) == Some(&b'\\')
            && b.get(i + 7) == Some(&b'u')
            && hex4(b, i + 8).is_some_and(|l| (0xDC00..0xE000).contains(&l))
        {
            i += 12; // well-formed pair
            continue;
        }
        if (0xD800..0xE000).contains(&u) {
            let o = out.get_or_insert_with(|| String::with_capacity(text.len()));
            o.push_str(&text[copied..i]);
            o.push_str("\\ufffd");
            copied = i + 6;
        }
        i += 6;
    }
    match out {
        None => std::borrow::Cow::Borrowed(text),
        Some(mut o) => {
            o.push_str(&text[copied..]);
            std::borrow::Cow::Owned(o)
        }
    }
}

// ---------------------------------------------------------------------------------------------
// JSON.stringify

/// `JSON.stringify(v)` of a serde value: JS number text, JS object key order, JSON.stringify escaping.
pub fn stringify<T: Serialize + ?Sized>(v: &T) -> String {
    let v = serde_json::to_value(v).unwrap_or(Value::Null);
    let mut out = String::new();
    write_value(&mut out, &v);
    out
}

fn write_value(out: &mut String, v: &Value) {
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => out.push_str(&json_number(n.as_f64().unwrap_or(f64::NAN))),
        Value::String(s) => out.push_str(&serde_json::to_string(s).unwrap()),
        Value::Array(a) => {
            out.push('[');
            for (i, x) in a.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_value(out, x);
            }
            out.push(']');
        }
        Value::Object(m) => {
            let mut idx: Vec<(u64, &String)> = Vec::new();
            let mut rest: Vec<&String> = Vec::new();
            for k in m.keys() {
                if is_array_index(k) {
                    idx.push((k.parse().unwrap(), k));
                } else {
                    rest.push(k);
                }
            }
            idx.sort_unstable();
            out.push('{');
            for (i, k) in idx.into_iter().map(|(_, k)| k).chain(rest).enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&serde_json::to_string(k).unwrap());
                out.push(':');
                write_value(out, &m[k]);
            }
            out.push('}');
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_json_accepts_lone_surrogates_like_v8() {
        let v = parse_json(r#"{"s":"hi \ud83d","t":"\ude00x","p":"\ud83d\ude00","e":"\\ud83d","n":"\ud83d\u0041"}"#)
            .unwrap();
        assert_eq!(v["s"], "hi \u{fffd}");
        assert_eq!(v["t"], "\u{fffd}x");
        assert_eq!(v["p"], "\u{1f600}");
        assert_eq!(v["e"], "\\ud83d", "escaped backslash is not an escape");
        assert_eq!(v["n"], "\u{fffd}A");
        assert!(matches!(fix_lone_surrogates(r#"{"a":"\ud83d\ude00 ok"}"#), std::borrow::Cow::Borrowed(_)));
        assert!(parse_json("{bad").is_err());
        assert!(parse_json(r#""\u12""#).is_err());
    }

    #[test]
    fn numbers_like_js() {
        for (x, s) in [
            (1.0, "1"),
            (-0.0, "0"),
            (0.1, "0.1"),
            (1.5e-7, "1.5e-7"),
            (1e21, "1e+21"),
            (123456789012345680000.0, "123456789012345680000"),
            (0.000001, "0.000001"),
            (1734567890123.456, "1734567890123.456"),
        ] {
            assert_eq!(js_number(x), s, "{x}");
        }
    }

    #[test]
    fn jsmap_order() {
        let mut m = JsMap::new();
        m.insert("b", 1);
        m.insert("10", 2);
        m.insert("a", 3);
        m.insert("2", 4);
        m.insert("01", 5);
        assert_eq!(m.keys(), vec!["2", "10", "b", "a", "01"]);
        m.remove("b");
        assert_eq!(m.keys(), vec!["2", "10", "a", "01"]);
        assert_eq!(stringify(&m), r#"{"2":4,"10":2,"a":3,"01":5}"#);
    }

    #[test]
    fn stringify_value() {
        let v: Value = serde_json::from_str(r#"{"z":1.0,"1":[2.50,null],"s":"a/ "}"#).unwrap();
        assert_eq!(stringify(&v), "{\"1\":[2.5,null],\"z\":1,\"s\":\"a/\u{2028}\"}");
    }

    #[test]
    fn js_number_edges() {
        for (x, s) in [
            (1e21, "1e+21"),
            (1e20, "100000000000000000000"),
            (1e-7, "1e-7"),
            (1e-6, "0.000001"),
            (-0.0, "0"),
            (f64::NAN, "NaN"),
            (f64::INFINITY, "Infinity"),
            (f64::NEG_INFINITY, "-Infinity"),
            (-1.5e-7, "-1.5e-7"),
            (0.1 + 0.2, "0.30000000000000004"),
            (5e-324, "5e-324"),
            (1.7976931348623157e308, "1.7976931348623157e+308"),
            (2f64.powi(53), "9007199254740992"),
            (123e-20, "1.23e-18"),
        ] {
            assert_eq!(js_number(x), s, "{x:?}");
        }
        assert_eq!(json_number(f64::NAN), "null");
        assert_eq!(json_number(-0.0), "0");
        assert_eq!(stringify(&JsNum(-0.0)), "0");
        assert_eq!(stringify(&JsNum(f64::INFINITY)), "null");
        assert_eq!(stringify(&JsNum(1e21)), "1e+21");
    }

    #[test]
    fn round_like_math_round() {
        assert_eq!(js_round(-0.5), 0.0);
        assert!(js_round(-0.5).is_sign_negative(), "Math.round(-0.5) is -0");
        assert_eq!(js_number(js_round(-0.5)), "0");
        assert_eq!(js_round(2.5), 3.0);
        assert_eq!(js_round(-2.5), -2.0);
        assert_eq!(js_round(0.49999999999999994), 0.0);
        assert_eq!(js_round(-1.4), -1.0);
        assert_eq!(js_round(-1.6), -2.0);
        assert_eq!(js_round(4503599627370497.0), 4503599627370497.0);
        assert!(js_round(f64::NAN).is_nan());
    }

    #[test]
    fn jsmap_order_more() {
        let mut m: JsMap<i32> = JsMap::new();
        for (k, v) in [("z", 1), ("4294967295", 2), ("4294967294", 3), ("0", 4), ("-1", 5), ("1.5", 6)] {
            m.insert(k, v);
        }
        // 2^32-1 is not an array index; "-1" / "1.5" are plain keys
        assert_eq!(m.keys(), vec!["0", "4294967294", "z", "4294967295", "-1", "1.5"]);
        m.insert("z", 9); // existing key keeps its place
        assert_eq!(m.keys()[2], "z");
        let back: JsMap<i32> = serde_json::from_str(&stringify(&m)).unwrap();
        assert_eq!(back.keys(), m.keys());
        let vals: Vec<i32> = m.values().copied().collect();
        assert_eq!(vals, vec![4, 3, 9, 2, 5, 6]);
        for v in m.values_mut() {
            *v += 1;
        }
        assert_eq!(m.get("0"), Some(&5));
        m.retain(|k, _| k != "0");
        assert_eq!(m.keys()[0], "4294967294");
    }

    #[test]
    fn date_parse_forms() {
        let utc = |s: &str| date_parse(s);
        assert_eq!(utc("2026-12-19T10:00:00Z"), 1797674400000.0);
        assert_eq!(utc("2026-12-19t10:00:00z"), 1797674400000.0);
        assert_eq!(utc("2026-12-19T10:00Z"), 1797674400000.0);
        assert_eq!(utc("2026-12-19 10:00:00Z"), 1797674400000.0);
        assert_eq!(utc("2026-12-19"), 1797638400000.0);
        assert_eq!(utc("2026-12-19Z"), 1797638400000.0);
        assert_eq!(utc("2026-12"), 1796083200000.0);
        assert_eq!(utc("2026"), 1767225600000.0);
        assert_eq!(utc("+002026-12-19"), 1797638400000.0);
        assert_eq!(utc("-000001-01-01T00:00:00Z"), -62198755200000.0);
        assert_eq!(utc("1969-12-31T23:59:59.999Z"), -1.0);
        assert_eq!(utc("2026-12-19T10:00:00.5+07:00"), 1797649200500.0);
        assert_eq!(utc("2026-12-19T10:00:00.123+0700"), 1797649200123.0);
        assert_eq!(utc("2026-12-19T10:00:00-01:30"), 1797679800000.0);
        assert_eq!(utc("2026-12-19T10:00:00.123456Z"), 1797674400123.0);
        assert_eq!(utc("2026-12-19T10:00:00.1Z"), 1797674400100.0);
        assert_eq!(utc("2026-02-30T00:00:00Z"), 1772409600000.0); // V8 rolls the day over
        assert_eq!(utc("2026-12-19T24:00Z"), 1797724800000.0);
        for junk in [
            "",
            "junk",
            "Dec 19 2026",
            "2026-13-01",
            "2026-02-32",
            "2026-00-10",
            "2026-12-00",
            "2026-12-19T24:00:00.001Z",
            "2026-12-19T23:60:00Z",
            "2026-12-19T10Z",
            "2026-12-19T10:00:00.Z",
            "2026-12-19T10:00:00+07",
            "2026-12-19T10:00:00+24:00",
            "2026-12-19T10:00:00,5Z",
            "2026-12-19T1:00:00",
            "20261219",
            "-000000-01-01",
            "2026-12-19T10:00:00.123Z ",
            "+275760-09-13T00:00:00.001Z",
        ] {
            assert!(date_parse(junk).is_nan(), "{junk:?}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn date_parse_local_time() {
        // no zone = local time: must equal mktime of the same wall clock, whatever TZ the test runs in
        let t = date_parse("2026-06-15T12:00:00");
        let mut tm: libc::tm = unsafe { std::mem::zeroed() };
        tm.tm_year = 126;
        tm.tm_mon = 5;
        tm.tm_mday = 15;
        tm.tm_hour = 12;
        tm.tm_isdst = -1;
        let want = unsafe { libc::mktime(&mut tm) } as f64 * 1e3;
        assert_eq!(t, want);
        assert_eq!(date_parse("2026-06-15T12:00:00.250"), want + 250.0);
        assert_eq!(date_parse("2026-06-15 12:00"), want);
        // date-only stays UTC
        assert_eq!(date_parse("2026-06-15"), 1781481600000.0);
    }

    #[test]
    fn regex_word_digit_ascii() {
        let w = js_regex(r"^\w+$", "");
        assert!(w.is_match("abc_09"));
        assert!(!w.is_match("é"));
        assert!(!w.is_match("ab٣")); // Arabic-Indic digit
        assert!(!js_regex(r"\d", "").is_match("٣"));
        assert!(js_regex(r"\W", "").is_match("é"));
        // \b is ASCII: no boundary between two non-word (to JS) letters
        let b = js_regex(r"\bfoo\b", "");
        assert!(b.is_match("a foo b"));
        assert!(b.is_match("éfooé")); // é is not \w in JS, so there are boundaries
        assert!(!b.is_match("_foo"));
        assert!(js_regex(r"\Bo", "").is_match("foo"));
        assert!(js_regex(r"[\w.-]+", "").find("é a.b-c").is_some_and(|m| m.as_str() == "a.b-c"));
    }

    #[test]
    fn regex_icase_ascii_only() {
        let s = js_regex("s", "i");
        assert!(s.is_match("S") && s.is_match("s"));
        assert!(!s.is_match("\u{17F}"), "long s must not match /s/i");
        let k = js_regex("k", "i");
        assert!(k.is_match("K"));
        assert!(!k.is_match("\u{212A}"), "Kelvin sign must not match /k/i");
        let cls = js_regex("^[a-z]+$", "i");
        assert!(cls.is_match("AbC"));
        assert!(!cls.is_match("\u{212A}"));
        assert!(!cls.is_match("\u{17F}"));
        assert!(js_regex("^[^a-z]$", "i").is_match("1"));
        assert!(!js_regex("^[^a-z]$", "i").is_match("Q"));
        assert!(js_regex("é", "i").is_match("É"));
        assert!(js_regex(r"\bbearer\s+x", "i").is_match("BEARER x"));
    }

    #[test]
    fn regex_js_whitespace() {
        let s = js_regex(r"^\s+$", "");
        for c in ['\u{FEFF}', '\u{A0}', '\u{2028}', '\u{3000}', '\t', '\x0B'] {
            assert!(s.is_match(&c.to_string()), "{c:?}");
        }
        assert!(!s.is_match("\u{85}"), "NEL is not JS whitespace");
        assert!(!s.is_match("\u{180E}"));
        assert_eq!(js_regex(r"\s+", "g").replace_all("a\u{FEFF}\u{A0}b", " "), "a b");
        assert!(js_regex(r"[^\s]", "").is_match("x"));
        assert!(!js_regex(r"^[\S]$", "").is_match("\u{FEFF}"));
    }

    #[test]
    fn regex_syntax_mapping() {
        // dot excludes JS line terminators; /s includes them
        assert!(!js_regex("^.$", "").is_match("\r"));
        assert!(!js_regex("^.$", "").is_match("\u{2028}"));
        assert!(js_regex("^.$", "s").is_match("\n"));
        // /m
        assert!(js_regex("^b$", "m").is_match("a\nb\nc"));
        assert!(!js_regex("^b$", "").is_match("a\nb\nc"));
        // literal braces / brackets JS accepts (Annex B), escapes Rust would reject
        assert!(js_regex("a{", "").is_match("a{"));
        assert!(js_regex("x{1,2}y", "").is_match("xxy"));
        assert!(js_regex(r"\/\-\.", "").is_match("/-."));
        assert!(js_regex(r"[&&]", "").is_match("&"));
        assert!(js_regex(r"[[]", "").is_match("["));
        assert!(js_regex(r"[a\-z]", "").is_match("-"));
        assert!(!js_regex(r"[a\-z]", "").is_match("m"));
        assert!(js_regex(r"[\w-]", "").is_match("-"));
        assert!(js_regex(r"\x41\u0042", "").is_match("AB"));
        assert!(js_regex(r"[^]", "").is_match("\n"));
        assert!(!js_regex(r"a[]", "").is_match("a"));
        assert!(js_regex(r"(?<n>x)(?:y)", "").is_match("xy"));
        // redact's PEM pattern shape: [\s\S]*? lazy across lines
        let pem = js_regex(r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)", "g");
        assert_eq!(
            pem.replace_all("x -----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY----- y", "***"),
            "x *** y"
        );
    }

    #[test]
    #[should_panic(expected = "lookahead is not supported")]
    fn regex_lookahead_panics() {
        js_regex(r"(?!(?:echo|cat)\s)[\w.-]+\s+deploy", "i");
    }

    #[test]
    #[should_panic(expected = "lookbehind is not supported")]
    fn regex_lookbehind_panics() {
        js_regex(r"(?<=a)b", "");
    }

    #[test]
    fn utf16() {
        assert_eq!(utf16_len("a😀"), 3);
        assert_eq!(utf16_prefix("a😀b", 2), "a");
        assert_eq!(utf16_prefix("a😀b", 3), "a😀");
    }
}
