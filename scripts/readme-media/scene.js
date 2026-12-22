/**
 * The README's pictures and video, drawn in a browser: a wallpaper made here, example music and
 * clock, and over it the bar in its real materials (src/glass, bundled in by ../readme-media.ts).
 * Every frame is a function of its time, so a video comes out the same each run.
 */
import { blurred, buildScene, raster } from "../../src/glass/crystal.ts";
import { makeField, makeRim, paintField, paintRim, pearlOf, START } from "../../src/glass/pearl.tsx";

const { GLASS, ICONS, LOGO } = globalThis.ASSETS;
const SCALE = devicePixelRatio;
const H = 60;
const RADIUS = 20;
/** Room around a bar's picture, for its shadow and for what its blur reads. */
const REACH = 40;
const camera = document.getElementById("camera");
const stage = document.getElementById("stage");

const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const smooth = (a, b, v) => {
  const t = clamp((v - a) / (b - a));
  return t * t * t * (t * (t * 6 - 15) + 10);
};
const mix = (a, b, t) => a + (b - a) * t;
/** 0 → 1 on a spring, `t` seconds after it was let go. */
function spring(t, ms = 420, bounce = 0.22) {
  if (t <= 0) return 0;
  const w = (2 * Math.PI) / (ms / 1000);
  const z = 1 - bounce;
  const d = w * Math.sqrt(1 - z * z);
  return 1 - Math.exp(-z * w * t) * (Math.cos(d * t) + ((z * w) / d) * Math.sin(d * t));
}
/** In from `a`, out by `b`. */
const during = (t, a, b, soft = 0.35) => smooth(a, a + soft, t) * (1 - smooth(b - soft, b, t));
const html = (text) => {
  const box = document.createElement("template");
  box.innerHTML = text.trim();
  return box.content.firstElementChild;
};

// ---------- the wallpaper ----------

const SKY = `#version 300 es
precision highp float;
uniform vec2 size; out vec4 color;
float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*f*(f*(f*6.-15.)+10.);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
vec3 ramp(float t){
  vec3 a=vec3(.035,.10,.52),b=vec3(.10,.36,.98),c=vec3(.45,.28,.96),d=vec3(.98,.36,.58),e=vec3(1.,.70,.44);
  t=clamp(t,0.,1.)*4.;
  return t<1.?mix(a,b,t):t<2.?mix(b,c,t-1.):t<3.?mix(c,d,t-2.):mix(d,e,t-3.);}
void main(){
  vec2 p=gl_FragCoord.xy/size; float wide=size.x/size.y; vec2 q=vec2(p.x*wide,p.y);
  vec3 col=mix(vec3(.016,.026,.105),vec3(.05,.045,.20),p.y);
  col+=vec3(.05,.06,.22)*exp(-pow(distance(q,vec2(wide*.62,.42))*1.5,2.));
  // Sheets of silk, one over the other, each lit along its fold.
  for(int i=0;i<9;i++){
    float k=float(i)/8.;
    float x=q.x*1.05-k*.42;
    float y=mix(.86,-.04,k)+.17*sin(x*1.55+k*2.5+.5)+.10*sin(x*2.9-k*3.1)+.06*(noise(vec2(x*1.4,k*7.))-.5);
    y-=.16*smoothstep(.55*wide,wide,q.x)-.05;
    float d=y-q.y;
    float body=smoothstep(-.0015,.0015,d);
    float fold=exp(-max(d,0.)*mix(7.,11.,k));
    float tone=.10+.62*k+.30*sin(x*1.2+k*2.4)*.6+.22*(p.x-.5);
    vec3 silk=ramp(tone)*(.16+1.02*fold);
    silk+=vec3(1.,.93,.98)*.40*exp(-max(d,0.)*95.)*(.45+.55*noise(vec2(x*1.8,k*9.+3.)));
    float shade=exp(-max(-d,0.)*18.)*.42;
    col*=1.-shade*(1.-body);
    col=mix(col,silk,body*mix(.80,.95,k));
  }
  col=pow(clamp(col,0.,1.),vec3(.94));
  col+=(hash(gl_FragCoord.xy)-.5)/255.;
  color=vec4(col,1.);
}`;

/** The wallpaper at `w`×`h` logical px. */
function wallpaper(w, h) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * SCALE);
  canvas.height = Math.round(h * SCALE);
  const gl = canvas.getContext("webgl2", { preserveDrawingBuffer: true });
  const program = gl.createProgram();
  for (const [type, text] of [
    [gl.VERTEX_SHADER, "#version 300 es\nvoid main(){vec2 p=vec2(gl_VertexID%2,gl_VertexID/2)*4.-1.;gl_Position=vec4(p,0,1);}"],
    [gl.FRAGMENT_SHADER, SKY],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, text);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  gl.useProgram(program);
  gl.uniform2f(gl.getUniformLocation(program, "size"), canvas.width, canvas.height);
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  const flat = document.createElement("canvas");
  flat.width = canvas.width;
  flat.height = canvas.height;
  flat.className = "wall";
  const context = flat.getContext("2d", { willReadFrequently: true });
  context.drawImage(canvas, 0, 0);
  return { canvas: flat, context, w, h };
}

/** The wallpaper behind (x, y, w, h), its edge carried on where it ends. */
function behind(wall, x, y, w, h) {
  const box = [x, y, w, h].map((v) => Math.round(v * SCALE));
  const { width, height } = wall.canvas;
  const from = wall.context.getImageData(0, 0, width, height).data;
  const out = raster(box[2], box[3]);
  for (let j = 0; j < box[3]; j++)
    for (let i = 0; i < box[2]; i++) {
      const p = (clamp(box[1] + j, 0, height - 1) * width + clamp(box[0] + i, 0, width - 1)) * 4;
      const q = (j * box[2] + i) * 4;
      for (let c = 0; c < 4; c++) out.data[q + c] = from[p + c];
    }
  return out;
}

// ---------- the bar ----------

const svg = (size, inner, box = size) => `<svg width="${size}" height="${size}" viewBox="0 0 ${box} ${box}" fill="currentColor">${inner}</svg>`;
const PREVIOUS = svg(14, '<rect x="1" y="2" width="2" height="10" rx=".6"/><path d="M13 2.2v9.600a.5.5 0 0 1-.8.4L5 7.400a.5.5 0 0 1 0-.8l7.200-4.800a.5.5 0 0 1 .8.4z"/>', 14);
const NEXT = svg(14, '<rect x="11" y="2" width="2" height="10" rx=".6"/><path d="M1 2.200v9.600a.5.5 0 0 0 .8.4L9 7.400a.5.5 0 0 0 0-.8L1.800 1.800a.5.5 0 0 0-.8.4z"/>', 14);
const PAUSE = svg(14, '<rect x="3" y="2" width="3" height="10" rx=".8"/><rect x="8" y="2" width="3" height="10" rx=".8"/>', 14);
// Pictures, not inline: their gradients would be shared by id with a bar that is not displayed.
const drawn = (inner) => `<img src="data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 30">${inner}</svg>`)}" alt="">`;
const START_LOGO = drawn(`<defs><linearGradient id="win" x2="1" y2="1"><stop stop-color="#5cc8ff"/><stop offset="1" stop-color="#0a6be0"/></linearGradient></defs><g fill="url(#win)"><rect x="3" y="3" width="11.300" height="11.300" rx="1.300"/><rect x="15.700" y="3" width="11.300" height="11.300" rx="1.300"/><rect x="3" y="15.700" width="11.300" height="11.300" rx="1.300"/><rect x="15.700" y="15.700" width="11.300" height="11.300" rx="1.300"/></g>`);
const FOLDER = drawn(`<defs><linearGradient id="fa" y2="1"><stop stop-color="#ffd768"/><stop offset="1" stop-color="#f6a821"/></linearGradient><linearGradient id="fb" x2="1"><stop stop-color="#1f8bf0"/><stop offset="1" stop-color="#0c5fc4"/></linearGradient></defs><path d="M2 7a2.500 2.500 0 0 1 2.500-2.500h6l3 3h12A2.500 2.500 0 0 1 28 10v3H2z" fill="#dc8a10"/><rect x="2" y="9.500" width="26" height="16.500" rx="2.500" fill="url(#fa)"/><path d="M8.500 26v-5.200A1.800 1.800 0 0 1 10.300 19h9.400a1.800 1.800 0 0 1 1.800 1.800V26h-3.200v-3.500h-6.600V26z" fill="url(#fb)"/>`);
const TERMINAL = drawn(`<rect x="1.500" y="3.500" width="27" height="23" rx="4" fill="#23262d"/><path d="M1.500 7.500a4 4 0 0 1 4-4h19a4 4 0 0 1 4 4V9h-27z" fill="#4b505c"/><path d="M7 13.500l4 3.500-4 3.500M14 21h8" fill="none" stroke="#fff" stroke-width="2.200" stroke-linecap="round" stroke-linejoin="round"/>`);
const img = (name) => `<img src="${ICONS[name]}" alt="">`;
/** Picture, the colour it lights the "Luz" bar in, and whether it is open. */
const APPS = [
  [START_LOGO, [60, 160, 255], false],
  [FOLDER, [255, 190, 70], true],
  [img("chrome"), [66, 133, 244], true],
  [img("code"), [40, 150, 240], true],
  [img("figma"), [162, 89, 255], true],
  [img("slack"), [224, 30, 90], false],
  [img("discord"), [88, 101, 242], true],
  [img("notion"), [225, 225, 230], false],
  [img("spotify"), [30, 215, 96], true],
  [TERMINAL, [150, 160, 180], true],
];
const SLOT = 50;
const PLATE = 46;
const CODE = 3;
const FIGMA = 4;
const DISCORD = 6;
const SPOTIFY = 8;

const SONG = '<div class="two"><b>Noite clara</b><span>Artista de exemplo</span></div>';
const TRAY = `<div class="side" style="flex:none;gap:14px">
  ${svg(18, '<path d="M2 7.200a10 10 0 0 1 14 0M4.600 10a6.300 6.300 0 0 1 8.800 0" fill="none" stroke="currentColor" stroke-width="1.500" stroke-linecap="round"/><circle cx="9" cy="13" r="1.300"/>', 18)}
  ${svg(18, '<path d="M2.500 7v4H5l3.500 3V4L5 7z" fill="none" stroke="currentColor" stroke-width="1.500" stroke-linejoin="round"/><path d="M11.200 6.800a3.200 3.200 0 0 1 0 4.400M13.300 4.800a6 6 0 0 1 0 8.400" fill="none" stroke="currentColor" stroke-width="1.500" stroke-linecap="round"/>', 18)}
  ${svg(20, '<rect x="1.500" y="6" width="15" height="8.500" rx="2" fill="none" stroke="currentColor" stroke-width="1.400"/><rect x="3.500" y="8" width="9" height="4.500" rx=".8"/><rect x="17.600" y="8.600" width="1.500" height="3.300" rx=".7"/>', 20)}
</div>`;
const METERS = `<div class="side" style="flex:none;gap:12px"><div class="ring">${`<svg width="34" height="34" viewBox="0 0 34 34" fill="none" stroke-width="3" stroke-linecap="round"><circle cx="17" cy="17" r="14.500" stroke="rgba(var(--veil),.17)" stroke-dasharray="68 91" transform="rotate(135 17 17)"/><circle cx="17" cy="17" r="14.500" stroke="#ff9f0a" stroke-dasharray="40 91" transform="rotate(135 17 17)"/></svg>`}<b style="grid-area:1/1;font-size:11px">24°</b></div>
  <div class="meters"><div>CPU<u style="--v:18%"></u><b>18%</b></div><div>RAM<u style="--v:46%"></u><b>46%</b></div></div></div>`;

const contents = (meters) => `<div class="row">
  <div class="side"><div class="song"><span class="art"></span>${SONG}<div class="keys"><i>${PREVIOUS}</i><span class="ring"><svg width="32" height="32" viewBox="0 0 32 32" fill="none" stroke-width="2"><circle cx="16" cy="16" r="14" stroke="rgba(var(--veil),.2)"/><circle class="played" cx="16" cy="16" r="14" stroke="currentColor" stroke-linecap="round" stroke-dasharray="88" transform="rotate(-90 16 16)"/></svg><span style="grid-area:1/1;display:grid">${PAUSE}</span></span><i>${NEXT}</i></div></div>${meters ? METERS : ""}</div>
  <span class="rule"></span>
  <div class="apps"><span class="plate"></span>${APPS.map(([picture, , open], i) => `<span class="app">${picture}${open ? "<i></i>" : ""}${i === DISCORD ? "<em>3</em>" : ""}</span>`).join("")}</div>
  <span class="rule"></span>
  <div class="side end">${TRAY}<div class="two end-text"><b>21:48</b><span>sex, 12/02</span></div></div>
</div>`;

/** Puts a premultiplied picture on a new canvas. */
function canvasOf(picture) {
  const canvas = document.createElement("canvas");
  canvas.width = picture.width;
  canvas.height = picture.height;
  const plain = new ImageData(picture.width, picture.height);
  for (let i = 0; i < picture.data.length; i += 4) {
    const a = picture.data[i + 3];
    for (let c = 0; c < 3; c++) plain.data[i + c] = a ? (picture.data[i + c] * 255) / a : 0;
    plain.data[i + 3] = a;
  }
  canvas.getContext("2d").putImageData(plain, 0, 0);
  canvas.style.width = `${picture.width / SCALE}px`;
  canvas.style.height = `${picture.height / SCALE}px`;
  return canvas;
}

/** A bar of `material` at (x, y) of `wall`, `w` wide; `full` spans it edge to edge. */
function makeBar(wall, material, x, y, w, full, meters = false) {
  const pearl = material === "pearl" || material === "pearlDark";
  const bar = html(`<div class="bar ${full ? "full" : ""} ${material === "pearl" ? "white" : ""}" style="left:${x}px;top:${y}px;width:${w}px;border-radius:${full ? 0 : RADIUS}px"></div>`);
  const seen = behind(wall, x - REACH, y - REACH, w + 2 * REACH, H + 2 * REACH);
  const body = { x: REACH * SCALE, y: REACH * SCALE, w: w * SCALE, h: H * SCALE, r: full ? 0 : RADIUS * SCALE };
  let shown;
  if (material === "default") {
    const soft = blurred(seen, Math.round(20 * SCALE));
    for (let i = 0; i < soft.data.length; i += 4) for (let c = 0; c < 3; c++) soft.data[i + c] = soft.data[i + c] * 0.2 + [12, 12, 14][c] * 0.8;
    shown = canvasOf(soft);
    shown.style.clipPath = `inset(${REACH}px round ${full ? 0 : RADIUS}px)`;
  } else {
    const glass = GLASS[pearl ? "crystal" : material];
    const job = { pearl: pearl ? pearlOf(full ? "top" : undefined, material === "pearlDark") : undefined, bodies: full ? [] : [body], glass, scale: SCALE, slab: full ? body : undefined };
    shown = canvasOf(buildScene(seen, job).shown);
  }
  shown.style.left = shown.style.top = `${-REACH}px`;
  if (full) shown.style.clipPath = `inset(${REACH}px)`;
  bar.append(shown);

  let flow = () => {};
  if (pearl) {
    const look = { dark: material === "pearlDark", clear: 0.55, strength: 1 };
    const field = makeField(w, H);
    const rim = makeRim(w, H, full ? 0 : RADIUS, SCALE, look.dark, full ? "top" : undefined);
    const layer = html('<div class="glow"></div>');
    const colours = document.createElement("canvas");
    const edge = document.createElement("canvas");
    Object.assign(colours, { width: field.picture.width, height: field.picture.height });
    Object.assign(edge, { width: rim.picture.width, height: rim.picture.height });
    colours.style.cssText = `left:-3px;top:-3px;width:${field.picture.width * 6}px;height:${field.picture.height * 6}px`;
    edge.style.cssText = `left:${rim.x}px;top:${rim.y}px;width:${rim.picture.width / SCALE}px;height:${rim.picture.height / SCALE}px`;
    layer.append(colours, edge);
    bar.append(layer);
    flow = (at, light) => {
      paintField(field, look, at, light);
      paintRim(rim, field, look, light);
      colours.getContext("2d").putImageData(field.picture, 0, 0);
      edge.getContext("2d").putImageData(rim.picture, 0, 0);
    };
  }
  const glow = material === "light" ? html('<div class="glow"></div>') : null;
  if (glow) bar.append(glow);
  bar.append(html(contents(meters)));
  const plate = bar.querySelector(".plate");
  const apps = [...bar.querySelectorAll(".app")];
  const icons = apps.map((app) => app.firstElementChild);
  const played = bar.querySelector(".played");
  const row = bar.querySelector(".apps");

  /** `look`: the plate's ends, the app in front, the pointer in px of the bar (`near` 0–1), the flow and the song. */
  bar.show = (look) => {
    const { left, right, front, pointer, near, song } = look;
    plate.style.left = `${left}px`;
    plate.style.width = `${right - left}px`;
    apps.forEach((app, i) => app.classList.toggle("front", i === front));
    played.style.strokeDashoffset = 88 * (1 - song);
    const at = pointer - row.offsetLeft;
    icons.forEach((icon, i) => {
      const d = Math.abs(at - (i + 0.5) * SLOT) / (1.9 * SLOT);
      const grow = d < 1 ? 0.24 * near * ((1 + Math.cos(Math.PI * d)) / 2) : 0;
      icon.style.transform = `scale(${1 + grow})`;
    });
    flow(look.flow, { x: pointer, y: 26, near });
    if (glow) {
      const colour = APPS[front][1];
      const center = row.offsetLeft + (left + right) / 2;
      const pool = (x, reach, [r, g, b], alpha) =>
        `radial-gradient(${reach}px ${H * 0.85}px at ${x}px 0,rgba(${r},${g},${b},${alpha}),rgba(${r},${g},${b},${alpha * 0.33}) 45%,rgba(${r},${g},${b},0))`;
      const line = (x, reach, [r, g, b], alpha) =>
        `radial-gradient(${reach}px 1.200px at ${x}px 0,rgba(${r},${g},${b},${alpha}),rgba(${r},${g},${b},0))`;
      const pale = colour.map((v) => Math.round(v * 0.74 + 255 * 0.26));
      glow.style.background = [
        line(center, 90, pale, 0.9),
        line(pointer, 110, [255, 255, 255], 0.45 * near),
        pool(center, 125, colour, 0.28),
        pool(36, 110, [226, 85, 127], 0.28),
      ].join(",");
      const [r, g, b] = colour;
      plate.style.background = `linear-gradient(rgba(${r},${g},${b},.22),rgba(${r},${g},${b},.08))`;
      plate.style.borderColor = `rgba(${pale},.24)`;
      bar.style.setProperty("--mark", `rgb(${pale})`);
    }
  };
  return bar;
}

const onApp = (i) => ({ left: i * SLOT + 2, right: i * SLOT + 2 + PLATE, front: i });
const REST = { ...onApp(CODE), pointer: 0, near: 0, flow: START, song: 0.42 };
const MATERIALS = [
  ["default", "Padrão", "A cara do Windows 11"],
  ["ice", "Gelo", "Vidro claro e fosco"],
  ["crystal", "Cristal", "Escuro, na cor do wallpaper"],
  ["pearl", "Pérola", "As cores correm com o mouse"],
  ["light", "Luz", "Acende na cor do app em uso"],
  ["pearlDark", "Pérola negra", "Grafite acetinado"],
  ["smoke", "Fumê", "Vidro quase preto"],
];

function size(w, h, radius = 0) {
  stage.style.width = `${w}px`;
  stage.style.height = `${h}px`;
  stage.style.borderRadius = `${radius}px`;
  camera.replaceChildren();
  camera.style.transform = "";
}

/** A floating bar's own width, with what it holds. */
function floatingWidth(meters = false) {
  const probe = html(`<div class="bar" style="visibility:hidden;width:max-content">${contents(meters)}</div>`);
  probe.firstElementChild.style.position = "static";
  camera.append(probe);
  const width = Math.ceil(probe.firstElementChild.scrollWidth / 2) * 2;
  probe.remove();
  return width;
}

/** Where the apps begin on a floating bar `width` wide: its two ends hold the same on every one. */
function appsLeft(width) {
  const probe = html(`<div class="bar" style="visibility:hidden;width:${width}px">${contents(false)}</div>`);
  camera.append(probe);
  const left = probe.querySelector(".apps").offsetLeft;
  probe.remove();
  return left;
}

const musicPanel = () =>
  html(`<div class="panel"><div class="from"><img src="${ICONS.spotify}" alt="">Spotify</div><div class="who"><span class="art"></span><div class="two"><b style="font-size:15px;line-height:20px">Noite clara</b><span>Artista de exemplo</span><span style="opacity:.8">Álbum de exemplo</span></div></div>
    <div><div class="line"><u></u></div><div class="times"><span class="now"></span><span>3:24</span></div></div>
    <div class="keys"><i>${PREVIOUS}</i><i class="big">${PAUSE}</i><i>${NEXT}</i></div></div>`);

// ---------- pictures ----------

const stills = {
  /** Every material, one bar each. */
  materials() {
    const [w, pitch, top] = [1300, 92, 34];
    const h = top * 2 + pitch * MATERIALS.length - (pitch - H);
    size(w, h, 18);
    const wall = wallpaper(w, h);
    camera.append(wall.canvas);
    const width = floatingWidth();
    MATERIALS.forEach(([id, name, line], i) => {
      const y = top + i * pitch;
      const bar = makeBar(wall, id, w - width - 34, y, width, false);
      camera.append(html(`<div class="tag" style="left:34px;top:${y + 8}px;width:210px"><b>${name}</b><span>${line}</span></div>`), bar);
      bar.show({ ...REST, ...(id === "light" ? onApp(SPOTIFY) : {}), flow: START + (id === "pearlDark" ? 0 : 0.25) });
    });
  },
  /** The floating bar and the full one, each on its desktop. */
  formats() {
    const [w, h, k, gap] = [1480, 250, 1200 / 1480, 20];
    size(1200, h * k * 2 + gap);
    const width = floatingWidth();
    [["pearlDark", false, "Flutuante"], ["pearl", true, "Barra inteira"]].forEach(([id, full, name], i) => {
      const wall = wallpaper(w, h);
      const desk = html(`<div class="desk" style="left:0;top:${i * (h * k + gap)}px;width:1200px;height:${h * k}px"><div style="width:${w}px;height:${h}px;transform:scale(${k})"></div></div>`);
      camera.append(desk);
      desk.append(html(`<div class="tag" style="left:0;top:${full ? 58 : 46}px;width:1200px;text-align:center"><b style="font-size:27px">${name}</b></div>`));
      const bar = makeBar(wall, id, full ? 0 : (w - width) / 2, full ? h - H : h - H - 14, full ? w : width, full, full);
      desk.firstElementChild.append(wall.canvas, bar);
      bar.show(REST);
    });
  },
  /** Close to the pearl bar, with the music open. */
  music() {
    const [w, h] = [1200, 590];
    size(w, h, 18);
    const wall = wallpaper(w, h);
    const width = floatingWidth();
    // The picture ends between two icons.
    const zoom = w / (34 + appsLeft(width) + 7 * SLOT);
    const [x, y] = [34, h / zoom - H - 20];
    const bar = makeBar(wall, "pearl", x, y, width, false);
    const panel = musicPanel();
    Object.assign(panel.style, { left: `${x}px`, bottom: `${h - y + 10}px` });
    camera.append(wall.canvas, bar, panel);
    setPanel(panel, 0.42);
    bar.show({ ...REST, pointer: 90, near: 0.6, flow: START + 0.2 });
    camera.style.transform = `scale(${zoom})`;
  },
};

function setPanel(panel, song) {
  panel.querySelector(".line u").style.width = `${song * 100}%`;
  const s = Math.floor(204 * song);
  panel.querySelector(".now").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// ---------- the video ----------

const FILM = { w: 1200, h: 600, seconds: 24 };
/** When each material comes, in seconds; the last stays for what follows. */
const FIRST = 3.1;
const EACH = 1.7;
const SHOWN = ["crystal", "ice", "smoke", "light", "pearlDark", "pearl"];
const CLOSE = FIRST + EACH * SHOWN.length;
const FULL_AT = CLOSE + 5.9;
const END_AT = CLOSE + 8;
/** A change of form, as src/glass/cover.tsx makes it: a picture of the old bar fades over the new one. */
const TURN = 0.34;
/** [seconds, app]: the app in front from then on. */
const FRONT = [[-9, CODE], [FIRST + EACH * 3 + 0.4, SPOTIFY], [CLOSE + 1.35, FIGMA], [CLOSE + 2.25, DISCORD], [END_AT + 1.1, CODE]];

let film;
function prepareFilm() {
  const { w, h } = FILM;
  size(w, h);
  const wall = wallpaper(w, h);
  const width = floatingWidth();
  const [x, y] = [(w - width) / 2, h - H - 26];
  const bars = SHOWN.map((id) => makeBar(wall, id, x, y, width, false));
  const full = makeBar(wall, "pearl", 0, h - H, w, true);
  const panel = musicPanel();
  Object.assign(panel.style, { left: `${x}px`, bottom: `${h - y + 10}px`, transformOrigin: "30% 100%" });
  const cursor = html('<svg class="cursor" viewBox="0 0 22 22"><path d="M3 1.500v16l4.300-4 2.700 6.200 3-1.300-2.700-6h5.900z" fill="#fff" stroke="#111" stroke-width="1.200" stroke-linejoin="round"/></svg>');
  const say = MATERIALS.concat([["title", "A barra do Windows,<br>do seu jeito", ""], ["hover", "Responde ao mouse", "Movimento suave ou elástico, na intensidade que você quiser"], ["full", "Flutuante ou inteira", "A troca é uma transição só"]]).map(([id, name, line]) => [id, html(`<div class="say"><b>${name}</b><span>${line}</span></div>`)]);
  const brand = html(`<div class="brand" style="top:128px"><img src="${LOGO}" alt=""><b>WindowsBar</b><span>Grátis e de código aberto para o Windows 11</span></div>`);
  // Each form lies on its own piece of the wallpaper, so the one that fades covers the other whole.
  const layer = (...held) => {
    const piece = document.createElement("canvas");
    const tall = Math.round(130 * SCALE);
    Object.assign(piece, { width: wall.canvas.width, height: tall });
    piece.getContext("2d").drawImage(wall.canvas, 0, tall - wall.canvas.height);
    piece.style.cssText = `position:absolute;left:0;bottom:0;width:${w}px;height:${tall / SCALE}px`;
    const box = html('<div style="position:absolute;inset:0"></div>');
    box.append(piece, ...held);
    return box;
  };
  const floating = layer(...bars);
  const edge = layer(full);
  camera.append(wall.canvas, floating, edge, panel, cursor);
  stage.querySelectorAll(".say,.brand").forEach((old) => old.remove());
  stage.append(...say.map(([, el]) => el), brand);
  const icons = x + bars[0].querySelector(".apps").offsetLeft;
  // [seconds, x, y] on the desktop.
  const slot = (i) => icons + (i + 0.5) * SLOT;
  const path = [
    [0, 900, 690], [FIRST - 0.6, 900, 690], [FIRST + 0.2, slot(7), y + 32], [FIRST + EACH * 2, slot(2), y + 30], [FIRST + EACH * 3, slot(SPOTIFY), y + 32], [FIRST + EACH * 3 + 0.7, slot(SPOTIFY), y + 32],
    [FIRST + EACH * 5, slot(3), y + 30], [CLOSE + 0.1, slot(8), y + 30], [CLOSE + 1.2, slot(FIGMA), y + 32], [CLOSE + 1.5, slot(FIGMA), y + 32], [CLOSE + 2.1, slot(DISCORD), y + 32], [CLOSE + 2.5, slot(DISCORD), y + 32],
    [CLOSE + 3.2, x + 80, y + 32], [CLOSE + 4.6, x + 84, y + 31], [CLOSE + 5.4, x + 330, y - 60], [FULL_AT + 1, 760, 690], [FILM.seconds, 900, 690],
  ];
  const pointer = (t) => {
    let i = 0;
    while (i < path.length - 2 && path[i + 1][0] <= t) i++;
    const [a, b] = [path[i], path[i + 1]];
    const k = smooth(a[0], b[0], t);
    return { x: mix(a[1], b[1], k), y: mix(a[2], b[2], k) };
  };
  // The colours flow as the pointer crosses the bar, a little behind it.
  const flows = [];
  let [goal, at] = [START, START];
  for (let f = 0; f <= FILM.seconds * 60; f++) {
    const [p, q] = [pointer(f / 60), pointer((f - 1) / 60)];
    if (p.y > y - 4) goal += Math.abs(p.x - q.x) * 0.0006;
    for (const [when] of FRONT) if (Math.round(when * 60) === f) goal += 0.35;
    at += (goal - at) * 0.035;
    flows.push(at);
  }
  const apps = bars[0].querySelector(".apps").offsetLeft;
  film = { x, y, apps, bars, full, floating, edge, panel, cursor, say, brand, pointer, flows };
}

function filmAt(t) {
  const { x, y, apps, bars, full, floating, edge, panel, cursor, say, brand, pointer, flows } = film;
  const { w, h } = FILM;
  const now = FRONT.findLastIndex(([when]) => when <= t);
  const [when, front] = FRONT[now];
  const before = FRONT[Math.max(0, now - 1)][1];
  const ahead = front > before;
  const ends = (ms) => mix(before, front, now ? spring(t - when, ms) : 1) * SLOT + 2;
  const left = ends(ahead ? 460 : 300);
  const right = ends(ahead ? 300 : 460) + PLATE;
  const p = pointer(t);
  const near = smooth(y - 26, y + 6, p.y);
  // The song starts over while the camera is on the apps, where it is not seen.
  const song = 0.3 + ((t - CLOSE - 1.5 + FILM.seconds) % FILM.seconds) / 204;
  const flow = flows[Math.min(flows.length - 1, Math.round(t * 60))];

  const ended = t >= END_AT + 0.5;
  bars.forEach((bar, i) => {
    const start = i ? smooth(FIRST + EACH * i, FIRST + EACH * i + 0.32, t) : 1;
    const covered = i < SHOWN.length - 1 && t > FIRST + EACH * (i + 1) + 0.34;
    const opacity = ended ? Number(i === 0) : covered ? 0 : start;
    bar.style.opacity = opacity;
    bar.style.display = opacity > 0 ? "" : "none";
    if (opacity > 0) bar.show({ left, right, front, pointer: p.x - x, near, flow, song });
  });
  const turned = t >= FULL_AT;
  floating.style.zIndex = ended ? 0 : 1;
  edge.style.zIndex = ended ? 1 : 0;
  panel.style.zIndex = cursor.style.zIndex = 2;
  floating.style.opacity = turned && !ended ? 1 - smooth(FULL_AT, FULL_AT + TURN, t) : 1;
  edge.style.opacity = ended ? 1 - smooth(END_AT + 0.5, END_AT + 0.5 + TURN, t) : Number(turned);
  if (turned) full.show({ left, right, front, pointer: p.x, near, flow, song });

  const open = CLOSE + 3.3;
  const shut = CLOSE + 5.15;
  const shown = smooth(open, open + 0.16, t) * (1 - smooth(shut, shut + 0.14, t));
  panel.style.opacity = shown;
  panel.style.display = shown > 0 ? "" : "none";
  panel.style.transform = `translateY(${8 * (1 - spring(t - open, 320, 0.45))}px)`;
  setPanel(panel, song);
  cursor.style.transform = `translate(${p.x}px,${p.y}px)`;

  // Close on the bar for its materials, on the apps, then on the music, then the whole desktop again.
  // [seconds, how long, left, width] of what is seen; the close ones end between two icons.
  let [seenAt, seen] = [0, w];
  for (const [from, long, left, width] of [
    [FIRST - 0.7, 1.2, (w - w / 1.18) / 2, w / 1.18],
    [CLOSE - 0.1, 1, x + apps - 15, APPS.length * SLOT + 30],
    [CLOSE + 2.5, 0.9, x - 30, 30 + apps + 7 * SLOT],
    [CLOSE + 4.95, 0.9, 0, w],
  ]) {
    const k = smooth(from, from + long, t);
    seenAt = mix(seenAt, left, k);
    seen = mix(seen, width, k);
  }
  const zoom = w / seen;
  camera.style.transform = `translate(${-seenAt * zoom}px,${h - h * zoom}px) scale(${zoom})`;

  const place = (id) => {
    const i = SHOWN.indexOf(id);
    if (i >= 0) return [FIRST + EACH * i, FIRST + EACH * (i + 1) + 0.1];
    return { title: [0.25, 2.95], hover: [CLOSE + 0.45, CLOSE + 2.9], full: [FULL_AT - 0.2, END_AT] }[id];
  };
  for (const [id, el] of say) {
    const span = place(id);
    const soft = SHOWN.includes(id) ? 0.22 : 0.4;
    const on = span ? during(t, span[0], span[1], soft) : 0;
    el.style.display = on > 0 ? "" : "none";
    el.style.opacity = on;
    el.style.top = id === "hover" ? "110px" : "190px";
    if (span) el.style.transform = `translateY(${14 * (1 - smooth(span[0], span[0] + 0.5, t))}px)`;
  }
  const last = during(t, END_AT + 0.35, FILM.seconds + 0.1, 0.5);
  brand.style.opacity = last;
  brand.style.display = last > 0 ? "" : "none";
  brand.style.transform = `translateY(${16 * (1 - smooth(END_AT + 0.35, END_AT + 1, t))}px)`;
}

globalThis.FILM = FILM;
globalThis.showStill = async (name) => {
  stills[name]();
  await Promise.all([...document.images].map((i) => i.decode()));
  return [stage.offsetWidth, stage.offsetHeight];
};
globalThis.showFrame = async (t) => {
  if (!film) {
    prepareFilm();
    await Promise.all([...document.images].map((i) => i.decode()));
  }
  filmAt(t);
};
