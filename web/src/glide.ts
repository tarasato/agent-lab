/** Islands that find their new place and boards that get their new size slowly, instead of in one jump. */
import type { Point } from '/lib/city.mjs';

export const GLIDE_MS = 900;
/** From 0 to 1, soft at both ends. */
export const eased = (age: number) => { const t = Math.max(0, Math.min(1, age / GLIDE_MS)); return t * t * (3 - 2 * t); };
export const between = (a: number, b: number, e: number) => a + (b - a) * e;
/** The size of a computer board: its own lower edge, and that of all that hangs below it. */
export interface Size { base: number; all: number }
/** The board on its way: how large it is now, `e` = how far it is. */
export function sizeAt(from: Size, to: Size, e: number): Size {
  const base = between(from.base, to.base, e);
  return { base, all: base + between(from.all - from.base, to.all - to.base, e) };
}
/** A line on its way to another one. With other corners it can only jump. */
export const linesBetween = (a: Point[], b: Point[], e: number): Point[] => a.length === b.length && e < 1 ? b.map((p, i) => ({ x: between(a[i].x, p.x, e), y: between(a[i].y, p.y, e) })) : b;
