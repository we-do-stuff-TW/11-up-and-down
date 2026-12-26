/* 測試用的假 supabase-js，在瀏覽器裡跑（_mjnet.ts 把麻將頁那支 CDN 的 <script> 換成它）。
   ------------------------------------------------------------
   只假一層：函式、推播、讀表都送去本機那台 _mjnet.ts，那邊是真的伺服器程式、真的 Postgres。
   頁面、net.js、online.js 一個字都不換，所以這裡的脾氣要跟真的 supabase-js 2.116.0 一樣（12-26 拿真的那支對著小伺服器跑過）：
   · removeChannel 當場就把頻道拿掉、同步給一次 CLOSED；同名的馬上可以再開，拿到的是新的一條。
   · 開著的頻道不能再 .on()，會丟例外。
   · 連線斷了每一條頻道都給 CHANNEL_ERROR，1、2、5、10 秒重接，接上了同一個 callback 再響一次 SUBSCRIBED。
   · SUBSCRIBED 不代表推播真的開始流了（2.116.0 的型別檔自己寫的）：預設會有一小段聽不到，頻道開 postgres_changes_options.wait 才會等。
   · onAuthStateChange 一註冊就會收到 INITIAL_SESSION；callback 裡拿著鎖，在裡面等 getSession 會互等。
   做得比真的寬鬆的話，這裡綠、線上紅。沒做的寫法一律丟錯，不安靜地回空。

   你是誰：網址 ?uid=1（或整串 uuid）、&name=阿哲。跟真的一樣放在 localStorage 的 sb-…-auth-token（game.js 看有沒有那把
   鑰匙決定要不要去登入），重新整理還是同一個人；頁面把那把鑰匙刪掉＝登出。

   網路壞掉（從外面設，馬上生效）：
     __fault.drop    0～1，這個比例的呼叫會不見。一半是去程掉的（伺服器沒收到），一半是回程掉的（伺服器收了、你不知道）
     __fault.delay   毫秒，來回各慢這麼多
     __fault.deaf    true＝推播斷線、接不回來（頁面會收到 CHANNEL_ERROR）；"mute"＝看起來接著、其實什麼都收不到
     __fault.offline true＝整個沒網路：呼叫馬上失敗、送到一半的石沉大海、推播斷線、navigator.onLine 變 false
   __fault.calls 是最近 80 趟呼叫，__fault.pushed 是收到幾條推播：卡住的時候看它。 */
(function(){
  "use strict";
  const SB = "https://psuchtzacdppdpltpglg.supabase.co", FN = SB + "/functions/v1/", JOIN_MS = 10000, RETRY = [1000, 2000, 5000, 10000];
  const conf = window.__mjnet || {}, Q = new URLSearchParams(location.search);
  if(conf.speed) window.__speed = conf.speed;          /* 整個時鐘加速，見 _mjnet.ts 的 SEAMS */
  const get = k => { try{ return localStorage.getItem(k); }catch(e){ return null; } }, set = (k, v) => { try{ v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); }catch(e){ /* 無痕 */ } };
  const uuid = s => /^[0-9a-f]{8}-/i.test(s) ? s.toLowerCase() : "00000000-0000-4000-8000-" + [...String(s)].map(c => c.charCodeAt(0).toString(16)).join("").slice(-12).padStart(12, "0");
  const KEY = "sb-psuchtzacdppdpltpglg-auth-token", me = () => { try{ return JSON.parse(get(KEY)); }catch(e){ return null; } };
  const mint = (id, meta) => set(KEY, JSON.stringify({access_token:id, refresh_token:"r", token_type:"bearer", user:{id, email:id.slice(-4) + "@test", user_metadata:meta}}));
  const uid = () => { const s = me(); return s ? s.access_token : ""; };
  if(Q.get("uid") && uid() !== uuid(Q.get("uid"))) mint(uuid(Q.get("uid")), {full_name:Q.get("name") || "玩家" + Q.get("uid").slice(0, 6)});
  const nap = ms => new Promise(r => setTimeout(r, ms));

  /* ---- 網路壞掉 ---- */
  const F = {drop:0, delay:0, deaf:false, offline:false}, lost = new Set(), ctl = {calls:[], pushed:0};
  const onLine = Object.getOwnPropertyDescriptor(Navigator.prototype, "onLine");
  Object.defineProperty(navigator, "onLine", {configurable:true, get(){ return F.offline ? false : onLine.get.call(navigator); }});
  for(const k in F) Object.defineProperty(ctl, k, {enumerable:true, get(){ return F[k]; }, set(v){
    if(F[k] === v) return; F[k] = v;
    if(k === "offline" && v) for(const f of [...lost]) f();
    if((k === "offline" || k === "deaf") && v && F.deaf !== "mute") cut();
    if(k === "offline") window.dispatchEvent(new Event(v ? "offline" : "online"));
  }});
  Object.defineProperty(window, "__fault", {get(){ return ctl; }, set(o){ Object.assign(ctl, o); }});

  /* ---- 呼叫函式：跟瀏覽器的 fetch 一樣會被 abort、會不通，但送出去的那一份伺服器一定收得到（真的網路也不會因為你不等了就收回來）---- */
  const realFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input.url || String(input);
    if(url.indexOf(SB) !== 0) return realFetch(input, init);
    if(url.indexOf(FN) !== 0){ console.error("假 supabase：沒有做 " + url); return Promise.reject(new TypeError("沒有做 " + url)); }
    return net("/__fn/" + url.slice(FN.length), init || {});
  };
  function net(path, init){
    const rec = {at:Date.now(), what:"", ms:null, status:"…"}; try{ const b = JSON.parse(init.body); rec.what = (b.action || b.table || "") + (b.n === undefined ? "" : " n=" + b.n) + (b.a ? " " + JSON.stringify(b.a) : ""); }catch(e){ /* 沒有內容 */ }
    ctl.calls.push(rec); if(ctl.calls.length > 80) ctl.calls.shift();
    return new Promise((ok, no) => {
      const sig = init.signal, bye = (e, why) => { rec.ms = Date.now() - rec.at; rec.status = why; no(e); }, aborted = () => bye(new DOMException("The operation was aborted.", "AbortError"), "放棄");
      if(sig){ if(sig.aborted) return aborted(); sig.addEventListener("abort", aborted, {once:true}); }
      if(F.offline){ setTimeout(() => bye(new TypeError("Failed to fetch"), "沒網路"), 5); return; }
      const hit = F.drop && Math.random() < F.drop ? Math.random() < .5 ? "去程掉" : "回程掉" : "", quick = Math.random() < .5;
      let gone = false; const lose = () => { gone = true; rec.status = "斷在半路"; }; lost.add(lose);
      const end = () => lost.delete(lose), failed = why => { end(); if(quick) bye(new TypeError("Failed to fetch"), why); else rec.status = why + "（一直不回）"; };
      (async () => {
        if(F.delay) await nap(F.delay);
        if(gone) return end(); if(hit === "去程掉") return failed(hit);
        const r = await realFetch(path, {method:init.method || "GET", headers:init.headers, body:init.body}), text = await r.text();
        if(F.delay) await nap(F.delay);
        if(gone) return end(); if(hit) return failed(hit);
        end(); if(rec.ms === null){ rec.ms = Date.now() - rec.at; rec.status = r.status; } ok(new Response(text, {status:r.status, headers:r.headers}));
      })().catch(e => { end(); if(!gone) bye(e, "錯 " + e); });
    });
  }

  /* ---- 推播 ---- */
  let ws = null, up = false, tries = 0, retry = null, ref = 0, turn = 0; const chans = new Set();
  const blocked = () => F.offline || F.deaf === true;
  function dead(){ up = false; ws = null; for(const c of [...chans]) if(c.st === "joining" || c.st === "joined"){ c.st = "errored"; clearTimeout(c.tm); c.cb && c.cb("CHANNEL_ERROR", new Error("連線斷了")); } again(); }
  function cut(){ if(!ws) return; const w = ws; w.onclose = w.onmessage = w.onopen = w.onerror = null; w.close(); dead(); }
  function again(){ if(retry || !chans.size) return; retry = setTimeout(() => { retry = null; connect(); }, RETRY[Math.min(tries++, RETRY.length - 1)]); }
  function connect(){
    if(ws || !chans.size) return; if(blocked()){ setTimeout(() => { if(!ws) dead(); }, 5); return; }
    const w = ws = new WebSocket(`ws${location.protocol === "https:" ? "s" : ""}://${location.host}/__rt?uid=${encodeURIComponent(uid())}`);
    w.onopen = () => { up = true; tries = 0; for(const c of chans) if(c.st !== "joined") join(c); };
    w.onclose = () => { if(ws === w) dead(); };
    w.onmessage = e => {
      const m = JSON.parse(e.data), c = [...chans].find(x => x.ref === m.ref); if(!c || F.offline || F.deaf) return;
      if(m.t === "ok"){ clearTimeout(c.tm); c.st = "joined"; c.cb && c.cb("SUBSCRIBED"); return; }
      const give = () => { if(!chans.has(c) || F.offline || F.deaf) return; ctl.pushed++; const p = m.p; for(const b of c.binds) if((b.f.event === "*" || b.f.event === p.eventType) && b.f.table === p.table && m.hit.includes(b.i)) b.fn(p); };
      /* 慢歸慢，先來的還是先到 */
      turn = Math.max(turn, Date.now() + F.delay); const w8 = turn - Date.now(); w8 > 0 ? setTimeout(give, w8) : give();
    };
  }
  function join(c){
    c.st = "joining"; c.ref = ++ref; clearTimeout(c.tm);
    c.tm = setTimeout(() => { if(c.st !== "joining") return; c.st = "errored"; c.cb && c.cb("TIMED_OUT"); if(up && chans.has(c)) setTimeout(() => { if(chans.has(c) && up && c.st === "errored") join(c); }, 1000); }, JOIN_MS);
    if(up) ws.send(JSON.stringify({t:"join", ref:c.ref, name:c.topic, wait:c.wait, binds:c.binds.map(b => b.f)}));
  }
  class Channel{
    constructor(topic, o){ this.topic = topic; this.wait = !!(o && o.config && o.config.postgres_changes_options && o.config.postgres_changes_options.wait); this.binds = []; this.st = "closed"; this.cb = null; this.ref = 0; this.tm = null; }
    get state(){ return this.st; }
    on(type, f, fn){
      if(this.st === "joined" || this.st === "joining") throw new Error("cannot add `" + type + "` callbacks for " + this.topic + " after `subscribe()`.");
      if(type !== "postgres_changes") throw new Error("假 supabase：頻道只做了 postgres_changes，沒做 " + type);
      this.binds.push({f, fn, i:this.binds.length}); return this;
    }
    subscribe(cb){ if(this.st !== "closed") return this; this.cb = cb || null; chans.add(this); this.st = "joining"; if(up) join(this); else{ const c = this; c.tm = setTimeout(() => { if(c.st === "joining"){ c.st = "errored"; c.cb && c.cb("TIMED_OUT"); } }, JOIN_MS); if(!ws) connect(); } return this; }
    unsubscribe(){ return drop(this); }
  }
  const drop = c => { if(!chans.delete(c)) return Promise.resolve("ok"); clearTimeout(c.tm); if(up) ws.send(JSON.stringify({t:"leave", ref:c.ref})); c.st = "closed"; c.cb && c.cb("CLOSED"); return Promise.resolve("ok"); };

  /* ---- 登入 ---- */
  const subs = new Set(); let lock = Promise.resolve();
  const locked = f => { const p = lock.then(f, f); lock = p.catch(() => {}); return p; };
  const session = () => { const s = me(); return s && Object.assign(s, {expires_at:Math.floor(Date.now() / 1000) + 3600}); };
  const fire = (ev, s) => locked(async () => { for(const f of [...subs]) await f(ev, s); });
  const auth = {
    getSession:() => locked(() => ({data:{session:session()}, error:null})),
    getUser:() => locked(() => { const s = session(); return {data:{user:s && s.user}, error:null}; }),
    onAuthStateChange(f){ subs.add(f); locked(() => f("INITIAL_SESSION", session())); return {data:{subscription:{id:"x", unsubscribe:() => { subs.delete(f); }}}}; },
    signOut(){ set(KEY, null); return fire("SIGNED_OUT", null).then(() => ({error:null})); },
    updateUser(o){ const old = me(); if(old) mint(old.access_token, Object.assign(old.user.user_metadata, o && o.data)); const s = session(); return fire("USER_UPDATED", s).then(() => ({data:{user:s && s.user}, error:null})); },
  };

  /* ---- 讀表（戰績）：真的用你的身分去問資料庫，讀取規則擋不擋得住在那邊 ---- */
  class Rows{
    constructor(table){ this.q = {table, select:null, where:[], order:[], limit:null, one:""}; for(const op of ["eq", "neq", "gt", "gte", "lt", "lte", "in", "is"]) this[op] = (c, v) => { this.q.where.push([op, c, v]); return this; }; }
    select(c){ this.q.select = c || "*"; return this; }
    order(c, o){ this.q.order.push([c, !(o && o.ascending === false)]); return this; }
    limit(n){ this.q.limit = n; return this; }
    single(){ this.q.one = "single"; return this; } maybeSingle(){ this.q.one = "maybe"; return this; }
    then(ok, no){
      return net("/__rest", {method:"POST", headers:{"Content-Type":"application/json", Authorization:"Bearer " + uid()}, body:JSON.stringify(this.q)}).then(r => r.json())
        .catch(e => ({data:null, error:{message:String(e && e.message || e)}, status:0})).then(ok, no);
    }
  }

  window.supabase = {createClient(url, key){
    if(url !== SB) throw new Error("假 supabase：網址不是我們的專案 " + url); if(!key) throw new Error("假 supabase：沒有給公開金鑰");
    return {auth, from:t => new Rows(t), removeChannel:drop, getChannels:() => [...chans], removeAllChannels:() => Promise.all([...chans].map(drop)),
      channel(name, o){ const t = "realtime:" + name, old = [...chans].find(c => c.topic === t); return old || new Channel(t, o); }};
  }};
})();
