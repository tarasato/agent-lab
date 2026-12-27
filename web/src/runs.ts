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

/** A job in the background: how long it runs or ran. */
export const lasted = (j: BackgroundJob, now: number) => elapsed({ start: j.at, end: j.endedAt }, now);
/** What is known about how far it is: its own numbers, else when it last wrote something, else how it ended. */
export function jobNote(j: BackgroundJob, now: number, t: Words) {
  const count = j.of ? j.n + '/' + j.of : j.pct === undefined ? '' : Math.floor(j.pct) + '%';
  if (j.state !== 'running') return t.runs[j.state] + (count && j.state !== 'done' ? ' · ' + count : '');
  if (count || !j.said) return count || t.jobs.silent;
  const sec = Math.max(0, Math.floor((now - j.said) / 1000));
  return t.jobs.said.replace('{}', sec < 60 ? sec + 's' : sec < 3600 ? Math.floor(sec / 60) + 'm' : Math.floor(sec / 3600) + 'h');
}
/** Its state and that. */
export const jobLine = (j: BackgroundJob, now: number, t: Words) =>
  (j.state === 'running' ? (j.kind === 'watch' ? t.jobs.watching : t.runs.running) + ' · ' : '') + jobNote(j, now, t);
/** The bar of a job in HTML (track() on the map). The page draws it anew all the time: its clock says where the stripes are. */
export function jobBar(j: BackgroundJob, now: number) {
  const far = share(j);
  if (far === null && j.state !== 'running') return '';
  return `<div class="job-bar" style="--signal:${colors[j.state]}"><i ${far === null ? `class="open" style="animation-delay:-${Math.round(now % 1200)}ms"` : `style="width:${(far * 100).toFixed(1)}%"`}></i></div>`;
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
