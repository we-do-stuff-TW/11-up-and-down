// ⚠️ 由 scripts/mahjong_sync.py 從 docs/mahjong/veil.js 複製，不要手改
/* ============================================================
   台灣麻將 — 每個座位看得到什麼
   ------------------------------------------------------------
   連線時整副牌只在伺服器上。這支有兩半，伺服器與網頁用同一份：
   · 遮（伺服器）：cloakGame／cloakEvent 把牌局轉成「你永遠是 0 號」、看不到的牌一律寫成 -1。
   · 補（網頁）：牌桌要 144 張有編號的牌才擺得出來，所以看不到的牌先隨便給一個還沒出現的編號；
     哪天翻開了，uncover() 把「擺在那裡的那張」跟「真正的那張」對調。兩張都還蓋著，對調看不出來。

   跟 engine.js 一樣是純函式：不准出現 window、document、Date.now()。
   ============================================================ */
"use strict";
import { kindOf } from "./engine.js";

const rot = (s, me) => s < 0 ? s : (s - me + 4) % 4;
const around = (a, me) => [0, 1, 2, 3].map(i => a[(i + me) % 4]);
const hide = a => a.map(() => -1);

/* ================= 遮 ================= */
/* 引擎吐出來的一件事 → 座位 me 看得到的樣子。
   ask（誰可以吃碰胡這張）回 null：等於告訴全桌誰手上有對子，誰都不給——輪到你選的時候寫在你自己那份 claims 裡 */
export function cloakEvent(ev, me){
  if(ev.e === "ask") return null;
  const o = Object.assign({}, ev), mine = ev.seat === me;
  if(ev.seat !== undefined) o.seat = rot(ev.seat, me);
  if(ev.from !== undefined) o.from = rot(ev.from, me);
  if(ev.e === "take" && !mine) o.tiles = hide(ev.tiles);
  if(ev.e === "flower" && !mine) o.got = hide(ev.got);
  if(ev.e === "draw" && !mine) o.id = -1;
  if(ev.e === "kong" && ev.t === "ankong" && !mine) o.tiles = hide(ev.tiles);
  if(ev.e === "over"){ o.result = cloakResult(ev.result, me); o.show = (ev.show || []).map(x => Object.assign({}, x, {seat:rot(x.seat, me)})); }
  return o;
}
function cloakResult(r, me){
  return r && {draw:r.draw, delta:around(r.delta, me),
    wins:r.wins.map(w => Object.assign({}, w, {seat:rot(w.seat, me), from:rot(w.from, me), pay:w.pay.map(p => Object.assign({}, p, {seat:rot(p.seat, me)}))}))};
}
/* 胡的人把牌攤開：手牌、暗槓。只有他，其他三家的牌到最後都不翻 */
export const showOf = G => G.result && !G.result.draw ? G.result.wins.map(w => ({seat:w.seat, hand:G.p[w.seat].hand.slice(), melds:G.p[w.seat].melds.map(m => m.tiles.slice())})) : [];

/* 整桌的現況。只挑看得到的欄位抄出來，不是抄全部再刪：引擎以後多一個欄位，忘了處理就是漏給人看 */
export function cloakGame(M, G, me){
  const open = new Set(G.phase === "over" && !G.result.draw ? G.result.wins.map(w => w.seat) : []), C = G.claims;
  const opt = C && C.opt[me], ans = C && C.ans[me];
  return {
    M:{base:M.base, unit:M.unit, rounds:M.rounds, round:M.round, hand:M.hand, streak:M.streak, dealer:rot(M.dealer, me), first:rot(M.first, me), over:M.over, scores:around(M.scores, me),
      log:M.log.map(l => Object.assign({}, l, {dealer:rot(l.dealer, me), delta:around(l.delta, me), win:rot(l.win, me), from:rot(l.from, me)}))},
    G:{head:G.head, tail:G.tail, dice:G.dice, dealer:rot(G.dealer, me), streak:G.streak, round:G.round, hand:G.hand, turn:rot(G.turn, me), phase:G.phase,
      last:G.last && {id:G.last.id, from:rot(G.last.from, me)},
      claims:C && {id:C.id, from:rot(C.from, me), rob:C.rob, opt:opt ? {0:opt} : {}, ans:ans === undefined || !ans ? {} : {0:ans}},
      replacing:G.replacing, turns:G.turns, calls:G.calls, result:cloakResult(G.result, me),
      p:around(G.p, me).map((P, r) => {
        const see = r === 0 || open.has((r + me) % 4);
        return {hand:see ? P.hand.slice() : hide(P.hand), drew:P.drew === null ? null : see ? P.drew : -1, flowers:P.flowers.slice(), river:P.river.slice(), pass:r ? [] : P.pass.slice(),
          melds:P.melds.map(m => ({t:m.t, from:m.from === undefined ? undefined : rot(m.from, me), got:m.got, tiles:see || m.t !== "ankong" ? m.tiles.slice() : hide(m.tiles)}))};
      })}
  };
}

/* ================= 補 ================= */
const shuffle = (a, rnd) => { for(let i = a.length - 1; i > 0; i--){ const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
/* 看得到的都在原位，-1 補成還沒出現過的編號 → 引擎與牌桌認得的完整一桌 */
export function fill(view, rnd){
  rnd = rnd || Math.random;
  const G = JSON.parse(JSON.stringify(view.G)), used = new Set();
  for(const P of G.p) for(const id of P.hand.concat(P.flowers, P.river, ...P.melds.map(m => m.tiles))) if(id >= 0) used.add(id);
  if(G.claims && G.claims.id >= 0) used.add(G.claims.id);
  const pool = shuffle(Array.from({length:144}, (_, i) => i).filter(i => !used.has(i)), rnd), out = a => a.map(id => id < 0 ? pool.pop() : id);
  for(const P of G.p){ P.hand = out(P.hand); if(P.drew === -1) P.drew = P.hand[P.hand.length - 1]; for(const m of P.melds) m.tiles = out(m.tiles); }
  /* 牆上只有 head～tail 還在；拿走的那幾格放看得到的牌，湊滿 144 個不重複的編號 */
  const live = pool.splice(0, G.tail - G.head), gone = pool.concat([...used]);
  for(const P of G.p) for(const id of P.hand.concat(...P.melds.map(m => m.tiles))) if(!used.has(id)) gone.push(id);
  G.wall = gone.splice(0, G.head).concat(live, gone);
  return G;
}
/* 桌上已經擺著 D，現況 view 是演完之後的樣子：看不到的牌照 D 現在的編號填，兩邊就是同一桌。
   張數對不起來回 null＝漏演了什麼，呼叫的人改用 fill() 整桌重擺 */
export function dress(view, D){
  const G = JSON.parse(JSON.stringify(view.G));
  if(D.head !== G.head || D.tail !== G.tail) return null;
  G.wall = D.wall.slice();
  for(let r = 0; r < 4; r++){
    const P = G.p[r], row = D.hand[r].concat(D.drawn[r] === null ? [] : [D.drawn[r]]);
    if(row.length !== P.hand.length || D.melds[r].length !== P.melds.length || D.flowers[r].length !== P.flowers.length || D.river[r].length !== P.river.length) return null;
    if(P.hand.some(id => id < 0)){ P.hand = row; P.drew = P.drew === null ? null : D.drawn[r]; }
    P.melds.forEach((m, i) => { if(m.tiles.some(id => id < 0)) m.tiles = D.melds[r][i].slice(); });
  }
  return G;
}

/* 兩張蓋著的牌對調編號（D＝牌桌現在擺成什麼樣）。牌桌自己的 swap() 會連那兩張的位置、還沒走完的路一起換 */
export function swapIds(D, a, b){
  const f = L => { for(let i = 0; i < L.length; i++){ if(L[i] === a) L[i] = b; else if(L[i] === b) L[i] = a; } };
  f(D.wall); f(D.drawn); for(const h of D.hand) f(h); for(const ms of D.melds) for(const m of ms) f(m);
}
/* 演這件事之前，把這件事裡翻開來的牌換到「該從那裡拿出來」的位置；回傳一件編號都齊的事，牌桌照演。
   別人從手上拿出來的牌（打、吃、碰、花）隨便挑一張：他手牌的順序我們本來就看不到，挑哪一張都是猜，不洩漏東西 */
export function uncover(D, ev, swap, rnd){
  rnd = rnd || Math.random;
  const o = Object.assign({}, ev), r = ev.seat, put = (at, id) => { if(at !== id) swap(at, id); };
  const fromHand = (ids, first) => {
    const done = [];
    for(const id of ids){
      const row = D.hand[r].concat(D.drawn[r] === null ? [] : [D.drawn[r]]).filter(x => done.indexOf(x) < 0);
      let at; if(first && D.drawn[r] !== null && done.indexOf(D.drawn[r]) < 0) at = D.drawn[r];
      else{ const h = D.hand[r].filter(x => done.indexOf(x) < 0), q = h.length ? h : row; at = q[Math.floor(rnd() * q.length)]; }
      first = false;
      if(id >= 0){ put(at, id); done.push(id); } else done.push(at);
    }
    return done;
  };
  switch(ev.e){
    case "take": if(!r) ev.tiles.forEach((id, i) => put(D.wall[D.head + i], id)); break;
    case "draw": if(!r) put(ev.replace ? D.wall[D.tail - 1] : D.wall[D.head], ev.id); break;
    case "flower":
      if(r) o.tiles = fromHand(ev.tiles, !ev.initial);
      else ev.got.forEach((id, i) => put(D.wall[D.tail - 1 - i], id));
      break;
    case "discard": if(r) fromHand([ev.id], ev.drawn); break;
    case "chi": case "pong": case "kong":
      if(r){ const ids = fromHand(ev.tiles.filter(id => id !== ev.got || id < 0), ev.got === undefined); if(ev.t === "ankong") o.tiles = ids; }
      break;
    case "over":
      for(const s of ev.show || []) if(s.seat){
        const w = ev.result.wins.find(x => x.seat === s.seat), h = D.hand[s.seat]; let rest = s.hand.slice();
        s.melds.forEach((m, i) => m.forEach((id, n) => put(D.melds[s.seat][i][n], id)));
        if(D.drawn[s.seat] !== null){ const last = w.self && w.id !== undefined ? w.id : rest[rest.length - 1]; put(D.drawn[s.seat], last); rest = rest.filter(x => x !== last); }
        rest.sort((a, b) => kindOf(a) - kindOf(b) || a - b).forEach((id, k) => put(h[k], id));
      }
      break;
  }
  return o;
}

/* ================= 演多久 =================
   伺服器要知道「大家大概什麼時候看完」：吃碰的倒數從那時候起算，不然一長串電腦打完，倒數已經過了一半。
   數字是照 table.js 裡的 wait() 加起來、除以普通速度 1.1；慢一點點沒關係，倒數只會變寬鬆 */
const SPAN = {wall:3900, take:125, sort:800, turn:0, draw:350, discard:440, chi:740, pong:740, kong:740, over:2600};
export const THINK = {discard:480, claim:260};                 /* 電腦想一下 */
export function span(ev, bot){ return (ev.e === "flower" ? 660 + ev.tiles.length * 160 : SPAN[ev.e] || 0) + (bot ? ev.e === "discard" ? THINK.discard : /^(chi|pong|kong)$/.test(ev.e) ? THINK.claim : 0 : 0); }
