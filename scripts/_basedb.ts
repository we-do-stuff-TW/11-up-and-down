// 測試用的資料庫底座：0001–0003 的重建＋Supabase 的角色與預設權限。server_test（11）與 mahjong_server_test 共用。
/* 0001–0003 的重建（線上原文沒查到）：只照 index.ts 讀寫過的欄位與預設值。
   `ints` 為真時，數字陣列欄位用 int[]——線上是 jsonb 還是 int[] 沒查到，兩種都跑。 */
export function baseSchema(ints: boolean) {
  const arr = (d: string) => ints ? `int[] not null default '{}'` : `jsonb not null default '${d}'`;
  return `
create schema if not exists auth;
create table auth.users (id uuid primary key);
-- 跟 Supabase 一樣從這一趟的 JWT 拿 sub；測試裡用 set_config('request.jwt.claim.sub', …) 扮成某個人（十二段）。
-- 沒設的時候是 null，跟以前的替身一樣。
create or replace function auth.uid() returns uuid language sql stable as
  $f$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $f$;
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin; exception when duplicate_object then null; end $$;
create table public.players (
  pid uuid primary key default gen_random_uuid(),
  token_hash text not null,
  created_at timestamptz not null default now()
);
create table public.rooms (
  code text primary key, rev int not null default 0,
  cfg jsonb not null, ladder ${arr("[]")}, seats jsonb not null default '[]',
  phase text not null default 'lobby', ri int not null default -1, hs int not null default 0,
  starter int not null default 0, trump int, trump_card jsonb,
  leader int not null default 0, turn int not null default 0, led int, played int not null default 0,
  trick jsonb not null default '[]', bids ${ints ? "int[] not null default '{}'" : "jsonb not null default '[]'"},
  won ${arr("[]")}, score ${arr("[]")}, log jsonb not null default '[]',
  host_pid uuid, seen jsonb not null default '{}', step_at bigint not null default 0,
  updated_at timestamptz not null default now(), created_at timestamptz not null default now()
);
create table public.hands (
  code text not null references public.rooms(code) on delete cascade,
  ri int not null, seat int not null, cards jsonb not null,
  primary key (code, ri, seat)
);
-- 線上 supabase_realtime 只有 rooms（2026-10-31 查過）；0009 會把 chat 加進去
create publication supabase_realtime for table public.rooms;
alter table public.rooms enable row level security;
alter table public.hands enable row level security;
alter table public.players enable row level security;
grant usage on schema public to anon, authenticated, service_role;
grant all on all tables in schema public to service_role;
grant select on public.rooms to anon, authenticated;
-- 0002 touch_seen：線上定義沒查到。這裡放「只改 seen、不動 rev」那一種（健檢推測線上是這一種）。
-- 只有舊版伺服器（BEFORE=1）會叫它。
-- Supabase 的預設：public 底下之後新建的表與函式，anon／authenticated 都拿得到全部權限——
-- 所以每支 migration 要自己收回（0007、0009）。少了這三行，「瀏覽器身分寫不進去／叫不動」的檢查在這裡永遠綠。
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
create function public.touch_seen(p_code text, p_pid text) returns void language sql as $f$
  update public.rooms set seen = seen || jsonb_build_object(p_pid, (extract(epoch from clock_timestamp()) * 1000)::bigint)
  where code = p_code
$f$;
`;
}
