import { share, timeline } from '/lib/runs.mjs';
import type { Phase, Run } from '/lib/runs.mjs';
import type { BackgroundJob } from '/lib/types.mjs';
import type { Strings } from './i18n.js';

type Text = Strings['runs'];
type Words = Pick<Strings, 'runs' | 'jobs'>;
export const colors = { done: '#74ef9e', running: '#53edff', working: '#53edff', waiting: '#ffca65', failed: '#ff6579', stopped: '#b9b4d8', coming: '#99a9c9' };
const esc = (s: string) => s.replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
export function elapsed(r: { start: number | null; end: number | null }, now: number) {
  if (r.start === null) return '—';
  const sec = Math.max(0, Math.floor(((r.end ?? now) - r.start) / 1000)), min = Math.floor(sec / 60);
  const two = (n: number) => String(n).padStart(2, '0');
  return (min < 60 ? min : Math.floor(min / 60) + ':' + two(min % 60)) + ':' + two(sec % 60);
}
export const agentCount = (n: number, t: Text) => n + ' ' + (n === 1 ? t.agent : t.agents);
export function runPlaque(run: Run, label: string, now: number, t: Text) {
  const title = run.name || t.workflow + ' ' + label.split(' ').at(-1);
  return [title.toUpperCase(), t[run.state], elapsed(run, now), ...failures(run, t)].join(' · ');
}
const failures = (r: Phase | Run, t: Text) => r.failed > 0 ? [t.failed + ' ' + r.failed] : [];
export function progress(r: Phase | Run, t: Text) {
  if (r.state === 'coming') return t.coming;
  const parts = [t.done + ' ' + r.done + (r.total === null ? '' : '/' + r.total)];
  if (r.working > 0) parts.push(t.working + ' ' + r.working);
  if (r.waiting) parts.push(t.waiting + ' ' + r.waiting);
  return parts.concat(failures(r, t)).join(' · ');
}
export const runTitle = (r: Run, t: Text) => r.name || r.id || t.workflow;

/** Always the same number from 0 to 1 for the same a and b. */
function noise(a: number, b = 0) {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 1, 0xc2b2ae35);
  h = Math.imul(h ^ h >>> 15, 0x2c1b3c6d);
  return ((h ^ h >>> 12) >>> 0) / 2 ** 32;
}
/** Red is not among them: it means that something failed. */
export const LEDS = ['#53edff', '#74ef9e', '#ffd166', '#ff8fd8', '#a98bff', '#ff9f5a', '#f4f7ff'];
/** A light of something that runs: any of the colours or none (null), and none of them in step with another. */
export function led(i: number, now: number) {
  const n = noise(i, Math.floor(now / (240 + 420 * noise(i)) + noise(i, -1)));
  return n < 0.3 ? null : LEDS[Math.floor((n - 0.3) / 0.7 * LEDS.length)];
}

/** A job in the background: how long it runs or ran. */
export const lasted = (j: BackgroundJob, now: number) => elapsed({ start: j.at, end: j.endedAt }, now);
/** By the clock: when it started, and when it was over ("15:04 → 15:19", with seconds when that was within a minute). */
export function clock(j: BackgroundJob) {
  const at = (ms: number) => new Date(ms).toTimeString().slice(0, 8), a = at(j.at), b = j.endedAt === null ? '' : at(j.endedAt), n = b && a.slice(0, 5) === b.slice(0, 5) ? 8 : 5;
  return a.slice(0, n) + ' → ' + b.slice(0, n);
}
/** What a card on the map says of a job that is over: its times, and how far it came. Its colour and its mark say how it ended. */
export const overNote = (j: BackgroundJob) => clock(j) + (count(j) && j.state !== 'done' ? ' · ' + count(j) : '');
const count = (j: BackgroundJob) => (j.of ? j.n + '/' + j.of : j.pct === undefined ? '' : Math.floor(j.pct) + '%');
/** Its state in a word. */
export const jobState = (j: BackgroundJob, t: Words) => (j.state === 'running' && j.kind === 'watch' ? t.jobs.watching : t.runs[j.state]);
/** When it last wrote something. */
function ago(j: BackgroundJob, now: number, t: Words) {
  if (!j.said) return '';
  const sec = Math.max(0, Math.floor((now - j.said) / 1000));
  return t.jobs.ago.replace('{}', sec < 60 ? sec + 's' : sec < 3600 ? Math.floor(sec / 60) + 'm' : Math.floor(sec / 3600) + 'h');
}
/** What a job without numbers wrote last, and the words around it. Null: it has numbers, or there is no line to show. */
export function lastOutput(j: BackgroundJob, now: number, t: Words) {
  if (!j.last || count(j)) return null;
  return j.state === 'running' ? { before: t.jobs.last, line: j.last, after: ago(j, now, t) } : { before: t.runs[j.state], line: j.last, after: '' };
}
/** What is known about how far it is: its own numbers, else when it last wrote something, else how it ended. */
export function jobNote(j: BackgroundJob, now: number, t: Words) {
  if (j.state !== 'running') return t.runs[j.state] + (count(j) && j.state !== 'done' ? ' · ' + count(j) : '');
  return count(j) || (j.said ? t.jobs.last + ' ' + ago(j, now, t) : t.jobs.silent);
}
/** All of that in one line, with what it wrote last. */
export function jobLine(j: BackgroundJob, now: number, t: Words) {
  const out = lastOutput(j, now, t), note = out ? `${out.before} [${out.line}] ${out.after}`.trimEnd() : jobNote(j, now, t);
  return (j.state === 'running' ? jobState(j, t) + ' · ' : '') + note;
}
/**
 * A job in a list of the page: its state, then its bar, or what it wrote last (track() and drawBay() on the map). The
 * page writes this anew all the time, so its clock says how far the lights are.
 */
export function jobHTML(j: BackgroundJob, now: number, t: Words): [state: string, bar: string] {
  const out = lastOutput(j, now, t), far = share(j), color = colors[j.state];
  if (out) return [jobState(j, t), `<div class="job-out" style="--signal:${color}">${j.state === 'running' ? `<span>${esc(out.before)}</span>` : ''}<code title="${esc(out.line)}">${esc(out.line)}</code><span class="ago">${esc(out.after)}</span></div>`];
  let bar = '';
  if (far !== null) bar = `<div class="job-bar" style="--signal:${color}"><i style="width:${(far * 100).toFixed(1)}%"></i></div>`;
  else if (j.state === 'running') bar = '<div class="job-leds">' + Array.from({ length: 16 }, (_, i) => {
    const lap = 3000 + Math.round(2400 * noise(i, 1));
    return `<i style="background:${led(i, 0) ?? '#53edff26'};animation-duration:${lap}ms;animation-delay:-${Math.round(now + lap * noise(i, 2)) % lap}ms"></i>`;
  }).join('') + '</div>';
  return [jobLine(j, now, t), bar];
}
export function jobCounts(jobs: BackgroundJob[], t: Words) {
  const parts = (['running', 'done', 'failed', 'stopped'] as const).flatMap(state => {
    const n = jobs.filter(j => j.state === state).length;
    return n ? n + ' ' + t.runs[state] : [];
  });
  return (jobs.some(j => j.state === 'running') ? parts : [t.jobs.none, ...parts]).join(' · ');
}
export interface Entry { sid: string; country: string; run: Run; recent: boolean }

/** Each row is both a timeline bar and a keyboard-accessible agent button. */
export function detailHTML(run: Run, now: number, t: Text) {
  const groups = timeline(run, now);
  const all = groups.flat();
  const longest = all.reduce((best, b) => b.ms > best.ms ? b : best, all[0]);
  const labels = new Map(all.map(b => [b.a.id, b.a.label]));
  const summary = [elapsed(run, now), agentCount(run.count, t), progress(run, t)].join(' · ');
  return `<div class="run-summary">${esc(summary)}</div>
    <div class="run-axis"><b>${t.timeline}</b><span>0:00</span><span>${elapsed(run, now)}</span></div>` +
    run.phases.map((p, i) => `<section style="--signal:${colors[p.state]}">
      <button data-phase="${i}" class="run-phase"><b>${esc(p.name || t.other)}</b> ${t[p.state]} · ${elapsed(p, now)} · ${p.count}</button>
      ${groups[i].map(b => {
        const { a } = b;
        const parent = a.parent ? t.parent + ' · ' + (labels.get(a.parent) || a.parent) : '';
        return `<button class="run-agent" data-agent="${esc(a.id)}" style="--signal:${colors[a.state]}" title="${esc([a.label, parent].filter(Boolean).join(' · '))}">
          <span><b>${esc(a.label)}</b><small>${t[a.state]}${b === longest ? ' · ★ ' + t.longest : ''}</small></span>
          <span class="run-track"><i style="left:${b.left * 100}%;width:${b.width * 100}%"></i></span>
          <span>${elapsed(a, now)}</span></button>`;
      }).join('')}</section>`).join('');
}

export function runPanel(wrap: HTMLElement, bar: HTMLElement, t: Text, now: () => number, onAgent: (sid: string, aid: string) => void) {
  const trigger = document.createElement('button');
  trigger.textContent = t.title; trigger.hidden = true; trigger.setAttribute('aria-haspopup', 'dialog');
  bar.append(trigger);
  const dialog = document.createElement('dialog');
  dialog.className = 'run-panel'; dialog.setAttribute('aria-label', t.title);
  wrap.append(dialog);
  let entries: Entry[] = [], current: Entry | undefined, held = false, last = '';
  let painted: Entry[] = [];
  function render(phase?: number) {
    if (held) return;
    const time = now();
    const r = current?.run;
    const heading = r ? `<button data-back>‹ ${t.all}</button><b style="color:${colors[r.state]}">${esc(runTitle(r, t))} · ${t[r.state]}</b>` : `<b>${t.title}</b>`;
    let html = `<header>${heading}<button class="x-close" data-close aria-label="${t.close}">✕</button></header>`;
    if (r) html += detailHTML(r, time, t);
    else {
      painted = entries;
      for (const sid of new Set(entries.map(e => e.sid))) {
        const country = entries.filter(e => e.sid === sid);
        html += '<h2>' + esc(country[0].country) + '</h2>';
        for (const [i, e] of country.entries()) {
          if (e.recent && !country[i - 1]?.recent) html += '<h3>' + t.recent + '</h3>';
          const run = e.run;
          html += `<button class="run-link" data-index="${entries.indexOf(e)}" style="--signal:${colors[run.state]}">
            <b>${esc(runTitle(run, t))}</b><span>${t[run.state]} · ${elapsed(run, time)}</span>
            <small>${esc(progress(run, t))}</small></button>`;
        }
      }
    }
    if (html === last && phase === undefined) return;
    const buttons = () => [...dialog.querySelectorAll('button')];
    const focus = dialog.open ? buttons().indexOf(document.activeElement as HTMLButtonElement) : -1;
    const focused = (document.activeElement as HTMLElement | null)?.dataset?.agent;
    const scroll = dialog.scrollTop;
    dialog.innerHTML = last = html;
    if (!dialog.open) dialog.showModal();
    if (phase !== undefined) {
      const el = dialog.querySelector<HTMLButtonElement>('[data-phase="' + phase + '"]');
      el?.focus(); el?.scrollIntoView({ block: 'center' });
    } else {
      const targets = buttons();
      const restore = focused ? targets.find(b => b.dataset.agent === focused) : targets[Math.max(0, focus)];
      (restore || targets[0])?.focus({ preventScroll: true });
      dialog.scrollTop = focus < 0 ? 0 : scroll;
    }
  }
  function open(sid?: string, id?: string, phase?: number) {
    current = entries.find(e => e.sid === sid && e.run.id === id);
    last = ''; held = false; render(phase);
    if (phase === undefined) { dialog.scrollTop = 0; dialog.querySelector('button')?.focus(); }
  }
  trigger.addEventListener('click', () => open());
  dialog.addEventListener('keydown', e => e.stopPropagation());
  dialog.addEventListener('pointerdown', () => { held = true; });
  const release = () => { held = false; };
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
  dialog.addEventListener('click', e => {
    const b = (e.target as Element).closest('button')?.dataset;
    if (!b) return;
    if ('close' in b) dialog.close();
    if ('back' in b) open();
    if (b.index !== undefined) { const row = painted[Number(b.index)]; open(row.sid, row.run.id); }
    if (b.agent && current) { dialog.close(); onAgent(current.sid, b.agent); }
    if (b.phase !== undefined) dialog.querySelectorAll('section')[Number(b.phase)]?.querySelector<HTMLButtonElement>('button.run-agent')?.focus();
  });
  return { open, close: () => { if (dialog.open) dialog.close(); },
    update(rows: Entry[]) {
      entries = rows; trigger.hidden = !entries.length;
      if (!dialog.open) return;
      if (!entries.length) { dialog.close(); return; }
      current = entries.find(e => e.sid === current?.sid && e.run.id === current?.run.id);
      render();
    } };
}
