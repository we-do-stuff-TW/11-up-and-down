// 台灣十六張的規則引擎：node scripts/mahjong_test.mjs [每份幾局=150]
// 兩種驗法：① 自己排的牌，台數要算對；② 電腦對打幾百局，每一步都查「牌有沒有多有沒有少、分數加起來是不是零」。
// 抓不到的：畫面演得對不對（那要開瀏覽器）、台數表是不是你們家那一套（那是約定，不是對錯）。
import { Worker, isMainThread, workerData, parentPort } from "node:worker_threads";
import * as E from "../docs/mahjong/engine.js";
const N = +(process.argv[2] || 150), PARTS = 8;

function play(seed){
  const M = E.newMatch({seed, rounds:1}), st = {hands:0, draw:0, self:0, tai:[], calls:0, turns:0, maxRiver:0, names:{}};
  for(;;){
    let {G, ev} = E.startHand(M);
    let guard = 0;
    while(G.phase !== "over"){
      if(++guard > 900) throw new Error(`種子 ${seed} 第 ${M.hand} 局：九百步還沒完`);
      const w = E.waiting(G);
      if(!w.length) throw new Error(`種子 ${seed}：沒有人在動，phase=${G.phase}`);
      const s = w[0], a = E.think(G, s), out = E.act(M, G, s, a);
      if(!out) throw new Error(`種子 ${seed}：電腦想做的事引擎不收 ${JSON.stringify(a)}`);
      const all = G.wall.slice(G.head, G.tail);
      for(const P of G.p){ all.push(...P.hand, ...P.flowers, ...P.river); for(const m of P.melds) all.push(...m.tiles); st.maxRiver = Math.max(st.maxRiver, P.river.length); }
      if(all.length !== 144 || new Set(all).size !== 144) throw new Error(`種子 ${seed}：牌的總數變成 ${all.length}（不重複 ${new Set(all).size}）`);
      G.p.forEach((P, i) => { const n = P.hand.length + 3 * P.melds.length, mine = G.phase === "discard" && G.turn === i;
        if(G.phase !== "over" && n !== (mine ? 17 : 16) && !(G.claims && G.claims.rob && i === G.claims.from)) throw new Error(`種子 ${seed}：座位 ${i} 有 ${n} 張（${G.phase}）`); });
    }
    const r = G.result; st.hands++; st.turns += G.turns; st.calls += G.calls;
    if(r.delta.reduce((a, b) => a + b, 0) !== 0) throw new Error(`種子 ${seed}：輸贏加起來不是零 ${r.delta}`);
    if(!r.draw) for(const w of r.wins){ const n = E.tally(w); for(const p of w.pay){ const e = n.extra.find(x => x.seat === p.seat).list.reduce((a, x) => a + x[1], 0); if(n.tai + e !== p.tai || p.pts !== M.base + M.unit * p.tai) throw new Error(`種子 ${seed}：畫面的台 ${n.tai}+${e} 對不上實付 ${p.tai}`); }
      if(!w.flowers){ const P = G.p[w.seat], need = P.hand.map(E.kindOf).concat(w.self ? [] : [w.tile]).sort((a, b) => a - b).join(); if((w.shape || []).flat().sort((a, b) => a - b).join() !== need) throw new Error(`種子 ${seed}：結算擺的牌跟手上的不一樣`); } }
    if(r.draw) st.draw++; else for(const w of r.wins){ if(w.self) st.self++; st.tai.push(w.tai); for(const [n] of w.list) st.names[n] = (st.names[n] || 0) + 1; }
    if(!E.nextHand(M, G)) break;
  }
  return st;
}
if(!isMainThread){
  const out = []; let t = Date.now();
  for(let i = workerData.from; i < workerData.to; i++) out.push(play(i));
  parentPort.postMessage({out, ms:Date.now() - t});
}else{
  let bad = 0;
  const ok = (n, c, x) => { if(!c) bad++; console.log((c ? "  ✓ " : "  ✗ ") + n + (c ? "" : "　→ " + x)); };
  /* 用「一二三萬 東東東」這種寫法排牌 */
  const parse = str => { const c = {}, out = []; for(const w of str.split(/\s+/).filter(Boolean)){
      const m = w.match(/^(\d+)([mps])$/), ks = m ? [...m[1]].map(d => +d - 1 + "mps".indexOf(m[2]) * 9) : [...w].map(x => 27 + "東南西北中發白".indexOf(x));
      for(const k of ks){ c[k] = (c[k] || 0); out.push(k * 4 + c[k]++); } } return out; };
  const mk = (hand, o) => { o = o || {}; const p = [0,1,2,3].map(() => ({hand:[], melds:[], flowers:[], river:[1], pass:[], drew:null}));
    p[o.seat || 0].hand = parse(hand); p[o.seat || 0].melds = o.melds || []; p[o.seat || 0].flowers = o.flowers || [];
    return {dealer:o.dealer === undefined ? 3 : o.dealer, streak:o.streak || 0, round:o.round || 0, p}; };
  const K = s => E.kindOf(parse(s)[0]);
  const names = r => r.list.map(x => x[0] + x[1]).join("、");
  const t = (label, G, w, want) => { const r = E.score(G, Object.assign({seat:0, from:1}, w)); ok(`${label}：${want}`, names(r) === want, names(r)); };
  console.log("算台");
  t("平胡", mk("123m 456m 789m 234p 5p 67s 5p"), {tile:K("8s"), self:false}, "平胡2、門清1");
  t("平胡遇到自摸就沒有", mk("123m 456m 789m 234p 55p 678s"), {tile:K("8s"), self:true}, "門清自摸3");
  t("嵌張", mk("123m 456m 789m 234p 55p 68s"), {tile:K("7s"), self:false}, "嵌張1、門清1");
  t("邊張", mk("123m 456m 789m 234p 55p 12s"), {tile:K("3s"), self:false}, "邊張1、門清1");
  t("單吊", mk("123m 456m 789m 234p 678s 東"), {tile:K("東"), self:false}, "單吊1、門清1");
  t("6789 聽兩張也是單吊，不算平胡", mk("123m 456m 789m 234p 678s 9s"), {tile:K("9s"), self:false}, "門清1");
  t("對對：別人打的那刻不算暗刻", mk("111m 222m 333p 44p 55s 777s"), {tile:K("4p"), self:false}, "碰碰胡4、四暗刻5、門清1");
  t("五暗刻自摸", mk("111m 222m 333p 444p 777s 55s"), {tile:K("4p"), self:true}, "碰碰胡4、五暗刻8、門清自摸3");
  t("大三元", mk("中中中 發發發 白白白 234p 55s 67s"), {tile:K("8s"), self:false}, "大三元8、三暗刻2、門清1");
  t("小三元", mk("中中中 發發發 白白 234p 567p 67s"), {tile:K("8s"), self:false}, "小三元4、門清1");
  t("小四喜混一色", mk("東東東 南南南 西西西 北北 234p 67p"), {tile:K("8p"), self:false}, "小四喜8、三暗刻2、混一色4、門清1");
  t("清一色", mk("123m 345m 567m 789m 99m 34m"), {tile:K("2m"), self:false}, "平胡2、清一色8、門清1");
  t("嚦咕嚦咕", mk("11m 33m 55p 77p 99p 22s 44s 東東"), {tile:K("東"), self:false}, "嚦咕嚦咕8、門清1");
  t("圈風門風是同一張算兩台", mk("東東東 123m 456m 789p 55s 67s", {dealer:0}), {tile:K("8s"), self:false}, "圈風東1、門風東1、門清1、莊家1");
  { const G = mk("5p", {melds:[["1m","1m","1m"],["2p","2p","2p"],["3s","3s","3s"],["7s","7s","7s"],["9m","9m","9m"]].map(x => ({t:"pong", tiles:parse(x.join(" "))}))});
    t("全求人", G, {tile:K("5p"), self:false}, "碰碰胡4、全求人2"); }
  { const G = mk("123m 456m 789m 234p 55p 67s", {flowers:[136, 140, 141], dealer:0}); t("正花：東家 1 號花兩張", G, {tile:K("8s"), self:false}, "門清1、正花2、莊家1"); }
  { const G = mk("123m 456m 789m 234p 55p 67s", {flowers:[136, 137, 138, 139]}); t("四季花一組", G, {tile:K("8s"), self:false}, "門清1、春夏秋冬2"); }
  console.log("給人看的台數");
  { const pay = (seat, extra) => ({seat, extra, tai:2 + extra.reduce((a, x) => a + x[1], 0)}), D = ["莊家", 1], S = ["連1拉1", 2], sh = w => { const n = E.tally(w); return n.tai + "｜" + n.list.map(x => x[0]).join("、") + "｜" + n.extra.map(x => x.seat + ":" + x.list.map(y => y[0]).join("+")).join(" "); };
    const a = {list:[["自摸", 1], ["中洞", 1]], tai:2, pay:[pay(1, [D, S]), pay(2, []), pay(3, [])]}; ok("別人自摸、我坐莊連一：只有莊家那一欄多", sh(a) === "2｜自摸、中洞｜1:莊家+連1拉1 2: 3:", sh(a));
    const b = {list:[["莊家", 1], ["自摸", 1]], tai:2, pay:[pay(1, [S]), pay(2, [S]), pay(3, [S])]}; ok("莊家自摸連一：三家都多，併進總數", sh(b) === "4｜莊家、自摸、連1拉1｜1: 2: 3:", sh(b));
    const c = {list:[["門清", 2]], tai:2, pay:[pay(1, [D])]}; ok("莊家放槍：只有一家付，併進總數", sh(c) === "3｜門清、莊家｜1:", sh(c)); }
  { const g = (h, w) => { const r = E.score(mk(h), Object.assign({seat:0, from:1}, w)); return (r.shape || []).map(x => x.map(E.KIND_NAME).join("")).join(" "); };
    const a = g("123m 456m 789m 234p 5p 67s 5p", {tile:K("8s"), self:false}); ok("結算照拆法擺：順子在前、將在後", a.split(" ").length === 6 && a.endsWith("五筒五筒"), a);
    const b = g("11m 33m 55p 77p 99p 22s 44s 東東", {tile:K("東"), self:false}); ok("嚦咕嚦咕擺成七對加一刻", b.split(" ").length === 8, b); }
  console.log("聽牌");
  const W = s => E.waits(E.counts(parse(s)), 0).map(E.KIND_NAME).join("");
  ok("兩面", W("123m 456m 789m 234p 55p 67s") === "五條八條", W("123m 456m 789m 234p 55p 67s"));
  ok("三面", W("123m 456m 789m 55p 34567s") === "二條五條八條", W("123m 456m 789m 55p 34567s"));
  ok("自己拿滿四張的不算聽", W("1111m 234m 456p 789p 222s") === "四萬", W("1111m 234m 456p 789p 222s"));
  ok("八對聽", W("11m 33m 55p 77p 99p 22s 44s 東東").length === 16, W("11m 33m 55p 77p 99p 22s 44s 東東"));
  console.log(`電腦對打（${PARTS} 份同時跑，每份 ${N} 場一圈）`);
  const rs = await Promise.all(Array.from({length:PARTS}, (_, i) => new Promise((res, rej) => {
    const w = new Worker(new URL(import.meta.url), {workerData:{from:1 + i * N, to:1 + (i + 1) * N}, argv:[N]}); w.on("message", res); w.on("error", rej); })));
  const all = rs.flatMap(r => r.out), sum = f => all.reduce((a, x) => a + f(x), 0), H = sum(x => x.hands), tai = all.flatMap(x => x.tai).sort((a, b) => a - b), nm = {};
  for(const x of all) for(const k in x.names) nm[k] = (nm[k] || 0) + x.names[k];
  ok(`${H} 局都打得完、牌沒多沒少、輸贏加起來是零`, true);
  console.log(`    流局 ${(sum(x => x.draw) / H * 100).toFixed(1)}%　自摸佔 ${(sum(x => x.self) / tai.length * 100).toFixed(1)}%　平均 ${(sum(x => x.turns) / H).toFixed(1)} 張打完一局　台數中位 ${tai[tai.length >> 1]}、最大 ${tai[tai.length - 1]}　一家最多打出 ${Math.max(...all.map(x => x.maxRiver))} 張　最慢一份 ${(Math.max(...rs.map(r => r.ms)) / 1000).toFixed(1)}s`);
  console.log("    出現過的台：" + Object.entries(nm).sort((a, b) => b[1] - a[1]).map(x => x[0] + " " + x[1]).join("、"));
  console.log(bad ? `✗ ${bad} 條沒過` : "✓ 全過"); process.exit(bad ? 1 : 0);
}
