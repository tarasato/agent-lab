/** Brings a bed to about -25 LUFS at full volume, so 15 dB below an alert at the volumes a new page starts with. */
const LOUD = 1.4;
export function layer(ctx, out, level, fadeIn) {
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
    const goals = new WeakMap();
    const glide = (param, value, seconds) => {
        if (Math.abs((goals.get(param) ?? Infinity) - value) < 0.004)
            return;
        goals.set(param, value);
        param.cancelScheduledValues(ctx.currentTime);
        param.setTargetAtTime(value, ctx.currentTime, Math.max(0.001, seconds / 3));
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
    const master = amp(0), ducked = amp(1);
    chain(master, filter('highpass', 48, 0.6), ducked, out);
    glide(master.gain, LOUD * level, fadeIn);
    return {
        amp, filter, chain, glide, texture, master,
        volume(level) { glide(master.gain, LOUD * level, 0.2); },
        duck(seconds) {
            const now = ctx.currentTime;
            ducked.gain.cancelScheduledValues(now);
            ducked.gain.setTargetAtTime(0.3, now, 0.05);
            ducked.gain.setTargetAtTime(1, now + seconds, 0.5);
        },
        /** Fade out, and with it everything that still plays. */
        end(sources) {
            glide(master.gain, 0, 0.6);
            for (const s of sources)
                s.stop(ctx.currentTime + 1);
            setTimeout(() => ducked.disconnect(), 1000);
        },
    };
}
