// The shader of the map: the picture of the world goes through the graphics chip once more on its way to the
// screen, for the light of the hour, cloud shadows, shafts of light, a glow around what is bright, and the colours
// of a film. What stands on the islands throws a shadow, and their lamps
// light the ground after dark (relief.ts). The sea stays as it is drawn. Words, signs and the Datacenter board are drawn over it, so they stay
// as sharp as without it.
import type { Mix } from './weather.js';

export const lights = ['off', 'day', 'sunset', 'night', 'cycle'] as const;
export type Light = typeof lights[number];
export const DAY_S = 12 * 60;

type V3 = [number, number, number];
/** One time of the day. `sun`: its direction and height; `ray`: how strong its shafts are; `lamp`: how much of the lamps is seen. */
export interface Hour { sun: V3; light: V3; sky: V3; ray: number; glow: number; lamp: number }
const hours: Record<'day' | 'sunset' | 'night', Hour> = {
  day: { sun: [-0.42, -0.5, 0.76], light: [1.12, 1.05, 0.94], sky: [0.62, 0.8, 0.98], ray: 0.5, glow: 0.4, lamp: 0 },
  sunset: { sun: [-0.62, -0.5, 0.5], light: [1.26, 0.84, 0.6], sky: [1, 0.56, 0.3], ray: 0.95, glow: 0.62, lamp: 0.4 },
  night: { sun: [-0.38, -0.55, 0.72], light: [0.2, 0.27, 0.5], sky: [0.1, 0.17, 0.34], ray: 0.22, glow: 0.95, lamp: 1 },
};
const between = (a: Hour, b: Hour, u: number): Hour => {
  const v = (x: V3, y: V3) => x.map((n, i) => n + (y[i] - n) * u) as V3, n = (x: number, y: number) => x + (y - x) * u;
  return { sun: v(a.sun, b.sun), light: v(a.light, b.light), sky: v(a.sky, b.sky), ray: n(a.ray, b.ray), glow: n(a.glow, b.glow), lamp: n(a.lamp, b.lamp) };
};
/** A whole day takes DAY_S: long light, a short night, and a low sun between them. */
export function hourAt(light: Exclude<Light, 'off'>, seconds: number): Hour {
  if (light !== 'cycle') return hours[light];
  const { day, sunset, night } = hours, at = ((seconds / DAY_S) % 1 + 1) % 1;
  const stops: [number, Hour][] = [[0, day], [0.38, day], [0.5, sunset], [0.58, sunset], [0.68, night], [0.84, night], [0.93, sunset], [1, day]];
  const i = stops.findIndex(([t]) => t > at), [t0, a] = stops[i - 1], [t1, b] = stops[i], u = (at - t0) / (t1 - t0);
  return between(a, b, u * u * (3 - 2 * u));
}
/** How much of the sun the weather hides. */
export const overcast = (m: Mix) => Math.min(1, m.clouds * 0.35 + m.rain * 0.65 + m.storm * 0.9 + m.snow * 0.45 + m.fog * 0.5);

const VERTEX = `attribute vec2 a; varying vec2 v; uniform float flip;
void main() { v = a * 0.5 + 0.5; if (flip > 0.5) v.y = 1.0 - v.y; gl_Position = vec4(a, 0.0, 1.0); }`;
const HEAD = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 v;`;
/** What is bright, small. */
const BRIGHT = `${HEAD}
uniform sampler2D scene; uniform vec4 crop; uniform vec2 px;
void main() {
  vec4 s = vec4(0.0);
  for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) s += texture2D(scene, crop.xy + (v + (vec2(float(i), float(j)) - 0.5) * px) * crop.zw);
  s *= 0.25;
  float m = max(s.r, max(s.g, s.b)), low = min(s.r, min(s.g, s.b));
  gl_FragColor = vec4(s.rgb * smoothstep(0.62, 1.0, m) * (0.35 + 0.65 * smoothstep(0.1, 0.6, m - low)), s.a);
}`;
const BLUR = `${HEAD}
uniform sampler2D scene; uniform vec2 step1;
void main() {
  gl_FragColor = texture2D(scene, v) * 0.227
    + (texture2D(scene, v + step1 * 1.385) + texture2D(scene, v - step1 * 1.385)) * 0.316
    + (texture2D(scene, v + step1 * 3.231) + texture2D(scene, v - step1 * 3.231)) * 0.0703;
}`;
const FINAL = `${HEAD}
uniform sampler2D scene, soft, tall, lamps;
uniform vec4 crop;      // the part of the texture that holds the picture
uniform vec4 cam;       // x, y, w, h of the view in world px
uniform vec2 size;      // of the screen, px
uniform float time, cover, ray, glow, lamp;
uniform vec3 sun, light, sky;

float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) { return noise(p) * 0.55 + noise(p * 2.03 + 17.3) * 0.28 + noise(p * 4.1 + 5.7) * 0.17; }
vec3 linear(vec3 c) { return pow(max(c, 0.0), vec3(2.2)); }
/** How much of the sun is taken by what stands towards it: a walk through the heights, from where this place is. */
float shadow(vec2 at) {
  float own = texture2D(tall, at).r * 85.0, reach = length(sun.xy) / sun.z, s = 0.0;
  vec2 way = normalize(sun.xy) / cam.zw * crop.zw;
  for (int i = 1; i <= 16; i++) {
    float d = float(i) * 3.2 * reach;
    s = max(s, smoothstep(0.5, 4.0, texture2D(tall, at + way * d).r * 85.0 - own - d / reach));
  }
  return s;
}
vec3 film(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }

void main() {
  vec2 p = cam.xy + v * cam.zw;
  vec3 own = texture2D(scene, crop.xy + v * crop.zw).rgb, b = texture2D(soft, v).rgb;
  // lamps and lit traces shine by themselves
  float m = max(own.r, max(own.g, own.b)), self = smoothstep(0.7, 1.0, m) * smoothstep(0.15, 0.55, m - min(own.r, min(own.g, own.b)));
  float cloud = smoothstep(0.42, 0.72, fbm(p / 760.0 + time * vec2(0.012, 0.007)));
  vec2 at = crop.xy + v * crop.zw;
  vec3 warm = texture2D(lamps, at).rgb * lamp, day = light * (1.0 - 0.28 * cover) * (1.0 - 0.34 * cloud * (1.0 - 0.7 * cover));
  day *= mix(vec3(1.0), 0.2 + 0.18 * sky, shadow(at) * (1.0 - 0.85 * cover) * (1.0 - 0.5 * cloud) * (1.0 - self));
  warm = linear(warm); warm /= 1.0 + 0.8 * max(warm.r, max(warm.g, warm.b)); // where many lamps meet it is not brighter than bright, and keeps its colour
  vec3 c = linear(own) * mix(day, vec3(1.05), self * 0.8) + mix(linear(own), vec3(dot(linear(own), vec3(0.3, 0.6, 0.1))), 0.7) * warm * 2.8 * (1.0 - 0.85 * self) + warm * 0.26;
  c += linear(b) * glow * 1.5 + b * glow * 0.12;
  // shafts of light from the sun, which stands beyond a corner of the picture
  vec2 far = v * vec2(size.x / size.y, 1.0) - (vec2(0.5 * size.x / size.y, 0.5) + normalize(sun.xy) * 1.25);
  float a = atan(far.y, far.x), beam = noise(vec2(a * 15.0, time * 0.06)) * 0.6 + noise(vec2(a * 38.0 + 7.0, time * 0.09)) * 0.4;
  c += light * mix(sky, vec3(1.0), 0.45) * smoothstep(0.42, 0.95, beam) * smoothstep(2.3, 0.35, length(far)) * ray * (1.0 - cover) * 0.3;
  c = mix(c, sky * (1.0 - 0.45 * cover) * 0.8, 0.07 * smoothstep(0.7, 0.0, v.y));

  c = mix(c, film(c * 0.92), 0.65);
  float grey = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(grey), c, 1.13 - 0.35 * cover);
  c = mix(c * vec3(0.94, 1.0, 1.07), c * vec3(1.04, 1.0, 0.95), smoothstep(0.05, 0.6, grey));
  vec2 q = v - 0.5; c *= 1.0 - 0.42 * dot(q, q);
  gl_FragColor = vec4(pow(max(c, 0.0), vec3(1.0 / 2.2)) + (hash(gl_FragCoord.xy) - 0.5) / 255.0, 1.0);
}`;

/** `tall` and `lamps` (relief.ts) are smaller pictures of the same view. The picture: `w` × `h` px of `from` at its corner, moved by a part of a px, and what the camera sees of the world. */
export interface Shot { from: HTMLCanvasElement; x: number; y: number; w: number; h: number; cam: { x: number; y: number; w: number; h: number }; time: number; light: Exclude<Light, 'off'>; clock: number; weather: Mix; tall: HTMLCanvasElement; lamps: HTMLCanvasElement }
/** More px than this are not worth their time: the picture is made smaller and stretched. */
const PIXELS = 2_300_000;

/** Null where the browser has no WebGL. */
export function createShader() {
  const cv = document.createElement('canvas');
  let gl: WebGLRenderingContext | null = null, lost = false, failed = false;
  type Program = { id: WebGLProgram; at: (name: string) => WebGLUniformLocation | null };
  type Target = { tex: WebGLTexture; fb: WebGLFramebuffer };
  let made: { bright: Program; blur: Program; final: Program; scene: WebGLTexture; tall: WebGLTexture; lamps: WebGLTexture; small: Target[]; w: number; h: number } | null = null;

  function program(g: WebGLRenderingContext, fragment: string): Program {
    const id = g.createProgram()!;
    for (const [type, text] of [[g.VERTEX_SHADER, VERTEX], [g.FRAGMENT_SHADER, fragment]] as const) {
      const s = g.createShader(type)!; g.shaderSource(s, text); g.compileShader(s);
      if (!g.getShaderParameter(s, g.COMPILE_STATUS) && !g.isContextLost()) throw new Error(g.getShaderInfoLog(s) || 'shader');
      g.attachShader(id, s);
    }
    g.bindAttribLocation(id, 0, 'a'); g.linkProgram(id);
    if (!g.getProgramParameter(id, g.LINK_STATUS) && !g.isContextLost()) throw new Error(g.getProgramInfoLog(id) || 'program');
    const known = new Map<string, WebGLUniformLocation | null>();
    return { id, at: (name) => { if (!known.has(name)) known.set(name, g.getUniformLocation(id, name)); return known.get(name)!; } };
  }
  function texture(g: WebGLRenderingContext, filter: number) {
    const t = g.createTexture()!; g.bindTexture(g.TEXTURE_2D, t);
    for (const [k, v] of [[g.TEXTURE_MIN_FILTER, filter], [g.TEXTURE_MAG_FILTER, filter], [g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE], [g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE]]) g.texParameteri(g.TEXTURE_2D, k, v);
    return t;
  }
  function begin() {
    gl ||= cv.getContext('webgl', { alpha: false, antialias: false, depth: false, premultipliedAlpha: true }) as WebGLRenderingContext | null;
    if (!gl) { failed = true; return null; }
    if (made) return made;
    const g = gl;
    g.bindBuffer(g.ARRAY_BUFFER, g.createBuffer()); g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW);
    g.enableVertexAttribArray(0); g.vertexAttribPointer(0, 2, g.FLOAT, false, 0, 0);
    g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
    return made = { bright: program(g, BRIGHT), blur: program(g, BLUR), final: program(g, FINAL), scene: texture(g, g.NEAREST), tall: texture(g, g.LINEAR), lamps: texture(g, g.LINEAR), small: [0, 1].map(() => ({ tex: texture(g, g.LINEAR), fb: g.createFramebuffer()! })), w: 0, h: 0 };
  }
  cv.addEventListener('webglcontextlost', (e) => { e.preventDefault(); lost = true; made = null; });
  cv.addEventListener('webglcontextrestored', () => { lost = false; });

  return {
    get works() { return !failed; },
    /** Draw it over all of `to`. False: nothing was drawn (no WebGL, or the graphics chip was reset). */
    draw(to: CanvasRenderingContext2D, W: number, H: number, s: Shot): boolean {
      if (failed || lost || !W || !H) return false;
      try {
        const m = begin(); if (!m || !gl) return false;
        const g = gl, less = Math.min(1, Math.sqrt(PIXELS / (W * H))), w = Math.round(W * less), h = Math.round(H * less), sw = Math.max(1, w >> 2), sh = Math.max(1, h >> 2);
        if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
        if (m.w !== sw || m.h !== sh) {
          for (const { tex, fb } of m.small) {
            g.bindTexture(g.TEXTURE_2D, tex); g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, sw, sh, 0, g.RGBA, g.UNSIGNED_BYTE, null);
            g.bindFramebuffer(g.FRAMEBUFFER, fb); g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, tex, 0);
          }
          m.w = sw; m.h = sh;
        }
        const crop = [s.x / s.from.width, s.y / s.from.height, s.w / s.from.width, s.h / s.from.height] as const;
        const pass = (p: Program, target: Target | null, source: WebGLTexture) => {
          g.useProgram(p.id); g.bindFramebuffer(g.FRAMEBUFFER, target && target.fb); g.viewport(0, 0, target ? sw : w, target ? sh : h);
          g.activeTexture(g.TEXTURE0); g.bindTexture(g.TEXTURE_2D, source);
          g.uniform1i(p.at('scene'), 0); g.uniform1f(p.at('flip'), target ? 0 : 1); g.uniform4f(p.at('crop'), ...crop);
        };
        g.activeTexture(g.TEXTURE0); g.bindTexture(g.TEXTURE_2D, m.scene);
        g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, s.from);
        pass(m.bright, m.small[0], m.scene); g.uniform2f(m.bright.at('px'), 0.5 / sw, 0.5 / sh); g.drawArrays(g.TRIANGLES, 0, 3);
        for (const wide of [1, 2.2]) for (const [a, b, x, y] of [[0, 1, wide / sw, 0], [1, 0, 0, wide / sh]]) {
          pass(m.blur, m.small[b], m.small[a].tex); g.uniform2f(m.blur.at('step1'), x, y); g.drawArrays(g.TRIANGLES, 0, 3);
        }
        const p = m.final, o = hourAt(s.light, s.clock), cover = overcast(s.weather);
        pass(p, null, m.scene);
        g.activeTexture(g.TEXTURE1); g.bindTexture(g.TEXTURE_2D, m.small[0].tex); g.uniform1i(p.at('soft'), 1);
        for (const [i, k] of (['tall', 'lamps'] as const).entries()) {
          g.activeTexture(g.TEXTURE2 + i); g.bindTexture(g.TEXTURE_2D, m[k]);
          g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, s[k]); g.uniform1i(p.at(k), 2 + i);
        }
        g.uniform4f(p.at('cam'), s.cam.x, s.cam.y, s.cam.w, s.cam.h); g.uniform2f(p.at('size'), w, h);
        for (const [k, v] of Object.entries({ time: s.time % 3600, cover, ray: o.ray, glow: o.glow, lamp: o.lamp })) g.uniform1f(p.at(k), v);
        for (const k of ['sun', 'light', 'sky'] as const) g.uniform3f(p.at(k), ...o[k]);
        g.drawArrays(g.TRIANGLES, 0, 3);
        if (g.isContextLost()) return false;
        to.imageSmoothingEnabled = less < 1; to.drawImage(cv, 0, 0, W, H);
        return true;
      } catch (error) { failed = true; console.error(error); return false; }
    },
  };
}
