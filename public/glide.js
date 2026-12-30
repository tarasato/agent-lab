export const GLIDE_MS = 900;
/** From 0 to 1, soft at both ends. */
export const eased = (age) => { const t = Math.max(0, Math.min(1, age / GLIDE_MS)); return t * t * (3 - 2 * t); };
export const between = (a, b, e) => a + (b - a) * e;
/** The board on its way: how large it is now, `e` = how far it is. */
export function sizeAt(from, to, e) {
    const base = between(from.base, to.base, e);
    return { base, all: base + between(from.all - from.base, to.all - to.base, e) };
}
/** A line on its way to another one. With other corners it can only jump. */
export const linesBetween = (a, b, e) => a.length === b.length && e < 1 ? b.map((p, i) => ({ x: between(a[i].x, p.x, e), y: between(a[i].y, p.y, e) })) : b;
