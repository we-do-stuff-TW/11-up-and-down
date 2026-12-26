// 麻將連線的本機伺服器：真的網頁、真的伺服器程式、真的 Postgres，只有中間那層 supabase 是假的。
//
//   deno run -A scripts/_mjnet.ts [埠]     開著給人用：四個分頁各開 http://127.0.0.1:埠/mahjong/?uid=1&name=甲（2、3、4…）就是四個人
//   import { startNet, Player } …          給 mahjong_net_play.ts 用
//
// 換掉的只有這些，其他照 docs/ 原樣端出去：
//   · 麻將頁載 supabase-js 的那個 <script> → _mjfakesupabase.js（找不到就丟錯：安靜地端出原本那頁，測試會跑去打線上）
//   · three.js 與 Google 字型抓一次就存在暫存資料夾：四個瀏覽器不用各抓一次，字型那邊慢也不會讓一趟測試變紅
//   · SPEED 不是 1 的時候才有的 SEAMS：牌桌的時鐘、演多久的估計、伺服器算的「大家看完了沒」三處一起除，不然畫面快了、
//     電腦還在等真人的速度。SPEED=1 一個字都不換
//
// 推播：資料表上掛觸發器記下每一次改動，照順序、照讀取規則（真的用那個人的身分去問 Postgres）一條一條送。
//   不是「每次呼叫完比對前後」：兩個人同時按的時候，中間那幾次改動會被比掉，線上卻是每一次都送。
//   跟線上一樣：DELETE 不過濾、只帶主鍵；剛接上的一小段聽不到（warm）；送到的先後在同一條連線裡不亂。
// 抓不到的：PostgREST、Auth、Realtime 本身；Edge Function 的冷開機與 2 秒運算上限；真的手機網路。
import { clock, freshDb, loadMahjong, PG, rows, type Any } from "./_mjserver.ts";
import { Page, sleep } from "./_mahjong.ts";
import { rng } from "../docs/mahjong/engine.js";

const DOCS = new URL("../docs/", import.meta.url), HERE = new URL("./", import.meta.url);
const SB_TAG = `src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.116.0/dist/umd/supabase.js"`, CDN = "https://cdn.jsdelivr.net/";
const FAR: Record<string, string> = { "/__cdn/": CDN, "/__gf/": "https://fonts.googleapis.com/", "/__gs/": "https://fonts.gstatic.com/" };
const MIME: Record<string, string> = { html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8", svg: "image/svg+xml", webp: "image/webp", png: "image/png", jpg: "image/jpeg", json: "application/json", woff2: "font/woff2", mp3: "audio/mpeg", m4a: "audio/mp4" };
/** 加速用的接縫：檔案 → [原文, 改成]。每一處都要剛好出現一次，改名了就丟錯 */
const SEAMS: Record<string, [string, string][]> = {
  "/mahjong/table.js": [["clk += dt * rate;", "clk += dt * rate * (globalThis.__speed || 1);"]],
  "/mahjong/veil.js": [["export function span(ev, bot){", "export function span(ev, bot){ return span1(ev, bot) / (globalThis.__speed || 1); }\nfunction span1(ev, bot){"]],
};
/** 「1」→ uuid。跟 _mjfakesupabase.js 的 uuid() 同一套 */
export const uuidOf = (s: string) => /^[0-9a-f]{8}-/i.test(s) ? s.toLowerCase() : "00000000-0000-4000-8000-" + [...s].map((c) => c.charCodeAt(0).toString(16)).join("").slice(-12).padStart(12, "0");
const swap1 = (src: string, a: string, b: string, where: string) => { if (src.split(a).length !== 2) throw new Error(`接縫插不進去：${where} 找不到（或不只一處）${a}`); return src.replace(a, () => b); };

export type NetOpts = {
  port?: number;
  /** 頁面時鐘的倍數，見 SEAMS */ speed?: number;
  /** 呼叫函式單程多久、推播晚多久（毫秒，範圍）。線上量到推播大約一秒內 */ lat?: [number, number]; push?: [number, number];
  /** 頻道剛接上聽不到的那一段（毫秒）。線上多長沒查到；2.116.0 的型別檔寫「會有」，要頻道開 postgres_changes_options.wait 才會等 */ warm?: number;
  /** 洗牌、骰子、房號照這個種子（只換伺服器抽亂數的那一支） */ seed?: number;
  /** 額外的路徑 → 檔案（絕對路徑）；測試自己的小頁面用 */ extra?: Record<string, string>;
  /** 把伺服器弄壞一處，看測試會不會紅 */ tamper?: [string, string][];
};
type Bind = { event: string; schema: string; table: string; filter?: string };
type Ear = { sock: WebSocket; uid: string; chans: Map<number, { binds: Bind[]; from: number }>; at: number };
type Chg = { id: number; t: string; op: string; new: Any; old: Any };
const KEYS: Record<string, string[]> = { mj_rooms: ["code"], mj_hands: ["code", "seat"], mj_chat: ["id"] };

export type Net = Awaited<ReturnType<typeof startNet>>;
export async function startNet(o: NetOpts = {}) {
  const speed = o.speed ?? 1, lat = o.lat ?? [15, 70], push = o.push ?? [30, 180], warm = o.warm ?? 250;
  const rand = (r: [number, number]) => r[0] + Math.random() * (r[1] - r[0]);
  if (o.seed !== undefined) {
    // 伺服器抽亂數只有 roll() 一處，用 Uint32Array(1)；別人（PGlite、randomUUID）用的形狀不一樣，不碰
    const next = (rng as Any)(o.seed), real = crypto.getRandomValues.bind(crypto);
    crypto.getRandomValues = ((b: Any) => b instanceof Uint32Array && b.length === 1 ? (b[0] = Math.floor(next() * 0x1_0000_0000), b) : real(b)) as typeof crypto.getRandomValues;
  }
  const SRV = await loadMahjong([...(speed === 1 ? [] : [["wait += V.span(e, !!e.bot);", `wait += V.span(e, !!e.bot) / ${speed};`] as [string, string]]), ...(o.tamper ?? [])]);
  const db = await freshDb();
  await db.exec(`create schema _net; create table _net.log (id bigint generated always as identity primary key, t text, op text, new jsonb, old jsonb);
    create function _net.note() returns trigger language plpgsql security definer as $f$ begin
      insert into _net.log (t, op, new, old) values (tg_table_name, tg_op, case when tg_op <> 'DELETE' then to_jsonb(new) end, case when tg_op <> 'INSERT' then to_jsonb(old) end); return null; end $f$;`);
  // 只推在發布清單裡的表：migration 忘了加的話，這裡也要收不到
  const pub = (await rows(`select tablename t from pg_publication_tables where pubname='supabase_realtime' and tablename like 'mj\\_%'`)).map((x) => x.t as string);
  for (const t of pub) { if (!KEYS[t]) throw new Error("推播清單裡多了不認得的表 " + t); await db.exec(`create trigger _note after insert or update or delete on public.${t} for each row execute function _net.note()`); }

  /* ---- 身分 ---- */
  const known = new Set<string>();
  const enrol = async (uid: string) => { if (!uid || known.has(uid)) return; known.add(uid); await rows(`insert into auth.users (id) values ($1) on conflict do nothing`, [uid]); };
  const as = <T>(uid: string, f: (tx: Any) => Promise<T>): Promise<T> => PG.db!.transaction(async (tx: Any) => { await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid]); await tx.exec(`set local role ${uid ? "authenticated" : "anon"}`); return await f(tx); }) as Promise<T>;

  /* ---- 推播 ---- */
  const ears = new Set<Ear>(); let last = 0, busy: Promise<void> = Promise.resolve();
  const wants = (b: Bind, c: Chg) => b.table === c.t && b.schema === "public" && (b.event === "*" || b.event === c.op) && (c.op === "DELETE" || !b.filter || (() => { const m = /^(\w+)=eq\.(.*)$/.exec(b.filter!); if (!m) throw new Error("推播的 filter 只做了 eq：" + b.filter); return String(c.new[m[1]]) === m[2]; })());
  const drain = () => busy = busy.then(async () => {
    const L = await rows(`select id::int, t, op, new, old from _net.log where id > $1 order by id`, [last]) as Chg[]; if (!L.length) return; last = L[L.length - 1].id;
    const now = Date.now(), pick = (r: Any, t: string) => r && Object.fromEntries(KEYS[t].map((k) => [k, r[k]]));
    for (const e of [...ears]) {
      const todo = L.flatMap((c) => [...e.chans].flatMap(([ref, ch]) => { const hit = now >= ch.from ? ch.binds.flatMap((b, i) => wants(b, c) ? [i] : []) : []; return hit.length ? [{ c, ref, hit }] : []; })); if (!todo.length) continue;
      // 讀取規則：送之前用他的身分問一次「這一列你讀得到嗎」，跟線上的 Realtime 同一個時間點、同一種問法
      const see = new Map<number, boolean>();
      await as(e.uid, async (tx) => { for (const { c } of todo) if (!see.has(c.id)) see.set(c.id, c.op === "DELETE" || (await tx.query(`select 1 from public.${c.t} where ${KEYS[c.t].map((k, i) => `${k}::text = $${i + 1}`).join(" and ")}`, KEYS[c.t].map((k) => String(c.new[k])))).rows.length > 0); }).catch((x) => { console.error("推播的讀取規則", x); });
      for (const { c, ref, hit } of todo) if (see.get(c.id)) {
        const p = { schema: "public", table: c.t, eventType: c.op, commit_timestamp: new Date().toISOString(), new: c.op === "DELETE" ? {} : c.new, old: pick(c.old, c.t) ?? {}, errors: null };
        e.at = Math.max(e.at, now + rand(push)); setTimeout(() => { if (e.sock.readyState === 1) { stat.pushes++; e.sock.send(JSON.stringify({ t: "chg", ref, hit, p })); } }, e.at - now);
      }
    }
    await rows(`delete from _net.log where id <= $1`, [last]);
  }).catch((e) => { console.error("推播", e); stat.bad.push("推播 " + e); });

  /* ---- 端檔案 ---- */
  const cache = `${Deno.env.get("TMPDIR") ?? "/tmp/"}mjnet-cdn/`; await Deno.mkdir(cache, { recursive: true });
  const cdn = async (host: string, p: string) => {
    const f = cache + (host + p).replace(/[^\w.@-]+/g, "_").slice(-200), css = host === "/__gf/"; let b: Uint8Array;
    // 字型的樣式表照瀏覽器給不同格式，要說自己是 Chrome 才拿得到 woff2
    try { b = await Deno.readFile(f); } catch { const r = await fetch(FAR[host] + p, { headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36" } }); if (!r.ok) return new Response("CDN " + r.status, { status: 502 }); b = css ? new TextEncoder().encode((await r.text()).replaceAll(FAR["/__gs/"], "/__gs/")) : new Uint8Array(await r.arrayBuffer()); const tmp = f + "." + crypto.randomUUID(); await Deno.writeFile(tmp, b); await Deno.rename(tmp, f); }
    return new Response(b as Any, { headers: { "content-type": css ? MIME.css : MIME[p.split(".").pop() ?? ""] ?? "application/octet-stream", "cache-control": "max-age=9999999" } });
  };
  const text = (s: string, ext: string) => new Response(s, { headers: { "content-type": MIME[ext], "cache-control": "no-store" } });
  const file = async (path: string) => {
    if (path.endsWith("/")) path += "index.html"; const ext = path.split(".").pop() ?? "", at = o.extra?.[path] ?? new URL("." + path, DOCS);
    if (path === "/mahjong/index.html" || o.extra?.[path] && ext === "html") {
      let h = await Deno.readTextFile(at); h = swap1(h, SB_TAG, `src="/__sb.js"`, path); return text(h.replaceAll(CDN + "npm/three@", "/__cdn/npm/three@").replaceAll(FAR["/__gf/"], "/__gf/"), "html");
    }
    if (speed !== 1 && SEAMS[path]) { let s = await Deno.readTextFile(at); for (const [a, b] of SEAMS[path]) s = swap1(s, a, b, path); return text(s, "js"); }
    return new Response(await Deno.readFile(at), { headers: { "content-type": MIME[ext] ?? "text/plain; charset=utf-8", "cache-control": "no-store" } });
  };

  /* ---- 戰績那種直接讀表的 ---- */
  const OPS: Record<string, string> = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" }, id = (s: string) => { if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error("欄位名不認得 " + s); return `"${s}"`; };
  const rest = async (uid: string, q: Any) => {
    if (!q.select) throw new Error("只做了 select"); const P: unknown[] = [], lit = (v: unknown) => { P.push(v); return "$" + P.length; };
    const pick = q.select.trim() === "*" ? "to_jsonb(t)" : `jsonb_build_object(${q.select.split(",").map((c: string) => `'${c.trim()}', t.${id(c.trim())}`).join(", ")})`;
    const cond = q.where.map(([op, c, v]: [string, string, Any]) => op === "is" ? `t.${id(c)} is null` : op === "in" ? `t.${id(c)}::text = any(${lit(v.map(String))}::text[])` : OPS[op] === "=" || OPS[op] === "<>" ? `t.${id(c)}::text ${OPS[op]} ${lit(String(v))}` : `t.${id(c)} ${OPS[op]} (${lit(String(v))}::text)::${/_at$/.test(c) ? "timestamptz" : "numeric"}`);
    const sql = `select ${pick} j from public.${id(q.table)} t${cond.length ? " where " + cond.join(" and ") : ""}${q.order.length ? " order by " + q.order.map(([c, up]: [string, boolean]) => `t.${id(c)} ${up ? "asc" : "desc"}`).join(", ") : ""}${q.limit ? " limit " + Number(q.limit) : ""}`;
    const data = (await as(uid, (tx) => tx.query(sql, P)) as Any).rows.map((r: Any) => r.j); if (!q.one) return { data, error: null, status: 200 };
    return data.length === 1 || q.one === "maybe" && !data.length ? { data: data[0] ?? null, error: null, status: 200 } : { data: null, error: { message: `要一列，拿到 ${data.length} 列` }, status: 406 };
  };

  /** bad＝伺服器回 500、推播出錯；calls／slow 看伺服器忙不忙 */
  const stat = { calls: 0, pushes: 0, slow: 0, bad: [] as string[], by: {} as Record<string, number> };
  /** 真相：房間那一列、走到第幾件事、在等誰。測試拿來跟畫面比 */
  const peek = async (code: string) => (await rows(`select r.code, r.rev, r.phase, r.match, r.seats, r.ready, r.host_pid, r.seen, r.cfg, (x.s->>'n')::int n, x.s->'g'->>'phase' g, (x.s->'g'->>'turn')::int turn, (x.s->'g'->>'hand')::int hand, x.s->'g'->'claims' claims, x.s->'m'->'scores' scores, jsonb_array_length(x.s->'m'->'log') hands, x.s->'ask' ask from public.mj_rooms r left join public.mj_secret x on x.code = r.code where r.code = $1`, [code]))[0] ?? null;
  const srv = Deno.serve({ port: o.port ?? 0, hostname: "127.0.0.1", onListen: () => {} }, async (req) => {
    const u = new URL(req.url), path = decodeURIComponent(u.pathname);
    try {
      if (path === "/__rt") {
        const uid = u.searchParams.get("uid") ?? ""; await enrol(uid); const { socket, response } = Deno.upgradeWebSocket(req), e: Ear = { sock: socket, uid, chans: new Map(), at: 0 };
        socket.onopen = () => ears.add(e); socket.onclose = () => ears.delete(e);
        socket.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.t === "leave") e.chans.delete(m.ref); if (m.t === "join") setTimeout(() => { e.chans.set(m.ref, { binds: m.binds, from: Date.now() + warm }); setTimeout(() => { if (socket.readyState === 1) socket.send(JSON.stringify({ t: "ok", ref: m.ref })); }, m.wait ? warm : 0); }, rand(lat)); };
        return response;
      }
      if (path === "/__fn/mahjong") {
        const body = await req.text(); let act = "?"; try { act = JSON.parse(body).action; } catch { /* */ } stat.calls++; stat.by[act] = (stat.by[act] ?? 0) + 1;
        await sleep(rand(lat)); await enrol((req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "")); const t1 = Date.now();
        const r = await SRV(new Request("http://test/mahjong", { method: req.method, headers: req.headers, body })), out = await r.text(); stat.slow = Math.max(stat.slow, Date.now() - t1); drain();
        if (r.status >= 500) stat.bad.push(`${act} 回 ${r.status} ${out.slice(0, 200)}`); await sleep(rand(lat));
        return new Response(out, { status: r.status, headers: { "content-type": "application/json" } });
      }
      if (path === "/__rest") { const uid = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, ""); await enrol(uid); await sleep(rand(lat)); return Response.json(await rest(uid, await req.json()).catch((e) => ({ data: null, error: { message: String(e.message ?? e) }, status: 400 }))); }
      if (path === "/__peek") return Response.json(await peek(u.searchParams.get("code") ?? ""));
      if (path === "/__stat") return Response.json(stat);
      if (path === "/__sb.js") return text(`window.__mjnet = ${JSON.stringify({ speed: speed === 1 ? 0 : speed })};\n` + await Deno.readTextFile(new URL("_mjfakesupabase.js", HERE)), "js");
      for (const host in FAR) if (path.startsWith(host)) return await cdn(host, u.pathname.slice(host.length) + u.search);
      return await file(path);
    } catch (e) {
      if (e instanceof Deno.errors.NotFound || e instanceof Deno.errors.IsADirectory) return new Response("404 " + path, { status: 404 });
      console.error("_mjnet", path, e); stat.bad.push(path + " " + (e as Error).message); return new Response(String((e as Error).message), { status: 500, headers: { "content-type": "text/plain; charset=utf-8" } });
    }
  });
  const port = (srv.addr as Deno.NetAddr).port;
  // 麻將頁換不換得成，開起來就要知道，不要等四個瀏覽器都開好了才發現連去線上
  const seam = await file("/mahjong/").then(() => "", (e) => String((e as Error).message));
  for (const p in SEAMS) if (speed !== 1) await file(p);
  return { port, base: `http://127.0.0.1:${port}`, seam, stat, peek, rows, as, clock, drain, ears, async stop() { for (const e of ears) try { e.sock.close(); } catch { /* */ } await srv.shutdown(); await busy; } };
}

/** 一個人：一台自己的 Chrome（登入、localStorage 各自獨立），用真的滑鼠或手指 */
export class Player {
  page!: Page; base = ""; uid = ""; name = ""; mobile = false; w = 0; h = 0; at = { x: 0, y: 0 }; #seen = 0;
  static async open(base: string, o: { uid: string; name: string; w: number; h: number; dpr?: number; mobile?: boolean }) {
    const p = new Player(); Object.assign(p, { base, uid: o.uid, name: o.name, mobile: !!o.mobile, w: o.w, h: o.h });
    p.page = await Page.start({ w: o.w, h: o.h, dpr: o.dpr ?? 1, mobile: o.mobile });
    // 保險：不管哪裡漏換，都碰不到線上
    await p.page.cdp("Network.setBlockedURLs", { urls: ["*://*.supabase.co/*", "wss://*.supabase.co/*"] });
    return p;
  }
  go(path: string) { return this.page.cdp("Page.navigate", { url: this.base + path + (path.includes("?") ? "&" : "?") + `uid=${encodeURIComponent(this.uid)}&name=${encodeURIComponent(this.name)}` }); }
  reload() { return this.page.cdp("Page.reload"); }
  // deno-lint-ignore no-explicit-any
  eval<T = any>(x: string) { return this.page.eval<T>(x); }
  until(x: string, what: string, ms?: number) { return this.page.until(x, `${this.name}：${what}`, ms); }
  fault(o: Record<string, unknown>) { return this.eval(`(Object.assign(__fault, ${JSON.stringify(o)}), 1)`); }
  shot(f: string) { return this.page.shot(f); }
  /** 手機用手指、電腦用滑鼠 */
  hit(x: number, y: number) { this.at = { x, y }; return this.mobile ? this.page.tap(x, y) : this.page.click(x, y); }
  type(s: string) { return this.page.cdp("Input.insertText", { text: s }); }
  /** 找畫面上那顆按鈕：字或 aria-label 一樣、看得到、沒停用、中心點沒有被別的東西蓋住。回 null＝沒有 */
  find(word: string, within = "body") {
    return this.eval<{ x: number; y: number; over: string | null; off: boolean } | null>(`(() => { const w = ${JSON.stringify(word)}, R = document.querySelectorAll(${JSON.stringify(within)});
      const same = b => (b.getAttribute("aria-label") || "").trim() === w || b.textContent.replace(/\\s+/g, " ").trim() === w;
      const L = [...R].flatMap(r => [...r.querySelectorAll("button,a,[role=button]")]).filter(b => same(b) && b.getClientRects().length && getComputedStyle(b).visibility !== "hidden" && !b.closest("[inert]"));
      if(!L.length) return null; const b = L.find(x => !x.disabled) || L[0]; b.scrollIntoView({block:"nearest"}); const r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, t = document.elementFromPoint(x, y);
      return {x, y, off:!!b.disabled || x < 0 || y < 0 || x > innerWidth || y > innerHeight, over:t && (t === b || b.contains(t)) ? null : t ? t.outerHTML.slice(0, 120) : "什麼都沒有"}; })()`);
  }
  /** 真的按下去。等得到就按，按不到講清楚是沒有、停用、還是被蓋住。
   *  要連看兩眼都在同一個地方才按：人不會去按一顆還在滑的按鈕，而剛進桌鏡頭在動，選項列跟著跑 */
  async press(word: string, within = "body", ms = 8000) {
    let b = null, was = null; for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(50)) { b = await this.find(word, within).catch(() => null); if (b && !b.over && !b.off) { if (was && Math.hypot(was.x - b.x, was.y - b.y) < 3) { await this.hit(b.x, b.y); return true; } was = b; } else was = null; }
    throw new Error(`${this.name}：「${word}」${!b ? "找不到" : b.off ? "停用或在畫面外" : "被蓋住：" + b.over}`);
  }
  /** 上次問完之後主控台多出來的東西。重新整理時還在路上的請求會被瀏覽器取消，那不算錯 */
  news() { const L = this.page.logs.slice(this.#seen); this.#seen = this.page.logs.length; return L.filter((l) => !/ERR_ABORTED/.test(l)); }
  close() { return this.page.close(); }
}

if (import.meta.main) {
  const n = await startNet({ port: Number(Deno.args[0] ?? 8931), speed: Number(Deno.env.get("SPEED") ?? 1), seed: Deno.env.get("SEED") ? Number(Deno.env.get("SEED")) : undefined });
  if (n.seam) { console.error("✗ " + n.seam); Deno.exit(1); }
  console.log(`開著了。四個分頁各開一個人（同一個瀏覽器的分頁共用 localStorage，要用不同的設定檔或無痕視窗）：`);
  ["甲", "乙", "丙", "丁"].forEach((x, i) => console.log(`  ${n.base}/mahjong/?uid=${i + 1}&name=${encodeURIComponent(x)}`));
}
