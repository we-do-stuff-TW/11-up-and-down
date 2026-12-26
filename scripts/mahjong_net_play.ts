// 四個人、四個真的瀏覽器，把連線的麻將打完一場：deno run -A scripts/mahjong_net_play.ts
//
//   ROUNDS=1    打幾圈（1、2、4）              SPEED=8   頁面時鐘幾倍快（1＝一個字都不換，見 _mjnet.ts 的 SEAMS）
//   SEED=n      伺服器洗牌與這支的亂數          FAULTS=1  中間穿插：重新整理、斷推播、斷網、離線到電腦代打、離開
//                                                         FAULTS=2  整場不停亂出狀況：隨機一到兩個人重新整理、斷推播、推播裝死、斷網、變慢、手機鎖屏
//   HANDS=n     打 n 局就收（不看總結算）       DROP=.1 DELAY=300  從頭到尾每個人都掉包、都慢
//   SHOTS=資料夾 每局結算與出錯那一刻拍照       BASE=http://…  已經開著的 _mjnet.ts（預設自己起一台）
//   SWAP=/mahjong/net.js=/絕對路徑/改過的.js   換一支檔案進去試    TAMPER='原文=>改成'  把伺服器弄壞一處，看會不會紅
//
// 大約多久（2026-12-26 量的）：HANDS=1 一分鐘內；整場 SPEED=8 兩分半；FAULTS=1 四分鐘；FAULTS=2 十分鐘。每個都開四台 Chrome，
// 同時跑超過三個就會搶顯示卡，頁面自己卡好幾秒。出口碼 0 全過、1 有沒過的、2 螢幕睡著了不算。用 BASE 時洗牌的種子在那一台設
//
// 甲（電腦，房主）按「開一桌」；乙（手機）輸入房號；丙（電腦）、丁（手機）點連結進來。之後每個人只看自己的畫面、
// 用真的滑鼠或手指按那張牌、那顆鈕，不呼叫頁面的函式。「該打哪張」問引擎的 think，跟電腦打的一樣。
//
// 每一手都查：那張牌點得到、沒有被別的東西蓋住 → 按了頁面有收 → 伺服器真的往前走、打出去的就是那張 → 其他三家畫面跟上 →
// 演完之後桌上擺的跟他那份現況一模一樣（TB.audit）。整桌停住太久就把四個人的狀態全印出來。
// 抓不到的：手感與動畫好不好看、真手機的瀏覽器（這裡是 Chrome 假扮的尺寸與觸控）、線上的 Realtime 與冷開機。
import { type Net, Player, startNet } from "./_mjnet.ts";
import { sleep } from "./_mahjong.ts";
import { rng } from "../docs/mahjong/engine.js";
type Any = any;
const env = (k: string, d: string) => Deno.env.get(k) ?? d, num = (k: string, d: number) => Number(env(k, String(d)));
const SEED = num("SEED", Date.now() % 100000), rnd = (rng as Any)(SEED) as () => number, ROUNDS = num("ROUNDS", 1), SPEED = num("SPEED", 8), FAULTS = num("FAULTS", 0), HANDS = num("HANDS", 0), DROP = num("DROP", 0), DELAY = num("DELAY", 0), SHOTS = Deno.env.get("SHOTS"), TAMPER = Deno.env.get("TAMPER");
const t0 = Date.now(), sec = () => ((Date.now() - t0) / 1000).toFixed(1).padStart(6);
let bad = 0; const seenBad = new Map<string, number>();
const log = (m: string) => console.log(`${sec()}  ${m}`);
const ok = (c: unknown, m: string) => { if (c) return log("✓ " + m); bad++; const k = m.replace(/[\d.]+/g, "#"), n = (seenBad.get(k) ?? 0) + 1; seenBad.set(k, n); if (n <= 4) log("✗ " + m); };
/** 每一手都查的那些：對的不印，錯的才印 */
const must = (c: unknown, m: string) => { if (!c) ok(false, m); };

// 螢幕一睡著，無頭 Chrome 就不畫了，整桌停在演到一半（2026-12-26 跑到一半真的發生）。跑的時候請系統別讓它自己睡；跑完就放掉
try { new Deno.Command("caffeinate", { args: ["-di", "-w", String(Deno.pid)], stdout: "null", stderr: "null" }).spawn().unref(); } catch { /* 不是 Mac */ }
const net: Net | null = Deno.env.get("BASE") ? null : await startNet({ speed: SPEED, seed: SEED, extra: Object.fromEntries((Deno.env.get("SWAP") ?? "").split(",").filter(Boolean).map((x) => x.split("="))), tamper: TAMPER ? [TAMPER!.split(/=>([^]*)/).slice(0, 2) as [string, string]] : [] });
if (net?.seam) { console.error("✗ " + net.seam); Deno.exit(1); }
const BASE = env("BASE", net?.base ?? "").replace(/\/$/, "");
log(`SEED=${SEED} ROUNDS=${ROUNDS} SPEED=${SPEED} FAULTS=${FAULTS}${DROP ? " DROP=" + DROP : ""}${DELAY ? " DELAY=" + DELAY : ""} ${BASE}`);

const P = await Promise.all([["甲", 1440, 900, 1, false], ["乙", 393, 852, 2, true], ["丙", 1440, 900, 1, false], ["丁", 393, 852, 2, true]].map(([name, w, h, dpr, mobile], i) => Player.open(BASE, { uid: String(i + 1), name: name as string, w: w as number, h: h as number, dpr: dpr as number, mobile: mobile as boolean })));
const ALL = [0, 1, 2, 3];

/* ---- 一直看著：四個人的畫面、伺服器的真相 ---- */
type Look = { up: boolean; f?: number; at?: string; code?: string; phase?: string; match?: number; seat: number; pid?: string; n: number; shown: number; hand: number; gp?: string; mine: null | "own" | "claim"; asked: number; res: null | { kind: string; btn: string; off: boolean }; lost?: boolean; redo: number; audit: string[] | null; sc: number[] | null; fail: string | null; bots?: number[]; url?: string; when: number };
const LOOK = `(() => { const M = window.MJ; if(window.__f === undefined){ window.__f = 0; (function f(){ window.__f++; requestAnimationFrame(f); })(); } if(!M || !M.NET || !window.__V){ if(M && !window.__v){ window.__v = 1; import("/mahjong/veil.js").then(m => { window.__V = m; }); } return {up:false, f:window.__f, seat:-1, n:-1, shown:-1, hand:-1, mine:null, asked:-1, res:null, redo:0, audit:null, sc:null, fail:null, url:location.href}; }
  const N = M.NET, O = M.ONLINE, h = N.mine, R = N.room, box = document.getElementById("res"), b = box && !box.hidden ? box.querySelector(".big") : null, f = document.querySelector(".fail"), seat = N.seat();
  const still = h && M.on && M.at === "table" && O.shown === h.n && M.TB.view(); let audit = null, sc = null;
  if(still){ const g = window.__V.dress(h.view, M.TB.view()); audit = g ? M.TB.audit(g) : ["張數跟現況對不起來"]; sc = [0, 1, 2, 3].map(s => M.M.scores[(s - seat + 4) % 4]); }
  return {up:true, f:window.__f, at:M.at, code:N.code, phase:R && R.phase, match:R && R.match, seat, pid:N.pid, n:h ? h.n : -1, shown:O.shown, hand:h ? h.view.G.hand : -1, gp:h ? h.view.G.phase : "", mine:M.mine ? M.mine.own ? "own" : "claim" : null, asked:O.asked,
    res:b ? {kind:box.dataset.kind, btn:b.textContent, off:b.disabled} : null, lost:N.lost, redo:O.rebuilds, audit, sc, fail:f ? f.textContent : null, bots:M.at === "table" ? [...document.querySelectorAll("#seats .seat")].flatMap((s, r) => s.classList.contains("bot") ? [(seat + r) % 4] : []) : []}; })()`;
const S: Look[] = ALL.map(() => ({ up: false, seat: -1, n: -1, shown: -1, hand: -1, mine: null, asked: -1, res: null, redo: 0, audit: null, sc: null, fail: null, when: 0 }));
let T: Any = null, code = "", stop = false, moved = Date.now(), gap = 0, gapAt = "", crash: unknown = null, asleep = false; const drawn = ALL.map(() => Date.now()); let slowAt = 0; const slows: string[] = [];
const sent = [-1, -1, -1, -1], sentAt = [0, 0, 0, 0], acted = [0, 0, 0, 0], away = [false, false, false, false], shaky = [false, false, false, false], bye = [false, false, false, false], lag: number[] = [], reply: number[] = [], marks: { n: number; t: number; left: Set<number> }[] = [];
const slid: string[] = [], back: number[] = [], home = [0, 0, 0, 0]; const hands = new Map<string, (number[] | null)[]>(); let auditOk = 0, again = 0, claims = 0, tosses = 0;
/** 這一刻不能怪他的人：正在斷線、重新整理、離開了 */
const off = (i: number) => away[i] || shaky[i] || bye[i];
async function eye(i: number) {
  for (; !stop; await sleep(35)) {
    let s: Look; try { s = { ...await P[i].eval(LOOK), when: Date.now() }; } catch { continue; /* 正在換頁 */ }
    if (s.at === "table" && S[i].at !== "table") home[i] = Date.now();
    if (s.f !== S[i].f || away[i]) drawn[i] = Date.now();
    S[i] = s; if (!s.up || bye[i]) continue;
    must(!s.fail, `${P[i].name} 跳出錯誤頁：${s.fail}`);
    if (s.audit && s.n !== sent[i] && !away[i]) { if (s.audit.length) must(false, `${P[i].name} 桌上擺的跟現況不一樣（第 ${s.n} 件）：${s.audit.join("；").slice(0, 240)}`); else auditOk++; }
    for (const m of marks) if (m.left.has(i) && s.shown >= m.n) { m.left.delete(i); lag.push(Date.now() - m.t); }
    if (s.sc && s.gp === "over") { const k = s.match + "-" + s.hand, L = hands.get(k) ?? [null, null, null, null]; L[i] = s.sc; hands.set(k, L); }
  }
}
async function truth() {
  for (; !stop; await sleep(40)) {
    if (!code) continue; let r: Any; try { r = await (await fetch(`${BASE}/__peek?code=${code}`)).json(); } catch { continue; } if (!r) continue;
    const key = (x: Any) => x && [x.match, x.phase, x.n, x.g, (x.ready ?? []).length, Object.keys(x.claims?.ans ?? {}).length].join();
    if (key(r) !== key(T)) { const g = Date.now() - moved; if (T && T.phase === "play" && g > gap) { gap = g; gapAt = `第 ${T.hand} 局第 ${T.n} 件`; } moved = Date.now(); if (T && r.n > T.n) marks.push({ n: r.n, t: Date.now(), left: new Set(ALL.filter((i) => !off(i))) }); }
    if (r.phase === "play" && Date.now() - moved > 4000 && slowAt !== moved) { slowAt = moved; const who = r.g === "over" ? "結算" : r.g === "claim" ? "等吃碰 座位 " + Object.keys(r.claims.opt).filter((k) => !(k in r.claims.ans)) : "等座位 " + r.turn + " 打牌"; slows.push(`第 ${r.hand} 局第 ${r.n} 件停了四秒以上（${who}）：` + ALL.map((i) => `${P[i].name} 座${S[i].seat} 收到 ${S[i].n} 演到 ${S[i].shown} ${S[i].mine ?? (S[i].res ? S[i].res!.btn : "-")}${S[i].lost ? " 連不上" : ""}${off(i) ? " 不在" : ""}${Date.now() - S[i].when > 1500 ? " 頁面 " + (Date.now() - S[i].when) + " 毫秒沒回應" : ""}`).join("、")); }
    T = r; while (marks.length && !marks[0].left.size) marks.shift();
    for (const m of marks) for (const i of [...m.left]) { if (off(i) || S[i].match !== T.match) m.left.delete(i); else if (Date.now() - m.t > 14000 && Date.now() - drawn[i] < 1500) { m.left.delete(i); must(false, `${P[i].name} 的畫面 14 秒還沒跟上第 ${m.n} 件（演到 ${S[i].shown}、收到 ${S[i].n}）`); } }
  }
}
const srvSeat = (i: number) => (T?.seats ?? []).findIndex((s: Any) => s.kind === "human" && s.pid === S[i].pid);
async function dump(why: string) {
  log("──── " + why); log("伺服器 " + JSON.stringify(T && { rev: T.rev, phase: T.phase, match: T.match, n: T.n, g: T.g, turn: T.turn, hand: T.hand, ready: T.ready.length, ask: T.ask, claims: T.claims, late: ALL.map((i) => Date.now() - (T.seen[S[i].pid!] ?? 0)) }));
  for (const i of ALL) {
    log(`${P[i].name} ` + JSON.stringify({ ...S[i], audit: S[i].audit?.length ?? null, when: Date.now() - S[i].when, sent: sent[i], away: away[i], shaky: shaky[i], bye: bye[i] }));
    log("   最近的呼叫 " + await Promise.race([P[i].eval("__fault.calls.slice(-10).map(c => c.what.slice(0, 40) + ' ' + c.status + ' ' + (c.ms ?? '…')).join(' ｜ ')"), sleep(2000).then(() => "（頁面沒有回應）")]).catch(String));
    if (SHOTS) await P[i].shot(`${SHOTS}/stuck-${P[i].name}.png`).catch(() => {});
  }
}
class Stuck extends Error {}
/** 等一件事。整桌停太久（沒有人能怪的時候 25 秒、有人斷線 50 秒）就當成卡死 */
async function wait(f: () => unknown, what: string, ms = 60000) {
  for (const t = Date.now(); !f(); await sleep(40)) {
    if (Date.now() - t > ms) throw new Stuck(`等不到：${what}`);
    // 四台一起一格都不畫：螢幕睡著了，Chrome 停了畫面的節拍。頁面沒有錯，這趟不算
    if (ALL.every((i) => away[i] || bye[i] || Date.now() - drawn[i] > 2500 && Date.now() - S[i].when < 1000) && ALL.some((i) => !away[i] && !bye[i])) { asleep = true; throw new Stuck("四個瀏覽器都停格了（螢幕睡著？）：這趟不算，叫醒螢幕再跑"); }
    if (T?.phase === "play" && Date.now() - moved > (ALL.some((i) => away[i] || shaky[i]) || DROP ? 50000 : 25000)) throw new Stuck(`整桌停住 ${((Date.now() - moved) / 1000).toFixed(0)} 秒`);
  }
}

/* ---- 一個人怎麼打：看自己的畫面，按 ---- */
const PLAN = `(() => { if(!MJ.mine || !MJ.NET.mine || MJ.ONLINE.asked !== MJ.NET.mine.n) return null; const E = MJ.E, a = E.think(MJ.G, 0), n = MJ.NET.mine.n, o = MJ.mine.o, kn = k => E.KIND_NAME(k);
  if(a.t === "discard"){ const b = MJ.TB.tileBox(a.id), x = (b[0].x + b[1].x + b[2].x + b[3].x) / 4, y = (b[0].y + b[1].y + b[2].y + b[3].y) / 4, e = document.elementFromPoint(x, y);
    return {n, t:a.t, wide:Math.hypot(b[1].x - b[0].x, b[1].y - b[0].y), id:a.id, name:kn(E.kindOf(a.id)), x, y, pick:MJ.TB.pick(x, y, 3), clear:!!e && document.getElementById("table").contains(e), over:e ? e.outerHTML.slice(0, 120) : "畫面外"}; }
  const word = {win:"胡", kong:"槓", pong:"碰", chi:"吃", pass:"過"}[a.t]; let sub = null;
  if(a.t === "chi" && o.chi.length > 1) sub = a.pair.concat(E.kindOf(MJ.G.claims.id)).sort((p, q) => p - q).map(kn).join(" ");
  if(a.t === "kong" && Array.isArray(o.kong) && o.kong.length > 1) sub = [0, 0, 0, 0].map(() => kn(a.k)).join(" ");
  return {n, t:a.t, word, sub}; })()`;
const gone = (i: number, n: number) => P[i].eval<boolean>(`!(window.MJ && MJ.mine && MJ.ONLINE.asked === ${n})`);
async function play(i: number) {
  const p = P[i];
  while (!stop) {
    await sleep(30); const s = S[i]; if (!s.up || away[i] || bye[i] || hold) continue;
    if (s.res) { await result(i, s); continue; }
    if (!s.mine) continue;
    let a: Any; try { a = await p.eval(PLAN); } catch { continue; } if (!a) continue;
    if (a.n === sent[i]) { if (Date.now() - sentAt[i] < 2500) continue; again++; }      // 同一次又問了一遍：那一手沒送成，牌拿回手上，再打一次
    if (FAULTS && s.mine === "claim" && a.t === "pass" && rnd() < .03) { log(`${p.name} 故意不按，等時間到`); slowAt = moved; await wait(() => S[i].n !== a.n || S[i].mine === null || off(i), "時間到自己過", 45000); continue; }
    await sleep(20 + rnd() * 120); if (away[i] || bye[i] || hold) continue;
    // 人是看準了才按：等那張牌停在原地。可是「已經在等你打」的時候牌還滑超過半張，就是點下去會點到隔壁——那是頁面的錯
    if (a.t === "discard") {
      const x0 = a.x, y0 = a.y; let b: Any = a; for (let k = 0; k < 60; k++) { await sleep(45); b = await p.eval(PLAN).catch(() => null); if (!b || b.n !== a.n || b.t !== "discard" || Math.hypot(b.x - a.x, b.y - a.y) < 1.5 && b.id === a.id) break; a = b; }
      const far = Math.hypot(a.x - x0, a.y - y0); if (b && far > a.wide / 2) slid.push(`${p.name} 滑了 ${Math.round(far)}（一張牌寬 ${Math.round(a.wide)}），回到桌上 ${Date.now() - home[i]} 毫秒`);
      if (!b || b.n !== a.n || away[i] || bye[i]) continue;
    }
    let took = false;
    for (let k = 0; k < 3 && !took; k++) {
      if (await gone(i, a.n).catch(() => true)) { took = k > 0; break; }      // 別人先胡走了、或時間到了
      try {
        if (a.t === "discard") {
          must(a.clear, `${p.name} 的「${a.name}」被蓋住，點不到：${a.over}`); must(a.pick === a.id, `${p.name} 點「${a.name}」正中央，點到的是別張（${a.pick}，要 ${a.id}）`);
          sent[i] = a.n; sentAt[i] = Date.now();
          if (!p.mobile) await p.hit(a.x, a.y);
          else if (rnd() < .25) { const t = (type: string, y: number) => p.page.cdp("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: a.x, y }] }); await t("touchStart", a.y); for (let d = 12; d <= 72; d += 12) { await t("touchMove", a.y - d); await sleep(8); } await t("touchEnd", 0); }   // 往上推
          else { await p.hit(a.x, a.y); await sleep(70); await p.hit(a.x, a.y); }
        } else { await p.press(a.word, "#act", 1500); if (a.sub) { await sleep(60); await p.press(a.sub, "#act", 1500); } sent[i] = a.n; sentAt[i] = Date.now(); }
      } catch (e) { if (await gone(i, a.n).catch(() => true)) break; must(false, `${p.name} 要${a.word ?? "打 " + a.name}：${(e as Error).message}`); }
      for (const t = Date.now(); Date.now() - t < 900 && !(took = await gone(i, a.n).catch(() => true)); await sleep(25));
      if (!took) { sent[i] = -1; must(false, `${p.name} ${a.word ?? "打 " + a.name}（第 ${a.n} 件）按了沒反應，第 ${k + 1} 次；${await p.eval(`(() => { const x = ${p.at.x}, y = ${p.at.y}, e = document.elementFromPoint(x, y), r = document.getElementById("act").getBoundingClientRect(); return "按在 " + [x, y].map(Math.round) + "，現在那裡是 " + (e ? e.outerHTML.slice(0, 80) : "空的") + "，選項列 " + [r.left, r.top, r.width, r.height].map(Math.round); })()`).catch(String)}`); a = await p.eval(PLAN).catch(() => null) ?? a; }
    }
    if (!took) continue; acted[i]++; if (a.t === "discard") tosses++; else claims++;
    if (a.t !== "discard" || off(i)) continue;
    // 打出去了：伺服器要真的往前走，而且記的就是這一張
    const t = Date.now(); while (T.n <= a.n && Date.now() - t < (DROP ? 45000 : 6000) && !off(i) && !stop) await sleep(20);
    if (off(i) || stop) continue; must(T.n > a.n, `${p.name} 打了「${a.name}」，6 秒了伺服器還停在第 ${T.n} 件`); reply.push(Date.now() - t);
    const rec = await p.eval(`(() => { const h = MJ.NET.mine; if(!h || h.n <= ${a.n}) return null; const e = h.ev[h.ev.length - (h.n - ${a.n})]; return e ? {say:[e.e, e.seat, e.id].join(), bot:!!e.bot, calls:__fault.calls.filter(c => c.what.startsWith("act n=${a.n} ")).map(c => c.what + " " + c.status)} : null; })()`).catch(() => null);
    if (rec) must(rec.say === `discard,0,${a.id}`, `${p.name} 要打「${a.name}」${a.id}，伺服器記的是 ${rec.say}${rec.bot ? "（電腦代打）" : ""}；頁面送的是 ${rec.calls.join("、") || "沒有送"}；回到桌上 ${Date.now() - home[i]} 毫秒`);
  }
}
const final: (string[] | null)[] = [null, null, null, null]; let hold = false;
async function result(i: number, s: Look) {
  if (!s.res || s.res.off || final[i]) return;
  if (s.res.kind === "final") { const r = await P[i].eval<string[]>(`[...document.querySelectorAll("#res .rank li")].map(l => l.querySelector("span").textContent + " " + l.querySelector("b").textContent)`).catch(() => null); if (r?.length === 4) { final[i] = r; if (SHOTS) await P[i].shot(`${SHOTS}/final-${P[i].name}.png`); } return; }
  if (SHOTS && i < 2) await sleep(1700), await P[i].shot(`${SHOTS}/hand-${s.match}-${s.hand}-${P[i].name}.png`).catch(() => {});
  await sleep(100 + rnd() * 500); try { await P[i].press(s.res.btn, "#res", 4000); } catch (e) { const n = S[i]; if (n.res && !n.res.off && n.res.btn === s.res.btn && !off(i)) must(false, `${P[i].name} 的結算：${(e as Error).message}`); return; }
  // 按了要有反應：換成在等誰、換頁、或下一局開始
  const t = Date.now(), n = s.n; await sleep(120); while (Date.now() - t < 5000 && S[i].res && S[i].res!.btn === s.res.btn && !S[i].res!.off && S[i].n === n) await sleep(40);
  if (!off(i) && !stop) must(Date.now() - t < 5000, `${P[i].name} 按了「${s.res.btn}」沒反應`);
}

/* ---- 中間出狀況 ---- */
const told: string[] = [];
async function director() {
  const more = async (k: number) => { const n0 = tosses; await wait(() => tosses >= n0 + k || T.phase !== "play", "再打幾手", 200000); return T.phase === "play"; };
  const caught = (i: number) => S[i].up && S[i].at === "table" && !S[i].lost && S[i].n >= 0 && S[i].match === T.match && (S[i].shown === S[i].n || !!S[i].res) && S[i].n >= T.n - 1;
  const step = async (name: string, f: () => Promise<void>) => { if (T.phase !== "play") return; log("── " + name); await f(); told.push(name); };
  await more(8);
  await step("乙重新整理", async () => {
    const pid = S[1].pid, seat = S[1].seat; away[1] = true; await P[1].reload(); await sleep(300); const t = Date.now(); S[1].up = false; await wait(() => caught(1), "乙重新整理後回到桌上", 25000); away[1] = false;
    ok(S[1].pid === pid && S[1].seat === seat, `乙重新整理：${Date.now() - t} 毫秒回到同一個位子，牌跟現況一樣`); const k = acted[1]; await wait(() => acted[1] > k || T.phase !== "play", "乙回來之後打得出去", 90000);
  });
  await more(4);
  await step("丙斷推播 20 秒", async () => { const k = acted[2], n = T.n; await P[2].fault({ deaf: true }); await sleep(20000); const did = acted[2] - k; await P[2].fault({ deaf: false }); ok(did > 0 || T.n === n, `丙沒有推播的 20 秒照樣打了 ${did} 手`); await wait(() => caught(2) || T.phase !== "play", "丙接回推播", 20000); });
  await more(4);
  await step("丁斷網 15 秒", async () => { shaky[3] = true; await P[3].fault({ offline: true }); await sleep(15000); ok(S[3].lost, "丁的畫面有說連不上"); await P[3].fault({ offline: false }); const t = Date.now(); await wait(() => caught(3) || T.phase !== "play", "丁回來跟上", 20000); shaky[3] = false; sent[3] = -1; const k = acted[3]; ok(true, `丁網路回來 ${Date.now() - t} 毫秒跟上`); await wait(() => acted[3] > k || T.phase !== "play", "丁回來之後打得出去", 90000); });
  await more(4);
  await step("乙離線到電腦代打", async () => {
    away[1] = true; await P[1].fault({ offline: true }); const s = S[1].seat; await sleep(33000); const m = T.match; let his = false, bot = false;
    // 有沒有人替他打：看別人收到的事件裡，他那個位子打的牌是不是記著「電腦」。不能看「輪到他」——電腦那一手跟上一個人的同一趟就寫完了
    for (const t = Date.now(); Date.now() - t < 40000 && T.phase === "play" && !(his && bot); await sleep(60)) { his ||= await P[0].eval<boolean>(`(h => !!h && h.ev.some(e => e.bot && e.e === "discard" && (e.seat + h.seat) % 4 === ${s}))(MJ.NET.mine)`); bot ||= ALL.every((i) => i === 1 || off(i) || (S[i].bots ?? []).includes(s)); }
    ok(his || T.phase !== "play", "乙不在，電腦替他打，整桌沒有停"); ok(bot || T.phase !== "play", "其他人看得到乙是電腦代打"); await P[1].fault({ offline: false }); const t = Date.now(); await wait(() => caught(1) || T.match !== m || T.phase !== "play", "乙回來跟上", 20000); away[1] = false; sent[1] = -1;
    const k = acted[1]; ok(srvSeat(1) === s, `乙回來 ${Date.now() - t} 毫秒，拿回原來的位子`); await wait(() => acted[1] > k || T.phase !== "play", "乙回來之後自己打得出去", 90000);
  });
  await more(3);
  await step("丙離開", async () => { const s = S[2].seat; bye[2] = true; await P[2].press("離開牌桌"); await P[2].press("離開", "#dlg"); await wait(() => S[2].at === "lobby", "丙回到大廳", 8000); await wait(() => T.seats[s].kind === "ai", "丙的位子交給電腦", 8000); ok(true, "丙離開：回大廳，位子由電腦接手"); await more(3); });
}

/** FAULTS=2：不照劇本。同一時間最多兩個人出狀況，出完要自己跟得上。
 *  鎖屏＝整頁凍住（計時器、畫面都停）。只叫它 active 的話無頭 Chrome 會一直停在 hidden、一格都不畫，要再開 focus 模擬才真的回到前景 */
const chaosDid: Record<string, number> = {};
async function chaos() {
  const one = async (i: number) => {
    const kinds: [string, () => Promise<void>][] = [
      ["重新整理", async () => { away[i] = true; await P[i].reload(); await sleep(300); S[i].up = false; }],
      ["斷推播", async () => { await P[i].fault({ deaf: true }); await sleep(3000 + rnd() * 12000); await P[i].fault({ deaf: false }); }],
      ["推播裝死", async () => { shaky[i] = true; await P[i].fault({ deaf: "mute" }); await sleep(3000 + rnd() * 9000); await P[i].fault({ deaf: false }); }],
      ["斷網", async () => { shaky[i] = true; await P[i].fault({ offline: true }); await sleep(1500 + rnd() * 12000); await P[i].fault({ offline: false }); }],
      ["變慢", async () => { shaky[i] = true; await P[i].fault({ delay: 1500 }); await sleep(8000); await P[i].fault({ delay: 0 }); }],
      ["鎖屏", async () => { away[i] = true; await P[i].page.cdp("Emulation.setFocusEmulationEnabled", { enabled: false }); await P[i].page.cdp("Page.setWebLifecycleState", { state: "frozen" }); await sleep(3000 + rnd() * 15000); await P[i].page.cdp("Page.setWebLifecycleState", { state: "active" }); await P[i].page.cdp("Emulation.setFocusEmulationEnabled", { enabled: true }); }],
    ], [name, f] = kinds[Math.floor(rnd() * kinds.length)], n0 = T.n; chaosDid[name] = (chaosDid[name] ?? 0) + 1;
    await f(); const t = Date.now(), n = T.n, m = T.match;
    await wait(() => stop || T.phase !== "play" || T.match !== m || S[i].up && S[i].at === "table" && !S[i].lost && S[i].shown >= n, `${P[i].name} ${name}（從第 ${n0} 件）之後跟上第 ${n} 件`, 25000);
    back.push(Date.now() - t); away[i] = shaky[i] = false; sentAt[i] = 0;
  };
  const lane = async (mine: number[]) => { while (T.phase === "play" && !stop) { await sleep(1500 + rnd() * 5000); if (T.phase === "play" && !stop) await one(mine[Math.floor(rnd() * mine.length)]); } };
  await Promise.all([lane([0, 1]), lane([2, 3])]);
}


/* ---- 開場到收場 ---- */
const work: Promise<void>[] = [];
try {
  work.push(...ALL.map(eye), truth());
  await P[0].go("/mahjong/"); await wait(() => S[0].at === "lobby", "甲到大廳", 30000); await P[0].press("開一桌", "#lobby"); await wait(() => S[0].at === "room" && S[0].code, "甲開好房間", 12000); code = S[0].code!; ok(/^[A-Z0-9]{4}$/.test(code), "甲開一桌 " + code);
  await Promise.all([
    (async () => { await P[1].go("/mahjong/"); await wait(() => S[1].at === "lobby", "乙到大廳", 30000); await sleep(200); const r = await P[1].eval(`(() => { const r = document.getElementById("lcIn").getBoundingClientRect(); return {x:r.left + r.width / 2, y:r.top + r.height / 2}; })()`); await P[1].hit(r.x, r.y); await sleep(120); await P[1].type(code.toLowerCase()); await P[1].press("進去", "#lobby"); })(),
    ...[2, 3].map((i) => P[i].go(`/mahjong/?room=${code}`)),
  ]);
  await wait(() => [1, 2, 3].every((i) => S[i].at === "room"), "三個人都坐下", 40000); ok(true, "乙輸入房號、丙丁點連結，都坐下了");
  await wait(() => T?.seats.every((s: Any) => s.kind === "human"), "四個位子都是人", 8000); const full = Date.now(), names = async (i: number) => await P[i].eval<string[]>(`[...document.querySelectorAll("#room .rm-p b")].map(b => b.textContent)`);
  for (const i of ALL) { let L: string[] = []; for (const t = Date.now(); Date.now() - t < 14000 && (L = await names(i)).length < 4; await sleep(80)); must(L.length === 4, `${P[i].name} 的房間裡只看到 ${L}`); }
  log(`坐滿之後 ${Date.now() - full} 毫秒，每個人的房間裡都看到四個人`);
  if (ROUNDS > 1) { await P[0].press("設定", "#room"); await P[0].press(ROUNDS === 2 ? "兩圈" : "一將", "#rmEdit"); await P[0].press("完成", "#rmEdit"); await wait(() => T.cfg.rounds === ROUNDS, "規則改好", 8000); }
  if (DROP || DELAY) for (const p of P) await p.fault({ drop: DROP, delay: DELAY });
  const start = async () => { for (let k = 0; k < 6; k++) { await P[0].press("開始", "#room", 9000); for (const t = Date.now(); Date.now() - t < 9000 && T.phase === "lobby"; await sleep(50)); if (T.phase !== "lobby") return; } throw new Stuck("按了「開始」沒有開始"); };
  await start(); const began = moved; await wait(() => ALL.every((i) => S[i].at === "table" && S[i].n > 0), "四個人都到牌桌", 20000); ok(Date.now() - began < 4000 || DROP || DELAY, `開打：按了「開始」${Date.now() - began} 毫秒，四個人都拿到牌${Date.now() - began < 4000 ? "" : "（有人漏了那一則推播，等到十秒一次的心跳才補上）"}`);
  work.push(...ALL.map((i) => play(i).catch(async (e) => { if (!stop) { ok(false, `${P[i].name}：${e}`); await dump("他那一條停了"); crash = e; } })));
  const act = FAULTS === 2 ? chaos() : FAULTS ? director() : Promise.resolve(); let acting = true; act.then(() => { acting = false; }, (e) => { crash = e; });
  const over = () => T.phase === "over" || HANDS && T.hands >= HANDS && (!acting || FAULTS === 2);
  await wait(() => { if (crash) throw crash; return over(); }, "打完", 3_600_000); if (HANDS && FAULTS === 2) stop = true; await act;
  if (HANDS && T.phase !== "over" && !stop) await wait(() => T.hands > HANDS || (hands.get(`${T.match}-${T.hand}`) ?? []).filter(Boolean).length === ALL.filter((i) => !bye[i]).length, "每個人都看到這一局的結算", 15000);
  if (FAULTS === 1) for (const x of ["乙重新整理", "丙斷推播 20 秒", "丁斷網 15 秒", "乙離線到電腦代打", "丙離開"]) must(told.includes(x), `沒演到：${x}（ROUNDS 或 SPEED 太小、這一場太快打完）`);
  const live = ALL.filter((i) => !bye[i]);
  if (T.phase === "over") {
    await wait(() => { if (crash) throw crash; return live.every((i) => final[i]); }, "每個人都看到總結算", 40000);
    const sum = T.scores.reduce((a: number, b: number) => a + b, 0); ok(sum === 0, `${T.hands} 局打完，四家輸贏加起來 ${sum}：${T.scores}`);
    for (const i of live) { must(S[i].sc?.join() === T.scores.join(), `${P[i].name} 的分數 ${S[i].sc} 跟伺服器 ${T.scores} 不一樣`); const s = (n: number) => (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(n).toLocaleString("en-US"), want = T.scores.map(s).sort().join(" "), got = final[i]!.map((x) => x.split(" ").pop()!).sort().join(" "); must(want === got, `${P[i].name} 的總結算寫 ${got}，應該是 ${want}`); }
    log("  " + live.map((i) => `${P[i].name}看到 ${final[i]!.join("、")}`).join(" ／ "));
    // 再打一場：回到房間，離開的人從連結回來，再開打
    hold = true; for (const i of live) { await P[i].press("再打一場", "#res", 12000); } await wait(() => live.every((i) => S[i].at === "room") && T.phase === "lobby", "再打一場，回到房間", 30000); ok(true, "再打一場：都回到房間");
    for (const i of ALL.filter((x) => bye[x])) { await P[i].go(`/mahjong/?room=${code}`); await wait(() => S[i].at === "room", P[i].name + " 從連結回來", 25000); bye[i] = false; }
    await wait(() => T.seats.filter((s: Any) => s.kind === "human").length === 4, "四個位子又都是人", 12000); if (DROP || DELAY) for (const p of P) await p.fault({ drop: DROP, delay: DELAY });
    sent.fill(-1); final.fill(null); const a0 = acted.slice(); await sleep(300);
    const host = ALL.find((i) => T.host_pid === S[i].pid)!; if (host === 0) await start(); else { await P[host].press("開始", "#room", 9000); await wait(() => T.phase === "play", "第二場開始", 9000); } hold = false;
    await wait(() => { if (crash) throw crash; return ALL.every((i) => acted[i] >= a0[i] + 2) || T.phase === "over"; }, "第二場每個人都打得出去", 120000); ok(true, "第二場開打，四個人都打得出去");
  }
} catch (e) { ok(false, (e as Error).message ?? String(e)); if (!(e instanceof Stuck)) console.error(e); await dump("停在這裡"); }
/* ---- 收尾：對帳 ---- */
stop = true; await Promise.race([Promise.all(work), sleep(5000)]);
let same = 0; for (const [k, L] of hands) { const v = L.filter(Boolean).map((x) => x!.join()); if (new Set(v).size > 1) must(false, `第 ${k} 局結束，四個人看到的分數不一樣：${v.join(" ／ ")}`); else if (v.length > 1) same++; }
const q = (L: number[], f: number) => L.length ? L.slice().sort((a, b) => a - b)[Math.min(L.length - 1, Math.floor(L.length * f))] : 0;
log(`打牌 ${tosses} 手、吃碰胡過 ${claims} 次（${acted}）；畫面跟現況對過 ${auditOk} 次；${same} 局結算四家分數一致`);
log(`按下去到伺服器往前走：中位 ${q(reply, .5)}、最慢 ${q(reply, 1)} 毫秒；別人演完那一步：中位 ${q(lag, .5)}、95% ${q(lag, .95)}、最慢 ${q(lag, 1)} 毫秒；整桌最久 ${gap} 毫秒沒有動（${gapAt}）`);
for (const x of slows.slice(0, 12)) log("  " + x);
if (FAULTS === 2) log(`出狀況 ${JSON.stringify(chaosDid)}；恢復後跟上：中位 ${q(back, .5)}、最慢 ${q(back, 1)} 毫秒`);
must(!slid.length, `輪到他打的時候牌還在滑，看準了點下去會點到隔壁：${slid.length} 次，${slid.slice(0, 3).join("；")}`);
if (again) log(`沒送成、牌拿回手上再打一次：${again} 手`);
log(`整桌重擺 ${S.map((s) => s.redo)}；伺服器 ${net ? JSON.stringify({ calls: net.stat.calls, pushes: net.stat.pushes, slow: net.stat.slow, by: net.stat.by }) : "（外面那台）"}`);
const said = P.map((p) => p.news()), warn = said.flatMap((L, i) => L.filter((l) => l.startsWith("warning")).map((l) => P[i].name + " " + l)), err = said.flatMap((L, i) => L.filter((l) => /^(例外|error|載不到)/.test(l)).map((l) => P[i].name + " " + l));
const redo = S.reduce((a, s) => a + s.redo, 0);
// 沒人出狀況的時候一次都不該重擺：重擺會救回來，但看的人會看到整桌跳一下。張數對不起來的那種 online.js 不會印警告，所以看次數
if (!FAULTS && !DROP) must(!redo && !warn.length, `沒有人出狀況，畫面卻自己重擺了 ${redo} 次：${warn.slice(0, 3).join(" ｜ ").slice(0, 600)}`); else if (warn.length) log(`重擺的理由：${[...new Set(warn)].slice(0, 5).join(" ｜ ").slice(0, 600)}`);
ok(!err.length, "主控台零錯誤" + (err.length ? "：" + [...new Set(err)].slice(0, 6).join(" ｜ ").slice(0, 1200) : "")); if (net) must(!net.stat.bad.length, "伺服器出錯：" + net.stat.bad.slice(0, 4).join(" ｜ "));
await Promise.all(P.map((p) => p.close())); await net?.stop(); log(asleep ? "－ 螢幕睡著了，不算" : bad ? `✗ ${bad} 條沒過` : "✓ 全過"); Deno.exit(asleep ? 2 : bad ? 1 : 0);
