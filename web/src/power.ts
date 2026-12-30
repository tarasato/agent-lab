/** The power of the islands at a used up limit: what goes out there, one thing after the other, and when it is back. */
import { isWorkflow } from '/lib/runs.mjs';
import { lastSl } from '/lib/statusline.mjs';
import type { Session } from '/lib/types.mjs';
import type { Limit } from './limit.js';
import type { Part } from './power-sounds.js';

/** Something went out, all of it did (`main`), or it is back (`boot`; `lifted`: because the limit is over). */
export interface News { sid: string; what: Part | 'main' | 'boot'; limit: Limit; lifted?: boolean }
interface Seen { told: boolean; limit: Limit | null; dark: boolean; at: number; live: Map<string, Part> }

const busy = (status: string) => status === 'working' || status === 'waiting';
/** What runs in a session beside its main agent. */
function running(s: Session) {
  const live = new Map<string, Part>();
  for (const a of Object.values(s.agents)) if (a.kind !== 'head' && busy(a.status)) isWorkflow(a) ? live.set('run/' + (a.batch || ''), 'run') : live.set('sub/' + a.id, 'sub');
  for (const j of s.background || []) if (j.endedAt === null) live.set('job/' + j.id, 'job');
  return live;
}
/** Looks at the sessions again and again and tells what went out since the last time. What was so at the first look is no news. */
export function powerWatch() {
  const seen = new Map<string, Seen>();
  return {
    step(sessions: Session[], limitOf: (s: Session) => Limit | null, now: number): News[] {
      const news: News[] = [], here = new Set<string>();
      for (const s of sessions) {
        here.add(s.id);
        const was = seen.get(s.id), limit = limitOf(s), live = running(s), sl = lastSl(s);
        const dark = !!limit && !Object.values(s.agents).some(a => busy(a.status)), is: Seen = { told: !!(sl?.five || sl?.seven), limit, dark, at: was?.at ?? -Infinity, live };
        seen.set(s.id, is);
        if (!was) continue;
        if (limit && was.told) for (const [id, what] of was.live) if (!live.has(id)) news.push({ sid: s.id, what, limit });
        if (dark === was.dark) continue;
        // a session whose first word is that its limit is used up was dark all the time
        is.at = was.told ? now : -Infinity;
        if (was.told) news.push(dark ? { sid: s.id, what: 'main', limit: limit! } : { sid: s.id, what: 'boot', limit: limit || was.limit!, lifted: !limit });
      }
      for (const sid of seen.keys()) if (!here.has(sid)) seen.delete(sid);
      return news;
    },
    /** Since when it is dark, or has its power back. */
    of: (sid: string) => seen.get(sid) as Readonly<Pick<Seen, 'dark' | 'at'>> | undefined,
    reset() { seen.clear(); },
  };
}
