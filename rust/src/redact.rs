//! Secret masking (owner: model). Port of lib/redact.mjs.

use serde_json::Value;

/// Replacement text for a masked secret.
pub const MASK: &str = "***";

/// `redact(input)`: `String(input ?? '')` with every PATTERNS match replaced.
/// TODO(model): port PATTERNS; the stub returns the input unchanged.
pub fn redact(input: &str) -> String {
    input.to_string()
}

/// `redact` for any JSON value (`String(v)` coercion first, undefined/null → "").
pub fn redact_value(input: Option<&Value>) -> String {
    match input {
        None | Some(Value::Null) => String::new(),
        Some(v) => redact(&crate::js::js_string(v)),
    }
}

/// `short(input, max = 40)`: redact, collapse whitespace, trim, cut by UTF-16 length with '…'.
/// TODO(model): port exactly; the stub only cuts.
pub fn short(input: &str, max: usize) -> String {
    crate::js::utf16_prefix(input, max).to_string()
}

/// `short` for any JSON value.
pub fn short_value(input: Option<&Value>, max: usize) -> String {
    short(&redact_value(input), max)
}

/// `looksSecret(input)`.
/// TODO(model): port; the stub says no.
pub fn looks_secret(input: &str) -> bool {
    let _ = input;
    false
}
