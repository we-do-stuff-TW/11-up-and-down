/* ============================================================
   台灣麻將 — 大廳與房間
   ------------------------------------------------------------
   大廳：房號四格、開一桌、一個人打。房間：方桌四個位子、房號、這一桌的規則、開始。
   長相照 11（room11.css 是從那邊抄來的），麻將自己的差別在 lobby.css。HTML 都在這支裡長出來，index.html 不必動。

   這支不決定「接下來去哪」：進桌成功、離開、去登入都交給主線（act）。畫面上的事實只有一份，就是 NET.room／NET.user，
   這裡不另外記一份座位或規則——記了就會有一份是舊的。

   照 11 搬過來的坑：
   · 內容沒變就不重設 innerHTML。心跳每十秒會帶來一次「房間變了」，每次都重畫的話，滑過去的狀態跟焦點會自己掉。
   · 右欄拆成頭、規則、聊天、尾四塊，只重寫自己的三塊。聊天那塊（#chRoom、#chBar）是 chat.js 的，
     跟著重寫的話有人進來就會把打到一半的字洗掉。
   · 名字與頭像網址是別人給的，進 HTML 之前一律逸出。
   ============================================================ */
const esc = v => String(v == null ? "" : v).replace(/[&<>"']/g, c => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"})[c]);
const ROUNDS = [[1, "一圈"], [2, "兩圈"], [4, "一將"]], STAKES = [[50, 20], [100, 20], [300, 100]];      /* 值跟函式 cleanCfg 認的那幾個一樣，送別的會被改成預設 */
const stakeName = (b, u) => `底 ${b} 台 ${u}`, roundsName = n => (ROUNDS.find(x => x[0] === n) || [0, n + " 圈"])[1];
const cleanCode = v => String(v || "").normalize("NFKC").toUpperCase().replace(/[^A-Z0-9]/g, "");         /* 全形的字也認 */
const NOLINE = "連不上伺服器", NOSEND = "沒有送出去，再按一次";
const media = q => matchMedia(q).matches;
const narrow = () => media("(max-width:760px)"), touch = () => media("(pointer:coarse)");

const LOBBY = `<div class="lb-mark"><b class="mk">台灣麻將</b></div>
<button class="lb-me" id="lbMe" hidden><span class="lb-row"><span class="lb-nm" id="lbName"></span><span id="lbFace"></span></span><span class="lb-hr"></span><span class="lb-stat" id="lbStat"></span></button>
<h1 class="lb-ask">加入誰的桌？</h1>
<div class="lb-code" id="lcode"><input id="lcIn" maxlength="4" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" inputmode="text" enterkeyhint="go" aria-label="四碼房號" aria-describedby="lbErr">${'<span class="lb-cell" aria-hidden="true"></span>'.repeat(4)}</div>
<button class="lb-enter" id="lbGo" disabled>進去</button>
<p class="lb-err" id="lbErr" role="alert" hidden></p>
<div class="lb-or" aria-hidden="true"><i></i><span>或者</span><i></i></div>
<div class="lb-alt"><button class="lb-al" id="lbHost">開一桌</button><button class="lb-al" id="lbSolo">一個人打</button></div>
<footer class="lb-ft"><a href="../games.html">換遊戲</a><i></i><button id="lbRules">規則</button><i></i><button id="lbPref">設定</button><i></i><button id="lbOut">登入</button></footer>`;
/* 座位先放四個空殼，各畫各的：第三家進來時，正在滑過的第二家不會被重畫 */
const ROOM = `<header class="rm-top"><div class="rm-mk"><b class="mk">台灣麻將</b></div><div class="rm-right"><span class="rm-lost" id="rmLost" role="status"></span><button class="rm-ghost" data-do="leave">離開房間</button><button class="rm-id" id="rmMe" data-do="me"></button></div></header>
<div class="rm-body"><section class="rm-plan" aria-label="座位"><div class="rm-dia sq" id="rmDia"><div class="rm-ring"></div>${[0, 1, 2, 3].map(r => `<span class="rm-tick k${r}"></span>`).join("")}<div class="rm-mid" id="rmMid"></div>${'<div class="rm-seat"></div>'.repeat(4)}</div></section>
<aside class="rm-sheet" id="rmSheet"><div class="rm-part" id="rmTop"></div><div class="rm-rules" id="rmRules"></div><section class="ch" id="chRoom" hidden></section><div class="rm-part" id="rmFoot"></div></aside></div>
<div class="rm-scrim" id="rmScrim" data-do="done" hidden></div>
<div class="rm-edit" id="rmEdit" role="dialog" aria-modal="true" aria-labelledby="rmEditT" tabindex="-1" hidden></div>
<div class="ch-bar" id="chBar" hidden></div>`;

/* NET＝net.js；sb＝supabase client（讀戰績用，可以是 null）；sfx＝sfx.js 的 sfx（可以沒有）；
   act＝主線給的：solo() rules() pref() login(next) entered(d) left() records() */
export function createLobby({NET, sb, act, sfx}){
  const make = (id, name, html) => { const e = document.createElement("section"); e.id = e.className = id; e.setAttribute("aria-label", name); e.tabIndex = -1; e.hidden = true; e.innerHTML = html; document.body.append(e); return e; };
  const L = make("lobby", "大廳", LOBBY), W = make("room", "房間", ROOM), $ = id => document.getElementById(id);
  const inp = $("lcIn"), cells = [...L.querySelectorAll(".lb-cell")], ticks = [...W.querySelectorAll(".rm-tick")], chairs = [...W.querySelectorAll(".rm-seat")];
  let open = "";                                    /* 現在開著哪一頁 */

  /* ---- 小零件 ---- */
  /* 用鍵盤走到這裡的人，重畫之後焦點要還在同一個位子上（data-k）；用滑鼠的不必，還會多一圈框 */
  function put(el, html){
    if(el.__h === html) return false; el.__h = html;
    const a = document.activeElement, k = a && el.contains(a) && a.dataset.k && a.matches(":focus-visible") ? a.dataset.k : null;
    el.innerHTML = html; if(k !== null){ const b = el.querySelector(`[data-k="${k}"]`); if(b) b.focus({preventScroll:true}); }
    return true;
  }
  /* 頭像：有照片放照片，沒有就寫名字第一個字。載不到的網址記下來，不然每次重畫都破一次圖 */
  const dead = new Set(), first = n => Array.from(String(n || "？"))[0];
  const face = (name, av, cls) => av && !dead.has(av) ? `<img class="${cls || ""}" src="${esc(av)}" alt="" referrerpolicy="no-referrer" data-n="${esc(first(name))}">` : `<span class="disc ${cls || ""}" aria-hidden="true">${esc(first(name))}</span>`;
  for(const p of [L, W]){
    p.addEventListener("error", e => { const i = e.target; if(i.tagName !== "IMG") return; dead.add(i.getAttribute("src")); const d = document.createElement("span"); d.className = "disc " + i.className; d.setAttribute("aria-hidden", "true"); d.textContent = i.dataset.n; i.replaceWith(d); }, true);
    p.addEventListener("click", e => { if(e.target.closest("button")) try{ sfx && sfx.tap && sfx.tap({}); }catch(x){ /* 沒聲音照樣能按 */ } }, true);
    /* 按住 Enter 會一直連發：放一個 AI 之後焦點落在「移除」上，連發就變成放了又拿掉 */
    p.addEventListener("keydown", e => { if(e.repeat && e.key === "Enter") e.preventDefault(); });
  }
  function show(which){
    if(open === which) return false; open = which; L.hidden = which !== "lobby"; W.hidden = which !== "room";
    document.body.classList.toggle("in-lobby", which === "lobby"); document.body.classList.toggle("in-room", which === "room"); if(which !== "room") editing(false);
    return true;
  }

  /* ================= 大廳 ================= */
  let busy = false, stat = null;
  const lbErr = msg => { $("lbErr").textContent = msg || ""; $("lbErr").hidden = !msg; };
  function paintCode(){
    const v = inp.value, on = document.activeElement === inp && !busy;
    cells.forEach((c, i) => { c.textContent = v[i] || ""; c.classList.toggle("filled", !!v[i]); c.classList.toggle("on", on && i === v.length); });
    $("lbGo").disabled = v.length !== 4 || busy;
  }
  function paintLobby(){
    const u = NET.user; $("lbMe").hidden = !u; $("lbOut").textContent = u ? "登出" : "登入";
    if(u){ $("lbName").textContent = u.name; put($("lbFace"), face(u.name, u.av, "lb-av")); }
    /* 還沒讀到就空著，不先寫 0：看起來像戰績不見了 */
    put($("lbStat"), u && stat && stat.uid === u.uid ? `<b>${stat.n}</b> 場 · <b>${stat.w}</b> 勝` : "");
    paintCode();
  }
  /* 這張表只讀得到自己的列（0010 的讀取規則），不必自己篩人 */
  async function loadStat(){
    const u = NET.user; if(!u || !sb) return;
    try{
      const r = await sb.from("mj_results").select("rank"); if(r.error || !r.data || !NET.user || NET.user.uid !== u.uid) return;
      stat = {uid:u.uid, n:r.data.length, w:r.data.filter(x => x.rank === 1).length}; paintLobby();
    }catch(e){ /* 讀不到就不寫 */ }
  }
  /* 輸入框不能用 disabled：手機鍵盤會收起來，失敗之後又要重點一次 */
  function lock(on){ busy = on; inp.readOnly = on; for(const id of ["lbHost", "lbSolo", "lbOut"]) $(id).disabled = on; L.setAttribute("aria-busy", on); paintCode(); }
  /* 進去／開一桌。NET 每一趟都有逾時，一定會回來；放開鎖寫在 finally，中間哪裡出錯都不會停在按不動 */
  async function enter(code){
    if(busy) return; if(!NET.user) return act.login(code ? "?room=" + code : "?open=1");
    lock(true); lbErr(""); let d = null;
    try{ d = await (code ? NET.join(code) : NET.create()); }catch(e){ console.error(e); }finally{ lock(false); }
    if(d && !d.error){ inp.value = ""; paintCode(); act.entered(d); return d; }
    lbErr(d && d.error || NOLINE); if(open === "lobby" && !touch()) inp.focus({preventScroll:true});
  }
  /* 連結帶進來的房號（或主線要幫人坐回去）：四格填好再進去。進不去就停在大廳，看得到是哪一桌、為什麼 */
  function join(raw){
    const code = cleanCode(raw); if(busy) return; if(open !== "lobby") openLobby();
    /* 不截成四個字：五個字的房號是壞掉的連結，截完可能剛好是別人的桌 */
    if(code.length !== 4){ lbErr(code ? "找不到房號 " + code.slice(0, 12) : ""); return; }
    inp.value = code; paintCode(); return enter(code);
  }
  function host(){ if(busy) return; if(open !== "lobby") openLobby(); return enter(""); }
  function openLobby(msg, code){
    const came = show("lobby"); if(came || code !== undefined) inp.value = cleanCode(code).slice(0, 4);
    lbErr(msg); paintLobby(); loadStat();
    /* 手機不要一進來就彈鍵盤；規則、設定那種對話框開著的時候不搶焦點 */
    if(came) setTimeout(() => { if(open !== "lobby" || document.querySelector("dialog[open]")) return; if(narrow() || touch()) L.focus({preventScroll:true}); else inp.focus({preventScroll:true}); }, 80);
  }
  inp.addEventListener("input", () => { inp.value = cleanCode(inp.value).slice(0, 4); lbErr(""); paintCode(); });
  /* 整段分享訊息直接貼上來也認得：有連結就拿連結裡的房號。不自己接的話 maxlength 會先截四個字，剩下「http」 */
  inp.addEventListener("paste", e => {
    const t = e.clipboardData && e.clipboardData.getData("text"); if(!t || busy) return; e.preventDefault();
    const m = /[?&]room=([^&#\s]+)/i.exec(t); inp.value = cleanCode(m ? m[1] : t).slice(0, 4); lbErr(""); paintCode();
  });
  for(const k of ["focus", "blur"]) inp.addEventListener(k, paintCode);
  inp.addEventListener("keydown", e => { if(e.key === "Enter" && !e.isComposing && !$("lbGo").disabled) enter(inp.value); });
  $("lbGo").onclick = () => { if(inp.value.length === 4) enter(inp.value); };
  $("lbHost").onclick = () => enter("");
  $("lbSolo").onclick = () => { if(!busy) act.solo(); };
  $("lbRules").onclick = () => act.rules(); $("lbPref").onclick = () => act.pref(); $("lbMe").onclick = () => act.records();
  $("lbOut").onclick = async () => {
    if(busy) return; if(!NET.user) return act.login("");
    lock(true); lbErr(""); try{ await NET.signOut(); }catch(e){ console.error(e); }finally{ stat = null; lock(false); paintLobby(); }
  };

  /* ================= 房間 ================= */
  let set = false, err = "", errNet = false, want = null, cfgBusy = false, here = null, was = {host:false, on:new Set()};
  const flying = new Set();                         /* 送出去還沒回來的：同一顆鈕不送兩次，別顆照樣能按 */
  const say = (msg, net) => { err = msg || ""; errNet = !!net; };
  const row = (k, v) => `<div class="rm-r"><span class="k">${k}</span><i class="d"></i><span class="v">${v}</span></div>`;
  const sums = c => row("自摸 3 台", "三家各付 " + (c.base + c.unit * 3)) + row("放槍 5 台", "一家付 " + (c.base + c.unit * 5));

  function paintRoom(){
    const R = NET.room; if(open !== "room" || !R) return;
    if(here !== NET.code){ here = NET.code; want = null; flying.clear(); say(""); editing(false); }
    /* 斷線時別人的報到進不來，照時間算會把整桌都講成離線、還會讓客人變成房主。連不上的是我，就停在最後知道的樣子 */
    if(!NET.lost) was = {host:NET.isHost(), on:new Set(R.seats.filter(s => NET.live(s)).map(s => s.pid))};
    const lobby = R.phase === "lobby", boss = lobby && was.host, me = Math.max(0, NET.seat()), cfg = want || R.cfg;
    const live = s => NET.live(s) || NET.lost && was.on.has(s.pid);
    $("rmLost").textContent = NET.lost ? "連不上，重連中" : "";
    const mine = NET.user || {name:R.seats[me].name, av:R.seats[me].av}; if(put($("rmMe"), `<span class="nm">${esc(mine.name)}</span>${face(mine.name, mine.av)}`)) $("rmMe").setAttribute("aria-label", mine.name);
    /* 名字要含房號本身：只寫「複製房號」會蓋掉按鈕上的字，螢幕閱讀器就念不到是哪一桌 */
    put($("rmMid"), `<span class="cap" id="rmCap" aria-live="polite">房號</span><button class="rm-code" data-do="copy" data-k="code" aria-label="複製房號 ${esc(NET.code)}">${esc(NET.code)}</button><button class="rm-copy" data-do="share" data-k="share"><i></i><span id="rmShare" aria-live="polite">分享連結</span></button>`);

    /* 0 我在正下方、1 下家在右手邊、2 對面、3 左手邊。i 是伺服器認的真座位 */
    NET.around().forEach((s, r) => {
      const i = (me + r) % 4, off = flying.has("s" + i), side = "s" + r + (r === 3 ? " l" : ""), wait = off ? ' aria-disabled="true"' : "";
      ticks[r].classList.toggle("open", s.kind === "open");
      if(s.kind === "open"){
        const t = `<span class="ph"></span><span class="t"><b>空位</b><span><span class="hold">等人進來</span>${boss ? '<span class="ai">放一個 AI</span>' : ""}</span></span>`;
        return put(chairs[r], boss ? `<button class="rm-slot ${side}" data-do="ai" data-i="${i}" data-k="s"${wait} aria-label="空位，放一個 AI">${t}</button>` : `<div class="rm-slot ${side}">${t}</div>`);
      }
      const ai = s.kind !== "human", self = !ai && s.pid === NET.pid, chief = !ai && s.pid === R.host_pid, tag = [];
      if(chief) tag.push("房主"); if(self) tag.push("你"); if(ai) tag.push("AI"); else if(!live(s)) tag.push("離線"); else if(!tag.length) tag.push("在線上");
      /* 房主那一格沒有移除：房主離線、別人代理的時候，伺服器也不准把他移掉。自己要走按「離開房間」 */
      const kick = boss && !self && !chief ? `<button class="rm-kick" data-do="kick" data-i="${i}" data-k="s"${wait} aria-label="移除 ${esc(s.name)}">移除</button>` : "";
      put(chairs[r], `<div class="rm-p ${side}${self ? " is-me" : ""}">${face(s.name, !ai && s.av)}<span class="t"><b>${esc(s.name)}</b><span>${tag.join(" · ")}${kick}</span></span></div>`);
    });

    put($("rmTop"), `<div class="rm-hd"><h2>這一桌的規則</h2>${boss ? '<button class="rm-lnk" data-do="set" data-k="set">設定</button>' : lobby ? '<span class="rm-by">房主決定</span>' : ""}</div>`);
    put($("rmRules"), `<div class="rm-sect"><span class="cap">牌局</span>${row("打多久", roundsName(cfg.rounds))}${row("底台", stakeName(cfg.base, cfg.unit))}</div><div class="rm-sect"><span class="cap">這樣算</span>${sums(cfg)}</div>`);
    /* 錯誤寫在「開始」上面：手機的聊天列蓋著最底下那一段，寫在下面看不到 */
    const oops = err ? `<p class="rm-err" role="alert">${esc(err)}</p>` : "";
    put($("rmFoot"), oops + (boss ? `<button class="rm-go" data-do="start" data-k="go"${flying.has("start") ? ' aria-disabled="true"' : ""}>開始</button>` : `<div class="rm-waitfor"><i></i>${lobby ? "等房主按開始" : "牌局進行中"}</div>`));

    if(set && !boss) editing(false);
    if(set){
      const pick = (label, key, list, last) => `<div class="rm-f${last ? " last" : ""}"><label id="rmL${key}">${label}</label><div class="rm-pick" role="group" aria-labelledby="rmL${key}">${list.map(([v, t, on]) => `<button class="rm-ch" data-do="${key}" data-v="${v}" data-k="${key}${v}" aria-pressed="${on}">${t}</button>`).join('<i class="rm-sep" aria-hidden="true">／</i>')}</div></div>`;
      /* 右欄整條被視窗頂掉了，沒改成的那句話要印在這裡才看得到 */
      put($("rmEdit"), `<header class="rm-ehd"><h2 id="rmEditT">這一桌的規則</h2><button class="rm-done" data-do="done" data-k="done">完成</button></header><div class="rm-ebd">${oops}<span class="cap">牌局</span>${pick("打多久", "rounds", ROUNDS.map(([v, t]) => [v, t, v === cfg.rounds]))}${pick("底台", "stake", STAKES.map(([b, u]) => [b + "/" + u, stakeName(b, u), b === cfg.base && u === cfg.unit]), 1)}<span class="cap">這樣算</span><div class="rm-egs">${sums(cfg)}</div></div>`);
    }
  }
  /* 設定是浮在座位表上的一個側窗。開著的時候底下整片不給 Tab 走進去，點外面或 Esc 就收 */
  function editing(on){
    if(set === on) return; set = on; $("rmEdit").hidden = $("rmScrim").hidden = !on; document.body.classList.toggle("rm-set", on);
    for(const c of [".rm-top", ".rm-body"]) W.querySelector(c).inert = on;
    if(on){ paintRoom(); if(set) $("rmEdit").focus({preventScroll:true}); }
    else{ $("rmEdit").__h = null; const b = open === "room" && W.querySelector('[data-do="set"]'); if(b) b.focus({preventScroll:true}); }
  }
  addEventListener("keydown", e => { if(set && e.key === "Escape" && !e.defaultPrevented && !document.querySelector("dialog[open]")){ e.preventDefault(); editing(false); } });

  /* 送一個動作。key＝哪一顆鈕：回來之前同一顆不再送，回來了（成、不成、沒接通）一定放開 */
  async function send(key, action, args){
    if(flying.has(key)) return; const code = NET.code; flying.add(key); say(""); paintRoom(); let d = null;
    try{ d = await NET.api(action, args); }catch(e){ console.error(e); }
    if(code !== NET.code) return;                   /* 等的時候已經離開這桌了，這句話跟現在這桌無關 */
    flying.delete(key); if(!d) say(NET.lost ? NOLINE : NOSEND, true); else if(d.error) say(d.error); paintRoom();
  }
  /* 改規則：按下去畫面先變，一次只送一份。等的時候又改了，回來再送最新的那份——連著改兩樣不會漏掉第二樣 */
  function change(patch){
    const c = want || NET.room.cfg, next = Object.assign({rounds:c.rounds, base:c.base, unit:c.unit}, patch); if(["rounds", "base", "unit"].every(k => next[k] === c[k])) return;
    want = next; say(""); paintRoom(); pushCfg();
  }
  async function pushCfg(){
    if(cfgBusy) return; cfgBusy = true;
    try{
      while(want && NET.code){
        const w = want, code = NET.code, d = await NET.api("cfg", {cfg:w});
        if(NET.code !== code){ if(want === w) want = null; continue; }      /* 等的時候換桌了：這份是舊桌的 */
        if(!d || d.error){ want = null; if(d) say(d.error); else say(NET.lost ? NOLINE : NOSEND, true); } else if(want === w) want = null;
        paintRoom();
      }
    }catch(e){ console.error(e); want = null; paintRoom(); }finally{ cfgBusy = false; }
  }

  /* 沒有 clipboard API（http、舊瀏覽器）就退回 execCommand */
  function copyText(txt){
    if(navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(txt);
    return new Promise((ok, no) => { const t = document.createElement("textarea"); t.value = txt; t.style.cssText = "position:fixed;opacity:0"; document.body.append(t); t.select(); const done = document.execCommand("copy"); t.remove(); done ? ok() : no(new Error("execCommand")); });
  }
  /* 按完在原地換字。成功的 1.8 秒後換回來；失敗的不換回——會自己消失的錯誤等於沒講。
     到點時重新抓元素：這段時間整塊可能重畫過。失敗也要清掉前一次成功排的計時器，不然會被它換掉 */
  const backs = {};
  function sayBack(id, now, back){ const e = $(id); if(!e) return; e.textContent = now; clearTimeout(backs[id]); if(back) backs[id] = setTimeout(() => { const x = $(id); if(x) x.textContent = back; }, 1800); }
  const copy = (txt, id, back) => copyText(txt).then(() => sayBack(id, "複製好了", back), () => sayBack(id, "複製不了"));
  /* 牌桌網址加 ?room=。自己網址上的其他參數是這台的事，不跟著傳出去 */
  const link = code => { const u = new URL("./", location.href); u.search = "?room=" + encodeURIComponent(code); return u.href; };
  /* 手機叫系統的分享選單：LINE 就在裡面。電腦上那個選單裡通常沒有 LINE，直接複製。叫出來又取消（AbortError）不算失敗 */
  function share(){
    const code = NET.code, url = link(code), plain = () => copy(url, "rmShare", "分享連結");
    if(navigator.share && touch()) navigator.share({title:"台灣麻將", text:"來打麻將，房號 " + code, url}).catch(e => { if(!e || e.name !== "AbortError") plain(); }); else plain();
  }
  const DO = {
    leave(){ NET.leave(); openLobby(); act.left(); },  /* 位子先讓出來、畫面先走，不等伺服器回話 */
    me(){ act.records(); }, copy(){ copy(NET.code, "rmCap", "房號"); }, share,
    ai(b){ send("s" + b.dataset.i, "addai", {seat:+b.dataset.i}); }, kick(b){ send("s" + b.dataset.i, "unseat", {seat:+b.dataset.i, who:NET.room.seats[+b.dataset.i].pid || ""}); },
    set(){ editing(true); }, done(){ editing(false); }, start(){ send("start", "start"); },
    rounds(b){ change({rounds:+b.dataset.v}); }, stake(b){ const [base, unit] = b.dataset.v.split("/").map(Number); change({base, unit}); },
  };
  W.addEventListener("click", e => { const b = e.target.closest("[data-do]"); if(b && W.contains(b) && NET.room && b.getAttribute("aria-disabled") !== "true") DO[b.dataset.do](b); });

  function openRoom(){
    if(!NET.room) return openLobby(); const came = show("room"); paintRoom();
    if(came) W.focus({preventScroll:true});
  }
  const paint = () => { if(open === "lobby") paintLobby(); else if(open === "room") paintRoom(); };
  NET.on("room", paintRoom);
  NET.on("link", () => { if(!NET.lost && errNet) say(""); paintRoom(); });
  NET.on("user", () => { paint(); if(open === "lobby" && NET.user && !(stat && stat.uid === NET.user.uid)) loadStat(); });
  /* 被房主移走、或那一桌沒有我了。這時 NET.room 已經是空的，停在房間頁的話每顆鈕都是死的。主線自己先開了大廳就聽它的 */
  NET.on("out", () => { if(open === "room") openLobby("你已經不在這一桌"); });
  return {openLobby, openRoom, close(){ show(""); }, get open(){ return open; }, join, host, paint};
}
