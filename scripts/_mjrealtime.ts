// 台灣麻將壓力測試的底座：一個行程裡假裝有「很多台手機＋一條爛網路＋Supabase 的推播」。
// 用的人是 mahjong_stress.ts。伺服器與資料庫是真的（_mjserver.ts），網頁那兩支（net.js、online.js）也是真的，
// 這裡只假三樣：時間、網路、推播。
//
// ⚠️ 這支要第一個 import：它換掉 Date.now，_mjserver.ts 會在它上面再疊一層（clock.skew）。順序反過來伺服器就用真的時間。
//
// 時間是「跳」的，不是加速的：把計時器收進自己的排程，沒有事在算的時候直接跳到下一件事。好處有兩個——
//   一、等 30 秒不用真的等，快慢只看 CPU；
//   二、機器很忙的時候不會誤判成「卡住」（加速 N 倍的話，GC 停 0.2 秒就等於畫面停了 N×0.2 秒）。
// 亂數也全部換成種子（Math.random、crypto.getRandomValues），所以同一個 SEED 重跑，每一步都一樣。
import { setImmediate as turn } from "node:timers";
import * as E from "../docs/mahjong/engine.js";

// deno-lint-ignore no-explicit-any
export type Any = any;
export type Rnd = () => number;
export const rng = (seed: number) => (E as Any).rng(seed) as Rnd;
const G = globalThis as Any;

/* ════════════ 時鐘 ════════════ */
const R = { st: G.setTimeout.bind(G), ct: G.clearTimeout.bind(G), si: G.setInterval.bind(G), ci: G.clearInterval.bind(G), now: Date.now.bind(Date), rand: Math.random, grv: crypto.getRandomValues.bind(crypto) };
export type Ev = { at: number; seq: number; fn: (() => void) | null };
export const EPOCH = 1_800_000_000_000;
/** on＝時間歸我們管；now＝伺服器的時刻（毫秒）；busy＝資料庫還有幾句在跑（真的在算，時間不准跳） */
export const T = { on: false, now: EPOCH, busy: 0, fired: 0, age: 0, clash: 0, rnd: R.rand as Rnd, dice: R.rand as Rnd };
let heap: Ev[] = [], seq = 0;
const less = (a: Ev, b: Ev) => a.at < b.at || a.at === b.at && a.seq < b.seq;
function push(e: Ev) { let i = heap.length; heap.push(e); while (i) { const p = i - 1 >> 1; if (!less(heap[i], heap[p])) break; [heap[i], heap[p]] = [heap[p], heap[i]]; i = p; } }
function pop(): Ev | undefined {
  const top = heap[0], last = heap.pop(); if (!heap.length || !last) return top; heap[0] = last;
  for (let i = 0; ;) { let m = i; const l = 2 * i + 1, r = l + 1; if (l < heap.length && less(heap[l], heap[m])) m = l; if (r < heap.length && less(heap[r], heap[m])) m = r; if (m === i) return top; [heap[i], heap[m]] = [heap[m], heap[i]]; i = m; }
}
export function later(ms: number, fn: () => void): Ev { const e = { at: T.now + Math.max(0, Math.ceil(ms || 0)), seq: seq++, fn }; push(e); return e; }
export const cancel = (e: Ev | null) => { if (e) e.fn = null; };
export const sleep = (ms: number) => new Promise<void>((r) => { later(ms, r); });
const mine = new Map<number, Ev>(); let gid = 1e9;
G.setTimeout = (fn: Any, ms = 0, ...a: Any[]) => { if (!T.on) return R.st(fn, ms, ...a); const id = ++gid; mine.set(id, later(ms, () => { mine.delete(id); fn(...a); })); return id; };
G.clearTimeout = (id: Any) => { const e = mine.get(id); if (e) { cancel(e); mine.delete(id); } else if (typeof id !== "number" || id < 1e9) R.ct(id); };
Date.now = () => T.on ? Math.floor(T.now) : R.now();
Math.random = () => T.on ? T.rnd() : R.rand();
/* 只換伺服器洗牌擲骰子那種（一次四個位元組）。資料庫自己也拿亂數，而且一次囤一大塊用很久：吃同一條的話，單獨重跑一個種子就對不上 */
Object.defineProperty(crypto, "getRandomValues", { value: (a: Any) => { if (!T.on || a.byteLength !== 4) return R.grv(a); const b = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); for (let i = 0; i < b.length; i++) b[i] = T.dice() * 256; return a; } });
const hop = () => new Promise<void>((r) => { turn(() => r()); });
/** 一直跑到 done() 為止。每件事之後讓微任務跑完、資料庫算完，才准往下一個時刻跳 */
export async function drive(done: () => boolean) {
  for (;;) {
    await hop(); while (T.busy) await hop();
    if (done()) return;
    let e; do e = pop(); while (e && !e.fn);
    if (!e) throw new Error("沒有任何一件事在排隊：時鐘停了");
    if (e.at > T.now) T.now = e.at; const f = e.fn!; e.fn = null; T.fired++; f();
  }
}
export function reset(seed: number) { heap = []; mine.clear(); T.now = EPOCH; T.age++; T.clash = 0; T.on = true; T.rnd = rng(seed * 31 + 7); T.dice = rng(seed * 37 + 11); }

/* ════════════ 一台手機 ════════════
   net.js、online.js 各台各載一份（檔案原文，只在第一行前面接上這台自己的 Date、計時器、console），
   所以每台的時鐘可以不準、可以整台睡著、關掉之後數得出還剩幾個計時器。 */
type Timer = { fn: () => void; ms: number; rep: boolean; ev: Ev | null; held: boolean };
export type Line = { lo: number; hi: number; spike: number; spikeMs: number; drop: number; lost: number; hang: number; e5: number; pdrop: number; pdup: number; plate: number; pbad: number };
export const CLEAN = (): Line => ({ lo: 30, hi: 140, spike: 0, spikeMs: 0, drop: 0, lost: 0, hang: 0, e5: 0, pdrop: 0, pdup: 0, plate: 0, pbad: 0 });
G.__MJDEV = [];
export class Dev {
  skew = 0; hidden = false; frozen = false; dead = false; online = true; line = CLEAN(); rnd: Rnd = Math.random;
  timers = new Map<number, Timer>(); held: (() => void)[] = []; tid = 0; freeAt = 0; age = 0; hurtTo = 0; acted = 0; renewing = 0; wokeAt = 0; netAt = 0; sent: number[] = []; count = 0; served: SRV | null = null;
  note: (s: string) => void = () => {}; bad: (what: string) => void = () => {}; warn: (s: string) => void = () => {};
  mod!: { createNet: Any; createOnline: Any };
  constructor(public id: number) {
    // deno-lint-ignore no-this-alias
    const me = this, set = (rep: boolean) => (fn: Any, ms = 0, ...a: Any[]) => { const id = ++me.tid, t: Timer = { fn: () => fn(...a), ms: Math.max(rep ? 4 : 0, ms || 0), rep, ev: null, held: false }; me.timers.set(id, t); me.arm(id, t); return id; };
    const clear = (id: number) => { const t = me.timers.get(id); if (t) { cancel(t.ev); me.timers.delete(id); } };
    G.__MJDEV[id] = {
      Date: class extends Date { static override now() { return Math.floor(T.now + me.skew); } }, setTimeout: set(false), setInterval: set(true), clearTimeout: clear, clearInterval: clear,
      console: { log() {}, info() {}, warn: (...a: Any[]) => me.warn(a.join(" ")), error: (...a: Any[]) => me.bad("console.error：" + a.map((x) => x?.stack ?? String(x)).join(" ")) },
    };
  }
  /** 重新整理之後的樣子：同一台、東西全部歸零 */
  fresh() { for (const t of this.timers.values()) cancel(t.ev); this.timers.clear(); cancel(this.#aev); this.held = []; this.waits = []; this.skew = 0; this.hidden = this.frozen = this.dead = false; this.online = true; this.line = CLEAN(); this.hurtTo = 0; this.sent = []; this.count = this.acted = this.renewing = this.wokeAt = this.netAt = 0; this.clk = 0; this.rate = 1; this.#at = T.now; this.note = this.bad = this.warn = () => {}; }
  /** 關分頁：計時器、還在路上的回話全部跟著沒了 */
  kill() { this.dead = true; for (const t of this.timers.values()) cancel(t.ev); this.timers.clear(); this.held = []; this.waits = []; cancel(this.#aev); }
  run(fn: () => void) { if (this.dead) return; try { fn(); } catch (e) { this.bad("沒接住的例外：" + ((e as Error).stack ?? e)); } }
  /** 網路或推播來的東西：整台睡著的時候先收著，醒來一次倒出來 */
  give(fn: () => void) { this.frozen ? this.held.push(fn) : this.run(fn); }
  /** 切到別的分頁時瀏覽器把計時器壓成一秒一次 */
  arm(id: number, t: Timer) { const at = T.now + t.ms, ms = this.hidden ? Math.ceil(at / 1000) * 1000 - T.now : t.ms; t.ev = later(ms, () => { if (this.frozen) { t.held = true; return; } if (t.rep) this.arm(id, t); else this.timers.delete(id); this.run(t.fn); }); }
  /** kind：tab＝切到別的分頁（計時器還在、動畫停）；phone＝鎖螢幕（整台停住） */
  doze(kind: "tab" | "phone") { this.#sync(); this.hidden = true; if (kind === "phone") this.frozen = true; this.#next(); }
  wake() { this.wokeAt = T.now; this.#sync(); this.hidden = false; const was = this.frozen; this.frozen = false; if (was) { const h = this.held; this.held = []; for (const f of h) this.run(f); for (const [id, t] of this.timers) if (t.held) { t.held = false; t.ev = later(0, () => { if (t.rep) this.arm(id, t); else this.timers.delete(id); this.run(t.fn); }); } } this.#next(); }
  hurt(ms: number) { this.hurtTo = Math.max(this.hurtTo, T.now + ms); }

  /* 動畫的時鐘：table.js 的 clk 由 requestAnimationFrame 推，分頁看不到就停；速度一調，還沒等完的一起變快 */
  clk = 0; rate = 1; #at = 0; #aev: Ev | null = null; waits: { t: number; r: () => void }[] = [];
  #sync() { if (!this.hidden) this.clk += (T.now - this.#at) * this.rate; this.#at = T.now; }
  #next() { cancel(this.#aev); this.#aev = null; if (this.hidden || this.dead || !this.waits.length) return; const t = Math.min(...this.waits.map((w) => w.t)); this.#aev = later(Math.max(1, (t - this.clk) / this.rate) + 8, () => { this.#sync(); const due = this.waits.filter((w) => w.t <= this.clk); this.waits = this.waits.filter((w) => w.t > this.clk); this.#next(); for (const w of due) w.r(); }); }
  wait(ms: number) { this.#sync(); return new Promise<void>((r) => { this.waits.push({ t: this.clk + ms, r }); this.#next(); }); }
  setRate(r: number) { this.#sync(); this.rate = r; this.#next(); }

  /* ---- 網路 ---- */
  lat() { const l = this.line; let ms = l.lo + this.rnd() * (l.hi - l.lo); if (l.spike && this.rnd() < l.spike) { const x = this.rnd() * l.spikeMs; ms += x; this.hurt(x + 800); } return ms; }
  /** 給 createNet 的 fetch。壞事都在這裡發生；不管怎麼壞，signal 一中斷就一定放手（跟真的 fetch 一樣） */
  fetch = (_url: string, init: Any) => new Promise<Any>((ok, no) => {
    const sig = init.signal as AbortSignal, body = JSON.parse(init.body), what = body.action + (body.a ? ":" + body.a.t : "") + (body.n !== undefined ? "@" + body.n : ""), l = this.line, p = this.rnd();
    let over = false; const end = (f: () => void) => { if (!over) { over = true; f(); } }, gone = () => Object.assign(new Error("Failed to fetch"), { name: "TypeError" });
    const stop = () => end(() => { this.note("  ✂ " + what); no(Object.assign(new Error("aborted"), { name: "AbortError" })); }); if (sig.aborted) return stop(); sig.addEventListener("abort", stop);
    const fail = (why: string) => { this.note(`  ✗ ${what} ${why}`); this.hurt(1500); later(5 + this.rnd() * 400, () => this.give(() => end(() => no(gone())))); }, hang = (why: string) => { this.note(`  … ${what} ${why}`); this.hurt(12000); };
    this.sent.push(T.now); this.count++; if (body.action === "act") this.acted = T.now;
    if (!this.online) return this.rnd() < .6 ? fail("沒有網路") : hang("沒有網路，掛著");
    if (p < l.drop) return this.rnd() < .5 ? fail("沒送到") : hang("沒送到，掛著");
    if (p < l.drop + l.hang) return hang("永遠不回");
    const e5 = p < l.drop + l.hang + l.e5 ? (this.rnd() < .5 ? 1 : 2) : 0, lost = !e5 && p < l.drop + l.hang + l.e5 + l.lost;
    if (e5) this.hurt(2500);
    const status = () => this.rnd() < .5 ? 500 : 503, broken = (s: number) => end(() => ok({ status: s, ok: false, json: () => this.rnd() < .5 ? Promise.reject(new SyntaxError("不是 JSON")) : Promise.resolve({ error: "boom" }) }));
    later(this.lat(), async () => {
      if (e5 === 1) { this.note(`  ✗ ${what} 5xx（沒進伺服器）`); return later(this.lat(), () => this.give(() => broken(status()))); }
      const r = await this.served!(init.headers.Authorization.replace("Bearer ", ""), body);
      if (e5 === 2) { this.note(`  ✗ ${what} 5xx（其實做了）`); return later(this.lat(), () => this.give(() => broken(status()))); }
      if (lost || !this.online) return this.rnd() < .5 ? fail("回話掉了") : hang("回話掉了，掛著");
      later(this.lat(), () => this.give(() => { if (!over) this.note(`  ← ${what} ${r.status}${r.body.error ? " " + r.body.error : r.body.idle ? " idle" : ""}${r.body.room ? ` rev${r.body.room.rev}` : ""}${r.body.me ? ` n${r.body.me.n}` : ""}`); end(() => ok({ status: r.status, ok: r.status < 400, json: () => Promise.resolve(r.body) })); }));
    });
  });
}
export type SRV = (jwt: string, body: Any) => Promise<{ status: number; body: Any }>;

/** 把 net.js、online.js 的原文載成「第 i 台手機的那一份」。change：弄壞或修好幾處（[檔名, 原文, 改成]），一處沒插進去就丟錯 */
export type Change = [file: string, from: string, to: string];
export async function maker(src: URL, change: Change[] = []) {
  const dir = await Deno.makeTempDir({ prefix: "mj-dev-" }), text: Record<string, string> = {}, base = new URL("../docs/mahjong/", import.meta.url);
  for (const f of ["net.js", "online.js"]) text[f] = await Deno.readTextFile(new URL(f, src));
  for (const [f, a, b] of change) { if (text[f].split(a).length !== 2) throw new Error(`改不進去：${f} 找不到（或不只一處）${a}`); text[f] = text[f].replace(a, () => b); }
  const pool: Dev[] = []; let n = 0, line: Promise<unknown> = Promise.resolve();
  return {
    /** 讀檔是真的在等：時間不准趁機往前跳，而且一個一個來（誰先讀好每次不一樣），不然重跑一次就不一樣 */
    get(): Promise<Dev> { T.busy++; const p = line.then(() => this.load()).finally(() => { T.busy--; }); line = p.catch(() => {}); return p; },
    async load(): Promise<Dev> {
      const k = pool.findIndex((x) => x.age !== T.age || T.now >= x.freeAt), d = k >= 0 ? pool.splice(k, 1)[0] : null; if (d) { d.fresh(); return d; }
      const x = new Dev(n++), at = `${dir}/d${x.id}`; await Deno.mkdir(at);
      const head = `const {Date,setTimeout,clearTimeout,setInterval,clearInterval,console}=globalThis.__MJDEV[${x.id}];`;
      for (const f of ["net.js", "online.js"]) await Deno.writeTextFile(`${at}/${f}`, head + text[f].replace(/from "\.\/(engine|veil)\.js"/g, (_, k) => `from "${new URL(k + ".js", base).href}"`));
      x.mod = { createNet: (await import(`file://${at}/net.js`)).createNet, createOnline: (await import(`file://${at}/online.js`)).createOnline }; x.fresh(); return x;
    },
    /** 關掉的那台先放半分鐘再重用：它還在路上的請求、等逾時的那些回來時要撞到「已經關了」，不能算到下一個人頭上 */
    put(d: Dev) { d.kill(); d.age = T.age; d.freeAt = T.now + 30000; pool.push(d); },
    async close() { await Deno.remove(dir, { recursive: true }); },     // 自己開的暫存資料夾
  };
}

/* ════════════ 推播 ════════════
   在資料庫的門口聽：每一次寫成功，就照那支 SQL 函式寫的先後（房間 → 整副牌 → 拿掉的位子 → 每個人那一份）吐出那幾列。
   不是「呼叫完再比對資料庫」：兩個請求交錯的時候，比對只看得到最後那一版，中間那一版的推播就不見了。
   也不掛觸發器（試過：慢四成）。照參數拼出來的列會不會跟資料庫裡的不一樣？每 50 次真的去讀一次比對，不一樣就丟錯。 */
export function tap(db: Any, out: (rows: Row[]) => void) {
  const q = db.query.bind(db), room = new Map<string, Any>(), seats = new Map<string, number[]>(), uid = new Map<string, string>(); let n = 0;
  const who = async (pids: string[]) => { if (pids.some((p) => !uid.has(p))) for (const r of (await q(`select pid::text p, user_id::text u from public.players`)).rows) uid.set(r.p, r.u); };
  db.query = async (sql: string, p: Any[]) => {
    T.busy++;
    try {
      const r = await q(sql, p), v = r.rows[0]?.v; if (sql.includes("mj_commit") && !v) T.clash++;       // 搶輸了：伺服器要重讀一次再來
      if (sql.includes("mj_commit") && v) {
        const H = p[6] === null ? null : JSON.parse(p[6]) as Any[], L: Row[] = [{ t: "mj_rooms", op: "UPDATE", n: v, o: { code: v.code } }]; room.set(v.code, v); if (p[5] !== null) L.push({ t: "mj_secret", op: "UPDATE", n: { code: v.code, s: JSON.parse(p[5]) }, o: null });
        if (H) { await who(H.map((h) => h.pid)); const now = H.map((h) => h.seat); for (const s of seats.get(v.code) ?? []) if (!now.includes(s)) L.push({ t: "mj_hands", op: "DELETE", n: null, o: { code: v.code, seat: s } }); seats.set(v.code, now); for (const h of H) L.push({ t: "mj_hands", op: "UPDATE", n: { code: v.code, seat: h.seat, pid: h.pid, user_id: uid.get(h.pid), rev: v.rev, n: h.n, view: h.view, ev: h.ev, until: h.until }, o: { code: v.code, seat: h.seat } }); }
        out(L);
        if (H && ++n % 50 === 0) { const D = (await q(`select (select rev from public.mj_rooms where code = $1) rev, (select jsonb_agg(to_jsonb(h) order by h.seat) from public.mj_hands h where h.code = $1) h`, [v.code])).rows[0]; if (D.rev === v.rev && canon(D.h ?? []) !== canon(L.filter((x) => x.t === "mj_hands" && x.n).map((x) => x.n))) throw new Error("推播拼出來的列跟資料庫裡的不一樣"); }
      } else if (sql.includes("mj_say") && v) out([{ t: "mj_chat", op: "INSERT", n: v, o: null }]);
      else if (sql.includes("mj_seen") && (Number(room.get(p[0])?.seen[p[1]]) || 0) < Number(p[2]) - 4000) { const x = (await q(`select to_jsonb(r) j from public.mj_rooms r where code = $1`, [p[0]])).rows[0]?.j; if (x) { room.set(x.code, x); out([{ t: "mj_rooms", op: "UPDATE", n: x, o: { code: x.code } }]); } }
      return r;
    } finally { T.busy--; }
  };
  /** 換一個種子：資料庫清空了，這裡記的也要忘掉 */
  return () => { room.clear(); seats.clear(); uid.clear(); n = 0; };
}
/** 欄位順序無關的字串（資料庫的 jsonb 會重排欄位，伺服器直接回的不會） */
export const canon = (o: Any): string => Array.isArray(o) ? "[" + o.map(canon).join() + "]" : o && typeof o === "object" ? "{" + Object.keys(o).sort().map((k) => k + ":" + canon(o[k])).join() + "}" : JSON.stringify(o);
export type Row = { t: string; op: string; n: Any; o: Any };
type On = { table: string; event: string; code: string; cb: (p: Any) => void };
class Chan {
  ons: On[] = []; cb: (st: string) => void = () => {}; up = false; said = false; gone = false; tail = 0; tries = 0; downAt = T.now; upAt = 0;
  constructor(public hub: Hub, public dev: Dev, public uid: string, public topic: string) {}
  on(_k: string, o: Any, cb: (p: Any) => void) { this.ons.push({ table: o.table, event: o.event, code: String(o.filter ?? "").replace("code=eq.", ""), cb }); return this; }
  subscribe(cb: (st: string) => void) { this.cb = cb ?? this.cb; this.hub.chans.add(this); this.join(); return this; }
  say(st: string) { this.dev.note(`  ~ ${this.topic} ${st}`); this.dev.give(() => { if (!this.gone) this.cb(st); }); }
  /** 接上。接不上就照 realtime-js 的節奏一直重試，每次都會叫 callback */
  join() {
    if (this.gone || this.said) return; const bad = !this.dev.online || this.hub.down.has(this.dev);
    later(bad ? 300 + this.dev.rnd() * 3000 : this.dev.lat() * 2, () => {
      if (this.gone || this.dev.dead || this.said) return;
      if (!this.dev.online || this.hub.down.has(this.dev)) { this.say(this.dev.rnd() < .5 ? "CHANNEL_ERROR" : "TIMED_OUT"); later([1000, 2000, 5000, 10000][Math.min(3, this.tries++)], () => this.join()); return; }
      this.tries = 0; this.said = true; this.upAt = T.now; this.say("SUBSCRIBED"); later(this.hub.gap(this.dev), () => { if (!this.gone && this.said) this.up = true; });      // 說好了，其實還要一下才開始有東西
    });
  }
  /** 斷了。CLOSED（伺服器那頭關掉的）realtime-js 不會自己重接，要靠網頁重訂 */
  cut(st: string) { if (this.gone) return; if (this.said) { this.downAt = T.now; this.up = this.said = false; this.say(st); } if (st !== "CLOSED") later(1000, () => this.join()); }
}
export class Hub {
  chans = new Set<Chan>(); down = new Set<Dev>(); deaf = new Set<Dev>(); rooms = new Map<string, Any>(); pid = new Map<string, string>();   // pid → uid
  gap: (d: Dev) => number = () => 0; flip = false; got = new Map<Dev, number>();
  /** 這一則沒有準時到，網頁自己最晚什麼時候補得回來：房間那一則到了、手牌那一則沒到 → 0.35 秒後自己去問；
      兩則都沒到 → 等下一次心跳（10 秒）；只掉了房間那一則、而且不是換場 → 不影響打牌 */
  miss(d: Dev, w: Row) { if (w.t === "mj_hands") d.hurt(this.got.get(d) === w.n.rev ? 3500 : 13000); else if (w.t === "mj_rooms" && this.flip) d.hurt(13000); }
  /** 一批照先後的列變動 → 推給有訂閱、而且讀得到那一列的人 */
  feed(rows: Row[]) {
    for (const w of rows) if (w.t === "mj_rooms" && w.n) { const was = this.rooms.get(w.n.code); this.flip = !!was && was.phase !== w.n.phase; this.rooms.set(w.n.code, w.n); }
    for (const w of rows) if (w.t !== "mj_secret") for (const c of this.chans) for (const o of c.ons) if (o.table === w.t && (o.event === "*" || o.event === w.op) && (w.op === "DELETE" || o.code === w.n.code) && this.may(c, w)) this.send(c, o, w);
  }
  /** 讀取規則：自己那一份只給本人、聊天只給坐著的人 */
  may(c: Chan, w: Row) { if (w.op === "DELETE" || w.t === "mj_rooms") return true; if (w.t === "mj_hands") return w.n.user_id === c.uid; return !!this.rooms.get(w.n.code)?.seats.some((s: Any) => s.kind === "human" && this.pid.get(s.pid) === c.uid); }
  send(c: Chan, o: On, w: Row) {
    const d = c.dev, l = d.line; if (d.dead || !d.online) return; if (!c.up) { if (c.said && w.op !== "DELETE") { d.note(`  ⇣✗ ${w.t.slice(3)} 還沒開始有東西`); this.miss(d, w); } return; } const tag = `${w.t.slice(3)} ${w.op === "DELETE" ? "del" : w.n.rev !== undefined ? "rev" + w.n.rev : ""}`;
    if (this.deaf.has(d) || d.rnd() < l.pdrop) { if (w.op !== "DELETE") { d.note(`  ⇣✗ ${tag} 掉了`); this.miss(d, w); } return; }
    let n = w.op === "DELETE" ? {} : w.n; if (w.op !== "DELETE" && d.rnd() < l.pbad) { n = Object.assign({}, n); const k = w.t === "mj_hands" ? (d.rnd() < .5 ? "view" : "ev") : d.rnd() < .5 ? "seats" : "seen"; delete n[k]; d.note(`  ⇣ ${tag} 缺 ${k}`); d.hurt(3500); }
    const p = { schema: "public", table: w.t, commit_timestamp: "", eventType: w.op, new: n, old: w.o ?? {}, errors: null }, go = (ms: number) => later(ms, () => { if (c.gone || !c.up && ms < 1000 || !d.online) return; d.give(() => { if (!c.gone) { if (w.op !== "DELETE") d.note(`  ⇣ ${tag}${w.n.n !== undefined ? " n" + w.n.n : ""}`); o.cb(JSON.parse(JSON.stringify(p))); } }); });
    if (d.rnd() < l.plate) { const ms = 1000 + d.rnd() * 9000; this.miss(d, w); go(ms); }                     // 晚到：後面的先走，順序就反了
    else { if (w.t === "mj_rooms" && w.op !== "DELETE") this.got.set(d, w.n.rev); const at = Math.max(c.tail, T.now + d.lat()); c.tail = at; go(at - T.now); }
    if (d.rnd() < l.pdup) go(200 + d.rnd() * 4000);
  }
  /** 這台的推播斷 ms 毫秒。kind：drop＝馬上知道斷了；mute＝以為還接著，其實什麼都沒來（要等心跳才發現） */
  outage(d: Dev, ms: number, kind: "drop" | "mute") {
    if (kind === "mute") { this.deaf.add(d); later(ms, () => { if (!this.deaf.delete(d)) return; for (const c of this.chans) if (c.dev === d) c.cut("CHANNEL_ERROR"); }); return; }
    d.hurt(4000); this.down.add(d); for (const c of this.chans) if (c.dev === d) c.cut(d.rnd() < .5 ? "CHANNEL_ERROR" : "CLOSED"); later(ms, () => { this.down.delete(d); });
  }
  drop(c: Chan) { if (c.gone) return; c.up = false; c.gone = true; this.chans.delete(c); }
  /** 牌局那一條斷多久了（訂得好好的回 0） */
  cold(d: Dev) { for (const c of this.chans) if (c.dev === d && !c.topic.includes("chat")) return c.said ? 0 : T.now - c.downAt; return Infinity; }
  /** 牌局那一條最近一次說「接上了」的時刻 */
  upAt(d: Dev) { for (const c of this.chans) if (c.dev === d && !c.topic.includes("chat")) return c.said ? c.upAt : 0; return 0; }
  /** 關掉的那一台還掛著幾條訂閱 */
  left(d: Dev) { let n = 0; for (const c of this.chans) if (c.dev === d) n++; return n; }
}

/* ════════════ 假的 supabase client ════════════ sess＝這個帳號的登入狀態，同一個瀏覽器的兩個分頁共用 */
export type Sess = { uid: string; exp: number; ttl: number };
export function client(hub: Hub, dev: Dev, sess: Sess) {
  const user = { id: sess.uid, email: sess.uid.slice(0, 8) + "@test", user_metadata: { full_name: "P" + sess.uid.slice(0, 4) } };
  const pack = () => ({ data: { session: { access_token: sess.uid + "|" + sess.exp, expires_at: Math.floor(sess.exp / 1000), expires_in: Math.floor(sess.ttl / 1000), user } }, error: null });
  const renew = async () => { dev.renewing = T.now + 8000; await sleep(dev.lat() * 2); if (!dev.online) { await sleep(3000); return { data: { session: null }, error: { name: "AuthRetryableFetchError", status: 0, message: "Failed to fetch" } }; } sess.exp = T.now + sess.ttl; return pack(); };
  return {
    auth: {
      // supabase-js：照這台自己的時鐘看，剩不到 90 秒就換一把
      getSession: async () => { await sleep(1 + dev.rnd() * 10); return sess.exp - (T.now + dev.skew) < 90_000 ? await renew() : pack(); },
      refreshSession: renew, onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }), signOut: () => Promise.resolve({ error: null }),
    },
    // 2.116：同名的頻道還在就回同一個；removeChannel 當場從清單拿掉，callback 收到 CLOSED
    channel: (topic: string) => { for (const c of hub.chans) if (c.dev === dev && c.topic === topic) { dev.bad("同名的頻道還沒退就又開一次：" + topic); return c; } return new Chan(hub, dev, sess.uid, topic); },
    removeChannel: (c: Chan) => { const cb = c.cb; hub.drop(c); dev.run(() => cb("CLOSED")); return Promise.resolve("ok"); },
  };
}
