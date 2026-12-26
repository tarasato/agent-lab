// Touch and small-screen helpers shared by the browser (public/app.js, public/btop.js) and the
// tests. Pure functions only: no DOM, no timers.

export const LONG_PRESS_MS = 500; // hold this long without moving = long-press (the touch "hover")
export const TAP_SLOP = 10;       // px a finger may wander and still count as a tap / long-press
export const SHEET_FLICK = 0.5;   // px/ms: a faster vertical flick decides the sheet by direction
export const SECOND_TAP_MS = 280; // a touch this soon after a tap, and this close (px) to it, goes with it
export const SECOND_TAP_SLOP = 40;
export const PHONE_MAX_W = 900;   // keep in step with the @media (max-width: 900px) block in style.css

export interface PressPoint { x: number; y: number; t: number }
export type PressState = 'cancel' | 'fire' | 'pending';

/**
 * Long-press state for one finger. `start` is { x, y, t } at touch-down, `now` the latest
 * { x, y, t }. Returns 'cancel' once the finger moved past the slop, 'fire' when it was held
 * long enough, otherwise 'pending'.
 */
export function longPress(start: PressPoint | null | undefined, now: PressPoint | null | undefined, { ms = LONG_PRESS_MS, slop = TAP_SLOP }: { ms?: number; slop?: number } = {}): PressState {
  if (!start || !now) return 'cancel';
  if (Math.hypot(now.x - start.x, now.y - start.y) > slop) return 'cancel';
  return now.t - start.t >= ms ? 'fire' : 'pending';
}

/** Zoom with one finger: tap, touch again and slide `dy` px. Down = closer, up = further away. */
export const slideZoom = (dy: number): number => 2 ** (dy / 100);

/**
 * Where a bottom sheet settles after a gesture on its handle.
 * open: state before · dy: finger travel (+ = down, px) · vy: speed at release (px/ms, + = down)
 * h: open sheet height. A tap (no travel) toggles; a flick goes its way; a slow drag toggles past
 * a third of the height and snaps back otherwise. Returns the new open state.
 */
export function sheetSnap({ open, dy = 0, vy = 0, h = 400, slop = TAP_SLOP }: { open: boolean; dy?: number; vy?: number; h?: number; slop?: number }): boolean {
  if (Math.abs(dy) <= slop && Math.abs(vy) < SHEET_FLICK) return !open;
  if (Math.abs(vy) >= SHEET_FLICK) return vy < 0;
  const far = Math.abs(dy) > Math.max(40, h / 3);
  if (open) return !(dy > 0 && far);
  return dy < 0 && far;
}

export interface PhoneLayout { canvasW: number; canvasH: number; stageH: number; sheetH: number }

/**
 * Phone layout (main area w × h, below the header): the lab canvas on top, the panel as a bottom
 * sheet. peek = height of the closed sheet (its handle), pad = stage padding.
 * The lab keeps 16:9; the btop view takes every pixel above the sheet, so it can stack its panes
 * in portrait, and so does the City theme (`fill`: its camera takes any shape). `frac` = the open
 * sheet's share of the height (the thought log tab opens it to 0.6).
 * Returns CSS pixels: { canvasW, canvasH, stageH, sheetH }.
 */
export function phoneLayout({ w, h, peek = 52, open = true, btop = false, fill = false, pad = 6, frac = null }: { w: number; h: number; peek?: number; open?: boolean; btop?: boolean; fill?: boolean; pad?: number; frac?: number | null }): PhoneLayout {
  btop = btop || fill;
  w = Math.max(0, w); h = Math.max(0, h);
  const availW = Math.max(120, w - 2 * pad);
  const natural = Math.round((availW * 9) / 16);
  let sheetH = peek;
  if (open) {
    // open: fill what the lab leaves (at least 45 %, at most 80 % of the area); the btop view keeps more room
    const min = Math.round(h * 0.45), max = Math.round(h * 0.8);
    sheetH = btop ? Math.round(h * 0.4) : Math.min(max, Math.max(min, h - natural - 2 * pad));
    if (frac != null && frac > 0) sheetH = Math.round(h * Math.min(0.9, frac)); // a tab that wants a set share (the thought log: 60 %)
  }
  sheetH = Math.min(h, Math.max(peek, sheetH));
  const stageH = Math.max(0, h - sheetH);
  const availH = Math.max(68, stageH - 2 * pad);
  if (btop) return { canvasW: Math.floor(availW), canvasH: Math.floor(availH), stageH, sheetH };
  const canvasW = Math.floor(Math.min(availW, (availH * 16) / 9));
  return { canvasW, canvasH: Math.round((canvasW * 9) / 16), stageH, sheetH };
}

export type BtopPane = 'mem' | 'net' | 'disk' | 'agents' | 'procs';
export interface BtopPlan { fs: number; narrow: boolean; tall: boolean; cpuShare: number; stack: [BtopPane, number][] | null }

/**
 * btop font and pane stack for a screen box of w × h device pixels. Portrait boxes aim at ~56
 * columns (readable on a phone) and stack every pane; landscape ones aim at ~100 columns.
 * Returns { fs, narrow, tall, stack } where stack lists [pane, share of the height below the cpu
 * pane] for the narrow layout (shares add up to 1, procs takes the rest).
 */
export function btopPlan(w: number, h: number, dpr = 1, hasAgents = false): BtopPlan {
  const tall = h > w * 0.9;
  const fs = Math.max(Math.round(8 * dpr), Math.min(Math.round(15 * dpr), Math.floor(w / (tall ? 56 : 100) / 0.6)));
  const cols = Math.floor((w - fs) / (fs * 0.6));
  const narrow = tall || cols < 70;
  let stack: [BtopPane, number][] | null;
  if (!narrow) stack = null;
  else if (tall) stack = hasAgents ? [['mem', 0.2], ['net', 0.13], ['disk', 0.13], ['agents', 0.17], ['procs', 0.37]] : [['mem', 0.24], ['net', 0.15], ['disk', 0.15], ['procs', 0.46]];
  else stack = [['mem', 0.36], ['procs', 0.64]];
  return { fs, narrow, tall, cpuShare: tall ? 0.26 : narrow ? 0.34 : 0.4, stack };
}
