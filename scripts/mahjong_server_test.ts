// 台灣麻將連線伺服器的測試：deno run -A scripts/mahjong_server_test.ts
//   ONLY=3,5 只跑那幾段；SEED=N 照同一串亂數跑
//
// 本體、migrations 0010、真的 Postgres（PGlite）；只換 supabase-js 與驗簽（見 _mjserver.ts）。
// 每個玩家只拿伺服器給他的那一份來決定怎麼打（跟網頁一樣用 veil.js 補牌），不偷看整副牌。
// 抓不到的：PostgREST 與 realtime 本身、真的並行鎖等待（PGlite 一次跑一句，請求之間照樣交錯）、網頁怎麼演。
import { type Any, clock, freshDb, loadMahjong, PG, rows, user } from "./_mjserver.ts";
import * as E from "../docs/mahjong/engine.js";
import { fill } from "../docs/mahjong/veil.js";

const ONLY = Deno.env.get("ONLY")?.split(","), part = (n: number) => !ONLY || ONLY.includes(String(n));
const SEED = Number(Deno.env.get("SEED") ?? (performance.timeOrigin % 100000 | 0)), rnd = (E as Any).rng(SEED);
const bad = new Map<string, number>(); let checks = 0;
const ok = (c: unknown, m: string) => { checks++; if (!c) bad.set(m, (bad.get(m) ?? 0) + 1); };
PG.jitter = () => rnd() * 2;
const t0 = performance.now();

const sync = await new Deno.Command("python3", { args: ["scripts/mahjong_sync.py", "--check"], cwd: new URL("../", import.meta.url), stderr: "piped" }).output();
ok(sync.success, new TextDecoder().decode(sync.stderr).trim());

/* TAMPER='原文=>改成' 把伺服器弄壞一處，看這支會不會紅 */
const tam = Deno.env.get("TAMPER")?.split("=>") as [string, string] | undefined;
/* 每一步多演 0.37 毫秒：時刻寫進 bigint 欄位，只要有一個小數就整包寫不進去、整桌停住（12-26 四個瀏覽器第一次對打就撞到） */
const SRV = await loadMahjong([["wait += V.span(e, !!e.bot);", "wait += V.span(e, !!e.bot) + 0.37;"], ...(tam ? [tam] : [])]); await freshDb();
type Res = { status: number; body: Any };
async function hit(uid: string, body: Any): Promise<Res> {
  const r = await SRV(new Request("http://test/mahjong", { method: "POST", headers: uid ? { Authorization: "Bearer " + uid } : {}, body: JSON.stringify(body) })); return { status: r.status, body: await r.json() };
}
const room = async (c: string) => (await rows(`select to_jsonb(r) j from public.mj_rooms r where code=$1`, [c]))[0]?.j;
const secret = async (c: string) => (await rows(`select s from public.mj_secret where code=$1`, [c]))[0]?.s;
const mine = async (c: string) => await rows(`select * from public.mj_hands where code=$1 order by seat`, [c]);
const seen = (c: string, uid: string, ago: number) => rows(`update public.mj_rooms set seen = seen || jsonb_build_object((select pid::text from public.players where user_id=$2), $3::bigint) where code=$1`, [c, uid, Date.now() - ago]);
async function table(n: number, cfg: Any = {}): Promise<{ code: string; U: string[] }> {
  const U = []; for (let i = 0; i < n; i++) U.push(await user());
  const code = (await hit(U[0], { action: "create", name: "甲", cfg })).body.room.code;
  for (let i = 1; i < n; i++) await hit(U[i], { action: "join", code, name: "乙丙丁"[i - 1] });
  return { code, U };
}

/* 帳：144 張一張不多一張不少；每個人那一份跟真相對得上、沒有不該看到的牌；事件編號連得起來 */
const nums = (o: Any, out: number[] = [], key = ""): number[] => {
  if (Array.isArray(o)) { for (const x of o) typeof x === "number" ? /^(tiles|got|hand|river|flowers|melds)$/.test(key) && x >= 0 && out.push(x) : nums(x, out, key); return out; }
  if (o && typeof o === "object") for (const k in o) typeof o[k] === "number" ? /^(id|got|drew)$/.test(k) && o[k] >= 0 && out.push(o[k]) : nums(o[k], out, k);
  return out;
};
async function ledger(code: string) {
  const R = await room(code), X = await secret(code); if (R.phase === "lobby") return; const G = X.g;
  const all = [...G.wall.slice(G.head, G.tail), ...G.p.flatMap((P: Any) => [...P.hand, ...P.flowers, ...P.river, ...P.melds.flatMap((m: Any) => m.tiles)])];
  // 別人打的牌被胡走：還在他的海底；搶槓那張在槓裡。所以永遠是 144
  ok(all.length === 144 && new Set(all).size === 144, "整副牌不是 144 張"); ok(X.m.seed === null, "連線的那一場留著洗牌種子"); ok(X.m.scores.reduce((a: number, b: number) => a + b, 0) === 0, "輸贏加起來不是零");
  const H = await mine(code), human = R.seats.map((s: Any, i: number) => s.kind === "human" ? i : -1).filter((i: number) => i >= 0); ok(H.map((h) => h.seat).join() === human.join(), "座位與每個人那一份對不上");
  for (const h of H) {
    ok(h.rev === R.rev && h.n === X.n, "每個人那一份跟房間不是同一刻"); ok(h.pid === R.seats[h.seat].pid, "那一份給錯人");
    const see = new Set([...G.p[h.seat].hand, ...G.p.flatMap((P: Any, s: number) => [...P.flowers, ...P.river, ...P.melds.flatMap((m: Any) => m.t !== "ankong" || s === h.seat ? m.tiles : [])])]); if (G.claims) see.add(G.claims.id);
    if (G.phase === "over") for (const w of G.result.wins) { G.p[w.seat].hand.forEach((x: number) => see.add(x)); G.p[w.seat].melds.forEach((m: Any) => m.tiles.forEach((x: number) => see.add(x))); }
    ok(nums(h.view).every((x) => see.has(x)), "現況裡有不該看到的牌"); const text = JSON.stringify([h.view, h.ev]); ok(!/"ask"|"seed"|"wall":\[/.test(text), "那一份裡有 ask、種子或牌牆");
    // 這一局的事件（上一局的留在清單前面，牌重洗過了，不能拿這一局的真相比）
    const k = h.ev.map((e: Any) => e.e).lastIndexOf("wall"); if (k >= 0) ok(nums(h.ev.slice(k)).every((x) => see.has(x)), "事件裡有不該看到的牌"); ok(h.ev.length <= 48, "事件清單沒有收");
    const w = G.phase === "claim" && E.waiting(G).includes(h.seat); ok((h.until !== null) === w, "倒數跟是不是在等他對不上");
  }
}
/** 照自己那一份決定怎麼打 */
const think = (me: Any) => { const G = fill(me.view, rnd) as Any; return (E as Any).think(G, 0); };
const acts = (me: Any) => !!me && !!(E as Any).options(me.view.G, 0);

/* 一、房間：開、進、改規則、加電腦、移人、滿桌、開始之後鎖住 */
if (part(1)) {
  const { code, U } = await table(3, { rounds: 2, base: 300, unit: 100 }), x = await user(), y = await user(); let R = await room(code);
  ok(/^[A-Z2-9]{4}$/.test(code) && R.seats.length === 4 && R.seats.map((s: Any) => s.kind).join() === "human,human,human,open", "開房、進房的座位不對"); ok(R.cfg.rounds === 2 && R.cfg.base === 300 && R.cfg.unit === 100, "開房的規則沒帶進去");
  ok((await hit(U[1], { action: "join", code })).body.idle && (await room(code)).rev === R.rev, "重複進房動到了房間"); ok((await hit(U[1], { action: "cfg", code, cfg: {} })).status === 403, "不是房主也改得了規則");
  await hit(U[0], { action: "cfg", code, cfg: { rounds: 99, base: 7, unit: 7, evil: 1 } }); R = await room(code); ok(JSON.stringify(R.cfg) === JSON.stringify({ base: 100, rounds: 1, unit: 20 }) || (R.cfg.rounds === 1 && R.cfg.base === 100 && Object.keys(R.cfg).length === 3), "亂送的規則收進去了");
  ok((await hit(U[1], { action: "addai", code, seat: 3 })).status === 403, "不是房主也加得了電腦"); ok((await hit(U[0], { action: "addai", code, seat: 1 })).status === 409, "電腦坐到人的位子上"); ok((await hit(U[0], { action: "addai", code, seat: 3 })).status === 200, "房主加不了電腦");
  ok((await hit(x, { action: "join", code })).status === 200 && (await room(code)).seats[3].kind === "human", "朋友進來，電腦沒有讓座"); ok((await hit(y, { action: "join", code })).status === 409, "滿桌還進得來");
  ok((await hit(U[0], { action: "unseat", code, seat: 0 })).status === 409 && (await hit(U[0], { action: "unseat", code, seat: 3 })).status === 200 && (await room(code)).seats[3].kind === "open", "移除座位不對");
  ok((await hit(U[1], { action: "start", code })).status === 403, "不是房主也能開始"); ok((await hit(U[0], { action: "act", code, n: 0, a: { t: "pass" } })).status === 409, "還沒開始就能打牌");
  const s = await hit(U[0], { action: "start", code, name: "甲" }); R = await room(code); ok(s.status === 200 && R.phase === "play" && R.seats[3].kind === "ai" && R.seats[3].auto, "開始時空位沒有補電腦"); ok(s.body.me && s.body.me.rev === R.rev && s.body.me.view.G.p[0].hand.length >= 16, "開始之後沒拿到自己的牌"); await ledger(code);
  ok((await hit(x, { action: "join", code })).status === 409 && (await hit(U[0], { action: "cfg", code, cfg: {} })).status === 409, "開打之後還進得來、改得了規則"); ok((await hit(x, { action: "state", code })).body.me === null, "不在桌上的人拿到了牌");
  await rows(`insert into public.rooms (code, cfg) values ('ELEV', '{}')`); const e = await hit(x, { action: "join", code: "ELEV" }); ok(e.status === 404 && /11 的房號/.test(e.body.error), "打成 11 的房號沒有講清楚"); ok((await hit(x, { action: "join", code: "ZZZZ" })).status === 404, "不存在的房號");
}

/* 二、權限：用瀏覽器的身分直接問資料庫 */
if (part(2)) {
  const { code, U } = await table(3); await hit(U[0], { action: "start", code }); await hit(U[0], { action: "say", code, text: "到了" }); const out = await user();
  const as = async (role: string, uid: string, sql: string) => { try { return await PG.db!.transaction(async (tx: Any) => { await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid]); await tx.exec(`set local role ${role}`); return (await tx.query(sql)).rows as Any[]; }); } catch (e) { return String((e as Error).message); } };
  for (let i = 0; i < 3; i++) { const r = await as("authenticated", U[i], `select seat from public.mj_hands where code='${code}'`) as Any[]; ok(Array.isArray(r) && r.length === 1 && r[0].seat === i, "自己那一份讀不到，或讀得到別人的"); }
  ok((await as("authenticated", out, `select * from public.mj_hands`) as Any[]).length === 0, "外人讀得到手牌"); ok((await as("authenticated", out, `select code from public.mj_rooms where code='${code}'`) as Any[]).length === 1, "登入的人讀不到房間");
  for (const role of ["anon", "authenticated"]) {
    ok(typeof await as(role, U[0], `select * from public.mj_secret`) === "string", role + " 讀得到整副牌");
    for (const f of [`mj_load('${code}')`, `mj_commit('${code}',1,'{}',null,0,null,null)`, `mj_seen('${code}','x',0)`, `mj_say('${code}','x','x','x',1)`, `mj_since('${code}',0,9)`]) ok(typeof await as(role, U[0], `select public.${f}`) === "string", role + " 叫得動 " + f.split("(")[0]);
    for (const t of ["mj_rooms", "mj_hands", "mj_chat", "mj_results"]) ok(typeof await as(role, U[0], `delete from public.${t}`) === "string", role + " 刪得掉 " + t);
  }
  ok(typeof await as("anon", U[0], `select * from public.mj_rooms`) === "string" && typeof await as("anon", U[0], `select * from public.mj_hands`) === "string", "沒登入也讀得到");
  ok((await as("authenticated", U[2], `select body from public.mj_chat where code='${code}'`) as Any[]).length === 1 && (await as("authenticated", out, `select body from public.mj_chat`) as Any[]).length === 0, "聊天的讀取規則不對");
  ok((await hit("", { action: "state", code })).status === 401, "沒登入也叫得動"); const pub = await rows(`select tablename t from pg_publication_tables where pubname='supabase_realtime'`), T = pub.map((x) => x.t); ok(["mj_rooms", "mj_hands", "mj_chat", "rooms", "chat"].every((t) => T.includes(t)) && !T.includes("mj_secret"), "推播的表不對");
  const col = JSON.stringify(await room(code)); ok(!/hand"|wall|user_id|@/.test(col), "公開的房間列裡有牌或帳號");
}

/* 三、四個真人整場打：該動的人全部同時按、重送、兩台同時敲；每一步對帳 */
async function play(code: string, U: string[], o: { until?: (R: Any) => boolean; max?: number } = {}) {
  let last = -1, steps = 0;
  for (;; steps++) {
    if (steps > (o.max ?? 4000)) throw new Error("打不完"); const R = await room(code); if (R.phase === "over" || o.until?.(R)) return steps; await ledger(code);
    const H = new Map((await mine(code)).map((h) => [h.user_id, h])), jobs: Promise<Res>[] = []; let sent = 0;
    for (const u of U) { const me = H.get(u) as Any; if (!me) continue; ok(me.n >= last - 60, "事件編號倒退");
      if (acts(me)) { const b = { action: "act", code, n: me.n, a: think(me) }; sent++; jobs.push(hit(u, b).then((r) => { ok(r.status === 200 || /往前走了/.test(r.body.error), "照自己那份打卻被打回：" + r.body.error); ok(r.body.me && r.body.room, "回應沒帶真相"); return r; })); if (rnd() < .15) jobs.push(hit(u, b)); }
      else if (me.view.G.phase === "over") { sent++; jobs.push(hit(u, { action: "ready", code, hand: me.view.G.hand })); } last = Math.max(last, me.n); }
    if (!sent || rnd() < .2) { clock.skew += 1500; for (const u of U) await seen(code, u, 0); jobs.push(hit(U[0], { action: "tick", code }), hit(U[U.length - 1], { action: "tick", code })); }
    await Promise.all(jobs);
  }
}
if (part(3)) {
  const { code, U } = await table(4); await hit(U[0], { action: "start", code }); await play(code, U); await ledger(code); const X = await secret(code), R = await room(code);
  ok(X.m.over && X.m.log.length >= 4 && R.phase === "over", "一圈沒有打完"); const S = await rows(`select * from public.mj_results where code=$1`, [code]); ok(S.length === 4 && S.reduce((a, s) => a + s.score, 0) === 0 && S.every((s) => s.hands === X.m.log.length && s.opponents.length === 3) && S.reduce((a, s) => a + s.wins, 0) === X.m.log.filter((l: Any) => l.win >= 0).length, "戰績不對");
  ok((await mine(code)).every((h) => h.view.M.over), "打完了，畫面那一份沒說打完");
  // 再開一場
  const a = await Promise.all(U.map((u) => hit(u, { action: "again", code }))); const r2 = await room(code); ok(a.every((r) => r.status === 200) && r2.phase === "lobby" && r2.match === 2 && (await mine(code)).length === 0 && r2.seats.every((s: Any) => s.kind === "human"), "再開一場不對"); await hit(U[0], { action: "start", code }); ok((await secret(code)).m.log.length === 0 && (await room(code)).phase === "play", "第二場沒有從頭開始"); await ledger(code);
}
/* 四、一個人對三台電腦：打一整場，電腦的動作一次給一串 */
if (part(4)) {
  const { code, U } = await table(1); await hit(U[0], { action: "start", code }); const n = await play(code, U); ok((await rows(`select 1 from public.mj_results where code=$1`, [code])).length === 0, "一個人打也記了戰績"); const X = await secret(code); if (Deno.env.get("SHOW")) console.log("每局幾步", n / X.m.log.length); ok(n / X.m.log.length < 32, "電腦的動作沒有一次給一串，網頁要一直敲：每局 " + (n / X.m.log.length | 0) + " 步");
}

/* 五、時間：吃碰 10 秒、能胡 30 秒、輪到自己不限時、結算 25 秒 */
/** 直接把牌局換成擺好的樣子（整副牌還是 144 張），再讓伺服器接著走 */
async function rig(code: string, f: (X: Any, G: Any) => void) { const X = await secret(code), G = X.g; f(X, G); await rows(`update public.mj_secret set s=$2 where code=$1`, [code, JSON.stringify(X)]); }
/** 重擺一局：座位 0 是莊家、輪到他打；每個人手上最前面幾張指定種類，其餘隨便。144 張重新分，不管上一局打到哪 */
async function setup(U: string[], code: string, hands: Record<number, number[]>) {
  await rig(code, (X, G) => {
    const deck = Array.from({ length: 144 }, (_, i) => i), take = (k: number) => { const i = deck.findIndex((x) => E.kindOf(x) === k); if (i < 0) throw new Error("沒有這種牌了 " + k); return deck.splice(i, 1)[0]; };
    const H = [0, 1, 2, 3].map((s) => (hands[s] ?? []).map(take)), fl = deck.splice(deck.findIndex((x) => x >= 136)); for (let i = deck.length - 1; i > 0; i--) { const j = rnd() * (i + 1) | 0; [deck[i], deck[j]] = [deck[j], deck[i]]; }
    H.forEach((h, s) => h.push(...deck.splice(0, (s ? 16 : 17) - h.length))); X.m.dealer = G.dealer = 0; X.m.first = 0;
    Object.assign(G, { turn: 0, phase: "discard", claims: null, result: null, last: null, replacing: false, turns: 9, calls: 0, head: 0, tail: deck.length + 8, wall: [...deck, ...fl, ...H.flat()], p: H.map((hand, s) => ({ hand, melds: [], flowers: [], river: [], pass: [], drew: s ? null : hand[16] })) });
    X.ev = []; X.due = Date.now();
  });
  for (const u of U) await seen(code, u, 0);
}
// 聽牌的手：123 456 789 萬、123 456 筒、差一對（單吊紅中）
const TING = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 31], PAIR = [31, 31, 27, 27, 28, 28, 20, 20, 24, 24, 9, 12, 15, 17, 18, 22];
if (part(5)) {
  const { code, U } = await table(4), fire = async (h: Record<number, number[]>) => { await setup(U, code, { 0: [31], ...h }); const X = await secret(code), id = X.g.p[0].hand[0]; ok(E.kindOf(id) === 31, "劇本沒擺好"); const r = await hit(U[0], { action: "act", code, n: X.n, a: { t: "discard", id } }); ok(r.status === 200, "擺好的牌打不出去：" + r.body.error); return r; };
  const who = async () => { const X = await secret(code); return X.g.phase === "claim" ? E.waiting(X.g).join() : X.g.phase + X.g.turn; }, live = async () => { for (const u of U) await seen(code, u, 0); }, ago = async (ms: number) => { const X = await secret(code); clock.skew += X.due + ms - Date.now(); await live(); };
  await hit(U[0], { action: "start", code });
  await fire({ 2: PAIR }); await ledger(code); ok(await who() === "2", "能碰的人沒有被問"); ok((await hit(U[1], { action: "state", code })).body.me.until === null, "別人看得到有人在等"); await ago(9000); await hit(U[1], { action: "tick", code }); ok(await who() === "2", "能碰的人不到 10 秒就被算過"); await ago(11500); await hit(U[3], { action: "tick", code }); ok(await who() === "discard1", "10 秒沒按沒有算過");
  await fire({ 2: TING }); await ago(25000); await hit(U[1], { action: "tick", code }); ok(await who() === "2", "能胡的人 25 秒就被算過"); await ago(31500); await hit(U[1], { action: "tick", code }); const X = await secret(code); ok(X.g.phase === "discard" && X.g.p[2].pass.includes(31), "能胡的 30 秒沒按沒有算過（或沒記過水）");
  // 三家同時搶：能碰的先按，等能胡的；能胡的過了，碰才成立
  await fire({ 1: [29, 30], 2: PAIR, 3: TING }); let S = await secret(code); ok(E.waiting(S.g).join() === "2,3", "兩家都該被問：" + E.waiting(S.g)); let r = await hit(U[2], { action: "act", code, n: S.n, a: { t: "pong" } }); ok(r.status === 200 && await who() === "3", "碰沒有等能胡的那家"); ok(r.body.me.until === null && !acts(r.body.me), "按過了還能再按"); await ledger(code); r = await hit(U[3], { action: "act", code, n: S.n, a: { t: "win" } }); S = await secret(code); ok(S.g.phase === "over" && S.g.result.wins[0].seat === 3 && S.g.result.wins[0].from === 0, "胡沒有贏過碰"); await ledger(code);
  // 結算：線上的人都按了才開；有人不按，25 秒後自動開
  const h = S.g.hand; await Promise.all([hit(U[0], { action: "ready", code, hand: h }), hit(U[1], { action: "ready", code, hand: h }), hit(U[1], { action: "ready", code, hand: h })]); ok((await secret(code)).g.hand === h && (await room(code)).ready.length === 2, "還有人沒按就開下一局"); await ago(20000); await hit(U[0], { action: "tick", code }); ok((await secret(code)).g.hand === h, "不到 25 秒就自動開"); await ago(25500); await Promise.all([hit(U[0], { action: "tick", code }), hit(U[1], { action: "tick", code }), hit(U[2], { action: "ready", code, hand: h })]); S = await secret(code); ok(S.g.hand === h + 1 && (await room(code)).ready.length === 0, "結算沒有自動開下一局，或開了兩局"); await ledger(code); ok((await hit(U[3], { action: "ready", code, hand: h })).body.idle, "上一局的「下一局」晚到，算到這一局頭上");
  // 連著兩張都能碰：第二次的時間要重算
  await setup(U, code, { 0: [31, 27], 1: [27, 0, 1, 2], 2: PAIR }); S = await secret(code); await hit(U[0], { action: "act", code, n: S.n, a: { t: "discard", id: S.g.p[0].hand[0] } }); await ago(9500); S = await secret(code); await hit(U[2], { action: "act", code, n: S.n, a: { t: "pass" } }); S = await secret(code); const east = S.g.p[1].hand.find((x: number) => E.kindOf(x) === 27); await hit(U[1], { action: "act", code, n: S.n, a: { t: "discard", id: east } }); const h2 = (await mine(code)).find((x) => x.seat === 2); ok(h2.until !== null && h2.until - Date.now() > 9000, "第二次能碰，倒數沿用了第一次的");
  // 同一件事，但中間那家是電腦：過、電腦摸打、又問同一個人，全在同一步裡（上一版就是死在這裡）
  { const keep = S; void keep; await setup(U, code, { 0: [31], 1: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15, 15], 2: PAIR }); await rig(code, (_x, G) => { const i = G.wall.findIndex((x: number) => E.kindOf(x) === 27); [G.wall[0], G.wall[i]] = [G.wall[i], G.wall[0]]; }); let Y = await secret(code); await hit(U[0], { action: "act", code, n: Y.n, a: { t: "discard", id: Y.g.p[0].hand[0] } }); await ago(9500); await seen(code, U[1], 40000); Y = await secret(code); await hit(U[2], { action: "act", code, n: Y.n, a: { t: "pass" } }); const h3 = (await mine(code)).find((x) => x.seat === 2); ok(h3.until !== null && h3.view.G.claims.opt[0] && E.kindOf(h3.view.G.claims.id) === 27, "劇本沒擺好：電腦沒有打出東風"); ok(h3.until - Date.now() > 9000, "電腦接著打出來又能碰，倒數沿用了第一次的"); await live(); S = await secret(code); }
  // 舊的那一手：牌桌往前走了就不算
  S = await secret(code); ok((await hit(U[2], { action: "act", code, n: S.n - 1, a: { t: "pass" } })).status === 409 && await who() === "2", "晚到的「過」套到這一次"); for (const a of [null, {}, { t: "chi" }, { t: "chi", pair: [1] }, { t: "discard", id: "x" }, { t: "kong", k: 99 }, { t: "win" }]) ok((await hit(U[2], { action: "act", code, n: S.n, a })).status === 409, "亂送的動作沒有擋：" + JSON.stringify(a)); await ledger(code);
  // 輪到自己：在線上就一直等
  await hit(U[2], { action: "act", code, n: S.n, a: { t: "pass" } }); S = await secret(code); const turn = S.g.turn; clock.skew += 600_000; await live(); await hit(U[(turn + 1) % 4], { action: "tick", code }); ok((await secret(code)).g.turn === turn && (await secret(code)).n === S.n, "輪到真人打牌卻被限時");
}

/* 六、斷線、回來、離開、房主交棒 */
if (part(6)) {
  const { code, U } = await table(3); await hit(U[0], { action: "start", code }); await setup(U, code, {}); let S = await secret(code); const T = async () => { for (const u of U.slice(1)) await seen(code, u, 0); };
  await seen(code, U[0], 29000); await T(); await hit(U[1], { action: "tick", code }); ok((await secret(code)).n === S.n, "斷線不到 30 秒就被代打"); await seen(code, U[0], 31000); await Promise.all([hit(U[1], { action: "tick", code }), hit(U[2], { action: "tick", code }), hit(U[1], { action: "tick", code })]); let X = await secret(code); ok(X.n > S.n && X.g.p[0].river.length + X.g.calls >= 1, "斷線的人沒有電腦代打"); await ledger(code);
  const b = await hit(U[0], { action: "state", code }); ok(b.body.me && b.body.me.seat === 0 && (await room(code)).seats[0].kind === "human", "回來拿不回位子"); ok((await hit(U[0], { action: "join", code })).body.me.view, "重新整理回不來");
  // 房主在自己的回合離開：電腦馬上接手，房主交給下一個
  for (let i = 0; i < 80; i++) { X = await secret(code); if (X.g.phase === "discard" && X.g.turn === 0) break; if (X.g.phase === "over") { await setup(U, code, {}); break; } for (const h of await mine(code)) if (acts(h)) await hit(h.user_id, { action: "act", code, n: h.n, a: h.view.G.phase === "claim" ? { t: "pass" } : { t: "discard", id: h.view.G.p[0].hand[0] } }); clock.skew += 3000; for (const u of U) await seen(code, u, 0); await hit(U[1], { action: "tick", code }); }
  S = await secret(code); const was = await room(code), l = await hit(U[0], { action: "leave", code }); const R = await room(code); X = await secret(code); ok(l.status === 200 && l.body.me === null && R.seats[0].kind === "ai" && R.seats[0].auto && !R.seats.some((s: Any) => s.pid === was.host_pid), "離開之後位子沒有交給電腦"); ok(R.host_pid && R.host_pid === R.seats[1].pid, "房主沒有交棒"); ok(X.n > S.n, "剛好輪到他，電腦沒有馬上接手"); await ledger(code); ok((await hit(U[0], { action: "join", code })).status === 409, "離開的人又坐回來"); ok((await hit(U[0], { action: "act", code, n: X.n, a: { t: "pass" } })).status === 403, "離開的人還打得了牌");
  ok(new Set(R.seats.map((s: Any) => s.name)).size === 4, "兩個電腦同名"); await play(code, U.slice(1)); await hit(U[1], { action: "again", code }); const L = await room(code); ok(L.seats.map((s: Any) => s.kind).join() === "open,human,human,open", "再開一場，補位的電腦沒有讓座：" + L.seats.map((s: Any) => s.kind)); await hit(U[1], { action: "leave", code }); await hit(U[2], { action: "leave", code }); const Z = await room(code); ok(Z.host_pid === null && Z.seats.every((s: Any) => s.kind === "open"), "人走光了位子沒清空"); ok((await hit(U[0], { action: "join", code })).status === 200 && (await room(code)).host_pid === (await room(code)).seats[0].pid, "空房間再有人進來，沒有人是房主");
}

/* 九、房間那一列看不出是誰按的「過」；名字切在表情符號中間照樣開得了桌 */
if (part(9)) {
  ok((await hit(await user(), { action: "create", name: "陳大文先生的名字九😀" })).status === 200, "名字第十格是半個表情就開不了桌");
  let n = 0; for (let g = 0; g < 6 && n < 12; g++) {
    const { code, U } = await table(4); await hit(U[0], { action: "start", code });
    for (let k = 0; k < 400 && n < 12; k++) {
      const S = await secret(code); if (S.g.phase === "over") break; for (const u of U) await seen(code, u, 5000);
      const H = await mine(code), me = H.find((h) => acts(h)); if (!me) { await hit(U[0], { action: "tick", code }); continue; }
      const pass = S.g.phase === "claim", was = (await room(code)).seen; const r = await hit(me.user_id, { action: "act", code, n: me.n, a: pass ? { t: "pass" } : think(me) });
      if (pass && r.status === 200) { n++; ok(JSON.stringify((await room(code)).seen) === JSON.stringify(was), "看報到時間就知道是誰按了過"); }
      clock.skew += 3000;
    }
  }
  ok(n >= 12, "沒遇到幾次可以過的：" + n);
}

/* 七、聊天：坐著的人才能講、太快不收、補漏掉的 */
if (part(7)) {
  const { code, U } = await table(2), out = await user(), rev = (await room(code)).rev; ok((await hit(out, { action: "say", code, text: "嗨" })).status === 403 && (await hit(out, { action: "chat", code })).status === 403, "外人講得了話"); ok((await hit(U[0], { action: "say", code, text: "  到\n了  " })).body.msg.body === "到 了", "換行沒收掉"); ok((await hit(U[0], { action: "say", code, text: "字".repeat(101) })).status === 400 && (await hit(U[0], { action: "say", code, text: " " })).status === 400, "太長或空的也收");
  for (let i = 0; i < 3; i++) await hit(U[0], { action: "say", code, text: "a" + i }); ok((await hit(U[0], { action: "say", code, text: "b" })).status === 429 && (await hit(U[1], { action: "say", code, text: "我" })).status === 200, "太快的門檻不對"); const c = (await hit(U[1], { action: "chat", code, after: 0 })).body.chat; ok(c.length === 5 && c[0].body === "到 了", "補話不對"); ok((await room(code)).rev === rev, "講話動到了牌局的 rev");
}

/* 八、斷斷續續：幾場都有人斷線、回來，照樣打得完 */
if (part(8)) for (let g = 0; g < 2; g++) {
  const { code, U } = await table(2 + g); await hit(U[0], { action: "start", code }); let k = 0;
  for (; k < 3000; k++) { const R = await room(code); if (R.phase === "over") break; if (k % 5 === 0) await ledger(code); clock.skew += 2600; const on = U.filter((_, i) => (k / 40 + i | 0) % 3 || i === 0 && k % 90 < 60); for (const u of U) await seen(code, u, on.includes(u) ? 0 : 40000); const H = await mine(code);
    await Promise.all([...on.flatMap((u) => { const me = H.find((h) => h.user_id === u); return me && acts(me) ? [hit(u, { action: "act", code, n: me.n, a: think(me) })] : me?.view.G.phase === "over" ? [hit(u, { action: "ready", code, hand: me.view.G.hand })] : []; }), ...(on.length ? [hit(on[0], { action: "tick", code })] : [])]); }
  ok(k < 3000, "有人斷斷續續的那一場打不完"); await ledger(code);
}

if (bad.size) { for (const [m, n] of bad) console.log(`✗ ${m} ×${n}`); console.log("SEED=" + SEED); Deno.exit(1); }
console.log(`✓ 麻將伺服器 ${checks} 項全過（${ONLY ? "第 " + ONLY + " 段，" : ""}${((performance.now() - t0) / 1000).toFixed(1)} 秒，SEED=${SEED}）`);
