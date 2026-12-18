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

/// `Math.round(x)` = floor(x + 0.5).
pub fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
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

/// `Date.parse(s)` for ISO 8601 / RFC 3339 forms. No `Z`/offset = local time. Anything else = NaN.
/// TODO(core): implement; the stub returns NaN (callers fall back to now).
pub fn date_parse(s: &str) -> f64 {
    let _ = s;
    f64::NAN
}

// ---------------------------------------------------------------------------------------------
// Regex

/// Build a regex with JS semantics from a JS source pattern and flags ("i", "g" ignored).
/// Rules: `\w` = [A-Za-z0-9_], `\d` = [0-9], `\b` ASCII, `\s` = JS whitespace set, `/i` ASCII-only folding.
/// TODO(core): translate the pattern; the stub compiles it as-is (Unicode classes).
pub fn js_regex(pattern: &str, flags: &str) -> regex::Regex {
    regex::RegexBuilder::new(pattern)
        .case_insensitive(flags.contains('i'))
        .build()
        .unwrap_or_else(|e| panic!("bad JS regex /{pattern}/{flags}: {e}"))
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
    fn utf16() {
        assert_eq!(utf16_len("a😀"), 3);
        assert_eq!(utf16_prefix("a😀b", 2), "a");
        assert_eq!(utf16_prefix("a😀b", 3), "a😀");
    }
}
