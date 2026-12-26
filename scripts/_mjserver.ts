// 麻將伺服器的測試底座：本體 supabase/functions/mahjong/index.ts ＋記憶體裡的真 Postgres。
// mahjong_server_test（只打伺服器）與 mahjong_net_play（真瀏覽器對打）共用。
// 接縫跟 server_test 一樣只換兩個：supabase-js → _fakesb.ts、auth.ts → jwt 就是 uid。
import { PG } from "./_fakesb.ts";
import { baseSchema } from "./_basedb.ts";
import { PGlite } from "npm:@electric-sql/pglite@0.2.17";
export { PG };
const ROOT = new URL("../", import.meta.url), FN = new URL("supabase/functions/mahjong/", ROOT);
// deno-lint-ignore no-explicit-any
export type Any = any;
type Handler = (req: Request) => Promise<Response>;

/** 伺服器的時鐘：測試把它往前撥，不用真的等 30 秒 */
const realNow = Date.now.bind(Date);
export const clock = { skew: 0 };
Date.now = () => realNow() + clock.skew;

export async function loadMahjong(tamper: [string, string][] = []): Promise<Handler> {
  const fake = new URL("./_fakesb.ts", import.meta.url).href;
  let src = await Deno.readTextFile(new URL("index.ts", FN));
  for (const [a, b] of [
    [`import { createClient, SupabaseClient } from "jsr:@supabase/supabase-js@2";`, `import { createClient, type SupabaseClient } from "${fake}";`],
    [`import { verifyLocal } from "../game/auth.ts";`, `import { verifyLocal } from "${fake}";`],
    [`from "./engine.js"`, `from "${new URL("engine.js", FN).href}"`], [`from "./veil.js"`, `from "${new URL("veil.js", FN).href}"`], ...tamper,
  ]) {
    if (src.split(a).length !== 2) throw new Error("接縫插不進去：index.ts 找不到（或不只一處）" + a);
    src = src.replace(a, () => b);
  }
  const file = (await Deno.makeTempDir({ prefix: "mj-server-" })) + "/index.ts"; await Deno.writeTextFile(file, src);
  Deno.env.set("SUPABASE_URL", "http://test"); Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "svc"); Deno.env.set("SUPABASE_ANON_KEY", "anon");
  let h: Handler | null = null; const real = Deno.serve;
  (Deno as Any).serve = (f: Handler) => { h = f; return {}; };
  try { await import("file://" + file); } finally { (Deno as Any).serve = real; }
  if (!h) throw new Error("沒拿到 handler"); return h;
}
export async function freshDb(): Promise<PGlite> {
  const db = new PGlite(); await db.exec(baseSchema(false));
  for (const m of ["0004_auth", "0005_rules", "0006_again", "0007_one_step", "0008_rooms_full_identity", "0009_chat", "0010_mahjong", "0010_mahjong"])   // 0010 跑兩次：要能重跑
    await db.exec(await Deno.readTextFile(new URL(`supabase/migrations/${m}.sql`, ROOT)));
  PG.db = db; return db;
}
export async function user(): Promise<string> { const id = crypto.randomUUID(); await PG.db!.query(`insert into auth.users (id) values ($1)`, [id]); return id; }
export async function rows(sql: string, p: unknown[] = []): Promise<Any[]> { return (await PG.db!.query(sql, p)).rows as Any[]; }
