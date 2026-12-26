// ⚠️ 由 scripts/mahjong_sync.py 從 docs/mahjong/engine.js 複製，不要手改
/* ============================================================
   台灣十六張麻將 — 規則引擎
   ------------------------------------------------------------
   純函式、不碰畫面、不碰時間：同一顆種子永遠打出同一局。
   畫面層只做兩件事：問 options()「這個人現在能做什麼」、呼叫 act() 拿回一串事件去演。
   之後要搬到伺服器（線上多人）時，這個檔原封不動 import 進函式就好——
   所以這裡不准出現 window、document、Date.now()、Math.random()。

   牌的編號 id：0–143。種類 kind = kindOf(id)：
     0–8 一到九萬、9–17 一到九筒、18–26 一到九條、27–30 東南西北、31–33 中發白、34–41 花（春夏秋冬梅蘭菊竹）
   座位 0–3，逆時針輪流：下家 = (s + 1) % 4。
   ============================================================ */
"use strict";

export const NK = 34;                          /* 會組成面子的種類數；34 以上是花 */
export const kindOf = id => id < 136 ? id >> 2 : 34 + (id - 136);
export const isFlower = k => k >= 34;
export const isHonor = k => k >= 27 && k < 34;
export const suitOf = k => k < 27 ? (k / 9 | 0) : 3;
const NUM = "一二三四五六七八九", WIND = "東南西北";
export const KIND_NAME = k =>
  k < 27 ? NUM[k % 9] + "萬筒條"[k / 9 | 0] :
  k < 31 ? WIND[k - 27] + "風" : k < 34 ? ["紅中", "青發", "白板"][k - 31] : "春夏秋冬梅蘭菊竹"[k - 34];
/* 花牌的編號：春夏秋冬 1–4、梅蘭竹菊 1–4。真牌上「竹」刻 4、「菊」刻 3（照台灣刻工的實物照），
   所以是梅蘭菊竹＝1234，不是順口的「梅蘭竹菊」。 */
export const FLOWER = [["春",1],["夏",2],["秋",3],["冬",4],["梅",1],["蘭",2],["菊",3],["竹",4]];

export const LEFTOVER = 16;                    /* 鐵八墩：最後八墩（16 張）不摸 */

export function rng(seed){
  let a = seed >>> 0;
  return function(){
    a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

/* ================= 牌型 ================= */
/* 一門花色（9 格）或字牌（7 格）能湊出的「面子數、搭子數、有沒有將」的最佳組合。
   用計數字串當快取鍵：一場打下來同樣的分佈會問幾萬次。 */
const memo = new Map();
function frontier(c, honor){
  const key = (honor ? "h" : "s") + c.join("");
  const hit = memo.get(key);
  if(hit) return hit;
  const best = new Map();                       /* "m,p" → 最多幾個搭子 */
  const a = c.slice(), n = a.length;
  (function rec(i, m, t, p){
    while(i < n && !a[i]) i++;
    if(i >= n){
      const k = m * 2 + p, v = best.get(k);
      if(v === undefined || t > v) best.set(k, t);
      return;
    }
    if(a[i] >= 3){ a[i] -= 3; rec(i, m + 1, t, p); a[i] += 3; }
    if(!honor && i + 2 < n && a[i + 1] && a[i + 2]){
      a[i]--; a[i + 1]--; a[i + 2]--; rec(i, m + 1, t, p); a[i]++; a[i + 1]++; a[i + 2]++;
    }
    if(a[i] >= 2){
      a[i] -= 2; rec(i, m, t + 1, p); if(!p) rec(i, m, t, 1); a[i] += 2;
    }
    if(!honor && i + 1 < n && a[i + 1]){ a[i]--; a[i + 1]--; rec(i, m, t + 1, p); a[i]++; a[i + 1]++; }
    if(!honor && i + 2 < n && a[i + 2]){ a[i]--; a[i + 2]--; rec(i, m, t + 1, p); a[i]++; a[i + 2]++; }
    a[i]--; rec(i, m, t, p); a[i]++;
  })(0, 0, 0, 0);
  const out = [];
  for(const [k, t] of best) out.push([k >> 1, t, k & 1]);
  memo.set(key, out);
  if(memo.size > 200000) memo.clear();
  return out;
}

export function counts(ids){
  const c = new Array(NK).fill(0);
  for(const id of ids){ const k = kindOf(id); if(k < NK) c[k]++; }
  return c;
}

/* 向聽數：還差幾張才聽牌。0＝聽牌，-1＝胡了。melds＝已經亮出來的面子數 */
export function shanten(c, melds){
  const need = 5 - melds;
  let acc = [[0, 0, 0]];
  for(let s = 0; s < 4; s++){
    const f = frontier(s < 3 ? c.slice(s * 9, s * 9 + 9) : c.slice(27, 34), s === 3);
    const next = new Map();
    for(const [m, t, p] of acc) for(const [m2, t2, p2] of f){
      if(p && p2) continue;
      const mm = Math.min(need, m + m2), k = mm * 2 + (p | p2), tt = t + t2;
      const v = next.get(k);
      if(v === undefined || tt > v) next.set(k, tt);
    }
    acc = [];
    for(const [k, t] of next) acc.push([k >> 1, t, k & 1]);
  }
  let best = 99;
  for(const [m, t, p] of acc) best = Math.min(best, 2 * (need - m) - Math.min(t, need - m) - p);
  if(melds === 0) best = Math.min(best, liguShanten(c));
  return best;
}
/* 嚦咕嚦咕：七對加一刻（門清限定）。有刻子的，先扣掉那一刻再數對子；
   還沒有刻子的，拿一對當未來的刻子，所以對子少算一對、多欠一張 */
function liguShanten(c){
  let all = 0, best = 99;
  for(let k = 0; k < NK; k++) all += c[k] >> 1;
  for(let k = 0; k < NK; k++) if(c[k] >= 3)
    best = Math.min(best, 6 - Math.min(7, all - (c[k] >> 1) + ((c[k] - 3) >> 1)));
  return Math.min(best, 7 - Math.min(7, Math.max(0, all - 1)));
}

export function isWin(c, melds){
  let n = 0; for(const x of c) n += x;
  if(n !== 17 - melds * 3) return false;
  return shanten(c, melds) === -1;
}
/* 聽哪幾張：回傳種類陣列。c 是摸牌之前的手（16 − 3×面子） */
export function waits(c, melds){
  const out = [];
  if(shanten(c, melds) !== 0) return out;
  for(let k = 0; k < NK; k++){
    if(c[k] >= 4) continue;
    c[k]++; if(isWin(c, melds)) out.push(k); c[k]--;
  }
  return out;
}

/* 把一副胡的牌拆成所有可能的組合（算台要挑最大的那種拆法） */
function splits(c, melds){
  const need = 5 - melds, out = [], a = c.slice();
  function rec(i, sets){
    while(i < NK && !a[i]) i++;
    if(i >= NK){ if(sets.length === need) out.push(sets.slice()); return; }
    if(a[i] >= 3){ a[i] -= 3; sets.push({t:"p", k:i}); rec(i, sets); sets.pop(); a[i] += 3; }
    if(i < 27 && i % 9 <= 6 && a[i + 1] && a[i + 2]){
      a[i]--; a[i + 1]--; a[i + 2]--; sets.push({t:"c", k:i}); rec(i, sets); sets.pop(); a[i]++; a[i + 1]++; a[i + 2]++;
    }
  }
  const res = [];
  for(let k = 0; k < NK; k++) if(a[k] >= 2){
    a[k] -= 2; out.length = 0; rec(0, []);
    for(const s of out) res.push({pair:k, sets:s});
    a[k] += 2;
  }
  return res;
}

/* ================= 算台 =================
   台數是「常見的那一套」，每一項都在這張表，要改規矩改這裡就好（不同牌桌有不同講法）。 */
export const TAI = {
  dealer:1, streak:2, menqing:1, zimo:1, buqiu:1, robkong:1, konghua:1, haidi:1, hedi:1, single:1,
  wind:1, seat:1, dragon:1, flower:1, flowerset:2, pinghu:2, quanqiu:2, an3:2, pong:4, xiaosan:4, hunyi:4,
  an4:5, an5:8, xiaosi:8, qingyi:8, dasan:8, ligu:8, baxian:8, qiqiang:8, ziyi:16, dasi:16, di:16, tian:24
};
/* w：{seat, tile(kind), self, from, robKong, onKong, last, first} */
export function score(G, w){
  const P = G.p[w.seat], seatWind = (w.seat - G.dealer + 4) % 4, roundWind = G.round;
  const L = []; let shape = null;                /* [名字, 台數]；shape＝手上的牌照哪種拆法算的，結算照它一組一組擺 */
  const add = (n, v) => L.push([n, v]);
  if(w.flowers) add(w.flowers === 8 ? "八仙過海" : "七搶一", w.flowers === 8 ? TAI.baxian : TAI.qiqiang);
  else{
    const c = counts(P.hand); if(!w.self) c[w.tile]++;
    const M = P.melds, open = M.filter(m => m.t !== "ankong").length;
    const allK = []; for(let k = 0; k < NK; k++) if(c[k]) allK.push(k);
    for(const m of M) allK.push(kindOf(m.tiles[0]));
    /* 前面那 16 張聽幾張：獨聽才有單吊／嵌張／邊張 */
    const before = c.slice(); before[w.tile]--;
    const W = waits(before, M.length);
    let best = null;
    for(const s of splits(c, M.length)){
      const one = scoreSplit(s, M, w, W, open, seatWind, roundWind, P);
      const sum = one.reduce((a, x) => a + x[1], 0);
      if(!best || sum > best.sum) best = {sum, L:one, shape:s.sets.map(x => x.t === "p" ? [x.k, x.k, x.k] : [x.k, x.k + 1, x.k + 2]).sort((a, b) => a[0] - b[0]).concat([[s.pair, s.pair]])};
    }
    if(M.length === 0 && shanten(c, 0) === -1){
      /* 嚦咕嚦咕：不是五組一對、或者算起來比較大 */
      const n = [["嚦咕嚦咕", TAI.ligu]];
      let pairs = 0, trips = 0; for(let k = 0; k < NK; k++){ if(c[k] >= 3) trips++; pairs += c[k] >> 1; }
      if(pairs >= 8 && trips && (!best || best.sum < TAI.ligu)){
        const sh = []; let t = false; for(let k = 0; k < NK; k++){ let m = c[k]; if(m >= 3 && m % 2 && !t){ sh.push([k, k, k]); m -= 3; t = true; } for(; m >= 2; m -= 2) sh.push([k, k]); }
        best = {sum:TAI.ligu, L:n, shape:sh};
      }
    }
    if(best){ L.push(...best.L); shape = best.shape; }
    /* 花色 */
    const suits = new Set(allK.filter(k => k < 27).map(suitOf)), hon = allK.some(isHonor);
    if(suits.size === 0) add("字一色", TAI.ziyi);
    else if(suits.size === 1) hon ? add("混一色", TAI.hunyi) : add("清一色", TAI.qingyi);
    /* 場面 */
    if(w.first === "tian") add("天胡", TAI.tian);
    else if(w.first === "di") add("地胡", TAI.di);
    else if(open === 0 && w.self) add("門清自摸", TAI.menqing + TAI.zimo + TAI.buqiu);
    else{
      if(open === 0) add("門清", TAI.menqing);
      if(w.self) add("自摸", TAI.zimo);
    }
    if(w.robKong) add("搶槓", TAI.robkong);
    if(w.onKong) add("槓上開花", TAI.konghua);
    if(w.last) w.self ? add("海底撈月", TAI.haidi) : add("河底撈魚", TAI.hedi);
    if(open === 5 && !w.self) add("全求人", TAI.quanqiu);
    /* 花牌 */
    let f = 0; const fl = P.flowers.map(id => kindOf(id) - 34);
    for(const base of [0, 4]){
      const four = fl.filter(x => (x >> 2) === (base >> 2));
      if(four.length === 4) add(base ? "梅蘭竹菊" : "春夏秋冬", TAI.flowerset);
      else if(four.indexOf(base + seatWind) >= 0) f++;   /* 莊家坐東＝1 號花 */
    }
    if(f) add("正花", f * TAI.flower);
  }
  if(w.seat === G.dealer) add("莊家", TAI.dealer);
  const tai = L.reduce((a, x) => a + x[1], 0);
  return {list:L, tai, shape};
}
/* 給人看的台數：每一家都要多付的（贏家坐莊時的連莊）併進總數；只有某一家要多付的（輸家坐莊）寫在他那一欄。
   總數＋那一欄＝他真的付的台，畫面上不會對不起來 */
export function tally(w){
  const every = w.pay.length ? w.pay[0].extra.filter(x => w.pay.every(p => p.extra.some(y => y[0] === x[0]))) : [];
  return {list:w.list.concat(every), tai:w.tai + every.reduce((a, x) => a + x[1], 0), extra:w.pay.map(p => ({seat:p.seat, list:p.extra.filter(x => !every.some(y => y[0] === x[0]))}))};
}
function scoreSplit(s, M, w, W, open, seatWind, roundWind, P){
  const L = [], add = (n, v) => L.push([n, v]);
  const sets = s.sets.map(x => ({t:x.t, k:x.k, hid:true}));
  /* 別人打的牌湊成的刻子不算暗刻：優先讓它落在順子或將上（對胡的人有利的算法） */
  if(!w.self){
    const alt = s.pair === w.tile || sets.some(x => x.t === "c" && w.tile >= x.k && w.tile <= x.k + 2);
    if(!alt){ const hit = sets.find(x => x.t === "p" && x.k === w.tile); if(hit) hit.hid = false; }
  }
  for(const m of M) sets.push({t:m.t === "chi" ? "c" : "p", k:Math.min(...m.tiles.map(kindOf)), hid:m.t === "ankong"});
  const P3 = sets.filter(x => x.t === "p"), ks = P3.map(x => x.k), has = k => ks.indexOf(k) >= 0;
  const winds = ks.filter(k => k >= 27 && k < 31).length, drag = ks.filter(k => k >= 31).length;
  if(winds === 4) add("大四喜", TAI.dasi);
  else if(winds === 3 && s.pair >= 27 && s.pair < 31) add("小四喜", TAI.xiaosi);
  if(winds < 3 || winds === 3 && !(s.pair >= 27 && s.pair < 31)){
    if(has(27 + roundWind)) add("圈風" + WIND[roundWind], TAI.wind);
    if(has(27 + seatWind)) add("門風" + WIND[seatWind], TAI.seat);
  }
  if(drag === 3) add("大三元", TAI.dasan);
  else if(drag === 2 && s.pair >= 31) add("小三元", TAI.xiaosan);
  else for(const k of [31, 32, 33]) if(has(k)) add(["紅中", "青發", "白板"][k - 31], TAI.dragon);
  if(P3.length === 5) add("碰碰胡", TAI.pong);
  const hid = P3.filter(x => x.hid).length;
  if(hid === 5) add("五暗刻", TAI.an5); else if(hid === 4) add("四暗刻", TAI.an4); else if(hid === 3) add("三暗刻", TAI.an3);
  /* 平胡：五組順子、沒有字、沒有花、兩面聽、不是自摸 */
  /* 兩面＝這張牌落在順子的外側、而且另一頭也還有路。6789 聽 6、9 是單吊兩張，不是兩面 */
  const twoSide = W.length > 1 && sets.some(x => x.t === "c" && x.hid &&
    (w.tile === x.k && x.k % 9 !== 6 || w.tile === x.k + 2 && x.k % 9 !== 0));
  if(P3.length === 0 && s.pair < 27 && !w.self && twoSide && P.flowers.length === 0) add("平胡", TAI.pinghu);
  if(W.length === 1 && !(open === 5)){
    const t = w.tile;
    if(s.pair === t) add("單吊", TAI.single);
    else if(sets.some(x => x.t === "c" && x.hid && t === x.k + 1)) add("嵌張", TAI.single);
    else if(sets.some(x => x.t === "c" && x.hid && (t === x.k && t % 9 === 6 || t === x.k + 2 && t % 9 === 2))) add("邊張", TAI.single);
  }
  return L;
}

/* ================= 開一場、開一局 ================= */
export function newMatch(cfg){
  const M = Object.assign({
    seed:1, base:100, unit:20, rounds:1,           /* 底、台、打幾圈 */
    dealer:0, streak:0, round:0, hand:0,           /* 莊家、連幾、圈風（0 東）、第幾局 */
    scores:[0, 0, 0, 0], over:false, log:[]
  }, cfg || {});
  if(M.first === undefined) M.first = M.dealer;     /* 誰起莊：莊轉回他手上才算一圈 */
  return M;
}
/* 一局。牌牆是一條 144 張的帶子：從 head 往後摸、從 tail 往前補。
   wall[i] 的實體位置由畫面層照 start（開門的那一墩）換算，引擎只管順序。 */
/* set：外面洗好的 {wall, dice}。連線時伺服器用 crypto 亂數洗了傳進來——
   種子只有十億種，看得到自己十六張牌的人把種子試過一輪就能算出整副牌，所以連線的那一場沒有種子。 */
export function startHand(M, set){
  let wall, dice;
  if(set){ wall = set.wall.slice(); dice = set.dice.slice(); }
  else{
    const r = rng(M.seed * 7919 + M.hand * 104729 + 17);
    wall = Array.from({length:144}, (_, i) => i);
    for(let i = 143; i > 0; i--){ const j = Math.floor(r() * (i + 1)); const t = wall[i]; wall[i] = wall[j]; wall[j] = t; }
    dice = [1 + Math.floor(r() * 6), 1 + Math.floor(r() * 6), 1 + Math.floor(r() * 6)];
  }
  const G = {
    wall, head:0, tail:144, dice, dealer:M.dealer, streak:M.streak, round:M.round, hand:M.hand,
    p:[0, 1, 2, 3].map(() => ({hand:[], melds:[], flowers:[], river:[], pass:[], drew:null})),
    turn:M.dealer, phase:"deal", last:null, claims:null, replacing:false, turns:0, calls:0, result:null
  };
  const ev = [{e:"wall", dice}];
  /* 抓牌：四張一墩輪四次，莊家再跳一張 */
  for(let k = 0; k < 4; k++) for(let j = 0; j < 4; j++){
    const s = (M.dealer + j) % 4, ids = [];
    for(let n = 0; n < 4; n++){ const id = G.wall[G.head++]; ids.push(id); G.p[s].hand.push(id); }
    ev.push({e:"take", seat:s, tiles:ids, round:k});
  }
  const x = G.wall[G.head++]; G.p[M.dealer].hand.push(x); G.p[M.dealer].drew = x;
  ev.push({e:"take", seat:M.dealer, tiles:[x], round:4});
  ev.push({e:"sort"});
  /* 補花：莊家先，一輪一輪補到大家手上都沒有花 */
  for(let more = true; more;){
    more = false;
    for(let j = 0; j < 4; j++){
      const s = (M.dealer + j) % 4, P = G.p[s], fl = P.hand.filter(id => isFlower(kindOf(id)));
      if(!fl.length) continue;
      more = true;
      const got = [];
      for(const id of fl){
        P.hand.splice(P.hand.indexOf(id), 1); P.flowers.push(id);
        const nid = G.wall[--G.tail]; P.hand.push(nid); got.push(nid);
        if(P.drew === id) P.drew = nid;
      }
      ev.push({e:"flower", seat:s, tiles:fl, got, initial:true});
    }
  }
  /* 補花補完手上已經有八張花（或七搶一）：交給 flowerWin */
  G.phase = "discard";
  const fw = flowerWin(G);
  if(fw){ ev.push(...finish(M, G, fw)); return {G, ev}; }
  ev.push({e:"turn", seat:G.turn});
  return {G, ev};
}
function flowerWin(G){
  for(let s = 0; s < 4; s++) if(G.p[s].flowers.length === 8) return [{seat:s, self:true, flowers:8, tile:null, from:s}];
  const seven = G.p.findIndex(P => P.flowers.length === 7), one = G.p.findIndex(P => P.flowers.length === 1);
  if(seven >= 0 && one >= 0) return [{seat:seven, self:false, flowers:7, tile:null, from:one}];
  return null;
}
export const left = G => Math.max(0, G.tail - G.head - LEFTOVER);

/* ================= 能做什麼 ================= */
/* 自己摸完牌：打牌、暗槓、加槓、自摸 */
function ownOptions(G, s){
  const P = G.p[s], c = counts(P.hand), out = {discard:P.hand.slice(), kong:[], win:false};
  if(P.drew !== null && isWin(c, P.melds.length)) out.win = true;
  if(P.drew !== null && left(G) > 0){
    for(let k = 0; k < NK; k++){
      if(c[k] === 4) out.kong.push({t:"ankong", k});
      if(c[k] >= 1 && P.melds.some(m => m.t === "pong" && kindOf(m.tiles[0]) === k)) out.kong.push({t:"addkong", k});
    }
  }
  return out;
}
/* 別人打出來的：胡、槓、碰、吃（只吃上家） */
function claimOptions(G, s, id, from, robOnly){
  const P = G.p[s], k = kindOf(id), c = counts(P.hand), out = {win:false, kong:false, pong:false, chi:[]};
  c[k]++; if(isWin(c, P.melds.length) && P.pass.indexOf(k) < 0 && P.pass.indexOf(-1) < 0) out.win = true; c[k]--;
  if(robOnly) return out;
  if(left(G) > 0){
    if(c[k] >= 3) out.kong = true;
    if(c[k] >= 2) out.pong = true;
    if((from + 1) % 4 === s && k < 27){
      const n = k % 9;
      for(const [a, b] of [[-2, -1], [-1, 1], [1, 2]]) if(n + a >= 0 && n + b <= 8 && c[k + a] && c[k + b]) out.chi.push([k + a, k + b]);
    }
  }
  return out;
}
const any = o => o.win || o.kong || o.pong || o.chi && o.chi.length > 0;
export function options(G, s){
  if(G.phase === "discard" && G.turn === s) return Object.assign({own:true}, ownOptions(G, s));
  if(G.phase === "claim" && G.claims.opt[s] && G.claims.ans[s] === undefined) return Object.assign({own:false}, G.claims.opt[s]);
  return null;
}
/* 現在在等哪幾個人 */
export function waiting(G){
  if(G.phase === "discard") return [G.turn];
  if(G.phase === "claim") return [0, 1, 2, 3].filter(s => G.claims.opt[s] && G.claims.ans[s] === undefined);
  return [];
}

/* ================= 動作 ================= */
export function act(M, G, s, a){
  const o = options(G, s);
  if(!o) return null;
  if(o.own){
    if(a.t === "discard"){
      const P = G.p[s], i = P.hand.indexOf(a.id);
      if(i < 0) return null;
      const ev = [], drawn = P.drew === a.id;
      P.hand.splice(i, 1); P.river.push(a.id); P.drew = null; P.pass = [];
      G.last = {id:a.id, from:s}; G.replacing = false; G.turns++;
      ev.push({e:"discard", seat:s, id:a.id, drawn});
      return ev.concat(openClaims(M, G, a.id, s, false));
    }
    if(a.t === "win" && o.win){
      const P = G.p[s];
      return finish(M, G, [{seat:s, self:true, tile:kindOf(P.drew), id:P.drew, from:s, onKong:G.replacing, last:left(G) === 0,
        first:G.calls === 0 && P.river.length === 0 && G.turns < 4 ? (s === G.dealer ? "tian" : "di") : null}]);
    }
    if(a.t === "kong"){
      const x = o.kong.find(y => y.k === a.k); if(!x) return null;
      const P = G.p[s], ids = P.hand.filter(id => kindOf(id) === a.k);
      G.calls++;
      if(x.t === "ankong"){
        for(const id of ids) P.hand.splice(P.hand.indexOf(id), 1);
        P.melds.push({t:"ankong", tiles:ids, from:s}); P.drew = null;
        const ev = [{e:"kong", seat:s, t:"ankong", tiles:ids, meld:P.melds.length - 1}];
        return ev.concat(draw(M, G, s, true));
      }
      const id = ids[0], m = P.melds.find(y => y.t === "pong" && kindOf(y.tiles[0]) === a.k);
      P.hand.splice(P.hand.indexOf(id), 1); m.t = "addkong"; m.tiles.push(id); P.drew = null;
      const ev = [{e:"kong", seat:s, t:"addkong", tiles:[id], meld:P.melds.indexOf(m)}];
      return ev.concat(openClaims(M, G, id, s, true));      /* 搶槓 */
    }
    return null;
  }
  /* 回應別人打的牌 */
  const C = G.claims;
  const ok = a.t === "pass" || a.t === "win" && o.win || a.t === "kong" && o.kong || a.t === "pong" && o.pong ||
    a.t === "chi" && o.chi.some(x => x[0] === a.pair[0] && x[1] === a.pair[1]);
  if(!ok) return null;
  C.ans[s] = a;
  if(a.t !== "win" && o.win) G.p[s].pass.push(kindOf(C.id));  /* 過水：這一輪不能再胡這張 */
  return settleClaims(M, G);
}
function openClaims(M, G, id, from, rob){
  const opt = {};
  for(let j = 1; j < 4; j++){
    const s = (from + j) % 4, o = claimOptions(G, s, id, from, rob);
    if(any(o)) opt[s] = o;
  }
  G.claims = {id, from, rob, opt, ans:{}};
  G.phase = "claim";
  if(!Object.keys(opt).length) return settleClaims(M, G);
  return [{e:"ask", seats:Object.keys(opt).map(Number)}];
}
/* 已經回答的人裡誰最大：胡 > 槓、碰 > 吃；兩家都要胡就給順位近的（截胡）。
   還沒回答的人如果可能贏過現在最大的，就繼續等；不可能的就不等他。 */
const rank = (t) => t === "win" ? 3 : t === "kong" || t === "pong" ? 2 : t === "chi" ? 1 : 0;
function settleClaims(M, G){
  const C = G.claims, order = [1, 2, 3].map(j => (C.from + j) % 4);
  let best = null;
  for(const s of order){ const a = C.ans[s]; if(a && rank(a.t) > (best ? rank(best.a.t) : 0)) best = {s, a}; }
  for(const s of order){
    const o = C.opt[s]; if(!o || C.ans[s] !== undefined) continue;
    const top = o.win ? 3 : o.kong || o.pong ? 2 : 1, have = best ? rank(best.a.t) : 0;
    if(top > have || top === have && order.indexOf(s) < order.indexOf(best.s)) return [];
  }
  G.claims = null;
  if(!best){
    if(C.rob) return draw(M, G, C.from, true);
    if(left(G) === 0) return finish(M, G, null);
    return draw(M, G, (C.from + 1) % 4, false);
  }
  const {s, a} = best, P = G.p[s], k = kindOf(C.id);
  if(a.t === "win") return finish(M, G, [{seat:s, self:false, tile:k, id:C.id, from:C.from, robKong:C.rob, last:!C.rob && left(G) === 0,
    first:G.calls === 0 && G.turns === 1 && C.from === G.dealer ? "di" : null}]);
  G.p[C.from].river.pop();
  G.calls++;
  const take = kinds => kinds.map(q => { const i = P.hand.findIndex(id => kindOf(id) === q); return P.hand.splice(i, 1)[0]; });
  const ids = take(a.t === "chi" ? a.pair : a.t === "pong" ? [k, k] : [k, k, k]);
  /* 吃：吃進來的那張擺中間（牌桌上的習慣）；碰、槓：照拿的順序 */
  const tiles = a.t === "chi" ? [ids[0], C.id, ids[1]] : [ids[0], C.id].concat(ids.slice(1));
  P.melds.push({t:a.t, tiles, from:C.from, got:C.id}); P.drew = null; P.pass = [];
  G.turn = s;
  const ev = [{e:a.t === "kong" ? "kong" : a.t, seat:s, t:a.t, tiles, got:C.id, from:C.from, meld:P.melds.length - 1}];
  if(a.t === "kong") return ev.concat(draw(M, G, s, true));
  G.phase = "discard";
  return ev.concat([{e:"turn", seat:s}]);
}
function draw(M, G, s, replace){
  const P = G.p[s], ev = [];
  G.turn = s; G.phase = "discard"; G.replacing = replace; P.pass = [];
  let id = replace ? G.wall[--G.tail] : G.wall[G.head++];
  ev.push({e:"draw", seat:s, id, replace});
  P.hand.push(id); P.drew = id;
  while(isFlower(kindOf(id))){
    P.hand.pop(); P.flowers.push(id);
    const fw = flowerWin(G);
    if(fw){ P.drew = null; ev.push({e:"flower", seat:s, tiles:[id], got:[]}); return ev.concat(finish(M, G, fw)); }
    const nid = G.wall[--G.tail];
    ev.push({e:"flower", seat:s, tiles:[id], got:[nid]});
    P.hand.push(nid); P.drew = nid; id = nid; G.replacing = true;
  }
  ev.push({e:"turn", seat:s});
  return ev;
}

/* ================= 一局結束 ================= */
function finish(M, G, wins){
  G.phase = "over"; G.claims = null;
  const delta = [0, 0, 0, 0];
  if(!wins){
    G.result = {draw:true, delta, wins:[]};
  }else{
    const out = [];
    for(const w of wins){
      const sc = score(G, w), pay = [];
      const payers = w.self ? [0, 1, 2, 3].filter(s => s !== w.seat) : [w.from];
      for(const s of payers){
        const extra = [];
        if(s === G.dealer) extra.push(["莊家", TAI.dealer]);
        if((s === G.dealer || w.seat === G.dealer) && G.streak) extra.push(["連" + G.streak + "拉" + G.streak, TAI.streak * G.streak]);
        const tai = sc.tai + extra.reduce((a, x) => a + x[1], 0), pts = M.base + M.unit * tai;
        delta[s] -= pts; delta[w.seat] += pts;
        pay.push({seat:s, tai, extra, pts});
      }
      out.push(Object.assign({}, w, {list:sc.list, tai:sc.tai, shape:sc.shape, pay}));
    }
    G.result = {draw:false, wins:out, delta};
  }
  for(let s = 0; s < 4; s++) M.scores[s] += delta[s];
  M.log.push({hand:G.hand, round:G.round, dealer:G.dealer, streak:G.streak, delta, win:wins ? wins[0].seat : -1, self:wins ? !!wins[0].self : false, from:wins ? wins[0].from : -1, tai:wins ? G.result.wins[0].tai : 0});
  return [{e:"over", result:G.result}];
}
/* 下一局：莊家胡或流局就連莊，否則下莊；四個人都做過莊換下一圈 */
export function nextHand(M, G){
  const keep = G.result.draw || G.result.wins.some(w => w.seat === G.dealer);
  M.hand++;
  if(keep) M.streak++;
  else{
    M.streak = 0; M.dealer = (M.dealer + 1) % 4;
    if(M.dealer === M.first){ M.round++; if(M.round >= M.rounds) M.over = true; }
  }
  return !M.over;
}

/* ================= 電腦怎麼打 ================= */
/* 看得到的牌：自己的手、每個人亮出來的、河裡的 */
export function seen(G, s){
  const c = counts(G.p[s].hand);
  for(const P of G.p){
    for(const m of P.melds) for(const id of m.tiles) if(m.t !== "ankong" || P === G.p[s]) c[kindOf(id)]++;
    for(const id of P.river) c[kindOf(id)]++;
  }
  return c;
}
function ukeire(c, melds, vis, sh){
  let n = 0;
  for(let k = 0; k < NK; k++){
    const rest = 4 - vis[k]; if(rest <= 0) continue;
    /* 跟手上的牌八竿子打不著的不用算：只會是孤張 */
    if(!c[k] && !(k < 27 && ((k % 9 > 0 && c[k - 1]) || (k % 9 < 8 && c[k + 1]) || (k % 9 > 1 && c[k - 2]) || (k % 9 < 7 && c[k + 2])))) continue;
    c[k]++; if(shanten(c, melds) < sh) n += rest; c[k]--;
  }
  return n;
}
/* 打哪張：先看向聽，再看進張，最後看安全與留著有沒有用。回傳每一種的評分，提示也用它 */
export function rate(G, s){
  const P = G.p[s], c = counts(P.hand), vis = seen(G, s), m = P.melds.length, out = [];
  const danger = [0, 1, 2, 3].filter(t => t !== s && (G.p[t].melds.length >= 3 || left(G) < 24 && G.p[t].melds.length >= 2));
  for(let k = 0; k < NK; k++){
    if(!c[k]) continue;
    c[k]--;
    const sh = shanten(c, m), uk = sh <= 4 ? ukeire(c, m, vis, sh) : 0;
    let keep = 0;
    if(k >= 27){ const seatWind = 27 + (s - G.dealer + 4) % 4;
      keep = c[k] ? 1.5 : (k >= 31 || k === seatWind || k === 27 + G.round) ? .4 : 0; if(vis[k] >= 3) keep = 0; }
    else{ const n = k % 9; keep = .5 + Math.min(n, 8 - n) * .12; }
    let risk = 0;
    for(const t of danger) if(!G.p[t].river.some(id => kindOf(id) === k)) risk += (k < 27 ? 1.2 : .6) * (4 - vis[k] > 0 ? 1 : .2);
    c[k]++;
    out.push({k, sh, uk, v:-sh * 100 + uk * 1.4 - keep * 3 - risk * (sh >= 2 ? 9 : 2.5)});
  }
  out.sort((a, b) => b.v - a.v);
  return out;
}
export function think(G, s){
  const o = options(G, s); if(!o) return null;
  const P = G.p[s];
  if(o.win) return {t:"win"};
  if(o.own){
    for(const x of o.kong){
      const c = counts(P.hand), m = P.melds.length, sh = shanten(c, m);
      if(x.t === "ankong"){ c[x.k] -= 4; if(shanten(c, m + 1) <= sh) return {t:"kong", k:x.k}; }
      else{ c[x.k]--; if(shanten(c, m) <= sh) return {t:"kong", k:x.k}; }
    }
    const best = rate(G, s)[0];
    const same = P.hand.filter(id => kindOf(id) === best.k);
    return {t:"discard", id:same.indexOf(P.drew) >= 0 ? P.drew : same[0]};
  }
  const k = kindOf(G.claims.id), c = counts(P.hand), m = P.melds.length, now = shanten(c, m);
  const seatWind = 27 + (s - G.dealer + 4) % 4, good = k >= 31 || k === seatWind || k === 27 + G.round;
  const after = use => {                          /* 拿走 use、多一組面子、再打掉最沒用的一張 */
    for(const q of use) c[q]--;
    let b = 9; for(let q = 0; q < NK; q++) if(c[q]){ c[q]--; b = Math.min(b, shanten(c, m + 1)); c[q]++; }
    for(const q of use) c[q]++;
    return b;
  };
  if(o.kong && shanten((c[k] -= 3, c), m + 1) <= now){ c[k] += 3; return {t:"kong"}; } else if(o.kong) c[k] += 3;
  if(o.pong){ const a = after([k, k]); if(a < now || good && a <= now) return {t:"pong"}; }
  if(o.chi && o.chi.length){
    let b = null; for(const p of o.chi){ const a = after(p); if(a < now && (!b || a < b.a)) b = {a, p}; }
    if(b && (m > 0 || now <= 3)) return {t:"chi", pair:b.p};
  }
  return {t:"pass"};
}
/* 理牌：萬筒條字，照種類再照編號 */
export const sortHand = ids => ids.slice().sort((a, b) => kindOf(a) - kindOf(b) || a - b);
