/* ⚠️ 由 scripts/mahjong_pull.py 從 docs/index.html 抄出來，不要手改——改 11 那邊，再跑一次腳本。
   裡面的 S 是「現在這個場景」、UD 是 11 的全域物件：這裡只給後處理用得到的那幾格。 */
import * as THREE from "three";
let S = null;
const CARD_W = 1, CARD_H = 1.4146;
const CANVAS = document.getElementById("stage");
const UD = {REDUCED: matchMedia("(prefers-reduced-motion: reduce)").matches};
const dieFaceMats = {}; let dieGeo = null;
export const bind = s => { S = s; };

function mulberry32(a){
  return function(){
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
/* 週期性的值雜訊：格點取隨機值、平滑插值、幾個八度疊起來。邊界會接上，貼圖重複時沒有縫 */
function noiseField(size, cells, octaves, seed){
  const rnd = mulberry32(seed);
  const acc = new Float32Array(size * size);
  const smooth = t => t * t * (3 - 2 * t);
  let amp = 1, tot = 0, c = cells;
  for(let o = 0; o < octaves; o++){
    const lat = new Float32Array(c * c);
    for(let i = 0; i < c * c; i++) lat[i] = rnd();
    for(let y = 0; y < size; y++){
      const fy = y / size * c, y0 = Math.floor(fy), ty = smooth(fy - y0), y1 = (y0 + 1) % c;
      for(let x = 0; x < size; x++){
        const fx = x / size * c, x0 = Math.floor(fx), tx = smooth(fx - x0), x1 = (x0 + 1) % c;
        const a = lat[y0 * c + x0], b = lat[y0 * c + x1], d = lat[y1 * c + x0], e = lat[y1 * c + x1];
        const top = a + (b - a) * tx, bot = d + (e - d) * tx;
        acc[y * size + x] += (top + (bot - top) * ty) * amp;
      }
    }
    tot += amp; amp *= .5; c *= 2;
  }
  for(let i = 0; i < acc.length; i++) acc[i] /= tot;
  return acc;
}
function sampler(f, size){
  return function(u, v){
    const x = ((u % 1) + 1) % 1 * size, y = ((v % 1) + 1) % 1 * size;
    const x0 = Math.floor(x) % size, y0 = Math.floor(y) % size, tx = x - Math.floor(x), ty = y - Math.floor(y);
    const x1 = (x0 + 1) % size, y1 = (y0 + 1) % size;
    const a = f[y0 * size + x0], b = f[y0 * size + x1], c = f[y1 * size + x0], d = f[y1 * size + x1];
    const top = a + (b - a) * tx, bot = c + (d - c) * tx;
    return top + (bot - top) * ty;
  };
}
function fieldTex(f, size, o){
  const cv = document.createElement("canvas"); cv.width = cv.height = size;
  const g = cv.getContext("2d"), im = g.createImageData(size, size), d = im.data;
  for(let i = 0; i < f.length; i++){ const v = f[i] * 255; d[i*4] = d[i*4+1] = d[i*4+2] = v; d[i*4+3] = 255; }
  g.putImageData(im, 0, 0);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if(o && o.repeat) t.repeat.set(o.repeat, o.repeat);
  if(o && o.srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
/* 桌布：燈罩下的光暈畫在布上（中央亮、往外慢慢沉、最外一圈是木沿投下的暗），
   疊上絨面的斑駁與細纖維。燈不必開到會把牌面燒白 */
function feltTex(){
  const N = 1024, cv = document.createElement("canvas"); cv.width = cv.height = N;
  const g = cv.getContext("2d"), im = g.createImageData(N, N), d = im.data;
  const mottle = sampler(noiseField(256, 6, 4, 11), 256);
  const fine = mulberry32(5);
  for(let y = 0; y < N; y++) for(let x = 0; x < N; x++){
    const dx = x / N - .5, dy = y / N - .5, r = Math.min(1, Math.sqrt(dx*dx + dy*dy) * 2);
    let v = .90 - .22 * Math.pow(r, 2.2);
    if(r > .965) v *= 1 - (r - .965) / .035 * .42;
    v *= 1 + (mottle(x / N * 3, y / N * 3) - .5) * .16 + (fine() - .5) * .05;
    const c = Math.max(0, Math.min(255, v * 255));
    const i = (y * N + x) * 4; d[i] = d[i+1] = d[i+2] = c; d[i+3] = 255;
  }
  g.putImageData(im, 0, 0);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
/* 胡桃木：年輪沿著桌沿繞一圈（像彎板收邊），緩慢起伏加細孔。u 是繞圈方向，v 沿著剖面 */
function woodTex(){
  const W = 2048, H = 256, cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const g = cv.getContext("2d"), im = g.createImageData(W, H), d = im.data;
  const low = sampler(noiseField(256, 4, 3, 21), 256), hi = sampler(noiseField(256, 32, 3, 22), 256);
  const A = [0x3a, 0x24, 0x16], B = [0x6c, 0x48, 0x2f];
  for(let y = 0; y < H; y++) for(let x = 0; x < W; x++){
    const u = x / W, v = y / H;
    const wob = (low(u * 2, v * .5) - .5) * 2.2;
    const ring = .5 + .5 * Math.sin((v * 7 + wob + (hi(u * 3, v) - .5) * .4) * Math.PI * 2);
    const k = Math.pow(ring, 1.4) * .66 + hi(u * 12, v * 3) * .34;
    const i = (y * W + x) * 4;
    for(let ch = 0; ch < 3; ch++) d[i+ch] = A[ch] + (B[ch] - A[ch]) * k;
    d[i+3] = 255;
  }
  g.putImageData(im, 0, 0);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping; t.repeat.set(3, 1);
  return t;
}
/* 接觸陰影：一片比牌略大、中央深邊緣散開的黑，貼在每張牌底下。
   由外往內疊十幾層圓角矩形把邊緣糊開——不用 canvas filter，舊 Safari 沒有 */
function aoTex(){
  const W = 128, H = 176, cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const g = cv.getContext("2d");
  const steps = 14;
  for(let i = 0; i < steps; i++){
    const k = i / (steps - 1), m = 4 + (1 - k) * 16;
    g.fillStyle = "rgba(0,0,0," + (.05 + k * .05).toFixed(3) + ")";
    g.beginPath(); g.roundRect(m, m, W - 2*m, H - 2*m, 9); g.fill();
  }
  const t = new THREE.CanvasTexture(cv);
  return t;
}
/* 環境光不是載一張 HDR，而是拼一間房：天花板一片暖光、兩側是壁爐那頭的橘、深胡桃木的牆，
   經 PMREM 之後成為牌與桌面的漫射環境。牌很粗糙，這道光只給均勻的底亮，不會出現亮斑。 */
function makeEnv(r){
  const pm = new THREE.PMREMGenerator(r);
  const room = new THREE.Scene();
  const em = (c, k) => new THREE.MeshBasicMaterial({color:new THREE.Color(c).multiplyScalar(k)});
  const walls = new THREE.Mesh(new THREE.BoxGeometry(24, 12, 24), em(0x3a2616, .5));
  walls.material.side = THREE.BackSide;
  room.add(walls);
  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(7, 7), em(0xfff2e2, 4.5));
  ceil.position.set(0, 5.9, 1.2); ceil.rotation.x = Math.PI / 2;
  room.add(ceil);
  for(const sx of [-1, 1]){
    const p = new THREE.Mesh(new THREE.PlaneGeometry(5, 3), em(0xff9a50, 1.2));
    p.position.set(sx * 10, 2.4, 0); p.rotation.y = -sx * Math.PI / 2;
    room.add(p);
  }
  const front = new THREE.Mesh(new THREE.PlaneGeometry(9, 2.4), em(0x5a3a22, .7));
  front.position.set(0, 2.0, 10.5); front.rotation.y = Math.PI;
  room.add(front);
  const env = pm.fromScene(room, .06).texture;
  pm.dispose();
  return env;
}

/* 贏牌的金線：以牌的圓角矩形為零點的距離場——貼著牌邊外側一條細線，外面 .24 個牌寬內一圈很窄的暈。
   加色疊在桌布上、不染色；中間被牌自己遮住。線的位置與粗細是 Francis 在示範頁上看過的那組。 */
const RING_REACH = .26;
function ringTex(){
  const pw = CARD_W + 2*RING_REACH, ph = CARD_H + 2*RING_REACH;
  const W = 384, H = Math.round(W * ph / pw), cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const g = cv.getContext("2d"), im = g.createImageData(W, H), d = im.data;
  const hx = CARD_W / 2, hy = CARD_H / 2, r = .058;
  for(let y = 0; y < H; y++) for(let x = 0; x < W; x++){
    const px = (x / W - .5) * pw, py = (y / H - .5) * ph;
    const qx = Math.abs(px) - (hx - r), qy = Math.abs(py) - (hy - r);
    const dist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
    const line = Math.exp(-Math.pow((dist - .009) / .0065, 2));
    const halo = dist > 0 ? Math.pow(Math.max(0, 1 - dist / .24), 2.2) * .42 : 0;
    const c = Math.round(Math.min(1, line + halo) * 255), i = (y * W + x) * 4;
    d[i] = d[i+1] = d[i+2] = c; d[i+3] = 255;
  }
  g.putImageData(im, 0, 0);
  const t = new THREE.CanvasTexture(cv); t.anisotropy = 4;
  return t;
}

/* ================= 微結構 =================
   「像真的」不是靠更大的貼圖，是靠這幾層肉眼幾乎看不見的起伏：
   紙有亞麻壓紋、絨布有毛的方向、木頭有導管孔、一疊牌的側面是一層一層的紙緣。
   全部都是「先畫一張灰階高度圖，再轉成法線圖」——bumpMap 是算繪時每格取一次差分、會糊，
   normalMap 是預先算好的，同一張圖細節多很多。
   （比較與取值的過程見 design/fidelity/） */
function heightToNormal(cv, strength){
  const w = cv.width, h = cv.height;
  const src = cv.getContext("2d").getImageData(0, 0, w, h).data;
  const out = document.createElement("canvas"); out.width = w; out.height = h;
  const og = out.getContext("2d"), im = og.createImageData(w, h), d = im.data;
  const at = (x, y) => src[(((y + h) % h) * w + ((x + w) % w)) * 4] / 255;
  for(let y = 0; y < h; y++) for(let x = 0; x < w; x++){
    const dx = (at(x - 1, y) - at(x + 1, y)) * strength;
    const dy = (at(x, y - 1) - at(x, y + 1)) * strength;
    const L = Math.hypot(dx, dy, 1), i = (y * w + x) * 4;
    d[i] = (dx / L * .5 + .5) * 255; d[i+1] = (dy / L * .5 + .5) * 255; d[i+2] = (1 / L * .5 + .5) * 255; d[i+3] = 255;
  }
  og.putImageData(im, 0, 0);
  const t = new THREE.CanvasTexture(out);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
const hcv = (w, h) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return [c, c.getContext("2d")]; };
/* 亞麻壓紋（cambric finish）：真牌表面一層交叉的細凸紋。
   節距要挑過——一張牌寬 200 格時近拍剛好一格兩個畫素，正好落在取樣極限上，
   會冒出摩爾紋（看起來像數位髒污，不像布）。收到約 100 格就乾淨了。 */
function linenHeight(){
  const n = 512, [cv, g] = hcv(n, n);
  g.fillStyle = "#808080"; g.fillRect(0, 0, n, n);
  g.lineWidth = 1.6;
  for(let i = 0; i < n; i += 4){
    g.strokeStyle = "rgba(255,255,255,.55)"; g.beginPath(); g.moveTo(i, 0); g.lineTo(i, n); g.stroke();
    g.strokeStyle = "rgba(0,0,0,.42)";       g.beginPath(); g.moveTo(i + 2, 0); g.lineTo(i + 2, n); g.stroke();
  }
  for(let i = 0; i < n; i += 4){
    g.strokeStyle = "rgba(255,255,255,.30)"; g.beginPath(); g.moveTo(0, i); g.lineTo(n, i); g.stroke();
    g.strokeStyle = "rgba(0,0,0,.24)";       g.beginPath(); g.moveTo(0, i + 2); g.lineTo(n, i + 2); g.stroke();
  }
  return cv;
}
/* 絨毛：一根一根短毛、方向大致一致——絨布的高光會沿著毛拉成一道，不是一個點 */
function napHeight(){
  const n = 512, [cv, g] = hcv(n, n), rnd = mulberry32(77);
  g.fillStyle = "#808080"; g.fillRect(0, 0, n, n);
  g.lineWidth = 1;
  for(let i = 0; i < 26000; i++){
    const x = rnd() * n, y = rnd() * n, a = (rnd() - .5) * .5, L = 3 + rnd() * 5;
    g.strokeStyle = rnd() > .5 ? "rgba(255,255,255,.16)" : "rgba(0,0,0,.16)";
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.sin(a) * L, y + Math.cos(a) * L); g.stroke();
  }
  return cv;
}
/* 胡桃木的導管孔：一顆一顆細長的凹孔，順著年輪方向 */
function poreHeight(){
  const w = 1024, h = 256, [cv, g] = hcv(w, h), rnd = mulberry32(91);
  g.fillStyle = "#808080"; g.fillRect(0, 0, w, h);
  g.fillStyle = "rgba(0,0,0,.34)";
  for(let i = 0; i < 5200; i++){
    const x = rnd() * w, y = rnd() * h, L = 2 + rnd() * 9;
    g.beginPath(); g.ellipse(x, y, L, .8, 0, 0, 7); g.fill();
  }
  return cv;
}
/* 牌的側邊：一疊牌的側面是一層一層的紙緣，不是一片象牙白 */
function edgeStripes(){
  const w = 8, h = 256, [cv, g] = hcv(w, h);
  for(let y = 0; y < h; y++){
    const k = y % 4;
    g.fillStyle = k === 0 ? "#d8d8d8" : k === 2 ? "#6a6a6a" : "#9a9a9a";
    g.fillRect(0, y, w, 1);
  }
  return cv;
}

const TABLE_H = 2.3;      /* 桌面到地板的高度（牌寬單位） */

const ROOM_RX = 14, ROOM_ZB = -13, ROOM_ZF = 14, ROOM_CEIL = 8.7;
const R_CHAIR = 6.7;                 /* 椅子中心離桌心多遠：椅面前緣剛好探到桌沿外 */
function buildRoom(r, scene){
  const FLOOR_Y = -TABLE_H, CEIL_Y = ROOM_CEIL, RX = ROOM_RX, ZB = ROOM_ZB, ZF = ROOM_ZF;
  const MAXA = r.capabilities.getMaxAnisotropy();

  /* ---- 畫布貼圖 ---- */
  function cv2d(w, h){ const c = document.createElement("canvas"); c.width = w; c.height = h; return [c, c.getContext("2d")]; }
  function ctex(c, o){
    const t = new THREE.CanvasTexture(c);
    if(!o || !o.linear) t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = MAXA;
    if(o && o.repeat){ t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(o.repeat[0], o.repeat[1]); }
    return t;
  }
  const hex = (a, b, c) => "rgb(" + (a|0) + "," + (b|0) + "," + (c|0) + ")";
  /* 一塊有年輪走向的木板：u 沿板長、v 橫過板寬。a 深色、b 淺色 */
  function woodCanvas(a, b, W, H, seed, streak){
    const [c, g] = cv2d(W, H), im = g.createImageData(W, H), d = im.data;
    const low = sampler(noiseField(256, 4, 3, seed), 256), hi = sampler(noiseField(256, 32, 3, seed + 1), 256);
    for(let y = 0; y < H; y++) for(let x = 0; x < W; x++){
      const u = x / W, v = y / H;
      const wob = (low(u * 2, v * .5) - .5) * 2.2;
      const ring = .5 + .5 * Math.sin((v * streak + wob + (hi(u * 3, v) - .5) * .4) * Math.PI * 2);
      const k = Math.pow(ring, 1.4) * .62 + hi(u * 12, v * 3) * .38;
      const i = (y * W + x) * 4;
      d[i] = a[0] + (b[0] - a[0]) * k; d[i+1] = a[1] + (b[1] - a[1]) * k; d[i+2] = a[2] + (b[2] - a[2]) * k; d[i+3] = 255;
    }
    g.putImageData(im, 0, 0);
    return c;
  }
  const WOOD = {walnut:{a:[0x3a,0x24,0x16], b:[0x6c,0x48,0x2f]}, dark:{a:[0x2a,0x18,0x0e], b:[0x55,0x36,0x22]}};
  const woodMats = {};
  function woodMat(kind, rep){
    const key = kind + (rep || "");
    if(woodMats[key]) return woodMats[key];
    const w = WOOD[kind], t = ctex(woodCanvas(w.a, w.b, 1024, 256, kind === "walnut" ? 21 : 61, 7), {repeat:rep || [1, 1]});
    return woodMats[key] = new THREE.MeshPhysicalMaterial({map:t, roughness:.55, metalness:0, bumpMap:t, bumpScale:.0015, clearcoat:.25, clearcoatRoughness:.4});
  }
  /* 寬板地板：一排一排錯開的長板，每塊深淺不一 */
  function plankFloor(w, PH){
    const Nn = 1024, [c, g] = cv2d(Nn, Nn), rnd = mulberry32(9);
    g.fillStyle = hex(w.a[0] * .5, w.a[1] * .5, w.a[2] * .5); g.fillRect(0, 0, Nn, Nn);
    const plank = woodCanvas(w.a, w.b, 1024, 64, 45, 4);
    const rows = Math.round(Nn / PH);
    for(let rw = 0; rw < rows; rw++){
      const off = (rw % 3) * 340 + rnd() * 120;
      for(let x = -Nn + (off % 600); x < Nn; x += 600){
        const sh = .84 + rnd() * .32;
        g.globalAlpha = 1; g.drawImage(plank, 0, 0, 1024, 64, x, rw * PH + 1, 596, PH - 2);
        g.globalAlpha = Math.max(0, 1 - sh); g.fillStyle = "#000"; g.fillRect(x, rw * PH + 1, 596, PH - 2);
        g.globalAlpha = Math.max(0, sh - 1) * .5; g.fillStyle = "#fff"; g.fillRect(x, rw * PH + 1, 596, PH - 2);
      }
    }
    g.globalAlpha = 1;
    return c;
  }
  /* 織紋：一層細細的經緯線壓在圖案上，再用 soft-light 疊一層染色不均，毯子才不像印出來的 */
  function weaveOver(g, W, H, k){
    g.save();
    for(let y = 0; y < H; y += 3){ g.fillStyle = (y % 6 === 0) ? "rgba(0,0,0," + k + ")" : "rgba(255,255,255," + (k * .55) + ")"; g.fillRect(0, y, W, 1.5); }
    for(let x = 0; x < W; x += 3){ g.fillStyle = (x % 6 === 0) ? "rgba(0,0,0," + (k * .6) + ")" : "rgba(255,255,255," + (k * .35) + ")"; g.fillRect(x, 0, 1.2, H); }
    const f = noiseField(128, 6, 3, 77), [nc, ng] = cv2d(128, 128), im = ng.createImageData(128, 128);
    for(let i = 0; i < f.length; i++){ const v = 128 + (f[i] - .5) * 90; im.data[i*4] = im.data[i*4+1] = im.data[i*4+2] = v; im.data[i*4+3] = 255; }
    ng.putImageData(im, 0, 0);
    g.globalCompositeOperation = "soft-light"; g.globalAlpha = .9;
    g.fillStyle = g.createPattern(nc, "repeat");
    g.save(); g.scale(4, 4); g.fillRect(0, 0, W / 4, H / 4); g.restore();
    g.restore();
  }
  function weaveBump(W, H){
    const [c, g] = cv2d(W, H);
    g.fillStyle = "#808080"; g.fillRect(0, 0, W, H);
    for(let y = 0; y < H; y += 3){ g.fillStyle = (y % 6 === 0) ? "#5a5a5a" : "#a0a0a0"; g.fillRect(0, y, W, 1.5); }
    for(let x = 0; x < W; x += 3){ g.fillStyle = (x % 6 === 0) ? "#666" : "#999"; g.fillRect(x, 0, 1.2, H); }
    const t = ctex(c, {linear:true}); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(2, 2); return t;
  }
  /* 毯子兩端的流蘇：畫在透明畫布邊上 */
  function fringe(g, W, H, pad, col){
    g.strokeStyle = col; g.lineWidth = 2.2; g.lineCap = "round";
    for(let y = pad + 4; y < H - pad; y += 7){
      const j = Math.sin(y * .37) * 5;
      g.beginPath(); g.moveTo(pad, y); g.lineTo(6 + j, y + Math.sin(y) * 3); g.stroke();
      g.beginPath(); g.moveTo(W - pad, y); g.lineTo(W - 6 - j, y + Math.cos(y) * 3); g.stroke();
    }
  }
  /* 波斯團花：茜紅底、靛藍團花與角花、象牙細紋邊。畫在 2048×1536 的座標上，實際畫布縮四分之三 */
  function persianRug(){
    const W = 2048, H = 1536, P = 46, K = .75, [c, g] = cv2d(W * K, H * K);
    g.scale(K, K);
    const madder = "#7a2e26", indigo = "#24304d", ivory = "#d9cbb0", gold = "#b58a3c", deep = "#4d1c18";
    fringe(g, W, H, P, ivory);
    g.fillStyle = ivory; g.fillRect(P, P, W - 2*P, H - 2*P);
    g.fillStyle = indigo; g.fillRect(P + 30, P + 30, W - 2*P - 60, H - 2*P - 60);
    const flower = (x, y, rd) => { g.fillStyle = ivory; for(let k = 0; k < 8; k++){ const a = k / 8 * Math.PI * 2; g.beginPath(); g.arc(x + Math.cos(a) * rd * .6, y + Math.sin(a) * rd * .6, rd * .42, 0, Math.PI * 2); g.fill(); } g.fillStyle = gold; g.beginPath(); g.arc(x, y, rd * .3, 0, Math.PI * 2); g.fill(); };
    for(let x = P + 110; x < W - P - 60; x += 160){ flower(x, P + 105, 34); flower(x, H - P - 105, 34); }
    for(let y = P + 265; y < H - P - 200; y += 160){ flower(P + 105, y, 34); flower(W - P - 105, y, 34); }
    g.fillStyle = ivory; g.fillRect(P + 180, P + 180, W - 2*P - 360, H - 2*P - 360);
    g.fillStyle = madder; g.fillRect(P + 200, P + 200, W - 2*P - 400, H - 2*P - 400);
    const corner = (x, y, sx, sy) => {
      const lobe = (n, col) => { g.fillStyle = col; g.beginPath(); g.moveTo(x, y); g.lineTo(x + sx * n, y); g.quadraticCurveTo(x + sx * n * .62, y + sy * n * .29, x + sx * n * .48, y + sy * n * .48); g.quadraticCurveTo(x + sx * n * .29, y + sy * n * .62, x, y + sy * n); g.closePath(); g.fill(); };
      lobe(420, indigo); lobe(330, ivory); lobe(280, indigo);
    };
    corner(P + 200, P + 200, 1, 1); corner(W - P - 200, P + 200, -1, 1); corner(P + 200, H - P - 200, 1, -1); corner(W - P - 200, H - P - 200, -1, -1);
    const cx = W / 2, cy = H / 2;
    const lobed = (rd, n, col) => { g.fillStyle = col; g.beginPath(); for(let k = 0; k <= n * 2; k++){ const a = k / (n * 2) * Math.PI * 2, rr = rd * (k % 2 ? .86 : 1); g.lineTo(cx + Math.cos(a) * rr * 1.25, cy + Math.sin(a) * rr); } g.closePath(); g.fill(); };
    lobed(400, 12, ivory); lobed(372, 12, indigo); lobed(300, 10, ivory); lobed(272, 10, madder); lobed(190, 8, indigo); lobed(160, 8, gold); lobed(96, 8, deep); lobed(60, 6, ivory);
    g.fillStyle = indigo;
    for(const s of [-1, 1]){ g.beginPath(); g.moveTo(cx, cy + s * 560); g.lineTo(cx + 70, cy + s * 430); g.lineTo(cx - 70, cy + s * 430); g.closePath(); g.fill(); }
    g.fillStyle = "rgba(217,203,176,.55)";
    for(let y = P + 330; y < H - P - 300; y += 110) for(let x = P + 330; x < W - P - 300; x += 110){
      if(Math.hypot(x - cx, (y - cy) * 1.25) < 520) continue;
      g.beginPath(); g.arc(x, y, 6, 0, Math.PI * 2); g.fill(); g.fillRect(x - 16, y - 1.5, 32, 3); g.fillRect(x - 1.5, y - 16, 3, 32);
    }
    weaveOver(g, W, H, .14);
    return c;
  }
  /* 書脊：淺灰底、兩道更淺的橫帶，乘上每本書自己的顏色就是燙金書名的位置 */
  function spineTex(){
    const [c, g] = cv2d(64, 128);
    g.fillStyle = "#d4d4d4"; g.fillRect(0, 0, 64, 128);
    g.fillStyle = "#f6f6f6"; g.fillRect(6, 14, 52, 4); g.fillRect(6, 24, 52, 2); g.fillRect(6, 100, 52, 3);
    g.fillStyle = "#bdbdbd"; g.fillRect(0, 0, 3, 128); g.fillRect(61, 0, 3, 128);
    return ctex(c);
  }
  /* 護牆板：一格 6 × 11 個世界單位，下方矮板、腰線、上方高板、踢腳 */
  function panelCanvas(){
    const W = 768, H = 1408, [c, g] = cv2d(W, H), w = WOOD.dark;
    const base = woodCanvas(w.a, w.b, 256, 1408, 63, 9);
    g.save(); g.translate(W, 0); g.rotate(Math.PI / 2); g.drawImage(base, 0, 0, 256, 1408, 0, 0, 1408, W); g.restore();   /* 直紋 */
    const u = W / 6;
    const panel = (x, y, pw, ph) => {
      g.fillStyle = "rgba(0,0,0,.28)"; g.fillRect(x, y, pw, ph);
      g.fillStyle = "rgba(255,225,190,.10)"; g.fillRect(x + 10, y + 10, pw - 20, ph - 20);
      g.fillStyle = "rgba(255,240,210,.22)"; g.fillRect(x + 10, y + 10, pw - 20, 3); g.fillRect(x + 10, y + 10, 3, ph - 20);
      g.fillStyle = "rgba(0,0,0,.45)"; g.fillRect(x + 10, y + ph - 13, pw - 20, 3); g.fillRect(x + pw - 13, y + 10, 3, ph - 20);
      g.fillStyle = "rgba(255,225,190,.06)"; g.fillRect(x + 26, y + 26, pw - 52, ph - 52);
    };
    const rail = (y, h) => { g.fillStyle = "rgba(255,230,200,.16)"; g.fillRect(0, y, W, h); g.fillStyle = "rgba(0,0,0,.4)"; g.fillRect(0, y + h - 4, W, 4); g.fillStyle = "rgba(255,240,215,.3)"; g.fillRect(0, y, W, 3); };
    for(const k of [0, 1]){ panel(k * W / 2 + .35 * u, .9 * u, W / 2 - .7 * u, 6.4 * u); panel(k * W / 2 + .35 * u, 8.3 * u, W / 2 - .7 * u, 2.1 * u); }
    rail(7.6 * u, .4 * u); rail(.2 * u, .3 * u); rail(10.6 * u, .4 * u);
    return c;
  }
  /* 掛畫：暗色風景一片 */
  function paintingCanvas(seed){
    const W = 512, H = 384, [c, g] = cv2d(W, H);
    const gr = g.createLinearGradient(0, 0, 0, H);
    gr.addColorStop(0, "#3b3f57"); gr.addColorStop(.6, "#8a7a6a"); gr.addColorStop(1, "#23201c");
    g.fillStyle = gr; g.fillRect(0, 0, W, H);
    const f = sampler(noiseField(128, 3, 3, seed), 128);
    g.fillStyle = "#1c1a18"; g.beginPath(); g.moveTo(0, H);
    for(let x = 0; x <= W; x += 6) g.lineTo(x, H * .62 + (f(x / W, .5) - .5) * 160);
    g.lineTo(W, H); g.closePath(); g.fill();
    g.fillStyle = "rgba(255,230,180,.25)"; g.beginPath(); g.arc(W * .68, H * .3, 26, 0, Math.PI * 2); g.fill();
    return c;
  }
  function flameTex(){
    const W = 128, H = 192, [c, g] = cv2d(W, H);
    g.beginPath(); g.moveTo(64, 4); g.bezierCurveTo(120, 80, 122, 150, 64, 186); g.bezierCurveTo(6, 150, 8, 80, 64, 4); g.closePath(); g.clip();
    const gr = g.createRadialGradient(64, 140, 4, 64, 120, 110);
    gr.addColorStop(0, "rgba(255,246,200,1)"); gr.addColorStop(.3, "rgba(255,170,60,.95)"); gr.addColorStop(.62, "rgba(220,80,20,.5)"); gr.addColorStop(1, "rgba(120,20,0,0)");
    g.fillStyle = gr; g.fillRect(0, 0, W, H);
    return ctex(c);
  }

  /* ---- 幾何零件 ---- */
  function box(w, h, d, mat, x, y, z){
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    if(x !== undefined) m.position.set(x, y, z);
    m.castShadow = m.receiveShadow = true; return m;
  }
  /* 圓角盒：圓角矩形往 z 擠出、邊緣倒圓。沒載 addons，所以不用 RoundedBoxGeometry */
  const rboxGeo = new Map();
  function rbox(w, h, d, rad, mat, x, y, z){
    const key = [w, h, d, rad].join(",");
    let geo = rboxGeo.get(key);
    if(!geo){
      const R = Math.min(rad, w / 2 - .01, h / 2 - .01, d / 2 - .01), cr = Math.max(.01, Math.min(R, (w - 2 * R) / 2, (h - 2 * R) / 2));
      const sw = w - 2 * R, sh = h - 2 * R, s = new THREE.Shape();
      s.moveTo(-sw/2 + cr, -sh/2); s.lineTo(sw/2 - cr, -sh/2); s.quadraticCurveTo(sw/2, -sh/2, sw/2, -sh/2 + cr);
      s.lineTo(sw/2, sh/2 - cr); s.quadraticCurveTo(sw/2, sh/2, sw/2 - cr, sh/2); s.lineTo(-sw/2 + cr, sh/2);
      s.quadraticCurveTo(-sw/2, sh/2, -sw/2, sh/2 - cr); s.lineTo(-sw/2, -sh/2 + cr); s.quadraticCurveTo(-sw/2, -sh/2, -sw/2 + cr, -sh/2);
      geo = new THREE.ExtrudeGeometry(s, {depth:d - 2 * R, bevelEnabled:true, bevelThickness:R, bevelSize:R, bevelSegments:3, curveSegments:5});
      geo.center();
      rboxGeo.set(key, geo);
    }
    const m = new THREE.Mesh(geo, mat);
    if(x !== undefined) m.position.set(x, y, z);
    m.castShadow = m.receiveShadow = true; return m;
  }
  function cyl(rt, rb, h, mat, x, y, z, seg){
    const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg || 24), mat);
    if(x !== undefined) m.position.set(x, y, z);
    m.castShadow = m.receiveShadow = true; return m;
  }
  const BRASS = new THREE.MeshStandardMaterial({color:0xC9A552, metalness:.85, roughness:.32});
  const BRASS_DARK = new THREE.MeshStandardMaterial({color:0x6b5230, metalness:.8, roughness:.4});
  const STONE = new THREE.MeshStandardMaterial({color:0xb2a189, roughness:.9});
  /* 墨綠絲絨：sheen 給布在側光下那層淡淡的回光 */
  /* 墨綠絲絨：sheen 給布在側光下那層淡淡的回光，法線圖給毛——
     沒有毛的話那層回光是一整片，看起來像塑膠皮 */
  const velvet = heightToNormal(napHeight(), 1.4); velvet.repeat.set(4, 4);
  const uphMat = col => new THREE.MeshPhysicalMaterial({color:col, roughness:.82, metalness:0,
    sheen:.75, sheenRoughness:.55, sheenColor:new THREE.Color(0x6f9c82),
    normalMap:velvet, normalScale:new THREE.Vector2(.45, .45)});
  const MOSS = uphMat(0x17332a);
  const SHADE = () => new THREE.MeshStandardMaterial({color:0xe8d7b5, emissive:0xffc98a, emissiveIntensity:1.2, side:THREE.DoubleSide, roughness:.9});

  /* 書：整間房的書收進一個 InstancedMesh，一次畫完。每本書一個矩陣、一個顏色 */
  const PALETTE = ["#5a221c","#6b2a24","#1f3a30","#172e25","#22293f","#2c3550","#8e6a2b","#23201d","#2e2622","#3b302a","#4b2d3c","#6a4b3a","#7a5a3a","#7a2e26","#b0813a"];
  const books = {mats:[], cols:[], rnd:mulberry32(303)};
  function shade(hexCol, rnd){ const c = new THREE.Color(hexCol); c.offsetHSL(0, 0, (rnd() - .5) * .08); return c; }
  /* 書櫃：兩側板、背板、頂底板、層板，層板上塞滿書（偶爾一疊橫放、偶爾留一口氣） */
  function bookcase(o){
    const g = new THREE.Group();
    const w = o.w, h = o.h, d = o.d || 1.15, n = o.shelves || 6, T = .1, mat = o.mat;
    g.add(box(.12, h, d, mat, -w/2 + .06, h/2, 0), box(.12, h, d, mat, w/2 - .06, h/2, 0));
    g.add(box(w, h, .06, mat, 0, h/2, -d/2 + .03));
    g.add(box(w, T, d, mat, 0, h - T/2, 0));
    g.add(box(w, .35, d, mat, 0, .175, 0));
    const y0 = .35, ch = (h - y0 - T) / n;
    for(let k = 0; k < n; k++) g.add(box(w - .24, T, d - .04, mat, 0, y0 + k * ch + T/2, 0));
    g.position.set(o.x, o.y, o.z); g.rotation.y = o.ry || 0; g.updateMatrixWorld(true);
    const rnd = books.rnd, m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), e = new THREE.Euler();
    const put = (col) => { m.compose(p, q, s).premultiply(g.matrixWorld); books.mats.push(m.clone()); books.cols.push(col); };
    for(let k = 0; k < n; k++){
      const base = y0 + k * ch + T, hmax = ch * .92;
      let x = -w/2 + .12 + .06 + rnd() * .15;
      const fill = (o.fill || .92) - (k === n - 1 ? .25 * rnd() : 0);
      const xEnd = -w/2 + .12 + (w - .24) * fill;
      while(x < xEnd){
        const rr = rnd();
        if(rr < .07){ x += .25 + rnd() * .7; continue; }
        if(rr < .16){
          const cnt = 2 + Math.floor(rnd() * 3), bl = .62 + rnd() * .25, bd = .78 + rnd() * .12; let yy = base;
          for(let i = 0; i < cnt; i++){
            const th = .12 + rnd() * .1;
            p.set(x + bl/2, yy + th/2, (rnd() - .5) * .08); s.set(bl, th, bd * .8); e.set(0, (rnd() - .5) * .16, 0); q.setFromEuler(e);
            put(shade(PALETTE[Math.floor(rnd() * PALETTE.length)], rnd)); yy += th;
          }
          x += bl + .06; continue;
        }
        const th = .13 + rnd() * .19, bh = hmax * (.66 + rnd() * .34), bd = d * (.6 + rnd() * .18);
        const lean = (rr > .92 && x > -w/2 + .6) ? (rnd() - .5) * .2 : 0;
        /* 書要靠層板「前緣」，不是靠背板：人把書推出來看得到書名，少數幾本才被推回去。
           原本一律靠背板，深淺不一都藏在看不到的那一面，整面牆就像一張貼圖 */
        p.set(x + th/2 + Math.abs(lean) * bh * .5, base + bh/2, d/2 - .07 - bd/2 - rnd() * .15);
        s.set(th, bh, bd); e.set(0, 0, lean); q.setFromEuler(e);
        put(shade(PALETTE[Math.floor(rnd() * PALETTE.length)], rnd));
        x += th + .012 + Math.abs(lean) * .6;
      }
    }
    return g;
  }
  function buildBooks(){
    const n = books.mats.length;
    const im = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({map:spineTex(), roughness:.78, metalness:0}), n);
    for(let i = 0; i < n; i++){ im.setMatrixAt(i, books.mats[i]); im.setColorAt(i, books.cols[i]); }
    im.instanceMatrix.needsUpdate = true; if(im.instanceColor) im.instanceColor.needsUpdate = true;
    im.castShadow = im.receiveShadow = true;
    return im;
  }
  /* 墨綠軟包椅：圓角坐墊、微微後仰的靰背、兩側扶手，底下一圈深木座與短腳，靰背上兩對釘扣。
     椅子的正面朝 +z；擺到座位上再轉向桌心 */
  const chairWood = woodMat("dark");
  const btnMat = new THREE.MeshStandardMaterial({color:0x162c23, roughness:.9});
  /* 滾邊（家具上叫 welt／piping）：沿著圓角矩形繞一圈的細管，縫在兩片布的接縫上。
     少了它，軟包就只是一塊圓角的方磚——這是「椅子」與「綠色積木」差最多的一處 */
  function rrPts(w, h, rad){
    const pts = [], seg = 6;
    for(const [cx, cy, a0] of [[w/2 - rad, h/2 - rad, 0], [-w/2 + rad, h/2 - rad, Math.PI/2],
                               [-w/2 + rad, -h/2 + rad, Math.PI], [w/2 - rad, -h/2 + rad, -Math.PI/2]])
      for(let k = 0; k <= seg; k++){ const a = a0 + k / seg * Math.PI/2; pts.push(new THREE.Vector3(cx + Math.cos(a) * rad, 0, cy + Math.sin(a) * rad)); }
    return pts;
  }
  function welt(w, h, rad, mat){
    const m = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(rrPts(w, h, rad), true), 96, .028, 8, true), mat);
    m.castShadow = m.receiveShadow = true; return m;
  }
  /* 尺寸完全照原本那張（腳 .42、座框 y .67、坐墊 y 1.16、椅背 y 1.98 後仰 .13、扶手 x ±.99 y 1.36），
     只是每一塊都補上真家具會有的東西：收分的腳＋銅腳套、前裙板、鼓起來的坐墊、
     滾邊、沉進去的釘扣、木扶手蓋、椅背頂上的冠條。 */
  let chairN = 0;
  function chair(){
    const outer = new THREE.Group(), g = new THREE.Group(), legs = .42;
    const rnd = mulberry32(3 + chairN++ * 17);
    /* 腳：上粗下細。原本是等徑圓柱——那是桌腳的做法，不是椅腳 */
    for(const sx of [-1, 1]) for(const sz of [-1, 1]){
      g.add(cyl(.095, .056, legs, chairWood, sx * .82, legs/2, sz * .75, 16));
      g.add(cyl(.060, .056, .055, BRASS, sx * .82, .028, sz * .75, 16));
    }
    g.add(rbox(1.80, .50, 1.76, .06, chairWood, 0, legs + .25, 0));
    g.add(rbox(1.66, .30, .09, .035, chairWood, 0, legs + .25, .90));        /* 前裙板 */
    /* 坐墊：原本是一塊圓角盒。真的軟包中間會鼓起來，外圈一道滾邊把布收住 */
    g.add(rbox(2.00, .52, 1.96, .17, MOSS, 0, legs + .74, .02));
    const dome = new THREE.Mesh(new THREE.SphereGeometry(1.0, 36, 18), MOSS);
    dome.scale.set(.99, .11, .97); dome.position.set(0, legs + .74 + .15, .02);
    dome.castShadow = dome.receiveShadow = true; g.add(dome);
    const cw = welt(2.01, 1.97, .19, MOSS); cw.position.y = legs + .74; g.add(cw);
    /* 椅背：滾邊在輪廓那一圈（不是貼在正面，貼正面會從扶手上方穿出來像一根鐵絲）；
       六顆釘扣各自把布拉出一個凹 */
    const back = new THREE.Group();
    back.position.set(0, legs + 1.56, -.86); back.rotation.x = -.13;
    back.add(rbox(2.00, 1.80, .46, .17, MOSS, 0, 0, 0));
    const bw = welt(2.00, 1.80, .19, MOSS); bw.rotation.x = Math.PI/2; bw.position.z = .14; back.add(bw);
    for(const sx of [-.52, 0, .52]) for(const yy of [-.02, .58]){
      const bulge = new THREE.Mesh(new THREE.SphereGeometry(.15, 18, 12), MOSS);
      bulge.scale.set(1, 1, .30); bulge.position.set(sx, yy, .14);
      bulge.castShadow = bulge.receiveShadow = true; back.add(bulge);
      const b = cyl(.050, .058, .04, btnMat, sx, yy, .215, 14);
      b.rotation.x = Math.PI/2; back.add(b);
    }
    back.add(rbox(2.06, .18, .52, .08, chairWood, 0, .97, 0));               /* 冠條 */
    g.add(back);
    /* 扶手：軟包＋木蓋。原本只有軟包，所以看起來像兩塊綠磚 */
    for(const sx of [-1, 1]){
      g.add(rbox(.40, .70, 1.86, .13, MOSS, sx * .99, legs + .94, -.06));
      g.add(rbox(.44, .10, 1.92, .05, chairWood, sx * .99, legs + 1.315, -.06));
    }
    /* 四張椅子角度一模一樣，一眼就知道是複製出來的。外層負責「歪一點」，
       擺位（placeChairs 轉向桌心）動的是 outer，所以兩件事不會互相蓋掉 */
    g.rotation.y = (rnd() - .5) * .13;
    g.position.x = (rnd() - .5) * .10;
    outer.add(g);
    return outer;
  }
  /* 壁燈：銅座、短桿、亮著的布罩，裡面一顆點光 */
  function sconce(){
    const g = new THREE.Group();
    g.add(box(.16, .5, .08, BRASS_DARK, 0, 0, .04), cyl(.03, .03, .5, BRASS, 0, .25, .3, 8));
    const sh = new THREE.Mesh(new THREE.ConeGeometry(.36, .42, 24, 1, true), SHADE()); sh.position.set(0, .6, .3); g.add(sh);
    const l = new THREE.PointLight(0xffc78a, 4.5, 9, 2); l.position.set(0, .5, .45); g.add(l);
    return g;
  }
  function floorLamp(){
    const g = new THREE.Group();
    g.add(cyl(.5, .55, .08, BRASS_DARK, 0, .04, 0, 32), cyl(.04, .04, 5.6, BRASS, 0, 2.85, 0, 12));
    const sh = new THREE.Mesh(new THREE.CylinderGeometry(.85, 1.0, 1.1, 40, 1, true), SHADE()); sh.material.emissiveIntensity = .8; sh.position.y = 5.75; g.add(sh);
    const l = new THREE.PointLight(0xffc78a, 6, 12, 2); l.position.y = 5.5; g.add(l);
    return g;
  }
  function picture(w, h, seed, frameMat){
    const g = new THREE.Group();
    g.add(box(w + .3, h + .3, .12, frameMat, 0, 0, 0));
    const p = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({map:ctex(paintingCanvas(seed)), roughness:.7}));
    p.position.z = .065; g.add(p);
    return g;
  }
  /* 吊燈：桌子上方一盞寬罩——遊戲那盞頂燈的形體。鏡頭看不到它，翻王牌時燈亮一下牆上會有它的影子 */
  function pendant(){
    const g = new THREE.Group();
    const out = new THREE.Mesh(new THREE.ConeGeometry(1.9, 1.25, 48, 1, true), new THREE.MeshStandardMaterial({color:0x2c231a, metalness:.55, roughness:.45}));
    const inn = new THREE.Mesh(new THREE.ConeGeometry(1.86, 1.22, 48, 1, true), new THREE.MeshStandardMaterial({color:0xffe6c4, emissive:0xffd9a8, emissiveIntensity:1.6, side:THREE.BackSide}));
    out.position.y = inn.position.y = 6.75; g.add(out, inn);
    g.add(cyl(.09, .09, .6, BRASS_DARK, 0, 7.6, 0, 16), cyl(.025, .025, CEIL_Y - 7.9, BRASS_DARK, 0, (CEIL_Y + 7.9)/2, 0, 8));
    g.position.set(-.3, 0, 1.0);
    return g;
  }
  /* 壁爐：石砌門框與爐膛、爐台、柴與火。火是三片相加混色的火焰貼圖，tick() 讓它一直呼吸 */
  function fireplace(){
    const g = new THREE.Group(), D = .95, OW = 3.8, OH = 3.1;
    g.add(box(.9, OH + .7, D, STONE, -OW/2 - .45, (OH + .7)/2, 0), box(.9, OH + .7, D, STONE, OW/2 + .45, (OH + .7)/2, 0));
    g.add(box(OW + 1.8, .75, D, STONE, 0, OH + .7 + .375, 0));
    g.add(box(OW + 2.4, .18, D + .3, woodMat("dark"), 0, OH + 1.45 + .09, .12));
    g.add(box(OW + 2.4, .5, D + .2, STONE, 0, -.23, .1));
    const inner = new THREE.MeshStandardMaterial({color:0x17110e, roughness:1});
    g.add(box(OW, OH, .1, inner, 0, OH/2, -D/2 + .05), box(OW, .1, D, inner, 0, .05, 0));
    const logMat = new THREE.MeshStandardMaterial({color:0x3a2416, roughness:.95});
    const l1 = cyl(.19, .19, 2.4, logMat, 0, .3, -.15, 12); l1.rotation.z = Math.PI/2; g.add(l1);
    const l2 = cyl(.17, .17, 2.2, logMat, .2, .62, -.05, 12); l2.rotation.z = Math.PI/2 + .12; l2.rotation.y = .25; g.add(l2);
    const ember = new THREE.Mesh(new THREE.PlaneGeometry(2.2, .5), new THREE.MeshBasicMaterial({color:new THREE.Color(0xff5a1a).multiplyScalar(2.5), transparent:true, opacity:.9, blending:THREE.AdditiveBlending, depthWrite:false}));
    ember.rotation.x = -Math.PI/2; ember.position.set(0, .12, -.1); g.add(ember);
    const FT = flameTex(), flames = [];
    for(let i = 0; i < 3; i++){
      const f = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 1.65), new THREE.MeshBasicMaterial({map:FT, transparent:true, blending:THREE.AdditiveBlending, depthWrite:false, side:THREE.DoubleSide}));
      f.position.set((i - 1) * .55, .95, (i - 1) * .12); f.rotation.y = (i - 1) * .35; g.add(f); flames.push(f);
    }
    /* 火光要照得到桌邊：距離 26、強度 110（decay 2 之下到桌心約剩 0.6） */
    const light = new THREE.PointLight(0xff8c3a, 110, 26, 2); light.position.set(0, 1.5, 1.4); g.add(light);
    g.userData.tick = function(t){
      const s = t / 1000;
      light.intensity = 110 * (1 + .16 * Math.sin(s * 9.1) + .10 * Math.sin(s * 23.7 + 1) + .06 * Math.sin(s * 41.3));
      flames.forEach((f, i) => { f.scale.y = 1 + .14 * Math.sin(s * (7 + i * 2.3) + i); f.scale.x = 1 + .08 * Math.sin(s * (11 + i) + i * 2); f.material.opacity = .78 + .2 * Math.sin(s * (13 + i * 3) + i); });
      ember.material.opacity = .75 + .2 * Math.sin(s * 5.3);
    };
    return g;
  }

  /* ---- 拼房間 ---- */
  const g = new THREE.Group();
  const dark = woodMat("dark", [2, 1]);
  const planks = ctex(plankFloor(WOOD.dark, 128), {repeat:[2 * RX / 11, (ZF - ZB) / 11]});
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(2 * RX, ZF - ZB),
    new THREE.MeshPhysicalMaterial({map:planks, roughness:.62, metalness:0, bumpMap:planks, bumpScale:.002, clearcoat:.12, clearcoatRoughness:.5}));
  floor.rotation.x = -Math.PI/2; floor.position.set(0, FLOOR_Y, (ZF + ZB)/2); floor.receiveShadow = true; g.add(floor);
  const H = CEIL_Y - FLOOR_Y, ym = (CEIL_Y + FLOOR_Y)/2, zc = (ZF + ZB)/2;
  const panelT = ctex(panelCanvas(), {repeat:[2 * RX / 6, 1]});
  const panelMat = new THREE.MeshPhysicalMaterial({map:panelT, roughness:.5, metalness:0, bumpMap:panelT, bumpScale:.01, clearcoat:.2, clearcoatRoughness:.5});
  const panelSideT = panelT.clone(); panelSideT.repeat.set((ZF - ZB) / 6, 1); panelSideT.needsUpdate = true;
  const panelSide = panelMat.clone(); panelSide.map = panelSideT; panelSide.bumpMap = panelSideT;
  const wall = (w, mat) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, H), mat); m.receiveShadow = true; return m; };
  const back = wall(2 * RX, panelMat); back.position.set(0, ym, ZB); g.add(back);
  const front = wall(2 * RX, panelMat); front.position.set(0, ym, ZF); front.rotation.y = Math.PI; g.add(front);
  const left = wall(ZF - ZB, panelSide); left.position.set(-RX, ym, zc); left.rotation.y = Math.PI/2; g.add(left);
  const right = wall(ZF - ZB, panelSide); right.position.set(RX, ym, zc); right.rotation.y = -Math.PI/2; g.add(right);
  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(2 * RX, ZF - ZB), new THREE.MeshStandardMaterial({color:0x8f7d64, roughness:1}));
  ceil.rotation.x = Math.PI/2; ceil.position.set(0, CEIL_Y, zc); g.add(ceil);
  g.add(box(2 * RX, .5, .08, dark, 0, FLOOR_Y + .25, ZB + .04), box(.08, .5, ZF - ZB, dark, -RX + .04, FLOOR_Y + .25, zc), box(.08, .5, ZF - ZB, dark, RX - .04, FLOOR_Y + .25, zc), box(2 * RX, .5, .08, dark, 0, FLOOR_Y + .25, ZF - .04));
  /* 地毯 */
  const rug = new THREE.Mesh(new THREE.PlaneGeometry(19, 14.25), new THREE.MeshPhysicalMaterial({map:ctex(persianRug()), transparent:true, roughness:1, metalness:0,
    bumpMap:weaveBump(1024, 768), bumpScale:.012, sheen:.35, sheenRoughness:.8, sheenColor:new THREE.Color(0x3a2a1a)}));
  rug.rotation.x = -Math.PI/2; rug.position.y = FLOOR_Y + .012; rug.receiveShadow = true; g.add(rug);
  /* 對面：嵌牆書櫃、兩盞壁燈 */
  g.add(bookcase({w:20.4, h:8.6, d:1.25, shelves:6, mat:dark, x:0, y:FLOOR_Y, z:ZB + .65, fill:.95}));
  for(const sx of [-1, 1]){ const sc = sconce(); sc.position.set(sx * 11.9, FLOOR_Y + 4.4, ZB + .08); g.add(sc); }
  /* 右手邊：石砌壁爐、爐台上的蠟燭與鐘 */
  const fp = fireplace(); fp.position.set(RX - .5, FLOOR_Y, -2.2); fp.rotation.y = -Math.PI/2; g.add(fp);
  const candleMat = new THREE.MeshStandardMaterial({color:0xefe3c8, roughness:.7});
  for(const dz of [-2.1, -1.7]){
    g.add(cyl(.08, .08, .7, candleMat, RX - .95, FLOOR_Y + 5.3, -2.2 + dz, 10));
    const fl = new THREE.Mesh(new THREE.SphereGeometry(.06, 8, 8), new THREE.MeshBasicMaterial({color:new THREE.Color(0xffc060).multiplyScalar(6)})); fl.position.set(RX - .95, FLOOR_Y + 5.75, -2.2 + dz); g.add(fl);
  }
  const cl = new THREE.PointLight(0xffc070, 1.2, 5, 2); cl.position.set(RX - 1.2, FLOOR_Y + 5.9, -4.1); g.add(cl);
  g.add(box(.9, 1.1, .35, BRASS_DARK, RX - .95, FLOOR_Y + 5.55, -.3));
  /* 左手邊：窄書櫃、一幅畫、落地燈 */
  g.add(bookcase({w:6.2, h:8.6, d:1.2, shelves:6, mat:dark, x:-RX + .62, y:FLOOR_Y, z:-6.5, ry:Math.PI/2}));
  const pic = picture(5.2, 3.8, 3, woodMat("walnut")); pic.position.set(-RX + .1, FLOOR_Y + 5.4, 2.2); pic.rotation.y = Math.PI/2; g.add(pic);
  const lamp2 = floorLamp(); lamp2.position.set(-RX + 2.6, FLOOR_Y, 6.0); g.add(lamp2);
  g.add(pendant());
  g.add(buildBooks());
  scene.add(g);
  return {g:g, floor:floor, tick:fp.userData.tick, chair:chair, last:0};
}

const DIE_A = .34, DIE_R = .075;        /* 邊長與圓角：賭場骰是尖角，家用骰是圓角，這裡取圓角 */
const PIPS3 = {1:[4], 2:[2,6], 3:[2,4,6], 4:[0,2,6,8], 5:[0,2,4,6,8], 6:[0,3,6,2,5,8]};
function diePaint(v, bump){
  const N = 256, cv = document.createElement("canvas");
  cv.width = cv.height = N;
  const g = cv.getContext("2d");
  if(bump){ g.fillStyle = "#ffffff"; g.fillRect(0, 0, N, N); }
  else{
    /* 象牙胎：中間亮一點、四邊沉一點，再撒一層極細的雜點當紙紋 */
    const bg = g.createRadialGradient(N * .42, N * .38, N * .06, N * .5, N * .5, N * .78);
    bg.addColorStop(0, "#FBF5E4"); bg.addColorStop(.62, "#F0E7D0"); bg.addColorStop(1, "#DFD4B9");
    g.fillStyle = bg; g.fillRect(0, 0, N, N);
    g.globalAlpha = .05;
    for(let i = 0; i < 900; i++){
      g.fillStyle = (i & 1) ? "#8a7f66" : "#ffffff";
      g.fillRect(Math.random() * N, Math.random() * N, 1.2, 1.2);
    }
    g.globalAlpha = 1;
  }
  /* 點位：3×3 格，格心在 .5/2.5/4.5 個格寬處。整組縮到面的 62%，圓角轉過去也不會被壓到 */
  const span = N * .64, o = (N - span) / 2, cell = span / 3, rad = cell * .375;
  for(const i of PIPS3[v]){
    const cx = o + ((i % 3) + .5) * cell, cy = o + (Math.floor(i / 3) + .5) * cell;
    if(bump){
      /* 灰階＝高度。坑底最黑、坑口漸層回到白，bumpMap 讀出來就是一個圓凹 */
      const gr = g.createRadialGradient(cx, cy, 0, cx, cy, rad * 1.18);
      gr.addColorStop(0, "#101010"); gr.addColorStop(.66, "#2a2a2a");
      gr.addColorStop(.9, "#b4b4b4"); gr.addColorStop(1, "#ffffff");
      g.fillStyle = gr; g.beginPath(); g.arc(cx, cy, rad * 1.18, 0, Math.PI * 2); g.fill();
      continue;
    }
    /* 坑口外一圈很淡的暗影，讓點看起來是陷下去的而不是印上去的 */
    const halo = g.createRadialGradient(cx, cy, rad * .9, cx, cy, rad * 1.4);
    halo.addColorStop(0, "rgba(90,78,58,.34)"); halo.addColorStop(1, "rgba(90,78,58,0)");
    g.fillStyle = halo; g.beginPath(); g.arc(cx, cy, rad * 1.4, 0, Math.PI * 2); g.fill();
    /* 坑本身：左上最深、右下被彈回來的光提亮一線 */
    const pit = g.createRadialGradient(cx - rad * .34, cy - rad * .34, rad * .06, cx, cy, rad);
    pit.addColorStop(0, "#171310"); pit.addColorStop(.55, "#221C17"); pit.addColorStop(1, "#3B3129");
    g.fillStyle = pit; g.beginPath(); g.arc(cx, cy, rad, 0, Math.PI * 2); g.fill();
    g.save();
    g.beginPath(); g.arc(cx, cy, rad, 0, Math.PI * 2); g.clip();
    g.strokeStyle = "rgba(255,240,210,.42)"; g.lineWidth = rad * .22;
    g.beginPath(); g.arc(cx, cy, rad * .84, Math.PI * .12, Math.PI * .86); g.stroke();
    g.restore();
  }
  const tex = new THREE.CanvasTexture(cv);
  if(!bump) tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = S.maxAniso;
  return tex;
}
function dieFaceMat(v){
  if(dieFaceMats[v]) return dieFaceMats[v];
  return dieFaceMats[v] = new THREE.MeshPhysicalMaterial({
    /* 凹點原本是 bumpMap（算繪時每格取一次差分、會糊）。同一份高度圖預先轉成法線圖，
       細節多一倍，象牙胎上那層薄薄的光澤也才壓得住點的邊 */
    map:diePaint(v, false), normalMap:heightToNormal(diePaint(v, true).image, 5.5),
    normalScale:new THREE.Vector2(1.35, 1.35),
    color:0xffffff, roughness:.22, metalness:0, clearcoat:.66, clearcoatRoughness:.10, sheen:.18
  });
}
/* 圓角立方體：BoxGeometry 本來就切好六個面（六組材質、每面一張完整 UV），
   再把每個頂點推到「內縮方塊 + 半徑」的殼上就變圓角——十二條邊、八個角都是圓的。 */
function roundedBox(a, r, seg){
  const g = new THREE.BoxGeometry(a, a, a, seg, seg, seg);
  const pos = g.attributes.position, nor = g.attributes.normal, inner = a / 2 - r;
  const cl = x => Math.max(-inner, Math.min(inner, x));
  for(let i = 0; i < pos.count; i++){
    const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
    const cx = cl(px), cy = cl(py), cz = cl(pz);
    let dx = px - cx, dy = py - cy, dz = pz - cz;
    const L = Math.hypot(dx, dy, dz) || 1;
    dx /= L; dy /= L; dz /= L;
    pos.setXYZ(i, cx + dx * r, cy + dy * r, cz + dz * r);
    nor.setXYZ(i, dx, dy, dz);
  }
  pos.needsUpdate = true; nor.needsUpdate = true;
  return g;
}
/* 六個面照真骰子排：對面相加是 7，而且是右手骰（1 朝上、2 朝前時 3 在右手邊）。
   要讓哪一面朝上不是重排點數，是把整顆骰子轉過去——跟手上轉一顆真骰子一樣。 */
const DIE_UP = {1:[0, 0], 2:[-Math.PI/2, 0], 3:[0, 0, Math.PI/2], 4:[0, 0, -Math.PI/2],
                5:[Math.PI/2, 0], 6:[Math.PI, 0]};
function dieMesh(v){
  if(!dieGeo) dieGeo = roundedBox(DIE_A, DIE_R, 8);
  /* BoxGeometry 的六組依序是 +x −x +y −y +z −z */
  const faces = [3, 4, 1, 6, 2, 5];
  const g = new THREE.Group();
  const m = new THREE.Mesh(dieGeo, faces.map(dieFaceMat));
  const up = DIE_UP[v] || DIE_UP[1];
  m.rotation.set(up[0], up[1], up[2] || 0);
  m.castShadow = true; m.receiveShadow = true;
  g.add(m);
  return g;
}

const FX_REFINE_MAX = 24;        /* 靜止之後最多疊幾格 */
/* 自動降檔的門檻（看 GPU 真的做完一格的延遲，不看 CPU；理由在 fxPace() 上面） */
const FX_WARM_MS = 1500;         /* 換管線／開機後這段時間不算：著色器編譯、貼圖上傳 */
const FX_WARM_SKIP = 3;          /* 而且至少跳過前幾筆：慢的機器 1.5 秒內可能連一格都還沒畫完 */
const FX_SLOW = 60;              /* 一筆延遲超過這個毫秒數＝這一格追不上 */
const FX_DEBT_MAX = 1500;        /* 「追不上的部分」累積到這麼多毫秒就降一檔：慢得越兇降得越快
                                    （每格慢 60ms 要 25 格≈3 秒；一格慢 1 秒只要兩格）。順的每一格還 100ms */
const FX_GAP_MAX = 1000;         /* 單一樣本最多算到這裡：分頁被切走、電腦睡著那一格不該一筆就降檔，
                                    但也不能丟掉——丟掉的話，慢到一格超過它的機器反而永遠不降 */
const FX = {
  tier:"low", mods:null, comp:null, gtao:null, vig:null,
  accA:null, accB:null, accN:0, quad:null, qscene:null, qcam:null, blend:null, show:null,
  ms:0, frames:0, decal:true, forced:false,
  lag:0, lagMs:0, debt:0, skip:0, builtT:0, fence:null, fenceT:0, paceT:0, rafT:0,
  fpsEl:undefined, fpsN:0, fpsT:0
};
/* 暗角。放在 OutputPass 之後——這一層是加在色調映射之後的顯示空間裡的。
   原本這裡還疊了一層底片顆粒（2026-09-15 拿掉）：顆粒每一格換一次隨機種子，
   而壁爐的火每 90ms 要求重畫一格，整張畫面的顆粒就跟著火在爬；
   Francis 看到的就是那個。種子固定之後不爬了，但他決定連顆粒本身都不要。 */
const FX_VIG = {
  uniforms:{tDiffuse:{value:null}, vig:{value:.14}},
  vertexShader:"varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }",
  fragmentShader:[
    "uniform sampler2D tDiffuse; uniform float vig; varying vec2 vUv;",
    "void main(){",
    "  vec4 c = texture2D(tDiffuse, vUv);",
    /* 鏡頭邊緣自然的衰減，四個角沉下去，視線就被收回桌子中央。
       起點刻意推到半徑 45%：從 28% 開始的話，手牌正好落在斜坡上，自己的牌會被壓暗一成多。 */
    "  vec2 q = vUv - .5;",
    "  float r = length(q * vec2(1.05, 1.25));",
    "  c.rgb *= 1. - vig * smoothstep(.45, .96, r);",
    "  gl_FragColor = c;",
    "}"
  ].join("\n")
};
/* 這台機器吃幾層。不用 UA 猜：看「有沒有精確的指標裝置」與畫布寬度，
   這兩個合起來夠分桌機／平板／手機，而且 ?fx= 與設定可以蓋掉。 */
function fxTier(){
  let want = null;
  try{ want = new URLSearchParams(location.search).get("fx") || localStorage.getItem("ud.fx"); }catch(e){}
  FX.forced = want === "high" || want === "mid" || want === "low";
  if(FX.forced) return want;
  if(UD.REDUCED) return "low";
  const fine = window.matchMedia && window.matchMedia("(any-pointer: fine)").matches;
  const w = (S && S.boxW) || window.innerWidth;
  if(fine && w > 1100) return "high";
  if(w > 820) return "mid";
  return "low";
}
const fxRefine = () => FX.tier === "high" && !UD.REDUCED;
/* addons 內部是 `import ... from "three"`，靠 <head> 那張 import map 解開。
   載不到就回 null——整條後處理不建，軟陰影、材質微結構、幾何細節照常有。 */
async function fxLoad(){
  if(FX.mods) return FX.mods;
  try{
    const B = "three/addons/postprocessing/";
    const [cm, rp, ao, sp, op] = await Promise.all([
      import(B + "EffectComposer.js"), import(B + "RenderPass.js"),
      import(B + "GTAOPass.js"), import(B + "ShaderPass.js"), import(B + "OutputPass.js")
    ]);
    return FX.mods = {EffectComposer:cm.EffectComposer, RenderPass:rp.RenderPass,
                      GTAOPass:ao.GTAOPass, ShaderPass:sp.ShaderPass, OutputPass:op.OutputPass};
  }catch(e){
    console.warn("後處理載不到，退回基本算繪：" + e);
    return null;
  }
}
/* 牌底下那片畫好的接觸陰影。真的 AO 開著時要關掉，不然同一道影子疊兩次 */
function fxDecal(on){
  FX.decal = on;
  if(!S) return;
  if(S.cards) for(const c of S.cards.values()) c.ao.visible = on;
  if(S.dead) for(const c of S.dead) c.ao.visible = on;
}
function fxBuild(){
  if(FX.comp){ FX.comp.dispose(); FX.comp = null; }
  FX.gtao = FX.vig = null;
  /* ⚠️ 換了管線就要重畫：牌底下那片接觸陰影跟著開關（fxDecal），畫面上那一格是舊管線畫的。
     設定頁與 UD.fx() 那兩條自己會 dirty = 4，但 fxRender() 量到太慢「自己降檔」那條沒有——
     以前靠下一列 sync() 無條件 dirty = 4 補畫，sync() 改成沒變不畫之後，那一格就一直停著。
     放在這裡（唯一的入口），哪條路換管線都一樣。 */
  if(S) S.dirty = 4;
  FX.builtT = performance.now(); FX.skip = 0; FX.debt = 0; FX.lagMs = 0;   /* 新管線的前幾格是編譯，不進平均 */
  if(!FX.mods || FX.tier === "low" || !S || !S.boxW){ fxDecal(true); return; }
  const M = FX.mods;
  const rt = new THREE.WebGLRenderTarget(1, 1, {type:THREE.HalfFloatType, samples:4});
  const c = new M.EffectComposer(S.r, rt);
  c.addPass(new M.RenderPass(S.scene, S.camera));
  if(FX.tier === "high"){
    /* 半徑與強度是量出來的：radius .32／scale 1.1（接近預設）在這個場景等於沒開——
       牌只有 .007 厚，半徑太小什麼都遮不到。.85／2.0 才真的把牌壓回桌面、把書櫃壓出深度。 */
    const g = new M.GTAOPass(S.scene, S.camera, S.boxW, S.boxH);
    try{ g.updateGtaoMaterial({radius:.85, distanceExponent:1.2, thickness:1, scale:2.0,
      samples:16, distanceFallOff:1, screenSpaceRadius:false}); }catch(e){}
    try{ g.updatePdMaterial({lumaPhi:10, depthPhi:2, normalPhi:3, radius:4, radiusExponent:1, rings:2, samples:16}); }catch(e){}
    c.addPass(g); FX.gtao = g;
  }
  c.addPass(new M.OutputPass());
  FX.vig = new M.ShaderPass(FX_VIG);
  c.addPass(FX.vig);
  /* 精算要自己拿到最後一張圖去疊，所以最後一個 pass 不直接畫到畫面上 */
  c.renderToScreen = !fxRefine();
  /* setSize 吃的是 CSS 像素、內部自己乘 pixelRatio；但 pixelRatio 是建構時抓的，
     resize() 改過之後一定要再 setPixelRatio，不然後處理會偷偷用舊的解析度算 */
  c.setPixelRatio(S.r.getPixelRatio());
  c.setSize(S.boxW, S.boxH);
  FX.comp = c;
  fxDecal(!FX.gtao);
  FX.accN = 0;
}
/* 累積用的兩張圖。composer 出來的已經是顯示空間，用原封不動的 shader 取樣、原封不動寫出去 */
function fxAcc(){
  const dpr = S.r.getPixelRatio();
  const w = Math.max(1, Math.round(S.boxW * dpr)), h = Math.max(1, Math.round(S.boxH * dpr));
  if(FX.accA && FX.accA.width === w && FX.accA.height === h) return;
  if(FX.accA) FX.accA.dispose();
  if(FX.accB) FX.accB.dispose();
  const o = {type:THREE.HalfFloatType, depthBuffer:false, stencilBuffer:false};
  FX.accA = new THREE.WebGLRenderTarget(w, h, o);
  FX.accB = new THREE.WebGLRenderTarget(w, h, o);
  if(!FX.quad){
    const vs = "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }";
    FX.qcam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    FX.blend = new THREE.ShaderMaterial({depthTest:false, depthWrite:false, vertexShader:vs,
      uniforms:{tNew:{value:null}, tAcc:{value:null}, k:{value:1}},
      fragmentShader:"uniform sampler2D tNew, tAcc; uniform float k; varying vec2 vUv;" +
        "void main(){ gl_FragColor = mix(texture2D(tAcc, vUv), texture2D(tNew, vUv), k); }"});
    FX.show = new THREE.ShaderMaterial({depthTest:false, depthWrite:false, vertexShader:vs,
      uniforms:{t:{value:null}},
      fragmentShader:"uniform sampler2D t; varying vec2 vUv; void main(){ gl_FragColor = texture2D(t, vUv); }"});
    FX.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), FX.blend);
    FX.qscene = new THREE.Scene(); FX.qscene.add(FX.quad);
  }
  FX.accN = 0;
}
const fxHalton = (i, b) => { let f = 1, r = 0; while(i > 0){ f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };
const fxPending = () => !!(FX.comp && fxRefine() && FX.accN < FX_REFINE_MAX);
const fxReset = () => { FX.accN = 0; };
function fxResize(){
  if(FX.comp){ FX.comp.setPixelRatio(S.r.getPixelRatio()); FX.comp.setSize(S.boxW, S.boxH); }
  else fxBuild();
  if(FX.accA) fxAcc();
  FX.accN = 0;
}
/* 這一格畫出去。沒有 composer 就走原本那條，整層不會因為後處理垮掉。 */
function fxRender(){
  const t0 = performance.now();
  if(!FX.comp) S.r.render(S.scene, S.camera);
  else if(!fxRefine()) FX.comp.render();
  else{
    fxAcc();
    /* 把鏡頭抖半個畫素，疊起來平均。setViewOffset 是移動視錐，不是移動場景 */
    const jx = fxHalton(FX.accN + 1, 2) - .5, jy = fxHalton(FX.accN + 1, 3) - .5;
    S.camera.setViewOffset(S.boxW, S.boxH, jx, jy, S.boxW, S.boxH);
    FX.comp.render();
    S.camera.clearViewOffset();
    FX.blend.uniforms.tNew.value = FX.comp.readBuffer.texture;
    FX.blend.uniforms.tAcc.value = FX.accA.texture;
    FX.blend.uniforms.k.value = 1 / (FX.accN + 1);
    FX.quad.material = FX.blend;
    S.r.setRenderTarget(FX.accB); S.r.render(FX.qscene, FX.qcam);
    const tmp = FX.accA; FX.accA = FX.accB; FX.accB = tmp;
    FX.show.uniforms.t.value = FX.accA.texture;
    FX.quad.material = FX.show;
    S.r.setRenderTarget(null); S.r.render(FX.qscene, FX.qcam);
    FX.accN++;
  }
  /* CPU 交指令的時間，只給 UD.fx() 看；降不降檔不看它（issue 0006 缺陷一） */
  const dt = performance.now() - t0;
  FX.ms = FX.ms ? FX.ms * .9 + dt * .1 : dt;
}
/* ================= 自動降檔：看 GPU 真的做完一格要多久 =================
   ⚠️ 以前看 fxRender() 的 CPU 時間（上面的 dt）：GPU 追不上時 CPU 照樣 2ms 就把指令交完，
   門檻 26ms 在真正慢的機器上永遠到不了（issue 0006 缺陷一：10-28 量到頁面自以為 77ms、實際 450ms）。
   這裡在「有東西在動」的那一格畫完之後放一支 fence（WebGL2 fenceSync），之後每一格用 0 毫秒的 clientWaitSync
   問「做完了沒」；第一次聽到做完的那一格的時間戳，減掉放 fence 那一格的時間戳＝GPU 從收到到做完的延遲
   （含排在前面還沒做完的格）。順的時候是一到兩格（60Hz 約 17–33ms）；GPU 追不上時這個數字跟著堆上去。
   沒有 WebGL2 的退回看相鄰兩格 rAF 的間隔（GPU 追不上時瀏覽器會把 rAF 放慢；Chrome 一定會，Firefox 不保證）。
   換管線／開機後 FX_WARM_MS 內、而且前 FX_WARM_SKIP 筆不算（著色器編譯、貼圖上傳：缺陷二，以前第一筆 1.5 秒的編譯
   留在平均裡 30 格後就誤降檔）。降不降看的是「追不上的部分」累積了多少（FX.debt），不是連續幾格：
   每秒 3 格的機器一支 fence 三秒才回一筆，數格數要等一分鐘；算時間的話一兩筆就夠。
   fence 每一格都要問，不只在動的那幾格問：動完停手之後再問，量到的會是「停了多久」，不是 GPU。 */
function fxPoll(t){
  if(!FX.fence) return;
  const gl = S.r.getContext();
  const st = gl.clientWaitSync(FX.fence, 0, 0);
  if(st !== gl.ALREADY_SIGNALED && st !== gl.CONDITION_SATISFIED) return;
  gl.deleteSync(FX.fence); FX.fence = null;
  fxSample(t - FX.fenceT);
}
function fxMark(t, prevT){
  const gl = S.r.getContext();
  if(gl && gl.fenceSync){
    if(!FX.fence){ FX.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); FX.fenceT = t; }
  }else{
    if(FX.paceT === prevT) fxSample(t - prevT);   /* 只拿「連續重畫」的相鄰兩格 */
    FX.paceT = t;
  }
}
function fxSample(ms){
  FX.lag = ms;                                       /* 給 ?fps=1 看的最新一筆 */
  if(performance.now() - FX.builtT < FX_WARM_MS || FX.skip < FX_WARM_SKIP){ FX.skip++; return; }
  if(ms > FX_GAP_MAX) ms = FX_GAP_MAX;
  FX.lagMs = FX.lagMs ? FX.lagMs * .8 + ms * .2 : ms;
  if(FX.forced || FX.tier === "low") return;
  FX.debt = ms > FX_SLOW ? Math.min(3000, FX.debt + ms - FX_SLOW) : Math.max(0, FX.debt - 100);
  if(FX.debt < FX_DEBT_MAX) return;
  FX.tier = FX.tier === "high" ? "mid" : "low";
  fxBuild();                                         /* 裡面會把 builtT／skip／debt／lagMs 歸零 */
}
/* ?fps=1：右上角一行真數字——每秒畫了幾格、GPU 延遲、畫布像素、檔位。只看網址，不存起來（缺陷三的教訓） */
function fxFps(t, drew){
  if(FX.fpsEl === undefined){
    let on = false;
    try{ on = new URLSearchParams(location.search).get("fps") === "1"; }catch(e){}
    FX.fpsEl = null;
    if(on){
      const el = document.createElement("div");
      el.id = "fps";
      /* 貼在畫布的右上角（.table 立體時是 relative），不蓋頂列的按鈕、不蓋右欄 */
      el.style.cssText = "position:absolute;right:10px;top:10px;z-index:5;font:11px/1.4 ui-monospace,Menlo,monospace;" +
        "color:#e8e0c8;background:rgba(0,0,0,.72);padding:3px 8px;border-radius:6px;pointer-events:none;white-space:nowrap";
      CANVAS.parentNode.appendChild(el);
      FX.fpsEl = el; FX.fpsT = t;
    }
  }
  if(!FX.fpsEl) return;
  if(drew) FX.fpsN++;
  if(t - FX.fpsT < 1000) return;
  const pr = S.r.getPixelRatio();
  FX.fpsEl.textContent = "每秒 " + FX.fpsN + " 格 · 延遲 " + Math.round(FX.lag) + "ms（平均 " + Math.round(FX.lagMs) + "）· " +
    Math.round(S.boxW * pr) + "×" + Math.round(S.boxH * pr) + " · " + ({high:"高", mid:"中", low:"低"})[FX.tier] + (FX.forced ? "（鎖）" : "（自動）");
  FX.fpsN = 0; FX.fpsT = t;
}

export { mulberry32, noiseField, sampler, feltTex, woodTex, aoTex, makeEnv, heightToNormal, napHeight, poreHeight, hcv,
  TABLE_H, buildRoom, dieMesh, DIE_A, DIE_UP, FX, fxTier, fxRefine, fxLoad, fxBuild, fxPending, fxReset, fxResize, fxRender, fxPoll, fxMark, fxFps };
