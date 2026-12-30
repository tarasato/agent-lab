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
    if (input === null || input === undefined)
        return '';
    let s = String(input);
    for (const [re, rep] of PATTERNS)
        s = s.replace(re, rep);
    return s;
}
// Long free text (the thought log: assistant text, prompts, full Bash commands) gets these on top.
const SECRET_VAL = `("[^"]*"|'[^']*'|[^\\s&,;"'\`]+)`;
const SECRET_KEY = '[\\w.-]*(?:password|passwd|pwd|passphrase|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential|authorization|_key|_salt|_dsn)[\\w.-]*';
const TEXT_PATTERNS = [
    // JSON, as such and inside a string: "password": "…"
    [new RegExp(`("${SECRET_KEY}"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"`, 'gi'), `$1"${MASK}"`],
    [new RegExp(`(\\\\+"${SECRET_KEY}\\\\+"\\s*:\\s*\\\\+")[^"]*`, 'gi'), `$1${MASK}`],
    // env-style names ending in KEY / SALT / SIG / PASS / PIN … (HKDF_SALT=, DELETE_SIG_KEY=, ORG_KEY: …)
    [new RegExp(`\\b((?:[A-Z][A-Z0-9_]*)?(?:KEY|KEYS|SALT|SIG|SIGNATURE|PASS|PASSWORD|PASSPHRASE|PIN|SECRET|TOKEN|DSN))\\b(\\s*[=:]\\s*)${SECRET_VAL}`, 'g'), `$1$2${MASK}`],
    [new RegExp(`\\b([a-z0-9]+(?:_[a-z0-9]+)*_(?:key|keys|salt|sig|signature|pass|pin|secret|token|dsn))\\b(\\s*[=:]\\s*)${SECRET_VAL}`, 'gi'), `$1$2${MASK}`],
    // credentials as CLI arguments: curl -u / --user user:pass, sshpass -p X, mysql -pX, --password X
    [/((?:^|\s)(?:-u|--user)(?:\s+|=))("?)([^\s:"]+):([^\s"]+)/g, `$1$2$3:${MASK}`],
    [/(\bsshpass\s+-p\s*)(\S+)/g, `$1${MASK}`],
    [/(\b(?:mysql|mysqldump|mysqladmin|mariadb|mariadb-dump)\b[^\n|;&]*?\s-p)(\S+)/g, `$1${MASK}`],
    [/((?:^|\s)--(?:password|passwd|pwd|pass|passphrase|secret|token|api-key|key)(?:=|\s+))("[^"]*"|'[^']*'|\S+)/gi, `$1${MASK}`],
    // vendor keys like sk_live_… / pk_test_… / skey_test_…
    [/\b[a-z]{2,8}_(?:test|live|prod)_[A-Za-z0-9]{8,}/g, MASK],
    // an opaque token (20+ chars, letters and digits mixed) right after = or :
    [/([=:]\s*["']?)(?!\/\/)(?=[A-Za-z0-9+/_.-]*[A-Za-z])(?=[A-Za-z0-9+/_.-]*\d)[A-Za-z0-9+/_.-]{20,}={0,2}/g, `$1${MASK}`],
];
/** redact() plus the rules for long free text (env names, CLI credentials, vendor keys, opaque values). */
export function redactText(input) {
    let s = redact(input);
    for (const [re, rep] of TEXT_PATTERNS)
        s = s.replace(re, rep);
    return s;
}
/** Room for the whole name of an agent (the longest real ones have about 50 letters). */
export const NAME_MAX = 64;
/** Redact, collapse whitespace and cut to `max` characters. */
export function short(input, max = 40) {
    let s = redact(input).replace(/\s+/g, ' ').trim();
    if (s.length > max)
        s = s.slice(0, Math.max(1, max - 1)) + '…';
    return s;
}
/** Room for a line that a program wrote. */
export const LINE_MAX = 120;
/** One line of free text, masked as such and cut. */
export const shortLine = (input) => short(redactText(input), LINE_MAX);
/** True when the string still contains something that looks secret. */
export function looksSecret(input) {
    const s = String(input ?? '');
    return redact(s) !== s;
}
