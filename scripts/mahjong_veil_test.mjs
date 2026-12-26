// 每個座位看得到什麼：node scripts/mahjong_veil_test.mjs [幾局]
//
// 四個座位同時各看各的，電腦打完幾百局，每一件事都檢查：
//   一、遮：你那一份裡（現況＋事件）出現的牌，每一張都是你本來就該看到的；沒有 ask、沒有種子、沒有牌牆、沒有別人的過水
//   二、補：照事件一件一件擺，看得到的跟引擎一模一樣、144 個編號不重不漏；對調的兩張都還蓋著（不然畫面上會看到牌自己變臉）
//   三、中途整桌重擺（重新整理）也一樣
// 抓不到的：牌桌的動畫（那是 mahjong_net_play 用真瀏覽器對帳的事）。
import * as E from "../docs/mahjong/engine.js";
import { cloakEvent, cloakGame, showOf, fill, dress, swapIds, uncover } from "../docs/mahjong/veil.js";
const N = +process.argv[2] || 400, bad = new Map(); let checks = 0;
const ok = (c, m) => { checks++; if(!c) bad.set(m, (bad.get(m) || 0) + 1); };
const rnd = E.rng(20261226), order = (a, b) => E.kindOf(a) - E.kindOf(b) || a - b;

/* 牌桌的 D 怎麼變：跟 table.js 的 play() 同一套（那支要 three，node 載不動）。真瀏覽器那邊另外有 audit() 對帳 */
const fresh = G => ({wall:G.wall.slice(), head:0, tail:144, hand:[[], [], [], []], drawn:[null, null, null, null], melds:[[], [], [], []], flowers:[[], [], [], []], river:[[], [], [], []]});
function insert(D, r){ if(D.drawn[r] === null) return; D.hand[r].push(D.drawn[r]); D.drawn[r] = null; if(!r) D.hand[0].sort(order); }
const pull = (D, r, id) => { if(D.drawn[r] === id){ D.drawn[r] = null; return true; } const i = D.hand[r].indexOf(id); if(i < 0) throw new Error("手上沒有這張 " + r + " " + id); D.hand[r].splice(i, 1); return false; };
function step(D, ev, dealer){
  const r = ev.seat;
  if(ev.e === "take"){ ev.tiles.forEach(() => D.hand[r].push(D.wall[D.head++])); if(ev.round === 4) D.drawn[r] = D.hand[r].pop(); }
  if(ev.e === "sort"){ const h = D.hand[0]; if(D.drawn[0] !== null){ h.push(D.drawn[0]); D.drawn[0] = h.pop(); } h.sort(order); }
  if(ev.e === "flower"){ ev.tiles.forEach(id => { pull(D, r, id); D.flowers[r].push(id); }); ev.got.forEach(() => { const id = D.wall[--D.tail]; if(!ev.initial) D.drawn[r] = id; else D.hand[r].push(id); }); if(ev.initial && r === dealer && D.drawn[r] === null && D.hand[r].length === 17) D.drawn[r] = D.hand[r].pop(); }
  if(ev.e === "draw") D.drawn[r] = ev.replace ? D.wall[--D.tail] : D.wall[D.head++];
  if(ev.e === "discard"){ pull(D, r, ev.id); D.river[r].push(ev.id); insert(D, r); }
  if(/^(chi|pong|kong)$/.test(ev.e)){
    if(ev.t === "addkong"){ if(!pull(D, r, ev.tiles[0])) insert(D, r); D.melds[r][ev.meld].push(ev.tiles[0]); return; }
    if(ev.got !== undefined) D.river[ev.from].pop(); ev.tiles.forEach(id => { if(id !== ev.got) pull(D, r, id); }); insert(D, r); D.melds[r].push(ev.tiles.slice());
  }
}
/* 座位 me 現在該看得到的牌（用引擎的真相算） */
function visible(G, me){
  const v = new Set(G.p[me].hand);
  G.p.forEach((P, s) => { P.flowers.concat(P.river).forEach(x => v.add(x)); P.melds.forEach(m => { if(m.t !== "ankong" || s === me) m.tiles.forEach(x => v.add(x)); }); });
  if(G.claims) v.add(G.claims.id);
  if(G.phase === "over" && !G.result.draw) for(const w of G.result.wins){ G.p[w.seat].hand.forEach(x => v.add(x)); G.p[w.seat].melds.forEach(m => m.tiles.forEach(x => v.add(x))); if(w.id !== undefined && w.id !== null) v.add(w.id); }
  return v;
}
/* 一份東西裡每一個像牌的編號：id、tiles、got、hand、river、flowers、drew、show。種類（tile、shape、k、pair）另外看 */
function ids(o, out = [], key = ""){
  if(Array.isArray(o)){ if(/^(tiles|got|hand|river|flowers|melds|wall|show)$/.test(key)) o.forEach(x => typeof x === "number" ? x >= 0 && out.push(x) : ids(x, out, key)); else o.forEach(x => ids(x, out, key)); return out; }
  if(o && typeof o === "object") for(const k in o){ if(typeof o[k] === "number"){ if(/^(id|got|drew)$/.test(k) && o[k] >= 0) out.push(o[k]); } else ids(o[k], out, k); }
  return out;
}
const ALLOW_G = "calls,claims,dealer,dice,hand,head,last,p,phase,replacing,result,round,streak,tail,turn,turns", ALLOW_M = "base,dealer,first,hand,log,over,round,rounds,scores,streak,unit";
let hands = 0, kongs = 0, mids = 0, wins = 0, passed = 0;
for(let g = 0; hands < N; g++){
  const M = E.newMatch({seed:g + 1, dealer:g % 4, rounds:1});
  while(!M.over && hands < N){
    hands++; const wall = Array.from({length:144}, (_, i) => i); for(let i = 143; i > 0; i--){ const j = Math.floor(rnd() * (i + 1)); [wall[i], wall[j]] = [wall[j], wall[i]]; }
    const set = {wall, dice:[1, 2, 3].map(() => 1 + Math.floor(rnd() * 6))}, st = E.startHand(M, set), G = st.G; ok(G.wall.join() === wall.join() && G.dice.join() === set.dice.join(), "startHand 沒有照外面給的牌牆與骰子");
    const D = [0, 1, 2, 3].map(() => null), known = [0, 1, 2, 3].map(() => new Set());
    const show = evs => { for(const e of evs) if(e.e === "over") e.show = showOf(G); return evs; };
    const feed = evs => { for(let me = 0; me < 4; me++){
      const sees = visible(G, me), view = JSON.parse(JSON.stringify(cloakGame(M, G, me)));
      ok(Object.keys(view.G).sort().join() === ALLOW_G && Object.keys(view.M).sort().join() === ALLOW_M, "現況多了沒登記過的欄位");
      ok(ids(view.G).every(x => sees.has(x)), "現況裡有不該看到的牌"); ok(view.G.p.slice(1).every(P => !P.pass.length), "看得到別人的過水");
      ok(!view.G.claims || Object.keys(view.G.claims.opt).every(k => k === "0"), "看得到別人能不能吃碰");
      ok(JSON.stringify(E.options(view.G, 0)) === JSON.stringify(E.options(G, me)), "照自己那份算出來能做的事，跟引擎不一樣");
      for(const raw of evs){
        const ev = cloakEvent(raw, me); if(raw.e === "ask"){ ok(ev === null, "ask 沒擋掉"); continue; }
        ok(ids(ev).every(x => sees.has(x) || known[me].has(x)), "事件裡有不該看到的牌：" + raw.e); ids(ev).forEach(x => known[me].add(x));
        if(raw.e === "wall"){ D[me] = fresh({wall:Array.from({length:144}, (_, i) => i).sort(() => rnd() - .5)}); continue; }
        const d = D[me], face = new Set([...d.hand[0], ...d.drawn.slice(0, 1).filter(x => x !== null), ...d.river.flat(), ...d.flowers.flat(), ...d.melds.flatMap((ms, r) => ms.filter(m => !(r && m.shut)).flat())]);
        const out = uncover(d, ev, (a, b) => { ok(!face.has(a) && !face.has(b), "對調到看得見的牌：" + ev.e + (ev.t || "")); swapIds(d, a, b); }, rnd);
        ok(ids(out).every(x => x >= 0) && !(out.tiles || []).some(x => x < 0 && ev.e !== "take"), "補完還有沒編號的牌：" + ev.e);
        step(d, out, view.G.dealer); if(ev.e === "kong"){ kongs++; if(ev.t === "ankong") d.melds[ev.seat][d.melds[ev.seat].length - 1].shut = true; }
      }
      const d = D[me]; ok(new Set(d.wall).size === 144, "牌牆的編號重複了");
      const all = [...d.wall.slice(d.head, d.tail), ...d.hand.flat(), ...d.drawn.filter(x => x !== null), ...d.melds.flat(2), ...d.flowers.flat(), ...d.river.flat()];
      ok(all.length === 144 && new Set(all).size === 144, "桌上不是 144 張不重複的牌"); ok(d.head === G.head && d.tail === G.tail, "牌牆拿的張數不對");
      const same = (a, b) => a.slice().sort((x, y) => x - y).join() === b.slice().sort((x, y) => x - y).join();
      for(let r = 0; r < 4; r++){ const P = G.p[(r + me) % 4]; ok(d.river[r].join() === P.river.join(), "海底不一樣"); ok(same(d.flowers[r], P.flowers), "花不一樣");
        P.melds.forEach((m, i) => { if(m.t !== "ankong" || !r) ok(same(d.melds[r][i], m.tiles), "面子不一樣"); });
        ok(d.hand[r].length + (d.drawn[r] === null ? 0 : 1) === P.hand.length, "手牌張數不一樣"); }
      ok(same(d.hand[0].concat(d.drawn[0] === null ? [] : [d.drawn[0]]), G.p[me].hand), "自己的手牌不一樣"); if(G.phase !== "over") ok(d.drawn[0] === G.p[me].drew, "剛摸到的那張不一樣");
      const F = dress(view, d); ok(!!F, "對不起來"); if(F) ok(JSON.stringify(E.options(F, 0)) === JSON.stringify(E.options(G, me)) && ids(F).every(x => x >= 0), "補完之後能做的事不一樣");
      if(G.phase === "over" && !G.result.draw) for(const w of G.result.wins){ wins++; const r = (w.seat - me + 4) % 4; ok(same(d.hand[r].concat(d.drawn[r] === null ? [] : [d.drawn[r]]), G.p[w.seat].hand), "胡的人攤開來的牌不對"); if(r) ok(d.hand[r].every((x, i, h) => !i || order(h[i - 1], x) < 0), "攤開來沒有照順序"); if(w.self && w.id !== undefined) ok(d.drawn[r] === w.id, "自摸的那張不是最後摸的那張"); }
      if(rnd() < .06 && G.phase !== "over"){                 /* 重新整理：整桌重擺，接著演 */
        mids++; const f = fill(view, rnd); ok(new Set(f.wall).size === 144 && f.wall.length === 144, "重擺：牌牆不是 144 張");
        const n = fresh(f); n.head = f.head; n.tail = f.tail; f.p.forEach((P, r) => { n.drawn[r] = P.drew; n.hand[r] = P.hand.filter(x => x !== P.drew); n.flowers[r] = P.flowers.slice(); n.river[r] = P.river.slice(); n.melds[r] = P.melds.map(m => { const t = m.tiles.slice(); if(m.t === "ankong" && r) t.shut = true; return t; }); }); n.hand[0].sort(order); D[me] = n;
      }
    } };
    feed(show(st.ev));
    for(let i = 0; G.phase !== "over"; i++){ if(i > 900) throw new Error("打不完"); const s = E.waiting(G)[0], o = E.options(G, s); let a = E.think(G, s); if(!o.own && o.win && rnd() < .4){ a = {t:"pass"}; passed++; } else if(o.own && o.kong.length && rnd() < .7) a = {t:"kong", k:o.kong[0].k}; else if(!o.own && o.kong && rnd() < .6) a = {t:"kong"}; else if(!o.own && o.pong && rnd() < .3) a = {t:"pong"}; feed(show(E.act(M, G, s, a))); }
    E.nextHand(M, G);
  }
}
ok(kongs > 20 && mids > 50 && wins > 50 && passed > 5, "劇本太少：槓 " + kongs + "、重擺 " + mids + "、胡 " + wins + "、過水 " + passed);
if(bad.size){ for(const [m, n] of bad) console.log("✗ " + m + " ×" + n); process.exit(1); }
console.log(`✓ 四個座位各看 ${hands} 局、${checks} 項：看不到的都沒漏，補出來的桌面跟引擎一樣（槓 ${kongs}、重擺 ${mids}、胡 ${wins}）`);
