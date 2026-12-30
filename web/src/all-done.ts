/** When everything is finished: nobody works or waits for an answer in any session, and no background job runs. */
import type { Session } from '/lib/types.mjs';

/** It has to stay so for this long (ms). An agent often goes on at once, and the alert of its own work is heard first. */
export const CALM = 5000;
const goesOn = (s: Session) => !s.ended && (Object.values(s.agents).some(a => a.status === 'working' || a.status === 'waiting') || (s.background || []).some(j => j.endedAt === null));

/** Looks again and again, and says once that all is done. What was finished at the first look is no news. */
export function doneWatch() {
  /** The sessions that have worked since the last time that all was done. */
  const worked = new Set<string>();
  let since: number | null = null;
  return {
    /** `limited`: the limit of this session is used up, so it has stopped and not finished. */
    step(sessions: Session[], limited: (s: Session) => boolean, now: number): boolean {
      const busy = sessions.filter(goesOn);
      for (const s of busy) worked.add(s.id);
      if (busy.length || !worked.size) { since = null; return false; }
      since ??= now;
      if (now - since < CALM) return false;
      const stopped = sessions.some(s => worked.has(s.id) && limited(s));
      worked.clear(); since = null;
      return !stopped;
    },
    reset() { worked.clear(); since = null; },
  };
}
