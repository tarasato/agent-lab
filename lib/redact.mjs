// Redaction helpers. Everything shown in the lab passes through here first.
// Pure ES module: used by the hook script, the server and the tests.

const MASK = '***';

const PATTERNS = [
  // PEM private keys
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, MASK],
  // key=value / key: value style secrets
  [/\b([\w.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|auth|credential|private[_-]?key)[\w.-]*)(\s*[=:]\s*)(?:(?:Bearer|Basic|Token)\s+)?("[^"]*"|'[^']*'|[^\s&,;"']+)/gi, `$1$2${MASK}`],
  // Authorization headers
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{6,}/gi, `$1 ${MASK}`],
  // credentials inside URLs  scheme://user:pass@host
  [/([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi, `$1${MASK}@`],
  // JWTs (eyJ...)
  [/\beyJ[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]+){0,2}/g, MASK],
  // OpenAI / Anthropic style keys
  [/\bsk-[A-Za-z0-9_-]{6,}/g, MASK],
  // Supabase keys / tokens
  [/\bsb[pa]?_[A-Za-z0-9_]{6,}/g, MASK],
  // GitHub tokens
  [/\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{10,}/g, MASK],
  [/\bgithub_pat_[A-Za-z0-9_]{10,}/g, MASK],
  // Slack, AWS, Google
  [/\bxox[abposr]-[A-Za-z0-9-]{6,}/g, MASK],
  [/\bAKIA[0-9A-Z]{12,}/g, MASK],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, MASK],
  // Telegram bot tokens 123456:ABC...
  [/\b\d{6,}:[A-Za-z0-9_-]{25,}/g, MASK],
  // long opaque strings (hex / base64-ish) that look like keys
  [/\b[A-Fa-f0-9]{32,}\b/g, MASK],
  [/[A-Za-z0-9+/_-]{40,}={0,2}/g, MASK],
];

/** Redact anything that looks like a secret. Always returns a string. */
export function redact(input) {
  if (input === null || input === undefined) return '';
  let s = String(input);
  for (const [re, rep] of PATTERNS) s = s.replace(re, rep);
  return s;
}

/** Redact, collapse whitespace and cut to `max` characters. */
export function short(input, max = 40) {
  let s = redact(input).replace(/\s+/g, ' ').trim();
  if (s.length > max) s = s.slice(0, Math.max(1, max - 1)) + '…';
  return s;
}

/** True when the string still contains something that looks secret. */
export function looksSecret(input) {
  const s = String(input ?? '');
  return redact(s) !== s;
}
