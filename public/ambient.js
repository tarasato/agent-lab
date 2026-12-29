// The ambient sound of the place the camera looks at: the sea, a town by day or by night, the Datacenter. A
// computer node has none, there only its work is heard (calls.ts). Made from noise and a few oscillators, there
// are no audio files. The slow movement of each bed runs on the audio thread, so it goes on in a tab in the
// background.
import { layer } from './layer.js';
export const beds = ['sea', 'wind', 'town', 'night', 'rack', 'rain', 'gale'];
const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
/** A place is heard in full when it takes this part of the screen. */
const FULL = 0.4;
/** What is heard at a view of the map: each place by its share of the screen, the sea around them. */
export function hear(view, places, sky) {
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
    if (sky) {
        const { rain, storm, snow, fog, clouds } = sky.mix;
        mix.gain.rain = clamp(rain * 0.7 + storm);
        mix.busy.rain = storm;
        mix.gain.gale = clamp(storm * 0.8 + snow * 0.5 + rain * 0.15 + clouds * 0.25 + fog * 0.15);
        mix.busy.gale = clamp(storm + snow * 0.3);
        // it drowns the birds and the crickets
        for (const bed of ['town', 'night'])
            mix.gain[bed] *= 1 - 0.7 * clamp(rain + storm + snow * 0.6);
        if (sky.flash !== undefined)
            mix.flash = sky.flash;
    }
    return mix;
}
/** The sounds of the map that can be switched and set one by one; the wind belongs to the sea, and rain, gusts and thunder are the weather. */
export const ambientParts = ['sea', 'town', 'night', 'rack', 'weather'];
export const partOf = (bed) => (bed === 'wind' ? 'sea' : bed === 'rain' || bed === 'gale' ? 'weather' : bed);
export function createAmbience(ctx, out, level = 1, random = Math.random) {
    const { amp, filter, chain, glide, texture, master, volume, duck, end } = layer(ctx, out, level, 3);
    const rate = ctx.sampleRate, sources = [];
    const between = (lo, hi) => lo + random() * (hi - lo);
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
        /** Rain: its rush, the splash of single drops, and in a storm the roar below. */
        rain(to) {
            const drops = texture(7.3, 24000, add => {
                for (let i = 0; i < 900; i++) {
                    const hz = between(900, 5200), side = between(-1, 1), loud = 0.5 * random() ** 3, decay = between(120, 420);
                    add(7.3 * random(), 5 / decay, side, t => loud * Math.sin(2 * Math.PI * hz * t * (1 + 6 * t)) * Math.exp(-decay * t));
                }
            });
            const roar = amp(0), rush = amp(0.1);
            wander(rush.gain, 0.11, 0.03, 0.11);
            chain(loop(drops), amp(0.3), to);
            chain(loop(hiss, 1.3), filter('highpass', 900, 0.4), filter('lowpass', 7500, 0.4), rush, to);
            chain(loop(hiss, 0.8), filter('lowpass', 700, 0.4), roar, to);
            return (busy, seconds) => glide(roar.gain, 0.04 + 0.13 * busy, seconds);
        },
        /** Gusts that howl a little; harder and brighter in a storm. */
        gale(to) {
            for (const [hz, side, speed] of [[340, -0.5, 0.071], [560, 0.5, 0.053]]) {
                const band = filter('bandpass', hz, 1.6), gust = amp(0), pan = ctx.createStereoPanner();
                wander(band.frequency, hz, hz * 0.4, speed);
                wander(gust.gain, 0.45, 0.4, speed * 1.3);
                pan.pan.value = side;
                chain(loop(hiss, 0.8 + side / 5), band, gust, amp(0.75), pan, to);
            }
            const low = amp(0);
            chain(loop(hiss, 0.5), filter('lowpass', 240, 0.5), low, to);
            return (busy, seconds) => glide(low.gain, 0.05 + 0.2 * busy, seconds);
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
    /** Thunder: a crack when it is near, then a roll that comes back from afar a few times. */
    function thunder(loud) {
        const far = random(), at = ctx.currentTime + 0.25 + 1.9 * far, long = 3.5 + 2 * far, s = ctx.createBufferSource(), low = filter('lowpass', 900 - 600 * far, 0.5), roll = amp(0), pan = ctx.createStereoPanner(), all = amp(loud * (1 - 0.45 * far));
        s.buffer = hiss;
        s.loop = true;
        s.playbackRate.value = 0.55;
        pan.pan.value = between(-0.6, 0.6);
        chain(s, low, roll, all, pan, master);
        roll.gain.setValueAtTime(0, at);
        roll.gain.linearRampToValueAtTime(1.1, at + 0.03 + 0.25 * far);
        let t = at + 0.3 + 0.25 * far;
        for (let i = 0; i < 5; i++) {
            roll.gain.linearRampToValueAtTime(between(0.12, 0.3) * (1 - i / 6), t);
            t += between(0.15, 0.4);
            roll.gain.linearRampToValueAtTime(between(0.45, 0.85) * (1 - i / 6), t);
            t += between(0.2, 0.5);
        }
        roll.gain.setTargetAtTime(0, t, 0.8);
        low.frequency.setTargetAtTime(170, at + 0.15, 0.7);
        s.start(at, random() * hiss.duration);
        s.stop(t + long);
        s.onended = () => pan.disconnect();
        sources.push(s);
        if (sources.length > 200)
            sources.splice(sources.indexOf(s) - 1, 1);
    }
    let struck;
    let now, levels = {};
    const self = {
        set(mix, seconds = 2) {
            now = mix;
            if (mix.flash !== undefined && mix.flash !== struck) {
                struck = mix.flash;
                const loud = levels.weather ?? 1;
                if (loud > 0.004)
                    thunder(0.8 * loud);
            }
            for (const bed of beds) {
                const s = strip[bed], loud = mix.gain[bed] * (levels[partOf(bed)] ?? 1);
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
        },
        volume, duck,
        parts(to) { levels = to; if (now)
            self.set(now, 0.2); },
        stop() { end(sources); },
    };
    return self;
}
