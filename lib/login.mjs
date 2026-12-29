// The password of the page (--pwd). Without it a browser gets the login page and nothing else, on this machine
// too. The right one gives a session cookie with a random token that lives as long as this server, so it is asked
// again after the browser was closed and after a restart. Node only. Rust twin: rust/src/server/login.rs.
import crypto from 'node:crypto';

export const TRIES = 5, WINDOW_MS = 60_000; // wrong passwords per address
const BODY_MAX = 1024, ADDRESSES_MAX = 1000;

const same = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());

export function createLogin(pwd, { now = Date.now } = {}) {
  // cookies do not know ports: a name of its own keeps two labs on one host apart
  const cookie = `agentlab_${crypto.randomBytes(4).toString('hex')}=${crypto.randomBytes(16).toString('hex')}`;
  const wrong = new Map(); // address → times

  /** What the form sent (text/plain: `pwd=…` and a line end): 'ok', 'wrong' or 'slow'. */
  function check(address, body) {
    const t = now();
    for (const [k, times] of wrong) if (t - times.at(-1) >= WINDOW_MS) wrong.delete(k);
    const times = (wrong.get(address) || []).filter((x) => t - x < WINDOW_MS);
    if (times.length >= TRIES || (!times.length && wrong.size >= ADDRESSES_MAX)) return 'slow';
    if (body.startsWith('pwd=') && same(body.slice(4).replace(/\r?\n$/, ''), pwd)) { wrong.delete(address); return 'ok'; }
    wrong.set(address, [...times, t]);
    return 'wrong';
  }
  return {
    check, cookie,
    knows: (req) => String(req.headers.cookie || '').split(';').some((c) => same(c.trim(), cookie)),
    /** Answers the request unless this browser has given the password. `page()`: the login page. */
    guard(req, res, pathname, page) {
      const send = (code, state, headers = {}) => {
        res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
        res.end(state === null ? '' : page().replace('data-login=""', `data-login="${state}"`));
        return true;
      };
      if (pathname === '/login' && req.method === 'POST') {
        const parts = []; let size = 0;
        req.on('data', (c) => { size += c.length; if (size > BODY_MAX) req.destroy(); else parts.push(c); });
        req.on('end', () => {
          if (size > BODY_MAX) return;
          const is = check(String(req.socket.remoteAddress || ''), Buffer.concat(parts).toString('utf8'));
          if (is === 'ok') send(303, null, { Location: '/', 'Set-Cookie': `${cookie}; Path=/; HttpOnly; SameSite=Lax` });
          else send(is === 'slow' ? 429 : 401, is);
        });
        return true;
      }
      if (this.knows(req)) return pathname === '/login' && send(204, null);
      return send(401, pathname === '/' && req.method === 'GET' ? '' : null);
    },
  };
}
