/* ============================================================
   台灣麻將 — 聊天的畫面
   ------------------------------------------------------------
   話住在 net.js（NET.chat），這支只管長怎樣、怎麼打字。同一批話畫在四個地方：
   · 開房頁電腦：右欄那塊 <section class="ch" id="chRoom">（lobby.js 建的空殼，這裡填）
   · 開房頁手機：最下面那條 <div class="ch-bar" id="chBar">（字幕＋「說點什麼」）
   · 牌桌：左上角兩行最近的話＋聊天鈕（.talk），桌子不縮
   · 點開之後：.ch-sheet 那一層裡的 .pad。電腦是左上角一塊，桌子照打；手機是桌子壓暗、貼著鍵盤。
     兩種長相是同一份 DOM：打到一半轉螢幕、拉視窗、房主按了開始，字和鍵盤都還在

   規矩照 11 的聊天室（docs/index.html 搜「聊天室（plan 0008）」），那邊每一條都是踩過的坑。
   名字與內容是別人給的字，進畫面前一律過 esc()。
   ============================================================ */
const $ = id => document.getElementById(id);
const esc = v => String(v === null || v === undefined ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const make = html => { const t = document.createElement("template"); t.innerHTML = html; return t.content.firstElementChild; };
const svg = (d, w) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const DOWN = svg("M6 9.5l6 6 6-6", 2.2), X = svg("M6 6l12 12M18 6L6 18", 1.8), TALK = svg("M4 5.5h16v10H9.5L5.5 19v-3.5H4z", 1.6);
/* 紀錄＋跳到最新＋打字框。maxlength 跟伺服器的 CHAT_MAX 一樣 */
const BOX = '<div class="ch-list" role="log" aria-label="聊天"><div class="ch-inner" translate="no"></div></div>' +
  `<button class="ch-jump" aria-label="跳到最新">${DOWN}<span class="ch-n"></span></button>` +
  '<div class="ch-in"><div class="ch-box"><input maxlength="100" autocomplete="off" enterkeyhint="send" placeholder="說點什麼" aria-label="說點什麼"><button class="ch-send">送出</button></div></div>';
const GAP = 8, TURN = 44, ACT = 76, KB_CARD = 262;    /* KB_CARD：手機打字時那張卡最高這樣（拍板圖量的），名牌還看得到輪到誰 */
const atEnd = l => l.scrollHeight - l.scrollTop - l.clientHeight < 8;
const badge = n => n ? n > 99 ? "99+" : String(n) : "";
/* 選字中的 Enter、Esc 是給輸入法的。⚠️ Safari 確認選字那一下 Enter 的 isComposing 已經是 false，只剩 keyCode 229 認得出來，
   只看 isComposing 的話注音打到一半就送出去 */
const composing = e => e.isComposing || e.keyCode === 229;

/* where()＝"room" 開房頁開著／"table" 牌桌上／"" 都不是；myTurn()＝現在是不是輪到我做決定 */
export function createChat({NET, where, myTurn}){
  const SMALL = matchMedia("(max-width:760px),(max-height:520px)"), NARROW = matchMedia("(max-width:760px)"), CALM = matchMedia("(prefers-reduced-motion:reduce)");
  let code = null, was = false, open = false, kb = false, big = false, wide = 0, stick = false, draft = "", lastAt = "", timer = 0, turnKey = "";

  /* ================= 沒看過的 ================= */
  /* 看過的記 id 一個一個記，不記「看到第幾號」：流水號是全站共用的，比較早的那句可能比較晚到，用最大的號碼比會漏數。
     號碼只存起來給重新整理用：回到同一桌，之前看過的不再算一次 */
  let seen = new Set(), base = null, first = true;
  const KEY = "mj.chat";
  function follow(){
    code = NET.code; was = false; seen = new Set(); base = null; first = true; setDraft(""); if(open) closePad();
    try{ const r = JSON.parse(localStorage.getItem(KEY) || "null"); if(r && r.code === code) base = +r.id; }catch(e){ /* 無痕模式：這次重新整理就當全部看過 */ }
  }
  function readAll(){
    let top = base || 0; for(const m of NET.chat) if(m.id){ seen.add(m.id); top = Math.max(top, m.id); }
    first = false; if(top === base || !code) return; base = top; try{ localStorage.setItem(KEY, JSON.stringify({code, id:top})); }catch(e){ /* 同上 */ }
  }
  function unread(){
    if(first && NET.chat.length){ first = false; for(const m of NET.chat) if(m.id && (base === null || m.id <= base)) seen.add(m.id); }
    return NET.chat.filter(m => !m.mine && m.id && !seen.has(m.id)).length;
  }

  /* ================= 畫話 ================= */
  const stuck = m => m.state === "fail" || m.state === "retry";
  function bubbles(){
    let h = "", prev = null;
    for(const m of NET.chat){
      if(!m.mine && (!prev || prev.mine || prev.pid !== m.pid)) h += `<div class="ch-who">${esc(m.name)}</div>`;
      h += `<div class="ch-m${m.mine ? " me" : ""}${stuck(m) ? " bad" : ""}" data-k="${m.id || "s" + m.seq}">${esc(m.body)}</div>`;
      if(m.state === "fail") h += `<button class="ch-fail" data-retry="${m.seq}">沒送出去，再送一次</button>`;
      else if(m.state === "retry") h += '<button class="ch-fail" aria-disabled="true">重送中…</button>';
      prev = m;
    }
    return h;
  }
  /* 字幕：最近兩句。自己沒送出去的那句釘在最下面，直到重送成功——照時間排的話，別人再講兩句它就被擠掉，沒人知道沒送到 */
  function caption(){
    const pin = NET.chat.filter(m => m.mine && stuck(m)).pop() || null, rest = NET.chat.filter(m => m !== pin), show = rest.slice(pin ? -1 : -2), newest = rest[rest.length - 1];
    if(pin) show.push(pin);
    return show.map(m => `<div class="ch-l${m.mine ? " me" : ""}${m === newest ? " new" : ""}${m === pin ? " bad" : ""}"><b>${m.mine ? "你" : esc(m.name)}</b><span>${esc(m.body)}</span>${m === pin ? `<i>${m.state === "retry" ? "重送中…" : "沒送出去"}</i>` : ""}</div>`).join("");
  }
  const put = (el, h) => { if(el.__h !== h){ el.__h = h; el.innerHTML = h; } };

  /* ---- 一份紀錄 ---- */
  function view(box){
    const v = {box, list:box.querySelector(".ch-list"), inner:box.querySelector(".ch-inner"), jump:box.querySelector(".ch-jump"), n:box.querySelector(".ch-n"), field:box.querySelector(".ch-box"), input:box.querySelector("input"), end:true, h:0, ack:0};
    v.list.addEventListener("scroll", () => { v.end = atEnd(v.list); jump(v); if(v === pad && open && v.end) looked(); }, {passive:true});
    /* 框變大變小（鍵盤出來、膠囊冒出來、藏起來又露出來）時話沒變，畫話那支不會跑。藏著的 scrollTop 是 0，
       一露出來就停在第一句：剛露出來從最新那句開始，原本在最底的留在最底，不在最底的不拉回去 */
    new ResizeObserver(() => { const h = v.list.clientHeight; if(h && (!v.h || v.end)) v.list.scrollTop = v.list.scrollHeight; v.h = h; jump(v); }).observe(v.list);
    /* 隔很遠就直接到：慢慢捲要一兩秒，中間又來一句還會被打斷、停在半路 */
    v.jump.onclick = () => v.list.scrollTo({top:v.list.scrollHeight, behavior:CALM.matches || v.list.scrollHeight - v.list.scrollTop > 1500 ? "auto" : "smooth"});
    v.inner.addEventListener("click", e => { const b = e.target.closest("[data-retry]"); if(b) NET.retry(+b.dataset.retry); });
    v.input.addEventListener("input", () => setDraft(v.input.value));
    v.input.addEventListener("keydown", e => { if(e.key === "Enter" && !composing(e)){ e.preventDefault(); send(); } });
    /* 牌桌的快速鍵（胡碰吃過、左右選牌、Enter 打牌）掛在 window：在這裡打的字不准傳上去，不然打一個 p 就碰了 */
    box.addEventListener("keydown", e => e.stopPropagation());
    /* 按鈕按下去不搶焦點：手機上焦點一離開打字框，鍵盤收、整張卡往下移，手指放開時按鈕已經不在那裡，click 永遠不會來 */
    box.addEventListener("mousedown", e => {
      if(e.target.closest("button")) return e.preventDefault();
      if(e.target !== v.input && e.target.closest(".ch-in")){ e.preventDefault(); v.input.focus({preventScroll:true}); }
    });
    box.querySelector(".ch-send").onclick = () => { send(); v.input.focus({preventScroll:true}); };
    return v;
  }
  function jump(v){
    const others = NET.chat.filter(m => !m.mine).length, bottom = !v.list.clientHeight || atEnd(v.list);
    if(bottom) v.ack = others; const n = Math.max(0, others - v.ack);
    v.jump.classList.toggle("on", !bottom); v.n.textContent = badge(n); v.jump.setAttribute("aria-label", n ? `跳到最新，${n} 句還沒看` : "跳到最新");
  }
  /* 在看舊話時：新的一句加在底下不動你；最舊的一句被擠掉（只留兩百句）時整串往上縮，要照原本看著的那句補回來 */
  function draw(v, h){
    const down = stick || !v.list.clientHeight || v.end || atEnd(v.list);   /* v.end：視窗剛變矮時量到的已經不是底了，用捲動時記下的 */
    if(h !== v.inner.__h){
      let k = null, y = 0; const top = v.list.getBoundingClientRect().top;
      if(!down) for(const m of v.inner.querySelectorAll("[data-k]")){ const r = m.getBoundingClientRect(); if(r.bottom > top){ k = m.dataset.k; y = r.top; break; } }
      put(v.inner, h); const m = k && v.inner.querySelector(`[data-k="${k}"]`); if(m) v.list.scrollTop += m.getBoundingClientRect().top - y;
    }
    if(down) v.list.scrollTop = v.list.scrollHeight; v.end = down || atEnd(v.list); jump(v);
  }

  /* ---- 打到一半的字只有一份：開房頁打到一半房主按了開始，牌桌上那個框裡還在 ---- */
  function setDraft(t){ draft = t; for(const v of [room, pad]) if(v){ if(v.input.value !== t) v.input.value = t; v.field.classList.toggle("has", !!t.trim()); } }
  /* 最後一個朋友剛好離開時送不出去：字留在框裡，不吃掉 */
  function send(){ const t = draft; if(!t.trim() || !NET.chatOn()) return; setDraft(""); stick = true; NET.say(t); stick = false; }

  /* ================= 零件 ================= */
  const talk = make(`<div class="talk" hidden><div class="lines" aria-live="polite" translate="no"></div><button aria-label="聊天">${TALK}<span class="ch-n"></span></button></div>`), lines = talk.firstChild, bell = talk.querySelector(".ch-n");
  const layer = make(`<div class="ch-sheet" hidden><div class="ch-dim"></div><button class="ch-turn">輪到<b>你</b>打牌</button><section class="pad" role="dialog" aria-label="聊天">${BOX}<button class="ch-x" aria-label="收起">${X}</button></section><i class="ch-foot"></i></div>`);
  const dim = layer.firstChild, turn = layer.querySelector(".ch-turn"), card = layer.querySelector(".pad"), foot = layer.lastChild;
  /* 開房頁的兩份先建好拿在手上，等 lobby.js 的空殼出現再放進去；它把右欄整塊重畫時，同一塊再放一次，打到一半的字不會不見。
     外面那層不佔版面（display:contents），room11.css 的排法照常 */
  const column = make(`<div class="ch-own"><div class="ch-hd">聊天</div>${BOX}</div>`), dock = make('<div class="ch-own"><div class="ch-cap" translate="no"></div><button class="ch-fake">說點什麼</button></div>'), cap = dock.firstChild;
  let room = null, pad = null; pad = view(card); room = view(column);
  document.body.append(talk, layer);

  /* 點話＝只想看前面講什麼，不跳鍵盤；點鈕、點「說點什麼」＝要打字。
     ⚠️ focus() 要在點下去的那一刻同步叫，iOS 才肯把鍵盤叫出來（隔一個 await 就不出來） */
  lines.onclick = cap.onclick = () => openPad(false); talk.lastChild.onclick = dock.lastChild.onclick = () => openPad(true);
  layer.querySelector(".ch-x").onclick = dim.onclick = turn.onclick = () => closePad();
  for(const b of [dim, turn]) b.addEventListener("mousedown", e => e.preventDefault());
  pad.input.addEventListener("focus", () => { kb = true; layout(); });
  pad.input.addEventListener("blur", () => { kb = false; layout(); });
  /* 打字時按吃碰：那一列是別人的，照樣不准搶焦點。焦點一離開打字框它就跟著卡片往下移，手指底下變成別的東西 */
  document.addEventListener("mousedown", e => { if(open && kb && e.target.closest && e.target.closest("#act")) e.preventDefault(); }, true);
  /* Esc：開著就先收起來。搶在牌桌前面——牌桌的 Esc 是「過」，收聊天收成放掉一張可以碰的牌就回不來了 */
  document.addEventListener("keydown", e => {
    if(e.key !== "Escape" || !open || composing(e) || document.querySelector("dialog[open]")) return;
    e.preventDefault(); e.stopPropagation(); closePad();
  }, true);
  room.input.addEventListener("keydown", e => { if(e.key === "Escape" && !composing(e)) room.input.blur(); });
  /* 開房頁電腦：沒在打字時按 Enter 就跳到打字框。牌桌上不做——那裡的 Enter 是打牌 */
  document.addEventListener("keydown", e => {
    if(e.key !== "Enter" || composing(e) || e.metaKey || e.ctrlKey || e.altKey || where() !== "room" || !room.list.clientHeight || document.querySelector("dialog[open]")) return;
    if(e.target.closest && e.target.closest("input,textarea,select,button,a,[contenteditable],[role=button]")) return;
    e.preventDefault(); room.input.focus();
  });
  const VV = window.visualViewport; if(VV){ VV.addEventListener("resize", layout); VV.addEventListener("scroll", layout); }
  addEventListener("resize", paint);
  for(const k of ["chat", "room", "out", "user"]) NET.on(k, paint);

  /* ================= 全部重畫一次 =================
     收話、送出、進出房、換頁、視窗變大小都走這裡。便宜：字沒變就不動 DOM */
  const place = (host, node) => { if(host.firstChild === node && host.lastChild === node) return; host.replaceChildren(node); if(node === column && room.end) room.list.scrollTop = room.list.scrollHeight; };
  function paint(){
    if(NET.code !== code) follow();
    const at = where(), on = !!at && NET.chatOn(), inRoom = on && at === "room", h = on ? bubbles() : "", c = on ? caption() : "";
    if(on && !was) NET.chatFetch(); was = on;              /* 剛坐下、第二個人剛進來：前面聊的補回來 */
    /* 右欄打到一半、牌局開始了：那一欄已經藏起來，手還在打，接下來的字會變成牌桌的快速鍵。換到牌桌的面板繼續打 */
    const typing = lastAt === "room" && at === "table" && roomKb; if(at !== "room") roomKb = false; lastAt = at;
    if(open && (!on || inRoom && !SMALL.matches)) closePad(true);

    const shell = document.querySelector(".room"), sheet = document.querySelector(".rm-sheet"), col = $("chRoom"), bar = $("chBar");
    for(const e of [shell, sheet]) if(e) e.classList.toggle("has-chat", inRoom);
    /* 手機橫拿：寬度算電腦、高度放不下一欄紀錄，右欄那塊改放字幕＋「說點什麼」，點開一樣是整層 */
    const mini = !NARROW.matches && SMALL.matches;
    if(col){ col.hidden = !inRoom; col.classList.toggle("mini", mini); if(!NARROW.matches) place(col, mini ? dock : column); }
    if(bar){ bar.hidden = !inRoom || open; if(NARROW.matches) place(bar, dock); }
    talk.hidden = !on || inRoom || open;

    if(inRoom){ draw(room, h); snap(sheet); }
    if(open) draw(pad, h);
    put(cap, c); put(lines, c);
    if(inRoom) readAll(); else if(open && pad.end) looked();
    ring(); if(open) layout();
    if(typing && on) openPad(true);
  }
  function looked(){ readAll(); ring(); }
  function ring(){ const n = unread(); bell.textContent = badge(n); talk.lastChild.setAttribute("aria-label", n ? `聊天，${n} 句還沒看` : "聊天"); }
  let roomKb = false; room.input.addEventListener("focus", () => { roomKb = true; }); room.input.addEventListener("blur", () => { if(where() === "room") roomKb = false; });

  /* 開房頁右欄：規則放不下、要捲的時候，切口停在段與段之間。平分的話常切在某段小標正下方，那一段看起來是空的 */
  function snap(sheet){
    const rules = sheet && sheet.querySelector(".rm-rules"); if(!rules) return; rules.style.flex = ""; if(NARROW.matches || rules.scrollHeight <= rules.clientHeight) return;
    const FADE = 18, fit = rules.clientHeight, top = rules.getBoundingClientRect().top - rules.scrollTop; let best = 0;
    for(const s of rules.querySelectorAll(".rm-sect")){ const b = s.getBoundingClientRect().bottom - top; if(b + FADE <= fit) best = b; }
    if(best) rules.style.flex = `0 0 ${Math.ceil(best + FADE)}px`;
  }

  /* ================= 點開之後 ================= */
  function openPad(k){
    const at = where(); if(!at || !NET.chatOn()) return;
    if(at === "room" && !SMALL.matches){ paint(); if(k) room.input.focus(); return; }
    open = true; wide = 0; layer.hidden = false; stick = true; paint(); stick = false;
    if(k) pad.input.focus({preventScroll:true}); layout();
    /* 輪到我了沒：牌桌演完動畫才算數，伺服器的推播不是那一刻，所以開著的時候自己看 */
    clearInterval(timer); timer = setInterval(() => { if(turnNow() !== turnKey) layout(); }, 250);
  }
  function closePad(quiet){
    if(!open) return; open = kb = false; clearInterval(timer); layer.hidden = true; if(document.activeElement === pad.input) pad.input.blur();
    document.body.classList.remove("typing"); document.documentElement.style.removeProperty("--actb");
    /* 有的 iOS 收鍵盤後整頁停在被推上去的位置。這一頁本來就不捲，直接歸位 */
    if(scrollY) scrollTo(0, 0);
    if(quiet !== true) paint();
  }
  const act = () => { const a = $("act"); return a && !a.hidden ? a.offsetHeight : 0; };
  /* 別人打的牌我能吃碰時，吃碰列自己就在旁邊，不必再講一次；膠囊只管「要回手牌挑一張打」 */
  const mineToToss = () => where() === "table" && !!myTurn() && !(NET.mine && NET.mine.view && NET.mine.view.G.phase === "claim");
  const turnNow = () => (mineToToss() ? "1" : "0") + act();
  let safe = null;
  const safeBottom = () => { if(safe === null){ const p = make('<div style="position:fixed;bottom:0;height:0;visibility:hidden;padding-bottom:env(safe-area-inset-bottom)"></div>'); document.body.append(p); safe = parseFloat(getComputedStyle(p).paddingBottom) || 0; p.remove(); } return safe; };

  /* 位置都從「看得到的那一塊」（visualViewport）的底往上算：鍵盤出來時它變矮，iOS 還會把頁面往上推，整層跟著它走，
     打字框才會剛好落在鍵盤上面。由下往上：卡片（紀錄＋打字框）、輪到你的膠囊、吃碰列 */
  function layout(){
    if(!open) return;
    const table = where() === "table"; turnKey = turnNow();
    /* 打字中不換長相：舊的 Android 鍵盤一出來整頁變矮，平板會從電腦版跳成手機版，焦點就掉了。真的轉螢幕時寬度會變 */
    if(!kb || innerWidth !== wide){ big = table && !SMALL.matches; wide = innerWidth; }
    const H = VV ? VV.height : innerHeight, top = VV ? VV.offsetTop : 0, fold = foot.getBoundingClientRect().bottom, end = pad.end;
    /* 平板在電腦版的長相打字：鍵盤一樣會蓋住下半，面板縮到鍵盤上面、吃碰列移上來 */
    const soft = kb && H * (VV ? VV.scale : 1) < fold - 120;
    layer.classList.toggle("tb", table); layer.classList.toggle("side", big);
    let flat = !NET.chat.length, up = null;                /* flat＝只有打字框那一列：還沒人講話，或鍵盤上面剩太少 */
    if(big){
      layer.style.top = soft ? Math.round(top) + "px" : ""; layer.style.height = card.style.bottom = ""; card.style.maxHeight = soft ? Math.round(H - 68) + "px" : ""; turn.classList.remove("on");
      if(soft) up = fold - top - H + GAP;
    }else{
      layer.style.top = Math.round(top) + "px"; layer.style.height = Math.round(H) + "px";
      const fb = kb ? GAP : 12 + safeBottom(), bar = $("bar"), roof = Math.max(0, (table ? bar ? bar.getBoundingClientRect().bottom : 0 : 140) - top);
      /* 膠囊和吃碰列的位子一直留著，它們冒出來時紀錄才不會跳 */
      let space = H - fb - roof - (table ? TURN + GAP + (act() || ACT) + GAP * 2 : 0); if(kb && table) space = Math.min(space, KB_CARD);
      if(space < 150) flat = true; card.style.bottom = fb + "px"; card.style.maxHeight = flat ? "" : Math.round(space) + "px"; card.classList.toggle("flat", flat);
      const on = turnKey[0] === "1", t = fb + card.offsetHeight + GAP; turn.style.bottom = t + "px"; turn.classList.toggle("on", on);
      if(table) up = fold - top - H + t + (on ? TURN + GAP : 0);
    }
    card.classList.toggle("flat", flat);
    document.body.classList.toggle("typing", up !== null);
    if(up !== null) document.documentElement.style.setProperty("--actb", Math.round(up) + "px"); else document.documentElement.style.removeProperty("--actb");
    if(end) pad.list.scrollTop = pad.list.scrollHeight; jump(pad);
  }

  return {paint, openPad, closePad, get open(){ return open; }};
}
