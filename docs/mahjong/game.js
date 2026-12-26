/* ============================================================
   台灣麻將 — 流程與介面
   引擎（engine.js）決定發生什麼、牌桌（table.js）決定看起來怎樣，這裡只負責：
   輪到誰就問誰、把你按的變成動作、把引擎吐出來的事件一件一件交給牌桌演。
   一個人打：引擎跑在這裡。跟朋友打：引擎跑在伺服器，照 online.js 演。兩邊共用同一套介面（ask、結算、名牌）。
   ============================================================ */
import * as E from "./engine.js";
import * as TB from "./table.js";
import * as SND from "./sfx.js";
import { drawFace } from "./faces.js";
import { GLYPH } from "./glyphs.js";
import { createNet } from "./net.js";
import { createOnline } from "./online.js";
import { createLobby } from "./lobby.js";
import { createChat } from "./chat.js";

const $ = id => document.getElementById(id);
const el = (tag, cls, html) => { const e = document.createElement(tag); if(cls) e.className = cls; if(html !== undefined) e.innerHTML = html; return e; };
const Q = new URLSearchParams(location.search), AUTO = Q.has("auto");
const BOTS = ["你", "淑芬", "阿財", "志明"]; let NAME = BOTS;
const WIND = ["東", "南", "西", "北"];
const num = n => (n < 0 ? "−" : "") + Math.abs(n).toLocaleString("en-US"), sign = n => (n > 0 ? "+" : "") + num(n);

/* ---- 記得的東西：設定、打到一半的牌 ---- */
const load = (k, d) => { try{ return Object.assign({}, d, JSON.parse(localStorage.getItem(k) || "{}")); }catch(e){ return Object.assign({}, d); } };
const store = (k, v) => { try{ v === null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); }catch(e){ /* 無痕模式：這一場照打，關掉就沒了 */ } };
const pref = load("mj.pref", {sound:1, speed:"mid", felt:"green", back:"green", tap:matchMedia("(pointer:coarse)").matches ? 2 : 1, hint:1, fx:"auto", rounds:1, stake:"100/20"});
const RATE = {slow:.8, mid:1.1, fast:1.7};
const savePref = () => store("mj.pref", pref);
const save = () => { if(!AUTO) store("mj.save", M && !M.over ? {v:1, M, G} : null); };

/* 連線。網址與公開金鑰跟 docs/index.html 同一組（mahjong_sync.py --check 會比對） */
const SB_URL = "https://psuchtzacdppdpltpglg.supabase.co";
const SB_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBzdWNodHphY2RwcGRwbHRwZ2xnIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODg5NjA5MTEsImV4cCI6MjEwNDUzNjkxMX0.BOjc9PB7iieZsfE07ia18Y0o3VDwmOgDFTQheeN-ezc";
const keep = {get(k){ try{ return localStorage.getItem(k); }catch(e){ return null; } }, set(k, v){ try{ v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); }catch(e){ /* 無痕模式 */ } }};
const sb = window.supabase && window.supabase.createClient ? window.supabase.createClient(SB_URL, SB_KEY, {auth:{persistSession:true, autoRefreshToken:true, detectSessionInUrl:true, flowType:"pkce"}}) : null;
const NET = createNet({sb, url:SB_URL + "/functions/v1/mahjong", key:SB_KEY, store:keep});
let ON = false;                                       /* 現在這張桌子是連線的 */

let M = null, G = null, mine = null, sel = null, hov = null, scores = [0, 0, 0, 0];

/* ---- 小零件 ---- */
const glyph = (ch, bold) => { const [d] = GLYPH[ch]; return `<svg viewBox="-520 -520 1040 1040" stroke-width="${bold || 26}" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`; };
const faceCache = {};
function mini(kind){
  /* 每種牌只畫一次大圖，之後都用同一張 */
  if(!faceCache[kind]){ const c = document.createElement("canvas"); c.width = 150; c.height = 201; const g = c.getContext("2d"); g.scale(1.5, 1.5); g.translate(6, 7.5); g.scale(.88, .888); drawFace(g, kind); faceCache[kind] = c.toDataURL(); }
  const i = el("span", "t"); i.style.backgroundImage = `url(${faceCache[kind]})`; i.style.backgroundSize = "100% 100%"; i.setAttribute("role", "img"); i.setAttribute("aria-label", E.KIND_NAME(kind)); return i;
}
const say = t => { $("live").textContent = t; };
/* 結算那顆鈕自己拿焦點（Enter 就能下一局）。正在打字的人不搶：後面打的字會不見，按 Enter 變成按了下一局 */
const grab = b => { const a = document.activeElement; if(!a || !/^(INPUT|TEXTAREA)$/.test(a.tagName)) b.focus({preventScroll:true}); };
const esc = v => String(v == null ? "" : v).replace(/[&<>"']/g, c => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"}[c]));   /* 名字是別人給的字 */

/* ================= 座位牌、喊牌 ================= */
const seats = [0, 1, 2, 3].map(() => { const s = el("div", "seat", `<u class="av" hidden></u><b></b><em hidden><span>電腦</span>代打</em><i>0</i>`); $("seats").append(s); return s; });
function paintSeats(){
  const R = ON && NET.room ? NET.around() : null; $("seats").classList.toggle("net", !!R); if(R) NAME = ["你", R[1].name, R[2].name, R[3].name];
  seats.forEach((s, r) => {
    const [av, b, em, i] = s.children, p = R && R[r], away = !!p && p.kind === "human" && !NET.live(p), name = p ? p.name : NAME[r];
    if(b.textContent !== name) b.textContent = name; i.textContent = num(scores[r]); s.classList.toggle("bot", away); em.hidden = !away; av.hidden = !p;
    const face = p ? p.av || name : ""; if(p && av.dataset.f !== face){ av.dataset.f = face; av.textContent = name.slice(0, 1); if(p.av){ const m = new Image(); m.alt = ""; m.referrerPolicy = "no-referrer"; m.onload = () => { if(av.dataset.f === face) av.replaceChildren(m); }; m.src = p.av; } }
  });
  placedFor = ""; if(!$("seats").hidden) place();     /* 分數變長、名牌變寬：重算位置，不然會被切掉 */
}
let placedFor = "";
function place(){
  const w = innerWidth, h = innerHeight, port = w / h < 1.02;
  const sx = h < 520 ? 18 : 16.5, P = [port ? null : TB.seatPoint(0, -12.2, 0, 16.4), TB.seatPoint(1, port ? -1 : 1, 0, sx), TB.seatPoint(2, 0, 1.4, port ? 16.4 : 17.6), TB.seatPoint(3, port ? 1 : -1, 0, sx)];
  const key = [w, h, P.map(p => p ? (p.x | 0) + "," + (p.y | 0) : "").join()].join("|"); if(key === placedFor) return; placedFor = key;
  const top = TB.handTop(1).y, bot = TB.handBottom().y;
  P.forEach((p, r) => {
    const s = seats[r], bw = s.offsetWidth, bh = s.offsetHeight; let x, y;
    if(!p){ x = 12; y = h - bh - 14; }
    else{
      x = p.x - bw / 2; y = p.y - bh / 2;
      /* 矮螢幕（手機橫拿）：牌架下面、對家後面都沒有空位，名牌會壓在牌上 → 改站到牌的旁邊 */
      if(r === 0){ x = Math.max(16, x); y = h - bh - 14; const f = TB.handFoot().y + 2; if(y < f){ x = TB.rackLeft().x - bw - 6; y = Math.min(h - bh - 4, Math.max(bot - bh, f)); } }
      if(r === 2 && TB.seatPoint(2, 0, 1.4, 13).y < 14 + bh) x = Math.max(TB.seatPoint(2, -8.2, 0, 13).x, TB.seatPoint(2, 8.2, 0, 13).x) + 10;
    }
    if(port && r) y = Math.max(58, TB.seatPoint(2, 0, 1.4, 16.4).y - bh / 2);
    x = Math.max(8, Math.min(w - bw - 8, x)); y = Math.max(r === 2 && port ? 58 : 10, Math.min(h - bh - 4, y));
    s.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`;
  });
  /* 選項與聽牌：直式放在手牌下面（拇指的位置），其他放在手牌上緣 */
  const A = $("act").style, W = $("wait").style;
  if(port){ const y = Math.min(h - 148, bot + 14); A.top = y + "px"; A.bottom = "auto"; W.top = y + 76 + "px"; W.bottom = "auto"; }
  else{ A.top = "auto"; A.bottom = h - top + 14 + "px"; W.top = "auto"; W.bottom = h - top + 14 + "px"; }
}
function paint(){
  if(!G) return;
  $("nowHand").textContent = `${WIND[G.round]}風${WIND[(G.dealer - M.first + 4) % 4]}局`;
  $("nowStreak").textContent = G.streak ? `連${G.streak}` : ""; $("nowStreak").hidden = !G.streak;
  paintSeats();
}
const paintLeft = () => { const d = TB.view(), n = d ? String(Math.max(0, d.tail - d.head - E.LEFTOVER)) : ""; if(d && $("nowLeft").textContent !== n) $("nowLeft").textContent = n; };
const turnTo = r => seats.forEach((s, i) => s.classList.toggle("on", i === r));
TB.setOnCall((r, word, big) => {
  const p = r ? TB.seatPoint(r, 0, 1, 8.6) : TB.seatPoint(0, 0, 1, 7.4), c = el("div", "call" + (big ? " win" : ""), glyph(word, 34)), s = Math.min(innerWidth, innerHeight) * (big ? .30 : word === "補" ? .10 : .17);
  p.x = Math.max(s / 2 + 8, Math.min(innerWidth - s / 2 - 8, p.x));
  c.style.cssText = `transform:translate(${p.x}px,${p.y}px);--s:${s | 0}px`; $("calls").querySelectorAll(`[data-r="${r}"]`).forEach(x => x.remove()); c.dataset.r = r; $("calls").append(c); setTimeout(() => c.remove(), big ? 1750 : 950);
});

/* ================= 聽牌 ================= */
function waitsAfter(k){
  const P = G.p[0], c = E.counts(P.hand); if(k !== null) c[k]--;
  return E.shanten(c, P.melds.length) === 0 ? E.waits(c, P.melds.length) : [];
}
function paintWait(){
  const w = $("wait"); let W = [];
  if(pref.hint && G && G.phase !== "over" && !dealing){
    if(mine && mine.own){ const id = hov !== null ? hov : sel; if(id !== null) W = waitsAfter(E.kindOf(id)); }
    else if(!mine && G.p[0].hand.length % 3 === 1) W = waitsAfter(null);
  }
  if(!W.length || !$("act").hidden && innerWidth >= innerHeight){ w.hidden = true; return; }
  const vis = E.seen(G, 0); w.innerHTML = glyph("聽");
  for(const k of W){ const s = el("span"), n = Math.max(0, 4 - vis[k]); s.append(mini(k), el("i", "", String(n))); if(!n) s.className = "none"; w.append(s); }
  w.hidden = false;
}

/* ================= 你的回合 ================= */
/* 等你按。mine 有值＝現在在等你；done 只會叫一次 */
function ask(o, done){
  const me = mine = {own:o.own, o, answer(a){ if(mine !== me) return; closeAsk(); done(a); }};
  if(o.own){ turnTo(0); const d = G.p[0].drew; say("輪到你" + (d !== null && d !== undefined ? "，摸到" + E.KIND_NAME(E.kindOf(d)) : "")); paintActs(ownActs(o)); hoverAt(lastPt); }
  else{ TB.mark(G.claims.id, true); say(NAME[G.claims.from] + "打" + E.KIND_NAME(E.kindOf(G.claims.id))); paintActs(claimActs(o), E.kindOf(G.claims.id)); SND.sfx.tap({}); }
  paintWait(); if(CHAT) CHAT.paint();
}
/* 吃碰有時間：線燒完還沒按就是過。伺服器那邊也在數，這裡先送，大家少等一秒 */
let fuse = 0;
function burn(until, total){
  const left = Math.max(0, until - NET.now()), a = $("act"); clearTimeout(fuse); a.style.setProperty("--from", Math.min(1, left / total).toFixed(3)); a.style.setProperty("--dur", left + "ms"); a.classList.add("timed");
  const me = mine; fuse = setTimeout(() => me.answer({t:"pass"}), left);
}
function closeAsk(){
  clearTimeout(fuse); $("act").classList.remove("timed"); if(mine && !mine.own && G.claims) TB.mark(G.claims.id, false);
  mine = null; sel = hov = null; TB.liftOnly([]); TB.same(null); $("act").hidden = true; $("wait").hidden = true; if(CHAT) CHAT.paint();
}
const ownActs = o => {
  const L = []; if(o.win) L.push({g:"胡", key:"h", main:true, a:{t:"win"}});
  if(o.kong.length === 1) L.push({g:"槓", key:"k", a:{t:"kong", k:o.kong[0].k}});
  else if(o.kong.length) L.push({g:"槓", key:"k", sub:o.kong.map(x => ({tiles:[x.k, x.k, x.k, x.k], a:{t:"kong", k:x.k}}))});
  return L;
};
const claimActs = o => {
  const L = [], k = E.kindOf(G.claims.id); if(o.win) L.push({g:"胡", key:"h", main:true, a:{t:"win"}});
  if(o.kong) L.push({g:"槓", key:"k", a:{t:"kong"}});
  if(o.pong) L.push({g:"碰", key:"p", a:{t:"pong"}});
  const chi = o.chi || []; if(chi.length === 1) L.push({g:"吃", key:"c", a:{t:"chi", pair:chi[0]}});
  else if(chi.length) L.push({g:"吃", key:"c", sub:chi.map(q => ({tiles:q.concat(k).sort((a, b) => a - b), a:{t:"chi", pair:q}}))});
  L.push({word:"過", key:"Escape", a:{t:"pass"}});
  return L;
};
const ACT_NAME = {"胡":"胡", "槓":"槓", "碰":"碰", "吃":"吃"};
let acts = [];
function paintActs(L, what){
  const box = $("act"); box.innerHTML = ""; acts = L; if(!L.length){ box.hidden = true; return; }
  if(what !== undefined){ const t = mini(what); t.classList.add("what"); t.style.setProperty("--w", "36px"); box.append(t); }
  for(const x of L){
    const b = el("button", x.g ? "w" + (x.main ? " main" : "") : "", x.g ? glyph(x.g) : x.word || ""); if(x.g) b.setAttribute("aria-label", ACT_NAME[x.g]);
    if(x.tiles){ b.className = "w"; const s = el("span", "set"); for(const k of x.tiles){ const t = mini(k); t.style.setProperty("--w", "30px"); s.append(t); } b.append(s); b.style.minWidth = "0"; b.style.padding = "0"; b.setAttribute("aria-label", x.tiles.map(k => E.KIND_NAME(k)).join(" ")); }
    b.onclick = () => press(x); box.append(b);
  }
  box.hidden = false; box.style.animation = "none"; void box.offsetWidth; box.style.animation = ""; placedFor = ""; place();
}
function press(x){
  if(!mine) return; SND.unlock(); SND.sfx.tap({});
  if(x.sub) return paintActs(x.sub.concat(mine.own ? [{word:"返回", back:1}] : [{word:"過", key:"Escape", a:{t:"pass"}}]), mine.own ? undefined : E.kindOf(G.claims.id));
  if(x.back) return paintActs(ownActs(mine.o));
  mine.answer(x.a);
}

/* ---- 手牌：滑鼠滑過就抬、點一下打；手指點一下抬、再點一下（或往上推）打 ---- */
const stage = $("table"); let lastPt = null, downId = null, downAt = null, lastTouch = 0;
const canPlay = () => mine && mine.own;
function setHov(id){ if(id === hov) return; hov = id; if(id !== null) SND.sfx.hover({}); show(); }
function show(){ const id = hov !== null ? hov : sel; TB.liftOnly(id === null ? [] : [id]); TB.same(id === null ? null : id); stage.style.cursor = id !== null && canPlay() ? "pointer" : ""; paintWait(); }
function hoverAt(p){ if(!p || !G || G.phase === "over") return; setHov(TB.pick(p.x, p.y, 3)); }
function toss(id){ if(!canPlay()) return; mine.answer({t:"discard", id}); }
stage.addEventListener("pointermove", e => {
  if(e.pointerType === "mouse"){ lastPt = {x:e.clientX, y:e.clientY}; hoverAt(lastPt); return; }
  if(!downAt || e.pointerId !== downAt.pid) return;   /* 另一根手指靠在桌上動一下，不是在推這張牌 */
  if(downId !== null && downAt.y - e.clientY > 46 && canPlay()){ const id = downId; downId = null; sel = null; toss(id); }
  else if(downId !== null && Math.abs(e.clientX - downAt.x) > 8){ const id = TB.pick(e.clientX, e.clientY, 14); if(id !== null && id !== sel){ sel = downId = id; downAt.fresh = true; SND.sfx.hover({}); show(); } }
});
stage.addEventListener("pointerleave", () => { lastPt = null; setHov(null); });
stage.addEventListener("pointerdown", e => {
  SND.unlock(); if(!G || G.phase === "over") return;
  const touch = e.pointerType !== "mouse"; if(touch) lastTouch = e.timeStamp;
  const id = TB.pick(e.clientX, e.clientY, touch ? 14 : 3); downAt = {x:e.clientX, y:e.clientY, fresh:id !== sel, pid:e.pointerId}; downId = id;
  if(id === null){ sel = null; show(); return; }
  if(touch || pref.tap === 2){ if(sel !== id){ sel = id; SND.sfx.hover({}); show(); } }
});
stage.addEventListener("pointerup", e => {
  if(!downAt || e.pointerId !== downAt.pid) return;
  const id = downId; downId = null; if(id === null || !canPlay()) return;
  if(TB.pick(e.clientX, e.clientY, 14) !== id) return;
  if(pref.tap === 1 || !downAt.fresh) toss(id);
});
stage.addEventListener("pointercancel", e => { if(downAt && e.pointerId === downAt.pid) downId = null; });
/* 關掉設定後焦點回到頂列那顆鈕，左右鍵就選不了牌：回到桌上 */
$("dlg").addEventListener("close", () => setTimeout(() => { const a = document.activeElement; if(at === "table" && a && a.closest && a.closest("#bar")) a.blur(); }));
addEventListener("keydown", e => {
  if($("dlg").open || !G || !mine || L.open || e.metaKey || e.ctrlKey || e.altKey || e.target.closest && e.target.closest("input")) return;
  const x = acts.find(a => a.key && a.key.toLowerCase() === e.key.toLowerCase() && !$("act").hidden); if(x){ e.preventDefault(); return press(x); }
  if(!mine.own || e.target.closest && e.target.closest("button,a")) return;
  const D = TB.view(), row = D.hand[0].concat(D.drawn[0] === null ? [] : [D.drawn[0]]), cur = row.indexOf(hov !== null ? hov : sel);
  if(e.key === "ArrowLeft" || e.key === "ArrowRight"){ e.preventDefault(); hov = null; const n = cur < 0 ? row.length - 1 : (cur + (e.key === "ArrowLeft" ? -1 : 1) + row.length) % row.length; sel = row[n]; SND.sfx.hover({}); say(E.KIND_NAME(E.kindOf(sel))); show(); }
  else if((e.key === "Enter" || e.key === " " || e.key === "ArrowUp") && cur >= 0){ e.preventDefault(); toss(row[cur]); }
});

/* ================= 一局的流程 ================= */
let run = 0;                                          /* 換場、重來時舊的流程要自己停：每次開場發一個號碼 */
async function perform(ev, me){
  for(const e of ev){
    if(me !== run) return false;
    if(e.e === "wall") continue;
    if(e.e === "turn") turnTo(e.seat);
    if(e.e === "discard" && e.seat) say(NAME[e.seat] + "打" + E.KIND_NAME(E.kindOf(e.id)));
    if(e.e === "over") turnTo(-1);
    await TB.play(e); paintLeft();
  }
  return me === run;
}
async function hand(ev, me){
  if(ev){ $("nowLeft").textContent = 144 - E.LEFTOVER; await TB.newHand(G); paint(); paintLeft(); if(!await perform(ev, me)) return; }
  while(G.phase !== "over"){
    if(me !== run) return;
    const w = E.waiting(G), bot = AUTO ? w[0] : w.find(s => s !== 0); let s = bot, a;
    if(bot === undefined){ s = 0; if(G.phase === "claim") await TB.wait(120); a = await new Promise(r => ask(E.options(G, 0), r)); if(me !== run) return; }
    else{
      a = E.think(G, s);
      /* 想一下：摸進來就打的快一點；手上有得選的慢一點 */
      if(G.phase === "discard") await TB.wait(300 + Math.random() * 380 + (a.t !== "discard" ? 260 : 0));
      else if(w.length === 1 && a.t !== "pass") await TB.wait(260);
      if(me !== run) return;
    }
    const out = E.act(M, G, s, a); if(!out) throw new Error("引擎不收這一步：" + JSON.stringify(a));
    save(); if(!await perform(out, me)) return;
    if(Q.has("audit") && G.phase !== "over"){ const bad = TB.audit(G); if(bad.length) throw new Error("畫面跟引擎對不上：" + bad.join("；")); }
  }
  await result(me);
}
const guard = p => p.catch(e => { console.error(e); fail("牌桌卡住了", "這一局還留著，重新整理就會回到剛才的地方。"); });

function begin(cfg){
  run++; mine = null; ON = false; NAME = BOTS; try{ sessionStorage.setItem("mj.solo", "1"); }catch(e){ /* 無痕模式 */ } const [b, u] = pref.stake.split("/").map(Number);
  M = E.newMatch(Object.assign({seed:(Math.random() * 1e9) | 0, base:b, unit:u, rounds:pref.rounds, dealer:Math.floor(Math.random() * 4)}, cfg || {}));
  scores = M.scores.slice(); deal();
}
function deal(){ const s = E.startHand(M); G = s.G; save(); scores = M.scores.slice(); paint(); guard(hand(s.ev, run)); }
function resume(s){ run++; mine = null; ON = false; NAME = BOTS; try{ sessionStorage.setItem("mj.solo", "1"); }catch(e){ /* 無痕模式 */ } M = s.M; G = s.G; scores = M.scores.slice(); if(G.phase === "over") scores = scores.map((x, i) => x - G.result.delta[i]); TB.restore(G); paint(); paintLeft(); turnTo(G.phase === "discard" ? G.turn : -1); guard(hand(null, run)); }

/* ================= 結算 ================= */
/* 結算蓋上來時，後面的頂列要一起停用：只變透明的話，鍵盤還是按得到看不見的按鈕 */
const showRes = on => { $("res").hidden = !on; $("bar").inert = on; };
const title = html => { const h = el("h2", "", html); h.id = "resT"; return h; };
function tallyUp(live){
  const res = G.result, box = $("res"); let more1 = []; box.innerHTML = ""; $("wait").hidden = true;
  if(res.draw){ SND.sfx.draw({}); box.append(title("流局")); $("res").dataset.kind = "draw"; }
  else{
    const w = res.wins[0], P = G.p[w.seat], N = E.tally(w), who = NAME.map(esc); box.dataset.kind = "win"; more1 = N.extra;
    const how = w.flowers ? "" : w.self ? "自摸" : (w.robKong ? "搶" + who[w.from] + "的槓" : who[w.from] + "放槍");
    box.append(title(`${who[w.seat]}胡了${how ? `<small>${how}</small>` : ""}`));
    const h = el("div", "rh"), grp = (ks, c) => { const d = el("div", c || ""); ks.forEach(k => d.append(mini(k))); h.append(d); return d; };
    /* 跟桌上一樣：手裡的大、在前面，吃碰亮出來的小一號，花最小。手裡的照算台的那種拆法一組一組擺，胡的那張框起來 */
    let got = null; for(const g of w.shape || [P.hand.map(E.kindOf).sort((a, b) => a - b)]){ const d = grp(g), i = g.indexOf(w.tile); if(i >= 0 && (!got || g[0] !== g[1])) got = d.children[i]; }
    if(got) got.classList.add("got"); for(const m of P.melds) grp(m.tiles.map(E.kindOf), "op"); if(P.flowers.length) grp(P.flowers.map(E.kindOf).sort((a, b) => a - b), "fl"); box.append(h);
    const t = el("div", "tai"), ol = el("ol", N.list.length > 5 ? "two" : ""), gap = Math.min(110, 660 / N.list.length); N.list.forEach(([n, v], i) => { const li = el("li", "", `<span>${n}</span><b>${v}</b>`); li.style.setProperty("--d", 260 + i * gap + "ms"); ol.append(li); setTimeout(() => { if(live() && !box.hidden) SND.sfx.tick({i}); }, 260 + i * gap); });
    if(N.list.length) t.append(ol); const d = 300 + N.list.length * gap, tot = el("div", "tot", `<b>${N.tai}</b>台`); tot.style.setProperty("--d", d + "ms"); setTimeout(() => { if(live() && !box.hidden) SND.sfx.sum({}); }, d + 40); t.append(tot); box.append(t);
  }
  const pay = el("div", "pay"); for(let r = 0; r < 4; r++) pay.append(el("div", "", `<span>${esc(NAME[r])}</span><b class="${res.delta[r] > 0 ? "pos" : res.delta[r] < 0 ? "neg" : ""}">${sign(res.delta[r])}</b><i>${num(M.scores[r])}</i>${more1.filter(x => x.seat === r).flatMap(x => x.list).map(x => `<em>${x[0]}加 ${x[1]} 台</em>`).join("")}`)); box.append(pay);
  scores = M.scores.slice(); paint();
  const go = el("div", "go"), b = el("button", "big", "下一局"); go.append(b); box.append(go); return b;
}
async function result(me){
  const b = tallyUp(() => me === run);
  /* 這一局是不是最後一局，要等 nextHand 才知道：先在副本上問 */
  const more = E.nextHand(JSON.parse(JSON.stringify(M)), G); if(!more) b.textContent = "看結果";
  showRes(true); grab(b);
  await new Promise(r => { b.onclick = () => { SND.unlock(); SND.sfx.tap({}); r(); }; if(AUTO) setTimeout(r, +Q.get("auto") || 1400); });
  if(me !== run) return; showRes(false); E.nextHand(M, G); if(M.over){ save(); return final(); } deal();
}
/* 連線的結算。同一局會叫好幾次：有人按了「下一局」，底下那顆就換成還在等誰 */
let seenRes = "", said = "";
function netResult(){
  const key = NET.room.match + ":" + G.hand; if(seenRes === "final:" + NET.room.match) return;
  if(seenRes !== key){ seenRes = key; said = ""; const b = tallyUp(() => seenRes === key); showRes(true); b.onclick = () => { SND.unlock(); SND.sfx.tap({}); if(M.over) return netFinal(); said = key; netResult(); ONLINE.ready(); }; grab(b); }
  const b = $("res").querySelector(".big"), R = NET.room; if(M.over){ b.textContent = "看結果"; b.disabled = false; return; }
  const on = said === key || R.ready.includes(NET.pid), wait = R.seats.filter(s => s.pid !== NET.pid && NET.live(s) && !R.ready.includes(s.pid)).map(s => s.name);
  b.disabled = on; b.textContent = on && wait.length ? "等" + wait.join("、") : "下一局";
}
function netFinal(){
  seenRes = "final:" + NET.room.match; const b = final(); b.nextSibling.after(Object.assign(el("button", "lnk", "離開"), {onclick:() => { NET.leave(); toLobby(); }}));
  b.onclick = async () => { b.disabled = true; if(NET.room && NET.room.phase === "over") await NET.api("again"); b.disabled = false; if(NET.room && NET.room.phase === "lobby") toRoom(); };
}
function final(){
  const box = $("res"); box.innerHTML = ""; box.dataset.kind = "final"; box.append(title("這一場的結果"));
  const ol = el("ol", "rank"); [0, 1, 2, 3].sort((a, b) => M.scores[b] - M.scores[a]).forEach((r, i) => ol.append(el("li", "", `<em>${i + 1}</em><span>${esc(NAME[r])}</span><b>${sign(M.scores[r])}</b>`))); box.append(ol);
  const go = el("div", "go"), b = el("button", "big", "再打一場"), q = el("button", "lnk", "看計分"); q.onclick = openScore; go.append(b, q); box.append(go); showRes(true); grab(b); SND.sfx.win({});
  b.onclick = () => { showRes(false); begin(); }; return b;
}

/* ================= 計分、設定、規則 ================= */
const dlg = $("dlg");
function open(title, body){ $("dlgT").textContent = title; const b = $("dlgB"); b.innerHTML = ""; b.append(body); b.scrollTop = 0; if(!dlg.open) dlg.showModal(); dlg.focus({preventScroll:true}); }
$("dlgX").onclick = () => dlg.close(); dlg.addEventListener("click", e => { if(e.target === dlg) dlg.close(); });
function openScore(){
  if(!M.log.length) return open("計分", el("p", "empty", "還沒有打完的局"));
  const t = el("table", "log pts"); t.innerHTML = `<thead><tr><th scope="col">局</th>${NAME.map(n => `<th scope="col">${esc(n)}</th>`).join("")}</tr></thead><tbody>${M.log.map(l => `<tr><td>${WIND[l.round]}風${WIND[(l.dealer - M.first + 4) % 4]}${l.streak ? " 連" + l.streak : ""}</td>${l.delta.map(d => `<td class="${d > 0 ? "pos" : d < 0 ? "neg" : ""}">${d ? sign(d) : "0"}</td>`).join("")}</tr>`).join("")}</tbody><tfoot><tr><td>合計</td>${M.scores.map(s => `<td>${sign(s) || 0}</td>`).join("")}</tr></tfoot>`;
  open("計分", t);
}
function choice(label, key, opts, after){
  const r = el("div", "row"), o = el("div", "opts"); r.append(el("span", "", label), o); o.setAttribute("role", "group"); o.setAttribute("aria-label", label);
  const now = opts.some(x => x[0] === pref[key]) ? pref[key] : opts[0][0];
  for(const [v, n] of opts){ const b = el("button", "opt", n); b.setAttribute("aria-pressed", now === v); b.onclick = () => { pref[key] = v; savePref(); o.querySelectorAll("button").forEach(x => x.setAttribute("aria-pressed", x === b)); if(after) after(v); SND.unlock(); SND.sfx.tap({}); }; o.append(b); }
  return r;
}
function openPref(){
  const b = el("div");
  b.append(choice("聲音", "sound", [[1, "開"], [0, "關"]], v => SND.setOn(!!v)), choice("牌局速度", "speed", [["slow", "慢"], ["mid", "普通"], ["fast", "快"]].slice(ON ? 1 : 0), v => TB.setRate(RATE[v])),
    choice("打牌", "tap", [[1, "點一下"], [2, "點兩下"]]), choice("顯示聽哪幾張", "hint", [[1, "開"], [0, "關"]], paintWait),
    choice("桌布", "felt", [["green", "墨綠"], ["wine", "酒紅"], ["navy", "藏青"]], look), choice("牌背", "back", [["green", "翠綠"], ["amber", "琥珀"], ["blue", "靛藍"]], look),
    choice("畫質", "fx", [["auto", "自動"], ["high", "高"], ["mid", "中"], ["low", "低"]], v => v === "auto" ? TB.autoFx() : TB.setFx(v)));
  open("設定", b);
}
const look = () => { TB.setLook(pref.felt, pref.back); document.documentElement.style.setProperty("--tile-back", {green:"#0c6b49", amber:"#a8650f", blue:"#1a5596"}[pref.back]); };
function openRules(){
  const T = E.TAI, rows = [["莊家", "", T.dealer], ["連莊・拉莊", "每多連一次", 2], ["門清", "沒有吃、碰、明槓", T.menqing], ["自摸", "", T.zimo], ["門清自摸", "門清、自摸，再多加一台", T.menqing + T.zimo + T.buqiu], ["搶槓", "", T.robkong], ["槓上開花", "補牌胡，補花也算", T.konghua], ["海底撈月", "最後一張自摸", T.haidi], ["河底撈魚", "最後一張放槍", T.hedi],
    ["單吊・嵌張・邊張", "只聽一張", T.single], ["圈風・門風", "各", T.wind], ["紅中・青發・白板", "各", T.dragon], ["正花", "坐東是春、梅，照順序", T.flower], ["四季・四君子", "一組收齊", T.flowerset], ["平胡", "五組順子，沒有字和花，聽兩面，不是自摸", T.pinghu], ["全求人", "手上只剩一張，別人放槍", T.quanqiu],
    ["三暗刻", "", T.an3], ["碰碰胡", "", T.pong], ["小三元", "", T.xiaosan], ["混一色", "", T.hunyi], ["四暗刻", "", T.an4], ["五暗刻", "", T.an5], ["大三元", "", T.dasan], ["小四喜", "", T.xiaosi], ["清一色", "", T.qingyi], ["嚦咕嚦咕", "七對加一組刻子", T.ligu], ["八仙過海・七搶一", "", T.baxian], ["大四喜", "", T.dasi], ["字一色", "", T.ziyi], ["地胡", "", T.di], ["天胡", "", T.tian]];
  const b = el("div", "rules"); b.innerHTML = `<h3>怎麼贏</h3><p>手上十六張，輪到你摸一張、打一張。湊成五組再加一對就胡。一組是三張一樣的，或同花色連號的三張。</p>
<h3>吃、碰、槓</h3><p>上家打的可以吃成順子。任何一家打的，手上有兩張一樣就能碰，有三張就能槓。槓完從牌尾補一張。搶同一張牌時，胡最先，再來是碰和槓，最後是吃。</p>
<h3>花牌</h3><p>摸到花就亮出來，從牌尾補一張。</p>
<h3>放槍、截胡、過水</h3><p>兩家都能胡同一張，順位近的先胡。放掉可以胡的牌，要等自己再摸過牌，才能胡別人打的同一張。</p>
<h3>流局、連莊</h3><p>剩十六張不摸，還沒有人胡就是流局。莊家胡或流局，莊家連莊。</p>
<h3>算錢</h3><p>底加上台數乘以每台的錢。自摸三家付，放槍一家付。跟莊家有關的那一份，加莊家和連莊的台。</p>
<h3>台數</h3><table><thead class="sr"><tr><th scope="col">名目</th><th scope="col">條件</th><th scope="col">台數</th></tr></thead><tbody>${rows.map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td></tr>`).join("")}</tbody></table>`;
  open("規則", b);
}
$("bScore").onclick = openScore; $("bPref").onclick = openPref; $("bRules").onclick = openRules;

/* ================= 開場 ================= */
function fail(t, why){ const f = el("div", "fail"); f.append(el("h2", "", t), el("p", "", why)); const b = el("button", "big", "重新整理"); b.onclick = () => location.reload(); f.append(b); document.body.append(f); }
function menu(){
  const s = $("start"), old = load("mj.save", {}), has = old.v === 1 && old.G; at = "start"; s.classList.remove("off"); s.hidden = false; const p = $("pick"); p.innerHTML = "";
  if(!has) p.append(choice("", "rounds", [[1, "一圈"], [2, "兩圈"], [4, "一將"]]), choice("", "stake", [["50/20", "底 50 台 20"], ["100/20", "底 100 台 20"], ["300/100", "底 300 台 100"]]));
  p.querySelectorAll(".row > span").forEach(x => x.remove()); p.querySelectorAll(".opts").forEach((x, i) => x.setAttribute("aria-label", ["打多久", "底台"][i]));
  $("go").textContent = has ? "回到牌桌" : "坐下"; $("resume").hidden = !has;
  const leave = fn => { SND.unlock(); s.classList.add("off"); setTimeout(() => { if(at !== "start") s.hidden = true; }, 420); $("bar").hidden = false; $("seats").hidden = false; fn(); };
  $("go").onclick = () => leave(() => { at = "table"; if(has) return resume(old); TB.arrive(); begin(); });
  $("resume").onclick = () => {
    const l = WIND, g = old.G, b = el("div", "ask"), y = el("button", "lnk neg", "重新開始"), n = el("button", "big", "留著"); b.append(el("p", "", `打到${l[g.round]}風${l[(g.dealer - old.M.first + 4) % 4]}局的牌和輸贏會清掉。`), n, y);
    n.onclick = () => dlg.close(); y.onclick = () => { dlg.close(); store("mj.save", null); p.innerHTML = ""; menu(); }; open("重新開始這一場？", b);
  };
}

/* ================= 現在在哪一頁 =================
   大廳 → 房間 → 牌桌（連線），或 大廳 → 開場 → 牌桌（一個人）。換頁只有這幾支，別處不准自己藏自己開 */
let at = "", dealing = false, CHAT = null;
let hop = 0;   /* 換頁的號碼：等牌桌載入的那次換頁，等到時人已經去了別頁就作廢 */
function clear(){
  run++; hop++; ONLINE.stop(); clearTimeout(fuse); mine = null; dealing = false; showRes(false); seenRes = ""; for(const id of ["act", "wait", "start", "bar", "seats"]) $(id).hidden = true; if($("dlg").open) $("dlg").close();
}
function toLobby(msg, code){ clear(); at = "lobby"; ON = false; NAME = BOTS; try{ sessionStorage.removeItem("mj.solo"); }catch(e){ /* 無痕模式 */ } L.openLobby(msg, code); TB.doze(true); CHAT.paint(); }
function toRoom(){ clear(); at = "room"; ON = true; L.openRoom(); TB.doze(true); CHAT.paint(); }
/* 牌桌還在搬進來（剛開網頁）就按了：等它好。
   鏡頭推近只給從頭發牌的那一桌：回到打到一半的桌子可能馬上就輪到你，牌還在滑，看準了點下去會點到隔壁那張 */
let up = false, onUp; const booted = new Promise(r => { onUp = r; });
function toTable(live){ if(!up){ const h = ++hop; return booted.then(() => { if(h === hop) toTable(live); }); } clear(); at = "table"; ON = true; L.close(); TB.doze(false); scores = [0, 0, 0, 0]; $("bar").hidden = false; $("seats").hidden = false; $("nowHand").textContent = $("nowLeft").textContent = ""; $("nowStreak").hidden = true; paintSeats(); if(live) TB.arrive(); ONLINE.start(live); CHAT.paint(); }
function toSolo(){ if(!up){ const h = ++hop; return booted.then(() => { if(h === hop) toSolo(); }); } clear(); ON = false; NAME = BOTS; L.close(); TB.doze(false); menu(); CHAT.paint(); }
const entered = d => { if(d.room.phase === "lobby") toRoom(); else toTable(false); };
const login = next => { location.href = "../login.html?next=" + encodeURIComponent(location.pathname + (next || "")); };

const ONLINE = createOnline({NET, TB, hidden:() => document.hidden, rate:() => +Q.get("rate") || Math.max(RATE.mid, RATE[pref.speed]), ui:{
  set(m, g){ dealing = false; M = m; G = g; if(g.phase !== "over") scores = m.scores.slice(); paint(); paintLeft(); turnTo(g.phase === "discard" ? g.turn : -1); },
  before(e, m, g){
    if(e.e === "wall"){ dealing = true; M = m; G = g; scores = m.scores.slice(); if(g.phase === "over") scores = scores.map((x, i) => x - g.result.delta[i]); turnTo(-1); paint(); }
    if(e.e === "turn") turnTo(e.seat); if(e.e === "over") turnTo(-1);
    if(e.e === "discard" && e.seat) say(NAME[e.seat] + "打" + E.KIND_NAME(E.kindOf(e.id)));
  },
  ask(o, until, done){ ask(o, done); if(!o.own && until !== null) burn(until, o.win ? 30000 : 10000); },
  closeAsk(){ if(mine) closeAsk(); },
  result:netResult,
  closeResult(){ if(!$("res").hidden) showRes(false); seenRes = ""; }
}});
const L = createLobby({NET, sb, sfx:SND.sfx, act:{solo:toSolo, rules:openRules, pref:openPref, login, entered, left:() => toLobby(), records:openRecords}});
NET.on("room", () => {
  if(!ON || !NET.room) return; const lobby = NET.room.phase === "lobby";
  if(at === "room" && !lobby) return toTable(true);
  /* 有人按了「再打一場」：正在看整場結果的人不搶走畫面，等他自己按。
     停在「某一局」結算的人（手機放下、醒來時大家已經打完了）要帶回去：他那顆「下一局」按了也沒有下一局，他要是房主，全桌都開不了 */
  if(at === "table" && lobby && ($("res").hidden || !(M && M.over))) return toRoom();
  if(at === "table") paintSeats();
});
/* 有人斷線不會有推播：名牌自己每兩秒看一次 */
setInterval(() => { if(at === "table" && ON && NET.room && seats.some((s, r) => { const p = NET.around()[r]; return s.classList.contains("bot") !== (p.kind === "human" && !NET.live(p)); })) paintSeats(); }, 2000);
NET.on("out", () => toLobby(at === "room" ? "房主把你移出這一桌" : "你已經離開這一桌"));
NET.on("link", () => { $("nowNet").hidden = !NET.lost; });
/* 身分過期：鑰匙要一起丟掉。留著的話登入頁以為還登著，會一直轉回來 */
NET.on("signin", () => { for(let i = localStorage.length - 1; i >= 0; i--){ const k = localStorage.key(i); if(/^sb-.+-auth-token/.test(k)) localStorage.removeItem(k); } login(NET.code ? "?room=" + NET.code : ""); });
document.addEventListener("visibilitychange", () => { if(!document.hidden) NET.wake(); });
addEventListener("online", () => NET.wake()); addEventListener("pageshow", e => { if(e.persisted) NET.wake(); });
/* 瀏覽器要有人按過才准出聲。不管在哪一頁按的都算：連線時上桌那一刻沒有人按任何東西 */
for(const k of ["click", "keydown"]) addEventListener(k, () => SND.unlock(), true);
$("startBack").onclick = () => toLobby();
$("back").onclick = () => {
  if(!ON) return toLobby(); if(NET.room && NET.room.phase !== "play"){ NET.leave(); return toLobby(); }
  const b = el("div", "ask"), y = el("button", "lnk neg", "離開"), n = el("button", "big", "留著"); b.append(el("p", "", "你的位子會交給電腦打，這一場回不來。"), n, y);
  n.onclick = () => dlg.close(); y.onclick = () => { dlg.close(); NET.leave(); toLobby(); }; open("離開這一桌？", b);
};
async function openRecords(){
  const box = el("div"); open("戰績", box); const r = sb && await sb.from("mj_results").select("finished_at,score,rank,opponents").order("finished_at", {ascending:false}).limit(50), L = r && r.data;
  if(!L || !L.length) return box.append(el("p", "empty", L ? "還沒有打完的紀錄" : "連不上"));
  const t = el("table", "log"); t.innerHTML = `<thead><tr><th scope="col">日期</th><th scope="col" class="who">同桌</th><th scope="col">名次</th><th scope="col">輸贏</th></tr></thead><tbody>${L.map(x => { const d = new Date(x.finished_at); return `<tr><td>${d.getMonth() + 1}/${d.getDate()}</td><td class="who">${(x.opponents || []).map(esc).join("、")}</td><td>${x.rank}</td><td class="${x.score > 0 ? "pos" : x.score < 0 ? "neg" : ""}">${sign(x.score) || 0}</td></tr>`; }).join("")}</tbody>`; box.append(t);
}

/* 網址上帶來的：朋友的連結（?room=）、登入前按了「開一桌」（?open=1）。用過就擦掉，不然離開之後重新整理又被拉回去。
   ⚠️ 要等確定登入著才擦：沒登入的話登入頁要帶著它回來 */
function fromUrl(){
  const u = new URL(location.href), room = (u.searchParams.get("room") || "").toUpperCase().replace(/[^A-Z0-9]/g, ""), open = u.searchParams.has("open");
  return {room:/^[A-Z0-9]{4}$/.test(room) ? room : "", open, wipe(){ for(const k of ["room", "open", "code", "state", "error", "error_code", "error_description"]) u.searchParams.delete(k); history.replaceState(null, "", u.pathname + u.search); }};
}
(async () => {
  SND.setOn(!!pref.sound); TB.setSfx(SND.sfx); $("seats").hidden = true;
  CHAT = createChat({NET, where:() => !ON ? "" : at === "room" || at === "table" ? at : "", myTurn:() => !!mine});
  const url = fromUrl(), solo = AUTO || Q.get("seed"), last = NET.last(); let had = false; try{ had = Object.keys(localStorage).some(k => /^sb-.+-auth-token/.test(k)); }catch(e){ /* 無痕模式 */ }
  /* 有地方要回去（朋友的連結、剛才那一桌）就先不秀大廳，免得閃一下 */
  had = had || Q.has("code");                          /* 剛從 Google 轉回來：鑰匙正在換 */
  if(!solo && !had && url.room && sb) return login("?room=" + url.room);
  const going = !solo && had && (url.room || url.open || last); if(!solo && !going){ at = "lobby"; L.openLobby(); }
  const who = solo ? Promise.resolve(false) : NET.boot();
  try{ await TB.boot($("stage")); }
  catch(e){ console.error(e); return fail("牌桌打不開", "這台裝置的瀏覽器沒有辦法畫立體畫面，或是網路斷了。"); }
  if(pref.fx !== "auto") TB.setFx(pref.fx);
  look(); TB.setRate(RATE[pref.speed]); TB.setOnFrame(() => { if(!$("seats").hidden){ place(); if(ON) paintLeft(); } });
  addEventListener("resize", () => { placedFor = ""; });
  const seed = Q.get("seed"), dm = E.newMatch({seed:3}), d = E.startHand(dm);
  await TB.newHand(d.G, {instant:true}); up = true; onUp(); if(at === "lobby") TB.doze(true); requestAnimationFrame(() => $("table").classList.add("on"));
  window.MJ = {E, TB, SND, NET, ONLINE, L, CHAT, pref, get at(){ return at; }, get on(){ return ON; }, get M(){ return M; }, get G(){ return G; }, get mine(){ return mine; }, press:k => { const x = acts.find(a => a.g === k || a.word === k); if(x) press(x); return !!x; }, toss, openPref, openRules, openScore, resume};
  if(AUTO || seed){ at = "table"; $("bar").hidden = false; $("seats").hidden = false; if(Q.get("rate")) TB.setRate(+Q.get("rate")); begin({seed:+seed || 1, dealer:+Q.get("dealer") || 0}); }
  else await arrive(await who, url, last);
})();
async function arrive(signed, url, last){
  let solo = false; try{ solo = sessionStorage.getItem("mj.solo") === "1"; }catch(e){ /* 無痕模式 */ }
  if(!signed){
    if(url.room && sb) return login("?room=" + url.room);         /* 鑰匙過期了：重新登入，回來照樣坐下 */
    return solo && at !== "table" ? toSolo() : at || toLobby();
  }
  url.wipe();
  const code = url.room || (url.open ? "" : last);
  if(url.open){ const d = await NET.create(); return d.error ? toLobby(d.error) : entered(d); }
  if(!code) return solo && (!at || at === "lobby") ? toSolo() : at || toLobby();
  const d = await NET.join(code); if(!d.error) return entered(d);
  /* 朋友的連結進不去要講為什麼；自己上次那一桌散了就安靜回大廳 */
  if(d.status) NET.forget(); toLobby(url.room ? d.error : d.status ? "" : d.error, url.room || (d.status ? "" : code));
}
