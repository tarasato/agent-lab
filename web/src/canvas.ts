// Where pictures are drawn: by the processor or by the graphics chip.
import type { Ctx2D } from './art.js';

export type Picture = HTMLCanvasElement | OffscreenCanvas;
/**
 * A picture that is painted once and shown in many frames. The processor paints it: thousands of tiny strokes
 * take it a few milliseconds, but keep the graphics chip of a phone busy for so long that the system resets it,
 * and with it every canvas of the page.
 */
export function newPicture(w: number, h: number): { cv: Picture; g: Ctx2D } {
  const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
  return { cv, g: cv.getContext('2d', { willReadFrequently: true }) as Ctx2D };
}

const KEY = 'agentlab.noGpu', LIMIT = 3, WITHIN = 60000;
const without = (() => { try { return sessionStorage.getItem(KEY) === '1'; } catch { return false; } })();
/** The canvas on the screen: the graphics chip draws it, unless it failed again and again in this tab. */
export const screenContext = (cv: HTMLCanvasElement) => cv.getContext('2d', without ? { willReadFrequently: true } : undefined)!;
/** Count the resets of the graphics chip: `give up` at the third within a minute. */
export function countLosses(giveUp: () => void) {
  let losses: number[] = [];
  return (now: number) => {
    losses = [...losses.filter((t) => now - t < WITHIN), now];
    if (without || losses.length < LIMIT) return;
    try { sessionStorage.setItem(KEY, '1'); } catch { return; } // nothing would be remembered: a reload changes nothing
    giveUp();
  };
}
