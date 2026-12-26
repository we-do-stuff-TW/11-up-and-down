/* ============================================================
   台灣麻將 — 照伺服器說的演
   ------------------------------------------------------------
   一條迴圈（pump）從頭跑到尾：有還沒演的事就一件一件演，演完了看「現在在等我嗎」。
   只有這條迴圈會動牌桌，所以不會有兩段動畫同時改同一張牌。

   任何時候都可以「整桌照現況重擺」（rebuild）：漏了事件、演到一半出錯、離開分頁太久、伺服器說我那一手不算，
   全部走這一條，不一個一個補。這是不會卡死的底：畫面錯了最多重擺一次，不會停在那裡。
   ============================================================ */
import * as E from "./engine.js";
import * as V from "./veil.js";
import { nap } from "./net.js";

const LAG_FAST = 2500, LAG_JUMP = 9000;             /* 落後多少就演快一點／直接跳到現在 */
const CAP = {wall:16000};                           /* 一件事最多演多久（毫秒，牆上的時間）；超過就不等了、重擺 */

/* NET＝net.js；TB＝牌桌（table.js；測試用紙上的）；ui＝介面：
     set(M, G, view)        現在這一局長這樣（名牌、分數、局數）
     before(ev, M)          這件事要演了（輪到誰、唸出來）
     ask(o, until, answer)  輪到你選；until＝伺服器時刻或 null；answer(a) 只叫一次
     closeAsk()             不用選了
     result(M, G)           這一局打完了；同一局可能叫好幾次（誰按過了會變）
     closeResult()          下一局要開始了 */
export function createOnline({NET, TB, ui, rate, hidden}){
  hidden = hidden || (() => false); rate = rate || (() => 1);
  let run = 0, shown = 0, match = null, G = null, M = null, optim = null, toss = null, redo = true, fresh = true, asked = -1, flying = -1, due = 0, changed = 0, tickAt = 0, bell = null, rang = false, tripped = 0;
  const O = {get shown(){ return shown; }, get G(){ return G; }, get asked(){ return asked; }, get running(){ return run > 0; }, rebuilds:0};
  const ring = () => { rang = true; if(bell){ const b = bell; bell = null; b(); } };
  const rest = () => rang ? Promise.resolve() : new Promise(r => { bell = r; });
  const close = () => { if(asked >= 0){ asked = -1; ui.closeAsk(); } };

  /* live＝從等人的房間看著牌局開始的：發牌要演。重新整理回來的不演，直接擺成現在的樣子。
     每次開始發一個新號碼，舊的那條迴圈看到號碼不對就自己走 */
  let last = 0, heard = 0, was = -1;
  O.start = live => { O.stop(); run = ++last; shown = heard = 0; match = null; G = M = optim = toss = null; redo = !live; fresh = !!live; flying = -1; tripped = 0; due = changed = Date.now(); pump(run); };
  O.stop = () => { if(run) close(); run = 0; asked = -1; ring(); };

  NET.on("hand", () => {
    const s = NET.mine; if(s.n !== was){ was = s.n; changed = Date.now(); }      /* 心跳的回話也帶著我這一份：那不算桌子有動 */
    /* 新的這幾件照平常的速度什麼時候演完：太晚還沒演完就是落後了 */
    if(s.n < heard) heard = 0; const news = s.n - (match !== null && s.view.match !== match ? heard : Math.max(shown, heard)); if(news > 0) due = Math.max(Date.now(), due) + s.ev.slice(-Math.min(news, s.ev.length)).reduce((a, e) => a + V.span(e, !!e.bot), 0); heard = Math.max(heard, s.n);
    ring();
  });
  NET.on("room", ring);

  /* 剩下的照平常演完，會比「大家看完」晚多少（view.due 是伺服器估的）。斷線回來一次拿到十幾二十秒的事，
     只看自己什麼時候收到的話永遠不算落後，會從頭慢慢演，全桌都在等他 */
  const behind = (s, left) => left > 0 && s.view.due ? NET.now() + s.ev.slice(-Math.min(left, s.ev.length)).reduce((a, e) => a + V.span(e, !!e.bot), 0) - s.view.due : 0;
  function rebuild(s){
    close(); O.rebuilds++; G = V.fill(s.view); M = s.view.M; TB.restore(G); shown = s.n; match = s.view.match; optim = toss = null; redo = false; fresh = false; due = Date.now();
    /* 重擺會跳過「洗牌」那件事，上一局的結算就沒人關：蓋住牌桌、頂列停用，輪到他時全桌等一個什麼都按不到的人 */
    if(G.phase !== "over") ui.closeResult();
    ui.set(M, G);
  }
  /* 演一件事。演不完（分頁睡著了、哪裡卡住）不能把整條迴圈拖住 */
  async function perform(p, ms){ let t; const cap = new Promise(r => { t = setTimeout(r, ms, "cap"); }); const x = await Promise.race([p, cap]); clearTimeout(t); if(x === "cap" && !hidden()) redo = true; else if(x === "cap") await p; }
  async function pump(me){
    while(me === run){
      rang = false;
      try{ await follow(me); tripped = 0; }
      catch(e){ console.error(e); redo = true; rang = true; if(++tripped > 2) await nap(Math.min(4000, 300 * tripped)); }
      if(me === run) await rest();
    }
  }
  async function follow(me){
    for(;;){
      if(me !== run) return;
      const s = NET.mine; if(!s) return close();
      if(match !== null && s.view.match !== match){ close(); ui.closeResult(); shown = 0; optim = toss = null; match = s.view.match; if(s.ev.length < s.n) redo = true; }
      const left = s.n - shown, lag = Math.max(Date.now() - due, behind(s, left));
      if(redo || left < 0 || left > s.ev.length || left > 0 && lag > LAG_JUMP || fresh && s.ev.length < s.n){ rebuild(s); continue; }
      match = s.view.match;
      /* 我剛打的那張：先演，不等伺服器 */
      if(toss !== null){ const id = toss; toss = null; ui.before({e:"discard", seat:0, id}, M); await perform(TB.play({e:"discard", seat:0, id}), 5000); continue; }
      if(!left) break;
      close(); TB.setRate(rate() * (lag > LAG_FAST ? 1.8 : 1));
      const e = s.ev[s.ev.length - left];
      if(optim !== null){
        const same = e.e === "discard" && e.seat === 0 && e.id === optim; optim = null;
        if(same){ shown++; continue; }
        redo = true; continue;                      /* 伺服器記的不是我打的那張（斷線太久，電腦替我打了） */
      }
      if(e.e === "wall"){
        /* 後面還有一次洗牌＝落後超過一整局，直接跳過去 */
        if(s.ev.slice(s.ev.length - left + 1).some(x => x.e === "wall")){ redo = true; continue; }
        ui.closeResult(); G = V.fill(s.view); M = s.view.M; const wall = V.fill({G:{p:[0, 1, 2, 3].map(() => ({hand:[], flowers:[], river:[], melds:[], drew:null})), head:0, tail:144, claims:null}}).wall;
        ui.before(e, M, G); await perform(TB.newHand({wall, dice:e.dice, dealer:G.dealer}), CAP.wall);
      }else{
        if(!TB.view()){ redo = true; continue; }
        if(e.bot && V.THINK[e.e === "discard" ? "discard" : "claim"]) await perform(TB.wait(V.THINK[e.e === "discard" ? "discard" : "claim"]), 3000);
        if(me !== run) return;
        const x = V.uncover(TB.view(), e, TB.swap); ui.before(x, M); await perform(TB.play(x), 8000);
      }
      if(me !== run) return; shown++;
    }
    /* 演到最新了：畫面與現況對一次，順便把看不到的牌補成畫面上的編號 */
    const s = NET.mine; if(!s || me !== run) return;
    if(optim !== null) return;                       /* 我那一手還在路上：現況還是我打之前的 */
    const g = V.dress(s.view, TB.view()); if(!g || TB.audit(g).length){ if(g) console.warn("重擺", TB.audit(g).join("；")); rebuild(s); }
    else{ G = g; M = s.view.M; ui.set(M, G); }
    fresh = false;
    if(G.phase === "over"){ close(); return ui.result(M, G); }
    const o = E.options(G, 0);
    if(!o || flying === s.n) return close();
    if(asked === s.n) return;
    close(); asked = s.n; ui.ask(o, s.until, a => { if(asked === s.n) send(a, s.n, me); });
  }

  async function send(a, n, me){
    asked = -1; flying = n; if(a.t === "discard"){ optim = toss = a.id; } ring();
    let d = null;
    /* 等的時候桌子可能已經往前走了（其實收到了、回話掉了）：不准再送。再送的那一趟要是掛住，下一手得排在它後面等逾時 */
    for(let k = 0; k < 5 && me === run && NET.mine && NET.mine.n === n; k++){
      d = await NET.api("act", {n, a});
      /* 沒接通不代表沒收到。n 認得是哪一次，重送最多被說「已經往前走了」，不會打兩張 */
      if(d) break;
      await nap(300 * (k + 1));
    }
    if(me !== run) return; if(flying === n) flying = -1;
    /* 伺服器沒收這一手，桌子也沒往前走：牌拿回手上，重新問一次 */
    if((!d || d.error) && NET.mine && NET.mine.n === n){ if(optim !== null && shown === n) redo = true; optim = toss = null; }
    ring();
  }
  /* 看完結算了。送到有人回話為止：只送一次的話，按的那一刻剛好斷網，全桌都在等一個已經按過的人 */
  O.ready = async () => {
    const me = run, hand = G ? G.hand : -1, here = () => me === run && G && G.hand === hand && G.phase === "over";
    for(let k = 0; here(); k++){ const d = await NET.api("ready", {hand}); if(d) return d; await nap(Math.min(2000, 300 * (k + 1))); }
    return null;
  };

  /* ---- 替整桌看時間 ----
     吃碰逾時、斷線代打、結算太久，都要有人敲一下伺服器才會動。線上第一個真人負責，
     其他人每 10 秒的心跳也是 tick（net.js），所以他不見了頂多慢十秒，不會整桌停住 */
  O.beat = () => {
    const R = NET.room, s = NET.mine, t = Date.now(); if(!run || !R || R.phase !== "play" || !s) return;
    const mineToAct = s.view.G.phase !== "over" && !!E.options(s.view.G, 0); if(mineToAct && flying !== s.n && !(s.until !== null && NET.now() > s.until + 1300)) return;      /* 自己的吃碰逾時了一樣要敲：不敲就等到別人的心跳，全桌多等六七秒 */
    const rank = NET.rank(), g = s.view.G, seat = R.seats[(s.seat + g.turn) % 4], bot = g.phase === "discard" && !NET.live(seat);
    if(rank < 0 || rank > 0 && t - changed < 7000 + rank * 3000) return;
    if(t < due - 200) return;
    if(t - tickAt < (rank ? 5000 : bot ? 600 : 2200)) return;
    tickAt = t; NET.api("tick");
  };
  const timer = setInterval(O.beat, 200);
  O.close = () => { O.stop(); clearInterval(timer); };
  return O;
}
