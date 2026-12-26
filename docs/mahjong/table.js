/* ============================================================
   麻將桌 — WebGL 呈現層
   ------------------------------------------------------------
   房間、桌布的絨、胡桃木、銅線、骰子、後處理都是 11 那一套（stage11.js，由腳本抄出來），
   這裡只做麻將才有的：方桌、144 張牌、中央的骰盅、每個動作怎麼動。

   規則引擎一句話都不在這裡。畫面自己記一份「桌上現在擺成什麼樣」（D），
   照引擎吐出來的事件一件一件演——引擎一步就走完了，畫面還在演中間，
   直接讀引擎的狀態來擺位的話，還沒演到的牌會先跑到終點。

   單位：U＝一張牌的寬。桌子這一整組（deck）縮成 U 倍放進 11 的房間。
   座位 r：0 我（+z）、1 下家（右）、2 對家、3 上家（左）。每個座位有自己的座標：
   lx 往他的右手邊、lz 往他身上，轉 r×90° 就到世界座標。
   ============================================================ */
import * as THREE from "three";
import * as X from "./stage11.js";
import { drawFace, FACE_W, FACE_H } from "./faces.js";
import { GLYPH } from "./glyphs.js";
import { kindOf, isFlower } from "./engine.js";
import { swapIds } from "./veil.js";

export const U = .36;
export const TW = 1, TH = 1.34, TD = .84;             /* 台灣牌 36 號的比例：寬 : 高 : 厚 */
const STEP = 1.022;                                    /* 相鄰兩張的間距：真牌之間有一條看得到的縫 */
const A = 15.3;                                        /* 桌布半邊長 */
const Q = Math.PI / 2;
const WALL_Z = 9.12, WALL_R = 9.47;                    /* 牌牆離桌心多遠、右端第一墩在哪 */
const RIVER_IN = 3.11, RIVER_N = 6, RIVER_DZ = 1.385;  /* 海底：每人六張一排；RIVER_IN＝第一排靠中央那一邊 */
const MELD_Z = [11.02, 11.02, 12.1, 11.02], MELD_X = 10.1;                 /* 門前：亮出來的面子靠右、花靠左 */
/* 對家的門前退後一點：不然兩層高的牌牆會擋住他亮出來的牌 */
const HAND_Z = [0, 12.95, 13.95, 12.95], MY_Z = 14.5;
const EXPO = .92;
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;

let S = null;
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const eul = new THREE.Euler();
const qOf = (x, y, z, o) => new THREE.Quaternion().setFromEuler(eul.set(x, y, z, o || "YXZ"));
const SEATQ = [0, 1, 2, 3].map(r => qOf(0, r * Q, 0));

/* ================= 時鐘與補間 =================
   全部的動畫走同一個時鐘 clk，速度 rate 一調，牌、骰子、聲音、等待一起快慢——
   用 setTimeout 等的話，分頁切走時動畫停住、計時器照走，回來就錯位。 */
let clk = 0, rate = 1, lastT = 0;
const later = [];
export const after = (ms, fn) => { later.push({t:clk + ms, fn}); wake(); };
/* era：桌面整個換掉就加一（cut）。舊桌面上還在等的那一段，等到了也不准醒來繼續演 */
let era = 0;
export const wait = ms => { const mine = era; return new Promise(r => after(ms, () => { if(mine === era) r(); })); };
export const setRate = r => { rate = r; };
const E = {
  out:t => 1 - Math.pow(1 - t, 3), io:t => t < .5 ? 4*t*t*t : 1 - Math.pow(-2*t + 2, 3) / 2, in2:t => t * t,
  out5:t => 1 - Math.pow(1 - t, 5), lin:t => t, sine:t => .5 - .5 * Math.cos(Math.PI * t),
  back:t => { const c = 1.1, u = t - 1; return 1 + (c + 1) * u*u*u + c * u*u; }
};
const anims = [];                                       /* 不是牌的東西（鏡頭、骰盅、燈） */
export function anim(dur, fn, o){ o = o || {}; return new Promise(r => { anims.push({t0:clk + (o.delay || 0), dur:Math.max(1, dur), fn, ease:o.ease || E.out, r, keep:o.keep}); wake(); }); }
function wake(){ if(S) S.dirty = Math.max(S.dirty, 2); }

/* ================= 牌 ================= */
/* 每張牌：p 位置、q 姿勢、s 大小（都是 U 座標）；seg 是排隊要走的幾段路；goal 是最後會停的地方 */
class Tile{
  constructor(id){
    this.id = id; this.p = V(0, -4, 0); this.q = new THREE.Quaternion(); this.s = 1; this.seg = []; this.goal = null;
    this.lift = 0; this.want = 0; this.lv = 0; this.glow = 0; this.wglow = 0; this.dim = 0; this.wdim = 0;
  }
  put(o){ this.seg.length = 0; this.p.copy(o.p); this.q.copy(o.q); this.s = o.s || 1; this.goal = o; S.moved.add(this); wake(); }
  /* 排一段路。沒給 chain 就是「現在改主意」：清掉還沒走的，從眼前的位置出發 */
  go(o, k){
    k = k || {};
    let t0 = clk + (k.delay || 0);
    if(k.chain && this.seg.length) t0 = Math.max(t0, this.seg[this.seg.length - 1].t1 + (k.gap || 0)); else if(!k.chain) this.seg.length = 0;
    const dur = Math.max(1, REDUCED ? Math.min(k.dur || 300, 120) : k.dur || 300);
    this.seg.push({t0, t1:t0 + dur, dur, to:o, a:null, ease:k.ease || E.io, re:k.re || k.ease || E.io, arc:REDUCED ? 0 : k.arc || 0, on:k.on, end:k.end, wob:k.wob || 0});
    this.goal = o; wake();
    return t0 + dur;
  }
  get busy(){ return this.seg.length > 0; }
  step(){
    let moved = false;
    while(this.seg.length){
      const g = this.seg[0];
      if(clk < g.t0) break;
      if(!g.a){ g.a = {p:this.p.clone(), q:this.q.clone(), s:this.s}; if(g.on) g.on(); }
      const k = Math.min(1, (clk - g.t0) / g.dur), e = g.ease(k);
      this.p.lerpVectors(g.a.p, g.to.p, e);
      this.q.slerpQuaternions(g.a.q, g.to.q, Math.min(1, Math.max(0, g.re(k))));
      this.s = g.a.s + ((g.to.s || 1) - g.a.s) * e;
      if(g.arc) this.p.y += Math.sin(k * Math.PI) * g.arc;
      if(g.wob) this.q.multiply(qOf(Math.sin(k * Math.PI * 2) * g.wob * (1 - k), 0, Math.sin(k * Math.PI * 3) * g.wob * .6 * (1 - k)));
      moved = true;
      if(k < 1) break;
      this.seg.shift(); if(g.end) g.end();
    }
    /* 抬起（滑過、選中）是彈簧不是補間：手指進進出出時從眼前的位置接著走 */
    if(this.want !== this.lift || this.lv){
      const h = .016; this.lv += ((this.want - this.lift) * 335 - this.lv * 36.6) * h; this.lift += this.lv * h;
      if(Math.abs(this.want - this.lift) < .002 && Math.abs(this.lv) < .02){ this.lift = this.want; this.lv = 0; }
      moved = true;
    }
    for(const [a, b, sp] of [["glow", "wglow", .12], ["dim", "wdim", .1]]) if(this[a] !== this[b]){
      this[a] += (this[b] - this[a]) * sp; if(Math.abs(this[a] - this[b]) < .004) this[a] = this[b]; moved = true; }
    return moved;
  }
}

/* 幾何：圓角方塊。part 告訴著色器這個頂點要讀圖集的哪一格：1 正面（牌面）、2 背面（竹絲）、0 側面（空白） */
function tileGeo(seg, R){
  const g = new THREE.BoxGeometry(1, 1, 1, seg * 2 + 1, seg * 2 + 1, seg * 2 + 1).toNonIndexed();
  const pos = g.attributes.position, nor = g.attributes.normal, uv = g.attributes.uv, part = new Float32Array(pos.count);
  const H = [TW / 2, TH / 2, TD / 2], half = 1 / (seg * 2 + 1) / 2;
  const v = V(), n = V();
  for(let i = 0; i < pos.count; i++){
    v.fromBufferAttribute(pos, i); const face = Math.abs(nor.getZ(i)) > .5 ? Math.sign(nor.getZ(i)) : 0;
    /* 除了正中間那一格，其他切線全部擠到圓角上 */
    const c = V(Math.sign(v.x), Math.sign(v.y), Math.sign(v.z));
    n.set(...["x", "y", "z"].map(a => { const u = Math.abs(v[a]); return u <= half + 1e-6 ? 0 : (u - half) / (.5 - half) * c[a]; }));
    n.normalize();
    const px = c.x * (H[0] - R) + n.x * R, py = c.y * (H[1] - R) + n.y * R, pz = c.z * (H[2] - R) + n.z * R;
    pos.setXYZ(i, px, py, pz); nor.setXYZ(i, n.x, n.y, n.z);
    uv.setXY(i, px / TW + .5, py / TH + .5); part[i] = face > 0 ? 1 : face < 0 ? 2 : 0;
  }
  g.setAttribute("aPart", new THREE.BufferAttribute(part, 1)); g.clearGroups();
  g.computeBoundingSphere();
  return g;
}
const COLS = 8, ROWS = 6, BLANK = 42, BAMBOO = 43;
/* 圖集：顏色一張、法線一張。刻痕＝同一份路徑畫成灰階高度、糊開邊緣、再轉法線——
   漆是填在刻痕裡的，光斜斜照過來筆畫邊上會有一道亮、一道暗，這是「刻的」跟「印的」差別所在 */
function atlas(aniso, size){
  const cw = size / COLS, ch = size / ROWS;
  const mk = () => { const c = document.createElement("canvas"); c.width = c.height = size; return [c, c.getContext("2d", {willReadFrequently:true})]; };
  const [cc, cg] = mk(), [hc, hg] = mk();
  cg.fillStyle = "#fff"; cg.fillRect(0, 0, size, size); hg.fillStyle = "#fff"; hg.fillRect(0, 0, size, size);
  for(let k = 0; k < 42; k++) for(const [g, mono] of [[cg, null], [hg, "#000"]]){
    g.save(); g.translate((k % COLS) * cw, (k / COLS | 0) * ch); g.beginPath(); g.rect(0, 0, cw, ch); g.clip();
    /* 牌面四周留 7%：圖案刻到圓角上就不像真牌了 */
    g.translate(cw * .07, ch * .065); g.scale(cw * .86 / FACE_W, ch * .87 / FACE_H); drawFace(g, k, mono); g.restore();
  }
  /* 牌背的竹絲：細直紋，深淺不一 */
  const bx = (BAMBOO % COLS) * cw, by = (BAMBOO / COLS | 0) * ch, r = X.mulberry32(9);
  for(let x = 0; x < cw; x += 1){ const v = 232 + r() * 23 - (r() < .12 ? 26 : 0); cg.fillStyle = `rgb(${v},${v},${v})`; cg.fillRect(bx + x, by, 1, ch);
    const h = 226 + r() * 29; hg.fillStyle = `rgb(${h},${h},${h})`; hg.fillRect(bx + x, by, 1, ch); }
  const src = hg.getImageData(0, 0, size, size).data, n = size * size;
  let a = new Float32Array(n), b = new Float32Array(n);
  for(let i = 0; i < n; i++) a[i] = src[i * 4] / 255;
  const rad = size >= 2048 ? 2 : 1, w = 1 / (rad * 2 + 1);
  for(let pass = 0; pass < 2; pass++){
    for(let y = 0; y < size; y++){ const o = y * size; let s = 0; for(let x = -rad; x <= rad; x++) s += a[o + Math.max(0, x)];
      for(let x = 0; x < size; x++){ b[o + x] = s * w; s += a[o + Math.min(size - 1, x + rad + 1)] - a[o + Math.max(0, x - rad)]; } }
    for(let x = 0; x < size; x++){ let s = 0; for(let y = -rad; y <= rad; y++) s += b[Math.max(0, y) * size + x];
      for(let y = 0; y < size; y++){ a[y * size + x] = s * w; s += b[Math.min(size - 1, y + rad + 1) * size + x] - b[Math.max(0, y - rad) * size + x]; } }
  }
  const [nc, ng] = mk(), im = ng.createImageData(size, size), d = im.data, K = size >= 2048 ? 3.4 : 2.2;
  for(let y = 0; y < size; y++) for(let x = 0; x < size; x++){
    const i = y * size + x, l = a[y * size + Math.max(0, x - 1)], rr = a[y * size + Math.min(size - 1, x + 1)], u = a[Math.max(0, y - 1) * size + x], dn = a[Math.min(size - 1, y + 1) * size + x];
    const nx = (l - rr) * K, ny = (dn - u) * K, L = 1 / Math.sqrt(nx * nx + ny * ny + 1), j = i * 4;
    d[j] = (nx * L * .5 + .5) * 255; d[j + 1] = (ny * L * .5 + .5) * 255; d[j + 2] = (L * .5 + .5) * 255; d[j + 3] = 255;
  }
  ng.putImageData(im, 0, 0);
  const T = (c, srgb) => { const t = new THREE.CanvasTexture(c); if(srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = aniso; return t; };
  return {map:T(cc, true), nor:T(nc, false)};
}
function tileMat(tex){
  const cell = k => new THREE.Vector2(k % COLS, k / COLS | 0);
  const u = {uGrid:{value:new THREE.Vector2(COLS, ROWS)}, uBlank:{value:cell(BLANK)}, uBamb:{value:cell(BAMBOO)}, uCut:{value:-TD / 2 + TD * .34},
    uBody:{value:new THREE.Color(0xfffaf0)}, uBack:{value:new THREE.Color(0x0c8a63)}};
  const m = new THREE.MeshPhysicalMaterial({map:tex.map, normalMap:tex.nor, normalScale:new THREE.Vector2(1.1, 1.1),
    roughness:.42, metalness:0, specularIntensity:.45, envMapIntensity:1, clearcoat:.32, clearcoatRoughness:.22,
    clearcoatNormalMap:tex.nor, clearcoatNormalScale:new THREE.Vector2(.7, .7)});
  m.userData.u = u;
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float aPart; attribute vec2 aFace; attribute vec2 aFx; uniform vec2 uGrid, uBlank, uBamb; varying vec3 vLoc; varying vec2 vFx;")
      .replace("#include <uv_vertex>", `#include <uv_vertex>
        vec2 cellK = aPart > 1.5 ? uBamb : aPart > .5 ? aFace : uBlank;
        vec2 qK = aPart > .5 ? vec2(uv.x, 1. - uv.y) * .98 + .01 : vec2(.5);
        vec2 tK = (cellK + qK) / uGrid; tK.y = 1. - tK.y;
        vMapUv = tK; vNormalMapUv = tK; vClearcoatNormalMapUv = tK; vLoc = position; vFx = aFx;`);
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform vec3 uBody, uBack; uniform float uCut; varying vec3 vLoc; varying vec2 vFx;")
      .replace("#include <map_fragment>", `#include <map_fragment>
        float bodyK = smoothstep(uCut - .007, uCut + .007, vLoc.z);
        diffuseColor.rgb = pow(diffuseColor.rgb, vec3(1.45));
        diffuseColor.rgb *= mix(uBack, uBody, bodyK) * (1. - .30 * (1. - smoothstep(.0, .016, abs(vLoc.z - uCut))));`)
      /* 牌身是半透的樹脂：背光那一側也有一點點亮，不會死黑 */
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
        float rimK = pow(1. - abs(dot(normalize(vViewPosition), normal)), 2.);
        totalEmissiveRadiance += diffuseColor.rgb * .022 + vec3(1., .70, .30) * vFx.x * (.16 * diffuseColor.rgb + .62 * rimK * smoothstep(.0, .3, diffuseColor.g));`)
      .replace("#include <opaque_fragment>", "outgoingLight *= 1. - vFx.y;\n#include <opaque_fragment>");
  };
  return m;
}

/* ================= 桌子 ================= */
/* 圓角方框沿著剖面掃一圈：prof 每點是 [往外多少, 高度] */
function frameGeo(half, rc, prof, arc){
  const ring = [], n = arc || 14;
  for(let c = 0; c < 4; c++) for(let i = 0; i <= n; i++) ring.push([c, (c + i / n) * Q]);
  const pos = [], uv = [], idx = []; let len = 0;
  const pt = (d, j) => { const [c, a] = ring[j % ring.length], k = half - rc, cx = [k, -k, -k, k][c], cz = [k, k, -k, -k][c]; return [cx + Math.cos(a) * (rc + d), cz + Math.sin(a) * (rc + d)]; };
  let pv = 0; const vs = prof.map((p, i) => { if(i) pv += Math.hypot(p[0] - prof[i - 1][0], p[1] - prof[i - 1][1]); return pv; });
  for(let j = 0; j <= ring.length; j++){
    if(j){ const a = pt(0, j - 1), b = pt(0, j); len += Math.hypot(a[0] - b[0], a[1] - b[1]); }
    prof.forEach((p, i) => { const q = pt(p[0], j); pos.push(q[0], p[1], q[1]); uv.push(len, vs[i] / pv); });
  }
  const m = prof.length;
  for(let j = 0; j < ring.length; j++) for(let i = 0; i < m - 1; i++){ const a = j * m + i, b = a + m; idx.push(a, a + 1, b, b, a + 1, b + 1); }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
  return {g, len};
}
function rrect(half, rc){ const s = new THREE.Shape(), k = half; s.moveTo(-k + rc, -k); s.lineTo(k - rc, -k); s.absarc(k - rc, -k + rc, rc, -Q, 0); s.lineTo(k, k - rc); s.absarc(k - rc, k - rc, rc, 0, Q); s.lineTo(-k + rc, k); s.absarc(-k + rc, k - rc, rc, Q, 2 * Q); s.lineTo(-k, -k + rc); s.absarc(-k + rc, -k + rc, rc, 2 * Q, 3 * Q); return s; }
function feltSq(){
  const N = 1024, cv = document.createElement("canvas"); cv.width = cv.height = N;
  const g = cv.getContext("2d"), im = g.createImageData(N, N), d = im.data, mot = X.sampler(X.noiseField(256, 6, 4, 11), 256), fine = X.mulberry32(5);
  for(let y = 0; y < N; y++) for(let x = 0; x < N; x++){
    const dx = Math.abs(x / N - .5) * 2, dy = Math.abs(y / N - .5) * 2, r = Math.min(1.2, Math.hypot(dx, dy)), e = 1 - Math.max(dx, dy);
    let v = .93 - .20 * Math.pow(r, 2); if(e < .02) v *= 1 - (1 - e / .02) * .45;
    v *= 1 + (mot(x / N * 3, y / N * 3) - .5) * .16 + (fine() - .5) * .05;
    const c = Math.max(0, Math.min(255, v * 255)), i = (y * N + x) * 4; d[i] = d[i+1] = d[i+2] = c; d[i+3] = 255;
  }
  g.putImageData(im, 0, 0); const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
}
/* 11 的桌布顏色：梅花那一門的深綠（oklch .245 .042 168）。麻將桌固定一個顏色，不跟著牌變 */
export const FELT = {green:[.292, .056, 165], wine:[.268, .070, 18], navy:[.275, .052, 256]};
export const BACK = {green:0x02704a, amber:0xb86f12, blue:0x14569c};
function oklch(L, C, h){
  const r = h * Math.PI / 180, a = C * Math.cos(r), b = C * Math.sin(r), l = (L + .3963377774*a + .2158037573*b) ** 3, m = (L - .1055613458*a - .0638541728*b) ** 3, s = (L - .0894841775*a - 1.2914855480*b) ** 3;
  return new THREE.Color().setRGB(Math.max(0, 4.0767416621*l - 3.3077115913*m + .2309699292*s), Math.max(0, -1.2684380046*l + 2.6097574011*m - .3413193965*s), Math.max(0, -.0041960863*l - .7034186147*m + 1.7076147010*s), THREE.LinearSRGBColorSpace);
}
function glyphTex(ch, size, pad){
  const cv = document.createElement("canvas"); cv.width = cv.height = size; const g = cv.getContext("2d"), k = size * (1 - (pad || .12) * 2) / 1000;
  g.translate(size / 2, size / 2); g.scale(k, k); g.fillStyle = g.strokeStyle = "#fff"; g.lineWidth = 30; g.lineJoin = "round"; const p = new Path2D(GLYPH[ch][0]); g.fill(p); g.stroke(p);
  const t = new THREE.CanvasTexture(cv); t.anisotropy = S ? S.maxAniso : 8; return t;
}

function build(canvas){
  const r = new THREE.WebGLRenderer({canvas, antialias:true, powerPreference:"high-performance"});
  r.setPixelRatio(Math.min(devicePixelRatio || 1, 2)); r.shadowMap.enabled = true;
  X.FX.tier = X.fxTier(); const low = X.FX.tier === "low";
  r.shadowMap.type = low ? THREE.PCFShadowMap : THREE.VSMShadowMap;
  /* 11 用 AgX（撲克牌是紙，壓一點飽和度比較像燈下的紙）。麻將牌是白樹脂填漆，AgX 會把白壓成灰、紅洗成粉——
     換成 Khronos 的 Neutral：亮部才收，漆的顏色原樣出來 */
  r.toneMapping = THREE.NeutralToneMapping; r.toneMappingExposure = EXPO;
  const scene = new THREE.Scene(); scene.background = new THREE.Color(0x07050a); scene.environment = X.makeEnv(r); scene.environmentIntensity = .46;
  const camera = new THREE.PerspectiveCamera(36, 1, .1, 80);
  const maxAniso = r.capabilities.getMaxAnisotropy();
  S = {r, scene, camera, maxAniso, boxW:0, boxH:0, dirty:6, moved:new Set(), xs:1, last:0};
  X.bind(S);

  const deck = new THREE.Group(); deck.scale.setScalar(U); scene.add(deck); S.deck = deck;
  /* 桌布 */
  const nap = X.heightToNormal(X.napHeight(), 2.2); nap.repeat.set(11, 11);
  const fg = new THREE.ShapeGeometry(rrect(A, 1.5), 16), fp = fg.attributes.position, fu = fg.attributes.uv; for(let i = 0; i < fp.count; i++) fu.setXY(i, fp.getX(i) / A / 2 + .5, fp.getY(i) / A / 2 + .5);
  S.feltMat = new THREE.MeshPhysicalMaterial({map:feltSq(), roughness:.97, metalness:0, normalMap:nap, normalScale:new THREE.Vector2(.55, .55), specularIntensity:.18, sheen:.46, sheenRoughness:.62, anisotropy:.45, anisotropyRotation:Q});
  const felt = new THREE.Mesh(fg, S.feltMat); felt.rotation.x = -Q; felt.receiveShadow = true; deck.add(felt);
  /* 桌沿：跟 11 同一個剖面（圓弧收邊、上一層薄漆），只是掃的是圓角方框 */
  const W = .46 / U, R0 = .13 / U, D = .30 / U, LIP = .016 / U, prof = [[-.01, -.04], [-.01, LIP], [.16, LIP + .012]];
  for(let i = 0; i <= 7; i++){ const a = i / 7 * Q; prof.push([W - R0 + Math.sin(a) * R0, LIP + .012 - R0 + Math.cos(a) * R0]); }
  prof.push([W, -D + .11], [W - .11, -D], [-.8, -D]);
  const rim = frameGeo(A, 1.5, prof, 18), wood = X.woodTex(), pore = X.heightToNormal(X.poreHeight(), 1.5);
  for(const t of [wood, pore]){ t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(3 / rim.len, 1); t.anisotropy = maxAniso; }
  S.woodMat = new THREE.MeshPhysicalMaterial({map:wood, roughness:.40, metalness:0, normalMap:pore, normalScale:new THREE.Vector2(.7, .7), envMapIntensity:1.15, clearcoat:.62, clearcoatRoughness:.16, clearcoatNormalMap:pore, clearcoatNormalScale:new THREE.Vector2(.25, .25)});
  const rimM = new THREE.Mesh(rim.g, S.woodMat); rimM.receiveShadow = rimM.castShadow = true; deck.add(rimM);
  const brass = new THREE.MeshStandardMaterial({color:0xC9A552, metalness:.92, roughness:.26, side:THREE.DoubleSide}); S.brass = brass;
  const tube = []; for(let i = 0; i <= 8; i++){ const a = i / 8 * Math.PI; tube.push([-Math.cos(a) * .036 - .02, LIP - .012 + Math.sin(a) * .036]); }
  deck.add(new THREE.Mesh(frameGeo(A, 1.5, tube, 18).g, brass));
  const leg = new THREE.Mesh(new THREE.CylinderGeometry(3.7, 4.7, (X.TABLE_H - .3) / U, 48), new THREE.MeshStandardMaterial({color:0x17140f, roughness:.85})); leg.position.y = -D - (X.TABLE_H - .3) / U / 2; leg.castShadow = leg.receiveShadow = true; deck.add(leg);

  /* 房間、椅子、燈：11 原樣。桌子大一圈，椅子往後挪 */
  S.room = X.buildRoom(r, scene);
  /* 吊燈是圓桌那個鏡位的東西；方桌的鏡頭比較高，燈罩會切掉畫面上緣 */
  S.room.g.children.forEach(o => { if(o.children.some(c => c.geometry && c.geometry.type === "ConeGeometry" && c.position.y > 6)) o.visible = false; });
  for(let i = 0; i < 4; i++){ const c = S.room.chair(), a = i * Q; c.position.set(Math.sin(a) * 7.55, -X.TABLE_H, Math.cos(a) * 7.55); c.rotation.y = a + Math.PI; scene.add(c); if(!i) c.visible = false; }
  scene.add(new THREE.HemisphereLight(0x3a2a1c, 0x0e0906, .30));
  const lamp = new THREE.SpotLight(0xfff0dc, 128, 30, 1.06, .9, 2); lamp.position.set(-.5, 7.4, .4); lamp.target.position.set(0, 0, .2); lamp.castShadow = true;
  lamp.shadow.mapSize.set(2048, 2048); lamp.shadow.camera.near = 2; lamp.shadow.camera.far = 16; lamp.shadow.bias = low ? -.0005 : 0; lamp.shadow.normalBias = low ? .012 : .02; lamp.shadow.radius = low ? 3 : 4; lamp.shadow.blurSamples = low ? 8 : 12;
  scene.add(lamp, lamp.target); S.lamp = lamp; S.lampBase = 128;
  const fill = new THREE.DirectionalLight(0xfff4e4, 1.35); fill.position.set(1.4, 5.4, 9.5); scene.add(fill); S.fill = fill; S.fillBase = 1.35; S.envBase = .46;

  /* 牌 */
  const tex = atlas(maxAniso, low && devicePixelRatio < 2.5 ? 1024 : 2048), geo = tileGeo(3, .085);
  const im = new THREE.InstancedMesh(geo, tileMat(tex), 144); im.castShadow = im.receiveShadow = true; im.frustumCulled = false; im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const face = new Float32Array(288); for(let i = 0; i < 144; i++){ const k = kindOf(i); face[i * 2] = k % COLS; face[i * 2 + 1] = k / COLS | 0; }
  geo.setAttribute("aFace", new THREE.InstancedBufferAttribute(face, 2)); S.fxA = new THREE.InstancedBufferAttribute(new Float32Array(288), 2); S.fxA.setUsage(THREE.DynamicDrawUsage); geo.setAttribute("aFx", S.fxA);
  deck.add(im); S.im = im; S.tiles = Array.from({length:144}, (_, i) => new Tile(i));

  buildConsole(deck); buildSlots(deck); buildRing(deck); buildRack(deck);
  S.marker = puck(); deck.add(S.marker);
  setLook("green", "green");
}
export function setLook(felt, back){
  const [L, C, h] = FELT[felt] || FELT.green; S.feltMat.color.copy(oklch(L, C, h)); S.feltMat.sheenColor.copy(oklch(L + .16, C * 1.1, h));
  S.im.material.userData.u.uBack.value.setHex(BACK[back] || BACK.green); wake();
}

/* 中央：黑玻璃座、銅框、玻璃罩裡三顆骰子；四邊是四家的風，輪到誰那一邊亮。
   真的電動桌就是這樣：看桌子中間就知道輪到誰，不用另外浮一塊字 */
function buildConsole(deck){
  const g = new THREE.Group(); deck.add(g); S.con = g;
  const H = 2.72, top = .2;
  const glass = new THREE.MeshPhysicalMaterial({color:0x090b0c, roughness:.16, metalness:0, clearcoat:1, clearcoatRoughness:.05, envMapIntensity:.9});
  const body = new THREE.Mesh(new THREE.ExtrudeGeometry(rrect(H, .7), {depth:3, bevelEnabled:true, bevelSize:.05, bevelThickness:.05, bevelSegments:3, curveSegments:12}), glass);
  body.rotation.x = -Q; body.position.y = top - 3.05; body.castShadow = body.receiveShadow = true; g.add(body);
  const pr = []; for(let i = 0; i <= 8; i++){ const a = i / 8 * Math.PI; pr.push([-Math.cos(a) * .07 + .04, top - .02 + Math.sin(a) * .07]); }
  const fr = new THREE.Mesh(frameGeo(H, .7, pr, 12).g, S.brass); fr.castShadow = true; g.add(fr);
  const ringB = new THREE.Mesh(new THREE.TorusGeometry(1.2, .07, 10, 72), S.brass); ringB.rotation.x = Q; ringB.position.y = top + .02; g.add(ringB);
  const pad = new THREE.Mesh(new THREE.CircleGeometry(1.17, 48), S.feltMat); pad.rotation.x = -Q; pad.position.y = top + .012; pad.receiveShadow = true; g.add(pad);
  /* 玻璃罩：只要反光，不要折射（折射要多畫一次整個場景，手機吃不消，罩子這麼小也看不出來） */
  const dome = new THREE.Mesh(new THREE.SphereGeometry(1.19, 48, 20, 0, Math.PI * 2, 0, Q), new THREE.MeshPhysicalMaterial({color:0x000000, transparent:true, blending:THREE.AdditiveBlending, roughness:.04, metalness:0, envMapIntensity:1.6, specularIntensity:1, depthWrite:false}));
  dome.scale.y = .82; dome.position.y = top + .02; dome.renderOrder = 3; g.add(dome);
  S.dice = [0, 1, 2].map(i => { const d = X.dieMesh(1); d.scale.setScalar(.5 / X.DIE_A); d.position.set(Math.sin(i * 2.1) * .5, top + .27, Math.cos(i * 2.1) * .5); g.add(d); return d; });
  S.diceY = top + .012 + .25;
  /* 四邊的風與光條 */
  S.side = [0, 1, 2, 3].map(r => {
    const s = new THREE.Group(); s.rotation.y = r * Q; g.add(s);
    const w = new THREE.Mesh(new THREE.PlaneGeometry(.92, .92), new THREE.MeshBasicMaterial({transparent:true, depthWrite:false, color:0xffffff, toneMapped:true})); w.rotation.x = -Q; w.position.set(0, top + .012, 1.86); s.add(w);
    const b = new THREE.Mesh(new THREE.PlaneGeometry(3.0, .07), new THREE.MeshBasicMaterial({color:0x000000})); b.rotation.x = -Q; b.position.set(0, top + .012, 2.46); s.add(b);
    return {w, b, on:0, want:0};
  });
  /* 收牌時中央升起來，底下是洞 */
  S.post = new THREE.Mesh(new THREE.CylinderGeometry(.82, .82, 5, 40), new THREE.MeshPhysicalMaterial({color:0x23211d, roughness:.34, metalness:.85, clearcoat:.4})); S.post.position.y = -2.6; S.post.castShadow = S.post.receiveShadow = true; S.post.visible = false; g.add(S.post);
  S.hole = new THREE.Mesh(new THREE.CircleGeometry(1, 64), new THREE.MeshBasicMaterial({color:0x030303})); S.hole.rotation.x = -Q; S.hole.position.y = .006; S.hole.scale.setScalar(.001); S.hole.visible = false; deck.add(S.hole);
}
export function turnLight(r){ S.side.forEach((x, i) => { x.want = i === r ? 1 : 0; }); wake(); }
export function setWinds(dealer){ "東南西北".split("").forEach((c, i) => { const r = (dealer + i) % 4; const m = S.side[r].w.material; if(m.map) m.map.dispose(); m.map = glyphTex(c, 256); m.needsUpdate = true; }); wake(); }

/* 牌牆升上來的四道口 */
function buildSlots(deck){
  /* 洞不是一塊平的黑：靠我這邊的口緣有光、越往裡越暗，外圍一圈絨布壓邊 */
  const c = document.createElement("canvas"); c.width = 512; c.height = 64; const x = c.getContext("2d"), l = x.createLinearGradient(0, 0, 0, 64);
  l.addColorStop(0, "#0a0f0c"); l.addColorStop(.45, "#050706"); l.addColorStop(.82, "#18241d"); l.addColorStop(1, "#33493c"); x.fillStyle = l; x.fillRect(0, 0, 512, 64); x.strokeStyle = "#0b3a28"; x.lineWidth = 5; x.strokeRect(0, 0, 512, 64);
  const tx = new THREE.CanvasTexture(c); tx.colorSpace = THREE.SRGBColorSpace; const slotMat = new THREE.MeshBasicMaterial({map:tx});
  S.slots = [0, 1, 2, 3].map(r => { const h = new THREE.Group(); h.rotation.y = r * Q; const m = new THREE.Mesh(new THREE.PlaneGeometry(18.7, 1.62), slotMat);
    m.rotation.x = -Q; m.position.set(.785, .005, WALL_Z); m.scale.y = .001; m.visible = false; h.add(m);
    deck.add(h); return m; });
}
/* 剛打出來的那張：牌面外圍一圈細銅框。跟著牌走，被吃碰走就消失 */
function buildRing(deck){
  const box = (w, h, r) => { const p = new THREE.Shape(); p.moveTo(-w + r, -h); p.lineTo(w - r, -h); p.quadraticCurveTo(w, -h, w, -h + r); p.lineTo(w, h - r); p.quadraticCurveTo(w, h, w - r, h); p.lineTo(-w + r, h); p.quadraticCurveTo(-w, h, -w, h - r); p.lineTo(-w, -h + r); p.quadraticCurveTo(-w, -h, -w + r, -h); return p; };
  const o = box(TW / 2 + .05, TH / 2 + .05, .17); o.holes.push(box(TW / 2 - .045, TH / 2 - .045, .10));
  S.ring = new THREE.Mesh(new THREE.ShapeGeometry(o, 8), new THREE.MeshBasicMaterial({color:0xffc04a, transparent:true, opacity:0, depthWrite:false})); S.ring.visible = false; S.ring.renderOrder = 2; deck.add(S.ring); S.ringOn = 0;
}
function ringStep(){
  const id = D ? D.last : null, t = id === null || id === undefined ? null : T(id), want = t && !t.busy ? 1 : 0; if(!want && !S.ring.visible) return false;
  if(!want){ S.ringOn = 0; S.ring.visible = false; return true; }
  const was = S.ringOn; S.ringOn = Math.min(1, was + .14); S.ring.visible = true; S.ring.material.opacity = S.ringOn;
  S.ring.position.set(0, 0, (TD / 2 + .012) * t.s).applyQuaternion(t.q).add(t.p); S.ring.quaternion.copy(t.q); S.ring.scale.setScalar(t.s); return was !== S.ringOn;
}
/* 牌尺：我這邊的牌斜靠在一條胡桃木上 */
function buildRack(deck){
  const g = new THREE.Group(); deck.add(g); S.rack = g; S.rackBars = [];
  const sh = new THREE.Shape(); sh.moveTo(.62, 0); sh.lineTo(.62, .20); sh.quadraticCurveTo(.60, .27, .50, .27); sh.lineTo(.44, .27); sh.lineTo(.36, .13); sh.lineTo(-.42, .13); sh.lineTo(-.62, .46); sh.quadraticCurveTo(-.68, .52, -.76, .50); sh.quadraticCurveTo(-.90, .44, -.96, 0); sh.closePath();
  const ex = new THREE.ExtrudeGeometry(sh, {depth:1, bevelEnabled:false, curveSegments:8, steps:1}); ex.translate(0, 0, -.5); ex.rotateY(-Q);
  const uv = ex.attributes.uv, p = ex.attributes.position; for(let i = 0; i < uv.count; i++) uv.setXY(i, p.getX(i) * 24, p.getZ(i) * .5 + p.getY(i));
  for(let i = 0; i < 2; i++){ const b = new THREE.Group(), m = new THREE.Mesh(ex, S.woodMat); m.castShadow = m.receiveShadow = true; b.add(m); const l = new THREE.Mesh(new THREE.BoxGeometry(1, .035, .035), S.brass); l.position.set(0, .262, -.53 + 1.06); b.add(l); g.add(b); S.rackBars.push({b, m, l}); }
}
/* 莊家牌：象牙圓餅刻一個「莊」 */
function puck(){
  const g = new THREE.Group(); const c = document.createElement("canvas"); c.width = c.height = 256; const x = c.getContext("2d");
  x.fillStyle = "#a3231f"; x.fillRect(0, 0, 256, 256); x.strokeStyle = "#e2c078"; x.lineWidth = 7; x.beginPath(); x.arc(128, 128, 108, 0, 7); x.stroke(); x.translate(128, 128); x.scale(.142, .142); x.fillStyle = x.strokeStyle = "#f0d596"; x.lineWidth = 30; const p = new Path2D(GLYPH["莊"][0]); x.fill(p); x.stroke(p);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = S.maxAniso;
  const side = new THREE.MeshPhysicalMaterial({color:0x8d1d1a, roughness:.3, clearcoat:.8, clearcoatRoughness:.12}), top = new THREE.MeshPhysicalMaterial({map:t, roughness:.3, clearcoat:.8, clearcoatRoughness:.12});
  const pr = [[0, 0], [.70, 0], [.76, .05], [.76, .17], [.70, .23]].map(a => new THREE.Vector2(a[0], a[1])); const m = new THREE.Mesh(new THREE.LatheGeometry(pr, 48), side), f = new THREE.Mesh(new THREE.CircleGeometry(.72, 48), top); f.rotation.x = -Q; f.position.y = .231; m.castShadow = m.receiveShadow = f.receiveShadow = true; g.add(m, f); g.visible = false; return g;
}

/* ================= 每個位置在哪 ================= */
/* 一張牌的姿勢：座位 r、他的座標 (lx, y, lz)、往後倒 tilt、在桌面上轉 spin */
function at(r, lx, y, lz, tilt, spin, s){
  const p = V(lx, y, lz).applyQuaternion(SEATQ[r]);
  const q = SEATQ[r].clone().multiply(qOf(0, spin || 0, 0)).multiply(qOf(tilt || 0, 0, 0));
  return {p, q, s:s || 1};
}
const flat = (r, lx, lz, lay, spin) => at(r, lx, TD / 2 + (lay || 0) * TD, lz, -Q, spin);     /* 面朝上 */
const down = (r, lx, lz, lay, spin) => at(r, lx, TD / 2 + (lay || 0) * TD, lz, Q, spin);      /* 面朝下 */
/* 每張牌有自己固定的一點歪：人手放的牌不會對齊到小數點。用編號算、不用亂數，重擺時才不會抖 */
const jit = (id, k) => { const x = Math.sin(id * 12.9898 + k * 78.233) * 43758.5453; return (x - Math.floor(x) - .5) * 2; };
/* 牌牆：帶子上第 i 張在哪。start＝開門那一墩（從 0 號座位的右端起算、順時針 0–71） */
function wallPose(i, lv){
  const g = ((i >> 1) + D.start) % 72, r = (4 - (g / 18 | 0)) % 4, j = g % 18;
  const layer = lv === undefined ? (i & 1 ? 0 : 1) : lv;
  return down(r, WALL_R - j * STEP + jit(i, 1) * .012, WALL_Z + jit(i, 2) * .02, layer, jit(i, 3) * .008);
}
/* 小螢幕上海底的牌放大兩成五（S.rv）。右端釘在中央盤的邊上、往左長：四家像風車一樣錯開，放大了也不會在轉角疊到 */
const riverPose = (r, n, id) => {
  const row = Math.min(3, n / RIVER_N | 0), c = n - row * RIVER_N, s = S.rv, x = RIVER_IN - (RIVER_N - c - .5) * 1.035 * s;
  const g = flat(r, x + jit(id, 4) * .035, RIVER_IN + (TH / 2 + row * RIVER_DZ) * s + jit(id, 5) * .035, 0, jit(id, 6) * .035); g.p.y = TD / 2 * s; g.s = s; return g;
};
const flowerPose = (r, n, id) => flat(r, -MELD_X + .5 + (n % 4) * STEP + jit(id, 7) * .015, MELD_Z[r] + jit(id, 8) * .02, n >> 2, jit(id, 9) * .015);
/* 面子：從右邊往左一組一組排。槓的第四張疊在中間那張上面 */
function meldPose(r, m, n, id, closed){
  const c = MELD_X - .5 - STEP - m * (3 * STEP + .16), k = n === 3 ? 0 : n - 1, lay = n === 3 ? 1 : 0;
  return (closed ? down : flat)(r, c + k * STEP + jit(id, 10) * .012, MELD_Z[r] + jit(id, 11) * .02, lay, jit(id, 12) * .012);
}
/* 手牌。我的斜靠在牌尺上；直式螢幕分兩排，後排墊高 */
function handPose(r, k, n, drawn){
  if(r){
    /* 摸進來的那張另外放，跟手牌之間空一截 */
    const N = 17 - 3 * D.melds[r].length, x0 = -(N - 1) / 2 * STEP - .2;
    return at(r, x0 + k * STEP + (drawn ? .42 : 0), TH / 2, HAND_Z[r], 0, jit(k + r * 20, 13) * .012);
  }
  const s = S.hs, tot = 17 - 3 * D.melds[0].length, al = S.al;
  let row = 0, c = k, N = tot;
  if(S.rows === 2){ const back = tot >> 1; row = k < back ? 1 : 0; c = row ? k : k - back; N = row ? back : tot - back; }
  const x = (c - (N - 1) / 2) * STEP * s + (drawn ? .20 : -.20) * s * (row ? 0 : 1);
  const y0 = (.13 + TD / 2 * Math.sin(al) + row * S.tier) * s, z0 = S.mz - row * S.tz * s;
  return at(0, x, y0 + TH / 2 * Math.cos(al) * s, z0 - TH / 2 * Math.sin(al) * s, -al, 0, s);
}

/* ================= 桌上現在擺成什麼樣 ================= */
let D = null;
const T = id => S.tiles[id];
const order = (a, b) => kindOf(a) - kindOf(b) || a - b;
export const view = () => D;
let sfx = { };                                           /* 聲音：由外面塞進來，這裡只管在對的時刻叫 */
export const setSfx = o => { sfx = o; };
const snd = (n, r, g) => { if(sfx[n]) sfx[n]({pan:[0, .55, 0, -.55][r || 0], far:[0, .35, .6, .35][r || 0], gain:g === undefined ? 1 : g}); };

/* 手牌重排：該挪的才挪。hop＝換位置的時候跳過隔壁那張 */
function lay(r, o){
  o = o || {};
  const h = D.hand[r]; let i = 0;
  h.forEach((id, k) => {
    const g = handPose(r, k, h.length, false), t = T(id), far = t.goal && t.goal.p.distanceTo(g.p);
    if(t.goal && far < .004 && !o.force) return;
    t.go(g, {dur:o.dur || 220, delay:(o.delay || 0) + (o.stagger || 0) * i++, ease:E.io, arc:o.hop && far > STEP * 1.5 ? .5 * S.hs : 0});
  });
  const d = D.drawn[r]; if(d !== null && !o.skipDrawn) T(d).go(handPose(r, h.length, h.length, true), {dur:o.dur || 220});
}
function insertDrawn(r){
  const d = D.drawn[r]; if(d === null) return;
  D.drawn[r] = null;
  if(r === 0){ D.hand[0].push(d); D.hand[0].sort(order); }
  else D.hand[r].splice(Math.floor((jit(d, 20) * .5 + .5) * (D.hand[r].length + 1)), 0, d);
}
/* 兩張蓋著的牌對調編號：連位置、還沒走完的路、亮不亮一起換，畫面上看不出來。
   連線時別人的牌本來就不知道是哪一張，先隨便擺；翻開來那一刻才把真的那張換到那個位置（veil.js uncover） */
export function swap(a, b){
  if(a === b) return; swapIds(D, a, b); const x = T(a), y = T(b);
  for(const k of ["p", "q", "s", "seg", "goal", "lift", "want", "lv", "glow", "wglow", "dim", "wdim"]){ const v = x[k]; x[k] = y[k]; y[k] = v; }
  S.moved.add(x); S.moved.add(y); wake();
}
const isHand = (r, id) => D.hand[r].indexOf(id);
function pull(r, id){ if(D.drawn[r] === id){ D.drawn[r] = null; return true; } const i = isHand(r, id); if(i >= 0) D.hand[r].splice(i, 1); return false; }

/* 桌面要整個換掉了：還沒演完的那一段到此為止。讓它繼續的話，後半段會改到新的桌面上——
   牌跑到別的位子、兩件事疊在一起演。零件直接到終點：骰子落地、收牌的洞關上、畫面亮回來 */
function cut(){
  era++; later.length = 0; for(const a of anims.splice(0)) if(a.keep) anims.push(a); else a.fn(1);
  S.hole.visible = S.post.visible = false; S.con.position.y = 0; for(const m of S.slots) m.visible = false; S.canvas.style.opacity = "";
}

/* ================= 開一局 ================= */
export async function newHand(G, o){
  o = o || {}; cut();
  const first = !D;
  /* 收牌：中央升起、桌上的牌往洞裡推 */
  const calm = REDUCED && !o.instant, cv = S.canvas;
  if(calm){ cv.style.transition = "opacity .16s"; cv.style.opacity = 0; await wait(170); undim(); }
  if(D && !o.instant && !calm) await sweep(); else for(const t of S.tiles) t.put({p:V(0, -5, 0), q:qOf(Q, 0, 0), s:1});
  const sum = G.dice[0] + G.dice[1] + G.dice[2];
  /* 開門：從莊家起逆時針數骰子點數到哪一家，就從那一家的右端跳過同樣墩數 */
  const door = (G.dealer + sum - 1) % 4, wallNo = (4 - door) % 4;
  D = {wall:G.wall.slice(), start:(wallNo * 18 + sum) % 72, head:0, tail:144, hand:[[], [], [], []], drawn:[null, null, null, null], melds:[[], [], [], []], flowers:[[], [], [], []], river:[[], [], [], []], last:null, dealer:G.dealer};
  setWinds(G.dealer); placeMarker(G.dealer, first || o.instant || calm); turnLight(-1);
  if(o.instant || calm){ D.wall.forEach((id, i) => T(id).put(wallPose(i))); if(!calm) return; wake(); await wait(60); cv.style.opacity = 1; await wait(170); return roll(G.dice); }
  /* 牌牆從桌面升上來，四邊錯開一點 */
  S.slots.forEach((m, r) => { m.visible = true; anim(90, k => { m.scale.y = Math.max(.001, k); }, {delay:r * 40}); });
  D.wall.forEach((id, i) => { const g = wallPose(i), a = {p:g.p.clone(), q:g.q, s:1}; a.p.y -= 2 * TD + .06; const t = T(id), r = (4 - ((((i >> 1) + D.start) % 72) / 18 | 0)) % 4; t.put(a); t.go(g, {delay:60 + r * 40, dur:680, ease:E.out}); });
  after(50, () => snd("rise", 0)); after(760, () => snd("seat", 0));
  await wait(860);
  S.slots.forEach(m => { anim(160, k => { m.scale.y = Math.max(.001, 1 - k); }).then(() => { m.visible = false; }); });
  await roll(G.dice);
}
/* 回到打到一半的牌：不演，直接擺成那個樣子 */
export function restore(G){
  cut(); undim(); const sum = G.dice[0] + G.dice[1] + G.dice[2], door = (G.dealer + sum - 1) % 4;
  D = {wall:G.wall.slice(), start:(((4 - door) % 4) * 18 + sum) % 72, head:G.head, tail:G.tail, hand:[[], [], [], []], drawn:[null, null, null, null], melds:G.p.map(P => P.melds.map(m => m.tiles.slice())), flowers:G.p.map(P => P.flowers.slice()), river:G.p.map(P => P.river.slice()), last:G.claims && !G.claims.rob ? G.claims.id : null, dealer:G.dealer};
  for(let i = G.head; i < G.tail; i++) T(G.wall[i]).put(wallPose(i, i === G.tail - 1 && !(i & 1) ? 0 : undefined));
  G.p.forEach((P, r) => {
    const dr = P.drew !== null && P.hand.indexOf(P.drew) >= 0 ? P.drew : null; D.drawn[r] = dr; D.hand[r] = P.hand.filter(id => id !== dr); if(!r) D.hand[0].sort(order);
    D.hand[r].forEach((id, k) => T(id).put(handPose(r, k, 0, false))); if(dr !== null) T(dr).put(handPose(r, D.hand[r].length, 0, true));
    P.flowers.forEach((id, n) => T(id).put(flowerPose(r, n, id))); P.river.forEach((id, n) => T(id).put(riverPose(r, n, id))); P.melds.forEach((m, mi) => m.tiles.forEach((id, n) => T(id).put(meldPose(r, mi, n, id, m.t === "ankong" && !(r === 0 && n === 3)))));
  });
  setWinds(G.dealer); placeMarker(G.dealer, true); turnLight(G.phase === "discard" ? G.turn : -1);
}
function placeMarker(r, now){
  const m = S.marker, small = S.rv > 1, g = at(r, small ? -11.06 : -11.6, 0, 11.0).p; m.scale.setScalar(small ? .8 : 1); const a = m.position.clone(); m.visible = true;
  const ry = r * Q, b = m.rotation.y;
  if(now){ m.position.copy(g); m.rotation.y = ry; return; }
  if(a.distanceTo(g) < .01) return;
  let d = ry - b; while(d > Math.PI) d -= 2 * Math.PI; while(d < -Math.PI) d += 2 * Math.PI;
  anim(720, k => { m.position.lerpVectors(a, g, k); m.position.y = Math.sin(k * Math.PI) * 1.4; m.rotation.y = b + d * k; }, {ease:E.io}).then(() => snd("puck", r));
}
async function sweep(){
  turnLight(-1); undim();
  const con = S.con, UP = 4.5; S.hole.visible = S.post.visible = true;     /* 盤底要高過滾進來的牌（盤身厚 3），不然牌會插進盤裡 */
  anim(360, k => { con.position.y = UP * k; S.hole.scale.setScalar(2.95 * k + .001); }, {ease:E.io}); snd("lift", 0);
  const on = S.tiles.filter(t => t.p.y > -1);
  /* 四家手上的牌推倒之後平貼在門前：在吃碰那一排的外側，不疊到 */
  const laid = new Map(); D.hand.forEach((h, r) => { const row = h.concat(D.drawn[r] === null ? [] : [D.drawn[r]]).filter(id => T(id).p.y > -1), z = [12.5, 12.36, 13.46, 12.36][r]; row.forEach((id, k) => { const x = (k - (row.length - 1) / 2) * STEP; laid.set(id, {x, g:flat(r, x, z + jit(id, 28) * .06, 0, jit(id, 29) * .06)}); }); });
  on.forEach((t, i) => {
    /* 倒下、往中間滑、掉進去。離得近的先走；路線帶一點弧，像被手掃過去的 */
    const d = Math.hypot(t.p.x, t.p.z), a = Math.atan2(t.p.x, t.p.z), dl = 170 + d * 24 + (jit(t.id, 21) + 1) * 90, sw = .55 + jit(t.id, 22) * .25;
    const mid = {p:V(Math.sin(a + sw) * 2.0, TD / 2 + .1 + (jit(t.id, 23) + 1) * .3, Math.cos(a + sw) * 2.0), q:qOf(jit(t.id, 24) * 1.4 - Q, jit(t.id, 25) * 3, jit(t.id, 26) * .7), s:1};
    /* 立著的（四家手牌）先往桌心推倒、平貼在桌布上，再一起滑進去；不從牌尺直接飛 */
    const up = laid.get(t.id); if(up) t.go(up.g, {delay:60 + Math.abs(up.x) * 12, dur:260, ease:E.io, re:E.sine});
    t.go(mid, {chain:!!up, delay:dl, dur:340 + d * 12, ease:E.in2, re:E.io}); const end = {p:V(mid.p.x * .55, -3.2, mid.p.z * .55), q:qOf(jit(t.id, 27) * 3, 1, 1), s:1}; t.go(end, {chain:true, dur:190, ease:E.in2, on:i % 3 ? null : () => snd("tumble", 0, .5)});
  });
  await wait(1230); anim(320, k => { con.position.y = UP * (1 - k); S.hole.scale.setScalar(2.95 * (1 - k) + .001); }, {ease:E.io}).then(() => { S.hole.visible = S.post.visible = false; snd("seat", 0, .6); });
  snd("shuffle", 0); await wait(560);
}

/* ================= 骰子 =================
   先在後台把整段滾動算完，看最後哪一面朝上，再回頭把那顆骰子的點數轉到對的位置——
   所以滾的過程是真的在撞，停下來一定是引擎擲出的那個點數。 */
function roll(vals){
  const H = .25, RR = .84, dt = 1 / 120, N = 190, rnd = Math.random, bodies = [0, 1, 2].map(i => ({p:V(Math.sin(i * 2.1) * .45, H, Math.cos(i * 2.1) * .45), v:V(), q:S.dice[i].quaternion.clone(), w:V(), f:[]}));
  const hits = [], axis = V(), dq = new THREE.Quaternion();
  for(let n = 0; n < N; n++){
    const live = n < 92;
    for(const b of bodies){
      if(live && b.p.y <= H + .02 && rnd() < .16){ b.v.set((rnd() - .5) * 5, 3.4 + rnd() * 2.6, (rnd() - .5) * 5); b.w.set((rnd() - .5) * 46, (rnd() - .5) * 30, (rnd() - .5) * 46); if(n % 5 === 0) hits.push([n * dt * 1000, .8]); }
      b.v.y -= 24 * dt; b.p.addScaledVector(b.v, dt);
      if(b.p.y < H){ if(b.v.y < -1.2) hits.push([n * dt * 1000, Math.min(1, -b.v.y / 5)]); b.p.y = H; b.v.y *= -.34; b.v.x *= .72; b.v.z *= .72; b.w.multiplyScalar(.62); }
      const d = Math.hypot(b.p.x, b.p.z); if(d > RR){ const nx = b.p.x / d, nz = b.p.z / d, k = b.v.x * nx + b.v.z * nz; b.p.x = nx * RR; b.p.z = nz * RR; if(k > 0){ b.v.x -= 1.6 * k * nx; b.v.z -= 1.6 * k * nz; if(k > 1) hits.push([n * dt * 1000, .4]); } }
      const L = b.w.length(); if(L > .01){ axis.copy(b.w).multiplyScalar(1 / L); b.q.premultiply(dq.setFromAxisAngle(axis, L * dt)); }
    }
    for(let i = 0; i < 3; i++) for(let j = i + 1; j < 3; j++){ const a = bodies[i], b = bodies[j], d = a.p.clone().sub(b.p), L = d.length() || .01, m = .56; if(L < m){ d.multiplyScalar((m - L) / L / 2); a.p.add(d); b.p.sub(d); a.p.y = Math.max(H, a.p.y); b.p.y = Math.max(H, b.p.y); } }
    for(const b of bodies) b.f.push([b.p.clone(), b.q.clone()]);
  }
  bodies.forEach((b, i) => {
    /* 收尾：最後三分之一慢慢轉正到最近的那個面 */
    const e = b.f[N - 1][1], up = V(0, 1, 0).applyQuaternion(e.clone().invert()), c = [Math.abs(up.x), Math.abs(up.y), Math.abs(up.z)], m = c.indexOf(Math.max(...c)), ax = V(); ax.setComponent(m, Math.sign(up.getComponent(m)));
    const world = ax.clone().applyQuaternion(e), fix = new THREE.Quaternion().setFromUnitVectors(world, V(0, 1, 0)), end = fix.multiply(e), from = 118;
    for(let n = from; n < N; n++){ const k = E.io((n - from) / (N - 1 - from)); b.f[n][1].slerp(end, k); b.f[n][0].y = b.f[n][0].y * (1 - k) + H * k; }
    /* 朝上的是本地座標的 ax 軸：把點數 v 那一面轉到 ax 上 */
    const uq = X.DIE_UP[vals[i]], inner = S.dice[i].children[0]; inner.quaternion.setFromEuler(new THREE.Euler(uq[0], uq[1], uq[2] || 0)); inner.quaternion.premultiply(new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), ax));
    /* 面的方向轉了，第一格的樣子會跳一下：用同樣的滾動蓋過去（骰子起跳前 0.02 秒就在動了） */
  });
  hits.slice(0, 40).forEach(h => after(h[0] * .8, () => snd("die", 0, h[1])));
  return anim(REDUCED ? 60 : N * dt * 1000 * .8, k => { const n = Math.min(N - 1, k * (N - 1)), a = n | 0, f = n - a; bodies.forEach((b, i) => { const x = b.f[a], y = b.f[Math.min(N - 1, a + 1)], d = S.dice[i]; d.position.lerpVectors(x[0], y[0], f); d.position.y += S.diceY - H; d.quaternion.slerpQuaternions(x[1], y[1], f); }); }, {ease:E.lin}).then(() => wait(260));
}

/* ================= 演一件事 ================= */
/* 從牌牆拿一張：尾巴那頭拿的是上面那張（兩張長一樣，換編號看不出來） */
function fromWall(tail){
  if(!tail) return D.wall[D.head++];
  const i = --D.tail, id = D.wall[i];
  if(i & 1 && i - 1 >= D.head){ const o = T(D.wall[i - 1]); const up = wallPose(i, 1), lo = wallPose(i - 1, 0); if(!o.busy && !T(id).busy){ T(id).put(up); o.put(lo); } }
  return id;
}
export async function play(ev){
  const r = ev.seat;
  switch(ev.e){
    case "take": {
      const base = D.hand[r].length;
      ev.tiles.forEach((_, i) => { const id = fromWall(false), k = base + i; D.hand[r].push(id);
        const t = T(id), g = handPose(r, k, 0, ev.round === 4), up = {p:t.p.clone().lerp(g.p, .32), q:t.q.clone(), s:1}; up.p.y = 2.6 + (i & 1 ? 0 : TD);
        /* 四張一墩一起拿：先一起離開牌牆，到了自己面前才一張張立起來 */
        t.go(up, {dur:170, ease:E.out}); t.go(g, {chain:true, dur:260 + i * 22, ease:E.io, re:E.sine, end:i === 1 || ev.tiles.length === 1 ? () => snd("stand", r, .7) : null}); });
      snd("grab", r, .8);
      if(ev.round === 4){ D.drawn[r] = D.hand[r].pop(); }
      await wait(ev.round === 4 ? 420 : 128); return;
    }
    case "sort": {
      await wait(260); const h = D.hand[0];
      if(D.drawn[0] !== null){ h.push(D.drawn[0]); D.drawn[0] = h.pop(); }
      const was = h.slice(); h.sort(order);
      h.forEach((id, k) => { const g = handPose(0, k, 0, false), d = Math.abs(was.indexOf(id) - k); T(id).go(g, {delay:k * 16, dur:300 + d * 9, ease:E.io, arc:d ? (.35 + (k % 2) * .5) * S.hs : 0}); });
      snd("sort", 0); await wait(620); return;
    }
    case "flower": {
      call(r, "補");
      ev.tiles.forEach((id, i) => {
        const own = pull(r, id), n = D.flowers[r].length; D.flowers[r].push(id);
        const g = flowerPose(r, n, id), hi = {p:g.p.clone(), q:g.q.clone(), s:1}; hi.p.y += 1.1;
        T(id).go(hi, {delay:i * 90, dur:280, ease:E.io, arc:.7}); T(id).go(g, {chain:true, dur:110, ease:E.in2, end:() => snd("place", r, .8)});
        void own;
      });
      await wait(240 + ev.tiles.length * 90);
      const single = !ev.initial;
      ev.got.forEach((_, i) => { const id = fromWall(true); if(single) D.drawn[r] = id; else D.hand[r].push(id); if(!single && r === 0) D.hand[0].sort(order);
        const t = T(id), up = {p:t.p.clone(), q:t.q.clone(), s:1}; up.p.y += 1.6; t.go(up, {delay:i * 90, dur:150, ease:E.out, on:() => snd("grab", r, .7)}); });
      /* 開局補花時莊家那第 17 張可能被抽走：手牌與另外放的那張要重新數 */
      if(!single && r === D.dealer && D.drawn[r] === null && D.hand[r].length === 17){ D.drawn[r] = D.hand[r].pop(); }
      const h = D.hand[r]; await wait(150 + ev.got.length * 90);
      h.forEach((id, k) => { const g = handPose(r, k, 0, false), t = T(id); if(!t.goal || t.goal.p.distanceTo(g.p) > .004) t.go(g, {dur:300, ease:E.io, re:E.sine, arc:t.p.y > 2 * S.hs + .6 ? .3 : 0}); });
      if(D.drawn[r] !== null) T(D.drawn[r]).go(handPose(r, h.length, 0, true), {dur:300, ease:E.io, re:E.sine, end:() => snd("stand", r, .7)});
      await wait(ev.initial ? 260 : 330); return;
    }
    case "draw": {
      const id = fromWall(ev.replace), t = T(id), g = handPose(r, D.hand[r].length, 0, true); D.drawn[r] = id;
      const up = {p:t.p.clone().lerp(g.p, .12), q:t.q.clone(), s:1}; up.p.y += 1.5;
      t.go(up, {dur:130, ease:E.out, on:() => snd("grab", r, .7)});
      t.go(g, {chain:true, dur:270, ease:E.io, re:E.sine, arc:.5, end:() => snd("stand", r, .8)});
      await wait(r ? 330 : 390); return;
    }
    case "turn": turnLight(r); return;
    case "discard": {
      const t = T(ev.id), was = pull(r, ev.id), n = D.river[r].length; D.river[r].push(ev.id); D.last = ev.id; void was;
      const g = riverPose(r, n, ev.id), hi = {p:g.p.clone(), q:SEATQ[r].clone().multiply(qOf(0, jit(ev.id, 6) * .035, 0)).multiply(qOf(-Q + .34, 0, 0)), s:g.s};
      hi.p.y = 1.25 * g.s; hi.p.add(V(0, 0, .55).applyQuaternion(SEATQ[r]));
      /* 抽出來 → 帶著斜角送到定點上空 → 拍下去 → 很小地顫一下 */
      t.want = 0; const a = {p:t.p.clone().add(V(0, 1.15 * (r ? 1 : S.hs), 0)), q:t.q.clone(), s:t.s};
      t.go(a, {dur:r ? 110 : 70, ease:E.out}); t.go(hi, {chain:true, dur:r ? 250 : 215, ease:E.io, re:E.sine, arc:.35});
      t.go(g, {chain:true, dur:72, ease:E.in2, end:() => { snd("discard", r); thud(g.p); }}); t.go(g, {chain:true, dur:120, wob:.018});
      await wait(150); insertDrawn(r); lay(r, {hop:true, dur:240}); await wait(r ? 330 : 270); return;
    }
    case "chi": case "pong": case "kong": {
      const word = {chi:"吃", pong:"碰", kong:"槓"}[ev.e]; call(r, word); snd("call", r); 
      const M = D.melds[r]; await wait(170);
      if(ev.t === "addkong"){
        const id = ev.tiles[0]; if(!pull(r, id)) insertDrawn(r); M[ev.meld].push(id); const g = meldPose(r, ev.meld, 3, id, false), hi = {p:g.p.clone(), q:g.q.clone(), s:1}; hi.p.y += .9;
        T(id).go(hi, {dur:300, ease:E.io, arc:.6}); T(id).go(g, {chain:true, dur:90, ease:E.in2, end:() => snd("place", r)}); lay(r, {delay:80, hop:true}); await wait(420); return;
      }
      if(ev.got !== undefined){ const f = D.river[ev.from]; if(f[f.length - 1] === ev.got) f.pop(); D.last = null; }
      const closed = ev.t === "ankong"; ev.tiles.forEach(id => { if(id !== ev.got) pull(r, id); });
      if(D.drawn[r] !== null) insertDrawn(r);
      M.push(ev.tiles.slice()); const mi = M.length - 1;
      /* 手上那幾張先往前倒、跟拿進來的那張在門前靠攏，再一起推到右邊定位 */
      const cx = MELD_X - .5 - STEP - mi * (3 * STEP + .16);
      ev.tiles.forEach((id, n) => {
        const g = meldPose(r, mi, n, id, closed && !(r === 0 && n === 3)), gap = n === 3 ? 0 : (n - 1) * .22, near = {p:g.p.clone().add(V(-1.5 + gap, n === 3 ? .5 : 0, -.1).applyQuaternion(SEATQ[r])), q:g.q.clone(), s:1}, t = T(id); t.wglow = 0;
        t.go(near, {delay:n * 34, dur:300, ease:E.io, re:E.sine, arc:id === ev.got ? .9 : .45, end:n === 1 ? () => snd("place", r, .9) : null}); t.go(g, {chain:true, gap:Math.max(0, (2 - n) * 34) + 40, dur:210, ease:E.out, end:n === 2 ? () => snd("clack", r) : null});
      });
      void cx; lay(r, {delay:240, dur:300}); await wait(640); return;
    }
    case "over": return over(ev.result);
  }
}
/* 拍桌的那一下：旁邊剛打出來的幾張跟著微微一震 */
function thud(p){ if(REDUCED) return; for(const t of S.tiles) if(!t.busy && t.goal && t.p.y < 1 && t.p.y > 0){ const d = t.p.distanceTo(p); if(d > .1 && d < 1.9){ const g = t.goal; t.go(g, {dur:120, arc:.035 * (1 - d / 1.9), wob:.006}); } } }

/* 胡：手牌從中間往兩邊推倒，贏的那張亮起來，燈收一點、鏡頭靠過去一點 */
async function over(res){
  turnLight(-1); D.last = null;
  if(res.draw){ await wait(420); return; }
  for(const w of res.wins){
    const r = w.seat; call(r, "胡", true); snd("win", r); if(w.id !== undefined && w.id !== null && !w.self) T(w.id).wglow = 1;
    await wait(380);
    if(D.drawn[r] !== null && !w.self) insertDrawn(r);
    /* 別家的牌一路都是背對我們的，推倒之前先照順序換好，攤開來才讀得懂 */
    if(r){ const now = D.hand[r]; now.slice().sort(order).forEach((id, k) => swap(now[k], id)); }
    const h = D.hand[r], n = h.length, mid = (n - 1) / 2, s = r ? 1 : S.hs, dz = r ? HAND_Z[r] : S.mz;
    h.forEach((id, k) => { const g = r ? flat(r, (k - mid) * STEP - .7, HAND_Z[r] - .1, 0, jit(id, 30) * .012) : myFlat(k, n); T(id).go(g, {delay:Math.abs(k - mid) * 26, dur:260, ease:E.in2, end:k % 3 ? null : () => snd("fall", r, .7)}); }); void s; void dz;
    if(w.tile !== null && w.id !== undefined){
      const g = r ? flat(r, (n - mid) * STEP - .7 + .45, HAND_Z[r] - .1, 0) : myFlat(n, n, true), hi = {p:g.p.clone(), q:g.q.clone(), s:g.s}; hi.p.y += 1.6; const t = T(w.id); t.wglow = 1;
      t.go(hi, {delay:300, dur:420, ease:E.io, re:E.sine, arc:.8}); t.go(g, {chain:true, dur:100, ease:E.in2, end:() => snd("slam", r)}); D.won = w.id;
    }
    const keep = new Set([...h, ...D.flowers[r], ...D.melds[r].flat(), w.id]); for(const t of S.tiles) if(!keep.has(t.id)) t.wdim = .38;
    const l0 = S.lamp.intensity; anim(700, k => { S.lamp.intensity = l0 * (1 - .16 * k); });
  }
  await wait(1500);
}
/* 我胡的時候牌攤平在牌尺前面，直式就攤成兩排 */
function myFlat(k, n, won){
  const s = S.hs; let row = 0, c = k, N = n + 1; if(S.rows === 2){ const b = N >> 1; row = k < b ? 1 : 0; c = row ? k : k - b; N = row ? b : N - b; }
  return at(0, (c - (N - 1) / 2) * STEP * s + (won ? .2 : -.2) * s, (TD / 2 + .3 + row * .1) * s, S.mz - (.15 + row * 1.42) * s, -Q + .42, 0, s);
}
function undim(){ for(const t of S.tiles){ t.wdim = 0; t.wglow = 0; } S.lamp.intensity = S.lampBase; wake(); }
/* 可以吃碰槓胡的那張亮起來 */
export function mark(id, on){ if(id !== null && id !== undefined) { T(id).wglow = on ? .8 : 0; wake(); } }
export function lift(id, on){ const t = T(id); t.want = on ? 1 : 0; wake(); }
export function liftOnly(ids){ for(const id of D.hand[0].concat(D.drawn[0] === null ? [] : [D.drawn[0]])) T(id).want = ids.indexOf(id) >= 0 ? 1 : 0; wake(); }
export function shade(ids){ for(const id of D.hand[0].concat(D.drawn[0] === null ? [] : [D.drawn[0]])) T(id).wdim = ids && ids.indexOf(id) < 0 ? .42 : 0; wake(); }
/* 手上這種牌，桌上已經亮出來的那幾張一起微微亮：數「外面還有幾張」不用自己找 */
let sameOn = [];
export function same(id){
  for(const x of sameOn) T(x).wglow = 0; sameOn = [];
  if(id !== null && D){ const k = kindOf(id); for(let r = 0; r < 4; r++) for(const x of D.river[r].concat(...D.melds[r])) if(kindOf(x) === k){ T(x).wglow = .55; sameOn.push(x); } }
  wake();
}
let onCall = null; export const setOnCall = f => { onCall = f; };
function call(r, word, big){ if(onCall) onCall(r, word, big); }

/* ================= 每一格 ================= */
const mtx = new THREE.Matrix4(), off = V(), sc = V(), qa = new THREE.Quaternion();
function writeTile(t){
  off.set(0, t.lift * .42 * t.s, 0).applyQuaternion(t.q).add(t.p); if(t.lift > 0) off.z += t.lift * .06;
  mtx.compose(off, t.q, sc.setScalar(t.s)); S.im.setMatrixAt(t.id, mtx); S.fxA.setXY(t.id, t.glow, t.dim);
}
const BR = new THREE.Color(0xffc766), DIMC = new THREE.Color(0xb3a684), BLK = new THREE.Color(0x15120c), cc = new THREE.Color();
let onFrame = null; export const setOnFrame = f => { onFrame = f; };
function frame(t){
  if(!S || S.doze){ lastT = 0; return; }
  const prev = X.FX.rafT; X.FX.rafT = t; X.fxPoll(t);
  const dt = Math.min(500, lastT ? t - lastT : 16); lastT = t; clk += dt * rate;
  let live = false;
  if(later.length){ later.sort((a, b) => a.t - b.t); while(later.length && later[0].t <= clk){ later.shift().fn(); live = true; } }
  for(let i = 0; i < anims.length; i++){ const a = anims[i]; if(clk < a.t0) continue; const k = Math.min(1, (clk - a.t0) / a.dur); a.fn(a.ease(k)); live = true; if(k >= 1){ anims.splice(i--, 1); a.r(); } }
  let moved = false;
  for(const x of S.tiles) if(x.step() || S.moved.has(x)){ writeTile(x); moved = true; }
  if(moved){ S.im.instanceMatrix.needsUpdate = true; S.fxA.needsUpdate = true; S.moved.clear(); live = true; }
  if(ringStep()) live = true;
  for(const x of S.side){ if(x.on !== x.want){ x.on += (x.want - x.on) * .16; if(Math.abs(x.on - x.want) < .01) x.on = x.want; live = true; } x.w.material.color.lerpColors(DIMC, cc.copy(BR).multiplyScalar(1.5), x.on); x.b.material.color.lerpColors(BLK, cc.copy(BR).multiplyScalar(1.8), x.on); }
  let fire = false; if(!REDUCED && t - S.room.last > (S.boxW > 900 ? 90 : 150)){ S.room.last = t; S.room.tick(t); fire = true; }
  if(live) S.dirty = 3;
  let drew = false;
  if(S.dirty > 0){ S.dirty--; X.fxReset(); if(onFrame) onFrame(); X.fxRender(); X.fxMark(t, prev); drew = true; }
  else if(X.fxPending() || (fire && !X.fxRefine())){ X.fxRender(); drew = true; }
  X.fxFps(t, drew);
}

/* ================= 鏡頭 =================
   桌上真的有東西的地方要全進畫面；下面留一條給我的手牌。直式時左右兩家的手牌可以切掉（名牌上有張數）。 */
function fit(){
  const c = S.canvas.parentNode, w = c.clientWidth, h = c.clientHeight; if(!w || !h) return;
  S.boxW = w; S.boxH = h; const asp = w / h, port = asp < 1.02, short = h < 520;
  S.rv = port || short ? 1.25 : 1; S.rows = port ? 2 : 1; S.al = (port ? 50 : short ? 38 : 32) * Math.PI / 180; S.tier = port ? .66 : 0; S.tz = port ? 1.42 : 0;
  const cam = S.camera, fov = port ? 40 : 34, el = (port ? 65 : short ? 54 : 50) * Math.PI / 180;
  cam.fov = fov; cam.aspect = asp; cam.updateProjectionMatrix();
  const ty = Math.tan(fov * Math.PI / 360), tx = ty * asp, ce = Math.cos(el), se = Math.sin(el);
  let hs = 1, mz = MY_Z, best = null;
  for(let it = 0; it < 8; it++){
    const pts = [], add = (x, y, z) => pts.push([x * U, y * U, z * U]);
    const sx = port ? 11.75 : 14.1;
    for(const s of [-1, 1]){ add(s * sx, port ? 1.7 : 1.4, -9); add(s * sx, 0, port ? 10.4 : 9); add(s * 8.9, TH + (port ? .3 : .8), -HAND_Z[2]); add(s * 10.2, 0, MELD_Z[0] + .7); }
    const half = (S.rows === 2 ? 9 : 17.45) / 2 * STEP * hs; for(const s of [-1, 1]){ add(s * half, 0, mz + .62 * hs); add(s * half, (TH + (S.rows === 2 ? .9 : .5)) * hs, mz - (S.rows === 2 ? 2.4 : .8) * hs); }
    /* 二分距離＋把投影範圍推回中心（同 11 的取景：手牌近、遠端遠，用平行投影算中心會偏） */
    let cu = 0, cv = 0, d = 12; const mt = short ? .05 : port ? .10 : .075, mb = short ? .05 : port ? .17 : .035;
    for(let k = 0; k < 40; k++){
      let u1 = 0, v0 = 9, v1 = -9, over = 0; const cx = [0, cv * ce + d * se, -cv * se + d * ce];
      for(const q of pts){ const dy = q[1] - cx[1], dz = q[2] - cx[2], z = -(dy * se + dz * ce), v = (dy * ce - dz * se) / z / ty, u = Math.abs(q[0]) / z / tx; u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
      const room = 2 - mt * 2 - mb * 2, fx = u1 / (port ? .985 : .97), fy = (v1 - v0) / room; over = Math.max(fx, fy);
      /* 直式：寬度先滿，上下有餘——餘的全給上面，手牌貼著下面那排按鈕 */
      cv += (port ? v0 - (-1 + mb * 2) : (v0 + v1) / 2 + (mt - mb)) * d * ty * .9; d *= 1 + (over - 1) * .8;
      best = {d, cv};
    }
    void cu;
    /* 手牌要多大：窄螢幕上照畫面寬度放大，最多兩倍；寬螢幕就是桌上那個大小 */
    const pz = mz * U, py = 0, cy = best.cv * ce + best.d * se, cz = -best.cv * se + best.d * ce, depth = (cy - py) * se + (cz - pz) * ce, wide = 2 * depth * tx / U * (port ? .90 : .93);
    const want = Math.max(1, Math.min(port ? 2.6 : 2, wide / ((S.rows === 2 ? 9.0 : 17.45) * STEP))); hs += (want - hs) * .7; mz = port ? 11.9 + 3.05 * hs : MY_Z + (hs - 1) * .9;
  }
  S.hs = hs; S.mz = mz; S.el = el; S.home = {d:best.d, cv:best.cv};
  aim(best.d, best.cv, el, 0);
  S.r.setPixelRatio(Math.min(devicePixelRatio || 1, w > 1400 ? 1.75 : 2)); S.r.setSize(w, h, false); const ms = w > 900 ? 2048 : 1024; if(S.lamp.shadow.mapSize.x !== ms){ S.lamp.shadow.mapSize.set(ms, ms); if(S.lamp.shadow.map){ S.lamp.shadow.map.dispose(); S.lamp.shadow.map = null; } }
  X.fxResize(); rackFit(); if(D) reseat(); S.dirty = 4;
}
function aim(d, cv, el, dx){ const ce = Math.cos(el), se = Math.sin(el), c = S.camera; c.position.set(dx || 0, cv * ce + d * se, -cv * se + d * ce); c.lookAt((dx || 0) * .4, cv * ce, -cv * se); }
function rackFit(){
  const L = (S.rows === 2 ? 9.5 : 18.1) * S.hs; S.rackBars.forEach((x, i) => { x.b.visible = i < S.rows; x.m.scale.set(L, S.hs, S.hs); x.l.scale.set(L, S.hs, S.hs); x.l.position.set(0, .262 * S.hs, .53 * S.hs); x.b.position.set(0, i * S.tier * S.hs, S.mz - i * S.tz * S.hs); });
}
/* 尺寸變了：手牌、名牌的位置跟著重擺，正在飛的牌讓它飛完 */
function reseat(){ for(let r = 0; r < 4; r++){ D.hand[r].forEach((id, k) => { const t = T(id); if(!t.busy) t.put(handPose(r, k, 0, false)); }); const d = D.drawn[r]; if(d !== null && !T(d).busy) T(d).put(handPose(r, D.hand[r].length, 0, true)); D.river[r].forEach((id, n) => { if(!T(id).busy) T(id).put(riverPose(r, n, id)); }); } placeMarker(D.dealer, true); }
/* 開場：鏡頭從高處落到座位上 */
export function arrive(){ if(REDUCED) return Promise.resolve(); const h = S.home, el1 = Math.min(1.45, S.el + .5); return anim(1700, k => aim(h.d * (1.32 - .32 * k), h.cv, el1 + (S.el - el1) * k, 0), {ease:E.io, keep:true}); }

/* ================= 給介面用的 ================= */
const pv = V();
export function toScreen(p){ pv.copy(p).multiplyScalar(U).project(S.camera); return {x:(pv.x * .5 + .5) * S.boxW, y:(-pv.y * .5 + .5) * S.boxH}; }
/* 手牌最上緣（牌背那條稜）在畫面上的位置：選項膠囊要浮在它上面，不能壓到牌 */
export const handTop = k => { const g = handPose(0, S.rows === 2 ? 1 : 4 + k * 4, 0, false); return toScreen(V(0, TH / 2, -TD / 2).multiplyScalar(g.s).applyQuaternion(g.q).add(g.p)); };
/* 手牌最下緣、牌架左端：矮螢幕擺「你」的名牌用 */
export const handFoot = () => { const g = handPose(0, 0, 0, false); return toScreen(V(0, -TH / 2, TD / 2).multiplyScalar(g.s).applyQuaternion(g.q).add(g.p)); };
export const rackLeft = () => toScreen(at(0, -(S.rows === 2 ? 9.5 : 18.1) * S.hs / 2, 0, S.mz + .62 * S.hs).p);
export const handBottom = () => toScreen(at(0, 0, 0, S.mz + .62 * S.hs).p);
export const seatPoint = (r, lx, y, lz) => toScreen(at(r, lx, y, lz).p);
/* 一張牌在畫面上的四個角（沒抬起來時的位置：判斷指到誰要用靜止位置，不然牌一抬就從手指底下跑掉） */
export function tileBox(id){ const t = T(id); return [[-.5, -.5], [.5, -.5], [.5, .5], [-.5, .5]].map(c => toScreen(V(c[0] * TW, c[1] * TH, TD / 2).multiplyScalar(t.s).applyQuaternion(t.q).add(t.p))); }
export function pick(x, y, pad){
  if(!D) return null; const ids = D.hand[0].concat(D.drawn[0] === null ? [] : [D.drawn[0]]); let best = null, bd = pad || 0;
  for(const id of ids){
    const b = tileBox(id), xs = b.map(p => p.x), ys = b.map(p => p.y), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys) - (T(id).want ? 14 : 0), y1 = Math.max(...ys);
    const d = Math.max(0, x0 - x, x - x1) + Math.max(0, y0 - y, y - y1); if(d <= bd && (best === null || d < bd || d === 0)){ best = id; bd = d; if(!d) return id; }
  }
  return best;
}
/* 整頁被大廳蓋住的時候不要算圖：看不到的壁爐一樣吃電 */
export function doze(on){ if(!S) return; S.doze = on; if(!on) S.dirty = 4; }
export const busy = () => anims.length > 0 || S.tiles.some(t => t.busy);
export const fps = () => X.FX;
export function setFx(v){ X.FX.tier = v; X.fxBuild(); S.dirty = 4; }
export function autoFx(){ X.FX.tier = X.fxTier(); X.fxBuild(); S.dirty = 4; }
/* 對帳：畫面記的「桌上擺成什麼樣」要跟引擎一模一樣。測試每一步都叫它——
   演錯一件事不會有人報錯，只會是某張牌少一張、多一張 */
export function audit(G){
  const bad = [], same = (a, b, w) => { const x = a.slice().sort((p, q) => p - q).join(), y = b.slice().sort((p, q) => p - q).join(); if(x !== y) bad.push(w + "：畫面 " + x + " ／ 引擎 " + y); };
  G.p.forEach((P, r) => {
    same(D.hand[r].concat(D.drawn[r] === null ? [] : [D.drawn[r]]), P.hand, r + " 手牌"); same(D.flowers[r], P.flowers, r + " 花"); same(D.river[r], P.river, r + " 海底"); same(D.melds[r].flat(), P.melds.flatMap(m => m.tiles), r + " 面子");
  });
  same(D.wall.slice(D.head, D.tail), G.wall.slice(G.head, G.tail), "牌牆");
  if(D.last !== null && !G.p.some(P => P.river[P.river.length - 1] === D.last)) bad.push("剛打的記號指到不在海底的牌 " + D.last);
  if(G.claims && !G.claims.rob && D.last !== G.claims.id) bad.push("可以吃碰的那張沒有記號");
  return bad;
}
/* 目錄頁的牌是用同一套幾何與材質先算好的圖（design/mahjong/bake.html） */
export const kit = {tileGeo, atlas, tileMat, COLS};
export function debug(){ return {S, D, clk, X}; }

export async function boot(canvas){
  try{ await Promise.all(['700 40px "Bodoni Moda"', '600 20px "Archivo"'].map(f => document.fonts.load(f))); }catch(e){ /* 字型載不到就用後面那幾個 */ }
  build(canvas); S.canvas = canvas; X.FX.mods = await X.fxLoad(); X.fxBuild(); fit();
  new ResizeObserver(fit).observe(canvas.parentNode);
  S.r.setAnimationLoop(frame);
}
