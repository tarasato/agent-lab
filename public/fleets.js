// What happens between the villages of the wild islanders (sandbox.ts): boats that carry goods, friends and enemies,
// wars, and what they learn on the way: from the raft to the sailing ship, the steamship and the aeroplane.
import { AIRFIELD, COLS, HOUSE, PORT, ROWS, STEP, TILE } from './sandbox.js';
/** What a tribe can build: raft, sailing ship, steamship, aeroplane. `know`, `gold`: what the step to it takes. */
export const STAGES = [{ know: 0, gold: 0, speed: 30, hp: 2 }, { know: 80, gold: 8, speed: 44, hp: 3 }, { know: 420, gold: 25, speed: 64, hp: 5 }, { know: 1200, gold: 60, speed: 130, hp: 1 }];
const MOST = 26, WAR = 170, CALM = 500, HATE = -60, SHOT = 1.6;
export function createFleets(w) {
    const { tile, closed, random, mid } = w;
    const RANGE = 5.5 * TILE;
    let crafts = [], ties = [], ids = 0;
    const col = (i) => i % COLS, row = (i) => Math.floor(i / COLS);
    const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const sea = (i) => !tile[i] && !closed[i];
    const tie = (a, b) => ties.find((t) => t.a === Math.min(a, b) && t.b === Math.max(a, b));
    const atWar = (a, b) => (tie(a, b)?.war || 0) > 0;
    const enemies = (id) => ties.filter((t) => t.war > 0 && (t.a === id || t.b === id)).map((t) => (t.a === id ? t.b : t.a));
    /** Without the corners that a boat need not take. */
    function straight(path, start) {
        const all = [start, ...[...path].reverse()], out = [];
        const free = (a, b) => { const n = Math.ceil(Math.max(Math.abs(col(a) - col(b)), Math.abs(row(a) - row(b))) * 5); for (let k = 1; k < n; k++) {
            const x = col(a) + 0.5 + (col(b) - col(a)) * k / n, y = row(a) + 0.5 + (row(b) - row(a)) * k / n, i = Math.floor(y) * COLS + Math.floor(x);
            if (!sea(i) && i !== a && i !== b)
                return false;
        } return true; };
        for (let i = 0; i < all.length - 1;) {
            let j = Math.min(all.length - 1, i + 40);
            while (j > i + 1 && !free(all[i], all[j]))
                j--;
            out.push(all[j]);
            i = j;
        }
        return out.reverse();
    }
    const from = new Int32Array(tile.length), queue = new Int32Array(tile.length), seen = new Uint32Array(tile.length), sides = [1, -1, COLS, -COLS];
    let search = 0;
    /** The shortest way over the sea. Boats go far, so this one is quick, and leaves nothing to chance. */
    function voyage(start, goal) {
        search++;
        queue[0] = start;
        seen[start] = search;
        from[start] = -1;
        for (let q = 0, end = 1; q < end; q++) {
            const i = queue[q];
            if (goal(i)) {
                const path = [];
                for (let k = i; k !== start; k = from[k])
                    path.push(k);
                return path;
            }
            const x = col(i);
            for (const d of sides) {
                const n = i + d;
                if (n < 0 || n >= tile.length || seen[n] === search || (d === 1 && x === COLS - 1) || (d === -1 && !x) || !sea(n))
                    continue;
                seen[n] = search;
                from[n] = i;
                queue[end++] = n;
            }
        }
        return null;
    }
    function route(start, goal) { const path = voyage(start, goal); return path && straight(path, start); }
    const harbour = (port) => (i) => i === port || sides.some((d) => i + d === port);
    /** Off a shore of this tribe: near enough for its cannons. */
    const shore = (id) => (i) => sides.some((d) => (tile[i + d] && w.owner[i + d] === id) || (tile[i + 2 * d] && w.owner[i + 2 * d] === id));
    function launch(t, to, war, load = '', much = 0) {
        if (crafts.length >= MOST)
            return false;
        const c = w.count(t.id), o = w.count(to.id), flies = t.stage >= 3 && c.airfield >= 0 && (war || random() < 0.6), stage = flies ? 3 : Math.min(2, t.stage);
        const start = flies ? c.airfield : c.port;
        let path = null;
        if (flies)
            path = [war ? target(to.id) : o.airfield >= 0 ? o.airfield : to.home];
        else if (start >= 0) {
            path = route(start, war ? shore(to.id) : o.port >= 0 ? harbour(o.port) : () => false);
            // land all around it, or only a pond before it: no harbour any more
            if (!path && !voyage(start, (i) => sea(i) && (col(i) < 3 || row(i) < 3 || col(i) > COLS - 4 || row(i) > ROWS - 4)))
                w.set(start, 1);
        }
        if (!path?.length || path[0] < 0)
            return false;
        crafts.push({ id: ++ids, tribe: t.id, to: to.id, kind: flies ? 'plane' : 'boat', stage, war, ...mid(start), path, past: [start], leg: 'out', wait: 0, reload: 0.5 + random(), hp: STAGES[stage].hp, load, much, dx: 1, dy: 0, bombs: war && flies ? 3 : 0 });
        return true;
    }
    /** What a war is about: a house, a harbour, a field. */
    function target(id) {
        let best = -1, n = 0;
        for (let i = 0; i < tile.length; i++)
            if (tile[i] >= 4 && w.owner[i] === id && random() * ++n < 1)
                best = i;
        return best;
    }
    function home(c) {
        const t = w.tribeOf(c.tribe), n = t && w.count(t.id);
        c.leg = 'back';
        c.load = c.war ? '' : c.load;
        if (!t || !n) {
            c.path = [];
            return;
        }
        const here = w.at(c.x, c.y);
        if (c.kind === 'plane')
            c.path = [n.airfield >= 0 ? n.airfield : t.home];
        else if (c.past.length && c.past[0] === n.port) {
            c.path = c.past;
            c.past = [];
        }
        else
            c.path = (here >= 0 && (n.port >= 0 ? route(here, harbour(n.port)) : route(here, shore(t.id)))) || [];
    }
    /** The goods change hands. */
    function deal(c) {
        const t = w.tribeOf(c.tribe), o = w.tribeOf(c.to), k = tie(c.tribe, c.to);
        if (!t || !o || !c.load)
            return;
        o[c.load] += c.much;
        const pay = Math.min(o.gold, Math.ceil(c.much / 4));
        o.gold -= pay;
        t.gold += pay + 3;
        o.gold += 2;
        t.know += 7;
        o.know += 4 + (o.stage < t.stage ? 5 : 0); // one learns most from those who know more
        if (k)
            k.like = Math.min(100, k.like + 9);
        w.show({ kind: 'deal', x: c.x, y: c.y, age: 0, lasts: 2 });
        c.load = '';
    }
    function hitCraft(c) {
        if (--c.hp > 0) {
            w.show({ kind: 'puff', x: c.x, y: c.y, age: 0, lasts: 0.6 });
            return;
        }
        c.lost = 1;
        w.show({ kind: c.kind === 'plane' ? 'boom' : 'sink', x: c.x, y: c.y, age: 0, lasts: c.kind === 'plane' ? 0.7 : 2.2 });
    }
    function score(by, on) { const k = tie(by, on); if (k) {
        if (k.a === on)
            k.hitA++;
        else
            k.hitB++;
    } }
    function shoot(c) {
        const foes = enemies(c.tribe);
        if (!foes.length)
            return;
        const other = crafts.filter((o) => !o.lost && foes.includes(o.tribe) && far(o, c) < RANGE).sort((a, b) => far(a, c) - far(b, c))[0];
        let to = other ? { x: other.x, y: other.y } : null, on = -1;
        if (!to && c.kind === 'boat') {
            const here = w.at(c.x, c.y), all = here < 0 ? [] : w.around(here, 5).filter((i) => tile[i] >= 4 && foes.includes(w.owner[i]));
            if (all.length) {
                on = all[Math.floor(random() * all.length)];
                to = mid(on);
            }
        }
        if (!to)
            return;
        c.reload = SHOT + random();
        w.show({ kind: 'shot', x: c.x, y: c.y - 6, tx: to.x, ty: to.y, age: 0, lasts: 0.45 });
        const luck = 0.4 + c.stage * 0.12;
        if (other) {
            if (random() < luck) {
                hitCraft(other);
                score(c.tribe, other.tribe);
            }
        }
        else if (random() < luck) {
            score(c.tribe, w.owner[on]);
            w.damage(on);
        }
        else {
            w.show({ kind: 'puff', x: to.x + 14, y: to.y + 8, age: 0, lasts: 0.6 });
            w.scare(to.x, to.y, 2 * TILE);
        }
    }
    function sail(c, dt, storm) {
        c.ox = c.x;
        c.oy = c.y;
        if (c.war) {
            c.reload -= dt;
            if (c.reload <= 0 && c.kind === 'boat')
                shoot(c);
        }
        if (c.leg === 'there') {
            c.wait -= dt;
            if (c.wait <= 0 || (c.war && !atWar(c.tribe, c.to))) {
                home(c);
                if (!c.path.length)
                    c.lost = 1;
            }
            return;
        }
        if (c.leg === 'out' && (!w.tribeOf(c.to) || (c.war ? !atWar(c.tribe, c.to) : atWar(c.tribe, c.to)))) {
            home(c);
            if (!c.path.length) {
                c.lost = 1;
                return;
            }
        }
        let left = dt * STAGES[c.stage].speed * (c.kind === 'boat' ? 1 - 0.4 * storm : 1);
        while (left > 0 && c.path.length) {
            const to = mid(c.path[c.path.length - 1]), d = far(to, c);
            if (d > 0.01) {
                c.dx = (to.x - c.x) / d;
                c.dy = (to.y - c.y) / d;
            }
            if (d <= left) {
                c.x = to.x;
                c.y = to.y;
                const i = c.path.pop();
                if (c.leg === 'out' && c.path.length)
                    c.past.push(i);
                left -= d;
            }
            else {
                c.x += c.dx * left;
                c.y += c.dy * left;
                left = 0;
            }
        }
        const here = w.at(c.x, c.y);
        if (here < 0) {
            c.lost = 1;
            return;
        }
        if (c.kind === 'boat' && c.path.length && (closed[here] || (tile[here] && tile[here] !== PORT))) { // new land in its way
            const out = w.near4(here).find(sea), goal = c.leg === 'back' ? null : w.count(c.to).port;
            if (out === undefined) {
                c.lost = 1;
                return;
            }
            const at = mid(out);
            c.x = at.x;
            c.y = at.y;
            c.past = [];
            const path = goal !== null && goal >= 0 && !c.war ? route(out, harbour(goal)) : null;
            if (path?.length)
                c.path = path;
            else
                home(c);
            if (!c.path.length)
                c.lost = 1;
            return;
        }
        if (c.kind === 'plane' && c.war && c.leg === 'out' && c.bombs && here >= 0 && w.owner[here] === c.to && c.reload <= 0) {
            c.bombs--;
            c.reload = 0.35;
            score(c.tribe, c.to);
            w.show({ kind: 'boom', x: c.x, y: c.y, age: 0, lasts: 0.6 });
            w.damage(here);
            const o = w.tribeOf(c.to);
            if (o && o.stage >= 2 && random() < 0.16) {
                hitCraft(c);
                score(c.to, c.tribe);
            }
        }
        if (c.path.length)
            return;
        if (c.leg === 'back') {
            c.lost = 1;
            return;
        } // home again
        if (!c.war)
            deal(c);
        c.leg = 'there';
        c.wait = c.war ? (c.kind === 'plane' ? 0 : 26) : 4;
    }
    /** War, or peace: at once, as the viewer wants it. */
    function declare(k) { if (k.war > 0)
        return; k.war = WAR; k.calm = 0; k.hitA = k.hitB = 0; k.like = Math.min(k.like, HATE); }
    function settle(k) {
        k.war = 0;
        k.calm = CALM;
        k.like = -15;
        const a = w.tribeOf(k.a), b = w.tribeOf(k.b);
        if (!a || !b || k.hitA === k.hitB)
            return;
        const [loser, winner] = k.hitA > k.hitB ? [a, b] : [b, a], n = w.count(loser.id), much = Math.abs(k.hitA - k.hitB);
        if (much >= 6 && (n.people <= 6 || n.houses <= 1) && w.count(winner.id).people > n.people) {
            w.join(loser.id, winner.id);
            return;
        }
        const share = Math.min(0.5, 0.1 * much); // the loser pays
        for (const good of ['food', 'wood', 'gold']) {
            const v = Math.floor(loser[good] * share);
            loser[good] -= v;
            winner[good] += v;
        }
        winner.know += 10;
    }
    return {
        get crafts() { return crafts; }, get ties() { return ties; }, tie, atWar, enemies,
        step(storm) {
            if (!crafts.length)
                return;
            for (const c of crafts)
                if (!c.lost)
                    sail(c, STEP, storm);
            if (crafts.some((c) => c.lost))
                crafts = crafts.filter((c) => !c.lost);
        },
        everySecond() {
            const tribes = w.tribes(), there = (id) => tribes.some((t) => t.id === id);
            ties = ties.filter((k) => there(k.a) && there(k.b));
            crafts = crafts.filter((c) => there(c.tribe));
            for (const a of tribes)
                for (const b of tribes)
                    if (a.id < b.id && !tie(a.id, b.id))
                        ties.push({ a: a.id, b: b.id, like: Math.floor(random() * 50) - 25, war: 0, calm: 60, hitA: 0, hitB: 0 });
            for (const t of tribes) {
                const n = w.count(t.id), next = STAGES[t.stage + 1];
                t.know += Math.min(0.4, n.houses / 60) + (n.port >= 0 ? 0.03 : 0);
                if (next && t.know >= next.know && t.gold >= next.gold && n.port >= 0) {
                    t.stage++;
                    t.gold -= next.gold;
                    w.show({ kind: 'learn', ...mid(t.home), age: 0, lasts: 4 });
                }
                const mine = crafts.filter((c) => c.tribe === t.id), foes = enemies(t.id);
                if (foes.length) {
                    if (mine.filter((c) => c.war).length < 1 + t.stage && t.wood >= 3 && random() < 0.12) {
                        const foe = w.tribeOf(foes[Math.floor(random() * foes.length)]);
                        if (foe && launch(t, foe, true))
                            t.wood -= 3;
                    }
                }
                else if ((n.port >= 0 || n.airfield >= 0) && mine.length < 1 + Math.min(2, t.stage) && random() < 0.07) {
                    const others = tribes.filter((o) => o !== t && (w.count(o.id).port >= 0 || (t.stage >= 3 && n.airfield >= 0)) && !enemies(o.id).length && tie(t.id, o.id).like > -45);
                    const o = others[Math.floor(random() * others.length)];
                    if (!o)
                        continue;
                    // what they have most of, compared with the other village
                    const food = t.food - n.people * 2 - 4, wood = t.wood - 6, good = food > 0 && food / 2 - o.food / 4 >= wood - o.wood ? 'food' : wood > 0 ? 'wood' : food > 0 ? 'food' : null;
                    if (!good)
                        continue;
                    const much = Math.ceil(Math.min(good === 'food' ? 24 : 10, (good === 'food' ? food : wood) / 2));
                    if (much > 0 && launch(t, o, false, good, much))
                        t[good] -= much;
                }
            }
            for (const k of ties) {
                const a = w.tribeOf(k.a), b = w.tribeOf(k.b), na = w.count(k.a), nb = w.count(k.b);
                if (k.war > 0) {
                    if (--k.war <= 0 || na.people < 3 || nb.people < 3 || (Math.max(k.hitA, k.hitB) >= 14))
                        settle(k);
                    continue;
                }
                if (k.calm > 0) {
                    k.calm--;
                    continue;
                }
                if (random() < 0.06) { // close neighbours quarrel, and so do the hungry
                    const near = far(mid(a.home), mid(b.home)) < 60 * TILE ? 2 : 0;
                    k.like = Math.max(-100, Math.min(100, k.like + Math.floor(random() * 9) - 4 - near - (a.hungry || b.hungry ? 2 : 0)));
                }
                if (k.like <= HATE && na.people >= 10 && nb.people >= 10 && (na.port >= 0 || nb.port >= 0) && !enemies(k.a).length && !enemies(k.b).length && random() < 0.05)
                    declare(k);
            }
        },
        /** The viewer sets a village on its nearest neighbour, or makes it end its wars. */
        incite(id) {
            const t = w.tribeOf(id), o = t && w.tribes().filter((v) => v !== t && !atWar(id, v.id)).sort((a, b) => far(mid(a.home), mid(t.home)) - far(mid(b.home), mid(t.home)))[0];
            if (!t || !o)
                return false;
            let k = tie(id, o.id);
            if (!k)
                ties.push(k = { a: Math.min(id, o.id), b: Math.max(id, o.id), like: 0, war: 0, calm: 0, hitA: 0, hitB: 0 });
            declare(k);
            return true;
        },
        pacify(id) { const all = ties.filter((k) => k.a === id || k.b === id); for (const k of all) {
            if (k.war > 0) {
                k.war = 0;
                k.calm = CALM;
            }
            k.like = Math.max(k.like, 20);
        } return all.length > 0; },
        /** An aeroplane, or a boat, at a place. */
        craftAt(x, y, slop) { let best, near = slop + 4; for (const c of crafts) {
            const d = Math.hypot(c.x - x, c.y - (c.kind === 'plane' ? 26 : 4) - y);
            if (d < near) {
                near = d;
                best = c;
            }
        } return best; },
        save: () => ({ crafts, ties, ids }),
        load(s) {
            const ok = (v) => v.every(Number.isFinite);
            crafts = Array.isArray(s?.crafts) ? s.crafts.filter((c) => ok([c.id, c.tribe, c.to, c.x, c.y, c.hp, c.wait, c.reload]) && Array.isArray(c.path) && ok(c.path) && Array.isArray(c.past) && STAGES[c.stage]) : [];
            ties = Array.isArray(s?.ties) ? s.ties.filter((k) => ok([k.a, k.b, k.like, k.war, k.calm, k.hitA, k.hitB])) : [];
            ids = Number(s?.ids) || 0;
        },
    };
}
