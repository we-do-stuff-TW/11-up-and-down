// 台灣麻將連線版的壓力測試（不開瀏覽器）：四個人的桌子，網路愛壞不壞，會不會有人出不了牌、整桌停住。
//
//   deno run -A scripts/mahjong_stress.ts                     大量跑：開很多個行程，跑 SECS 秒（預設 45），任何一桌紅就紅
//   SEED=123 deno run -A scripts/mahjong_stress.ts            只跑那一個種子（跟大量跑的時候一步都不差）；TRACE=1 全部印出來
//   FAULTS=push,chan …                                        只開這幾種壞事；FAULTS=none 一種都不開。不給＝每桌自己抽一組
//   deno run -A scripts/mahjong_stress.ts --mutants           把 net.js、online.js 一處一處弄壞，確認這支真的會紅（MUT=名字 只跑那幾個）
//   SRC=/別的資料夾 …                                          net.js、online.js 改用那個資料夾裡的（驗「改了就不紅」）；TAMPER='原文=>改成' 改伺服器一處
//   MORE=1                                                     每桌都打第二場（平常四桌一桌）
//   PROCS=8 SECS=20 BASE=1000                                 幾個行程、跑幾秒、種子從哪裡開始
//
// 真的：伺服器 index.ts、Postgres（記憶體裡）、net.js、online.js、engine.js、veil.js。
// 假的：時間、網路、推播（_mjrealtime.ts）、牌桌（下面的 Paper；跟 table.js 原文逐件對過，見 tableCheck）、按牌的人。
// 抓不到的：table.js 的畫面本身、game.js／lobby.js 的按鈕、真的 supabase-js 與 Edge Function 的平台行為（冷啟動、2 秒上限）。
//
// 每半秒看一次每一桌（watch）：
//   A 出得了牌：伺服器在等某個在線上、醒著的人，他的畫面 6 秒內要開著那一次的選項，而且跟伺服器算的一樣
//   B 不會停住：桌子該自己往前走的時刻（吃碰到時、斷線滿 30 秒、結算滿 25 秒、電腦該打）過了 13 秒還沒走（網路好好的桌子只給 5 秒）
//   C 畫面＝現況：每次演完，紙上牌桌與伺服器那一刻的整副牌對帳；整場打完每個人看到同一個結果、加起來是零
//   D 沒有沒接住的例外、沒有兩件事同時演；網路好好的時候一次都不准整桌重擺
//   E 關掉之後計時器與訂閱歸零       F 沒有人狂打伺服器
// 剛被弄壞過的那台（掉一則推播、請求沒送到…）那幾秒放寬到「它自己該補回來的時刻」：Dev.hurt()。
import { type Any, cancel, canon, CLEAN, client, type Change, Dev, drive, EPOCH, Hub, later, type Line, maker, reset, type Rnd, rng, type Row, type Sess, sleep, T as TM, tap } from "./_mjrealtime.ts";   // ⚠️ 要排第一個
import { freshDb, loadMahjong, PG } from "./_mjserver.ts";
import * as E0 from "../docs/mahjong/engine.js";
import * as V0 from "../docs/mahjong/veil.js";
const E = E0 as Any, V = V0 as Any, env = (k: string) => Deno.env.get(k);
const ROOT = new URL("../", import.meta.url), SRC = env("SRC") ? new URL("file://" + env("SRC")!.replace(/\/?$/, "/")) : new URL("docs/mahjong/", ROOT);
const TRACE = env("TRACE") === "1", KEEP = Number(env("LOG") ?? 40);
let LATE = env("LATE") ?? "run";
/** game.js：房間回到等人的時候，正在看「某一局」結算的人要不要跟著回去？看原文是哪一種寫法（true＝留在原地，只要結算開著就不動） */
const STAY = env("STAY") ? env("STAY") === "1" : (await Deno.readTextFile(new URL("docs/mahjong/game.js", ROOT))).includes(`if(at === "table" && lobby && $("res").hidden) return toRoom();`);
const ASK_LIMIT = 6000, IDLE_LIMIT = 13000, IDLE_CLEAN = 5000, AFK = 30000, RUSH = 60;

/* ════════════ 壞事 ════════════ 前四個不算壞網路：人慢、同時按、資料庫交錯、時鐘不準的時候，照樣一次都不准重擺 */
const SOFT = ["people", "race", "jitter", "clock"], HARD = ["lat", "drop", "lost", "hang", "e5xx", "push", "chan", "reload", "sleep", "offline", "leave", "gone", "tabs", "token"], FLAGS = [...SOFT, ...HARD];
const WANT = env("FAULTS")?.split(",").map((s) => s.trim()).filter((s) => s && s !== "none"); for (const f of WANT ?? []) if (!FLAGS.includes(f)) throw new Error("沒有這種壞事：" + f + "（有：" + FLAGS + "）");

/* ════════════ 紙上的牌桌 ════════════
   docs/mahjong/table.js 的 view/newHand/restore/play/swap/wait/setRate/audit，只留「桌上擺成什麼樣」（D）與等多久。
   D 在哪一刻變、中間等幾毫秒照抄：那支改了這裡沒改，tableCheck 會紅。 */
const order = (a: number, b: number) => E.kindOf(a) - E.kindOf(b) || a - b;
const jit = (id: number, k: number) => { const x = Math.sin(id * 12.9898 + k * 78.233) * 43758.5453; return (x - Math.floor(x) - .5) * 2; };
class Paper {
  D: Any = null; acting = ""; gen = 0;
  constructor(public clock: (ms: number) => Promise<void>, public bad: (s: string) => void = () => {}, public speed: (r: number) => void = () => {}) {}
  /** 整桌重擺（或開新的一局）的時候，還沒演完的那一件怎麼辦：LATE＝"drop" 就停在那裡、"run" 就在新的桌面上繼續演完。
      哪一種由 table.js 說了算（lateness 去量，不是抄的） */
  async tick(ms: number) { const g = this.gen; await this.clock(ms); if (LATE === "drop" && g !== this.gen) await new Promise(() => {}); }
  over() { this.gen++; if (LATE === "drop") this.acting = ""; }
  view = () => this.D; setRate = (r: number) => this.speed(r); swap = (a: number, b: number) => { if (a !== b) V.swapIds(this.D, a, b); };
  /** 同時只能有一件事在演：真的牌桌上，兩段動畫改同一張牌就是牌飛走 */
  async one(what: string, f: () => Promise<void>) { if (this.acting) this.bad(`「${this.acting}」還沒演完就又演「${what}」`); this.acting = what; try { await f(); } finally { if (this.acting === what) this.acting = ""; } }
  wait = (ms: number) => { if (this.acting) this.bad(`「${this.acting}」還沒演完就在等下一件`); return this.tick(ms); };
  newHand = (G: Any) => { this.over(); return this.one("wall", async () => {
    if (this.D) { await this.tick(1230); await this.tick(560); }
    this.D = { wall: G.wall.slice(), head: 0, tail: 144, hand: [[], [], [], []], drawn: [null, null, null, null], melds: [[], [], [], []], flowers: [[], [], [], []], river: [[], [], [], []], last: null, dealer: G.dealer };
    await this.tick(860); await this.tick(190 / 120 * 1000 * .8); await this.tick(260);
  }); };
  restore = (G: Any) => {
    this.over(); const D: Any = this.D = { wall: G.wall.slice(), head: G.head, tail: G.tail, hand: [[], [], [], []], drawn: [null, null, null, null], melds: G.p.map((P: Any) => P.melds.map((m: Any) => m.tiles.slice())), flowers: G.p.map((P: Any) => P.flowers.slice()), river: G.p.map((P: Any) => P.river.slice()), last: G.claims && !G.claims.rob ? G.claims.id : null, dealer: G.dealer };
    G.p.forEach((P: Any, r: number) => { const dr = P.drew !== null && P.hand.indexOf(P.drew) >= 0 ? P.drew : null; D.drawn[r] = dr; D.hand[r] = P.hand.filter((id: number) => id !== dr); if (!r) D.hand[0].sort(order); });
  };
  /* 中間每等一次都重新拿 this.D：演到一半被 restore 換掉的話，後半段改到的是新的那一份（table.js 就是這樣） */
  pull(r: number, id: number) { const D = this.D; if (D.drawn[r] === id) { D.drawn[r] = null; return true; } const i = D.hand[r].indexOf(id); if (i >= 0) D.hand[r].splice(i, 1); return false; }
  insert(r: number) { const D = this.D, d = D.drawn[r]; if (d === null) return; D.drawn[r] = null; if (!r) { D.hand[0].push(d); D.hand[0].sort(order); } else D.hand[r].splice(Math.floor((jit(d, 20) * .5 + .5) * (D.hand[r].length + 1)), 0, d); }
  from(tail: boolean) { const D = this.D; return tail ? D.wall[--D.tail] : D.wall[D.head++]; }
  play = (ev: Any) => ev.e === "turn" ? Promise.resolve() : this.one(ev.e + (ev.seat ?? ""), async () => {
    const r = ev.seat;
    switch (ev.e) {
      case "take": ev.tiles.forEach(() => this.D.hand[r].push(this.from(false))); if (ev.round === 4) this.D.drawn[r] = this.D.hand[r].pop(); await this.tick(ev.round === 4 ? 420 : 128); return;
      case "sort": { await this.tick(260); const D = this.D, h = D.hand[0]; if (D.drawn[0] !== null) { h.push(D.drawn[0]); D.drawn[0] = h.pop(); } h.sort(order); await this.tick(620); return; }
      case "flower":
        ev.tiles.forEach((id: number) => { this.pull(r, id); this.D.flowers[r].push(id); }); await this.tick(240 + ev.tiles.length * 90);
        ev.got.forEach(() => { const id = this.from(true); if (!ev.initial) this.D.drawn[r] = id; else { this.D.hand[r].push(id); if (!r) this.D.hand[0].sort(order); } });
        if (ev.initial && r === this.D.dealer && this.D.drawn[r] === null && this.D.hand[r].length === 17) this.D.drawn[r] = this.D.hand[r].pop();
        await this.tick(150 + ev.got.length * 90); await this.tick(ev.initial ? 260 : 330); return;
      case "draw": this.D.drawn[r] = this.from(!!ev.replace); await this.tick(r ? 330 : 390); return;
      case "discard": this.pull(r, ev.id); this.D.river[r].push(ev.id); this.D.last = ev.id; await this.tick(150); this.insert(r); await this.tick(r ? 330 : 270); return;
      case "chi": case "pong": case "kong": {
        await this.tick(170); const D = this.D;
        if (ev.t === "addkong") { const id = ev.tiles[0]; if (!this.pull(r, id)) this.insert(r); D.melds[r][ev.meld].push(id); await this.tick(420); return; }
        if (ev.got !== undefined) { const f = D.river[ev.from]; if (f[f.length - 1] === ev.got) f.pop(); D.last = null; }
        ev.tiles.forEach((id: number) => { if (id !== ev.got) this.pull(r, id); }); if (D.drawn[r] !== null) this.insert(r); D.melds[r].push(ev.tiles.slice()); await this.tick(640); return;
      }
      case "over":
        this.D.last = null; if (ev.result.draw) { await this.tick(420); return; }
        for (const w of ev.result.wins) { await this.tick(380); if (this.D.drawn[w.seat] !== null && !w.self) this.insert(w.seat); }
        await this.tick(1500); return;
    }
  });
  audit = (G: Any) => {
    const D = this.D, bad: string[] = [], same = (a: number[], b: number[], w: string) => { const x = a.slice().sort((p, q) => p - q).join(), y = b.slice().sort((p, q) => p - q).join(); if (x !== y) bad.push(w + "：畫面 " + x + " ／ 引擎 " + y); };
    G.p.forEach((P: Any, r: number) => { same(D.hand[r].concat(D.drawn[r] === null ? [] : [D.drawn[r]]), P.hand, r + " 手牌"); same(D.flowers[r], P.flowers, r + " 花"); same(D.river[r], P.river, r + " 海底"); same(D.melds[r].flat(), P.melds.flatMap((m: Any) => m.tiles), r + " 面子"); });
    same(D.wall.slice(D.head, D.tail), G.wall.slice(G.head, G.tail), "牌牆");
    if (D.last !== null && !G.p.some((P: Any) => P.river[P.river.length - 1] === D.last)) bad.push("剛打的記號指到不在海底的牌 " + D.last);
    if (G.claims && !G.claims.rob && D.last !== G.claims.id) bad.push("可以吃碰的那張沒有記號");
    return bad;
  };
}

/* ════════════ 一個人（＝一個分頁）════════════ 接線照 docs/mahjong/game.js：toRoom／toTable／netResult */
type Who = { i: number; uid: string; sess: Sess; store: Map<string, unknown>; left: boolean; gone: boolean };
type Ask = { n: number; o: string; until: number | null; at: number; answer: (a: Any) => void };
let serial = 0;
class Player {
  NET: Any; O: Any; tb: Paper; rnd: Rnd; tag: string; at: "" | "room" | "table" | "out" = ""; ask: Ask | null = null; alive = true; entering = true; okAt = 0; pressedAt = 0; pressN = -1; presses = 0; base = 0; res = ""; final: number[] | null = null; askedAt = -1; idle = false; want = 0; lastAsk = -1; bornAt = TM.now;
  constructor(public t: Table, public who: Who, public dev: Dev, twin = false) {
    this.rnd = rng(t.rnd() * 1e9 | 0); this.idle = twin && this.rnd() < .6; dev.rnd = rng(t.rnd() * 1e9 | 0); dev.served = t.w.served; this.tag = "甲乙丙丁"[who.i] + (twin ? "′" : ""); Object.assign(dev.line, t.line); dev.skew = t.skew[who.i];
    dev.note = (s) => t.put(this.tag + s); dev.bad = (s) => t.fail(`${this.tag} ${s}`); dev.warn = (s) => t.put(`${this.tag}  ⚠ ${s.slice(0, 200)}`);
    this.tb = new Paper((ms) => dev.wait(ms), (s) => t.fail(`${this.tag} 兩件事同時在演：${s}`), (r) => dev.setRate(r));
    const store = { get: (k: string) => who.store.get(k) ?? null, set: (k: string, v: unknown) => { who.store.set(k, v); } }, fast = this.rnd() < .3 ? 1.7 : 1.1;
    this.NET = dev.mod.createNet({ sb: client(t.w.hub, dev, who.sess), url: "x", key: "k", store, fetch: dev.fetch });
    const cry = this.tb.restore; this.tb.restore = (G: Any) => { t.put(`${this.tag}  ⟲ 重擺 演到 ${this.O.shown}，手上 ${this.NET.mine?.n}`); cry(G); };
    this.O = dev.mod.createOnline({ NET: this.NET, TB: this.tb, hidden: () => dev.hidden, rate: () => fast, ui: {
      set: (_M: Any, G: Any) => { if (this.res && G.phase !== "over") t.fail(`${this.tag} 新的一局了，上一局的結算還蓋著`); t.compare(this); }, before: () => {}, closeAsk: () => { this.ask = null; }, closeResult: () => { this.res = ""; this.final = null; }, result: (M: Any, G: Any) => this.result(M, G),
      ask: (o: Any, until: number | null, answer: (a: Any) => void) => this.asked(o, until, answer),
    } });
    this.NET.on("room", () => { const lobby = this.NET.room.phase === "lobby"; if (this.at === "room" && !lobby) this.toTable(true); else if (this.at === "table" && lobby && !(STAY ? this.res : this.final)) this.toRoom(); });
    this.NET.on("out", () => { this.at = "out"; this.O.stop(); this.ask = null; if (!this.who.left) t.fail(`${this.tag} 沒按離開卻被請出這一桌`); });
    this.NET.on("signin", () => t.fail(`${this.tag} 登入著的人被當成沒登入（會被丟到登入頁）`));
  }
  toRoom() { this.O.stop(); this.ask = null; this.res = ""; this.at = "room"; this.t.host(this); }
  toTable(live: boolean) { this.O.stop(); this.res = ""; this.final = null; this.at = "table"; if (!live) this.base++; this.O.start(live); }
  /** 開網頁：回到自己那一桌。連不上就跟真的人一樣，隔一下再按一次 */
  async enter(first?: Any) {
    await this.NET.boot();
    for (let k = 0; this.alive && !this.t.w.over; k++) {
      const d = first ? await this.NET.create(first) : await this.NET.join(this.t.code);
      if (!d.error) { this.t.w.hub.pid.set(this.NET.pid, this.who.uid); this.entering = false; this.okAt = TM.now; if (d.room.phase === "lobby") this.toRoom(); else this.toTable(false); return d; }
      if (d.status && k > 0 || d.status && d.status !== 409) { if (this.who.left) return d; this.t.fail(`${this.tag} 回不了自己的桌子：${d.error}`); return d; }
      await sleep(1500 + this.rnd() * 2000);
    }
  }
  /** 等一下再按。分頁看不到的時候人不在，回來才按 */
  soon(ms: number, f: () => void) { later(ms, () => { if (!this.alive || this.t.w.over) return; if (this.dev.hidden) return this.soon(700, f); this.dev.run(f); }); }
  asked(o: Any, until: number | null, answer: (a: Any) => void) {
    const n = this.NET.mine.n, G = this.O.G, t = this.t; if (this.ask) t.fail(`${this.tag} 上一次的選項還開著就又問一次（n${this.ask.n} → n${n}）`);
    if (!t.hard && this.lastAsk === n) t.fail(`${this.tag} 同一次問了兩遍（n${n}），正在想的人會被打斷`); this.lastAsk = n;
    const q: Ask = this.ask = { n, o: canon(o), until, at: TM.now, answer }; t.put(`${this.tag}  ? 問我 n${n} ${o.own ? "打牌" : "吃碰胡"}`);
    if (!this.dev.hidden && this.dev.hurtTo < TM.now - 15000 && t.X?.n === n && this.askedAt !== n) { this.askedAt = n; t.w.lag.push(TM.now - Math.max(t.nAt, t.X.due, this.okAt)); }
    if (this.idle) return;
    const f = t.flags, x = this.rnd(), slow = f.has("people"); let ms = 300 + x * x * 2200;
    if (slow) { const y = this.rnd(); if (y < .06) ms = o.own ? 15000 + this.rnd() * 50000 : 1e9; else if (y < .16) ms = 7000 + this.rnd() * 6000; else if (y < .3) ms = 40; }
    if (f.has("race") && !o.own) ms = Math.max(200, Math.ceil((Math.max(TM.now, t.X?.due ?? 0) + 600) / 1000) * 1000 - TM.now);       // 四家同一毫秒按下去
    if (ms > 1e8) return;
    this.soon(ms, () => { if (this.ask !== q) return; const a = this.pick(o, G); this.press(q, a); if (slow && this.rnd() < .12) { q.answer(this.rnd() < .5 ? a : this.pick(o, G)); } });
  }
  press(q: Ask, a: Any) { if (this.pressN !== q.n) { this.pressN = q.n; this.presses = 0; } if (++this.presses > (this.t.hard ? 12 : 1)) this.t.fail(`${this.tag} 同一手按了 ${this.presses} 次都沒有往前走（n${q.n}）`); this.pressedAt = this.want = TM.now; this.ask = null; this.t.put(`${this.tag}  → 按 n${q.n} ${JSON.stringify(a)}`); q.answer(a); }
  pick(o: Any, G: Any): Any {
    if (this.rnd() < .8) { const a = E.think(G, 0); if (a) return a; }
    const L: Any[] = []; if (o.win) L.push({ t: "win" });
    if (o.own) { for (const k of o.kong) L.push({ t: "kong", k: k.k }, { t: "kong", k: k.k }); L.push({ t: "discard", id: o.discard[this.rnd() * o.discard.length | 0] }); }
    else { if (o.kong) L.push({ t: "kong" }); if (o.pong) L.push({ t: "pong" }); for (const p of o.chi ?? []) L.push({ t: "chi", pair: p }); L.push({ t: "pass" }); }
    return L[this.rnd() * L.length | 0];
  }
  /** 結算：看幾秒按「下一局」。沒送到的話那顆按鈕會放回來，再按一次；有人就是不按 */
  result(M: Any, G: Any) {
    const t = this.t, key = this.NET.room.match + ":" + G.hand; if (this.res === key) return; this.res = key;
    if (M.over) { this.final = M.scores.slice(); t.put(`${this.tag}  ★ 整場打完 ${M.scores}`); return this.soon(2000 + this.rnd() * 5000, () => this.again()); }
    if (t.flags.has("sleep") && this.rnd() < .1) t.nap(this, 5000 + this.rnd() * 900000, "phone");       // 看到結算就把手機放下：醒來可能已經是下一場
    if (this.idle || t.flags.has("people") && this.rnd() < .1) return;
    const go = () => { if (this.res !== key || !this.O.running) return; this.O.ready().then((d: Any) => { if (!d) this.soon(1200, go); }); }; this.soon(t.flags.has("race") ? Math.ceil((TM.now + 1500) / 2000) * 2000 - TM.now : 1000 + this.rnd() * 5000, go);
  }
  async again() {
    const t = this.t; if (!t.more || !this.final) return; t.put(`${this.tag}  → 再打一場`); if (this.NET.room?.phase === "over") await this.NET.api("again"); if (!this.alive) return;
    if (this.NET.room?.phase === "lobby") this.toRoom(); else if (this.at === "table" && this.NET.room) this.soon(2000, () => { if (this.at === "table" && this.final) this.again(); });
  }
  dump() { const m = this.NET.mine, d = this.dev; return `${this.tag} ${this.at}${this.entering ? "（還沒進來）" : ""} 手上 n${m?.n}/rev${m?.rev} 房 rev${this.NET.room?.rev} 演到 ${this.O.shown} 在演「${this.tb.acting}」 問著 ${this.ask ? "n" + this.ask.n : "—"} asked=${this.O.asked} 連不上=${this.NET.lost}${d.hidden ? " 看不到" : ""}${d.frozen ? " 睡著" : ""}${d.online ? "" : " 沒網路"} 受傷到 ${((d.hurtTo - EPOCH) / 1000).toFixed(1)}`; }
  /** 關掉。soft＝照規矩 close()，之後要查計時器與訂閱是不是歸零；不然就是整個分頁被關掉 */
  shut(soft: boolean) {
    if (!this.alive) return; this.alive = false; this.ask = null; const { dev, t } = this, w = t.w; t.rebuilds(this);
    /* 還在坐進去的時候就關（net.js 會在關掉之後才訂閱，漏兩條）：網頁沒有這條路（整頁關掉，不叫 close），不拿它紅 */
    if (!soft || dev.frozen || this.entering) { for (const c of [...w.hub.chans]) if (c.dev === dev) w.hub.drop(c); w.maker.put(dev); return; }
    dev.run(() => { this.O.close(); this.NET.close(); }); w.closing++;
    later(22000, () => { w.closing--; if (dev.timers.size) t.fail(`${this.tag} 關掉 22 秒之後還有 ${dev.timers.size} 個計時器在跑`); if (w.hub.left(dev)) t.fail(`${this.tag} 關掉之後還掛著 ${w.hub.left(dev)} 條訂閱`); if (dev.sent.some((x) => x > TM.now - 8000)) t.fail(`${this.tag} 關掉之後還在打伺服器`); w.maker.put(dev); });
  }
}

/* ════════════ 一桌 ════════════ */
class Table {
  rnd: Rnd; flags = new Set<string>(); hard = false; line: Line = CLEAN(); skew = [0, 0, 0, 0]; code = ""; who: Who[] = []; P: Player[] = []; log: string[] = []; done = false; more = false; matches = 0;
  R: Any = null; X: Any = null; nAt = 0; hist = new Map<string, Any>(); hands = 0; lastHand = ""; overAt = 0; lobbyAt = 0; drift = 0; lostHumans = 0; starting = 0;
  constructor(public w: World, public i: number) {
    const r = this.rnd = rng(w.seed * 101 + i * 13 + 5);
    if (WANT) WANT.forEach((f) => this.flags.add(f)); else if (r() > .1) for (const f of FLAGS) if (r() < (SOFT.includes(f) ? .5 : .28)) this.flags.add(f);
    this.hard = HARD.some((f) => this.flags.has(f)); this.more = r() < (env("MORE") ? 1 : .25);
    if (this.flags.has("clock")) this.skew = this.skew.map(() => r() < .3 ? 0 : (r() - .5) * 2 * 6 * 60000);
  }
  put(s: string) { const x = `${((TM.now - EPOCH) / 1000).toFixed(2).padStart(8)} ${s}`; if (TRACE) console.log(`${this.code} ${x}`); this.log.push(x); if (this.log.length > 400) this.log.splice(0, 200); }
  fail(what: string) { if (this.w.bad) return; this.put("✗✗ " + what); this.w.bad = { what, table: this, state: this.state(), log: this.log.slice(-KEEP) }; }
  state() { const { R, X } = this, g = X?.g; return [!g ? `房間 rev${R?.rev} ${R?.phase} 房主 ${this.who.find((w) => this.w.hub.pid.get(R?.host_pid) === w.uid)?.i}` : `伺服器 rev${R.rev} n${X.n} ${R.phase}/${g.phase} 第 ${g.hand} 局 輪到 ${g.turn} 等 ${E.waiting(g)} 看完 ${((X.due - TM.now) / 1000).toFixed(1)} 秒後 停了 ${((TM.now - this.nAt) / 1000).toFixed(1)} 秒 按過 ${R.ready.length}`, `座位 ${R.seats.map((s: Any) => s.kind + (s.pid ? "（" + ((TM.now - (R.seen[s.pid] ?? 0)) / 1000).toFixed(0) + " 秒前）" : "")).join("、")}`, ...this.P.filter((p) => p.alive).map((p) => p.dump())]; }
  async open() {
    const r = this.rnd, w = this.w;
    for (let i = 0; i < 4; i++) { const uid = w.uids.pop()!; this.who.push({ i, uid, sess: { uid, exp: EPOCH + (this.flags.has("token") ? 200 + r() * 400 : 3600) * 1000, ttl: (this.flags.has("token") ? 300 + r() * 600 : 3600) * 1000 }, store: new Map(), left: false, gone: false }); }
    const a = await this.sit(this.who[0]), d = await a.enter({ rounds: 1 }); this.code = d.room.code; w.byCode.set(this.code, this); this.R = d.room;
    await Promise.all(this.who.slice(1).map(async (x) => (await this.sit(x)).enter())); this.host(a);
  }
  async sit(who: Who, twin = false) { const dev = await this.w.maker.get(), p = new Player(this, who, dev, twin); this.P.push(p); return p; }
  /** 有人在房間裡：是房主就按開始（四個人都到了，或等夠久了） */
  host(p: Player) {
    const hold = this.matches && this.flags.has("people") ? this.rnd() * 45000 : 0;       // 第二場之前會在房間裡聊一下才開
    let starting = false;
    const go = () => {
      if (!p.alive || p.at !== "room" || this.w.over) return; const R = p.NET.room; if (!R || R.phase !== "lobby") return;
      const here = this.who.filter((w) => !w.left && !w.gone).length; if (p.NET.isHost() && TM.now - this.lobbyAt >= hold && (R.seats.filter((s: Any) => s.kind === "human").length >= Math.min(4, here) || TM.now - this.lobbyAt > 40000)) { this.lobbyAt ||= TM.now; /* 跟大廳那顆鈕一樣：還在路上就不再送 */ if (!starting) { starting = true; p.NET.api("start").finally(() => starting = false); } }
      p.soon(2500, go);
    }; this.lobbyAt = TM.now; p.soon(800, go);
  }
  /** 牌局開始了才讓網路開始壞 */
  trouble() {
    const f = this.flags, r = this.rnd, l = this.line, some = () => .02 + r() * r() * .16;
    if (f.has("lat")) { l.lo = 40; l.hi = 200 + r() * 900; l.spike = some(); l.spikeMs = 1000 + r() * 6000; } if (f.has("drop")) l.drop = some(); if (f.has("lost")) l.lost = some(); if (f.has("hang")) l.hang = some() * .6; if (f.has("e5xx")) l.e5 = some();
    if (f.has("push")) { l.pdrop = some(); l.pdup = some(); l.plate = some(); l.pbad = some(); }
    for (const p of this.P) Object.assign(p.dev.line, l); this.chaos();
  }
  /** 手機放下／切走一陣子。睡很久的一定是整台停住的：網頁還在背景跑的話心跳不斷，輪到他就是全桌等他（規矩如此） */
  nap(p: Player, ms: number, k: "tab" | "phone") {
    const d = p.dev, r = this.rnd; if (d.hidden || !p.alive) return; this.put(`${p.tag} ⚡ 睡著 ${ms | 0}ms ${k}`); d.doze(k); if (k === "phone" && ms > 8000) for (const c of this.w.hub.chans) if (c.dev === d) later(4000 + r() * 3000, () => c.cut("CHANNEL_ERROR"));
    later(ms, () => { if (!p.alive) return; this.put(`${p.tag} ⚡ 醒來`); d.wake(); d.hurt(k === "phone" ? 9000 : 2000); d.run(() => p.NET.wake()); });
  }
  chaos() {
    const r = this.rnd, f = this.flags, L = ["chan", "reload", "sleep", "offline", "leave", "gone", "tabs"].filter((x) => f.has(x)); if (!L.length) return;
    later(4000 + r() * 50000, async () => {
      if (this.done || this.w.over) return; this.chaos(); const live = this.P.filter((p) => p.alive && !p.entering && !p.dev.hidden && !p.who.left && p.at !== "out"), what = L[r() * L.length | 0], busy = live.filter((x) => x.ask), p = what === "offline" && busy.length && r() < .5 ? busy[r() * busy.length | 0] : live[r() * live.length | 0]; if (!p) return;       // 沒網路挑正在想的人：按下去那一刻送不出去最要命
      const d = p.dev, humans = new Set(live.map((x) => x.who.uid)).size;
      if (what === "chan") { const ms = 500 + r() * r() * 60000, k = r() < .4 ? "mute" : "drop"; this.put(`${p.tag} ⚡ 推播斷 ${ms | 0}ms ${k}`); this.w.hub.outage(d, ms, k); }
      if (what === "offline" && d.online) { const ms = 1000 + r() * r() * 100000; this.put(`${p.tag} ⚡ 沒網路 ${ms | 0}ms`); d.online = false; d.hurt(ms + 12000); for (const c of this.w.hub.chans) if (c.dev === d) later(r() * Math.min(ms, 20000), () => c.cut("CHANNEL_ERROR")); later(ms, () => { if (!p.alive) return; d.online = true; d.netAt = TM.now; this.put(`${p.tag} ⚡ 網路回來`); d.hurt(12000); if (r() < .7) d.give(() => p.NET.wake()); }); }
      if (what === "sleep") { const long = r() < .15; this.nap(p, long ? 200000 + r() * 1200000 : 1500 + r() * r() * 150000, !long && r() < .5 ? "tab" : "phone"); }
      if (what === "reload") { const soft = r() < .5; this.put(`${p.tag} ⚡ 重新整理${soft ? "（好好關）" : ""}`); p.shut(soft); await sleep(300 + r() * 5000); if (!this.w.over && !this.done && !p.who.left) (await this.sit(p.who, p.tag.length > 1)).enter(); }
      if (what === "tabs" && !this.P.some((x) => x.alive && x.tag.length > 1)) { this.put(`${p.tag} ⚡ 多開一個分頁`); (await this.sit(p.who, true)).enter(); }
      if (what === "leave" && humans > 1 && r() < .3) { this.put(`${p.tag} ⚡ 按離開`); p.who.left = true; this.lostHumans++; p.O.stop(); p.ask = null; await p.NET.leave(); for (const x of this.P) if (x.who === p.who) x.shut(true); }
      if (what === "gone" && humans > 1 && r() < .3) { this.put(`${p.tag} ⚡ 從此沒回來`); p.who.gone = true; this.lostHumans++; for (const x of this.P) if (x.who === p.who) x.shut(false); }
    });
  }

  /* ---- 伺服器那邊的真相 ---- */
  take(w: Row) {
    if (w.t === "mj_rooms" && w.n) { const was = this.R; this.R = w.n; if (w.n.phase !== was?.phase) { this.put(`■ 房間 ${was?.phase} → ${w.n.phase}`); if (w.n.phase === "play") { this.matches++; this.overAt = 0; if (this.matches === 1) later(1, () => this.trouble()); else this.more = false; } if (w.n.phase === "over") this.overAt = TM.now; if (w.n.phase === "lobby") { this.lobbyAt = TM.now; this.X = null; } } }
    if (w.t === "mj_secret") {
      const X = w.n.s, old = this.X, key = this.R.match + ":" + X.n; if (!old || old.n !== X.n || this.R.phase === "over") this.nAt = TM.now; this.X = X;
      if (!this.hist.has(key)) { this.hist.set(key, X); if (this.hist.size > 400) this.hist.delete(this.hist.keys().next().value!); }
      const g = X.g, all = [...g.wall.slice(g.head, g.tail), ...g.p.flatMap((P: Any) => [...P.hand, ...P.flowers, ...P.river, ...P.melds.flatMap((m: Any) => m.tiles)])]; if (all.length !== 144 || new Set(all).size !== 144) this.fail("整副牌不是 144 張");
      if (X.m.scores.reduce((a: number, b: number) => a + b, 0)) this.fail("分數加起來不是零：" + X.m.scores); if (old && X.n > old.n) this.drift = Math.max(this.drift, old.due - TM.now);
      if (g.phase === "over" && this.lastHand !== this.R.match + ":" + g.hand) { this.lastHand = this.R.match + ":" + g.hand; this.hands++; }
      this.put(`■ rev${this.R.rev} n${X.n} ${g.phase}${g.phase === "over" ? "" : " 等 " + E.waiting(g)} ${X.ev.slice(old && old.n < X.n ? -Math.min(X.n - old.n, X.ev.length) : X.ev.length).map((e: Any) => e.e + (e.seat ?? "")).join(" ")}`);
    }
  }
  /** C：演到第幾件，就跟伺服器那一刻的整副牌對 */
  compare(p: Player) {
    const n = p.O.shown, m = p.NET.mine, X = this.hist.get(m.view.match + ":" + n), D = p.tb.D; if (!X) return; const me = m.seat, g = X.g, bad: string[] = [], S = (a: number[]) => a.slice().sort((x, y) => x - y).join();
    const all = D.wall.slice(D.head, D.tail).concat(...D.hand, D.drawn.filter((x: Any) => x !== null), ...D.flowers, ...D.river, ...D.melds.flat()); if (new Set(all).size !== 144 || all.length !== 144) bad.push(`桌上 ${all.length} 張、不重複 ${new Set(all).size}`);
    if (D.head !== g.head || D.tail !== g.tail) bad.push(`牌牆 ${D.head}-${D.tail} ≠ ${g.head}-${g.tail}`);
    for (let r = 0; r < 4; r++) {
      const P = g.p[(r + me) % 4], row = D.hand[r].concat(D.drawn[r] === null ? [] : [D.drawn[r]]), win = g.phase === "over" && !g.result.draw && g.result.wins.some((w: Any) => w.seat === (r + me) % 4);
      if (D.river[r].join() !== P.river.join()) bad.push(r + " 海底"); if (S(D.flowers[r]) !== S(P.flowers)) bad.push(r + " 花"); if (row.length !== P.hand.length || (!r || win) && S(row) !== S(P.hand)) bad.push(r + " 手牌");
      if (D.melds[r].length !== P.melds.length || P.melds.some((x: Any, i: number) => (!r || win || x.t !== "ankong") && S(D.melds[r][i]) !== S(x.tiles))) bad.push(r + " 面子");
      if (m.view.M.scores[r] !== X.m.scores[(r + me) % 4]) bad.push(r + " 分數");
    }
    if (bad.length) this.fail(`${p.tag} 畫面跟伺服器對不起來（n${n}）：${bad.join("、")}`);
  }
  rebuilds(p: Player) { if (!this.hard && p.O.rebuilds > p.base) this.fail(`${p.tag} 網路好好的卻整桌重擺了 ${p.O.rebuilds - p.base} 次`); }

  /* ---- 每半秒看一次 ---- */
  watch() {
    const now = TM.now, { R, X } = this; if (this.done || !R) return;
    for (const p of this.P) if (p.alive) { const d = p.dev; while (d.sent.length && d.sent[0] < now - 10000) d.sent.shift(); this.w.rush = Math.max(this.w.rush, d.sent.length); if (d.sent.length > RUSH) this.fail(`${p.tag} 10 秒打了伺服器 ${d.sent.length} 次`); this.rebuilds(p); }
    this.P = this.P.filter((p) => p.alive); const up = this.P.filter((p) => !p.dev.hidden && p.dev.online && !p.entering && !p.who.left && p.at !== "out"); if (!this.P.length) { this.done = true; return; }
    for (const p of up) {
      const d = p.dev; if (d.acted >= p.want || d.renewing > now || !p.NET.code) p.want = 0; if (p.want && now - Math.max(p.want, d.wokeAt) > 1500) this.fail(`${p.tag} 按了 ${((now - p.want) / 1000).toFixed(1)} 秒還沒送出去`);
      if (now - Math.max(p.okAt, d.hurtTo, d.wokeAt) > AFK + 8000 && R.phase === "play" && now - (R.seen[p.NET.pid] ?? 0) > AFK) this.fail(`${p.tag} 在線上好好的，伺服器卻當他斷線了（${((now - (R.seen[p.NET.pid] ?? 0)) / 1000).toFixed(0)} 秒沒報到）`);
      if (Math.min(this.w.hub.cold(d), now - Math.max(p.okAt, d.wokeAt, d.netAt)) > 45000) this.fail(`${p.tag} 推播斷了 45 秒都沒有重訂`);
    }
    /* 手上那一份跟不上：接上推播、醒來、網路回來都要自己去問一次；問不到要一直問。等到下一次心跳（10 秒）才補就是漏了 */
    if (X && R.phase === "play") for (const p of up) { const d = p.dev, from = Math.max(this.nAt, d.hurtTo, p.okAt, d.wokeAt, d.netAt, this.w.hub.upAt(d)); if (p.NET.mine?.n !== X.n && now - from > 4500) this.fail(`${p.tag} 手上的現況舊了 ${((now - from) / 1000).toFixed(1)} 秒還沒去問`); }
    const fit = (p: Player) => Math.max(p.dev.hurtTo, p.okAt), well = up.length ? Math.min(...up.map(fit)) : Infinity;
    if (R.phase === "lobby") {
      for (const p of up) if (this.matches && p.at === "table" && !p.final && now - Math.max(this.lobbyAt, fit(p)) > 15000) this.fail(`C 大家都回到房間了，${p.tag} 還停在某一局的結算（${p.res}）`);
      if (this.matches && now - Math.max(this.lobbyAt, well) > 90000) this.fail("回到房間之後開不了下一場"); return;
    }
    if (R.phase === "over") return this.finish(up, fit);
    if (!X) return; const g = X.g, wait: number[] = E.waiting(g), seatP = (p: Player) => R.seats.findIndex((s: Any) => s.kind === "human" && s.pid === p.NET.pid), bot = (s: number) => R.seats[s].kind !== "human" || now - (R.seen[R.seats[s].pid] || 0) >= AFK;
    /* A */
    for (const p of up) {
      const s = seatP(p); if (s < 0) { this.fail(`${p.tag} 還在桌上，伺服器卻說那個位子不是他的`); continue; } const mine = wait.includes(s), from = Math.max(this.nAt, X.due, fit(p), p.pressedAt);
      if (mine && !(p.ask && p.ask.n === X.n) && now - from > ASK_LIMIT) this.fail(`A 出不了牌：伺服器在等${p.tag}，${((now - from) / 1000).toFixed(1)} 秒了畫面還沒問他`);
      const q = p.ask; if (mine && q && q.n === X.n) { const o = canon(E.options(g, s)); if (q.o !== o) this.fail(`A ${p.tag} 畫面上的選項跟伺服器不一樣：${q.o} ≠ ${o}`); if ((q.until ?? null) !== (X.ask.by[s] ?? null) && now - from > ASK_LIMIT) this.fail(`A ${p.tag} 倒數跟伺服器不一樣`); }
      if (mine && q && q.n === X.n && p.O.shown === X.n) this.compare(p);           // 問了之後桌面又被改掉：手上的牌不見，一樣是出不了牌
      if (!mine && p.ask && now - from > ASK_LIMIT) this.fail(`A ${p.tag} 沒有在等他，選項卻還開著（n${p.ask.n}，伺服器 n${X.n}）`);
    }
    /* B：照現在的局面，桌子最晚什麼時候該自己往前走 */
    let by = 0;
    if (g.phase === "over") by = X.due + 25000;
    else for (const s of wait) {
      const seen = R.seats[s].pid ? (R.seen[R.seats[s].pid] || 0) + AFK : 0;
      if (bot(s)) by = Math.max(by, X.due, seen);
      else if (g.phase === "claim") by = Math.max(by, Math.min(Math.max(X.ask.by[s] + 1200, X.due), Math.max(seen, X.due)));
      else if (this.P.some((p) => seatP(p) === s && (p.dev.online && !p.dev.frozen))) by = Infinity;      // 輪到線上的人打牌：不限時，出不出得了牌由 A 管
      else by = Math.max(by, X.due, seen);
    }
    if (up.length && now - Math.max(by, well, this.nAt) > (this.hard ? IDLE_LIMIT : IDLE_CLEAN)) this.fail(`B 整桌停住：該走的時刻過了 ${((now - Math.max(by, well, this.nAt)) / 1000).toFixed(1)} 秒`);
    if (by !== Infinity && up.length && by < now) this.w.stall = Math.max(this.w.stall, well < by - 15000 ? now - by : 0);
    if (up.length && now - Math.max(this.nAt, well) > 400000) this.fail("B 整桌停了 400 秒");
  }
  finish(up: Player[], fit: (p: Player) => number) {
    const now = TM.now, X = this.X, M = X.m, late = up.filter((p) => !p.final && p.at === "table");
    for (const p of up) if (p.final) { const me = p.NET.seat(); if (me >= 0 && p.final.join() !== [0, 1, 2, 3].map((r) => M.scores[(r + me) % 4]).join()) this.fail(`C ${p.tag} 看到的最後結果 ${p.final} 跟伺服器 ${M.scores} 不一樣`); }
    for (const p of late) if (now - Math.max(this.overAt, X.due, fit(p)) > 20000) this.fail(`C 整場打完了，${p.tag} 沒看到最後結果`);
    if (late.length || !up.length && now - this.overAt < 200000) return;
    if (this.more && up.length) { if (now - Math.max(this.overAt, ...up.map(fit)) > 90000) this.fail("按了再打一場，回不到房間"); return; }
    if (now - this.overAt > 9000) this.done = true;
  }
}

/* ════════════ 一個種子＝一個小世界（一到三桌）════════════ */
type Bad = { what: string; table: Table; state: string[]; log: string[] };
class World { hub = new Hub(); byCode = new Map<string, Table>(); tables: Table[] = []; bad: Bad | null = null; over = false; closing = 0; rush = 0; stall = 0; lag: number[] = []; uids: string[] = []; served!: Any; maker!: Awaited<ReturnType<typeof maker>>; constructor(public seed: number) {} }
let W: World | null = null, FORGET = () => {}, SRV: Any, MAKER!: Awaited<ReturnType<typeof maker>>;
async function boot(change: Change[] = []) {
  if (!env("LATE")) LATE = await lateness();
  // 伺服器那支記著「誰是誰」（PID）：每個種子要從頭來，不然單獨重跑一個種子時少問一句資料庫，後面的亂數就全部錯開
  const tam = env("TAMPER")?.split("=>") as [string, string] | undefined;
  SRV = await loadMahjong([...(tam ? [tam] : []), [`const PID = new Map<string, string>();`, `const PID = new Map<string, string>(); (globalThis as Any).__MJPID = PID;`]]); await freshDb(); MAKER = await maker(SRC, change);
  FORGET = tap(PG.db, (L) => { if (!W) return; for (const x of L) if (x.n) W.byCode.get(x.n.code)?.take(x); W.hub.feed(L); });
  addEventListener("unhandledrejection", (e) => { e.preventDefault(); if (W && !W.bad && W.tables[0]) W.tables[0].fail("沒接住的例外（promise）：" + ((e.reason as Any)?.stack ?? e.reason)); });
}
type Out = { seed: number; hands: number; tables: number; reqs: number; virt: number; rush: number; stall: number; drift: number; lag: number[]; rebuilds: number; clash: number; flags: string; bad: null | { what: string; code: string; flags: string; state: string[]; log: string[] } };
async function world(seed: number): Promise<Out> {
  const w = new World(seed), r = rng(seed * 7 + 3); TM.on = false; await PG.db!.exec(`truncate public.mj_rooms cascade; delete from public.players; delete from auth.users;`); (globalThis as Any).__MJPID.clear(); FORGET();
  const n = Number(env("TABLES")) || 1 + (r() * 2.4 | 0), ids = Array.from({ length: n * 4 }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`); await PG.db!.query(`insert into auth.users (id) select x::uuid from unnest($1::text[]) x`, [ids]);
  w.uids = ids.reverse(); w.maker = MAKER; reset(seed); W = w; const j = rng(seed * 17 + 1), tables = w.tables = Array.from({ length: n }, (_, i) => new Table(w, i)); PG.jitter = tables.some((t) => t.flags.has("jitter")) ? ((k) => () => j() * k)([3, 20, 60, 250][r() * 4 | 0]) : () => 0;
  w.hub.gap = (d) => tables.some((t) => t.flags.has("chan") && t.P.some((p) => p.dev === d)) ? d.rnd() * 1500 : 0;
  w.served = async (jwt: string, body: Any) => { const [uid, exp] = jwt.split("|"); if (TM.now > Number(exp)) return { status: 401, body: { code: 401, message: "Invalid JWT" } }; const x: Response = await SRV({ method: "POST", headers: new Headers({ Authorization: "Bearer " + uid }), json: () => Promise.resolve(body) }); return { status: x.status, body: await x.json() }; };
  let reqs = 0, rebuilds = 0; const all: Dev[] = [], get = () => MAKER.get(); w.maker = { ...MAKER, get: async () => { const d = await get(); all.push(d); return d; }, put: (d: Dev) => { reqs += d.count; d.count = 0; MAKER.put(d); } };
  const eye = () => { if (w.over) return; try { for (const t of tables) t.watch(); } catch (e) { tables[0].fail("測試自己壞了：" + (e as Error).stack); } if (TM.now - EPOCH > 4 * 3600e3) tables.find((t) => !t.done)?.fail("四個小時還打不完"); later(500, eye); };
  for (const t of tables) t.open().catch((e) => t.fail("開桌失敗：" + (e?.stack ?? e))); eye();
  await drive(() => !!w.bad || tables.every((t) => t.done));
  if (!w.bad) { w.over = true; for (const t of tables) for (const p of t.P) { rebuilds += p.O.rebuilds; p.shut(true); } await drive(() => !!w.bad || !w.closing); }
  if (!w.bad) { TM.on = false; const S = (await PG.db!.query(`select code, match, count(*)::int n, sum(score)::int s from public.mj_results group by 1, 2`)).rows as Any[]; for (const x of S) if (x.n === 4 && x.s !== 0) tables[0].fail(`戰績加起來不是零：${x.code} ${x.s}`); await PG.db!.query(`delete from public.mj_results`); }
  w.over = true; TM.on = false; W = null; const b = w.bad as Bad | null; for (const t of tables) for (const p of t.P) if (p.alive) { p.alive = false; p.dev.kill(); } reqs += all.reduce((a, d) => a + d.count, 0);
  return { seed, hands: tables.reduce((a, t) => a + t.hands, 0), tables: n, reqs, virt: (TM.now - EPOCH) / 1000, rush: w.rush, stall: w.stall, drift: Math.max(...tables.map((t) => t.drift)), lag: w.lag, rebuilds, clash: TM.clash, flags: tables.map((t) => [...t.flags].join(",") || "none").join(" ｜ "),
    bad: b && { what: b.what, code: b.table.code + `（第 ${b.table.i + 1} 桌／共 ${n} 桌）`, flags: [...b.table.flags].join(",") || "none", state: b.state, log: b.log } };
}
const tell = (o: Out) => `✗ ${o.bad!.what}\n  重現：${env("MORE") ? "MORE=1 " : ""}${WANT ? "FAULTS=" + (WANT.join() || "none") + " " : ""}SEED=${o.seed} deno run -A scripts/mahjong_stress.ts   房 ${o.bad!.code}   開著 ${o.bad!.flags}\n  ${o.bad!.state.join("\n  ")}\n${o.bad!.log.map((x) => "    " + x).join("\n")}`;

/* ════════════ 紙上的牌桌跟 table.js 對 ════════════
   把 table.js 的原文載進來，畫面的東西（three）全部換成一個「問什麼都給你、比大小當成 0」的空殼，只留它自己記的 D 與等待。
   同一局同一件一件餵兩邊：D 要一模一樣、花的時間要一模一樣、audit 說的話要一模一樣。 */
type Real = { real: Any; K: Sim };
class Sim { clk = 0; q: { t: number; fn: () => void }[] = []; after = (ms: number, fn: () => void) => { this.q.push({ t: this.clk + ms, fn }); }; wait = (ms: number) => new Promise<void>((r) => this.after(ms, r)); async step() { for (let i = 0; i < 12; i++) await Promise.resolve(); this.q.sort((a, b) => a.t - b.t); const x = this.q.shift(); if (!x) return false; this.clk = Math.max(this.clk, x.t); x.fn(); return true; } async run(p: Promise<unknown>) { let done = false; p.then(() => { done = true; }); const t0 = this.clk; for (;;) { for (let i = 0; i < 12; i++) await Promise.resolve(); if (done) return this.clk - t0; if (!await this.step()) throw new Error("牌桌等不到"); } } }
export async function realTable(change: [string, string][] = []): Promise<Real> {
  let src = await Deno.readTextFile(new URL("docs/mahjong/table.js", ROOT)); for (const [a, b] of change) { if (src.split(a).length !== 2) throw new Error("改不進去：" + a); src = src.replace(a, () => b); }
  const Z: Any = new Proxy(function () {}, { get: (_t, k) => k === Symbol.toPrimitive ? () => 0 : k === Symbol.iterator ? function* () {} : k === "then" ? undefined : Z, apply: () => Z, construct: () => Z, set: () => true, has: () => true });
  let body = src.replace(/^import .*$/gm, "").replace(/\bexport (?=const|let|async|function|class)/g, "");
  for (const [a, b] of [[/^let S = null;/m, "let S = Z;"], [/^const after = .*$/m, "const after = (ms, fn) => K.after(ms, fn);"], [/^function anim\(.*$/m, "function anim(dur, fn, o){ return new Promise(r => K.after((o && o.delay || 0) + Math.max(1, dur), r)); }"]] as [RegExp, string][]) { if (!body.match(a)) throw new Error("table.js 的寫法變了，對不起來：" + a); body = body.replace(a, () => b); }
  const K = new Sim(); return { K, real: new Function("Z", "K", "THREE", "X", "GLYPH", "drawFace", "FACE_W", "FACE_H", "kindOf", "isFlower", "swapIds", "matchMedia", "document", "ResizeObserver", "Path2D", body + "\nreturn {view, newHand, restore, play, swap, audit};")(Z, K, Z, Z, Z, Z, 1, 1, E.kindOf, E.isFlower, V.swapIds, () => ({ matches: false }), Z, Z, Z) };
}
/** 演到一半整桌重擺，沒演完的那一件會不會跑回來改新的桌面？真的牌桌演一次看看 */
export async function lateness(change?: [string, string][]): Promise<"run" | "drop"> {
  const { real, K } = await realTable(change), M = E.newMatch({ seed: 5 }), G = E.startHand(M).G, keys = (D: Any) => JSON.stringify([D.head, D.tail, D.hand, D.drawn, D.melds, D.flowers, D.river]); let same = true;
  await K.run(real.newHand({ wall: G.wall, dice: G.dice, dealer: G.dealer }));
  for (const go of [() => real.newHand({ wall: G.wall, dice: G.dice, dealer: G.dealer }), () => real.play({ e: "flower", seat: 1, tiles: [G.p[1].hand[0]], got: [-1] }), () => real.play({ e: "discard", seat: G.turn, id: G.p[G.turn].hand[0] })]) { real.restore(G); go(); await K.step(); real.restore(G); const was = keys(real.view()); while (await K.step()); if (keys(real.view()) !== was) same = false; }
  return same ? "drop" : "run";
}
export async function tableCheck(hands = 160, change?: [string, string][]): Promise<string[]> {
  const bad = new Map<string, number>(), no = (m: string) => { bad.set(m, (bad.get(m) ?? 0) + 1); }, { real, K } = await realTable(change);
  const P = new Sim(), paper = new Paper(P.wait, no), rnd = rng(4242), eq = (w: string) => { const a = real.view(), b = paper.D; for (const k of ["wall", "head", "tail", "hand", "drawn", "melds", "flowers", "river", "last", "dealer"]) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) no(`${w} 之後 D.${k} 不一樣`); };
  let n = 0;
  for (let h = 0; h < hands; h++) {
    const M = E.newMatch({ seed: 900 + h, dealer: h % 4 }), st = E.startHand(M), G = st.G, me = h % 4; let evs: Any[] = st.ev, dealt = false;
    for (let k = 0; k < 900; k++) {
      for (const raw of evs) {
        if (raw.e === "over") raw.show = V.showOf(G); const e = V.cloakEvent(raw, me); if (!e) continue; n++;
        if (e.e === "wall") { const o = { wall: Array.from({ length: 144 }, (_, i) => i).sort(() => rnd() - .5), dice: e.dice, dealer: V.cloakGame(M, G, me).G.dealer }, a = await K.run(real.newHand(o)), b = await P.run(paper.newHand(o)); dealt = true; if (Math.abs(a - b) > 1) no(`開局 table.js 花 ${a.toFixed(0)}，紙上 ${b.toFixed(0)}`); eq("開局"); continue; }
        const x = V.uncover(paper.D, e, (a: number, b: number) => { real.swap(a, b); paper.swap(a, b); }, rnd), a = await K.run(real.play(x)), b = await P.run(paper.play(x)); if (Math.abs(a - b) > 1) no(`${e.e}${e.t ?? ""} table.js 花 ${a.toFixed(0)}，紙上 ${b.toFixed(0)}`); eq(e.e + (e.t ?? ""));
      }
      const view = JSON.parse(JSON.stringify(V.cloakGame(M, G, me))), d = V.dress(view, paper.D); if (!d) { no("對不起來"); break; }
      for (const g of [d, V.fill(view, rnd), { ...d, claims: { id: paper.D.wall[k % 144], rob: k % 3 === 0 } }]) if (JSON.stringify(real.audit(g)) !== JSON.stringify(paper.audit(g))) no("audit 說的不一樣"); if (paper.audit(d).length) no("演完對不上：" + paper.audit(d)[0]);
      if (G.phase === "over") break; if (dealt && rnd() < .08) { const f = V.fill(view, rnd); real.restore(f); paper.restore(f); eq("重擺"); }
      const s = E.waiting(G)[0], o = E.options(G, s); let a = E.think(G, s); const keep = o.own && o.kong.length ? o.discard.filter((id: number) => o.kong.every((x: Any) => x.k !== E.kindOf(id))) : [];
      if (keep.length && rnd() < .5) a = { t: "discard", id: keep[rnd() * keep.length | 0] };       // 先不槓：下一輪再槓，剛摸的那張就不在槓裡
      else if (o.own && o.kong.length && rnd() < .7) a = { t: "kong", k: o.kong[0].k }; else if (!o.own && o.kong && rnd() < .6) a = { t: "kong" }; else if (!o.own && o.pong && rnd() < .4) a = { t: "pong" }; evs = E.act(M, G, s, a);
    }
  }
  if (n < hands * 60) no("對得太少：" + n); return [...bad].map(([m, k]) => `${m} ×${k}`);
}

/* ════════════ 弄壞幾處，確認會紅 ════════════ [名字, 檔案, 原文, 改成]。一處都不准綠 */
// 試過、弄壞了也不會出事的（別的那幾道接得住，所以不在單子上）：補問失敗只問一次（別人的心跳推播與自己的心跳會再叫它問）、
// rang 不記（最後一次看 NET.mine 到睡著之間沒有 await，漏不掉）、沒送成功時不把 redo 立起來（dress／audit 對不上，一樣會重擺）。
const MUTANTS: [name: string, faults: string, ...change: string[]][] = [
  ["net 按下去不搶斷背景", "hang,lost", "net.js", "if(mineTurn){ urgent++; if(cur", "if(mineTurn){ urgent++; if(false && cur"],
  ["net 一趟沒有逾時", "hang", "net.js", "code = args.code || N.code, t = setTimeout(() => ac.abort(), TMO);", "code = args.code || N.code, t = 0;"],
  ["net 推播接上不補問", "chan,leave,gone", "net.js", `if(st === "SUBSCRIBED"){ again(); setTimeout(() => { if(chan === ch) again(); }, 2000); } else if(!deafAt)`, `if(st !== "SUBSCRIBED" && !deafAt)`],
  ["net 我那一份沒到不去問", "push", "net.js", "(!N.mine || N.mine.rev < N.room.rev)) again(); }, 350)", "(!N.mine || N.mine.rev < N.room.rev)) void 0; }, 350)"],
  ["net 舊的蓋掉新的", "push,lat", "net.js", "if(N.mine && h.rev < N.mine.rev || ", "if("],
  ["net 缺欄位照收", "push", "net.js", "if(!h.view || !h.ev || h.rev === undefined) return again();", ""],
  ["net 心跳太慢", "people", "net.js", "(deaf || N.lost ? 2000 : 10000)", "60000"],
  ["net 斷了不重訂", "chan", "net.js", "if(deaf && deafAt && t - deafAt > 20000) subscribe();", ""],
  ["net 關掉不停心跳", "none", "net.js", "clearInterval(pulse); clearTimeout(chase); unsubscribe(); N.code = null;", "clearTimeout(chase); unsubscribe(); N.code = null;"],
  ["net 問過一次就不再問", "chan,push,leave,gone", "net.js", "asking = false; if(more && N.code)", "if(more && N.code)"],
  ["net 收到了還在等逾時", "lost,push", "net.js", "if(cur && cur.n !== null && N.mine.n > cur.n) cur.cut();", ""],
  ["net 隊伍的數字不還", "none", "net.js", "queued--; if(mineTurn)", "if(mineTurn)"],
  ["online 沒送成功不重擺", "offline,drop,e5xx", "online.js", "if((!d || d.error) && NET.mine && NET.mine.n === n){", "if(false){"],
  ["online 不替整桌看時間", "people", "online.js", "const timer = setInterval(O.beat, 200);", "const timer = 0;"],
  ["online 有新的事不叫醒", "none", "online.js", "rang = true; if(bell)", "rang = true; if(false && bell)"],
  ["online 還在路上的不清掉", "offline,drop,e5xx", "online.js", "if(flying === n) flying = -1;", ""],
  ["online 問過的不清掉", "people", "online.js", "asked = -1; flying = n;", "flying = n;"],
  ["online 自己打的再演一次", "none", "online.js", "if(same){ shown++; continue; }", "if(same) continue;"],
  ["online 換場不從頭數", "none", "online.js", "ui.closeResult(); shown = 0;", "ui.closeResult();"],
  ["online 重擺不關結算", "sleep,offline", "online.js", `if(G.phase !== "over") ui.closeResult();`, ""],
  ["online 睡著也算演太久", "sleep", "online.js", `if(x === "cap" && !hidden()) redo = true; else if(x === "cap") await p;`, ""],
  ["online 倒數沒給", "people", "online.js", "ui.ask(o, s.until,", "ui.ask(o, null,"],
  ["online 關掉不停計時器", "none", "online.js", "O.stop(); clearInterval(timer);", "O.stop();"],
  ["online 上一件沒演完就演下一件", "none", "online.js", "const x = V.uncover(TB.view(), e, TB.swap); ui.before(x, M); await perform(TB.play(x), 8000);", "const x = V.uncover(TB.view(), e, TB.swap); ui.before(x, M); perform(TB.play(x), 8000);"],
];

/* ════════════ 開跑 ════════════ */
const pct = (a: number[], p: number) => a.length ? a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, a.length * p | 0)] : 0, sec = (ms: number) => (ms / 1000).toFixed(1);
type Sum = { worlds: number; hands: number; tables: number; reqs: number; virt: number; rush: number; stall: number; drift: number; lag: number[]; rebuilds: number; clash: number; red: Out[] };
const zero = (): Sum => ({ worlds: 0, hands: 0, tables: 0, reqs: 0, virt: 0, rush: 0, stall: 0, drift: 0, lag: [], rebuilds: 0, clash: 0, red: [] });
function add(s: Sum, o: Out | Sum) { s.worlds += (o as Sum).worlds ?? 1; for (const k of ["hands", "tables", "reqs", "virt", "rebuilds", "clash"] as const) s[k] += o[k]; for (const k of ["rush", "stall", "drift"] as const) s[k] = Math.max(s[k], o[k]); s.lag.push(...o.lag); if ((o as Sum).red) s.red.push(...(o as Sum).red); else if ((o as Out).bad) s.red.push(o as Out); }
/** 同一種紅：把誰、第幾件、幾秒拿掉再比 */
const kind = (o: Out) => o.bad!.what.replace(/[甲乙丙丁]′?|n?\d+(\.\d+)?/g, "＿").slice(0, 60);
/** 子行程：從 from 開始每隔 step 跑一個種子，跑到時間到 */
async function child() {
  const c = JSON.parse(env("CHILD")!) as { from: number; step: number; ms: number; stop: string[] | null; change: Change[] }, t0 = performance.now(), s = zero(); await boot(c.change);
  for (let k = c.from; performance.now() - t0 < c.ms; k += c.step) { const o = await world(k); add(s, o); if (o.bad && c.stop && !c.stop.includes(kind(o))) break; }
  s.lag = s.lag.filter((_, i) => i % 3 === 0 || s.lag.length < 2000); await MAKER.close(); await Deno.stdout.write(new TextEncoder().encode("\n@@" + JSON.stringify(s) + "\n"));
}
/** stop：給了就是「一出現不在這張單子上的紅就停」 */
async function fork(procs: number, base: number, ms: number, stop: string[] | null, change: Change[] = [], faults?: string): Promise<Sum> {
  const s = zero(), me = new URL(import.meta.url).pathname;
  await Promise.all(Array.from({ length: procs }, async (_, i) => {
    const p = await new Deno.Command(Deno.execPath(), { args: ["run", "-A", "--quiet", decodeURIComponent(me)], env: { LATE, ...(faults ? { FAULTS: faults } : {}), CHILD: JSON.stringify({ from: base + i, step: procs, ms, stop, change }) }, stdout: "piped", stderr: "piped" }).output(), t = new TextDecoder().decode(p.stdout), j = t.split("\n@@")[1];
    if (!j) throw new Error("子行程死了：" + new TextDecoder().decode(p.stderr).slice(-1500) + t.slice(-500)); add(s, JSON.parse(j));
  })); return s;
}
if (import.meta.main) {
  if (env("CHILD")) await child();
  else if (env("SEED")) { await boot(); let red = false; for (const x of env("SEED")!.split(",")) { const t = performance.now(), o = await world(Number(x)); if (o.bad) { red = true; console.log(tell(o)); } else console.log(`✓ SEED=${x} ${o.tables} 桌 ${o.hands} 局、牌局裡過了 ${(o.virt / 60).toFixed(0)} 分鐘、重擺 ${o.rebuilds}、最久多等 ${sec(o.stall)} 秒（${o.flags}；${((performance.now() - t) / 1000).toFixed(1)} 秒）`); } await MAKER.close(); if (red) Deno.exit(1); }
  else {
    const cores = navigator.hardwareConcurrency || 8, procs = Number(env("PROCS") ?? Math.max(2, Math.min(16, cores - 4))), base = Number(env("BASE") ?? (Date.now() / 1000 | 0) % 900000 + 1000), secs = Number(env("SECS") ?? 45);
    if (!env("LATE")) LATE = await lateness();
    const off = await tableCheck(); for (const x of off) console.log("✗ 紙上的牌桌跟 table.js 對不起來：" + x);
    if (Deno.args.includes("--mutants")) {
      /* 先不弄壞、同樣的壞事跑一遍：本來就會紅的那幾種不算數，弄壞了要紅出新的一種 */
      const want = env("MUT")?.split(","), L = MUTANTS.filter((m) => !want || want.some((x) => m[0].includes(x))), old = new Map<string, string[]>(); let green = 0;
      const lanes = async <X>(all: X[], f: (x: X) => Promise<void>) => { let i = 0; const lane = async () => { while (i < all.length) await f(all[i++]); }; await Promise.all(Array.from({ length: Math.max(1, procs >> 1) }, lane)); };
      await lanes([...new Set(L.map((m) => m[1]))], async (f) => { const s = await fork(2, base, secs * 1000, null, [], f), K = [...new Set(s.red.map(kind))]; old.set(f, K); if (K.length) console.log(`  本來就會紅（${f}）：${K.join("；")}`); });
      await lanes(L, async ([name, f, ...c]) => { const s = await fork(2, base, secs * 1000, old.get(f)!, Array.from({ length: c.length / 3 }, (_, k) => c.slice(k * 3, k * 3 + 3) as Change), f), r = s.red.find((o) => !old.get(f)!.includes(kind(o))); if (!r) green++; console.log(`${r ? "✓ 有抓到" : "✗ 沒抓到"} ${name}（${f}，${s.hands} 局${r ? "，SEED=" + r.seed + "：" + r.bad!.what.slice(0, 90) : ""}）`); });
      console.log(green ? `✗ ${green} 處弄壞了都沒紅` : `✓ ${L.length} 處弄壞都紅`); if (green || off.length) Deno.exit(1);
    } else {
      const s = await fork(procs, base, secs * 1000, null), kinds = new Map<string, Out[]>(); for (const o of s.red) { const k = kind(o); kinds.set(k, [...kinds.get(k) ?? [], o]); }
      for (const [, L] of [...kinds].sort((a, b) => b[1].length - a[1].length)) { console.log(tell(L[0])); if (L.length > 1) console.log(`  同一種還有 ${L.length - 1} 個種子：${L.slice(1, 9).map((o) => o.seed)}\n`); }
      console.log(`${s.red.length || off.length ? "✗" : "✓"} ${s.worlds} 個種子、${s.tables} 桌四人局、${s.hands} 局（牌局裡的 ${(s.virt / 3600).toFixed(0)} 小時）；紅 ${s.red.length} 個種子 ${kinds.size} 種`);
      console.log(`  輪到你到問你：一半 ${sec(pct(s.lag, .5))} 秒、九成五 ${sec(pct(s.lag, .95))}、最久 ${sec(pct(s.lag, 1))}（最近 15 秒沒被弄壞的人）；整桌最多多等 ${sec(s.stall)} 秒；伺服器估的「大家看完」最多超前 ${sec(s.drift)} 秒`);
      console.log(`  每局打伺服器 ${(s.reqs / Math.max(1, s.hands)).toFixed(0)} 次（四個人合計）；最兇的一台 10 秒 ${s.rush} 次；整桌重擺 ${s.rebuilds} 次；兩個人同時寫、搶輸重來 ${s.clash} 次`);
      if (s.red.length || off.length) Deno.exit(1);
    }
  }
  Deno.exit(0);
}
