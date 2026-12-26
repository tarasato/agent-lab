// The sound of the place the camera looks at: the sea, a town by day or by night, the Datacenter. A computer
// node is quiet until something works there: then its speaker beeps as its lines blink, and the machine for
// that kind of work runs (machines.ts). Made from noise and a few oscillators, there are no audio files. The
// slow movement of each bed runs on the audio thread, so it goes on in a tab in the background.
import { machines, RATE } from './machines.js';
export const beds = ['sea', 'wind', 'town', 'night', 'rack'];
const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
/** A place is heard in full when it takes this part of the screen. */
const FULL = 0.4;
/** What is heard at a view of the map: each place by its share of the screen, the sea around them. */
export function hear(view, places) {
    const zero = () => Object.fromEntries(beds.map(b => [b, 0]));
    const mix = { gain: zero(), pan: zero(), busy: zero(), at: {} };
    let land = 0, sea = 1, node = 0;
    for (const p of places) {
        const left = Math.max(p.x, view.x), right = Math.min(p.x + p.w, view.x + view.w);
        const top = Math.max(p.y, view.y), bottom = Math.min(p.y + p.h, view.y + view.h);
        if (left >= right || top >= bottom)
            continue;
        let share = (right - left) * (bottom - top) / (view.w * view.h);
        if (p.lead) {
            share = Math.max(share, Math.sqrt(share * FULL));
            sea = 0.5;
        }
        else if (p.lead === false)
            share *= 0.3;
        land += share;
        if (p.kind === 'node')
            node = Math.max(node, share);
        const side = (x) => 0.7 * clamp(2 * (x - view.x) / view.w - 1, -1);
        const pan = side((left + right) / 2), night = clamp(p.night ?? 0), busy = clamp(p.busy ?? 0);
        mix.at[p.sid] = { gain: Math.sqrt(clamp(share * 2 / FULL)), pan, kind: p.kind,
            work: p.work?.map(({ station, x, calls }) => ({ station, calls, pan: side(x) })) };
        const add = (bed, part) => { mix.gain[bed] += part; mix.pan[bed] += part * pan; mix.busy[bed] += part * busy; };
        if (p.kind === 'city') {
            add('town', share * (1 - night));
            add('night', share * night);
        }
        else if (p.kind === 'rack')
            add('rack', share);
    }
    for (const bed of beds)
        if (mix.gain[bed]) {
            mix.pan[bed] /= mix.gain[bed];
            mix.busy[bed] /= mix.gain[bed];
            mix.gain[bed] = clamp(mix.gain[bed] / FULL);
        }
    // Close to a computer node only its work is heard.
    mix.gain.sea = sea * clamp(1 - land) * clamp(1 - node / FULL);
    // High up there is more wind.
    mix.gain.wind = mix.gain.sea * 0.2 * clamp(view.w / 3000 - 0.6);
    return mix;
}
/** The bell of each tool in a town, all of one pentatonic scale: whatever plays together fits. */
const NOTES = {
    flask: 261.63, centrifuge: 293.66, console: 329.63, microscope: 392, computer: 440,
    rocket: 523.25, tube: 587.33, antenna: 659.26, summon: 783.99, talk: 880,
};
/** Seconds between two notes, at least. */
const NOTE_GAP = 0.11;
/** The beep of a PC that starts (Hz), and what its small speaker makes of a square wave: how loud each harmonic is. */
const BEEP = 896, SPEAKER = [0, 0.8, 0, 0.43, 0, 0.2, 0, 0.07, 0, 0.03];
/** Brings a bed to about -25 LUFS at full volume, so 15 dB below an alert at the volumes a new page starts with. */
const LOUD = 1.4;
export function createAmbience(ctx, out, level = 1, random = Math.random) {
    const rate = ctx.sampleRate, sources = [];
    const between = (lo, hi) => lo + random() * (hi - lo);
    const amp = (value) => { const g = ctx.createGain(); g.gain.value = value; return g; };
    const filter = (type, hz, q = 0.7, db = 0) => {
        const f = ctx.createBiquadFilter();
        f.type = type;
        f.frequency.value = hz;
        f.Q.value = q;
        f.gain.value = db;
        f.frequency.automationRate = 'k-rate'; // they only move slowly
        return f;
    };
    /** Connect in a row and return the last one. */
    const chain = (...nodes) => {
        nodes.reduce((a, b) => { a.connect(b); return b; });
        return nodes[nodes.length - 1];
    };
    const tone = (type, hz) => {
        const o = ctx.createOscillator();
        o.type = type;
        o.frequency.value = hz;
        o.start();
        sources.push(o);
        return o;
    };
    const loop = (buffer, speed = 1) => {
        const s = ctx.createBufferSource();
        s.buffer = buffer;
        s.loop = true;
        s.playbackRate.value = speed;
        s.start(0, random() * buffer.duration);
        sources.push(s);
        return s;
    };
    /** A slow wave of any shape (its value at 0…1 of the period), as a signal around its mean. */
    const cycle = (hz, shape) => {
        const cos = new Float32Array(16), sin = new Float32Array(16), start = random(), wave = ctx.createOscillator();
        let mean = 0;
        for (let i = 0; i < 128; i++) {
            const v = shape((i / 128 + start) % 1) / 128;
            mean += v;
            for (let k = 1; k < 16; k++) {
                cos[k] += 2 * v * Math.cos(Math.PI * k * i / 64);
                sin[k] += 2 * v * Math.sin(Math.PI * k * i / 64);
            }
        }
        wave.setPeriodicWave(ctx.createPeriodicWave(cos, sin, { disableNormalization: true }));
        wave.frequency.value = hz;
        wave.start();
        sources.push(wave);
        return { wave, mean };
    };
    /** Let a value wander around its middle, on two waves whose periods never line up. */
    const wander = (param, middle, depth, hz) => {
        param.value = middle;
        for (const [speed, share] of [[1, 0.6], [1.618, 0.4]])
            chain(cycle(hz * speed, at => Math.sin(2 * Math.PI * at)).wave, amp(depth * share)).connect(param);
    };
    /** A stereo loop, painted once. What runs over its end goes on at its start. */
    function texture(seconds, hz, paint) {
        const n = Math.round(seconds * hz), buffer = ctx.createBuffer(2, n, hz), left = buffer.getChannelData(0), right = buffer.getChannelData(1);
        paint((at, length, pan, wave) => {
            const l = Math.cos((pan + 1) * Math.PI / 4), r = Math.sin((pan + 1) * Math.PI / 4), from = Math.round(at * hz);
            for (let i = 0, end = length * hz; i < end; i++) {
                const v = wave(i / hz), j = (from + i) % n;
                left[j] += v * l;
                right[j] += v * r;
            }
        });
        return buffer;
    }
    /** Pink noise, different on both sides, its end faded into its start. */
    function noise(seconds) {
        const n = Math.round(seconds * rate), fade = Math.round(0.2 * rate), buffer = ctx.createBuffer(2, n, rate);
        for (const channel of [0, 1]) {
            const data = buffer.getChannelData(channel);
            let a = 0, b = 0, c = 0;
            for (let i = 0; i < n + fade; i++) {
                const w = random() * 2 - 1;
                a = 0.99765 * a + 0.099046 * w;
                b = 0.963 * b + 0.2965164 * w;
                c = 0.57 * c + 1.0526913 * w;
                const v = 0.16 * (a + b + c + 0.1848 * w);
                if (i < n)
                    data[i] = v;
                else {
                    const u = (i - n) / fade;
                    data[i - n] = data[i - n] * Math.sqrt(u) + v * Math.sqrt(1 - u);
                }
            }
        }
        return buffer;
    }
    const master = amp(0), ducked = amp(1);
    chain(master, filter('highpass', 48, 0.6), ducked, out);
    const hall = ctx.createConvolver();
    hall.buffer = texture(1.9, rate, add => { for (const side of [-1, 1]) {
        let v = 0;
        add(0, 1.88, side, t => { v += (random() * 2 - 1 - v) * (0.5 - 0.22 * t); return v * Math.exp(-t * 3.4); });
    } });
    chain(hall, amp(0.5), master);
    const hiss = noise(9.7);
    /** What each bed is made of. Some can show how busy it is there (0…1): that is what they return. */
    const build = {
        /**
         * Two trains of waves, one from each side. A wave rises, breaks (the louder the brighter) and
         * runs out, its foam a moment later. Below it all a deep roll.
         */
        sea(to) {
            const roll = amp(0.135);
            chain(loop(hiss, 0.62), filter('lowpass', 360, 0.4), roll, to);
            for (const [hz, side] of [[0.09, -0.4], [0.065, 0.4]]) {
                const { wave, mean } = cycle(hz, at => at < 0.28 ? (at / 0.28) ** 2.2 : Math.exp((0.28 - at) * 5));
                const height = amp(0), still = ctx.createConstantSource(), late = ctx.createDelay(1), pan = ctx.createStereoPanner();
                wander(wave.frequency, hz, 0.2 * hz, 0.31 * hz);
                wander(height.gain, 0.65, 0.35, 0.37 * hz);
                still.offset.value = mean;
                still.start();
                sources.push(still);
                wave.connect(height);
                still.connect(height);
                const wash = amp(0), foam = amp(0), band = filter('bandpass', 500, 0.45);
                height.connect(wash.gain);
                chain(height, amp(900)).connect(band.frequency);
                chain(height, amp(0.075)).connect(roll.gain);
                late.delayTime.value = 0.7;
                chain(height, late, amp(0.22)).connect(foam.gain);
                pan.pan.value = side;
                chain(pan, to);
                chain(loop(hiss, 1 + side / 4), band, wash, amp(0.45), pan);
                chain(loop(hiss, 1.2 + side / 4), filter('highpass', 2600, 0.5), filter('lowpass', 7000, 0.5), foam, pan);
            }
        },
        wind(to) {
            const band = filter('bandpass', 420, 3), gust = amp(0);
            wander(band.frequency, 430, 210, 0.043);
            wander(gust.gain, 0.5, 0.4, 0.067);
            chain(loop(hiss, 0.83), band, gust, amp(1.1), to);
        },
        /** A brook, and birds with their echo from the houses. */
        town(to) {
            const spread = () => random() + random() + random() - 1.5;
            const brook = texture(6.7, 24000, add => {
                // Bubbles, in bursts of about one size: a small one is higher and shorter.
                for (let i = 0; i < 240; i++) {
                    const at = 6.7 * (1 + random()), long = between(0.15, 0.8), size = 500 * 6 ** random(), side = between(-0.6, 0.6);
                    for (let k = 0; k < 12; k++) {
                        const hz = size * 2 ** (0.7 * spread()), decay = 0.065 * hz + 0.0021 * hz ** 1.5, loud = 0.6 * random() ** 2 * (500 / hz) ** 0.6;
                        add(at + long * spread(), 4 / decay, side, t => loud * Math.sin(2 * Math.PI * hz * t * (1 + 0.15 * decay * t)) * Math.exp(-decay * t));
                    }
                }
            });
            // Notes, seconds from one to the next, their length, how far they bend, and the steps of the tune.
            const songs = [[6, 0.13, 0.07, 0.3, [1]], [5, 0.19, 0.11, 0.35, [1, 1.26, 1.12, 1.5]], [2, 0.25, 0.22, 0.05, [1.25, 1]]];
            const birds = texture(23.9, 24000, add => {
                for (let i = 0; i < 9; i++) {
                    const [notes, pace, length, bend, steps] = songs[Math.floor(random() * songs.length)];
                    const at = (i + 0.7 * random()) * 23.9 / 9, side = between(-0.9, 0.9), loud = between(0.4, 1), base = between(2300, 3700);
                    for (let k = Math.floor(random() * notes / 2); k < notes; k++) {
                        const hz = base * steps[k % steps.length] * between(0.97, 1.03), turn = bend * between(-0.5, 0.5);
                        for (const [late, soft, other] of [[0, 1, 1], [0.09, 0.4, -1], [0.2, 0.25, 1], [0.36, 0.13, -1]])
                            add(at + k * pace + late, length, side * other, t => soft * loud * Math.sin(Math.PI * t / length) ** 2 * Math.sin(2 * Math.PI * hz * t * (1 + turn * t / length)));
                    }
                }
            });
            chain(loop(brook), amp(0.085), to);
            chain(loop(birds), amp(0.13), to);
            chain(loop(hiss, 1.1), filter('bandpass', 1500, 0.5), amp(0.05), to);
        },
        /** Crickets. */
        night(to) {
            const field = texture(12, 24000, add => {
                for (const [hz, chirps, side, loud] of [[4300, 29, -0.6, 1], [4750, 23, 0.55, 0.6], [3900, 18, 0.1, 0.4]])
                    for (let i = 0; i < chirps; i++) {
                        if ((1 + i / chirps + side) % 1 < 0.2)
                            continue; // each of them rests for a while
                        const at = (i + between(0.42, 0.58)) * 12 / chirps;
                        for (let k = 0; k < 4; k++)
                            add(at + k * 0.034, 0.018, side, t => loud * (0.6 + 0.13 * k) * Math.sin(Math.PI * t / 0.018) ** 2 * Math.sin(2 * Math.PI * hz * t));
                    }
            });
            chain(loop(field), amp(0.13), to);
            chain(loop(hiss, 0.7), filter('bandpass', 260, 0.8), amp(0.03), to);
        },
        /** A room full of fans that spin up with the CPU. */
        rack(to) {
            const push = amp(0), fans = [];
            for (const [hz, loud] of [[118, 0.8], [480, 0.6], [1210, 0.2]])
                for (const off of [1, 1.0035, 0.995]) {
                    const o = tone('sine', hz * off);
                    fans.push(o);
                    chain(o, amp(0.016 * loud), to);
                }
            chain(loop(hiss, 0.95), filter('highpass', 150, 0.5), filter('lowpass', 2000, 0.5), push, to);
            return (busy, seconds) => {
                glide(push.gain, 0.11 + 0.05 * busy, 3 * seconds);
                for (const f of fans)
                    glide(f.detune, 420 * busy - 100, 3 * seconds);
            };
        },
    };
    /** One strip per bed: built when it is first heard, and only plugged in while it can be heard. What is not costs nothing. */
    const strip = {};
    for (const bed of beds) {
        const gain = amp(0), pan = ctx.createStereoPanner();
        gain.connect(pan);
        strip[bed] = { gain, pan, until: 0 };
    }
    const goals = new WeakMap();
    const glide = (param, value, seconds) => {
        if (Math.abs((goals.get(param) ?? Infinity) - value) < 0.004)
            return;
        goals.set(param, value);
        param.cancelScheduledValues(ctx.currentTime);
        param.setTargetAtTime(value, ctx.currentTime, Math.max(0.001, seconds / 3));
    };
    let at = {}, crowd = 0, last = -1, stopped = false;
    /** Many at once play softer, so that a busy crew is a shimmer and not a hail. */
    const share = (fade) => { crowd = 1 + crowd * Math.exp(-(ctx.currentTime - last) / fade); last = ctx.currentTime; return Math.sqrt(crowd); };
    // ---------------------------------------------------------- a computer node
    let wave;
    /** What the speaker of each node plays now. */
    const speakers = new Map();
    const reels = new Map();
    /** The machines that run now, by node and station. */
    const running = new Map();
    function reel(station) {
        let r = reels.get(station);
        if (!r) {
            const { wave, starts } = machines[station](random), buffer = ctx.createBuffer(1, wave.length, RATE);
            buffer.getChannelData(0).set(wave);
            reels.set(station, r = { buffer, starts });
        }
        return r;
    }
    /** Start the machines of the work that goes on, stop the others. */
    function run() {
        const now = ctx.currentTime, on = new Set();
        const many = Object.values(at).reduce((n, { gain, work }) => n + gain * (work?.filter(w => machines[w.station]).length ?? 0), 0);
        for (const [sid, place] of Object.entries(at))
            for (const { station, pan: side, calls } of place.work ?? [])
                if (machines[station]) {
                    const key = sid + '/' + station;
                    on.add(key);
                    let m = running.get(key);
                    if (!m) {
                        const { buffer, starts } = reel(station), source = ctx.createBufferSource(), gain = amp(0), pan = ctx.createStereoPanner();
                        source.buffer = buffer;
                        source.loop = true;
                        pan.pan.value = side;
                        chain(source, gain, pan, master);
                        chain(pan, amp(0.25), hall);
                        source.start(0, starts[Math.floor(random() * starts.length)]);
                        running.set(key, m = { gain, pan, source, since: now });
                    }
                    // Many machines share the room, and a long job moves into the background.
                    const loud = place.gain * Math.min(1.6, Math.sqrt(calls)) / Math.sqrt(Math.max(1, 0.6 * many + 0.4)) * (0.55 + 0.45 * Math.exp(-(now - m.since) / 6));
                    glide(m.gain.gain, loud, now === m.since ? 0.02 : 0.5);
                    glide(m.pan.pan, side, 0.5);
                }
        for (const [key, { gain, pan, source }] of running)
            if (!on.has(key)) {
                running.delete(key);
                glide(gain.gain, 0, 0.25);
                source.stop(now + 0.6);
                source.onended = () => { gain.disconnect(); pan.disconnect(); };
            }
    }
    glide(master.gain, LOUD * level, 3);
    return {
        set(mix, seconds = 2) {
            at = mix.at;
            for (const bed of beds) {
                const s = strip[bed], loud = mix.gain[bed];
                if (loud > 0.004) {
                    s.until = Infinity;
                    if (s.on === undefined)
                        s.work = build[bed](s.gain);
                    if (!s.on) {
                        s.on = true;
                        s.pan.connect(master);
                    }
                }
                else {
                    s.until = Math.min(s.until, ctx.currentTime + 2 * seconds);
                    if (s.on && ctx.currentTime >= s.until) {
                        s.on = false;
                        s.pan.disconnect();
                    }
                }
                glide(s.gain.gain, loud, seconds);
                glide(s.pan.pan, mix.pan[bed], seconds);
                s.work?.(mix.busy[bed], seconds);
            }
            if (!stopped)
                run();
        },
        volume(v) { glide(master.gain, LOUD * v, 0.2); },
        note(station, sid) {
            const place = at[sid], hz = NOTES[station ?? ''], now = ctx.currentTime;
            if (stopped || !place || place.kind === 'node' || !hz || now - last < NOTE_GAP)
                return false;
            const hit = amp(0), pan = ctx.createStereoPanner(), loud = 0.075 * place.gain / share(1.5);
            pan.pan.value = place.pan;
            chain(hit, pan, master);
            chain(pan, amp(0.8), hall);
            hit.gain.setValueAtTime(0, now);
            hit.gain.linearRampToValueAtTime(loud, now + 0.006);
            hit.gain.setTargetAtTime(0, now + 0.006, 0.28);
            for (const [partial, part, fade] of [[1, 1, 0], [2, 0.28, 0.12], [3.01, 0.07, 0.05]]) {
                const o = ctx.createOscillator(), g = amp(part);
                o.frequency.value = hz * partial;
                o.start(now);
                o.stop(now + 1.8);
                if (fade)
                    g.gain.setTargetAtTime(0, now, fade);
                chain(o, g, hit);
                if (partial === 1)
                    o.onended = () => { hit.disconnect(); pan.disconnect(); };
            }
            return true;
        },
        beep(sid, flashes, failed = false) {
            const place = at[sid], now = ctx.currentTime, before = speakers.get(sid);
            if (stopped || place?.kind !== 'node' || before && now - before.since < NOTE_GAP && !failed)
                return false;
            if (before) {
                before.hit.gain.cancelScheduledValues(now);
                before.hit.gain.setTargetAtTime(0, now, 0.002);
                before.tone.stop(now + 0.02);
            }
            const hit = amp(0), pan = ctx.createStereoPanner(), loud = 0.06 * place.gain / Math.min(4, share(4)), tone = ctx.createOscillator();
            wave ??= ctx.createPeriodicWave(new Float32Array(SPEAKER.length), new Float32Array(SPEAKER));
            tone.setPeriodicWave(wave);
            tone.frequency.value = failed ? BEEP / 2 : BEEP;
            pan.pan.value = place.pan;
            chain(tone, hit, pan, master);
            chain(pan, amp(0.12), hall);
            for (const [on, off] of flashes) {
                const from = now + on / 1000, to = now + off / 1000;
                hit.gain.setValueAtTime(0, from);
                hit.gain.linearRampToValueAtTime(loud, from + 0.002);
                hit.gain.setValueAtTime(loud, to - 0.004);
                hit.gain.linearRampToValueAtTime(0, to);
            }
            tone.start(now);
            tone.stop(now + flashes[flashes.length - 1][1] / 1000 + 0.02);
            tone.onended = () => { hit.disconnect(); pan.disconnect(); if (speakers.get(sid)?.tone === tone)
                speakers.delete(sid); };
            speakers.set(sid, { hit, tone, since: now });
            return true;
        },
        duck(seconds) {
            const now = ctx.currentTime;
            ducked.gain.cancelScheduledValues(now);
            ducked.gain.setTargetAtTime(0.3, now, 0.05);
            ducked.gain.setTargetAtTime(1, now + seconds, 0.5);
        },
        stop() {
            if (stopped)
                return;
            stopped = true;
            glide(master.gain, 0, 0.6);
            for (const s of [...sources, ...[...running.values()].map(m => m.source)])
                s.stop(ctx.currentTime + 1);
            setTimeout(() => ducked.disconnect(), 1000);
        },
    };
}
