import test from 'node:test';
import assert from 'node:assert/strict';
import { redact, short, looksSecret } from '../lib/redact.mjs';

// Fake secrets built at runtime so no real-looking token sits in the source.
const FAKE = {
  openai: 'sk-' + 'A'.repeat(30),
  anthropic: 'sk-ant-api03-' + 'b'.repeat(40),
  jwt: 'eyJhbGciOiJIUzI1NiJ9.' + 'eyJzdWIiOiIxIn0' + '.c2lnbmF0dXJl',
  supabase: 'sb_secret_' + 'x'.repeat(24),
  supabasePat: 'sbp_' + '1'.repeat(40),
  github: 'ghp_' + 'Z'.repeat(36),
  githubPat: 'github_pat_' + '9'.repeat(30),
  aws: 'AKIA' + 'Q'.repeat(16),
  google: 'AIza' + 'k'.repeat(35),
  slack: 'xoxb-' + '1'.repeat(20),
};

test('known token formats are masked', () => {
  for (const [name, secret] of Object.entries(FAKE)) {
    const out = redact(`value ${secret} end`);
    assert.ok(!out.includes(secret), `${name} leaked: ${out}`);
    assert.match(out, /\*\*\*/);
  }
});

test('key=value and headers are masked', () => {
  assert.equal(redact('password=hunter2'), 'password=***');
  assert.equal(redact('API_KEY: abc123'), 'API_KEY: ***');
  assert.equal(redact('curl -H "Authorization: Bearer abcdef123456"'), 'curl -H "Authorization: ***"');
  assert.equal(redact('postgres://user:pa55@db.example.com/x'), 'postgres://***@db.example.com/x');
  assert.equal(redact('token="quoted value"'), 'token=***');
});

test('private keys and long opaque strings are masked', () => {
  assert.equal(redact('-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----'), '***');
  assert.equal(redact('hash ' + 'a1'.repeat(20)), 'hash ***');
});

test('ordinary text is untouched', () => {
  for (const s of ['README.md', 'npm test', 'git push', 'src/app/page.tsx', 'Map the API routes', 'ส่องกล้อง README']) {
    assert.equal(redact(s), s);
    assert.equal(looksSecret(s), false);
  }
});

test('short() redacts, collapses whitespace and truncates', () => {
  assert.equal(short('a   b\n c'), 'a b c');
  assert.equal(short('x'.repeat(10), 5), 'xxxx…');
  assert.ok(!short(`see ${FAKE.github}`, 80).includes('ghp_'));
  assert.equal(short(null), '');
});
