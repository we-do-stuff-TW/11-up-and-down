// 台灣麻將 — 牌局伺服器（plan 0011）
//
// 骨架照 ../game/index.ts：一趟請求＝讀一次整桌（mj_load）→ 規則只動記憶體 → 鎖 rev 一次寫回（mj_commit），
// 輸了重讀重來。那一支的註解寫了每一條為什麼，這裡只寫麻將不一樣的地方：
//
// 一、整副牌（mj_secret）誰都讀不到。每個座位拿到的是 veil.js 遮過的那一份，寫在 mj_hands 自己那一列。
// 二、電腦不靠網頁一直敲。一個人打完，電腦接著一路打到「要等真人決定」為止，整串事件一次給，
//     網頁照順序演。tick 只管三件事：吃碰時間到、斷線的人由電腦代打、結算太久沒人按。
// 三、洗牌與骰子用 crypto，沒有種子（engine.js startHand 的註解寫了為什麼）。

import { createClient, SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { verifyLocal } from "../game/auth.ts";
import * as E from "./engine.js";
import * as V from "./veil.js";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

/* ════════════ 房間 ════════════ */
// auto：開打時空著、或有人離開之後由電腦補上的。再開一場時還回去給人坐；房主自己放的電腦不會
type Seat = { kind: "human" | "ai" | "open"; pid: string | null; name: string; av: string | null; auto?: boolean };
type Room = {
  code: string; rev: number; phase: "lobby" | "play" | "over"; host_pid: string | null;
  cfg: { rounds: number; base: number; unit: number }; seats: Seat[]; ready: string[]; match: number; seen: Record<string, number>;
};
// deno-lint-ignore no-explicit-any
type Any = any;
/** 整副牌。m、g＝引擎的一場與一局；ev＝最近的事件（還沒遮）；n＝最後一件的編號；
 *  due＝大家大概什麼時候看完；ask.by＝座位 → 等他吃碰胡等到什麼時候，ask.n＝那是第幾件事之後的那一次 */
type Table = { m: Any; g: Any; ev: Any[]; n: number; due: number; ask: { n: number; by: Record<string, number> } };
type Snap = { R: Room; X: Table | null; touched: boolean };

const AFK_MS = 30_000;
/** 別人打的牌可以吃碰：等 10 秒；可以胡的那次 30 秒（Francis 2026-12-26 定）。GRACE＝網路在路上的時間 */
const ASK_MS = 10_000, ASK_WIN_MS = 30_000, GRACE = 1_200;
/** 結算之後最多等多久就自動開下一局 */
const NEXT_MS = 25_000;
/** 一次最多替電腦走幾步。一步大約 2 毫秒；四家都是電腦時一局要兩百步，不能一趟算完（函式一趟只有 2 秒運算時間） */
const BOT_MAX = 12;
/** 每個人那一份帶最近幾件事。一局開頭最多三十幾件，斷線一下子接回來還補得上；更久就整桌重擺 */
const KEEP = 48;
const BOTS = ["淑芬", "阿財", "志明", "美玲"];
const STAKES = [[50, 20], [100, 20], [300, 100]];
const OPEN = (): Seat => ({ kind: "open", pid: null, name: "", av: null });

function cleanCfg(raw: unknown): Room["cfg"] {
  const c = (raw ?? {}) as Record<string, unknown>;
  const st = STAKES.find(([b, u]) => b === Number(c.base) && u === Number(c.unit)) ?? STAKES[1];
  return { rounds: [1, 2, 4].includes(Number(c.rounds)) ? Number(c.rounds) : 1, base: st[0], unit: st[1] };
}
/** 截短名字。表情符號佔兩格，剛好切在中間的話剩半個字，資料庫不收：那個人每次開桌、進桌都失敗 */
const cut = (s: unknown, n: number) => String(s).slice(0, n).replace(/[\ud800-\udbff]$/, "");
const isLive = (R: Room, pid: string | null) => !!pid && Date.now() - (R.seen[pid] || 0) < AFK_MS;
/** 這個位子現在由電腦打？（電腦、離開的人、斷線超過 30 秒的人） */
const isBot = (R: Room, s: number) => R.seats[s].kind !== "human" || !isLive(R, R.seats[s].pid);
const seatOf = (R: Room, pid: string) => R.seats.findIndex((s) => s.pid === pid && s.kind === "human");
const canDirect = (R: Room, pid: string) => R.host_pid === pid || !isLive(R, R.host_pid) && seatOf(R, pid) >= 0;
function nextHost(R: Room, leaving: string): string | null {
  const h = R.seats.filter((s) => s.kind === "human" && s.pid && s.pid !== leaving);
  return (h.find((s) => isLive(R, s.pid)) ?? h[0])?.pid ?? null;
}
function botName(R: Room): string {
  const used = new Set(R.seats.map((s) => s.name));
  return BOTS.find((b) => !used.has(b)) ?? BOTS[0];
}

/* ════════════ 洗牌 ════════════ */
/** 0～n−1 的均勻亂數。直接取餘數的話前面幾個數會多一點點，這裡把多出來的那段丟掉重抽 */
function roll(n: number): number {
  const top = Math.floor(0x1_0000_0000 / n) * n, b = new Uint32Array(1);
  do crypto.getRandomValues(b); while (b[0] >= top);
  return b[0] % n;
}
function shuffled() {
  const wall = Array.from({ length: 144 }, (_, i) => i);
  for (let i = 143; i > 0; i--) { const j = roll(i + 1); [wall[i], wall[j]] = [wall[j], wall[i]]; }
  return { wall, dice: [1 + roll(6), 1 + roll(6), 1 + roll(6)] };
}

/* ════════════ 牌局往前走 ════════════ */
/** 這幾件事發生了：編號、收進最近的清單、算大家什麼時候看完。bot＝這幾件是電腦的動作帶出來的，畫面上會先停一下 */
function record(X: Table, evs: Any[], bot: boolean) {
  let wait = Math.max(Date.now(), X.due);
  for (const e of evs) {
    if (e.e === "ask") continue;                    // 誰能吃碰不是大家看得到的事，連編號都不能佔
    if (e.e === "over") e.show = V.showOf(X.g);
    if (bot && (e.e === "discard" || /^(chi|pong|kong)$/.test(e.e))) e.bot = 1;
    X.n++; X.ev.push(e); wait += V.span(e, !!e.bot);
  }
  /* ⚠️ 一定要整數：這個時刻會寫進 bigint 欄位，差一個小數點整包就寫不進去，每一手都回 500，整桌停住 */
  X.due = Math.ceil(wait); X.ev = X.ev.slice(-KEEP);
}
/** 電腦一路打到要等真人為止，再看是不是打完了。回傳提交成功之後要做的事 */
function settle(S: Snap): Out {
  const { R } = S, X = S.X!;
  S.touched = true;
  for (let k = 0; k < BOT_MAX && X.g.phase !== "over"; k++) {
    const s = E.waiting(X.g).find((i: number) => isBot(R, i));
    if (s === undefined) break;
    record(X, E.act(X.m, X.g, s, E.think(X.g, s))!, true);
  }
  // 等誰吃碰胡、等到什麼時候：第一次問的時候定下來，別人先回答了不重算。
  // ⚠️ 要認得是不是同一次（ask.n）：只看座位的話，同一個人連著兩張都能碰，第二張會沿用第一張的時間，一開就過期。
  // 只有人回答、沒有新的事發生時 n 不會變，所以 n 就是「哪一次」
  const wait = X.g.phase === "claim" ? E.waiting(X.g) as number[] : [], old = X.ask.n === X.n ? X.ask.by : {};
  X.ask = { n: X.n, by: {} };
  for (const s of wait) X.ask.by[s] = old[s] ?? Math.max(Date.now(), X.due) + (X.g.claims.opt[s].win ? ASK_WIN_MS : ASK_MS);
  if (X.g.phase === "over") {
    // 這一局是不是最後一局：在副本上問。是的話這一場就結束了，戰績現在就寫，不等人按
    const m = structuredClone(X.m);
    if (R.phase === "play" && !E.nextHand(m, X.g)) {
      X.m = m; R.phase = "over";
      const done = structuredClone(m);
      return { kind: "write", after: (sb) => saveResults(sb, R, done) };
    }
  }
  return WRITE;
}
function deal(S: Snap): Out {
  const X = S.X!, st = E.startHand(X.m, shuffled());
  X.g = st.G; S.R.ready = [];
  record(X, st.ev, false);
  return settle(S);
}
const allReady = (R: Room) => R.seats.every((s, i) => isBot(R, i) || R.ready.includes(s.pid!));

/* ════════════ 載入與提交 ════════════ */
async function load(sb: SupabaseClient, code: string): Promise<Snap | null> {
  const { data, error } = await sb.rpc("mj_load", { p_code: code });
  if (error) throw new Error("mj_load: " + error.message);
  const d = data as { room: Room; secret: Table | null } | null;
  return d?.room ? { R: d.room, X: d.room.phase === "lobby" ? null : d.secret, touched: false } : null;
}
/** 座位 s 自己看得到的那一份 */
function own(S: Snap, s: number) {
  const X = S.X!;
  return {
    seat: s, pid: S.R.seats[s].pid!, n: X.n, view: { match: S.R.match, due: X.due, ...V.cloakGame(X.m, X.g, s) },
    ev: X.ev.map((e) => V.cloakEvent(e, s)), until: X.ask.by[s] ?? null,
  };
}
const PERSIST = ["phase", "host_pid", "cfg", "seats", "ready", "match"] as const;
async function commit(sb: SupabaseClient, S: Snap, pid: string | null): Promise<Room | null> {
  const { R, X } = S, patch: Record<string, unknown> = {};
  for (const k of PERSIST) patch[k] = R[k];
  const { data, error } = await sb.rpc("mj_commit", {
    p_code: R.code, p_rev: R.rev, p_patch: patch, p_pid: pid, p_now: (pid && R.seen[pid]) || Date.now(),
    p_secret: S.touched && X ? X : null,
    // 位子換了人也要重寫：離開的人那一列要拿掉
    p_hands: X ? R.seats.flatMap((s, i) => s.kind === "human" && s.pid ? [own(S, i)] : []) : [],
  });
  if (error) throw new Error("mj_commit: " + error.message);
  return (data as Room | null) ?? null;
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const randCode = () => Array.from({ length: 4 }, () => CODE_ALPHABET[roll(CODE_ALPHABET.length)]).join("");

/* ════════════ 身分 ════════════
   跟 11 同一張 players：同一個帳號在兩個遊戲是同一個人。做法照 ../game/index.ts 的 resolvePid，
   只少了「認領舊裝置的匿名玩家」那段——那是 11 登入上線以前的事，麻將沒有那種玩家。 */
type Profile = { name: string; avatar: string | null; email: string | null };
const PID = new Map<string, string>();
async function resolvePid(sb: SupabaseClient, uid: string, prof: Profile, fresh: boolean): Promise<string | null> {
  if (!fresh && PID.has(uid)) return PID.get(uid)!;
  const { data } = await sb.from("players").select("pid").eq("user_id", uid).maybeSingle();
  let pid = data?.pid as string | undefined;
  const row = { name: prof.name, avatar: prof.avatar, email: prof.email };
  if (!pid) {
    const ins = await sb.from("players").insert({ user_id: uid, ...row }).select("pid").maybeSingle();
    // 兩台同一刻第一次登入：第二個會撞唯一鍵，那一列已經在了，再讀一次就好
    pid = ins.data?.pid ?? (await sb.from("players").select("pid").eq("user_id", uid).maybeSingle()).data?.pid;
    if (!pid) return null;
  } else if (fresh) await sb.from("players").update(row).eq("pid", pid);
  if (PID.size > 500) PID.clear();
  PID.set(uid, pid);
  return pid;
}

/* ════════════ 戰績 ════════════ */
/** 兩個真人以上才記。同一場重複呼叫只留第一次寫進去的那份 */
async function saveResults(sb: SupabaseClient, R: Room, M: Any) {
  const pids = R.seats.filter((s) => s.kind === "human" && s.pid).map((s) => s.pid as string);
  if (pids.length < 2) return;
  const { data: ps } = await sb.from("players").select("pid,user_id").in("pid", pids);
  const uid = new Map((ps ?? []).map((p: { pid: string; user_id: string | null }) => [p.pid, p.user_id]));
  const log = M.log as { win: number; self: boolean; from: number }[], sc = M.scores as number[];
  const rows = R.seats.flatMap((s, i) => {
    const u = s.kind === "human" && s.pid ? uid.get(s.pid) : null;
    return u ? [{
      user_id: u, code: R.code, match: R.match, score: sc[i], rank: 1 + sc.filter((v) => v > sc[i]).length, hands: log.length,
      wins: log.filter((l) => l.win === i).length, zimo: log.filter((l) => l.win === i && l.self).length,
      guns: log.filter((l) => l.win >= 0 && !l.self && l.from === i).length,
      opponents: R.seats.filter((_, k) => k !== i).map((x) => x.name),
    }] : [];
  });
  const { error } = await sb.from("mj_results").upsert(rows, { onConflict: "code,user_id,match", ignoreDuplicates: true });
  // 牌局已經寫進去了：戰績沒寫成不能讓這一步變成失敗，留紀錄就好
  if (error) console.error("mj_results", R.code, error.message);
}

/* ════════════ 一步的結果 ════════════ 四種答案、可能重跑的理由見 ../game/index.ts */
type Out =
  | { kind: "write"; after?: (sb: SupabaseClient) => Promise<void> }
  | { kind: "idle" }
  | { kind: "no"; error: string; status: number };
const WRITE: Out = { kind: "write" }, IDLE: Out = { kind: "idle" };
const no = (error: string, status = 409): Out => ({ kind: "no", error, status });
const TRIES = 8;
const CHAT_MAX = 100, CHAT_PAGE = 100;

/** 網頁送來的動作一律當成陌生人：只留認得的欄位 */
function cleanAct(raw: unknown): Any {
  const a = (raw ?? {}) as Record<string, unknown>, t = String(a.t ?? "");
  if (t === "discard") return { t, id: Number(a.id) };
  if (t === "kong") return { t, k: Number(a.k) };
  if (t === "chi" && Array.isArray(a.pair) && a.pair.length === 2) return { t, pair: a.pair.map(Number) };
  return t === "win" || t === "pong" || t === "pass" ? { t } : null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
  try {
    const base = Deno.env.get("SUPABASE_URL")!;
    const sb = createClient(base, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
    const body = await req.json().catch(() => ({})) as Record<string, unknown>;
    const action = String(body.action ?? "");
    if (!action) return json({ error: "no action" }, 400);

    // 先自己驗簽，驗不了才問 Auth 伺服器（../game/index.ts 同一段）
    const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const claims = await verifyLocal(jwt, base, Deno.env.get("SUPABASE_ANON_KEY") ?? "");
    let uid = claims?.sub ?? null, email = claims?.email ?? null;
    let meta = (claims?.user_metadata ?? {}) as Record<string, unknown>;
    if (!uid) {
      const { data: au } = await sb.auth.getUser(jwt);
      if (au?.user) { uid = au.user.id; email = au.user.email ?? null; meta = (au.user.user_metadata ?? {}) as Record<string, unknown>; }
    }
    if (!uid) return json({ error: "請先登入", signin: true }, 401);
    const prof: Profile = {
      name: cut(meta.full_name ?? meta.name ?? (email ?? "").split("@")[0] ?? "玩家", 40),
      avatar: String(meta.avatar_url ?? meta.picture ?? "").slice(0, 500) || null, email,
    };
    const name = cut(body.name || "玩家", 10);

    const code = String(body.code || "").toUpperCase(), needRoom = action !== "hello" && action !== "create";
    if (needRoom && !/^[A-Z0-9]{4}$/.test(code)) return json({ error: "房號格式不對" }, 400);
    const [pid, first] = await Promise.all([
      resolvePid(sb, uid, prof, action === "hello" || action === "create" || action === "join"),
      needRoom ? load(sb, code) : null,
    ]);
    if (!pid) return json({ error: "身分建立失敗，請重新整理" }, 500);
    if (action === "hello") return json({ ok: true, pid, now: Date.now() });

    if (action === "create") {
      for (let t = 0; t < 6; t++) {
        const c = randCode();
        // 跟 11 的房號不撞號：朋友打錯遊戲時才講得出「那是 11 的桌」
        const { data: other } = await sb.from("rooms").select("code").eq("code", c).maybeSingle();
        if (other) continue;
        const { data, error } = await sb.from("mj_rooms").insert({
          code: c, cfg: cleanCfg(body.cfg), host_pid: pid, seen: { [pid]: Date.now() },
          seats: [{ kind: "human", pid, name, av: prof.avatar }, OPEN(), OPEN(), OPEN()],
        }).select().maybeSingle();
        if (data) return json({ ok: true, pid, room: data, me: null, now: Date.now() });
        if (error && !String(error.message).includes("duplicate")) return json({ error: error.message }, 500);
      }
      return json({ error: "房號產生失敗，請再試一次" }, 500);
    }

    if (!first) {
      const { data: other } = await sb.from("rooms").select("code").eq("code", code).maybeSingle();
      return json({ error: other ? `${code} 是 11 的房號` : `找不到房號 ${code}` }, 404);
    }

    /** 回應永遠帶同一刻的房間與自己那一份，三種結果都是（../game/index.ts reply） */
    const reply = (S: Snap, extra: Record<string, unknown> = {}, status = 200) => {
      const s = seatOf(S.R, pid);
      return json({ ...(status === 200 ? { ok: true } : {}), pid, room: S.R, me: S.X && s >= 0 ? { ...own(S, s), rev: S.R.rev } : null, now: Date.now(), ...extra }, status);
    };
    const step = async (act: (S: Snap) => Out): Promise<Response> => {
      let S = first;
      for (let k = 0; ;) {
        const was = S.R.seen[pid] ?? 0;
        S.R.seen[pid] = Date.now();
        const before = structuredClone(S), out = act(S);
        if (out.kind === "no") return reply(before, { error: out.error }, out.status);
        if (out.kind === "idle") {
          const { error } = await sb.rpc("mj_seen", { p_code: code, p_pid: pid, p_now: S.R.seen[pid] });
          if (error) console.error("mj_seen", code, error.message);
          return reply(before, { idle: true });
        }
        /* 剛報到過的人不跟著這一步寫報到：房間那一列大家都收得到，只有一格的時間變了就知道是誰按的「過」，
           等於知道他手上有那張牌的對子。心跳每 10 秒本來就會寫，離 30 秒的斷線門檻還遠 */
        const room = await commit(sb, S, Date.now() - was < 15_000 ? null : pid);
        if (room) {
          if (out.after) await out.after(sb).catch((e) => console.error("after", code, e));
          return reply({ R: room, X: S.X, touched: false });
        }
        if (++k >= TRIES) return reply(before, { error: "這一步沒有寫進去，再試一次" }, 409);
        await new Promise((r) => setTimeout(r, (15 + Math.random() * 45) * (1 + (k - 1) / 2)));
        const again = await load(sb, code);
        if (!again) return json({ error: `找不到房號 ${code}` }, 404);
        S = again;
      }
    };
    const lobbyOnly = (R: Room, what: string): Out | null =>
      R.phase !== "lobby" ? no("牌局已經開始") : !canDirect(R, pid) ? no("只有房主能" + what, 403) : null;
    const seat = Number(body.seat ?? -1);

    switch (action) {
      case "state": return await step(() => IDLE);

      /* 聊天：不走 step、不動 rev、不報到（../game/index.ts 同一段） */
      case "say": {
        const s = seatOf(first.R, pid);
        if (s < 0) return json({ error: "你不在座位上" }, 403);
        const text = String(body.text ?? "").replace(/\s+/g, " ").trim();
        if (!text) return json({ error: "這句沒有字" }, 400);
        if ([...text].length > CHAT_MAX) return json({ error: "一句最多 100 字" }, 400);
        const { data, error } = await sb.rpc("mj_say", { p_code: code, p_pid: pid, p_name: first.R.seats[s].name, p_body: text, p_match: first.R.match });
        if (error) return json({ error: error.message }, 500);
        return data ? json({ ok: true, pid, msg: data, now: Date.now() }) : json({ error: "講太快了，等一下再說" }, 429);
      }
      case "chat": {
        if (seatOf(first.R, pid) < 0) return json({ error: "你不在座位上" }, 403);
        const { data, error } = await sb.rpc("mj_since", { p_code: code, p_after: Math.max(0, Math.floor(Number(body.after) || 0)), p_limit: CHAT_PAGE });
        return error ? json({ error: error.message }, 500) : json({ ok: true, pid, chat: data ?? [], now: Date.now() });
      }

      case "join":
        return await step(({ R }) => {
          if (seatOf(R, pid) >= 0) return IDLE;
          if (R.phase !== "lobby") return no("牌局已經開始，等這一場打完再進來");
          // 先坐空位；沒有空位就請房主放的電腦讓座
          let i = R.seats.findIndex((s) => s.kind === "open");
          if (i < 0) i = R.seats.findIndex((s) => s.kind === "ai");
          if (i < 0) return no("這桌滿了");
          R.seats[i] = { kind: "human", pid, name, av: prof.avatar };
          if (!R.host_pid || !R.seats.some((s) => s.kind === "human" && s.pid === R.host_pid)) R.host_pid = pid;
          return WRITE;
        });
      case "addai":
        return await step(({ R }) => {
          const stop = lobbyOnly(R, "加電腦"); if (stop) return stop;
          if (R.seats[seat]?.kind !== "open") return no("這個位子有人了");
          R.seats[seat] = { kind: "ai", pid: null, name: botName(R), av: null };
          return WRITE;
        });
      case "unseat":
        return await step(({ R }) => {
          const stop = lobbyOnly(R, "移除座位"); if (stop) return stop;
          if (!R.seats[seat] || R.seats[seat].kind === "open") return no("這個位子沒有人", 400);
          if (R.seats[seat].pid && R.seats[seat].pid === R.host_pid) return no("房主不能把自己移掉");
          /* 房主按「移除」電腦的同一刻，朋友剛好進來坐了那一格：移到的會是朋友 */
          if (body.who !== undefined && String(body.who || "") !== String(R.seats[seat].pid || "")) return no("這個位子剛換了人");
          R.seats[seat] = OPEN();
          return WRITE;
        });
      case "cfg":
        return await step(({ R }) => {
          const stop = lobbyOnly(R, "改規則"); if (stop) return stop;
          R.cfg = cleanCfg(body.cfg);
          return WRITE;
        });

      case "start":
        return await step((S) => {
          const stop = lobbyOnly(S.R, "開始"); if (stop) return stop;
          for (let i = 0; i < 4; i++) if (S.R.seats[i].kind === "open") S.R.seats[i] = { kind: "ai", pid: null, name: botName(S.R), av: null, auto: true };
          const m = E.newMatch({ ...S.R.cfg, dealer: roll(4) }) as Any;
          m.seed = null;                            // 沒有種子這回事：預設值也不留
          S.X = { m, g: null, ev: [], n: 0, due: 0, ask: { n: -1, by: {} } };
          S.R.phase = "play";
          return deal(S);
        });

      /* 打牌、吃碰槓胡過。n＝他是看著第幾件事決定的：牌桌已經往前走了就不算數。
         沒有這個的話，「過」晚到一步會套到下一扇窗，把下一張能碰的也過掉 */
      case "act": {
        const a = cleanAct(body.a), n = Number(body.n);
        return await step((S) => {
          const s = seatOf(S.R, pid);
          if (s < 0) return no("你不在座位上", 403);
          if (S.R.phase !== "play" || !S.X) return no("牌局還沒開始");
          if (n !== S.X.n) return no("牌桌已經往前走了");
          const ev = a && E.act(S.X.m, S.X.g, s, a);
          if (!ev) return no("現在不能這樣打");
          record(S.X, ev, false);
          return settle(S);
        });
      }

      /* 看完結算了。在線上的人都按了就開下一局。帶著他看的是第幾局：那一局已經過了就是 idle */
      case "ready":
        return await step((S) => {
          const { R, X } = S;
          if (seatOf(R, pid) < 0) return no("你不在座位上", 403);
          if (!X || R.phase !== "play" || X.g.hand !== Number(body.hand) || X.g.phase !== "over") return IDLE;
          if (!R.ready.includes(pid)) R.ready.push(pid); else if (!allReady(R)) return IDLE;
          if (!allReady(R)) return WRITE;
          E.nextHand(X.m, X.g);
          return deal(S);
        });

      case "tick":
        return await step((S) => {
          const { R, X } = S, now = Date.now();
          if (R.phase !== "play" || !X || seatOf(R, pid) < 0) return IDLE;
          if (X.g.phase === "over") {
            if (!allReady(R) && now < X.due + NEXT_MS) return IDLE;
            E.nextHand(X.m, X.g);
            return deal(S);
          }
          const wait = E.waiting(X.g) as number[];
          // 時間到還沒按的算過。能胡卻沒按也一樣：等過 30 秒了
          const late = X.g.phase === "claim" ? wait.filter((s) => !isBot(R, s) && now > (X.ask.by[s] ?? 0) + GRACE) : [];
          // 電腦的下一步要等大家看完前面那串，不然畫面會越欠越多
          const bot = now > X.due - 400 && wait.some((s) => isBot(R, s));
          if (!late.length && !bot) return IDLE;
          for (const s of late) { const ev = E.act(X.m, X.g, s, { t: "pass" }); if (ev) record(X, ev, false); }
          return settle(S);
        });

      // 打完一場回到房間。離開的人、開打時補上的電腦把位子讓出來
      case "again":
        return await step((S) => {
          const { R } = S;
          if (R.phase !== "over") return R.phase === "lobby" ? IDLE : no("這一場還沒打完");
          if (seatOf(R, pid) < 0) return no("你不在座位上", 403);
          R.phase = "lobby"; R.match++; R.ready = [];
          R.seats = R.seats.map((s) => s.kind === "ai" && s.auto ? OPEN() : s);
          S.X = null;
          return WRITE;
        });

      case "leave":
        return await step((S) => {
          const { R } = S, s = seatOf(R, pid);
          if (s < 0) return IDLE;
          R.seats[s] = OPEN();
          if (R.phase !== "lobby") R.seats[s] = { kind: "ai", pid: null, name: botName(R), av: null, auto: true };
          if (R.host_pid === pid) R.host_pid = nextHost(R, pid);
          // 剛好在等他：電腦馬上接手。桌上已經沒有真人就不用打了
          return S.X && R.phase === "play" && S.X.g.phase !== "over" && R.host_pid ? settle(S) : WRITE;
        });
    }
    return json({ error: "unknown action" }, 400);
  } catch (e) {
    console.error("mahjong", e);
    return json({ error: String((e as Error)?.message ?? e) }, 500);
  }
});
