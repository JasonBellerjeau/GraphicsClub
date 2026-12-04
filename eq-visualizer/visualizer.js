// visualizer.js: Levels 3 and up. A music visualizer that reacts to a song.
//   Level 3: EQ bars        chrome bars showing the spectrum, with scrolling history and peak caps
//   Level 4: Crowd          640 pill-shaped people, each assigned a random band, jumping to their band
//   Level 5: Tuna           320 flopping tuna (flips on intense hits) and a singing tuna in an aquarium
// 16 spotlights move and change color with the music in every level.
// It draws on its own canvas (#viz-canvas) with plain WebGL, separate from the model viewer in main.js.

// ------------------------------------------------------------
// Settings
// ------------------------------------------------------------
const SONG_URL    = 'audio/song.mp3';   // put a song here, or use "Choose audio file"
const msg = document.getElementById('viz-msg');
const BANDS       = 32;     // number of cubes across (frequency bands)
const ROWS        = 20;     // rows of people, front to back
const SPACING     = 1.25;   // distance between people side to side (one column per band)
const ROW_SPACING = 1.4;    // distance between rows
const PERSON_H    = 2.0;    // height of a person (pill)
const PERSON_R    = 0.38;   // radius of a person (pill)
const MAX_JUMP    = PERSON_H * 0.5;   // highest jump: half a person's height
// EQ bars view
const EQ_ROWS        = 24;  // rows of history scrolling back
const EQ_ROW_SPACING = 1.25;
const EQ_MAX_H       = 8;   // tallest a bar can get
const ROW_SHIFT_MS   = 70;  // how often the history scrolls back one row
// Tuna view
const TUNA_SCALE  = 0.62;   // model is 2 units long; this makes each tuna about 1.25 long
const TUNA_LEN    = 2.0 * TUNA_SCALE;
const TUNA_JUMP   = TUNA_LEN * 0.5;   // highest jump: half a tuna's length
const FLIP_AT     = 0.75;   // jumps at least this intense (0..1) add a full flip

// Singing tuna (Tuna view): a big upright tuna in front whose mouth follows the vocals
const SINGER_SCALE  = 3.0;  // 6 units long
const SINGER_POS    = [0, 2.25, 2.9];  // center of the aquarium, in front of the school
const SINGER_YAW    = 0;               // side-on, head to the right (lined up with the tank)
// Aquarium around the singer: a plain box with no rotation, just big enough to fit it (half sizes)
const TANK_HALF     = [3.35, 2.15, 1.2];
const SCHOOL_PER_BAND = 10;            // Level 5: 10 tuna per band = 320
const SCHOOL_DEPTH    = 10;            // the school fills x -12..12, z 0..-10
const JAW_MAX       = 0.28; // how far the mouth opens (radians)
// Vocal separation in the browser: Demucs (MIT license) running on onnxruntime-web.
// Add ?ort=...&model=... to the page address to load them from somewhere else.
const urlOpts = new URLSearchParams(location.search);
const ORT_URL = urlOpts.get('ort') ||
  'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.webgpu.min.mjs';
const VOCAL_MODEL_URL = urlOpts.get('model') ||
  'https://huggingface.co/StemSplitio/htdemucs-ft-vocals-onnx/resolve/main/htdemucs_ft_vocals.onnx';   // full-precision model: the fp16 one fails to load in browsers (no fp16 ConstantOfShape kernel)
const VOCAL_FPS      = 60;   // vocal loudness is measured this many times per second
const VOCAL_DB_FLOOR = -42;  // starting guess; each song's own vocals then set the range (setVocalRange)
const VOCAL_DB_CEIL  = -16;

let currentView = 'eq';     // 'eq', 'crowd' or 'tuna'
const GRAVITY     = 30;     // pulls jumpers back down (units per second squared)
const MIN_HZ      = 30;
const MAX_HZ      = 12000;  // most mp3s have little content above this
// Spectrum analyzer scale (like the meters in audio software)
const DB_FLOOR    = -70;    // this loudness (dB) or quieter = empty bar
const DB_CEIL     = -30;    // this loudness (dB) or louder = full bar
const TILT_DB     = 3;      // dB added per octave above 1 kHz (and removed below), so treble is visible
const FALL_RATE   = 1.2;    // bars fall at this many full heights per second
const PEAK_HOLD   = 0.6;    // seconds a peak cap waits before falling
const LIGHT_COUNT = 4;      // band lights: bass, low mid, high mid, treble
const FIXTURE_COUNT = 16;   // 4 overhead + 4 left + 4 right + 4 front

// ------------------------------------------------------------
// WebGL setup
// ------------------------------------------------------------
const canvas = document.getElementById('viz-canvas');
const gl = canvas.getContext('webgl', { antialias: true });
if (!gl) alert('WebGL is not supported in this browser.');
// 16 lights x 3 values needs about 60 shader uniforms; almost every desktop GPU has 200+
if (gl && gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS) < 64) {
  console.warn('This GPU may not support 16 spotlights, so the scene may render black.');
}

const vsSource = `
  attribute vec3 aPos;
  attribute vec3 aNormal;
  attribute float aPart;        // tuna only: 0 body, 1 fin, 2 eye, 4 finlet, 6 lower jaw
  uniform float uBend;          // tuna only: tail swing, -1..1 (0 for everything else)
  uniform float uJaw;           // tuna only: how far the lower jaw is open (radians)
  uniform mat4 uProj;
  uniform mat4 uView;
  uniform mat4 uModel;
  uniform float uLevel;
  uniform float uAge;
  varying vec3 vNormal;
  varying float vLevel;
  varying float vAge;
  varying float vY;
  varying vec3 vWorld;
  varying vec3 vLocal;
  varying float vPart;
  void main() {
    vec3 p = aPos;
    vec3 n = aNormal;
    // tuna: the lower jaw swings down around a hinge behind the mouth
    if (aPart > 5.5) {
      vec2 hinge = vec2(0.8, -0.02);
      float c = cos(-uJaw), s = sin(-uJaw);
      vec2 d = p.xy - hinge;
      p.xy = hinge + vec2(c * d.x - s * d.y, s * d.x + c * d.y);
      n.xy = vec2(c * n.x - s * n.y, s * n.x + c * n.y);
    }
    // tuna: bend the back of the body sideways, strongest at the tail
    float tb = max(0.0, 0.05 - p.x);
    p.z += uBend * tb * tb * 1.1;
    n.x -= uBend * tb * 1.1 * n.z;
    vLocal = aPos;
    vPart = aPart;
    vNormal = normalize(mat3(uModel) * n);
    vLevel = uLevel;
    vAge = uAge;
    vY = aPos.y + 0.5;          // 0 at the bottom of the cube, 1 at the top
    vec4 world = uModel * vec4(p, 1.0);
    vWorld = world.xyz;          // used for the lights
    gl_Position = uProj * uView * world;
  }
`;

const fsSource = `
  #ifdef GL_FRAGMENT_PRECISION_HIGH
  precision highp float;
  #else
  precision mediump float;
  #endif

  varying vec3 vNormal;
  varying float vLevel;
  varying float vAge;
  varying float vY;
  varying vec3 vWorld;
  varying vec3 vLocal;
  varying float vPart;

  uniform float uBeat;
  uniform int uMode;              // 0 = chrome bar, 1 = floor, 2 = glowing, 3 = person, 4 = tuna
  uniform vec3 uEye;              // camera position, for highlights
  uniform vec3 uOrbColor;
  uniform float uKey;             // tuna only: 1 adds a front light (for the singer)
  #define NUM_LIGHTS ${FIXTURE_COUNT}
  uniform vec3 uLightPos[NUM_LIGHTS];   // fixed mount positions
  uniform vec3 uLightDir[NUM_LIGHTS];   // where each spotlight is pointing (unit vector)
  uniform vec3 uLightCol[NUM_LIGHTS];   // color already multiplied by brightness

  // blue -> purple -> red -> gold as the level rises
  vec3 ramp(float t) {
    vec3 a = vec3(0.10, 0.35, 1.00);
    vec3 b = vec3(0.75, 0.25, 1.00);
    vec3 c = vec3(1.00, 0.30, 0.35);
    vec3 d = vec3(1.00, 0.85, 0.30);
    if (t < 0.33) return mix(a, b, t / 0.33);
    if (t < 0.66) return mix(b, c, (t - 0.33) / 0.33);
    return mix(c, d, (t - 0.66) / 0.34);
  }

  // ---- shared lighting helpers ----

  // Spotlight light arriving at point p on a surface facing N
  vec3 spotLight(vec3 p, vec3 N, vec3 V, float specAmt) {
    vec3 c = vec3(0.0);
    for (int i = 0; i < NUM_LIGHTS; i++) {
      vec3 toL = uLightPos[i] - p;
      float d2 = dot(toL, toL);
      vec3 L = toL * inversesqrt(d2);
      float att = 1.0 / (1.0 + 0.004 * d2);
      float spot = smoothstep(0.974, 0.9925, dot(-L, uLightDir[i]));   // spotlight cone
      float nd = max(dot(N, L), 0.0);
      vec3 H = normalize(L + V);
      float spec = pow(max(dot(N, H), 0.0), 32.0) * specAmt;
      c += uLightCol[i] * att * (spot + 0.03) * (nd * 0.5 + spec);
    }
    return c;
  }

  // The floor: dark, lit only by the spotlights.
  // Used both to draw the real floor and to draw the floor seen in the chrome.
  vec3 floorColor(vec3 p, vec3 V) {
    vec3 c = vec3(0.025, 0.025, 0.032);
    c += spotLight(p, vec3(0.0, 1.0, 0.0), V, 0.8);         // colored pools from the beams
    c += vec3(0.10, 0.10, 0.13) * uBeat * 0.25;
    return c;
  }

  // What a chrome surface at point p sees when it looks in direction R
  vec3 reflected(vec3 p, vec3 R) {
    vec3 haze = vec3(0.03, 0.033, 0.045);
    vec3 c;
    if (R.y < -0.01) {
      // ray hits the floor
      float t = -p.y / R.y;
      vec3 hit = p + R * t;
      c = mix(floorColor(hit, -R), haze, smoothstep(30.0, 90.0, t));
    } else {
      // ray goes up: a ceiling of bright square light panels
      float t = (45.0 - p.y) / max(R.y, 0.01);
      vec3 hit = p + R * t;
      vec2 cell = abs(fract(hit.xz / 12.0) - 0.5);           // 0 at a panel's center
      float panel = smoothstep(0.32, 0.28, max(cell.x, cell.y));
      c = mix(vec3(0.02, 0.022, 0.03), vec3(1.6), panel);
      c = mix(c, haze, smoothstep(60.0, 200.0, t));
    }
    // a thin bright line where the floor meets the far walls
    c += vec3(0.9, 0.95, 1.0) * exp(-pow(R.y * 30.0, 2.0)) * 0.9;
    return c;
  }

  // GGX microfacet highlight: the standard model for realistic shine
  float ggx(vec3 N, vec3 V, vec3 L, float rough) {
    vec3 H = normalize(V + L);
    float a = rough * rough, a2 = a * a;
    float nh = max(dot(N, H), 0.0);
    float d = nh * nh * (a2 - 1.0) + 1.0;
    float D = a2 / (3.14159 * d * d);
    float k = (rough + 1.0) * (rough + 1.0) / 8.0;
    float nv = max(dot(N, V), 0.001), nl = max(dot(N, L), 0.0);
    float G = (nv / (nv * (1.0 - k) + k)) * (nl / (nl * (1.0 - k) + k));
    return D * G / (4.0 * nv * max(nl, 0.001)) * nl;
  }

  void main() {
    // The light fixtures just glow in their own color
    if (uMode == 2) {
      gl_FragColor = vec4(uOrbColor, 1.0);
      return;
    }

    vec3 N = normalize(vNormal);
    vec3 V = normalize(uEye - vWorld);
    vec3 bg = vec3(0.02, 0.024, 0.04);
    vec3 c;
    float fade;
    float alpha = 1.0;

    if (uMode == 5) {
      // ---------- aquarium: see-through glass with a hint of water behind it ----------
      if (!gl_FrontFacing) N = -N;
      fade = 1.0;
      float nv = abs(dot(N, V));
      float fres = 0.04 + 0.96 * pow(1.0 - nv, 5.0);         // glass reflects more at glancing angles
      vec3 R = reflect(-V, N);
      c = vec3(0.05, 0.2, 0.26) * 0.5 + reflected(vWorld, R) * fres * 0.6;
      for (int i = 0; i < NUM_LIGHTS; i++) {                   // sharp glints from the spotlights
        vec3 toL = uLightPos[i] - vWorld;
        float d2 = dot(toL, toL);
        vec3 L = toL * inversesqrt(d2);
        float att = 1.0 / (1.0 + 0.004 * d2);
        float spot = smoothstep(0.974, 0.9925, dot(-L, uLightDir[i])) + 0.02;
        c += uLightCol[i] * att * spot * ggx(N, V, L, 0.06) * 0.5;
      }
      alpha = 0.16 + 0.55 * fres;
    } else if (uMode == 4) {
      // ---------- tuna: physically based shading ----------
      // countershading like a real tuna: metallic back in the band color,
      // a shimmery side stripe and a mirror-silver belly, under a wet clear coat
      float part = floor(vPart + 0.5);
      // the inside of the body only shows through an open mouth
      bool inside = !gl_FrontFacing && (part == 0.0 || part == 6.0);
      if (!gl_FrontFacing) N = -N;                     // fins are seen from both sides
      fade = 1.0 - vAge;
      vec3 albedo; float metal; float rough;
      if (part == 2.0) {            // eye
        albedo = vec3(0.01); metal = 0.0; rough = 0.05;
      } else if (part == 4.0) {     // finlets
        albedo = vec3(0.85, 0.62, 0.08); metal = 0.0; rough = 0.45;
      } else if (part == 1.0) {     // fins
        albedo = mix(vec3(0.03, 0.035, 0.05), uOrbColor * 0.35, 0.6); metal = 0.3; rough = 0.45;
      } else {                      // body
        float yN = vLocal.y / max(0.02, length(vLocal.yz));     // -1 belly .. +1 back
        float wave = 0.06 * sin(vLocal.x * 9.0);
        float back = smoothstep(-0.05 + wave, 0.35 + wave, yN);
        float sd = (yN - 0.05 - wave) * 6.0;
        float stripe = exp(-sd * sd);
        albedo = mix(vec3(0.85, 0.87, 0.9), uOrbColor * 0.6 + vec3(0.01, 0.015, 0.03), back);
        albedo = mix(albedo, uOrbColor * 1.3 + 0.12, stripe * 0.35);
        albedo *= 1.0 - 0.35 * smoothstep(-0.35, -0.6, vLocal.x);   // darker tail stalk
        metal = mix(0.85, 0.55, back);
        rough = mix(0.28, 0.38, back);
      }
      float nv = max(dot(N, V), 0.0);
      vec3 R = reflect(-V, N);
      vec3 F0 = mix(vec3(0.04), albedo, metal);
      vec3 F = F0 + (max(vec3(1.0 - rough), F0) - F0) * pow(1.0 - nv, 5.0);
      // the dark club around it, reflected (toned down so the band color stays readable)
      vec3 envc = reflected(vWorld, R) * 0.6 + vec3(0.05, 0.055, 0.07);
      c = albedo * (1.0 - metal) * vec3(0.14, 0.15, 0.18) * (0.6 + 0.4 * N.y) + envc * F;
      // the spotlights
      for (int i = 0; i < NUM_LIGHTS; i++) {
        vec3 toL = uLightPos[i] - vWorld;
        float d2 = dot(toL, toL);
        vec3 L = toL * inversesqrt(d2);
        float att = 1.0 / (1.0 + 0.004 * d2);
        float spot = smoothstep(0.974, 0.9925, dot(-L, uLightDir[i])) + 0.02;
        float nl = max(dot(N, L), 0.0);
        c += uLightCol[i] * att * spot * (albedo * (1.0 - metal) * nl / 3.14159 + F0 * ggx(N, V, L, rough)
                                          + 0.04 * ggx(N, V, L, 0.09));   // wet clear coat glint
      }
      float Fc = 0.04 + 0.96 * pow(1.0 - nv, 5.0);
      c += reflected(vWorld, R) * Fc * 0.35;                    // wet clear coat reflection
      c += albedo * uBeat * 0.1;
      // front light for the singer, so it stands out from the crowd
      vec3 Lk = normalize(uEye + vec3(0.0, 6.0, 0.0) - vWorld);
      c += uKey * (albedo * (1.0 - metal) * max(dot(N, Lk), 0.0) * 0.5 + F0 * ggx(N, V, Lk, rough) * 1.2
                   + 0.04 * ggx(N, V, Lk, 0.09) * 1.5);
      if (inside) c = vec3(0.20, 0.025, 0.04) * (0.4 + 0.6 * uKey);   // dark red mouth
    } else if (uMode == 3) {
      // ---------- crowd: smooth satin placeholder in the band's color ----------
      vec3 albedo = uOrbColor;
      fade = 1.0 - vAge;
      vec3 sun = normalize(vec3(0.4, 1.0, 0.6));
      c = albedo * (0.10 + 0.22 * max(dot(N, sun), 0.0));
      c += spotLight(vWorld, N, V, 0.5) * (0.3 + 0.7 * albedo);
      c += albedo * pow(1.0 - max(dot(N, V), 0.0), 3.0) * 0.25;    // soft rim
      c += albedo * uBeat * 0.15;
    } else if (uMode == 1) {
      // ---------- floor ----------
      fade = 1.0 - clamp(-vWorld.z / 45.0, 0.0, 1.0) * 0.85;
      c = floorColor(vWorld, V);
    } else {
      // ---------- EQ bars: chrome ----------
      fade = 1.0 - vAge;
      // near-silver metal with just a hint of the bar's level color
      vec3 tint = mix(vec3(0.95, 0.96, 1.0), ramp(clamp(vLevel, 0.0, 1.0)), 0.18);
      vec3 R = reflect(-V, N);
      float fres = pow(1.0 - max(dot(N, V), 0.0), 5.0);
      vec3 F = mix(tint, vec3(1.0), fres);                    // brighter at glancing angles
      c = reflected(vWorld, R) * F;

      // sharp glints where a spotlight hits the chrome
      for (int i = 0; i < NUM_LIGHTS; i++) {
        vec3 toL = uLightPos[i] - vWorld;
        float d2 = dot(toL, toL);
        vec3 L = toL * inversesqrt(d2);
        float att = 1.0 / (1.0 + 0.004 * d2);
        float spot = smoothstep(0.974, 0.9925, dot(-L, uLightDir[i]));
        float rl = max(dot(R, L), 0.0);
        float glint = pow(rl, 400.0) * 6.0 + pow(rl, 40.0) * 0.5;
        c += uLightCol[i] * att * (spot + 0.02) * glint * F;
        c += uLightCol[i] * pow(rl, 900.0) * 0.08;            // fixture sparkle
      }
    }

    c = mix(bg, c, pow(fade, 1.3));   // older rows fade into the background
    gl_FragColor = vec4(c, alpha);
  }
`;

function compile(type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(s));
  }
  return s;
}

const program = gl.createProgram();
gl.attachShader(program, compile(gl.VERTEX_SHADER, vsSource));
gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fsSource));
gl.linkProgram(program);
if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
  throw new Error(gl.getProgramInfoLog(program));
}
gl.useProgram(program);

const loc = {
  aPos:    gl.getAttribLocation(program, 'aPos'),
  aNormal: gl.getAttribLocation(program, 'aNormal'),
  aPart:   gl.getAttribLocation(program, 'aPart'),
  uBend:   gl.getUniformLocation(program, 'uBend'),
  uJaw:    gl.getUniformLocation(program, 'uJaw'),
  uKey:    gl.getUniformLocation(program, 'uKey'),
  uProj:   gl.getUniformLocation(program, 'uProj'),
  uView:   gl.getUniformLocation(program, 'uView'),
  uModel:  gl.getUniformLocation(program, 'uModel'),
  uLevel:  gl.getUniformLocation(program, 'uLevel'),
  uAge:    gl.getUniformLocation(program, 'uAge'),
  uBeat:   gl.getUniformLocation(program, 'uBeat'),
  uMode:     gl.getUniformLocation(program, 'uMode'),
  uEye:      gl.getUniformLocation(program, 'uEye'),
  uOrbColor: gl.getUniformLocation(program, 'uOrbColor'),
  uLightPos: gl.getUniformLocation(program, 'uLightPos'),
  uLightDir: gl.getUniformLocation(program, 'uLightDir'),
  uLightCol: gl.getUniformLocation(program, 'uLightCol'),
};

// Unit cube centered on the origin: 6 faces x 2 triangles x 3 vertices = 36
// Each vertex: x, y, z, nx, ny, nz
function buildCube() {
  const faces = [
    { n: [0, 0, 1],  v: [[-1,-1, 1], [ 1,-1, 1], [ 1, 1, 1], [-1, 1, 1]] },
    { n: [0, 0,-1],  v: [[ 1,-1,-1], [-1,-1,-1], [-1, 1,-1], [ 1, 1,-1]] },
    { n: [1, 0, 0],  v: [[ 1,-1, 1], [ 1,-1,-1], [ 1, 1,-1], [ 1, 1, 1]] },
    { n: [-1, 0, 0], v: [[-1,-1,-1], [-1,-1, 1], [-1, 1, 1], [-1, 1,-1]] },
    { n: [0, 1, 0],  v: [[-1, 1, 1], [ 1, 1, 1], [ 1, 1,-1], [-1, 1,-1]] },
    { n: [0,-1, 0],  v: [[-1,-1,-1], [ 1,-1,-1], [ 1,-1, 1], [-1,-1, 1]] },
  ];
  const out = [];
  for (const f of faces) {
    for (const i of [0, 1, 2, 0, 2, 3]) {
      const p = f.v[i];
      out.push(p[0] * 0.5, p[1] * 0.5, p[2] * 0.5, f.n[0], f.n[1], f.n[2]);
    }
  }
  return new Float32Array(out);
}

const cubeBuf = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, cubeBuf);
gl.bufferData(gl.ARRAY_BUFFER, buildCube(), gl.STATIC_DRAW);
function bindCube() {
  gl.bindBuffer(gl.ARRAY_BUFFER, cubeBuf);
  gl.enableVertexAttribArray(loc.aPos);
  gl.vertexAttribPointer(loc.aPos, 3, gl.FLOAT, false, 24, 0);
  gl.enableVertexAttribArray(loc.aNormal);
  gl.vertexAttribPointer(loc.aNormal, 3, gl.FLOAT, false, 24, 12);
  gl.disableVertexAttribArray(loc.aPart);
  gl.vertexAttrib1f(loc.aPart, 0);
}

// Pill (capsule) shape for the people: a cylinder with a half sphere on each end.
// Centered on the origin, PERSON_H tall. Each vertex: x, y, z, nx, ny, nz
function buildCapsule(radius, height, segments, capRings) {
  const half = height / 2 - radius;        // half length of the straight middle part
  const rings = [];                         // each ring: [latitude, y offset]
  for (let k = 0; k <= capRings; k++) rings.push([-Math.PI / 2 + (k / capRings) * Math.PI / 2, -half]);
  for (let k = 0; k <= capRings; k++) rings.push([(k / capRings) * Math.PI / 2, half]);
  const vert = (ring, j) => {
    const [lat, yOff] = rings[ring];
    const lon = (j / segments) * Math.PI * 2;
    const nx = Math.cos(lat) * Math.cos(lon), ny = Math.sin(lat), nz = Math.cos(lat) * Math.sin(lon);
    return [nx * radius, ny * radius + yOff, nz * radius, nx, ny, nz];
  };
  const out = [];
  for (let r = 0; r < rings.length - 1; r++) {
    for (let j = 0; j < segments; j++) {
      const a = vert(r, j), b = vert(r, j + 1), c = vert(r + 1, j + 1), d = vert(r + 1, j);
      out.push(...a, ...b, ...c, ...a, ...c, ...d);
    }
  }
  return new Float32Array(out);
}
// ------------------------------------------------------------
// Tuna model, built from scratch (no outside assets).
// Nose toward +x (x = 1), tail tips at x = -1. Back toward +y, sides toward +/-z.
// Each vertex: x, y, z, nx, ny, nz, part (0 body, 1 fin, 2 eye, 4 finlet)
// ------------------------------------------------------------
const NOSE = 1.0, STALK = -0.62;        // body runs from the nose to the thin tail stalk
function smooth01(a, b, x) { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); }
function bodyDepth(x) {                 // half the body's height at x
  const u = (NOSE - x) / (NOSE - STALK);
  const a = Math.min(u / 0.45, 1);
  const nose = 1 - (1 - a) * (1 - a) * (1 - 0.35 * a);   // pointed snout, deep chest
  const tail = 1 - 0.9 * smooth01(0.42, 1.0, u);          // long taper to a very thin stalk
  return 0.25 * nose * tail + 0.012;
}
function bodyWidth(x) {                 // half the body's width at x (nearly round; stalk has side keels)
  const u = (NOSE - x) / (NOSE - STALK);
  return bodyDepth(x) * (0.78 + 0.9 * smooth01(0.8, 1.0, u)) + 0.004;
}
function buildTuna() {
  const out = [];
  const push = (p, n, part) => out.push(p[0], p[1], p[2], n[0], n[1], n[2], part);
  // body: rings of an oval cross section
  const RINGS = 32, SEG = 20;
  const pt = (i, j) => {
    const x = NOSE - (i / RINGS) * (NOSE - STALK);
    const a = (j / SEG) * Math.PI * 2;
    return [x, Math.cos(a) * bodyDepth(x) * (Math.cos(a) < 0 ? 0.93 : 1), Math.sin(a) * bodyWidth(x)];
  };
  const nrm = (i, j) => {
    if (i === 0) return [1, 0, 0];
    const p = pt(i, j), a = pt(Math.min(i + 1, RINGS), j), b = pt(i - 1, j), c = pt(i, j + 1), d = pt(i, j - 1);
    const t1 = [a[0] - b[0], a[1] - b[1], a[2] - b[2]], t2 = [c[0] - d[0], c[1] - d[1], c[2] - d[2]];
    let n = [t1[1] * t2[2] - t1[2] * t2[1], t1[2] * t2[0] - t1[0] * t2[2], t1[0] * t2[1] - t1[1] * t2[0]];
    if (n[1] * p[1] + n[2] * p[2] < 0) n = n.map(v => -v);
    const l = Math.hypot(...n) || 1;
    return n.map(v => v / l);
  };
  // the mouth line runs from the nose tip back to the jaw hinge; body triangles
  // below it belong to the lower jaw (part 6), which can swing open
  const mouthY = x => -0.02 + (x - 0.8) * 0.1;
  for (let i = 0; i < RINGS; i++) for (let j = 0; j < SEG; j++) {
    const q = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]];
    // decide per patch (not per triangle) so the lip line comes out straight, not zigzag
    const corners = q.map(k => pt(...k));
    const cx = corners.reduce((s, c) => s + c[0], 0) / 4, cy = corners.reduce((s, c) => s + c[1], 0) / 4;
    const part = cx > 0.8 && cy < mouthY(cx) ? 6 : 0;
    for (const k of [0, 1, 2, 0, 2, 3]) push(corners[k], nrm(...q[k]), part);
  }
  for (let j = 0; j < SEG; j++) {       // cap the end of the tail stalk
    push([STALK - 0.01, 0, 0], [-1, 0, 0], 0); push(pt(RINGS, j + 1), [-1, 0, 0], 0); push(pt(RINGS, j), [-1, 0, 0], 0);
  }
  // flat fins, drawn as fans
  const fan = (center, pts, part, side = [0, 0, 1]) => {
    for (let k = 0; k < pts.length - 1; k++) { push(center, side, part); push(pts[k], side, part); push(pts[k + 1], side, part); }
  };
  const topY = x => bodyDepth(x) * 0.97, botY = x => -bodyDepth(x) * 0.9;
  fan([STALK + 0.02, 0, 0], [                                  // tall crescent tail
    [STALK, 0.03, 0], [-0.74, 0.18, 0], [-0.88, 0.36, 0], [-1.0, 0.5, 0],
    [-0.93, 0.3, 0], [-0.86, 0.12, 0], [-0.84, 0, 0], [-0.86, -0.12, 0], [-0.93, -0.3, 0],
    [-1.0, -0.5, 0], [-0.88, -0.36, 0], [-0.74, -0.18, 0], [STALK, -0.03, 0]], 1);
  fan([0.25, topY(0.25) - 0.02, 0], [[0.45, topY(0.45) - 0.01, 0], [0.4, topY(0.4) + 0.12, 0], [0.3, topY(0.3) + 0.1, 0],
       [0.15, topY(0.15) + 0.05, 0], [0.06, topY(0.06) - 0.01, 0]], 1);                      // first back fin
  fan([-0.02, topY(-0.02) - 0.02, 0], [[0.06, topY(0.06) - 0.01, 0], [0.02, topY(0.02) + 0.12, 0],
       [-0.08, topY(-0.08) + 0.24, 0], [-0.13, topY(-0.13) + 0.27, 0], [-0.1, topY(-0.1) + 0.12, 0], [-0.14, topY(-0.14) - 0.01, 0]], 1);
  fan([-0.04, botY(-0.04) + 0.02, 0], [[0.04, botY(0.04) + 0.01, 0], [0.0, botY(0.0) - 0.11, 0],
       [-0.1, botY(-0.1) - 0.22, 0], [-0.15, botY(-0.15) - 0.25, 0], [-0.12, botY(-0.12) - 0.1, 0], [-0.16, botY(-0.16) + 0.01, 0]], 1);
  for (let k = 0; k < 8; k++) {                                 // yellow finlets, top and bottom
    const x = -0.2 - k * 0.052, s = 0.045 - k * 0.002;
    push([x + 0.02, topY(x + 0.02) - 0.005, 0], [0, 0, 1], 4); push([x - 0.03, topY(x) + s, 0], [0, 0, 1], 4); push([x - 0.025, topY(x - 0.025) - 0.005, 0], [0, 0, 1], 4);
    push([x + 0.02, botY(x + 0.02) + 0.005, 0], [0, 0, 1], 4); push([x - 0.03, botY(x) - s, 0], [0, 0, 1], 4); push([x - 0.025, botY(x - 0.025) + 0.005, 0], [0, 0, 1], 4);
  }
  for (const s of [1, -1]) {                                    // long side fins
    const w0 = bodyWidth(0.55) * 0.95;
    fan([0.52, -0.03, w0 * s], [[0.58, 0.0, w0 * s], [0.42, -0.03, (w0 + 0.05) * s], [0.15, -0.06, (w0 + 0.08) * s],
         [0.0, -0.07, (w0 + 0.08) * s], [0.25, -0.08, (w0 + 0.04) * s], [0.5, -0.06, w0 * s]], 1, [0, 1, 0]);
    const y0 = botY(0.5) + 0.01;                                // small belly fins
    fan([0.5, y0, 0.02 * s], [[0.54, y0, 0.03 * s], [0.38, y0 - 0.08, 0.06 * s], [0.44, y0 - 0.01, 0.03 * s]], 1, [0, 0, s]);
    const cx = 0.83, cy = 0.035, cz = bodyWidth(0.83) * 0.82 * s, r = 0.042;   // eyes
    const sp = (a, b) => {
      const th = a / 6 * Math.PI, ph = b / 10 * Math.PI * 2;
      const n = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)];
      return [[cx + n[0] * r, cy + n[1] * r, cz + n[2] * r * 0.7], n];
    };
    for (let i = 0; i < 6; i++) for (let j = 0; j < 10; j++) {
      const q = [sp(i, j), sp(i + 1, j), sp(i + 1, j + 1), sp(i, j + 1)];
      for (const k of [0, 1, 2, 0, 2, 3]) push(q[k][0], q[k][1], 2);
    }
  }
  return new Float32Array(out);
}
const tunaData = buildTuna();
const TUNA_VERTS = tunaData.length / 7;
const tunaBuf = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, tunaBuf);
gl.bufferData(gl.ARRAY_BUFFER, tunaData, gl.STATIC_DRAW);
function bindTuna() {
  gl.bindBuffer(gl.ARRAY_BUFFER, tunaBuf);
  gl.vertexAttribPointer(loc.aPos, 3, gl.FLOAT, false, 28, 0);
  gl.vertexAttribPointer(loc.aNormal, 3, gl.FLOAT, false, 28, 12);
  gl.enableVertexAttribArray(loc.aPart);
  gl.vertexAttribPointer(loc.aPart, 1, gl.FLOAT, false, 28, 24);
}

// full 4x4 matrix helpers for the tuna, which need rotation (column-major)
function m4mul(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s;
  }
  return o;
}
const m4translate = (x, y, z) => new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, x,y,z,1]);
const m4scale = s => new Float32Array([s,0,0,0, 0,s,0,0, 0,0,s,0, 0,0,0,1]);
const m4scale3 = (x, y, z) => new Float32Array([x,0,0,0, 0,y,0,0, 0,0,z,0, 0,0,0,1]);
const m4rotX = a => { const c = Math.cos(a), s = Math.sin(a); return new Float32Array([1,0,0,0, 0,c,s,0, 0,-s,c,0, 0,0,0,1]); };
const m4rotY = a => { const c = Math.cos(a), s = Math.sin(a); return new Float32Array([c,0,-s,0, 0,1,0,0, s,0,c,0, 0,0,0,1]); };
const m4rotZ = a => { const c = Math.cos(a), s = Math.sin(a); return new Float32Array([c,s,0,0, -s,c,0,0, 0,0,1,0, 0,0,0,1]); };

const capsuleData = buildCapsule(PERSON_R, PERSON_H, 16, 5);
const CAPSULE_VERTS = capsuleData.length / 6;
const capsuleBuf = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, capsuleBuf);
gl.bufferData(gl.ARRAY_BUFFER, capsuleData, gl.STATIC_DRAW);
function bindCapsule() {
  gl.bindBuffer(gl.ARRAY_BUFFER, capsuleBuf);
  gl.vertexAttribPointer(loc.aPos, 3, gl.FLOAT, false, 24, 0);
  gl.vertexAttribPointer(loc.aNormal, 3, gl.FLOAT, false, 24, 12);
}

// ------------------------------------------------------------
// Light beams: a second shader that draws a see-through glowing cone
// ------------------------------------------------------------
const beamVs = `
  attribute vec3 aPos;          // cone space: apex at 0, rim at z = 1
  uniform mat4 uProj;
  uniform mat4 uView;
  uniform mat4 uModel;
  varying vec3 vWorld;
  varying float vT;             // 0 at the light, 1 at the far end
  void main() {
    vec4 w = uModel * vec4(aPos, 1.0);
    vWorld = w.xyz;
    vT = aPos.z;
    gl_Position = uProj * uView * w;
  }
`;

const beamFs = `
  #ifdef GL_FRAGMENT_PRECISION_HIGH
  precision highp float;
  #else
  precision mediump float;
  #endif
  varying vec3 vWorld;
  varying float vT;
  uniform vec3 uApex;
  uniform vec3 uAxis;
  uniform vec3 uEye;
  uniform vec3 uColor;
  void main() {
    // How directly does this spot on the cone face the camera?
    // Near 1 along the middle of the beam, near 0 at its edges,
    // which gives a soft, hazy beam instead of a solid cone.
    vec3 rel = vWorld - uApex;
    vec3 rad = rel - uAxis * dot(rel, uAxis) + vec3(1e-5);
    vec3 V = normalize(uEye - vWorld);
    float facing = abs(dot(normalize(rad), V));
    float along = pow(1.0 - vT, 1.3);          // fades out toward the floor
    float a = facing * facing * along * 0.45;
    gl_FragColor = vec4(uColor * a, 1.0);      // drawn with additive blending
  }
`;

const beamProgram = gl.createProgram();
gl.attachShader(beamProgram, compile(gl.VERTEX_SHADER, beamVs));
gl.attachShader(beamProgram, compile(gl.FRAGMENT_SHADER, beamFs));
gl.linkProgram(beamProgram);
if (!gl.getProgramParameter(beamProgram, gl.LINK_STATUS)) {
  throw new Error(gl.getProgramInfoLog(beamProgram));
}
const bloc = {
  aPos:   gl.getAttribLocation(beamProgram, 'aPos'),
  uProj:  gl.getUniformLocation(beamProgram, 'uProj'),
  uView:  gl.getUniformLocation(beamProgram, 'uView'),
  uModel: gl.getUniformLocation(beamProgram, 'uModel'),
  uApex:  gl.getUniformLocation(beamProgram, 'uApex'),
  uAxis:  gl.getUniformLocation(beamProgram, 'uAxis'),
  uEye:   gl.getUniformLocation(beamProgram, 'uEye'),
  uColor: gl.getUniformLocation(beamProgram, 'uColor'),
};

// open cone: apex at the origin, circular rim of radius 1 at z = 1
function buildCone(segments) {
  const out = [];
  for (let j = 0; j < segments; j++) {
    const a0 = j / segments * Math.PI * 2, a1 = (j + 1) / segments * Math.PI * 2;
    out.push(0, 0, 0,
             Math.cos(a0), Math.sin(a0), 1,
             Math.cos(a1), Math.sin(a1), 1);
  }
  return new Float32Array(out);
}
const CONE_SEGMENTS = 40;
const coneBuf = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, coneBuf);
gl.bufferData(gl.ARRAY_BUFFER, buildCone(CONE_SEGMENTS), gl.STATIC_DRAW);

function bindCone() {
  gl.disableVertexAttribArray(loc.aNormal);
  gl.bindBuffer(gl.ARRAY_BUFFER, coneBuf);
  gl.enableVertexAttribArray(bloc.aPos);
  gl.vertexAttribPointer(bloc.aPos, 3, gl.FLOAT, false, 12, 0);
}

gl.useProgram(program);
bindCube();

gl.enable(gl.DEPTH_TEST);
gl.clearColor(0.02, 0.024, 0.04, 1);

// ------------------------------------------------------------
// Small matrix helpers (column-major, like gl-matrix)
// ------------------------------------------------------------
function perspective(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

function normalize(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

function lookAt(eye, center, up) {
  const z = normalize([eye[0] - center[0], eye[1] - center[1], eye[2] - center[2]]);
  const x = normalize(cross(up, z));
  const y = cross(z, x);
  return new Float32Array([
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot(x, eye), -dot(y, eye), -dot(z, eye), 1,
  ]);
}

// translate + scale in one matrix (no rotation needed for the bars)
const model = new Float32Array(16);
function setModel(tx, ty, tz, sx, sy, sz) {
  model.fill(0);
  model[0] = sx; model[5] = sy; model[10] = sz; model[15] = 1;
  model[12] = tx; model[13] = ty; model[14] = tz;
}

function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.max(1, Math.floor(canvas.clientWidth * dpr));
  canvas.height = Math.max(1, Math.floor(canvas.clientHeight * dpr));
  gl.viewport(0, 0, canvas.width, canvas.height);
  const proj = perspective(50 * Math.PI / 180, canvas.width / canvas.height, 0.1, 300);
  gl.useProgram(beamProgram);
  gl.uniformMatrix4fv(bloc.uProj, false, proj);
  gl.useProgram(program);
  gl.uniformMatrix4fv(loc.uProj, false, proj);
}
new ResizeObserver(resize).observe(canvas);   // the canvas fills the viewer area
resize();

// ------------------------------------------------------------
// Audio setup
// ------------------------------------------------------------
let ctx, analyser, data;
let source = null;      // the AudioBufferSourceNode currently playing
let playing = false;
let bins = [];          // [startBin, endBin] for each band

function setupAudioGraph() {
  ctx = new (window.AudioContext || window.webkitAudioContext)();
  analyser = ctx.createAnalyser();
  analyser.fftSize = 4096;               // ~11 Hz per bin at 44.1/48 kHz
  analyser.smoothingTimeConstant = 0.5;
  data = new Float32Array(analyser.frequencyBinCount);   // loudness per bin in dB
  analyser.connect(ctx.destination);     // so you can hear it
  computeBins();
}

// Split MIN_HZ..MAX_HZ into BANDS log-spaced bands and convert to bin indexes
function computeBins() {
  const hzPerBin = ctx.sampleRate / analyser.fftSize;
  bins = [];
  let lastStart = -1;
  for (let i = 0; i < BANDS; i++) {
    const lo = MIN_HZ * Math.pow(MAX_HZ / MIN_HZ, i / BANDS);
    const hi = MIN_HZ * Math.pow(MAX_HZ / MIN_HZ, (i + 1) / BANDS);
    // low bands are narrower than one bin, so make sure each band gets its own bin
    const start = Math.max(Math.round(lo / hzPerBin), lastStart + 1);
    const end = Math.max(start + 1, Math.round(hi / hzPerBin));
    bins.push([start, Math.min(end, data.length)]);
    lastStart = start;
  }
}

// Decode the whole file into memory and play it through the analyser.
// Decoding an ArrayBuffer avoids the browser's cross-origin rules, so a file
// chosen with the picker works even when index.html is opened by double-clicking.
async function playArrayBuffer(arrayBuffer, label) {
  if (!ctx) setupAudioGraph();
  await ctx.resume();                    // browsers require a user click before audio
  msg.textContent = 'Decoding audio...';
  const buffer = await ctx.decodeAudioData(arrayBuffer);

  if (source) { source.stop(); source.disconnect(); }
  source = ctx.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  source.connect(analyser);
  source.start();
  songBuffer = buffer;
  songStart = ctx.currentTime;
  vocalEnv = null;                       // a new song needs its own vocal split
  splitVocals();                         // separate its vocals in the background right away
  playing = true;

  msg.textContent = '';
  document.getElementById('viz-track').textContent = label;
  document.getElementById('viz-overlay').style.display = 'none';
  document.getElementById('viz-hud').style.display = 'flex';
  document.getElementById('viz-play').textContent = 'Pause';
}

// ------------------------------------------------------------
// Turning FFT data into cube heights
// ------------------------------------------------------------
const levels = new Float32Array(BANDS);    // smoothed, shown on the front row

// ------------------------------------------------------------
// The crowd
// ------------------------------------------------------------
// One column of people per band: bass on the left, treble on the right.
// Each person jumps when their band is loud enough. Louder = higher jump,
// up to MAX_JUMP. Small random differences keep them from moving in lockstep.
// hue (0..1), saturation, value -> [r, g, b]
function hsvColor(h, s, v) {
  const i = Math.floor(h * 6), f = h * 6 - i;
  const p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
  return [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i % 6];
}

// one color per band: bass red ... treble blue
const BAND_COLORS = Array.from({ length: BANDS }, (_, b) => hsvColor(b / (BANDS - 1) * 0.7, 0.55, 0.85));
const TUNA_COLORS = Array.from({ length: BANDS }, (_, b) => hsvColor(b / (BANDS - 1) * 0.7, 0.75, 0.85));

// Two groups share the same jumping logic:
//   crowd  (Level 4): 640 pill-shaped people
//   school (Level 5): 320 tuna in a smaller area, so the camera can get closer
// Everyone gets a random band (every band has the same number of members) and a
// random spot, so no band stays in one area.

// Random spots spread over an area, at least `gap` apart so nobody overlaps.
// Uses "dart throwing": try random spots and keep the first one far enough from everyone.
function scatterSpots(count, area, gap) {
  const { xMin, xMax, zMin, zMax } = area;
  const cell = gap, cols = Math.ceil((xMax - xMin) / cell), grid = new Map();
  const key = (cx, cz) => cz * cols + cx;
  const spots = [];
  for (let n = 0; n < count; n++) {
    let best = null;
    for (let tries = 0; tries < 400 && !best; tries++) {
      const x = xMin + Math.random() * (xMax - xMin), z = zMin + Math.random() * (zMax - zMin);
      const cx = Math.floor((x - xMin) / cell), cz = Math.floor((z - zMin) / cell);
      let ok = true;
      for (let dz = -1; dz <= 1 && ok; dz++) for (let dx = -1; dx <= 1 && ok; dx++) {
        for (const q of grid.get(key(cx + dx, cz + dz)) || []) {
          if ((q[0] - x) ** 2 + (q[1] - z) ** 2 < gap * gap) { ok = false; break; }
        }
      }
      if (ok) best = [x, z, key(cx, cz)];
    }
    if (!best) {   // area is crowded: accept any spot
      const x = xMin + Math.random() * (xMax - xMin), z = zMin + Math.random() * (zMax - zMin);
      best = [x, z, key(Math.floor((x - xMin) / cell), Math.floor((z - zMin) / cell))];
    }
    if (!grid.has(best[2])) grid.set(best[2], []);
    grid.get(best[2]).push(best);
    spots.push(best);
  }
  return spots;
}

// Build a group: `perBand` members for each band, shuffled, at random spots
function makeGroup(perBand, area, gap, isTuna) {
  const bands = [];
  for (let b = 0; b < BANDS; b++) for (let k = 0; k < perBand; k++) bands.push(b);
  for (let i = bands.length - 1; i > 0; i--) {             // Fisher-Yates shuffle
    const j = Math.floor(Math.random() * (i + 1));
    [bands[i], bands[j]] = [bands[j], bands[i]];
  }
  const spots = scatterSpots(bands.length, area, gap);
  return bands.map((band, i) => ({
    band,
    tuna: isTuna,
    x: spots[i][0], z: spots[i][1],
    size: 0.88 + Math.random() * 0.24,       // some people are taller than others
    threshold: 0.3 + Math.random() * 0.2,    // how loud their band must be to jump
    effort: 0.75 + Math.random() * 0.25,     // how hard they jump
    y: 0,                                    // height off the floor
    vy: 0,                                   // vertical speed
    wait: -1,                                // reaction delay before the next jump
    // tuna: which side it lies on, and the state of the current flop
    side: Math.random() < 0.5 ? 1 : -1, rollFrom: 1, air: 1, flight: 1, flips: 0, strength: 0,
    heading: (Math.random() < 0.5 ? 0.5 : -0.5) * Math.PI + (Math.random() - 0.5) * 0.6,  // nose roughly front or back
  }));
}

const CROWD_AREA = { xMin: -(BANDS - 1) * SPACING / 2 - 0.3, xMax: (BANDS - 1) * SPACING / 2 + 0.3,
                     zMin: -(ROWS - 1) * ROW_SPACING - 0.3, zMax: 0.3 };
const SCHOOL_AREA = { xMin: -12, xMax: 12, zMin: -SCHOOL_DEPTH, zMax: 0.3 };
const crowd = makeGroup(ROWS, CROWD_AREA, PERSON_R * 2.4, false);       // 20 per band = 640
const school = makeGroup(SCHOOL_PER_BAND, SCHOOL_AREA, 1.0, true);      // 10 per band = 320

function updateGroup(group, dt) {
  for (const p of group) {
    const level = levels[p.band];
    if (p.y > 0 || p.vy > 0) {
      // in the air: fall with gravity
      p.vy -= GRAVITY * dt;
      p.y += p.vy * dt;
      p.air += dt;
      if (p.y <= 0) { p.y = 0; p.vy = 0; p.wait = -1; p.air = p.flight; }   // landed
    } else if (level > p.threshold) {
      // on the ground and the music is loud: jump after a short random reaction time
      if (p.wait < 0) p.wait = Math.random() * 0.12;
      p.wait -= dt;
      if (p.wait <= 0) {
        const strength = Math.min(level, 1) * p.effort;           // 0..1, how intense this jump is
        const jump = p.tuna ? strength * TUNA_JUMP : strength * MAX_JUMP * p.size;
        if (jump > 0.08) {
          p.vy = Math.sqrt(2 * GRAVITY * jump);                    // speed needed to reach that height
          p.flight = 2 * p.vy / GRAVITY;                           // time until landing
          p.air = 0;
          p.strength = strength;
          p.rollFrom = p.side;                                     // tuna flop: land on the other side
          p.side = -p.side;
          p.flips = strength >= FLIP_AT ? 1 : 0;                   // intense: add a full flip
        }
        p.wait = -1;
      }
    } else {
      p.wait = -1;
    }
  }
}
function updateCrowd(dt) {
  updateGroup(crowd, dt);
  updateGroup(school, dt);
}

// beat detection state
let bassAvg = 0, beat = 0, lastBeatTime = 0;

// peak caps: small markers that sit at each bar's recent highest point
const peaks = new Float32Array(BANDS);
const peakHold = new Float32Array(BANDS);   // seconds left before the cap starts falling
const peakVel = new Float32Array(BANDS);    // fall speed, speeds up like gravity

const bandBytes = new Float32Array(BANDS);  // band loudness 0..1, used by the lights
let tiltDb = null;                          // per band tilt in dB

// Read the real spectrum: average the power in each band, convert to dB,
// apply the tilt, then map DB_FLOOR..DB_CEIL to 0..1.
// Bars keep their true relative heights, so the spectrum has its real shape.
function readBands() {
  analyser.getFloatFrequencyData(data);
  if (!tiltDb) {
    const hzPerBin = ctx.sampleRate / analyser.fftSize;
    tiltDb = bins.map(([s, e]) => TILT_DB * Math.log2(((s + e) / 2) * hzPerBin / 1000));
  }
  const raw = new Float32Array(BANDS);
  for (let i = 0; i < BANDS; i++) {
    const [s, e] = bins[i];
    let power = 0;
    for (let b = s; b < e; b++) power += Math.pow(10, data[b] / 10);   // dB -> power
    const db = 10 * Math.log10(power / (e - s) + 1e-20) + tiltDb[i];
    const v = Math.min(Math.max((db - DB_FLOOR) / (DB_CEIL - DB_FLOOR), 0), 1);
    raw[i] = v;
    bandBytes[i] = v;
  }
  return raw;
}

// Like a real meter: jump up quickly, fall at a steady rate.
// raw is null when paused, so everything falls to zero.
function updateLevels(raw, dt) {
  for (let i = 0; i < BANDS; i++) {
    const target = raw ? raw[i] : 0;
    if (target > levels[i]) levels[i] += (target - levels[i]) * 0.7;
    else levels[i] = Math.max(target, levels[i] - FALL_RATE * dt);

    // peak cap: jumps to a new high, holds, then drops with gravity
    if (levels[i] >= peaks[i]) {
      peaks[i] = levels[i]; peakHold[i] = PEAK_HOLD; peakVel[i] = 0;
    } else if (peakHold[i] > 0) {
      peakHold[i] -= dt;
    } else {
      peakVel[i] += 2.5 * dt;
      peaks[i] = Math.max(levels[i], peaks[i] - peakVel[i] * dt);
    }
  }
}

// beat = bass jumping clearly above its recent average
function detectBeat(raw, now) {
  const bass = (raw[0] + raw[1] + raw[2] + raw[3] + raw[4]) / 5;
  bassAvg = bassAvg * 0.95 + bass * 0.05;
  if (bass > bassAvg + 0.1 && now - lastBeatTime > 250) {
    beat = 1;
    lastBeatTime = now;
  }
  beat *= 0.9;
}

// ------------------------------------------------------------
// Music driven lights
// ------------------------------------------------------------
// Each spotlight is mounted in a fixed spot above the grid and only rotates.
// What moves is its "aim point" on the floor. Each light listens to one slice
// of the spectrum and measures how fast that slice is changing ("agitation"):
//   low agitation (sustained notes)  -> the beam sweeps slowly along a smooth
//                                       path, color drifts slowly
//   high agitation (rapid changes)   -> the beam whips to new spots, reverses
//                                       direction, and snaps to new colors
const LIGHT_GROUPS = [[0, 7], [7, 15], [15, 23], [23, 32]];  // bass, low mid, high mid, treble
const BOUNDS = { x: [-22, 22], y: [0, 0], z: [-30, 4] };     // where beams can aim (the floor)
const MOUNTS = [[-18, 15, -4], [-6, 15, -4], [6, 15, -4], [18, 15, -4]];  // fixed light positions

function rand(a, b) { return a + Math.random() * (b - a); }
function randomPoint() {
  return [rand(...BOUNDS.x), rand(...BOUNDS.y), rand(...BOUNDS.z)];
}

const lights = LIGHT_GROUPS.map((group, i) => ({
  group,
  mount: MOUNTS[i],            // fixed position of the light
  pos: randomPoint(),          // aim point on the floor (this is what moves)
  vel: [0, 0, 0],
  target: randomPoint(),       // where a fast jump is heading
  hue: i / LIGHT_COUNT,        // shown hue (can go past 1, it wraps)
  hueTarget: i / LIGHT_COUNT,  // hue it is moving toward
  energy: 0,                   // loudness of its bands, controls brightness
  flux: 0,                     // short term rate of change
  fluxLong: 0.012,             // ~10 second average rate of change
  agit: 0,                     // 0 = calm, 1 = frantic
  phase: rand(0, 100),         // position along the smooth path
  dir: 1,                      // path direction, flips on hits
  lastHit: 0,
  flash: 0,                    // strobe flash on hits, decays quickly
  seed: i * 1.7,
}));

let prevBytes = null;          // band loudness from last frame

// Fixtures: every physical spotlight. Each one belongs to a band light above
// and copies its color, brightness, flashes and path. The overhead row aims
// exactly at the band's aim point; the others aim at the same moving point
// shifted toward their own side, so beams from the same band move together.
//   mount: fixed position, band: 0 bass .. 3 treble, offset: aim shift, power: brightness
const FIXTURES = [];
for (let b = 0; b < 4; b++) {
  const z = -3 - b * 7;                               // spread along the side, front to back
  FIXTURES.push({ mount: MOUNTS[b],           band: b, offset: [0, 0, 0],  power: 1.0  });  // overhead
  FIXTURES.push({ mount: [-29, 11, z],        band: b, offset: [-6, 0, 0], power: 0.6 });  // left side
  FIXTURES.push({ mount: [ 29, 11, z],        band: b, offset: [ 6, 0, 0], power: 0.6 });  // right side
  FIXTURES.push({ mount: [-18 + b * 12, 2.5, 9], band: b, offset: [0, 0, 5], power: 0.6 }); // front, near the floor so it does not block the view
}

const lightPosArr = new Float32Array(FIXTURE_COUNT * 3);
const lightColArr = new Float32Array(FIXTURE_COUNT * 3);
const lightDirArr = new Float32Array(FIXTURE_COUNT * 3);

// where a fixture is aiming: its band's aim point plus its offset, kept on the floor area
function aimPoint(fx) {
  const L = lights[fx.band];
  return [
    Math.min(Math.max(L.pos[0] + fx.offset[0], BOUNDS.x[0]), BOUNDS.x[1]),
    0,
    Math.min(Math.max(L.pos[2] + fx.offset[2], BOUNDS.z[0]), BOUNDS.z[1]),
  ];
}

// unit vector from a fixture's mount to its aim point
function beamDir(fx) {
  const a = aimPoint(fx);
  return normalize([a[0] - fx.mount[0], a[1] - fx.mount[1], a[2] - fx.mount[2]]);
}

// hue (0..1, wraps), saturation, value -> [r, g, b]
function hsv(h, s, v) {
  h = ((h % 1) + 1) % 1;
  const i = Math.floor(h * 6), f = h * 6 - i;
  const p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
  return [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i % 6];
}

// bytes: this frame's band loudness (0..1) before normalization, or null when paused
function updateLights(bytes, dt, now) {
  for (const L of lights) {
    const [a, b] = L.group;

    // brightness follows the smoothed bar heights of its bands
    let e = 0;
    for (let i = a; i < b; i++) e += levels[i];
    e /= (b - a);
    L.energy += (e - L.energy) * 0.25;

    // how much did these bands change since last frame?
    let f = 0;
    if (bytes && prevBytes) {
      for (let i = a; i < b; i++) f += Math.abs(bytes[i] - prevBytes[i]);
      f /= (b - a);
    }
    L.flux += (f - L.flux) * 0.08;
    if (bytes) L.fluxLong += (L.flux - L.fluxLong) * 0.0017;

    // agitation = current change rate compared to this song's normal change rate
    const ratio = L.flux / (L.fluxLong + 1e-4);
    const target = Math.min(Math.max((ratio - 0.7) / 0.6, 0), 1);
    L.agit += (target - L.agit) * (target > L.agit ? 0.35 : 0.035);

    // a sudden hit in these bands: new jump target, flip direction, new color
    if (bytes && f > L.flux * 1.6 && f > 0.008 && now - L.lastHit > 70) {
      L.lastHit = now;
      L.target = randomPoint();
      L.dir *= -1;
      const jump = 0.1 + 0.5 * L.agit;            // bigger color jumps when frantic
      L.hueTarget += (Math.random() < 0.5 ? -1 : 1) * jump;
      L.flash = 0.4 + 0.6 * L.agit;               // strobe, stronger when frantic
      // kick the beam toward its new target right away
      for (let c = 0; c < 3; c++) L.vel[c] += (L.target[c] - L.pos[c]) * 3 * L.agit;
    }
    L.flash *= Math.exp(-dt * 12);

    // smooth looping path for calm moments (speeds up a bit with agitation)
    L.phase += dt * (0.35 + L.agit * 1.2) * L.dir;
    const p = L.phase, k = L.seed;
    const calm = [
      Math.sin(p * 0.70 + k) * 17,
      0,
      -13 + Math.cos(p * 0.50 + k * 1.3) * 14,
    ];

    // blend between the smooth path and the jump target by agitation
    const w = L.agit;
    const stiff = 1.2 + w * 70;                          // stronger pull = faster motion
    const damp = 2 * Math.sqrt(stiff) * (0.75 - 0.35 * w); // calm: smooth, frantic: overshoots
    const shake = w * w * 6;                              // random jitter only when frantic
    const keys = ['x', 'y', 'z'];
    for (let c = 0; c < 3; c++) {
      const goal = calm[c] * (1 - w) + L.target[c] * w + (Math.random() - 0.5) * shake;
      const acc = (goal - L.pos[c]) * stiff - L.vel[c] * damp;
      L.vel[c] += acc * dt;
      L.pos[c] += L.vel[c] * dt;
      const [lo, hi] = BOUNDS[keys[c]];
      if (L.pos[c] < lo) { L.pos[c] = lo; L.vel[c] *= -0.5; }
      if (L.pos[c] > hi) { L.pos[c] = hi; L.vel[c] *= -0.5; }
    }

    // color: slow drift when calm, quick snaps when frantic
    L.hueTarget += dt * (0.02 + 0.15 * L.agit);
    L.hue += (L.hueTarget - L.hue) * (1 - Math.exp(-dt * (0.8 + L.agit * 25)));
  }
  if (bytes) prevBytes = bytes.slice();
}

function uploadLights() {
  FIXTURES.forEach((fx, i) => {
    const L = lights[fx.band];
    const rgb = hsv(L.hue, 0.85, 1);
    const bright = (0.6 + L.energy * 1.7) * (1 + L.flash * 1.5) * 3.5 * fx.power;   // flash = strobe on hits
    const d = beamDir(fx);
    for (let c = 0; c < 3; c++) {
      lightPosArr[i * 3 + c] = fx.mount[c];
      lightDirArr[i * 3 + c] = d[c];
      lightColArr[i * 3 + c] = rgb[c] * bright;
    }
  });
  gl.uniform3fv(loc.uLightPos, lightPosArr);
  gl.uniform3fv(loc.uLightDir, lightDirArr);
  gl.uniform3fv(loc.uLightCol, lightColArr);
}

// ------------------------------------------------------------
// Vocals: separation in the browser, and the singer's mouth
// ------------------------------------------------------------
let songBuffer = null;     // the decoded song, for separating the vocals
let songStart = 0;         // audio clock time when the song started
let vocalEnv = null;       // vocal loudness in dB, VOCAL_FPS values per second of song
let mouth = 0;             // 0 closed .. 1 fully open
const vocStatus = document.getElementById('viz-voc-status');
const vocBtn = document.getElementById('viz-voc');

// The separation runs in a background worker so the visuals keep moving.
// It splits the song into 7.8 second pieces (what the model expects), runs each
// through the model, blends the overlapping pieces back together, and returns
// how loud the vocals are at every moment.
const WORKER_SRC = `
const N = 343980, OVERLAP = Math.floor(N / 4), STRIDE = N - OVERLAP, VOCALS = 3;
self.onmessage = async (e) => {
  const { ortUrl, model, left, right, fps } = e.data;
  try {
    const ort = await import(ortUrl);
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(navigator.hardwareConcurrency || 4, 8) : 1;
    let session = null, used = '';
    for (const ep of ('gpu' in navigator) ? ['webgpu', 'wasm'] : ['wasm']) {
      try { session = await ort.InferenceSession.create(new Uint8Array(model), { executionProviders: [ep] }); used = ep; break; }
      catch (err) { postMessage({ type: 'log', text: ep + ' unavailable: ' + (err && err.message) }); }
    }
    if (!session) throw new Error('the model could not start on this device');
    if (session.inputNames.length !== 1) throw new Error('unexpected model inputs: ' + session.inputNames.join(', '));
    postMessage({ type: 'backend', ep: used, threads: ort.env.wasm.numThreads });
    const inName = session.inputNames[0];
    // run one chunk; if the GPU fails partway, switch to the CPU and keep going
    const runChunk = async (buf) => {
      const feeds = { [inName]: new ort.Tensor('float32', buf, [1, 2, N]) };
      try {
        return await session.run(feeds);
      } catch (err) {
        if (used !== 'webgpu') throw err;
        postMessage({ type: 'log', text: 'GPU run failed, switching to CPU: ' + (err && err.message) });
        session = await ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ['wasm'] });
        used = 'wasm';
        postMessage({ type: 'backend', ep: used, threads: ort.env.wasm.numThreads });
        return await session.run(feeds);
      }
    };
    const total = left.length;
    const outL = new Float32Array(total), outR = new Float32Array(total), wsum = new Float32Array(total);
    const win = new Float32Array(N);         // fade in and out over the overlaps
    for (let i = 0; i < N; i++) win[i] = Math.min(1, (i + 1) / OVERLAP, (N - i) / OVERLAP);
    const chunks = Math.max(1, Math.ceil((total - OVERLAP) / STRIDE));
    const buf = new Float32Array(2 * N);
    for (let c = 0; c < chunks; c++) {
      const start = c * STRIDE, len = Math.min(N, total - start);
      buf.fill(0);
      buf.set(left.subarray(start, start + len), 0);
      buf.set(right.subarray(start, start + len), N);
      const res = await runChunk(buf);
      // the stems are the largest output (some exports add small extra outputs)
      const out = Object.values(res).reduce((a, b) => (b.data.length > a.data.length ? b : a)).data;
      const row = Math.min(VOCALS, out.length / (2 * N) - 1) * 2 * N;   // vocals are the 4th stem
      for (let i = 0; i < len; i++) {
        const w = win[i];
        outL[start + i] += out[row + i] * w;
        outR[start + i] += out[row + N + i] * w;
        wsum[start + i] += w;
      }
      postMessage({ type: 'progress', done: c + 1, total: chunks });
    }
    // vocal loudness (dB) over time
    const hop = 44100 / fps, frames = Math.ceil(total / hop), env = new Float32Array(frames), W = 2048;
    for (let f = 0; f < frames; f++) {
      const center = Math.floor(f * hop);
      let sum = 0, n = 0;
      for (let i = Math.max(0, center - W / 2); i < Math.min(total, center + W / 2); i++) {
        const k = Math.max(wsum[i], 1e-8), v = (outL[i] + outR[i]) / (2 * k);
        sum += v * v; n++;
      }
      env[f] = 10 * Math.log10(sum / Math.max(n, 1) + 1e-12);
    }
    postMessage({ type: 'done', env, ep: used }, [env.buffer]);
  } catch (err) {
    postMessage({ type: 'error', text: String((err && err.message) || err) });
  }
};`;

// download the model once; the browser keeps a copy for next time when it can
async function loadVocalModel() {
  let cache = null;
  try { cache = await caches.open('vocal-model-v1'); } catch (e) { /* not available, e.g. opened as a file */ }
  const hit = cache && await cache.match(VOCAL_MODEL_URL);
  if (hit) return hit.arrayBuffer();
  const res = await fetch(VOCAL_MODEL_URL);
  if (!res.ok) throw new Error('model download failed (' + res.status + ')');
  const size = +res.headers.get('content-length') || 0;
  const reader = res.body.getReader(), parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    vocStatus.textContent = 'Vocals: downloading model ' +
      (size ? Math.round(got / size * 100) + '%' : Math.round(got / 1e6) + ' MB');
  }
  const bytes = new Uint8Array(got);
  let o = 0;
  for (const p of parts) { bytes.set(p, o); o += p.length; }
  if (cache) { try { await cache.put(VOCAL_MODEL_URL, new Response(bytes.slice())); } catch (e) {} }
  return bytes.buffer;
}

// The model is downloaded once per page visit and kept in memory (plus the browser cache when available)
let modelPromise = null;
function getVocalModel() {
  if (!modelPromise) modelPromise = loadVocalModel().catch(err => { modelPromise = null; throw err; });
  return modelPromise;
}

// Vocal loudness range for this song, set from its own vocals: quieter than vocalFloor
// keeps the mouth shut, vocalCeil or louder opens it fully
let vocalFloor = VOCAL_DB_FLOOR, vocalCeil = VOCAL_DB_CEIL;
function setVocalRange(env) {
  const sung = Array.from(env).filter(db => db > -80).sort((a, b) => a - b);
  if (sung.length < 50) { vocalFloor = VOCAL_DB_FLOOR; vocalCeil = VOCAL_DB_CEIL; return; }
  const at = q => sung[Math.min(sung.length - 1, Math.floor(q * sung.length))];
  vocalCeil = at(0.97);
  vocalFloor = Math.min(at(0.35), vocalCeil - 10);
}

// Runs automatically whenever a song starts (and from the Retry button if it failed).
// Starting a new song cancels a split that is still running for the old one.
let vocalJob = 0, vocalWorker = null;
async function splitVocals() {
  if (!songBuffer) return;
  const job = ++vocalJob, forSong = songBuffer;
  if (vocalWorker) { vocalWorker.terminate(); vocalWorker = null; }
  vocalEnv = null;
  vocBtn.hidden = true;
  try {
    vocStatus.textContent = 'Vocals: downloading model...';
    const model = (await getVocalModel()).slice(0);       // a copy, since the worker takes ownership of it
    if (job !== vocalJob) return;
    // the model wants stereo at 44.1 kHz
    vocStatus.textContent = 'Vocals: preparing audio...';
    const off = new OfflineAudioContext(2, Math.ceil(forSong.duration * 44100), 44100);
    const src = off.createBufferSource();
    src.buffer = forSong; src.connect(off.destination); src.start();
    const audio = await off.startRendering();
    if (job !== vocalJob) return;
    const left = audio.getChannelData(0).slice(), right = audio.getChannelData(audio.numberOfChannels > 1 ? 1 : 0).slice();
    const worker = vocalWorker = new Worker(URL.createObjectURL(new Blob([WORKER_SRC], { type: 'text/javascript' })), { type: 'module' });
    const env = await new Promise((resolve, reject) => {
      let ep = '';
      worker.onmessage = (e) => {
        const m = e.data;
        if (m.type === 'backend') ep = m.ep === 'webgpu' ? 'GPU' : 'CPU, ' + m.threads + ' thread' + (m.threads > 1 ? 's' : '');
        if (m.type === 'progress') vocStatus.textContent = 'Vocals: separating ' + m.done + ' / ' + m.total + ' (' + ep + ')';
        if (m.type === 'log') console.info('Vocal split:', m.text);
        if (m.type === 'done') resolve(m.env);
        if (m.type === 'error') reject(new Error(m.text));
      };
      worker.onerror = (e) => reject(new Error(e.message || 'the background worker could not start'));
      worker.postMessage({ ortUrl: new URL(ORT_URL, location.href).href, model, left, right, fps: VOCAL_FPS },
                         [model, left.buffer, right.buffer]);
    });
    worker.terminate();
    if (vocalWorker === worker) vocalWorker = null;
    if (job !== vocalJob || songBuffer !== forSong) return;   // a newer song took over
    setVocalRange(env);
    vocalEnv = env;
    vocStatus.textContent = 'Vocals ready';
  } catch (err) {
    if (job !== vocalJob) return;
    console.error('Vocal split failed:', err);
    vocStatus.textContent = 'Vocal split failed: ' + err.message;
    vocBtn.hidden = false;                                    // offer a retry
  }
}
vocBtn.addEventListener('click', (e) => { e.target.blur(); splitVocals(); });

// bands that cover the singing range, used as a rough stand-in until the vocals are separated
const VOICE_BANDS = [];
for (let i = 0; i < BANDS; i++) {
  const center = MIN_HZ * Math.pow(MAX_HZ / MIN_HZ, (i + 0.5) / BANDS);
  if (center >= 250 && center <= 3000) VOICE_BANDS.push(i);
}

// how open the mouth should be right now (0..1)
function vocalTarget() {
  if (!playing) return 0;
  if (vocalEnv && ctx && songBuffer) {
    const pos = (ctx.currentTime - songStart) % songBuffer.duration;
    const db = vocalEnv[Math.min(vocalEnv.length - 1, Math.max(0, Math.floor(pos * VOCAL_FPS)))];
    return Math.min(Math.max((db - vocalFloor) / (vocalCeil - vocalFloor), 0), 1);
  }
  let sum = 0;
  for (const i of VOICE_BANDS) sum += levels[i];
  return Math.min(Math.max((sum / VOICE_BANDS.length - 0.45) / 0.35, 0), 1);
}

// ------------------------------------------------------------
// EQ bars view: the spectrum scrolls back through these rows
// ------------------------------------------------------------
const eqHistory = Array.from({ length: EQ_ROWS }, () => new Float32Array(BANDS));
let lastShift = 0;

// ------------------------------------------------------------
// Tuna view: position and pose for one fish
// ------------------------------------------------------------
// Lying on its side on the floor. A jump rolls it over to the other side
// (the flop); intense jumps also turn it end over end (the flip).
const TUNA_REST = 0.2 * TUNA_SCALE;   // body center height when lying on its side
function tunaMatrix(p) {
  const k = Math.min(p.air / p.flight, 1);                 // 0 at takeoff, 1 at landing
  const ease = k * k * (3 - 2 * k);
  const roll = (p.rollFrom + (p.side - p.rollFrom) * ease) * Math.PI / 2;
  const airborne = p.y > 0;
  const pitch = (airborne ? (0.5 - k) * 0.5 * p.strength : 0) + p.flips * ease * Math.PI * 2;
  const lift = TUNA_REST + Math.abs(Math.cos(roll)) * 0.06 * TUNA_SCALE;
  return m4mul(m4translate(p.x, p.y + lift, p.z),
         m4mul(m4rotY(p.heading), m4mul(m4rotZ(pitch), m4mul(m4rotX(roll), m4scale(TUNA_SCALE)))));
}

// ------------------------------------------------------------
// Render loop
// ------------------------------------------------------------
let lastFrame = 0;
function frame(now) {
  const dt = Math.min((now - lastFrame) / 1000 || 0, 0.05);   // seconds, capped after tab switches
  lastFrame = now;
  if (!vizActive) { requestAnimationFrame(frame); return; }   // levels 0 to 2: the model viewer is showing

  if (analyser && playing) {
    const raw = readBands();
    updateLevels(raw, dt);
    detectBeat(raw, now);
    updateLights(bandBytes, dt, now);
  } else {
    // let everything settle down when paused
    updateLevels(null, dt);
    beat *= 0.9;
    updateLights(null, dt, now);
  }

  updateCrowd(dt);
  const mTarget = vocalTarget();
  mouth += (mTarget - mouth) * (1 - Math.exp(-dt * (mTarget > mouth ? 30 : 14)));   // opens fast, closes a bit slower
  if (now - lastShift > ROW_SHIFT_MS) {         // EQ history scrolls back one row
    eqHistory.unshift(eqHistory.pop());
    lastShift = now;
  }
  eqHistory[0].set(levels);

  // camera: fixed position, straight on, one framing per view
  const t = now / 1000;
  const isEq = currentView === 'eq', isTuna = currentView === 'tuna';
  const depth = isEq ? (EQ_ROWS - 1) * EQ_ROW_SPACING : (ROWS - 1) * ROW_SPACING;
  const center = isEq ? [0, 2, -depth / 2] : isTuna ? [0, 1.2, -SCHOOL_DEPTH / 2 + 1.5] : [0, 1.5, -depth / 2 + 3];
  const angle = 0;
  const radius = isEq ? 44 : isTuna ? 16 : 34;
  const eye = [center[0] + Math.sin(angle) * radius, isEq ? 17 : isTuna ? 6.5 : 10, center[2] + Math.cos(angle) * radius];
  const view = lookAt(eye, center, [0, 1, 0]);
  gl.uniformMatrix4fv(loc.uView, false, view);
  gl.uniform3fv(loc.uEye, eye);
  gl.uniform1f(loc.uBeat, beat);
  uploadLights();

  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  // floor, so the lights cast colored pools under the crowd
  gl.uniform1i(loc.uMode, 1);
  setModel(0, -0.1, -depth / 2, 70, 0.2, depth + 40);
  gl.uniformMatrix4fv(loc.uModel, false, model);
  gl.drawArrays(gl.TRIANGLES, 0, 36);

  gl.uniform1f(loc.uBend, 0);
  if (currentView === 'eq') {
    // ---- EQ bars: chrome bars, newest row in front, older rows scrolling back ----
    gl.uniform1i(loc.uMode, 0);
    const x0 = -(BANDS - 1) * SPACING / 2;
    for (let r = 0; r < EQ_ROWS; r++) {
      gl.uniform1f(loc.uAge, r / EQ_ROWS);
      for (let i = 0; i < BANDS; i++) {
        const h = eqHistory[r][i];
        const height = 0.15 + h * EQ_MAX_H;
        // shift up by height/2 so bars grow from the floor
        setModel(x0 + i * SPACING, height / 2, -r * EQ_ROW_SPACING, 0.9, height, 0.9);
        gl.uniformMatrix4fv(loc.uModel, false, model);
        gl.uniform1f(loc.uLevel, h);
        gl.drawArrays(gl.TRIANGLES, 0, 36);
      }
    }
    // peak caps: thin glowing slabs above the front row
    gl.uniform1i(loc.uMode, 2);
    gl.uniform3f(loc.uOrbColor, 0.95, 0.97, 1.0);
    for (let i = 0; i < BANDS; i++) {
      setModel(x0 + i * SPACING, 0.15 + peaks[i] * EQ_MAX_H + 0.25, 0, 0.9, 0.15, 0.9);
      gl.uniformMatrix4fv(loc.uModel, false, model);
      gl.drawArrays(gl.TRIANGLES, 0, 36);
    }
  } else if (currentView === 'crowd') {
    // ---- crowd: pills colored by band, standing on the floor plus their jump height ----
    gl.uniform1i(loc.uMode, 3);
    bindCapsule();
    for (const p of crowd) {
      gl.uniform1f(loc.uAge, Math.min(Math.max(-p.z / (ROWS * ROW_SPACING), 0), 1) * 0.7);   // further back fades a little
      gl.uniform3fv(loc.uOrbColor, BAND_COLORS[p.band]);
      setModel(p.x, PERSON_H * p.size / 2 + p.y, p.z, p.size, p.size, p.size);
      gl.uniformMatrix4fv(loc.uModel, false, model);
      gl.drawArrays(gl.TRIANGLES, 0, CAPSULE_VERTS);
    }
    bindCube();
  } else {
    // ---- tuna: flopping on their sides, flipping on intense jumps ----
    gl.uniform1i(loc.uMode, 4);
    bindTuna();
    for (const p of school) {
      gl.uniform1f(loc.uAge, Math.min(Math.max(-p.z / (SCHOOL_DEPTH + 2), 0), 1) * 0.5);
      gl.uniform3fv(loc.uOrbColor, TUNA_COLORS[p.band]);
      // tail whips while airborne, small twitch on the floor
      gl.uniform1f(loc.uBend, p.y > 0 ? Math.sin(t * 30 + p.x) * p.strength : Math.sin(t * 7 + p.band + p.x) * 0.1);
      gl.uniformMatrix4fv(loc.uModel, false, tunaMatrix(p));
      gl.drawArrays(gl.TRIANGLES, 0, TUNA_VERTS);
    }
    // the singer: a big upright tuna in an aquarium in front of the school,
    // mouth following the vocals
    gl.uniform1f(loc.uAge, 0);
    gl.uniform1f(loc.uKey, 1);
    gl.uniform1f(loc.uJaw, mouth * JAW_MAX);
    gl.uniform3f(loc.uOrbColor, 0.12, 0.24, 0.62);               // classic deep blue tuna back
    gl.uniform1f(loc.uBend, Math.sin(t * 3.2) * 0.12 + mouth * 0.08 * Math.sin(t * 11));   // gentle tail sway, fits the tank
    const bob = Math.sin(t * 1.3) * 0.12;
    gl.uniformMatrix4fv(loc.uModel, false,
      m4mul(m4translate(SINGER_POS[0], SINGER_POS[1] + bob, SINGER_POS[2]),
      m4mul(m4rotY(SINGER_YAW), m4mul(m4rotZ(0.08 + mouth * 0.05 + Math.sin(t * 0.9) * 0.03), m4scale(SINGER_SCALE)))));   // nose tilted up a little
    gl.drawArrays(gl.TRIANGLES, 0, TUNA_VERTS);
    gl.uniform1f(loc.uKey, 0);
    gl.uniform1f(loc.uJaw, 0);
    gl.uniform1f(loc.uBend, 0);
    bindCube();

    // the aquarium: black trim on the edges, then see-through glass walls
    const [hx, hy, hz] = TANK_HALF, rim = 0.07;
    const tankAt = m4translate(SINGER_POS[0], SINGER_POS[1], SINGER_POS[2]);   // no rotation: sits square on the floor
    const edge = (x, y, z, sx, sy, sz) => {
      gl.uniformMatrix4fv(loc.uModel, false, m4mul(tankAt, m4mul(m4translate(x, y, z), m4scale3(sx, sy, sz))));
      gl.drawArrays(gl.TRIANGLES, 0, 36);
    };
    gl.uniform1i(loc.uMode, 2);                    // flat color
    gl.uniform3f(loc.uOrbColor, 0.05, 0.05, 0.06);  // black trim
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) edge(sx * hx, 0, sz * hz, rim, 2 * hy + rim, rim);   // corners
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) edge(0, sy * hy, sz * hz, 2 * hx + rim, rim, rim);                         // long edges
      for (const sx of [-1, 1]) edge(sx * hx, sy * hy, 0, rim, rim, 2 * hz + rim);                         // short edges
    }
    gl.uniform1i(loc.uMode, 5);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);                    // the glass does not hide what is behind it
    gl.uniformMatrix4fv(loc.uModel, false, m4mul(tankAt, m4scale3(2 * hx, 2 * hy, 2 * hz)));
    gl.drawArrays(gl.TRIANGLES, 0, 36);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  // the light fixtures: small glowing cubes at the fixed mounts
  gl.uniform1i(loc.uMode, 2);
  for (const fx of FIXTURES) {
    // skip fixtures right next to the camera (the close-up fish view): they would fill the screen
    if (Math.hypot(fx.mount[0] - eye[0], fx.mount[1] - eye[1], fx.mount[2] - eye[2]) < 9) continue;
    const L = lights[fx.band];
    const rgb = hsv(L.hue, 0.6, 1).map(v => v * (1 + L.flash));
    gl.uniform3fv(loc.uOrbColor, rgb);
    setModel(fx.mount[0], fx.mount[1], fx.mount[2], 0.7, 0.7, 0.7);
    gl.uniformMatrix4fv(loc.uModel, false, model);
    gl.drawArrays(gl.TRIANGLES, 0, 36);
  }

  // the beams: drawn last, see-through, adding light on top of the scene
  gl.useProgram(beamProgram);
  bindCone();
  gl.uniformMatrix4fv(bloc.uView, false, view);
  gl.uniform3fv(bloc.uEye, eye);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);   // additive: overlapping beams get brighter
  gl.depthMask(false);            // beams do not hide things behind them
  const beamModel = new Float32Array(16);
  const spread = Math.tan(9 * Math.PI / 180);     // beam half width, about 9 degrees
  for (const fx of FIXTURES) {
    const L = lights[fx.band];
    const d = beamDir(fx);
    // beam length: from the mount down to where it hits the floor
    const len = d[1] < -0.05 ? Math.min(-fx.mount[1] / d[1], 80) : 80;
    const r = len * spread;
    // two side vectors perpendicular to the beam, to build its rotation
    const side = normalize(cross(Math.abs(d[1]) > 0.99 ? [1, 0, 0] : [0, 1, 0], d));
    const up = cross(d, side);
    beamModel.set([
      side[0] * r, side[1] * r, side[2] * r, 0,
      up[0] * r,   up[1] * r,   up[2] * r,   0,
      d[0] * len,  d[1] * len,  d[2] * len,  0,
      fx.mount[0], fx.mount[1], fx.mount[2], 1,
    ]);
    const rgb = hsv(L.hue, 0.8, 1);
    const b = (0.7 + L.energy * 1.3) * (1 + L.flash * 2.0) * fx.power;
    gl.uniformMatrix4fv(bloc.uModel, false, beamModel);
    gl.uniform3fv(bloc.uApex, fx.mount);
    gl.uniform3fv(bloc.uAxis, d);
    gl.uniform3f(bloc.uColor, rgb[0] * b, rgb[1] * b, rgb[2] * b);
    gl.drawArrays(gl.TRIANGLES, 0, CONE_SEGMENTS * 3);
  }
  gl.depthMask(true);
  gl.disable(gl.BLEND);
  gl.useProgram(program);
  bindCube();

  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ------------------------------------------------------------
// UI
// ------------------------------------------------------------
const filePick = document.getElementById('viz-file');

document.getElementById('viz-start').addEventListener('click', async () => {
  msg.textContent = '';
  if (location.protocol === 'file:') {
    // Opened by double-clicking: the browser will not let the page read audio/song.mp3
    // by itself, so ask the user to pick it instead.
    msg.textContent = 'Opened directly from disk, so pick a song in the file dialog.';
    filePick.click();
    return;
  }
  try {
    const res = await fetch(SONG_URL);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    await playArrayBuffer(await res.arrayBuffer(), 'song.mp3');
  } catch (err) {
    msg.textContent = 'No song found at audio/song.mp3. Put one there, or use "Choose audio file".';
    console.error(err);
  }
});

filePick.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    await playArrayBuffer(await file.arrayBuffer(), file.name);
  } catch (err) {
    msg.textContent = 'Could not decode that file. Try an mp3 or wav.';
    console.error(err);
  }
  e.target.value = '';
});

async function togglePlay() {
  if (!ctx || !source) return;
  const btn = document.getElementById('viz-play');
  if (playing) { await ctx.suspend(); playing = false; btn.textContent = 'Play'; }
  else { await ctx.resume(); playing = true; btn.textContent = 'Pause'; }
}
document.getElementById('viz-play').addEventListener('click', togglePlay);

// Project levels (the buttons above the viewer): 3 = EQ bars, 4 = crowd, 5 and up = tuna.
// Below level 3 the model viewer (main.js) shows instead, and the music pauses.
const LEVEL_VIEWS = { 3: 'eq', 4: 'crowd', 5: 'tuna' };
const vizRoot = document.getElementById('viz');
let vizActive = false;
let pausedByLevel = false;

function setView(v) {
  currentView = v;
}

function setLevel(level) {
  const active = level >= 3;
  vizRoot.hidden = !active;
  document.getElementById('canvas').style.visibility = active ? 'hidden' : '';
  document.getElementById('panel').style.display = active ? 'none' : '';
  if (active) {
    setView(LEVEL_VIEWS[Math.min(level, 5)]);
    resize();
    if (pausedByLevel && ctx) { ctx.resume(); playing = true; pausedByLevel = false; }
  } else if (vizActive && playing && ctx) {
    ctx.suspend(); playing = false; pausedByLevel = true;      // pause the music while away
  }
  vizActive = active;
}
document.addEventListener('projectlevelchange', (e) => setLevel(e.detail.level));
const startLevel = document.querySelector('#project-levels button[aria-pressed="true"]');
setLevel(startLevel ? Number(startLevel.dataset.level) : 0);

addEventListener('keydown', (e) => {
  if (!vizActive || e.target.closest('input, select, textarea')) return;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
});
