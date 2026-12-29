// The wild islanders: small tribes in the sea between the islands of the sessions, with a life of their own. They
// farm, cut wood, build, have children, pile up new land and sail off to found another village. Nothing here
// depends on a session. The viewer can disturb them (use()), and an island of a session that comes to lie over
// theirs takes the place: what stood there is gone, and the people row away.
//
// Two devices that begin with the same text (save()) and take the same steps see the same: chance comes from a
// generator that is part of the text.
//
// Pure: no page, no clock. Places are tiles, counted from a corner that lies at a fixed distance from the Datacenter.
import { createFleets } from './fleets.js';
export const TILE = 16, COLS = 320, ROWS = 208, CHUNK = 16;
export const WATER = 0, SAND = 1, GRASS = 2, TREE = 3, FIELD = 4, HOUSE = 5, PORT = 6, AIRFIELD = 7;
/** Growth, in seconds of good weather. */
export const RIPE = 60, GROWN = 90;
export const tools = ['hand', 'rain', 'food', 'people', 'land', 'sea', 'bolt', 'meteor', 'war', 'peace'];
export const TRIBES = ['#ff8a5c', '#5cc8ff', '#c58bff', '#ffd45c', '#6fe08a', '#ff8fc4', '#e6ecf5', '#8a9bff'];
const NAMES = ['Reedhollow', 'Saltmere', 'Gullwick', 'Driftholm', 'Palmrest', 'Kelpstead', 'Pebbleford', 'Tidewell', 'Coralby', 'Windmoor', 'Shellhaven', 'Mossport'];
const PEOPLE = 220, SPEED = 26, SAIL = 44, CATCH_UP = 600;
/** One step of their world, in seconds. */
export const STEP = 0.25;
/** Somebody who is held is let go when nobody says any more that they are held (s). */
const HOLD = 5;
/** Runs of the same byte: "3x250.1.2x4". */
const pack = (a) => { const out = []; for (let i = 0; i < a.length;) {
    let n = 1;
    while (a[i + n] === a[i])
        n++;
    out.push(n > 1 ? `${a[i]}x${n}` : String(a[i]));
    i += n;
} return out.join('.'); };
function unpack(s, a) {
    let i = 0;
    for (const run of s.split('.')) {
        const [v, n = 1] = run.split('x').map(Number);
        if (!(v >= 0 && n > 0) || i + n > a.length)
            return false;
        a.fill(v, i, i += n);
    }
    return i === a.length;
}
export function createSandbox(chance) {
    let rng = Math.floor(Math.random() * 2 ** 32);
    const random = chance || (() => { rng = (rng + 0x9e3779b9) >>> 0; let h = Math.imul(rng ^ rng >>> 15, 0x2c1b3c6d); h = Math.imul(h ^ h >>> 12, 0x297a2d39); return ((h ^ h >>> 15) >>> 0) / 2 ** 32; });
    const SIZE = COLS * ROWS;
    const tile = new Uint8Array(SIZE), level = new Uint8Array(SIZE), owner = new Uint8Array(SIZE), closed = new Uint8Array(SIZE);
    const was = [new Uint8Array(SIZE), new Uint8Array(SIZE), new Uint8Array(SIZE)];
    const fire = new Map(), claimed = new Set(), dirty = new Set();
    let tribes = [], people = [], effects = [], ids = 0, second = 0, begun = false, census = new Map();
    const col = (i) => i % COLS, row = (i) => Math.floor(i / COLS);
    const mid = (i) => ({ x: (col(i) + 0.5) * TILE, y: (row(i) + 0.5) * TILE });
    /** The tile at a place, -1 outside. */
    const at = (x, y) => { const i = Math.floor(x / TILE), j = Math.floor(y / TILE); return i < 0 || j < 0 || i >= COLS || j >= ROWS ? -1 : j * COLS + i; };
    const near4 = (i) => { const x = col(i), out = []; if (x)
        out.push(i - 1); if (x < COLS - 1)
        out.push(i + 1); if (i >= COLS)
        out.push(i - COLS); if (i < SIZE - COLS)
        out.push(i + COLS); return out; };
    function around(i, radius) {
        const out = [], x = col(i), y = row(i), R = Math.ceil(radius);
        for (let b = Math.max(0, y - R); b <= Math.min(ROWS - 1, y + R); b++)
            for (let a = Math.max(0, x - R); a <= Math.min(COLS - 1, x + R); a++)
                if (Math.hypot(a - x, b - y) <= radius)
                    out.push(b * COLS + a);
        return out;
    }
    const pickOne = (list) => list[Math.floor(random() * list.length)];
    function set(i, kind, tribe = owner[i], grown = 0) {
        if (kind && closed[i])
            return;
        tile[i] = kind;
        level[i] = grown;
        owner[i] = kind ? tribe : 0;
        if (kind < TREE)
            fire.delete(i);
        touch(i);
    }
    /** Its picture is out of date, and so are those of its neighbours, which share the coast. */
    function touch(i) { for (const n of around(i, 1.5))
        dirty.add(Math.floor(row(n) / CHUNK) * (COLS / CHUNK) + Math.floor(col(n) / CHUNK)); }
    const tribeOf = (id) => tribes.find((t) => t.id === id);
    const count = (id) => census.get(id) || nobody();
    const nobody = () => ({ people: 0, land: 0, grass: 0, fields: 0, ripe: 0, trees: 0, houses: 0, room: 0, port: -1, airfield: -1 });
    function takeCensus() {
        census = new Map(tribes.map((t) => [t.id, nobody()]));
        for (const p of people) {
            const c = census.get(p.tribe);
            if (c)
                c.people++;
        }
        for (let i = 0; i < SIZE; i++) {
            const c = tile[i] ? census.get(owner[i]) : undefined;
            if (!c)
                continue;
            c.land++;
            if (tile[i] === GRASS)
                c.grass++;
            else if (tile[i] === TREE)
                c.trees++;
            else if (tile[i] === FIELD) {
                c.fields++;
                if (level[i] >= RIPE)
                    c.ripe++;
            }
            else if (tile[i] === HOUSE) {
                c.houses++;
                c.room += 3 + level[i] * 2;
            }
            else if (tile[i] === PORT)
                c.port = i;
            else if (tile[i] === AIRFIELD)
                c.airfield = i;
        }
    }
    // ---------------------------------------------------------- land and people
    /** Open water with room for a village, rather near the middle. */
    function freeSpot() {
        let best = -1, cost = Infinity;
        for (let n = 0; n < 260; n++) {
            const i = Math.floor(random() * SIZE), far = Math.hypot((col(i) - COLS / 2) / 1.6, row(i) - ROWS / 2) * (0.7 + 0.6 * random());
            if (far < cost && around(i, 8).every((k) => !tile[k] && !closed[k])) {
                best = i;
                cost = far;
            }
        }
        return best;
    }
    function raise(i, radius, tribe) {
        for (const k of around(i, radius))
            if (!tile[k] && !closed[k] && Math.hypot(col(k) - col(i), row(k) - row(i)) < radius * (0.72 + 0.28 * random()))
                set(k, SAND, tribe);
        for (const k of around(i, radius))
            if (tile[k] === SAND && near4(k).every((n) => tile[n])) {
                const wood = random() < 0.22;
                set(k, wood ? TREE : GRASS, tribe, wood ? 40 + Math.floor(random() * 50) : 0);
            }
    }
    const born = (tribe, i, age = 0) => ({ id: ++ids, tribe, x: mid(i).x + (random() - 0.5) * 8, y: mid(i).y + (random() - 0.5) * 8, path: [], job: null, at: -1, work: random() * 2, age, life: 1100 + random() * 900, dir: 1, afraid: 0, mood: '', moodFor: 0 });
    function newTribe(i) {
        const id = TRIBES.findIndex((_, n) => !tribeOf(n + 1)) + 1;
        if (!id)
            return null;
        const free = NAMES.filter((n) => !tribes.some((t) => t.name === n)), t = { id, name: pickOne(free), home: i, food: 24, wood: 6, next: 20, hungry: 0, gold: 10, know: 0, stage: 0 };
        tribes.push(t);
        return t;
    }
    function settle(n) {
        for (; n > 0; n--) {
            const i = freeSpot(), t = i < 0 ? null : newTribe(i);
            if (!t)
                return;
            raise(i, 4.6, t.id);
            set(i, GRASS, t.id);
            for (let k = 0; k < 4; k++)
                people.push(born(t.id, i, 200));
        }
    }
    /** The way to the nearest tile that `goal` likes, over tiles that `open` allows. */
    const from = new Int32Array(SIZE), seen = new Uint32Array(SIZE);
    let search = 0;
    function way(start, open, goal) {
        if (start < 0)
            return null;
        search++;
        const queue = [start];
        seen[start] = search;
        from[start] = -1;
        for (let q = 0; q < queue.length; q++) {
            const i = queue[q];
            if (goal(i)) {
                const path = [];
                for (let k = i; k !== start; k = from[k])
                    path.push(k);
                return path;
            }
            const next = near4(i);
            if (random() < 0.5)
                next.reverse();
            for (const n of next)
                if (seen[n] !== search && (open(n) || goal(n))) {
                    seen[n] = search;
                    from[n] = i;
                    queue.push(n);
                }
        }
        return null;
    }
    const dry = (i) => tile[i] > 0, wet = (i) => !tile[i] && !closed[i];
    function drop(p) { if (p.at >= 0)
        claimed.delete(p.at); p.at = -1; p.job = null; p.path = []; }
    /** Water next to land of the tribe that may become land: not where a session is, nor at the door of another tribe. */
    const shoreFor = (i, id) => near4(i).find((n) => wet(n) && !claimed.has(n) && col(n) > 1 && col(n) < COLS - 2 && row(n) > 1 && row(n) < ROWS - 2 && around(n, 2.3).every((k) => (!tile[k] || owner[k] === id) && tile[k] !== PORT));
    function think(p) {
        const here = at(p.x, p.y), t = tribeOf(p.tribe);
        if (!t || here < 0)
            return;
        if (!tile[here]) { // at sea: to the own shore, else to the new home, else to any shore
            const path = way(here, (i) => !closed[i], (i) => dry(i) && owner[i] === p.tribe) || (tile[t.home] ? null : way(here, (i) => !closed[i], (i) => i === t.home));
            if (path?.length) {
                p.path = path;
                return;
            }
            if (here === t.home || !path) { // here it will be
                if (around(here, 3).some((i) => closed[i])) {
                    const spot = freeSpot();
                    if (spot >= 0) {
                        t.home = spot;
                        const go = way(here, () => true, (i) => i === spot);
                        if (go)
                            p.path = go;
                    }
                }
                else {
                    t.home = here;
                    raise(here, 3.4, p.tribe);
                    set(here, GRASS, p.tribe);
                }
            }
            return;
        }
        const c = count(p.tribe), jobs = [];
        if (c.ripe && (t.food < c.people * 8 || random() < 0.4))
            jobs.push('harvest');
        if (c.fields < c.people * 1.7 && c.grass)
            jobs.push('plow');
        if (t.wood >= 8 && c.room < c.people + 3)
            jobs.push('build');
        if (t.wood < 14 && c.trees)
            jobs.push('chop');
        // the sea is slow work, and slower the bigger the island is: it grows for hours, a little at a time
        if (people.filter((o) => o.tribe === p.tribe && o.job === 'reclaim').length < (c.grass < 14 ? 3 : 2))
            jobs.push('reclaim');
        if (t.wood >= 16 && random() < 0.3)
            jobs.push('build');
        if (c.port < 0 && c.houses >= 2 && t.wood >= 8)
            jobs.unshift('port');
        if (t.stage >= 3 && c.airfield < 0 && t.wood >= 12)
            jobs.unshift('airfield');
        if (c.trees < c.land / 7 && c.grass > 6)
            jobs.push('plant');
        jobs.push('wander');
        const mine = (i) => owner[i] === p.tribe && !claimed.has(i) && !fire.has(i), centre = (i, r) => Math.hypot(col(i) - col(t.home), row(i) - row(t.home)) < r;
        const side = random() < 0.5 ? 1 : 0, likes = {
            harvest: (i) => mine(i) && tile[i] === FIELD && level[i] >= RIPE,
            plow: (i) => mine(i) && tile[i] === GRASS && !centre(i, 2) && near4(i).some((n) => tile[n] === FIELD || (random() < 0.06 && tile[n] === GRASS)),
            chop: (i) => mine(i) && tile[i] === TREE && level[i] >= GROWN,
            // a street stays free between two rows of houses
            build: (i) => mine(i) && (c.room < c.people + 3 || c.room >= c.houses * 7 ? tile[i] === GRASS && row(i) % 2 === row(t.home) % 2 && i !== t.home && centre(i, 3 + Math.sqrt(c.houses) * 1.4) : tile[i] === HOUSE && level[i] < 2),
            reclaim: (i) => owner[i] === p.tribe && random() < 0.3 && shoreFor(i, p.tribe) !== undefined,
            port: (i) => mine(i) && tile[i] === SAND && near4(i).some((n) => wet(n) && near4(n).filter(wet).length > 2),
            airfield: (i) => mine(i) && tile[i] === GRASS && !centre(i, 3) && near4(i).every((n) => tile[n] > 0 && tile[n] !== HOUSE),
            plant: (i) => mine(i) && tile[i] === GRASS && !centre(i, 4) && (col(i) + row(i)) % 2 === side,
        };
        for (const job of jobs) {
            if (job === 'wander') {
                let i = here;
                const path = [];
                for (let n = 0; n < 4; n++) {
                    const next = near4(i).filter((k) => tile[k] && tile[k] !== HOUSE);
                    if (!next.length)
                        break;
                    path.unshift(i = pickOne(next));
                }
                p.path = path;
                p.work = 1 + random() * 3;
                return;
            }
            const path = way(here, dry, likes[job]);
            if (!path)
                continue;
            const end = path[0] ?? here, target = job === 'reclaim' ? shoreFor(end, p.tribe) : end;
            if (target === undefined)
                continue;
            claimed.add(target);
            p.job = job;
            p.at = target;
            p.path = path;
            p.work = { harvest: 2, plow: 3, chop: 4, build: 7, reclaim: 12 + c.land / 12, plant: 2, port: 9, airfield: 12 }[job];
            return;
        }
    }
    function finish(p) {
        const t = tribeOf(p.tribe), i = p.at, job = p.job, c = count(p.tribe);
        drop(p);
        if (!t || i < 0)
            return;
        if (job === 'harvest' && tile[i] === FIELD && level[i] >= RIPE) {
            t.food = Math.min(t.food + 5, 60 + c.houses * 25);
            set(i, FIELD);
        }
        if (job === 'plow' && tile[i] === GRASS)
            set(i, FIELD);
        if (job === 'chop' && tile[i] === TREE) {
            t.wood += 4;
            set(i, GRASS);
        }
        if (job === 'build' && tile[i] === GRASS && t.wood >= 8) {
            t.wood -= 8;
            set(i, HOUSE);
        }
        else if (job === 'build' && tile[i] === HOUSE && t.wood >= 12 && level[i] < 2) {
            t.wood -= 12;
            set(i, HOUSE, p.tribe, level[i] + 1);
        }
        if (job === 'port' && tile[i] === SAND && c.port < 0 && t.wood >= 8) {
            t.wood -= 8;
            c.port = i;
            set(i, PORT);
        }
        if (job === 'airfield' && tile[i] === GRASS && c.airfield < 0 && t.wood >= 12) {
            t.wood -= 12;
            c.airfield = i;
            set(i, AIRFIELD);
        }
        if (job === 'reclaim' && !tile[i])
            set(i, SAND, p.tribe);
        if (job === 'plant' && tile[i] === GRASS)
            set(i, TREE);
    }
    function move(p, dt) {
        p.ox = p.x;
        p.oy = p.y;
        if (p.held) {
            if ((p.work -= dt) <= 0)
                self.release(p);
            return;
        }
        p.moodFor -= dt;
        if (p.moodFor <= 0)
            p.mood = '';
        p.afraid = Math.max(0, p.afraid - dt);
        if (p.path.length) {
            const next = p.path[p.path.length - 1], to = mid(next), here = at(p.x, p.y);
            if (closed[next] && !(here >= 0 && closed[here])) {
                drop(p);
                return;
            }
            const sea = here < 0 || !tile[here], far = Math.hypot(to.x - p.x, to.y - p.y), step = dt * (sea ? SAIL : SPEED) * (p.afraid ? 2.2 : 1);
            if (Math.abs(to.x - p.x) > 1)
                p.dir = Math.sign(to.x - p.x);
            if (far <= step) {
                p.x = to.x;
                p.y = to.y;
                p.path.pop();
                if (sea && tile[next])
                    drop(p);
            } // ashore
            else {
                p.x += (to.x - p.x) / far * step;
                p.y += (to.y - p.y) / far * step;
                if (!sea && !tile[next] && p.job)
                    drop(p);
            }
            return;
        }
        p.work -= dt;
        if (p.work <= 0) {
            if (p.job)
                finish(p);
            else
                think(p);
            if (p.work <= 0)
                p.work = 0.4 + random();
        }
    }
    function everySecond(weather) {
        const wet0 = weather ? Math.min(1, weather.rain + weather.storm) : 0, slow = weather ? weather.snow : 0;
        const showers = effects.filter((e) => e.kind === 'rain'), rained = (i) => showers.some((e) => Math.hypot(mid(i).x - e.x, mid(i).y - e.y) < 5 * TILE);
        for (let i = 0; i < SIZE; i++) {
            const kind = tile[i];
            if (kind === FIELD || kind === TREE) {
                const top = kind === FIELD ? RIPE : GROWN, was = level[i];
                if (was >= top)
                    continue;
                const gain = 1 + 1.5 * wet0 - 0.7 * slow + (rained(i) ? 5 : 0), now = Math.min(top, was + Math.floor(gain) + (random() < gain % 1 ? 1 : 0));
                if (Math.floor(was / 20) !== Math.floor(now / 20) || now === top)
                    set(i, kind, owner[i], now);
                else
                    level[i] = now;
            }
            else if (kind === SAND && random() < 0.03 && near4(i).every((n) => tile[n]))
                set(i, GRASS);
        }
        for (const [i, left] of [...fire]) {
            if (rained(i) || random() < wet0 * 0.4) {
                fire.delete(i);
                continue;
            }
            if (left > 1)
                fire.set(i, left - 1);
            else if (tile[i] === FIELD) {
                set(i, FIELD);
                fire.delete(i);
            }
            else
                set(i, tile[i] === PORT ? SAND : GRASS);
            if (random() < 0.16)
                ignite(pickOne(near4(i)));
        }
        takeCensus();
        fleets.everySecond();
        for (const t of [...tribes]) {
            const c = count(t.id);
            if (!c.people) {
                tribes = tribes.filter((o) => o !== t);
                for (let i = 0; i < SIZE; i++)
                    if (owner[i] === t.id)
                        set(i, WATER);
                continue;
            } // the sea takes what nobody keeps
            if (c.land && (!tile[t.home] || owner[t.home] !== t.id)) {
                const p = people.find((o) => o.tribe === t.id), start = at(p.x, p.y), path = way(start, (i) => !closed[i], (i) => owner[i] === t.id && tile[i] > SAND);
                if (path)
                    t.home = path[0] ?? start;
            }
            else if (!c.land && closed[t.home]) {
                const spot = freeSpot();
                if (spot >= 0)
                    t.home = spot;
            }
            t.food = Math.max(0, t.food - c.people / 25);
            t.hungry = t.food > 0 ? 0 : t.hungry + 1;
            if (t.hungry > 25 && c.people > 2) {
                t.hungry = 0;
                leave(pickOne(people.filter((p) => p.tribe === t.id && !p.held)));
            }
            if (--t.next > 0)
                continue;
            t.next = 14 + random() * 12;
            const own = people.filter((p) => p.tribe === t.id);
            if (tile[t.home] && c.people < Math.min(40, c.room + 2) && t.food > c.people * 2 && people.length < PEOPLE)
                people.push(born(t.id, t.home));
            else if (c.people >= 16 && tribes.length < TRIBES.length && random() < 0.35) { // three of them look for another place
                const spot = freeSpot(), young = spot < 0 ? null : newTribe(spot);
                if (young)
                    for (const p of own.filter((o) => !o.held).slice(-3)) {
                        drop(p);
                        p.tribe = young.id;
                        const path = way(at(p.x, p.y), (i) => !closed[i], (i) => i === spot);
                        if (path)
                            p.path = path;
                    }
            }
        }
        if (tribes.length < 2)
            settle(1);
    }
    function leave(p) { if (p) {
        drop(p);
        people = people.filter((o) => o !== p);
    } }
    function ignite(i) { if (i >= 0 && tile[i] >= TREE && !fire.has(i))
        fire.set(i, 7); }
    function scare(x, y, r) {
        for (const p of people)
            if (!p.held && Math.hypot(p.x - x, p.y - y) < r) {
                const here = at(p.x, p.y);
                drop(p);
                p.afraid = 4;
                p.mood = '!';
                p.moodFor = 2.5;
                if (here >= 0 && tile[here])
                    p.path = way(here, dry, (i) => Math.hypot(mid(i).x - x, mid(i).y - y) > r) || [];
            }
    }
    /** What a cannon ball or a bomb does to a tile. */
    function damage(i) {
        const { x, y } = mid(i);
        scare(x, y, 3 * TILE);
        if (tile[i] === PORT) {
            if (random() < 0.3)
                set(i, SAND);
            else
                effects.push({ kind: 'puff', x, y, age: 0, lasts: 0.6 });
            return;
        }
        if (tile[i] === FIELD)
            set(i, FIELD);
        else
            ignite(i);
        effects.push({ kind: 'puff', x, y, age: 0, lasts: 0.6 });
        const hurt = people.find((p) => !p.held && owner[i] === p.tribe && Math.hypot(p.x - x, p.y - y) < 1.5 * TILE);
        if (hurt && random() < 0.35)
            leave(hurt);
    }
    const fleets = createFleets({
        tile, owner, closed, random, near4, around, at, mid, tribes: () => tribes, tribeOf, count, set, show: (e) => { effects.push(e); }, damage, scare,
        join(loser, winner) {
            for (const p of people)
                if (p.tribe === loser) {
                    drop(p);
                    p.tribe = winner;
                }
            for (let i = 0; i < SIZE; i++)
                if (owner[i] === loser) {
                    if (tile[i] === PORT)
                        set(i, SAND, winner);
                    else if (tile[i] === AIRFIELD)
                        set(i, GRASS, winner);
                    else {
                        owner[i] = winner;
                        touch(i);
                    }
                }
            tribes = tribes.filter((t) => t.id !== loser);
            takeCensus();
        },
    });
    let did = [];
    const self = {
        /** What a viewer does has a name, and is done once only: it can come twice, by itself and as part of a world. */
        once(name) { if (did.includes(name))
            return false; did.push(name); if (did.length > 300)
            did.shift(); return true; },
        tile, level, owner, fire, dirty,
        get people() { return people; }, get tribes() { return tribes; }, get effects() { return effects; },
        count, tribeOf, at, mid, fleets,
        /** Where a session or the Datacenter is, nobody else can be: what is there goes under. */
        cover(isClosed) {
            for (let i = 0; i < SIZE; i++) {
                const { x, y } = mid(i);
                closed[i] = isClosed(x, y) ? 1 : 0;
                if (closed[i] && tile[i])
                    set(i, WATER);
            }
            for (const p of people) {
                const here = at(p.x, p.y);
                if (p.at >= 0 && closed[p.at])
                    drop(p);
                if (here >= 0 && closed[here]) {
                    drop(p);
                    p.mood = '!';
                    p.moodFor = 4;
                    p.work = 0;
                }
            }
            if (!begun) {
                begun = true;
                settle(4 - tribes.length);
            }
            takeCensus();
        },
        step(dt, weather) {
            if (!begun)
                return;
            for (let left = Math.min(dt, CATCH_UP); left > 0; left -= STEP) {
                const d = Math.min(STEP, left);
                for (const e of effects)
                    e.age += d;
                for (const e of effects)
                    if (e.kind === 'meteor' && e.age >= e.lasts) {
                        e.kind = 'boom';
                        e.age = 0;
                        e.lasts = 0.9;
                        hit(e.x, e.y);
                    }
                effects = effects.filter((e) => e.age < e.lasts);
                for (const p of people) {
                    p.age += d;
                    move(p, d);
                }
                fleets.step(weather?.storm || 0);
                for (const p of people.filter((o) => o.age > o.life && !o.held))
                    leave(p);
                if ((second += d) >= 1) {
                    second -= 1;
                    everySecond(weather);
                }
            }
        },
        /** Something the viewer does at a place. False: nothing can happen there. */
        use(tool, x, y) {
            const i = at(x, y);
            if (i < 0 || closed[i])
                return false;
            const show = (kind, lasts) => effects.push({ kind, x, y, age: 0, lasts });
            const t = tribeOf(owner[i]) || tribes.find((o) => Math.hypot(mid(o.home).x - x, mid(o.home).y - y) < 12 * TILE);
            if (tool === 'rain')
                show('rain', 12);
            if (tool === 'bolt') {
                show('bolt', 0.5);
                for (const k of around(i, 1))
                    ignite(k);
                scare(x, y, 4 * TILE);
            }
            if (tool === 'meteor') {
                show('meteor', 0.9);
                scare(x, y, 7 * TILE);
            }
            if (tool === 'food') {
                if (!t)
                    return false;
                t.food += 25;
                show('food', 3);
                for (const p of people)
                    if (p.tribe === t.id) {
                        p.mood = 'hi';
                        p.moodFor = 3;
                    }
            }
            if (tool === 'war') {
                if (!t || !fleets.incite(t.id))
                    return false;
                for (const p of people)
                    if (p.tribe === t.id) {
                        p.mood = '!';
                        p.moodFor = 3;
                    }
            }
            if (tool === 'peace') {
                if (!t || !fleets.pacify(t.id))
                    return false;
                for (const p of people)
                    if (p.tribe === t.id) {
                        p.mood = 'hi';
                        p.moodFor = 3;
                    }
            }
            if (tool === 'people') {
                if (people.length >= PEOPLE + 20)
                    return false;
                if (tile[i]) {
                    for (let n = 0; n < 3; n++)
                        people.push(born(owner[i], i));
                }
                else {
                    const young = around(i, 5).every((k) => !tile[k] && !closed[k]) ? newTribe(i) : null;
                    if (!young)
                        return false;
                    raise(i, 4, young.id);
                    set(i, GRASS, young.id);
                    for (let n = 0; n < 4; n++)
                        people.push(born(young.id, i, 200));
                }
            }
            if (tool === 'land') {
                const id = t?.id || tribes[0]?.id;
                if (!id)
                    return false;
                for (const k of around(i, 1.5))
                    if (!tile[k])
                        set(k, SAND, id);
            }
            if (tool === 'sea')
                for (const k of around(i, 1.5))
                    if (tile[k])
                        set(k, WATER);
            takeCensus();
            return true;
        },
        personAt(x, y, slop) {
            let best, near = slop;
            for (const p of people) {
                const d = Math.hypot(p.x - x, p.y - 5 - y);
                if (d < near) {
                    near = d;
                    best = p;
                }
            }
            return best;
        },
        poke(p) { scare(p.x, p.y, 10); },
        /** Has to be said again now and then: else they are let go. */
        hold(p) { drop(p); p.held = true; p.mood = '!'; p.moodFor = 1e9; p.work = HOLD; },
        /** Let go: on land the tribe of that land has one more, at sea it takes a boat. */
        release(p) { p.held = false; p.moodFor = 2; p.work = 0.3; const i = at(p.x, p.y); if (i >= 0 && tile[i] && tribeOf(owner[i]))
            p.tribe = owner[i]; },
        save(now) {
            const s = { v: 2, at: now, tile: pack(tile), level: pack(level), owner: pack(owner), tribes, people, rng, ids, second, fire: [...fire], effects, census: [...census], done: did, fleets: fleets.save() };
            return JSON.stringify(s);
        },
        /** Go on where it was left. Returns the seconds that have passed since. */
        load(text, now) {
            try {
                const s = JSON.parse(text || 'null');
                if ((s?.v !== 1 && s?.v !== 2) || !Array.isArray(s.tribes) || !Array.isArray(s.people) || !unpack(s.tile, was[0]) || !unpack(s.level, was[1]) || !unpack(s.owner, was[2]))
                    throw 0;
                for (let i = 0; i < SIZE; i++)
                    if (tile[i] !== was[0][i] || owner[i] !== was[2][i] || Math.floor(level[i] / 20) !== Math.floor(was[1][i] / 20) || (level[i] >= RIPE) !== (was[1][i] >= RIPE) || (level[i] >= GROWN) !== (was[1][i] >= GROWN))
                        touch(i);
                tile.set(was[0]);
                level.set(was[1]);
                owner.set(was[2]);
                tribes = s.tribes.filter((t) => t.id > 0 && t.id <= TRIBES.length && typeof t.name === 'string' && [t.home, t.food, t.wood, t.next].every(Number.isFinite)).map((t) => ({ ...t, gold: t.gold || 0, know: t.know || 0, stage: Math.min(3, Math.max(0, Math.floor(t.stage || 0))) }));
                fleets.load(s.v === 2 ? s.fleets : undefined);
                fire.clear();
                claimed.clear();
                effects = [];
                if (s.v === 1)
                    people = s.people.filter((p) => p.every(Number.isFinite) && at(p[1], p[2]) >= 0).map(([tribe, x, y, age, life]) => ({ ...born(tribe, 0, age), x, y, life }));
                else {
                    people = s.people.filter((p) => [p.id, p.tribe, p.x, p.y, p.at, p.work, p.age, p.life].every(Number.isFinite) && Array.isArray(p.path) && at(p.x, p.y) >= 0);
                    for (const p of people)
                        if (p.at >= 0)
                            claimed.add(p.at);
                    for (const [i, left] of s.fire)
                        fire.set(i, left);
                    effects = s.effects;
                    census = new Map(s.census.map(([id, c]) => [id, { ...nobody(), ...c }]));
                    ids = s.ids;
                    second = s.second;
                    rng = s.rng;
                    did = Array.isArray(s.done) ? s.done : [];
                }
                return Math.max(0, (now - s.at) / 1000);
            }
            catch {
                fleets.load(undefined);
                tile.fill(0);
                level.fill(0);
                owner.fill(0);
                tribes = [];
                people = [];
                effects = [];
                fire.clear();
                claimed.clear();
                for (let n = (COLS / CHUNK) * (ROWS / CHUNK); n-- > 0;)
                    dirty.add(n);
                return 0;
            }
        },
    };
    function hit(x, y) {
        const i = at(x, y);
        if (i < 0)
            return;
        for (const k of around(i, 4)) {
            if (tile[k] && Math.hypot(col(k) - col(i), row(k) - row(i)) < 2.4)
                set(k, WATER);
            else
                ignite(k);
        }
        for (const p of people)
            if (!p.held && Math.hypot(p.x - x, p.y - y) < 3 * TILE)
                drop(p);
    }
    return self;
}
