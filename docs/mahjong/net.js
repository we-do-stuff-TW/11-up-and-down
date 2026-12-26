/* ============================================================
   台灣麻將 — 連線
   ------------------------------------------------------------
   這支只管一件事：手上有一份「伺服器最新說的話」。room＝整桌都看得到的那一列，
   mine＝只給我的那一份（遮過的現況＋最近的事件）。怎麼演是 online.js 的事，長怎樣是 lobby.js／chat.js 的事。

   做法照 11（docs/index.html 的 api／applyRow／chanStatus），那邊每一條都是出過事才長出來的：
   · 玩家按下去的那一下永遠排得上隊；背景的 state／tick 可以被它搶斷。
   · 一趟有逾時。fetch 掛著不回的時候，後面每一手都卡在它後面，看起來就是「牌亮著卻打不出去」。
   · 推播斷了要知道（心跳改 2 秒），接上的那一刻問一次漏掉的。
   · 新舊只看 rev。推播缺的欄位是「沒變」，不是「空的」。

   寫成一個工廠、東西從外面塞進來：壓力測試一支程式裡要開好幾桌、每桌四個人。
   ============================================================ */
const TMO = 8000, TMO_TOKEN = 6000, AFK_MS = 30000, CHAT_KEEP = 200;
const BG = {tick:1, state:1};
const limit = (p, ms) => new Promise((ok, no) => { const t = setTimeout(() => no(new Error("逾時")), ms); Promise.resolve(p).then(v => { clearTimeout(t); ok(v); }, e => { clearTimeout(t); no(e); }); });
export const nap = ms => new Promise(r => setTimeout(r, ms));

/* sb＝supabase client；url＝函式網址；key＝公開金鑰；store＝{get,set}（localStorage，壞了也不能丟例外） */
export function createNet({sb, url, key, store, fetch:get}){
  get = get || ((...a) => fetch(...a));
  const ears = {}, tell = (k, v) => { for(const f of ears[k] || []) f(v); };
  const N = {
    user:null,                    /* {uid, name, av}；沒登入是 null */
    pid:null, code:null, room:null, mine:null,
    lost:false,                   /* 連不上：連著兩趟沒回話 */
    chat:[],                      /* {id, pid, name, body, mine, state:"sent"|"sending"|"fail"|"retry", seq} */
    /* "room" 桌子變了／"hand" 我那份變了／"out" 我不在這桌了／"user" 登入登出／"link" 通不通／"chat" 有新話／"signin" 要去登入 */
    on(k, f){ (ears[k] = ears[k] || []).push(f); },
  };

  /* ---- 時鐘：倒數是伺服器說的時刻，每台裝置的時鐘差很多。來回最快的那一趟最準 ---- */
  let off = 0, best = Infinity;
  const sample = (srv, a, b) => { const rtt = b - a; best += 40; if(rtt <= best){ best = rtt; off = srv - (a + b) / 2; } };
  N.now = () => Date.now() + off;

  /* ---- 登入 ---- */
  let tok = null, exp = 0;
  async function token(){
    if(tok && Date.now() < exp) return tok;
    const r = await limit(sb.auth.getSession(), TMO_TOKEN), s = r && r.data && r.data.session, e = r && r.error;
    /* 換鑰匙那一下剛好斷網，跟「沒登入」長得一樣（都沒有 session）。當成沒登入的話，打到一半會被丟去登入頁 */
    if(!s && e && (e.name === "AuthRetryableFetchError" || !e.status || e.status >= 500)) throw e;
    tok = s ? s.access_token : null; exp = s ? (s.expires_at ? s.expires_at * 1000 : Date.now() + 3600000) - 60000 : 0;
    return tok;
  }
  /* 這台的時鐘慢幾分鐘：它以為鑰匙還能用，伺服器說過期了。先換一把再說；真的換不到（被登出）才算沒登入。回 true＝不用去登入頁 */
  let renewed = -1e9;
  async function renew(){
    const t = Date.now(); if(t - renewed < 20000) return false; renewed = t;
    try{ const r = await limit(sb.auth.refreshSession(), TMO_TOKEN), s = r && r.data && r.data.session, e = r && r.error; if(s){ tok = s.access_token; exp = Date.now() + (s.expires_in || 3600) * 1000 - 60000; return true; } return !!e && (e.name === "AuthRetryableFetchError" || !e.status || e.status >= 500); }
    catch(e){ return true; }
  }
  function adopt(u){
    if(!u){ N.user = null; return tell("user"); }
    const m = u.user_metadata || {}, full = m.full_name || m.name || (u.email || "").split("@")[0] || "", mineName = (m.prefs && m.prefs.name) || store.get("ud.name");
    N.user = {uid:u.id, av:m.avatar_url || m.picture || null, name:String(mineName || (full.length <= 10 ? full : full.split(/\s+/)[0]) || "玩家").slice(0, 10)};
    tell("user");
  }
  /* 回 true＝登入著 */
  N.boot = async () => {
    if(!sb) return false;
    let s = null; try{ s = (await limit(sb.auth.getSession(), TMO_TOKEN)).data.session; }catch(e){ /* 當作沒登入 */ }
    /* ⚠️ 這個 callback 裡不准呼叫 sb.auth 的任何東西：supabase-js 拿著鎖在叫它，會互等 */
    sb.auth.onAuthStateChange((ev, x) => { tok = null; exp = 0; if(x && x.user) adopt(x.user); else if(ev === "SIGNED_OUT") adopt(null); });
    if(s) adopt(s.user); return !!s;
  };
  N.signOut = async () => { N.leave(); try{ await limit(sb.auth.signOut(), TMO_TOKEN); }catch(e){ /* 網路斷也要登得出去 */ } adopt(null); };

  /* ---- 跟伺服器說話 ---- */
  let tail = Promise.resolve(), queued = 0, urgent = 0, busy = false, cur = null, fails = 0;
  const link = bad => { if(bad !== N.lost){ N.lost = bad; tell("link"); } };
  /* 回伺服器的回應（被打回時有 error）；沒接通回 null。不會丟例外 */
  N.api = (action, args, force) => {
    const bg = !!BG[action] && !force;
    if(bg && (busy || queued)) return Promise.resolve(null);
    const mineTurn = !BG[action]; if(mineTurn){ urgent++; if(cur && (cur.bg || action === "act" && cur.soft)) cur.cut(); }
    queued++;
    /* 強制的 state 也讓路：玩家那一手的回話本來就帶著現在的真相，讓它排在前面等逾時就是「按了沒反應」 */
    const go = () => BG[action] && urgent ? null : call(action, args || {});
    return tail = tail.then(go, go).catch(() => null).then(d => { queued--; if(mineTurn) urgent--; return d; });
  };
  async function call(action, args){
    const ac = new AbortController(), job = {bg:!!BG[action], /* 開始、下一局還掛著，桌子其實已經在打了：出牌不排在它們後面 */ soft:action !== "act", n:action === "act" ? args.n : null, gone:false, cut(){ job.gone = true; ac.abort(); }}, code = args.code || N.code, t = setTimeout(() => ac.abort(), TMO);
    cur = job; busy = true;
    try{
      const jwt = await token(); if(!jwt){ tell("signin"); return null; } if(job.gone) return null;
      const sent = Date.now(), r = await get(url, {method:"POST", headers:{"Content-Type":"application/json", apikey:key, Authorization:"Bearer " + jwt}, signal:ac.signal, body:JSON.stringify(Object.assign({action, name:N.user ? N.user.name : "", code}, args))});
      const d = await r.json().catch(() => ({}));
      if(d.signin || r.status === 401){ tok = null; if(!await renew()) tell("signin", true); return null; }
      if(r.status >= 500 || !r.ok && !d.error) throw new Error("伺服器 " + r.status);
      if(typeof d.now === "number") sample(d.now, sent, Date.now());
      if(d.pid) N.pid = d.pid; fails = 0; link(false); d.status = r.status;
      /* 被打回時伺服器也附上那一刻的真相，照收。只有現在這一桌的才收：離開之後才到的回話是舊桌的 */
      if(d.room && N.code === d.room.code){ takeRoom(d.room); if(d.me !== undefined) takeHand(d.me); }
      return d;
    }catch(e){ if(job.gone) return null; if(++fails >= 2 || !job.bg) link(true); return null; }
    finally{ clearTimeout(t); if(cur === job) cur = null; busy = false; }
  }

  /* ---- 收伺服器說的話 ---- */
  let chase = 0, asking = false, more = false;
  /* 問到有答案為止。問的途中又有人要問：那一趟可能是漏掉之前讀的，答完再問一次 */
  async function again(){
    if(asking){ more = true; return; } asking = true;
    for(let k = 0, code = N.code; N.code && N.code === code && k < 40; k++){ more = false; const d = await N.api("state", {}, true); if(d && !more) break; if(!d) await nap(Math.min(2000, 250 * (k + 1))); }
    asking = false; if(more && N.code){ more = false; again(); }
  }
  const seatIn = R => R ? R.seats.findIndex(s => s.kind === "human" && s.pid === N.pid) : -1;
  function takeRoom(row){
    if(!row || row.code !== N.code) return;
    if(["rev", "seats", "phase", "cfg", "seen", "ready"].some(k => row[k] === undefined || row[k] === null)) return again();
    const old = N.room, seen = Object.assign({}, row.seen); if(old) for(const p in old.seen) seen[p] = Math.max(seen[p] || 0, old.seen[p]);
    if(old && row.rev < old.rev){ old.seen = seen; return; }
    N.room = Object.assign({}, row, {seen}); if(row.phase === "lobby") N.mine = null;
    if(N.pid && seatIn(N.room) < 0){ const code = N.code; drop(); tell("out", code); return; }
    /* 桌子往前走了，我那一份還沒到：兩條推播一前一後，等一下；還沒有就自己去問 */
    if(row.phase !== "lobby" && (!N.mine || N.mine.rev < row.rev)){ clearTimeout(chase); chase = setTimeout(() => { if(N.room && N.room.phase !== "lobby" && (!N.mine || N.mine.rev < N.room.rev)) again(); }, 350); }
    tell("room");
  }
  function takeHand(h){
    if(!h || h.code && h.code !== N.code || h.pid && N.pid && h.pid !== N.pid) return;
    if(!h.view || !h.ev || h.rev === undefined) return again();
    if(N.mine && h.rev < N.mine.rev || N.room && N.room.phase === "lobby" && h.rev <= N.room.rev) return;
    N.mine = {seat:h.seat, rev:+h.rev, n:+h.n, view:h.view, ev:h.ev, until:h.until === null || h.until === undefined ? null : +h.until, at:Date.now()};
    /* 我那一手其實收到了、只是回話掉在路上：不等逾時，不然下一輪輪到我時還排在它後面 */
    if(cur && cur.n !== null && N.mine.n > cur.n) cur.cut();
    tell("hand");
  }

  /* ---- 推播 ---- */
  let chan = null, talk = null, rt = "", deafAt = 0, beat = 0;
  function subscribe(){
    const code = N.code; unsubscribe(); deafAt = Date.now(); rt = "";
    /* ⚠️ 預設的 SUBSCRIBED 只代表頻道開了，資料庫那半還沒開始流：剛坐下那一兩秒開打，第一則就漏掉，要等十秒的心跳才補上。
       wait 是「真的開始流了才說接上」；兩秒後再問一次是保險 */
    const WAIT = {config:{postgres_changes_options:{wait:true}}};
    const ch = chan = sb.channel("mj-" + code, WAIT), f = "code=eq." + code, mineOnly = fn => p => { if(chan === ch && p && p.new && p.new.code) fn(p.new); };
    ch.on("postgres_changes", {event:"*", schema:"public", table:"mj_rooms", filter:f}, mineOnly(takeRoom))
      .on("postgres_changes", {event:"*", schema:"public", table:"mj_hands", filter:f}, mineOnly(takeHand))
      .subscribe(st => { if(chan !== ch) return; rt = st; if(st === "SUBSCRIBED"){ again(); setTimeout(() => { if(chan === ch) again(); }, 2000); } else if(!deafAt) deafAt = Date.now(); if(st === "SUBSCRIBED") deafAt = 0; });
    /* 聊天自己一條：它訂不上，不准連累牌局 */
    const tk = talk = sb.channel("mj-chat-" + code, WAIT);
    tk.on("postgres_changes", {event:"INSERT", schema:"public", table:"mj_chat", filter:f}, p => { if(talk === tk && p && p.new) hear([p.new]); }).subscribe(st => { if(talk === tk && st === "SUBSCRIBED") N.chatFetch(); });
  }
  function unsubscribe(){ for(const c of [chan, talk]) if(c) try{ sb.removeChannel(c); }catch(e){ /* 已經斷了 */ } chan = talk = null; }
  /* 心跳：我還在（30 秒沒消息，位子由電腦代打）。打牌中用 tick：順便替整桌看時間，專門敲的那個人不在了也有人敲 */
  const pulse = setInterval(() => {
    if(!N.code) return; const t = Date.now(), deaf = rt !== "SUBSCRIBED";
    if(deaf && deafAt && t - deafAt > 20000) subscribe();
    if(t - beat < (deaf || N.lost ? 2000 : 10000)) return;
    beat = t; N.api(N.room && N.room.phase === "play" ? "tick" : "state");
  }, 500);
  /* 回到前景、網路回來：先問現在怎樣了 */
  N.wake = () => { if(N.code){ again(); N.chatFetch(); } };
  N.close = () => { clearInterval(pulse); clearTimeout(chase); unsubscribe(); N.code = null; };

  /* ---- 進出一桌 ---- */
  function drop(){ clearTimeout(chase); unsubscribe(); N.code = N.room = N.mine = null; N.chat = []; store.set("mj.room", null); tell("chat"); }
  let coming = null;                              /* 正要坐進去的那一桌 */
  async function enter(action, args, code){
    if(N.code) N.leave(); coming = code || null;
    const d = await N.api(action, args); if(coming === (code || null)) coming = null; if(!d) return {error:"連不上伺服器"}; if(d.error) return d;
    N.code = d.room.code; N.room = N.mine = null; N.chat = []; store.set("mj.room", N.code); takeRoom(d.room); if(d.me) takeHand(d.me); subscribe(); beat = Date.now(); return d;
  }
  /* 回 {error} 或伺服器的回應 */
  N.create = cfg => enter("create", {cfg});
  N.join = code => enter("join", {code}, code);
  /* 沒接通補送一次。但人已經又坐回同一桌就不補：那一趟會排在坐下後面，把自己踢出去 */
  N.leave = () => { const code = N.code; if(!code) return Promise.resolve(); drop(); return N.api("leave", {code}).then(d => d || coming === code || N.code === code ? d : N.api("leave", {code})); };
  N.last = () => store.get("mj.room");
  N.forget = () => store.set("mj.room", null);

  /* ---- 桌上的人 ---- */
  N.seat = () => seatIn(N.room);
  N.live = s => s.kind === "human" && (s.pid === N.pid || N.now() - (N.room.seen[s.pid] || 0) < AFK_MS);
  N.isHost = () => !!N.room && (N.room.host_pid === N.pid || N.seat() >= 0 && !N.room.seats.some(s => s.pid === N.room.host_pid && N.live(s)));
  /* 從我看過去的四個人：0 我、1 右手邊（下家）、2 對面、3 左手邊 */
  N.around = () => { const me = Math.max(0, N.seat()); return [0, 1, 2, 3].map(r => N.room.seats[(me + r) % 4]); };
  /* 線上的真人照座位排，第一個負責敲 tick */
  N.rank = () => N.room ? N.room.seats.filter(s => N.live(s)).findIndex(s => s.pid === N.pid) : -1;

  /* ================= 聊天 =================
     自己走一條路，不排進上面那條隊伍：一句話卡住不能連累出牌。規矩同 11 的聊天室 */
  let seq = 0, fetching = null;                   /* 正在抓哪一桌的話。跟著房號走：上一桌的還沒回來，不能擋住這一桌 */
  N.chatOn = () => !!N.room && N.seat() >= 0 && N.room.seats.some(s => s.kind === "human" && s.pid !== N.pid);
  async function post(action, args){
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), TMO);
    try{ const jwt = await token(); if(!jwt) return null; const r = await get(url, {method:"POST", headers:{"Content-Type":"application/json", apikey:key, Authorization:"Bearer " + jwt}, signal:ac.signal, body:JSON.stringify(Object.assign({action, code:N.code}, args))}); const d = await r.json(); return r.ok && !d.error ? d : null; }
    catch(e){ return null; }finally{ clearTimeout(t); }
  }
  function hear(rows){
    let hit = false;
    for(const r of rows){
      const id = +r.id; if(!id || N.chat.some(m => m.id === id)) continue;
      const own = r.pid === N.pid, m = own && N.chat.find(x => !x.id && x.body === r.body);
      if(m){ m.id = id; m.state = "sent"; } else N.chat.push({id, pid:r.pid, name:r.name, body:r.body, mine:own, state:"sent", seq:++seq});
      hit = true;
    }
    if(hit) sorted();
  }
  function sorted(){ N.chat.sort((a, b) => a.id && b.id ? a.id - b.id : a.id ? -1 : b.id ? 1 : a.seq - b.seq); if(N.chat.length > CHAT_KEEP) N.chat.splice(0, N.chat.length - CHAT_KEEP); tell("chat"); }
  N.chatFetch = async () => { const code = N.code; if(fetching === code || !N.chatOn()) return; fetching = code; const d = await post("chat", {after:0}); if(fetching === code) fetching = null; if(d && code === N.code) hear(d.chat || []); };
  async function deliver(m){ const code = N.code, d = await post("say", {text:m.body}); if(code !== N.code) return; if(d && d.msg){ const id = +d.msg.id, twin = N.chat.find(x => x !== m && x.id === id); if(twin) N.chat.splice(N.chat.indexOf(m), 1); else m.id = id; m.state = "sent"; } else if(!m.id) m.state = "fail"; sorted(); }
  N.say = text => { text = String(text || "").replace(/\s+/g, " ").trim(); if(!text || !N.chatOn()) return; const m = {id:0, pid:N.pid, name:"", body:text, mine:true, state:"sending", seq:++seq}; N.chat.push(m); sorted(); deliver(m); };
  N.retry = s => { const m = N.chat.find(x => x.seq === s && x.state === "fail"); if(m){ m.state = "retry"; tell("chat"); deliver(m); } };
  return N;
}
