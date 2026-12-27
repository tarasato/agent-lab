// What a computer node sounds like while it works: one old machine for each kind of work. A machine is a
// few parts that are struck and rattle, painted once into a loop in the pattern in which they are heard.
// How the disk, the keyboard and the printer ring was measured on recordings of real ones; none is played.
export const RATE = 32000;
/** Add a tone that fades away (`fade`, 1/s): each sample follows from the two before it. */
export function ring(into, hz, loud, fade = 0, turn = 0) {
    const step = 2 * Math.PI * hz / RATE, less = Math.exp(-fade / RATE), k = 2 * less * Math.cos(step), l = less * less;
    let a = loud * Math.sin(turn - step) / less, b = loud * Math.sin(turn);
    for (let i = 0; i < into.length; i++) {
        into[i] += b;
        const next = k * b - l * a;
        a = b;
        b = next;
    }
}
function tools(random, seconds) {
    const between = (lo, hi) => lo + random() * (hi - lo);
    const pick = (list) => list[Math.floor(random() * list.length)];
    const wave = new Float32Array(Math.round(seconds * RATE)), starts = [];
    const part = (length, f) => {
        const p = new Float32Array(Math.ceil(length * RATE));
        for (let i = 0; i < p.length; i++)
            p[i] = f(i / RATE);
        return p;
    };
    /** Dull noise: `high` of what is new gets in, `low` of what is left goes out again. */
    const hiss = (high, low = 0) => { let a = 0, b = 0; return () => { a += high * (between(-1, 1) - a); b += low * (a - b); return a - b; }; };
    const put = (sound, at, loud = 1) => {
        // What runs over the end of the loop goes on at its start.
        const n = wave.length;
        for (let i = 0, j = Math.round(at * RATE) % n; i < sound.length; i++) {
            wave[j] += loud * sound[i];
            if (++j === n)
                j = 0;
        }
    };
    return {
        wave, starts, between, pick, part, hiss, put,
        /**
         * A part that is struck: a crack of noise that dies within a few thousandths of a second (`dull`, 1/s),
         * the answer of the room after it, and a rattle. Every pitch of the rattle is a handful of close ones,
         * so that it is a clack and not a note. No two hits are the same: there are a few `kinds` of each.
         */
        struck: (rings, crack, { dull = 400, room = 0.12, tail = 45, bright = 0.6, kinds = 7 } = {}) => Array.from({ length: kinds }, () => {
            const noise = hiss(Math.min(0.95, bright * between(0.75, 1.3)), 0.08);
            let snap = crack, answer = crack * room;
            const hit = part(4 / Math.min(tail, ...rings.map(r => r[1])), () => { snap *= 1 - dull / RATE; answer *= 1 - tail / RATE; return noise() * (snap + answer); });
            for (const [hz, fade, loud] of rings)
                for (let k = 0; k < 5; k++)
                    ring(hit, hz * between(0.72, 1.35), 0.55 * loud * between(0.5, 1), fade * between(0.7, 1.4), between(0, 6.28));
            return hit;
        }),
        /** A small motor: it hums and hisses. */
        motor(length, hz, loud) {
            const noise = hiss(0.4), p = part(length, () => 2 * noise());
            for (const [k, part] of [[1, 1], [2, 0.6], [3, 0.5]])
                ring(p, hz * k, part);
            return p.map((v, i) => loud * v * Math.min(1, i / (0.02 * RATE), (p.length - i) / (0.03 * RATE)));
        },
        /**
         * The machine stands in a case on a desk: many small echoes within a few hundredths of a second. `level`
         * makes all machines about as loud, and the hardest hits are rounded off so that they never distort.
         */
        boxed(size, echo, level) {
            const dry = wave.slice();
            for (let i = 0; i < 20; i++) {
                const at = size * (i + random()) / 20;
                put(dry, 0.002 + at, echo * between(-0.5, 0.5) * Math.exp(-3 * at / size));
            }
            for (let i = 0; i < wave.length; i++)
                wave[i] = 0.42 * Math.tanh(level * wave[i] / 0.42);
            return { wave, starts };
        },
    };
}
/** The machines by the station of their work. What is not here has only the beep. */
export const machines = {
    /** Read: a hard disk. Its arm jumps from track to track over the whirr of the platters. */
    microscope(random) {
        const { wave, starts, between, pick, part, hiss, struck, put, boxed } = tools(random, 9);
        const arm = struck([[2450, 560, 1], [3700, 800, 0.5], [1250, 420, 0.25], [240, 210, 0.18]], 0.6, { dull: 1100, room: 0.1 });
        for (let at = 0; at < 8.7;) {
            starts.push(at);
            const pace = between(0.01, 0.026), loud = between(0.5, 1);
            for (let n = between(4, 24); n > 0; n--) {
                const jump = loud * between(0.35, 1);
                put(pick(arm), at, jump);
                put(pick(arm), at + between(0.004, 0.007), -0.6 * jump);
                at += pace * between(0.7, 1.5);
            }
            at += between(0.05, 0.4);
        }
        const air = hiss(0.16, 0.02);
        put(part(9, () => 0.22 * air()), 0);
        for (const [hz, loud] of [[75, 0.02], [150, 0.025], [5400, 0.003]])
            ring(wave, hz, loud);
        return boxed(0.03, 0.5, 0.27);
    },
    /** Edit: a keyboard with a spring under every key. */
    computer(random) {
        const { starts, between, pick, struck, put, boxed } = tools(random, 11);
        const key = struck([[9500, 450, 0.6], [1500, 330, 0.45], [268, 80, 0.21], [192, 45, 0.16]], 1.6, { dull: 1600, room: 0.14, tail: 41 });
        const space = struck([[5900, 340, 0.6], [930, 250, 0.45], [166, 60, 0.21], [119, 34, 0.16]], 1.3, { dull: 1200, room: 0.14, tail: 41, bright: 0.45, kinds: 3 });
        const back = struck([[11000, 590, 0.5], [5000, 430, 0.36], [920, 105, 0.17], [660, 58, 0.13]], 1.1, { dull: 2000, room: 0.14, tail: 41, bright: 0.66 });
        for (let at = 0; at < 10.5;) {
            starts.push(at);
            const pace = between(0.1, 0.155);
            for (let word = between(2, 9); word > 0; word--) {
                const loud = 0.5 + 0.5 * random() ** 1.5;
                // The finger lands, the key goes down (the last one of a word is the space bar) and comes back up.
                put(pick(back), at, 0.28 * loud);
                put(pick(word <= 1 ? space : key), at + between(0.013, 0.019), loud);
                put(pick(back), at + between(0.075, 0.13), between(0.15, 0.38) * loud);
                at += pace * between(0.55, 1.5);
            }
            if (random() < 0.3)
                at += between(0.25, 0.6);
        }
        return boxed(0.035, 0.25, 0.56);
    },
    /** Run: a rack of relays that click through a program. */
    flask(random) {
        const { starts, between, pick, struck, put, boxed } = tools(random, 10);
        const relays = [0.8, 1, 1.2, 1.45].map(size => struck([[1950 * size, 320, 0.77], [9000, 360, 1], [11000, 400, 0.4], [590 * size, 62, 0.18]], 0.6, { dull: 770, room: 0.115, tail: 38, kinds: 3 }));
        for (let at = 0; at < 9.5;) {
            starts.push(at);
            // Now and then one of them hunts for a free line: a quick rattle.
            const hunt = random() < 0.35, tick = hunt ? between(0.021, 0.028) : between(0.062, 0.085), relay = Math.floor(between(0, 4));
            const steps = hunt ? 'x'.repeat(between(7, 15)) : pick(['x.xx.x.x', 'xx.x.xx.x.x.', 'xxxxxxxx', 'x..x.xx.', 'xxx.xxx.xx.x']);
            for (const [i, step] of [...steps].entries())
                if (step === 'x') {
                    const first = !hunt && i % 4 === 0, hit = pick(relays[(relay + (first ? 1 : 0)) % 4]), loud = first ? 1 : between(0.6, 0.85), from = at + i * tick;
                    put(hit, from, loud);
                    put(hit, from + 0.0033, -0.45 * loud);
                    put(hit, from + 0.0059, 0.2 * loud); // the contacts bounce
                }
            at += steps.length * tick + between(0.1, 0.45);
        }
        return boxed(0.03, 0.3, 0.39);
    },
    /** Test: a dot-matrix printer. Its needles buzz along a line, the paper moves up, the head runs back. */
    centrifuge(random) {
        const { starts, between, pick, struck, motor, put, boxed } = tools(random, 10);
        const needle = struck([[5400, 930, 1], [4300, 1570, 0.6], [1460, 690, 0.44], [480, 510, 0.18]], 1.5, { dull: 1800, room: 0.1, tail: 110, bright: 0.92 });
        const feed = struck([[420, 260, 0.6], [1300, 420, 0.6], [2700, 700, 0.5]], 0.8, { dull: 700, room: 0.1 });
        // 72 letters a second, each eight columns of needles and a gap of two
        const letters = Array.from({ length: 12 }, () => Array.from({ length: 8 }, () => random() < 0.26 ? 0 : between(0.3, 1))), column = 1 / 720;
        for (let at = 0; at < 9;) {
            starts.push(at);
            const from = at;
            for (let words = Math.round(between(3, 8)); words > 0; words--) {
                for (let n = between(3, 9); n > 0; n--, at += 10 * column)
                    for (const [i, pins] of pick(letters).entries())
                        if (pins)
                            put(pick(needle), at + (i + between(-0.045, 0.045)) * column, pins);
                at += column * between(10, 30);
            }
            const back = between(0.14, 0.24);
            put(motor(at - from, 210, 0.12), from);
            for (let i = 0; i < 7; i++)
                put(pick(feed), at + 0.02 + i / 95, 0.9);
            put(motor(back, 340, 0.24), at + 0.11);
            at += 0.11 + back + between(0.03, 0.3);
        }
        return boxed(0.023, 0.5, 0.12);
    },
    /** Web: a modem. It whistles, warbles and hisses down the line. */
    antenna(random) {
        const { starts, between, part, hiss, put, boxed } = tools(random, 10);
        const edge = (t, length) => Math.min(1, t / 0.006, (length - t) / 0.01);
        for (let at = 0; at < 9.2;) {
            starts.push(at);
            const [low, high] = random() < 0.5 ? [1070, 1270] : [2025, 2225], hello = between(0.12, 0.3), talk = between(0.35, 0.8), noise = between(0.25, 0.7);
            put(part(hello, t => 0.4 * edge(t, hello) * Math.sin(2 * Math.PI * high * t)), at);
            let phase = 0, bit = high, next = 0;
            put(part(talk, t => {
                if (t >= next) {
                    bit = random() < 0.5 ? low : high;
                    next += 1 / 150;
                }
                phase += 2 * Math.PI * bit / RATE;
                return 0.45 * edge(t, talk) * Math.sin(phase);
            }), at + hello);
            const line = hiss(0.42, 0.12);
            put(part(noise, t => edge(t, noise) * (1.2 * line() + 0.12 * Math.sin(2 * Math.PI * 1800 * t))), at + hello + talk);
            at += hello + talk + noise + between(0.05, 0.35);
        }
        return boxed(0.03, 0.5, 0.077);
    },
    /** MCP: a floppy disk drive. The disk turns, the head steps over its tracks. */
    tube(random) {
        const { wave, starts, between, pick, part, hiss, struck, put, boxed } = tools(random, 9.6);
        const step = struck([[240, 330, 0.17], [830, 235, 0.4], [2580, 385, 0.58], [4600, 705, 0.93]], 0.75, { dull: 570, room: 0.1, tail: 40, bright: 0.64 });
        for (let at = 0; at < 9;) {
            starts.push(at);
            const long = random() < 0.4, pace = 1 / (long ? 150 : 93);
            for (let groups = long ? 1 : Math.round(between(2, 4)); groups > 0; groups--) {
                const n = long ? between(20, 60) : between(3, 9);
                for (let i = 0; i < n; i++)
                    put(pick(step), at + i * pace * between(0.97, 1.03), 0.9);
                at += n * pace + between(0.02, 0.046);
            }
            at += between(0.08, 0.4);
        }
        const air = hiss(0.11, 0.02);
        put(part(9.6, t => 0.19 * air() * (1 + 2 * Math.max(0, Math.sin(10 * Math.PI * t)) ** 3)), 0);
        ring(wave, 60, 0.05);
        return boxed(0.018, 0.7, 0.14);
    },
    /** Ship: a reel of tape. A clunk, and it winds, faster and faster, until the brake stops it. */
    rocket(random) {
        const { starts, between, pick, part, hiss, struck, put, boxed } = tools(random, 12.4);
        const brake = struck([[150, 150, 0.6], [430, 220, 0.7], [1500, 420, 0.8], [3200, 700, 0.6]], 1.1);
        const whine = new Float32Array(1024);
        for (const [k, loud] of [[1, 1], [2, 0.3], [3, 0.12], [7, 0.15], [12, 0.18], [19, 0.05]])
            ring(whine, k * RATE / 1024, loud);
        for (let at = 0; at < 11.6;) {
            starts.push(at);
            const wind = between(1.1, 2.5), top = between(0.9, 1.1), air = hiss(0.22, 0.037);
            let phase = 0, turn = 0;
            put(pick(brake), at);
            put(pick(brake), at + 0.035, 0.5);
            put(part(wind, t => {
                const on = Math.min(1, t / 0.18, (wind - t) / 0.09), speed = on ** 0.6 * top * (0.8 + 0.25 * t / wind);
                phase += 210 * speed / RATE;
                turn += 18 * speed / RATE;
                return on * (1 + 0.07 * Math.sin(2 * Math.PI * turn)) * (0.058 * whine[Math.floor(phase * 1024) & 1023] + 0.39 * air());
            }), at + 0.05);
            put(pick(brake), at + 0.05 + wind, 1.1);
            at += wind + between(0.15, 0.4);
        }
        return boxed(0.045, 0.4, 0.4);
    },
};
