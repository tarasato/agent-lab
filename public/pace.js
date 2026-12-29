// How often a picture is drawn. While the view moves or somebody touches it: with the screen, but at most 60 times a
// second (a screen of 144 Hz would only cost more). Else half as often: what lives on the map looks the same then.
export const FAST = 1000 / 60, CALM = 1000 / 30;
/** After the last touch or movement it stays fast for so long (ms). */
export const LINGER = 700;
export function createPace() {
    let drawn = -Infinity, until = -Infinity;
    return {
        /** The view moves, or somebody does something. */
        stir(now) { until = now + LINGER; },
        /** Is it time for a picture? A frame of the screen that comes a little early counts too. */
        due(now) {
            const every = now < until ? FAST : CALM, passed = now - drawn;
            if (passed < every - 1)
                return false;
            // keep the beat: on a screen of 144 Hz the frames do not fall together with it
            drawn = passed < every * 2 ? drawn + every : now;
            return true;
        },
    };
}
